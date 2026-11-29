import {
  DRAFT_HARD_CAP,
  LIBRARY_SOURCE_ID,
  TTS_PROVIDER_SHORT,
  type LaunchResult,
  type PreflightItem,
  type Program,
  type ProgramAudioProgress,
  type DraftUnit,
  type SessionConfig,
  type SessionConfigInput,
  type SessionContentSource
} from '../../shared/types'
import type { AgentService } from '../agent/AgentService'
import type { ConnectorService } from './ConnectorService'
import type { ProgramService } from '../project/ProgramService'
import type { SpeechPool } from './SpeechPool'
import type { StorageService } from '../db/StorageService'
import type { StreamService } from './stream/StreamService'
import type { TtsService } from '../tts/TtsService'
import type { MicroPhraseCache } from '../tts/MicroPhraseCache'
import type { DraftUnitService } from '../project/DraftUnitService'
import { computeEnergyArcRate } from '../audio/prosodyArc'
import { resolveModelForDirector } from '../providers/llmModel'
import { friendlyError } from '../system/errorTranslate'
import { getLlmProvider } from '../providers/registry'
import { findCloneVoice } from '../../shared/voiceProvider'
import { audioProgress, resolveDraftVoice } from '../project/programUnits'

/** 超过这么久没重测发音，预检提醒重测（docs/07 §8.5 语音可用性） */
const VOICE_TEST_STALE_MS = 24 * 3600_000

/** 一个桥段平均时长（秒）：150~350 字、正常带货语速（预检的「约能播多久」估算用） */
const AVG_BIT_SECONDS = 45

/** 分钟数展示：整数不带小数，半分钟保留一位 */
function formatMinutes(minutes: number): string {
  const value = Math.round(minutes * 10) / 10
  return Number.isInteger(value) ? String(value) : value.toFixed(1)
}

/**
 * 节目播出（docs/07 §8.5 + docs/10 §9）：直播台唯一的开播路径。
 * 顺序 = 加载节目配置 → 应用身份（人设） → 应用音色 → 预检 → 装载话术库 → 让导演会话就位。
 * 预检把缺失项分成阻断/警告；装载只取 ready 条目（未就绪的等合成完由池接管）；失败回滚人设。
 */
export class ProgramPlaybackService {
  /** 场记记录器（index.ts 迟接线）：开播成功时建场次，收播由 index.ts 的三个收播点统一 end */
  recorder: {
    begin(
      programId: string,
      programName: string,
      snapshot: { directorModelDesc: string }
    ): string
    end(reason: 'crash'): void
  } | null = null

  /** 零延迟微短语反应/回扣/附和缓存：开播成功后后台低优先级静默预热 */
  microPhrases: MicroPhraseCache | null = null

  constructor(
    private readonly storage: StorageService,
    private readonly programs: ProgramService,
    private readonly draftUnits: DraftUnitService,
    private readonly pool: SpeechPool,
    private readonly agent: AgentService,
    private readonly connector: ConnectorService,
    private readonly stream: StreamService,
    private readonly tts: TtsService
  ) {}

  /**
   * 保存本场配置（开播弹窗确认、MCP 配置本场共用）：分配 id、校验音色/触发器，
   * 不写回项目——本场的改动只属于这一场。
   */
  private voiceNameOf(voiceId: string): string {
    return (
      this.storage.listVoices().find((voice) => voice.id === voiceId || voice.voiceType === voiceId)?.name ??
      voiceId
    )
  }

  configureSession(input: SessionConfigInput): { ok: true; config: SessionConfig } | { ok: false; error: string } {
    const program = this.storage.programList().find((item) => item.id === input.programId)
    if (!program) return { ok: false, error: '节目不存在' }
    const prev = this.storage.sessionConfigLatest(input.programId)
    const voiceId = (input.voiceId ?? '').trim()
    // 写稿阶段不强求先选音色；只有在真正填了音色时才校验路由可用，
    // 批量合成与开播预检（preflight / produceAudio）仍会强校验本场音色。
    if (voiceId) {
      try {
        this.tts.routeForVoice(voiceId)
      } catch {
        return { ok: false, error: `音色不可用：${voiceId}` }
      }
    }
    const knownTriggers = new Set(this.storage.triggerList().map((item) => item.id))
    const triggerIds = [...new Set((input.enabledTriggerIds ?? []).map((id) => id.trim()).filter(Boolean))]
    const unknown = triggerIds.filter((id) => !knownTriggers.has(id))
    if (unknown.length > 0) return { ok: false, error: `这些触发器 id 不在全局触发器库：${unknown.join('、')}` }
    const config: SessionConfig = {
      ...input,
      id: `session-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      voiceId,
      enabledTriggerIds: triggerIds,
      createdAt: Date.now()
    }
    this.storage.sessionConfigSave(config)
    // 切换音色、角色配音表、全局语气指令、TTS 高级参数或发音词典时，自动作废与新配置不匹配的旧音频，
    // 彻底杜绝「界面已换成新模型名字、点播放出来的还是旧模型旧稿声音」的状态错乱
    const prevVoice = (prev?.voiceId ?? '').trim()
    const globalSynthChanged =
      prev !== null &&
      ((prev.instruction ?? '').trim() !== (config.instruction ?? '').trim() ||
        JSON.stringify(prev.ttsParams ?? {}) !== JSON.stringify(config.ttsParams ?? {}) ||
        JSON.stringify(prev.pronunciationDict ?? {}) !== JSON.stringify(config.pronunciationDict ?? {}))

    const units = this.storage.draftUnitList(input.programId)
    let draftsMutated = false
    for (const unit of units) {
      const unitVoice = (unit.voiceId ?? '').trim()
      const staleDefault = Boolean(voiceId && prevVoice && unitVoice === prevVoice && prevVoice !== voiceId)
      const failedWithOldVoice = Boolean(voiceId && unit.status === 'failed' && unitVoice && unitVoice !== voiceId)
      const cleanedUnit: DraftUnit =
        staleDefault || failedWithOldVoice ? { ...unit, voiceId: '' } : unit

      const nextTargetVoice = resolveDraftVoice(cleanedUnit, config)
      const prevSynthVoice = (unit.synthVoice ?? '').trim()
      const voiceMismatch =
        Boolean(unit.audioPath || unit.status === 'ready') &&
        ((prevSynthVoice !== '' && prevSynthVoice !== nextTargetVoice) ||
          (prevSynthVoice === '' && prevVoice !== '' && prevVoice !== nextTargetVoice))

      if (staleDefault || failedWithOldVoice || globalSynthChanged || voiceMismatch) {
        if (!draftsMutated) {
          this.draftUnits.abortProgramSynthesis(input.programId)
        }
        draftsMutated = true
        this.storage.draftUnitSave({
          ...cleanedUnit,
          synthVoice: '',
          audioPath: globalSynthChanged || voiceMismatch ? null : cleanedUnit.audioPath,
          status:
            globalSynthChanged || voiceMismatch || cleanedUnit.status === 'failed'
              ? 'pending'
              : cleanedUnit.status,
          error:
            globalSynthChanged || voiceMismatch || cleanedUnit.status === 'failed'
              ? undefined
              : cleanedUnit.error
        })
      }
    }
    if (draftsMutated) {
      this.draftUnits.onDraftChanged?.(input.programId)
    }
    if (voiceId && this.agent.status().live === true) {
      this.pool.rebindFailedVoice(input.programId, voiceId)
    }
    return { ok: true, config }
  }

  /** 开播前预检：阻断项拦住开播，警告项交给导演判断（UI 里红色/黄色分列） */
  preflight(programId: string): PreflightItem[] {
    const program = this.storage.programList().find((p) => p.id === programId) ?? null
    if (!program) return [{ level: 'block', label: '节目不存在', detail: '到节目页重新选一个' }]

    const items: PreflightItem[] = []
    const cfg = this.storage.getConfig()

    // ① 本场音色：唯一来源是开播配置；没有它就没有"这场用什么嗓子"
    const sessionConfig = this.storage.sessionConfigLatest(programId)
    if (!sessionConfig) {
      items.push({
        level: 'block',
        code: 'session-config',
        label: '还没做开播配置',
        detail: '点「启动直播」先过一遍配置：选本场音色、确认收尾方式与播出开关'
      })
      return items
    }
    const sessionVoice = (sessionConfig.voiceId ?? '').trim()
    items.push({
      level: sessionVoice ? 'ok' : 'block',
      code: 'voice',
      label: sessionVoice ? `本场音色：${this.voiceNameOf(sessionVoice)}` : '本场还没选音色',
      detail: sessionVoice ? undefined : '开播配置里选一个本场默认音色（段落可以单独覆盖）'
    })

    // ② 导演大脑的凭据（模型解析和开播时用的完全是同一处逻辑）。
    // 引擎与导演解耦：模型不配只影响"要不要写新内容"（补货/互动），存量的合成音频照播——降级为警告
    const director = cfg.director
    const brain = director.modelConnectionId
      ? this.storage.connectionGet(director.modelConnectionId)
      : null
    if (director.modelConnectionId && !brain) {
      items.push({
        level: 'warn',
        code: 'director-brain',
        label: '导演大脑选的接入已被删除：播照常，没有智能补货/互动',
        detail: '到设置 → 语言模型给导演重选接入和模型'
      })
    } else if (!(director.modelConnectionId && director.model.trim())) {
      items.push({
        level: 'warn',
        code: 'director-brain',
        label: '导演大脑还没配：播照常，没有智能补货/互动',
        detail: '到设置 → 语言模型给导演配大脑'
      })
    } else {
      try {
        const resolved = resolveModelForDirector(this.storage, director)
        const name = resolved.connectionId
          ? (this.storage.connectionGet(resolved.connectionId)?.name ?? resolved.providerId)
          : (getLlmProvider(resolved.providerId)?.label ?? resolved.providerId)
        items.push({
          level: 'ok',
          label: `导演大脑：${name} · ${resolved.model}`
        })
      } catch (error) {
        items.push({
          level: 'warn',
          code: 'director-brain',
          label: '没有可用的语言模型：播照常，没有智能补货/互动',
          detail: error instanceof Error ? error.message : String(error)
        })
      }
    }
    // ②a 语音合成：只认本场配置里的默认音色，走和运行时完全相同的合成路由。
    // 没音色 = 新内容合不成，存量音频照播——降级为警告
    const effectiveVoice = (this.storage.sessionConfigLatest(programId)?.voiceId ?? '').trim()
    let ttsReady = false
    if (!effectiveVoice) {
      items.push({
        level: 'warn',
        code: 'voice-missing',
        label: '本场还没定音色：存量照播，新内容没法合成',
        detail: '在开播配置里选本场默认音色，新话术才有声音'
      })
    } else {
      try {
        const route = this.tts.routeForVoice(effectiveVoice)
        ttsReady = true
        const clone = findCloneVoice(this.storage.listVoices(), route.voice)
        items.push({
          level: 'ok',
          label: `语音合成：${TTS_PROVIDER_SHORT[route.provider]} / ${route.model.label} / ${route.voice}${
            clone ? `（${clone.name} · 克隆音色）` : ''
          }`
        })
      } catch (error) {
        items.push({
          level: 'warn',
          code: 'tts-broken',
          label: '语音合成不可用：存量照播，新内容没法合成',
          detail: error instanceof Error ? error.message : String(error)
        })
      }
    }
    if (ttsReady) {
      if (cfg.tts.lastTestAt === 0) {
        items.push({
          level: 'warn',
          code: 'voice-test',
          label: '还没测过发音',
          detail: '设置 → 语音合成点一次「测试发音」，先确认声音真出得来'
        })
      } else if (Date.now() - cfg.tts.lastTestAt > VOICE_TEST_STALE_MS) {
        const hours = Math.round((Date.now() - cfg.tts.lastTestAt) / 3600_000)
        items.push({ level: 'warn', code: 'voice-test', label: `上次测试发音在 ${hours} 小时前`, detail: '凭据可能已失效，建议重测' })
      } else {
        items.push({ level: 'ok', label: '发音测试通过（24 小时内）' })
      }
    }

    // ③ 编排（节目的场景序列）
    const outline = this.programs.getOutline(program.id)
    if (!outline) {
      items.push({ level: 'warn', code: 'script-missing', label: '节目还没有编排', detail: '导演只能自由发挥，节奏容易散' })
    } else if (outline.scenes.length === 0) {
      items.push({ level: 'warn', code: 'script-missing', label: '编排里没有场景', detail: '编排至少要有一场' })
    } else {
      items.push({ level: 'ok', label: `编排：${outline.title}（${outline.scenes.length} 场）` })
    }

    // ④ 话术库（整库装载，不分场景）；无限生成不要求底稿（docs/12 §12），跳过底稿检查
    const library = this.draftUnits.list(program.id)
    const ready = library.filter((u) => u.status === 'ready')
    const infinite = sessionConfig.contentSource === 'infinite'
    if (infinite) {
      items.push({
        level: 'ok',
        label: '即兴播出：无需底稿',
        detail: '导演根据指令和直播间动态现场发挥；没动静时允许自然安静'
      })
    } else {
    if (library.length === 0) {
      items.push({
        level: 'warn',
        label: '话术库是空的',
        detail: '开播前先让导演生成整版底稿，开播才有骨架'
      })
    } else if (ready.length === 0) {
      items.push({
        level: 'warn',
        label: `没有就绪话术（共 ${library.length} 段）`,
        detail: '可以先批量预合成，或让导演现场补货'
      })
    } else {
      items.push({
        level: 'ok',
        label: `话术库：就绪 ${ready.length} 段`,
        detail: `全场 ${library.length} 段，开播整库装载进池、后台滚动合成`
      })
    }

    // ⑤ 底稿管线状态：没写（阻断，去生成；但「边播边续写」且已配导演大脑时降级为警告，允许直接现场开聊）
    // → 写了没合成（警告，去预合成）→ 有就绪（通过）。
    // 0 就绪不是阻断：开场低水位会让导演现场 say / 续写、实时合成照样出声，只是不够平滑
    const covered = (ready.length * AVG_BIT_SECONDS) / 60
    const hasDirectorBrain = !items.some((item) => item.code === 'director-brain')
    if (library.length === 0) {
      if (sessionConfig.endMode === 'forever' && hasDirectorBrain) {
        items.push({
          code: 'draft-empty',
          level: 'warn',
          label: '当前没有底稿：将按「边播边续写」由导演现场开聊',
          detail: '开播后导演会自动接管续写并播报；也可以先回工作台写好首稿再播'
        })
      } else {
        items.push({
          code: 'draft-empty',
          level: 'block',
          label: '还没有底稿',
          detail: outline
            ? '点下方「去生成底稿」，让导演按场景写稿'
            : '先给项目配一份场景编排，导演才能按场景出整版底稿'
        })
      }
    } else if (ready.length === 0) {
      items.push({
        code: 'presynth',
        level: 'warn',
        label: `底稿 ${library.length} 段写好了，还没有合成音频`,
        detail: '点下方「预合成全部」（几分钟）；也可以直接开播，靠现场合成先顶着'
      })
    } else {
      items.push({
        code: 'coverage',
        level: 'ok',
        label: `底稿就绪 ${ready.length} 段（约能播 ${formatMinutes(covered)}）`,
        detail:
          ready.length < library.length
            ? `另有 ${library.length - ready.length} 段待合成，播完循环复用音频；池子水位低了导演会现场续写`
            : '播完循环复用音频；池子水位低了主播会现场续写'
      })
    }
    }

    // ⑥ 接入与推流（都能降级：不打断开播）
    const connector = this.connector.status()
    items.push(
      connector.state === 'connected'
        ? { level: 'ok', label: `评论接入已连接（已收 ${connector.receivedCount} 条）` }
        : { level: 'warn', code: 'connector', label: '评论接入未连接', detail: '收不到真实评论、也回不出去，声音照播' }
    )
    const stats = this.stream.getStats()
    items.push(
      stats.streaming
        ? { level: 'ok', label: '推流中', detail: `码率 ${stats.bitrateKbps} kbps` }
        : {
            level: 'warn',
            code: 'stream',
            label: stats.mode === 'companion' ? '推流未启动（伴侣模式，正常）' : '推流未启动',
            detail:
              stats.mode === 'companion'
                ? '在直播伴侣里把本机声音/麦克风采进去就行'
                : '直推模式：开播后到推流设置点开始'
          }
    )

    return items
  }

  /** 剧本音频进度（直接基于 DraftUnit 统计） */
  audioProgress(programId: string): ProgramAudioProgress {
    const program = this.storage.programList().find((p) => p.id === programId) ?? null
    if (!program) return { total: 0, ready: 0, synthesizing: 0, pending: 0, failed: 0, stale: 0 }
    return audioProgress(this.draftUnits.list(programId))
  }

  /** 启动节目：预检 → 场记建场 → 装载底稿 → 启动后台滚动合成 → 切换 live 导演域并激活开播态 */
  async launch(programId: string, _opts?: { allowPartial?: boolean }): Promise<LaunchResult> {
    const program = this.storage.programList().find((p) => p.id === programId) ?? null
    if (!program) return { ok: false, error: '节目不存在' }
    if (this.agent.status().live) {
      const currentId = this.storage.getConfig().live.activeProgramId
      if (currentId !== program.id) {
        const current = this.storage.programList().find((p) => p.id === currentId)
        return { ok: false, error: `正在播出《${current?.name ?? '另一个节目'}》，先结束当前场次再开播新节目` }
      }
    }
    const sessionConfig = this.storage.sessionConfigLatest(programId)
    if (!sessionConfig) return { ok: false, error: '还没做开播配置：先确认本场音色与播出开关' }
    const blocked = this.preflight(programId).filter((item) => item.level === 'block')
    if (blocked.length > 0) {
      return { ok: false, error: `预检未通过：${blocked.map((item) => item.label).join('；')}` }
    }

    const alreadyLive = this.agent.status().live === true
    let sessionBegan = false
    try {
      this.programs.setActiveProgram(program.id)
      // 全新开播前先彻底清掉话术池里同节目或跨节目的历史残留条目，确保 100% 从当前最新底稿装载
      if (!alreadyLive) {
        const staleCount = this.pool.clearAll('开播前重置历史残留队列')
        if (staleCount > 0) console.log(`[YunCast] 开播前重置残留池条目 ${staleCount} 条`)
      }
      if (this.recorder) {
        const cfg = this.storage.getConfig()
        const directorModelDesc = cfg.director.modelConnectionId && cfg.director.model
          ? `${cfg.director.name} · ${cfg.director.model}`
          : `${cfg.director.name} · 未配置大脑`
        const sid = this.recorder.begin(program.id, program.name, { directorModelDesc })
        this.pool.sessionId = sid
        this.agent.broadcastSessionId = sid
        sessionBegan = true
      }
      const cleared = this.pool.dropForeignPrograms(program.id)
      if (cleared > 0) console.log(`[YunCast] 开播清池：撤掉 ${cleared} 条别的节目的存货`)
      const loaded = sessionConfig.contentSource === 'infinite' ? 0 : this.loadProgramDraftUnits(program.id)
      if (sessionConfig.contentSource !== 'infinite') {
        void this.kickSynthesis(program.id)
      }
      if (this.agent.currentScope() !== 'live') {
        await this.agent.switchScope('live').catch(() => undefined)
      }
      this.agent.setLiveActive(true)
      let warning: string | undefined
      try {
        if (this.agent.status().state === 'stopped') {
          await this.agent.start()
        } else if (this.agent.status().assetsStale !== 'none') {
          await this.agent.applyAssets()
        } else {
          this.agent.refreshProgramGate()
        }
      } catch (error) {
        warning = `导演没起来（${friendlyError(error)}）：存量的合成音频照播，补货/互动等它就位后恢复`
      }
      // 后台静默预热本场主播与搭档音色的 0ms 微短语池（已命中缓存则 0 请求跳过）
      void this.microPhrases?.warmProgramVoices(program.id).catch(() => undefined)
      return { ok: true, loaded, warning }
    } catch (error) {
      if (sessionBegan) {
        this.pool.sessionId = null
        this.recorder?.end('crash')
      }
      return { ok: false, error: friendlyError(error) }
    }
  }

  /** 后台滚动合成委托 */
  kickSynthesis(programId: string): Promise<void> {
    return this.draftUnits.kickSynthesis(programId)
  }

  /** 本场内容来源：无限生成（实时档）的场次本来就没有底稿，装载 0 条是常态 */
  sessionContentSource(programId: string): SessionContentSource | null {
    return this.storage.sessionConfigLatest(programId)?.contentSource ?? null
  }

  /**
   * 把节目的话术库整库载入池：只装 ready 条目，骨架先就位。
   * 剧本场景只是写稿时的范式约束（句式/结构），不做播放分区——启动场次默认全量装载，
   * 后台 kickSynthesis 滚动补合成。预合成音频在音色没变过时直接复用（开播零延迟），音色变过就让池重新合成。
   */
  loadProgramDraftUnits(programId: string): number {
    const program = this.storage.programList().find((p) => p.id === programId) ?? null
    if (!program) return 0
    // closer（收尾段）不进自动轮播：播到一半来句「下回接着聊」就穿帮了——导演要收尾时自己 say 出去
    const ready = this.loadableDraftUnits(programId)
    // 叙事顺序：场景在剧本里的先后 → 场景内创作序号 seq（铺垫→展开→落点不乱）；
    // 轮播公平：主键「最久没进池」（队尾不饿死），首轮全部 lastLoaded=0，等于严格按叙事顺序播
    const outline = this.programs.getOutline(program.id)
    const sceneOrder = new Map((outline?.scenes ?? []).map((s, i) => [s.id, i]))
    const orderOf = (sceneId: string): number => sceneOrder.get(sceneId) ?? Number.MAX_SAFE_INTEGER
    const lastLoaded = this.storage.poolItemLastLoadedByOrigin(this.pool.sessionId ?? undefined)
    ready.sort(
      (a, b) =>
        (lastLoaded.get(a.id) ?? 0) - (lastLoaded.get(b.id) ?? 0) ||
        orderOf(a.sceneId) - orderOf(b.sceneId) ||
        a.seq - b.seq ||
        a.createdAt - b.createdAt
    )

    let loaded = 0
    ready.forEach((u, index) => {
      // 本场装过就不再装：回卷复用原条目，补装只补新稿（否则每来一批新稿，旧稿会被整库重装一遍）
      if (this.pool.hasLoadedInSession(`ut:${u.id}`)) return
      // 口径与合成一致：主播映射 > 段落音色快照 > 本场默认音色
      const voice = resolveDraftVoice(u, this.storage.sessionConfigLatest(program.id))
      const reusable = Boolean(u.audioPath) && (u.synthVoice ?? '') === voice
      try {
        this.pool.say({
          text: u.text,
          textZh: u.textZh?.trim() && u.textZh.trim() !== u.text.trim() ? u.textZh.trim() : undefined,
          voiceId: voice || undefined,
          delivery: u.delivery || undefined,
          rate: computeEnergyArcRate({ id: u.id, bitType: u.bitType, explicitRate: u.rate }),
          pitch: u.pitch,
          lane: 'normal',
          sourceKind: 'scene',
          sourceAgentId: LIBRARY_SOURCE_ID,
          dedupeKey: `ut:${u.id}`,
          originDraftUnitId: u.id,
          queueSeq: index,
          pauseAfterMs: u.pauseAfterMs,
          audioPath: reusable ? (u.audioPath ?? undefined) : undefined
        })
        loaded += 1
      } catch (error) {
        // 池满/单条不合规都不该炸开播：记一笔继续装下一条
        console.error(`[YunCast] 话术装载失败（${u.id}）:`, error)
      }
    })
    return loaded
  }

  /** 补装钩子（就绪补装/场景推进/池见底）：没在播就跟当前节目走；整库已装过时靠池内去重自然落空 */
  loadActiveSceneDraftUnits(): number {
    const activeProgramId = this.storage.getConfig().live.activeProgramId
    if (!activeProgramId) return 0
    return this.loadProgramDraftUnits(activeProgramId)
  }

  /** 循环先回卷已有条目；没有可回卷的才重新装库 */
  rewindPool(): number {
    return this.pool.rewind()
  }

  /** 节目可自动轮播的底稿（就绪 + 非 closer）：不分场景整库装载——剧本场景只约束写稿范式，不做播放分区 */
  private loadableDraftUnits(programId: string): DraftUnit[] {
    return this.draftUnits
      .list(programId)
      .filter((u) => u.status === 'ready' && u.bitType !== 'closer')
  }

  /**
   * 还有没进过池的可播底稿（首轮没播完）：补它叫「接着播」，不是循环。
   * 循环闸门用：全进过池了再装就是重播，只有到段数上限才允许
   */
  hasFreshDraftUnits(programId: string): boolean {
    const lastLoaded = this.storage.poolItemLastLoadedByOrigin(this.pool.sessionId ?? undefined)
    return this.loadableDraftUnits(programId).some((u) => !lastLoaded.has(u.id))
  }

  /** 底稿是否到段数上限（到顶才允许循环重播；上限是防失控的成本闸，写稿规模由导演自己定） */
  atDraftCap(programId: string): boolean {
    return this.draftUnits.list(programId).length >= DRAFT_HARD_CAP
  }

  /**
   * 还有没就绪但正在排队/合成中的可播底稿：池空了先等它们出炉（允许冷场），
   * 不算整轮播完——本场 endMode=stop 的「播完即停」决策用它区分「真播完了」和「内容还在路上」。
   */
  hasIncomingDraftUnits(programId: string): boolean {
    return this.draftUnits
      .list(programId)
      .some((u) => (u.status === 'pending' || u.status === 'synthesizing') && u.bitType !== 'closer')
  }
}

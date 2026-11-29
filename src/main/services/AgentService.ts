import { randomUUID } from 'node:crypto'
import { Agent, type AgentMessage, type AgentTool } from '@earendil-works/pi-agent-core'
import {
  normalizeContext,
  retryAssistantCall,
  type AssistantMessage,
  type ImageContent,
  type Message,
  type Model,
  type UserMessage
} from '@earendil-works/pi-ai'
import { estimateContextTokens } from '@earendil-works/pi-ai/utils/estimate'
import { describeDraftParams } from '../../shared/draftParams'
import {
  broadcastModeOf,
  PROGRAM_LANGUAGE_LABELS,
  type AgentStatus,
  type BroadcastMode,
  type ChatEntry,
  type DirectorMessage,
  type DirectorScope,
  type DirectorTimelineEntry,
  type DirectorTimelineEvent,
  type DirectorTimelineReset,
  type DraftBriefParams,
  type LiveComment,
  type PlaybackControlAction,
  type Script,
  type SessionConfig,
  type UsageKind
} from '../../shared/types'
import { StorageService } from './StorageService'
import type { SpeechPool } from './SpeechPool'
import type { ConnectorService } from './ConnectorService'
import type { PromptTemplateService } from './PromptTemplateService'
import type { KnowledgeService } from './KnowledgeService'
import type { ScriptService } from './ScriptService'
import type { DraftUnitService } from './DraftUnitService'
import { buildAgentRagTools } from './tools/catalog'
import { killRunningCommands } from './tools/shell'
import type { ToolCtx } from './tools/types'
import { LiveEventInbox, type LiveInboxEvent } from './LiveEventInbox'
import { prepareLlmModel, resolveModelForDirector, resolveModelForLive, streamLlmModel } from './llmModel'
import { translateError } from './errorTranslate'
import {
  clampOversizedMessages,
  estimateMsgTokens,
  oneLine,
  renderMessageForSummary,
  renderRecentActions
} from './agentText'
import type { LlmApi, ResolvedModel } from './providers/registry'
import type { AudioStyleService } from './AudioStyleService'
import type { VoiceService } from './VoiceService'
import type { TriggerRuntime } from './TriggerRuntime'
import type { StreamService } from './stream/StreamService'
import type { ExportService } from './ExportService'

/**
 * 导演 Agent（单脑架构）：唯一话术生产者。恒定导演身份，从不开口——
 * 说话用哪个音色由 speak 的 voice 决定——没有独立的「主播」资产，也没有卡司。
 * - 引擎：pi-agent-core 的 Agent 裸用。会话树/models.json/资源发现都不存在也不需要——
 *   每个项目一份会话（线性消息数组，key = 项目 id），system prompt 是导演手册 + 项目资料 + 场次
 * - 只挂直播工具（tools/ 目录，一切声音走话术池）；core 没有内置工具，不用 allowlist
 * - 模型：手工构造 Model（OpenAI 兼容 completions / OpenAI Responses，由接入协议决定），凭据随 stream options 注入不落盘；我们的 config 里 secretBox 加密
 * - 上下文压缩：transformContext 钩子里自研——估算超阈值就把旧消息发给 LLM 摘要，替换 state.messages
 * - text_delta 既累积成"AI 正在组织语言"预览（提词器），也推给对话时间线（docs/09 §11）
 * - 对话时间线照事件流原样渲染：文本流式 / 工具卡片 / 请示卡片，不做二次解释（thinking_delta 不渲染）
 */

/**
 * 事件接线：由**本场配置**决定（docs/12 §12），会话启动时冻结、开播装载时刷新（换节目不重启会话）。
 * allowLiveEvents=false → 评论/礼物/进场不派给 Agent；enabledTriggerIds → TriggerRuntime 只响这些触发器；
 * 内容来源/播出形态 → 水位类触发器在预制/无限生成里不放行（播完/循环是引擎决策，不需要 AI 救场）。
 */
export interface ProgramGate {
  allowLiveEvents: boolean
  enabledTriggerIds: string[]
  contentSource: SessionConfig['contentSource']
  endMode: SessionConfig['endMode']
  broadcastMode: BroadcastMode | null
}

/** 从本场配置取事件接线（没选剧本/还没配本场 = 动态不派、触发器不响） */
function gateOf(session: SessionConfig | null | undefined): ProgramGate {
  return {
    allowLiveEvents: session?.allowLiveEvents ?? false,
    enabledTriggerIds: session?.enabledTriggerIds ?? [],
    contentSource: session?.contentSource ?? 'script',
    endMode: session?.endMode ?? 'loop',
    broadcastMode: session ? broadcastModeOf(session) : null
  }
}

/** 中间文本的节流间隔：text_delta 又密又碎，攒够这个间隔再推一次全文快照 */
const TEXT_THROTTLE_MS = 60
/** 工具卡片里参数压成一行后的长度上限 */
const TOOL_ARGS_MAX = 120
/** 工具卡片里结果压成一行后的长度上限 */
const TOOL_RESULT_MAX = 200
/** 自动压缩：估算 tokens 超过「窗口 - 这个值」就触发（给回复留空间） */
const COMPACT_RESERVE_TOKENS = 16_384
/** 压缩时保留的最近对话额度：旧的部分进摘要，这部分原样留下 */
const COMPACT_KEEP_RECENT_TOKENS = 20_000
/** 喂给摘要模型的旧对话文本上限（字符）：再老的记录截掉，保住摘要调用本身不溢出 */
const SUMMARY_TRANSCRIPT_MAX_CHARS = 50_000
/** HTTP 请求超时：DeepSeek 偶尔挂住连接一个字节都不吐，收紧到 60s——超时变 error 态（可重试） */
const LLM_TIMEOUT_MS = 60_000

/**
 * 工具按场景裁剪：黑名单命中的工具不进会话——schema 不占上下文、模型也看不到，
 * 减少误调；工具内部的运行时门禁（isLiveActive/getSpeakingPaused 等）保留兜底，裁剪只是省 token 不是安全边界。
 * - 即兴节目（现场发挥）：没有底稿概念，底稿族（写稿 + 底稿 CRUD）全裁，挂上去只会引诱模型写稿
 * - 其余场景：全量保留。没开播时 speak 由运行时门禁拦下（播出通道关着）
 */
const IMPROVISED_TOOL_EXCLUDE: ReadonlySet<string> = new Set([
  'draft_write',
  'draft_list',
  'draft_get',
  'draft_edit',
  'draft_add',
  'draft_remove',
  'draft_clear'
])

/**
 * 工具表 schema 的粗估开销（tokens）：每个工具的 name+label+description+参数 schema 的 JSON 字符数 ÷ 4
 * （与 pi-ai 的上下文估算同口径；中文描述按字符算偏低估，状态栏进度条仅供参考）。
 * 裁剪后按实际进会话的工具算：全量 64 个约 8k，即兴节目裁掉底稿族后更少，不再是固定常数。
 */
function estimateToolSchemaTokens(tools: readonly AgentTool[]): number {
  let chars = 0
  for (const tool of tools) {
    try {
      chars += JSON.stringify({
        name: tool.name,
        label: tool.label,
        description: tool.description,
        parameters: tool.parameters
      }).length
    } catch {
      chars += 400
    }
  }
  return Math.ceil(chars / 4)
}

/** 一条 assistant 消息在时间线上的文本状态（按 messageId 更新，不重复追加条目） */
interface TimelineText {
  turnId: string
  text: string
  /** 上次推出去的快照（相同就不推，减少 IPC） */
  sent: string
  /** 已经标过最终回复 */
  finalSent: boolean
  /** 节流挂起的补推定时器 */
  timer?: NodeJS.Timeout
}

export class AgentService {
  private session: Agent | null = null
  private state: AgentStatus['state'] = 'stopped'
  private error: string | undefined
  private modelLabel: string | undefined
  private draft = ''
  private busy = false
  /** 正在生成（agent_start → agent_end）：广播给对话输入框，发送钮变停止钮 */
  private generating = false
  /** 节目开播态（引擎语义，与 agent 会话解耦）：launch 置真、结束节目置假；播出通道/事件派发只看它 */
  private liveActive = false
  /** 当前挂在内存中的会话域：writer（工作台 AI 编剧）与 live（直播台导演）彻底隔离 */
  private activeScope: DirectorScope = 'writer'
  /** 最近一条待回应评论（insert_next 工具挂 replyTo 用） */
  private lastComment: LiveComment | null = null
  /** 本场发生过几轮对话（没对话就不写总结） */
  private exchanges = 0
  /** 播报是否被暂停：暂停时评论/触发器不再派给 LLM，speak 也说不出去（统一开播控制里的「暂停」） */
  private speakingPaused = false
  /** 本场的事件接线（由节目字段决定，会话启动时冻结、开播装载时刷新） */
  private programGate: ProgramGate | null = null
  /**
   * 直播间动态收件箱（docs/10 §5.3）：评论/内容类触发器通知统一进箱，
   * 去重/过滤/归组/聚合唤醒/限速由它管；flush 出来的批次文本派给主播，回不回由主播定。
   * flush 只由事件驱动：没有新动态时不唤醒、不产生 LLM 请求。
   */
  private readonly inbox = new LiveEventInbox({
    isAgentBusy: () => this.busy,
    flush: (batchText, events) => this.deliverInboxBatch(batchText, events)
  })
  /** 收件箱变更广播钩子（index.ts 接上，直播台「事件流」用；节流也在那边做） */
  onInboxChange: (() => void) | null = null

  /** 收件箱快照（新的在前），给 IPC `agent:inbox` 用 */
  inboxSnapshot(): LiveInboxEvent[] {
    return this.inbox.snapshot()
  }
  /** 场景推进后的补装钩子（ProgramPlaybackService 接上：整库装载去重兜底，骨架不断档） */
  onSceneAdvanced: ((sceneIndex: number) => void) | null = null
  /** 主播自己开播（start_live 工具）：ProgramPlaybackService 接上，返回给主播看的成败说明 */
  onGoLive: (() => Promise<string>) | null = null
  /** 播报控制（pause/resume/skip）→ 广播到渲染进程执行 */
  onPlaybackControl: ((action: PlaybackControlAction) => void) | null = null
  /** 平台连接器（index.ts 在 ConnectorService 建好之后接上：连接器生于 Agent 之后） */
  getConnector: (() => ConnectorService | null) | null = null
  /** 音色库 / 触发器库 / 推流（系统控制工具用；都生于 Agent 之后，由 index.ts 接上） */
  getVoices: (() => VoiceService | null) | null = null
  /** 音频风格解析服务（index.ts 接上） */
  getAudioStyle: (() => AudioStyleService | null) | null = null
  getTriggers: (() => TriggerRuntime | null) | null = null
  getStream: (() => StreamService | null) | null = null
  /** 节目音频导出（export_program 工具；ExportService 生于 Agent 之后，由 index.ts 接上） */
  getExporter: (() => ExportService | null) | null = null
  /** 紧急停止总闸（emergency_stop 工具）：index.ts 接上——掐声音 + 停播放循环 + 停会话 */
  onEmergencyStop: (() => Promise<void>) | null = null
  /** 当前场次 id（场记；ProgramPlaybackService.launch 开播时写入）：下播复盘摘要挂到这场 */
  broadcastSessionId: string | null = null
  /** 当前会话的模型是否开了多模态（出生时的模型级配置；没开图像附件不进会话） */
  private visionCapable = false

  /** 本轮序号（agent_start 自增，一次派活 = 一轮，形如 turn-m3k9x2-3） */
  private turnSeq = 0
  /**
   * 本次进程的唯一串，揉进 turn/消息 id：时间线按场次永久落库、按 entry id upsert，
   * 不带它的话重启后序号从 0 重来，新回复会原地覆盖上一进程同 id 的旧行——
   * 内容换了、行位置还停在上次启动时，看起来就是「回复跑到提问上面」的错位
   */
  private readonly runId = Date.now().toString(36)
  /** 本轮里的 assistant 消息序号（message_start 自增，形如 turn-m3k9x2-3-msg-1） */
  private msgSeq = 0
  private turnId = `turn-${this.runId}-0`
  /** 当前正在流式的 assistant 消息（text_delta 都累加到它） */
  private currentMessageId: string | null = null
  /** 本轮各消息的文本快照（本轮开始时清空） */
  private texts = new Map<string, TimelineText>()
  /** 思考流快照（thinking_delta 累积，按消息 id upsert 到时间线的「思考过程」条目） */
  private thinkings = new Map<
    string,
    { turnId: string; text: string; sent: string; done: boolean; startedAt: number; timer?: NodeJS.Timeout }
  >()
  /** 最近一次文本广播时间（全局节流，避免一条满屏 delta） */
  private lastTextEmitAt = 0
  /** 本轮最后一条有正文的 assistant 消息 = 最终回复（装得下工具轮次里的中间文本） */
  private lastTextMessageId: string | null = null
  /** 本轮是否已标过最终回复（agent_end 兜底时不重复推） */
  private turnFinalized = false
  /** 正在进行的上下文压缩的时间线卡片 id */
  private compactionCardId: string | null = null
  /** 压缩进行中（transformContext 防重入） */
  private compacting = false
  /** 本会话的上下文窗口（tokens）：状态栏进度条的分母 */
  private contextWindow = 0
  /** 会话出生时的用量归属（成本采集）：接入/模型在会话期间不变（变更走重开会话） */
  private usageConnectionId = ''
  private usageModel = ''
  /** system prompt + 工具表的固定开销（tokens，会话出生时估一次） */
  private contextOverhead = 0
  /** 上下文估算缓存：消息条数没变就不重算（status 广播很勤，全量估算不便宜）；
   *  生成中（text_delta 不停进）每 2 秒兜底重估一次，不然流式期间仪表像死的 */
  private contextCache: { messagesLength: number; tokens: number; at: number } = {
    messagesLength: -1,
    tokens: 0,
    at: 0
  }

  /**
   * 状态里"重字段"的缓存：资产指纹（要 hash 全部提示词模板）、当前场景、音色、事件接线
   * ——这几项都得读库/算 hash，而 status() 会被每个 text_delta 触发。缓存 1 秒：
   * 黄条/场景/接线这类信息晚 1 秒无所谓，但省掉的同步查库与 hash 是实打实的。
   */
  private statusHeavyCache: {
    at: number
    assetsStale: 'none' | 'brain'
    scene: AgentStatus['scene']
    enabledTriggerIds: string[]
    allowLiveEvents: boolean
  } | null = null

  /** 状态广播节流：delta 密集时几十次/秒，合并成 ~8 次/秒（UI 看不出差别，主进程与 IPC 省一大截） */
  private statusTimer: NodeJS.Timeout | null = null

  private heavyStatus(): NonNullable<AgentService['statusHeavyCache']> {
    const now = Date.now()
    if (this.statusHeavyCache && now - this.statusHeavyCache.at < 1000) return this.statusHeavyCache
    const current = this.state === 'stopped' ? null : this.script.currentScene()
    const gate = this.currentProgramGate()
    this.statusHeavyCache = {
      at: now,
      assetsStale: this.assetsStale(),
      scene: current ? { title: current.scene.title, index: current.index, total: current.total } : undefined,
      enabledTriggerIds: gate.enabledTriggerIds,
      allowLiveEvents: gate.allowLiveEvents
    }
    return this.statusHeavyCache
  }

  /** 丢弃重字段缓存（接线/资产/会话状态变了就调，别让 UI 慢一秒才反应过来） */
  private invalidateStatusHeavy(): void {
    this.statusHeavyCache = null
  }

  /** 流式期间的广播入口：合并到 ~120ms 一次（脏了就排一次，不重复排队） */
  private broadcastStatusThrottled(): void {
    if (this.statusTimer) return
    this.statusTimer = setTimeout(() => {
      this.statusTimer = null
      this.broadcast(this.status())
    }, 120)
    this.statusTimer.unref?.()
  }

  constructor(
    private readonly storage: StorageService,
    private readonly pool: SpeechPool,
    private readonly prompts: PromptTemplateService,
    private readonly knowledge: KnowledgeService,
    private readonly script: ScriptService,
    private readonly draftUnits: DraftUnitService,
    private readonly broadcast: (status: AgentStatus) => void,
    private readonly onDirectorTimeline?: (event: DirectorTimelineEvent | DirectorTimelineReset) => void
  ) {
    this.inbox.onChange = () => this.onInboxChange?.()
  }

  /**
   * 暂停/恢复主播产出。暂停时：评论不再派给 LLM、触发器不触发、speak 被拒
   * （说出去的话收不回，所以宁可不生成）；导演指令照常送达，随时可以喊「继续」。
   */
  setSpeakingPaused(paused: boolean): void {
    this.speakingPaused = paused
    // 暂停态进状态广播：渲染层的「播报中/已暂停」以主进程为准（重启后不失真）
    this.broadcast(this.status())
  }

  /** 当前挂在内存中的会话域（供 ProgramPlaybackService / UI 对齐边界） */
  currentScope(): DirectorScope {
    return this.activeScope
  }

  /** 开播态开关（ProgramPlaybackService/结束节目用）：「这场在播」归引擎管，不归 agent 会话死活 */
  setLiveActive(active: boolean): void {
    const changed = this.liveActive !== active
    this.liveActive = active
    this.invalidateStatusHeavy()
    this.broadcast(this.status())
    // 切换 live/writer 会话域由 ProgramPlaybackService.launch() 显式 await switchScope('live') 完成，
    // 不在此处做未 await 的异步切域，杜绝与 agent.start() 竞态导致开播后会话被误停。
    if (changed && !active && this.session && !this.generating && this.assetsStale() === 'brain') {
      void this.restart().catch(() => {})
    }
  }

  /** 开播时冻结的资产指纹：会话出生时读了一次导演/音色/剧本，之后不再读（docs/07 §8.5）。
   *  分两层：brain = 模型接入（变了只能重开会话）；prompt = 人设/剧本/手册/节目字段（热替换 system 消息即可） */
  private sessionBrainFp: string | null = null
  /** 工具表 schema 的固定 token 开销（出生时算好；热更新 system prompt 后只需重算 prompt 部分） */
  private contextToolTokens = 0

  status(): AgentStatus {
    // 重字段走 1 秒缓存（这一句把"每个 delta 查库 + hash 模板"变成"每秒一次"）
    const heavy = this.heavyStatus()
    return {
      state: this.state,
      error: this.error,
      model: this.modelLabel,
      draft: this.draft,
      scene: heavy.scene,
      // 只有模型/接入会让会话失效；内容改动不参与判断（工具实时读取）
      assetsStale: heavy.assetsStale,
      busy: this.generating,
      contextTokens: this.state === 'stopped' ? undefined : this.currentContextTokens(),
      contextWindow: this.state === 'stopped' ? undefined : this.contextWindow || undefined,
      live: this.liveActive,
      scope: this.activeScope,
      speakingPaused: this.speakingPaused,
      // 当前生效的自动响应白名单（引擎侧真值，播出中改节目配置后立刻反映在这里）
      enabledTriggerIds: heavy.enabledTriggerIds,
      allowLiveEvents: heavy.allowLiveEvents
    }
  }

  /** 当前上下文估算（tokens）：消息估算 + system/工具表固定开销；条数没变用缓存，生成中超 2 秒重估 */
  private currentContextTokens(): number {
    const messages = this.session?.state.messages
    if (!messages) return 0
    const stale = this.generating && Date.now() - this.contextCache.at > 2000
    if (this.contextCache.messagesLength !== messages.length || stale) {
      let tokens = this.contextOverhead
      try {
        tokens += estimateContextTokens(messages as readonly Message[]).tokens
      } catch {
        // 估算失败就给出已知开销，别影响状态广播
      }
      this.contextCache = { messagesLength: messages.length, tokens, at: Date.now() }
    }
    return this.contextCache.tokens
  }

  /** 打断当前这一轮生成（会话保留，下条指令照常来）；没在生成就是空操作 */
  stopGeneration(): void {
    // 工具也在跑（bash 命令等）：中断生成时一起掐掉，否则「暂停」停不住这一步
    killRunningCommands()
    this.session?.abort()
    // 中断不会有正常的收尾事件：思考/文本条目就地定稿，别让时间线卡在「思考中…」
    this.flushText()
    this.setGenerating(false)
  }

  private setGenerating(value: boolean): void {
    if (this.generating === value) return
    this.generating = value
    this.broadcast(this.status())
  }



  /**
   * 资产指纹分两层（热更新/冷重启的判据）：
   * brain = 导演模型配置 + 接入本身（换密钥/换模型/调窗口）——焊在 Agent 实例的 streamFn 闭包里，只能重开会话；
   * prompt = 音色/节目字段/剧本/导演手册——只进 system 消息，热替换首条消息即可生效。
   * 都不含音色（每条话术现算）：谁说话由本场配置与段落覆盖决定。
   */
  private brainFingerprint(): string {
    const cfg = this.storage.getConfig()
    const hasSeparateLive = Boolean(cfg.director.liveModelConnectionId && cfg.director.liveModel?.trim())
    const useLiveSlot = this.liveActive || this.activeScope === 'live'
    const activeConnId =
      useLiveSlot && hasSeparateLive ? cfg.director.liveModelConnectionId : cfg.director.modelConnectionId
    const connection = activeConnId ? this.storage.connectionGet(activeConnId) : null
    return fingerprint(
      JSON.stringify({
        director: cfg.director,
        liveSlot: hasSeparateLive ? useLiveSlot : false,
        connection: connection
          ? [connection.providerId, connection.models, connection.params, connection.modelContextWindows]
          : null
      })
    )
  }

  /**
   * 只有「脑子」会对不上：导演模型/接入焊在 Agent 实例上，换了一定要重开会话。
   * 内容（场次、稿子、手册、项目资料）**不再参与指纹判断**——它们由工具实时读取，
   * 改内容不会让会话失效、不会触发重载，也不会丢上下文。
   */
  assetsStale(): 'none' | 'brain' {
    if (this.sessionBrainFp === null) return 'none'
    return this.brainFingerprint() === this.sessionBrainFp ? 'none' : 'brain'
  }

  /** 换脑（模型/接入变了）：只能重开会话；内容变更不走这里 */
  async applyAssets(): Promise<'cold'> {
    await this.restart()
    return 'cold'
  }

  async stop(opts?: { skipSummarize?: boolean }): Promise<void> {
    const session = this.session
    if (session) {
      // 下播总结：开播过且有过对话就让导演自我复盘，写进场次摘要；纯写稿的会话不复盘
      if (!opts?.skipSummarize && this.exchanges > 0 && this.state === 'running' && this.liveActive) {
        await this.summarizeEpisode(session).catch(() => undefined)
      }
      // 关掉之前把会话存回本项目的存档，下次就位/切回来接着聊
      this.persistSession()
      try {
        session.abort()
      } catch {
        // 停止时 abort 失败不影响关闭
      }
    }
    if (this.statusTimer) {
      clearTimeout(this.statusTimer)
      this.statusTimer = null
    }
    this.session = null
    this.sessionBrainFp = null
    this.invalidateStatusHeavy()
    this.draft = ''
    this.lastComment = null
    this.generating = false
    // busy 也当场复位：旧 ask 的 finally 要等 prompt() 落地才清，abort 后它可能迟迟不 settle——
    // 不复位的话重启后每条导演指令都走 steer 分支，而 steer 在空闲会话上只排队不开跑，消息被吞
    this.busy = false
    this.programGate = null
    // 攒在收件箱里没送出/没处理的动态随会话一起清掉
    this.inbox.clear()
    // 停了就不再收尾当前这一轮（abort 后可能还有事件飘过来）
    this.clearTextTimers()
    // 但没封口的思考段落必须封口：渲染端的秒表靠 done 停表，不封口它会一直往上跑
    // （曾出现「思考过程 · 1018s」——那一轮被中断，entry 永远 done=false，秒表就跑了 17 分钟）
    this.finalizeThinking()
    this.texts.clear()
    this.currentMessageId = null
    this.lastTextMessageId = null
    this.turnFinalized = true
    this.compactionCardId = null
    this.compacting = false
    this.setState('stopped')
  }

  /** 启动导演会话。解析不出模型时抛清晰中文错误（UI 弹 toast + 引导去设置页）。
   *  restoredMessages：恢复用的历史消息；不传 = 读当前项目的会话存档（切项目接着聊）。 */
  async start(restoredMessages?: AgentMessage[]): Promise<void> {
    if (this.session) return
    // 大脑只看导演配置（设置 → 语言模型里那份）；直播导演域若配了独立极速模型则优先使用
    const directorCfg = this.storage.getConfig().director
    const resolved =
      this.liveActive || this.activeScope === 'live'
        ? resolveModelForLive(this.storage, directorCfg)
        : resolveModelForDirector(this.storage, directorCfg)
    this.setState('starting')
    try {
      this.session = await this.createSession(resolved, restoredMessages ?? this.restoredMessages())
    } catch (error) {
      this.setState('error', error instanceof Error ? error.message : String(error))
      throw error
    }
    // 冻结本场事件接线：由当前项目字段决定（开播装载时刷新；换项目不重启会话）
    this.refreshProgramGate()
    this.setState('running')
    this.exchanges = 0
    // 新一场总是从"能说话"开始（上一场可能是暂停状态停掉的）
    this.speakingPaused = false
    // 没有开场白触发器：开场由底稿 hook 段承担（按创作序第一个播）；0 就绪开播由引擎低水位续写现场顶
  }

  /**
   * 会话与时间线的归属键：**当前项目**（一个项目一份对话，切项目就是另一份上下文）。
   * 没打开项目时退化成全局 key——此时没有内容可归属，落库也只是空转。
   */
  /** 当前项目目录（bash 在这里执行，文件工具也以此为根；没打开项目 = null） */
  private currentProjectRoot(): string | null {
    const id = this.storage.getConfig().live.activeProgramId
    if (!id) return null
    return this.storage.projectRows().find((item) => item.id === id)?.path ?? null
  }

  /** 按会话域计算落库键：writer 沿用 programId，live 独立落在 `${programId}:live` */
  private scopeKey(scope: DirectorScope = this.activeScope): string {
    const base = this.storage.getConfig().live.activeProgramId || StorageService.DIRECTOR_SESSION_KEY
    return scope === 'live' ? `${base}:live` : base
  }

  private sessionKey(): string {
    return this.scopeKey(this.activeScope)
  }

  /** 在工作台 AI 编剧（writer）与直播台导演（live）之间无损切换会话 */
  async switchScope(scope: DirectorScope): Promise<void> {
    if (this.activeScope === scope) return
    if (this.liveActive && scope === 'writer') {
      throw new Error('正在直播中，先结束本场再使用工作台 AI 编剧')
    }
    if (this.session) {
      await this.stop({ skipSummarize: true })
    }
    this.activeScope = scope
    this.invalidateStatusHeavy()
  }

  /** 把当前会话的消息存进 DB（key = 当前项目；stop/每轮结束时都存，崩溃也丢不了多少）。
   *  线性消息数组直接 JSON——首位是 system 消息，恢复时剥掉换当前导演手册的。
   *  purpose 列只是存档时刻的开播态快照（live/prep），不再决定会话归属。 */
  private persistSession(): void {
    if (!this.session) return
    try {
      this.storage.saveProgramSession(
        this.sessionKey(),
        this.liveActive ? 'live' : 'prep',
        JSON.stringify(this.session.state.messages)
      )
    } catch (error) {
      console.error('[YunCast] 会话落库失败:', error)
    }
  }

  /** 当前项目上次存下的消息（没有 = 全新对话） */
  private restoredMessages(): AgentMessage[] | undefined {
    const saved = this.storage.loadProgramSession(this.sessionKey())
    if (!saved) return undefined
    try {
      const parsed = JSON.parse(saved.entries) as Record<string, unknown>[]
      if (!Array.isArray(parsed) || parsed.length === 0) return undefined
      let messages = parsed as AgentMessage[]
      // 剥掉首部 system 消息：恢复时让当前导演手册重新 prepend
      while (messages.length > 0 && (messages[0] as { role?: string }).role === 'system') {
        messages = messages.slice(1)
      }
      // 修剪尾部脏状态：上轮被强杀时末尾可能挂着 error/aborted 的 assistant 消息，带着它恢复没意义
      while (messages.length > 0) {
        const last = messages[messages.length - 1] as { role?: string; stopReason?: string }
        const dirty =
          last.role === 'assistant' && (last.stopReason === 'error' || last.stopReason === 'aborted')
        if (!dirty) break
        messages = messages.slice(0, -1)
      }
      return messages.length > 0 ? messages : undefined
    } catch {
      return undefined
    }
  }

  /**
   * 切项目：安静地换一份会话——没有旁白、不复盘，历史由新项目的存档恢复。
   * 项目内容变化不会走到这里：那是工具实时读取的事，不该刷新会话。
   */
  async switchProject(): Promise<void> {
    this.liveActive = false
    this.speakingPaused = false
    this.broadcastSessionId = null
    this.activeScope = 'writer'
    await this.stop({ skipSummarize: true })
    await this.start()
  }

  async restart(): Promise<void> {
    await this.stop()
    // stop 已把会话落库：start 默认读存档，带着历史重新就位（导演大脑/音色/剧本按当前值重组装）
    await this.start()
    // 给时间线补一条系统旁白：被打断的那轮不会再有条目落地，渲染层「正在生成回复中」
    // 靠第一条新条目收起——不发这条，重启前刚好发过消息的窗口会一直转圈
    this.emitNote('—— 已按新模型重开会话，历史对话从存档恢复 ——')
  }

  /**
   * /clear：清空全局会话——停掉活着的会话（不复盘、不存回），删掉存的会话记录和
   * 当前节目的对话时间线，渲染层 reset 清屏。下次说话导演从零就位（system prompt 重新组装，
   * 节目/剧本按当前值）。正在直播中不许清：AI 还在台上，清了上下文就断片。
   */
  async clearConversation(scope?: DirectorScope): Promise<{ ok: boolean; error?: string }> {
    const targetScope = scope ?? this.activeScope
    if (this.liveActive && targetScope === 'live') {
      return { ok: false, error: '正在直播中，不能清空直播导演会话——先停播再清' }
    }
    const key = this.scopeKey(targetScope)
    if (targetScope === this.activeScope && this.session) {
      await this.stop({ skipSummarize: true })
    }
    try {
      this.storage.deleteProgramSession(key)
      if (key) this.storage.timelineClear(key)
    } catch (error) {
      console.error('[YunCast] 清空会话落库失败:', error)
    }
    this.onDirectorTimeline?.({ type: 'reset', scope: targetScope, entries: [] })
    this.broadcast(this.status())
    if (targetScope === this.activeScope) {
      this.emitNote(
        targetScope === 'live'
          ? '—— 直播导演会话已清空，下次互动从零开始 ——'
          : '—— AI 编剧会话已清空，下次写稿从零开始 ——'
      )
    }
    return { ok: true }
  }


  /** 刷新事件接线（开播装载/开播配置保存时调：换节目不重启会话，接线跟着当前本场重新冻结） */
  refreshProgramGate(): void {
    this.programGate = this.gateNow()
    this.invalidateStatusHeavy()
  }

  /** 当前生效的事件接线（TriggerRuntime 也看它：触发器白名单/直播动态事件总闸） */
  currentProgramGate(): ProgramGate {
    return this.programGate ?? this.gateNow()
  }

  private gateNow(): ProgramGate {
    const program = this.script.getActive().program
    const session = program ? this.storage.sessionConfigLatest(program.id) : null
    return gateOf(session)
  }

  /** 评论入口（连接器）：画像照记、派不派由节目的事件接线决定；派的进直播间动态收件箱，回不回由主播定（docs/10 §5.3） */
  onComment(comment: LiveComment): void {
    if (!this.session || (this.state !== 'running' && this.state !== 'error')) return
    // 没开播不接评论：评论不存在也不该打断写稿/待命
    if (!this.liveActive) return
    // 暂停期间评论只进事件队列（EventBus 已记下），不进收件箱不派给 LLM（同 docs/07 §8.5 人工接管的处理）
    if (this.speakingPaused) return
    if (!this.currentProgramGate().allowLiveEvents) return
    this.inbox.push({
      connectorEventId: comment.id,
      kind: 'comment',
      author: comment.author,
      content: comment.content,
      profileHint: '观众'
    })
  }

  /**
   * 内容类触发器通知入口（docs/10 §5.4）：触发后不再直接派固定话术任务，
   * 统一进直播间动态收件箱（攒批/限速/防轰炸由收件箱管），回不回、怎么回由主播决定。
   * 安全类/纯控制类触发器不走这里（TriggerRuntime 的 tool 模式直连话术池，保留确定性操作）。
   */
  pushTriggerEvent(triggerName: string, text: string): void {
    if (!this.session || (this.state !== 'running' && this.state !== 'error')) return
    // 没开播不接触发器（这些是直播节拍，写稿/待命时别来打扰）
    if (!this.liveActive) return
    if (this.speakingPaused) return
    this.inbox.push({ kind: 'trigger', author: `触发器·${triggerName}`, content: text })
  }

  /** 收件箱 flush 出口：包上模板派给主播。主播处理完后用 mark_live_events 标记；不标 5 分钟后自然过期 */
  markLiveEvents(ids: string[], state: 'handled' | 'ignored'): string {
    return this.inbox.markEvents(ids, state)
  }

  /**
   * 收件箱批次送达：窗口期间会话停了/下播了/已暂停就整批退回 new（requeue）——
   * 事件不丢，暂停恢复/会话起来后由 notifyIdle 或新事件补排；退回不主动排唤醒，暂停期间不会自旋叫醒。
   */
  /** 上一次自动插播「评论反应垫词」的时间戳（45 秒冷却，防刷屏） */
  private lastReactionFillerAt = 0
  private reactionFillerIdx = 0

  private static readonly REACTION_FILLERS = [
    '诶我看看评论区哈。',
    '这个问题问得挺好。',
    '稍等我瞄一眼弹幕。',
    '诶刚好有朋友问到这个。'
  ]

  /** 收到评论批次且当前空闲/快冷场时，插一条极短可缓存垫词盖掉 LLM 思考延迟 */
  private maybeInsertReactionFiller(events: LiveInboxEvent[]): void {
    const hasComment = events.some((e) => e.kind === 'comment')
    if (!hasComment) return
    const now = Date.now()
    if (now - this.lastReactionFillerAt < 45_000) return
    const poolStatus = this.pool.getStatus()
    // 队列里已有待播插播或正在正常播长内容时，不打扰节奏；只在接近空窗或空闲时秒接垫词
    if (poolStatus.byLane.next > 0 || poolStatus.byLane.interrupt > 0) return
    if (poolStatus.playing && poolStatus.active > 0) return
    const programId = this.storage.getConfig().live.activeProgramId
    const voiceId = programId ? (this.storage.sessionConfigLatest(programId)?.voiceId ?? '').trim() : ''
    if (!voiceId) return
    const phrase =
      AgentService.REACTION_FILLERS[this.reactionFillerIdx++ % AgentService.REACTION_FILLERS.length]
    this.lastReactionFillerAt = now
    try {
      this.pool.insertNext({
        text: phrase,
        voiceId,
        sourceAgentId: 'anchor',
        sourceKind: 'reply'
      })
    } catch {
      // 垫词失败静默，不影响正式回复
    }
  }

  private deliverInboxBatch(batchText: string, events: LiveInboxEvent[]): void {
    if (
      !this.session ||
      (this.state !== 'running' && this.state !== 'error') ||
      !this.liveActive ||
      this.speakingPaused
    ) {
      this.inbox.requeue(events)
      return
    }
    // 批次里最后一条评论更新 lastComment：insert_next 挂 replyTo 用
    const lastCommentEvent = [...events].reverse().find((e) => e.kind === 'comment')
    if (lastCommentEvent) {
      this.lastComment = {
        id: lastCommentEvent.connectorEventId ?? lastCommentEvent.id,
        author: lastCommentEvent.author,
        content: lastCommentEvent.content,
        ts: lastCommentEvent.receivedAt
      }
    }
    this.maybeInsertReactionFiller(events)
    void this.ask(this.prompts.render('user.live_batch', { events: batchText }))
  }

  /**
   * 节目整轮播完（本场 endMode=stop）的收尾通知：播出循环的决策点（index.ts pool.empty）调。
   * 以系统通知口吻派给主播——说完 closer/道别这场就收播；暂停中说不出话就不派（兜底定时器会收）。
   */
  notifyProgramFinished(): void {
    if (!this.session || (this.state !== 'running' && this.state !== 'error')) return
    if (!this.liveActive || this.speakingPaused) return
    this.deliver(this.prompts.render('user.program_finish'), 'task')
  }

  /** 实际投递：导演指令绕过暂停检查走这里，其余的入口统一先过暂停闸门 */
  private deliver(text: string, mode: 'steer' | 'task', images?: ImageContent[]): void {
    if (!this.session || (this.state !== 'running' && this.state !== 'error')) return
    if (mode === 'steer' && this.busy) {
      try {
        this.session.steer({ role: 'user', content: text, timestamp: Date.now() } as AgentMessage)
      } catch (error) {
        console.error('[YunCast] steer 失败:', error)
      }
      return
    }
    void this.ask(text, images)
  }

  /**
   * 导演指令入口（docs/07 §8.8）：最高优先级，生成中就 steer 插队，空闲直接派。
   * 暂停期间照常送达（不然喊不出「继续」）；执行过程与结果由对话时间线照事件流原样呈现。
   * images：导演随消息附的图（模型没开多模态时丢弃图片、文本照送并附说明）
   */
  directorSay(text: string, images?: ImageContent[]): void {
    if (!this.session || (this.state !== 'running' && this.state !== 'error')) {
      throw new Error('直播还没启动：先在直播台启动节目')
    }
    let payload = this.prompts.render('user.director_wrap', { text })
    let pics = images?.length ? images : undefined
    if (pics && !this.visionCapable) {
      payload += '\n[导演附了图片，但当前模型没开多模态，看不到——需要到接入的模型行「高级」里打开]'
      pics = undefined
    }
    this.deliver(payload, 'steer', pics)
  }

  /**
   * 导演对话入口（直播台输入框）：全局单会话——选中节目就能聊，没会话时先把导演
   * 就位（上下文齐备、播出通道关着）；已有会话直接投递。换节目不重启：
   * 新任务是同一会话里的下一条指令，资产变更由 assetsStale 提示手动重启。
   */
  async chat(text: string, images?: ImageContent[], scope?: DirectorScope): Promise<void> {
    if (scope) await this.switchScope(scope)
    await this.ensureSession()
    this.directorSay(text, images)
  }

  /** 时间线系统提示（切换音色/节目等）：以一段文本条目上屏，不走 LLM */
  private emitNote(text: string): void {
    this.emitTimeline({
      turnId: this.turnId,
      entry: { type: 'text', id: `note-${Date.now()}`, text, final: false }
    })
  }

  /** 时间线错误卡片：把 LLM / 运行时失败如实推给对话面板，不再静默吞掉 */
  private emitError(raw: string): void {
    const { friendly, detail } = translateError(raw)
    const id = `err-${Date.now()}-${randomUUID().slice(0, 6)}`
    this.emitTimeline({
      turnId: this.turnId,
      entry: {
        type: 'error',
        id,
        message: friendly || '模型调用失败，请检查模型配置或网络后重试',
        ...(detail && detail !== friendly ? { detail: detail.slice(0, 600) } : {})
      }
    })
  }

  /**
   * 引擎低水位自动续写（rolling 专属，index.ts 的 pool.low 策略分支调）：
   * 水位信号直达主播，不依赖触发器勾选；导演随时可以在对话里人工叫写。
   * 暂停中不叫——没人听的时候写稿是白烧 token；冷却由调用方管。
   */
  notifyLowWater(remaining: number): void {
    if (!this.session || (this.state !== 'running' && this.state !== 'error')) return
    if (!this.liveActive || this.speakingPaused) return
    // 现场续写也算写稿：参数跟着这轮任务走（system prompt 里没有这些值）
    const programId = this.storage.getConfig().live.activeProgramId
    const params = programId ? this.storedBriefParams(programId) : {}
    const note = describeDraftParams(params)
    const dna = programId ? this.storage.sessionConfigLatest(programId)?.styleDna?.trim() : ''
    const dnaNote = dna ? `\n参考音频说话风格 DNA（务必贴合口吻、口癖与断句节奏）：\n${dna}` : ''
    this.deliver(
      `${this.prompts.render('user.low_water', { remaining })}\n\n（系统：本场写稿参数——${note}。续写按这份参数来${dnaNote}）`,
      'task'
    )
  }

  /**
   * 时间线条目出口：先按节目落库（ChatEntry 形状，切节目/刷新/重启后整段恢复），再广播给渲染层。
   * 落库失败不影响直播。
   */
  private emitTimeline(event: DirectorTimelineEvent): void {
    const programId = this.sessionKey()
    // 条目原样落库并广播
    const stamped = event.entry as DirectorTimelineEntry
    if (programId) {
      const entry = stamped
      const ts = Date.now()
      const chat: ChatEntry =
        entry.type === 'text'
          ? { type: 'text', id: entry.id, ts, text: entry.text, final: entry.final ?? false, turnId: event.turnId }
          : entry.type === 'thinking'
            ? {
                type: 'thinking',
                id: entry.id,
                ts,
                turnId: event.turnId,
                text: entry.text,
                done: entry.done ?? false,
                // 权威时长要落库：恢复出来的条目 ts 是"结束时刻"，拿它反推不出真实思考了多久
                ...(entry.durationMs === undefined ? {} : { durationMs: entry.durationMs }),
              }
            : entry.type === 'ask'
              ? { type: 'ask', id: entry.id, ts, message: entry.message }
              : entry.type === 'error'
                ? {
                    type: 'error',
                    id: entry.id,
                    ts,
                    turnId: event.turnId,
                    message: entry.message,
                    ...(entry.detail ? { detail: entry.detail } : {})
                  }
                : {
                  type: 'tool',
                  id: entry.id,
                  ts,
                  turnId: event.turnId,
                  name: entry.name,
                  args: entry.args,
                  status: entry.status,
                  result: entry.result,
                  durationMs: entry.durationMs,
                }
      // 流式增量刻度不落库：库里的行必须是全文，等定稿（final/done）那次再写，
      // 顺带把"每 60ms 一次 UPSERT 整段文本"也去掉（长回复时这是笔不小的写放大）
      const isDeltaTick = 'append' in entry && entry.append === true
      if (!isDeltaTick) {
        try {
          this.storage.timelineAppend(programId, entry.id, event.turnId, ts, JSON.stringify(chat))
        } catch {
          // 落库失败静默：时间线只是记录，不能反过来影响主播
        }
      }
    }
    this.onDirectorTimeline?.({ turnId: event.turnId, scope: this.activeScope, entry: stamped })
  }

  /** 选中场次即就位：不等第一句话就建会话（上下文仪表从这一刻就有读数；建会话不调 LLM，零成本） */
  async warmupSession(): Promise<void> {
    await this.ensureSession()
  }

  /** 导演就位（无会话时）：导演大脑 + 音色 + 选中节目的上下文，恢复全局会话存下的对话（没有就新起） */
  private async ensureSession(): Promise<void> {
    if (this.session) return
    const programId = this.storage.getConfig().live.activeProgramId
    const program = programId ? this.storage.programList().find((p) => p.id === programId) : null
    if (!program) throw new Error('先在上方选一个节目：导演需要知道要准备哪场，才有上下文')
    this.script.setActiveProgram(program.id)
    await this.start(this.restoredMessages())
  }

  /**
   * 写稿（直播前）：导演给当前节目写底稿——同一份全局会话，区别只在开播态：
   * 没开播时播出通道关着，产出只走 write_bits 进底稿库。切到目标节目（没开播，安全），
   * 没会话就就位，然后派写稿任务书；直播中拒绝。
   */
  async startDrafting(programId: string, params?: DraftBriefParams): Promise<void> {
    const program = this.storage.programList().find((p) => p.id === programId)
    if (!program) throw new Error('剧本不存在')
    // 无限生成的本场没有底稿概念：不进写稿模式，给一句能照做的提示（备料走知识库）
    const session = this.storage.sessionConfigLatest(programId)
    if (session?.contentSource === 'infinite') {
      throw new Error(`「${program.name}」这一场是边播边无限生成，不需要底稿；要备料可以让我把内容直接存进知识库`)
    }
    if (this.liveActive) {
      throw new Error('正在直播：写稿先下播，或者在直播台里直接指令导演改稿')
    }
    await this.switchScope('writer')
    // 切到目标节目：写稿工具的默认目标就是它；事件接线跟着刷新（没开播，换了也没人在播）
    this.script.setActiveProgram(program.id)
    this.refreshProgramGate()
    await this.ensureSession()
    // 写稿必须有准头：刚换了节目/改过音色，旧会话的 system prompt 里还是上一套
    // → 先把资产应用上：文本层热替换（不打断），脑层变了才重开会话
    if (this.assetsStale() !== 'none') await this.applyAssets()
    const brief = this.script.getScript(program.id)
    if (!brief) throw new Error('编排读取失败')
    this.directorSay(this.composeDraftBrief(brief, params ?? this.storedBriefParams(program.id)))
  }

  /** 界面没传参数时的兜底：本场最近一次保存的配置（语言/风格/形态/收尾都在里面） */
  private storedBriefParams(programId: string): DraftBriefParams {
    const session = this.storage.sessionConfigLatest(programId)
    if (!session) return {}
    return {
      language: session.language,
      instruction: session.instruction,
      contentType: session.contentType,
      endMode: session.endMode
    }
  }

  /**
   * 本次写作参数（语言/形态/风格/收尾）：**每次写稿/改稿都带一份当前值**。
   * system prompt 只放宏观（节目、场次、播出方式），不存这些值——它在会话出生时组装一次，
   * 用户中途切语言旧会话看不到；参数随任务书走，切项目、切语言后下一次写稿一定按新的来。
   */
  private draftParamsBlock(params: DraftBriefParams): string {
    const language = params.language ?? 'auto'
    const isChinese = language === 'auto' || language === 'Chinese'
    const languageRule = isChinese
      ? '- 正文语言：中文口语（draft_write / draft_add 无需重复填写 textZh）'
      : `- 正文（含 speak 的台词）必须用${PROGRAM_LANGUAGE_LABELS[language]}写，标点也用该语言的标点；中文对照放 textZh`
    return (
      `\n\n# 本次写作参数（以这里为准：与旧记忆不一致时按这里改）\n` +
      `- ${describeDraftParams(params)}\n` +
      `${languageRule}`
    )
  }

  /** 写稿任务书：拼入当前场次、项目简介、可用参考资料概览与本场写作参数 */
  private composeDraftBrief(script: Script, params: DraftBriefParams): string {
    const program = this.script.getActive().program
    const scenes =
      script.scenes.length === 0
        ? '  （还没有场次——按主题用 scene_create 建 1~3 个自然段落再分批写）'
        : script.scenes
            .map(
              (scene, i) =>
                `  ${i + 1}. 「${scene.title}」（sceneId=${scene.id}，约 ${scene.estDurationMin} 分钟）` +
                `目标：${scene.goal}；要点：${scene.keyPoints.replace(/\n/g, '；')}`
            )
            .join('\n')
    const materials = this.knowledge.listMaterials()
    const files = this.knowledge.listFiles()
    const materialLines: string[] = []
    if (materials.length > 0) {
      materialLines.push(
        `- 知识条目（${materials.length} 条，可用 material_read / price_check 读全文）：` +
          materials.slice(0, 8).map((m) => `${m.name}${m.kind === 'product' && m.price > 0 ? `(¥${m.price})` : ''}`).join('、')
      )
    }
    if (files.length > 0) {
      materialLines.push(
        `- 参考资料文件（${files.length} 份，可用 knowledge_search 检索）：` +
          files.slice(0, 8).map((f) => f.name).join('、')
      )
    }
    const session = program ? this.storage.sessionConfigLatest(program.id) : null
    const castNames = Object.keys(session?.speakerVoices ?? {})
      .map((s) => s.trim())
      .filter(Boolean)
    const isMultiCast =
      castNames.length > 0 || params.contentType === 'conversation' || params.contentType === 'roleplay'
    const castBlock = isMultiCast
      ? `\n# 本场多角色分工（写稿必须严格对齐以下角色名）\n` +
        `- 主讲（默认声音，speaker 留空或写「主讲」）\n` +
        (castNames.length > 0
          ? castNames.map((name) => `- ${name}（已配置独立声音槽位，调 draft_write / draft_add 时 speaker 严格写「${name}」）`).join('\n')
          : '- 搭档（双人/多人对谈请交替使用「主讲」与「搭档」并填好 speaker 字段）') +
        `\n- 规则：不同角色交替接话、自然抢话/捧哏/提问，每段写清楚 speaker 字段，系统会自动按角色名匹配对应音色。`
      : ''
    const briefContext = [
      program?.theme?.trim() ? `\n# 本场主题要求\n${program.theme.trim()}` : '',
      castBlock,
      session?.styleDna?.trim()
        ? `\n# 【必须严格模仿】参考音频说话风格 DNA\n${session.styleDna.trim()}\n- 写作硬要求：每一段台本都必须贴合以上说话基调、句长与停顿节奏，并自然穿插上述口癖/衔接词（每 2~3 段自然点缀 1 处，不要生硬重复）。`
        : '',
      materialLines.length > 0 ? `\n# 已上传参考资料\n${materialLines.join('\n')}` : ''
    ]
      .filter(Boolean)
      .join('\n')
    return this.prompts.render('user.draft_brief', { scenes }) + briefContext + this.draftParamsBlock(params)
  }

  /**
   * 单卡一键口语润色（不污染导演对话历史）：
   * 复用导演大脑发一次轻量单轮改写请求，保持价格/参数事实不动，返回改写后文本并直接存回底稿。
   */
  async polishDraftUnit(
    unitId: string,
    mode: 'oral' | 'casual' | 'concise' | 'pause'
  ): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
    const unit = this.storage.draftUnitGet(unitId)
    if (!unit) return { ok: false, error: '底稿不存在' }
    const resolved = resolveModelForDirector(this.storage, this.storage.getConfig().director)
    const { model, apiKey } = await prepareLlmModel(resolved)
    const session = this.storage.sessionConfigLatest(unit.programId)
    const styleDna = session?.styleDna?.trim()
    const goalMap: Record<typeof mode, string> = {
      oral: '把这段话改得更像真人在自然口播：彻底去掉书面腔和 AI 味，拆成 8~18 字的自然短气口，保留全部真实信息与数字，不编造新事实。',
      casual: '把这段话改得更松弛、更像和熟人朋友面对面闲聊：自然融入一两处生活化口语衔接（如「说白了」「你看啊」「讲真」），不端着不喊麦，保留全部事实与价格。',
      concise: '把这段话精简得更利落紧凑：删掉车轱辘话、铺垫废话和空洞形容词，字数压缩 25%~35%，保留核心信息与真实画面感。',
      pause: '在保持原意不变的前提下，调整断句节奏并在关键换气/转折处点缀 2~3 个自然停顿标记（如 <pause>500</pause>），必要时仅在 1 处真正情绪转折点加 <cot text=语气>句子</cot>，别硬塞。'
    }
    const systemPrompt =
      '你是资深中文口播与播客台本润色编辑。只输出改写后的最终口播正文，不要解释、不要加引号、不要加标题或前缀。严禁篡改原稿中的任何价格、参数、优惠数字。'
    const userPrompt =
      `润色目标：${goalMap[mode]}\n` +
      (styleDna ? `\n参考说话风格 DNA：\n${styleDna}\n` : '') +
      `\n原稿：\n${unit.text}`

    const stream = streamLlmModel(
      model as Model<LlmApi>,
      normalizeContext({
        systemPrompt,
        messages: [{ role: 'user', content: [{ type: 'text', text: userPrompt }], timestamp: Date.now() }]
      }),
      { apiKey, timeoutMs: 30_000, maxRetries: 1 }
    )
    let out = ''
    for await (const ev of stream) {
      if (ev.type === 'text_delta') out += ev.delta
    }
    const finalMsg = await stream.result()
    if (finalMsg.stopReason === 'error') {
      const detail = finalMsg.errorMessage || '模型调用失败'
      return { ok: false, error: translateError(detail).friendly }
    }
    if (!out.trim()) {
      out = finalMsg.content.map((part) => (part.type === 'text' ? part.text : '')).join('')
    }
    const cleaned = out.trim().replace(/^["'“”「」]+|["'“”「」]+$/g, '').trim()
    if (!cleaned) return { ok: false, error: '润色结果为空，请重试' }
    this.draftUnits.save(
      {
        programId: unit.programId,
        sceneId: unit.sceneId,
        variantIdx: unit.variantIdx,
        seq: unit.seq,
        text: cleaned,
        textZh: session?.language === 'Chinese' || session?.language === 'auto' ? cleaned : unit.textZh,
        bitType: unit.bitType,
        delivery: unit.delivery,
        rate: unit.rate,
        pitch: unit.pitch,
        pauseAfterMs: unit.pauseAfterMs,
        voiceId: unit.voiceId,
        speaker: unit.speaker,
        source: unit.source,
        sources: unit.sources
      },
      unit.id
    )
    return { ok: true, text: cleaned }
  }

  /**
   * 单卡原地 AI 改写预览（不立即落库、不污染导演对话历史）：
   * 带上紧邻前后各 1 段上下文 + 本场 Style DNA + 自由改写指令，返回候选文本供前端红绿 Diff 预览，
   * 用户点「接受」后再正式保存并重合成。
   */
  async rewriteDraftUnit(
    unitId: string,
    instruction: string
  ): Promise<{ ok: true; text: string; textZh?: string } | { ok: false; error: string }> {
    const promptGoal = instruction.trim()
    if (!promptGoal) return { ok: false, error: '先写一句改写要求' }
    const unit = this.storage.draftUnitGet(unitId)
    if (!unit) return { ok: false, error: '底稿不存在' }
    const resolved = resolveModelForDirector(this.storage, this.storage.getConfig().director)
    const { model, apiKey } = await prepareLlmModel(resolved)
    const session = this.storage.sessionConfigLatest(unit.programId)
    const styleDna = session?.styleDna?.trim()
    const isCrossBorder = Boolean(
      session?.language && session.language !== 'auto' && session.language !== 'Chinese'
    )

    const all = this.storage.draftUnitList(unit.programId)
    const idx = all.findIndex((item) => item.id === unit.id)
    const prevText = idx > 0 ? all[idx - 1].text.trim().slice(-120) : ''
    const nextText = idx >= 0 && idx < all.length - 1 ? all[idx + 1].text.trim().slice(0, 120) : ''

    const systemPrompt = isCrossBorder
      ? `你是资深跨境直播口播编辑。严格按要求改写指定段落，播报语言保持 ${session?.language}。只输出一个 JSON 对象（不要代码块、不要解释）：{"text":"改写后的外语播报正文","textZh":"对应中文对照翻译"}。严禁篡改原稿中的任何价格、参数、优惠数字。`
      : '你是资深中文直播口播与播客台本编辑。严格按用户指令改写这段台词：6~14 字自然短气口，禁用分号/冒号与播音腔，严禁篡改任何价格、参数、优惠数字。只输出改写后的最终口播正文，不要解释、不要加引号、不要加标题或前缀。'

    const userPrompt =
      `改写指令：${promptGoal}\n` +
      (styleDna ? `\n参考说话风格 DNA：\n${styleDna}\n` : '') +
      (prevText ? `\n前一段语境（仅供衔接，不要重写）：${prevText}` : '') +
      (nextText ? `\n后一段语境（仅供衔接，不要重写）：${nextText}` : '') +
      `\n\n待改写原稿：\n${unit.text}`

    const stream = streamLlmModel(
      model as Model<LlmApi>,
      normalizeContext({
        systemPrompt,
        messages: [{ role: 'user', content: [{ type: 'text', text: userPrompt }], timestamp: Date.now() }]
      }),
      { apiKey, timeoutMs: 30_000, maxRetries: 1 }
    )
    let out = ''
    for await (const ev of stream) {
      if (ev.type === 'text_delta') out += ev.delta
    }
    const finalMsg = await stream.result()
    if (finalMsg.stopReason === 'error') {
      return { ok: false, error: translateError(finalMsg.errorMessage || '模型调用失败').friendly }
    }
    if (!out.trim()) {
      out = finalMsg.content.map((part) => (part.type === 'text' ? part.text : '')).join('')
    }
    const raw = out.trim()
    if (!raw) return { ok: false, error: '改写结果为空，请重试' }

    if (isCrossBorder) {
      const start = raw.indexOf('{')
      const end = raw.lastIndexOf('}')
      if (start >= 0 && end > start) {
        try {
          const parsed = JSON.parse(raw.slice(start, end + 1)) as { text?: string; textZh?: string }
          const text = String(parsed.text ?? '').trim()
          const textZh = String(parsed.textZh ?? '').trim() || undefined
          if (text) return { ok: true, text, textZh }
        } catch {
          // fall through to plain text
        }
      }
    }
    const cleaned = raw.replace(/^["'“”「」]+|["'“”「」]+$/g, '').trim()
    if (!cleaned) return { ok: false, error: '改写结果为空，请重试' }
    return { ok: true, text: cleaned }
  }


  /** 急停（配合 renderer 停播放 + 清池）：停会话即可，池由调用方清 */
  async panic(): Promise<void> {
    await this.stop()
  }

  /** 场景推进后广播状态（提词器「当前场景」刷新） */
  notifySceneChanged(): void {
    this.broadcast(this.status())
  }

  /** 系统旁白上对话时间线（emergency_stop 等系统控制工具执行后通知导演用） */
  notifyTimeline(text: string): void {
    this.emitNote(text)
  }

  /** 会话绑定信息（系统控制工具的删除保护用）：无会话返回 null；purpose 由开播态派生 */
  sessionInfo(): { programId: string; purpose: 'live' | 'prep' } | null {
    if (!this.session) return null
    return {
      programId: this.storage.getConfig().live.activeProgramId,
      purpose: this.liveActive ? 'live' : 'prep'
    }
  }

  // ---------- 对话时间线（docs/09 §11：照事件流原样渲染，不做二次解释） ----------

  /**
   * 新一轮（agent_start）：一次派给主播的任务 = 一轮，含中间文本 + 多轮工具调用 + 最终回复。
   * turnId 形如 turn-m3k9x2-3（runId-序号），本轮内每条 assistant 消息形如 turn-m3k9x2-3-msg-1。
   */
  private beginTurn(): void {
    this.clearTextTimers()
    // 上一轮若有没封口的思考段落，先按 done 封掉再清（清了就再也没机会封口 → 渲染端秒表失控）
    this.finalizeThinking()
    this.texts.clear()
    this.thinkings.clear()
    this.turnSeq += 1
    this.msgSeq = 0
    this.turnId = `turn-${this.runId}-${this.turnSeq}`
    this.currentMessageId = null
    this.lastTextMessageId = null
    this.turnFinalized = false
  }

  /** 一条 assistant 消息开始：给它一个 id，后续 text_delta 都累加到它名下 */
  private beginMessage(): void {
    this.msgSeq += 1
    const id = `${this.turnId}-msg-${this.msgSeq}`
    this.currentMessageId = id
    this.texts.set(id, { turnId: this.turnId, text: '', sent: '', finalSent: false })
  }

  /** 累积 text_delta。节流推全文快照——渲染层按 id 覆盖，所以中间文本不会跳成多条 */
  private appendText(delta: string): void {
    const id = this.currentMessageId
    const state = id ? this.texts.get(id) : undefined
    if (!id || !state) return
    state.text += delta
    if (state.text.trim()) this.lastTextMessageId = id
    this.emitText(id)
  }

  /**
   * 推一条文本条目（同一 id 反复推，渲染层按 id upsert）。
   * 节流 ≥60ms；final 与 force 绕过节流，保证收尾那次一定送出去。
   */
  private emitText(id: string, final = false, force = false): void {
    const state = this.texts.get(id)
    if (!state) return
    if (state.finalSent) return
    if (!final && state.sent === state.text) return
    const elapsed = Date.now() - this.lastTextEmitAt
    if (!final && !force && elapsed < TEXT_THROTTLE_MS) {
      if (!state.timer) {
        const timer = setTimeout(() => {
          state.timer = undefined
          this.emitText(id, false, true)
        }, TEXT_THROTTLE_MS - elapsed)
        timer.unref?.()
        state.timer = timer
      }
      return
    }
    if (state.timer) {
      clearTimeout(state.timer)
      state.timer = undefined
    }
    this.lastTextEmitAt = Date.now()
    // 增量：中间刻度只发新增片段（渲染层累加），定稿那次发全文兜底对账——
    // 每 60ms 重发整段的字节数对长回复是平方级，增量后是线性
    const delta = state.text.slice(state.sent.length)
    state.sent = state.text
    if (final) state.finalSent = true
    this.emitTimeline({
      turnId: state.turnId,
      entry: { type: 'text', id, text: final ? state.text : delta, append: !final, ...(final ? { final: true } : {}) }
    })
  }

  /** 累积 thinking_delta（按消息 id 归入「思考过程」条目），节流同文本 */
  private appendThinking(delta: string): void {
    const id = this.currentMessageId
    if (!id) return
    const entryId = `th-${id}`
    let state = this.thinkings.get(entryId)
    if (!state) {
      // startedAt：思考真正开始的时刻。渲染层不能拿"落库的 ts"当开始时间——
      // 增量推送后只有定稿那次落库，库里的 ts 是"结束时刻"，恢复出来当开始用会算出天文数字
      state = { turnId: this.turnId, text: '', sent: '', done: false, startedAt: Date.now() }
      this.thinkings.set(entryId, state)
    }
    state.text += delta
    this.emitThinking(entryId)
  }

  /** 推一条思考条目（同一 id 反复推，渲染层按 id upsert）；节流 ≥60ms 与文本共用节拍 */
  private emitThinking(entryId: string, force = false): void {
    const state = this.thinkings.get(entryId)
    if (!state) return
    if (!force && !state.done && state.sent === state.text) return
    const elapsed = Date.now() - this.lastTextEmitAt
    if (!force && elapsed < TEXT_THROTTLE_MS) {
      if (!state.timer) {
        const timer = setTimeout(() => {
          state.timer = undefined
          this.emitThinking(entryId, true)
        }, TEXT_THROTTLE_MS - elapsed)
        timer.unref?.()
        state.timer = timer
      }
      return
    }
    if (state.timer) {
      clearTimeout(state.timer)
      state.timer = undefined
    }
    this.lastTextEmitAt = Date.now()
    // 与文本同理：中间刻度发增量，定稿（done）那次发全文
    const delta = state.text.slice(state.sent.length)
    state.sent = state.text
    this.emitTimeline({
      turnId: this.turnId,
      entry: {
        type: 'thinking',
        id: entryId,
        text: state.done ? state.text : delta,
        append: !state.done,
        ...(state.done ? { done: true, durationMs: Date.now() - state.startedAt } : {})
      }
    })
  }

  /** 思考收尾：这条消息的思考段落标 done（渲染层收成可折叠的一行） */
  private finalizeThinking(): void {
    for (const [entryId, state] of this.thinkings) {
      if (state.done || !state.text.trim()) continue
      state.done = true
      this.emitThinking(entryId, true)
    }
  }

  /** 一轮结束前把没推完的最后一段文本补上（节流可能还压着一段） */
  private flushText(): void {
    const id = this.currentMessageId
    if (id) this.emitText(id, false, true)
    // 思考段落跟着文本一起收尾：这条消息的输出阶段切换时，思考就定稿了
    this.finalizeThinking()
  }

  /**
   * 本轮收尾：最后一条有正文的 assistant 消息就是最终回复。
   * 标在 agent_end（整轮真正结束）而不是 turn_end——带工具调用的一轮里有好几个 turn_end，
   * 那样会把每个工具轮次的中间文本都标成"最终回复"，出好几个气泡。
   */
  private finalizeTurn(): void {
    const id = this.lastTextMessageId
    if (!id || this.turnFinalized) return
    const state = this.texts.get(id)
    if (!state?.text.trim()) return
    this.turnFinalized = true
    this.emitText(id, true, true)
  }

  /** 工具开始：发一张"运行中"的工具卡片（按 toolCallId 更新，不追加新条目） */
  private startTool(toolCallId: string, toolName: string, args: unknown): void {
    if (toolName === 'ask_director') return
    this.emitTimeline({
      turnId: this.turnId,
      entry: {
        type: 'tool',
        id: toolCallId,
        name: toolName,
        args: oneLine(args, TOOL_ARGS_MAX),
        status: 'running'
      }
    })
  }

  /** 工具结束：同 id 更新状态与结果摘要 */
  private endTool(
    toolCallId: string,
    toolName: string,
    result: unknown,
    isError: boolean,
    durationMs?: number
  ): void {
    if (toolName === 'ask_director') return
    this.emitTimeline({
      turnId: this.turnId,
      entry: {
        type: 'tool',
        id: toolCallId,
        name: toolName,
        status: isError ? 'error' : 'ok',
        result: oneLine(result, TOOL_RESULT_MAX),
        isError,
        ...(durationMs === undefined ? {} : { durationMs })
      }
    })
  }

  private clearTextTimers(): void {
    for (const state of this.texts.values()) {
      if (state.timer) clearTimeout(state.timer)
      state.timer = undefined
    }
  }

  // ---------- 内部 ----------

  private setState(state: AgentStatus['state'], error?: string): void {
    this.state = state
    this.error = error
    if (state !== 'running') this.draft = ''
    this.invalidateStatusHeavy()
    this.broadcast(this.status())
  }

  /** 当前场景上下文前缀：每次派话带上，让主播知道讲到哪了 */
  private scenePrefix(): string {
    const current = this.script.currentScene()
    if (!current) return ''
    const { scene, index, total } = current
    return this.prompts.render('user.scene_prefix', {
      title: scene.title,
      index: index + 1,
      total,
      goal: scene.goal,
      keyPoints: scene.keyPoints
    })
  }

  /** 给主播派一句话：生成中走 steer 插队，空闲走 prompt；失败记状态不崩溃 */
  private async ask(text: string, images?: ImageContent[]): Promise<void> {
    const session = this.session
    if (!session) return
    const full = this.scenePrefix() + text
    try {
      if (this.busy) {
        // steer 只接受文本：有图时等这轮生成完再派（图中说明已让主播知道）
        session.steer({ role: 'user', content: full, timestamp: Date.now() } as AgentMessage)
        return
      }
      this.busy = true
      this.exchanges += 1
      await session.prompt(full, images?.length ? images : undefined)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      // 导演按了停止（abort）：不是故障，不进 error 态
      if (!/abort/i.test(message)) {
        const translated = translateError(message)
        console.error('[YunCast] 主播 Agent 调用失败:', message)
        this.emitError(message)
        this.setState('error', translated.friendly)
        // 会话还活着就留着重试（下一条评论/触发器会再试），不要一报错就死透
      }
    } finally {
      this.busy = false
      // 兜底清零 generating：异常若发生在 agent_start 之前或 agent_end 未触发，UI 不能卡死在转圈
      this.setGenerating(false)
    }
  }

  /** 下播总结：让导演自我复盘本场亮点/高频问题，写进场次的 summary 字段。失败静默，不挡下播。 */
  private async summarizeEpisode(session: Agent): Promise<void> {
    await Promise.race([
      (async () => {
        await session.waitForIdle()
        await session.prompt(this.prompts.render('user.episode_summary'))
      })(),
      new Promise((_, reject) => setTimeout(() => reject(new Error('总结超时')), 30_000))
    ])
    const summary = lastAssistantText(session.state.messages)?.trim()
    // 场次 id 开播时由 ProgramPlaybackService 写入；没开播过的会话不复盘（stop 入口已按开播态过滤）
    if (summary && this.broadcastSessionId) this.storage.sessionSetSummary(this.broadcastSessionId, summary)
  }

  /** 主播请示（ask_director）：高亮卡片走对话时间线单通道（与文本/工具同路，切场/重启后还在）；不阻塞直播（docs/07 §8.8.6 ④） */
  private handleDirectorAsk(ask: {
    text: string
    options: string[]
    timeoutSec: number
    defaultAction?: string
  }): void {
    const message: DirectorMessage = {
      id: `dm-${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      ts: Date.now(),
      kind: 'ask',
      text: ask.text,
      options: ask.options,
      timeoutSec: ask.timeoutSec,
      defaultAction: ask.defaultAction
    }
    this.emitTimeline({ turnId: this.turnId, entry: { type: 'ask', id: message.id, message } })
  }

  // ---------- 用量采集（数据页用量看板） ----------

  /**
   * 一次 LLM 请求落库：pi-ai 的 AssistantMessage 自带服务商回报的真实 usage（completions
   * 通道已请求 stream_options.include_usage；responses 通道从 response.usage 映射，含缓存命中），
   * 直接记；没拿到 usage（全 0）时按输出文本字符数/4 估算并标 estimated。
   * 纯失败的请求（error 且无正文）不记。cost 恒为 null（用量看板只统计用量，不折算金额）。落库失败静默，不影响直播。
   */
  private recordUsage(kind: UsageKind, message: AssistantMessage): void {
    try {
      const usage = message.usage
      const real =
        usage && (usage.input > 0 || usage.output > 0 || usage.cacheRead > 0 || usage.cacheWrite > 0)
      let inputTokens = 0
      let outputTokens = 0
      let cacheRead = 0
      let cacheWrite = 0
      let estimated = false
      if (real) {
        inputTokens = usage.input
        outputTokens = usage.output
        cacheRead = usage.cacheRead
        cacheWrite = usage.cacheWrite
      } else {
        // 估算兜底：只估输出（输入是整份会话上下文，在这里估不出来，估了反而误导）
        const text = Array.isArray(message.content)
          ? message.content.map((part) => (part.type === 'text' ? part.text : '')).join('')
          : ''
        if (!text.trim()) return
        outputTokens = Math.ceil(text.length / 4)
        estimated = true
      }
      this.storage.usageInsert({
        id: `ur-${randomUUID().replace(/-/g, '').slice(0, 12)}`,
        ts: Date.now(),
        programId: this.storage.getConfig().live.activeProgramId || null,
        personaId: '',
        connectionId: this.usageConnectionId,
        model: this.usageModel,
        kind,
        inputTokens,
        outputTokens,
        cacheRead,
        cacheWrite,
        estimated,
        cost: null
      })
    } catch (error) {
      console.warn('[YunCast] 用量记录落库失败:', error)
    }
  }

  // ---------- 上下文压缩（transformContext 钩子：超过阈值就把旧消息摘要成一条） ----------

  /**
   * 压缩阈值：窗口 - reserve。reserve 取 16k 与窗口 40% 的小者——窗口配置偏小时留的比例不变，
   * 否则「system prompt + 工具表 schema」这个地板就可能比阈值还高，压完立刻又超，每轮白压一遍。
   */
  private compactThreshold(contextWindow: number): number {
    return contextWindow - Math.min(COMPACT_RESERVE_TOKENS, Math.floor(contextWindow * 0.4))
  }

  /**
   * 每次 LLM 请求前调用。估算 tokens 超「窗口 - reserve」就压缩：
   * 旧消息发给同一模型摘要成一条「前情摘要」user 消息，连同最近对话一起替换 state.messages（持久生效），
   * 同时清屏 + 上压缩卡（有多少聊天记录 = 实际有多长上下文）。摘要失败硬截断保命，长直播不死。
   */
  private async compactIfNeeded(
    agent: Agent,
    messages: AgentMessage[],
    contextWindow: number,
    model: Model<LlmApi>,
    apiKey: string,
    signal?: AbortSignal
  ): Promise<AgentMessage[]> {
    if (this.compacting) return messages
    let tokensBefore: number
    try {
      tokensBefore = estimateContextTokens(messages as readonly Message[]).tokens
    } catch {
      return messages
    }
    if (tokensBefore <= this.compactThreshold(contextWindow)) return messages
    this.compacting = true
    try {
      const system = (messages[0] as { role?: string })?.role === 'system' ? messages[0] : undefined
      const body = system ? messages.slice(1) : messages.slice()
      // 切分点只落在 user 消息上（不拆散 assistant 的 toolCall 与它的 toolResult）：
      // 从尾部往前往返，保留额度用光时停在最近一条 user；保留额度取「阈值的一半」与固定值的小者，
      // 保证压完真的低于阈值（否则窗口配置偏小时会每轮都压一遍，永远停不下来）
      const keepLimit = Math.min(
        COMPACT_KEEP_RECENT_TOKENS,
        Math.max(2000, Math.floor(this.compactThreshold(contextWindow) / 2))
      )
      let keepTokens = 0
      let split = -1
      for (let i = body.length - 1; i >= 0; i--) {
        keepTokens += estimateMsgTokens(body[i])
        if ((body[i] as { role?: string }).role === 'user') {
          split = i
          if (keepTokens > keepLimit) break
        }
      }
      // 没啥可压：旧部分为空（全部对话都在保留额度内）——放弃这次，也别上卡片
      if (split <= 0) return messages
      const oldPart = body.slice(0, split)
      // 保留区钳制：一条巨型消息（全量列表/长文类的工具结果）就能把压完的上下文重新顶过阈值，
      // 死循环压缩——超大文本一律截断，只动文本不动结构（角色与工具配对保持完整）
      const recent = clampOversizedMessages(body.slice(split))
      this.beginCompactionCard()

      let noteText: string
      try {
        const transcript = oldPart
          .map(renderMessageForSummary)
          .join('\n')
          .slice(-SUMMARY_TRANSCRIPT_MAX_CHARS)
        const summaryMessage: UserMessage = {
          role: 'user',
          content: [
            {
              type: 'text',
              text: this.prompts.render('compact.summary_prompt', { transcript })
            }
          ],
          timestamp: Date.now()
        }
        // 摘要是非流式一次性调用：用 retryAssistantCall 做应用层重试（瞬断自动再来，quota 类错误快速失败）
        const result = await retryAssistantCall(
          async () => {
            const stream = await streamLlmModel(
              model,
              normalizeContext({ messages: [summaryMessage] }),
              { apiKey, timeoutMs: LLM_TIMEOUT_MS, maxRetries: 2, signal }
            )
            return stream.result()
          },
          { enabled: true, maxRetries: 2, baseDelayMs: 1000 },
          signal
        )
        const summaryText = result.content
          .map((part) => (part.type === 'text' ? part.text : ''))
          .join('')
          .trim()
        // 摘要调用也是一次真实 LLM 请求：usage 落库（kind=compact，与正常对话分开统计）
        this.recordUsage('compact', result)
        if (result.stopReason === 'error' || result.stopReason === 'aborted' || !summaryText) {
          throw new Error(result.errorMessage ?? '摘要为空')
        }
        // 摘要模型常把"刚做过什么"漏掉，模型醒来就以为自己没做过、甚至把刚做的成果撤掉。
        // 最近几次工具调用由代码补在摘要后面（不花 LLM 调用，不会被漏写）。
        const recentActions = renderRecentActions(oldPart)
        noteText =
          this.prompts.render('compact.summary_note', { summary: summaryText }) +
          (recentActions ? `

【最近动作·自动记录】压缩前你依次调用过这些工具（照此判断现状，别重复做或误撤）：
${recentActions}` : '')

      } catch (error) {
        // 摘要失败：硬截断保命（插一条说明消息顶替旧部分），卡片如实标错
        console.error('[YunCast] 上下文压缩的摘要失败，改硬截断:', error)
        this.endCompactionError(
          `摘要失败（${error instanceof Error ? error.message.slice(0, 120) : String(error)}），已直接丢弃最旧记录`
        )
        noteText = this.prompts.render('compact.overflow_note')
        const note: UserMessage = {
          role: 'user',
          content: [{ type: 'text', text: noteText }],
          timestamp: Date.now()
        }
        agent.state.messages = this.assembleCompacted(system, note as AgentMessage, recent, contextWindow)
        this.persistSession()
        return agent.state.messages
      }

      const note: UserMessage = {
        role: 'user',
        content: [{ type: 'text', text: noteText }],
        timestamp: Date.now()
      }
      agent.state.messages = this.assembleCompacted(system, note as AgentMessage, recent, contextWindow)
      this.endCompactionOk(tokensBefore)
      this.persistSession()
      return agent.state.messages
    } finally {
      this.compacting = false
    }
  }

  /**
   * 组装压缩后的会话并保证「压完必降」：极端情况下保留区条数太多仍超阈值，
   * 从保留区头部整条丢（丢带工具调用的 assistant 时连同它后面的工具结果一起丢，免得上游 400）。
   */
  private assembleCompacted(
    system: AgentMessage | undefined,
    note: AgentMessage,
    recent: AgentMessage[],
    contextWindow: number
  ): AgentMessage[] {
    const threshold = this.compactThreshold(contextWindow)
    let kept = recent
    const over = (): boolean => {
      try {
        const probe = [...(system ? [system] : []), note, ...kept]
        return estimateContextTokens(probe as readonly Message[]).tokens > threshold
      } catch {
        return false
      }
    }
    while (kept.length > 0 && over()) {
      const [dropped, ...rest] = kept
      kept = rest
      const content = (dropped as { content?: unknown }).content
      const hadToolCall =
        Array.isArray(content) && content.some((p) => (p as { type?: string }).type === 'toolCall')
      if (hadToolCall) {
        while (kept.length > 0 && (kept[0] as { role?: string }).role === 'toolResult') {
          kept = kept.slice(1)
        }
      }
    }
    return [...(system ? [system] : []), note, ...kept]
  }

  /** 压缩开始：上时间线卡片让导演知道主播在"整理笔记" */
  private beginCompactionCard(): void {
    this.compactionCardId = `compaction-${Date.now()}`
    this.emitTimeline({
      turnId: this.turnId,
      entry: {
        type: 'tool',
        id: this.compactionCardId,
        name: 'context_compact',
        args: '上下文接近上限，把旧消息整理成摘要',
        status: 'running'
      }
    })
  }

  /** 压缩成功：可见历史全清（只留这张压缩卡）：有多少聊天记录 = 实际有多长上下文，所见即所得 */
  private endCompactionOk(tokensBefore: number): void {
    const id = this.compactionCardId
    this.compactionCardId = null
    if (!id) return
    const programId = this.sessionKey()
    this.storage.timelineClear(programId)
    const card: ChatEntry = {
      type: 'tool',
      id,
      ts: Date.now(),
      turnId: this.turnId,
      name: 'context_compact',
      status: 'ok',
      result: `压缩前约 ${Math.round(tokensBefore / 1000)}k tokens → 摘要 + 最近对话继续（不丢价格/口径等已查证事实）`
    }
    if (programId) {
      try {
        this.storage.timelineAppend(programId, id, this.turnId, card.ts, JSON.stringify(card))
      } catch {
        // 落库失败静默
      }
    }
    this.onDirectorTimeline?.({ type: 'reset', scope: this.activeScope, entries: [card] })
  }

  /** 压缩失败：卡片标错（随后会硬截断，直播继续） */
  private endCompactionError(detail: string): void {
    const id = this.compactionCardId
    this.compactionCardId = null
    if (!id) return
    this.emitTimeline({
      turnId: this.turnId,
      entry: { type: 'tool', id, name: 'context_compact', status: 'error', result: detail, isError: true }
    })
  }

  /** 按当前资产现组装 system prompt（导演手册 + 音色资料 + 节目上下文）：出生和热更新共用同一套拼装 */
  private buildSystemPromptNow(): string {
    const { program, script } = this.script.getActive()
    const director = this.storage.getConfig().director
    return this.prompts.buildSystemPrompt({
      director,
      program,
      script,
      session: program ? this.storage.sessionConfigLatest(program.id) : null,
      projectRoot: this.currentProjectRoot()
    })
  }

  /** 按当前节目形态构建工具表（即兴节目裁掉写稿/剧本类工具，规则见 IMPROVISED_TOOL_EXCLUDE 的注释） */
  private buildToolsNow(): AgentTool[] {
    const { program } = this.script.getActive()
    const toolCtx: ToolCtx = {
      caller: 'agent',
      pool: this.pool,
      knowledge: this.knowledge,
      script: this.script,
      storage: this.storage,
      draftUnits: this.draftUnits,
      agent: this,
      tts: null,
      programPlayback: null,
      connector: this.getConnector?.() ?? null,
      voices: this.getVoices?.() ?? null,
      audioStyle: this.getAudioStyle?.() ?? null,
      triggers: this.getTriggers?.() ?? null,
      stream: this.getStream?.() ?? null,
      exporter: this.getExporter?.() ?? null,
      getLastComment: () => this.lastComment,
      onSceneChanged: () => this.notifySceneChanged(),
      onSceneAdvanced: (sceneIndex) => this.onSceneAdvanced?.(sceneIndex),
      onDirectorAsk: (ask) => this.handleDirectorAsk(ask),
      onPlaybackControl: (action) => this.onPlaybackControl?.(action),
      getSpeakingPaused: () => this.speakingPaused,
      isLiveActive: () => this.liveActive,
      markLiveEvents: (ids, state) => this.markLiveEvents(ids, state),
      onGoLive: async () => this.onGoLive?.() ?? '开播通道没接上，让导演从界面点「启动节目」',
      syncProducts: async () =>
        this.knowledge.syncFromConnector({
          listTools: () => this.getConnector?.()?.listTools() ?? Promise.resolve([]),
          callTool: (name, args) => {
            const c = this.getConnector?.()
            if (!c) return Promise.reject(new Error('连接器没接线'))
            return c.callTool(name, args)
          }
        }),
      notifyTimeline: (text) => this.notifyTimeline(text),
      warmupProgram: (programId) => {
        if (programId) void this.warmupSession().catch(() => undefined)
      },
      onEmergencyStop: () => this.onEmergencyStop?.() ?? Promise.resolve(),
      getStatus: () => this.status(),
      getSessionInfo: () => this.sessionInfo(),
      produceProgramAudio: (programId) => this.draftUnits.produceProgramAudio(programId),
      describeProducePlan: (programId) => this.draftUnits.describeProducePlan(programId),
      projectRoot: () => this.currentProjectRoot()
    }
    const session = program ? this.storage.sessionConfigLatest(program.id) : null
    const infinite = session?.contentSource === 'infinite'
    // Tool RAG：高频核心工具直挂上下文 + search_tools / call_tool 覆盖全量已激活工具
    return buildAgentRagTools(toolCtx, infinite ? IMPROVISED_TOOL_EXCLUDE : undefined)
  }

  private async createSession(
    resolved: ResolvedModel,
    restoredMessages?: AgentMessage[]
  ): Promise<Agent> {
    const { model, apiKey, modelLabel, contextWindow, thinkingLevel, temperature, vision } =
      await prepareLlmModel(resolved)
    this.modelLabel = modelLabel
    this.visionCapable = vision
    // 成本采集的归属信息：本台会话的每次 LLM 请求都记到这套接入 + 模型名下
    this.usageConnectionId = resolved.connectionId ?? ''
    this.usageModel = resolved.model
    // 记下出生时的资产指纹（分两层）：之后 UI 靠它判断"本场是不是旧版本"、热更新还是冷重启
    this.sessionBrainFp = this.brainFingerprint()

    // system prompt = 导演手册 + 音色资料 + 节目上下文，出生组装一次（之后文本层变更走 applyAssets 热替换）
    const systemPrompt = this.buildSystemPromptNow()
    const tools = this.buildToolsNow()
    // 上下文仪表：窗口 + 固定开销（system prompt + 实际进会话的工具表 schema）出生时就位
    this.contextWindow = contextWindow
    this.contextToolTokens = estimateToolSchemaTokens(tools)
    this.contextOverhead =
      estimateMsgTokens({
        role: 'user',
        content: [{ type: 'text', text: systemPrompt }],
        timestamp: 0
      } as unknown as AgentMessage) + this.contextToolTokens
    this.contextCache = { messagesLength: -1, tokens: 0, at: 0 }

    const agent = new Agent({
      initialState: {
        systemPrompt,
        model,
        // 思考强度来自接入的模型级配置（off=不思考）；思考流会进对话时间线的「思考过程」
        thinkingLevel,
        // 直播工具（说话/写稿/播出控制）+ 系统控制工具（节目/剧本/音色/触发器/全局状态，docs/10 §10.2），按场景裁剪后挂入
        tools,
        // 全局单会话：恢复时把存档消息重建进内存会话，上下文原样回来
        messages: restoredMessages
      },
      // 凭据/超时随 stream options 注入：httpIdleTimeoutMs → timeoutMs（60s）；重试靠传输层 maxRetries
      // （应用层 retryAssistantCall 是消息级的，包主链路会丢掉流式——coding-agent 也只把它用在摘要调用上）
      streamFn: (mdl, context, options) =>
        streamLlmModel(mdl as Model<LlmApi>, context, {
          ...options,
          apiKey,
          timeoutMs: LLM_TIMEOUT_MS,
          maxRetries: 2,
          // 温度（接入的模型级高级参数）：undefined = 服务商默认，不硬塞
          ...(temperature !== undefined ? { temperature } : {})
        }),
      transformContext: (messages, signal) =>
        this.compactIfNeeded(agent, messages, contextWindow, model, apiKey, signal)
    })

    agent.subscribe((event) => {
      const assistantEvent = event.type === 'message_update' ? event.assistantMessageEvent : undefined
      if (assistantEvent?.type === 'text_delta') {
        // 生成中预览：累积 text_delta —— 既给提词器，也是对话时间线里"正在说话"的那一段
        this.draft += assistantEvent.delta
        this.appendText(assistantEvent.delta)
        // 广播合并到 ~120ms 一次：delta 密集时这里原本是几十次/秒的状态风暴
        this.broadcastStatusThrottled()
      } else if (assistantEvent?.type === 'thinking_delta') {
        // 思考流：模型开了思考强度才有；进时间线的「思考过程」条目（不进提词器、不播报）
        this.appendThinking(assistantEvent.delta)
      } else if (assistantEvent?.type === 'thinking_end') {
        // 思考段落写完：收起来（delta 流完后 thinking_end 是定稿信号）
        this.finalizeThinking()
      } else if (event.type === 'agent_start') {
        this.beginTurn()
        this.setGenerating(true)
      } else if (event.type === 'message_start') {
        // 只认 assistant 消息：同一个会话里还有工具结果/工具变更等合成消息，它们不该占消息 id
        if (event.message.role === 'assistant') this.beginMessage()
      } else if (event.type === 'tool_execution_start') {
        // 文本部分说完（接着要执行工具）：先把压着的最后一段推出去，再清提词器预览
        this.flushText()
        this.startTool(event.toolCallId, event.toolName, event.args)
        if (this.draft) {
          this.draft = ''
          this.broadcast(this.status())
        }
      } else if (event.type === 'tool_execution_end') {
        this.endTool(event.toolCallId, event.toolName, event.result, event.isError, event.durationMs)
      } else if (event.type === 'agent_end') {
        this.setGenerating(false)
        // prompt() 在 LLM 失败时也会正常 resolve——错误要看末条 assistant 消息的 stopReason
        const lastAssistant = [...event.messages].reverse().find((m) => m.role === 'assistant') as
          | { stopReason?: string; errorMessage?: string }
          | undefined
        if (lastAssistant?.stopReason === 'error') {
          const detail = lastAssistant.errorMessage ?? '模型调用失败（未返回错误详情）'
          const translated = translateError(detail)
          console.error('[YunCast] 主播 Agent 调用失败:', detail)
          this.emitError(detail)
          this.setState('error', translated.friendly)
        } else if (this.state === 'error') {
          this.setState('running')
        }
        if (this.draft) {
          this.draft = ''
          this.broadcast(this.status())
        }
        // 整轮结束：最后一条 assistant 消息的文本 = 最终回复
        this.flushText()
        this.finalizeTurn()
        // 全局单会话：每轮落一次库，崩溃/强杀也丢不了多少
        this.persistSession()
        // 一轮跑完：收件箱里忙时攒下的动态补排唤醒（闲时不叫主播，攒着等下一批）
        this.inbox.notifyIdle()
      } else if (event.type === 'message_end') {
        // 用量采集：每条 assistant 消息 = 一次真实 LLM 请求（带工具轮次的一轮里有多条）
        if (event.message.role === 'assistant') {
          this.recordUsage(this.liveActive ? 'chat' : 'draft', event.message as AssistantMessage)
        }
        // 这条消息说完了：把节流压着的尾巴推出去（还接着调工具时，它仍是中间文本）
        this.flushText()
        if (this.draft) {
          this.draft = ''
          this.broadcast(this.status())
        }
      }
    })

    return agent
  }
}

/** 短指纹（djb2）：只用来判断"资产变没变"，不承担安全职责，避免把密钥原样留在内存字符串里 */
function fingerprint(text: string): string {
  let hash = 5381
  for (let i = 0; i < text.length; i++) hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0
  return (hash >>> 0).toString(16)
}

/** 末条 assistant 消息的正文（下播总结用） */
function lastAssistantText(messages: AgentMessage[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i] as { role?: string; content?: unknown }
    if (message.role !== 'assistant' || !Array.isArray(message.content)) continue
    const text = message.content
      .map((part) => {
        const p = part as { type?: string; text?: string }
        return p.type === 'text' ? (p.text ?? '') : ''
      })
      .join('')
      .trim()
    if (text) return text
  }
  return undefined
}

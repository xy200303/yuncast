import { rm } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import type { StorageService } from '../db/StorageService'
import type { ProjectFiles } from '../project/ProjectFiles'
import {
  findTtsCatalogVoice,
  getTtsProvider,
  isTtsModelUsable,
  ttsModelBlocker,
  ttsModelParams,
  ttsModelSpec
} from '../providers/registry'
import { polishTtsAudio } from '../audio/voicePolish'
import { checkAudioQuality, detectSilenceBreakpoints } from '../audio/breakpoints'
import { toSpeechText } from './speechText'
import { friendlyError } from '../system/errorTranslate'
import {
  compileSpeechMarkup,
  hasSpeechMarkup,
  stripSpeechTags,
  type SpeechCompileTarget
} from '../../shared/speechTags'
import {
  TTS_PROVIDER_SHORT,
  type RemoteTtsVoicesResult,
  type TtsConnection,
  type TtsModelSpec,
  type TtsProvider,
  type TtsTestInput,
  type TtsTestResult,
  type VoiceRecord
} from '../../shared/types'
import {
  findCloneVoice,
  parseManualVoice,
  type ManualVoiceRef
} from '../../shared/voiceProvider'

/**
 * TTS 双通道合成。
 * - 火山引擎：V3 HTTP Chunked（https://www.volcengine.com/docs/6561/1598757），
 *   X-Api-Key + X-Api-Resource-Id 鉴权，逐行 JSON 累积 base64 音频后整段落盘（不接流式播出）。
 * - 阿里云百炼：qwen3-tts 系走 DashScope 通用端点，Qwen-Audio / CosyVoice 系走 maas 业务空间端点；
 *   SSE 真流式见 synthesizeBailianStream。
 * 预合成产物落在项目的 `audio/`（内容寻址文件名 + 项目内 tts_cache 别名），同文同参只存一份。
 *
 * 凭据按接入存在 tts_connections（一条 = 一个服务商账号：凭据 + 启用模型 + 实时开关），
 * 没有默认模型 / 默认音色 / 默认接入——用哪条接入的哪个模型完全由音色自己决定。
 * 合成路由（route）：克隆音色按 voices.connection_id + voices.model 反推接入与模型；
 * 系统音色在 manifest 静态目录里反查归属模型，在启用了该模型的接入里取最早建的一条；
 * 目录查不到的（手动输入的）用 `接入id::模型id::音色` 复合串显式指定接入与模型。
 * 路由挑不出来就抛中文原因指路，不做任何兜底。
 *
 * 特殊能力模型（docs/10 §6.1）不走音色路由：synthesizeRequest 统一入口按模型 capability
 * 分发——text 给既有 HTTP/SSE 适配器；podcast（双人轮次稿）给火山 PodcastAPI WebSocket v3
 * 适配器（providers/tts/podcastVolcano），请求前先按能力上限本地校验（§15.9）。
 */

import {
  asNumber,
  clampInstruction,
  fetchRemoteVoicesAdapter,
  isVolcano3Model,
  sanitizeAcousticInstruction,
  synthesizeBailianAdapter,
  synthesizeBailianStreamAdapter,
  synthesizeElevenLabsAdapter,
  synthesizeElevenLabsStreamAdapter,
  synthesizeFishAdapter,
  synthesizeFishStreamAdapter,
  synthesizeMiniMaxAdapter,
  synthesizeMiniMaxStreamAdapter,
  synthesizeVolcanoAdapter,
  synthesizeVolcanoStreamAdapter,
  type TtsRoute
} from './ttsAdapters'

export { clampInstruction, type TtsRoute }

const SESSION_LANG_TO_VOLCANO3_CODE: Record<string, string> = {
  chinese: 'zh',
  中文: 'zh',
  cantonese: 'yue',
  粤语: 'yue',
  english: 'en',
  英语: 'en',
  thai: 'th',
  泰语: 'th',
  vietnamese: 'vi',
  越南语: 'vi',
  indonesian: 'id',
  印尼语: 'id',
  malay: 'ms',
  马来语: 'ms',
  filipino: 'tl',
  tagalog: 'tl',
  菲律宾语: 'tl',
  japanese: 'ja',
  日语: 'ja',
  korean: 'ko',
  韩语: 'ko',
  spanish: 'es',
  西班牙语: 'es',
  portuguese: 'pt-BR',
  葡萄牙语: 'pt-BR',
  french: 'fr',
  法语: 'fr',
  german: 'de',
  德语: 'de',
  russian: 'ru',
  俄语: 'ru',
  arabic: 'ar',
  阿拉伯语: 'ar'
}

function volcano3LangCodeOf(raw: string): string {
  const key = raw.trim().toLowerCase()
  return SESSION_LANG_TO_VOLCANO3_CODE[key] ?? ''
}

/** 一次合成的演法（agent 的 delivery/rate/pitch 下沉到这）：覆盖接入静态默认，参与缓存键 */
export interface SynthPerformance {
  /** 自然语言演法（情绪/语气/停顿）：模型支持语气指令（model.instruction）才发 */
  instruction?: string
  /** 语速倍率（1.0 基准，0.85~1.3） */
  rate?: number
  /** 音调倍率（1.0 基准，0.9~1.1 保守） */
  pitch?: number
  /** 情感（火山 / MiniMax emotion）：happy / angry / sad 等，模型声明了才透传 */
  emotion?: string
  /** 情感强度（火山 emotion_scale，1~5）：只有带 emotion 时生效 */
  emotionScale?: number
  /** 本次合成的高级参数覆盖（稳定度/相似度/风格强度/温度/情绪等，按模型声明透传） */
  ttsParams?: Record<string, string | number>
  /** 台本真实前一段纯文本（供 ElevenLabs previous_text 等原生上下文模型保持跨段韵律连贯） */
  prevText?: string
  /** 台本真实后一段纯文本（供 ElevenLabs next_text 等原生上下文模型提前平滑句尾语调） */
  nextText?: string
}


export class TtsService {
  /** 内容寻址缓存的命中/未命中计数（诊断用） */
  private cacheHits = 0
  private cacheMisses = 0
  /** 「稿子带标记但被剥成纯文本」提醒：每路由只警告一次 */
  private readonly markupStrippedWarned = new Set<string>()

  constructor(
    private readonly storage: StorageService,
    private readonly files: ProjectFiles
  ) {}

  /**
   * 缓存键：把"会影响音频的一切"（服务商 / 接入 / 模型 / 音色 / 参数 / 文本）哈希成一个短串。
   * 同一句话换个话术条目再合成（催单、问候、报名这类高频重复）就能直接复用，不再打接口。
   * 反过来说：只要有一个参数变了（语速、情感、instruction…）就是另一个键，不会串味。
   */
  private cacheKey(text: string, route: TtsRoute, acousticProfile: string): string {
    const payload = JSON.stringify({
      v: 6,
      p: route.provider,
      c: route.connection.id,
      m: route.modelId,
      vId: route.voice,
      r: route.connection.params.region ?? 'cn-beijing',
      a: route.params,
      ap: acousticProfile,
      t: text
    })
    return `tts-${createHash('sha1').update(payload).digest('hex').slice(0, 20)}`
  }

  /**
   * 合成用量落库（用量看板）：每次真正打接口的合成记一条（缓存命中不记）。
   * cost 恒 null（只统计字符数，不折算金额）。落库失败静默。
   */
  private recordSynthesis(
    route: Pick<TtsRoute, 'connection' | 'modelId' | 'voice'>,
    chars: number,
    programId?: string
  ): void {
    try {
      if (chars <= 0) return
      this.storage.ttsInsert({
        id: `tr-${randomUUID().replace(/-/g, '').slice(0, 12)}`,
        ts: Date.now(),
        programId: programId || null,
        connectionId: route.connection.id,
        modelId: route.modelId,
        voiceId: route.voice,
        chars,
        cost: null
      })
    } catch (error) {
      console.warn('[TTS] 用量记录落库失败:', error)
    }
  }

  /** 缓存别名命中 → 项目里的音频文件；文件没了顺手清掉别名 */
  private cachedPathFor(cacheKey: string): string | null {
    return this.files.cachedPath(cacheKey)
  }

  /**
   * 0ms 纯本地缓存快查：检查某句口语短词在当前音色与收音预设下是否已有落盘音频（绝不发起网络请求）。
   * 供 MicroPhraseCache 在气口让位、弹幕秒接、断点续播与双人轻附和时零延迟直取。
   */
  findCachedAudio(text: string, voiceId?: string, programId?: string, perf?: SynthPerformance): string | null {
    try {
      const route = this.withPerformance(this.route(voiceId), perf, programId)
      const acousticProfile = this.storage.getConfig().tts.acousticProfile ?? 'live_mic'
      const lexicon = programId ? this.storage.sessionConfigLatest(programId)?.pronunciationDict : undefined
      const cleaned = toSpeechText(text, lexicon)
      if (!cleaned.trim()) return null
      return this.cachedPathFor(this.cacheKey(cleaned, route, acousticProfile))
    } catch {
      return null
    }
  }

  /** 路径归不归项目管（合成音频/附件）：调用方删「临时」文件前必须先问，托管文件别处还在引用 */
  isManagedAudio(path: string | null | undefined): boolean {
    return this.files.isManaged(path)
  }

  /** 该音色的完整路由（流式通道据此看模型 streaming 能力位） */
  routeForVoice(voiceId?: string): TtsRoute {
    return this.route(voiceId)
  }

  /**
   * 合成路由：输入 voiceId，输出接入 + 模型 + 音色 + 合并参数。没有兜底——空音色直接报错。
   * 1. 克隆音色命中（voices 表，按 voiceType 或 name）→ 接入 = connection_id 指向的那条，
   *    模型 = voices.model；接入没了 / 没启用该模型 → 中文报错指路。
   * 2. 手动音色（`接入id::模型id::音色`）→ 前缀里的接入与模型，接入必须存在且能启用该模型。
   * 3. 系统音色 → manifest 目录反查，在启用了该模型的接入里按 created_at ASC 取第一条。
   * 4. 目录查不到、也不是手动写法 → 中文报错指路。
   */
  private route(voiceId?: string): TtsRoute {
    const voice = (voiceId ?? '').trim()
    if (!voice) {
      throw new Error('这条话术没有音色：到音色库选一个音色')
    }
    const voices = this.storage.listVoices()
    const clone = findCloneVoice(voices, voice)
    if (clone) return this.routeClone(clone)
    return this.routeSystem(voice)
  }

  private routeClone(clone: VoiceRecord): TtsRoute {
    const provider = clone.provider as TtsProvider
    const def = getTtsProvider(provider)
    if (!clone.voiceType.trim()) {
      throw new Error(`音色「${clone.name}」还没训练完成（或克隆失败），等状态变成「可用」再合成`)
    }
    const modelId = clone.model.trim()
    if (!modelId) {
      throw new Error(`音色「${clone.name}」缺少模型绑定（老数据）：到音色库重新克隆一个`)
    }
    const spec = ttsModelSpec(provider, modelId)
    if (!spec) {
      throw new Error(`音色「${clone.name}」绑定的模型 ${modelId} 不在${def?.label ?? provider}目录里`)
    }
    const connection = clone.connectionId ? this.storage.ttsConnectionGet(clone.connectionId) : null
    const owner = TTS_PROVIDER_SHORT[provider]
    if (!connection) {
      throw new Error(
        `音色「${clone.name}」克隆时用的${owner}接入已经没了：到设置 → 语音合成把这条接入加回来（音色绑定不跨接入），或到音色库用现有接入重新克隆一个`
      )
    }
    const blocker = ttsModelBlocker(connection, def, modelId)
    if (blocker) {
      throw new Error(
        `音色「${clone.name}」暂时合不了声：${blocker}（接入「${connection.name}」）：到设置 → 语音合成处理`
      )
    }
    return {
      provider,
      connection,
      modelId,
      model: spec,
      voice: clone.voiceType,
      isClone: true,
      params: ttsModelParams(connection, spec, modelId)
    }
  }

  private routeSystem(voice: string): TtsRoute {
    // 手动音色：`接入id::模型id::音色`，接入与模型都写在前缀里，不猜
    const manual = parseManualVoice(voice)
    if (manual) return this.routeManual(manual)

    const hits = findTtsCatalogVoice(voice)
    if (hits.length === 0) {
      throw new Error(
        `音色「${voice}」合不了声：它不是音色库里的克隆音色，系统音色目录里也查不到（多半是旧数据里手输的裸音色 id）。` +
          `重新选一次音色即可——手动输入的音色要在选择器里走「手动输入音色 ID」，挂在选好的接入与模型下`
      )
    }
    // 同名音色可能属于多个模型（如 longanyang 同属 v3-plus / v3-flash）：按 manifest 顺序逐家试
    for (const providerId of [...new Set(hits.map((hit) => hit.providerId))]) {
      const route = this.tryResolveCatalogHit(voice, hits, providerId)
      if (route) return route
    }
    // 都没落上：报第一条命中为什么用不了（缺凭据 / 没启用模型 / 缺业务空间 ID / 根本没这条接入）
    const first = hits[0]
    const short = TTS_PROVIDER_SHORT[first.providerId]
    const here = hits.filter((hit) => hit.providerId === first.providerId)
    const labels = [...new Set(here.map((hit) => hit.model.label))].join(' / ')
    const modelIds = here.map((hit) => hit.model.id)
    const owner = this.storage
      .ttsConnectionList()
      .filter(
        (connection) =>
          connection.providerId === first.providerId &&
          connection.models.some((model) => modelIds.includes(model.id))
      )
      .sort((a, b) => a.createdAt - b.createdAt)[0]
    let blocker: string
    if (!owner) {
      blocker = `没有启用了这个模型的${short}接入`
    } else {
      const modelId = owner.models.map((model) => model.id).find((id) => modelIds.includes(id)) ?? ''
      const reason = ttsModelBlocker(owner, getTtsProvider(first.providerId), modelId)
      blocker = `接入「${owner.name}」现在用不了${reason ? `：${reason}` : ''}`
    }
    throw new Error(
      `音色 ${voice} 属于${short}模型「${labels}」，但现在没有能用的接入（${blocker}）：到设置 → 语音合成处理`
    )
  }

  /**
   * 目录命中落到具体接入：该服务商的接入里，启用了含此音色的模型、且这个模型现在真能用的，
   * 按 created_at ASC 取第一条。一条都没有返回 null（调用方换下一家 / 报错）。
   * 这里没有「默认接入」这一档：挑不出来就让用户去设置页把接入补齐。
   */
  private tryResolveCatalogHit(
    voice: string,
    hits: { providerId: TtsProvider; model: TtsModelSpec }[],
    providerId: TtsProvider
  ): TtsRoute | null {
    const def = getTtsProvider(providerId)
    const modelIds = hits.filter((hit) => hit.providerId === providerId).map((hit) => hit.model.id)
    const candidates = this.storage
      .ttsConnectionList()
      .filter((connection) => connection.providerId === providerId)
      .sort((a, b) => a.createdAt - b.createdAt)
    for (const connection of candidates) {
      const enabled = connection.models.map((model) => model.id)
      const modelId = modelIds.find((id) => enabled.includes(id)) ?? ''
      if (!modelId) continue
      const spec = ttsModelSpec(providerId, modelId)
      if (!spec) continue
      // 逐模型判定：这条接入缺业务空间 ID 只挡它自己的 maas 系模型，别把 mp3 里能用的 qwen3 一起挡了
      if (!isTtsModelUsable(connection, def, modelId)) continue
      return {
        provider: providerId,
        connection,
        modelId,
        model: spec,
        voice,
        isClone: false,
        params: ttsModelParams(connection, spec, modelId)
      }
    }
    return null
  }

  /**
   * 手动音色：官方没给系统音色目录的模型（qwen-audio-3.x / cosyvoice-v3.5）走这条。
   * 复合串里的接入必须存在，模型必须在目录里，且这条接入启用了它、该模型的前置条件也满足
   * （ttsModelBlocker 会一并挡下缺业务空间 ID 这类情况）。
   */
  private routeManual(ref: ManualVoiceRef): TtsRoute {
    const connection = this.storage.ttsConnectionGet(ref.connectionId)
    if (!connection) {
      throw new Error('这个手动音色挂的语音接入已经删除了：重新选一次音色（选择器里会只列出还在的接入）')
    }
    const def = getTtsProvider(connection.providerId)
    const spec = ttsModelSpec(connection.providerId, ref.modelId)
    if (!spec) {
      throw new Error(`这个手动音色挂的模型 ${ref.modelId} 不在${def?.label ?? connection.providerId}目录里：重新选一次音色`)
    }
    const blocker = ttsModelBlocker(connection, def, ref.modelId)
    if (blocker) {
      throw new Error(
        `手动音色现在用不了：${blocker}（接入「${connection.name}」）：到设置 → 语音合成处理`
      )
    }
    return {
      provider: connection.providerId,
      connection,
      modelId: ref.modelId,
      model: spec,
      voice: ref.voice,
      isClone: false,
      params: ttsModelParams(connection, spec, ref.modelId)
    }
  }

  /** 合成一条话术到缓存文件，返回绝对路径。signal 用于预合成窗口挤出时取消。
   *  perf：这次合成专用的演法（agent 写的 delivery/rate/pitch）——instruction 优先级链
   *  （agent 逐条 > 节目级 > 音色级 > 接入默认）在 withPerformance 里解析，解析结果参与缓存键（不同演法不串缓存）
   *  programId：用量归属的节目 + 节目级风格指令来源；现场 say 由调用方带 activeProgramId */
  async synthesize(
    itemId: string,
    text: string,
    voiceId?: string,
    signal?: AbortSignal,
    perf?: SynthPerformance,
    programId?: string
  ): Promise<string> {
    return this.synthesizeWithRoute(
      itemId,
      text,
      this.withPerformance(this.route(voiceId), perf, programId),
      signal,
      programId,
      perf ? { prevText: perf.prevText, nextText: perf.nextText } : undefined
    )
  }

  /**
   * 演法覆盖到路由参数：instruction 按优先级链解析——agent 逐条 delivery > 节目级
   * （programId → program.instruction）> 音色级（克隆音色记录上的默认演法）>
   * 接入×模型默认参数（route.params 里那份），高优先级存在时低的让位，都没有就不发
   * （模型标了 instruction 能力位才发；seed-icl 复刻模型没这个位，静默跳过）。
   * rate/pitch 是 agent 侧的 1.0 基准倍率，按服务商口径换算（百炼倍率直发；火山 speech_rate 百分点 / pitch 半音），
   * 模型参数表里没有对应键的不发。
   */
  private withPerformance(route: TtsRoute, perf?: SynthPerformance, programId?: string): TtsRoute {
    let params = route.params
    const declares = (key: string) => route.model.params?.some((p) => p.key === key) ?? false
    // 1. 本场级合成高级参数（第 ② 步配音「高级参数」）：仅透传当前模型声明的参数键
    const latestSession = programId ? this.storage.sessionConfigLatest(programId) : undefined
    const sessionParams = latestSession?.ttsParams
    if (sessionParams && typeof sessionParams === 'object') {
      for (const [key, value] of Object.entries(sessionParams)) {
        if (value === '' || value === undefined || value === null) continue
        if (declares(key)) params = { ...params, [key]: value }
      }
    }
    // 火山 3.0 官方建议显式指定 language_code：当参数保持 auto 时自动跟随本场节目目标语种
    if (
      route.provider === 'volcano' &&
      isVolcano3Model(route.modelId) &&
      String(params.language_code ?? 'auto') === 'auto' &&
      latestSession?.language
    ) {
      const mapped = volcano3LangCodeOf(latestSession.language)
      if (mapped) params = { ...params, language_code: mapped }
    }
    // 2. 单段/本次调用级高级参数覆盖
    if (perf?.ttsParams && typeof perf.ttsParams === 'object') {
      for (const [key, value] of Object.entries(perf.ttsParams)) {
        if (value === '' || value === undefined || value === null) continue
        if (declares(key)) params = { ...params, [key]: value }
      }
    }
    if (route.model.instruction) {
      const voiceBase = this.voiceInstruction(route)
      const progBase = this.programInstruction(programId)
      const segDelivery = clampInstruction(perf?.instruction)
      let rawInstruction = ''
      if (route.isClone && voiceBase) {
        // 复刻音色死守声线 DNA 基座：绝不让单段 delivery 把提取好的真实发声位置与快节奏直播底色冲掉，杜绝段与段之间变成不同人或忽快忽慢
        const base = voiceBase
        if (segDelivery && segDelivery !== base) {
          const isFastBase = /偏快|轻快|连贯|快节奏|干练|冲劲/.test(base + progBase)
          const cleanedSeg = isFastBase
            ? segDelivery.replace(/慢悠悠|半信半疑地慢问|放轻放缓|慢入|慢慢|放缓/g, '自然利落')
            : segDelivery
          rawInstruction = clampInstruction(`${base.replace(/[。！!]+$/, '')}；本段情绪：${cleanedSeg}`)
        } else {
          rawInstruction = base
        }
      } else {
        rawInstruction = segDelivery || progBase || voiceBase
      }
      const instruction = sanitizeAcousticInstruction(rawInstruction)
      if (instruction) params = { ...params, instruction }
    }
    if (perf?.rate !== undefined && Number.isFinite(perf.rate)) {
      // 支持 0.85~1.35 自然倍速区间（对齐高密度快节奏直播 1.08~1.20x 与舒缓电台 0.92x）
      const rate = Math.min(1.35, Math.max(0.85, perf.rate))
      if (declares('rate')) params = { ...params, rate: Math.round(rate * 100) / 100 }
      else if (declares('speech_rate')) params = { ...params, speech_rate: Math.round((rate - 1) * 100) }
    }
    if (perf?.pitch !== undefined && Number.isFinite(perf.pitch)) {
      const pitch = Math.min(1.04, Math.max(0.96, perf.pitch))
      if (route.provider === 'bailian' && declares('pitch')) {
        params = { ...params, pitch: Math.round(pitch * 100) / 100 }
      } else if ((route.provider === 'volcano' || route.provider === 'minimax') && declares('pitch')) {
        // 倍率 → 半音：12 * log2
        params = { ...params, pitch: Math.max(-12, Math.min(12, Math.round(12 * Math.log2(pitch)))) }
      }
    }
    // 情感（火山 emotion + emotion_scale / MiniMax emotion）：火山官方非线性默认值为 4
    if ((route.provider === 'volcano' || route.provider === 'minimax') && declares('emotion') && perf?.emotion?.trim()) {
      if (route.provider === 'volcano') {
        const scale =
          perf.emotionScale !== undefined && Number.isFinite(perf.emotionScale)
            ? Math.min(5, Math.max(1, perf.emotionScale))
            : asNumber(params.emotion_scale, 4)
        params = { ...params, emotion: perf.emotion.trim(), emotion_scale: scale }
      } else {
        params = { ...params, emotion: perf.emotion.trim() }
      }
    }
    return params === route.params ? route : { ...route, params }
  }

  /** 本场风格指令（取最近一次本场配置）：覆盖音色默认，低于 agent 逐条演法 */
  private programInstruction(programId?: string): string {
    if (!programId) return ''
    return clampInstruction(this.storage.sessionConfigLatest(programId)?.instruction)
  }

  /** 音色级风格指令：克隆音色记录上配的默认演法（系统/手动音色没有这档） */
  private voiceInstruction(route: TtsRoute): string {
    if (!route.isClone) return ''
    const voice = this.storage.listVoices().find((item) => item.voiceType === route.voice)
    return clampInstruction(voice?.instruction)
  }

  /** 这条音色路由所属服务商的预合成请求间隔（config 没显式配时的默认值，来自 manifest 的官方限流档） */
  synthIntervalFor(voiceId?: string): number {
    try {
      const route = this.route(voiceId)
      const def = getTtsProvider(route.provider)
      return def?.defaultSynthIntervalMs ?? 500
    } catch {
      return 500
    }
  }

  /**
   * 稿内演法标记按路由编译成 5 大厂商原生方言（shared/speechTags，整段 1 次合成不拆句）：
   * - 火山复刻 2.0 expressive → volcano-cot
   * - 百炼 Qwen-Audio 系 → bailian-brackets
   * - MiniMax → minimax（原生 <#x#> 停顿 + (laughs)/(sighs)/(breath)）
   * - Fish Audio → fish（原生 [laugh]/[sigh]/[breath]/[pause]）
   * - ElevenLabs → v3 走 elevenlabs-v3，v2/v2.5 走 elevenlabs-ssml
   * - 其余模型 → plain（安全剥除保留自然口语标点）
   */
  private markupFor(route: TtsRoute, text: string): string {
    let target: SpeechCompileTarget = 'plain'
    if (route.provider === 'volcano' && isVolcano3Model(route.modelId)) {
      target = 'volcano-v3'
    } else if (
      route.provider === 'volcano' &&
      route.modelId === 'seed-icl-2.0' &&
      String(route.params.model ?? '') === 'seed-tts-2.0-expressive'
    ) {
      target = 'volcano-cot'
    } else if (route.provider === 'bailian' && route.model.inlineTags === true) {
      target = 'bailian-brackets'
    } else if (route.provider === 'minimax') {
      target = 'minimax'
    } else if (route.provider === 'fish') {
      target = 'fish'
    } else if (route.provider === 'elevenlabs') {
      target = /v3/i.test(route.modelId) ? 'elevenlabs-v3' : 'elevenlabs-ssml'
    }
    if (target === 'plain' && hasSpeechMarkup(text) && !this.markupStrippedWarned.has(this.routeKeyOf(route))) {
      this.markupStrippedWarned.add(this.routeKeyOf(route))
      const hint =
        route.provider === 'volcano' && route.modelId === 'seed-icl-2.0'
          ? '到接入参数里把 seed-icl-2.0 的 model 选成 expressive（标准版服务端会直接过滤 cot）'
          : '当前模型不支持局部演法标记'
      console.warn(`[TTS] 稿子带演法标记但已按纯文本合成：${hint}`)
    }
    return compileSpeechMarkup(text, target)
  }

  private routeKeyOf(route: TtsRoute): string {
    return `${route.provider}:${route.connection.id}:${route.modelId}:${route.voice}`
  }

  /**
   * 合成上下文集（火山 additions.section_id）：同一节目的连续合成请求带同一个 UUID，
   * 服务端保留对话历史，段与段的语气/韵律衔接更自然（仅 seed-tts-2.0 / seed-icl-2.0 生效）。
   * 内存 Map 随 app 重启重新生成——服务端对历史有轮数与超时限制，不该跨天复用。
   * 不进缓存键：内容寻址缓存本来就是为了跨场次复用同一句音频。
   */
  private readonly sectionIds = new Map<string, string>()
  /** 同节目上一段末尾纯文本（给火山 seed-tts-2.0 context_texts 承接语境韵律） */
  private readonly lastSpokenTail = new Map<string, string>()
  /** 质检重试后仍疑似异常的音频告警（按落盘 audioPath 索引，供 Studio 挂温和提醒徽章） */
  private readonly qualityWarnings = new Map<string, string>()

  qualityWarningOf(audioPath?: string | null): string | undefined {
    if (!audioPath) return undefined
    return this.qualityWarnings.get(audioPath)
  }

  private sectionIdFor(programId: string): string {
    let id = this.sectionIds.get(programId)
    if (!id) {
      id = randomUUID()
      this.sectionIds.set(programId, id)
    }
    return id
  }

  private rememberSpokenTail(programId: string | undefined, text: string): void {
    if (!programId) return
    const plain = stripSpeechTags(text).replace(/\s+/g, ' ').trim()
    if (plain) this.lastSpokenTail.set(programId, plain.slice(-80))
  }

  /** 按路由把单段文本合成到目标路径（底层的单次 API 调用） */
  private async synthesizeRaw(
    sendText: string,
    outPath: string,
    route: TtsRoute,
    signal?: AbortSignal,
    programId?: string,
    context?: { prevText?: string; nextText?: string }
  ): Promise<void> {
    if (route.provider === 'bailian') {
      await synthesizeBailianAdapter(sendText, outPath, route, signal)
    } else if (route.provider === 'minimax') {
      await synthesizeMiniMaxAdapter(sendText, outPath, route, signal)
    } else if (route.provider === 'fish') {
      await synthesizeFishAdapter(sendText, outPath, route, signal)
    } else if (route.provider === 'elevenlabs') {
      const fallbackPrev = programId ? this.lastSpokenTail.get(programId) : undefined
      const mergedCtx =
        context?.prevText || context?.nextText || fallbackPrev
          ? { prevText: context?.prevText ?? fallbackPrev, nextText: context?.nextText }
          : undefined
      await synthesizeElevenLabsAdapter(sendText, outPath, route, signal, mergedCtx)
    } else {
      const sectionId = programId ? this.sectionIdFor(programId) : undefined
      await synthesizeVolcanoAdapter(sendText, outPath, route, signal, sectionId)
    }
    this.rememberSpokenTail(programId, sendText)
  }

  private async synthesizeWithRoute(
    itemId: string,
    text: string,
    route: TtsRoute,
    signal?: AbortSignal,
    programId?: string,
    context?: { prevText?: string; nextText?: string }
  ): Promise<string> {
    const rawFormat =
      route.provider === 'elevenlabs'
        ? String(route.params.output_format ?? 'mp3_44100_128')
        : String(route.params.format ?? 'mp3')
    const format = rawFormat.startsWith('pcm')
      ? 'pcm'
      : rawFormat.startsWith('wav')
        ? 'wav'
        : rawFormat.startsWith('ogg')
          ? 'ogg_opus'
          : 'mp3'
    const extension = format === 'pcm' ? 'pcm' : format === 'wav' ? 'wav' : format === 'ogg_opus' ? 'ogg' : 'mp3'
    const sampleRate =
      route.provider === 'elevenlabs'
        ? rawFormat.includes('44100')
          ? 44100
          : rawFormat.includes('22050')
            ? 22050
            : 24000
        : asNumber(route.params.sample_rate, route.provider === 'minimax' ? 32000 : 24000)
    const acousticProfile = this.storage.getConfig().tts.acousticProfile ?? 'live_mic'
    // 口语清洗 + 项目发音词典替换 + 中文口语归一（不破坏演法标记）
    const lexicon = programId ? this.storage.sessionConfigLatest(programId)?.pronunciationDict : undefined
    const cleaned = toSpeechText(text, lexicon)
    const sendText = this.markupFor(route, cleaned)
    if (!sendText.trim()) {
      throw new Error('剥离演法标记后没有可合成的文字：标签要和实际句子一起写，别只发标签')
    }
    const cacheKey = this.cacheKey(cleaned, route, acousticProfile)
    const cachedPath = this.cachedPathFor(cacheKey)
    if (cachedPath) {
      this.cacheHits += 1
      console.log(`[TTS] 缓存命中（省一次合成）：${sendText.slice(0, 24)}${sendText.length > 24 ? '…' : ''}`)
      return cachedPath
    }
    this.cacheMisses += 1

    // V3 成本与韵律铁律：整段 1 次合成；加随机后缀彻底隔离同一条目并发重配时的临时文件互踩串音
    const nonce = randomUUID().slice(0, 8)
    const tempPath = this.files.tmpPath(`${itemId}-${nonce}.${extension}`)
    const polishedPath = this.files.tmpPath(`${itemId}-${nonce}-polished.${extension}`)
    let finalTemp = tempPath

    await this.synthesizeRaw(sendText, tempPath, route, signal, programId, context)
    this.recordSynthesis(route, sendText.length, programId)

    // 零成本本地声学质检：拦截偶发鬼畜拖腔或吞字爆快，仅异常时静默自愈重合成 1 次
    let lingeringQualityWarn: string | undefined
    if (format !== 'pcm' && !signal?.aborted) {
      const plainForQc = stripSpeechTags(cleaned)
      const qc = await checkAudioQuality(tempPath, plainForQc)
      if (!qc.ok) {
        console.warn(`[TTS] 本地质检发现异常（${qc.reason ?? '未知'}），自动重试 1 次：${plainForQc.slice(0, 24)}…`)
        try {
          await this.synthesizeRaw(sendText, tempPath, route, signal, programId, context)
          this.recordSynthesis(route, sendText.length, programId)
          const qcAfter = await checkAudioQuality(tempPath, plainForQc)
          if (!qcAfter.ok) lingeringQualityWarn = qcAfter.reason ?? '语速或停顿疑似异常，建议试听确认'
        } catch {
          lingeringQualityWarn = qc.reason ?? '语速或停顿疑似异常，建议试听确认'
        }
      }
    }

    // 广播级静态线性后处理（按 acousticProfile：live_mic / podcast / raw），彻底无短句抽吸伪影
    const polished = await polishTtsAudio(tempPath, polishedPath, format, sampleRate, signal, acousticProfile)
    if (polished) {
      finalTemp = polishedPath
      await rm(tempPath, { force: true }).catch(() => undefined)
    }

    const put = await this.files.put(finalTemp, 'audio', extension)
    this.files.remember(cacheKey, put.path)
    if (lingeringQualityWarn) {
      if (this.qualityWarnings.size >= 500) {
        const first = this.qualityWarnings.keys().next().value
        if (first) this.qualityWarnings.delete(first)
      }
      this.qualityWarnings.set(put.path, lingeringQualityWarn)
    } else {
      this.qualityWarnings.delete(put.path)
    }
    // 后台异步预热本地免费气口断点缓存（零额外成本，供直播间秒级优雅插播）
    void detectSilenceBreakpoints(put.path).catch(() => undefined)
    return put.path
  }

  /**
   * 设置页「测试发音」：用指定的接入 + 模型合成一小段。
   * voice 空 → 该模型目录第一个音色；目录为空 → 绑这条接入 + 模型的 ready 克隆音色。
   */
  async test(input: TtsTestInput): Promise<TtsTestResult> {
    const connection = this.storage.ttsConnectionGet(input.connectionId)
    if (!connection) return { ok: false, error: '接入不存在（可能已被删除）：刷新设置页重试' }
    return this.runTest(connection, input.model, input.voice, input.text)
  }

  /**
   * 表单直连测试（新建接入还没保存也能测）：调用方把表单当前值拼成临时接入传进来，不查库。
   * 与 test() 共用同一条合成链；临时接入 id 不在 voices 表里，音色回退到模型目录第一个。
   */
  async testConnection(connection: TtsConnection, model: string, text?: string): Promise<TtsTestResult> {
    return this.runTest(connection, model, undefined, text)
  }

  private async runTest(
    connection: TtsConnection,
    model: string,
    voiceOverride?: string,
    textOverride?: string
  ): Promise<TtsTestResult> {
    try {
      const def = getTtsProvider(connection.providerId)
      const spec = ttsModelSpec(connection.providerId, model)
      if (!def || !spec) {
        return { ok: false, error: `模型 ${model} 不在${def?.label ?? connection.providerId}目录里` }
      }
      const blocker = ttsModelBlocker(connection, def, model)
      if (blocker) {
        return {
          ok: false,
          error: `接「${connection.name}」的模型 ${model} 现在用不了：${blocker}：到设置 → 语音合成处理`
        }
      }
      let voice = voiceOverride?.trim() || this.testVoice(connection, spec)
      if (!voice && def.supportsDynamicVoices) {
        const remote = await fetchRemoteVoicesAdapter(connection)
        if (remote.ok && remote.voices.length > 0) {
          voice = remote.voices[0].id
        } else if (!remote.ok && remote.error) {
          return { ok: false, error: `拉取可用音色失败：${remote.error}` }
        }
      }
      if (!voice) {
        return {
          ok: false,
          error:
            '没有可用音色：该模型没有系统音色目录（需手动输入音色或刷新云端音色），也没有绑这条接入 + 模型的克隆音色'
        }
      }
      const text = textOverride?.trim() || '你好，欢迎光临直播间，这是一条语音合成测试。'
      const route: TtsRoute = {
        provider: connection.providerId,
        connection,
        modelId: spec.id,
        model: spec,
        voice,
        isClone: this.storage.listVoices().some((item) => item.voiceType === voice),
        params: ttsModelParams(connection, spec, spec.id)
      }
      const started = Date.now()
      const audioPath = await this.synthesizeWithRoute(`test-${started}`, text, route)
      // 记下成功时间：开播预检用它提示"凭据可能失效"（docs/07 §8.5）
      this.storage.setConfig({ tts: { lastTestAt: Date.now() } })
      return { ok: true, audioPath, latencyMs: Date.now() - started }
    } catch (error) {
      return { ok: false, error: friendlyError(error) }
    }
  }

  /**
   * 测某条接入 + 模型时用哪个音色：目录第一个系统音色；目录为空（qwen-audio / v3.5 / ICL）
   * 就找绑这条接入 + 模型的 ready 克隆音色。
   */
  private testVoice(connection: TtsConnection, spec: TtsModelSpec): string {
    const catalogFirst = spec.voices[0]?.voices[0]?.id
    if (catalogFirst) return catalogFirst
    const clone = this.storage
      .listVoices()
      .find(
        (voice) =>
          voice.connectionId === connection.id &&
          voice.model === spec.id &&
          voice.status === 'ready' &&
          voice.voiceType.trim()
      )
    return clone?.voiceType ?? ''
  }


  /** 五大服务商统一真流式合成入口（自动套用本场发音词典、五端演法标签编译与完成用量统计） */
  async *synthesizeStream(
    text: string,
    voiceId?: string,
    signal?: AbortSignal,
    perf?: SynthPerformance,
    programId?: string
  ): AsyncGenerator<{ pcm: Buffer; sampleRate: number }> {
    const route = this.withPerformance(this.route(voiceId), perf, programId)
    const lexicon = programId ? this.storage.sessionConfigLatest(programId)?.pronunciationDict : undefined
    const cleaned = toSpeechText(text, lexicon)
    const sendText = this.markupFor(route, cleaned)
    let completed = false
    try {
      if (route.provider === 'bailian') {
        yield* synthesizeBailianStreamAdapter(sendText, route, signal)
      } else if (route.provider === 'minimax') {
        yield* synthesizeMiniMaxStreamAdapter(sendText, route, signal)
      } else if (route.provider === 'fish') {
        yield* synthesizeFishStreamAdapter(sendText, route, signal)
      } else if (route.provider === 'elevenlabs') {
        const prevText = perf?.prevText ?? (programId ? this.lastSpokenTail.get(programId) : undefined)
        yield* synthesizeElevenLabsStreamAdapter(
          sendText,
          route,
          signal,
          prevText || perf?.nextText ? { prevText, nextText: perf?.nextText } : undefined
        )
      } else {
        const sectionId = programId ? this.sectionIdFor(programId) : undefined
        yield* synthesizeVolcanoStreamAdapter(sendText, route, signal, sectionId)
      }
      completed = true
    } finally {
      if (completed) {
        this.rememberSpokenTail(programId, sendText)
        this.recordSynthesis(route, sendText.length, programId)
      }
    }
  }

  async fetchRemoteVoices(connectionId: string, query?: string): Promise<RemoteTtsVoicesResult> {
    const connection = this.storage.ttsConnectionGet(connectionId)
    if (!connection) return { ok: false, voices: [], error: '语音服务接入不存在' }
    return fetchRemoteVoicesAdapter(connection, query)
  }
}

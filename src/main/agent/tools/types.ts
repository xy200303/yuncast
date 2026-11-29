import type { Static, TSchema } from 'typebox'
import { DRAFT_HARD_CAP, DRAFT_UNIT_STATUS_LABEL, PROGRAM_LANGUAGE_LABELS, type AgentStatus, type LaunchResult, type LiveComment, type PlaybackControlAction, type PreflightItem, type ProduceAudioResult, type ProducePlanInfo, type ProgramAudioProgress, type ProgramLanguage } from '../../../shared/types'
import type { SpeechPool } from '../../live/SpeechPool'
import type { KnowledgeService } from '../../project/KnowledgeService'
import type { ProgramService } from '../../project/ProgramService'
import type { StorageService } from '../../db/StorageService'
import type { AudioStyleService } from '../../tts/AudioStyleService'
import type { DraftUnitService } from '../../project/DraftUnitService'
import type { TtsService } from '../../tts/TtsService'
import type { ConnectorService } from '../../live/ConnectorService'
import type { VoiceService } from '../../tts/VoiceService'
import type { TriggerRuntime } from '../../live/TriggerRuntime'
import type { StreamService } from '../../live/stream/StreamService'
import type { ExportService } from '../../project/ExportService'
import type { RecordingService } from '../../system/RecordingService'
import { stripSpeechTags } from '../../../shared/speechTags'
import { isKnownVoiceRef, resolveVoiceRef } from '../../tts/voiceRef'

export interface ToolAgentHost {
  status(): AgentStatus
}

export interface ToolPlaybackHost {
  preflight(programId: string): PreflightItem[]
  audioProgress(programId: string): ProgramAudioProgress
}

/** 调用方身份：agent=内置主播自己调；external=MCP/CLI 外部 agent 调 */
export type ToolCaller = 'agent' | 'external'

/** read=只读查询；write=改内部状态（可逆）；danger=真出声/真开播/删数据/外部副作用 */
export type ToolRisk = 'read' | 'write' | 'danger'

/** ask_director 的确认卡载荷（导演在对话面板里点选回答） */
export interface DirectorAsk {
  text: string
  options: string[]
  timeoutSec: number
  defaultAction?: string
}

/**
 * 工具上下文：handler 拿到的全部依赖。服务实例两侧都有；运行态回调只有对应侧才接得上，
 * handler 里对可能缺失的回调要做兜底（给调用方一条能听懂的指引，而不是炸 undefined）。
 */
export interface ToolCtx {
  caller: ToolCaller

  // ---------- 服务实例（两侧必有） ----------
  pool: SpeechPool
  knowledge: KnowledgeService
  programs: ProgramService
  storage: StorageService
  draftUnits: DraftUnitService
  agent: ToolAgentHost

  // ---------- 可能没接线的服务（null = 没配置/没连上/这一侧不提供） ----------
  tts: TtsService | null
  programPlayback: ToolPlaybackHost | null
  connector: ConnectorService | null
  voices: VoiceService | null
  /** 音频风格解析（百炼 Qwen-Audio）：voice_analyze_style 用 */
  audioStyle?: AudioStyleService | null
  triggers: TriggerRuntime | null
  stream: StreamService | null
  exporter: ExportService | null
  recorder?: RecordingService | null

  // ---------- 运行态回调（按侧接线，缺失时 handler 给指引） ----------
  /** 最近一条评论（speak lane=next 挂 replyTo 用） */
  getLastComment?: () => LiveComment | null
  /** 场景变了：广播状态刷提词器 */
  onSceneChanged?: () => void
  /** 场景推进后装载新场景话术库 */
  onSceneAdvanced?: (sceneIndex: number) => void
  /** 请示导演确认卡（ask_director / 危险操作确认） */
  onDirectorAsk?: (ask: DirectorAsk) => void
  /** 播报控制 pause/resume/skip（agent 侧：广播到渲染进程执行） */
  onPlaybackControl?: (action: PlaybackControlAction) => void
  /** 播报是否被暂停 */
  getSpeakingPaused?: () => boolean
  /** 节目开播态 */
  isLiveActive?: () => boolean
  /** 标记直播间动态批次处理结果 */
  markLiveEvents?: (ids: string[], state: 'handled' | 'ignored') => string
  /** 正式启动当前节目开播（agent 侧的 program_launch） */
  onGoLive?: () => Promise<string>
  /** 从连接器同步商品入库 */
  syncProducts?: () => Promise<{ added: number; updated: number; total: number }>
  /** 系统旁白上对话时间线 */
  notifyTimeline?: (text: string) => void
  /** 选中节目后让主播就位的预热 */
  warmupProgram?: (programId: string) => void
  /** 紧急停止总闸：掐声音+停播放循环+停会话 */
  onEmergencyStop?: () => Promise<void>
  /** Agent 运行状态（会话态/开播态/资产是否过期） */
  getStatus?: () => AgentStatus
  /** 会话绑定的节目（删除保护用） */
  getSessionInfo?: () => { programId: string; purpose: 'live' | 'prep' } | null
  /** 统一音频生产入口：rolling=提前合成全部；prepared=生成节目音频（有外部费用） */
  produceProgramAudio?: (programId: string) => Promise<ProduceAudioResult>
  /** 生产前的合成计划摘要（确认卡用） */
  describeProducePlan?: (programId: string) => ProducePlanInfo
  /** 外部侧开播编排（与 IPC.programLaunch 同口径） */
  launchProgram?: (programId: string, allowPartial: boolean) => Promise<LaunchResult>
  /** 外部侧暂停/恢复播报 */
  setPaused?: (paused: boolean) => void
  /** 外部侧跳过当前这条 */
  skipCurrent?: () => void
  /** 导演指令 → 主播，等本轮 final 文本返回（agent_chat 工具，仅外部侧接线） */
  agentChat?: (text: string, timeoutMs: number) => Promise<string>
  /** 事件近查（events_recent 工具，仅外部侧接线；实时流走 GET /events SSE） */
  eventsRecent?: (limit: number, kinds?: Set<string>) => string
  /** 当前项目目录（bash / read / write / edit 的工作目录；没打开项目时 null） */
  projectRoot?: () => string | null
}

/**
 * 工具定义：唯一事实源。name/parameters/description 一份，内置 agent 的 function-calling
 * schema、MCP 的 inputSchema、CLI 的 schema 输出全部由它生成。
 */
export interface ToolDef<P extends TSchema = TSchema> {
  name: string
  /** UI 工具卡的显示名（中文，一两个字，如「说」「查知识库」） */
  label: string
  /** 域（speech/draft/scene/program/…）：目录分组和文档用 */
  domain: string
  risk: ToolRisk
  /** 暴露面：agent=内置主播可调；mcp=外部 MCP/CLI 可调 */
  expose: { agent?: boolean; mcp?: boolean }
  /**
   * 描述四要素：干什么+什么时候用 → 副作用（出声/开播/删除明说）→ id 从哪个工具拿 → 返回什么。
   * 误用警告直接写进来（"要做 X 用 Y，别用这个"）。
   */
  description: string
  parameters: P
  /** 实现：返回给人看的文本（模型/外部 agent 读）。出错 throw，适配层统一包成「操作被拒绝：…」 */
  handler: (ctx: ToolCtx, params: Static<P>) => string | Promise<string>
}

export function defineTool<P extends TSchema>(def: ToolDef<P>): ToolDef<P> {
  return def
}

/**
 * 稿内演法标记的工具参数提示（speak/draft_write/draft_add/draft_edit 的 text 参数共用）：
 * 模型写稿时最常读的是工具 schema——分工写在这比写在手册里管用。
 * 完整教学在 system prompt 的「局部演法」段（PromptTemplateService.markupSection）。
 */
export const MARKUP_HINT =
  '高密度真人口播流（严禁散文文艺腔、严禁连发三个「吧？对吧？是不是？」同构反问）：① 开口直奔直播间现场互动与核心干货，句句顺畅连贯往前推，严禁在句中乱塞 <pause> 挖出死寂空洞，严禁每段机械硬塞 <fx>轻笑</fx>/<fx>换气</fx>（整场每隔三四段在真正好笑/感慨处偶发点缀 1 个 <fx>轻笑</fx> 或 <fx>叹气</fx> 即可，快节奏直播答疑/带货保持 0 标签一气呵成最像真人！）；② 严禁在 <cot> 或 delivery 里写「压低声音/悄悄话/咬耳朵/耳语/放轻放缓」（中文一旦变耳语会丢四声调沦为沙哑机械音！想强调重点一律写「贴麦笃定加重实声说」）；③ delivery 保持全场声线与快慢基调统一（20~45 字干练口播状态描述，切忌一段快一段慢）'

/**
 * 音色优先级：显式指定的主播名称/音色 id > 本场默认音色。
 * 名称在这里统一解析成 voiceType；都没有返回 undefined（调用方必须报错，不兜底到音色库第一把）。
 */
export function resolveVoice(ctx: ToolCtx, programId: string, voice?: string): string | undefined {
  const explicit = resolveVoiceRef(ctx.storage, voice)
  if (explicit) return explicit
  return resolveVoiceRef(ctx.storage, ctx.storage.sessionConfigLatest(programId)?.voiceId)
}

/** 指了个不存在的音色就当场拦下：静默落成默认音色会让读稿的人以为换人了 */
export function speakerRefIssue(ctx: ToolCtx, voice: string | undefined): string | null {
  const raw = (voice ?? '').trim()
  if (!raw || isKnownVoiceRef(ctx.storage, raw)) return null
  return `没有这个音色：「${raw}」——先用 voice_list 看音色库里的名字（不传 voice 就用本场默认音色）`
}

// ---------- 底稿/场景工具共用的小工具 ----------

export const DRAFT_STATUS = DRAFT_UNIT_STATUS_LABEL

export function activeProgramId(ctx: ToolCtx): string | null {
  return ctx.programs.getActive().program?.id ?? null
}

/** 当前节目的知识范围（knowledge_search/price_check 只查节目配置的条目/文件；无节目 = 全库） */
export function knowledgeScope(ctx: ToolCtx) {
  return ctx.programs.getActive().program?.knowledgeScope
}

export function currentSceneId(ctx: ToolCtx): string {
  return ctx.programs.currentScene()?.scene.id ?? ''
}

export function sceneTitleOf(ctx: ToolCtx, sceneId: string): string {
  if (sceneId === '') return '全场通用'
  const bound = ctx.programs.getActive().outline
  return bound?.scenes.find((s) => s.id === sceneId)?.title ?? sceneId
}

/** 没选节目时的一句指引（返回 null = 有节目，放行） */
export function requireProgram(ctx: ToolCtx): string | null {
  return activeProgramId(ctx) ? null : '当前没有节目：先在界面里选中一个节目（或外部调 program_activate），再管理底稿'
}

/** 底稿库成本闸：到顶返回提示文案，没到返回 null */
export function draftCapHit(ctx: ToolCtx): string | null {
  const programId = activeProgramId(ctx)
  if (!programId) return null
  const count = ctx.draftUnits.list(programId).length
  return count >= DRAFT_HARD_CAP
    ? `底稿库已到硬上限（${count}/${DRAFT_HARD_CAP} 段）——这是成本闸：开播后池子空了会循环已有底稿（音频复用，不重新合成）。要加新说法先 draft_remove 腾位置`
    : null
}

/** 结果行里的库存展示：只报数（上限是内部成本闸，不暴露给主播当目标） */
export function draftStockLine(ctx: ToolCtx): string {
  const programId = activeProgramId(ctx)
  if (!programId) return ''
  const total = ctx.draftUnits.list(programId).length
  return `；全场 ${total} 段`
}

/**
 * 形态单调性检测（draft_write 的软反馈）：一批桥段全是同一种类型（≥3 段）就提醒换形态——
 * 一场戏全是叫卖或全是故事都平，类型穿插才有起伏。
 */
export function bitTypeMonotony(types: string[]): string | null {
  if (types.length < 3) return null
  const first = types[0].trim()
  if (!first) return null
  if (types.every((t) => t.trim() === first)) return `这批 ${types.length} 段全是「${first}」类型`
  return null
}

/** 某种文字的出现次数（正字法检查用） */
function countScript(text: string, pattern: RegExp): number {
  return (text.match(pattern) ?? []).length
}

/**
 * 播出语言正字法：正文（剥掉 <cot>/<fx>/<pause> 后）是不是本场语言的文字。
 * 中文节目看汉字；日语必须有假名（纯汉字段落就是中文稿）；拉丁语系看拉丁字母占比。
 */
function matchesLanguage(language: ProgramLanguage, text: string): boolean {
  const cjk = countScript(text, /[\u3400-\u9fff]/g)
  const kana = countScript(text, /[\u3040-\u30ff]/g)
  const latin = countScript(text, /[A-Za-z]/g)
  switch (language) {
    case 'Japanese':
      return kana >= 2 && kana / Math.max(1, kana + cjk) >= 0.1
    case 'Korean':
      return countScript(text, /[\uac00-\ud7af\u1100-\u11ff]/g) >= 2
    case 'Russian':
      return countScript(text, /[\u0400-\u04ff]/g) >= 2
    case 'Thai':
      return countScript(text, /[\u0e00-\u0e7f]/g) >= 2
    case 'Khmer':
      return countScript(text, /[\u1780-\u17ff]/g) >= 2
    case 'Lao':
      return countScript(text, /[\u0e80-\u0eff]/g) >= 2
    case 'Burmese':
      return countScript(text, /[\u1000-\u109f]/g) >= 2
    default:
      // 英/德/法/意/西/葡/印尼/马来/菲律宾：拉丁字母为主
      return latin > 0 && latin / Math.max(1, latin + cjk) >= 0.6
  }
}

/**
 * 写稿语言闸：本场语言不是 auto 时，正文必须是该语言的文字，否则拒收。
 * 提示词写了规矩，但模型会从旧稿/存档文件里搬原文——中文稿混进日语节目只有代码能拦住。
 * 返回 null = 通过；有返回值 = 给模型看的拒收原因。
 */
export function languageMismatch(ctx: ToolCtx, text: string): string | null {
  const programId = activeProgramId(ctx)
  if (!programId) return null
  const language = ctx.storage.sessionConfigLatest(programId)?.language ?? 'auto'
  // 中文/自动不设闸：模型本来就倾向写中文，中英夹杂的商品名也正常，别误伤
  if (language === 'auto' || language === 'Chinese') return null
  if (matchesLanguage(language, stripSpeechTags(text))) return null
  const label = PROGRAM_LANGUAGE_LABELS[language] ?? language
  return `这段不是${label}：本场播出语言是「${label}」，正文必须用${label}写（中文只放 textZh 做对照）。请整段用${label}重写后再入库`
}

/** 演法/风格这类元数据一律中文：只有正文用本场语言。出现泰/日/韩/俄文字却一个汉字都没有就让人重写 */
export function deliveryLanguageIssue(delivery: string | undefined): string | null {
  const text = (delivery ?? '').trim()
  if (!text) return null
  if (/[一-鿿]/.test(text)) return null
  if (!/[฀-๿぀-ヿ가-힯Ѐ-ӿ]/.test(text)) return null
  return '演法要用中文写（只有正文 text 用本场语言）：把它改成中文的一句话，比如「压低声音、语速放慢」'
}

/** 多条一起查（draft_write 一批）：返回第几段不合格 + 原因 */
export function languageMismatchOf(
  ctx: ToolCtx,
  texts: string[]
): { index: number; message: string } | null {
  for (let i = 0; i < texts.length; i++) {
    const message = languageMismatch(ctx, texts[i])
    if (message) return { index: i, message }
  }
  return null
}

/** 触发器显示名（查不到标注已删除） */
export function triggerLabel(ctx: ToolCtx, id: string): string {
  const found = ctx.triggers?.list().find((t) => t.id === id)
  return found ? found.name : `${id}（已不存在）`
}

/**
 * 破坏性操作两段确认：内置 AI（agent 侧）没 confirmed 时发导演确认卡；
 * requireExternalConfirm=true 时外部侧同样要求确认，默认外部侧本身是导演角色直接放行。
 */
export function askConfirm(ctx: ToolCtx, summary: string, requireExternalConfirm = false): string | null {
  if (ctx.caller === 'external' && !requireExternalConfirm) return null
  if (!ctx.onDirectorAsk) return '确认通道没接上（ask_director 不可用）：破坏性操作不能执行，让导演在界面手动操作'
  ctx.onDirectorAsk({
    text: summary,
    options: ['确认执行', '取消'],
    timeoutSec: 300,
    defaultAction: '不执行，保持现状'
  })
  return (
    `这是破坏性/对外操作，已向导演发确认卡（5 分钟内有效）：\n${summary}\n` +
    `导演答复「确认执行」后，带 confirmed=true 重新调用本工具才真正执行；导演没确认前不要重复调用，保持现状`
  )
}

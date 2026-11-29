import type { Agent, AgentMessage } from '@earendil-works/pi-agent-core'
import {
  normalizeContext,
  retryAssistantCall,
  type AssistantMessage,
  type Message,
  type Model,
  type UserMessage
} from '@earendil-works/pi-ai'
import { estimateContextTokens } from '@earendil-works/pi-ai/utils/estimate'
import type { UsageKind } from '../../shared/types'
import type { PromptTemplateService } from './PromptTemplateService'
import { streamLlmModel } from '../providers/llmModel'
import type { LlmApi } from '../providers/registry'

const COMPACT_RESERVE_TOKENS = 16_384
const COMPACT_KEEP_RECENT_TOKENS = 20_000
const SUMMARY_TRANSCRIPT_MAX_CHARS = 50_000
export const LLM_TIMEOUT_MS = 60_000


/**
 * AgentService 的纯文本/估算助手（从 AgentService 抽出：消息文本抽取、token 粗估、压缩钳制、一行摘要）。
 * 全是纯函数：不碰状态，单测/复用都方便。
 */

/** 压缩保留区的超大消息钳制：单条文本超过这个长度就截断（只动文本，不动消息结构） */
const CLAMP_MESSAGE_CHARS = 4000

/**
 * 超大消息截断：一条巨型工具结果（全量列表/长文）就能把压完的上下文重新顶过阈值造成死循环。
 * 只截文本内容，角色、toolCall/toolResult 配对等结构原样保留。
 */
function clampOversizedMessages(messages: AgentMessage[]): AgentMessage[] {
  return messages.map((message) => {
    const m = message as { content?: unknown }
    if (typeof m.content === 'string') {
      return m.content.length > CLAMP_MESSAGE_CHARS
        ? ({ ...message, content: `${m.content.slice(0, CLAMP_MESSAGE_CHARS)}…（超长已截断）` } as AgentMessage)
        : message
    }
    if (!Array.isArray(m.content)) return message
    let changed = false
    const content = m.content.map((part) => {
      const p = part as { type?: string; text?: string }
      if (p.type === 'text' && typeof p.text === 'string' && p.text.length > CLAMP_MESSAGE_CHARS) {
        changed = true
        return { ...(part as Record<string, unknown>), text: `${p.text.slice(0, CLAMP_MESSAGE_CHARS)}…（超长已截断）` }
      }
      return part
    })
    return changed ? ({ ...message, content } as AgentMessage) : message
  })
}

/** 单条消息的粗估 tokens：中文按字算（≈1 token/字），其余按 4 字符 ≈ 1 token。
 *  pi-ai 的 estimateMessageTokens 是 chars/4，对中文小三倍不止，切分保留额度会虚放大。 */
export function estimateMsgTokens(message: AgentMessage): number {
  const m = message as { content?: unknown }
  let text = ''
  if (typeof m.content === 'string') {
    text = m.content
  } else if (Array.isArray(m.content)) {
    for (const part of m.content) {
      const p = part as { type?: string; text?: string; name?: string; arguments?: unknown }
      if (p.type === 'text' && p.text) text += p.text
      else if (p.type === 'toolCall') text += (p.name ?? '') + JSON.stringify(p.arguments ?? '')
    }
  }
  let cjk = 0
  let other = 0
  for (const ch of text) {
    if ((ch.codePointAt(0) ?? 0) > 0x2e7f) cjk += 1
    else other += 1
  }
  return Math.ceil(cjk + other / 4) + 8
}

/** 把一条消息渲染成摘要模型看得懂的一行（压缩时喂旧对话用） */
function renderMessageForSummary(message: AgentMessage): string {
  const m = message as { role?: string; content?: unknown; toolName?: string }
  const roleLabel =
    m.role === 'user' ? '导演/观众' : m.role === 'assistant' ? '导演' : m.role === 'toolResult' ? `工具结果(${m.toolName ?? ''})` : '系统'
  const parts: string[] = []
  if (typeof m.content === 'string') {
    parts.push(m.content)
  } else if (Array.isArray(m.content)) {
    for (const part of m.content) {
      const p = part as { type?: string; text?: string; name?: string }
      if (p.type === 'text' && p.text) parts.push(p.text)
      else if (p.type === 'toolCall') parts.push(`[调用工具 ${p.name ?? ''}]`)
    }
  }
  const text = parts.join(' ').replace(/\s+/g, ' ').trim()
  return `${roleLabel}: ${text.slice(0, 300)}`
}

/**
 * 把工具的入参/结果压成一行短摘要给工具卡片用（渲染层只展示一行，全文放 title）。
 * 工具结果是 `{ content: [{ type: 'text', text }] }`，直接抽文本比 JSON 好读得多。
 */
export function oneLine(value: unknown, max: number): string {
  let raw: string
  if (typeof value === 'string') {
    raw = value
  } else if (Array.isArray(value)) {
    raw = value.map((item) => oneLine(item, max)).join(' ')
  } else if (value && typeof value === 'object') {
    const content = (value as { content?: unknown }).content
    if (Array.isArray(content)) {
      raw = content
        .map((part) => {
          const text = (part as { text?: unknown })?.text
          return typeof text === 'string' ? text : ''
        })
        .filter(Boolean)
        .join(' ')
    } else {
      try {
        raw = JSON.stringify(value) ?? String(value)
      } catch {
        raw = String(value)
      }
    }
  } else {
    raw = String(value)
  }
  const flat = raw.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

/**
 * 「最近动作」清单：压缩把旧消息吞掉后，模型只能看到摘要正文——它常常忘了自己刚做过什么，
 * 于是回头把自己上一步的成果"撤掉"（实测发生过）。这里从旧消息尾部抽最近几次工具调用，
 * 用代码拼一条清单附在摘要后面：不花 LLM 调用，也不会被摘要模型漏写。
 */
function renderRecentActions(messages: AgentMessage[], limit = 6): string {
  const calls: { name: string; args: string }[] = []
  for (const message of messages) {
    const m = message as { role?: string; content?: unknown }
    if (!Array.isArray(m.content)) continue
    for (const part of m.content as { type?: string; name?: string; arguments?: unknown }[]) {
      if (part?.type !== 'toolCall') continue
      let args = ''
      try {
        args = JSON.stringify(part.arguments ?? {})
      } catch {
        args = ''
      }
      calls.push({ name: String(part.name ?? ''), args })
    }
  }
  if (calls.length === 0) return ''
  return calls
    .slice(-limit)
    .map((call) => `- ${call.name}(${call.args.length > 160 ? `${call.args.slice(0, 160)}…` : call.args})`)
    .join('\n')
}


function compactThreshold(contextWindow: number): number {
  return contextWindow - Math.min(COMPACT_RESERVE_TOKENS, Math.floor(contextWindow * 0.4))
}

function assembleCompacted(
  system: AgentMessage | undefined,
  note: AgentMessage,
  recent: AgentMessage[],
  contextWindow: number
): AgentMessage[] {
  const threshold = compactThreshold(contextWindow)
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

export async function runContextCompaction(opts: {
  agent: Agent
  messages: AgentMessage[]
  contextWindow: number
  model: Model<LlmApi>
  apiKey: string
  signal?: AbortSignal
  prompts: PromptTemplateService
  onBeginCard: () => void
  onEndOk: (tokensBefore: number) => void
  onEndError: (detail: string) => void
  onRecordUsage: (kind: UsageKind, message: AssistantMessage) => void
  onPersistSession: () => void
}): Promise<AgentMessage[]> {
  const { agent, messages, contextWindow, model, apiKey, signal, prompts } = opts
  let tokensBefore: number
  try {
    tokensBefore = estimateContextTokens(messages as readonly Message[]).tokens
  } catch {
    return messages
  }
  if (tokensBefore <= compactThreshold(contextWindow)) return messages
  const system = (messages[0] as { role?: string })?.role === 'system' ? messages[0] : undefined
  const body = system ? messages.slice(1) : messages.slice()
  const keepLimit = Math.min(
    COMPACT_KEEP_RECENT_TOKENS,
    Math.max(2000, Math.floor(compactThreshold(contextWindow) / 2))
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
  if (split <= 0) return messages
  const oldPart = body.slice(0, split)
  const recent = clampOversizedMessages(body.slice(split))
  opts.onBeginCard()

  let noteText: string
  try {
    const transcript = oldPart
      .map(renderMessageForSummary)
      .join('\n')
      .slice(-SUMMARY_TRANSCRIPT_MAX_CHARS)
    const summaryMessage: UserMessage = {
      role: 'user',
      content: [{ type: 'text', text: prompts.render('compact.summary_prompt', { transcript }) }],
      timestamp: Date.now()
    }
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
    opts.onRecordUsage('compact', result)
    if (result.stopReason === 'error' || result.stopReason === 'aborted' || !summaryText) {
      throw new Error(result.errorMessage ?? '摘要为空')
    }
    const recentActions = renderRecentActions(oldPart)
    noteText =
      prompts.render('compact.summary_note', { summary: summaryText }) +
      (recentActions ? `\n\n【最近动作·自动记录】压缩前你依次调用过这些工具（照此判断现状，别重复做或误撤）：\n${recentActions}` : '')
  } catch (error) {
    console.error('[YunCast] 上下文压缩的摘要失败，改硬截断:', error)
    opts.onEndError(
      `摘要失败（${error instanceof Error ? error.message.slice(0, 120) : String(error)}），已直接丢弃最旧记录`
    )
    noteText = prompts.render('compact.overflow_note')
    const note: UserMessage = {
      role: 'user',
      content: [{ type: 'text', text: noteText }],
      timestamp: Date.now()
    }
    agent.state.messages = assembleCompacted(system, note as AgentMessage, recent, contextWindow)
    opts.onPersistSession()
    return agent.state.messages
  }

  const note: UserMessage = {
    role: 'user',
    content: [{ type: 'text', text: noteText }],
    timestamp: Date.now()
  }
  agent.state.messages = assembleCompacted(system, note as AgentMessage, recent, contextWindow)
  opts.onEndOk(tokensBefore)
  opts.onPersistSession()
  return agent.state.messages
}

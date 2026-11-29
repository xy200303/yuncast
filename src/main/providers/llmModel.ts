import { normalizeContext, type Model, type SimpleStreamOptions, type TranscriptContext, type UserMessage } from '@earendil-works/pi-ai'
import { streamSimple as streamCompletions } from '@earendil-works/pi-ai/api/openai-completions'
import { streamSimple as streamResponses } from '@earendil-works/pi-ai/api/openai-responses'
import { streamSimple as streamAnthropic } from '@earendil-works/pi-ai/api/anthropic-messages'
import { streamSimple as streamGoogle } from '@earendil-works/pi-ai/api/google-generative-ai'
import {
  type DirectorConfig,
  type ModelConnection,
  type ModelFetchResult,
  type ModelTestResult,
  type ThinkingLevelChoice
} from '../../shared/types'
import {
  connectionFirstModel,
  getLlmProvider,
  isModelConnectionReady,
  resolveLlmApi,
  type LlmApi,
  type ResolvedModel
} from './registry'
import { translateError } from '../system/errorTranslate'
import type { StorageService } from '../db/StorageService'

const MODEL_MISSING_HINT = '还没给导演配大脑：到设置 → 语言模型，给导演选一个接入和模型'

/** 真实调用测试超时（ms） */
const TEST_TIMEOUT_MS = 18_000
/** 拉取远端模型列表超时（ms） */
const FETCH_MODELS_TIMEOUT_MS = 10_000

/** 上下文窗口兜底值：服务商没声明、接入上也没配模型级窗口时用 */
const FALLBACK_CONTEXT_WINDOW = 128_000

/** 该服务商的模型 id 建议（设置页模型列表的下拉建议；本地服务只能手打） */
export async function listProviderModels(providerId: string): Promise<string[]> {
  return getLlmProvider(providerId)?.modelSuggestions ?? []
}

/**
 * 解析导演大脑该用哪个模型（开播与会话启动共用）：
 * directorConfig 上选的接入 + 模型，接入要可用、模型要在接入列表里——没选齐就抛中文错误，
 * 调用方把 message 给 UI。没有兜底：用哪个大脑必须明确。
 */
export function resolveModelForDirector(
  storage: StorageService,
  director: DirectorConfig
): ResolvedModel {
  const bound = director.modelConnectionId ? storage.connectionGet(director.modelConnectionId) : null
  if (!bound) throw new Error(MODEL_MISSING_HINT)
  if (!isModelConnectionReady(bound, getLlmProvider(bound.providerId))) {
    throw new Error(
      `导演大脑选的接入「${bound.name}」还没配齐：到设置 → 语言模型补齐密钥和模型列表`
    )
  }
  const requested = director.model.trim()
  if (!requested || !bound.models.includes(requested)) throw new Error(MODEL_MISSING_HINT)
  return {
    connectionId: bound.id,
    providerId: bound.providerId,
    params: bound.params,
    model: requested,
    // 模型级窗口 + 思考强度（接入上配的）：自动压缩的标尺 / 思考流开关
    ...(bound.modelContextWindows?.[requested]
      ? { contextWindow: bound.modelContextWindows[requested] }
      : {}),
    ...(bound.modelThinkingLevels?.[requested]
      ? { thinkingLevel: bound.modelThinkingLevels[requested] }
      : {}),
    ...(bound.modelParams?.[requested] ? { advanced: bound.modelParams[requested] } : {})
  }
}

/**
 * 解析直播互动期的极速模型：
 * 若用户在导演大脑配置了独立的「直播互动模型」且该接入与模型可用，优先使用低延迟互动模型；
 * 未配置或不可用时无感回退到主大脑（resolveModelForDirector）。
 */
export function resolveModelForLive(
  storage: StorageService,
  director: DirectorConfig
): ResolvedModel {
  const liveConnId = (director.liveModelConnectionId ?? '').trim()
  const liveModel = (director.liveModel ?? '').trim()
  if (liveConnId && liveModel) {
    const bound = storage.connectionGet(liveConnId)
    if (bound && isModelConnectionReady(bound, getLlmProvider(bound.providerId)) && bound.models.includes(liveModel)) {
      return {
        connectionId: bound.id,
        providerId: bound.providerId,
        params: bound.params,
        model: liveModel,
        ...(bound.modelContextWindows?.[liveModel]
          ? { contextWindow: bound.modelContextWindows[liveModel] }
          : {}),
        ...(bound.modelThinkingLevels?.[liveModel]
          ? { thinkingLevel: bound.modelThinkingLevels[liveModel] }
          : {}),
        ...(bound.modelParams?.[liveModel] ? { advanced: bound.modelParams[liveModel] } : {})
      }
    }
  }
  return resolveModelForDirector(storage, director)
}

export interface PreparedLlm {
  /** 手工构造的模型描述（pi-ai 直接吃，不需要 models.json/目录）；协议由接入配置决定 */
  model: Model<LlmApi>
  /** 凭据：随 stream options 注入，不落盘 */
  apiKey: string
  modelLabel: string
  /** 自动压缩的标尺：接入上配的模型级窗口 > 服务商声明 > 128k 兜底 */
  contextWindow: number
  /** 思考强度（接入的模型级配置）：off = 不思考；responses 映射 reasoning effort，completions 解析 reasoning_content，anthropic 映射 thinking budget */
  thinkingLevel: ThinkingLevelChoice
  /** 温度（接入的模型级高级参数）：undefined = 服务商默认 */
  temperature?: number
  /** 多模态（接入的模型级高级参数）：开了图像附件才进会话 */
  vision: boolean
}

/**
 * 规整 Base URL：去掉尾部斜杠与常见的误填子路径（如把 /chat/completions 或 /v1/messages 一起粘了进来），
 * 减少因路径拼接导致的 404。
 */
function normalizeBaseUrl(raw: string, api: LlmApi): string {
  let url = raw.trim().replace(/\/+$/, '')
  if (api === 'openai-completions') {
    url = url.replace(/\/chat\/completions$/i, '')
  } else if (api === 'openai-responses') {
    url = url.replace(/\/responses$/i, '')
  } else if (api === 'anthropic-messages') {
    url = url.replace(/\/v1\/messages$/i, '').replace(/\/messages$/i, '')
  }
  return url
}

/**
 * 按模型的四大标准协议分发到对应的 pi-ai 流实现：
 * openai-completions / openai-responses / anthropic-messages / google-generative-ai。
 */
export function streamLlmModel(
  model: Model<LlmApi>,
  context: TranscriptContext,
  options?: SimpleStreamOptions
) {
  if (model.api === 'openai-responses') {
    return streamResponses(model as Model<'openai-responses'>, context, options)
  }
  if (model.api === 'anthropic-messages') {
    return streamAnthropic(model as Model<'anthropic-messages'>, context, options)
  }
  if (model.api === 'google-generative-ai') {
    return streamGoogle(model as Model<'google-generative-ai'>, context, options)
  }
  return streamCompletions(model as Model<'openai-completions'>, context, options)
}

/**
 * LLM 会话准备（导演会话用，直播/写稿/真实模型测试同一条装配线）：
 * 接入配置 → 手工构造 Model 对象。地址/密钥/模型名由 manifest 的 toModelConfig 给出，
 * 协议由接入级配置 params.apiProtocol 决定（缺省走服务商预设 defaultApi）。
 */
export async function prepareLlmModel(resolved: ResolvedModel): Promise<PreparedLlm> {
  const def = getLlmProvider(resolved.providerId)
  if (!def) throw new Error(`不认识的服务商：${resolved.providerId}（到设置 → 语言模型里重新选一个）`)

  const { baseUrl: rawBaseUrl, apiKey, model: modelId } = def.toModelConfig(resolved.params, resolved.model)
  if (!modelId) throw new Error(`还没选模型：${def.label}（设置 → 语言模型里给它加一个模型）`)
  const api = resolveLlmApi(def, resolved.params)
  const baseUrl = normalizeBaseUrl(rawBaseUrl, api)
  if (!baseUrl) throw new Error(`还没填 API 地址（${def.label}）`)

  const contextWindow = resolved.contextWindow ?? def.capabilities.contextWindow ?? FALLBACK_CONTEXT_WINDOW
  const thinkingLevel: ThinkingLevelChoice = resolved.thinkingLevel ?? 'off'
  const advanced = resolved.advanced ?? {}
  const model: Model<LlmApi> = {
    id: modelId,
    name: modelId,
    api,
    provider: resolved.providerId,
    baseUrl,
    // 多模态是模型级配置（接入编辑器模型行「高级」里开）：开了图像附件才进会话
    input: advanced.vision ? ['text', 'image'] : ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    // reasoning=true 才会解析/回传思考流（completions 的 reasoning_content / responses 的 reasoning effort）；关了思考就别开
    reasoning: thinkingLevel !== 'off',
    contextWindow,
    maxTokens: advanced.maxTokens ?? 8192
  }
  return {
    model,
    apiKey,
    modelLabel: `${def.label} · ${modelId}`,
    contextWindow,
    thinkingLevel,
    temperature: advanced.temperature,
    vision: advanced.vision === true
  }
}

/**
 * 真实模型调用测试（所测即所得）：
 * 复用运行时的 prepareLlmModel + streamLlmModel（走 pi-ai 四大标准协议的真实流式链路），
 * 实测首字延迟（TTFT）、总耗时与真实回复文本——避免手写简化 fetch 误判“假 200”或漏检协议不兼容。
 */
export async function testModelConnection(
  connection: ModelConnection,
  model?: string
): Promise<ModelTestResult> {
  const def = getLlmProvider(connection.providerId)
  if (!def) return { ok: false, error: `不认识的服务商：${connection.providerId}` }
  const missing = def.configFields.filter(
    (field) => field.secret && !field.optional && !String(connection.params[field.key] ?? '').trim()
  )
  if (missing.length > 0) {
    return {
      ok: false,
      error: `这条接入的 ${missing.map((f) => f.label).join('、')} 为空：请先填写后再测试`
    }
  }
  const target = (model ?? '').trim() || connectionFirstModel(connection, def)
  if (!target) return { ok: false, error: `还没有模型（${def.label}）：先加一个模型再测` }

  const startedAt = Date.now()
  let ttftMs: number | undefined
  try {
    const prepared = await prepareLlmModel({
      connectionId: connection.id,
      providerId: connection.providerId,
      params: connection.params,
      model: target,
      thinkingLevel: connection.modelThinkingLevels?.[target] ?? 'off',
      advanced: {
        ...(connection.modelParams?.[target] ?? {}),
        // 测试只要求简短回复，上限给 64 避免思考模型或网关报 max_tokens 过小
        maxTokens: Math.min(256, Math.max(64, connection.modelParams?.[target]?.maxTokens ?? 64))
      }
    })
    const ping: UserMessage = {
      role: 'user',
      content: [{ type: 'text', text: '请只回复 OK' }],
      timestamp: Date.now()
    }
    const stream = streamLlmModel(prepared.model, normalizeContext({ messages: [ping] }), {
      apiKey: prepared.apiKey,
      timeoutMs: TEST_TIMEOUT_MS,
      maxRetries: 0
    })
    for await (const ev of stream) {
      if (ttftMs === undefined && (ev.type === 'text_delta' || ev.type === 'thinking_delta')) {
        ttftMs = Date.now() - startedAt
      }
    }
    const finalMsg = await stream.result()
    const latencyMs = Date.now() - startedAt
    if (finalMsg.stopReason === 'error') {
      const raw = finalMsg.errorMessage || '模型返回错误（无详情）'
      const { friendly, detail } = translateError(raw)
      return { ok: false, error: friendly, detail: detail !== friendly ? detail : undefined, latencyMs }
    }
    const textReply = finalMsg.content
      .map((part) => (part.type === 'text' ? part.text : ''))
      .join('')
      .trim()
    const thinkingReply = finalMsg.content
      .map((part) => (part.type === 'thinking' ? part.thinking : ''))
      .join('')
      .trim()
    const reply = (textReply || thinkingReply).replace(/\s+/g, ' ').slice(0, 60)
    if (!reply && finalMsg.stopReason !== 'stop' && finalMsg.stopReason !== 'length') {
      return {
        ok: false,
        error: '接口未返回有效回复内容，请检查 API 协议、地址与模型名是否匹配',
        latencyMs
      }
    }
    return { ok: true, latencyMs, ttftMs: ttftMs ?? latencyMs, reply: reply || 'OK' }
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error)
    const { friendly, detail } = translateError(raw)
    return {
      ok: false,
      error: friendly,
      detail: detail !== friendly ? detail : undefined,
      latencyMs: Date.now() - startedAt
    }
  }
}

/**
 * 从远端 /models 接口拉取可用模型列表（支持四大协议的标准模型列表端点）。
 * 失败时给出清晰提示，不影响手动输入或从内置建议选择。
 */
export async function fetchConnectionModels(connection: ModelConnection): Promise<ModelFetchResult> {
  const def = getLlmProvider(connection.providerId)
  if (!def) return { ok: false, error: `不认识的服务商：${connection.providerId}` }
  const cfg = def.toModelConfig(connection.params, '')
  const api = resolveLlmApi(def, connection.params)
  const base = normalizeBaseUrl(cfg.baseUrl, api)
  if (!base) return { ok: false, error: '请先填写 API 地址' }

  try {
    let url: string
    const headers: Record<string, string> = {}
    if (api === 'google-generative-ai') {
      url = `${base}/models${cfg.apiKey ? `?key=${encodeURIComponent(cfg.apiKey)}` : ''}`
    } else if (api === 'anthropic-messages') {
      url = base.endsWith('/v1') ? `${base}/models` : `${base}/v1/models`
      if (cfg.apiKey) headers['x-api-key'] = cfg.apiKey
      headers['anthropic-version'] = '2023-06-01'
    } else {
      url = `${base}/models`
      if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`
    }

    const res = await fetch(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(FETCH_MODELS_TIMEOUT_MS)
    })
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      const { friendly } = translateError(`${res.status} ${body.slice(0, 200)}`)
      return { ok: false, error: `拉取模型失败（HTTP ${res.status}）：${friendly}` }
    }
    const json = (await res.json()) as {
      data?: { id?: string }[]
      models?: { name?: string; id?: string }[]
    }
    let ids: string[] = []
    if (Array.isArray(json.data)) {
      ids = json.data.map((item) => String(item?.id ?? '').trim()).filter(Boolean)
    } else if (Array.isArray(json.models)) {
      ids = json.models
        .map((item) => String(item?.id ?? item?.name ?? '').replace(/^models\//, '').trim())
        .filter(Boolean)
    }
    const unique = [...new Set(ids)].sort((a, b) => a.localeCompare(b))
    if (unique.length === 0) return { ok: false, error: '该接口返回了空模型列表，请手动添加模型 ID' }
    return { ok: true, models: unique }
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error)
    return { ok: false, error: `拉取模型列表失败：${translateError(raw).friendly}` }
  }
}

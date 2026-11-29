import type {
  LlmProviderDef,
  LlmProviderManifest,
  ModelAdvancedParams,
  ModelConnection,
  ThinkingLevelChoice,
  TtsConnection,
  TtsModelSpec,
  TtsProvider,
  TtsProviderManifest
} from '../../shared/types'
import { customProvider } from './llm/custom'
import { anthropicProvider, googleProvider, minimaxProvider, openRouterProvider } from './llm/extraProviders'
import { openAiProvider } from './llm/openai'
import { piCloudProviders } from './llm/piCloud'
import { bailianTtsProvider } from './tts/bailian'
import { elevenlabsTtsProvider } from './tts/elevenlabs'
import { fishTtsProvider } from './tts/fish'
import { minimaxTtsProvider } from './tts/minimax'
import { volcanoTtsProvider } from './tts/volcano'

export type { LlmProviderDef, LlmProviderManifest, TtsProviderManifest }

/** LLM 接入支持的四大标准协议（pi-ai 原生实现） */
export type LlmApi =
  | 'openai-completions'
  | 'openai-responses'
  | 'anthropic-messages'
  | 'google-generative-ai'

export function resolveLlmApi(
  def: Pick<LlmProviderDef, 'defaultApi'>,
  params: Record<string, string | number | boolean>
): LlmApi {
  const chosen = String(params.apiProtocol ?? '') || def.defaultApi
  switch (chosen) {
    case 'responses':
      return 'openai-responses'
    case 'anthropic':
      return 'anthropic-messages'
    case 'google':
      return 'google-generative-ai'
    default:
      return 'openai-completions'
  }
}

export interface ResolvedModel {
  connectionId: string | null
  providerId: string
  params: Record<string, string | number | boolean>
  model: string
  contextWindow?: number
  thinkingLevel?: ThinkingLevelChoice
  advanced?: ModelAdvancedParams
}

const LLM_PROVIDER_DEFS: LlmProviderDef[] = [
  ...piCloudProviders,
  openAiProvider,
  anthropicProvider,
  googleProvider,
  openRouterProvider,
  minimaxProvider,
  customProvider
]

export function listLlmProviders(): LlmProviderManifest[] {
  return LLM_PROVIDER_DEFS.map(({ toModelConfig: _toModelConfig, ...manifest }) => manifest)
}

export function getLlmProvider(id: string): LlmProviderDef | undefined {
  return LLM_PROVIDER_DEFS.find((def) => def.id === id)
}

export function secretFieldKeys(providerId: string): string[] {
  return (getLlmProvider(providerId)?.configFields ?? [])
    .filter((field) => field.secret)
    .map((field) => field.key)
}

export function connectionFirstModel(
  connection: Pick<ModelConnection, 'models'>,
  def: LlmProviderDef | undefined
): string {
  const models = connection.models.filter((model) => model.trim())
  return models[0] ?? def?.defaultModel ?? ''
}

export function isModelConnectionReady(
  connection: Pick<ModelConnection, 'models' | 'params'>,
  def: LlmProviderDef | undefined
): boolean {
  if (!def) return false
  if (connection.models.filter((model) => model.trim()).length === 0) return false
  return def.configFields.every((field) => {
    if (!field.secret || field.optional) return true
    return String(connection.params[field.key] ?? '').trim().length > 0
  })
}

const TTS_PROVIDER_DEFS: TtsProviderManifest[] = [
  volcanoTtsProvider,
  bailianTtsProvider,
  minimaxTtsProvider,
  fishTtsProvider,
  elevenlabsTtsProvider
]

export function listTtsProviders(): TtsProviderManifest[] {
  return TTS_PROVIDER_DEFS
}

export function getTtsProvider(id: string): TtsProviderManifest | undefined {
  return TTS_PROVIDER_DEFS.find((def) => def.id === id)
}

export function ttsSecretFieldKeys(providerId: string): string[] {
  return (getTtsProvider(providerId)?.configFields ?? [])
    .filter((field) => field.secret)
    .map((field) => field.key)
}

export function ttsModelSpec(providerId: string, modelId: string): TtsModelSpec | undefined {
  return getTtsProvider(providerId)?.models.find((model) => model.id === modelId)
}

export function ttsModelParams(
  connection: Pick<TtsConnection, 'models'>,
  spec: TtsModelSpec | undefined,
  modelId: string
): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {}
  for (const param of spec?.params ?? []) {
    if (param.default !== undefined) out[param.key] = param.default
  }
  const override = connection.models.find((model) => model.id === modelId)?.params ?? {}
  for (const [key, value] of Object.entries(override)) out[key] = value
  return out
}

export function findTtsCatalogVoice(
  voiceId: string
): { providerId: TtsProvider; model: TtsModelSpec }[] {
  const id = voiceId.trim()
  if (!id) return []
  const hits: { providerId: TtsProvider; model: TtsModelSpec }[] = []
  for (const def of TTS_PROVIDER_DEFS) {
    for (const model of def.models) {
      if (model.voices.some((group) => group.voices.some((voice) => voice.id === id))) {
        hits.push({ providerId: def.id, model })
      }
    }
  }
  return hits
}

export function ttsModelBlocker(
  connection: Pick<TtsConnection, 'params' | 'models'>,
  def: TtsProviderManifest | undefined,
  modelId: string
): string | null {
  if (!def) return '这条接入的服务商不在语音合成目录里'
  const spec = ttsModelSpec(def.id, modelId)
  if (!spec) return `模型 ${modelId} 不在${def.label}目录里`
  if (!connection.models.some((model) => model.id === modelId)) {
    return `接入没启用模型「${spec.label}」`
  }
  const missing = (def.configFields ?? []).filter(
    (field) => field.required && !String(connection.params[field.key] ?? '').trim()
  )
  if (missing.length > 0) {
    return `接入缺必填凭据：${missing.map((field) => field.label).join(' / ')}`
  }
  if (spec.needsWorkspace && !String(connection.params.workspaceId ?? '').trim()) {
    return `模型「${spec.label}」需要业务空间 ID`
  }
  return null
}

export function isTtsModelUsable(
  connection: Pick<TtsConnection, 'params' | 'models'>,
  def: TtsProviderManifest | undefined,
  modelId: string
): boolean {
  return ttsModelBlocker(connection, def, modelId) === null
}

export function isTtsConnectionReady(
  connection: Pick<TtsConnection, 'params' | 'models'>,
  def: TtsProviderManifest | undefined
): boolean {
  if (!def) return false
  if (connection.models.filter((model) => model.id.trim()).length === 0) return false
  return connection.models.some((model) => isTtsModelUsable(connection, def, model.id))
}

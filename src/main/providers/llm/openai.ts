import type { LlmProviderDef } from '../../../shared/types'

/** OpenAI 官方 API（docs/09 §2 的云端通道补充）：默认走 Responses 协议，GPT-5 系的思考强度只在它上面完整生效 */
const DEFAULT_BASE_URL = 'https://api.openai.com/v1'

/**
 * 常见型号目录（下拉建议 + 窗口预填）：只列确信存在的通用型号，窗口填官方公开值。
 * pi 没有 openai 的内置目录兜底，所以这里要自给；表里没有的型号手填 id 即可。
 */
const MODEL_CONTEXT_WINDOWS: Record<string, number> = {
  // GPT-5 系官方 400k
  'gpt-5': 400_000,
  'gpt-5-mini': 400_000,
  'gpt-5-nano': 400_000,
  // GPT-4.1 系官方 1M
  'gpt-4.1': 1_047_576,
  'gpt-4.1-mini': 1_047_576,
  'gpt-4.1-nano': 1_047_576,
  // GPT-4o 系 128k
  'gpt-4o': 128_000,
  'gpt-4o-mini': 128_000,
  // o 系推理模型 200k
  'o4-mini': 200_000,
  o3: 200_000
}

export const openAiProvider: LlmProviderDef = {
  id: 'openai',
  label: 'OpenAI',
  icon: 'openai',
  note: 'OpenAI 官方及 Responses / Completions 兼容端点',
  // 目录里最老的 GPT-4o 也有 128k，兜底按它填；具体型号以 modelContextWindows 预填为准
  capabilities: { tools: true, streaming: true, contextWindow: 128_000 },
  defaultApi: 'responses',
  configFields: [
    {
      key: 'apiKey',
      label: 'API Key',
      type: 'password',
      secret: true,
      placeholder: 'sk-…'
    },
    {
      key: 'baseUrl',
      label: 'API 地址',
      type: 'text',
      placeholder: DEFAULT_BASE_URL
    }
  ],
  endpointPresets: [
    { label: 'OpenAI 官方 · Responses', protocol: 'responses', baseUrl: DEFAULT_BASE_URL },
    { label: 'OpenAI 官方 · Completions', protocol: 'completions', baseUrl: DEFAULT_BASE_URL }
  ],
  defaultModel: 'gpt-4o-mini',
  modelSuggestions: Object.keys(MODEL_CONTEXT_WINDOWS),
  modelContextWindows: MODEL_CONTEXT_WINDOWS,
  toModelConfig(params, model) {
    return {
      baseUrl: String(params.baseUrl ?? '').trim() || DEFAULT_BASE_URL,
      apiKey: String(params.apiKey ?? ''),
      model: model.trim() || 'gpt-4o-mini'
    }
  }
}

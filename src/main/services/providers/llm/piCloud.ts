import { LLM_PROVIDER_META, LLM_PROVIDERS, type LlmApiProtocol, type LlmProvider } from '../../../../shared/types'
import type { LlmEndpointPreset, LlmProviderDef } from '../registry'

/**
 * 常用型号建议（可一键挑选，也可从远端 /models 拉取或手动输入）。
 */
const EXTRA_MODEL_SUGGESTIONS: Partial<Record<LlmProvider, string[]>> = {
  deepseek: ['deepseek-chat', 'deepseek-reasoner'],
  qwen: ['qwen3.5-plus', 'qwen3-max', 'qwen-plus', 'qwen-max', 'qwen-turbo', 'qwen3-coder-plus'],
  doubao: ['doubao-seed-1-6-250615', 'doubao-pro-32k'],
  kimi: ['kimi-k2.6', 'k3', 'kimi-for-coding', 'kimi-for-coding-highspeed'],
  zai: ['glm-4.7', 'glm-4.5', 'glm-4-plus']
}

/** 各服务商的多协议/多地域端点快填（底层全部落回统一的 apiProtocol + baseUrl） */
const ENDPOINT_PRESETS: Partial<Record<LlmProvider, LlmEndpointPreset[]>> = {
  qwen: [
    { label: '北京标准版 · OpenAI', protocol: 'completions', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
    { label: '北京标准版 · Responses', protocol: 'responses', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
    { label: '北京标准版 · Anthropic', protocol: 'anthropic', baseUrl: 'https://dashscope.aliyuncs.com/apps/anthropic' },
    { label: 'Coding Plan 国内 · OpenAI', protocol: 'completions', baseUrl: 'https://coding.dashscope.aliyuncs.com/v1' },
    { label: 'Coding Plan 国内 · Anthropic', protocol: 'anthropic', baseUrl: 'https://coding.dashscope.aliyuncs.com/apps/anthropic' },
    { label: '新加坡国际 · OpenAI', protocol: 'completions', baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1' },
    { label: '新加坡国际 · Anthropic', protocol: 'anthropic', baseUrl: 'https://dashscope-intl.aliyuncs.com/apps/anthropic' },
    { label: 'Coding Plan 国际 · Anthropic', protocol: 'anthropic', baseUrl: 'https://coding-intl.dashscope.aliyuncs.com/apps/anthropic' }
  ],
  kimi: [
    { label: '开放平台 · OpenAI', protocol: 'completions', baseUrl: 'https://api.moonshot.cn/v1' },
    { label: 'Kimi Code · Anthropic', protocol: 'anthropic', baseUrl: 'https://api.kimi.com/coding' }
  ],
  doubao: [
    { label: '火山方舟 · OpenAI', protocol: 'completions', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3' },
    { label: '火山方舟 · Responses', protocol: 'responses', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3' }
  ],
  deepseek: [
    { label: 'DeepSeek 官方 · OpenAI', protocol: 'completions', baseUrl: 'https://api.deepseek.com' },
    { label: 'DeepSeek · Anthropic 兼容', protocol: 'anthropic', baseUrl: 'https://api.deepseek.com/anthropic' }
  ],
  zai: [
    { label: '智谱开放平台 · OpenAI', protocol: 'completions', baseUrl: 'https://open.bigmodel.cn/api/paas/v4' },
    { label: '智谱 · Anthropic 兼容', protocol: 'anthropic', baseUrl: 'https://open.bigmodel.cn/api/anthropic' }
  ]
}

const PROVIDER_NOTES: Partial<Record<LlmProvider, string>> = {
  qwen: '支持标准版 / Coding Plan / 国际站，可一键快填对应协议与地址',
  kimi: '支持开放平台（OpenAI）与 Kimi Code（Anthropic）'
}

/** 切换协议时若未手填自定义地址，按端点预设回落对应协议的官方默认地址 */
function fallbackBaseUrl(id: LlmProvider, protocol: string, defaultUrl: string): string {
  const matched = ENDPOINT_PRESETS[id]?.find((p) => p.protocol === (protocol as LlmApiProtocol))
  return matched?.baseUrl ?? defaultUrl
}

const CONTEXT_WINDOWS: Partial<Record<LlmProvider, number>> = {
  deepseek: 131072,
  qwen: 131072,
  doubao: 131072,
  kimi: 131072,
  zai: 131072
}

export const piCloudProviders: LlmProviderDef[] = LLM_PROVIDERS.map((id) => {
  const meta = LLM_PROVIDER_META[id]
  return {
    id,
    label: meta.label,
    icon: id,
    note: PROVIDER_NOTES[id] ?? `支持标准协议 · 推荐 ${meta.defaultModel}`,
    capabilities: { tools: true, streaming: true, contextWindow: CONTEXT_WINDOWS[id] },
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
        placeholder: meta.defaultBaseUrl
      }
    ],
    endpointPresets: ENDPOINT_PRESETS[id],
    defaultApi: 'completions',
    defaultModel: meta.defaultModel,
    modelSuggestions: [...new Set([meta.defaultModel, ...(EXTRA_MODEL_SUGGESTIONS[id] ?? [])])],
    toModelConfig(params, model) {
      const protocol = String(params.apiProtocol ?? '') || 'completions'
      const baseUrl = String(params.baseUrl ?? '').trim() || fallbackBaseUrl(id, protocol, meta.defaultBaseUrl)
      return {
        baseUrl,
        apiKey: String(params.apiKey ?? ''),
        model: model.trim() || meta.defaultModel
      }
    }
  }
})

import type { LlmProviderDef } from '../../../shared/types'

/**
 * 自定义接口：地址、协议、模型全自己填。
 * 覆盖本地服务（Ollama / vLLM / LM Studio）和任何兼容网关（One API / OpenRouter 转发等）。
 */
export const customProvider: LlmProviderDef = {
  id: 'local-openai',
  label: '自定义 / 本地接口',
  icon: 'local-openai',
  note: '任选四大标准协议，适配中转网关或 Ollama / LM Studio / vLLM',
  capabilities: { tools: true, streaming: true },
  defaultApi: 'completions',
  configFields: [
    {
      key: 'baseUrl',
      label: 'API 地址',
      type: 'text',
      placeholder: 'http://127.0.0.1:11434/v1',
      help: 'OpenAI 兼容填到 /v1；Anthropic 填根路径或 /apps/anthropic；Gemini 填到 /v1beta',
      required: true
    },
    {
      key: 'apiKey',
      label: 'API Key',
      type: 'password',
      secret: true,
      optional: true,
      placeholder: '本地服务可留空'
    }
  ],
  endpointPresets: [
    { label: 'Ollama 本地', protocol: 'completions', baseUrl: 'http://127.0.0.1:11434/v1' },
    { label: 'LM Studio 本地', protocol: 'completions', baseUrl: 'http://127.0.0.1:1234/v1' },
    { label: 'vLLM 本地', protocol: 'completions', baseUrl: 'http://127.0.0.1:8000/v1' }
  ],
  // 自定义接口的模型名由用户自己有什么模型决定，没有通用默认值
  defaultModel: '',
  modelSuggestions: [],
  toModelConfig(params, model) {
    return {
      baseUrl: String(params.baseUrl ?? '').trim(),
      apiKey: String(params.apiKey ?? ''),
      model: model.trim()
    }
  }
}

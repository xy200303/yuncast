import type { LlmProviderDef } from '../../../shared/types'

/**
 * 常用国际 / 多协议服务商预设：均基于四大标准协议（Completions / Responses / Anthropic / Google），
 * 不引入任何厂商特化字段，仅提供默认地址、默认协议与常见型号建议。
 */

const ANTHROPIC_MODELS: Record<string, number> = {
  'claude-sonnet-4-5': 200_000,
  'claude-opus-4-1': 200_000,
  'claude-3-7-sonnet-latest': 200_000,
  'claude-3-5-haiku-latest': 200_000
}

export const anthropicProvider: LlmProviderDef = {
  id: 'anthropic',
  label: 'Anthropic (Claude)',
  icon: 'anthropic',
  note: 'Claude 官方及 Anthropic Messages 协议端点',
  capabilities: { tools: true, streaming: true, contextWindow: 200_000 },
  defaultApi: 'anthropic',
  configFields: [
    { key: 'apiKey', label: 'API Key', type: 'password', secret: true, placeholder: 'sk-ant-…' },
    { key: 'baseUrl', label: 'API 地址', type: 'text', placeholder: 'https://api.anthropic.com' }
  ],
  endpointPresets: [
    { label: 'Anthropic 官方', protocol: 'anthropic', baseUrl: 'https://api.anthropic.com' }
  ],
  defaultModel: 'claude-sonnet-4-5',
  modelSuggestions: Object.keys(ANTHROPIC_MODELS),
  modelContextWindows: ANTHROPIC_MODELS,
  toModelConfig(params, model) {
    return {
      baseUrl: String(params.baseUrl ?? '').trim() || 'https://api.anthropic.com',
      apiKey: String(params.apiKey ?? ''),
      model: model.trim() || 'claude-sonnet-4-5'
    }
  }
}

const GOOGLE_MODELS: Record<string, number> = {
  'gemini-2.5-pro': 1_048_576,
  'gemini-2.5-flash': 1_048_576,
  'gemini-2.5-flash-lite': 1_048_576
}

export const googleProvider: LlmProviderDef = {
  id: 'google',
  label: 'Google Gemini',
  icon: 'google',
  note: 'Gemini 原生协议（Google AI Studio / 兼容代理）',
  capabilities: { tools: true, streaming: true, contextWindow: 1_048_576 },
  defaultApi: 'google',
  configFields: [
    { key: 'apiKey', label: 'API Key', type: 'password', secret: true, placeholder: 'AIza…' },
    {
      key: 'baseUrl',
      label: 'API 地址',
      type: 'text',
      placeholder: 'https://generativelanguage.googleapis.com/v1beta'
    }
  ],
  endpointPresets: [
    {
      label: 'Google 官方（Gemini 原生）',
      protocol: 'google',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta'
    },
    {
      label: 'Google OpenAI 兼容',
      protocol: 'completions',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai'
    }
  ],
  defaultModel: 'gemini-2.5-flash',
  modelSuggestions: Object.keys(GOOGLE_MODELS),
  modelContextWindows: GOOGLE_MODELS,
  toModelConfig(params, model) {
    const proto = String(params.apiProtocol ?? '') || 'google'
    const fallback =
      proto === 'completions'
        ? 'https://generativelanguage.googleapis.com/v1beta/openai'
        : 'https://generativelanguage.googleapis.com/v1beta'
    return {
      baseUrl: String(params.baseUrl ?? '').trim() || fallback,
      apiKey: String(params.apiKey ?? ''),
      model: model.trim() || 'gemini-2.5-flash'
    }
  }
}

export const openRouterProvider: LlmProviderDef = {
  id: 'openrouter',
  label: 'OpenRouter',
  icon: 'openrouter',
  note: '多模型聚合路由（OpenAI Completions 协议）',
  capabilities: { tools: true, streaming: true, contextWindow: 128_000 },
  defaultApi: 'completions',
  configFields: [
    { key: 'apiKey', label: 'API Key', type: 'password', secret: true, placeholder: 'sk-or-…' },
    { key: 'baseUrl', label: 'API 地址', type: 'text', placeholder: 'https://openrouter.ai/api/v1' }
  ],
  endpointPresets: [
    { label: 'OpenRouter 官方', protocol: 'completions', baseUrl: 'https://openrouter.ai/api/v1' }
  ],
  defaultModel: 'anthropic/claude-sonnet-4.5',
  modelSuggestions: [
    'anthropic/claude-sonnet-4.5',
    'openai/gpt-4o',
    'google/gemini-2.5-flash',
    'deepseek/deepseek-chat'
  ],
  toModelConfig(params, model) {
    return {
      baseUrl: String(params.baseUrl ?? '').trim() || 'https://openrouter.ai/api/v1',
      apiKey: String(params.apiKey ?? ''),
      model: model.trim() || 'anthropic/claude-sonnet-4.5'
    }
  }
}

export const minimaxProvider: LlmProviderDef = {
  id: 'minimax',
  label: 'MiniMax',
  icon: 'minimax',
  note: 'MiniMax 开放平台（支持 OpenAI / Anthropic 协议）',
  capabilities: { tools: true, streaming: true, contextWindow: 204_800 },
  defaultApi: 'completions',
  configFields: [
    { key: 'apiKey', label: 'API Key', type: 'password', secret: true, placeholder: 'sk-…' },
    { key: 'baseUrl', label: 'API 地址', type: 'text', placeholder: 'https://api.minimaxi.com/v1' }
  ],
  endpointPresets: [
    { label: '国内站（OpenAI 兼容）', protocol: 'completions', baseUrl: 'https://api.minimaxi.com/v1' },
    { label: '国内站（Anthropic 兼容）', protocol: 'anthropic', baseUrl: 'https://api.minimaxi.com/anthropic' },
    { label: '国际站（OpenAI 兼容）', protocol: 'completions', baseUrl: 'https://api.minimax.io/v1' },
    { label: '国际站（Anthropic 兼容）', protocol: 'anthropic', baseUrl: 'https://api.minimax.io/anthropic' }
  ],
  defaultModel: 'MiniMax-M2.5',
  modelSuggestions: ['MiniMax-M2.5', 'MiniMax-M2.5-highspeed', 'MiniMax-M2.1', 'MiniMax-Text-01'],
  toModelConfig(params, model) {
    const fallback =
      String(params.apiProtocol ?? '') === 'anthropic'
        ? 'https://api.minimaxi.com/anthropic'
        : 'https://api.minimaxi.com/v1'
    return {
      baseUrl: String(params.baseUrl ?? '').trim() || fallback,
      apiKey: String(params.apiKey ?? ''),
      model: model.trim() || 'MiniMax-M2.5'
    }
  }
}

import { TTS_PROVIDER_SHORT, type ParamSpec, type TtsModelSpec, type TtsProviderManifest } from '../../../shared/types'
import {
  cosyvoiceV3FlashVoices,
  cosyvoiceV3PlusVoices,
  qwen3TtsFlashVoices
} from './voices.bailian'

/**
 * 阿里云百炼语音合成：qwen3-tts 系走 DashScope 通用端点（无需业务空间 ID），
 * Qwen-Audio-TTS / CosyVoice 系走 maas 业务空间端点（TtsService.buildBailianTarget 分流）。
 * Qwen-TTS / maas 系都支持 SSE 真流式（TtsService.synthesizeBailianStream）。
 * 声音复刻走 voice-enrollment（VoiceService.cloneBailian），target_model 见各模型 cloneTarget：
 * 官方复刻 API 的 target_model 不含 cosyvoice-v1，所以 V1 不能作为复刻目标。
 */

/** 语气指令（自然语言风格底色，≤100 字）：接入级静态默认，只给 manifest 标 instruction 的模型；
 *  agent 每条话术的 delivery 会覆盖它（TtsService.withPerformance） */
const INSTRUCTION_PARAM: ParamSpec = {
  key: 'instruction',
  label: '默认语气指令',
  type: 'text',
  help: '≤100 字，如「自然亲切的年轻女声，带货口吻」；每条话术的 delivery 会自动覆盖它'
}

function maasParams(withInstruction = false): ParamSpec[] {
  return [
    {
      key: 'format',
      label: '输出格式',
      type: 'select',
      default: 'mp3',
      options: [
        { value: 'mp3', label: 'MP3' },
        { value: 'wav', label: 'WAV' },
        { value: 'pcm', label: 'PCM（流式免解码）' }
      ]
    },
    {
      key: 'sample_rate',
      label: '采样率 (Hz)',
      type: 'select',
      default: '24000',
      options: ['16000', '22050', '24000', '48000'].map((value) => ({ value, label: value }))
    },
    { key: 'volume', label: '音量', type: 'number', min: 0, max: 100, default: 50 },
    { key: 'rate', label: '默认语速', type: 'number', min: 0.5, max: 2, step: 0.1, default: 1, help: '0.5~2.0，单条话术可覆盖' },
    { key: 'pitch', label: '默认音调', type: 'number', min: 0.5, max: 2, step: 0.1, default: 1, help: '0.5~2.0，单条话术可覆盖' },
    ...(withInstruction ? [INSTRUCTION_PARAM] : [])
  ]
}

const QWEN_AUDIO_NOTE = '需业务空间 ID；支持自然语言语气指令与内嵌情感/拟声标签'
const COSY_NOTE = '需业务空间 ID；支持声音复刻'
const COSY_V35_NOTE = '需业务空间 ID；支持自由风格语气指令（instruction）与声音复刻，拟人度更高'

const QWEN3_LANGUAGE_PARAM: ParamSpec = {
  key: 'language_type',
  label: '语种',
  type: 'select',
  default: 'Auto',
  options: [
    { value: 'Auto', label: 'Auto（自动）' },
    { value: 'Chinese', label: 'Chinese（中文）' },
    { value: 'English', label: 'English' },
    { value: 'Japanese', label: 'Japanese（日语）' },
    { value: 'Korean', label: 'Korean（韩语）' },
    { value: 'German', label: 'German（德语）' },
    { value: 'French', label: 'French（法语）' },
    { value: 'Russian', label: 'Russian（俄语）' },
    { value: 'Italian', label: 'Italian（意大利语）' },
    { value: 'Spanish', label: 'Spanish（西班牙语）' },
    { value: 'Portuguese', label: 'Portuguese（葡萄牙语）' }
  ]
}

const QWEN3_INSTRUCT_PARAMS: ParamSpec[] = [
  QWEN3_LANGUAGE_PARAM,
  INSTRUCTION_PARAM,
  {
    key: 'optimize_instructions',
    label: '官方语义润色 (optimize_instructions)',
    type: 'select',
    default: 'true',
    options: [
      { value: 'true', label: '开启（官方推荐：自动扩展声学演法）' },
      { value: 'false', label: '关闭（严格按字面指令）' }
    ],
    help: '开启后百炼自动把简短演法扩展为声学级导演提示，情感与停顿自然度显著更好'
  }
]

const models: TtsModelSpec[] = [
  {
    id: 'qwen3-tts-instruct-flash',
    label: 'Qwen3-TTS Instruct Flash',
    note: '无需业务空间 ID；指令控制专属版（input.instructions + optimize_instructions），表现力最佳',
    kind: 'tts',
    streaming: true,
    instruction: true,
    params: QWEN3_INSTRUCT_PARAMS,
    voices: qwen3TtsFlashVoices
  },
  {
    id: 'qwen3-tts-flash',
    label: 'Qwen3-TTS Flash',
    note: '无需业务空间 ID；轻量低延迟多语种基础版（不支持自然语言指令，需指令控制请选 Instruct 版）',
    kind: 'tts',
    streaming: true,
    instruction: false,
    params: [QWEN3_LANGUAGE_PARAM],
    voices: qwen3TtsFlashVoices
  },
  {
    id: 'qwen-audio-3.0-tts-plus',
    label: 'Qwen-Audio 3.0 TTS Plus',
    note: QWEN_AUDIO_NOTE,
    kind: 'tts',
    needsWorkspace: true,
    streaming: true,
    instruction: true,
    inlineTags: true,
    cloneTarget: true,
    params: maasParams(true),
    voices: []
  },
  {
    id: 'qwen-audio-3.0-tts-flash',
    label: 'Qwen-Audio 3.0 TTS Flash',
    note: QWEN_AUDIO_NOTE,
    kind: 'tts',
    needsWorkspace: true,
    streaming: true,
    instruction: true,
    inlineTags: true,
    cloneTarget: true,
    params: maasParams(true),
    voices: []
  },
  {
    id: 'qwen-audio-3.1-tts-flash',
    label: 'Qwen-Audio 3.1 TTS Flash',
    note: QWEN_AUDIO_NOTE,
    kind: 'tts',
    needsWorkspace: true,
    streaming: true,
    instruction: true,
    inlineTags: true,
    cloneTarget: true,
    params: maasParams(true),
    voices: []
  },
  {
    id: 'cosyvoice-v3-plus',
    label: 'CosyVoice V3 Plus',
    note: '需业务空间 ID；支持高还原声音复刻（复刻音色支持自由 instruction 语气/方言控制）',
    kind: 'tts',
    needsWorkspace: true,
    streaming: true,
    instruction: true,
    cloneTarget: true,
    params: maasParams(true),
    voices: cosyvoiceV3PlusVoices
  },
  {
    id: 'cosyvoice-v3-flash',
    label: 'CosyVoice V3 Flash',
    note: '需业务空间 ID；低延迟声音复刻（复刻音色支持自由 instruction 语气/方言控制）',
    kind: 'tts',
    needsWorkspace: true,
    streaming: true,
    instruction: true,
    cloneTarget: true,
    params: maasParams(true),
    voices: cosyvoiceV3FlashVoices
  },
  {
    id: 'cosyvoice-v3.5-plus',
    label: 'CosyVoice V3.5 Plus',
    note: COSY_V35_NOTE,
    kind: 'tts',
    needsWorkspace: true,
    streaming: true,
    instruction: true,
    cloneTarget: true,
    params: maasParams(true),
    voices: []
  },
  {
    id: 'cosyvoice-v3.5-flash',
    label: 'CosyVoice V3.5 Flash',
    note: COSY_V35_NOTE,
    kind: 'tts',
    needsWorkspace: true,
    streaming: true,
    instruction: true,
    cloneTarget: true,
    params: maasParams(true),
    voices: []
  }
]

export const bailianTtsProvider: TtsProviderManifest = {
  id: 'bailian',
  label: `${TTS_PROVIDER_SHORT.bailian}（Qwen-TTS / CosyVoice）`,
  icon: 'bailian',
  note: '支持 SSE 真流式、自然语言语气指令与声音复刻',
  capabilities: {
    streaming: true,
    clone: true,
    instruction: true,
    formats: ['mp3', 'wav', 'pcm']
  },
  configFields: [
    {
      key: 'apiKey',
      label: 'API Key',
      type: 'password',
      secret: true,
      required: true,
      placeholder: 'sk-…'
    },
    {
      key: 'region',
      label: '服务地域',
      type: 'select',
      default: 'cn-beijing',
      options: [
        { value: 'cn-beijing', label: '华北 2（北京 · 国内站）' },
        { value: 'ap-southeast-1', label: '新加坡（国际站）' }
      ],
      help: '百炼 API Key 与地域强绑定，请与控制台所在地域保持一致'
    },
    {
      key: 'workspaceId',
      label: '业务空间 ID',
      type: 'text',
      placeholder: 'wks-xxxx（CosyVoice / Qwen-Audio / 复刻必填）',
      help: 'Qwen3-TTS 无需填写；使用 CosyVoice / Qwen-Audio / 声音复刻时，从百炼控制台左上角「业务空间」复制'
    },
    {
      key: 'baseUrl',
      label: '自定义地址（可选）',
      type: 'text',
      placeholder: '留空按地域自动选择'
    }
  ],
  models,
  links: [
    { label: '去百炼控制台拿 API Key', url: 'https://bailian.console.aliyun.com/?tab=model#/api-key' },
    { label: '查看 Qwen-TTS 文档', url: 'https://help.aliyun.com/zh/model-studio/qwen-tts-api' }
  ],
  // 百炼限流文档：Qwen-TTS/CosyVoice RPM 180（RPS 3），留余量取 400ms
  defaultSynthIntervalMs: 400
}

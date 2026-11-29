import { TTS_PROVIDER_SHORT, type ParamSpec, type TtsModelSpec, type TtsProviderManifest, type VoiceGroup } from '../../../shared/types'

/**
 * ElevenLabs TTS：
 * - 合成接口：POST {baseUrl}/v1/text-to-speech/{voice_id}（Header: xi-api-key）
 * - 实时拉取音色：GET {baseUrl}/v1/voices（账号全部预置 + 克隆 + 收藏音色）
 * - Eleven v3 支持 [laughing] / [whispering] 等音频演法标签（inlineTags: true）
 */

const ELEVENLABS_PARAMS: ParamSpec[] = [
  {
    key: 'stability',
    label: '稳定度 (Stability)',
    type: 'number',
    min: 0,
    max: 1,
    step: 0.05,
    default: 0.5,
    help: '0~1：越低情感起伏越大，越高越稳定克制'
  },
  {
    key: 'similarity_boost',
    label: '音色还原度',
    type: 'number',
    min: 0,
    max: 1,
    step: 0.05,
    default: 0.75,
    help: '0~1：越接近 1 越贴合原声'
  },
  {
    key: 'style',
    label: '风格夸张度',
    type: 'number',
    min: 0,
    max: 1,
    step: 0.05,
    default: 0,
    help: '0~1：默认 0 最自然，适当调高可增强播报张力'
  },
  {
    key: 'rate',
    label: '默认语速',
    type: 'number',
    min: 0.7,
    max: 1.2,
    step: 0.05,
    default: 1,
    help: '0.7~1.2，对应 voice_settings.speed'
  },
  {
    key: 'output_format',
    label: '输出品质',
    type: 'select',
    default: 'mp3_44100_128',
    options: [
      { value: 'mp3_44100_128', label: 'MP3 44.1kHz 128kbps（推荐）' },
      { value: 'mp3_22050_32', label: 'MP3 22kHz 轻量' },
      { value: 'pcm_24000', label: 'PCM 24kHz' }
    ]
  }
]

/** 常用官方内置音色（完整账号音色列表通过 GET /v1/voices 实时拉取） */
const STARTER_VOICES: VoiceGroup[] = [
  {
    label: '常用内置音色（可实时拉取完整列表）',
    voices: [
      { id: '21m00Tcm4TlvDq8ikWAM', name: 'Rachel', desc: '温和自然女声，经典播客与旁白' },
      { id: 'EXAVITQu4vr4xnSDxMaL', name: 'Sarah', desc: '成熟自信女声，适合品牌讲述与资讯' },
      { id: 'JBFqnCBsd6RMkjVDRZzb', name: 'George', desc: '温暖磁性英音男声，叙事感强' },
      { id: 'pNInz6obpgDQGcFmaJgB', name: 'Adam', desc: '低沉有力男声，适合解说与开场' },
      { id: 'XB0fDUnXU5powFXDhCwa', name: 'Charlotte', desc: '表现力丰富女声，支持多语种' }
    ]
  }
]

const models: TtsModelSpec[] = [
  {
    id: 'eleven_v3',
    label: 'Eleven v3',
    note: '旗舰表现力模型，支持即时声音克隆（IVC）、PCM 真流式与括号情感/笑声标签',
    kind: 'tts',
    streaming: true,
    inlineTags: true,
    cloneTarget: true,
    params: ELEVENLABS_PARAMS,
    voices: STARTER_VOICES
  },
  {
    id: 'eleven_flash_v2_5',
    label: 'Eleven Flash v2.5',
    note: '超低延迟（~75ms），支持 32+ 语种、即时声音克隆与实时互动流式播报',
    kind: 'tts',
    streaming: true,
    cloneTarget: true,
    params: ELEVENLABS_PARAMS,
    voices: STARTER_VOICES
  },
  {
    id: 'eleven_turbo_v2_5',
    label: 'Eleven Turbo v2.5',
    note: '高音质与低延迟均衡版，支持 32+ 语种、即时声音克隆与跨段上下文衔接',
    kind: 'tts',
    streaming: true,
    cloneTarget: true,
    params: ELEVENLABS_PARAMS,
    voices: STARTER_VOICES
  },
  {
    id: 'eleven_multilingual_v2',
    label: 'Eleven Multilingual v2',
    note: '多语种稳定经典版，情感连贯自然，支持即时声音克隆',
    kind: 'tts',
    streaming: true,
    cloneTarget: true,
    params: ELEVENLABS_PARAMS,
    voices: STARTER_VOICES
  }
]

export const elevenlabsTtsProvider: TtsProviderManifest = {
  id: 'elevenlabs',
  label: TTS_PROVIDER_SHORT.elevenlabs,
  icon: 'elevenlabs',
  note: '全球多语种表现力标杆，支持即时声音克隆（IVC）、PCM 真流式与跨段韵律衔接',
  supportsDynamicVoices: true,
  capabilities: {
    streaming: true,
    clone: true,
    instruction: false,
    formats: ['mp3', 'pcm']
  },
  configFields: [
    {
      key: 'apiKey',
      label: 'API Key',
      type: 'password',
      secret: true,
      required: true,
      placeholder: '在 ElevenLabs 控制台 API Keys 页面获取（xi-api-key）'
    },
    {
      key: 'baseUrl',
      label: '自定义端点（可选）',
      type: 'text',
      placeholder: '留空默认 https://api.elevenlabs.io'
    }
  ],
  models,
  links: [
    { label: 'ElevenLabs 控制台', url: 'https://elevenlabs.io/app/settings/api-keys' },
    { label: 'API 文档', url: 'https://elevenlabs.io/docs/api-reference/text-to-speech/convert' }
  ],
  defaultSynthIntervalMs: 350
}

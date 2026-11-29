import { TTS_PROVIDER_SHORT, type ParamSpec, type TtsModelSpec, type TtsProviderManifest, type VoiceGroup } from '../../../shared/types'

/**
 * ElevenLabs TTS：
 * - 合成接口：POST {baseUrl}/v1/text-to-speech/{voice_id}（Header: xi-api-key）
 * - 实时拉取音色：GET {baseUrl}/v1/voices（账号全部预置 + 克隆 + 收藏音色）
 * - Eleven v3 支持 [laughing] / [whispering] 等音频演法标签（inlineTags: true）
 */

const ELEVENLABS_COMMON_TAIL: ParamSpec[] = [
  {
    key: 'similarity_boost',
    label: '音色还原度 (Similarity)',
    type: 'number',
    min: 0,
    max: 1,
    step: 0.05,
    default: 0.8,
    help: '克隆音色官方甜点 0.75~0.85（拉满 1.0 易放大参考录音底噪与金属伪影）'
  },
  {
    key: 'style',
    label: '风格夸张度 (Style)',
    type: 'number',
    min: 0,
    max: 1,
    step: 0.05,
    default: 0,
    help: '官方强烈建议保持 0：拉高会增加延迟并破坏长句稳定性，仅极平淡音色微调 0.05~0.12'
  },
  {
    key: 'use_speaker_boost',
    label: '声纹清晰增强 (Speaker Boost)',
    type: 'select',
    default: 'true',
    options: [
      { value: 'true', label: '开启（官方默认：增强声纹贴合与清晰度）' },
      { value: 'false', label: '关闭（保留纯原始声码器输出）' }
    ],
    help: '官方默认开启：增强克隆音色贴合度与人声清晰度'
  },
  {
    key: 'rate',
    label: '默认语速',
    type: 'number',
    min: 0.7,
    max: 1.2,
    step: 0.05,
    default: 1,
    help: '0.7~1.2，保持 1.0 原生节奏最自然'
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

/** Eleven v3 稳定度采用官方三档离散语义（Creative 0.0 / Natural 0.5 / Robust 1.0） */
const ELEVENLABS_V3_PARAMS: ParamSpec[] = [
  {
    key: 'stability',
    label: '表现档位 (v3 Stability)',
    type: 'select',
    default: '0.5',
    options: [
      { value: '0.5', label: '0.5 · Natural（自然均衡 · 直播/播客推荐）' },
      { value: '0.0', label: '0.0 · Creative（高表现力 · 戏剧情绪起伏最大）' },
      { value: '1.0', label: '1.0 · Robust（高稳定度 · 严肃播报）' }
    ],
    help: 'Eleven v3 按三档工作，日常口播选 0.5 Natural 配合 [laughs]/[whispers] 标签最稳'
  },
  ...ELEVENLABS_COMMON_TAIL
]

/** Eleven v2 / v2.5 连续稳定度：口播对谈甜点在 0.40（0.5+ 偏有声书念稿） */
const ELEVENLABS_V2_PARAMS: ParamSpec[] = [
  {
    key: 'stability',
    label: '稳定度 (Stability)',
    type: 'number',
    min: 0,
    max: 1,
    step: 0.05,
    default: 0.4,
    help: '口播/对谈黄金区间 0.35~0.45（设 >0.6 语气会变平直像念书；设 <0.25 易偶发飘忽）'
  },
  ...ELEVENLABS_COMMON_TAIL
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
    params: ELEVENLABS_V3_PARAMS,
    voices: STARTER_VOICES
  },
  {
    id: 'eleven_flash_v2_5',
    label: 'Eleven Flash v2.5',
    note: '超低延迟（~75ms），支持 32+ 语种、即时声音克隆与实时互动流式播报',
    kind: 'tts',
    streaming: true,
    cloneTarget: true,
    params: ELEVENLABS_V2_PARAMS,
    voices: STARTER_VOICES
  },
  {
    id: 'eleven_turbo_v2_5',
    label: 'Eleven Turbo v2.5',
    note: '高音质与低延迟均衡版，支持 32+ 语种、即时声音克隆与跨段上下文衔接',
    kind: 'tts',
    streaming: true,
    cloneTarget: true,
    params: ELEVENLABS_V2_PARAMS,
    voices: STARTER_VOICES
  },
  {
    id: 'eleven_multilingual_v2',
    label: 'Eleven Multilingual v2',
    note: '多语种稳定经典版，情感连贯自然，支持即时声音克隆',
    kind: 'tts',
    streaming: true,
    cloneTarget: true,
    params: ELEVENLABS_V2_PARAMS,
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

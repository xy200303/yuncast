import { TTS_PROVIDER_SHORT, type ParamSpec, type TtsModelSpec, type TtsProviderManifest } from '../../../shared/types'

/**
 * Fish Audio（鱼音频）TTS：
 * - 合成接口：POST {baseUrl}/v1/tts（Header: Authorization: Bearer + model: <modelId>）
 * - 实时拉取音色：GET {baseUrl}/model（支持分页、搜索、我的克隆音色 self=true）
 * - s2.1-pro / s2-pro 原生支持 [whisper] / [chuckle] 等括号演法标签（inlineTags: true）
 */

const FISH_PARAMS: ParamSpec[] = [
  {
    key: 'rate',
    label: '默认语速',
    type: 'number',
    min: 0.5,
    max: 2,
    step: 0.1,
    default: 1,
    help: '对应 prosody.speed，1.0 为基准'
  },
  {
    key: 'temperature',
    label: '表现力温度 (temperature)',
    type: 'number',
    min: 0.1,
    max: 1,
    step: 0.05,
    default: 0.8,
    help: 'S2 官方口语甜点为 0.8（0.7 偏拘谨朗读，>0.9 偶发跳字）'
  },
  {
    key: 'top_p',
    label: '核采样 (top_p)',
    type: 'number',
    min: 0.1,
    max: 1,
    step: 0.05,
    default: 0.8,
    help: 'S2 官方推荐 0.8，兼顾口语灵动感与吐字稳定'
  },
  {
    key: 'chunk_length',
    label: '单块上下文长度 (chunk_length)',
    type: 'number',
    min: 100,
    max: 300,
    step: 10,
    default: 250,
    help: '100~300：中文整段口播设 250 比默认 200 句内语调更连贯不断气'
  },
  {
    key: 'latency',
    label: '流式延迟档位',
    type: 'select',
    default: 'normal',
    options: [
      { value: 'normal', label: 'normal（高稳定度，预合成推荐）' },
      { value: 'balanced', label: 'balanced（低延迟 ~300ms，实时互动推荐）' }
    ]
  },
  {
    key: 'format',
    label: '输出格式',
    type: 'select',
    default: 'mp3',
    options: [
      { value: 'mp3', label: 'MP3' },
      { value: 'wav', label: 'WAV' },
      { value: 'pcm', label: 'PCM' }
    ]
  }
]

const models: TtsModelSpec[] = [
  {
    id: 's2.1-pro',
    label: 'Fish Speech S2.1 Pro',
    note: '旗舰极速高表现力模型，支持即时声音克隆、PCM 真流式与括号情绪/笑声标签',
    kind: 'tts',
    streaming: true,
    inlineTags: true,
    cloneTarget: true,
    params: FISH_PARAMS,
    voices: []
  },
  {
    id: 's2-pro',
    label: 'Fish Speech S2 Pro',
    note: '稳定生产版，支持即时声音克隆、PCM 真流式与情绪标签',
    kind: 'tts',
    streaming: true,
    inlineTags: true,
    cloneTarget: true,
    params: FISH_PARAMS,
    voices: []
  },
  {
    id: 's1',
    label: 'Fish Speech S1',
    note: '经典稳定版，支持声音克隆与流式合成',
    kind: 'tts',
    streaming: true,
    cloneTarget: true,
    params: FISH_PARAMS,
    voices: []
  }
]

export const fishTtsProvider: TtsProviderManifest = {
  id: 'fish',
  label: `${TTS_PROVIDER_SHORT.fish}（鱼音频）`,
  icon: 'fish',
  note: '超高口语表现力与情绪标签支持，支持应用内一键声音克隆、PCM 真流式与社区音色库',
  supportsDynamicVoices: true,
  capabilities: {
    streaming: true,
    clone: true,
    instruction: false,
    formats: ['mp3', 'wav', 'pcm']
  },
  configFields: [
    {
      key: 'apiKey',
      label: 'API Key',
      type: 'password',
      secret: true,
      required: true,
      placeholder: '在 Fish Audio 控制台 API Keys 页面获取'
    },
    {
      key: 'baseUrl',
      label: '自定义端点（可选）',
      type: 'text',
      placeholder: '留空默认 https://api.fish.audio'
    }
  ],
  models,
  links: [
    { label: 'Fish Audio 控制台', url: 'https://fish.audio/app/api-keys/' },
    { label: 'API 文档', url: 'https://docs.fish.audio/api-reference/endpoint/openapi-v1/text-to-speech' }
  ],
  defaultSynthIntervalMs: 300
}

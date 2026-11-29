import { TTS_PROVIDER_SHORT, type ParamSpec, type TtsModelSpec, type TtsProviderManifest, type VoiceGroup } from '../../../shared/types'

/**
 * MiniMax（海螺语音）TTS：
 * - 合成接口：POST {baseUrl}/v1/t2a_v2（output_format: 'hex'）
 * - 实时拉取音色：POST {baseUrl}/v1/get_voice（voice_type: 'all'，含系统/克隆/捏音色）
 * - 国内域名 api.minimaxi.com，国际域名 api.minimax.io
 */

const MINIMAX_PARAMS: ParamSpec[] = [
  {
    key: 'emotion',
    label: '默认情绪',
    type: 'select',
    default: '',
    options: [
      { value: '', label: '自动随文推理（Speech 2.8 强烈推荐）' },
      { value: 'fluent', label: '生动流利 (fluent)' },
      { value: 'calm', label: '平静自然 (calm)' },
      { value: 'happy', label: '开心愉悦 (happy)' },
      { value: 'surprised', label: '惊喜激动 (surprised)' },
      { value: 'sad', label: '低落感伤 (sad)' },
      { value: 'angry', label: '生气严肃 (angry)' },
      { value: 'fearful', label: '紧张担忧 (fearful)' },
      { value: 'disgusted', label: '嫌弃吐槽 (disgusted)' }
    ],
    help: 'Speech 2.8 自带上下文自动情绪推理，留空「自动」最像真人；强制指定反而会锁死单调情绪'
  },
  {
    key: 'language_boost',
    label: '语种增强',
    type: 'select',
    default: 'auto',
    options: [
      { value: 'auto', label: 'auto（自动识别）' },
      { value: 'Chinese', label: 'Chinese（普通话）' },
      { value: 'Chinese,Yue', label: 'Chinese,Yue（粤语）' },
      { value: 'English', label: 'English（英语）' },
      { value: 'Japanese', label: 'Japanese（日语）' },
      { value: 'Korean', label: 'Korean（韩语）' },
      { value: 'Spanish', label: 'Spanish（西班牙语）' },
      { value: 'French', label: 'French（法语）' }
    ]
  },
  {
    key: 'rate',
    label: '默认语速',
    type: 'number',
    min: 0.5,
    max: 2,
    step: 0.1,
    default: 1,
    help: '0.5~2.0，1.0 为基准'
  },
  {
    key: 'pitch',
    label: '默认音调',
    type: 'number',
    min: -12,
    max: 12,
    step: 1,
    default: 0,
    help: '-12~12 半音，0 为原调'
  },
  {
    key: 'vol',
    label: '音量增益',
    type: 'number',
    min: 0.1,
    max: 10,
    step: 0.1,
    default: 1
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
  },
  {
    key: 'sample_rate',
    label: '采样率 (Hz)',
    type: 'select',
    default: '32000',
    options: ['16000', '24000', '32000', '44100'].map((value) => ({ value, label: value }))
  }
]

/** 常用起步系统音色（完整列表支持通过 /v1/get_voice 实时拉取） */
const STARTER_VOICES: VoiceGroup[] = [
  {
    label: '常用中文音色（可实时拉取完整列表）',
    voices: [
      { id: 'male-qn-qingse', name: '青涩青年', desc: '阳光自然男声，适合年轻化直播与日常分享' },
      { id: 'male-qn-jingying', name: '精英青年', desc: '沉稳干练男声，适合汽车/数码/商业讲解' },
      { id: 'female-shaonv', name: '元气少女', desc: '清脆活泼女声，适合日用/美妆带货' },
      { id: 'female-yujie', name: '知性御姐', desc: '大气自信女声，适合中高端品牌种草' },
      { id: 'female-chengshu', name: '成熟温柔女声', desc: '柔和亲切，适合家居/情感/播客讲述' },
      { id: 'presenter_male', name: '男性主持人', desc: '专业播报感，适合活动/资讯口播' },
      { id: 'presenter_female', name: '女性主持人', desc: '大方清晰，适合品牌直播间开场与串场' },
      { id: 'English_expressive_narrator', name: 'Expressive Narrator', desc: '表现力英文旁白，适合出海内容' }
    ]
  }
]

const models: TtsModelSpec[] = [
  {
    id: 'speech-2.8-hd',
    label: 'Speech 2.8 HD',
    note: '新一代旗舰高保真模型，高还原声音复刻与原生气口/笑声标签表现最佳',
    kind: 'tts',
    streaming: true,
    inlineTags: true,
    cloneTarget: true,
    params: MINIMAX_PARAMS,
    voices: STARTER_VOICES
  },
  {
    id: 'speech-2.8-turbo',
    label: 'Speech 2.8 Turbo',
    note: '新一代极速互动模型，超低首包延迟，支持声音复刻与原生演法标签',
    kind: 'tts',
    streaming: true,
    inlineTags: true,
    cloneTarget: true,
    params: MINIMAX_PARAMS,
    voices: STARTER_VOICES
  },
  {
    id: 'speech-2.6-hd',
    label: 'Speech 2.6 HD',
    note: '高保真拟人模型，中文口语自然度与情绪张力优秀',
    kind: 'tts',
    streaming: true,
    inlineTags: true,
    cloneTarget: true,
    params: MINIMAX_PARAMS,
    voices: STARTER_VOICES
  },
  {
    id: 'speech-2.6-turbo',
    label: 'Speech 2.6 Turbo',
    note: '低延迟极速版，适合边播边配与高并发实时互动',
    kind: 'tts',
    streaming: true,
    inlineTags: true,
    cloneTarget: true,
    params: MINIMAX_PARAMS,
    voices: STARTER_VOICES
  },
  {
    id: 'speech-02-hd',
    label: 'Speech 02 HD',
    note: '经典高清版，音质稳定均衡',
    kind: 'tts',
    streaming: true,
    cloneTarget: true,
    params: MINIMAX_PARAMS,
    voices: STARTER_VOICES
  },
  {
    id: 'speech-02-turbo',
    label: 'Speech 02 Turbo',
    note: '经典高速轻量版，成本更低',
    kind: 'tts',
    streaming: true,
    cloneTarget: true,
    params: MINIMAX_PARAMS,
    voices: STARTER_VOICES
  }
]

export const minimaxTtsProvider: TtsProviderManifest = {
  id: 'minimax',
  label: `${TTS_PROVIDER_SHORT.minimax}（海螺语音）`,
  icon: 'minimax',
  note: '中文拟人度第一梯队，支持本地样本快速声音复刻（¥9.9/音色）、SSE 真流式与情绪控制',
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
      placeholder: '在 MiniMax 开放平台「接口密钥」获取'
    },
    {
      key: 'region',
      label: '接入地域',
      type: 'select',
      default: 'cn',
      options: [
        { value: 'cn', label: '国内版（api.minimaxi.com）' },
        { value: 'intl', label: '国际版（api.minimax.io）' }
      ],
      help: '国内账号选国内版，海外账号选国际版；填了自定义端点时以端点为准'
    },
    {
      key: 'baseUrl',
      label: '自定义端点（可选）',
      type: 'text',
      placeholder: '留空按地域自动使用默认地址'
    }
  ],
  models,
  links: [
    { label: 'MiniMax 控制台', url: 'https://platform.minimaxi.com/user-center/basic-information/interface-key' },
    { label: '语音合成文档', url: 'https://platform.minimaxi.com/document/T2A%20V2' }
  ],
  defaultSynthIntervalMs: 350
}

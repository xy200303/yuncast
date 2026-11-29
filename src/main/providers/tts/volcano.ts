import { TTS_PROVIDER_SHORT, type ParamSpec, type TtsModelSpec, type TtsProviderManifest } from '../../../shared/types'
import { seedTts2Voices } from './voices.volcano'

/**
 * 火山引擎（豆包语音）语音合成：全部走 V3 体系（HTTP Chunked，TtsService.synthesizeVolcano）。
 * 端点 https://openspeech.bytedance.com/api/v3/tts/unidirectional，鉴权 X-Api-Key + X-Api-Resource-Id。
 * 旧 V1（appId + token + cluster）已放弃；凭据只有新版控制台的 API Key。
 * 复刻走 /api/v3/tts/voice_clone + /api/v3/tts/get_voice（VoiceService）。
 */

/** 语音指令（additions.context_texts，不计费）：仅 seed-tts-2.0 精品音色支持；
 *  复刻音色（seed-icl-x）指定 model 后不可用，所以只挂在 seed-tts-2.0 的参数表里。
 *  接入级静态底色，agent 每条话术的 delivery 会覆盖它（TtsService.withPerformance） */
const CONTEXT_INSTRUCTION_PARAM: ParamSpec = {
  key: 'instruction',
  label: '默认语音指令',
  type: 'text',
  help: '如「用热情爽朗的口语说」；不计费，单条话术的 delivery 会覆盖它'
}

function volcanoParams(extra: ParamSpec[] = []): ParamSpec[] {
  return [
    {
      key: 'speech_rate',
      label: '默认语速',
      type: 'number',
      min: -50,
      max: 100,
      default: 0,
      help: '0 为原速；[-50, 100] 对应 0.5x~2.0x，单条话术可覆盖'
    },
    { key: 'loudness_rate', label: '音量增益', type: 'number', min: -50, max: 100, default: 0 },
    {
      key: 'pitch',
      label: '默认音调',
      type: 'number',
      min: -12,
      max: 12,
      default: 0,
      help: '半音 [-12, 12]，对应 post_process.pitch'
    },
    {
      key: 'silence_duration',
      label: '句尾静音 (ms)',
      type: 'number',
      min: 0,
      default: 0,
      help: '0 为不额外留白；段间停顿优先由 pauseAfterMs / <pause> 控制'
    },
    {
      key: 'format',
      label: '输出格式',
      type: 'select',
      default: 'mp3',
      options: [
        { value: 'mp3', label: 'MP3' },
        { value: 'ogg_opus', label: 'OGG (Opus)' },
        { value: 'pcm', label: 'PCM' }
      ]
    },
    {
      key: 'sample_rate',
      label: '采样率 (Hz)',
      type: 'select',
      default: '24000',
      options: ['8000', '16000', '22050', '24000', '32000', '44100', '48000'].map((value) => ({
        value,
        label: value
      }))
    },
    {
      key: 'emotion',
      label: '默认情感（仅多情感音色）',
      type: 'text',
      help: '2.0 大模型音色请优先用「语音指令」或 <cot> 标签；1.0 多情感音色可填 happy / sad / angry 等，留空最自然'
    },
    {
      key: 'emotion_scale',
      label: '情感强度',
      type: 'number',
      min: 1,
      max: 5,
      default: 4,
      help: '火山非线性强度 [1, 5]，官方标准默认值为 4（低于 3 会明显压平情绪起伏）'
    },
    ...extra
  ]
}

const models: TtsModelSpec[] = [
  {
    id: 'seed-tts-2.0',
    label: 'Seed-TTS 2.0',
    note: '最新一代大模型音色（uranus 族），支持 HTTP Chunked 真流式与语音指令（context_texts，不计费）',
    kind: 'tts',
    streaming: true,
    instruction: true,
    params: volcanoParams([CONTEXT_INSTRUCTION_PARAM]),
    voices: seedTts2Voices
  },
  {
    id: 'seed-icl-2.0',
    label: '声音复刻 2.0',
    note: '只吃复刻出的 speaker_id；expressive 模式支持原生 cot 情绪标签与 HTTP Chunked 真流式',
    kind: 'clone',
    streaming: true,
    inlineTags: true,
    cloneTarget: true,
    params: volcanoParams([
      {
        key: 'model',
        label: '复刻版本',
        type: 'select',
        default: 'seed-tts-2.0-expressive',
        options: [
          { value: 'seed-tts-2.0-expressive', label: 'expressive（表现力推荐：支持局部情绪标签）' },
          { value: 'seed-tts-2.0-standard', label: 'standard（标准）' }
        ],
        help: 'expressive 自动开启 cot 情绪标签解析，真人感与起伏表现明显更好'
      }
    ]),
    voices: []
  }
]

export const volcanoTtsProvider: TtsProviderManifest = {
  id: 'volcano',
  label: `${TTS_PROVIDER_SHORT.volcano}（豆包语音）`,
  icon: 'volcano',
  note: 'V3 大模型语音合成 + 声音复刻 + HTTP Chunked 低延迟真流式',
  capabilities: {
    streaming: true,
    clone: true,
    instruction: true,
    formats: ['mp3', 'ogg_opus', 'pcm']
  },
  configFields: [
    {
      key: 'apiKey',
      label: 'API Key',
      type: 'password',
      secret: true,
      required: true,
      placeholder: '新版语音控制台 → API Key 管理',
      help: 'V3 接口用 X-Api-Key 头鉴权；旧的 AppId / Access Token / Cluster（V1）已放弃'
    }
  ],
  models,
  links: [
    { label: '去火山语音控制台拿 API Key', url: 'https://console.volcengine.com/speech/app' },
    { label: '查看 V3 接入文档', url: 'https://www.volcengine.com/docs/6561/1598757' }
  ],
  // 火山语音合成是并发制（文档：并发 100），串行逐条合成碰不到限流，间隔意思一下
  defaultSynthIntervalMs: 50
}

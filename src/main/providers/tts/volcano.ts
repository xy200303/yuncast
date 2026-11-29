import { TTS_PROVIDER_SHORT, type ParamSpec, type TtsModelSpec, type TtsProviderManifest } from '../../../shared/types'
import { seedTts2Voices, seedTts3Voices } from './voices.volcano'

/**
 * 火山引擎（豆包语音）语音合成：
 * - 语音合成大模型 3.0（doubao-seed-tts-3.0 / seed-icl-3.0）：
 *   端点 https://voice.cn-beijing.volces.com/api/v3/text-to-speech/{voice_id}/streaming，
 *   鉴权 X-Api-Key，JSONL 事件流（ready / audio / final），支持 100+ 语种与方言（language_code）、
 *   表达指令（voice_settings.instructions）及 82 个行内情感与拟声标签。
 *   复刻注册走 https://voice.cn-beijing.volces.com/api/v3/tts/voice_clone（10–60s 样本）。
 * - 语音合成大模型 2.0（seed-tts-2.0 / seed-icl-2.0）：
 *   端点 https://openspeech.bytedance.com/api/v3/tts/unidirectional，鉴权 X-Api-Key + X-Api-Resource-Id。
 */

const CONTEXT_INSTRUCTION_PARAM: ParamSpec = {
  key: 'instruction',
  label: '默认语音指令',
  type: 'text',
  help: '如「用热情爽朗的口语说」；单条话术的 delivery 会覆盖它'
}

const VOLCANO_3_LANGUAGE_OPTIONS = [
  { value: 'auto', label: '自动识别 (auto)' },
  { value: 'zh', label: '中文普通话 (zh)' },
  { value: 'en', label: '英语·美式 (en)' },
  { value: 'en-GB', label: '英语·英式 (en-GB)' },
  { value: 'th', label: '泰语 (th)' },
  { value: 'vi', label: '越南语 (vi)' },
  { value: 'id', label: '印尼语 (id)' },
  { value: 'ms', label: '马来语 (ms)' },
  { value: 'tl', label: '菲律宾语 (tl)' },
  { value: 'ja', label: '日语 (ja)' },
  { value: 'ko', label: '韩语 (ko)' },
  { value: 'es', label: '西班牙语 (es)' },
  { value: 'es-MX', label: '西班牙语·墨西哥 (es-MX)' },
  { value: 'pt-BR', label: '葡萄牙语·巴西 (pt-BR)' },
  { value: 'pt', label: '葡萄牙语 (pt)' },
  { value: 'fr', label: '法语 (fr)' },
  { value: 'de', label: '德语 (de)' },
  { value: 'ru', label: '俄语 (ru)' },
  { value: 'ar', label: '阿拉伯语 (ar)' },
  { value: 'yue', label: '粤语 (yue)' },
  { value: 'zh-CN-x-sichuan', label: '四川话 (zh-CN-x-sichuan)' },
  { value: 'zh-CN-x-dongbei', label: '东北话 (zh-CN-x-dongbei)' },
  { value: 'zh-CN-x-shanghai', label: '上海话 (zh-CN-x-shanghai)' },
  { value: 'zh-CN-x-beijing', label: '北京话 (zh-CN-x-beijing)' },
  { value: 'zh-CN-x-changsha', label: '长沙话 (zh-CN-x-changsha)' },
  { value: 'zh-CN-x-henan', label: '河南话 (zh-CN-x-henan)' },
  { value: 'zh-CN-x-hubei', label: '湖北话 (zh-CN-x-hubei)' },
  { value: 'zh-CN-x-shaanxi', label: '陕西话 (zh-CN-x-shaanxi)' },
  { value: 'zh-CN-x-shandong', label: '山东话 (zh-CN-x-shandong)' },
  { value: 'zh-CN-x-taiwan', label: '台湾口音 (zh-CN-x-taiwan)' },
  { value: 'zh-CN-x-tianjin', label: '天津话 (zh-CN-x-tianjin)' },
  { value: 'zh-CN-x-minnan', label: '闽南语 (zh-CN-x-minnan)' },
  { value: 'zh-CN-x-kejia', label: '客家话 (zh-CN-x-kejia)' }
]

function volcano3Params(extra: ParamSpec[] = []): ParamSpec[] {
  return [
    {
      key: 'language_code',
      label: '输出语种 / 方言',
      type: 'select',
      default: 'auto',
      options: VOLCANO_3_LANGUAGE_OPTIONS,
      help: '3.0 预置与复刻音色均支持跨语种与方言输出；auto 时优先跟随本场节目目标语种'
    },
    {
      key: 'rate',
      label: '默认语速',
      type: 'number',
      min: 0.5,
      max: 2.0,
      default: 1.0,
      help: '对应 voice_settings.speed [0.5, 2.0]，1.0 为原速，单条话术可覆盖'
    },
    {
      key: 'volume',
      label: '音量倍率',
      type: 'number',
      min: 0.5,
      max: 2.0,
      default: 1.0,
      help: '对应 voice_settings.volume [0.5, 2.0]'
    },
    {
      key: 'pitch',
      label: '默认音调',
      type: 'number',
      min: -12,
      max: 12,
      default: 0,
      help: '半音偏移 [-12, 12]，对应 voice_settings.pitch'
    },
    CONTEXT_INSTRUCTION_PARAM,
    {
      key: 'dialect_boost',
      label: '方言表现增强',
      type: 'select',
      default: 'false',
      options: [
        { value: 'false', label: '关闭（标准）' },
        { value: 'true', label: '开启（依据语音指令增强方言韵味）' }
      ]
    },
    {
      key: 'format',
      label: '输出格式',
      type: 'select',
      default: 'mp3',
      options: [
        { value: 'mp3', label: 'MP3' },
        { value: 'ogg_opus', label: 'OGG (Opus 48kHz)' },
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
      key: 'bit_rate',
      label: '编码码率 (bps)',
      type: 'select',
      default: '160000',
      options: [
        { value: '160000', label: '160 kbps（高音质推荐）' },
        { value: '64000', label: '64 kbps（省流）' }
      ]
    },
    ...extra
  ]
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
    id: 'doubao-seed-tts-3.0',
    label: 'Seed-TTS 3.0',
    note: '新一代语音合成大模型 3.0（100+ 语种与方言），支持表达指令（instructions）、82 个行内情感与拟声标签及 HTTP 流式输出',
    kind: 'tts',
    streaming: true,
    instruction: true,
    inlineTags: true,
    params: volcano3Params(),
    voices: seedTts3Voices
  },
  {
    id: 'seed-icl-3.0',
    label: '声音复刻 3.0',
    note: '基于 10–60 秒样本复刻专属音色（model_type=5），支持 100+ 语种跨语种合成、相似度增强、表达指令与行内情感标签',
    kind: 'clone',
    streaming: true,
    instruction: true,
    inlineTags: true,
    cloneTarget: true,
    params: volcano3Params([
      {
        key: 'similarity_boost',
        label: '声音相似度增强',
        type: 'select',
        default: 'true',
        options: [
          { value: 'true', label: '开启（推荐：更贴近参考音频声线）' },
          { value: 'false', label: '关闭' }
        ],
        help: '仅复刻音色生效，对声音还原度要求高时建议保持开启'
      }
    ]),
    voices: []
  },
  {
    id: 'seed-tts-2.0',
    label: 'Seed-TTS 2.0',
    note: '2.0 大模型音色（uranus 族），支持 HTTP Chunked 真流式与语音指令（context_texts，不计费）',
    kind: 'tts',
    streaming: true,
    instruction: true,
    params: volcanoParams([CONTEXT_INSTRUCTION_PARAM]),
    voices: seedTts2Voices
  },
  {
    id: 'seed-icl-2.0',
    label: '声音复刻 2.0',
    note: '2.0 复刻音色；expressive 模式支持原生 cot 情绪标签与 HTTP Chunked 真流式',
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
  note: 'Seed-TTS 3.0 / 2.0 语音合成 + 声音复刻 3.0 / 2.0 + HTTP 低延迟真流式',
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
      placeholder: '豆包语音新版控制台 → API Key 管理',
      help: '3.0 与 2.0 均使用新版控制台 X-Api-Key 头鉴权；旧版 AppId / Access Token 已放弃'
    }
  ],
  models,
  links: [
    { label: '去火山语音控制台拿 API Key', url: 'https://console.volcengine.com/speech/new/setting/apikeys?projectName=default' },
    { label: '查看 Seed-TTS 3.0 接入文档', url: 'https://www.volcengine.com/docs/doubao-voice/seed-tts-3-0-intro?lang=zh' }
  ],
  // 火山语音合成是并发制（文档：并发 100），串行逐条合成碰不到限流，间隔意思一下
  defaultSynthIntervalMs: 50
}

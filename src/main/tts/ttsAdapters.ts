import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { friendlyError } from '../system/errorTranslate'
import type {
  RemoteTtsVoice,
  RemoteTtsVoicesResult,
  TtsConnection,
  TtsModelSpec,
  TtsProvider
} from '../../shared/types'

export interface TtsRoute {
  provider: TtsProvider
  connection: TtsConnection
  modelId: string
  model: TtsModelSpec
  voice: string
  isClone: boolean
  params: Record<string, string | number | boolean>
}

const VOLCANO_V3_URL = 'https://openspeech.bytedance.com/api/v3/tts/unidirectional'
const VOLCANO_V3_END_CODE = 20000000
const VOLCANO_3_STREAM_BASE = 'https://voice.cn-beijing.volces.com/api/v3/text-to-speech'

export function isVolcano3Model(modelId: string): boolean {
  return modelId === 'doubao-seed-tts-3.0' || modelId === 'seed-icl-3.0'
}
const BAILIAN_TTS_PATH = '/services/aigc/multimodal-generation/generation'
const BAILIAN_QWEN_TTS_PREFIX = 'qwen3-tts'
const MAAS_TTS_PATH = '/services/audio/tts/SpeechSynthesizer'
const BAILIAN_DEFAULT_BASE = 'https://dashscope.aliyuncs.com/api/v1'
const BAILIAN_INTL_BASE = 'https://dashscope-intl.aliyuncs.com/api/v1'
const REQUEST_TIMEOUT_MS = 30000

interface BailianTarget {
  url: string
  body: Record<string, unknown>
}

export function asNumber(value: unknown, fallback: number): number {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

/** 语气指令上限 100 字符（百炼官方约束；火山 context_texts 同口径截断防呆） */
export function clampInstruction(raw: unknown): string {
  return Array.from(String(raw ?? '').trim()).slice(0, 100).join('')
}

/**
 * 清洗发给单人 TTS 模型的语气指令：
 * 仅剥除「双人对谈/主讲说/搭档接话」等会让单人 TTS 误分裂成两个声线的场控元数据；
 * 100% 保留导演设定的自然快慢节奏与情绪张力，绝不强行追加「语速平稳自然」压平大模型表现力！
 */
export function sanitizeAcousticInstruction(raw: string): string {
  let text = clampInstruction(raw)
  if (!text) return ''
  text = text
    .replace(/(双人|多人)(自然)?(对谈|聊天|对话|播客)[，,、\s]*/g, '')
    .replace(/(主讲|搭档|嘉宾|助播)(负责|来|先|接着)?[^，,。；;]{0,14}[，,、\s]*/g, '')
  if (!/asmr/i.test(text)) {
    text = text.replace(
      /压低声音(说悄悄话)?|压低声(音)?|说悄悄话|悄悄话|咬耳朵|气声耳语|耳语/g,
      '贴麦放缓加重实声说'
    )
  }
  text = text
    .replace(/[，,、；;]{2,}/g, '，')
    .replace(/^[，,、；;\s]+|[，,、；;\s]+$/g, '')
    .trim()
  return clampInstruction(text)
}

function combinedSignal(signal?: AbortSignal): AbortSignal {
  return signal
    ? AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])
    : AbortSignal.timeout(REQUEST_TIMEOUT_MS)
}

function bailianEndpoints(params: Record<string, string | number | boolean>): {
  region: string
  generalBase: string
  maasHost: (workspaceId: string) => string
} {
  const region = String(params.region ?? '').trim() || 'cn-beijing'
  const defaultGeneral = region === 'ap-southeast-1' ? BAILIAN_INTL_BASE : BAILIAN_DEFAULT_BASE
  const generalBase = (String(params.baseUrl ?? '').trim() || defaultGeneral).replace(/\/+$/, '')
  return {
    region,
    generalBase,
    maasHost: (workspaceId: string) => `https://${workspaceId}.${region}.maas.aliyuncs.com/api/v1`
  }
}

function buildBailianTarget(
  text: string,
  route: TtsRoute,
  extra: { stream: boolean }
): BailianTarget {
  const credentials = route.connection.params
  const ep = bailianEndpoints(credentials)
  const instruction = route.model.instruction ? clampInstruction(route.params.instruction) : ''

  if (route.modelId.startsWith(BAILIAN_QWEN_TTS_PREFIX)) {
    const isInstructModel = /instruct/i.test(route.modelId)
    const optimize = String(route.params.optimize_instructions ?? 'true') !== 'false'
    return {
      url: `${ep.generalBase}${BAILIAN_TTS_PATH}`,
      body: {
        model: route.modelId,
        input: {
          text,
          voice: route.voice,
          language_type: String(route.params.language_type ?? '') || 'Auto',
          // 百炼 multimodal-generation 端点的指令参数名为复数 instructions + optimize_instructions（仅 instruct 模型有效）
          ...(isInstructModel && instruction
            ? { instructions: instruction, optimize_instructions: optimize }
            : {})
        }
      }
    }
  }

  const workspaceId = String(credentials.workspaceId ?? '')
  if (!workspaceId) {
    throw new Error(
      `模型 ${route.modelId} 需要「业务空间 ID」（设置 → 语音合成 → 阿里云百炼接入）：端点形如 https://{业务空间ID}.${ep.region}.maas.aliyuncs.com`
    )
  }
  const maasBase = ep.maasHost(workspaceId)
  // CosyVoice V3 Plus/Flash 系统音色不支持自由 instruction（仅复刻音色及 V3.5/Qwen-Audio 支持），按需精准透传防 400 报错
  const supportsFreeInstruction =
    route.isClone || /^qwen-audio|^cosyvoice-v3\.5/i.test(route.modelId)
  const explicitSeed = asNumber(route.params.seed, -1)
  return {
    url: `${maasBase}${MAAS_TTS_PATH}`,
    body: {
      model: route.modelId,
      input: {
        text,
        voice: route.voice,
        format: extra.stream ? 'pcm' : String(route.params.format ?? 'mp3'),
        sample_rate: asNumber(route.params.sample_rate, 24000),
        volume: asNumber(route.params.volume, 50),
        rate: asNumber(route.params.rate, 1),
        pitch: asNumber(route.params.pitch, 1),
        ...(explicitSeed >= 0 ? { seed: Math.round(explicitSeed) % 65536 } : {}),
        ...(supportsFreeInstruction && instruction ? { instruction } : {})
      }
    }
  }
}

function buildVolcanoPayload(
  text: string,
  route: TtsRoute,
  opts: { format: string; sampleRate: number; sectionId?: string }
): Record<string, unknown> {
  const p = route.params
  const emotion = String(p.emotion ?? '').trim()
  const pitch = asNumber(p.pitch, 0)
  const silenceDuration = asNumber(p.silence_duration, 0)
  const instruction = route.model.instruction ? clampInstruction(p.instruction) : ''

  // 火山 V3 规范：silence_duration / enable_language_detector / disable_markdown_filter / context_texts 均位于 additions 内
  const additions: Record<string, unknown> = {
    disable_markdown_filter: false,
    enable_language_detector: true
  }
  if (pitch !== 0) additions.post_process = { pitch }
  if (silenceDuration > 0) additions.silence_duration = Math.round(silenceDuration)
  if (route.model.instruction && instruction) {
    // 官方推荐完整祈使/对话式提示语，让 2.0 大模型更好理解情绪意图
    const promptText = /[请用说讲读口吻语气]/.test(instruction)
      ? instruction
      : `请用${instruction}的语气自然地说`
    additions.context_texts = [clampInstruction(promptText)]
  }
  if (String(p.model ?? '') === 'seed-tts-2.0-expressive') {
    additions.use_tag_parser = true
  }
  if (opts.sectionId && (route.modelId === 'seed-tts-2.0' || route.modelId === 'seed-icl-2.0')) {
    additions.section_id = opts.sectionId
  }

  return {
    text,
    speaker: route.voice,
    ...(typeof p.model === 'string' && p.model.trim() ? { model: p.model } : {}),
    audio_params: {
      format: opts.format,
      sample_rate: opts.sampleRate,
      speech_rate: asNumber(p.speech_rate, 0),
      loudness_rate: asNumber(p.loudness_rate, 0),
      // 火山多情感参数：需同时开启 enable_emotion: true，且官方非线性强度默认值为 4
      ...(emotion
        ? { enable_emotion: true, emotion, emotion_scale: asNumber(p.emotion_scale, 4) }
        : {})
    },
    additions: JSON.stringify(additions)
  }
}

export function buildVolcano3Payload(
  text: string,
  route: TtsRoute,
  opts: { format: string; sampleRate: number; sectionId?: string }
): Record<string, unknown> {
  const p = route.params
  const rawFmt = opts.format === 'ogg' ? 'ogg_opus' : opts.format
  const format = rawFmt === 'pcm' || rawFmt === 'ogg_opus' ? rawFmt : 'mp3'
  // 火山 3.0 官方约束：ogg_opus 固定 48000 Hz；mp3 在 8000 Hz 时码率只能为 64000 bps；pcm 省略 bit_rate
  const sampleRate = format === 'ogg_opus' ? 48000 : opts.sampleRate
  const rawBitRate = asNumber(p.bit_rate, 160000) === 64000 ? 64000 : 160000
  const bitRate = format === 'mp3' && sampleRate === 8000 ? 64000 : rawBitRate

  const outputFormat: Record<string, unknown> = {
    format,
    sample_rate: sampleRate,
    ...(format !== 'pcm' ? { bit_rate: bitRate } : {})
  }

  const instruction = route.model.instruction ? clampInstruction(p.instruction) : ''
  const speed = Math.min(2.0, Math.max(0.5, asNumber(p.rate, 1.0)))
  const volume = Math.min(2.0, Math.max(0.5, asNumber(p.volume, 1.0)))
  const pitch = Math.min(12, Math.max(-12, Math.round(asNumber(p.pitch, 0))))
  const dialectBoost = String(p.dialect_boost ?? 'false') === 'true'
  const languageCode = String(p.language_code ?? 'auto').trim() || 'auto'

  const voiceSettings: Record<string, unknown> = {
    speed,
    volume,
    pitch,
    ...(instruction ? { instructions: [instruction] } : {}),
    ...(route.isClone ? { similarity_boost: String(p.similarity_boost ?? 'true') !== 'false' } : {}),
    ...(dialectBoost ? { dialect_boost: true } : {})
  }

  return {
    text,
    model_id: 'doubao-seed-tts-3.0',
    language_code: languageCode,
    output_format: outputFormat,
    voice_settings: voiceSettings,
    enable_subtitle: false,
    ...(opts.sectionId ? { session_id: opts.sectionId } : {})
  }
}

function formatVolcano3Error(status: number, rawBody: string, logid = ''): string {
  let code = ''
  let message = ''
  let param = ''
  for (const line of rawBody.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed = JSON.parse(trimmed) as {
        error?: { code?: string; message?: string; param?: string; log_id?: string }
      }
      if (parsed.error) {
        code = parsed.error.code ?? ''
        message = parsed.error.message ?? ''
        param = parsed.error.param ?? ''
        if (!logid && parsed.error.log_id) logid = parsed.error.log_id
        break
      }
    } catch {
      // ignore non-JSON line
    }
  }
  const suffix = logid ? `（logid=${logid}）` : ''
  if (status === 401) {
    return `火山 Seed-TTS 3.0 鉴权失败（401）：API Key 无效或未填写，请到设置 → 语音合成核对新版豆包语音控制台 API Key${suffix}`
  }
  if (status === 402 || code === 'insufficient_credits') {
    return `火山 Seed-TTS 3.0 账户可用额度不足（402），请到火山控制台充值后重试${suffix}`
  }
  if (status === 403) {
    return `火山 Seed-TTS 3.0 权限不足（403 ${code}）：请到火山豆包语音控制台 → 开通管理 确认已开启「语音合成大模型 3.0」及相关音色权限${message ? `（${message}）` : ''}${suffix}`
  }
  if (status === 404 || code === 'voice_not_found' || code === 'model_not_found') {
    return `火山 Seed-TTS 3.0 找不到指定音色或模型（404 ${code}）：3.0 接口仅支持 3.0 预置或复刻音色，不支持 2.0/1.0 音色${message ? `（${message}）` : ''}${suffix}`
  }
  const detail = [code, param ? `param=${param}` : '', message].filter(Boolean).join(' ')
  return `火山 Seed-TTS 3.0 请求失败 ${status}: ${(detail || rawBody).slice(0, 220)}${suffix}`
}

export async function synthesizeVolcanoAdapter(
  text: string,
  outPath: string,
  route: TtsRoute,
  signal?: AbortSignal,
  sectionId?: string
): Promise<void> {
  const apiKey = String(route.connection.params.apiKey ?? '')
  if (!apiKey) {
    throw new Error('火山引擎接入缺 API Key：到设置 → 语音合成填新版控制台的 API Key')
  }
  const p = route.params

  if (isVolcano3Model(route.modelId)) {
    const payload = buildVolcano3Payload(text, route, {
      format: String(p.format ?? 'mp3'),
      sampleRate: asNumber(p.sample_rate, 24000),
      sectionId
    })
    const url = `${VOLCANO_3_STREAM_BASE}/${encodeURIComponent(route.voice)}/streaming`
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Api-Key': apiKey,
        'X-Request-Id': randomUUID()
      },
      body: JSON.stringify(payload),
      signal: combinedSignal(signal)
    })
    const logid = res.headers.get('x-tt-logid') ?? ''
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      throw new Error(formatVolcano3Error(res.status, body, logid))
    }
    const raw = await res.text()
    const chunks: Buffer[] = []
    let finished = false
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed) continue
      let ev: {
        event?: string
        audio?: string
        is_final?: boolean
        error?: { code?: string; message?: string; param?: string }
      }
      try {
        ev = JSON.parse(trimmed)
      } catch {
        continue
      }
      if (ev.event === 'audio' && ev.audio) {
        chunks.push(Buffer.from(ev.audio, 'base64'))
        continue
      }
      if (ev.event === 'final') {
        finished = true
        break
      }
      if (ev.event === 'error') {
        throw new Error(formatVolcano3Error(400, trimmed, logid))
      }
    }
    if (chunks.length === 0) {
      throw new Error(finished ? '火山 Seed-TTS 3.0 未返回音频数据' : '火山 Seed-TTS 3.0 响应异常（无音频帧）')
    }
    await mkdir(dirname(outPath), { recursive: true }).catch(() => undefined)
    await writeFile(outPath, Buffer.concat(chunks))
    return
  }

  const reqParams = buildVolcanoPayload(text, route, {
    format: String(p.format ?? 'mp3'),
    sampleRate: asNumber(p.sample_rate, 24000),
    sectionId
  })

  const res = await fetch(VOLCANO_V3_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Api-Key': apiKey,
      'X-Api-Resource-Id': route.modelId,
      'X-Api-Request-Id': randomUUID()
    },
    body: JSON.stringify({ user: { uid: 'yuncast' }, req_params: reqParams }),
    signal: combinedSignal(signal)
  })
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`火山 TTS 请求失败 ${res.status}: ${body.slice(0, 200)}`)
  }

  const raw = await res.text()
  const chunks: Buffer[] = []
  let finished = false
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let frame: { code?: number; message?: string; data?: string }
    try {
      frame = JSON.parse(trimmed)
    } catch {
      continue
    }
    if (frame.code === 0 && frame.data) {
      chunks.push(Buffer.from(frame.data, 'base64'))
      continue
    }
    if (frame.code === VOLCANO_V3_END_CODE) {
      finished = true
      break
    }
    if (frame.code !== undefined && frame.code !== 0) {
      throw new Error(`火山 TTS 合成失败: code=${frame.code} ${frame.message ?? ''}`)
    }
  }
  if (chunks.length === 0) {
    throw new Error(finished ? '火山 TTS 未返回音频数据' : '火山 TTS 响应异常（没有音频帧）')
  }

  await mkdir(dirname(outPath), { recursive: true }).catch(() => undefined)
  await writeFile(outPath, Buffer.concat(chunks))
}

/** 保证 16-bit PCM 流始终按偶数字节切块，避免跨网络包半采样错位白噪 */
async function* streamRawBinaryPcm(
  res: Response,
  sampleRate: number
): AsyncGenerator<{ pcm: Buffer; sampleRate: number }> {
  if (!res.body) throw new Error('流式 TTS 无响应体')
  const reader = res.body.getReader()
  let carry: Buffer | null = null
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value || value.byteLength === 0) continue
    let chunk = Buffer.from(value)
    if (carry) {
      chunk = Buffer.concat([carry, chunk])
      carry = null
    }
    if (chunk.length < 2) {
      carry = chunk
      continue
    }
    if (chunk.length % 2 !== 0) {
      carry = chunk.subarray(chunk.length - 1)
      chunk = chunk.subarray(0, chunk.length - 1)
    }
    yield { pcm: chunk, sampleRate }
  }
}

/** 火山 3.0 / 2.0 HTTP Chunked JSONL 真流式合成（24kHz s16le 单声道 PCM） */
export async function* synthesizeVolcanoStreamAdapter(
  text: string,
  route: TtsRoute,
  signal?: AbortSignal,
  sectionId?: string
): AsyncGenerator<{ pcm: Buffer; sampleRate: number }> {
  const apiKey = String(route.connection.params.apiKey ?? '')
  if (!apiKey) throw new Error('火山引擎接入缺 API Key：到设置 → 语音合成填 API Key')
  const sampleRate = 24000

  let carry: Buffer | null = null
  const emitPcm = (rawBuf: Buffer): Buffer | null => {
    let chunk = carry ? Buffer.concat([carry, rawBuf]) : rawBuf
    carry = null
    if (chunk.length < 2) {
      carry = chunk
      return null
    }
    if (chunk.length % 2 !== 0) {
      carry = chunk.subarray(chunk.length - 1)
      chunk = chunk.subarray(0, chunk.length - 1)
    }
    return chunk
  }

  if (isVolcano3Model(route.modelId)) {
    const payload = buildVolcano3Payload(text, route, {
      format: 'pcm',
      sampleRate,
      sectionId
    })
    const url = `${VOLCANO_3_STREAM_BASE}/${encodeURIComponent(route.voice)}/streaming`
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Api-Key': apiKey,
        'X-Request-Id': randomUUID()
      },
      body: JSON.stringify(payload),
      signal: combinedSignal(signal)
    })
    const logid = res.headers.get('x-tt-logid') ?? ''
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      throw new Error(formatVolcano3Error(res.status, body, logid))
    }
    if (!res.body) throw new Error('火山 Seed-TTS 3.0 流式响应无正文')

    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    while (true) {
      const { done, value } = await reader.read()
      if (done) {
        buffer += decoder.decode()
      } else {
        buffer += decoder.decode(value, { stream: true })
      }
      const lines = done ? buffer.split(/\r?\n/) : buffer.split(/\r?\n/)
      buffer = done ? '' : (lines.pop() ?? '')
      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed) continue
        let ev: {
          event?: string
          audio?: string
          error?: { code?: string; message?: string; param?: string }
        }
        try {
          ev = JSON.parse(trimmed)
        } catch {
          continue
        }
        if (ev.event === 'audio' && ev.audio) {
          const pcm = emitPcm(Buffer.from(ev.audio, 'base64'))
          if (pcm) yield { pcm, sampleRate }
        } else if (ev.event === 'final') {
          return
        } else if (ev.event === 'error') {
          throw new Error(formatVolcano3Error(400, trimmed, logid))
        }
      }
      if (done) break
    }
    return
  }

  const reqParams = buildVolcanoPayload(text, route, {
    format: 'pcm',
    sampleRate,
    sectionId
  })
  const res = await fetch(VOLCANO_V3_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Api-Key': apiKey,
      'X-Api-Resource-Id': route.modelId,
      'X-Api-Request-Id': randomUUID()
    },
    body: JSON.stringify({ user: { uid: 'yuncast' }, req_params: reqParams }),
    signal: combinedSignal(signal)
  })
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`火山流式 TTS 请求失败 ${res.status}: ${body.slice(0, 200)}`)
  }
  if (!res.body) throw new Error('火山流式 TTS 无响应体')

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const lines = buffer.split(/\r?\n/)
    buffer = lines.pop() ?? ''
    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed) continue
      let frame: { code?: number; message?: string; data?: string }
      try {
        frame = JSON.parse(trimmed)
      } catch {
        continue
      }
      if (frame.code === 0 && frame.data) {
        const pcm = emitPcm(Buffer.from(frame.data, 'base64'))
        if (pcm) yield { pcm, sampleRate }
      } else if (frame.code === VOLCANO_V3_END_CODE) {
        return
      } else if (frame.code !== undefined && frame.code !== 0) {
        throw new Error(`火山流式 TTS 合成失败: code=${frame.code} ${frame.message ?? ''}`)
      }
    }
  }
}

export async function* synthesizeBailianStreamAdapter(
  sendText: string,
  route: TtsRoute,
  signal?: AbortSignal
): AsyncGenerator<{ pcm: Buffer; sampleRate: number }> {
  const apiKey = String(route.connection.params.apiKey ?? '')
  const sampleRate = asNumber(route.params.sample_rate, 24000)
  const target = buildBailianTarget(sendText, route, { stream: true })
  let res = await fetch(target.url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
      'X-DashScope-SSE': 'enable'
    },
    body: JSON.stringify(target.body),
    signal: combinedSignal(signal)
  })
  // 百炼子业务空间常未单独授权 qwen3-tts-instruct-flash 报 404 Model not exist：自动无损降级至同音色的 qwen3-tts-flash
  if (!res.ok && res.status === 404 && route.modelId === 'qwen3-tts-instruct-flash') {
    const errBody = await res.text().catch(() => '')
    if (/Model not exist/i.test(errBody)) {
      const fallbackTarget = buildBailianTarget(
        sendText,
        { ...route, modelId: 'qwen3-tts-flash', model: { ...route.model, id: 'qwen3-tts-flash', instruction: false } },
        { stream: true }
      )
      res = await fetch(fallbackTarget.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          'X-DashScope-SSE': 'enable'
        },
        body: JSON.stringify(fallbackTarget.body),
        signal: combinedSignal(signal)
      })
    } else {
      throw new Error(`百炼流式 TTS 请求失败 ${res.status}: ${errBody.slice(0, 200)}`)
    }
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`百炼流式 TTS 请求失败 ${res.status}: ${body.slice(0, 200)}`)
  }
  if (!res.body) throw new Error('百炼流式 TTS 无响应体')

  const sep = new RegExp(String.fromCharCode(13) + '?\\n{2}')
  const brk = new RegExp(String.fromCharCode(13) + '?\\n')
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const blocks = buffer.split(sep)
    buffer = blocks.pop() ?? ''
    for (const block of blocks) {
      for (const line of block.split(brk)) {
        const trimmed = line.trim()
        if (!trimmed.startsWith('data:')) continue
        const payload = trimmed.slice(5).trim()
        if (!payload || payload === '[DONE]') continue
        let frame: {
          status_code?: number
          message?: string
          output?: { audio?: { data?: string }; finish_reason?: string | null }
        }
        try {
          frame = JSON.parse(payload)
        } catch {
          continue
        }
        if (frame.status_code && frame.status_code !== 200) {
          throw new Error(`百炼流式 TTS 返回 ${frame.status_code}${frame.message ? `：${frame.message}` : ''}`)
        }
        const base64 = frame.output?.audio?.data
        if (base64) {
          yield { pcm: Buffer.from(base64, 'base64'), sampleRate }
        }
      }
    }
  }
}

export async function synthesizeBailianAdapter(
  text: string,
  outPath: string,
  route: TtsRoute,
  signal?: AbortSignal
): Promise<void> {
  const apiKey = String(route.connection.params.apiKey ?? '')
  if (!apiKey) {
    throw new Error('阿里云百炼接入缺 API Key：到设置 → 语音合成填 API Key')
  }
  const target = buildBailianTarget(text, route, { stream: false })
  let res = await fetch(target.url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify(target.body),
    signal: combinedSignal(signal)
  })
  // 百炼子业务空间常未单独授权 qwen3-tts-instruct-flash 报 404 Model not exist：自动无损降级至同音色的 qwen3-tts-flash
  if (!res.ok && res.status === 404 && route.modelId === 'qwen3-tts-instruct-flash') {
    const errBody = await res.text().catch(() => '')
    if (/Model not exist/i.test(errBody)) {
      const fallbackTarget = buildBailianTarget(
        text,
        { ...route, modelId: 'qwen3-tts-flash', model: { ...route.model, id: 'qwen3-tts-flash', instruction: false } },
        { stream: false }
      )
      res = await fetch(fallbackTarget.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify(fallbackTarget.body),
        signal: combinedSignal(signal)
      })
    } else {
      throw new Error(`百炼 TTS 请求失败 ${res.status}: ${errBody.slice(0, 200)}`)
    }
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`百炼 TTS 请求失败 ${res.status}: ${body.slice(0, 200)}`)
  }
  const data = (await res.json()) as {
    output?: { audio?: { url?: string } }
    code?: string
    message?: string
  }
  const audioUrl = data.output?.audio?.url
  if (!audioUrl) {
    throw new Error(`百炼 TTS 未返回音频地址${data.message ? `：${data.message}` : ''}`)
  }
  const audioRes = await fetch(audioUrl, { signal: combinedSignal(signal) })
  if (!audioRes.ok) throw new Error(`百炼音频下载失败 ${audioRes.status}`)
  await mkdir(dirname(outPath), { recursive: true }).catch(() => undefined)
  await writeFile(outPath, Buffer.from(await audioRes.arrayBuffer()))
}

export function minimaxBaseUrl(params: Record<string, string | number | boolean>): string {
  const custom = String(params.baseUrl ?? '').trim()
  if (custom) return custom.replace(/\/+$/, '')
  return String(params.region ?? 'cn').trim() === 'intl'
    ? 'https://api.minimax.io'
    : 'https://api.minimaxi.com'
}

/** MiniMax 合法 emotion 规整（兼容历史误填的 neutral → calm；2.8 模型留空走原生自动情绪最佳） */
function normalizeMiniMaxEmotion(raw: unknown): string {
  const val = String(raw ?? '').trim().toLowerCase()
  if (!val) return ''
  if (val === 'neutral') return 'calm'
  const allowed = new Set(['happy', 'sad', 'angry', 'fearful', 'disgusted', 'surprised', 'calm', 'fluent'])
  return allowed.has(val) ? val : ''
}

export async function synthesizeMiniMaxAdapter(
  text: string,
  outPath: string,
  route: TtsRoute,
  signal?: AbortSignal
): Promise<void> {
  const apiKey = String(route.connection.params.apiKey ?? '').trim()
  if (!apiKey) throw new Error('MiniMax 接入缺 API Key：到设置 → 语音合成填 API Key')
  const base = minimaxBaseUrl(route.connection.params)
  const emotion = normalizeMiniMaxEmotion(route.params.emotion)
  const languageBoost = String(route.params.language_boost ?? '').trim() || 'auto'
  const format = String(route.params.format ?? 'mp3')
  const res = await fetch(`${base}/v1/t2a_v2`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model: route.modelId,
      text,
      stream: false,
      output_format: 'hex',
      language_boost: languageBoost,
      voice_setting: {
        voice_id: route.voice,
        speed: asNumber(route.params.rate, 1),
        vol: asNumber(route.params.vol, 1),
        pitch: Math.round(asNumber(route.params.pitch, 0)),
        english_normalization: true,
        ...(emotion ? { emotion } : {})
      },
      audio_setting: {
        sample_rate: asNumber(route.params.sample_rate, 32000),
        bitrate: 128000,
        format,
        channel: 1
      }
    }),
    signal: combinedSignal(signal)
  })
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`MiniMax TTS 请求失败 ${res.status}: ${body.slice(0, 200)}`)
  }
  const data = (await res.json()) as {
    data?: { audio?: string }
    base_resp?: { status_code?: number; status_msg?: string }
  }
  const statusCode = data.base_resp?.status_code
  if (statusCode !== undefined && statusCode !== 0) {
    throw new Error(`MiniMax TTS 返回错误 (${statusCode})：${data.base_resp?.status_msg ?? '未知错误'}`)
  }
  const hex = data.data?.audio
  if (!hex) throw new Error('MiniMax TTS 未返回音频数据')
  await mkdir(dirname(outPath), { recursive: true }).catch(() => undefined)
  await writeFile(outPath, Buffer.from(hex, 'hex'))
}

export function fishBaseUrl(params: Record<string, string | number | boolean>): string {
  const custom = String(params.baseUrl ?? '').trim()
  return (custom || 'https://api.fish.audio').replace(/\/+$/, '')
}

/** MiniMax t2a_v2 SSE 真流式合成（24kHz s16le 单声道 PCM，exclude_aggregated_audio 防末包重复） */
export async function* synthesizeMiniMaxStreamAdapter(
  text: string,
  route: TtsRoute,
  signal?: AbortSignal
): AsyncGenerator<{ pcm: Buffer; sampleRate: number }> {
  const apiKey = String(route.connection.params.apiKey ?? '').trim()
  if (!apiKey) throw new Error('MiniMax 接入缺 API Key：到设置 → 语音合成填 API Key')
  const base = minimaxBaseUrl(route.connection.params)
  const emotion = normalizeMiniMaxEmotion(route.params.emotion)
  const languageBoost = String(route.params.language_boost ?? '').trim() || 'auto'
  const sampleRate = 24000
  const res = await fetch(`${base}/v1/t2a_v2`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model: route.modelId,
      text,
      stream: true,
      stream_options: { exclude_aggregated_audio: true },
      output_format: 'hex',
      language_boost: languageBoost,
      voice_setting: {
        voice_id: route.voice,
        speed: asNumber(route.params.rate, 1),
        vol: asNumber(route.params.vol, 1),
        pitch: Math.round(asNumber(route.params.pitch, 0)),
        english_normalization: true,
        ...(emotion ? { emotion } : {})
      },
      audio_setting: {
        sample_rate: sampleRate,
        format: 'pcm',
        channel: 1
      }
    }),
    signal: combinedSignal(signal)
  })
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`MiniMax 流式 TTS 请求失败 ${res.status}: ${body.slice(0, 200)}`)
  }
  if (!res.body) throw new Error('MiniMax 流式 TTS 无响应体')

  const sep = /\r?\n\r?\n/
  const brk = /\r?\n/
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    const blocks = buffer.split(sep)
    buffer = blocks.pop() ?? ''
    for (const block of blocks) {
      for (const line of block.split(brk)) {
        const trimmed = line.trim()
        if (!trimmed.startsWith('data:')) continue
        const payload = trimmed.slice(5).trim()
        if (!payload || payload === '[DONE]') continue
        let frame: {
          data?: { audio?: string; status?: number }
          base_resp?: { status_code?: number; status_msg?: string }
        }
        try {
          frame = JSON.parse(payload)
        } catch {
          continue
        }
        const statusCode = frame.base_resp?.status_code
        if (statusCode !== undefined && statusCode !== 0) {
          throw new Error(`MiniMax 流式 TTS 返回错误 (${statusCode})：${frame.base_resp?.status_msg ?? ''}`)
        }
        const hex = frame.data?.audio
        if (hex && frame.data?.status !== 2) {
          const buf = Buffer.from(hex, 'hex')
          const evenLen = buf.length & ~1
          if (evenLen > 0) yield { pcm: buf.subarray(0, evenLen), sampleRate }
        }
      }
    }
  }
}

function buildFishBody(text: string, route: TtsRoute, extra: { format: string; sampleRate?: number; defaultLatency: string }): Record<string, unknown> {
  const speed = asNumber(route.params.rate, 1)
  return {
    text,
    reference_id: route.voice,
    format: extra.format,
    ...(extra.sampleRate ? { sample_rate: extra.sampleRate } : {}),
    normalize: route.params.normalize !== false,
    chunk_length: Math.max(100, Math.min(300, Math.round(asNumber(route.params.chunk_length, 250)))),
    latency: String(route.params.latency ?? '').trim() || extra.defaultLatency,
    temperature: asNumber(route.params.temperature, 0.8),
    top_p: asNumber(route.params.top_p, 0.8),
    ...(speed !== 1 ? { prosody: { speed } } : {})
  }
}

/** Fish Audio /v1/tts PCM 真流式合成（24kHz s16le 单声道 PCM，balanced 低延迟模式） */
export async function* synthesizeFishStreamAdapter(
  text: string,
  route: TtsRoute,
  signal?: AbortSignal
): AsyncGenerator<{ pcm: Buffer; sampleRate: number }> {
  const apiKey = String(route.connection.params.apiKey ?? '').trim()
  if (!apiKey) throw new Error('Fish Audio 接入缺 API Key：到设置 → 语音合成填 API Key')
  const base = fishBaseUrl(route.connection.params)
  const sampleRate = 24000
  const res = await fetch(`${base}/v1/tts`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
      model: route.modelId
    },
    body: JSON.stringify(buildFishBody(text, route, { format: 'pcm', sampleRate, defaultLatency: 'balanced' })),
    signal: combinedSignal(signal)
  })
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`Fish Audio 流式请求失败 ${res.status}: ${body.slice(0, 200)}`)
  }
  yield* streamRawBinaryPcm(res, sampleRate)
}

export async function synthesizeFishAdapter(
  text: string,
  outPath: string,
  route: TtsRoute,
  signal?: AbortSignal
): Promise<void> {
  const apiKey = String(route.connection.params.apiKey ?? '').trim()
  if (!apiKey) throw new Error('Fish Audio 接入缺 API Key：到设置 → 语音合成填 API Key')
  const base = fishBaseUrl(route.connection.params)
  const format = String(route.params.format ?? 'mp3')
  const res = await fetch(`${base}/v1/tts`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
      model: route.modelId
    },
    body: JSON.stringify(buildFishBody(text, route, { format, defaultLatency: 'normal' })),
    signal: combinedSignal(signal)
  })
  if (!res.ok) {
    const body = await res.text().catch(() => '')
    throw new Error(`Fish Audio 请求失败 ${res.status}: ${body.slice(0, 200)}`)
  }
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length === 0) throw new Error('Fish Audio 未返回音频数据')
  await mkdir(dirname(outPath), { recursive: true }).catch(() => undefined)
  await writeFile(outPath, buf)
}

export function elevenLabsBaseUrl(params: Record<string, string | number | boolean>): string {
  const custom = String(params.baseUrl ?? '').trim()
  return (custom || 'https://api.elevenlabs.io').replace(/\/+$/, '')
}

function buildElevenLabsVoiceSettings(route: TtsRoute): Record<string, unknown> {
  const isV3 = /v3/i.test(route.modelId)
  const rawStability = asNumber(route.params.stability, isV3 ? 0.5 : 0.4)
  // Eleven v3 官方采用三档离散 stability (0.0 Creative / 0.5 Natural / 1.0 Robust)，任意小数需吸附防 400
  const stability = isV3
    ? rawStability < 0.25
      ? 0.0
      : rawStability > 0.75
        ? 1.0
        : 0.5
    : Math.max(0, Math.min(1, rawStability))
  const speed = asNumber(route.params.rate, 1)
  return {
    stability,
    similarity_boost: Math.max(0, Math.min(1, asNumber(route.params.similarity_boost, 0.8))),
    style: Math.max(0, Math.min(1, asNumber(route.params.style, 0))),
    use_speaker_boost: String(route.params.use_speaker_boost ?? 'true') !== 'false',
    ...(speed !== 1 ? { speed } : {})
  }
}

/** ElevenLabs /v1/text-to-speech/{voice}/stream?output_format=pcm_24000 真流式合成 */
export async function* synthesizeElevenLabsStreamAdapter(
  text: string,
  route: TtsRoute,
  signal?: AbortSignal,
  context?: { prevText?: string; nextText?: string }
): AsyncGenerator<{ pcm: Buffer; sampleRate: number }> {
  const apiKey = String(route.connection.params.apiKey ?? '').trim()
  if (!apiKey) throw new Error('ElevenLabs 接入缺 API Key：到设置 → 语音合成填 API Key')
  const base = elevenLabsBaseUrl(route.connection.params)
  const sampleRate = 24000
  const url = `${base}/v1/text-to-speech/${encodeURIComponent(route.voice)}/stream?output_format=pcm_24000`
  const body: Record<string, unknown> = {
    text,
    model_id: route.modelId,
    voice_settings: buildElevenLabsVoiceSettings(route)
  }
  if (context?.prevText?.trim()) body.previous_text = context.prevText.trim()
  if (context?.nextText?.trim()) body.next_text = context.nextText.trim()
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'xi-api-key': apiKey
    },
    body: JSON.stringify(body),
    signal: combinedSignal(signal)
  })
  if (!res.ok) {
    const errText = await res.text().catch(() => '')
    throw new Error(`ElevenLabs 流式请求失败 ${res.status}: ${errText.slice(0, 200)}`)
  }
  yield* streamRawBinaryPcm(res, sampleRate)
}

export async function synthesizeElevenLabsAdapter(
  text: string,
  outPath: string,
  route: TtsRoute,
  signal?: AbortSignal,
  context?: { prevText?: string; nextText?: string }
): Promise<void> {
  const apiKey = String(route.connection.params.apiKey ?? '').trim()
  if (!apiKey) throw new Error('ElevenLabs 接入缺 API Key：到设置 → 语音合成填 API Key')
  const base = elevenLabsBaseUrl(route.connection.params)
  const outputFormat = String(route.params.output_format ?? 'mp3_44100_128')
  const url = `${base}/v1/text-to-speech/${encodeURIComponent(route.voice)}?output_format=${encodeURIComponent(outputFormat)}`
  const body: Record<string, unknown> = {
    text,
    model_id: route.modelId,
    voice_settings: buildElevenLabsVoiceSettings(route)
  }
  if (context?.prevText?.trim()) body.previous_text = context.prevText.trim()
  if (context?.nextText?.trim()) body.next_text = context.nextText.trim()
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'audio/mpeg',
      'xi-api-key': apiKey
    },
    body: JSON.stringify(body),
    signal: combinedSignal(signal)
  })
  if (!res.ok) {
    const errText = await res.text().catch(() => '')
    throw new Error(`ElevenLabs 请求失败 ${res.status}: ${errText.slice(0, 200)}`)
  }
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length === 0) throw new Error('ElevenLabs 未返回音频数据')
  await mkdir(dirname(outPath), { recursive: true }).catch(() => undefined)
  await writeFile(outPath, buf)
}

export async function fetchRemoteVoicesAdapter(
  connection: TtsConnection,
  query?: string
): Promise<RemoteTtsVoicesResult> {
  try {
    const apiKey = String(connection.params.apiKey ?? '').trim()
    if (connection.providerId === 'minimax') {
      if (!apiKey) return { ok: false, voices: [], dynamic: true, error: '未填写 MiniMax API Key' }
      const base = minimaxBaseUrl(connection.params)
      const res = await fetch(`${base}/v1/get_voice`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify({ voice_type: 'all' }),
        signal: AbortSignal.timeout(15000)
      })
      if (!res.ok) {
        const body = await res.text().catch(() => '')
        return { ok: false, voices: [], dynamic: true, error: `MiniMax 拉取音色失败 ${res.status}: ${body.slice(0, 160)}` }
      }
      const data = (await res.json()) as {
        base_resp?: { status_code?: number; status_msg?: string }
        system_voice?: { voice_id?: string; voice_name?: string; description?: string[] | string }[]
        voice_cloning?: { voice_id?: string; voice_name?: string; description?: string[] | string }[]
        voice_generation?: { voice_id?: string; voice_name?: string; description?: string[] | string }[]
      }
      if (data.base_resp?.status_code && data.base_resp.status_code !== 0) {
        return {
          ok: false,
          voices: [],
          dynamic: true,
          error: `MiniMax 返回错误 (${data.base_resp.status_code})：${data.base_resp.status_msg ?? ''}`
        }
      }
      const mapGroup = (
        items: { voice_id?: string; voice_name?: string; description?: string[] | string }[] | undefined,
        group: string
      ): RemoteTtsVoice[] =>
        (items ?? [])
          .filter((item) => Boolean(item.voice_id?.trim()))
          .map((item) => ({
            id: item.voice_id!.trim(),
            name: (item.voice_name || item.voice_id || '').trim(),
            group,
            desc: Array.isArray(item.description)
              ? item.description.filter(Boolean).join(' · ')
              : (item.description ?? '')
          }))
      const voices = [
        ...mapGroup(data.voice_cloning, '我的克隆音色'),
        ...mapGroup(data.voice_generation, '声音设计'),
        ...mapGroup(data.system_voice, '系统音色')
      ]
      return { ok: true, voices, dynamic: true }
    }

    if (connection.providerId === 'fish') {
      if (!apiKey) return { ok: false, voices: [], dynamic: true, error: '未填写 Fish Audio API Key' }
      const base = fishBaseUrl(connection.params)
      const headers = { Authorization: `Bearer ${apiKey}` }
      const q = (query ?? '').trim()
      const qs = new URLSearchParams({
        page_size: '60',
        page_number: '1',
        sort_by: 'score',
        ...(q ? { title: q } : {})
      })
      const [selfRes, pubRes] = await Promise.all([
        fetch(`${base}/model?self=true&page_size=40&page_number=1`, {
          headers,
          signal: AbortSignal.timeout(15000)
        }).catch(() => null),
        fetch(`${base}/model?${qs.toString()}`, {
          headers,
          signal: AbortSignal.timeout(15000)
        })
      ])
      if (!pubRes.ok) {
        const body = await pubRes.text().catch(() => '')
        return { ok: false, voices: [], dynamic: true, error: `Fish Audio 拉取音色失败 ${pubRes.status}: ${body.slice(0, 160)}` }
      }
      type FishModelItem = {
        _id?: string
        id?: string
        title?: string
        description?: string
        languages?: string[]
        samples?: { audio?: string }[]
      }
      const parseItems = (items: FishModelItem[] | undefined, group: string): RemoteTtsVoice[] =>
        (items ?? [])
          .filter((item) => Boolean((item._id || item.id)?.trim()))
          .map((item) => ({
            id: (item._id || item.id)!.trim(),
            name: (item.title || item._id || item.id || '').trim(),
            group,
            desc: [item.languages?.join('/'), item.description].filter(Boolean).join(' · ').slice(0, 100),
            previewUrl: item.samples?.[0]?.audio
          }))
      const selfData = selfRes?.ok ? ((await selfRes.json().catch(() => ({}))) as { items?: FishModelItem[] }) : {}
      const pubData = (await pubRes.json()) as { items?: FishModelItem[] }
      const seen = new Set<string>()
      const voices: RemoteTtsVoice[] = []
      for (const v of [...parseItems(selfData.items, '我的音色'), ...parseItems(pubData.items, '社区热门')]) {
        if (seen.has(v.id)) continue
        seen.add(v.id)
        voices.push(v)
      }
      return { ok: true, voices, dynamic: true }
    }

    if (connection.providerId === 'elevenlabs') {
      if (!apiKey) return { ok: false, voices: [], dynamic: true, error: '未填写 ElevenLabs API Key' }
      const base = elevenLabsBaseUrl(connection.params)
      const res = await fetch(`${base}/v1/voices`, {
        headers: { 'xi-api-key': apiKey },
        signal: AbortSignal.timeout(15000)
      })
      if (!res.ok) {
        const body = await res.text().catch(() => '')
        return { ok: false, voices: [], dynamic: true, error: `ElevenLabs 拉取音色失败 ${res.status}: ${body.slice(0, 160)}` }
      }
      const data = (await res.json()) as {
        voices?: {
          voice_id?: string
          name?: string
          category?: string
          description?: string
          preview_url?: string
          labels?: Record<string, string>
        }[]
      }
      const categoryLabel: Record<string, string> = {
        cloned: '我的克隆音色',
        generated: '声音设计',
        premade: '官方内置音色',
        professional: '专业音色'
      }
      const voices: RemoteTtsVoice[] = (data.voices ?? [])
        .filter((item) => Boolean(item.voice_id?.trim()))
        .map((item) => {
          const labelSummary = item.labels ? Object.values(item.labels).filter(Boolean).slice(0, 3).join(' · ') : ''
          return {
            id: item.voice_id!.trim(),
            name: (item.name || item.voice_id || '').trim(),
            group: categoryLabel[item.category ?? ''] ?? (item.category || '官方音色'),
            desc: (item.description || labelSummary).slice(0, 100),
            previewUrl: item.preview_url
          }
        })
      return { ok: true, voices, dynamic: true }
    }

    return { ok: true, voices: [], dynamic: false }
  } catch (error) {
    return { ok: false, voices: [], dynamic: true, error: friendlyError(error) }
  }
}

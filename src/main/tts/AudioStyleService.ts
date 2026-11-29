/**
 * 音频风格解析（百炼 Qwen-Omni）：单次多模态请求提取表演指令、逐字转写、口癖节奏与语速建议。
 * 凭据复用「阿里云百炼」语音合成接入的 apiKey；本地文件经 TempUploadService 换临时公网直链。
 */
import { readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import type { StorageService } from '../db/StorageService'
import type { TempUploadService } from './TempUpload'
import { ensureCloneSample, inspectCloneSample } from '../audio/sampleAudio'
import { friendlyError } from '../system/errorTranslate'

const MULTIMODAL_URL =
  'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation'
const DEFAULT_MODEL = 'qwen3.8-omni-flash'

const STYLE_DNA_PROMPT =
  '请听这段人声样本，只输出一个 JSON 对象（不要代码块、不要解释）：' +
  '{"instruction":"≤100字祈使句TTS表演指令（用……的声音说，覆盖音色/语速/语气/句尾习惯，不要评测口吻）",' +
  '"transcript":"这段音频的逐字转写（听不清写「（听不清）」）",' +
  '"personality":"60字内表达气质与说话习惯",' +
  '"catchphrases":"2~4个常用口癖或语气词，用顿号隔开（没有则留空）",' +
  '"rate":0.85到1.3之间建议语速倍率,' +
  '"pitch":0.9到1.1之间建议音调倍率}。'

const TRANSCRIBE_PROMPT =
  '请听这段人声样本，输出 JSON（不要代码块/解释）：' +
  '{"text":"逐字转写正文","overall":"一句话听感总结","cues":[{"line":"分句正文","delivery":"语气描述","pauseMs":0}]}。'

export interface StyleAnalysisResult {
  ok: boolean
  style: string
  rate?: number
  pitch?: number
  personality?: string
  catchphrases?: string
  metrics?: { duration: number; speechSeconds: number; silenceRatio: number; charCount: number; charsPerSec: number; meanVolumeDb?: number }
  model: string
  sampleUrl?: string
  transcript?: string
  error?: string
}

export interface TranscriptResult {
  ok: boolean
  text: string
  cues: { line: string; delivery: string; pauseMs?: number }[]
  overall?: string
  model: string
  sampleUrl?: string
  error?: string
}

function cleanStyleText(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .replace(/^你(?=用|以|把|说)/, '')
    .replace(/^(这段|该)(音频|录音|样本)[^，。；]*[，。；]\s*/, '')
    .trim()
    .slice(0, 100)
}

function extractJson(raw: string): Record<string, unknown> | null {
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(raw.slice(start, end + 1)) as Record<string, unknown>
  } catch {
    return null
  }
}

export class AudioStyleService {
  constructor(
    private readonly storage: StorageService,
    private readonly uploads: TempUploadService
  ) {}

  private bailianKey(): string {
    const config = this.storage.getConfig().audioStyle
    const connections = this.storage.ttsConnectionListSafe().filter((c) => c.providerId === 'bailian')
    const picked = config.connectionId ? connections.filter((c) => c.id === config.connectionId) : connections
    for (const c of picked) {
      const key = String(this.storage.ttsConnectionGet(c.id)?.params.apiKey ?? '').trim()
      if (key) return key
    }
    // 兜底复用「通义千问」语言模型接入的 DashScope API Key（非 Coding Plan 专用端点时通用）
    for (const llm of this.storage.connectionList()) {
      if (llm.providerId !== 'qwen') continue
      const base = String(llm.params.baseUrl ?? '').trim()
      if (base.includes('coding')) continue
      const key = String(llm.params.apiKey ?? '').trim()
      if (key) return key
    }
    return ''
  }

  private googleGeminiAuth(): { apiKey: string; baseUrl: string; model: string } | null {
    for (const llm of this.storage.connectionList()) {
      if (llm.providerId !== 'google') continue
      const apiKey = String(llm.params.apiKey ?? '').trim()
      if (!apiKey) continue
      const rawBase = String(llm.params.baseUrl ?? '').trim().replace(/\/openai\/?$/, '').replace(/\/+$/, '')
      const baseUrl = rawBase || 'https://generativelanguage.googleapis.com/v1beta'
      const model = llm.models.find((m) => /gemini/i.test(m)) || 'gemini-2.5-flash'
      return { apiKey, baseUrl, model }
    }
    return null
  }

  private async resolveSampleUrl(input: { samplePath?: string; sampleUrl?: string }): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
    const direct = input.sampleUrl?.trim() ?? ''
    if (direct) return { ok: true, url: direct }
    const local = input.samplePath?.trim() ?? ''
    if (!local) return { ok: false, error: '需要提供本地音频路径 samplePath 或公网音频链接 sampleUrl' }
    const up = await this.uploads.upload(local)
    return up.ok && up.url ? { ok: true, url: up.url } : { ok: false, error: up.error ?? '上传临时公网音频链接失败' }
  }

  private async callGeminiAudio(
    auth: { apiKey: string; baseUrl: string; model: string },
    input: { samplePath?: string; sampleUrl?: string },
    prompt: string
  ): Promise<{ ok: true; text: string; model: string; sampleUrl?: string } | { ok: false; error: string; model: string }> {
    let cleanupPath = ''
    try {
      let audioBytes: Buffer
      const localPath = input.samplePath?.trim() ?? ''
      if (localPath) {
        const prepared = await ensureCloneSample(localPath, tmpdir())
        if (!prepared.ok || !prepared.path) {
          return { ok: false, model: auth.model, error: prepared.error ?? '音频预处理失败' }
        }
        if (prepared.converted) cleanupPath = prepared.path
        audioBytes = await readFile(prepared.path)
      } else if (input.sampleUrl?.trim()) {
        const dl = await fetch(input.sampleUrl.trim(), { signal: AbortSignal.timeout(30_000) })
        if (!dl.ok) return { ok: false, model: auth.model, error: `下载参考音频失败 ${dl.status}` }
        audioBytes = Buffer.from(await dl.arrayBuffer())
      } else {
        return { ok: false, model: auth.model, error: '未提供本地音频文件或音频链接' }
      }

      const url = `${auth.baseUrl}/models/${encodeURIComponent(auth.model)}:generateContent?key=${encodeURIComponent(auth.apiKey)}`
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              role: 'user',
              parts: [
                { inlineData: { mimeType: 'audio/mp3', data: audioBytes.toString('base64') } },
                { text: prompt }
              ]
            }
          ],
          generationConfig: { temperature: 0.2 }
        }),
        signal: AbortSignal.timeout(90_000)
      })
      const raw = await res.text()
      if (!res.ok) return { ok: false, model: auth.model, error: `Gemini 音频解析失败 ${res.status}: ${raw.slice(0, 180)}` }
      const data = JSON.parse(raw) as { candidates?: { content?: { parts?: { text?: string }[] } }[] }
      const text = (data.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join('').trim()
      return { ok: true, text, model: auth.model, sampleUrl: input.sampleUrl }
    } catch (error) {
      return { ok: false, model: auth.model, error: friendlyError(error) }
    } finally {
      if (cleanupPath) await rm(cleanupPath, { force: true }).catch(() => undefined)
    }
  }

  private async callOmni(
    input: { samplePath?: string; sampleUrl?: string; model?: string },
    prompt: string
  ): Promise<{ ok: true; text: string; model: string; sampleUrl?: string } | { ok: false; error: string; model: string; sampleUrl?: string }> {
    const model = input.model?.trim() || this.storage.getConfig().audioStyle.model || DEFAULT_MODEL
    const apiKey = this.bailianKey()
    if (!apiKey) {
      const gemini = this.googleGeminiAuth()
      if (gemini) return this.callGeminiAudio(gemini, input, prompt)
      return { ok: false, model, error: '需要先配置「阿里云百炼 / 通义千问」或「Google Gemini」API Key，才能解析参考音频风格' }
    }
    const urlRes = await this.resolveSampleUrl(input)
    if (!urlRes.ok) return { ok: false, model, error: urlRes.error }
    try {
      const res = await fetch(MULTIMODAL_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({
          model,
          input: { messages: [{ role: 'user', content: [{ audio: urlRes.url }, { text: prompt }] }] },
          parameters: { temperature: 0.2 }
        }),
        signal: AbortSignal.timeout(90_000)
      })
      const raw = await res.text()
      if (!res.ok) return { ok: false, model, sampleUrl: urlRes.url, error: `百炼音频理解失败 ${res.status}: ${raw.slice(0, 180)}` }
      const data = JSON.parse(raw) as { output?: { choices?: { message?: { content?: { text?: string }[] | string } }[] } }
      const content = data.output?.choices?.[0]?.message?.content
      const text = typeof content === 'string' ? content : Array.isArray(content) ? content.map((p) => p?.text ?? '').join('') : ''
      return { ok: true, text: text.trim(), model, sampleUrl: urlRes.url }
    } catch (error) {
      return { ok: false, model, sampleUrl: urlRes.url, error: friendlyError(error) }
    }
  }

  async analyze(input: { samplePath?: string; sampleUrl?: string; focus?: string; model?: string }): Promise<StyleAnalysisResult> {
    const focus = input.focus?.trim() ? `\n补充关注点：${input.focus.trim()}` : ''
    const res = await this.callOmni(input, STYLE_DNA_PROMPT + focus)
    if (!res.ok) return { ok: false, style: '', model: res.model, sampleUrl: res.sampleUrl, error: res.error }

    const parsed = extractJson(res.text)
    const style = cleanStyleText(typeof parsed?.instruction === 'string' ? parsed.instruction : res.text)
    if (!style) return { ok: false, style: '', model: res.model, sampleUrl: res.sampleUrl, error: '音频理解未返回有效描述（样本可能是纯音乐或静音）' }

    const transcript = typeof parsed?.transcript === 'string' ? parsed.transcript.trim() : ''
    const personality = typeof parsed?.personality === 'string' ? parsed.personality.trim() : undefined
    const catchphrases = typeof parsed?.catchphrases === 'string' ? parsed.catchphrases.trim() : undefined
    let rate = typeof parsed?.rate === 'number' && Number.isFinite(parsed.rate) ? Math.min(1.3, Math.max(0.85, parsed.rate)) : undefined
    const pitch = typeof parsed?.pitch === 'number' && Number.isFinite(parsed.pitch) ? Math.min(1.1, Math.max(0.9, parsed.pitch)) : undefined

    let metrics: StyleAnalysisResult['metrics']
    if (input.samplePath?.trim()) {
      const qc = await inspectCloneSample(input.samplePath.trim()).catch(() => null)
      if (qc?.ok && qc.durationSec > 0) {
        const charCount = (transcript.match(/[\u4e00-\u9fff]/g) ?? []).length
        const speechSeconds = Math.max(0.5, qc.voicedSec)
        const charsPerSec = charCount > 0 ? Number((charCount / speechSeconds).toFixed(2)) : 0
        metrics = {
          duration: qc.durationSec,
          speechSeconds,
          silenceRatio: Number(Math.max(0, 1 - qc.voicedSec / qc.durationSec).toFixed(2)),
          charCount,
          charsPerSec,
          meanVolumeDb: qc.meanVolumeDb ?? undefined
        }
        if (charsPerSec > 0) {
          const factor = charsPerSec / 4.5
          rate = Math.abs(factor - 1) < 0.05 ? undefined : Math.min(1.3, Math.max(0.85, Number(factor.toFixed(2))))
        }
      }
    }
    return { ok: true, style, rate, pitch, personality, catchphrases, metrics, model: res.model, sampleUrl: res.sampleUrl, transcript: transcript || undefined }
  }

  async transcribe(input: { samplePath?: string; sampleUrl?: string; model?: string }): Promise<TranscriptResult> {
    const res = await this.callOmni(input, TRANSCRIBE_PROMPT)
    if (!res.ok) return { ok: false, text: '', cues: [], model: res.model, sampleUrl: res.sampleUrl, error: res.error }
    const parsed = extractJson(res.text)
    const text = (typeof parsed?.text === 'string' ? parsed.text : res.text).trim()
    const overall = typeof parsed?.overall === 'string' ? parsed.overall.trim() : undefined
    const cues = Array.isArray(parsed?.cues)
      ? parsed.cues
          .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
          .map((c) => ({
            line: String(c.line ?? '').trim(),
            delivery: String(c.delivery ?? '').trim(),
            pauseMs: typeof c.pauseMs === 'number' && c.pauseMs > 0 ? c.pauseMs : undefined
          }))
          .filter((c) => c.line)
      : []
    return { ok: true, text, cues, overall, model: res.model, sampleUrl: res.sampleUrl }
  }

  /** 单次 API 提取完整「说话风格 DNA」（指令 + 气质口癖 + 语速气口 + 原声句式范例） */
  async extractStyleDna(input: { samplePath?: string; sampleUrl?: string; focus?: string; model?: string }): Promise<{
    ok: boolean
    style: string
    styleDna: string
    personality?: string
    catchphrases?: string
    rate?: number
    pitch?: number
    sampleUrl?: string
    model: string
    error?: string
  }> {
    const base = await this.analyze(input)
    if (!base.ok) return { ok: false, style: '', styleDna: '', model: base.model, sampleUrl: base.sampleUrl, error: base.error }

    const dnaLines: string[] = []
    if (base.style) dnaLines.push(`说话基调：${base.style}`)
    if (base.personality) dnaLines.push(`表达气质：${base.personality}`)
    if (base.catchphrases) dnaLines.push(`常用口癖与连接词（自然穿插、别每句硬塞）：${base.catchphrases}`)
    if (base.metrics) {
      const speedDesc = base.metrics.charsPerSec > 0 ? `约 ${base.metrics.charsPerSec} 字/秒` : '正常语速'
      dnaLines.push(`语速与气口节奏：${speedDesc}，自然停顿占比约 ${Math.round(base.metrics.silenceRatio * 100)}%`)
    }
    if (base.transcript && base.transcript !== '（听不清）') {
      const sample = base.transcript.replace(/\s+/g, ' ').trim().slice(0, 160)
      if (sample.length >= 12) {
        dnaLines.push(`原声真实断句与节奏范例（模仿句长、短气口停顿与互动反问骨相，不要照抄原视频商品名）：「${sample}」`)
      }
    }
    return {
      ok: true,
      style: base.style,
      styleDna: dnaLines.join('\n'),
      personality: base.personality,
      catchphrases: base.catchphrases,
      rate: base.rate,
      pitch: base.pitch,
      sampleUrl: base.sampleUrl,
      model: base.model
    }
  }
}

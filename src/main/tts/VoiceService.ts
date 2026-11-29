import { copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { ensureCloneSample, CLONE_SAMPLE_DURATION, probeSampleDuration } from '../audio/sampleAudio'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname, extname, join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { app } from 'electron'
import type { StorageService } from '../db/StorageService'
import { clampInstruction, type TtsService } from './TtsService'
import { elevenLabsBaseUrl, fishBaseUrl, minimaxBaseUrl } from './ttsAdapters'
import type { TempUploadService } from './TempUpload'
import {
  getTtsProvider,
  isTtsConnectionReady,
  ttsModelSpec
} from '../providers/registry'
import {
  TTS_PROVIDER_SHORT,
  type TtsConnection,
  type TtsProvider,
  type VoiceCloneInput,
  type VoiceRecord,
  type VoiceUsage
} from '../../shared/types'

/**
 * 音色库 / 声音克隆（M8）。
 *
 * 火山引擎「声音复刻」V3：POST /api/v3/tts/voice_clone（X-Api-Key 鉴权）→ 轮询
 * /api/v3/tts/get_voice（status 2 Success / 4 Active 可合成）。用后付费 custom_speaker_id
 * 模式自助注册（预付费音色槽需控制台下单，不在本流程内）。
 * ⚠ 后付费音色「首次合成即转正收费」，详情见官方《声音复刻下单及使用指南》。
 *
 * 阿里云百炼「声音复刻」voice-enrollment：POST {workspaceId}.maas…/audio/tts/customization，
 * target_model 绑定模型（ cosyvoice-v2/v3/v3.5、qwen-audio-3.x；官方不含 cosyvoice-v1 ），
 * 音频必须公网可访问 URL（sampleUrl），创建即完成（无异步训练）。
 *
 * 合规：克隆必须由调用方确认「已获得录音人授权」（docs/02-TTS选型调研 §合规），授权时间入库留痕。
 */

const VOLCANO_V3_CLONE_URL = 'https://openspeech.bytedance.com/api/v3/tts/voice_clone'
const VOLCANO_V3_GET_VOICE_URL = 'https://openspeech.bytedance.com/api/v3/tts/get_voice'
const VOLCANO_3_CLONE_URL = 'https://voice.cn-beijing.volces.com/api/v3/tts/voice_clone'
const VOLCANO_3_GET_VOICE_URL = 'https://voice.cn-beijing.volces.com/api/v3/tts/get_voice'
const MAAS_CLONE_PATH = '/services/audio/tts/customization'
const MAAS_BASE = '.cn-beijing.maas.aliyuncs.com/api/v1'

const POLL_INTERVAL_MS = 5000
/** 最多轮询 5 分钟（官方称秒级完成，留足异步余量） */
const POLL_MAX_TRIES = 60
const REQUEST_TIMEOUT_MS = 60000

export class VoiceService {
  private timers = new Map<string, NodeJS.Timeout>()

  constructor(
    private readonly storage: StorageService,
    private readonly tts: TtsService,
    private readonly onChanged: (voices: VoiceRecord[]) => void,
    /** 试听由主进程直接出声（aux 槽：不打断正在播报的话术） */
    private readonly play: (itemId: string, filePath: string) => Promise<{ ok: boolean; error?: string }>,
    private readonly tempUpload?: TempUploadService
  ) {}

  /** 音色样本跟着音色库走（应用级，不随项目）：<userData>/voices/ */
  private voicesDir(): string {
    const dir = join(app.getPath('userData'), 'voices')
    mkdirSync(dir, { recursive: true })
    return dir
  }

  /** 录制/转码的临时区：<userData>/tmp/，启动时清空 */
  private stagingDir(): string {
    const dir = join(app.getPath('userData'), 'tmp')
    mkdirSync(dir, { recursive: true })
    return dir
  }

  list(): VoiceRecord[] {
    return this.storage.listVoices()
  }

  /**
   * 录制/上传的样本落盘（渲染进程传来的音频字节流）。
   * 先放临时区：提交克隆后由 archiveSample 归档进 voices/，放弃/关窗的暂存由启动清扫删掉。
   */
  async saveSample(bytes: Uint8Array, ext = 'webm'): Promise<string> {
    const staging = join(this.stagingDir(), `sample-${Date.now()}-${randomUUID().slice(0, 6)}.${ext}`)
    await mkdir(dirname(staging), { recursive: true })
    await writeFile(staging, Buffer.from(bytes))
    return staging
  }

  /** 提交克隆。authorized 必须为 true（合规底线）；克隆到哪条接入 + 哪个模型由调用方指定。 */
  async clone(input: VoiceCloneInput): Promise<{ ok: true; voice: VoiceRecord } | { ok: false; error: string }> {
    const name = input.name.trim()
    if (!name) return { ok: false, error: '请填写音色名称' }
    if (!input.authorized) return { ok: false, error: '请先勾选「已获得录音人授权」' }

    const connection = this.storage.ttsConnectionGet(input.connectionId)
    if (!connection) return { ok: false, error: '接入不存在（可能已被删除）：刷新设置页重选' }
    const provider = connection.providerId
    const def = getTtsProvider(provider)
    const spec = ttsModelSpec(provider, input.model)
    if (!def || !spec) {
      return { ok: false, error: `模型 ${input.model} 不在${def?.label ?? provider}目录里` }
    }
    if (!spec.cloneTarget) {
      return { ok: false, error: `模型 ${spec.label} 不支持声音复刻：换支持复刻的模型` }
    }
    if (!isTtsConnectionReady(connection, def)) {
      return {
        ok: false,
        error: `接入「${connection.name}」还没配齐：到设置 → 语音合成补齐凭据（克隆要用它的凭据）`
      }
    }

    if (provider === 'volcano') {
      return this.cloneVolcano(name, input, connection)
    }
    if (provider === 'minimax') {
      return this.cloneMiniMax(name, input, connection)
    }
    if (provider === 'fish') {
      return this.cloneFish(name, input, connection)
    }
    if (provider === 'elevenlabs') {
      return this.cloneElevenLabs(name, input, connection)
    }
    return this.cloneBailian(name, input, connection)
  }

  // ---------- 火山 V3 声音复刻 ----------

  private async cloneVolcano(
    name: string,
    input: VoiceCloneInput,
    connection: TtsConnection
  ): Promise<{ ok: true; voice: VoiceRecord } | { ok: false; error: string }> {
    if (!input.samplePath || !existsSync(input.samplePath)) {
      return { ok: false, error: '样本文件不存在，请重新上传或录制' }
    }
    // 录出来的 webm 之类火山/百炼都不收：这里统一转成 mp3 再提交（用户不用管格式）；转码产物落暂存区
    const prepared = await ensureCloneSample(input.samplePath, this.stagingDir())
    if (!prepared.ok || !prepared.path) {
      return { ok: false, error: prepared.error ?? '样本处理失败：换个 wav / mp3 / m4a 试试' }
    }
    // 提交前的前置校验：时长不合规（火山 3.0 为 10–60s，2.0 为 14–30s）必然白跑一次训练，先拦下来
    const durationError = await this.checkSampleDuration(prepared.path, 'volcano', input.model)
    if (durationError) return { ok: false, error: durationError }
    const samplePath = await this.archiveSample(prepared.path)
    if (!samplePath) return { ok: false, error: '样本归档失败：检查文件是否可读写' }

    const now = Date.now()
    const voice: VoiceRecord = {
      id: randomUUID(),
      name,
      provider: 'volcano',
      voiceType: '',
      model: input.model,
      connectionId: connection.id,
      instruction: clampInstruction(input.instruction),
      samplePath,
      status: 'training',
      error: '',
      authorized: true,
      authorizedAt: now,
      createdAt: now,
      updatedAt: now
    }
    this.storage.saveVoice(voice)
    this.emitChanged()

    const apiKey = String(connection.params.apiKey ?? '')
    try {
      await this.submitVolcanoClone(voice, apiKey)
    } catch (error) {
      this.fail(voice.id, error instanceof Error ? error.message : String(error))
      return { ok: false, error: '克隆任务提交失败，详见音色卡片' }
    }

    this.startPolling(voice.id, apiKey)
    return { ok: true, voice: this.list().find((item) => item.id === voice.id) ?? voice }
  }

  /**
   * 提交 V3 复刻：后付费 custom_speaker_id 模式（自助注册，无需控制台下单）。
   * 自定义音色代号规则：长度 [8,256]、字母开头、仅数字字母 -_、首尾不可 -_。
   */
  private async submitVolcanoClone(voice: VoiceRecord, apiKey: string): Promise<void> {
    const audio = await readFile(voice.samplePath)
    const format = extname(voice.samplePath).replace('.', '').toLowerCase()
    const customSpeakerId = `anchor${randomUUID().replace(/-/g, '')}`
    const cloneUrl = voice.model === 'seed-icl-3.0' ? VOLCANO_3_CLONE_URL : VOLCANO_V3_CLONE_URL
    const res = await fetch(cloneUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Api-Key': apiKey,
        'X-Api-Request-Id': randomUUID()
      },
      body: JSON.stringify({
        speaker_id: 'custom_speaker_id',
        custom_speaker_id: customSpeakerId,
        audio: { data: audio.toString('base64'), format },
        language: 0,
        extra_params: {}
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    })
    const data = (await res.json().catch(() => ({}))) as {
      code?: number
      message?: string
      status?: number
    }
    if (!res.ok) {
      // 鉴权类失败要留原始现场：HTTP 状态 + 服务端 code/message + X-Tt-Logid 进日志，
      // logid 是火山工单定位问题的唯一凭据
      const logid = res.headers.get('x-tt-logid') ?? ''
      console.warn(`[音色] 火山复刻提交失败：HTTP ${res.status}，logid=${logid || '（无）'}，响应：${JSON.stringify(data).slice(0, 300)}`)
      throw new Error(volcanoCloneError(data.code, data.message, res.status, logid))
    }
    // 提交即可能 Success（秒级）；没完成的交给轮询
    const state = parseVolcanoCloneState(data.status)
    const next: VoiceRecord = { ...voice, voiceType: customSpeakerId, updatedAt: Date.now() }
    if (state === 'ready') next.status = 'ready'
    if (state === 'failed') {
      this.storage.saveVoice(next)
      throw new Error('平台侧复刻失败：检查样本质量（清晰人声、无伴奏），或到火山控制台查看原因')
    }
    this.storage.saveVoice(next)
    this.emitChanged()
  }

  /** 轮询训练状态，直到 ready / failed / 超时 */
  private startPolling(id: string, apiKey: string): void {
    let tries = 0
    const timer = setInterval(() => {
      tries += 1
      void this.pollOnce(id, apiKey).then((done) => {
        if (done || tries >= POLL_MAX_TRIES) {
          clearInterval(timer)
          this.timers.delete(id)
          if (!done) this.fail(id, '训练超时未完成，请到火山控制台查看复刻任务状态')
        }
      })
    }, POLL_INTERVAL_MS)
    this.timers.set(id, timer)
  }

  /** 返回 true 表示已到终态（ready/failed） */
  private async pollOnce(id: string, apiKey: string): Promise<boolean> {
    const voice = this.storage.listVoices().find((v) => v.id === id)
    if (!voice || voice.status !== 'training') return true
    try {
      const getVoiceUrl = voice.model === 'seed-icl-3.0' ? VOLCANO_3_GET_VOICE_URL : VOLCANO_V3_GET_VOICE_URL
      const res = await fetch(getVoiceUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Api-Key': apiKey,
          'X-Api-Request-Id': randomUUID()
        },
        body: JSON.stringify({
          speaker_id: 'custom_speaker_id',
          custom_speaker_id: voice.voiceType
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      })
      const data = (await res.json().catch(() => ({}))) as { status?: number }
      const state = parseVolcanoCloneState(data.status)
      if (state === 'ready') {
        this.storage.saveVoice({ ...voice, status: 'ready', updatedAt: Date.now() })
        this.emitChanged()
        return true
      }
      if (state === 'failed') {
        this.fail(id, '平台侧训练失败，请检查样本质量或到火山控制台查看原因')
        return true
      }
      return false
    } catch {
      // 单次查询失败不判死，等下一轮
      return false
    }
  }

  // ---------- 百炼 voice-enrollment 复刻 ----------

  /**
   * 百炼复刻是同步接口（创建即完成，音色长期有效），不需要轮询。
   * 音频必须公网可访问 URL——本地文件给中文报错引导（UI 下个代理做，参数已留好）。
   */
  private async cloneBailian(
    name: string,
    input: VoiceCloneInput,
    connection: TtsConnection
  ): Promise<{ ok: true; voice: VoiceRecord } | { ok: false; error: string }> {
    const workspaceId = String(connection.params.workspaceId ?? '')
    if (!workspaceId) {
      return {
        ok: false,
        error: '百炼复刻需要「业务空间 ID」：到设置 → 语音合成给这条接入填上'
      }
    }
    let sampleUrl = input.sampleUrl?.trim() ?? ''
    if (!sampleUrl && input.samplePath && existsSync(input.samplePath) && this.tempUpload) {
      const up = await this.tempUpload.upload(input.samplePath)
      if (!up.ok || !up.url) {
        return { ok: false, error: up.error ?? '自动生成百炼临时公网音频链接失败，请手动生成直链后重试' }
      }
      sampleUrl = up.url
    }
    if (!sampleUrl) {
      return {
        ok: false,
        error: '百炼复刻需要公网可访问的音频地址或本地样本文件：请先选择样本或生成直链'
      }
    }
    // 本地样本可选归档（留痕用，API 只认 URL）；有本地样本就先做时长前置校验（百炼 10–60s）
    let samplePath = ''
    if (input.samplePath && existsSync(input.samplePath)) {
      const prepared = await ensureCloneSample(input.samplePath, this.stagingDir())
      if (!prepared.ok || !prepared.path) {
        return { ok: false, error: prepared.error ?? '样本处理失败：换个 wav / mp3 / m4a 试试' }
      }
      const durationError = await this.checkSampleDuration(prepared.path, 'bailian')
      if (durationError) return { ok: false, error: durationError }
      samplePath = (await this.archiveSample(prepared.path)) ?? ''
    }

    const now = Date.now()
    const voice: VoiceRecord = {
      id: randomUUID(),
      name,
      provider: 'bailian',
      voiceType: '',
      model: input.model,
      connectionId: connection.id,
      instruction: clampInstruction(input.instruction),
      samplePath,
      status: 'training',
      error: '',
      authorized: true,
      authorizedAt: now,
      createdAt: now,
      updatedAt: now
    }
    this.storage.saveVoice(voice)
    this.emitChanged()

    try {
      const voiceId = await this.submitBailianClone(input.model, sampleUrl, name, connection)
      this.storage.saveVoice({
        ...voice,
        voiceType: voiceId,
        status: 'ready',
        updatedAt: Date.now()
      })
      this.emitChanged()
      return { ok: true, voice: this.list().find((item) => item.id === voice.id) ?? voice }
    } catch (error) {
      this.fail(voice.id, error instanceof Error ? error.message : String(error))
      return { ok: false, error: '复刻失败，详见音色卡片' }
    }
  }

  private async submitBailianClone(
    targetModel: string,
    sampleUrl: string,
    name: string,
    connection: TtsConnection
  ): Promise<string> {
    const workspaceId = String(connection.params.workspaceId ?? '')
    const region = String(connection.params.region ?? '').trim() || 'cn-beijing'
    const apiKey = String(connection.params.apiKey ?? '')
    const res = await fetch(`https://${workspaceId}.${region}.maas.aliyuncs.com/api/v1${MAAS_CLONE_PATH}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model: 'voice-enrollment',
        input: {
          action: 'create_voice',
          target_model: targetModel,
          prefix: bailianVoicePrefix(name),
          url: sampleUrl
        }
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    })
    const data = (await res.json().catch(() => ({}))) as {
      output?: { voice_id?: string }
      code?: string
      message?: string
    }
    if (!res.ok) {
      throw new Error(`百炼复刻接口返回 ${res.status}${data.message ? `：${data.message}` : ''}`)
    }
    const voiceId = data.output?.voice_id
    if (!voiceId) {
      throw new Error(`百炼复刻未返回 voice_id${data.message ? `：${data.message}` : ''}`)
    }
    return voiceId
  }

  // ---------- MiniMax 声音复刻（本地直传 /v1/files/upload + /v1/voice_clone，秒级同步完成） ----------

  private async prepareLocalSample(
    rawSamplePath: string | undefined,
    provider: TtsProvider
  ): Promise<{ ok: true; samplePath: string } | { ok: false; error: string }> {
    if (!rawSamplePath || !existsSync(rawSamplePath)) {
      return { ok: false, error: '样本文件不存在，请重新选择或录制音频' }
    }
    const prepared = await ensureCloneSample(rawSamplePath, this.stagingDir())
    if (!prepared.ok || !prepared.path) {
      return { ok: false, error: prepared.error ?? '样本处理失败：换个 wav / mp3 / m4a 试试' }
    }
    const durationError = await this.checkSampleDuration(prepared.path, provider)
    if (durationError) return { ok: false, error: durationError }
    const samplePath = await this.archiveSample(prepared.path)
    if (!samplePath) return { ok: false, error: '样本归档失败：检查文件是否可读写' }
    return { ok: true, samplePath }
  }

  private async cloneMiniMax(
    name: string,
    input: VoiceCloneInput,
    connection: TtsConnection
  ): Promise<{ ok: true; voice: VoiceRecord } | { ok: false; error: string }> {
    const apiKey = String(connection.params.apiKey ?? '').trim()
    if (!apiKey) return { ok: false, error: 'MiniMax 接入缺 API Key：到设置 → 语音合成填写' }
    const prep = await this.prepareLocalSample(input.samplePath, 'minimax')
    if (!prep.ok) return prep

    const now = Date.now()
    const voiceId = `yc_${now.toString(36)}_${randomUUID().replace(/-/g, '').slice(0, 8)}`
    const voice: VoiceRecord = {
      id: randomUUID(),
      name,
      provider: 'minimax',
      voiceType: '',
      model: input.model,
      connectionId: connection.id,
      instruction: '',
      samplePath: prep.samplePath,
      status: 'training',
      error: '',
      authorized: true,
      authorizedAt: now,
      createdAt: now,
      updatedAt: now
    }
    this.storage.saveVoice(voice)
    this.emitChanged()

    try {
      const base = minimaxBaseUrl(connection.params)
      const bytes = await readFile(prep.samplePath)
      const form = new FormData()
      form.append('purpose', 'voice_clone')
      form.append('file', new Blob([bytes], { type: 'audio/mpeg' }), 'sample.mp3')

      const upRes = await fetch(`${base}/v1/files/upload`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}` },
        body: form,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      })
      const upData = (await upRes.json().catch(() => ({}))) as {
        file?: { file_id?: number | string }
        base_resp?: { status_code?: number; status_msg?: string }
      }
      if (!upRes.ok || (upData.base_resp?.status_code && upData.base_resp.status_code !== 0)) {
        throw new Error(
          `MiniMax 样本上传失败（${upData.base_resp?.status_code ?? upRes.status}）：${upData.base_resp?.status_msg ?? ''}`
        )
      }
      const fileId = upData.file?.file_id
      if (fileId === undefined || fileId === null || fileId === '') {
        throw new Error('MiniMax 样本上传未返回 file_id')
      }

      const cloneRes = await fetch(`${base}/v1/voice_clone`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          file_id: fileId,
          voice_id: voiceId,
          model: input.model || 'speech-2.8-hd',
          need_noise_reduction: false,
          need_volume_normalization: true
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      })
      const cloneData = (await cloneRes.json().catch(() => ({}))) as {
        base_resp?: { status_code?: number; status_msg?: string }
      }
      if (!cloneRes.ok || (cloneData.base_resp?.status_code && cloneData.base_resp.status_code !== 0)) {
        throw new Error(
          `MiniMax 声音复刻失败（${cloneData.base_resp?.status_code ?? cloneRes.status}）：${cloneData.base_resp?.status_msg ?? ''}`
        )
      }

      const readyVoice: VoiceRecord = { ...voice, voiceType: voiceId, status: 'ready', updatedAt: Date.now() }
      this.storage.saveVoice(readyVoice)
      this.emitChanged()
      return { ok: true, voice: readyVoice }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      this.fail(voice.id, msg)
      return { ok: false, error: msg }
    }
  }

  // ---------- Fish Audio 即时声音克隆（POST /model，multipart fast 模式，秒级就绪） ----------

  private async cloneFish(
    name: string,
    input: VoiceCloneInput,
    connection: TtsConnection
  ): Promise<{ ok: true; voice: VoiceRecord } | { ok: false; error: string }> {
    const apiKey = String(connection.params.apiKey ?? '').trim()
    if (!apiKey) return { ok: false, error: 'Fish Audio 接入缺 API Key：到设置 → 语音合成填写' }
    const prep = await this.prepareLocalSample(input.samplePath, 'fish')
    if (!prep.ok) return prep

    const now = Date.now()
    const voice: VoiceRecord = {
      id: randomUUID(),
      name,
      provider: 'fish',
      voiceType: '',
      model: input.model,
      connectionId: connection.id,
      instruction: '',
      samplePath: prep.samplePath,
      status: 'training',
      error: '',
      authorized: true,
      authorizedAt: now,
      createdAt: now,
      updatedAt: now
    }
    this.storage.saveVoice(voice)
    this.emitChanged()

    try {
      const base = fishBaseUrl(connection.params)
      const bytes = await readFile(prep.samplePath)
      const form = new FormData()
      form.append('type', 'tts')
      form.append('title', name)
      form.append('train_mode', 'fast')
      form.append('visibility', 'private')
      // 默认关闭强降噪滤镜（干净样本强开 UVR 增强会磨掉高频空气感产生电音味）
      form.append('enhance_audio_quality', 'false')
      form.append('voices', new Blob([bytes], { type: 'audio/mpeg' }), 'sample.mp3')

      const res = await fetch(`${base}/model`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}` },
        body: form,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      })
      if (!res.ok) {
        const errText = await res.text().catch(() => '')
        throw new Error(`Fish Audio 声音克隆失败 ${res.status}: ${errText.slice(0, 180)}`)
      }
      const data = (await res.json()) as { _id?: string; id?: string }
      const voiceId = String(data._id ?? data.id ?? '').trim()
      if (!voiceId) throw new Error('Fish Audio 声音克隆未返回模型 ID')

      const readyVoice: VoiceRecord = { ...voice, voiceType: voiceId, status: 'ready', updatedAt: Date.now() }
      this.storage.saveVoice(readyVoice)
      this.emitChanged()
      return { ok: true, voice: readyVoice }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      this.fail(voice.id, msg)
      return { ok: false, error: msg }
    }
  }

  // ---------- ElevenLabs Instant Voice Cloning（POST /v1/voices/add，秒级就绪） ----------

  private async cloneElevenLabs(
    name: string,
    input: VoiceCloneInput,
    connection: TtsConnection
  ): Promise<{ ok: true; voice: VoiceRecord } | { ok: false; error: string }> {
    const apiKey = String(connection.params.apiKey ?? '').trim()
    if (!apiKey) return { ok: false, error: 'ElevenLabs 接入缺 API Key：到设置 → 语音合成填写' }
    const prep = await this.prepareLocalSample(input.samplePath, 'elevenlabs')
    if (!prep.ok) return prep

    const now = Date.now()
    const voice: VoiceRecord = {
      id: randomUUID(),
      name,
      provider: 'elevenlabs',
      voiceType: '',
      model: input.model,
      connectionId: connection.id,
      instruction: '',
      samplePath: prep.samplePath,
      status: 'training',
      error: '',
      authorized: true,
      authorizedAt: now,
      createdAt: now,
      updatedAt: now
    }
    this.storage.saveVoice(voice)
    this.emitChanged()

    try {
      const base = elevenLabsBaseUrl(connection.params)
      const bytes = await readFile(prep.samplePath)
      const form = new FormData()
      form.append('name', name)
      form.append('remove_background_noise', 'false')
      form.append('files', new Blob([bytes], { type: 'audio/mpeg' }), 'sample.mp3')

      const res = await fetch(`${base}/v1/voices/add`, {
        method: 'POST',
        headers: { 'xi-api-key': apiKey },
        body: form,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      })
      if (!res.ok) {
        const errText = await res.text().catch(() => '')
        throw new Error(`ElevenLabs 声音克隆失败 ${res.status}: ${errText.slice(0, 180)}`)
      }
      const data = (await res.json()) as { voice_id?: string }
      const voiceId = String(data.voice_id ?? '').trim()
      if (!voiceId) throw new Error('ElevenLabs 声音克隆未返回 voice_id')

      const readyVoice: VoiceRecord = { ...voice, voiceType: voiceId, status: 'ready', updatedAt: Date.now() }
      this.storage.saveVoice(readyVoice)
      this.emitChanged()
      return { ok: true, voice: readyVoice }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      this.fail(voice.id, msg)
      return { ok: false, error: msg }
    }
  }

  // ---------- 通用 ----------

  /**
   * 样本时长前置校验（提交给平台前）：探不出来（ffmpeg 读不了时长）不拦，交给服务端校验。
   * 时长要求各家不同（sampleAudio.CLONE_SAMPLE_DURATION），超了必失败，先拦下来给中文指引。
   */
  private async checkSampleDuration(
    filePath: string,
    provider: TtsProvider,
    model?: string
  ): Promise<string | null> {
    const seconds = await probeSampleDuration(filePath)
    if (seconds === null) return null
    const rule =
      provider === 'volcano' && model === 'seed-icl-3.0'
        ? { min: 10, max: 60, hint: '10–60 秒清晰人声（wav/mp3/m4a，≤10MB，无背景音乐）' }
        : CLONE_SAMPLE_DURATION[provider]
    const label = TTS_PROVIDER_SHORT[provider] ?? provider
    if (seconds < rule.min) {
      return `样本太短（${seconds.toFixed(1)} 秒）：${label}复刻要求 ${rule.hint}，重新录/选一段再提交`
    }
    if (seconds > rule.max) {
      return `样本太长（${seconds.toFixed(1)} 秒）：${label}复刻要求 ${rule.hint}，截短后再提交`
    }
    return null
  }

  /**
   * 样本归档进 voices/（应用级长期资产）：已在 voices/ 的直接返回；
   * 用户原文件只抄一份（不动原文件），临时区产物直接搬。
   */
  private async archiveSample(source: string): Promise<string> {
    try {
      const dir = this.voicesDir()
      if (dirname(source).toLowerCase() === dir.toLowerCase()) return source
      const ext = extname(source).replace(/^\./, '').toLowerCase() || 'mp3'
      const hash = createHash('sha256').update(await readFile(source)).digest('hex')
      const target = join(dir, `${hash}.${ext}`)
      if (existsSync(target)) {
        await rm(source, { force: true }).catch(() => undefined)
        return target
      }
      await rename(source, target).catch(async () => {
        await copyFile(source, target)
        await rm(source, { force: true }).catch(() => undefined)
      })
      return target
    } catch {
      return ''
    }
  }

  async remove(id: string): Promise<{ ok: boolean; error?: string }> {
    const voice = this.storage.listVoices().find((v) => v.id === id)
    if (!voice) return { ok: false, error: '音色不存在' }
    const timer = this.timers.get(id)
    if (timer) {
      clearInterval(timer)
      this.timers.delete(id)
    }
    void this.deleteRemoteVoiceSlot(voice).catch(() => undefined)
    this.storage.deleteVoice(id)
    if (voice.samplePath) {
      // 没别的音色共用同一份样本才删文件
      const shared = this.storage.listVoices().some((v) => v.id !== id && v.samplePath === voice.samplePath)
      if (!shared) await rm(voice.samplePath, { force: true }).catch(() => undefined)
    }
    this.emitChanged()
    return { ok: true }
  }

  private fail(id: string, error: string): void {
    const voice = this.storage.listVoices().find((v) => v.id === id)
    if (!voice) return
    this.storage.saveVoice({ ...voice, status: 'failed', error, updatedAt: Date.now() })
    this.emitChanged()
  }

  /** 编辑音色（显示名 / 风格指令；平台侧的复刻音色标识不动）。风格指令统一钳到 ≤100 字符 */
  update(id: string, patch: { name?: string; instruction?: string }): { ok: boolean; error?: string } {
    const voice = this.storage.listVoices().find((v) => v.id === id)
    if (!voice) return { ok: false, error: '音色不存在' }
    const next: VoiceRecord = { ...voice, updatedAt: Date.now() }
    if (patch.name !== undefined) {
      const name = patch.name.trim()
      if (!name) return { ok: false, error: '音色名称不能为空' }
      next.name = name
    }
    if (patch.instruction !== undefined) next.instruction = clampInstruction(patch.instruction)
    this.storage.saveVoice(next)
    this.emitChanged()
    return { ok: true }
  }

  /** 谁在用这个音色：本场配置（主播嗓子）+ 话术条目的音色快照 */
  usage(id: string): VoiceUsage {
    const empty: VoiceUsage = { sessions: [], draftUnitCount: 0, draftUnitSamples: [] }
    const voiceType = this.storage.listVoices().find((v) => v.id === id)?.voiceType.trim() ?? ''
    if (!voiceType) return empty

    const programs = this.storage.programList()
    const sessions: VoiceUsage['sessions'] = []
    for (const config of this.storage.sessionConfigAll()) {
      if ((config.voiceId ?? '') !== voiceType && (config.voiceId ?? '') !== id) continue
      sessions.push({
        id: config.id,
        programName: programs.find((program) => program.id === config.programId)?.name ?? config.programId,
        at: config.createdAt
      })
      if (sessions.length >= 5) break
    }

    let draftUnitCount = 0
    const draftUnitSamples: VoiceUsage['draftUnitSamples'] = []
    for (const program of programs) {
      for (const draftUnit of this.storage.draftUnitList(program.id)) {
        if (draftUnit.voiceId !== voiceType) continue
        draftUnitCount += 1
        if (draftUnitSamples.length < 3) {
          draftUnitSamples.push({ id: draftUnit.id, programName: program.name, text: draftUnit.text })
        }
      }
    }
    return { sessions, draftUnitCount, draftUnitSamples }
  }

  /**
   * 试听：合成路由自己解决「这个音色走哪条接入哪个模型」（voices.model + connection_id），
   * 路由抛出的中文原因直接透传给渲染层。
   * 合成完由**主进程**出声（不再把 audioPath 交给渲染层的 `<audio>`），
   * 所以这里等播放结束才返回：渲染层的"正在试听"状态与真实出声对齐。
   */
  async preview(
    id: string
  ): Promise<{ ok: true; audioPath: string } | { ok: false; error: string }> {
    const voice = this.storage.listVoices().find((v) => v.id === id)
    if (!voice) return { ok: false, error: '音色不存在' }
    if (voice.status !== 'ready' || !voice.voiceType) {
      return { ok: false, error: '该音色还没训练完成，暂时没法试听' }
    }
    try {
      const audioPath = await this.tts.synthesize(
        `voice-preview-${voice.id}`,
        `你好，我是${voice.name}，欢迎来到直播间。`,
        voice.voiceType
      )
      const played = await this.play(`voice-preview-${voice.id}`, audioPath)
      if (!played.ok) {
        return { ok: false, error: played.error ?? '音频没能放出来（没有可用输出设备或播放被系统拒绝）' }
      }
      return { ok: true, audioPath }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  private async deleteRemoteVoiceSlot(voice: VoiceRecord): Promise<void> {
    const voiceId = voice.voiceType.trim()
    if (!voiceId) return
    const conn = this.storage.ttsConnectionGet(voice.connectionId)
    if (!conn) return
    const apiKey = String(conn.params.apiKey ?? '').trim()
    if (!apiKey) return

    if (voice.provider === 'minimax') {
      const base = minimaxBaseUrl(conn.params)
      await fetch(`${base}/v1/delete_voice`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ voice_type: 'voice_cloning', voice_id: voiceId }),
        signal: AbortSignal.timeout(10_000)
      })
    } else if (voice.provider === 'fish') {
      const base = fishBaseUrl(conn.params)
      await fetch(`${base}/model/${encodeURIComponent(voiceId)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(10_000)
      })
    } else if (voice.provider === 'elevenlabs') {
      const base = elevenLabsBaseUrl(conn.params)
      await fetch(`${base}/v1/voices/${encodeURIComponent(voiceId)}`, {
        method: 'DELETE',
        headers: { 'xi-api-key': apiKey },
        signal: AbortSignal.timeout(10_000)
      })
    }
  }

  private emitChanged(): void {
    this.onChanged(this.list())
  }
}

/** 训练状态映射：0 NotFound / 1 Training / 2 Success / 3 Failed / 4 Active（2、4 可合成） */
function parseVolcanoCloneState(status: number | undefined): 'training' | 'ready' | 'failed' {
  if (status === 2 || status === 4) return 'ready'
  if (status === 3) return 'failed'
  return 'training'
}

/** V3 复刻常见错误码的中文说法（其余原样透出 code + message） */
function volcanoCloneError(code: number | undefined, message: string | undefined, httpStatus: number, logid = ''): string {
  if (httpStatus === 401 || httpStatus === 403) {
    const logidHint = logid ? `（排查凭据 logid=${logid}，可附在火山工单里）` : ''
    return `火山鉴权失败（HTTP ${httpStatus}）${message ? `：${message}` : ''}。请到火山新版控制台 → 豆包语音 → 开通管理，确认已开通对应版本的「声音复刻模型（3.0 / 2.0）」与「音色服务」并开启后付费${logidHint}`
  }
  const known: Record<number, string> = {
    45001104: '声纹校验未通过：换一段更清晰、无伴奏的人声样本',
    45001109: '样本文本校验未通过（WER 过高）：样本里说话要清晰、与语种一致',
    45001122: '样本里没检测到有效人声：换一段有说话声的音频',
    45001123: '复刻次数已达上限：到火山控制台查看额度'
  }
  if (code !== undefined && known[code]) return known[code]
  return `火山复刻失败${code !== undefined ? `（${code}）` : ''}${message ? `：${message}` : ''}`
}

/** 百炼复刻 prefix：小写字母数字、字母开头、≤10 字符（不合规的名字收敛成 anchor+序号感） */
function bailianVoicePrefix(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .replace(/^[^a-z]+/, '')
    .slice(0, 10)
  return slug || `anchor${Math.floor(Math.random() * 100)}`
}

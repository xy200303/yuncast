import { spawn, type ChildProcess } from 'node:child_process'
import type {
  AcousticProfile,
  AudioBgmAction,
  AudioEndPayload,
  AudioLevelPayload,
  AudioPcmPayload
} from '../../shared/types'
import { getFfmpegPath } from '../live/stream/ffmpeg/bin'
import { decodeToPcm } from '../live/stream/ffmpeg/mixer'
import { RealtimeVoiceDsp, generateNaturalInhalePcm } from './realtimePolish'

/**
 * 主进程音频管线：应用的**唯一音频权威**。
 *
 * 数据流（同一份解码 PCM 同时喂两路，不各自解码一遍）：
 *   合成文件 / PCM 流 → 这里按 50ms 一片、按真实速率节拍推
 *        ├→ 推流：复制成立体声 48k → StreamService → ffmpeg 混音器（没在直推就丢掉）
 *        └→ 本机监听：IPC audio:pcm → 渲染层 WebAudio 排播 → 声卡
 *
 * 口径统一：s16le / 48kHz / 单声道（混音器要的立体声在这一层复制出来）。
 * 音量（BGM、ducking、主音量、紧急静音）只在这里判定一次，渲染层只负责出声：
 *   - 主音量只压本机监听（你耳朵里听到的），不动推流那一路的电平；
 *   - 紧急静音把 AI 两路（本机监听 + 推流）一起哑，麦克风人声不受影响。
 * 推流那一路继续用现成的 ffmpeg 混音器，只是数据来源换成了这里解码出来的 PCM。
 */

const SAMPLE_RATE = 48000
const BYTES_PER_SAMPLE = 2
/** 一片的音频时长：50ms（调度精度与 IPC 频率的折中） */
const CHUNK_MS = 50
const CHUNK_BYTES = (SAMPLE_RATE * CHUNK_MS * BYTES_PER_SAMPLE) / 1000
/** 提前量：给混音器（20ms 时钟）和渲染层留的缓冲，也是本机监听的固有延迟 */
const LEAD_MS = 150
/** 解码队列上限（背压）：超过就让 ffmpeg 先歇着，避免长文件整段堆在内存里 */
const MAX_QUEUE_BYTES = SAMPLE_RATE * BYTES_PER_SAMPLE * 2
/** 每 3 片（150ms）推一次电平 */
const LEVEL_EVERY_FRAMES = 3
const DUCK_DEPTH_DB = 13
const DEFAULT_DUCK_RATIO = 10 ** (-DUCK_DEPTH_DB / 20)
/** BGM 增益闪避平滑：人声开口快速下潜（attack），换气停顿缓慢浮回（release），消除抽吸感 */
const BGM_ATTACK = 0.45
const BGM_RELEASE = 0.12
/** 无 BGM 时叠加的连续室内舒适底噪幅度（s16le）：live_mic 模拟真实直播间物理环境底噪，podcast 更克制 */
const ROOM_TONE_LIVE_MIC_AMP = 45
const ROOM_TONE_PODCAST_AMP = 18
/** 电平显示放大（与旧渲染层口径一致，UI 电平条不跳变） */
const LEVEL_DISPLAY_GAIN = 2.5

/**
 * 播放槽（四轨实时混音）：
 * - main：主话术池播报轨
 * - overlap：双人/多人对谈换人时的前一句尾音交叠轨（-90~-150ms 自然抢话叠音，独立声像柔收尾）
 * - backchannel：搭档听众态极轻附和轨（「嗯对」「确实」等 -9dB 微回应，不打断主讲）
 * - aux：UI 试听/接入测试轨（不打断主播）
 */
const SLOTS = ['main', 'overlap', 'backchannel', 'aux'] as const
export type AudioSlot = (typeof SLOTS)[number]

export interface PlayResult {
  ok: boolean
  error?: string
  /** 被 stopAll 打断（跳过 / 紧急停止 / 暂停） */
  stopped?: boolean
}

export interface PlayRequest {
  /** 第一片真的推出去（解码成功、开始出声）时兑现；失败带具体原因 */
  started: Promise<PlayResult>
  /** 播完（或被打断）时兑现 */
  done: Promise<PlayResult>
  stop(): void
}

export interface PcmStreamHandle extends PlayRequest {
  /** 推入一块 PCM（s16le、单声道；采样率不是 48k 就线性重采样） */
  push(pcm: Buffer, sampleRate: number): void
  /** 生产者正常结束（剩余队列放完才算 done） */
  end(): void
  /** 生产者失败（合成报错等）：整段按失败收尾 */
  fail(error: string): void
}

export interface AudioPipelineSinks {
  /** 推流那一路：48k 立体声 s16le → 混音器（调用方按推流状态决定收不收） */
  feedStream(pcmStereo48k: Buffer): void
  /** 推流侧的 BGM 仍用混音器现成的 setBgm（它自己解码自己循环） */
  setStreamBgm(action: AudioBgmAction, filePath?: string, volume?: number): Promise<void>
  /** main → renderer */
  sendPcm(payload: AudioPcmPayload): void
  sendLevel(payload: AudioLevelPayload): void
  sendEnd(payload: AudioEndPayload): void
}

interface Session {
  itemId: string
  slot: AudioSlot
  /** 文件播放的源路径（章内 seek / 气口断点续播用；流式会话为 null） */
  filePath: string | null
  /** 立体声轻微声像偏移（-0.25~0.25；单人居中 0，多人对谈主讲/搭档微偏左右） */
  pan: number
  /** 槽位独立线性增益（主讲 1.0，轻附和约 0.35） */
  gain: number
  /** 双人换人尾音交叠窗口毫秒（>0 时在解码收尾剩余 ≤ 该时长时自动移交 overlap 槽） */
  tailOverlapMs: number
  /** 平滑淡出剩余采样点数与总采样点数（用于气口让位防咔哒 & 句尾交叠柔收尾） */
  fadeOutTotalSamples: number
  fadeOutDoneSamples: number
  /** 淡出收尾类型：stopped=让位打断，ok=句尾交叠自然结束 */
  fadeOutMode: 'none' | 'stop' | 'complete'
  /** 待播 PCM（mono 48k s16le），按片取用 */
  queue: Buffer[]
  headOffset: number
  queued: number
  /** 已排播字节数的进度基准（seek 时重置为跳转位置对应字节，之后随排播累加） */
  progressBytes: number
  /** 生产者已结束（文件读完 / 流式合成收尾）：队列放完就收尾 */
  ended: boolean
  error: string | null
  stopped: boolean
  decoder: ChildProcess | null
  /** 解码背压（stdout pause/resume），与用户暂停是两码事 */
  paused: boolean
  /** aux 槽用户级暂停（试听条）：泵循环不消费 aux 队列，主槽照常 */
  userPaused: boolean
  emitted: number
  startedSettled: boolean
  resolveStarted: (result: PlayResult) => void
  resolveDone: (result: PlayResult) => void
  started: Promise<PlayResult>
  done: Promise<PlayResult>
}

interface Frame {
  /** 本片 TTS 内容（各语音槽相加后的 mono 48k） */
  tts: Buffer
  /** 本片 TTS 立体声混音（各语音槽按各自 pan 空间定位后的 stereo 48k，供推流声场分离） */
  ttsStereo: Buffer
  /** 本片最终出声内容（TTS + BGM，含主音量与静音） */
  monitor: Buffer
  hasTts: boolean
  finished: Session[]
  fadedToStop: Session[]
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let settle!: (value: T) => void
  const promise = new Promise<T>((resolve) => {
    settle = resolve
  })
  return { promise, resolve: settle }
}

function clamp16(value: number): number {
  return value < -32768 ? -32768 : value > 32767 ? 32767 : Math.round(value)
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** 取 ffmpeg stderr 的第一行非空内容（报错要具体，别只说"解码失败"） */
function firstStderrLine(text: string): string {
  return (
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0) ?? ''
  )
}

/** 单声道 RMS（0-1） */
function rms(buf: Buffer): number {
  const samples = Math.floor(buf.length / BYTES_PER_SAMPLE)
  if (samples === 0) return 0
  let sum = 0
  for (let i = 0; i < samples; i++) {
    const v = buf.readInt16LE(i * BYTES_PER_SAMPLE) / 32768
    sum += v * v
  }
  return Math.sqrt(sum / samples)
}

/** 线性插值重采样到 48k（单声道 s16le） */
function resampleTo48k(pcm: Buffer, fromRate: number): Buffer {
  if (fromRate === SAMPLE_RATE || fromRate <= 0) return pcm
  const inSamples = Math.floor(pcm.length / BYTES_PER_SAMPLE)
  if (inSamples === 0) return pcm
  const ratio = SAMPLE_RATE / fromRate
  const outSamples = Math.max(1, Math.floor(inSamples * ratio))
  const out = Buffer.alloc(outSamples * BYTES_PER_SAMPLE)
  for (let i = 0; i < outSamples; i++) {
    const pos = i / ratio
    const idx = Math.floor(pos)
    const frac = pos - idx
    const a = pcm.readInt16LE(Math.min(idx, inSamples - 1) * BYTES_PER_SAMPLE)
    const b = pcm.readInt16LE(Math.min(idx + 1, inSamples - 1) * BYTES_PER_SAMPLE)
    out.writeInt16LE(clamp16(a + (b - a) * frac), i * BYTES_PER_SAMPLE)
  }
  return out
}

/** 单声道 → 立体声（支持轻微声像偏移 pan ∈ [-0.3, 0.3]，双人对谈立刻听出空间分离） */
function toStereo48k(mono: Buffer, pan = 0): Buffer {
  const p = Math.max(-0.3, Math.min(0.3, pan))
  const leftGain = p > 0 ? 1 - p * 0.65 : 1
  const rightGain = p < 0 ? 1 + p * 0.65 : 1
  const out = Buffer.alloc(mono.length * 2)
  for (let i = 0; i + 1 < mono.length; i += BYTES_PER_SAMPLE) {
    const sample = mono.readInt16LE(i)
    out.writeInt16LE(clamp16(sample * leftGain), i * 2)
    out.writeInt16LE(clamp16(sample * rightGain), i * 2 + 2)
  }
  return out
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)))
}

export class AudioPipeline {
  private slots: Partial<Record<AudioSlot, Session>> = {}
  private pumpRunning = false
  private disposed = false

  private masterVolume = 1
  private muted = false
  private duckingEnabled = true
  private duckRatio = DEFAULT_DUCK_RATIO

  private bgm: Buffer | null = null
  private bgmPos = 0
  private bgmVolume = 0.3
  private bgmGain = 0
  /** 极微弱室内底噪低通滤波状态（直播态全程不断电，消灭段间真空断层与噪门开关感） */
  private liveActive = false
  private acousticProfile: AcousticProfile = 'live_mic'
  private roomToneState = 0
  private roomToneState2 = 0
  private roomToneSeed = 0x13579bdf
  private roomToneBuf = Buffer.alloc(CHUNK_BYTES)

  private seq = 0
  private framesSinceLevel = 0
  private lastTailHandedOffId = ''
  /** 累加器与各槽的临时缓冲（复用，避免每片都分配） */
  private mixScratch = Buffer.alloc(CHUNK_BYTES)
  private stereoScratch = Buffer.alloc(CHUNK_BYTES * 2)
  private slotScratch: Record<AudioSlot, Buffer> = {
    main: Buffer.alloc(CHUNK_BYTES),
    overlap: Buffer.alloc(CHUNK_BYTES),
    backchannel: Buffer.alloc(CHUNK_BYTES),
    aux: Buffer.alloc(CHUNK_BYTES)
  }
  private monitorScratch = Buffer.alloc(CHUNK_BYTES)

  constructor(private readonly sinks: AudioPipelineSinks) {}

  // ---------- 播放入口 ----------

  /**
   * 播一个音频文件（ffmpeg 流式解码）：
   * - offsetSec：气口断点续播（自动附加 28ms 柔化淡入）
   * - pan：轻微立体声像（双人对谈自动左右微分离）
   * - gain：槽位独立增益（如轻附和轨 0.35）
   * - preBreath：长句/换人起音前置 -30.5dBFS 自然微吸气，消除首字 0ms 硬蹦感
   * - tailOverlapMs：双人换人时把句尾最后 110~150ms 移交 overlap 槽实现真交叠接话
   */
  playFile(
    itemId: string,
    filePath: string,
    opts: {
      slot?: AudioSlot
      offsetSec?: number
      pan?: number
      gain?: number
      preBreath?: boolean
      tailOverlapMs?: number
    } = {}
  ): PlayRequest {
    const session = this.createSession(itemId, opts.slot ?? 'main', opts.pan ?? 0, opts.gain ?? 1)
    session.filePath = filePath
    session.tailOverlapMs = Math.max(0, Math.min(220, Math.round(opts.tailOverlapMs ?? 0)))
    const offsetSec = Math.max(0, Number(opts.offsetSec) || 0)
    if (offsetSec > 0) {
      session.progressBytes = Math.floor(offsetSec * SAMPLE_RATE * BYTES_PER_SAMPLE)
    } else if (opts.preBreath && this.acousticProfile !== 'raw') {
      this.enqueue(session, generateNaturalInhalePcm())
    }
    this.spawnDecoder(session, filePath, offsetSec)
    this.startPump()
    return this.requestOf(session)
  }

  /** 动态开关当前主槽的双人句尾微交叠（PlaybackLoop 发现下一条是异角色接话时即时挂载） */
  setMainTailOverlap(overlapMs: number): void {
    const main = this.slots['main']
    if (!main || main.stopped) return
    main.tailOverlapMs = Math.max(0, Math.min(220, Math.round(overlapMs)))
  }

  /** 查询刚结束的主槽条目是否已通过 overlap 槽交叠收尾（若是，下一位说话人 0ms 无缝叠入） */
  consumeTailHandoff(itemId: string): boolean {
    if (this.lastTailHandedOffId === itemId) {
      this.lastTailHandedOffId = ''
      return true
    }
    return false
  }

  /**
   * 气口优雅让位专用：对指定槽做 35ms 余弦微淡出后平滑让位，
   * 渲染层不断游标（把淡出尾音自然播完不咔哒），同时向 PlaybackLoop 返回 stopped=true 触发断点重入队。
   */
  fadeOutSlot(slot: AudioSlot, durationMs = 35): void {
    const session = this.slots[slot]
    if (!session || session.stopped) return
    if (session.emitted === 0 || session.queued === 0) {
      this.settleSession(session, { ok: false, stopped: true }, false)
      return
    }
    const samples = Math.max(240, Math.round(SAMPLE_RATE * (durationMs / 1000)))
    session.fadeOutTotalSamples = samples
    session.fadeOutDoneSamples = 0
    session.fadeOutMode = 'stop'
  }

  /** 查询主槽当前精确播放进度（秒），供 PlaybackLoop 在自然气口处平滑打断与续播 */
  getMainPositionSec(): { itemId: string; filePath: string | null; positionSec: number } | null {
    const main = this.slots['main']
    if (!main || main.stopped) return null
    return {
      itemId: main.itemId,
      filePath: main.filePath,
      positionSec: main.progressBytes / (SAMPLE_RATE * BYTES_PER_SAMPLE)
    }
  }

  /** 标记是否处于直播播报态：开启后在段间停顿也维持连续空间底噪（绝不跌回绝对真空） */
  setLiveActive(active: boolean): void {
    const next = Boolean(active)
    if (this.liveActive === next) return
    this.liveActive = next
    if (next) this.startPump()
  }

  /** 切换收音质感预设（live_mic / podcast / raw），实时影响连续空间底噪风格 */
  setAcousticProfile(profile: AcousticProfile): void {
    this.acousticProfile = profile
  }

  /**
   * 起一路 ffmpeg 解码（流式 stdout → 会话队列）。
   * offsetSec > 0 = 章内 seek：input seeking（-ss 在 -i 前），速度快、精度对听感足够。
   * close 回调带进程身份校验：seek 替换掉旧解码进程后，旧进程的 close 不能误伤新会话状态。
   */
  private spawnDecoder(session: Session, filePath: string, offsetSec = 0): void {
    const args = ['-hide_banner', '-loglevel', 'error']
    if (offsetSec > 0) args.push('-ss', offsetSec.toFixed(3))
    args.push('-i', filePath, '-vn')
    // 断点续播加 28ms 柔和淡入，消灭跨气口切入时的波形咔哒声
    if (offsetSec > 0) args.push('-af', 'afade=t=in:d=0.028')
    args.push('-f', 's16le', '-ar', '48000', '-ac', '1', '-')
    const proc = spawn(getFfmpegPath(), args, { stdio: ['ignore', 'pipe', 'pipe'] })
    session.decoder = proc
    let stderr = ''
    proc.stdout?.on('data', (chunk: Buffer) => this.enqueue(session, chunk))
    proc.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-2000)
    })
    proc.on('error', (error) => {
      if (session.decoder !== proc) return
      this.failSession(session, `音频解码失败：${error.message}`)
    })
    proc.on('close', (code) => {
      if (session.decoder !== proc) return
      session.decoder = null
      if (session.stopped) return
      if (code === 0) this.endSession(session)
      else {
        const reason = firstStderrLine(stderr) || `ffmpeg 退出码 ${code}`
        this.failSession(session, `音频解码失败：${reason}（${filePath}）`)
      }
    })
  }

  /** 停指定槽（aux 试听停止用；不动另一个槽的播报） */
  stopSlot(slot: AudioSlot): void {
    const session = this.slots[slot]
    if (session) this.settleSession(session, { ok: false, stopped: true })
  }

  /** aux 槽用户级暂停/继续（试听条）：只停消费队列，解码与主槽播报照常 */
  pauseAux(paused: boolean): void {
    const session = this.slots['aux']
    if (session) session.userPaused = Boolean(paused)
  }

  /**
   * 接一路流式 PCM（动态内容的实时合成），与文件播放共用同一条排播/混音链：
   * 默认经过 RealtimeVoiceDsp 实时频响/早反射/响度对齐精修，保证流式回弹幕与预合成底稿同一支麦质感。
   */
  beginStream(
    itemId: string,
    opts: { slot?: AudioSlot; pan?: number; gain?: number; polish?: boolean; preBreath?: boolean } = {}
  ): PcmStreamHandle {
    const session = this.createSession(itemId, opts.slot ?? 'main', opts.pan ?? 0, opts.gain ?? 1)
    const dsp = opts.polish === false ? null : new RealtimeVoiceDsp(this.acousticProfile)
    if (opts.preBreath && this.acousticProfile !== 'raw') {
      this.enqueue(session, generateNaturalInhalePcm())
    }
    this.startPump()
    return {
      ...this.requestOf(session),
      push: (pcm: Buffer, sampleRate: number) => {
        if (pcm.length === 0) return
        const resampled = resampleTo48k(pcm, sampleRate)
        this.enqueue(session, dsp ? dsp.process(resampled) : resampled)
      },
      end: () => this.endSession(session),
      fail: (error: string) => this.failSession(session, error)
    }
  }

  /** 停掉当前 AI 播报（跳过这条 / 紧急停止；BGM 与推流不断） */
  stopAll(): void {
    for (const slot of SLOTS) {
      const session = this.slots[slot]
      if (session) this.settleSession(session, { ok: false, stopped: true })
    }
  }

  // ---------- 音量 / BGM ----------

  /** 本机监听主音量（只影响你耳朵里听到的，不动推流那一路） */
  setMasterVolume(volume: number): void {
    const value = Number(volume)
    this.masterVolume = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 1
  }

  /** 紧急静音：AI 两路（本机监听 + 推流）一起哑，麦克风人声不受影响。
   *  时间照走（条目照常播完），解除后从当前位置继续。 */
  setMuted(muted: boolean): void {
    this.muted = Boolean(muted)
  }

  setDucking(enabled: boolean, depthDb = DUCK_DEPTH_DB): void {
    this.duckingEnabled = Boolean(enabled)
    this.duckRatio = this.duckingEnabled ? 10 ** (-depthDb / 20) : 1
  }

  /** BGM：本机这一路解码成 PCM 循环混音；推流那一路交给混音器自己的 setBgm */
  async setBgm(action: AudioBgmAction, filePath?: string, volume?: number): Promise<{ ok: boolean; error?: string }> {
    if (typeof volume === 'number' && Number.isFinite(volume)) {
      this.bgmVolume = Math.max(0, Math.min(1, volume))
    }
    if (action === 'volume') {
      await this.sinks.setStreamBgm('volume', undefined, this.bgmVolume)
      return { ok: true }
    }
    if (action === 'stop') {
      this.bgm = null
      this.bgmPos = 0
      this.bgmGain = 0
      await this.sinks.setStreamBgm('stop')
      return { ok: true }
    }
    if (!filePath) return { ok: false, error: '没有选择 BGM 文件' }
    try {
      const pcm = await decodeToPcm(filePath, { channels: 1 })
      if (pcm.length < BYTES_PER_SAMPLE) return { ok: false, error: 'BGM 文件里没有音频数据' }
      this.bgm = pcm
      this.bgmPos = 0
      this.bgmGain = 0
      this.startPump()
      await this.sinks.setStreamBgm('start', filePath, this.bgmVolume)
      return { ok: true }
    } catch (error) {
      // decodeToPcm 的报错已经带着 ffmpeg stderr 首行和文件路径，原样透出
      return { ok: false, error: errorText(error) }
    }
  }

  dispose(): void {
    this.disposed = true
    this.stopAll()
    this.bgm = null
    this.bgmPos = 0
    this.bgmGain = 0
  }

  // ---------- 会话管理 ----------

  private createSession(itemId: string, slot: AudioSlot, pan = 0, gain = 1): Session {
    const previous = this.slots[slot]
    // 同一槽同时只播一条：新的来了先把旧的按"被打断"收尾（调用方按 stopped 处理）
    if (previous) this.settleSession(previous, { ok: false, stopped: true })
    const started = deferred<PlayResult>()
    const done = deferred<PlayResult>()
    const session: Session = {
      itemId,
      slot,
      filePath: null,
      pan: Math.max(-0.3, Math.min(0.3, pan)),
      gain: Math.max(0, Math.min(1.5, gain)),
      tailOverlapMs: 0,
      fadeOutTotalSamples: 0,
      fadeOutDoneSamples: 0,
      fadeOutMode: 'none',
      queue: [],
      headOffset: 0,
      queued: 0,
      progressBytes: 0,
      ended: false,
      error: null,
      stopped: false,
      decoder: null,
      paused: false,
      userPaused: false,
      emitted: 0,
      startedSettled: false,
      resolveStarted: started.resolve,
      resolveDone: done.resolve,
      started: started.promise,
      done: done.promise
    }
    this.slots[slot] = session
    return session
  }

  private requestOf(session: Session): PlayRequest {
    return {
      started: session.started,
      done: session.done,
      stop: () => this.settleSession(session, { ok: false, stopped: true })
    }
  }

  private enqueue(session: Session, chunk: Buffer): void {
    if (session.stopped || this.disposed || chunk.length === 0) return
    session.queue.push(chunk)
    session.queued += chunk.length
    this.applyBackpressure(session)
  }

  private applyBackpressure(session: Session): void {
    const stdout = session.decoder?.stdout
    if (!stdout) return
    if (!session.paused && session.queued > MAX_QUEUE_BYTES) {
      stdout.pause()
      session.paused = true
    } else if (session.paused && session.queued < MAX_QUEUE_BYTES / 2) {
      stdout.resume()
      session.paused = false
    }
  }

  /** 生产者正常结束：队列里没东西了就立刻收尾，否则等排播放完 */
  private endSession(session: Session): void {
    if (session.stopped) return
    session.ended = true
    if (session.queued > 0) return
    if (session.emitted === 0) {
      this.settleSession(session, { ok: false, error: '这段音频没有可播放的数据（解码结果为空）' })
      return
    }
    this.settleSession(session, { ok: true })
  }

  private failSession(session: Session, error: string): void {
    if (session.stopped) return
    session.error = error
    session.ended = true
    // 已经出过声：剩下的队列放完再说，收尾时带错误（不算成功）
    if (session.emitted > 0) {
      if (session.queued === 0) this.settleSession(session, { ok: false, error })
      return
    }
    this.settleSession(session, { ok: false, error })
  }

  private settleSession(session: Session, result: PlayResult, rendererHardCut = Boolean(result.stopped)): void {
    if (session.stopped) return
    session.stopped = true
    if (session.decoder) {
      const decoder = session.decoder
      session.decoder = null
      decoder.stdout?.removeAllListeners('data')
      decoder.kill()
    }
    session.queue = []
    session.queued = 0
    if (this.slots[session.slot] === session) delete this.slots[session.slot]
    if (!session.startedSettled) {
      session.startedSettled = true
      session.resolveStarted(result)
    }
    // 仅主槽与试听槽通知渲染层收尾；内部混音轨（overlap/backchannel）不干扰 WebAudio 排播游标
    if (session.slot === 'main' || session.slot === 'aux') {
      this.sinks.sendEnd({ itemId: session.itemId, stopped: rendererHardCut ? true : undefined })
    }
    session.resolveDone(result)
  }

  /** 从会话队列取至多 out.length 字节（跨块续读） */
  private takeInto(session: Session, out: Buffer): number {
    let written = 0
    while (written < out.length && session.queue.length > 0) {
      const head = session.queue[0]
      const n = Math.min(out.length - written, head.length - session.headOffset)
      head.copy(out, written, session.headOffset, session.headOffset + n)
      session.headOffset += n
      session.queued -= n
      written += n
      if (session.headOffset >= head.length) {
        session.queue.shift()
        session.headOffset = 0
      }
    }
    this.applyBackpressure(session)
    return written
  }

  // ---------- 排播（按真实速率推进） ----------

  private hasContinuousAmbience(): boolean {
    return this.liveActive && !this.muted && this.bgm === null && this.acousticProfile !== 'raw'
  }

  private isActive(): boolean {
    return SLOTS.some((slot) => this.slots[slot] !== undefined) || this.bgm !== null || this.hasContinuousAmbience()
  }

  private startPump(): void {
    if (this.pumpRunning || this.disposed) return
    this.pumpRunning = true
    void this.pump()
  }

  /**
   * 排播循环：每片 50ms 音频，按**累积时间戳**节拍推出。
   * 留 LEAD_MS 提前量（前 3 片立即出），让混音器与渲染层先有缓冲，之后严格按真实速率走。
   */
  private async pump(): Promise<void> {
    const startedAt = Date.now()
    let frames = 0
    try {
      while (!this.disposed && this.isActive()) {
        const wait = startedAt + frames * CHUNK_MS - LEAD_MS - Date.now()
        if (wait > 0) await sleep(Math.min(wait, CHUNK_MS))
        if (this.disposed || !this.isActive()) break
        this.emitFrame()
        frames += 1
      }
    } finally {
      this.pumpRunning = false
      this.bgmGain = 0
      // 收工：电平归零，UI 上的电平条不会停在最后一个峰值
      this.framesSinceLevel = 0
      this.sinks.sendLevel({ tts: 0, master: 0 })
      // 刚好在收工这一瞬来了新会话：重启循环，别让它等一个不会来的泵
      if (this.isActive()) this.startPump()
    }
  }

  private emitFrame(): void {
    const frame = this.buildFrame()
    const bgmActive = this.bgm !== null
    const ambienceActive = this.hasContinuousAmbience()
    const ttsRms = frame.hasTts ? rms(frame.tts) : 0
    const masterRms = frame.hasTts || bgmActive ? rms(frame.monitor) : 0

    if (frame.hasTts || bgmActive || ambienceActive) {
      this.seq += 1
      this.sinks.sendPcm({ pcm: Buffer.from(frame.monitor), sampleRate: SAMPLE_RATE, seq: this.seq })
    }
    // 推流那一路：保留四轨各自独立立体声像分离（主讲+搭档抢话/附和左右真实分布）+ 连续空间微底噪
    if (!this.muted && (frame.hasTts || ambienceActive)) {
      if (frame.hasTts) {
        this.sinks.feedStream(Buffer.from(frame.ttsStereo))
      } else {
        this.sinks.feedStream(toStereo48k(this.roomToneBuf, 0))
      }
    }

    this.framesSinceLevel += 1
    if (this.framesSinceLevel >= LEVEL_EVERY_FRAMES) {
      this.framesSinceLevel = 0
      const display = this.muted ? 0 : 1
      this.sinks.sendLevel({
        tts: Math.min(1, ttsRms * LEVEL_DISPLAY_GAIN) * display,
        master: Math.min(1, masterRms * LEVEL_DISPLAY_GAIN) * display
      })
    }

    // 气口余弦微淡出完成的会话：平滑让位（不强行掐断渲染层缓冲，避免咔哒声）
    for (const session of frame.fadedToStop) {
      this.settleSession(session, { ok: false, stopped: true }, false)
    }

    // 队列自然放完的会话收尾（audioEnd 在最后一片 PCM 之后发，渲染层据此收排播）
    for (const session of frame.finished) {
      if (session.error) this.settleSession(session, { ok: false, error: session.error })
      else this.settleSession(session, { ok: true })
    }
  }

  /** 把刚播到句尾衰减区的主槽剩余残片移交 overlap 槽（余弦柔收尾），让下一位说话人提前叠入 */
  private promoteTailToOverlap(main: Session): void {
    const overlapStarted = deferred<PlayResult>()
    const overlapDone = deferred<PlayResult>()
    const remainSamples = Math.max(1, Math.floor(main.queued / BYTES_PER_SAMPLE))
    const tailSession: Session = {
      itemId: `overlap-${main.itemId}`,
      slot: 'overlap',
      filePath: null,
      pan: main.pan,
      gain: main.gain * 0.92,
      tailOverlapMs: 0,
      fadeOutTotalSamples: remainSamples,
      fadeOutDoneSamples: 0,
      fadeOutMode: 'complete',
      queue: main.queue,
      headOffset: main.headOffset,
      queued: main.queued,
      progressBytes: 0,
      ended: true,
      error: null,
      stopped: false,
      decoder: null,
      paused: false,
      userPaused: false,
      emitted: 1,
      startedSettled: true,
      resolveStarted: overlapStarted.resolve,
      resolveDone: overlapDone.resolve,
      started: overlapStarted.promise,
      done: overlapDone.promise
    }
    this.slots['overlap'] = tailSession
    this.lastTailHandedOffId = main.itemId
    main.queue = []
    main.headOffset = 0
    main.queued = 0
  }

  private buildFrame(): Frame {
    const mix = this.mixScratch
    const stereo = this.stereoScratch
    mix.fill(0)
    stereo.fill(0)
    let hasTts = false
    const finished: Session[] = []
    const fadedToStop: Session[] = []

    for (const slot of SLOTS) {
      const session = this.slots[slot]
      if (!session) continue
      // aux 用户级暂停（试听条）：不消费 aux 队列，主槽照常；队列积压由解码背压兜住
      if (slot === 'aux' && session.userPaused) continue
      // 解码中凑满一整片再消费，避免 Windows 管道 4096 字节半片尾部填零造成句中咔哒声
      if (session.queued < CHUNK_BYTES && !session.ended && session.fadeOutMode !== 'stop') continue
      const part = this.slotScratch[slot]
      part.fill(0)
      const n = this.takeInto(session, part)
      if (n > 0) {
        hasTts = true
        session.emitted += n
        session.progressBytes += n
        if (!session.startedSettled) {
          // 第一片真的推出去 = 开始出声，试听/接入测试据此判成功
          session.startedSettled = true
          session.resolveStarted({ ok: true })
        }

        const p = session.pan
        const leftPan = p > 0 ? 1 - p * 0.65 : 1
        const rightPan = p < 0 ? 1 + p * 0.65 : 1
        const validBytes = Math.min(part.length, n + (n % BYTES_PER_SAMPLE === 0 ? 0 : -1))

        for (let i = 0; i + 1 < validBytes; i += BYTES_PER_SAMPLE) {
          let fadeGain = 1
          if (session.fadeOutTotalSamples > 0) {
            if (session.fadeOutDoneSamples >= session.fadeOutTotalSamples) {
              fadeGain = 0
            } else {
              // 余弦半波淡出包络：比线性淡出更顺耳，零高频谐波咔哒
              fadeGain = 0.5 * (1 + Math.cos((Math.PI * session.fadeOutDoneSamples) / session.fadeOutTotalSamples))
              session.fadeOutDoneSamples += 1
            }
          }
          const scaled = part.readInt16LE(i) * session.gain * fadeGain
          const monoOut = clamp16(mix.readInt16LE(i) + scaled)
          mix.writeInt16LE(monoOut, i)

          const sIdx = i * 2
          stereo.writeInt16LE(clamp16(stereo.readInt16LE(sIdx) + scaled * leftPan), sIdx)
          stereo.writeInt16LE(clamp16(stereo.readInt16LE(sIdx + 2) + scaled * rightPan), sIdx + 2)
        }
      }

      if (session.fadeOutMode === 'stop' && (n === 0 || session.fadeOutDoneSamples >= session.fadeOutTotalSamples)) {
        fadedToStop.push(session)
        continue
      }

      // 双人换人句尾交叠：主讲解码已完毕、剩余尾音进入 110~150ms 衰减区时，无缝移交 overlap 槽
      if (
        slot === 'main' &&
        session.tailOverlapMs > 0 &&
        session.ended &&
        !session.error &&
        session.queued > 0 &&
        !this.slots['overlap']
      ) {
        const overlapBytes = Math.round(SAMPLE_RATE * BYTES_PER_SAMPLE * (session.tailOverlapMs / 1000))
        if (session.queued <= overlapBytes) {
          this.promoteTailToOverlap(session)
        }
      }

      if (session.ended && session.queued === 0) finished.push(session)
    }

    return {
      tts: mix,
      ttsStereo: stereo,
      monitor: this.buildMonitor(mix, hasTts),
      hasTts,
      finished,
      fadedToStop
    }
  }

  /** 本机监听这一片：TTS（含主音量/静音）+ BGM（含音量与 ducking 平滑） */
  private buildMonitor(tts: Buffer, ttsTalking: boolean): Buffer {
    const out = this.monitorScratch
    const aiGain = this.muted ? 0 : this.masterVolume
    const bgm = this.bgm
    if (bgm) {
      // 紧急静音要立刻哑掉（不淡出），正常人声下潜快、停顿回弹柔，听感更自然
      if (this.muted) this.bgmGain = 0
      else {
        const target = this.bgmVolume * (this.duckingEnabled && ttsTalking ? this.duckRatio : 1)
        const alpha = target < this.bgmGain ? BGM_ATTACK : BGM_RELEASE
        this.bgmGain += (target - this.bgmGain) * alpha
      }
    }
    // 直播态全程连续低电平温暖空间底噪（live_mic 更贴近真实室内空气感，raw 关闭；段间停顿不断电）
    const addRoomTone = !bgm && !this.muted && this.acousticProfile !== 'raw' && (this.liveActive || ttsTalking)
    const toneAmp = this.acousticProfile === 'live_mic' ? ROOM_TONE_LIVE_MIC_AMP : ROOM_TONE_PODCAST_AMP
    for (let i = 0; i + 1 < CHUNK_BYTES; i += BYTES_PER_SAMPLE) {
      let value = tts.readInt16LE(i) * aiGain
      if (bgm) {
        value += bgm.readInt16LE(this.bgmPos) * this.bgmGain
        this.bgmPos += BYTES_PER_SAMPLE
        if (this.bgmPos >= bgm.length) this.bgmPos = 0
      } else if (addRoomTone) {
        // 两阶低通温暖粉噪模拟真实房间空气底色（绝不尖锐刺耳，且段间持续不断电）
        this.roomToneSeed = (Math.imul(this.roomToneSeed, 1664525) + 1013904223) >>> 0
        const white = (this.roomToneSeed / 0x80000000 - 1) * toneAmp
        this.roomToneState = this.roomToneState * 0.90 + white * 0.10
        this.roomToneState2 = this.roomToneState2 * 0.82 + this.roomToneState * 0.18
        const sample = clamp16(this.roomToneState2)
        this.roomToneBuf.writeInt16LE(sample, i)
        value += sample * aiGain
      } else {
        this.roomToneBuf.writeInt16LE(0, i)
      }
      out.writeInt16LE(clamp16(value), i)
    }
    return out
  }
}

import type { PoolItem } from '../../shared/types'
import type { SpeechPool } from '../live/SpeechPool'
import type { TtsStreamService } from '../tts/TtsStreamService'
import type { AudioPipeline, PlayResult } from './AudioPipeline'
import { detectSilenceBreakpoints, nextBreakpointAfter } from './breakpoints'

/**
 * 播放循环（V3 真人节奏 & 零成本气口断点打断版）：
 * 1. 动态话轮节奏：同角色连续播保留 200~340ms 自然换气；异角色切换（主讲 ↔ 搭档）收紧为 55~110ms
 *    顺口接话，并自动分配 ±12% 轻微立体声像（单人自动居中），彻底告别机器轮流念广播。
 * 2. 零成本气口断点打断：整段 1 次合成不拆句，播放 normal 段期间若来弹幕回复（lane=next）或紧急插播，
 *    借助本地免费 FFmpeg silencedetect 气口表在 2~4 秒内的最近自然换气点平滑让位，播完回复后再从断点
 *    `ffmpeg -ss` 无缝续播后半段（剩余极短则直接顺播下一段）。
 */

const IDLE_WAIT_MS = 1500

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export class PlaybackLoop {
  private running = false
  private waker: (() => void) | null = null
  private current: string | null = null
  private currentItem: PoolItem | null = null
  /** 正在播的 normal 条目被急事在自然气口优雅让位后，记录它的续播秒数 */
  private readonly resumeOffsets = new Map<string, number>()
  /** 正在等待气口让位的条目 id，防止重复触发 */
  private yieldingItemId: string | null = null
  /** 多人声像分配表（只在出现 ≥2 个不同音色时启用轻微 ±12% 声像分离） */
  private readonly voicePan = new Map<string, number>()
  private lastVoiceId = ''

  constructor(
    private readonly pool: SpeechPool,
    private readonly ttsStream: () => TtsStreamService | null,
    private readonly pipeline: AudioPipeline
  ) {}

  get isRunning(): boolean {
    return this.running
  }

  start(): void {
    if (this.running) return
    this.running = true
    void this.loop()
  }

  /** 暂停/结束场次：停播报 + 把正在播的这条退回 ready */
  stop(): void {
    const interrupted = this.current
    this.current = null
    this.currentItem = null
    this.yieldingItemId = null
    this.running = false
    this.pipeline.stopAll()
    this.ttsStream()?.stopAll()
    if (interrupted) this.pool.requeue(interrupted)
    this.kick()
  }

  setRunning(running: boolean): void {
    if (running) this.start()
    else this.stop()
  }

  /** 池快照更新时叫醒循环，同时检查是否需要在自然气口为弹幕回复/急事让位 */
  kick(): void {
    this.waker?.()
    this.maybePreemptForUrgent()
  }

  dispose(): void {
    this.running = false
    this.current = null
    this.currentItem = null
    this.yieldingItemId = null
    this.resumeOffsets.clear()
    this.voicePan.clear()
    this.lastVoiceId = ''
    this.pipeline.stopAll()
    this.ttsStream()?.stopAll()
    this.kick()
  }

  /**
   * 零成本气口断点打断：正在播普通底稿（normal/filler）时如果来了 interrupt 或 next（如弹幕回复），
   * - interrupt：立即掐断让位；
   * - next：查本地免费气口缓存，等到 0.15~4.2 秒内最近的自然换气停顿处平滑暂停，记下续播秒数并把原段退回队列，
   *   让弹幕回复 2~4 秒内插话，播完后再从断点续播后半段！
   */
  private maybePreemptForUrgent(): void {
    if (!this.running || !this.currentItem) return
    const item = this.currentItem
    if (item.lane !== 'normal' && item.lane !== 'filler') return
    if (this.yieldingItemId === item.id) return

    const upcoming = this.pool.peekUpcoming()
    if (!upcoming || (upcoming.lane !== 'interrupt' && upcoming.lane !== 'next')) return

    if (upcoming.lane === 'interrupt') {
      this.yieldingItemId = item.id
      const pos = this.pipeline.getMainPositionSec()
      if (pos && pos.itemId === item.id && pos.positionSec >= 1.0) {
        this.resumeOffsets.set(item.id, Number(pos.positionSec.toFixed(3)))
      }
      this.pipeline.stopSlot('main')
      return
    }

    // lane === 'next'：在自然气口平滑让位（仅对已落盘音频支持断点续播）
    if (!item.audioPath) return
    this.yieldingItemId = item.id
    void this.yieldAtNextBreath(item)
  }

  private async yieldAtNextBreath(item: PoolItem): Promise<void> {
    try {
      const breakpoints = await detectSilenceBreakpoints(item.audioPath!)
      if (!this.running || this.current !== item.id) return
      const pos = this.pipeline.getMainPositionSec()
      if (!pos || pos.itemId !== item.id) return

      const targetBp = nextBreakpointAfter(breakpoints, pos.positionSec, 4.2, 0.12)
      if (targetBp === null) {
        // 4.2 秒内没有后续气口说明这段快播完了，顺其自然说完即可
        this.yieldingItemId = null
        return
      }
      const waitMs = Math.max(0, Math.round((targetBp - pos.positionSec) * 1000))
      if (waitMs > 0) await sleep(waitMs)
      if (!this.running || this.current !== item.id) return

      // 确认此时仍有待播急事（避免期间被撤回）
      const stillUrgent = this.pool.peekUpcoming()
      if (!stillUrgent || (stillUrgent.lane !== 'interrupt' && stillUrgent.lane !== 'next')) {
        this.yieldingItemId = null
        return
      }
      this.resumeOffsets.set(item.id, targetBp)
      console.log(`[播放] 在自然气口 ${targetBp.toFixed(2)}s 平滑让位给插播/弹幕回复，稍后自动断点续播`)
      this.pipeline.stopSlot('main')
    } catch {
      this.yieldingItemId = null
    }
  }

  private panFor(voiceId: string): number {
    const v = voiceId.trim()
    if (!v) return 0
    if (!this.voicePan.has(v)) {
      const index = this.voicePan.size
      // 首个音色默认偏左 -0.12，第二个偏右 +0.12（仅当池里出现 ≥2 个音色时才生效）
      this.voicePan.set(v, index % 2 === 0 ? -0.12 : 0.12)
    }
    return this.voicePan.size >= 2 ? (this.voicePan.get(v) ?? 0) : 0
  }

  private wait(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waker = null
        resolve()
      }, ms)
      this.waker = () => {
        clearTimeout(timer)
        this.waker = null
        resolve()
      }
    })
  }

  private async waitPause(ms: number): Promise<void> {
    const deadline = Date.now() + ms
    while (this.running) {
      const remain = deadline - Date.now()
      if (remain <= 0) return
      const upcoming = this.pool.peekUpcoming()
      if (upcoming && (upcoming.lane === 'interrupt' || upcoming.lane === 'next')) return
      await this.wait(Math.min(remain, 150))
    }
  }

  private async loop(): Promise<void> {
    while (this.running) {
      let item: PoolItem | null
      try {
        item = this.pool.next()
      } catch (error) {
        console.warn('[播放] 取件失败：', error instanceof Error ? error.message : String(error))
        await sleep(IDLE_WAIT_MS)
        continue
      }
      if (!this.running) break
      if (!item) {
        await this.wait(IDLE_WAIT_MS)
        continue
      }
      this.current = item.id
      this.currentItem = item
      this.yieldingItemId = null

      const result = await this.play(item)
      if (!this.running) break

      // 如果是为急事在自然气口优雅让位（resumeOffsets 记了断点），把原段退回队列等插播完无缝续播
      if (result.stopped && this.resumeOffsets.has(item.id)) {
        this.pool.requeue(item.id)
      } else if (result.ok) {
        this.resumeOffsets.delete(item.id)
        this.pool.markDone(item.id)
      } else if (result.stopped) {
        this.resumeOffsets.delete(item.id)
        this.pool.markDone(item.id)
      } else {
        this.resumeOffsets.delete(item.id)
        this.pool.markFailed(item.id, result.error ?? '播放失败')
      }

      const playedVoice = (item.voiceId ?? '').trim()
      if (playedVoice) this.lastVoiceId = playedVoice
      this.current = null
      this.currentItem = null
      this.yieldingItemId = null

      if (result.ok) {
        const upcoming = this.pool.peekUpcoming()
        const nextVoice = (upcoming?.voiceId ?? '').trim()
        const speakerSwitched = Boolean(playedVoice && nextVoice && playedVoice !== nextVoice)
        const explicit = item.pauseAfterMs ?? 0
        // 动态话轮节奏：异角色切换收紧至 55~110ms 顺口接话，同角色自然换气 200~340ms
        const jittered =
          explicit > 0
            ? Math.round(explicit * (0.88 + Math.random() * 0.24))
            : speakerSwitched
              ? Math.round(55 + Math.random() * 55)
              : item.lane === 'normal' || item.lane === 'filler'
                ? Math.round(200 + Math.random() * 140)
                : 0
        if (jittered > 0) {
          await this.waitPause(jittered)
          if (!this.running) break
        }
      }
    }
  }

  private async play(item: PoolItem): Promise<PlayResult> {
    if (item.stream && !item.audioPath) {
      const service = this.ttsStream()
      if (!service) return { ok: false, error: '流式合成服务不可用' }
      if (!item.voiceId) return { ok: false, error: '这条话术没有指定音色（role/voiceId 都没给），无法流式合成' }
      const session = this.pipeline.beginStream(item.id, { slot: 'main' })
      void service.start(
        `stream-${item.id}`,
        item.speechText || item.text,
        item.voiceId,
        {
          onChunk: (pcm, sampleRate) => session.push(pcm, sampleRate),
          onEnd: () => session.end(),
          onError: (error) => session.fail(error)
        },
        { instruction: item.delivery, rate: item.rate, pitch: item.pitch, emotion: item.emotion, emotionScale: item.emotionScale }
      )
      return session.done
    }

    if (!item.audioPath) {
      return { ok: false, error: '这条话术没有音频文件，也没有可流式合成的文本' }
    }
    const offsetSec = this.resumeOffsets.get(item.id) ?? 0
    if (offsetSec > 0) this.resumeOffsets.delete(item.id)
    const pan = this.panFor(item.voiceId)
    const request = this.pipeline.playFile(item.id, item.audioPath, { slot: 'main', offsetSec, pan })
    return request.done
  }
}

import type { PoolItem } from '../../shared/types'
import type { SpeechPool } from '../live/SpeechPool'
import type { TtsStreamService } from '../tts/TtsStreamService'
import type { AudioPipeline, PlayResult } from './AudioPipeline'
import { analyzeSilenceBreakpoints, nextBreakpointAfter } from './breakpoints'
import { computeTurnCadenceMs, shouldPrependInhale } from './prosodyArc'

/**
 * 播放循环（V3 全维真人感引擎）：
 * 1. 双人/多人句尾微抢话（Latching Overlap）：异角色紧接且无显式停顿时，主讲最后 ~130ms 尾音自动移交
 *    overlap 槽余弦柔收尾，搭档 0ms 提前叠入，配合 ±12% 独立立体声像还原熟人对谈的「话赶话」质感；
 * 2. 听众态零成本轻附和（Backchanneling）：主讲播 ≥10.5s 长段时，搭档在中间自然气口处经 backchannel 轨
 *    以 -9dB 轻垫已缓存的「嗯对」「确实」（0 API 消耗）；
 * 3. 标点语义呼吸与能量节奏：设问句 ？ 留白 ~590ms 给听众反应、悬念 … 留 ~520ms、顺承逗号收紧 ~140ms；
 * 4. 气口余弦微淡出让位 + 剩余极短免切保护 + 0ms 断点回扣主线桥（「好嘞，咱接着刚才那个往下说」）；
 * 5. 流式与落盘全对齐：流式回弹幕同步走 RealtimeVoiceDsp、角色立体声像 pan 与首字自然微吸气。
 */

const IDLE_WAIT_MS = 1500
const BACKCHANNEL_COOLDOWN_MS = 22_000
const TAIL_OVERLAP_MS = 130

export interface PlaybackMicroPhrases {
  pickReady(
    kind: 'backchannel' | 'resume',
    voiceId?: string,
    programId?: string
  ): { text: string; audioPath: string } | null
  findPartnerVoice(currentVoiceId: string, programId?: string): string | null
}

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
  /** 记录哪些条目刚经历过插播打断（续播前垫一句 0ms 回扣主线过渡词） */
  private readonly yieldedForUrgent = new Set<string>()
  /** 正在等待气口让位的条目 id，防止重复触发 */
  private yieldingItemId: string | null = null
  /** 多人声像分配表（只在出现 ≥2 个不同音色时启用轻微 ±12% 声像分离） */
  private readonly voicePan = new Map<string, number>()
  private lastVoiceId = ''
  private lastBackchannelAt = 0

  constructor(
    private readonly pool: SpeechPool,
    private readonly ttsStream: () => TtsStreamService | null,
    private readonly pipeline: AudioPipeline,
    private readonly microPhrases: PlaybackMicroPhrases | null = null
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

  /** 池快照更新时叫醒循环，同时动态同步双人句尾交叠状态与急事气口让位 */
  kick(): void {
    this.waker?.()
    this.syncTailOverlapForCurrent()
    this.maybePreemptForUrgent()
  }

  dispose(): void {
    this.running = false
    this.current = null
    this.currentItem = null
    this.yieldingItemId = null
    this.resumeOffsets.clear()
    this.yieldedForUrgent.clear()
    this.voicePan.clear()
    this.lastVoiceId = ''
    this.pipeline.stopAll()
    this.ttsStream()?.stopAll()
    this.kick()
  }

  /**
   * 双人/多人换人句尾交叠判定：
   * 当前段无显式停顿、非设问句结尾，且下一条就绪话术是另一位角色时，开启 130ms 尾音交叠移交。
   */
  private syncTailOverlapForCurrent(): void {
    if (!this.running || !this.currentItem) return
    const item = this.currentItem
    if (item.lane !== 'normal' || (item.pauseAfterMs ?? 0) > 0) {
      this.pipeline.setMainTailOverlap(0)
      return
    }
    const endsQuestion = /[？?][」”"'\s]*$/.test(item.text.trim())
    if (endsQuestion) {
      this.pipeline.setMainTailOverlap(0)
      return
    }
    const upcoming = this.pool.peekUpcoming()
    const curVoice = (item.voiceId ?? '').trim()
    const nextVoice = (upcoming?.voiceId ?? '').trim()
    const canOverlap =
      Boolean(upcoming) &&
      upcoming!.lane === 'normal' &&
      upcoming!.status === 'ready' &&
      Boolean(curVoice && nextVoice && curVoice !== nextVoice)
    this.pipeline.setMainTailOverlap(canOverlap ? TAIL_OVERLAP_MS : 0)
  }

  /**
   * 零成本气口断点打断：正在播普通底稿（normal/filler）时如果来了 interrupt 或 next（如弹幕回复），
   * - interrupt：35ms 余弦淡出立即让位；
   * - next：查本地免费气口表，若距本段结束已不足 1.35s 则顺其自然播完最后两三个字；
   *   否则在最近自然换气处 35ms 余弦柔淡出让位，播完插播后自动回扣续播后半段。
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
        this.yieldedForUrgent.add(item.id)
      }
      this.pipeline.fadeOutSlot('main', 30)
      return
    }

    // lane === 'next'：在自然气口平滑让位（仅对已落盘音频支持断点续播）
    if (!item.audioPath) return
    this.yieldingItemId = item.id
    void this.yieldAtNextBreath(item)
  }

  private async yieldAtNextBreath(item: PoolItem): Promise<void> {
    try {
      const analysis = await analyzeSilenceBreakpoints(item.audioPath!)
      if (!this.running || this.current !== item.id) return
      const pos = this.pipeline.getMainPositionSec()
      if (!pos || pos.itemId !== item.id) return

      // 本段总剩余已不足 1.6s：直接把最后半句说完最自然，绝不为抢半秒硬切句尾
      if (analysis.durationSec > 0 && analysis.durationSec - pos.positionSec < 1.6) {
        this.yieldingItemId = null
        return
      }

      const targetBp = nextBreakpointAfter(analysis.breakpoints, pos.positionSec, 3.8, 0.12)
      if (targetBp === null) {
        this.yieldingItemId = null
        return
      }
      // 断点之后剩余不足 1.35s（只剩两三个字尾巴）：顺口播完不切
      if (analysis.durationSec > 0 && analysis.durationSec - targetBp < 1.35) {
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
      this.yieldedForUrgent.add(item.id)
      console.log(`[播放] 在自然气口 ${targetBp.toFixed(2)}s 余弦柔淡出让位给插播，稍后回扣主线续播`)
      this.pipeline.fadeOutSlot('main', 35)
    } catch {
      this.yieldingItemId = null
    }
  }

  /**
   * 搭档听众态轻附和（Backchanneling）：
   * 主讲长段独白（≥10.5s）且本场存在搭档音色时，在句中气口以 -9dB 轻垫一声「嗯对」「确实」。
   */
  private async maybeScheduleBackchannel(item: PoolItem): Promise<void> {
    if (!this.microPhrases || !item.audioPath || item.lane !== 'normal') return
    const now = Date.now()
    if (now - this.lastBackchannelAt < BACKCHANNEL_COOLDOWN_MS) return
    const speakerVoice = (item.voiceId ?? '').trim()
    if (!speakerVoice) return
    const partnerVoice = this.microPhrases.findPartnerVoice(speakerVoice, item.programId)
    if (!partnerVoice) return

    try {
      const analysis = await analyzeSilenceBreakpoints(item.audioPath)
      if (!this.running || this.current !== item.id) return
      if (analysis.durationSec < 10.5 || analysis.breakpoints.length === 0) return

      // 取中段（3.8s ~ 距结尾 3.2s）最自然的换气点
      const candidates = analysis.breakpoints.filter(
        (bp) => bp >= 3.8 && bp <= analysis.durationSec - 3.2
      )
      if (candidates.length === 0) return
      const targetBp = candidates[Math.floor(candidates.length / 2)]

      const pos = this.pipeline.getMainPositionSec()
      if (!pos || pos.itemId !== item.id || pos.positionSec >= targetBp - 0.25) return

      const waitMs = Math.max(0, Math.round((targetBp - 0.05 - pos.positionSec) * 1000))
      await sleep(waitMs)
      if (!this.running || this.current !== item.id || this.yieldingItemId === item.id) return

      const upcoming = this.pool.peekUpcoming()
      if (upcoming && (upcoming.lane === 'interrupt' || upcoming.lane === 'next')) return

      const phrase = this.microPhrases.pickReady('backchannel', partnerVoice, item.programId)
      if (!phrase) return

      this.lastBackchannelAt = Date.now()
      this.pipeline.playFile(`bc-${item.id}`, phrase.audioPath, {
        slot: 'backchannel',
        pan: this.panFor(partnerVoice),
        gain: 0.35
      })
    } catch {
      // 附和轨异常完全静默，绝不影响主讲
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

      const tailOverlapped = this.pipeline.consumeTailHandoff(item.id)

      // 如果是为急事在自然气口优雅让位（resumeOffsets 记了断点），把原段退回队列等插播完无缝续播
      if (result.stopped && this.resumeOffsets.has(item.id)) {
        this.pool.requeue(item.id)
      } else if (result.ok) {
        this.resumeOffsets.delete(item.id)
        this.yieldedForUrgent.delete(item.id)
        this.pool.markDone(item.id)
      } else if (result.stopped) {
        this.resumeOffsets.delete(item.id)
        this.yieldedForUrgent.delete(item.id)
        this.pool.markDone(item.id)
      } else {
        this.resumeOffsets.delete(item.id)
        this.yieldedForUrgent.delete(item.id)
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
        const nextIsUrgent = Boolean(
          upcoming && (upcoming.lane === 'interrupt' || upcoming.lane === 'next')
        )
        const pauseMs = computeTurnCadenceMs({
          text: item.text,
          explicitPauseMs: item.pauseAfterMs,
          speakerSwitched,
          lane: item.lane,
          tailOverlapped,
          nextIsUrgent
        })
        if (pauseMs > 0) {
          await this.waitPause(pauseMs)
          if (!this.running) break
        }
      }
    }
  }

  private async play(item: PoolItem): Promise<PlayResult> {
    const itemVoice = (item.voiceId ?? '').trim()
    // 提前把下一条音色也注册进声像表，保证双人开场第一句就能站准左右声像
    const upcomingVoice = (this.pool.peekUpcoming()?.voiceId ?? '').trim()
    if (itemVoice) this.panFor(itemVoice)
    if (upcomingVoice) this.panFor(upcomingVoice)
    const pan = this.panFor(itemVoice)
    const speakerSwitched = Boolean(this.lastVoiceId && itemVoice && this.lastVoiceId !== itemVoice)

    if (item.stream && !item.audioPath) {
      const service = this.ttsStream()
      if (!service) return { ok: false, error: '流式合成服务不可用' }
      if (!item.voiceId) return { ok: false, error: '这条话术没有指定音色（role/voiceId 都没给），无法流式合成' }
      const preBreath = shouldPrependInhale(item.text, speakerSwitched, 0)
      const session = this.pipeline.beginStream(item.id, { slot: 'main', pan, preBreath })
      void service.start(
        `stream-${item.id}`,
        item.speechText || item.text,
        item.voiceId,
        {
          onChunk: (pcm, sampleRate) => session.push(pcm, sampleRate),
          onEnd: () => session.end(),
          onError: (error) => session.fail(error)
        },
        {
          instruction: item.delivery,
          rate: item.rate,
          pitch: item.pitch,
          emotion: item.emotion,
          emotionScale: item.emotionScale
        }
      )
      return session.done
    }

    if (!item.audioPath) {
      return { ok: false, error: '这条话术没有音频文件，也没有可流式合成的文本' }
    }
    const offsetSec = this.resumeOffsets.get(item.id) ?? 0
    if (offsetSec > 0) this.resumeOffsets.delete(item.id)
    const wasYieldedForUrgent = this.yieldedForUrgent.delete(item.id)

    // 刚处理完插播/弹幕回来续播下半段底稿：先零延迟垫一句已缓存的「好嘞，咱接着刚才那个往下说」过渡桥
    if (offsetSec > 0 && wasYieldedForUrgent && this.microPhrases) {
      const urgentPending = this.pool.peekUpcoming()
      const hasMoreUrgent = Boolean(
        urgentPending && (urgentPending.lane === 'interrupt' || urgentPending.lane === 'next')
      )
      if (!hasMoreUrgent) {
        const bridge = this.microPhrases.pickReady('resume', itemVoice, item.programId)
        if (bridge) {
          const bridgeRes = await this.pipeline.playFile(`resume-${item.id}`, bridge.audioPath, {
            slot: 'main',
            pan
          }).done
          if (!this.running || bridgeRes.stopped) return bridgeRes
          await this.waitPause(130)
          if (!this.running) return { ok: false, stopped: true }
        }
      }
    }

    const preBreath = shouldPrependInhale(item.text, speakerSwitched, offsetSec)
    // 往前回退 35ms 从气口中点微提前起音，配合 AudioPipeline 28ms afade=in 绝不吞掉下半句首辅音
    const seekSec = offsetSec > 0 ? Math.max(0, Number((offsetSec - 0.035).toFixed(3))) : 0
    const request = this.pipeline.playFile(item.id, item.audioPath, {
      slot: 'main',
      offsetSec: seekSec,
      pan,
      preBreath
    })
    this.syncTailOverlapForCurrent()
    if (seekSec === 0) {
      void this.maybeScheduleBackchannel(item)
    }
    return request.done
  }
}

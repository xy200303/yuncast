import {
  initialLiveFsmState,
  isLivePhase,
  transitionLive,
  type EndProgramReason,
  type LiveFsmEffect,
  type LiveFsmEvent,
  type LiveFsmState,
  type PauseReason
} from '../../core/fsm/LiveFsm'
import { POOL_LIMITS, type LaunchResult, type PlaybackControlAction, type PoolSnapshot } from '../../shared/types'
import type { AgentService } from '../agent/AgentService'
import type { EventBus } from './EventHub'
import type { ProgramPlaybackService } from './ProgramPlaybackService'
import type { SessionRecorder } from './SessionRecorder'
import type { SpeechPool } from './SpeechPool'
import type { StorageService } from '../db/StorageService'
import type { AudioPipeline } from '../audio/AudioPipeline'
import type { PlaybackLoop } from '../audio/PlaybackLoop'

export interface BroadcastCoordinatorDeps {
  storage: StorageService
  pool: SpeechPool
  agent: AgentService
  bus: EventBus
  recorder: SessionRecorder
  pipeline: AudioPipeline
  playback: PlaybackLoop
  programPlayback: ProgramPlaybackService
  onPlaybackControlBroadcast?: (action: PlaybackControlAction) => void
}

const WRAP_TIMEOUT_MS = 120_000
const LOW_WATER_COOLDOWN_MS = 180_000
const AUTO_FILL_COOLDOWN_MS = 60_000

/**
 * 直播播控唯一协调器：以纯核心 `LiveFsm` 作为单一状态真相，
 * 彻底取代旧 `src/main/index.ts` 中散落的 8 个模块级布尔变量与 3 条重复收播路径。
 * 界面 IPC、MCP 外部接口、内置导演工具三条入口全部收口到这里。
 */
export class BroadcastCoordinator {
  private fsm: LiveFsmState = initialLiveFsmState()
  private wrapTimer: NodeJS.Timeout | null = null
  private lastLowWaterAt = 0
  private ending = false

  constructor(private readonly deps: BroadcastCoordinatorDeps) {}

  get state(): LiveFsmState {
    return this.fsm
  }

  get isLive(): boolean {
    return isLivePhase(this.fsm.phase)
  }

  /** 开播唯一实现：预检装载 → 可选指定段起播 → 推 FSM LAUNCH → 广播开播事件 */
  async launch(
    programId: string,
    opts: { allowPartial?: boolean; startDraftUnitId?: string; source: 'human' | 'agent' }
  ): Promise<LaunchResult> {
    const wasLive = this.isLive || this.deps.agent.status().live === true
    const result = await this.deps.programPlayback.launch(programId, { allowPartial: opts.allowPartial === true })
    if (!result.ok) return result

    if (opts.startDraftUnitId) {
      const upcoming = this.deps.pool.snapshot().items.filter((i) => i.status !== 'playing')
      const idx = upcoming.findIndex((i) => i.originDraftUnitId === opts.startDraftUnitId)
      if (idx > 0) {
        const rotated = [...upcoming.slice(idx), ...upcoming.slice(0, idx)].map((i) => i.id)
        this.deps.pool.reorder(rotated)
      }
    }

    const session = this.deps.storage.sessionConfigLatest(programId)
    const initialCount = this.deps.pool.snapshot().items.length
    const hasIncoming =
      this.deps.programPlayback.hasIncomingDraftUnits(programId) ||
      this.deps.programPlayback.hasFreshDraftUnits(programId)

    this.lastLowWaterAt = 0
    this.dispatch({
      type: 'LAUNCH',
      programId,
      endMode: session?.endMode ?? 'loop',
      contentSource: session?.contentSource ?? 'script',
      loadedCount: initialCount,
      hasIncoming,
      lowWaterThreshold: POOL_LIMITS.lowWater
    })

    if (!wasLive) this.deps.bus.emit('stream.started', {}, opts.source)
    return result
  }

  /** 收播唯一实现：手动结束 / 播完自动停 / 急停均走此处 */
  async stop(reason: EndProgramReason): Promise<void> {
    if (this.ending) return
    const wasLive = this.isLive || this.deps.agent.status().live === true
    this.dispatch({ type: 'STOP', reason })
    if (!wasLive) {
      // 没在播但 agent 会话可能仍在运行（例如手动点 stop 停写稿会话）
      if (reason === 'emergency') {
        this.deps.pipeline.stopAll()
        this.deps.agent.setSpeakingPaused(true)
        await this.deps.agent.panic()
      } else {
        await this.deps.agent.stop()
      }
    }
  }

  /** 暂停/继续唯一实现 */
  setPaused(paused: boolean, reason: PauseReason = 'manual'): void {
    if (!this.isLive) {
      this.deps.agent.setSpeakingPaused(paused)
      if (paused) this.deps.playback.setRunning(false)
      return
    }
    this.dispatch(paused ? { type: 'PAUSE', reason } : { type: 'RESUME' })
  }

  /** 按住空格真人接管（PTT） */
  pttDown(): void {
    this.dispatch({ type: 'PTT_DOWN' })
  }

  pttUp(): void {
    this.dispatch({ type: 'PTT_UP' })
  }

  /** 跳过当前播报条 */
  skipCurrent(): void {
    this.deps.pipeline.stopAll()
  }

  /** 本场配置实时修改（如直播中切换循环/续写/单轮）时同步 FSM 配置 */
  onSessionConfigChanged(programId: string): void {
    if (!this.isLive || this.fsm.programId !== programId) return
    const session = this.deps.storage.sessionConfigLatest(programId)
    if (!session) return
    this.dispatch({
      type: 'CONFIG_UPDATED',
      endMode: session.endMode,
      contentSource: session.contentSource
    })
  }

  /** 池快照更新驱动水位边沿检测与自动循环/续写/收播 */
  onPoolSnapshot(snapshot: PoolSnapshot): void {
    if (!this.isLive) return
    this.deps.playback.kick()
    const programId = this.fsm.programId || this.deps.storage.getConfig().live.activeProgramId
    const hasIncoming = programId
      ? this.deps.programPlayback.hasIncomingDraftUnits(programId) ||
        this.deps.programPlayback.hasFreshDraftUnits(programId)
      : false
    const atDraftCap = programId ? this.deps.programPlayback.atDraftCap(programId) : false

    this.dispatch({
      type: 'POOL_SNAPSHOT',
      remaining: snapshot.items.length,
      failedCount: snapshot.failed.length,
      hasIncoming,
      atDraftCap,
      lowWaterThreshold: POOL_LIMITS.lowWater
    })
  }

  /** 合成彻底失败（401/403/重试耗尽）：统一进入 synth_halt 暂停 */
  onSynthHalt(itemId: string, text: string, error: string): void {
    console.error(`[YunCast] 合成彻底失败，停播等人处理（${itemId}）: ${error}`)
    this.deps.bus.emit('speech.failed', { id: itemId, error, text: text.slice(0, 80) })
    this.setPaused(true, 'synth_halt')
  }

  /** 导演工具触发播报控制（pause / resume / skip） */
  handlePlaybackControl(action: PlaybackControlAction): void {
    if (action === 'pause') this.setPaused(true, 'manual')
    else if (action === 'resume') this.setPaused(false)
    else if (action === 'skip') this.skipCurrent()
    this.deps.onPlaybackControlBroadcast?.(action)
  }

  /** 切项目 / 关闭项目时硬重置所有状态与定时器 */
  onProjectSwitched(): void {
    this.lastLowWaterAt = 0
    this.dispatch({ type: 'PROJECT_SWITCHED' })
  }

  dispose(): void {
    this.clearWrapTimer()
  }

  private dispatch(event: LiveFsmEvent): void {
    const { state, effects } = transitionLive(this.fsm, event)
    this.fsm = state
    for (const effect of effects) {
      this.runEffect(effect)
    }
  }

  private clearWrapTimer(): void {
    if (this.wrapTimer) {
      clearTimeout(this.wrapTimer)
      this.wrapTimer = null
    }
  }

  private runEffect(effect: LiveFsmEffect): void {
    switch (effect.type) {
      case 'START_PLAYBACK':
        this.deps.pipeline.setLiveActive(true)
        this.deps.playback.start()
        return

      case 'STOP_PLAYBACK':
        this.deps.pipeline.setLiveActive(false)
        this.deps.playback.setRunning(false)
        return

      case 'RETRY_FAILED':
        this.deps.pool.retryFailed()
        return

      case 'SET_AGENT_PAUSED':
        this.deps.agent.setSpeakingPaused(effect.paused)
        return

      case 'EMIT_POOL_LOW': {
        this.deps.bus.emit('pool.low', { remaining: effect.remaining }, 'pool')
        const now = Date.now()
        if (this.fsm.endMode === 'forever' && now - this.lastLowWaterAt >= LOW_WATER_COOLDOWN_MS) {
          this.lastLowWaterAt = now
          this.deps.agent.notifyLowWater(effect.remaining)
        }
        return
      }

      case 'EMIT_POOL_EMPTY':
        this.deps.bus.emit('pool.empty', {}, 'pool')
        return

      case 'REWIND_POOL': {
        const programId = this.fsm.programId
        const loaded = this.deps.programPlayback.rewindPool() || (programId ? this.deps.programPlayback.loadProgramDraftUnits(programId) : 0)
        if (loaded > 0) console.log(`[YunCast] 池见底，循环装回 ${loaded} 条继续播出`)
        return
      }

      case 'AUTO_FILL': {
        const now = Date.now()
        if (now - this.lastLowWaterAt >= AUTO_FILL_COOLDOWN_MS) {
          this.lastLowWaterAt = now
          this.deps.agent.notifyLowWater(effect.remaining)
          console.log('[YunCast] 池见底（边播边续写）：已通知导演续写新桥段')
        }
        return
      }

      case 'START_WRAP_UP': {
        this.clearWrapTimer()
        console.log('[YunCast] 整轮播完（本场 endMode=stop）：通知导演收尾，说完收播')
        this.deps.agent.notifyProgramFinished()
        this.wrapTimer = setTimeout(() => {
          this.wrapTimer = null
          this.dispatch({ type: 'WRAP_TIMEOUT' })
        }, WRAP_TIMEOUT_MS)
        this.wrapTimer.unref?.()
        return
      }

      case 'CLEAR_WRAP_TIMER':
        this.clearWrapTimer()
        return

      case 'FINISH_PROGRAM':
        void this.finishProgramAsync(effect.reason)
        return

      case 'NOTIFY_TIMELINE':
        this.deps.agent.notifyTimeline(effect.text)
        return
    }
  }

  private async finishProgramAsync(reason: EndProgramReason): Promise<void> {
    if (this.ending) return
    this.ending = true
    try {
      this.deps.playback.setRunning(false)
      if (reason === 'emergency') {
        this.deps.pipeline.stopAll()
        this.deps.agent.setSpeakingPaused(true)
        await this.deps.agent.panic()
      } else {
        await this.deps.agent.stop()
      }
      this.deps.agent.setLiveActive(false)
      this.deps.pool.clearAll(reason === 'emergency' ? '场次已紧急停止' : '场次已结束')
      this.deps.recorder.end(reason)
      this.deps.bus.emit('stream.ended', {}, reason === 'manual' ? 'human' : 'system')
    } finally {
      this.ending = false
    }
  }
}

import type { SessionContentSource, SessionEndMode } from '../../shared/types'

/**
 * 直播播控显式有限状态机（Pure Core FSM，零 Electron / Node 依赖）。
 *
 * 彻底取代旧 `index.ts` 中散落的 8 个模块级可变布尔值（autoPausedForDry / stopWrap /
 * poolWasEmpty / poolWasLow / autoFillBudget / live / speakingPaused / playback.running），
 * 所有状态迁移与副作用决策均由纯函数 `transitionLive(state, event)` 产生，可毫秒级全量单测。
 */

export type LivePhase = 'IDLE' | 'PLAYING' | 'PAUSED' | 'PTT_HOLD' | 'WRAPPING'

export type PauseReason = 'manual' | 'dry' | 'synth_halt'

export type EndProgramReason = 'manual' | 'auto_stop' | 'emergency'

export interface LiveFsmState {
  readonly phase: LivePhase
  readonly programId: string
  readonly endMode: SessionEndMode
  readonly contentSource: SessionContentSource
  readonly pauseReason: PauseReason | null
  /** 进入真人接管（PTT）前的状态：松开后精准恢复，绝不把手动暂停误恢复成播放 */
  readonly prePttPhase: 'PLAYING' | 'PAUSED' | null
  readonly prePttPauseReason: PauseReason | null
  /** 池水位边沿检测：仅在非 IDLE 态追踪，收播/切项目自动归零 */
  readonly poolWasEmpty: boolean
  readonly poolWasLow: boolean
  /** AI 自动补货预算：仅用于 endMode='forever' 见底补货，永不拦截 loop 回卷或 stop 收播 */
  readonly autoFillUsed: number
  readonly autoFillLimit: number
}

export const DEFAULT_AUTO_FILL_LIMIT = 2

export function initialLiveFsmState(autoFillLimit = DEFAULT_AUTO_FILL_LIMIT): LiveFsmState {
  return {
    phase: 'IDLE',
    programId: '',
    endMode: 'loop',
    contentSource: 'script',
    pauseReason: null,
    prePttPhase: null,
    prePttPauseReason: null,
    poolWasEmpty: true,
    poolWasLow: false,
    autoFillUsed: 0,
    autoFillLimit
  }
}

export type LiveFsmEvent =
  | {
      type: 'LAUNCH'
      programId: string
      endMode: SessionEndMode
      contentSource: SessionContentSource
      loadedCount: number
      hasIncoming: boolean
      lowWaterThreshold: number
    }
  | {
      type: 'CONFIG_UPDATED'
      endMode: SessionEndMode
      contentSource: SessionContentSource
    }
  | { type: 'PAUSE'; reason: PauseReason }
  | { type: 'RESUME' }
  | { type: 'PTT_DOWN' }
  | { type: 'PTT_UP' }
  | {
      type: 'POOL_SNAPSHOT'
      remaining: number
      failedCount: number
      hasIncoming: boolean
      atDraftCap: boolean
      lowWaterThreshold: number
    }
  | { type: 'WRAP_TIMEOUT' }
  | { type: 'STOP'; reason: EndProgramReason }
  | { type: 'PROJECT_SWITCHED' }

export type LiveFsmEffect =
  | { type: 'START_PLAYBACK' }
  | { type: 'STOP_PLAYBACK' }
  | { type: 'RETRY_FAILED' }
  | { type: 'SET_AGENT_PAUSED'; paused: boolean }
  | { type: 'EMIT_POOL_LOW'; remaining: number }
  | { type: 'EMIT_POOL_EMPTY' }
  | { type: 'REWIND_POOL' }
  | { type: 'AUTO_FILL'; remaining: number }
  | { type: 'START_WRAP_UP'; programId: string }
  | { type: 'CLEAR_WRAP_TIMER' }
  | { type: 'FINISH_PROGRAM'; reason: EndProgramReason }
  | { type: 'NOTIFY_TIMELINE'; text: string }

export interface LiveFsmResult {
  state: LiveFsmState
  effects: LiveFsmEffect[]
}

export function isLivePhase(phase: LivePhase): boolean {
  return phase !== 'IDLE'
}

export function isPlaybackRunning(state: LiveFsmState): boolean {
  return state.phase === 'PLAYING' || state.phase === 'WRAPPING'
}

export function isSpeakingPaused(state: LiveFsmState): boolean {
  return state.phase === 'PAUSED' || state.phase === 'PTT_HOLD'
}

/** 纯状态迁移函数：给定当前状态与事件，返回新状态与有序副作用列表 */
export function transitionLive(state: LiveFsmState, event: LiveFsmEvent): LiveFsmResult {
  const effects: LiveFsmEffect[] = []

  switch (event.type) {
    case 'LAUNCH': {
      const empty = event.loadedCount === 0
      const low = !empty && event.loadedCount <= event.lowWaterThreshold
      const canLiveGrow = event.contentSource === 'infinite' || event.endMode === 'forever'
      const shouldDryPause = empty && !canLiveGrow && !event.hasIncoming

      const next: LiveFsmState = {
        ...initialLiveFsmState(state.autoFillLimit),
        phase: shouldDryPause ? 'PAUSED' : 'PLAYING',
        programId: event.programId,
        endMode: event.endMode,
        contentSource: event.contentSource,
        pauseReason: shouldDryPause ? 'dry' : null,
        poolWasEmpty: empty,
        poolWasLow: low
      }

      effects.push({ type: 'CLEAR_WRAP_TIMER' })
      if (shouldDryPause) {
        effects.push({ type: 'SET_AGENT_PAUSED', paused: true })
        effects.push({ type: 'STOP_PLAYBACK' })
        effects.push({
          type: 'NOTIFY_TIMELINE',
          text: '本场内容暂无可播音频，已自动暂停；有新内容（补稿/合成完成）会自动继续。'
        })
      } else {
        effects.push({ type: 'SET_AGENT_PAUSED', paused: false })
        effects.push({ type: 'START_PLAYBACK' })
        if (empty && canLiveGrow) {
          effects.push({ type: 'EMIT_POOL_LOW', remaining: 0 })
        }
      }
      return { state: next, effects }
    }

    case 'CONFIG_UPDATED': {
      if (state.phase === 'IDLE') return { state, effects }
      return {
        state: {
          ...state,
          endMode: event.endMode,
          contentSource: event.contentSource
        },
        effects
      }
    }

    case 'PAUSE': {
      if (state.phase === 'IDLE') return { state, effects }
      // 已经在手动暂停时，不被 dry 自动暂停覆盖原因
      if (state.phase === 'PAUSED' && state.pauseReason === 'manual' && event.reason === 'dry') {
        return { state, effects }
      }
      if (state.phase === 'PTT_HOLD') {
        // 真人接管期间手动暂停：记下松开后也保持暂停
        return {
          state: { ...state, prePttPhase: 'PAUSED', prePttPauseReason: event.reason },
          effects
        }
      }
      const next: LiveFsmState = {
        ...state,
        phase: 'PAUSED',
        pauseReason: event.reason
      }
      effects.push({ type: 'SET_AGENT_PAUSED', paused: true })
      effects.push({ type: 'STOP_PLAYBACK' })
      if (event.reason === 'dry') {
        effects.push({
          type: 'NOTIFY_TIMELINE',
          text: '本场内容播完了，已自动暂停播报；有新内容（补稿/合成完成）会自动继续。'
        })
      }
      return { state: next, effects }
    }

    case 'RESUME': {
      if (state.phase !== 'PAUSED') return { state, effects }
      const next: LiveFsmState = {
        ...state,
        phase: 'PLAYING',
        pauseReason: null
      }
      effects.push({ type: 'RETRY_FAILED' })
      effects.push({ type: 'SET_AGENT_PAUSED', paused: false })
      effects.push({ type: 'START_PLAYBACK' })
      return { state: next, effects }
    }

    case 'PTT_DOWN': {
      if (state.phase !== 'PLAYING' && state.phase !== 'PAUSED' && state.phase !== 'WRAPPING') {
        return { state, effects }
      }
      const wasRunning = state.phase === 'PLAYING' || state.phase === 'WRAPPING'
      const next: LiveFsmState = {
        ...state,
        phase: 'PTT_HOLD',
        prePttPhase: wasRunning ? 'PLAYING' : 'PAUSED',
        prePttPauseReason: wasRunning ? null : state.pauseReason
      }
      if (wasRunning) {
        effects.push({ type: 'SET_AGENT_PAUSED', paused: true })
        effects.push({ type: 'STOP_PLAYBACK' })
      }
      return { state: next, effects }
    }

    case 'PTT_UP': {
      if (state.phase !== 'PTT_HOLD') return { state, effects }
      const restorePlay = state.prePttPhase === 'PLAYING'
      const next: LiveFsmState = {
        ...state,
        phase: restorePlay ? 'PLAYING' : 'PAUSED',
        pauseReason: restorePlay ? null : (state.prePttPauseReason ?? 'manual'),
        prePttPhase: null,
        prePttPauseReason: null
      }
      if (restorePlay) {
        effects.push({ type: 'SET_AGENT_PAUSED', paused: false })
        effects.push({ type: 'START_PLAYBACK' })
      }
      return { state: next, effects }
    }

    case 'POOL_SNAPSHOT': {
      // 非直播态不响应任何池水位事件
      if (state.phase === 'IDLE') {
        return {
          state: { ...state, poolWasEmpty: true, poolWasLow: false },
          effects
        }
      }

      const empty = event.remaining === 0
      const low = !empty && event.remaining <= event.lowWaterThreshold
      let next: LiveFsmState = {
        ...state,
        poolWasEmpty: empty,
        poolWasLow: low
      }

      // 1. 因内容耗尽自动暂停后，一旦有新内容进池立刻恢复播报（手动暂停不自动恢复）
      if (!empty && state.phase === 'PAUSED' && state.pauseReason === 'dry') {
        next = { ...next, phase: 'PLAYING', pauseReason: null }
        effects.push({ type: 'RETRY_FAILED' })
        effects.push({ type: 'SET_AGENT_PAUSED', paused: false })
        effects.push({ type: 'START_PLAYBACK' })
      }

      // 2. 低水位预警：仅在 PLAYING 且允许续写（forever 或 infinite）时触发
      const allowsLowWater =
        state.contentSource === 'infinite' || (state.endMode === 'forever' && !event.atDraftCap)
      if (low && !state.poolWasLow && next.phase === 'PLAYING' && allowsLowWater) {
        effects.push({ type: 'EMIT_POOL_LOW', remaining: event.remaining })
      }

      // 3. 池见底边沿（非空 → 空）
      if (empty && !state.poolWasEmpty) {
        // 合成失败把池掏空：不自动补货、不回卷，等待人工处理
        if (event.failedCount > 0) {
          return { state: next, effects }
        }

        effects.push({ type: 'EMIT_POOL_EMPTY' })

        // WRAPPING 二阶段见底：收尾道别也播完了 → 正式自动收播
        if (state.phase === 'WRAPPING') {
          effects.push({ type: 'CLEAR_WRAP_TIMER' })
          effects.push({ type: 'FINISH_PROGRAM', reason: 'auto_stop' })
          return { state: initialLiveFsmState(state.autoFillLimit), effects }
        }

        if (state.contentSource === 'infinite') {
          return { state: next, effects }
        }

        if (state.endMode === 'stop') {
          if (event.hasIncoming) return { state: next, effects }
          next = { ...next, phase: 'WRAPPING' }
          effects.push({ type: 'START_WRAP_UP', programId: state.programId })
          return { state: next, effects }
        }

        if (state.endMode === 'loop') {
          // 循环返场：有正在合成的新稿先等；否则无条件回卷重播（不受 autoFillBudget 限制，绝不叫 AI 补货）
          if (!event.hasIncoming) {
            effects.push({ type: 'REWIND_POOL' })
          }
          return { state: next, effects }
        }

        // endMode === 'forever'（边播边续写）
        if (event.atDraftCap || state.autoFillUsed >= state.autoFillLimit) {
          if (next.phase === 'PLAYING') {
            next = { ...next, phase: 'PAUSED', pauseReason: 'dry' }
            effects.push({ type: 'SET_AGENT_PAUSED', paused: true })
            effects.push({ type: 'STOP_PLAYBACK' })
            effects.push({
              type: 'NOTIFY_TIMELINE',
              text: '已达续写上限且暂无新内容，已自动暂停播报。'
            })
          }
          return { state: next, effects }
        }

        next = { ...next, autoFillUsed: state.autoFillUsed + 1 }
        effects.push({ type: 'AUTO_FILL', remaining: 0 })
        return { state: next, effects }
      }

      return { state: next, effects }
    }

    case 'WRAP_TIMEOUT': {
      if (state.phase !== 'WRAPPING') return { state, effects }
      effects.push({ type: 'CLEAR_WRAP_TIMER' })
      effects.push({ type: 'FINISH_PROGRAM', reason: 'auto_stop' })
      return { state: initialLiveFsmState(state.autoFillLimit), effects }
    }

    case 'STOP': {
      const wasLive = state.phase !== 'IDLE'
      effects.push({ type: 'CLEAR_WRAP_TIMER' })
      effects.push({ type: 'STOP_PLAYBACK' })
      if (wasLive) {
        effects.push({ type: 'FINISH_PROGRAM', reason: event.reason })
      }
      return { state: initialLiveFsmState(state.autoFillLimit), effects }
    }

    case 'PROJECT_SWITCHED': {
      effects.push({ type: 'CLEAR_WRAP_TIMER' })
      effects.push({ type: 'STOP_PLAYBACK' })
      return { state: initialLiveFsmState(state.autoFillLimit), effects }
    }
  }
}

import type { Program, SessionConfig } from '../../shared/types'
import type { ProgramPlaybackService } from './ProgramPlaybackService'

/**
 * 播出策略（V3 极简版）：彻底废除旧 pre/preparedPolicy，只留清晰两路：
 * - rollingPolicy：有底稿节目，整库装载 + 后台滚动合成；按 endMode 分流（loop 循环复用 / forever 边播边续写 / stop 播完收尾）
 * - infinitePolicy：纯即兴无底稿，只放行水位/动态触发器，由导演现场组织发言
 */

export type PoolEmptyAction = 'wrap-up' | 'reload' | 'grow' | 'wait' | 'ignore'

export interface BroadcastPolicy {
  load(program: Program): number
  kickSynthesis(program: Program): void
  poolEmptyAction(program: Program): PoolEmptyAction
  reload(program: Program): number
  shouldAutoWrite(program: Program): boolean
  readonly autoReloadOnReady: boolean
  readonly allowsPoolTriggers: boolean
}

function rollingPolicy(pb: ProgramPlaybackService, session: SessionConfig): BroadcastPolicy {
  return {
    autoReloadOnReady: true,
    allowsPoolTriggers: session.endMode === 'forever',
    load: (program) => pb.loadProgramDraftUnits(program.id),
    kickSynthesis: (program) => {
      void pb.kickSynthesis(program.id)
    },
    poolEmptyAction: (program) => {
      if (session.endMode === 'stop') {
        if (pb.hasIncomingDraftUnits(program.id)) return 'wait'
        return 'wrap-up'
      }
      if (session.endMode === 'forever') return 'grow'
      if (pb.hasIncomingDraftUnits(program.id)) return 'wait'
      return 'reload'
    },
    reload: (program) => pb.rewindPool() || pb.loadProgramDraftUnits(program.id),
    shouldAutoWrite: (program) => session.endMode === 'forever' && !pb.atDraftCap(program.id)
  }
}

function infinitePolicy(): BroadcastPolicy {
  return {
    autoReloadOnReady: false,
    allowsPoolTriggers: true,
    load: () => 0,
    kickSynthesis: () => undefined,
    poolEmptyAction: () => 'ignore',
    reload: () => 0,
    shouldAutoWrite: () => false
  }
}

export function policyFor(_program: Program, session: SessionConfig, pb: ProgramPlaybackService): BroadcastPolicy {
  if (session.contentSource === 'infinite') return infinitePolicy()
  return rollingPolicy(pb, session)
}

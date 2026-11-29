import assert from 'node:assert/strict'
import {
  initialLiveFsmState,
  isLivePhase,
  isPlaybackRunning,
  isSpeakingPaused,
  transitionLive,
  type LiveFsmEvent,
  type LiveFsmState
} from '../src/core/fsm/LiveFsm'

let passed = 0
let failed = 0

function test(name: string, fn: () => void): void {
  try {
    fn()
    console.log(`  ✓ ${name}`)
    passed += 1
  } catch (error) {
    console.error(`  ✗ ${name}:`, error instanceof Error ? error.message : String(error))
    failed += 1
  }
}

function step(state: LiveFsmState, event: LiveFsmEvent) {
  return transitionLive(state, event)
}

console.log('— LiveFsm 核心状态边界自检 —')

test('初始态为 IDLE 且不响应池快照', () => {
  const s0 = initialLiveFsmState()
  assert.equal(s0.phase, 'IDLE')
  assert.equal(isLivePhase(s0.phase), false)
  const r = step(s0, {
    type: 'POOL_SNAPSHOT',
    remaining: 0,
    failedCount: 0,
    hasIncoming: false,
    atDraftCap: false,
    lowWaterThreshold: 3
  })
  assert.equal(r.state.phase, 'IDLE')
  assert.equal(r.effects.length, 0)
})

test('循环返场（loop）：低水位不补货，连续 10 轮见底均稳定回卷（永不被预算锁死）', () => {
  let { state } = step(initialLiveFsmState(), {
    type: 'LAUNCH',
    programId: 'p1',
    endMode: 'loop',
    contentSource: 'script',
    loadedCount: 5,
    hasIncoming: false,
    lowWaterThreshold: 3
  })
  assert.equal(state.phase, 'PLAYING')

  for (let round = 1; round <= 10; round++) {
    // 降到低水位：绝不发 EMIT_POOL_LOW 或 AUTO_FILL
    const lowRes = step(state, {
      type: 'POOL_SNAPSHOT',
      remaining: 2,
      failedCount: 0,
      hasIncoming: false,
      atDraftCap: false,
      lowWaterThreshold: 3
    })
    assert.equal(lowRes.effects.some((e) => e.type === 'EMIT_POOL_LOW' || e.type === 'AUTO_FILL'), false)
    state = lowRes.state

    // 池见底：必定触发 REWIND_POOL，绝不触发 AUTO_FILL
    const emptyRes = step(state, {
      type: 'POOL_SNAPSHOT',
      remaining: 0,
      failedCount: 0,
      hasIncoming: false,
      atDraftCap: false,
      lowWaterThreshold: 3
    })
    assert.equal(emptyRes.effects.some((e) => e.type === 'REWIND_POOL'), true, `第 ${round} 轮应回卷`)
    assert.equal(emptyRes.effects.some((e) => e.type === 'AUTO_FILL'), false)
    assert.equal(emptyRes.state.autoFillUsed, 0)
    state = emptyRes.state

    // 回卷后重新变为 5 条
    state = step(state, {
      type: 'POOL_SNAPSHOT',
      remaining: 5,
      failedCount: 0,
      hasIncoming: false,
      atDraftCap: false,
      lowWaterThreshold: 3
    }).state
  }
})

test('边播边续写（forever）：低水位触发续写，见底按预算续写，超预算后自动 dry 暂停', () => {
  let { state } = step(initialLiveFsmState(2), {
    type: 'LAUNCH',
    programId: 'p1',
    endMode: 'forever',
    contentSource: 'script',
    loadedCount: 5,
    hasIncoming: false,
    lowWaterThreshold: 3
  })

  // 低水位发出 EMIT_POOL_LOW
  const low1 = step(state, {
    type: 'POOL_SNAPSHOT',
    remaining: 3,
    failedCount: 0,
    hasIncoming: false,
    atDraftCap: false,
    lowWaterThreshold: 3
  })
  assert.equal(low1.effects.some((e) => e.type === 'EMIT_POOL_LOW'), true)
  state = low1.state

  // 停留在低水位不重复发
  const low2 = step(state, {
    type: 'POOL_SNAPSHOT',
    remaining: 2,
    failedCount: 0,
    hasIncoming: false,
    atDraftCap: false,
    lowWaterThreshold: 3
  })
  assert.equal(low2.effects.some((e) => e.type === 'EMIT_POOL_LOW'), false)
  state = low2.state

  // 第 1 次见底 → AUTO_FILL (used=1)
  const e1 = step(state, {
    type: 'POOL_SNAPSHOT',
    remaining: 0,
    failedCount: 0,
    hasIncoming: false,
    atDraftCap: false,
    lowWaterThreshold: 3
  })
  assert.equal(e1.effects.some((e) => e.type === 'AUTO_FILL'), true)
  assert.equal(e1.state.autoFillUsed, 1)
  state = step(e1.state, {
    type: 'POOL_SNAPSHOT',
    remaining: 4,
    failedCount: 0,
    hasIncoming: false,
    atDraftCap: false,
    lowWaterThreshold: 3
  }).state

  // 第 2 次见底 → AUTO_FILL (used=2)
  const e2 = step(state, {
    type: 'POOL_SNAPSHOT',
    remaining: 0,
    failedCount: 0,
    hasIncoming: false,
    atDraftCap: false,
    lowWaterThreshold: 3
  })
  assert.equal(e2.effects.some((e) => e.type === 'AUTO_FILL'), true)
  assert.equal(e2.state.autoFillUsed, 2)
  state = step(e2.state, {
    type: 'POOL_SNAPSHOT',
    remaining: 2,
    failedCount: 0,
    hasIncoming: false,
    atDraftCap: false,
    lowWaterThreshold: 3
  }).state

  // 第 3 次见底 → 预算用满，停在 PAUSED(dry)
  const e3 = step(state, {
    type: 'POOL_SNAPSHOT',
    remaining: 0,
    failedCount: 0,
    hasIncoming: false,
    atDraftCap: false,
    lowWaterThreshold: 3
  })
  assert.equal(e3.state.phase, 'PAUSED')
  assert.equal(e3.state.pauseReason, 'dry')
  assert.equal(e3.effects.some((e) => e.type === 'AUTO_FILL'), false)

  // 有新内容进池 → 自动从 dry 恢复 PLAYING
  const revived = step(e3.state, {
    type: 'POOL_SNAPSHOT',
    remaining: 3,
    failedCount: 0,
    hasIncoming: false,
    atDraftCap: false,
    lowWaterThreshold: 3
  })
  assert.equal(revived.state.phase, 'PLAYING')
  assert.equal(revived.effects.some((e) => e.type === 'START_PLAYBACK'), true)
})

test('一遍播完（stop）：二阶段收播（先 WRAPPING 道别，再见底自动 FINISH_PROGRAM）', () => {
  let { state } = step(initialLiveFsmState(), {
    type: 'LAUNCH',
    programId: 'p1',
    endMode: 'stop',
    contentSource: 'script',
    loadedCount: 2,
    hasIncoming: false,
    lowWaterThreshold: 3
  })
  // 首次见底 → 进入 WRAPPING
  const w1 = step(state, {
    type: 'POOL_SNAPSHOT',
    remaining: 0,
    failedCount: 0,
    hasIncoming: false,
    atDraftCap: false,
    lowWaterThreshold: 3
  })
  assert.equal(w1.state.phase, 'WRAPPING')
  assert.equal(w1.effects.some((e) => e.type === 'START_WRAP_UP'), true)

  // 导演说出 1 句道别
  state = step(w1.state, {
    type: 'POOL_SNAPSHOT',
    remaining: 1,
    failedCount: 0,
    hasIncoming: false,
    atDraftCap: false,
    lowWaterThreshold: 3
  }).state

  // 道别播完再次见底 → 正式收播回 IDLE
  const w2 = step(state, {
    type: 'POOL_SNAPSHOT',
    remaining: 0,
    failedCount: 0,
    hasIncoming: false,
    atDraftCap: false,
    lowWaterThreshold: 3
  })
  assert.equal(w2.state.phase, 'IDLE')
  assert.equal(
    w2.effects.some((e) => e.type === 'FINISH_PROGRAM' && e.reason === 'auto_stop'),
    true
  )
})

test('真人接管（PTT）：手动暂停时按住再松开，绝不误恢复播报', () => {
  let { state } = step(initialLiveFsmState(), {
    type: 'LAUNCH',
    programId: 'p1',
    endMode: 'loop',
    contentSource: 'script',
    loadedCount: 4,
    hasIncoming: false,
    lowWaterThreshold: 3
  })
  // 先手动暂停
  state = step(state, { type: 'PAUSE', reason: 'manual' }).state
  assert.equal(state.phase, 'PAUSED')
  assert.equal(isSpeakingPaused(state), true)

  // 手动暂停期间来新内容：绝不自动恢复
  const stillPaused = step(state, {
    type: 'POOL_SNAPSHOT',
    remaining: 5,
    failedCount: 0,
    hasIncoming: false,
    atDraftCap: false,
    lowWaterThreshold: 3
  })
  assert.equal(stillPaused.state.phase, 'PAUSED')
  assert.equal(stillPaused.effects.some((e) => e.type === 'START_PLAYBACK'), false)

  // 按住空格接管再松开 → 必须保持 PAUSED(manual)
  const pttDown = step(stillPaused.state, { type: 'PTT_DOWN' })
  assert.equal(pttDown.state.phase, 'PTT_HOLD')
  const pttUp = step(pttDown.state, { type: 'PTT_UP' })
  assert.equal(pttUp.state.phase, 'PAUSED')
  assert.equal(pttUp.state.pauseReason, 'manual')
  assert.equal(pttUp.effects.some((e) => e.type === 'START_PLAYBACK'), false)
})

test('真人接管（PTT）：播放中按住暂停、松开自动恢复 PLAYING', () => {
  let { state } = step(initialLiveFsmState(), {
    type: 'LAUNCH',
    programId: 'p1',
    endMode: 'loop',
    contentSource: 'script',
    loadedCount: 4,
    hasIncoming: false,
    lowWaterThreshold: 3
  })
  const d = step(state, { type: 'PTT_DOWN' })
  assert.equal(d.state.phase, 'PTT_HOLD')
  assert.equal(isPlaybackRunning(d.state), false)
  assert.equal(d.effects.some((e) => e.type === 'STOP_PLAYBACK'), true)

  const u = step(d.state, { type: 'PTT_UP' })
  assert.equal(u.state.phase, 'PLAYING')
  assert.equal(isPlaybackRunning(u.state), true)
  assert.equal(u.effects.some((e) => e.type === 'START_PLAYBACK'), true)
})

test('空稿开播：forever 立即进 PLAYING 并触发 low_water；loop 无待合成稿自动进 PAUSED(dry)', () => {
  const f = step(initialLiveFsmState(), {
    type: 'LAUNCH',
    programId: 'p1',
    endMode: 'forever',
    contentSource: 'script',
    loadedCount: 0,
    hasIncoming: false,
    lowWaterThreshold: 3
  })
  assert.equal(f.state.phase, 'PLAYING')
  assert.equal(f.effects.some((e) => e.type === 'EMIT_POOL_LOW'), true)

  const l = step(initialLiveFsmState(), {
    type: 'LAUNCH',
    programId: 'p1',
    endMode: 'loop',
    contentSource: 'script',
    loadedCount: 0,
    hasIncoming: false,
    lowWaterThreshold: 3
  })
  assert.equal(l.state.phase, 'PAUSED')
  assert.equal(l.state.pauseReason, 'dry')
})

test('合成失败掏空池时绝不触发补货或回卷', () => {
  let { state } = step(initialLiveFsmState(), {
    type: 'LAUNCH',
    programId: 'p1',
    endMode: 'forever',
    contentSource: 'script',
    loadedCount: 2,
    hasIncoming: false,
    lowWaterThreshold: 3
  })
  const res = step(state, {
    type: 'POOL_SNAPSHOT',
    remaining: 0,
    failedCount: 2,
    hasIncoming: false,
    atDraftCap: false,
    lowWaterThreshold: 3
  })
  assert.equal(res.effects.length, 0)
})

console.log(`\n结果：${passed} 通过 / ${failed} 失败`)
if (failed > 0) process.exit(1)

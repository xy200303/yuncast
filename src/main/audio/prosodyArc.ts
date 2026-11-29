import { stripSpeechTags } from '../../shared/speechTags'
import type { PoolLane } from '../../shared/types'

/**
 * 真人宏观能量弧线与标点语义呼吸模型（纯确定性/自然对数正态抖动，零外部调用、零缓存击穿）：
 *
 * 1. computeEnergyArcRate：按桥段戏剧功能（hook/story/math/punchline/cta/closer）施加
 *    极克制的生理能量起伏（0.96 ~ 1.05），用条目 id 确定性微偏置取代随机数，100% 保持 TTS 缓存命中。
 * 2. computeTurnCadenceMs：根据上一段末尾语义标点（设问 ？ 留白给大脑反应、悬念 … 拉张力、逗号顺承紧接）
 *    与话轮切换状态动态计算段间换气，彻底消除 30 分钟匀速节拍器感。
 * 3. shouldPrependInhale：判断当前段是否应在首字前垫入 -30.5dBFS 自然微吸气。
 */

/**
 * 单段语速守恒铁律（Neural Vocoder Native Speed Rule）：
 * 现代端到端语音大模型（Seed-TTS 2.0 / MiniMax 2.8 / Qwen3-TTS / ElevenLabs / Fish S2）内部已根据标点与语义
 * 自适应生成最自然的神经韵律；外部一旦传非 1.0 的 rate/speech_rate，部分后端会触发 DSP WSOLA 时域硬拉伸产生相位发虚。
 * 因此：未显式指定语速时严格返回 undefined（保持 1.0x 原生采样甜点），快慢起伏完全由文本标点、instruction 与段间呼吸驱动！
 */
export function computeEnergyArcRate(input: {
  id: string
  bitType?: string
  explicitRate?: number
}): number | undefined {
  if (input.explicitRate !== undefined && Number.isFinite(input.explicitRate)) {
    return input.explicitRate
  }
  return undefined
}

/** 近似人类反应/换气时间的偏态自然随机（比均匀随机更贴近真人神经肌肉节律） */
function humanLogJitter(medianMs: number, spread = 0.22, rand = Math.random): number {
  const u1 = Math.max(1e-4, Math.min(0.9999, rand()))
  const u2 = Math.max(1e-4, Math.min(0.9999, rand()))
  const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2)
  const clampedZ = Math.max(-1.8, Math.min(2.1, z))
  return Math.max(0, Math.round(medianMs * Math.exp(clampedZ * spread)))
}

export interface TurnCadenceInput {
  text: string
  bitType?: string
  explicitPauseMs?: number
  speakerSwitched: boolean
  lane: PoolLane
  /** 上一段已通过 overlap 槽交叠收尾：本轮无需再额外留白，直接 0ms 抢入 */
  tailOverlapped?: boolean
  /** 下一条是急事（interrupt / next）：0ms 立即放行 */
  nextIsUrgent?: boolean
  rand?: () => number
}

/**
 * 计算段与段之间的自然换气/反应留白毫秒数：
 * - 设问句（？/?）结尾：留白 ~600ms，给听众大脑产生共鸣反应；
 * - 悬念省略号/破折号（…/—）：留白 ~520ms，制造话里有话的张力；
 * - 感叹句（！/!）：紧凑 ~200ms，维持情绪推进感；
 * - 逗号未完句（，/,）：顺口 ~140ms 一气呵成；
 * - 双人换角色：若未负间隔抢话，问句后给 ~135ms 听懂反应，陈述句给 ~55ms 顺口接话。
 */
export function computeTurnCadenceMs(input: TurnCadenceInput): number {
  if (input.tailOverlapped || input.nextIsUrgent) return 0
  const rand = input.rand ?? Math.random

  const explicit = input.explicitPauseMs ?? 0
  if (explicit > 0) {
    return humanLogJitter(explicit, 0.14, rand)
  }

  const plain = stripSpeechTags(input.text).trim()
  const tail = plain.slice(-2)
  const endsQuestion = /[？?][」”"'\s]*$/.test(tail)
  const endsSuspense = /(?:…|\.{2,}|—)[」”"'\s]*$/.test(plain.slice(-4))
  const endsExclaim = /[！!][」”"'\s]*$/.test(tail)
  const endsComma = /[，,、][」”"'\s]*$/.test(tail)

  if (input.speakerSwitched) {
    // 搭档回主讲的问句：给极短 ~135ms「听进去再接茬」的真实人类反应时延；普通接话 ~55ms 紧咬
    return endsQuestion ? humanLogJitter(135, 0.20, rand) : humanLogJitter(55, 0.25, rand)
  }

  if (input.lane !== 'normal' && input.lane !== 'filler') {
    return humanLogJitter(95, 0.18, rand)
  }

  if (input.bitType === 'transition') return humanLogJitter(460, 0.16, rand)
  if (endsQuestion) return humanLogJitter(450, 0.16, rand)
  if (endsSuspense) return humanLogJitter(350, 0.16, rand)
  if (endsExclaim) return humanLogJitter(165, 0.16, rand)
  if (endsComma) return humanLogJitter(110, 0.15, rand)

  return humanLogJitter(195, 0.18, rand)
}

/**
 * 判断该段起播前是否应垫入极轻自然吸气起音（-30.5dBFS）：
 * - 断点续播（offsetSec > 0）不加；
 * - 开头已显式写了 <fx>吸气/叹气/轻笑</fx> 不重复加；
 * - 较长段落（≥32 字）或换人接长话（≥18 字）时自动开启，消除 TTS 第一个字硬蹦感。
 */
export function shouldPrependInhale(
  text: string,
  speakerSwitched: boolean,
  offsetSec = 0
): boolean {
  if (offsetSec > 0) return false
  const trimmed = text.trim()
  if (/^<(?:fx|cot)\b/i.test(trimmed) && /^<fx>\s*(?:吸气|叹气|轻笑|笑)/i.test(trimmed)) {
    return false
  }
  const plainLen = stripSpeechTags(trimmed).replace(/\s+/g, '').length
  if (plainLen >= 32) return true
  if (speakerSwitched && plainLen >= 18) return true
  return false
}

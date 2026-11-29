import type { AcousticProfile } from '../../shared/types'

/**
 * 实时流式人声声学精修与自然起音微吸气合成（48kHz / s16le / 单声道）：
 *
 * 1. RealtimeVoiceDsp：对齐 voicePolish.ts 的三档收音质感（live_mic / podcast / raw），
 *    让实时流式回弹幕（TtsStreamService → beginStream）与预合成落盘底稿拥有完全一致的
 *    近讲频响、14ms 微空间早反射、响度电平与防削波限幅，彻底消除「插播像换了一支麦」的割裂感。
 * 2. generateNaturalInhalePcm：双共振峰声道滤波（F1≈540Hz / F2≈1680Hz）合成极克制的
 *    真人张嘴微吸气起音（峰值约 -30.5 dBFS + 20ms 声门闭合微留白），抹平 TTS 首字 0ms 硬蹦感。
 */

const SAMPLE_RATE = 48000
const BYTES_PER_SAMPLE = 2

interface Biquad {
  b0: number
  b1: number
  b2: number
  a1: number
  a2: number
  z1: number
  z2: number
}

function makeHighpass(fc: number, q = Math.SQRT1_2, fs = SAMPLE_RATE): Biquad {
  const w0 = (2 * Math.PI * fc) / fs
  const cosw = Math.cos(w0)
  const alpha = Math.sin(w0) / (2 * q)
  const a0 = 1 + alpha
  return {
    b0: (1 + cosw) / 2 / a0,
    b1: -(1 + cosw) / a0,
    b2: (1 + cosw) / 2 / a0,
    a1: (-2 * cosw) / a0,
    a2: (1 - alpha) / a0,
    z1: 0,
    z2: 0
  }
}

function makeLowpass(fc: number, q = Math.SQRT1_2, fs = SAMPLE_RATE): Biquad {
  const w0 = (2 * Math.PI * fc) / fs
  const cosw = Math.cos(w0)
  const alpha = Math.sin(w0) / (2 * q)
  const a0 = 1 + alpha
  return {
    b0: (1 - cosw) / 2 / a0,
    b1: (1 - cosw) / a0,
    b2: (1 - cosw) / 2 / a0,
    a1: (-2 * cosw) / a0,
    a2: (1 - alpha) / a0,
    z1: 0,
    z2: 0
  }
}

function makeBandpass(fc: number, q: number, fs = SAMPLE_RATE): Biquad {
  const w0 = (2 * Math.PI * fc) / fs
  const cosw = Math.cos(w0)
  const sinw = Math.sin(w0)
  const alpha = sinw / (2 * q)
  const a0 = 1 + alpha
  return {
    b0: alpha / a0,
    b1: 0,
    b2: -alpha / a0,
    a1: (-2 * cosw) / a0,
    a2: (1 - alpha) / a0,
    z1: 0,
    z2: 0
  }
}

function makePeaking(fc: number, q: number, gainDb: number, fs = SAMPLE_RATE): Biquad {
  const A = 10 ** (gainDb / 40)
  const w0 = (2 * Math.PI * fc) / fs
  const cosw = Math.cos(w0)
  const alpha = Math.sin(w0) / (2 * q)
  const a0 = 1 + alpha / A
  return {
    b0: (1 + alpha * A) / a0,
    b1: (-2 * cosw) / a0,
    b2: (1 - alpha * A) / a0,
    a1: (-2 * cosw) / a0,
    a2: (1 - alpha / A) / a0,
    z1: 0,
    z2: 0
  }
}

function stepBiquad(f: Biquad, x: number): number {
  const y = f.b0 * x + f.z1
  f.z1 = f.b1 * x - f.a1 * y + f.z2
  f.z2 = f.b2 * x - f.a2 * y
  return y
}

function softLimit(x: number, ceiling = 0.90): number {
  const knee = ceiling * 0.85
  const abs = Math.abs(x)
  if (abs <= knee) return x
  const sign = x < 0 ? -1 : 1
  const span = ceiling - knee
  return sign * (knee + span * Math.tanh((abs - knee) / Math.max(0.001, span)))
}

function clamp16(v: number): number {
  return v < -32768 ? -32768 : v > 32767 ? 32767 : Math.round(v)
}

export class RealtimeVoiceDsp {
  private readonly filters: Biquad[]
  private readonly targetRmsDb: number
  private readonly compThresholdDb: number
  private readonly compRatio: number
  private readonly attackCoeff: number
  private readonly releaseCoeff: number

  private estSpeechDb: number
  private currentAutoGain = 1
  private envLin = 0
  private processedSamples = 0
  private readonly fadeInSamples = Math.round(SAMPLE_RATE * 0.010)

  constructor(private readonly profile: AcousticProfile) {
    this.targetRmsDb = profile === 'live_mic' ? -18.0 : -18.5
    this.estSpeechDb = this.targetRmsDb
    this.compThresholdDb = profile === 'live_mic' ? -17.0 : -19.0
    this.compRatio = profile === 'live_mic' ? 1.5 : 1.4
    this.attackCoeff = Math.exp(-1 / (SAMPLE_RATE * (profile === 'live_mic' ? 0.022 : 0.025)))
    this.releaseCoeff = Math.exp(-1 / (SAMPLE_RATE * (profile === 'live_mic' ? 0.15 : 0.16)))

    if (profile === 'live_mic') {
      // 与透明母带版 voicePolish.ts 1:1 对齐：保留全频空气感，仅做超低频清理与窄带齿音柔化，不加低通和梳状回声
      this.filters = [
        makeHighpass(70),
        makePeaking(165, 1.4, 0.6),
        makePeaking(2800, 1.2, 0.4),
        makePeaking(7200, 3.2, -1.2)
      ]
    } else if (profile === 'podcast') {
      this.filters = [
        makeHighpass(65),
        makePeaking(155, 1.4, 0.5),
        makePeaking(7200, 3.2, -1.0)
      ]
    } else {
      this.filters = []
    }
  }

  /** 对一块 48kHz 单声道 s16le PCM 执行实时母带级精修，返回新 Buffer */
  process(pcm48k: Buffer): Buffer {
    const sampleCount = Math.floor(pcm48k.length / BYTES_PER_SAMPLE)
    if (sampleCount === 0) return pcm48k
    const out = Buffer.allocUnsafe(sampleCount * BYTES_PER_SAMPLE)

    if (this.profile === 'raw') {
      for (let i = 0; i < sampleCount; i++) {
        let x = pcm48k.readInt16LE(i * BYTES_PER_SAMPLE) / 32768
        if (this.processedSamples < this.fadeInSamples) {
          x *= this.processedSamples / this.fadeInSamples
        }
        this.processedSamples += 1
        out.writeInt16LE(clamp16(x * 32767), i * BYTES_PER_SAMPLE)
      }
      return out
    }

    // 统计本块有效人声 RMS（忽略 < -45 dBFS 的气口静音，防止换气处增益抽吸拉底噪）
    let sumSq = 0
    let activeCount = 0
    for (let i = 0; i < sampleCount; i++) {
      const s = pcm48k.readInt16LE(i * BYTES_PER_SAMPLE) / 32768
      const sq = s * s
      if (sq > 3.16e-5) {
        sumSq += sq
        activeCount += 1
      }
    }
    if (activeCount >= Math.min(240, sampleCount >> 2)) {
      const blockDb = 10 * Math.log10(Math.max(1e-8, sumSq / activeCount))
      if (blockDb > -46 && blockDb < -2) {
        this.estSpeechDb = this.estSpeechDb * 0.78 + blockDb * 0.22
      }
    }
    const desiredGainDb = Math.max(-7, Math.min(5.5, this.targetRmsDb - this.estSpeechDb))
    const targetAutoGain = 10 ** (desiredGainDb / 20)

    for (let i = 0; i < sampleCount; i++) {
      let x = pcm48k.readInt16LE(i * BYTES_PER_SAMPLE) / 32768

      // 1. 首帧 12ms 防咔哒微淡入
      if (this.processedSamples < this.fadeInSamples) {
        x *= this.processedSamples / this.fadeInSamples
      }
      this.processedSamples += 1

      // 2. 透明频响微塑形（保留 16kHz+ 原生高频空气感，无梳状延迟回声）
      for (let f = 0; f < this.filters.length; f++) {
        x = stepBiquad(this.filters[f], x)
      }

      // 3. 平滑响度对齐（无抽吸缓变）
      this.currentAutoGain += (targetAutoGain - this.currentAutoGain) * 0.0015
      x *= this.currentAutoGain

      // 4. 轻柔人声动态胶合 + 0.94 软膝防炸麦限幅
      const absX = Math.abs(x)
      const coeff = absX > this.envLin ? this.attackCoeff : this.releaseCoeff
      this.envLin = coeff * this.envLin + (1 - coeff) * absX
      if (this.envLin > 1e-5) {
        const envDb = 20 * Math.log10(this.envLin)
        if (envDb > this.compThresholdDb) {
          const reduceDb = (envDb - this.compThresholdDb) * (1 - 1 / this.compRatio)
          x *= 10 ** (-reduceDb / 20)
        }
      }

      x = softLimit(x, 0.94)
      out.writeInt16LE(clamp16(x * 32767), i * BYTES_PER_SAMPLE)
    }

    return out
  }
}

let breathCounter = 1

/**
 * 合成一段 48kHz 单声道自然起音微吸气（默认 92ms 声道共振气流 + 20ms 声门闭合微留白）：
 * 峰值控制在 -30.5 dBFS 左右，不产生白噪嘶声，专门消除长句或换人起音时 TTS 首字 0ms 硬蹦的数字感。
 */
export function generateNaturalInhalePcm(opts: {
  breathMs?: number
  gapMs?: number
  peakDb?: number
  seed?: number
} = {}): Buffer {
  const breathSamples = Math.max(480, Math.round(SAMPLE_RATE * ((opts.breathMs ?? 92) / 1000)))
  const gapSamples = Math.max(0, Math.round(SAMPLE_RATE * ((opts.gapMs ?? 20) / 1000)))
  const totalSamples = breathSamples + gapSamples
  const peakAmp = 10 ** ((opts.peakDb ?? -30.5) / 20)

  const f1 = makeBandpass(540, 2.1, SAMPLE_RATE)
  const f2 = makeBandpass(1680, 2.6, SAMPLE_RATE)
  const lp = makeLowpass(3400, 0.707, SAMPLE_RATE)

  let rng = ((opts.seed ?? Math.imul(breathCounter++, 0x9e3779b1)) >>> 0) || 0x2468ace1
  const raw = new Float32Array(breathSamples)
  let maxAbs = 1e-6

  for (let i = 0; i < breathSamples; i++) {
    rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0
    const white = rng / 0x80000000 - 1
    // 双共振峰口腔气流建模
    let y = stepBiquad(f1, white) * 0.62 + stepBiquad(f2, white) * 0.38
    y = stepBiquad(lp, y)

    // 非对称自然吸气包络：前 38% 平滑吸起，后 62% 柔和收进声门闭合
    const t = i / breathSamples
    const env =
      t < 0.38
        ? 0.5 - 0.5 * Math.cos((Math.PI * t) / 0.38)
        : 0.5 + 0.5 * Math.cos((Math.PI * (t - 0.38)) / 0.62)

    const shaped = y * env
    raw[i] = shaped
    const a = Math.abs(shaped)
    if (a > maxAbs) maxAbs = a
  }

  const out = Buffer.alloc(totalSamples * BYTES_PER_SAMPLE)
  const scale = (peakAmp / maxAbs) * 32767
  for (let i = 0; i < breathSamples; i++) {
    out.writeInt16LE(clamp16(raw[i] * scale), i * BYTES_PER_SAMPLE)
  }
  return out
}

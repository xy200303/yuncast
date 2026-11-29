import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export type AmbiencePresetId = 'showroom' | 'commerce_groove' | 'warm_studio'

export interface AmbiencePresetMeta {
  id: AmbiencePresetId
  label: string
  hint: string
  defaultVolume: number
}

export const AMBIENCE_PRESETS: readonly AmbiencePresetMeta[] = [
  {
    id: 'showroom',
    label: '门店/展厅实景声床',
    hint: '对标 4S 店/本地生活实录：远场空间漫反射底声，彻底消除句间数字死寂',
    defaultVolume: 0.28
  },
  {
    id: 'commerce_groove',
    label: '轻快带货暖场垫音',
    hint: '对标带货/获客直播间：柔和中低频和弦律动，人声开口自动闪避不抢词',
    defaultVolume: 0.24
  },
  {
    id: 'warm_studio',
    label: '直播间自然空气底声',
    hint: '纯净室内近讲空气层，填平段落接缝且不带音乐旋律',
    defaultVolume: 0.22
  }
]

const SAMPLE_RATE = 48_000

function writeMonoWav(filePath: string, samples: Int16Array): void {
  const dataBytes = samples.byteLength
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + dataBytes, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20) // PCM
  header.writeUInt16LE(1, 22) // Mono
  header.writeUInt32LE(SAMPLE_RATE, 24)
  header.writeUInt32LE(SAMPLE_RATE * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(dataBytes, 40)
  const pcmBuf = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength)
  writeFileSync(filePath, Buffer.concat([header, pcmBuf]))
}

/** 二阶带通谐振器（用于塑造远场人声漫反射共振峰与温暖电钢滤波，天然避让 2k~4kHz 主播咬字频段） */
function makeBandpass(fc: number, q: number): (x: number) => number {
  const w0 = (2 * Math.PI * fc) / SAMPLE_RATE
  const sinW = Math.sin(w0)
  const cosW = Math.cos(w0)
  const alpha = sinW / (2 * q)
  const b0 = alpha
  const b1 = 0
  const b2 = -alpha
  const a0 = 1 + alpha
  const a1 = -2 * cosW
  const a2 = 1 - alpha
  const nb0 = b0 / a0
  const nb1 = b1 / a0
  const nb2 = b2 / a0
  const na1 = a1 / a0
  const na2 = a2 / a0
  let x1 = 0,
    x2 = 0,
    y1 = 0,
    y2 = 0
  return (x: number) => {
    const y = nb0 * x + nb1 * x1 + nb2 * x2 - na1 * y1 - na2 * y2
    x2 = x1
    x1 = x
    y2 = y1
    y1 = y
    return y
  }
}

/** 确定性伪随机高斯噪声，确保文件哈希稳定且无周期咔哒 */
function createRng(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return (s / 0xffffffff) * 2 - 1
  }
}

/** 首尾 1.5 秒余弦交叉淡化实现无缝循环（零接缝咔哒） */
function makeSeamlessLoop(raw: Float32Array, crossfadeSamples: number): Int16Array {
  const n = raw.length - crossfadeSamples
  const out = new Int16Array(n)
  for (let i = 0; i < n; i++) {
    let v = raw[i]
    if (i < crossfadeSamples) {
      const theta = (i / crossfadeSamples) * (Math.PI / 2)
      const fadeIn = Math.sin(theta)
      const fadeOut = Math.cos(theta)
      v = raw[i] * fadeIn + raw[n + i] * fadeOut
    }
    const clamped = Math.max(-0.95, Math.min(0.95, v))
    out[i] = Math.round(clamped * 32767)
  }
  return out
}

function renderPresetPcm(preset: AmbiencePresetId): Int16Array {
  const loopSec = 16 // 4 拍×4 小节（精确对齐 90 BPM 律动循环）
  const crossSec = 1.5
  const totalSamples = Math.floor((loopSec + crossSec) * SAMPLE_RATE)
  const crossSamples = Math.floor(crossSec * SAMPLE_RATE)
  const buf = new Float32Array(totalSamples)
  const rng = createRng(preset === 'showroom' ? 10801 : preset === 'commerce_groove' ? 20802 : 30803)

  if (preset === 'warm_studio') {
    const lowRoom = makeBandpass(145, 0.8)
    const warmAir = makeBandpass(420, 0.7)
    let brown = 0
    for (let i = 0; i < totalSamples; i++) {
      const w = rng()
      brown = (brown + 0.02 * w) / 1.02
      const slowBreath = 0.88 + 0.12 * Math.sin((2 * Math.PI * i) / (SAMPLE_RATE * 5.33))
      buf[i] = (brown * 0.055 + lowRoom(w) * 0.018 + warmAir(w) * 0.009) * slowBreath
    }
    return makeSeamlessLoop(buf, crossSamples)
  }

  if (preset === 'showroom') {
    // 模拟真实展厅/门店空间底声：室内低频空气驻波 + 三层远场非可懂漫反射交谈能量包络（严格避开 1.8k~4kHz 主播清晰度区）
    const roomBody = makeBandpass(160, 0.75)
    const murmurA = makeBandpass(340, 2.2)
    const murmurB = makeBandpass(520, 2.6)
    const murmurC = makeBandpass(780, 3.0)
    let brown = 0
    for (let i = 0; i < totalSamples; i++) {
      const t = i / SAMPLE_RATE
      const w = rng()
      brown = (brown + 0.022 * w) / 1.022
      // 非周期慢包络模拟远处顾客走动与低声交谈能量起伏（不含任何清晰字词，不干扰听众注意力）
      const envA = Math.max(0, Math.sin(2 * Math.PI * 0.43 * t) * Math.sin(2 * Math.PI * 1.7 * t + 0.5))
      const envB = Math.max(0, Math.sin(2 * Math.PI * 0.31 * t + 1.4) * Math.sin(2 * Math.PI * 2.1 * t))
      const envC = Math.max(0, Math.sin(2 * Math.PI * 0.19 * t + 2.6) * Math.sin(2 * Math.PI * 1.3 * t + 1.1))
      const ambience = brown * 0.05 + roomBody(w) * 0.025
      const crowdMurmur = murmurA(w) * envA * 0.055 + murmurB(w) * envB * 0.042 + murmurC(w) * envC * 0.024
      buf[i] = ambience + crowdMurmur
    }
    return makeSeamlessLoop(buf, crossSamples)
  }

  // commerce_groove：90 BPM（每小节 2.6667s，6 小节 = 16s 完美闭环）温暖电钢琴柔和律动垫音（频率集中在 130~950Hz，绝不掩盖人声齿音）
  const chords = [
    [174.61, 220.0, 261.63, 329.63], // Fmaj7
    [164.81, 196.0, 246.94, 293.66], // Em7
    [146.83, 174.61, 220.0, 261.63], // Dm7
    [196.0, 246.94, 293.66, 329.63] // G6/9
  ]
  const barSec = 4.0 // 4 小节 × 4.0s = 16.0s 精确无缝循环
  const warmLp = makeBandpass(460, 0.65)
  let brown = 0
  for (let i = 0; i < totalSamples; i++) {
    const t = i / SAMPLE_RATE
    const barIdx = Math.floor(t / barSec) % chords.length
    const barPos = t % barSec
    const beatPos = t % (barSec / 4)
    const chord = chords[barIdx]

    // 柔和 Rhodes 电钢包络（每小节轻拂和弦 + 每拍极轻脉冲）
    const padEnv = Math.exp(-barPos * 0.65) * Math.min(1, barPos / 0.04)
    const pulseEnv = Math.exp(-beatPos * 4.5) * Math.min(1, beatPos / 0.015) * 0.28
    let tone = 0
    for (let k = 0; k < chord.length; k++) {
      const f = chord[k]
      tone += Math.sin(2 * Math.PI * f * t) * (0.42 - k * 0.06)
      tone += Math.sin(2 * Math.PI * f * 2 * t) * 0.06 * padEnv
    }
    const w = rng()
    brown = (brown + 0.02 * w) / 1.02
    buf[i] = tone * (padEnv * 0.055 + pulseEnv * 0.035) + warmLp(w) * pulseEnv * 0.018 + brown * 0.022
  }
  return makeSeamlessLoop(buf, crossSamples)
}

/** 确保指定内置直播声床 WAV 已落盘（首调毫秒级生成，后续直接命中本地文件） */
export function ensureAmbiencePresetFile(baseDir: string, presetId: AmbiencePresetId): string {
  const dir = join(baseDir, 'ambience-v1')
  mkdirSync(dir, { recursive: true })
  const filePath = join(dir, `${presetId}.wav`)
  if (!existsSync(filePath)) {
    writeMonoWav(filePath, renderPresetPcm(presetId))
  }
  return filePath
}

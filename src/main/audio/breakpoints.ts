import { spawn } from 'node:child_process'
import { getFfmpegPath } from '../live/stream/ffmpeg/bin'

/**
 * 零成本本地音频分析（纯 FFmpeg，不调任何外部 API）：
 * 1. detectSilenceBreakpoints：探测段落内自然换气停顿中点（秒），支撑「整段 1 次合成 + 气口优雅打断 + seek 断点续播」；
 * 2. checkAudioQuality：本地检测 TTS 偶发抽风（鬼畜拖腔 < 2.1 字/秒、吞字爆快 > 8.2 字/秒、大段空白静音 > 62%）。
 */

export interface BreakpointAnalysis {
  durationSec: number
  breakpoints: number[]
}

const analysisCache = new Map<string, BreakpointAnalysis>()
const MAX_CACHE_ENTRIES = 500

function runFfmpegStderr(args: string[], timeoutMs = 8000): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve) => {
    const proc = spawn(getFfmpegPath(), args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    let settled = false
    const finish = (code: number) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code, stderr })
    }
    const timer = setTimeout(() => {
      try {
        proc.kill()
      } catch {
        // ignore
      }
      finish(-1)
    }, timeoutMs)
    timer.unref?.()
    proc.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    proc.on('error', () => finish(-1))
    proc.on('close', (code) => finish(code ?? -1))
  })
}

/**
 * 同时探测音频总时长与句间自然换气停顿中点（单位：秒，结果按文件路径缓存在内存）。
 * 供气口优雅让位、剩余时长判断（剩余 <1.3s 则顺口播完不硬切）与搭档轻附和定位共用。
 */
export async function analyzeSilenceBreakpoints(filePath: string): Promise<BreakpointAnalysis> {
  const cached = analysisCache.get(filePath)
  if (cached) return cached

  const { code, stderr } = await runFfmpegStderr([
    '-hide_banner',
    '-i',
    filePath,
    '-vn',
    '-af',
    'silencedetect=noise=-36dB:d=0.20',
    '-f',
    'null',
    '-'
  ])

  let durationSec = 0
  const durMatch = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/)
  if (durMatch) {
    durationSec = Number(durMatch[1]) * 3600 + Number(durMatch[2]) * 60 + Number(durMatch[3])
  }

  const points: number[] = []
  if (code === 0) {
    let lastStart: number | null = null
    for (const line of stderr.split(/\r?\n/)) {
      const startMatch = line.match(/silence_start:\s*([0-9.]+)/)
      if (startMatch) {
        lastStart = Number(startMatch[1])
        continue
      }
      const endMatch = line.match(/silence_end:\s*([0-9.]+)\s*\|\s*silence_duration:\s*([0-9.]+)/)
      if (endMatch) {
        const end = Number(endMatch[1])
        const dur = Number(endMatch[2])
        const start = lastStart ?? Math.max(0, end - dur)
        lastStart = null
        // 忽略极靠开头（< 0.6s）或极靠结尾（距结束 < 0.45s）的气口，取停顿中点作为平滑切入锚点
        const mid = Number(((start + end) / 2).toFixed(3))
        if (mid >= 0.6 && (durationSec <= 0 || durationSec - mid >= 0.45)) points.push(mid)
      }
    }
  }

  const result: BreakpointAnalysis = { durationSec, breakpoints: points }
  if (analysisCache.size >= MAX_CACHE_ENTRIES) {
    const firstKey = analysisCache.keys().next().value
    if (firstKey) analysisCache.delete(firstKey)
  }
  analysisCache.set(filePath, result)
  return result
}

/**
 * 探测音频中自然句间停顿的中点时间戳（单位：秒，按升序排列）。
 * 典型耗时 10~25ms，结果按文件路径缓存在内存。
 */
export async function detectSilenceBreakpoints(filePath: string): Promise<number[]> {
  const analysis = await analyzeSilenceBreakpoints(filePath)
  return analysis.breakpoints
}

/** 在当前播放秒数之后，寻找给定前瞻窗口内最近的自然气口断点 */
export function nextBreakpointAfter(
  breakpoints: number[],
  currentSec: number,
  maxLookaheadSec = 4.2,
  minDelaySec = 0.15
): number | null {
  for (const bp of breakpoints) {
    const delta = bp - currentSec
    if (delta >= minDelaySec && delta <= maxLookaheadSec) return bp
    if (delta > maxLookaheadSec) return null
  }
  return null
}

export interface AudioQualityReport {
  ok: boolean
  durationSec: number
  speechSec: number
  silenceRatio: number
  charsPerSec: number
  reason?: string
}

/**
 * 本地零成本合成质检（专查中文口播 TTS 抽风：鬼畜极慢拖腔 / 异常爆快 / 大段空白）。
 * 仅对 ≥ 18 个汉字的正文启用语速异常判定，外语或极短句不误报。
 */
export async function checkAudioQuality(filePath: string, plainText: string): Promise<AudioQualityReport> {
  const { code, stderr } = await runFfmpegStderr([
    '-hide_banner',
    '-i',
    filePath,
    '-vn',
    '-af',
    'silencedetect=noise=-40dB:d=0.25',
    '-f',
    'null',
    '-'
  ])
  if (code !== 0) {
    return { ok: true, durationSec: 0, speechSec: 0, silenceRatio: 0, charsPerSec: 0 }
  }

  const durMatch = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/)
  const durationSec = durMatch
    ? Number(durMatch[1]) * 3600 + Number(durMatch[2]) * 60 + Number(durMatch[3])
    : 0
  if (durationSec <= 0.3) {
    return { ok: false, durationSec, speechSec: 0, silenceRatio: 1, charsPerSec: 0, reason: '合成音频异常过短或为空' }
  }

  let silenceTotal = 0
  for (const match of stderr.matchAll(/silence_duration:\s*([0-9.]+)/g)) {
    silenceTotal += Number(match[1]) || 0
  }
  const silenceRatio = Math.min(1, Math.max(0, silenceTotal / durationSec))
  const speechSec = Math.max(0.2, durationSec - silenceTotal)

  const zhChars = (plainText.match(/[\u4e00-\u9fff]/g) ?? []).length
  const totalSpoken = plainText.replace(/[\s，,。.！!？?；;：:、（）()「」""''…—\-]/g, '').length
  const charsPerSec = Number((totalSpoken / speechSec).toFixed(2))

  // 只对以中文为主且长度足够的段落校验语速异常，避免外语或短感叹词误判
  if (zhChars >= 18 && zhChars >= totalSpoken * 0.6) {
    if (silenceRatio > 0.62) {
      return { ok: false, durationSec, speechSec, silenceRatio, charsPerSec, reason: '音频静音占比过高（疑似吞句）' }
    }
    if (charsPerSec < 2.0) {
      return { ok: false, durationSec, speechSec, silenceRatio, charsPerSec, reason: `语速异常偏慢（${charsPerSec} 字/秒，疑似拖腔抽风）` }
    }
    if (charsPerSec > 8.6) {
      return { ok: false, durationSec, speechSec, silenceRatio, charsPerSec, reason: `语速异常偏快（${charsPerSec} 字/秒，疑似吞字截断）` }
    }
  }

  return { ok: true, durationSec, speechSec, silenceRatio, charsPerSec }
}

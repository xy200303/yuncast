import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { extname, join } from 'node:path'
import { mkdir, rm } from 'node:fs/promises'
import type { TtsProvider } from '../../shared/types'
import { getFfmpegPath } from '../live/stream/ffmpeg/bin'

/**
 * 复刻样本的格式归一 + 黄金人声窗自动优选（V3）。
 *
 * 两家的复刻接口都不收浏览器录出来的 webm 或视频封装（mp4/mov/mkv），
 * 且带货/口播声音复刻的上限 80% 取决于送进去的 12~18 秒参考干音：
 * - 若用户上传了较长视频/录音（> 26 秒），本地自动跳过片头静音，定位人声最饱满的 16 秒黄金窗口；
 * - 统一通过 ffmpeg 去视频轨（-vn）转为 24kHz 单声道 128k mp3，免去人工剪辑转码。
 */

const ACCEPTED = new Set(['mp3', 'wav', 'm4a'])

export function sampleFormat(filePath: string): string {
  return extname(filePath).replace('.', '').toLowerCase()
}

export function isCloneReadyFormat(filePath: string): boolean {
  return ACCEPTED.has(sampleFormat(filePath))
}

export const CLONE_SAMPLE_DURATION: Record<TtsProvider, { min: number; max: number; hint: string }> = {
  bailian: { min: 10, max: 60, hint: '10–20 秒干净人声最佳（≤60 秒、≥16kHz、无背景音乐）' },
  volcano: { min: 14, max: 30, hint: '14–30 秒、wav/mp3 单声道、低噪声无背景音乐' },
  minimax: { min: 10, max: 300, hint: '10 秒–5 分钟清晰人声（≤20MB，无背景音乐）' },
  fish: { min: 10, max: 90, hint: '10–30 秒清晰人声最佳（≤90 秒，无背景音乐）' },
  elevenlabs: { min: 10, max: 180, hint: '10 秒–3 分钟清晰人声（推荐 20–60 秒无伴奏干音）' }
}

function runFfmpegStderr(args: string[]): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve) => {
    const proc = spawn(getFfmpegPath(), args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    proc.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    proc.on('error', (error) => resolve({ code: -1, stderr: String(error) }))
    proc.on('close', (code) => resolve({ code: code ?? -1, stderr }))
  })
}

export async function probeSampleDuration(filePath: string): Promise<number | null> {
  const result = await runFfmpegStderr(['-hide_banner', '-i', filePath, '-vn', '-t', '0.01', '-f', 'null', '-'])
  const match = result.stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/)
  if (!match) return null
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])
}

export interface SampleInspection {
  ok: boolean
  grade: 'good' | 'warn' | 'bad'
  durationSec: number
  voicedSec: number
  meanVolumeDb: number | null
  willAutoTrim: boolean
  summary: string
  warnings: string[]
}

/**
 * 克隆前本地零成本样本质量体检（单次 FFmpeg volumedetect + silencedetect，约 30ms）：
 * - 检查有效发声时长是否过短（< 5s）
 * - 检查是否几乎无停顿（疑似含 BGM / 强底噪）
 * - 检查整体响度是否过低（< -32 dBFS）
 * - 告知超长文件（> 26s）将自动优选 18 秒黄金人声窗
 */
export async function inspectCloneSample(filePath: string): Promise<SampleInspection> {
  if (!filePath.trim()) {
    return { ok: false, grade: 'bad', durationSec: 0, voicedSec: 0, meanVolumeDb: null, willAutoTrim: false, summary: '未提供样本路径', warnings: ['请先选择音频或视频文件'] }
  }
  const { code, stderr } = await runFfmpegStderr([
    '-hide_banner',
    '-t',
    '90',
    '-i',
    filePath,
    '-vn',
    '-af',
    'silencedetect=noise=-34dB:d=0.25,volumedetect',
    '-f',
    'null',
    '-'
  ])
  if (code !== 0) {
    const noAudio = /does not contain any stream|matches no streams/i.test(stderr)
    return {
      ok: false,
      grade: 'bad',
      durationSec: 0,
      voicedSec: 0,
      meanVolumeDb: null,
      willAutoTrim: false,
      summary: noAudio ? '文件里没有音频轨' : '无法读取该音频文件',
      warnings: [noAudio ? '这是一个无声视频，请换一个包含清晰人声的文件' : '请确认文件未损坏且为常见音视频格式']
    }
  }

  const durMatch = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/)
  const fullDurationSec = durMatch
    ? Number(durMatch[1]) * 3600 + Number(durMatch[2]) * 60 + Number(durMatch[3])
    : 0
  const analyzedSec = Math.min(fullDurationSec || 0, 90)
  let silenceTotal = 0
  for (const m of stderr.matchAll(/silence_duration:\s*([0-9.]+)/g)) {
    silenceTotal += Number(m[1]) || 0
  }
  const voicedSec = Math.max(0, Number((analyzedSec - silenceTotal).toFixed(1)))
  const silenceRatio = analyzedSec > 0 ? silenceTotal / analyzedSec : 0
  const meanMatch = stderr.match(/mean_volume:\s*(-?[0-9.]+)\s*dB/)
  const meanVolumeDb = meanMatch ? Number(meanMatch[1]) : null
  const willAutoTrim = fullDurationSec > 26

  const warnings: string[] = []
  if (voicedSec < 5) {
    warnings.push(`有效人声仅 ${voicedSec.toFixed(1)}s，建议补录至 10~18 秒以保证还原度`)
  }
  if (analyzedSec >= 6 && silenceRatio < 0.04 && (meanVolumeDb === null || meanVolumeDb > -28)) {
    warnings.push(
      '气口处底噪较高（疑似含直播间背景交谈声、混响或 BGM）：提交复刻时将自动开启人声频段聚焦降噪；若想达到最佳通透度，更推荐上传安静室内干音'
    )
  }
  if (meanVolumeDb !== null && meanVolumeDb < -32) {
    warnings.push(`整体音量偏小（${meanVolumeDb.toFixed(0)} dB），建议靠近麦克风重录`)
  }
  if (willAutoTrim) {
    warnings.push(`文件时长 ${Math.round(fullDurationSec)}s，复刻时将自动截取最饱满的 18s 黄金人声窗`)
  }

  const grade: 'good' | 'warn' | 'bad' =
    voicedSec < 3 ? 'bad' : warnings.some((w) => !w.includes('黄金人声窗')) ? 'warn' : 'good'
  const summary =
    grade === 'good'
      ? `样本质量良好（${fullDurationSec.toFixed(1)}s · 有效人声 ${voicedSec.toFixed(1)}s${willAutoTrim ? ' · 将自动裁 18s 黄金窗' : ''}）`
      : grade === 'bad'
        ? `样本过短（有效人声 ${voicedSec.toFixed(1)}s），不建议直接复刻`
        : `样本可用但有 ${warnings.length} 项优化提示（${fullDurationSec.toFixed(1)}s）`

  return {
    ok: true,
    grade,
    durationSec: Number(fullDurationSec.toFixed(1)),
    voicedSec,
    meanVolumeDb,
    willAutoTrim,
    summary,
    warnings
  }
}

/**
 * 寻找长音频/视频里人声开始且最干净的起止偏移（跳过片头长静音），返回推荐起点秒数。
 * 典型耗时 < 50ms，纯本地零成本。
 */
async function findGoldenWindowStart(filePath: string, durationSec: number, windowSec: number): Promise<number> {
  if (durationSec <= windowSec + 2) return 0
  const scanDur = Math.min(durationSec, 90)
  const { code, stderr } = await runFfmpegStderr([
    '-hide_banner',
    '-t',
    String(scanDur),
    '-i',
    filePath,
    '-vn',
    '-af',
    'silencedetect=noise=-36dB:d=0.35',
    '-f',
    'null',
    '-'
  ])
  if (code !== 0) return 0

  // 收集静音区间，找人声占比最高的连续 windowSec 窗口
  const silences: [number, number][] = []
  let start: number | null = null
  for (const line of stderr.split(/\r?\n/)) {
    const sm = line.match(/silence_start:\s*([0-9.]+)/)
    if (sm) {
      start = Number(sm[1])
      continue
    }
    const em = line.match(/silence_end:\s*([0-9.]+)\s*\|\s*silence_duration:\s*([0-9.]+)/)
    if (em) {
      const end = Number(em[1])
      const dur = Number(em[2])
      silences.push([start ?? Math.max(0, end - dur), end])
      start = null
    }
  }
  if (start !== null) silences.push([start, scanDur])

  const maxStart = Math.max(0, scanDur - windowSec)
  let bestStart = 0
  let bestVoiceSec = -1
  for (let cand = 0; cand <= maxStart; cand += 1) {
    const candEnd = cand + windowSec
    let silent = 0
    for (const [s, e] of silences) {
      const ov = Math.min(candEnd, e) - Math.max(cand, s)
      if (ov > 0) silent += ov
    }
    const voiced = windowSec - silent
    if (voiced > bestVoiceSec) {
      bestVoiceSec = voiced
      bestStart = cand
    }
  }
  return bestStart
}

export interface PreparedSample {
  ok: boolean
  /** 可以直接交给复刻接口 / 上传的文件路径（转换或优选裁切过就是 mp3） */
  path?: string
  converted?: boolean
  /** 若从长视频/录音里自动截取了黄金人声窗，记录起止秒数供日志/提示 */
  trimmedRange?: { startSec: number; durationSec: number }
  error?: string
}

/**
 * 确保样本是复刻接口能吃的干净音频：
 * - 格式不兼容（mp4/mov/webm 等）或总时长 > 26 秒：自动去视频轨、智能截取最饱满的 18 秒黄金人声窗，
 *   转成 24kHz 单声道 128k mp3（轻度 75Hz 高通去低频嗡嗡声，不损高频泛音）。
 * - 已经是 ≤26 秒的 mp3/wav/m4a：原样返回，零额外损耗。
 */
export async function ensureCloneSample(filePath: string, outDir: string): Promise<PreparedSample> {
  const inspection = await inspectCloneSample(filePath).catch(() => null)
  const duration = inspection?.ok ? inspection.durationSec : await probeSampleDuration(filePath)
  const needsTrim = duration !== null && duration > 26
  const hasBgNoise = Boolean(inspection?.warnings.some((w) => w.includes('底噪较高')))
  if (isCloneReadyFormat(filePath) && !needsTrim && !hasBgNoise) {
    return { ok: true, path: filePath, converted: false }
  }

  const source = sampleFormat(filePath) || '未知格式'
  await mkdir(outDir, { recursive: true }).catch(() => undefined)
  const outPath = join(outDir, `converted-${Date.now()}-${randomUUID().slice(0, 6)}.mp3`)

  const targetSec = 18
  const startSec = needsTrim && duration !== null ? await findGoldenWindowStart(filePath, duration, targetSec) : 0
  const args = ['-hide_banner', '-loglevel', 'error', '-y']
  if (needsTrim) {
    if (startSec > 0) args.push('-ss', startSec.toFixed(2))
    args.push('-t', String(targetSec))
  }
  args.push(
    '-i',
    filePath,
    '-vn',
    '-af',
    'highpass=f=85,lowpass=f=13500,afftdn=nf=-22:tn=1',
    '-ac',
    '1',
    '-ar',
    '24000',
    '-codec:a',
    'libmp3lame',
    '-b:a',
    '128k',
    outPath
  )

  const result = await runFfmpegStderr(args)
  if (result.code !== 0) {
    await rm(outPath, { force: true }).catch(() => undefined)
    const detail = result.stderr.trim()
    if (/does not contain any stream|matches no streams/i.test(detail)) {
      return {
        ok: false,
        error: `这个 ${source.toUpperCase()} 文件里没有音频轨道（无声视频），请换一个包含人声的文件`
      }
    }
    return {
      ok: false,
      error: `样本格式 ${source} 转 MP3 失败：${detail.split('\n').slice(-2).join(' ') || `ffmpeg 退出码 ${result.code}`}`
    }
  }
  return {
    ok: true,
    path: outPath,
    converted: true,
    ...(needsTrim ? { trimmedRange: { startSec, durationSec: targetSec } } : {})
  }
}

import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { extname, join } from 'node:path'
import { mkdir, rm } from 'node:fs/promises'
import { getFfmpegPath } from '../stream/ffmpeg/bin'

/**
 * 复刻样本的格式归一。
 *
 * 两家的复刻接口都不收浏览器录出来的 webm 或视频封装（mp4/mov/mkv）：
 * - 火山 V3 声音复刻：wav / mp3 / ogg / m4a / aac / pcm
 * - 百炼 voice-enrollment：WAV(16bit) / MP3 / M4A
 * 取交集就是 mp3 / wav / m4a。视频（mp4 / mov / mkv）与非常规音频（webm / flac / ogg / opus）
 * 在这里统一通过 ffmpeg 去视频轨（-vn）提取人声并转为 24kHz 单声道 128k mp3，
 * 用户直接选视频或音频文件即可复刻，无需手动转码。
 */

/** 两家都收的纯音频格式（不用转） */
const ACCEPTED = new Set(['mp3', 'wav', 'm4a'])

export function sampleFormat(filePath: string): string {
  return extname(filePath).replace('.', '').toLowerCase()
}

export function isCloneReadyFormat(filePath: string): boolean {
  return ACCEPTED.has(sampleFormat(filePath))
}

/** 各家复刻对样本时长的硬要求（秒）：百炼 10–60（10–20 最佳）；火山 14–30 */
export const CLONE_SAMPLE_DURATION: Record<'bailian' | 'volcano', { min: number; max: number; hint: string }> = {
  bailian: { min: 10, max: 60, hint: '10–20 秒干净人声最佳（≤60 秒、≥16kHz、无背景音乐）' },
  volcano: { min: 14, max: 30, hint: '14–30 秒、wav 单声道、低噪声无背景音乐' }
}

/** 用 ffmpeg 探样本时长（秒）：只读封装头不解视频帧，探不出来返回 null（交给服务端校验） */
export async function probeSampleDuration(filePath: string): Promise<number | null> {
  const result = await new Promise<{ code: number; stderr: string }>((resolve) => {
    const proc = spawn(getFfmpegPath(), ['-hide_banner', '-i', filePath, '-vn', '-t', '0.01', '-f', 'null', '-'], {
      stdio: ['ignore', 'ignore', 'pipe']
    })
    let stderr = ''
    proc.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    proc.on('error', (error) => resolve({ code: -1, stderr: String(error) }))
    proc.on('close', (code) => resolve({ code: code ?? -1, stderr }))
  })
  const match = result.stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/)
  if (!match) return null
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])
}

export interface PreparedSample {
  ok: boolean
  /** 可以直接交给复刻接口 / 上传的文件路径（转换过就是 mp3） */
  path?: string
  converted?: boolean
  error?: string
}

/**
 * 确保样本是复刻接口能吃的格式：能直接用就原样返回；否则用 ffmpeg 去视频轨转成 24kHz 单声道 128k mp3。
 * 支持直接输入 mp4 / mov / mkv 等视频文件提取人声；outDir 用来放转码产物（音色样本目录 / 临时目录皆可）。
 */
export async function ensureCloneSample(filePath: string, outDir: string): Promise<PreparedSample> {
  if (isCloneReadyFormat(filePath)) return { ok: true, path: filePath, converted: false }
  const source = sampleFormat(filePath) || '未知格式'
  await mkdir(outDir, { recursive: true }).catch(() => undefined)
  const outPath = join(outDir, `converted-${Date.now()}-${randomUUID().slice(0, 6)}.mp3`)
  const args = [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-i',
    filePath,
    '-vn',
    '-ac',
    '1',
    '-ar',
    '24000',
    '-codec:a',
    'libmp3lame',
    '-b:a',
    '128k',
    outPath
  ]
  const result = await new Promise<{ code: number; stderr: string }>((resolve) => {
    const proc = spawn(getFfmpegPath(), args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    proc.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    proc.on('error', (error) => resolve({ code: -1, stderr: String(error) }))
    proc.on('close', (code) => resolve({ code: code ?? -1, stderr }))
  })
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
  return { ok: true, path: outPath, converted: true }
}

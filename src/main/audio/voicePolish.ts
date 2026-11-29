import { spawn } from 'node:child_process'
import { mkdir, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { AcousticProfile } from '../../shared/types'
import { getFfmpegPath } from '../live/stream/ffmpeg/bin'

/**
 * TTS 音频真人化后处理（V3 静态线性响度 + 三档收音质感预设）：
 *
 * 彻底修复旧版单遍动态 `loudnorm` 在短语音开头产生音量抽吸/金属紧绷感的声学问题：
 * 1. 先用 `volumedetect` 极速测出整段真实平均响度 mean_volume（~15ms，本地免费）；
 * 2. 按用户选择的收音质感预设施加纯静态线性增益 + 安全限幅 `alimiter` + 极克制频响塑形：
 *    - `live_mic`（直播间现场麦 · 默认）：复刻实测高逼真手机/领夹麦直播收音质感——
 *      中频亲和聚焦 + 柔和滚降 6kHz+ 神经声码器高频毛刺 + 极轻微 16ms 室内早反射 + 紧实 -14.5 dB 直播动态；
 *    - `podcast`（自然播客近讲）：温和胸腔暖度 + 轻去齿音 + 线性 -16 dB 播客响度；
 *    - `raw`（纯原始干声）：仅修剪首尾多余死静音与防咔哒微淡入淡出，保留 TTS 原始音色。
 */

const FFMPEG_TIMEOUT_MS = 25_000

function encodeArgs(format: string, sampleRate: number): string[] {
  const sr = String(Math.max(16000, Math.min(48000, Math.round(sampleRate || 24000))))
  if (format === 'wav') {
    return ['-ac', '1', '-ar', sr, '-c:a', 'pcm_s16le']
  }
  if (format === 'ogg_opus' || format === 'ogg') {
    return ['-ac', '1', '-ar', sr, '-c:a', 'libopus', '-b:a', '64k']
  }
  return ['-ac', '1', '-ar', sr, '-c:a', 'libmp3lame', '-b:a', '128k']
}

async function runFfmpeg(args: string[], signal?: AbortSignal): Promise<{ ok: boolean; stderr: string }> {
  return new Promise<{ ok: boolean; stderr: string }>((resolve) => {
    const proc = spawn(getFfmpegPath(), args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    let settled = false
    const finish = (ok: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve({ ok, stderr })
    }
    const onAbort = () => {
      try {
        proc.kill()
      } catch {
        // ignore
      }
      finish(false)
    }
    const timer = setTimeout(onAbort, FFMPEG_TIMEOUT_MS)
    timer.unref?.()
    if (signal?.aborted) {
      onAbort()
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    proc.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    proc.on('error', () => finish(false))
    proc.on('close', (code) => finish(code === 0))
  })
}

/** 第一遍极速测有效平均响度（dB），供静态线性增益对齐，彻底避免单遍 loudnorm 的短句抽吸伪影 */
async function measureMeanVolumeDb(inPath: string, signal?: AbortSignal): Promise<number | null> {
  const { ok, stderr } = await runFfmpeg(
    ['-hide_banner', '-i', inPath, '-vn', '-af', 'silenceremove=start_periods=1:start_threshold=-46dB:start_silence=0.03,volumedetect', '-f', 'null', '-'],
    signal
  )
  if (!ok) return null
  const m = stderr.match(/mean_volume:\s*(-?[0-9.]+)\s*dB/)
  if (!m) return null
  const val = Number(m[1])
  return Number.isFinite(val) ? val : null
}

/** 构造三档收音质感滤镜链（先温和增益对齐 → 再动态压缩 → 关闭自动升压的安全限幅，彻底杜绝炸麦削波） */
export function buildPolishFilter(profile: AcousticProfile, gainDb: number): string {
  const clampedGain = Math.max(-8, Math.min(6, Number(gainDb.toFixed(2))))
  const trimAndFade = [
    'silenceremove=start_periods=1:start_threshold=-48dB:start_silence=0.03',
    'afade=t=in:d=0.012',
    'areverse',
    'silenceremove=start_periods=1:start_threshold=-48dB:start_silence=0.04',
    'afade=t=in:d=0.018',
    'areverse'
  ]

  if (profile === 'raw') {
    return trimAndFade.join(',')
  }

  if (profile === 'podcast') {
    return [
      'highpass=f=75',
      ...trimAndFade,
      // 轻度胸腔暖度 + 柔化克隆音色 6.8kHz 刺耳齿音
      'equalizer=f=180:t=q:w=1.2:g=1.0',
      'equalizer=f=6800:t=q:w=2.0:g=-1.8',
      ...(Math.abs(clampedGain) >= 0.3 ? [`volume=${clampedGain}dB`] : []),
      'acompressor=threshold=-20dB:ratio=1.8:attack=18:release=140:makeup=1.0',
      'alimiter=limit=0.90:level=disabled:attack=5:release=50'
    ].join(',')
  }

  // live_mic（直播间现场麦 · 默认）：自然清晰不炸麦
  return [
    'highpass=f=85',
    ...trimAndFade,
    // 胸腔暖度 + 中频人声亲和聚焦 + 柔和压低 6kHz+ 神经声码器电子毛刺
    'equalizer=f=180:t=q:w=1.2:g=1.0',
    'equalizer=f=1400:t=q:w=1.0:g=0.8',
    'equalizer=f=6400:t=q:w=1.8:g=-2.4',
    'lowpass=f=11500',
    // 极轻 14ms 室内早反射，让干声拥有真实物理空间贴合度
    'aecho=0.92:0.90:14:0.05',
    ...(Math.abs(clampedGain) >= 0.3 ? [`volume=${clampedGain}dB`] : []),
    'acompressor=threshold=-18dB:ratio=2.0:attack=15:release=120:makeup=1.0',
    'alimiter=limit=0.90:level=disabled:attack=5:release=50'
  ].join(',')
}

/**
 * 对单段合成音频执行静态线性响度对齐与收音质感润色。
 * pcm 裸流跳过；处理成功返回 true，失败时清理半成品返回 false（调用方无缝回退原文件）。
 */
export async function polishTtsAudio(
  inPath: string,
  outPath: string,
  format: string,
  sampleRate: number,
  signal?: AbortSignal,
  profile: AcousticProfile = 'live_mic'
): Promise<boolean> {
  if (format === 'pcm') return false
  await mkdir(dirname(outPath), { recursive: true }).catch(() => undefined)

  const targetMeanDb = profile === 'live_mic' ? -18.0 : -19.0
  let gainDb = 0
  if (profile !== 'raw') {
    const measured = await measureMeanVolumeDb(inPath, signal)
    if (measured !== null && measured > -50 && measured < -3) {
      gainDb = targetMeanDb - measured
    }
  }

  const filter = buildPolishFilter(profile, gainDb)
  const { ok, stderr } = await runFfmpeg(
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-i',
      inPath,
      '-af',
      filter,
      ...encodeArgs(format, sampleRate),
      outPath
    ],
    signal
  )
  if (!ok) {
    if (!signal?.aborted && stderr.trim()) {
      console.warn(`[voicePolish] ${profile} 滤镜处理失败，回退原音频：${stderr.trim().split(/\r?\n/)[0]}`)
    }
    await rm(outPath, { force: true }).catch(() => undefined)
  }
  return ok
}

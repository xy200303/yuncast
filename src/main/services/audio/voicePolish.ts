import { spawn } from 'node:child_process'
import { mkdir, rm } from 'node:fs/promises'
import { dirname } from 'node:path'
import { getFfmpegPath } from '../stream/ffmpeg/bin'

/**
 * TTS 音频真人化后处理（FFmpeg）：
 * 1. polishTtsAudio：轻度人声润色（去 75Hz 以下低频闷声 + 修剪首尾多余死静音 + 轻度近讲压缩 + -16 LUFS 响度归一），
 *    消除不同段落音量忽大忽小与首尾留白不均的问题。
 * 2. stitchChunksWithPauses：按 <pause>ms</pause> 分片合成后插入真实静音停顿（带 ±8% 自然节奏微抖动）
 *    并统一做人声润色拼接，让不支持 SSML 的模型也能拥有自然呼吸换气感。
 *
 * 所有后处理均带失败降级：FFmpeg 异常时不阻断合成，调用方回退原始文件。
 */

const FFMPEG_TIMEOUT_MS = 25_000

/** 人声自然润色滤镜链（轻量、低延迟，保留原音色特质） */
const VOCAL_POLISH_FILTER = [
  'highpass=f=75',
  'silenceremove=start_periods=1:start_threshold=-48dB:start_silence=0.04',
  'areverse',
  'silenceremove=start_periods=1:start_threshold=-48dB:start_silence=0.06',
  'areverse',
  'acompressor=threshold=-20dB:ratio=2.2:attack=15:release=120:makeup=1.5',
  'loudnorm=I=-16:TP=-1.5:LRA=11'
].join(',')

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

async function runFfmpeg(args: string[], signal?: AbortSignal): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const proc = spawn(getFfmpegPath(), args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let settled = false
    const finish = (ok: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve(ok)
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
    proc.on('error', () => finish(false))
    proc.on('close', (code) => finish(code === 0))
  })
}

/**
 * 对单段合成音频执行人声润色与响度归一。
 * pcm 裸流跳过（流式或无头格式不在此处理）；处理成功返回 true，失败时清理半成品返回 false。
 */
export async function polishTtsAudio(
  inPath: string,
  outPath: string,
  format: string,
  sampleRate: number,
  signal?: AbortSignal
): Promise<boolean> {
  if (format === 'pcm') return false
  await mkdir(dirname(outPath), { recursive: true }).catch(() => undefined)
  const ok = await runFfmpeg(
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-i',
      inPath,
      '-af',
      VOCAL_POLISH_FILTER,
      ...encodeArgs(format, sampleRate),
      outPath
    ],
    signal
  )
  if (!ok) {
    await rm(outPath, { force: true }).catch(() => undefined)
  }
  return ok
}

/**
 * 将按 <pause> 分片合成的多段音频拼接为单一音频：
 * 每段先修剪首尾多余静音，段间插入精确真实停顿（带 ±8% 微抖动更贴近真人换气），
 * 拼接后再做整体响度与人声润色。
 */
export async function stitchChunksWithPauses(
  chunks: { path: string; pauseAfterMs: number }[],
  outPath: string,
  format: string,
  sampleRate: number,
  signal?: AbortSignal
): Promise<boolean> {
  if (chunks.length === 0 || format === 'pcm') return false
  if (chunks.length === 1) {
    return polishTtsAudio(chunks[0].path, outPath, format, sampleRate, signal)
  }
  await mkdir(dirname(outPath), { recursive: true }).catch(() => undefined)
  const sr = Math.max(16000, Math.min(48000, Math.round(sampleRate || 24000)))

  const inputs: string[] = []
  const filterParts: string[] = []
  const concatLabels: string[] = []
  let inputIdx = 0

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i]
    inputs.push('-i', chunk.path)
    const cleanLabel = `c${i}`
    // 每段修剪多余首尾静音 + 极短微淡入淡出（15~20ms），保留自然起落、消除硬切咔哒声
    filterParts.push(
      `[${inputIdx}:a]aformat=sample_rates=${sr}:channel_layouts=mono,highpass=f=75,` +
        `silenceremove=start_periods=1:start_threshold=-48dB:start_silence=0.03,` +
        `afade=t=in:d=0.015,` +
        `areverse,silenceremove=start_periods=1:start_threshold=-48dB:start_silence=0.04,afade=t=in:d=0.02,areverse[${cleanLabel}]`
    )
    concatLabels.push(`[${cleanLabel}]`)
    inputIdx += 1

    if (i < chunks.length - 1 && chunk.pauseAfterMs > 0) {
      // ±8% 自然微抖动 + 极微弱温暖室内底噪（约 -60 dBFS 柔粉噪），消灭“人声跌进绝对黑寂”的 AI 剪辑感
      const jitter = 0.92 + Math.random() * 0.16
      const sec = Math.max(0.15, Math.min(5, (chunk.pauseAfterMs * jitter) / 1000))
      const gapLabel = `g${i}`
      filterParts.push(
        `anoisesrc=color=pink:amplitude=0.0009:r=${sr}:d=${sec.toFixed(3)},aformat=sample_rates=${sr}:channel_layouts=mono,lowpass=f=2400[${gapLabel}]`
      )
      concatLabels.push(`[${gapLabel}]`)
    }
  }

  filterParts.push(
    `${concatLabels.join('')}concat=n=${concatLabels.length}:v=0:a=1,` +
      `acompressor=threshold=-20dB:ratio=2.2:attack=15:release=120:makeup=1.5,` +
      `loudnorm=I=-16:TP=-1.5:LRA=11[out]`
  )

  const ok = await runFfmpeg(
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      ...inputs,
      '-filter_complex',
      filterParts.join(';'),
      '-map',
      '[out]',
      ...encodeArgs(format, sr),
      outPath
    ],
    signal
  )
  if (!ok) {
    await rm(outPath, { force: true }).catch(() => undefined)
  }
  return ok
}

/**
 * 多角色/双人对谈整章拼接（带自然微抢话重叠）：
 * - 相邻两段属于**不同角色**时，采用 130ms 柔和 acrossfade 微重叠（模拟真人接话时尾音未落便轻接）；
 * - 相邻两段属于**同一角色**时，插 240ms 温暖室内底噪气口，避免同人连播粘成一团。
 * 失败返回 false，调用方无缝回退普通 concat。
 */
export async function concatDialogueWithOverlap(
  segments: { path: string; speaker?: string }[],
  outPath: string,
  sampleRate = 24000,
  signal?: AbortSignal
): Promise<boolean> {
  if (segments.length < 2) return false
  await mkdir(dirname(outPath), { recursive: true }).catch(() => undefined)
  const sr = Math.max(16000, Math.min(48000, Math.round(sampleRate || 24000)))

  const inputs: string[] = []
  const filterParts: string[] = []
  for (let i = 0; i < segments.length; i++) {
    inputs.push('-i', segments[i].path)
    filterParts.push(
      `[${i}:a]aformat=sample_rates=${sr}:channel_layouts=mono,` +
        `silenceremove=start_periods=1:start_threshold=-46dB:start_silence=0.025,` +
        `areverse,silenceremove=start_periods=1:start_threshold=-46dB:start_silence=0.035,areverse[s${i}]`
    )
  }

  let accLabel = 's0'
  for (let i = 1; i < segments.length; i++) {
    const prevSpeaker = (segments[i - 1].speaker ?? '').trim()
    const currSpeaker = (segments[i].speaker ?? '').trim()
    const speakerChanged = Boolean(prevSpeaker || currSpeaker) && prevSpeaker !== currSpeaker
    const nextAcc = i === segments.length - 1 ? 'out' : `m${i}`

    if (speakerChanged) {
      // 不同角色接话：130ms 轻重叠（像真人不等前一句完全安静就顺口接上）
      filterParts.push(`[${accLabel}][s${i}]acrossfade=d=0.13:c1=tri:c2=tri[${nextAcc}]`)
    } else {
      // 同角色续说：240ms 柔和室内底噪换气
      const gap = `dg${i}`
      filterParts.push(
        `anoisesrc=color=pink:amplitude=0.0009:r=${sr}:d=0.240,aformat=sample_rates=${sr}:channel_layouts=mono,lowpass=f=2400[${gap}]`
      )
      filterParts.push(`[${accLabel}][${gap}][s${i}]concat=n=3:v=0:a=1[${nextAcc}]`)
    }
    accLabel = nextAcc
  }

  const ok = await runFfmpeg(
    [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      ...inputs,
      '-filter_complex',
      filterParts.join(';'),
      '-map',
      '[out]',
      '-ac',
      '1',
      '-ar',
      String(sr),
      '-c:a',
      'libmp3lame',
      '-b:a',
      '128k',
      outPath
    ],
    signal
  )
  if (!ok) {
    await rm(outPath, { force: true }).catch(() => undefined)
  }
  return ok
}

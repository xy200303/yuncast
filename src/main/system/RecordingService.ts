import { app, BrowserWindow, shell, type WebContents } from 'electron'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { join } from 'node:path'
import type { RecordingState } from '../../shared/types'
import { IPC } from '../../shared/ipc-channels'
import { getFfmpegPath } from '../live/stream/ffmpeg/bin'

/**
 * 通用应用窗口录屏与截图服务（主进程侧状态机 + 内录混音并轨 + 落盘）：
 * - 画面采集在渲染进程（getDisplayMedia 只采本应用窗口画面 + MediaRecorder 串行分块回传）；
 * - 音轨采集在主进程（直接旁路接 AudioPipeline 的 48kHz PCM，含四轨对谈/试听/BGM 闪避，按墙钟对齐静音）；
 * - 停止后自动通过 FFmpeg 无损合入 AAC/Opus 高清音轨并修复 MP4 faststart 时间戳。
 */

const AUDIO_RATE = 48_000
const AUDIO_BYTES_PER_SAMPLE = 2

function safeFileName(name: string | undefined, fallback: string): string {
  const cleaned = (name?.trim() || fallback).replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_')
  return cleaned || fallback
}

function remuxMp4(file: string): Promise<void> {
  return new Promise((resolve) => {
    const tmp = `${file}.remux.mp4`
    execFile(
      getFfmpegPath(),
      ['-v', 'error', '-i', file, '-c', 'copy', '-fflags', '+genpts', '-movflags', '+faststart', '-y', tmp],
      { timeout: 120_000 },
      (error) => {
        if (error) {
          rmSync(tmp, { force: true })
          resolve()
          return
        }
        try {
          copyFileSync(tmp, file)
          rmSync(tmp, { force: true })
        } catch {
          rmSync(tmp, { force: true })
        }
        resolve()
      }
    )
  })
}

function muxAudio(videoFile: string, wavFile: string): Promise<boolean> {
  return new Promise((resolve) => {
    const webm = videoFile.endsWith('.webm')
    const tmp = `${videoFile}.mux.${webm ? 'webm' : 'mp4'}`
    const args = [
      '-v',
      'error',
      '-fflags',
      '+genpts',
      '-i',
      videoFile,
      '-i',
      wavFile,
      '-map',
      '0:v:0',
      '-map',
      '1:a:0',
      '-c:v',
      'copy',
      ...(webm ? ['-c:a', 'libopus', '-b:a', '128k'] : ['-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart']),
      '-shortest',
      '-y',
      tmp
    ]
    execFile(getFfmpegPath(), args, { timeout: 180_000 }, (error) => {
      if (error) {
        rmSync(tmp, { force: true })
        resolve(false)
        return
      }
      try {
        copyFileSync(tmp, videoFile)
        rmSync(tmp, { force: true })
        resolve(true)
      } catch {
        rmSync(tmp, { force: true })
        resolve(false)
      }
    })
  })
}

export class RecordingService {
  private recording = false
  private armed = false
  private file: string | null = null
  private lastFile: string | null = null
  private startedAt = 0
  private showCursor = true
  private audioProc: ChildProcess | null = null
  private audioFile: string | null = null
  private audioStartedAt = 0
  private audioBytes = 0
  private waitReady: ((ok: boolean, error?: string) => void) | null = null
  private waitDone: (() => void) | null = null
  private getContents: () => WebContents | null = () => null

  onStateChange?: (state: RecordingState) => void
  onEvent?: (type: 'record.start' | 'record.stop', payload: Record<string, unknown>) => void

  bindContents(get: () => WebContents | null): void {
    this.getContents = get
  }

  get isArmed(): boolean {
    return this.armed
  }

  recordingsDir(): string {
    const dir = join(app.getPath('userData'), 'recordings')
    mkdirSync(dir, { recursive: true })
    return dir
  }

  async openDir(targetFile?: string): Promise<void> {
    const candidate = targetFile?.trim() || this.lastFile || this.file
    if (candidate && existsSync(candidate)) {
      shell.showItemInFolder(candidate)
      return
    }
    await shell.openPath(this.recordingsDir())
  }

  state(): RecordingState {
    return {
      recording: this.recording,
      startedAt: this.startedAt || undefined,
      file: this.file ?? undefined,
      showCursor: this.showCursor,
      lastFile: this.lastFile ?? undefined
    }
  }

  async start(name?: string, showCursor = true): Promise<{ ok: true; file: string } | { ok: false; error: string }> {
    if (this.recording) return { ok: false, error: '已经在录制中，请先停止当前录制' }
    const contents = this.getContents()
    if (!contents || contents.isDestroyed()) return { ok: false, error: '主窗口不可用，无法启动录屏' }

    const win = BrowserWindow.fromWebContents(contents)
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore()
      win.showInactive()
    }

    const stamp = new Date()
    const pad = (n: number, w = 2) => String(n).padStart(w, '0')
    const safe = safeFileName(name, 'screen')
    const dir = this.recordingsDir()
    const file = join(
      dir,
      `${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}-${pad(stamp.getHours())}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}-${safe}.mp4`
    )
    writeFileSync(file, '')

    const ready = new Promise<boolean>((resolve, reject) => {
      this.waitReady = (ok, error) => (ok ? resolve(true) : reject(new Error(error ?? '录制启动失败')))
      setTimeout(() => {
        if (this.waitReady) {
          this.waitReady = null
          reject(new Error('渲染层采集超时（10 秒未响应），请重试'))
        }
      }, 10_000)
    })

    this.armed = true
    this.file = file
    this.showCursor = showCursor
    contents.send(IPC.recordCmdEvent, { action: 'start', showCursor })
    try {
      await ready
    } catch (error) {
      this.armed = false
      this.file = null
      rmSync(file, { force: true })
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
    this.recording = true
    this.startedAt = Date.now()
    const actual = this.file ?? file
    this.beginAudio(actual)
    const state = this.state()
    this.onStateChange?.(state)
    this.onEvent?.('record.start', { file: actual })
    return { ok: true, file: actual }
  }

  async stop(): Promise<{ ok: true; file: string } | { ok: false; error: string }> {
    if (!this.recording) return { ok: false, error: '当前没有正在进行的录制' }
    const contents = this.getContents()
    const file = this.file
    const startedAtSnapshot = this.startedAt
    const done = new Promise<void>((resolve) => {
      this.waitDone = resolve
      setTimeout(() => {
        if (this.waitDone) {
          this.waitDone = null
          resolve()
        }
      }, 5_000)
    })
    contents?.send(IPC.recordCmdEvent, { action: 'stop' })
    await done
    this.recording = false
    this.armed = false
    this.file = null
    const muxed = file ? await this.endAudio(file) : false
    if (file && !muxed && file.endsWith('.mp4')) await remuxMp4(file)
    if (file) this.lastFile = file
    this.startedAt = 0
    const state = this.state()
    this.onStateChange?.(state)
    this.onEvent?.('record.stop', { file, durationMs: Date.now() - startedAtSnapshot })
    return file ? { ok: true, file } : { ok: false, error: '录制文件丢失（渲染进程异常）' }
  }

  async captureScreenshot(name?: string): Promise<{ ok: true; file: string } | { ok: false; error: string }> {
    const contents = this.getContents()
    if (!contents || contents.isDestroyed()) return { ok: false, error: '主窗口不可用，无法截图' }
    const win = BrowserWindow.fromWebContents(contents)
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore()
      win.showInactive()
    }
    try {
      let image: Electron.NativeImage
      try {
        image = await contents.capturePage()
      } catch (firstErr) {
        // Windows 下窗口被完全遮挡时 Viz 合成器可能挂起抛 UnknownVizError：用 showInactive 唤醒表面不抢焦点再试一次
        if (win && !win.isDestroyed()) {
          win.showInactive()
          await new Promise((r) => setTimeout(r, 120))
        }
        image = await contents.capturePage().catch(() => {
          throw firstErr
        })
      }
      if (image.isEmpty()) return { ok: false, error: '截图失败：画面为空' }
      const stamp = new Date()
      const pad = (n: number, w = 2) => String(n).padStart(w, '0')
      const safe = safeFileName(name, 'screenshot')
      const dir = join(app.getPath('userData'), 'screenshots')
      mkdirSync(dir, { recursive: true })
      const file = join(
        dir,
        `${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}-${pad(stamp.getHours())}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}-${safe}.png`
      )
      writeFileSync(file, image.toPNG())
      this.lastFile = file
      return { ok: true, file }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  pushAudio(pcm: Uint8Array): void {
    const proc = this.audioProc
    if (!proc || pcm.byteLength === 0) return
    this.padTo(proc, Date.now())
    proc.stdin?.write(pcm)
    this.audioBytes += pcm.byteLength
  }

  private padTo(proc: ChildProcess, now: number): void {
    const target = Math.floor(((now - this.audioStartedAt) / 1000) * AUDIO_RATE) * AUDIO_BYTES_PER_SAMPLE
    let gap = target - this.audioBytes
    if (gap <= 0) return
    const silence = Buffer.alloc(AUDIO_RATE * AUDIO_BYTES_PER_SAMPLE)
    while (gap > 0) {
      const size = Math.min(gap, silence.length)
      proc.stdin?.write(silence.subarray(0, size))
      gap -= size
      this.audioBytes += size
    }
  }

  private beginAudio(videoFile: string): void {
    const wav = videoFile.replace(/\.\w+$/, '') + '.wav'
    rmSync(wav, { force: true })
    const proc = spawn(
      getFfmpegPath(),
      ['-v', 'error', '-f', 's16le', '-ar', String(AUDIO_RATE), '-ac', '1', '-i', 'pipe:0', '-c:a', 'pcm_s16le', '-y', wav],
      { stdio: ['pipe', 'ignore', 'ignore'] }
    )
    proc.on('error', () => {
      if (this.audioProc === proc) {
        this.audioProc = null
        this.audioFile = null
      }
    })
    this.audioProc = proc
    this.audioFile = wav
    this.audioStartedAt = Date.now()
    this.audioBytes = 0
  }

  private async endAudio(videoFile: string): Promise<boolean> {
    const proc = this.audioProc
    const wav = this.audioFile
    const bytes = this.audioBytes
    this.audioProc = null
    this.audioFile = null
    if (!proc) return false
    this.padTo(proc, Date.now())
    await new Promise<void>((resolve) => {
      proc.once('close', () => resolve())
      proc.stdin?.end()
    })
    if (!wav || bytes === 0 || !existsSync(wav)) {
      if (wav) rmSync(wav, { force: true })
      return false
    }
    const ok = await muxAudio(videoFile, wav)
    rmSync(wav, { force: true })
    return ok
  }

  appendChunk(base64: string): boolean {
    if (!this.file) return false
    appendFileSync(this.file, Buffer.from(String(base64 ?? ''), 'base64'))
    return true
  }

  notifyReady(container?: string): void {
    if (container && this.file && !this.file.endsWith(`.${container}`)) {
      const renamed = this.file.replace(/\.\w+$/, `.${container}`)
      try {
        renameSync(this.file, renamed)
        this.file = renamed
      } catch {
        // 改名失败不致命
      }
    }
    this.waitReady?.(true)
    this.waitReady = null
  }

  notifyFailed(error: string): void {
    this.waitReady?.(false, error)
    this.waitReady = null
  }

  notifyDone(): void {
    this.waitDone?.()
    this.waitDone = null
  }
}

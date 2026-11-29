/**
 * 录屏采集端（渲染进程）：
 * - start → getDisplayMedia（只采本应用窗口）+ MediaRecorder 分块串行回传主进程；
 * - 音轨由主进程直接旁路采集 AudioPipeline 混音 PCM 并通过 FFmpeg 无损合入 MP4/WebM。
 */
import { hideVirtualCursor, showVirtualCursor } from '../overlay/virtualCursor'

const MIME_CANDIDATES: Array<{ mime: string; ext: 'mp4' | 'webm' }> = [
  { mime: 'video/mp4;codecs=avc1.640028,mp4a.40.2', ext: 'mp4' },
  { mime: 'video/mp4', ext: 'mp4' },
  { mime: 'video/webm;codecs=vp9,opus', ext: 'webm' },
  { mime: 'video/webm', ext: 'webm' }
]

let cmdOff: (() => void) | null = null

export function initScreenRecorder(): () => void {
  if (cmdOff) return cmdOff
  let recorder: MediaRecorder | null = null
  let stream: MediaStream | null = null

  const cleanup = () => {
    recorder = null
    if (stream) {
      for (const track of stream.getTracks()) track.stop()
      stream = null
    }
  }

  const start = async (showCursor: boolean) => {
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: {
          frameRate: 30,
          cursor: 'never',
          width: { ideal: 8192 },
          height: { ideal: 8192 }
        } as MediaTrackConstraints & { cursor?: string },
        audio: false
      })
      if (showCursor) showVirtualCursor()
      const picked = MIME_CANDIDATES.find((c) => MediaRecorder.isTypeSupported(c.mime))
      if (!picked) throw new Error('当前环境不支持可用的录制编码格式（mp4/webm）')
      recorder = new MediaRecorder(stream, { mimeType: picked.mime, videoBitsPerSecond: 6_000_000 })
      let chain: Promise<void> = Promise.resolve()
      recorder.ondataavailable = (e) => {
        if (e.data.size === 0) return
        chain = chain.then(async () => {
          const buf = await e.data.arrayBuffer()
          let binary = ''
          const bytes = new Uint8Array(buf)
          const step = 0x8000
          for (let i = 0; i < bytes.length; i += step) {
            binary += String.fromCharCode(...bytes.subarray(i, i + step))
          }
          await window.api.record.chunk(btoa(binary))
        })
      }
      recorder.onstop = () => {
        void chain.then(() => {
          cleanup()
          void window.api.record.done()
        })
      }
      stream.getVideoTracks()[0]?.addEventListener('ended', () => {
        hideVirtualCursor()
        if (recorder && recorder.state !== 'inactive') recorder.stop()
      })
      recorder.start(500)
      void window.api.record.ready(picked.ext)
    } catch (error) {
      hideVirtualCursor()
      cleanup()
      void window.api.record.fail(error instanceof Error ? error.message : String(error))
    }
  }

  const stop = () => {
    hideVirtualCursor()
    if (recorder && recorder.state !== 'inactive') recorder.stop()
    else {
      cleanup()
      void window.api.record.done()
    }
  }

  const off = window.api.record.onCmd((cmd) => {
    if (cmd.action === 'start') void start(cmd.showCursor ?? true)
    else stop()
  })
  cmdOff = () => {
    off()
    cmdOff = null
  }
  return cmdOff
}

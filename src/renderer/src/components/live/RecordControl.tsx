import { useEffect, useState } from 'react'
import { Camera, FolderOpen, Loader2, Square, Video } from 'lucide-react'
import { toast } from 'sonner'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import type { RecordingState } from '../../../../shared/types'

const SHOW_CURSOR_KEY = 'yuncast.record.showCursor'

function formatRecDuration(startedAt?: number): string {
  const sec = Math.max(0, Math.floor((Date.now() - (startedAt ?? Date.now())) / 1000))
  const mm = String(Math.floor(sec / 60)).padStart(2, '0')
  const ss = String(sec % 60).padStart(2, '0')
  return `${mm}:${ss}`
}

export function useRecording(): RecordingState {
  const [state, setState] = useState<RecordingState>({ recording: false })
  useEffect(() => {
    void window.api.record.state().then(setState)
    return window.api.record.onState(setState)
  }, [])
  return state
}

async function toggleRecording(recording: boolean, showCursor: boolean): Promise<boolean> {
  if (recording) {
    const result = await window.api.record.stop()
    if (result.ok) {
      toast.success('录屏已保存（含内录混音音轨）', {
        description: result.file,
        action: {
          label: '定位文件',
          onClick: () => void window.api.record.openDir(result.file)
        }
      })
    } else {
      toast.error('停止录制失败', { description: result.error })
    }
    return result.ok
  }
  const result = await window.api.record.start(undefined, showCursor)
  if (result.ok) {
    toast.success('开始录制当前窗口与内录声音')
  } else {
    toast.error('启动录制失败', { description: result.error })
  }
  return result.ok
}

async function takeWindowScreenshot(): Promise<void> {
  const result = await window.api.record.screenshot()
  if (result.ok) {
    toast.success('窗口截图已保存', {
      description: result.file,
      action: {
        label: '定位文件',
        onClick: () => void window.api.record.openDir(result.file)
      }
    })
  } else {
    toast.error('截图失败', { description: result.error })
  }
}

/** ⋯ 应用菜单里的「录屏与截图」子菜单 */
export function RecordMenuSub() {
  const state = useRecording()
  const [busy, setBusy] = useState(false)
  const [showCursor, setShowCursor] = useState(() => localStorage.getItem(SHOW_CURSOR_KEY) !== '0')
  const [, forceTick] = useState(0)

  useEffect(() => {
    if (!state.recording) return
    const timer = setInterval(() => forceTick((n) => n + 1), 1000)
    return () => clearInterval(timer)
  }, [state.recording])

  const onToggle = () => {
    setBusy(true)
    void toggleRecording(state.recording, showCursor).finally(() => setBusy(false))
  }

  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <Video className="size-3.5" />
        录屏与截图
        {state.recording && <span className="ml-auto size-2 rounded-full bg-red-500" />}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-56">
        {state.recording && (
          <>
            <DropdownMenuLabel className="font-normal text-muted-foreground">
              录制中 · {formatRecDuration(state.startedAt)}
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem disabled={busy} onSelect={onToggle}>
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : state.recording ? <Square className="size-3.5" /> : <Video className="size-3.5" />}
          {state.recording ? '停止录屏' : '开始录屏'}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void takeWindowScreenshot()}>
          <Camera className="size-3.5" />
          截图当前窗口
        </DropdownMenuItem>
        <DropdownMenuCheckboxItem
          checked={showCursor}
          disabled={state.recording}
          onCheckedChange={(checked) => {
            const on = checked === true
            setShowCursor(on)
            localStorage.setItem(SHOW_CURSOR_KEY, on ? '1' : '0')
          }}
        >
          画面里显示鼠标指针
        </DropdownMenuCheckboxItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => void window.api.record.openDir(state.lastFile)}>
          <FolderOpen className="size-3.5" />
          打开录像目录
        </DropdownMenuItem>
        <DropdownMenuLabel className="text-[11px] font-normal leading-4 text-muted-foreground">
          仅采本应用窗口 + 内录混音声音，遮挡或切窗不影响画面
        </DropdownMenuLabel>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

/**
 * 顶部栏快捷录屏胶囊：
 * - 未录制时：精简「录屏」下拉按钮（一键开录 / 截图 / 打开目录 / 鼠标指针开关）；
 * - 录制中时：醒目红点呼吸 + 实时读秒胶囊，点击立即停止并落盘。
 */
export function RecordToolbarButton() {
  const state = useRecording()
  const [busy, setBusy] = useState(false)
  const [showCursor, setShowCursor] = useState(() => localStorage.getItem(SHOW_CURSOR_KEY) !== '0')
  const [, forceTick] = useState(0)

  useEffect(() => {
    if (!state.recording) return
    const timer = setInterval(() => forceTick((n) => n + 1), 1000)
    return () => clearInterval(timer)
  }, [state.recording])

  if (state.recording || busy) {
    return (
      <button
        type="button"
        disabled={busy}
        title="正在录制窗口画面与内录声音，点击停止并保存 MP4"
        onClick={() => {
          setBusy(true)
          void toggleRecording(true, showCursor).finally(() => setBusy(false))
        }}
        className={cn(
          'inline-flex items-center gap-1.5 rounded-full bg-red-500/12 px-2.5 py-0.5 text-[11px] font-medium text-red-600 transition-colors hover:bg-red-500/20 disabled:opacity-60 dark:text-red-400'
        )}
      >
        {busy ? (
          <Loader2 className="size-3 animate-spin" />
        ) : (
          <span className="relative flex size-2">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-red-500 opacity-65" />
            <span className="relative inline-flex size-2 rounded-full bg-red-500" />
          </span>
        )}
        <span className="tabular-nums">{busy ? '封装中…' : formatRecDuration(state.startedAt)}</span>
        {!busy && <Square className="size-2.5 fill-current opacity-80" />}
      </button>
    )
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          title="应用窗口录屏与截图（带内录混音声音）"
          className="inline-flex h-6 items-center gap-1 rounded-full px-2 text-[11px] font-medium text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground data-[state=open]:bg-muted data-[state=open]:text-foreground"
        >
          <Video className="size-3.5" />
          <span>录屏</span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuItem
          disabled={busy}
          onSelect={() => {
            setBusy(true)
            void toggleRecording(false, showCursor).finally(() => setBusy(false))
          }}
        >
          <Video className="size-3.5 text-red-500" />
          开始窗口录屏
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void takeWindowScreenshot()}>
          <Camera className="size-3.5" />
          截图当前窗口
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuCheckboxItem
          checked={showCursor}
          onCheckedChange={(checked) => {
            const on = checked === true
            setShowCursor(on)
            localStorage.setItem(SHOW_CURSOR_KEY, on ? '1' : '0')
          }}
        >
          画面里显示鼠标指针
        </DropdownMenuCheckboxItem>
        <DropdownMenuItem onSelect={() => void window.api.record.openDir(state.lastFile)}>
          <FolderOpen className="size-3.5" />
          打开录像目录
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-[11px] font-normal leading-4 text-muted-foreground">
          只录本应用窗口 + 内录声音，合成 MP4
        </DropdownMenuLabel>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

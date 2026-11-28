import { useEffect, useRef, useState } from 'react'
import { Bot, MessageSquare, PanelRight, PictureInPicture2, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useAppStore } from '../stores/useAppStore'
import { useLiveStore } from '../stores/useLiveStore'
import { DirectorConsole } from './LivePage'
import { CommentList } from './live/CommentList'
import { EventStream } from './live/EventStream'

const FLOAT_KEY = 'yuncast.agent-panel.float:v1'
const LEGACY_FLOAT_KEY = 'yuncast.agent-panel.float'
const BALL_KEY = 'yuncast.agent-panel.ball:v1'
const TITLEBAR_H = 36
const BALL_SIZE = 48

type FloatRect = { x: number; y: number; width: number; height: number }
type BallPos = { x: number; y: number }

function clampBall(pos: BallPos): BallPos {
  const maxX = Math.max(12, window.innerWidth - BALL_SIZE - 12)
  const maxY = Math.max(TITLEBAR_H + 12, window.innerHeight - BALL_SIZE - 12)
  return {
    x: Math.max(12, Math.min(maxX, pos.x)),
    y: Math.max(TITLEBAR_H + 12, Math.min(maxY, pos.y))
  }
}

function initialBallPos(): BallPos {
  try {
    const stored = JSON.parse(localStorage.getItem(BALL_KEY) ?? '') as Partial<BallPos>
    if (typeof stored.x === 'number' && typeof stored.y === 'number') {
      return clampBall({ x: stored.x, y: stored.y })
    }
  } catch {}
  return clampBall({ x: window.innerWidth - BALL_SIZE - 24, y: window.innerHeight - BALL_SIZE - 116 })
}

const CONTEXT_LABEL: Record<string, string> = {
  draft: '正在协助写稿',
  live: '直播场控模式',
  general: '导演工作台'
}

function clampRect(rect: FloatRect): FloatRect {
  const width = Math.max(340, Math.min(window.innerWidth - 16, rect.width))
  const height = Math.max(320, Math.min(window.innerHeight - TITLEBAR_H - 16, rect.height))
  return {
    width,
    height,
    x: Math.max(8, Math.min(window.innerWidth - width - 8, rect.x)),
    y: Math.max(TITLEBAR_H + 8, Math.min(window.innerHeight - height - 8, rect.y))
  }
}

function initialRect(): FloatRect {
  try {
    const stored = JSON.parse(
      localStorage.getItem(FLOAT_KEY) ?? localStorage.getItem(LEGACY_FLOAT_KEY) ?? ''
    ) as FloatRect
    if (stored.width >= 340 && stored.height >= 420) return clampRect(stored)
  } catch {}
  return clampRect({ x: Math.max(20, window.innerWidth - 420), y: TITLEBAR_H + 8, width: 380, height: 620 })
}

/**
 * 右侧统一场控面板（停靠 / 悬浮）：
 * - 「导演」Tab：与 AI 导演对话写稿、改稿、实时指令
 * - 「互动」Tab：直播间实时评论流 + 交给导演的事件流（开播时与左侧话术轨同屏对照）
 */
export function AgentPanel() {
  const mode = useAppStore((s) => s.agentPanelMode)
  const tab = useAppStore((s) => s.agentPanelTab)
  const context = useAppStore((s) => s.agentPanelContext)
  const width = useAppStore((s) => s.agentPanelWidth)
  const setMode = useAppStore((s) => s.setAgentPanelMode)
  const setTab = useAppStore((s) => s.setAgentPanelTab)
  const setContext = useAppStore((s) => s.setAgentPanelContext)
  const setWidth = useAppStore((s) => s.setAgentPanelWidth)
  const agent = useAppStore((s) => s.agent)
  const comments = useLiveStore((s) => s.comments)
  const inboxEvents = useLiveStore((s) => s.inboxEvents)

  const [directorName, setDirectorName] = useState('小云')
  const [liveSubTab, setLiveSubTab] = useState<'comments' | 'events'>('comments')
  const [rect, setRect] = useState<FloatRect>(initialRect)
  const [ballPos, setBallPos] = useState<BallPos>(initialBallPos)
  const ballDragRef = useRef<{
    startX: number
    startY: number
    originX: number
    originY: number
    moved: boolean
  } | null>(null)
  const dragRef = useRef<{
    kind: 'move' | 'resize' | 'dock'
    x: number
    y: number
    rect: FloatRect
    width: number
  } | null>(null)

  useEffect(() => {
    const onResize = () => {
      setBallPos((prev) => clampBall(prev))
      setRect((prev) => clampRect(prev))
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => {
    if (!('api' in window)) return
    void window.api.director.get().then((director) => setDirectorName(director?.name?.trim() || '小云'))
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'j') {
        event.preventDefault()
        setMode(
          mode === 'minimized' ? (useAppStore.getState().page === 'live' ? 'docked' : 'floating') : 'minimized'
        )
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [mode, setMode])

  useEffect(() => {
    const move = (event: PointerEvent) => {
      const start = dragRef.current
      if (!start) return
      if (start.kind === 'dock') {
        setWidth(start.width + start.x - event.clientX)
        return
      }
      if (start.kind === 'move') {
        const next = clampRect({
          ...start.rect,
          x: start.rect.x + event.clientX - start.x,
          y: start.rect.y + event.clientY - start.y
        })
        setRect(next)
        if (event.clientX >= window.innerWidth - 18) setMode('docked')
        return
      }
      setRect(
        clampRect({
          ...start.rect,
          width: start.rect.width + event.clientX - start.x,
          height: start.rect.height + event.clientY - start.y
        })
      )
    }
    const up = () => {
      if (dragRef.current?.kind !== 'dock') localStorage.setItem(FLOAT_KEY, JSON.stringify(rect))
      dragRef.current = null
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
  }, [rect, setMode, setWidth])

  const minimized = mode === 'minimized'
  const floating = mode === 'floating'
  const activeEvents = inboxEvents.filter((e) => e.state === 'new' || e.state === 'seen').length
  const interactionTotal = comments.length + activeEvents

  return (
    <>
      {/* 最小化态：可自由拖动的圆形悬浮球（区分拖动与点击，位置持久化） */}
      {minimized && (
        <button
          type="button"
          style={{ left: ballPos.x, top: ballPos.y, width: BALL_SIZE, height: BALL_SIZE }}
          className="fixed z-50 flex cursor-grab items-center justify-center rounded-full border bg-background shadow-lg transition-shadow hover:shadow-xl active:cursor-grabbing"
          title="点击打开导演与互动 · 按住可任意拖动 (Ctrl+J)"
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId)
            ballDragRef.current = {
              startX: event.clientX,
              startY: event.clientY,
              originX: ballPos.x,
              originY: ballPos.y,
              moved: false
            }
          }}
          onPointerMove={(event) => {
            const drag = ballDragRef.current
            if (!drag) return
            const dx = event.clientX - drag.startX
            const dy = event.clientY - drag.startY
            if (!drag.moved && Math.hypot(dx, dy) > 4) drag.moved = true
            if (drag.moved) {
              setBallPos(clampBall({ x: drag.originX + dx, y: drag.originY + dy }))
            }
          }}
          onPointerUp={(event) => {
            const drag = ballDragRef.current
            ballDragRef.current = null
            if (!drag) return
            if (drag.moved) {
              const next = clampBall({
                x: drag.originX + (event.clientX - drag.startX),
                y: drag.originY + (event.clientY - drag.startY)
              })
              setBallPos(next)
              try {
                localStorage.setItem(BALL_KEY, JSON.stringify(next))
              } catch {}
              return
            }
            setMode(useAppStore.getState().page === 'live' ? 'docked' : 'floating')
          }}
        >
          <Bot className="size-5 text-foreground" />
          {agent.state === 'error' ? (
            <span
              className="absolute -top-0.5 -right-0.5 size-3 rounded-full border-2 border-background bg-destructive"
              title={agent.error ?? '导演调用出错'}
            />
          ) : agent.busy ? (
            <span className="absolute -top-0.5 -right-0.5 size-3 animate-pulse rounded-full border-2 border-background bg-primary" />
          ) : interactionTotal > 0 ? (
            <span className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-medium text-primary-foreground">
              {interactionTotal > 99 ? '99+' : interactionTotal}
            </span>
          ) : null}
        </button>
      )}
      <aside
      className={cn(
        'fixed z-40 flex min-h-0 flex-col overflow-hidden border bg-background',
        minimized && 'invisible pointer-events-none',
        floating ? 'rounded-xl shadow-xl' : 'right-0 bottom-0 border-y-0 border-r-0 shadow-sm'
      )}
      style={
        floating
          ? { left: rect.x, top: rect.y, width: rect.width, height: rect.height }
          : { top: TITLEBAR_H, width }
      }
    >
      {!floating && (
        <div
          className="absolute inset-y-0 left-0 z-10 w-1.5 cursor-col-resize hover:bg-primary/20"
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId)
            dragRef.current = { kind: 'dock', x: event.clientX, y: event.clientY, rect, width }
          }}
        />
      )}

      {/* 顶部双 Tab 切换栏 */}
      <header
        className={cn('flex h-11 shrink-0 items-center gap-1.5 border-b px-2.5', floating && 'cursor-move')}
        onPointerDown={(event) => {
          if (!floating || (event.target as HTMLElement).closest('button')) return
          dragRef.current = { kind: 'move', x: event.clientX, y: event.clientY, rect, width }
        }}
      >
        <div className="inline-flex items-center rounded-lg bg-muted/60 p-0.5">
          <button
            type="button"
            onClick={() => setTab('director')}
            className={cn(
              'inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[12px] transition-colors',
              tab === 'director'
                ? 'bg-background font-medium text-foreground shadow-[0_1px_2px_rgba(0,0,0,.06)]'
                : 'text-muted-foreground hover:text-foreground'
            )}
          >
            <span
              className={cn(
                'size-1.5 shrink-0 rounded-full',
                agent.state === 'error'
                  ? 'bg-destructive'
                  : agent.busy
                    ? 'animate-pulse bg-primary'
                    : agent.state === 'running'
                      ? 'bg-emerald-500'
                      : 'bg-muted-foreground/40'
              )}
            />
            <Bot className="size-3.5" />
            <span>{directorName}</span>
          </button>

          <button
            type="button"
            onClick={() => setTab('interaction')}
            className={cn(
              'inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[12px] transition-colors',
              tab === 'interaction'
                ? 'bg-background font-medium text-foreground shadow-[0_1px_2px_rgba(0,0,0,.06)]'
                : 'text-muted-foreground hover:text-foreground'
            )}
          >
            <MessageSquare className="size-3.5" />
            <span>直播互动</span>
            {interactionTotal > 0 && (
              <span className="rounded-full bg-primary/15 px-1.5 text-[10px] font-medium text-primary">
                {interactionTotal}
              </span>
            )}
          </button>
        </div>

        <div className="ml-auto flex items-center gap-0.5">
          <Button
            variant="ghost"
            size="icon-sm"
            className="size-7"
            onClick={() => setMode(floating ? 'docked' : 'floating')}
            title={floating ? '停靠到右侧' : '切换为悬浮窗'}
          >
            {floating ? <PanelRight className="size-3.5" /> : <PictureInPicture2 className="size-3.5" />}
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            className="size-7"
            onClick={() => setMode('minimized')}
            title="收起面板 (Ctrl+J)"
          >
            <X className="size-3.5" />
          </Button>
        </div>
      </header>

      {/* 导演上下文条 */}
      {tab === 'director' && context && (
        <div className="flex shrink-0 items-center gap-2 border-b bg-muted/25 px-3 py-1.5 text-[11.5px] text-muted-foreground">
          <span className="min-w-0 flex-1 truncate">{CONTEXT_LABEL[context.kind]}</span>
          <button
            type="button"
            className="hover:text-foreground"
            onClick={() => setContext(null)}
            title="清除提示"
          >
            <X className="size-3" />
          </button>
        </div>
      )}

      {/* 保持 DirectorConsole 常驻挂载避免切 Tab 丢输入框草稿 */}
      <div className={cn('min-h-0 flex-1 flex-col', tab === 'director' ? 'flex' : 'hidden')}>
        <DirectorConsole active={tab === 'director' && !minimized} onUnread={() => {}} />
      </div>

      {/* 直播互动 Tab：评论流 / 事件流 */}
      {tab === 'interaction' && (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex shrink-0 items-center gap-1 border-b px-3 py-2 text-[12px]">
            <button
              type="button"
              onClick={() => setLiveSubTab('comments')}
              className={cn(
                'rounded-md px-2.5 py-1 transition-colors',
                liveSubTab === 'comments'
                  ? 'bg-muted font-medium text-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              评论流 · {comments.length}
            </button>
            <button
              type="button"
              onClick={() => setLiveSubTab('events')}
              className={cn(
                'rounded-md px-2.5 py-1 transition-colors',
                liveSubTab === 'events'
                  ? 'bg-muted font-medium text-foreground'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              导演事件 · {activeEvents}
            </button>
          </div>
          <div className="flex min-h-0 flex-1 flex-col">
            {liveSubTab === 'comments' ? (
              <CommentList comments={comments} />
            ) : (
              <EventStream events={inboxEvents} />
            )}
          </div>
        </div>
      )}

      {floating && (
        <div
          className="absolute right-0 bottom-0 size-4 cursor-nwse-resize"
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId)
            dragRef.current = { kind: 'resize', x: event.clientX, y: event.clientY, rect, width }
          }}
        />
      )}
    </aside>
    </>
  )
}

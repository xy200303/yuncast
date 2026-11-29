import { useEffect, useRef } from 'react'
import { MessageSquareText, Sparkles } from 'lucide-react'
import type { LiveComment } from '../../../../shared/types'

/**
 * 评论列表（V3 逐条悬停「AI 回这句」版）。
 * 保持自动滚到最新；当传入 onReply 时，悬停任意一条弹幕即可一键让导演针对该条评论自然口播回应。
 */
export function CommentList({
  comments,
  onReply,
  canReply = true
}: {
  comments: LiveComment[]
  onReply?: (comment: LiveComment) => void
  canReply?: boolean
}) {
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = listRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [comments])

  if (comments.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 text-muted-foreground">
        <MessageSquareText className="size-8" strokeWidth={1.25} />
        <p className="text-sm">还没有评论，开连接器的演示模式试试</p>
      </div>
    )
  }
  return (
    <div ref={listRef} className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-3 pt-2 pb-2">
      {comments.map((comment) => (
        <div
          key={comment.id}
          className="group flex items-baseline justify-between gap-2 rounded-lg px-2 py-1 text-[13px] transition-colors hover:bg-muted/45"
        >
          <div className="flex min-w-0 flex-1 items-baseline gap-2">
            <span className="shrink-0 font-mono text-[11px] text-muted-foreground/80">
              {new Date(comment.ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
            </span>
            <span className="shrink-0 font-medium text-primary">{comment.author}</span>
            <span className="min-w-0 break-words text-foreground/90">{comment.content}</span>
          </div>
          {onReply && (
            <button
              type="button"
              disabled={!canReply}
              onClick={() => onReply(comment)}
              title={canReply ? `指示 AI 直播导演立即回复「${comment.author}」` : '开播后可一键让 AI 回复评论'}
              className="inline-flex shrink-0 items-center gap-1 rounded-md border border-primary/25 bg-primary/8 px-2 py-0.5 text-[11px] font-medium text-primary opacity-0 transition-opacity hover:bg-primary/15 disabled:cursor-not-allowed disabled:opacity-30 group-hover:opacity-100"
            >
              <Sparkles className="size-3" />
              AI 回这句
            </button>
          )}
        </div>
      ))}
    </div>
  )
}

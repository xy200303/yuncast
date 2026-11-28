import { useEffect, useRef, useState } from 'react'
import { Loader2, WandSparkles } from 'lucide-react'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { AutoResponsePicker } from './AutoResponsePicker'
import type { Program, SessionConfig } from '../../../../shared/types'

/**
 * 自动响应配置弹窗（本场唯一的互动接线入口，播出中实时生效）。
 */
export function AutoResponseDialog({
  open,
  onOpenChange,
  program,
  session,
  onSessionSaved
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  program: Program | null
  session: SessionConfig | null
  onSessionSaved: (session: SessionConfig) => void
}) {
  const ensuring = useRef(false)
  const [ensureFailed, setEnsureFailed] = useState(false)
  useEffect(() => {
    if (!open || !program || session) return
    if (ensuring.current) return
    ensuring.current = true
    setEnsureFailed(false)
    void window.api.sessionConfig
      .ensure(program.id)
      .then((next) => {
        if (next) onSessionSaved(next)
        else setEnsureFailed(true)
      })
      .catch(() => setEnsureFailed(true))
      .finally(() => {
        ensuring.current = false
      })
  }, [open, program, session, onSessionSaved])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex w-[460px] max-w-[94vw] flex-col gap-0 overflow-hidden p-0 sm:max-w-[460px]">
        <DialogHeader className="shrink-0 border-b px-6 pt-5 pb-3.5 pr-12">
          <DialogTitle className="flex items-center gap-2 text-[15px]">
            <WandSparkles className="size-4 text-primary" />
            自动响应
          </DialogTitle>
          <p className="mt-0.5 text-[12px] text-muted-foreground">
            设置哪些直播间互动交给导演处理，修改立即生效，播出中可随时调整。
          </p>
        </DialogHeader>
        <div className="px-6 py-5">
          {!program ? (
            <p className="py-4 text-center text-xs text-muted-foreground">先打开一个项目，再配置自动响应。</p>
          ) : session ? (
            <AutoResponsePicker programId={program.id} session={session} onSaved={onSessionSaved} />
          ) : ensureFailed ? (
            <p className="py-4 text-center text-xs text-destructive">没能加载本场开关，请关闭后重试。</p>
          ) : (
            <div className="flex items-center justify-center gap-2 py-6 text-xs text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              正在加载配置…
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

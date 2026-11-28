import { useEffect, useState } from 'react'
import { Radio } from 'lucide-react'
import { toast } from 'sonner'
import { Checkbox } from '@/components/ui/checkbox'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'
import type { SessionConfig, Trigger } from '../../../../shared/types'

/**
 * 自动响应配置（本场互动总闸 + 2 列网格触发器卡片）：
 * 播出中实时生效，不写回全局预设。
 */
export function AutoResponsePicker({
  programId,
  session,
  onSaved,
  compact = false
}: {
  programId: string
  session: SessionConfig
  onSaved?: (session: SessionConfig) => void
  compact?: boolean
}) {
  const [triggers, setTriggers] = useState<Trigger[]>([])
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    void window.api.trigger.list().then((list) => setTriggers(list.filter((item) => item.enabled)))
  }, [])

  const save = async (
    patch: Partial<Pick<SessionConfig, 'allowLiveEvents' | 'enabledTriggerIds'>>
  ): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      const saved = await window.api.sessionConfig.patch(programId, patch)
      if (saved) onSaved?.(saved)
      else toast.error('自动响应没保存上', { description: '本场配置不存在，请先保存一次本场准备' })
    } finally {
      setBusy(false)
    }
  }

  const toggle = (triggerId: string, on: boolean): void => {
    const next = on
      ? [...new Set([...session.enabledTriggerIds, triggerId])]
      : session.enabledTriggerIds.filter((id) => id !== triggerId)
    void save({ enabledTriggerIds: next })
  }

  const enabledCount = triggers.filter((t) => session.enabledTriggerIds.includes(t.id)).length
  const allSelected = triggers.length > 0 && enabledCount === triggers.length

  return (
    <div className={compact ? 'flex flex-col gap-2.5' : 'flex flex-col gap-4'}>
      {/* 总开关卡片 */}
      <div
        className={cn(
          'flex items-center justify-between gap-3 rounded-xl border px-4 py-3 transition-colors',
          session.allowLiveEvents ? 'border-primary/25 bg-primary/[0.04]' : 'bg-muted/20'
        )}
      >
        <div className="flex min-w-0 items-center gap-3">
          <div
            className={cn(
              'flex size-8 shrink-0 items-center justify-center rounded-lg',
              session.allowLiveEvents
                ? 'bg-primary/12 text-primary'
                : 'bg-muted text-muted-foreground'
            )}
          >
            <Radio className="size-4" />
          </div>
          <div className="min-w-0">
            <p className="text-[13px] font-medium">允许导演响应直播间动态</p>
            <p className="mt-0.5 text-[11.5px] text-muted-foreground">
              关闭后仅按文稿顺序播报，不介入评论、礼物与进场事件
            </p>
          </div>
        </div>
        <Switch
          checked={session.allowLiveEvents}
          disabled={busy}
          onCheckedChange={(checked) => void save({ allowLiveEvents: checked })}
        />
      </div>

      {/* 触发器 2 列网格 */}
      {session.allowLiveEvents && (
        <div className="space-y-2">
          <div className="flex items-center justify-between px-0.5 text-[11.5px]">
            <span className="font-medium text-muted-foreground">
              响应场景（已启用 {enabledCount}/{triggers.length}）
            </span>
            {triggers.length > 0 && (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void save({
                    enabledTriggerIds: allSelected ? [] : triggers.map((t) => t.id)
                  })
                }
                className="text-primary hover:underline disabled:opacity-50"
              >
                {allSelected ? '全部取消' : '全部启用'}
              </button>
            )}
          </div>

          {triggers.length === 0 ? (
            <p className="rounded-lg border border-dashed py-4 text-center text-xs text-muted-foreground">
              暂无可用的自动响应规则
            </p>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              {triggers.map((trigger) => {
                const checked = session.enabledTriggerIds.includes(trigger.id)
                return (
                  <label
                    key={trigger.id}
                    className={cn(
                      'flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2.5 text-[12.5px] transition-colors',
                      checked
                        ? 'border-primary/30 bg-primary/[0.04] font-medium text-foreground'
                        : 'border-border/80 bg-card text-muted-foreground hover:bg-muted/30 hover:text-foreground'
                    )}
                  >
                    <Checkbox
                      checked={checked}
                      disabled={busy}
                      onCheckedChange={(v) => toggle(trigger.id, v === true)}
                    />
                    <span className="truncate">{trigger.name}</span>
                  </label>
                )
              })}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

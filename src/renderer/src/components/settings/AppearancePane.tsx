import { Check, Monitor, Moon, Sun } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { useAppStore } from '../../stores/useAppStore'
import { APP_ACCENTS, APP_ACCENT_META, type AppAccent, type AppTheme } from '../../../../shared/types'

const THEME_OPTIONS: { id: AppTheme; label: string; desc: string; icon: typeof Sun }[] = [
  { id: 'light', label: '浅色', desc: '明亮清爽', icon: Sun },
  { id: 'dark', label: '深色', desc: '夜间护眼', icon: Moon },
  { id: 'system', label: '跟随系统', desc: '自动切换', icon: Monitor }
]

export function AppearancePane() {
  const theme = useAppStore((s) => s.theme)
  const accent = useAppStore((s) => s.accent)
  const setTheme = useAppStore((s) => s.setTheme)
  const setAccent = useAppStore((s) => s.setAccent)

  const saveTheme = (value: AppTheme) => {
    setTheme(value).catch((e) =>
      toast.error('保存主题失败', { description: e instanceof Error ? e.message : String(e) })
    )
  }

  const saveAccent = (value: AppAccent) => {
    setAccent(value).catch((e) =>
      toast.error('保存配色失败', { description: e instanceof Error ? e.message : String(e) })
    )
  }

  return (
    <section className="max-w-xl space-y-5">
      <div>
        <h3 className="text-[14px] font-semibold">外观与主题</h3>
        <p className="mt-0.5 text-xs text-muted-foreground">切换界面明暗模式与品牌点缀色，改动实时生效</p>
      </div>

      {/* 明暗模式：3 列直观卡片 */}
      <div className="space-y-2">
        <p className="text-xs font-medium text-foreground/80">明暗模式</p>
        <div className="grid grid-cols-3 gap-2.5">
          {THEME_OPTIONS.map((option) => {
            const Icon = option.icon
            const active = theme === option.id
            return (
              <button
                key={option.id}
                type="button"
                onClick={() => saveTheme(option.id)}
                className={cn(
                  'flex flex-col items-start gap-2 rounded-xl border p-3.5 text-left transition-all',
                  active
                    ? 'border-primary bg-primary/[0.05] ring-1 ring-primary/25'
                    : 'bg-card hover:bg-muted/30'
                )}
              >
                <div className="flex w-full items-center justify-between">
                  <div
                    className={cn(
                      'flex size-7 items-center justify-center rounded-lg',
                      active ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground'
                    )}
                  >
                    <Icon className="size-4" />
                  </div>
                  {active && <Check className="size-3.5 text-primary" />}
                </div>
                <div>
                  <p className="text-[13px] font-medium">{option.label}</p>
                  <p className="text-[11px] text-muted-foreground">{option.desc}</p>
                </div>
              </button>
            )
          })}
        </div>
      </div>

      {/* 点缀色：色块胶囊直选 */}
      <div className="space-y-2">
        <p className="text-xs font-medium text-foreground/80">主题点缀色</p>
        <div className="flex flex-wrap gap-2">
          {APP_ACCENTS.map((id) => {
            const active = accent === id
            const meta = APP_ACCENT_META[id]
            return (
              <button
                key={id}
                type="button"
                onClick={() => saveAccent(id)}
                className={cn(
                  'inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-xs transition-all',
                  active
                    ? 'border-primary bg-primary/[0.06] font-medium text-foreground ring-1 ring-primary/20'
                    : 'bg-card text-muted-foreground hover:bg-muted/30 hover:text-foreground'
                )}
              >
                <span
                  className="flex size-3.5 items-center justify-center rounded-full"
                  style={{ background: meta.light }}
                >
                  {active && <Check className="size-2.5 text-white" />}
                </span>
                <span>{meta.label.replace('（默认）', '')}</span>
              </button>
            )
          })}
        </div>
      </div>
    </section>
  )
}

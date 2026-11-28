import type { CSSProperties } from 'react'
import {
  AudioLines,
  BarChart3,
  BookOpen,
  FileEdit,
  History,
  PanelLeft,
  Radio,
  Settings,
  type LucideIcon
} from 'lucide-react'
import logoUrl from '../../assets/logo.svg'
import { BRAND_NAME_EN, BRAND_NAME_ZH } from '../../../shared/brand'
import { useSidebar } from '@/components/ui/sidebar'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { useAppStore, selectLlmReady, type NavPage } from '../stores/useAppStore'

const drag = { WebkitAppRegion: 'drag' } as CSSProperties
const noDrag = { WebkitAppRegion: 'no-drag' } as CSSProperties

/**
 * 项目工作区侧边栏导航：
 *   项目  —— 工作台（写稿与配音）、直播台（开播与互动）、资料库（参考文档与事实卡）
 *   全局  —— 声音库（主播声音与系统音色）
 *   数据  —— 场次记录、数据与用量
 */
export const NAV_ITEMS: { id: NavPage; label: string; icon: LucideIcon; section: string }[] = [
  { id: 'studio', label: '工作台', icon: FileEdit, section: '项目' },
  { id: 'onair', label: '直播台', icon: Radio, section: '项目' },
  { id: 'materials', label: '资料库', icon: BookOpen, section: '项目' },
  { id: 'voices', label: '声音库', icon: AudioLines, section: '全局' },
  { id: 'sessions', label: '场次记录', icon: History, section: '数据' },
  { id: 'stats', label: '数据与用量', icon: BarChart3, section: '数据' }
]

/**
 * 应用侧边栏。不用 shadcn Sidebar 的 fixed 布局：
 * 那一层会和文档流占位各画一次，在 Electron 里左边会露出重影。
 * 收纳状态仍走 SidebarProvider（w-[196px] ↔ w-12）。
 */
export function AppSidebar() {
  const { state, toggleSidebar } = useSidebar()
  const collapsed = state === 'collapsed'
  const page = useAppStore((s) => s.page)
  const setPage = useAppStore((s) => s.setPage)
  const live = useAppStore((s) => s.agent.live === true)
  const connections = useAppStore((s) => s.connections)
  const director = useAppStore((s) => s.config.director)
  const ttsConnections = useAppStore((s) => s.ttsConnections)
  const llmOk = selectLlmReady(connections, director)
  const ttsOk = ttsConnections.some((c) => c.ready)
  const needsSetup = !llmOk || !ttsOk

  return (
    <div
      className={cn(
        'flex h-full shrink-0 flex-col overflow-hidden border-r bg-sidebar text-sidebar-foreground transition-[width] duration-200',
        collapsed ? 'w-12 min-w-12 max-w-12' : 'w-[196px] min-w-[196px] max-w-[196px]'
      )}
    >
      {/* 顶行：和菜单栏同高（h-9），整行可拖 */}
      <div
        className={cn('flex h-9 shrink-0 items-center gap-2 border-b', collapsed ? 'justify-center' : 'px-3')}
        style={drag}
      >
        {!collapsed && (
          <>
            <img src={logoUrl} alt={BRAND_NAME_ZH} className="size-5 shrink-0" />
            <span className="min-w-0 flex-1 truncate text-[13.5px] font-semibold">
              {BRAND_NAME_ZH}
              <span className="ml-1 text-[11px] font-normal text-muted-foreground">{BRAND_NAME_EN}</span>
            </span>
          </>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          title={collapsed ? '展开侧边栏' : '收纳侧边栏'}
          style={noDrag}
          onClick={toggleSidebar}
        >
          <PanelLeft />
        </Button>
      </div>

      {/* 图标导航 */}
      <nav className={cn('flex min-h-0 flex-1 flex-col gap-0.5 py-2.5', collapsed ? 'items-center px-1' : 'px-2')}>
        {NAV_ITEMS.map((item, index) => {
          const Icon = item.icon
          const active = page === item.id
          const showSection = index === 0 || NAV_ITEMS[index - 1].section !== item.section
          const button = (
            <Button
              key={item.id}
              variant={active ? 'secondary' : 'ghost'}
              size={collapsed ? 'icon' : 'default'}
              className={cn(
                'relative',
                !collapsed && 'h-9 w-full justify-start gap-2.5 px-2.5 text-[13px]',
                collapsed && 'h-9 w-9',
                active && 'font-medium text-primary'
              )}
              onClick={() => setPage(item.id)}
            >
              <Icon className={collapsed ? 'size-[18px]' : 'size-4'} />
              {!collapsed && <span className="flex-1 truncate text-left">{item.label}</span>}
              {item.id === 'onair' && live && (
                <span
                  className={cn(
                    'size-2 animate-pulse rounded-full bg-emerald-500',
                    collapsed && 'absolute top-1.5 right-1.5'
                  )}
                  title="正在播出中"
                />
              )}
            </Button>
          )
          if (!collapsed) {
            return (
              <div key={item.id} className="flex flex-col gap-0.5">
                {showSection && index > 0 && (
                  <p className="mt-2.5 mb-0.5 px-2.5 text-[10.5px] text-muted-foreground/75">{item.section}</p>
                )}
                {button}
              </div>
            )
          }
          return (
            <div key={item.id} className="flex flex-col items-center">
              {showSection && index > 0 && <span className="my-1.5 h-px w-6 bg-border" />}
              <Tooltip>
                <TooltipTrigger asChild>{button}</TooltipTrigger>
                <TooltipContent side="right">{item.label}</TooltipContent>
              </Tooltip>
            </div>
          )
        })}
      </nav>

      {/* 底部：设置入口（弹窗，不占页面流） */}
      <div className={cn('shrink-0 border-t p-2', collapsed && 'flex justify-center px-1')}>
        {(() => {
          const button = (
            <Button
              variant="ghost"
              size={collapsed ? 'icon' : 'default'}
              className={cn(
                'relative',
                !collapsed && 'h-9 w-full justify-start gap-2.5 px-2.5 text-[13px]',
                collapsed && 'h-9 w-9'
              )}
              onClick={() => useAppStore.getState().openSettings(llmOk ? (ttsOk ? undefined : 'tts') : 'llm')}
            >
              <Settings className={collapsed ? 'size-[18px]' : 'size-4'} />
              {!collapsed && <span className="flex-1 text-left">设置</span>}
              {needsSetup && (
                <span
                  className={cn(
                    'size-2 rounded-full bg-amber-500',
                    collapsed && 'absolute top-1.5 right-1.5'
                  )}
                  title={!llmOk ? '尚未配置语言模型' : '尚未配置语音合成'}
                />
              )}
            </Button>
          )
          if (!collapsed) return button
          return (
            <Tooltip>
              <TooltipTrigger asChild>{button}</TooltipTrigger>
              <TooltipContent side="right">
                {needsSetup ? '设置（有未完成的 AI 配置）' : '设置'}
              </TooltipContent>
            </Tooltip>
          )
        })()}
      </div>
    </div>
  )
}

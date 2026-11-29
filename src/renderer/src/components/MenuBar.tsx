import type { CSSProperties } from 'react'
import {
  ChevronDown,
  Download,
  FolderOpen,
  FolderSearch,
  MoreHorizontal,
  Plus,
  Upload
} from 'lucide-react'
import { toast } from 'sonner'
import {
  DropdownMenu,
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
import { RecordMenuSub, RecordToolbarButton } from './live/RecordControl'
import { useAppStore } from '../stores/useAppStore'
import { useProjectStore } from '../stores/useProjectStore'
import type { AppEditAction, AppViewAction } from '../../../shared/types'

const drag = { WebkitAppRegion: 'drag' } as CSSProperties
const noDrag = { WebkitAppRegion: 'no-drag' } as CSSProperties

/**
 * 现代单行标题栏（h-9，与左侧边栏顶行与 Windows 系统窗口按钮严格齐平）：
 * - 左侧：项目切换器（切换/新建/打开/导入/导出）+ 精简 ⋯ 应用菜单（编辑/视图/关于）
 * - 中间：窗口拖动区
 * - 右侧：直播状态胶囊（点击可直达「直播台」）
 */
export function MenuBar({
  onCreateProject,
  onOpenProject,
  onOpenFolder,
  onExportProject,
  onImportProject,
  onAbout
}: {
  onCreateProject: () => void
  onOpenProject: () => void
  onOpenFolder: () => void
  onExportProject: () => void
  onImportProject: () => void
  onAbout: () => void
}) {
  const win32 = window.api.platform === 'win32'
  const projects = useProjectStore((s) => s.projects)
  const currentProject = useProjectStore((s) => s.current)
  const openProject = useProjectStore((s) => s.open)
  const agent = useAppStore((s) => s.agent)
  const setPage = useAppStore((s) => s.setPage)
  const running = agent.live === true

  return (
    <div
      className={cn(
        'flex h-9 shrink-0 items-center gap-1 border-b bg-background px-2',
        win32 && 'pr-[140px]'
      )}
      style={drag}
    >
      {/* 项目切换器 */}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            style={noDrag}
            disabled={running}
            title={running ? '播出中暂不可切换项目' : '切换、新建或导入/导出项目'}
            className="flex h-7 max-w-56 items-center gap-1.5 rounded-md px-2 text-[12.5px] font-semibold text-foreground outline-none transition-colors hover:bg-muted data-[state=open]:bg-muted disabled:opacity-70"
          >
            <span className="truncate">{currentProject?.name ?? '选择项目'}</span>
            {!running && <ChevronDown className="size-3.5 shrink-0 opacity-50" />}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-56">
          {projects.length > 0 && (
            <>
              <DropdownMenuLabel className="text-[11px] font-normal text-muted-foreground">
                最近项目
              </DropdownMenuLabel>
              {projects.slice(0, 6).map((proj) => (
                <DropdownMenuItem
                  key={proj.id}
                  disabled={proj.id === currentProject?.id}
                  onSelect={() => {
                    void openProject(proj.id).catch((err) =>
                      toast.error('切换项目失败', {
                        description: err instanceof Error ? err.message : String(err)
                      })
                    )
                  }}
                >
                  <span className="min-w-0 flex-1 truncate">{proj.name}</span>
                  {proj.id === currentProject?.id && (
                    <span className="text-[10.5px] text-primary">当前</span>
                  )}
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
            </>
          )}
          <DropdownMenuItem onSelect={onCreateProject}>
            <Plus className="size-3.5" />
            新建项目…
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onOpenProject}>
            <FolderOpen className="size-3.5" />
            管理全部项目…
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onOpenFolder}>
            <FolderSearch className="size-3.5" />
            打开已有目录…
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={onExportProject} disabled={!currentProject}>
            <Upload className="size-3.5" />
            导出当前项目…
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onImportProject}>
            <Download className="size-3.5" />
            导入项目包…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {/* 精简应用菜单 */}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            style={noDrag}
            title="应用菜单（编辑 / 视图 / 关于）"
            className="flex size-7 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground data-[state=open]:bg-muted"
          >
            <MoreHorizontal className="size-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-44">
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>编辑</DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-36">
              {(
                [
                  ['undo', '撤销'],
                  ['redo', '重做'],
                  ['cut', '剪切'],
                  ['copy', '复制'],
                  ['paste', '粘贴'],
                  ['selectAll', '全选']
                ] as [AppEditAction, string][]
              ).map(([action, label]) => (
                <DropdownMenuItem key={action} onSelect={() => window.api.app.edit(action)}>
                  {label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>视图</DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-40">
              {(
                [
                  ['reload', '重新加载'],
                  ['zoom-in', '放大'],
                  ['zoom-out', '缩小'],
                  ['zoom-reset', '实际大小'],
                  ['fullscreen', '全屏'],
                  ['devtools', '开发者工具']
                ] as [AppViewAction, string][]
              ).map(([action, label]) => (
                <DropdownMenuItem key={action} onSelect={() => window.api.app.view(action)}>
                  {label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSeparator />
          <RecordMenuSub />
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={onAbout}>关于小云播客坊</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {/* 右侧状态胶囊：快捷录屏入口 + 播出态直达直播台 */}
      <div className="ml-auto flex items-center gap-1.5" style={noDrag}>
        <RecordToolbarButton />
        {currentProject && (
          <button
            type="button"
            onClick={() => setPage('onair')}
            title="前往直播台"
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors',
              running
                ? 'bg-emerald-500/12 text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-400'
                : 'bg-muted/70 text-muted-foreground hover:bg-muted'
            )}
          >
            <span
              className={cn(
                'size-1.5 rounded-full',
                running ? 'animate-pulse bg-emerald-500' : 'bg-muted-foreground/45'
              )}
            />
            {running ? '播出中' : '待开播'}
          </button>
        )}
      </div>
    </div>
  )
}

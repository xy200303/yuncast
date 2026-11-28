import { useEffect, useState } from 'react'
import { ArrowRight, CheckCircle2, CircleAlert, FolderOpen, FolderSearch, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useAppStore, selectLlmReady } from '@/stores/useAppStore'
import { useProjectStore } from '@/stores/useProjectStore'
import { ProjectDeleteDialog } from './ProjectDeleteDialog'
import type { ProjectRecord } from '../../../shared/types'

/**
 * 没有打开项目时的主区：产品化的启动页——
 * 顶部给出 AI 能力就绪轻检查，下面是新建/打开主操作与最近项目卡片列表。
 */
export function ProjectWelcome({
  onCreate,
  onOpenList,
  onOpenFolder
}: {
  onCreate: () => void
  onOpenList: () => void
  onOpenFolder: () => void
}) {
  const projects = useProjectStore((s) => s.projects)
  const openProject = useProjectStore((s) => s.open)
  const connections = useAppStore((s) => s.connections)
  const director = useAppStore((s) => s.config.director)
  const ttsConnections = useAppStore((s) => s.ttsConnections)
  const openSettings = useAppStore((s) => s.openSettings)
  const llmOk = selectLlmReady(connections, director)
  const ttsOk = ttsConnections.some((c) => c.ready)
  const [busy, setBusy] = useState('')
  const [deleting, setDeleting] = useState<ProjectRecord | null>(null)

  // 欢迎页出现时重拉一次清单：启动后还没打开过项目，store 里可能是空的
  useEffect(() => {
    void useProjectStore.getState().refresh()
  }, [])

  const enter = async (id: string): Promise<void> => {
    if (busy) return
    setBusy(id)
    try {
      await openProject(id)
    } catch (error) {
      toast.error('打开项目失败', { description: error instanceof Error ? error.message : String(error) })
    } finally {
      setBusy('')
    }
  }

  const recent = projects.slice(0, 6)

  return (
    <div
      className="flex min-h-0 flex-1 justify-center overflow-y-auto px-6 py-12"
      style={{ background: 'radial-gradient(900px 420px at 50% -8%, var(--muted), transparent 70%)' }}
    >
      <div className="w-full max-w-2xl">
        {/* 前置环境检查：没配好时提前提示，避免填完写稿表单才被打断 */}
        {(!llmOk || !ttsOk) && (
          <div className="mb-6 flex flex-wrap items-center gap-2 rounded-xl border border-amber-500/25 bg-amber-500/[0.05] px-4 py-2.5 text-[12px]">
            <CircleAlert className="size-4 shrink-0 text-amber-600" />
            <span className="text-foreground/85">开始前建议先完成基础配置：</span>
            <button
              type="button"
              onClick={() => openSettings('llm')}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[12px] font-medium transition-colors ${
                llmOk
                  ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                  : 'bg-amber-500/15 text-amber-800 hover:bg-amber-500/25 dark:text-amber-300'
              }`}
            >
              {llmOk && <CheckCircle2 className="size-3" />}
              语言模型{llmOk ? '已就绪' : '去配置 →'}
            </button>
            <button
              type="button"
              onClick={() => openSettings('tts')}
              className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[12px] font-medium transition-colors ${
                ttsOk
                  ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                  : 'bg-amber-500/15 text-amber-800 hover:bg-amber-500/25 dark:text-amber-300'
              }`}
            >
              {ttsOk && <CheckCircle2 className="size-3" />}
              语音合成{ttsOk ? '已就绪' : '去配置 →'}
            </button>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button className="h-9 gap-1.5 px-4" onClick={onCreate}>
            <Plus />
            新建项目
          </Button>
          <Button variant="outline" className="h-9 gap-1.5 px-4" onClick={onOpenList}>
            <FolderOpen />
            打开项目
          </Button>
          <Button variant="ghost" className="h-9 gap-1.5 px-3 text-muted-foreground" onClick={onOpenFolder}>
            <FolderSearch />
            打开文件夹
          </Button>
        </div>

        <div className="mt-9 flex items-baseline justify-between">
          <p className="text-[13px] font-medium">最近项目</p>
          {projects.length > recent.length && (
            <button
              type="button"
              onClick={onOpenList}
              className="text-[12px] text-muted-foreground hover:text-foreground"
            >
              全部 {projects.length} 个
            </button>
          )}
        </div>

        {recent.length === 0 ? (
          <div className="mt-3 flex flex-col items-center gap-1.5 rounded-xl border border-dashed px-6 py-9 text-center">
            <p className="text-[12.5px] text-muted-foreground">还没有打开过项目，从「新建项目」开始吧。</p>
          </div>
        ) : (
          <div className="mt-3 overflow-hidden rounded-xl border bg-card shadow-[0_1px_2px_rgba(0,0,0,.04)]">
            {recent.map((project, index) => (
              <div
                key={project.id}
                role="button"
                tabIndex={0}
                onClick={() => void enter(project.id)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault()
                    void enter(project.id)
                  }
                }}
                title={project.path}
                className={`group flex w-full cursor-pointer items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-muted/50 ${
                  index > 0 ? 'border-t' : ''
                } ${busy !== '' ? 'opacity-60' : ''}`}
              >
                <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium">{project.name}</span>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  className="shrink-0 text-muted-foreground opacity-0 transition-opacity hover:text-destructive group-hover:opacity-100"
                  title="删除项目"
                  onClick={(event) => {
                    event.stopPropagation()
                    setDeleting(project)
                  }}
                >
                  <Trash2 />
                </Button>
                <span className="shrink-0 text-[11px] text-muted-foreground">
                  {busy === project.id ? (
                    '打开中…'
                  ) : (
                    <ArrowRight className="size-3.5 opacity-0 transition-opacity group-hover:opacity-100" />
                  )}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      <ProjectDeleteDialog project={deleting} onOpenChange={(next) => !next && setDeleting(null)} />
    </div>
  )
}

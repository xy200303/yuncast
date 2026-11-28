import { useEffect, useState } from 'react'
import { AudioLines, BookOpen, Brain, Cable, Info, MessageSquareText, Palette, PlugZap } from 'lucide-react'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'
import { selectLlmReady, useAppStore, type SettingsPaneId } from '../stores/useAppStore'
import { AboutPane } from './settings/AboutPane'
import { AppearancePane } from './settings/AppearancePane'
import { LlmSection } from './settings/LlmPane'
import { McpPane } from './settings/McpPane'
import { PromptsSection } from './settings/PromptsPane'
import { TtsSection } from './settings/TtsPane'
import { StreamSection } from './settings/StreamPane'
import { CommentGatewayCard } from './settings/CommentPane'

type ActivePane = 'llm' | 'tts' | 'prompts' | 'stream' | 'comment' | 'mcp' | 'appearance' | 'about'

const NAV_GROUPS: {
  title: string
  items: { id: ActivePane; label: string; icon: typeof Palette }[]
}[] = [
  {
    title: 'AI 能力',
    items: [
      { id: 'llm', label: '语言模型', icon: Brain },
      { id: 'tts', label: '语音合成', icon: AudioLines },
      { id: 'prompts', label: '导演手册', icon: BookOpen }
    ]
  },
  {
    title: '直播与生态',
    items: [
      { id: 'stream', label: '推流与声卡', icon: Cable },
      { id: 'comment', label: '平台连接器', icon: MessageSquareText },
      { id: 'mcp', label: '开放接口', icon: PlugZap }
    ]
  },
  {
    title: '通用',
    items: [
      { id: 'appearance', label: '外观', icon: Palette },
      { id: 'about', label: '关于', icon: Info }
    ]
  }
]

/** 兼容旧深链（director → llm，audioStyle → tts） */
function normalizePane(target: SettingsPaneId | null): ActivePane {
  if (!target || target === 'director') return 'llm'
  if (target === 'audioStyle') return 'tts'
  return target
}

/** 设置：全局弹窗，左侧分组导航 + 关键能力就绪灯，右侧聚焦当前配置域 */
export function SettingsDialog() {
  const open = useAppStore((s) => s.settingsOpen)
  const setOpen = useAppStore((s) => s.setSettingsOpen)
  const targetPane = useAppStore((s) => s.settingsPane)
  const connections = useAppStore((s) => s.connections)
  const ttsConnections = useAppStore((s) => s.ttsConnections)
  const director = useAppStore((s) => s.config.director)
  const [pane, setPane] = useState<ActivePane>('llm')

  const llmOk = selectLlmReady(connections, director)
  const ttsOk = ttsConnections.some((c) => c.ready)

  useEffect(() => {
    if (open && targetPane) setPane(normalizePane(targetPane))
  }, [open, targetPane])

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        showCloseButton
        className="flex h-[min(680px,86vh)] w-[min(940px,calc(100%-2rem))] max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-none"
      >
        <DialogTitle className="sr-only">设置</DialogTitle>
        <div className="flex min-h-0 flex-1">
          <nav className="flex w-48 shrink-0 flex-col gap-4 border-r bg-muted/35 p-3">
            <div className="px-2 pt-1 text-sm font-semibold">设置</div>
            <div className="flex flex-col gap-4">
              {NAV_GROUPS.map((group) => (
                <div key={group.title} className="flex flex-col gap-0.5">
                  <div className="px-2 pb-1 text-[11px] font-medium text-muted-foreground/80">
                    {group.title}
                  </div>
                  {group.items.map((item) => {
                    const statusDot =
                      item.id === 'llm'
                        ? llmOk
                          ? 'bg-emerald-500'
                          : 'bg-amber-500'
                        : item.id === 'tts'
                          ? ttsOk
                            ? 'bg-emerald-500'
                            : 'bg-amber-500'
                          : null
                    return (
                      <button
                        key={item.id}
                        type="button"
                        className={cn(
                          'flex items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm transition-colors',
                          pane === item.id
                            ? 'bg-background font-medium text-foreground shadow-xs'
                            : 'text-muted-foreground hover:bg-background/70 hover:text-foreground'
                        )}
                        onClick={() => setPane(item.id)}
                      >
                        <item.icon className="size-4 shrink-0" />
                        <span className="truncate">{item.label}</span>
                        {statusDot && (
                          <span
                            className={cn('ml-auto size-1.5 shrink-0 rounded-full', statusDot)}
                            title={
                              item.id === 'llm'
                                ? llmOk
                                  ? '导演大脑已就绪'
                                  : '尚未配好导演模型'
                                : ttsOk
                                  ? '语音合成已就绪'
                                  : '尚未配置语音合成'
                            }
                          />
                        )}
                      </button>
                    )
                  })}
                </div>
              ))}
            </div>
          </nav>
          <div
            className={cn(
              'min-h-0 min-w-0 flex-1',
              pane === 'llm' || pane === 'tts' || pane === 'prompts'
                ? 'flex flex-col overflow-hidden'
                : 'overflow-x-hidden overflow-y-auto p-6'
            )}
          >
            {pane === 'appearance' && <AppearancePane />}
            {pane === 'llm' && <LlmSection />}
            {pane === 'prompts' && <PromptsSection />}
            {pane === 'tts' && <TtsSection />}
            {pane === 'stream' && (
              <div className="max-w-xl">
                <StreamSection />
              </div>
            )}
            {pane === 'comment' && (
              <div className="max-w-xl">
                <CommentGatewayCard />
              </div>
            )}
            {pane === 'mcp' && (
              <div className="max-w-xl">
                <McpPane />
              </div>
            )}
            {pane === 'about' && (
              <div className="max-w-xl">
                <AboutPane />
              </div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

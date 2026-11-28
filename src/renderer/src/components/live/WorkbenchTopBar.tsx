import {
  AudioLines,
  Check,
  FileText,
  Globe,
  Mic,
  MoreHorizontal,
  SlidersHorizontal,
  WandSparkles
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { RecordMenuSub } from './RecordControl'
import { useAppStore } from '../../stores/useAppStore'
import { voiceRouteSummary } from '../../lib/voice'
import {
  PROGRAM_LANGUAGE_LABELS,
  SESSION_PRESETS,
  type Program,
  type SessionConfig
} from '../../../../shared/types'

const SYNTH_SHORT: Record<SessionConfig['synthMode'], string> = {
  pre: '提前配音',
  async: '边播边配',
  realtime: '实时即兴'
}

/**
 * 直播台本场控制条（h-11）：
 * - 左侧：可视化三步准备进度（① 写稿 → ② 配音 → ③ 开播）+ 可点击参数胶囊（语言 / 音色 / 模式）
 * - 右侧：资料 / 自动响应 / 更多（项目切换和直播状态已收敛到顶部标题栏，不再重复）
 */
export function WorkbenchTopBar({
  program,
  session,
  running,
  draftCount = 0,
  readyCount = 0,
  materialCount = 0,
  onOpenLaunchStep,
  onOpenMaterials,
  onOpenAudioClone,
  onOpenAutoResponse,
  onManualBroadcast,
  onOpenStreamSettings,
  onFocusQueue
}: {
  program: Program | null
  session: SessionConfig | null
  running: boolean
  draftCount?: number
  readyCount?: number
  materialCount?: number
  onOpenLaunchStep: (step: 'write' | 'synth' | 'play') => void
  onOpenMaterials: () => void
  onOpenAudioClone: () => void
  onOpenAutoResponse: () => void
  onManualBroadcast: () => void
  onOpenStreamSettings: () => void
  onFocusQueue: () => void
}) {
  const voices = useAppStore((s) => s.voices)
  const ttsProviders = useAppStore((s) => s.ttsProviders)
  const ttsConnections = useAppStore((s) => s.ttsConnections)

  const languageLabel = session ? PROGRAM_LANGUAGE_LABELS[session.language] : '中文'
  const modeLabel = session
    ? session.preset
      ? (SESSION_PRESETS.find((item) => item.id === session.preset)?.label ?? SYNTH_SHORT[session.synthMode])
      : SYNTH_SHORT[session.synthMode]
    : '未设置'
  const voiceSummary = session?.voiceId?.trim()
    ? voiceRouteSummary(voices, ttsProviders, ttsConnections, session.voiceId)
    : null
  const voiceOk = Boolean(voiceSummary && !voiceSummary.broken)
  const voiceLabel = voiceOk ? voiceSummary!.voiceName : '未选音色'

  const steps: { id: 'write' | 'synth' | 'play'; num: number; label: string; done: boolean }[] = [
    { id: 'write', num: 1, label: '写稿', done: draftCount > 0 },
    { id: 'synth', num: 2, label: '配音', done: readyCount > 0 && voiceOk },
    { id: 'play', num: 3, label: '开播', done: running }
  ]

  const pillCls =
    'inline-flex h-7 max-w-36 shrink-0 items-center gap-1 rounded-md px-2 text-[12px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-60'

  return (
    <header className="flex h-11 shrink-0 items-center gap-1.5 border-b bg-background px-3.5">
      {/* 可点击的三步进度胶囊 */}
      <div className="flex shrink-0 items-center gap-1">
        {steps.map((step, index) => (
          <div key={step.id} className="flex items-center gap-1">
            <button
              type="button"
              disabled={!program || running}
              onClick={() => onOpenLaunchStep(step.id)}
              title={running ? '播出中' : `打开第 ${step.num} 步：${step.label}`}
              className={cn(
                'inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[12px] transition-colors hover:bg-muted disabled:pointer-events-none',
                step.done ? 'text-foreground' : 'text-muted-foreground'
              )}
            >
              <span
                className={cn(
                  'flex size-4 items-center justify-center rounded-full text-[10px] font-medium',
                  step.done
                    ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
                    : 'bg-muted text-muted-foreground'
                )}
              >
                {step.done ? <Check className="size-2.5" /> : step.num}
              </span>
              <span className={cn(step.done && 'font-medium')}>{step.label}</span>
            </button>
            {index < steps.length - 1 && <span className="text-[10px] text-border">›</span>}
          </div>
        ))}
      </div>

      <Divider />

      {/* 可点击的本场核心参数 */}
      <button
        type="button"
        className={pillCls}
        disabled={!program || running}
        title="点击调整写稿语言与要求"
        onClick={() => onOpenLaunchStep('write')}
      >
        <Globe className="size-3.5 shrink-0 opacity-70" />
        <span className="truncate">{languageLabel}</span>
      </button>

      <button
        type="button"
        className={cn(
          pillCls,
          !voiceOk && 'bg-amber-500/10 text-amber-700 hover:bg-amber-500/15 dark:text-amber-400'
        )}
        disabled={!program || running}
        title="点击选择或更换本场音色"
        onClick={() => onOpenLaunchStep('synth')}
      >
        <Mic className="size-3.5 shrink-0 opacity-80" />
        <span className="truncate">{voiceLabel}</span>
      </button>

      <button
        type="button"
        className={pillCls}
        disabled={!program || running}
        title="点击调整配音时机与收尾方式"
        onClick={() => onOpenLaunchStep('play')}
      >
        <SlidersHorizontal className="size-3.5 shrink-0 opacity-70" />
        <span className="truncate">{modeLabel}</span>
      </button>

      <div className="ml-auto flex shrink-0 items-center gap-1">
        <Button
          variant="ghost"
          size="sm"
          className="h-7 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground"
          onClick={onOpenAudioClone}
          disabled={!program || running}
          title="导入一段参考音频，一键复刻专属音色并提取说话风格"
        >
          <AudioLines className="size-3.5" />
          <span>音频复刻</span>
        </Button>

        <Button
          variant="ghost"
          size="sm"
          className="h-7 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground"
          onClick={onOpenMaterials}
          disabled={!program}
          title="导入商品文档或卖点卡片，供导演写稿与互动参考"
        >
          <FileText className="size-3.5" />
          <span>资料</span>
          {materialCount > 0 && (
            <span className="rounded-full bg-primary/10 px-1.5 py-px text-[10px] font-medium text-primary">
              {materialCount}
            </span>
          )}
        </Button>

        <Button
          variant="ghost"
          size="sm"
          className="h-7 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground"
          onClick={onOpenAutoResponse}
          disabled={!program}
          title="自动响应：设置直播间欢迎/送礼/评论互动规则，实时生效"
        >
          <WandSparkles className="size-3.5" />
          自动响应
        </Button>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" className="size-7" title="更多操作">
              <MoreHorizontal className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            <DropdownMenuItem onSelect={onFocusQueue}>定位到当前播报</DropdownMenuItem>
            <DropdownMenuItem onSelect={onManualBroadcast}>人工插播一句话</DropdownMenuItem>
            <DropdownMenuSeparator />
            <RecordMenuSub />
            {!running && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={onOpenStreamSettings}>推流与输出设置</DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  )
}

function Divider() {
  return <span className="mx-1 h-4 w-px shrink-0 bg-border/80" />
}

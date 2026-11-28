import { useMemo, useState } from 'react'
import {
  AudioLines,
  AudioWaveform,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock3,
  Eraser,
  FileText,
  Loader2,
  Mic,
  MoreHorizontal,
  Pencil,
  Play,
  SkipForward,
  Sparkles,
  Tag,
  Trash2,
  TriangleAlert,
  WandSparkles
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Textarea } from '@/components/ui/textarea'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { SpeakerPicker } from './SpeakerPicker'
import { TtsAdvancedParams } from './TtsAdvancedParams'
import { cn } from '@/lib/utils'
import { ContentText } from '@/components/ContentText'
import { useAppStore, selectLlmReady } from '../../stores/useAppStore'
import { mergeRows, useLiveStore, type CardRow } from '../../stores/useLiveStore'
import { audition, auditionTitle } from '../../lib/audition'
import { voiceRouteSummary } from '../../lib/voice'
import { stripSpeechTags } from '../../../../shared/speechTags'
import type { PoolItem, PoolItemStatus, SessionConfig } from '../../../../shared/types'

/**
 * 本场卡片流：
 * - 空状态：清晰的新手步骤卡 + AI 环境就绪检查 + 写稿中实时骨架反馈
 * - 有稿态：卡片悬停直接露出「试听 / 配音 / 改稿」高频操作，不再全藏进 ⋯ 菜单
 */

const STATUS_TEXT: Record<PoolItemStatus, string> = {
  pending: '待配音',
  synthesizing: '配音中',
  ready: '已配音',
  playing: '播报中',
  done: '已播',
  interrupted: '被打断',
  skipped: '已跳过',
  failed: '配音失败',
  expired: '已过期'
}

function estimateMs(text: string): number {
  return Math.round((stripSpeechTags(text).trim().length / 4.5) * 1000)
}

function mmss(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

const SPEAKER_COLORS = ['#2563eb', '#c026d3', '#0d9488', '#ea580c', '#7c3aed', '#db2777']

function speakerColor(label: string): string {
  let hash = 0
  for (let i = 0; i < label.length; i++) hash = (hash * 31 + label.charCodeAt(i)) >>> 0
  return SPEAKER_COLORS[hash % SPEAKER_COLORS.length]
}

export function CardStream({
  programName,
  session,
  onStartWrite,
  onOpenDirector,
  onOpenMaterials,
  onOpenAudioClone,
  onClearDrafts,
  onClearAudio
}: {
  programName?: string
  session?: SessionConfig | null
  onStartWrite?: () => void
  onOpenDirector?: () => void
  onOpenMaterials?: () => void
  onOpenAudioClone?: () => void
  onClearDrafts?: () => void
  onClearAudio?: () => void
}) {
  const pool = useAppStore((s) => s.pool)
  const agent = useAppStore((s) => s.agent)
  const connections = useAppStore((s) => s.connections)
  const director = useAppStore((s) => s.config.director)
  const voices = useAppStore((s) => s.voices)
  const ttsProviders = useAppStore((s) => s.ttsProviders)
  const ttsConnections = useAppStore((s) => s.ttsConnections)
  const openSettings = useAppStore((s) => s.openSettings)

  const history = useLiveStore((s) => s.history)
  const density = useLiveStore((s) => s.density)
  const displayMode = useLiveStore((s) => s.displayMode)
  const showMarkup = useLiveStore((s) => s.showMarkup)
  const setDensity = useLiveStore((s) => s.setDensity)
  const setDisplayMode = useLiveStore((s) => s.setDisplayMode)
  const setShowMarkup = useLiveStore((s) => s.setShowMarkup)
  const drafts = useLiveStore((s) => s.drafts)

  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null)
  const [busyId, setBusyId] = useState('')
  const [polishingId, setPolishingId] = useState('')
  const [retryingAll, setRetryingAll] = useState(false)
  const [synthRow, setSynthRow] = useState<CardRow | null>(null)
  const [synthVoice, setSynthVoice] = useState('')
  const [synthDelivery, setSynthDelivery] = useState('')
  const [synthRate, setSynthRate] = useState('')
  const [synthPitch, setSynthPitch] = useState('')
  const [synthExtraParams, setSynthExtraParams] = useState<Record<string, string | number>>({})
  const [synthAdvOpen, setSynthAdvOpen] = useState(false)
  const [synthBusy, setSynthBusy] = useState(false)

  const live = agent.live === true
  const llmOk = selectLlmReady(connections, director)
  const ttsOk = ttsConnections.some((c) => c.ready)
  const defaultVoiceId = (session?.voiceId ?? '').trim()
  const speakerVoices = session?.speakerVoices ?? {}

  const rows = useMemo<CardRow[]>(() => {
    const draftToRow = (draft: (typeof drafts)[number]): CardRow => {
      const audioPath = draft.audioPath ?? draft.rendered?.audioPath ?? undefined
      const readyOk =
        (draft.status === 'ready' && Boolean(draft.audioPath)) ||
        (draft.rendered?.status === 'ready' && Boolean(draft.rendered?.audioPath))
      const failedOk = draft.status === 'failed' || draft.rendered?.status === 'failed'
      const status: PoolItemStatus = readyOk
        ? 'ready'
        : draft.status === 'synthesizing' || draft.rendered?.status === 'synthesizing'
          ? 'synthesizing'
          : failedOk
            ? 'failed'
            : 'pending'
      return {
        item: {
          id: draft.id,
          sessionId: '',
          scriptId: draft.programId,
          text: draft.text,
          textZh: draft.textZh,
          turnId: '',
          seq: draft.seq,
          voiceId: draft.voiceId ?? '',
          delivery: draft.delivery || undefined,
          source: { agentId: 'draft', kind: 'manual' },
          lane: 'normal',
          status,
          audioPath,
          error: draft.error || draft.rendered?.error || undefined
        } as PoolItem,
        played: false,
        draft
      }
    }

    const failedRows: CardRow[] = pool.failed.map((item) => ({ item, played: false }))
    if (live) {
      // 单轨统一视图：开播后以「本场全部稿件」为固定骨架，已入池的叠加实时播放状态，
      // 未入池/待配音/配音失败的稿件留在原位不消失，现场插播条目附在末尾。
      const liveRows = mergeRows(history, pool.items, drafts)
      const byDraftId = new Map<string, CardRow>()
      const extras: CardRow[] = []
      const seenPoolIds = new Set<string>()
      for (const row of [...liveRows, ...failedRows]) {
        if (seenPoolIds.has(row.item.id)) continue
        seenPoolIds.add(row.item.id)
        const did = row.draft?.id || row.item.originDraftUnitId
        if (did && !byDraftId.has(did)) byDraftId.set(did, row)
        else if (!did) extras.push(row)
      }
      const combined = drafts.map((draft) => byDraftId.get(draft.id) ?? draftToRow(draft))
      return [...combined, ...extras]
    }
    const draftRows = drafts.map(draftToRow)
    const seen = new Set(draftRows.map((row) => row.item.id))
    return [...draftRows, ...failedRows.filter((row) => !seen.has(row.item.id))]
  }, [live, history, pool.items, pool.failed, drafts])

  const speakerOf = (row: CardRow): { name: string; color: string } => {
    const name = (row.draft?.speaker ?? '').trim()
    return { name, color: name ? speakerColor(name) : '#1d4ed8' }
  }
  const multiSpeaker = drafts.some((unit) => (unit.speaker ?? '').trim().length > 0)

  const polishCard = async (row: CardRow, mode: 'oral' | 'casual' | 'concise' | 'pause'): Promise<void> => {
    if (!row.draft || polishingId) return
    setPolishingId(row.draft.id)
    try {
      const res = await window.api.draftUnit.polish(row.draft.id, mode)
      if (!res.ok) {
        toast.error('润色失败', { description: res.error })
        return
      }
      await useLiveStore.getState().loadDrafts(row.draft.programId)
      const labels = {
        oral: '已改得更像真人口语',
        casual: '已改得更松弛接地气',
        concise: '已精简得更利落',
        pause: '已优化断句与换气停顿'
      }
      toast.success(labels[mode], { description: '如需更新声音，点击右侧波形图标重配本段' })
    } finally {
      setPolishingId('')
    }
  }

  const openSynthDialog = (row: CardRow): void => {
    if (!row.draft) return
    setSynthRow(row)
    setSynthVoice(row.draft.voiceId ?? '')
    setSynthDelivery(row.draft.delivery ?? '')
    setSynthRate(row.draft.rate !== undefined ? String(row.draft.rate) : '')
    setSynthPitch(row.draft.pitch !== undefined ? String(row.draft.pitch) : '')
    setSynthExtraParams({})
    setSynthAdvOpen(row.draft.rate !== undefined || row.draft.pitch !== undefined)
  }

  const saveEdit = async (row: CardRow, resynth = false): Promise<void> => {
    if (!editing) return
    const text = editing.text.trim()
    if (!text || text === row.item.text) {
      setEditing(null)
      return
    }
    setBusyId(row.item.id)
    if (row.draft) {
      const result = await window.api.draftUnit.save(
        { ...row.draft, text, seq: undefined } as Parameters<typeof window.api.draftUnit.save>[0],
        row.draft.id
      )
      if (!result.ok) {
        setBusyId('')
        toast.error('保存失败', { description: result.error })
        return
      }
      setEditing(null)
      await useLiveStore.getState().loadDrafts(row.draft.programId)
      if (resynth) {
        const synth = await window.api.draftUnit.synthesize(row.draft.id)
        setBusyId('')
        if (!synth.ok) toast.error('文稿已保存，但重新配音失败', { description: synth.error })
        else {
          await useLiveStore.getState().loadDrafts(row.draft.programId)
          toast.success('已保存并重新配音')
        }
        return
      }
      setBusyId('')
      toast.success('文稿已保存')
      return
    }
    const result = await window.api.pool.revise(row.item.id, text)
    setBusyId('')
    if (!result.ok) {
      toast.error('改稿失败', { description: result.error })
      return
    }
    setEditing(null)
    toast.success('已改稿，正在重新配音')
  }

  // 空状态：区分「正在写稿」与「等待开始」
  if (rows.length === 0) {
    if (agent.busy) {
      return (
        <div className="flex h-full flex-col items-center justify-center p-6">
          <div className="w-full max-w-lg rounded-2xl border bg-card p-6 shadow-xs">
            <div className="flex items-center gap-3">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <Loader2 className="size-4.5 animate-spin" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-[14px] font-semibold">导演正在为你写稿…</p>
                <p className="text-[12px] text-muted-foreground">写好的段落会自动滑入这里，随时可在右侧对话里插话微调</p>
              </div>
            </div>
            <div className="mt-5 space-y-2.5">
              <div className="h-14 animate-pulse rounded-lg bg-muted/60" />
              <div className="h-14 animate-pulse rounded-lg bg-muted/45" />
              <div className="h-14 animate-pulse rounded-lg bg-muted/30" />
            </div>
            {onOpenDirector && (
              <div className="mt-4 flex justify-end">
                <Button size="sm" variant="outline" onClick={onOpenDirector}>
                  <Bot className="size-3.5" />
                  查看导演进度
                </Button>
              </div>
            )}
          </div>
        </div>
      )
    }

    return (
      <div className="flex h-full items-center justify-center p-6">
        <div className="w-full max-w-lg rounded-2xl border bg-card/80 p-6 shadow-[0_1px_3px_rgba(0,0,0,.04)]">
          {/* AI 就绪检查胶囊 */}
          <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
            <button
              type="button"
              onClick={() => openSettings('llm')}
              className={cn(
                'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-medium transition-colors',
                llmOk
                  ? 'bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/15 dark:text-emerald-400'
                  : 'bg-amber-500/15 text-amber-800 hover:bg-amber-500/25 dark:text-amber-300'
              )}
            >
              {llmOk ? <CheckCircle2 className="size-3" /> : <span className="size-1.5 rounded-full bg-amber-500" />}
              语言模型{llmOk ? '已就绪' : '去配置 →'}
            </button>
            <button
              type="button"
              onClick={() => openSettings('tts')}
              className={cn(
                'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-medium transition-colors',
                ttsOk
                  ? 'bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/15 dark:text-emerald-400'
                  : 'bg-amber-500/15 text-amber-800 hover:bg-amber-500/25 dark:text-amber-300'
              )}
            >
              {ttsOk ? <CheckCircle2 className="size-3" /> : <span className="size-1.5 rounded-full bg-amber-500" />}
              语音合成{ttsOk ? '已就绪' : '去配置 →'}
            </button>
          </div>

          <h3 className="mt-4 text-[16px] font-semibold">
            {programName ? `开始准备《${programName}》` : '本场还没有话术'}
          </h3>
          <p className="mt-1 text-[12.5px] leading-relaxed text-muted-foreground">
            先告诉导演你要讲什么，生成文稿后再选音色配音、试听微调，满意后一键开播。
          </p>

          <div className="mt-5 flex flex-wrap items-center gap-2">
            {onStartWrite && (
              <Button onClick={onStartWrite}>
                <Sparkles className="size-4" />
                开始写稿
              </Button>
            )}
            {onOpenMaterials && (
              <Button variant="outline" onClick={onOpenMaterials}>
                <FileText className="size-4" />
                上传参考资料
              </Button>
            )}
            {onOpenAudioClone && (
              <Button variant="outline" onClick={onOpenAudioClone}>
                <AudioLines className="size-4" />
                导入音频复刻
              </Button>
            )}
            {onOpenDirector && (
              <Button variant="ghost" onClick={onOpenDirector}>
                <Bot className="size-4" />
                直接聊导演
              </Button>
            )}
          </div>

          <div className="mt-5 flex items-center gap-2 border-t pt-3.5 text-[11.5px] text-muted-foreground">
            <span className="font-medium text-foreground/80">① 写稿</span>
            <span className="text-border">→</span>
            <span>② 选音色配音</span>
            <span className="text-border">→</span>
            <span>③ 试听并开播</span>
          </div>
        </div>
      </div>
    )
  }

  const readyCount = rows.filter((r) => r.item.status === 'ready').length
  const failedList = rows.filter((r) => r.item.status === 'failed')
  const firstFailedError = failedList.find((r) => r.item.error)?.item.error
  const hasBilingual = rows.some((r) => {
    const zh = r.item.textZh ? stripSpeechTags(r.item.textZh).trim() : ''
    const orig = stripSpeechTags(r.item.text).trim()
    return Boolean(zh && zh !== orig)
  })
  const defaultVoiceName = defaultVoiceId
    ? voiceRouteSummary(voices, ttsProviders, ttsConnections, defaultVoiceId).voiceName
    : ''

  const retryAllFailed = async (): Promise<void> => {
    if (retryingAll || failedList.length === 0) return
    setRetryingAll(true)
    const poolFailedIds = new Set(pool.failed.map((item) => item.id))
    try {
      let okCount = 0
      let failCount = 0
      let programIdToReload = ''
      for (const row of failedList) {
        if (poolFailedIds.has(row.item.id)) {
          // 直播池里的失败条目：把新音色一起透传给 pool.revise，覆盖旧的失效音色
          const res = await window.api.pool.revise(row.item.id, row.item.text, defaultVoiceId || undefined)
          if (res.ok) okCount++
          else failCount++
          if (row.draft) {
            programIdToReload = row.draft.programId
            if (defaultVoiceId && row.draft.voiceId && row.draft.voiceId !== defaultVoiceId) {
              await window.api.draftUnit.save(
                { ...row.draft, voiceId: '', seq: undefined } as Parameters<typeof window.api.draftUnit.save>[0],
                row.draft.id
              )
            }
          }
        } else if (row.draft) {
          programIdToReload = row.draft.programId
          // 清理掉旧稿上残留的失效音色，统一跟随当前本场默认音色重新配音
          if (defaultVoiceId && row.draft.voiceId && row.draft.voiceId !== defaultVoiceId) {
            await window.api.draftUnit.save(
              { ...row.draft, voiceId: '', seq: undefined } as Parameters<typeof window.api.draftUnit.save>[0],
              row.draft.id
            )
          }
          const res = await window.api.draftUnit.synthesize(row.draft.id, defaultVoiceId || undefined)
          if (res.ok) okCount++
          else failCount++
        } else {
          const res = await window.api.pool.revise(row.item.id, row.item.text, defaultVoiceId || undefined)
          if (res.ok) okCount++
          else failCount++
        }
      }
      if (programIdToReload) await useLiveStore.getState().loadDrafts(programIdToReload)
      if (failCount === 0) toast.success(`全部重试已提交（${okCount} 段）`)
      else toast.error(`重试完成：成功 ${okCount} 段，仍有 ${failCount} 段失败`, { description: '请查看上方报错原因或检查语音服务配置' })
    } finally {
      setRetryingAll(false)
    }
  }

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col">
      {/* 单一轻量剧本工具条：合并原来的标签栏与次级工具条 */}
      <div className="flex h-9 shrink-0 items-center gap-2 border-b bg-muted/15 px-4 text-[11.5px] text-muted-foreground">
        <span className="font-medium text-foreground/80">
          共 {rows.length} 段
        </span>
        <span>·</span>
        <span>
          {live ? `已播 ${rows.filter((row) => row.played).length}` : `已配音 ${readyCount} 段`}
        </span>
        {failedList.length > 0 && (
          <span className="font-medium text-amber-600">· 失败 {failedList.length} 段</span>
        )}
        {agent.busy && (
          <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] text-primary">
            <Loader2 className="size-3 animate-spin" />
            导演生成中…
          </span>
        )}

        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            className={cn(
              'inline-flex items-center gap-1 rounded px-2 py-0.5 transition-colors hover:bg-muted',
              showMarkup && 'bg-primary/10 font-medium text-primary'
            )}
            onClick={() => setShowMarkup(!showMarkup)}
            title={showMarkup ? '切换为纯净阅读（隐藏停顿与情绪标签）' : '显示演法标记（停顿、情绪、语气提示）'}
          >
            <Tag className="size-3" />
            演法标记
          </button>

          {hasBilingual && (
            <>
              <span className="mx-0.5 h-3 w-px bg-border" />
              <button
                type="button"
                className={cn('rounded px-1.5 py-0.5 hover:bg-muted', displayMode === 'target' && 'bg-muted text-foreground')}
                onClick={() => setDisplayMode('target')}
              >
                原文
              </button>
              <button
                type="button"
                className={cn('rounded px-1.5 py-0.5 hover:bg-muted', displayMode === 'zh' && 'bg-muted text-foreground')}
                onClick={() => setDisplayMode('zh')}
              >
                译文
              </button>
              <button
                type="button"
                className={cn('rounded px-1.5 py-0.5 hover:bg-muted', displayMode === 'both' && 'bg-muted text-foreground')}
                onClick={() => setDisplayMode('both')}
              >
                双显
              </button>
            </>
          )}

          <span className="mx-0.5 h-3 w-px bg-border" />
          <button
            type="button"
            className="rounded px-1.5 py-0.5 hover:bg-muted"
            onClick={() => setDensity(density === 'compact' ? 'comfortable' : 'compact')}
            title={density === 'compact' ? '切到舒适间距' : '切到紧凑间距'}
          >
            {density === 'compact' ? '紧凑' : '舒适'}
          </button>

          {!live && onStartWrite && (
            <>
              <span className="mx-0.5 h-3 w-px bg-border" />
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded px-2 py-0.5 hover:bg-muted hover:text-foreground"
                onClick={onStartWrite}
                title="调整要求让导演重新写稿或续写"
              >
                <Sparkles className="size-3" />
                重新写稿
              </button>
            </>
          )}

          {!live && (onClearAudio || onClearDrafts) && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 hover:bg-muted hover:text-foreground"
                >
                  <Eraser className="size-3" />
                  清空
                  <ChevronDown className="size-3 opacity-60" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-44">
                {onClearAudio && (
                  <DropdownMenuItem disabled={readyCount === 0} onSelect={onClearAudio}>
                    <Trash2 className="size-3.5" />
                    仅清空已配音频
                  </DropdownMenuItem>
                )}
                {onClearDrafts && (
                  <DropdownMenuItem
                    className="text-destructive focus:text-destructive"
                    onSelect={onClearDrafts}
                  >
                    <Eraser className="size-3.5" />
                    清空全部稿件
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>

      <div
        className={cn(
          'flex min-h-0 flex-1 flex-col',
          density === 'compact' ? 'gap-2 p-2.5' : 'gap-2.5 px-4 py-3'
        )}
      >

      {/* 聚合配音错误诊断条：直接展示真实错误原因，提供查配置与一键改用当前音色重试 */}
      {failedList.length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 rounded-lg border border-amber-500/35 bg-amber-500/[0.07] px-3 py-2 text-[12px]">
          <TriangleAlert className="size-4 shrink-0 text-amber-600" />
          <div className="min-w-0 flex-1">
            <span className="font-medium text-amber-900 dark:text-amber-200">
              {failedList.length} 段配音失败
            </span>
            {firstFailedError && (
              <span className="ml-1.5 text-amber-800/90 dark:text-amber-200/85" title={firstFailedError}>
                ：{firstFailedError}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              size="sm"
              variant="outline"
              className="h-7 px-2.5 text-xs"
              onClick={() => openSettings('tts')}
            >
              检查语音配置
            </Button>
            <Button
              size="sm"
              className="h-7 px-2.5 text-xs"
              disabled={retryingAll}
              onClick={() => void retryAllFailed()}
            >
              {retryingAll && <Loader2 className="size-3.5 animate-spin" />}
              {retryingAll
                ? '重试中…'
                : defaultVoiceName
                  ? `用「${defaultVoiceName}」重试全部`
                  : '重试全部失败'}
            </Button>
          </div>
        </div>
      )}

      <div id="up-next-list" className="min-h-0 flex-1 space-y-2.5 overflow-y-auto pr-1">
        {rows.map((row, index) => {
          const item = row.item
          const playing = item.status === 'playing'
          const failed = item.status === 'failed'
          const ready = item.status === 'ready'
          const dim = row.played
          const speaker = speakerOf(row)
          const text = stripSpeechTags(item.text)
          const translated = item.textZh?.trim() ? stripSpeechTags(item.textZh.trim()) : ''
          const translation = translated && translated !== text.trim() ? translated : undefined
          const mappedVoice = (row.draft?.speaker ? speakerVoices[row.draft.speaker] : '') ?? ''
          const synthesized = row.draft?.status === 'ready' ? (row.draft.synthVoice ?? '').trim() : ''
          const voiceId = (synthesized || mappedVoice || item.voiceId || defaultVoiceId).trim()
          const voiceName = voiceId ? voiceRouteSummary(voices, ttsProviders, ttsConnections, voiceId).voiceName : ''
          const delivery = item.delivery?.trim() || row.draft?.delivery?.trim() || ''
          const isEditing = editing?.id === item.id
          const fromUnit = item.source.kind === 'scene'
          const isMarker = fromUnit && text.trim().length <= 24 && !/[。！？.!?]/.test(text)
          if (isMarker) {
            return (
              <div key={item.id} className="flex items-center gap-2 py-1 pl-1 text-[12px] text-muted-foreground">
                <span className="h-px w-4 bg-border" />
                <span className={cn('truncate', dim && 'opacity-60')}>{text}</span>
                <span className="h-px flex-1 bg-border/60" />
              </div>
            )
          }

          return (
            <div
              key={item.id}
              data-playing={playing ? 'true' : undefined}
              className={cn(
                'group rounded-[10px] border bg-card px-3.5 py-3 transition-colors',
                playing && 'border-primary/35 bg-primary/[0.03] ring-1 ring-primary/20',
                failed && 'border-amber-300/70 bg-amber-50/40 dark:bg-amber-950/20',
                !playing && !failed && 'border-border/75 hover:border-border hover:bg-muted/20'
              )}
            >
              <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                {playing && <span className="h-3 w-[3px] shrink-0 rounded-full bg-primary" />}
                {failed && <span className="h-3 w-[3px] shrink-0 rounded-full bg-amber-500" />}
                {multiSpeaker && speaker.name && (
                  <span className="flex shrink-0 items-center gap-1" title={`角色：${speaker.name}`}>
                    <i className="size-1.5 rounded-full" style={{ background: speaker.color }} />
                    <span className="font-medium text-foreground/80">{speaker.name}</span>
                  </span>
                )}
                {fromUnit && (
                  <span className="rounded bg-muted px-1 py-px text-[10px] text-muted-foreground">章节</span>
                )}
                <span className="tabular-nums">{String(index + 1).padStart(2, '0')}</span>
                <span className={cn('truncate', playing && 'font-medium text-primary')}>
                  {!live ? (
                    item.status === 'ready' ? (
                      <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400">
                        <span className="size-1.5 rounded-full bg-emerald-500" />
                        已配音
                      </span>
                    ) : item.status === 'failed' ? (
                      <span className="text-amber-600">配音失败</span>
                    ) : (
                      '待配音'
                    )
                  ) : (
                    STATUS_TEXT[item.status]
                  )}
                </span>
                {ready && <span className="tabular-nums">{mmss(estimateMs(text))}</span>}
                {voiceName && (
                  <button
                    type="button"
                    disabled={!row.draft || synthBusy}
                    onClick={() => openSynthDialog(row)}
                    className="flex min-w-0 shrink items-center gap-1 rounded px-1 py-0.5 hover:bg-muted disabled:pointer-events-none"
                    title={row.draft ? `点击修改本段音色或语气（当前：${voiceName}）` : `本段音色：${voiceName}`}
                  >
                    <Mic className="size-3 shrink-0" />
                    <span className="max-w-24 truncate">{voiceName}</span>
                  </button>
                )}
                {showMarkup && delivery && (
                  <span
                    className="min-w-0 max-w-[34%] truncate text-muted-foreground/80"
                    title={`说话语气：${delivery}`}
                  >
                    语气 · {delivery}
                  </span>
                )}

                {/* 高频快捷操作外露：试听 / 配音 / 改稿 */}
                <div className="ml-auto flex shrink-0 items-center gap-0.5">
                  {ready && (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="size-7 text-foreground/80 hover:text-primary"
                      title="试听这一段"
                      onClick={() => {
                        if (!item.audioPath) {
                          toast.error('这段还没有音频')
                          return
                        }
                        audition.toggle({ key: `pool:${item.id}`, title: auditionTitle(text), audioPath: item.audioPath })
                      }}
                    >
                      <Play className="size-3.5" />
                    </Button>
                  )}
                  {row.draft && !row.played && !playing && !isEditing && (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          disabled={Boolean(polishingId)}
                          className={cn(
                            'size-7 text-muted-foreground transition-opacity hover:text-primary',
                            polishingId === row.draft.id
                              ? 'opacity-100 text-primary'
                              : 'opacity-0 group-hover:opacity-100 focus:opacity-100'
                          )}
                          title="一键口语润色（更像真人）"
                        >
                          {polishingId === row.draft.id ? (
                            <Loader2 className="size-3.5 animate-spin" />
                          ) : (
                            <WandSparkles className="size-3.5" />
                          )}
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-40">
                        <DropdownMenuItem onSelect={() => void polishCard(row, 'oral')}>
                          更像真人口语
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => void polishCard(row, 'casual')}>
                          更松弛接地气
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => void polishCard(row, 'concise')}>
                          精简更利落
                        </DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => void polishCard(row, 'pause')}>
                          加自然换气停顿
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                  {row.draft && !isEditing && (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="size-7 text-muted-foreground opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100 focus:opacity-100"
                      disabled={synthBusy}
                      title="单独配音 / 调整音色与语气"
                      onClick={() => openSynthDialog(row)}
                    >
                      <AudioWaveform className="size-3.5" />
                    </Button>
                  )}
                  {!row.played && !playing && !isEditing && (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="size-7 text-muted-foreground opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100 focus:opacity-100"
                      title="编辑文稿"
                      onClick={() => setEditing({ id: item.id, text: item.text })}
                    >
                      <Pencil className="size-3.5" />
                    </Button>
                  )}
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="icon-sm" className="size-7" title="更多操作">
                        <MoreHorizontal className="size-3.5" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-44">
                      <DropdownMenuItem
                        disabled={!item.audioPath}
                        onSelect={() =>
                          item.audioPath &&
                          audition.toggle({ key: `pool:${item.id}`, title: auditionTitle(text), audioPath: item.audioPath })
                        }
                      >
                        <Play /> 试听 / 重听
                      </DropdownMenuItem>
                      {row.draft && (
                        <DropdownMenuItem disabled={synthBusy} onSelect={() => openSynthDialog(row)}>
                          <AudioWaveform /> 单独配音…
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuItem
                        disabled={row.played || playing}
                        onSelect={() => setEditing({ id: item.id, text: item.text })}
                      >
                        <Pencil /> 编辑文稿
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        disabled={row.played || playing || Boolean(row.draft)}
                        onSelect={async () => {
                          const result = await window.api.pool.playOnly(item.id)
                          if (!result.ok) toast.error('操作失败', { description: result.error })
                          else toast.success('已插到当前条之后，播完这条队列照原顺序继续')
                        }}
                      >
                        <Play /> 仅播此条
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={row.played || playing || Boolean(row.draft)}
                        onSelect={async () => {
                          const result = await window.api.pool.promote(item.id)
                          if (!result.ok) toast.error('操作失败', { description: result.error })
                          else toast.success('已改成从这里往下播')
                        }}
                      >
                        <Clock3 /> 从此处播
                      </DropdownMenuItem>
                      {row.draft ? (
                        <DropdownMenuItem
                          className="text-destructive focus:text-destructive"
                          onSelect={async () => {
                            if (!row.draft) return
                            const result = await window.api.draftUnit.remove(row.draft.id)
                            if (!result.ok) toast.error('删除失败', { description: result.error })
                            else {
                              await useLiveStore.getState().loadDrafts(row.draft.programId)
                              toast.success('已删除该段')
                            }
                          }}
                        >
                          <Trash2 /> 删除这段
                        </DropdownMenuItem>
                      ) : (
                        <DropdownMenuItem
                          disabled={row.played || playing}
                          onSelect={async () => {
                            const result = await window.api.pool.revoke(item.id)
                            if (!result.ok) toast.error('跳过失败', { description: result.error })
                            else toast.success('已跳过')
                          }}
                        >
                          <SkipForward /> 跳过这条
                        </DropdownMenuItem>
                      )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </div>

              {isEditing ? (
                <div className="mt-2 space-y-2">
                  <Textarea
                    value={editing.text}
                    onChange={(event) => setEditing({ ...editing, text: event.target.value })}
                    rows={Math.min(8, Math.max(3, Math.ceil(editing.text.length / 40)))}
                    className="text-[14.5px] leading-7"
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      size="sm"
                      disabled={busyId === item.id}
                      onClick={() => void saveEdit(row, Boolean(row.draft && (ready || defaultVoiceId)))}
                    >
                      {busyId === item.id
                        ? '处理中…'
                        : row.draft
                          ? ready || defaultVoiceId
                            ? '保存并重配'
                            : '保存文稿'
                          : '保存并重配'}
                    </Button>
                    {row.draft && (ready || defaultVoiceId) && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busyId === item.id}
                        onClick={() => void saveEdit(row, false)}
                      >
                        仅保存文字
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
                      取消
                    </Button>
                  </div>
                </div>
              ) : (
                <>
                  {displayMode === 'zh' ? (
                    <p
                      className={cn(
                        'mt-1.5 whitespace-pre-wrap text-[14.5px] leading-[1.8]',
                        dim && 'text-foreground/45'
                      )}
                    >
                      {translation || text || '—'}
                    </p>
                  ) : showMarkup ? (
                    <ContentText
                      text={item.text}
                      className={cn('mt-1.5 whitespace-pre-wrap', dim && 'text-foreground/45')}
                    />
                  ) : (
                    <p
                      className={cn(
                        'mt-1.5 whitespace-pre-wrap text-[14.5px] leading-[1.8] text-foreground/90',
                        dim && 'text-foreground/45'
                      )}
                    >
                      {text}
                    </p>
                  )}
                  {displayMode !== 'target' && translation && displayMode === 'both' && (
                    <p className="mt-1.5 border-l-2 border-[#c9d4ea] pl-2 text-[13px] leading-[1.7] text-foreground/60">
                      {translation}
                    </p>
                  )}
                </>
              )}

              {failed && (
                <div className="mt-2 flex items-center gap-2 rounded-md bg-amber-100/60 px-2.5 py-1.5 text-[12px] text-amber-900 dark:bg-amber-950/50 dark:text-amber-200">
                  <TriangleAlert className="size-3.5 shrink-0" />
                  <span className="min-w-0 flex-1 break-words" title={item.error || '配音失败'}>
                    {item.error || '配音失败'}
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-6 shrink-0 px-2 text-[12px]"
                    onClick={async () => {
                      const inPoolFailed = pool.failed.some((entry) => entry.id === item.id)
                      if (inPoolFailed) {
                        const result = await window.api.pool.revise(item.id, item.text, defaultVoiceId || undefined)
                        if (!result.ok) toast.error('重试失败', { description: result.error })
                        else toast.success('已按当前音色重新排队配音')
                        return
                      }
                      if (row.draft) {
                        if (defaultVoiceId && row.draft.voiceId && row.draft.voiceId !== defaultVoiceId) {
                          await window.api.draftUnit.save(
                            { ...row.draft, voiceId: '', seq: undefined } as Parameters<typeof window.api.draftUnit.save>[0],
                            row.draft.id
                          )
                        }
                        const result = await window.api.draftUnit.synthesize(row.draft.id, defaultVoiceId || undefined)
                        if (!result.ok) toast.error('重试失败', { description: result.error })
                        else {
                          await useLiveStore.getState().loadDrafts(row.draft.programId)
                          toast.success('已重新配音')
                        }
                        return
                      }
                      const result = await window.api.pool.revise(item.id, item.text, defaultVoiceId || undefined)
                      if (!result.ok) toast.error('重试失败', { description: result.error })
                      else toast.success('已重新排队配音')
                    }}
                  >
                    重试
                  </Button>
                </div>
              )}
            </div>
          )
        })}
      </div>
      </div>

      {/* 单独配音弹窗 */}
      <Dialog open={synthRow !== null} onOpenChange={(next) => !next && !synthBusy && setSynthRow(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>单段配音与微调</DialogTitle>
          </DialogHeader>
          <p className="max-h-24 overflow-y-auto rounded-md bg-muted/40 px-3 py-2 text-[12px] leading-relaxed text-muted-foreground">
            {synthRow ? stripSpeechTags(synthRow.item.text) : ''}
          </p>
          <div className="space-y-1.5">
            <p className="text-[12px] text-muted-foreground">音色（留空 = 使用本场默认）</p>
            <SpeakerPicker value={synthVoice} onChange={setSynthVoice} placeholder="选择音色" />
          </div>

          <div className="space-y-1.5">
            <p className="text-[12px] text-muted-foreground">说话语气提示（选填）</p>
            <Textarea
              value={synthDelivery}
              rows={2}
              placeholder="如：压低声音像说悄悄话，报价格前停一拍"
              onChange={(event) => setSynthDelivery(event.target.value)}
            />
          </div>

          <div className="rounded-lg border">
            <button
              type="button"
              onClick={() => setSynthAdvOpen((v) => !v)}
              className="flex w-full items-center justify-between px-3 py-2 text-[12px] font-medium text-muted-foreground hover:text-foreground"
            >
              <span>
                高级参数
                {(() => {
                  const n =
                    (synthRate.trim() ? 1 : 0) +
                    (synthPitch.trim() ? 1 : 0) +
                    Object.keys(synthExtraParams).length
                  return n > 0 ? `（已调 ${n} 项）` : '（语速 / 音调 / 情绪等）'
                })()}
              </span>
              {synthAdvOpen ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
            </button>
            {synthAdvOpen && (
              <div className="space-y-3 border-t bg-muted/20 p-3">
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <p className="text-[12px] text-muted-foreground">语速（0.85 ~ 1.3）</p>
                    <Input
                      className="h-8 text-xs"
                      value={synthRate}
                      inputMode="decimal"
                      placeholder="默认 1.0"
                      onChange={(event) => setSynthRate(event.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <p className="text-[12px] text-muted-foreground">音调（0.9 ~ 1.1）</p>
                    <Input
                      className="h-8 text-xs"
                      value={synthPitch}
                      inputMode="decimal"
                      placeholder="默认 1.0"
                      onChange={(event) => setSynthPitch(event.target.value)}
                    />
                  </div>
                </div>
                <TtsAdvancedParams
                  voiceId={synthVoice.trim() || defaultVoiceId}
                  values={synthExtraParams}
                  onChange={setSynthExtraParams}
                  hideKeys={['instruction', 'rate', 'speech_rate', 'pitch']}
                />
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="ghost" disabled={synthBusy} onClick={() => setSynthRow(null)}>
              取消
            </Button>
            <Button
              disabled={synthBusy}
              onClick={async () => {
                if (!synthRow?.draft) return
                setSynthBusy(true)
                const emotionVal =
                  typeof synthExtraParams.emotion === 'string' && synthExtraParams.emotion.trim()
                    ? synthExtraParams.emotion.trim()
                    : undefined
                const result = await window.api.draftUnit.synthesize(
                  synthRow.draft.id,
                  synthVoice.trim() || undefined,
                  {
                    delivery: synthDelivery.trim(),
                    rate: synthRate.trim() ? Number(synthRate) : undefined,
                    pitch: synthPitch.trim() ? Number(synthPitch) : undefined,
                    emotion: emotionVal,
                    ttsParams: Object.keys(synthExtraParams).length > 0 ? synthExtraParams : undefined
                  }
                )
                setSynthBusy(false)
                if (!result.ok) {
                  toast.error('配音失败', { description: result.error })
                  return
                }
                toast.success('这一段配音好了', { description: '点击卡片右上角 ▶ 立即试听' })
                void useLiveStore.getState().loadDrafts(synthRow.draft.programId)
                setSynthRow(null)
              }}
            >
              <AudioWaveform />
              {synthBusy ? '配音中…' : '开始配音'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

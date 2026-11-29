import { useMemo, useRef, useState } from 'react'
import {
  AudioWaveform,
  BookA,
  Check,
  ChevronDown,
  Loader2,
  Pause,
  Play,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  TriangleAlert,
  WandSparkles,
  X
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import type { DisplayMode } from '../../stores/useLiveStore'
import { parseSpeechMarkup, stripSpeechTags, type SpeechSegment } from '../../../../shared/speechTags'
import type { DraftUnit } from '../../../../shared/types'

const PAUSE_CYCLE_MS = [300, 500, 800, 1200]

const SPEAKER_COLORS = ['#2563eb', '#9333ea', '#0d9488', '#ea580c', '#db2777', '#0284c7']

export function speakerAccentColor(name: string): string {
  if (!name) return '#2563eb'
  let hash = 0
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) | 0
  return SPEAKER_COLORS[Math.abs(hash) % SPEAKER_COLORS.length]
}

/** 序列化 parseSpeechMarkup 片段回带标签原文 */
function serializeSegments(segments: SpeechSegment[]): string {
  return segments
    .map((seg) => {
      if (seg.kind === 'text') return seg.text
      if (seg.kind === 'pause') return `<pause>${seg.ms}</pause>`
      if (seg.kind === 'fx') return `<fx>${seg.name}</fx>`
      return `<cot text="${seg.style.replace(/"/g, '')}">${seg.text}</cot>`
    })
    .join('')
}

/** 根据文本生成稳定的极简播放波形条（仅在播放态展示） */
function PlayingWave({ seed }: { seed: string }) {
  const bars = useMemo(() => {
    let h = 2166136261
    for (let i = 0; i < seed.length; i++) {
      h ^= seed.charCodeAt(i)
      h = Math.imul(h, 16777619)
    }
    const list: number[] = []
    for (let i = 0; i < 28; i++) {
      h = Math.imul(h ^ (i + 17), 16777619)
      list.push(28 + (Math.abs(h) % 68))
    }
    return list
  }, [seed])

  return (
    <div className="flex h-3.5 items-center gap-[2px]" aria-hidden>
      {bars.map((height, idx) => (
        <span
          key={idx}
          style={{ height: `${height}%`, animationDelay: `${(idx % 6) * 90}ms` }}
          className="w-[2px] animate-pulse rounded-full bg-primary/70"
        />
      ))}
    </div>
  )
}

export interface ScriptBlockProps {
  unit: DraftUnit
  selected: boolean
  isPlaying: boolean
  showRawMarkup: boolean
  displayMode?: DisplayMode
  isCrossBorder?: boolean
  polishing: boolean
  /** 是否处于多人模式或有多个角色可选 */
  multiSpeaker: boolean
  availableSpeakers: string[]
  voiceLabel: string
  onSelect: () => void
  onSaveText: (text: string, textZh?: string) => Promise<void>
  onSplitPaste: (paragraphs: string[]) => Promise<void>
  onChangeSpeaker: (speaker: string) => Promise<void>
  onPlayToggle: () => void
  onTune: () => void
  onSynthesize: () => Promise<void>
  onPolish: (mode: 'oral' | 'casual' | 'concise' | 'pause') => Promise<void>
  onRewrite?: (instruction: string) => Promise<{ ok: true; text: string; textZh?: string } | { ok: false; error: string }>
  onDelete: () => void
  onAddPronunciation: (word: string, reading: string) => Promise<void>
}

/**
 * 极简文档流段落块（去卡片化 Notion / Descript 风格）：
 * - 平时就是白纸黑字的连续文档段落，无厚重边框与堆砌按钮
 * - 左侧边栏放极简播放钮/角色色点；悬停时右上角浮出润色/纠读音/配音/删除微工具栏
 * - 点击文字直接原地编辑；粘贴带空行的多段文章自动拆分成多个合成段
 */
export function ScriptBlock({
  unit,
  selected,
  isPlaying,
  showRawMarkup,
  displayMode = 'both',
  isCrossBorder = false,
  polishing,
  multiSpeaker,
  availableSpeakers,
  voiceLabel,
  onSelect,
  onSaveText,
  onSplitPaste,
  onChangeSpeaker,
  onPlayToggle,
  onTune,
  onSynthesize,
  onPolish,
  onRewrite,
  onDelete,
  onAddPronunciation
}: ScriptBlockProps) {
  const [editing, setEditing] = useState(false)
  const [draftText, setDraftText] = useState(unit.text)
  const [draftZh, setDraftZh] = useState(unit.textZh ?? '')
  const [saving, setSaving] = useState(false)
  const [synthBusy, setSynthBusy] = useState(false)
  const [dictOpen, setDictOpen] = useState(false)
  const [dictWord, setDictWord] = useState('')
  const [dictReading, setDictReading] = useState('')
  const [rewriteOpen, setRewriteOpen] = useState(false)
  const [rewritePrompt, setRewritePrompt] = useState('')
  const [rewriting, setRewriting] = useState(false)
  const [rewriteCandidate, setRewriteCandidate] = useState<{ text: string; textZh?: string } | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)

  const speaker = (unit.speaker ?? '').trim()
  const accent = speakerAccentColor(speaker || '主讲')
  const showSpeakerTag = multiSpeaker || Boolean(speaker)
  const audioReady = unit.status === 'ready' && Boolean(unit.audioPath)
  const audioSynthesizing = unit.status === 'synthesizing'
  const audioFailed = unit.status === 'failed'
  const failReason = unit.error

  const segments = useMemo(() => parseSpeechMarkup(unit.text), [unit.text])
  const plainCharCount = useMemo(() => stripSpeechTags(unit.text).trim().length, [unit.text])
  const estSec = Math.max(1, Math.round(plainCharCount / 4.5))
  const zhText = (unit.textZh ?? '').trim()
  const hasTranslation = Boolean(zhText && zhText !== unit.text.trim() && zhText !== stripSpeechTags(unit.text).trim())
  const showZhEditor = isCrossBorder || hasTranslation

  const beginEdit = () => {
    setDraftText(unit.text)
    setDraftZh(unit.textZh ?? '')
    setEditing(true)
    onSelect()
  }

  const commitEdit = async () => {
    setEditing(false)
    const next = draftText.trim()
    const nextZh = showZhEditor ? draftZh.trim() : unit.textZh
    if (!next) return
    if (next === unit.text && (nextZh ?? '') === (unit.textZh ?? '')) return
    setSaving(true)
    try {
      await onSaveText(next, nextZh)
    } finally {
      setSaving(false)
    }
  }

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = e.clipboardData.getData('text')
    const parts = pasted
      .split(/\r?\n\s*\r?\n+/)
      .map((s) => s.trim())
      .filter(Boolean)
    if (parts.length > 1) {
      e.preventDefault()
      setEditing(false)
      void onSplitPaste(parts)
    }
  }

  const cyclePauseAt = async (index: number) => {
    const seg = segments[index]
    if (!seg || seg.kind !== 'pause') return
    const curIdx = PAUSE_CYCLE_MS.findIndex((ms) => Math.abs(ms - seg.ms) < 120)
    const nextSegments = [...segments]
    if (curIdx === PAUSE_CYCLE_MS.length - 1) {
      nextSegments.splice(index, 1)
    } else {
      const nextMs = PAUSE_CYCLE_MS[(curIdx + 1) % PAUSE_CYCLE_MS.length]
      nextSegments[index] = { kind: 'pause', ms: nextMs }
    }
    await onSaveText(serializeSegments(nextSegments))
  }

  const insertMarkup = (kind: 'pause' | 'cot' | 'fx', preset: string) => {
    const el = textareaRef.current
    if (!el) return
    const start = el.selectionStart ?? draftText.length
    const end = el.selectionEnd ?? draftText.length
    const selectedStr = draftText.slice(start, end)
    let snippet = ''
    if (kind === 'pause') snippet = `<pause>${preset}</pause>`
    else if (kind === 'fx') snippet = `<fx>${preset}</fx>`
    else snippet = `<cot text="${preset.replace(/"/g, '')}">${selectedStr || '重点句'}</cot>`
    const next = draftText.slice(0, start) + snippet + draftText.slice(end)
    setDraftText(next)
    requestAnimationFrame(() => {
      el.focus()
      const pos = start + snippet.length
      el.setSelectionRange(pos, pos)
    })
  }

  const runSynth = async () => {
    if (synthBusy || audioSynthesizing) return
    setSynthBusy(true)
    try {
      await onSynthesize()
    } finally {
      setSynthBusy(false)
    }
  }

  const submitDict = async () => {
    const w = dictWord.trim()
    const r = dictReading.trim()
    if (!w || !r) return
    await onAddPronunciation(w, r)
    setDictWord('')
    setDictReading('')
    setDictOpen(false)
    toast.success(`已记住读音：${w} → ${r}`)
  }

  const runRewrite = async (instructionInput?: string) => {
    if (!onRewrite || rewriting) return
    const inst = (instructionInput ?? rewritePrompt).trim()
    if (!inst) return
    if (instructionInput) setRewritePrompt(instructionInput)
    setRewriting(true)
    try {
      const res = await onRewrite(inst)
      if (!res.ok) {
        toast.error('AI 改写失败', { description: res.error })
        return
      }
      setRewriteCandidate({ text: res.text, textZh: res.textZh })
    } finally {
      setRewriting(false)
    }
  }

  const acceptRewrite = async () => {
    if (!rewriteCandidate) return
    setSaving(true)
    try {
      await onSaveText(rewriteCandidate.text, rewriteCandidate.textZh)
      setRewriteCandidate(null)
      setRewriteOpen(false)
      setRewritePrompt('')
      toast.success('已应用改写内容')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      onClick={onSelect}
      className={cn(
        'group relative flex items-start gap-3 rounded-xl px-3 py-2.5 transition-colors',
        isPlaying
          ? 'bg-primary/[0.05] ring-1 ring-primary/25'
          : selected || editing
            ? 'bg-muted/35'
            : 'hover:bg-muted/25'
      )}
    >
      {/* 左侧边栏：极简播放钮 / 合成中 / 未配音色点 */}
      <div className="flex w-7 shrink-0 flex-col items-center pt-0.5" onClick={(e) => e.stopPropagation()}>
        {audioSynthesizing || synthBusy ? (
          <div className="flex size-6 items-center justify-center text-primary" title="正在配音…">
            <Loader2 className="size-3.5 animate-spin" />
          </div>
        ) : audioReady ? (
          <button
            type="button"
            onClick={onPlayToggle}
            title={isPlaying ? '暂停试听' : `试听本段（约 ${estSec}s · ${voiceLabel}）`}
            className={cn(
              'flex size-6 items-center justify-center rounded-full transition-all',
              isPlaying
                ? 'bg-primary text-primary-foreground shadow-xs'
                : 'text-muted-foreground/60 hover:bg-primary/12 hover:text-primary group-hover:text-foreground/80'
            )}
          >
            {isPlaying ? <Pause className="size-3" /> : <Play className="ml-0.5 size-3" />}
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void runSynth()}
            title="点击为本段配音"
            className="flex size-6 items-center justify-center rounded-full text-muted-foreground/45 transition-colors hover:bg-muted hover:text-primary"
          >
            <span
              className="size-2 rounded-full transition-transform group-hover:scale-0"
              style={{ backgroundColor: showSpeakerTag ? accent : 'currentColor' }}
            />
            <AudioWaveform className="absolute size-3.5 scale-0 transition-transform group-hover:scale-100" />
          </button>
        )}
      </div>

      {/* 主体：干净的文档正文 */}
      <div className="min-w-0 flex-1">
        {/* 多人模式时显示柔和的角色名，点击可直接切换说话人 */}
        {showSpeakerTag && (
          <div className="mb-0.5 flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-[11.5px] font-medium transition-colors hover:bg-muted"
                  style={{ color: accent }}
                  title="切换本段说话角色"
                >
                  <span>{speaker || '主讲'}</span>
                  <ChevronDown className="size-3 opacity-60" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-36">
                <DropdownMenuItem onSelect={() => void onChangeSpeaker('')}>主讲（默认）</DropdownMenuItem>
                {availableSpeakers.map((sp) => (
                  <DropdownMenuItem key={sp} onSelect={() => void onChangeSpeaker(sp)}>
                    <span
                      className="mr-1.5 inline-block size-2 rounded-full"
                      style={{ backgroundColor: speakerAccentColor(sp) }}
                    />
                    {sp}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
            {unit.delivery?.trim() && (
              <span className="truncate text-[11px] text-muted-foreground/75">{unit.delivery}</span>
            )}
          </div>
        )}

        {/* 正文：点击即改，平时零边框；跨境外语稿支持双语对照 */}
        {editing ? (
          <div className="space-y-2" onClick={(e) => e.stopPropagation()}>
            <Textarea
              ref={textareaRef}
              autoFocus
              value={draftText}
              onChange={(e) => setDraftText(e.target.value)}
              onPaste={handlePaste}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                  e.preventDefault()
                  void commitEdit()
                } else if (e.key === 'Escape') {
                  setEditing(false)
                  setDraftText(unit.text)
                  setDraftZh(unit.textZh ?? '')
                }
              }}
              className="min-h-[84px] resize-y border-primary/40 bg-background text-[15px] leading-[1.85]"
            />
            {showZhEditor && (
              <Textarea
                rows={2}
                value={draftZh}
                onChange={(e) => setDraftZh(e.target.value)}
                placeholder="中文翻译对照（仅在工作台与直播台展示，不影响外语配音发音）"
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                    e.preventDefault()
                    void commitEdit()
                  } else if (e.key === 'Escape') {
                    setEditing(false)
                    setDraftText(unit.text)
                    setDraftZh(unit.textZh ?? '')
                  }
                }}
                className="resize-y border-dashed bg-muted/25 text-xs leading-relaxed text-muted-foreground"
              />
            )}
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="text-muted-foreground">插入：</span>
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault()
                  insertMarkup('pause', '500')
                }}
                className="rounded-md border bg-background px-2 py-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                ⏸ 停顿 0.5s
              </button>
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault()
                  insertMarkup('cot', '贴近麦克风放慢加重、像掏心窝子讲实话')
                }}
                className="rounded-md border bg-background px-2 py-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                🎯 贴麦重点
              </button>
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault()
                  insertMarkup('cot', '兴奋')
                }}
                className="rounded-md border bg-background px-2 py-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                ✨ 兴奋强调
              </button>
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault()
                  insertMarkup('fx', '轻笑')
                }}
                className="rounded-md border bg-background px-2 py-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                😊 轻笑
              </button>
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault()
                  insertMarkup('fx', '叹气')
                }}
                className="rounded-md border bg-background px-2 py-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                😮‍💨 叹气
              </button>
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault()
                  insertMarkup('fx', '犹豫')
                }}
                className="rounded-md border bg-background px-2 py-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                🤔 犹豫卡壳
              </button>
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault()
                  insertMarkup('cot', '无奈吐槽又有点好笑的聊天口吻')
                }}
                className="rounded-md border bg-background px-2 py-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                💬 无奈吐槽
              </button>
              <div className="ml-auto flex items-center gap-1.5">
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-6 px-2 text-[11px]"
                  onClick={() => {
                    setEditing(false)
                    setDraftText(unit.text)
                    setDraftZh(unit.textZh ?? '')
                  }}
                >
                  取消
                </Button>
                <Button size="sm" className="h-6 px-2.5 text-[11px]" onClick={() => void commitEdit()}>
                  保存
                </Button>
              </div>
            </div>
          </div>
        ) : (
          <div
            onClick={(e) => {
              e.stopPropagation()
              beginEdit()
            }}
            title="点击直接编辑"
            className="cursor-text space-y-1.5"
          >
            {(!hasTranslation || displayMode !== 'zh') && (
              <div className="whitespace-pre-wrap text-[15px] leading-[1.9] text-foreground/92">
                {showRawMarkup ? (
                  <span className="font-mono text-[13px] text-foreground/85">{unit.text}</span>
                ) : (
                  segments.map((seg, i) => {
                    if (seg.kind === 'text') return <span key={i}>{seg.text}</span>
                    if (seg.kind === 'pause') {
                      return (
                        <button
                          key={i}
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            void cyclePauseAt(i)
                          }}
                          title="点击切换停顿时长（0.3s / 0.5s / 0.8s / 1.2s / 移除）"
                          className="mx-1 inline-flex translate-y-[-1px] items-center rounded-full bg-sky-500/12 px-1.5 py-0 text-[11px] font-medium text-sky-700 transition-colors hover:bg-sky-500/22 dark:text-sky-300"
                        >
                          ⏸ {(seg.ms / 1000).toFixed(1)}s
                        </button>
                      )
                    }
                    if (seg.kind === 'fx') {
                      return (
                        <span
                          key={i}
                          className="mx-1 inline-flex translate-y-[-1px] items-center rounded-full bg-amber-500/12 px-1.5 py-0 text-[11px] font-medium text-amber-700 dark:text-amber-300"
                        >
                          ✦ {seg.name}
                        </span>
                      )
                    }
                    return (
                      <span
                        key={i}
                        className="mx-0.5 inline rounded bg-violet-500/10 px-1 py-0.5 decoration-violet-400/50"
                        title={`演法语气：${seg.style}`}
                      >
                        <span className="mr-1 inline-flex items-center gap-0.5 text-[10.5px] font-medium text-violet-700 dark:text-violet-300">
                          <Sparkles className="size-2.5" />
                          {seg.style}
                        </span>
                        <span>{seg.text}</span>
                      </span>
                    )
                  })
                )}
                {saving && <span className="ml-2 text-[11px] text-muted-foreground">保存中…</span>}
              </div>
            )}

            {/* 跨境双语对照：中文翻译行 */}
            {hasTranslation && displayMode !== 'target' && (
              <p
                className={cn(
                  'whitespace-pre-wrap',
                  displayMode === 'zh'
                    ? 'text-[15px] leading-[1.85] text-foreground/92'
                    : 'border-l-2 border-primary/25 pl-2.5 text-[13px] leading-[1.7] text-muted-foreground'
                )}
              >
                {zhText}
              </p>
            )}
          </div>
        )}

        {/* 仅在播放中或配音失败时，底部出现极简状态行 */}
        {isPlaying && (
          <div className="mt-2 flex items-center gap-2.5 text-[11px] text-primary">
            <PlayingWave seed={unit.id} />
            <span>正在试听 · {voiceLabel} · 约 {estSec}s</span>
          </div>
        )}
        {audioFailed && (
          <div className="mt-1.5 flex items-center gap-2 text-[11.5px] text-destructive" onClick={(e) => e.stopPropagation()}>
            <TriangleAlert className="size-3.5 shrink-0" />
            <span className="truncate">{failReason || '配音失败'}</span>
            <button type="button" onClick={() => void runSynth()} className="shrink-0 underline">
              重试
            </button>
          </div>
        )}
        {audioReady && unit.error && (
          <div
            className="mt-1.5 flex items-center gap-2 text-[11.5px] text-amber-700 dark:text-amber-300"
            onClick={(e) => e.stopPropagation()}
          >
            <TriangleAlert className="size-3.5 shrink-0" />
            <span className="truncate">质检提示：{unit.error}</span>
            <button type="button" onClick={() => void runSynth()} className="shrink-0 underline">
              重新配音
            </button>
          </div>
        )}

        {/* 内联 AI 指令改写条 + 红绿 Diff 预览 */}
        {(rewriteOpen || rewriteCandidate) && !editing && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="mt-2.5 space-y-2.5 rounded-xl border border-primary/25 bg-background/95 p-3 shadow-xs"
          >
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-primary">
                <Sparkles className="size-3" />
                AI 改写本段
              </span>
              {(['更像带货口语', '6~12字短气口', '压短三分之一', '加一句反问互动'] as const).map((chip) => (
                <button
                  key={chip}
                  type="button"
                  disabled={rewriting}
                  onClick={() => void runRewrite(chip)}
                  className="rounded-full border bg-muted/40 px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:border-primary/40 hover:text-primary disabled:opacity-50"
                >
                  {chip}
                </button>
              ))}
              <button
                type="button"
                className="ml-auto rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                title="关闭"
                onClick={() => {
                  setRewriteOpen(false)
                  setRewriteCandidate(null)
                }}
              >
                <X className="size-3.5" />
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              <Input
                autoFocus
                value={rewritePrompt}
                onChange={(e) => setRewritePrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && rewritePrompt.trim()) void runRewrite()
                  else if (e.key === 'Escape') {
                    setRewriteOpen(false)
                    setRewriteCandidate(null)
                  }
                }}
                disabled={rewriting}
                placeholder="输入改写要求（如：把价格放前面说，口吻更像朋友聊天）…"
                className="h-7 flex-1 text-xs"
              />
              <Button
                size="sm"
                className="h-7 gap-1 px-2.5 text-xs"
                disabled={rewriting || !rewritePrompt.trim()}
                onClick={() => void runRewrite()}
              >
                {rewriting ? <Loader2 className="size-3 animate-spin" /> : <Sparkles className="size-3" />}
                {rewriteCandidate ? '重写' : '预览'}
              </Button>
            </div>

            {rewriteCandidate && (
              <div className="space-y-2 rounded-lg border bg-muted/20 p-2.5">
                <div className="rounded bg-destructive/8 px-2.5 py-1.5 text-xs leading-relaxed text-destructive/85 line-through">
                  {unit.text}
                </div>
                <div className="rounded bg-emerald-500/10 px-2.5 py-1.5 text-[13.5px] leading-relaxed text-emerald-950 dark:text-emerald-200">
                  {rewriteCandidate.text}
                </div>
                {rewriteCandidate.textZh && rewriteCandidate.textZh.trim() !== rewriteCandidate.text.trim() && (
                  <p className="border-l-2 border-emerald-500/40 pl-2 text-xs text-muted-foreground">
                    {rewriteCandidate.textZh}
                  </p>
                )}
                <div className="flex items-center justify-end gap-1.5 pt-0.5">
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-xs"
                    disabled={saving}
                    onClick={() => setRewriteCandidate(null)}
                  >
                    放弃
                  </Button>
                  <Button
                    size="sm"
                    className="h-7 gap-1 px-2.5 text-xs"
                    disabled={saving}
                    onClick={() => void acceptRewrite()}
                  >
                    <Check className="size-3" />
                    接受并保存
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 悬浮微工具栏（平时完全隐藏，移入才轻轻浮现） */}
      {!editing && (
        <div
          className={cn(
            'absolute top-1.5 right-2 flex items-center gap-0.5 rounded-lg border bg-background/95 px-1 py-0.5 shadow-xs backdrop-blur transition-opacity',
            dictOpen || polishing || rewriteOpen || rewriteCandidate
              ? 'opacity-100'
              : 'pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100'
          )}
          onClick={(e) => e.stopPropagation()}
        >
          {/* 内联指令改写（带红绿 Diff 预览） */}
          {onRewrite && (
            <Button
              variant={rewriteOpen ? 'secondary' : 'ghost'}
              size="icon-sm"
              disabled={rewriting}
              className="size-6 text-muted-foreground hover:text-primary"
              title="AI 指令改写（红绿 Diff 预览）"
              onClick={() => setRewriteOpen((v) => !v)}
            >
              {rewriting ? <Loader2 className="size-3 animate-spin" /> : <Sparkles className="size-3" />}
            </Button>
          )}

          {/* 一键润色 */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                disabled={polishing}
                className="size-6 text-muted-foreground hover:text-primary"
                title="AI 口语润色"
              >
                {polishing ? <Loader2 className="size-3 animate-spin" /> : <WandSparkles className="size-3" />}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-40">
              <DropdownMenuItem onSelect={() => void onPolish('oral')}>更像真人口语</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void onPolish('casual')}>更松弛接地气</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void onPolish('concise')}>精简更利落</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void onPolish('pause')}>加自然换气停顿</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          {/* 快捷纠读音 */}
          <div className="relative">
            <Button
              variant="ghost"
              size="icon-sm"
              className="size-6 text-muted-foreground hover:text-foreground"
              title="纠正多音字或专有名词读音"
              onClick={() => setDictOpen((v) => !v)}
            >
              <BookA className="size-3" />
            </Button>
            {dictOpen && (
              <>
                <div className="fixed inset-0 z-30" onClick={() => setDictOpen(false)} />
                <div className="absolute top-full right-0 z-40 mt-1.5 w-64 space-y-2.5 rounded-lg border bg-popover p-3 text-popover-foreground shadow-md">
                  <p className="text-xs font-medium">纠正读音（仅影响发音，不改原文）</p>
                  <div className="grid grid-cols-2 gap-2">
                    <Input
                      autoFocus
                      className="h-7 text-xs"
                      placeholder="原词，如 3系"
                      value={dictWord}
                      onChange={(e) => setDictWord(e.target.value)}
                    />
                    <Input
                      className="h-7 text-xs"
                      placeholder="读作，如 三系"
                      value={dictReading}
                      onChange={(e) => setDictReading(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void submitDict()
                        if (e.key === 'Escape') setDictOpen(false)
                      }}
                    />
                  </div>
                  <div className="flex justify-end gap-1.5">
                    <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setDictOpen(false)}>
                      取消
                    </Button>
                    <Button
                      size="sm"
                      className="h-7 text-xs"
                      disabled={!dictWord.trim() || !dictReading.trim()}
                      onClick={() => void submitDict()}
                    >
                      <Check className="size-3" />
                      记住
                    </Button>
                  </div>
                </div>
              </>
            )}
          </div>

          {/* 单段调音弹窗 */}
          <Button
            variant="ghost"
            size="icon-sm"
            className="size-6 text-muted-foreground hover:text-foreground"
            title="本段音色 / 语气 / 语速微调"
            onClick={onTune}
          >
            <SlidersHorizontal className="size-3" />
          </Button>

          {/* 单段配音 */}
          <Button
            variant="ghost"
            size="icon-sm"
            disabled={synthBusy || audioSynthesizing}
            className="size-6 text-muted-foreground hover:text-foreground"
            title={audioReady ? '重新配音本段' : '配音本段'}
            onClick={() => void runSynth()}
          >
            <AudioWaveform className="size-3" />
          </Button>

          {/* 删除 */}
          <Button
            variant="ghost"
            size="icon-sm"
            className="size-6 text-muted-foreground hover:text-destructive"
            title="删除这段"
            onClick={onDelete}
          >
            <Trash2 className="size-3" />
          </Button>
        </div>
      )}
    </div>
  )
}

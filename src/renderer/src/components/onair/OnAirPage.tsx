import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Bot,
  Crosshair,
  FileEdit,
  Infinity as InfinityIcon,
  Languages,
  ListEnd,
  Loader2,
  MessageSquare,
  Mic,
  MicOff,
  Pause,
  Play,
  Radio,
  Repeat,
  RotateCcw,
  SendHorizontal,
  Settings,
  SkipForward,
  Square,
  Volume2,
  VolumeX,
  WandSparkles,
  X
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { DirectorConsole } from '../DirectorConsole'
import { CommentList } from '../live/CommentList'
import { EventStream } from '../live/EventStream'
import { AutoResponseDialog } from '../live/AutoResponseDialog'
import { AudioOutputDialog } from '../live/AudioOutputDialog'
import { AmbienceBgmMenu } from '../live/AmbienceBgmMenu'
import { pauseBroadcast, resumeBroadcast } from '../../audio/liveControl'
import { audioEngine } from '../../audio/engine'
import { useAppStore } from '../../stores/useAppStore'
import { useLiveStore } from '../../stores/useLiveStore'
import { useDataRefresh } from '../../lib/useDataRefresh'
import { voiceRouteSummary } from '../../lib/voice'
import { speakerAccentColor } from '../studio/ScriptBlock'
import { stripSpeechTags } from '../../../../shared/speechTags'
import {
  DEFAULT_SESSION_CONFIG,
  type DraftUnit,
  type LiveComment,
  type PoolItem,
  type Program,
  type SessionConfig,
  type SessionEndMode
} from '../../../../shared/types'

const END_MODES: { id: SessionEndMode; label: string; hint: string; icon: typeof Repeat }[] = [
  { id: 'loop', label: '循环返场', hint: '循环播放全部已配音内容，最稳省费用', icon: Repeat },
  { id: 'forever', label: '边播边续写', hint: '快播完时自动续写新内容不断档', icon: InfinityIcon },
  { id: 'stop', label: '一遍播完', hint: '全部段子播完自动收尾下播', icon: ListEnd }
]

/**
 * 音乐播放器式「直播台」（Apple Music 歌词舞台 + 经典播控底栏 + 右侧互动控台）：
 * - 中央：纯净歌词式滚屏提词舞台（正在播高亮放大，下一句柔和排队，零复杂表单）
 * - 底部：经典三段式播放器底栏（左实时声波与静音 / 中循环模式 + 圆形开播暂停大钮 + 下一句 / 右按住空格真人接管 + 结束）
 * - 右栏：全自动 / 半自动审批 / 仅播主线三档互动控台 + 评论 / 事件 / 独立直播导演
 */
export function OnAirPage() {
  const activeProgramId = useAppStore((s) => s.config.live.activeProgramId)
  const agent = useAppStore((s) => s.agent)
  const pool = useAppStore((s) => s.pool)
  const levels = useAppStore((s) => s.levels)
  const loopRunning = useAppStore((s) => s.loopRunning)
  const voices = useAppStore((s) => s.voices)
  const ttsProviders = useAppStore((s) => s.ttsProviders)
  const ttsConnections = useAppStore((s) => s.ttsConnections)
  const setPage = useAppStore((s) => s.setPage)
  const openSettings = useAppStore((s) => s.openSettings)

  const drafts = useLiveStore((s) => s.drafts)
  const loadDrafts = useLiveStore((s) => s.loadDrafts)
  const history = useLiveStore((s) => s.history)
  const loadHistory = useLiveStore((s) => s.loadHistory)
  const comments = useLiveStore((s) => s.comments)
  const inboxEvents = useLiveStore((s) => s.inboxEvents)
  const displayMode = useLiveStore((s) => s.displayMode)
  const setDisplayMode = useLiveStore((s) => s.setDisplayMode)

  const [program, setProgram] = useState<Program | null>(null)
  const [session, setSession] = useState<SessionConfig | null>(null)
  const [launching, setLaunching] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [stopConfirm, setStopConfirm] = useState(false)
  const [autoRespOpen, setAutoRespOpen] = useState(false)
  const [outputOpen, setOutputOpen] = useState(false)

  // 互动模式（抽离到顶栏）、主舞台选项卡（提词 / 评论 / 事件）与右侧独立导演台开关
  const [interactMode, setInteractMode] = useState<'auto' | 'semi' | 'off'>('auto')
  const [stageTab, setStageTab] = useState<'stage' | 'comments' | 'events'>('stage')
  const [directorOpen, setDirectorOpen] = useState(true)

  // 临时插播条
  const [adHocMode, setAdHocMode] = useState<'speak' | 'ai'>('speak')
  const [adHocSpeaker, setAdHocSpeaker] = useState<string>('')
  const [adHocText, setAdHocText] = useState('')
  const [adHocBusy, setAdHocBusy] = useState(false)
  const [autoTranslateAdHoc, setAutoTranslateAdHoc] = useState(true)

  // 静音与按住空格真人接管（Push-to-Talk）
  const [muted, setMuted] = useState(false)
  const [pttActive, setPttActive] = useState(false)
  const pttActiveRef = useRef(false)
  const pttWasRunningRef = useRef(false)

  // 歌词滚动自由浏览 + 自动居中跟随
  const [followActive, setFollowActive] = useState(true)
  const activeLineRef = useRef<HTMLDivElement | null>(null)
  const lyricsScrollRef = useRef<HTMLDivElement | null>(null)

  const live = agent.live === true

  const semiKey = (programId: string) => `yuncast.interactSemi:${programId}`

  const loadState = useCallback(async () => {
    if (!('api' in window)) return
    const list = await window.api.program.list()
    const current = list.find((p) => p.id === activeProgramId) ?? list[0] ?? null
    setProgram(current)
    if (!current) {
      setSession(null)
      return
    }
    const sess = await window.api.sessionConfig.ensure(current.id)
    setSession(sess)
    if (sess) {
      if (sess.allowLiveEvents) {
        setInteractMode('auto')
      } else {
        const savedSemi = localStorage.getItem(semiKey(current.id)) === '1'
        setInteractMode((prev) => (prev === 'semi' || savedSemi ? 'semi' : 'off'))
      }
    }
    await loadDrafts(current.id)
  }, [activeProgramId, loadDrafts])

  useEffect(() => {
    void loadState()
  }, [loadState])

  useDataRefresh(['drafts', 'programs', 'voices'], () => void loadState())

  const engagePtt = useCallback(() => {
    if (!live || pttActiveRef.current) return
    pttActiveRef.current = true
    pttWasRunningRef.current = useAppStore.getState().loopRunning
    setPttActive(true)
    void window.api.audio.setMuted(true)
    if (pttWasRunningRef.current) pauseBroadcast()
  }, [live])

  const releasePtt = useCallback(() => {
    if (!pttActiveRef.current) return
    pttActiveRef.current = false
    const shouldResume = pttWasRunningRef.current && useAppStore.getState().agent.live === true
    pttWasRunningRef.current = false
    setPttActive(false)
    void window.api.audio.setMuted(muted)
    if (shouldResume) resumeBroadcast()
  }, [muted])

  // 按住空格键 = 真人麦克风插话接管（仅开播态且焦点不在输入框时生效；失焦自动松开防止卡死）
  useEffect(() => {
    if (!live) {
      if (pttActiveRef.current) {
        pttActiveRef.current = false
        pttWasRunningRef.current = false
        setPttActive(false)
        void window.api.audio.setMuted(muted)
      }
      return
    }
    const isEditable = (el: EventTarget | null) => {
      if (!(el instanceof HTMLElement)) return false
      const tag = el.tagName
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable
    }
    const onDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.repeat || isEditable(e.target)) return
      e.preventDefault()
      engagePtt()
    }
    const onUp = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return
      releasePtt()
    }
    const onBlur = () => releasePtt()
    window.addEventListener('keydown', onDown)
    window.addEventListener('keyup', onUp)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onDown)
      window.removeEventListener('keyup', onUp)
      window.removeEventListener('blur', onBlur)
    }
  }, [live, muted, engagePtt, releasePtt])

  const cycleEndMode = async () => {
    if (!program) return
    const base = session ?? { ...DEFAULT_SESSION_CONFIG, id: '', programId: program.id, createdAt: Date.now() }
    const idx = END_MODES.findIndex((m) => m.id === (base.endMode ?? 'loop'))
    const nextMode = END_MODES[(idx + 1) % END_MODES.length]
    const nextSynthMode = base.synthMode
    const saved = await window.api.sessionConfig.save({
      programId: program.id,
      language: base.language,
      instruction: base.instruction,
      contentType: base.contentType,
      preset: base.preset,
      contentSource: base.contentSource,
      synthMode: nextSynthMode,
      endMode: nextMode.id,
      audioPolicy: 'reuse',
      allowLiveEvents: base.allowLiveEvents,
      enabledTriggerIds: base.enabledTriggerIds,
      voiceId: base.voiceId,
      speakerVoices: base.speakerVoices ?? {},
      ttsParams: base.ttsParams ?? {},
      pronunciationDict: base.pronunciationDict ?? {},
      styleDna: base.styleDna ?? ''
    })
    if (saved.ok) {
      setSession(saved.config)
      toast.success(`播完策略：${nextMode.label}`, { description: nextMode.hint })
    }
  }

  const switchInteractMode = async (mode: 'auto' | 'semi' | 'off') => {
    setInteractMode(mode)
    if (!program) return
    try {
      if (mode === 'semi') localStorage.setItem(semiKey(program.id), '1')
      else localStorage.removeItem(semiKey(program.id))
    } catch {
      // 忽略本地存储异常
    }
    const res = await window.api.sessionConfig.patch(program.id, {
      allowLiveEvents: mode === 'auto'
    })
    if (res) setSession(res)
  }

  const startLive = async () => {
    if (!program || launching) return
    if (!(session?.voiceId ?? '').trim()) {
      toast.error('开播前请先选好主播声音', { description: '在「工作台」点击顶部「主讲」胶囊即可选择' })
      setPage('studio')
      return
    }
    setLaunching(true)
    try {
      const res = await window.api.program.launch(program.id, { allowPartial: true })
      if (!res.ok) {
        toast.error('开播失败', { description: res.error })
      } else {
        toast.success('已开始开播')
      }
    } finally {
      setLaunching(false)
    }
  }

  const stopLive = async () => {
    if (stopping) return
    setStopping(true)
    try {
      // 直接走主进程 endProgram：原子停播放循环+停音频+清池+归档场次，避免提前 stopCurrent 触发下一句闪播
      await window.api.agent.stop()
      useLiveStore.getState().clearHistory()
      setStopConfirm(false)
      toast.success('已结束本场播报')
    } finally {
      setStopping(false)
    }
  }

  const castList = useMemo(() => {
    const entries = Object.entries(session?.speakerVoices ?? {}).filter(
      ([name]) => name.trim() && name.trim() !== '主讲'
    )
    return entries.map(([name, vid]) => ({
      name: name.trim(),
      voiceId: (vid ?? '').trim(),
      voiceName: vid?.trim()
        ? voiceRouteSummary(voices, ttsProviders, ttsConnections, vid.trim()).voiceName || '已选声音'
        : '跟随主讲'
    }))
  }, [session?.speakerVoices, voices, ttsProviders, ttsConnections])

  const replyToComment = useCallback(
    async (comment: LiveComment) => {
      if (!live) {
        toast.info('开播后可一键回应观众评论')
        return
      }
      const res = await window.api.director.send(
        `请用自然口语回复观众「${comment.author}」的评论：「${comment.content}」，直接调用 speak(lane="next") 播出去。`,
        undefined,
        undefined,
        undefined,
        'live'
      )
      if (!res.ok) toast.error('发送给导演失败', { description: res.error })
      else toast.success(`已指示导演回应「${comment.author}」`)
    },
    [live]
  )

  const sendAdHoc = async () => {
    const text = adHocText.trim()
    if (!text || adHocBusy) return
    setAdHocBusy(true)
    try {
      if (adHocMode === 'speak') {
        if (isCrossBorder && autoTranslateAdHoc) {
          const targetLang = session?.language && session.language !== 'auto' ? session.language : '本场目标外语'
          const roleHint = adHocSpeaker
            ? `，调用 speak 时传 speaker="${adHocSpeaker}"、lane="next"`
            : '，调用 speak 时传 lane="next"'
          const res = await window.api.director.send(
            `请把下面这句临时插播内容地道翻译成「${targetLang}」的口语台词，同时保留中文对照 textZh，然后立刻播出去${roleHint}（不要额外闲聊）：\n${text}`,
            undefined,
            undefined,
            undefined,
            'live'
          )
          if (!res.ok) toast.error('翻译插播失败', { description: res.error })
          else {
            setAdHocText('')
            toast.success('已交由导演译为外语并排入下一句')
          }
          return
        }
        const mapped = adHocSpeaker ? (session?.speakerVoices?.[adHocSpeaker] ?? '').trim() : ''
        const voiceId = mapped || (session?.voiceId ?? '').trim()
        if (!voiceId) {
          toast.error('未选本场声音')
          return
        }
        const res = await window.api.pool.insertNext({ text, voiceId, sourceKind: 'manual' })
        if (!res.ok) toast.error('插播失败', { description: res.error })
        else {
          setAdHocText('')
          toast.success(adHocSpeaker ? `已由「${adHocSpeaker}」排入下一句插播` : '已排入下一句立即插播')
        }
      } else {
        const roleHint = adHocSpeaker
          ? `（请用「${adHocSpeaker}」的口吻立刻接话，调用 speak 时传 speaker="${adHocSpeaker}"、lane="next"）`
          : '（请立刻自然地说出去）'
        const res = await window.api.director.send(
          `现场临时要求${roleHint}：${text}`,
          undefined,
          undefined,
          undefined,
          'live'
        )
        if (!res.ok) toast.error('发送给导演失败', { description: res.error })
        else {
          setAdHocText('')
          toast.success('已通知导演现场接话')
        }
      }
    } finally {
      setAdHocBusy(false)
    }
  }

  const playingItem = useMemo(
    () => pool.items.find((i) => i.status === 'playing') ?? null,
    [pool.items]
  )
  const upcomingItems = useMemo(
    () => pool.items.filter((i) => i.status !== 'playing' && i.status !== 'done' && i.status !== 'skipped'),
    [pool.items]
  )

  // 拉取已播历史（开播或切句时同步刷新，让歌词上方始终能自由上翻查看历史内容）
  useEffect(() => {
    if (!live) return
    void loadHistory(80)
  }, [live, playingItem?.id, pool.items.length, loadHistory])

  // 合并历史已播记录 + 池里刚播完的条目（按时间从早到晚排列，最上面是最早播的，紧贴当前播报句的是刚播完的）
  const playedHistory = useMemo(() => {
    const map = new Map<string, PoolItem>()
    for (const item of history) {
      if (item.id !== playingItem?.id) map.set(item.id, item)
    }
    for (const item of pool.items) {
      if (item.status === 'done' && item.id !== playingItem?.id) map.set(item.id, item)
    }
    return [...map.values()].sort(
      (a, b) => (a.playedAt ?? a.createdAt) - (b.playedAt ?? b.createdAt)
    )
  }, [history, pool.items, playingItem?.id])

  // 切到下一句时，若处于跟随状态则平滑居中滚到当前句
  useEffect(() => {
    if (!live || !followActive || !playingItem?.id) return
    requestAnimationFrame(() => {
      activeLineRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    })
  }, [live, followActive, playingItem?.id])

  // 根据 originDraftUnitId 或 voiceId 反查每条播报对应的角色名
  const draftById = useMemo(() => new Map(drafts.map((d) => [d.id, d])), [drafts])
  const speakerOfItem = useCallback(
    (item: PoolItem): string => {
      if (item.originDraftUnitId) {
        const draft = draftById.get(item.originDraftUnitId)
        if (draft) return (draft.speaker ?? '').trim() || '主讲'
      }
      const vid = (item.voiceId ?? '').trim()
      if (vid && session?.speakerVoices) {
        for (const [role, mappedVid] of Object.entries(session.speakerVoices)) {
          if (mappedVid && mappedVid.trim() === vid) return role.trim() || '主讲'
        }
      }
      if (item.source?.kind === 'reply') return '主播回复'
      return '主讲'
    },
    [draftById, session?.speakerVoices]
  )

  /** 跳播待播队列里的任意一句（提到队首并立即切换播报） */
  const jumpToUpcoming = async (item: PoolItem) => {
    const res = await window.api.pool.promote(item.id)
    if (!res.ok) {
      toast.error('跳转播放失败', { description: res.error })
      return
    }
    setFollowActive(true)
    audioEngine.stopCurrent()
    toast.success('已跳到所选位置播报')
  }

  /** 重播历史记录里的任意一句（直接复用已合成 audioPath 零延迟零费用插播到队首并立即播） */
  const replayHistoryItem = async (item: PoolItem) => {
    const voiceId = (item.voiceId ?? '').trim() || (session?.voiceId ?? '').trim()
    if (!voiceId && !item.audioPath) {
      toast.error('未找到可用声音')
      return
    }
    const res = await window.api.pool.insertNext({
      text: item.text,
      textZh: item.textZh,
      voiceId: voiceId || undefined,
      audioPath: item.audioPath || undefined,
      originDraftUnitId: item.originDraftUnitId,
      delivery: item.delivery,
      rate: item.rate,
      pitch: item.pitch,
      sourceKind: 'manual'
    })
    if (!res.ok) {
      toast.error('重播失败', { description: res.error })
      return
    }
    setFollowActive(true)
    audioEngine.stopCurrent()
    toast.success('正在重播所选历史句')
  }

  /** 待开播态点击任意一句台本：立即开播并首帧直接从该句顺播（不闪播第一句） */
  const startFromDraft = async (unit: DraftUnit) => {
    if (!program || launching) return
    if (!(session?.voiceId ?? '').trim()) {
      toast.error('开播前请先选好主播声音')
      setPage('studio')
      return
    }
    setLaunching(true)
    try {
      const res = await window.api.program.launch(program.id, {
        allowPartial: true,
        startDraftUnitId: unit.id
      })
      if (!res.ok) {
        toast.error('开播失败', { description: res.error })
        return
      }
      setFollowActive(true)
      toast.success('已从所选段落开播')
    } finally {
      setLaunching(false)
    }
  }

  const readyDraftCount = useMemo(
    () => drafts.filter((d) => d.status === 'ready' && Boolean(d.audioPath)).length,
    [drafts]
  )
  const isCrossBorder = useMemo(() => {
    const lang = session?.language ?? 'auto'
    if (lang !== 'auto' && lang !== 'Chinese') return true
    const hasDistinctZh = (text: string, textZh?: string) => {
      const zh = (textZh ?? '').trim()
      return Boolean(zh && zh !== text.trim() && zh !== stripSpeechTags(text).trim())
    }
    return (
      drafts.some((d) => hasDistinctZh(d.text, d.textZh)) ||
      pool.items.some((i) => hasDistinctZh(i.text, i.textZh))
    )
  }, [session?.language, drafts, pool.items])

  const zhOf = (text: string, textZh?: string): string => {
    const zh = (textZh ?? '').trim()
    if (!zh || zh === text.trim() || zh === stripSpeechTags(text).trim()) return ''
    return zh
  }
  const voiceSummary = session?.voiceId
    ? voiceRouteSummary(voices, ttsProviders, ttsConnections, session.voiceId)
    : null
  const currentEndMode = END_MODES.find((m) => m.id === (session?.endMode ?? 'loop')) ?? END_MODES[0]
  const EndModeIcon = currentEndMode.icon
  const levelPct = Math.min(100, Math.round((levels.tts || 0) * 100))

  const handlePrimaryTransport = () => {
    if (!live) {
      void startLive()
    } else if (loopRunning) {
      pauseBroadcast()
    } else {
      resumeBroadcast()
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      {/* 极简一行顶栏：左状态+节目+主舞台切换（提词/评论/事件），右互动模式+设备+导演台开关 */}
      <header className="flex h-11 shrink-0 items-center justify-between gap-2 border-b bg-background px-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            className={cn(
              'inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium',
              live
                ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400'
                : 'bg-muted text-muted-foreground'
            )}
          >
            <span className={cn('size-2 rounded-full', live ? 'animate-pulse bg-emerald-500' : 'bg-muted-foreground/45')} />
            {live ? (loopRunning ? '播出中' : '已暂停') : '待开播'}
          </span>
          <span className="max-w-44 truncate text-sm font-medium text-foreground">
            {program?.theme?.trim() || program?.name || '当前节目'}
          </span>

          <span className="mx-0.5 h-3.5 w-px shrink-0 bg-border" />

          {/* 主区选项卡：提词 / 评论 / 事件（从右侧导演台抽离出来，互不干扰） */}
          <div className="inline-flex shrink-0 rounded-lg bg-muted/65 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setStageTab('stage')}
              className={cn(
                'inline-flex items-center gap-1 rounded-md px-2.5 py-1 transition-colors',
                stageTab === 'stage'
                  ? 'bg-background font-medium text-foreground shadow-2xs'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              <Radio className="size-3" />
              提词
            </button>
            <button
              type="button"
              onClick={() => setStageTab('comments')}
              className={cn(
                'inline-flex items-center gap-1 rounded-md px-2.5 py-1 transition-colors',
                stageTab === 'comments'
                  ? 'bg-background font-medium text-foreground shadow-2xs'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              <MessageSquare className="size-3" />
              评论{comments.length > 0 ? ` (${comments.length})` : ''}
            </button>
            <button
              type="button"
              onClick={() => setStageTab('events')}
              className={cn(
                'inline-flex items-center gap-1 rounded-md px-2.5 py-1 transition-colors',
                stageTab === 'events'
                  ? 'bg-background font-medium text-foreground shadow-2xs'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              事件{inboxEvents.length > 0 ? ` (${inboxEvents.length})` : ''}
            </button>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {/* 跨境双语字幕切换（仅外语/含译文时显示） */}
          {isCrossBorder && (
            <div
              className="inline-flex rounded-lg bg-muted/65 p-0.5 text-[11px]"
              title="切换提词器显示：双语对照 / 播报原文 / 仅中文译文"
            >
              {(
                [
                  ['both', '双语'],
                  ['target', '原文'],
                  ['zh', '中文']
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setDisplayMode(id)}
                  className={cn(
                    'rounded-md px-2 py-1 transition-colors',
                    displayMode === id
                      ? 'bg-background font-medium text-foreground shadow-2xs'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          {/* 抽离出来的评论互动模式三档胶囊 */}
          <div
            className="inline-flex rounded-lg bg-muted/65 p-0.5 text-[11px]"
            title="切换直播间评论的 AI 回复策略"
          >
            {(
              [
                ['auto', '全自动'],
                ['semi', '半自动'],
                ['off', '仅主线']
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => void switchInteractMode(id)}
                className={cn(
                  'rounded-md px-2 py-1 transition-colors',
                  interactMode === id
                    ? 'bg-background font-medium text-foreground shadow-2xs'
                    : 'text-muted-foreground hover:text-foreground'
                )}
              >
                {label}
              </button>
            ))}
          </div>

          <span className="h-3.5 w-px bg-border" />

          <AmbienceBgmMenu />

          <Button
            size="sm"
            variant="ghost"
            className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
            onClick={() => setAutoRespOpen(true)}
            title="自动响应规则"
          >
            <WandSparkles className="size-3.5" />
            <span className="hidden xl:inline">自动响应</span>
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
            onClick={() => setOutputOpen(true)}
            title="声卡与输出设备"
          >
            <Volume2 className="size-3.5" />
            <span className="hidden xl:inline">声卡</span>
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
            onClick={() => openSettings('stream')}
            title="推流设置"
          >
            <Settings className="size-3.5" />
            <span className="hidden xl:inline">推流</span>
          </Button>

          <Button
            variant={directorOpen ? 'secondary' : 'ghost'}
            size="sm"
            className="h-7 gap-1.5 px-2.5 text-xs"
            onClick={() => setDirectorOpen((v) => !v)}
          >
            <Bot className="size-3.5" />
            导演台
          </Button>
        </div>
      </header>

      {/* 主体：左（提词 / 评论 / 事件 + 底部播放器控栏） ｜ 右（纯粹的直播导演台） */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
          {stageTab === 'comments' ? (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
              {interactMode === 'semi' && comments.length > 0 && (
                <div className="flex shrink-0 items-center justify-between border-b bg-amber-500/8 px-5 py-2 text-xs text-amber-800 dark:text-amber-200">
                  <span>半自动审批模式：点击右侧按钮指示导演立即口播回应最新一条评论</span>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 px-2.5 text-xs"
                    disabled={!live}
                    onClick={() => {
                      const latest = comments[comments.length - 1]
                      if (!latest) return
                      void window.api.director.send(
                        `请用自然口语回复观众「${latest.author}」的评论：「${latest.content}」，直接调用 speak(lane="next") 播出去。`,
                        undefined,
                        undefined,
                        undefined,
                        'live'
                      )
                      toast.success(`已指示导演回应「${latest.author}」`)
                    }}
                  >
                    回应最新评论
                  </Button>
                </div>
              )}
              <CommentList comments={comments} onReply={(c) => void replyToComment(c)} canReply={live} />
            </div>
          ) : stageTab === 'events' ? (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
              <EventStream events={inboxEvents} />
            </div>
          ) : (
            /* 中央：Apple Music 歌词式极简提词舞台（支持完整历史 + 自由上下滚动 + 点击跳播） */
            <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
              <div
                ref={lyricsScrollRef}
                onWheel={() => {
                  if (live && followActive) setFollowActive(false)
                }}
                className={cn(
                  'flex min-h-0 flex-1 flex-col overflow-y-auto px-8 py-6 transition-colors',
                  pttActive
                    ? 'bg-amber-500/[0.06]'
                    : live
                      ? 'bg-gradient-to-b from-emerald-500/[0.03] via-background to-background'
                      : 'bg-background'
                )}
              >
                {live ? (
                  /* 开播态：完整可上下滚动的歌词时间轴（上：历史已播 / 中：正在播报 / 下：全部待播） */
                  <div className="w-full space-y-5 py-4">
                    {/* 1. 历史已播内容（自由上滑查看，点击任意句立即重播） */}
                    {playedHistory.length > 0 && (
                      <div className="space-y-2 border-b border-dashed pb-4">
                        <p className="px-3 text-[11px] font-medium text-muted-foreground/60">
                          已播历史（{playedHistory.length}）· 点击任意一句可重播
                        </p>
                        {playedHistory.map((item) => {
                          const sp = speakerOfItem(item)
                          const zh = zhOf(item.text, item.textZh)
                          return (
                            <div
                              key={`hist-${item.id}`}
                              role="button"
                              tabIndex={0}
                              onClick={() => void replayHistoryItem(item)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') void replayHistoryItem(item)
                              }}
                              title="点击重播这一句"
                              className="group flex cursor-pointer items-start justify-between gap-4 rounded-xl px-3 py-2 text-muted-foreground/55 transition-colors hover:bg-muted/40 hover:text-foreground/85"
                            >
                              <div className="min-w-0 flex-1 space-y-1">
                                <span
                                  className="inline-flex items-center gap-1.5 text-[11.5px] font-medium opacity-80"
                                  style={{ color: speakerAccentColor(sp) }}
                                >
                                  <span
                                    className="size-1.5 rounded-full"
                                    style={{ backgroundColor: speakerAccentColor(sp) }}
                                  />
                                  {sp}
                                </span>
                                {(!zh || displayMode !== 'zh') && (
                                  <p className="text-[14.5px] leading-[1.7]">{stripSpeechTags(item.text)}</p>
                                )}
                                {zh && displayMode !== 'target' && (
                                  <p className="text-[12.5px] leading-relaxed opacity-85">{zh}</p>
                                )}
                              </div>
                              <span className="mt-1 inline-flex shrink-0 items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] text-foreground opacity-0 transition-opacity group-hover:opacity-100">
                                <RotateCcw className="size-3" />
                                重播
                              </span>
                            </div>
                          )
                        })}
                      </div>
                    )}

                    {/* 2. 当前正在播报的一句（大字高亮中心，带角色名与双语对照） */}
                    <div
                      ref={activeLineRef}
                      className={cn(
                        'rounded-2xl border px-5 py-4 transition-all',
                        pttActive
                          ? 'border-amber-500/50 bg-amber-500/8'
                          : 'border-emerald-500/30 bg-emerald-500/[0.04]'
                      )}
                    >
                      <div className="mb-2.5 flex items-center gap-2.5 text-xs">
                        <span
                          className={cn(
                            'inline-flex items-center gap-1.5 font-semibold',
                            pttActive ? 'text-amber-600 dark:text-amber-400' : 'text-emerald-600 dark:text-emerald-400'
                          )}
                        >
                          <span
                            className={cn(
                              'size-2 animate-pulse rounded-full',
                              pttActive ? 'bg-amber-500' : 'bg-emerald-500'
                            )}
                          />
                          {pttActive ? '真人接管中（松开空格恢复 AI）' : '正在播报'}
                        </span>
                        {playingItem && (() => {
                          const sp = speakerOfItem(playingItem)
                          return (
                            <span
                              className="inline-flex items-center gap-1 rounded-full border bg-background px-2 py-0.5 text-[11.5px] font-medium"
                              style={{ color: speakerAccentColor(sp) }}
                            >
                              <span
                                className="size-1.5 rounded-full"
                                style={{ backgroundColor: speakerAccentColor(sp) }}
                              />
                              {sp}
                            </span>
                          )
                        })()}
                      </div>

                      {playingItem ? (() => {
                        const zh = zhOf(playingItem.text, playingItem.textZh)
                        return (
                          <div className="space-y-2.5">
                            {(!zh || displayMode !== 'zh') && (
                              <p className="whitespace-pre-wrap text-[23px] leading-[1.75] font-semibold tracking-tight text-foreground">
                                {stripSpeechTags(playingItem.text)}
                              </p>
                            )}
                            {zh && displayMode !== 'target' && (
                              <p
                                className={cn(
                                  'whitespace-pre-wrap',
                                  displayMode === 'zh'
                                    ? 'text-[22px] leading-[1.75] font-semibold tracking-tight text-foreground'
                                    : 'border-l-2 border-emerald-500/40 pl-3 text-[15px] leading-[1.75] text-muted-foreground'
                                )}
                              >
                                {zh}
                              </p>
                            )}
                          </div>
                        )
                      })() : (
                        <p className="text-[20px] leading-[1.75] font-medium text-muted-foreground/70">
                          等待下一句进入播报…
                        </p>
                      )}
                    </div>

                    {/* 3. 全部待播队列（自由下滑浏览，点击任意一句立刻跳过去播放） */}
                    {upcomingItems.length > 0 && (
                      <div className="space-y-1.5 pt-1">
                        <p className="px-3 text-[11px] font-medium text-muted-foreground/65">
                          接下来播（{upcomingItems.length}）· 点击任意一句立即跳播
                        </p>
                        {upcomingItems.map((item, idx) => {
                          const sp = speakerOfItem(item)
                          const zh = zhOf(item.text, item.textZh)
                          return (
                            <div
                              key={item.id}
                              role="button"
                              tabIndex={0}
                              onClick={() => void jumpToUpcoming(item)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') void jumpToUpcoming(item)
                              }}
                              title="点击立即跳到这一句播放"
                              className="group flex cursor-pointer items-start justify-between gap-4 rounded-xl px-3 py-2.5 text-[15px] leading-[1.7] text-muted-foreground/80 transition-colors hover:bg-muted/45 hover:text-foreground"
                            >
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex items-center gap-2 text-[11.5px]">
                                  <span
                                    className="inline-flex items-center gap-1.5 font-medium"
                                    style={{ color: speakerAccentColor(sp) }}
                                  >
                                    <span
                                      className="size-1.5 rounded-full"
                                      style={{ backgroundColor: speakerAccentColor(sp) }}
                                    />
                                    {sp}
                                  </span>
                                  {item.lane === 'next' && (
                                    <span className="rounded bg-amber-500/15 px-1.5 py-px text-[10.5px] font-medium text-amber-700 dark:text-amber-300">
                                      插播
                                    </span>
                                  )}
                                  {item.status !== 'ready' && (
                                    <span className="text-[10.5px] text-muted-foreground/60">合成中…</span>
                                  )}
                                </div>
                                {(!zh || displayMode !== 'zh') && (
                                  <p>{stripSpeechTags(item.text)}</p>
                                )}
                                {zh && displayMode !== 'target' && (
                                  <p className={cn(displayMode === 'zh' ? 'text-[15px]' : 'text-[13px] text-muted-foreground/70')}>
                                    {zh}
                                  </p>
                                )}
                              </div>
                              <div
                                className="mt-1 flex shrink-0 items-center gap-1.5 opacity-0 transition-opacity group-hover:opacity-100"
                                onClick={(e) => e.stopPropagation()}
                              >
                                <button
                                  type="button"
                                  onClick={() => void jumpToUpcoming(item)}
                                  className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary hover:bg-primary/20"
                                >
                                  <Play className="size-2.5 fill-current" />
                                  跳播
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void window.api.pool.revoke(item.id)}
                                  className="px-1.5 py-0.5 text-[11px] text-muted-foreground hover:text-destructive"
                                >
                                  {idx === 0 ? '跳过' : '移除'}
                                </button>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                ) : drafts.length === 0 ? (
                  /* 待开播 & 空稿态：极简留白视觉，像空歌单 */
                  <div className="my-auto flex flex-col items-center justify-center gap-4 text-center">
                    <div className="flex size-16 items-center justify-center rounded-full bg-muted/70 text-muted-foreground/60">
                      <Radio className="size-7" strokeWidth={1.5} />
                    </div>
                    <div className="space-y-1">
                      <p className="text-base font-semibold">播放列表还是空的</p>
                      <p className="max-w-sm text-xs leading-relaxed text-muted-foreground">
                        先去「工作台」写好稿子或粘贴现成文章；或者点下方播放键，在「边播边续写」模式下直接现场开聊。
                      </p>
                    </div>
                    <Button size="sm" variant="outline" className="gap-1.5 text-xs" onClick={() => setPage('studio')}>
                      <FileEdit className="size-3.5" />
                      去工作台写稿
                    </Button>
                  </div>
                ) : (
                  /* 待开播 & 有稿态：像待播双语歌词，点任意一句即可从该位置直接开播 */
                  <div className="w-full space-y-3 py-2">
                    <div className="flex items-center justify-between px-3 text-xs text-muted-foreground">
                      <span>即将按顺序播报（共 {drafts.length} 段）· 点击任意一句可从该处直接开播</span>
                      <button
                        type="button"
                        onClick={() => setPage('studio')}
                        className="text-primary hover:underline"
                      >
                        回工作台改稿
                      </button>
                    </div>
                    <div className="space-y-1.5">
                      {drafts.map((unit, idx) => {
                        const sp = (unit.speaker ?? '').trim() || '主讲'
                        const zh = zhOf(unit.text, unit.textZh)
                        const ready = unit.status === 'ready' && Boolean(unit.audioPath)
                        return (
                          <div
                            key={unit.id}
                            role="button"
                            tabIndex={0}
                            onClick={() => void startFromDraft(unit)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') void startFromDraft(unit)
                            }}
                            title="点击从这一段开始开播"
                            className={cn(
                              'group flex cursor-pointer items-start gap-3 rounded-xl px-3 py-2.5 transition-colors hover:bg-muted/45',
                              idx === 0 ? 'text-foreground' : 'text-muted-foreground/80 hover:text-foreground'
                            )}
                          >
                            <span className="mt-1.5 w-5 shrink-0 font-mono text-[11px] text-muted-foreground/60">
                              {String(idx + 1).padStart(2, '0')}
                            </span>
                            <div className="min-w-0 flex-1 space-y-1">
                              <span
                                className="inline-flex items-center gap-1.5 text-[11.5px] font-medium"
                                style={{ color: speakerAccentColor(sp) }}
                              >
                                <span
                                  className="size-1.5 rounded-full"
                                  style={{ backgroundColor: speakerAccentColor(sp) }}
                                />
                                {sp}
                              </span>
                              {(!zh || displayMode !== 'zh') && (
                                <p className={cn(idx === 0 ? 'text-[16.5px] leading-[1.8] font-medium' : 'text-[15px] leading-[1.8]')}>
                                  {stripSpeechTags(unit.text)}
                                </p>
                              )}
                              {zh && displayMode !== 'target' && (
                                <p
                                  className={cn(
                                    displayMode === 'zh'
                                      ? idx === 0
                                        ? 'text-[16.5px] leading-[1.8] font-medium'
                                        : 'text-[15px] leading-[1.8]'
                                      : 'border-l-2 border-primary/25 pl-2.5 text-[13px] leading-[1.65] text-muted-foreground'
                                  )}
                                >
                                  {zh}
                                </p>
                              )}
                            </div>
                            <div className="mt-1 flex shrink-0 items-center gap-2">
                              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/12 px-2 py-0.5 text-[11px] font-medium text-emerald-700 opacity-0 transition-opacity group-hover:opacity-100 dark:text-emerald-400">
                                <Play className="size-2.5 fill-current" />
                                从此播
                              </span>
                              <span
                                className={cn(
                                  'size-1.5 rounded-full',
                                  ready ? 'bg-emerald-500' : 'bg-muted-foreground/30'
                                )}
                                title={ready ? '音频已就绪' : '开播时实时合成'}
                              />
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* 自由上下滚动离开正在播位置时，浮出「回到正在播」胶囊 */}
              {live && !followActive && playingItem && (
                <button
                  type="button"
                  onClick={() => {
                    setFollowActive(true)
                    activeLineRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
                  }}
                  className="absolute right-6 bottom-4 inline-flex items-center gap-1.5 rounded-full border bg-background/95 px-3 py-1.5 text-xs font-medium text-foreground shadow-md backdrop-blur transition-colors hover:border-primary/45 hover:text-primary"
                >
                  <Crosshair className="size-3.5 text-emerald-500" />
                  回到正在播
                </button>
              )}
            </div>
          )}

          {/* 细长临时插播条（仅在直播中激活，平时极简轻巧） */}
          <div className="flex shrink-0 items-center gap-2 border-t bg-muted/20 px-5 py-2">
            <div className="inline-flex shrink-0 rounded-md bg-muted/80 p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setAdHocMode('speak')}
                className={cn(
                  'rounded px-2 py-0.5 transition-colors',
                  adHocMode === 'speak' ? 'bg-background font-medium text-foreground shadow-2xs' : 'text-muted-foreground'
                )}
              >
                直接念出
              </button>
              <button
                type="button"
                onClick={() => setAdHocMode('ai')}
                className={cn(
                  'rounded px-2 py-0.5 transition-colors',
                  adHocMode === 'ai' ? 'bg-background font-medium text-foreground shadow-2xs' : 'text-muted-foreground'
                )}
              >
                AI 接话
              </button>
            </div>

            {castList.length > 0 && (
              <select
                value={adHocSpeaker}
                onChange={(e) => setAdHocSpeaker(e.target.value)}
                disabled={!live || adHocBusy}
                title="选择由哪个角色开口插播"
                className="h-7 shrink-0 rounded-md border border-input bg-background px-2 text-xs text-foreground outline-none disabled:opacity-50"
              >
                <option value="">主讲</option>
                {castList.map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.name}
                  </option>
                ))}
              </select>
            )}

            {adHocMode === 'speak' && isCrossBorder && (
              <button
                type="button"
                disabled={!live || adHocBusy}
                onClick={() => setAutoTranslateAdHoc((v) => !v)}
                title="开启后输入中文即可自动翻译为本场外语并插播"
                className={cn(
                  'inline-flex h-7 shrink-0 items-center gap-1 rounded-md border px-2 text-[11px] transition-colors disabled:opacity-50',
                  autoTranslateAdHoc
                    ? 'border-primary/40 bg-primary/10 font-medium text-primary'
                    : 'border-input bg-background text-muted-foreground hover:text-foreground'
                )}
              >
                <Languages className="size-3" />
                自动译为外语
              </button>
            )}

            <Input
              className="h-7 min-w-0 flex-1 border-transparent bg-background/80 text-xs shadow-none focus-visible:border-input"
              disabled={!live || adHocBusy}
              placeholder={
                !live
                  ? '点下方播放键开播后，可在这里随时临时插播一句话…'
                  : adHocMode === 'speak'
                    ? isCrossBorder && autoTranslateAdHoc
                      ? '输入中文即可，按 Enter 自动译为外语并下一句插播…'
                      : '输入一句临时插播台词，按 Enter 下一句立刻念出…'
                    : '告诉 AI 现场临时聊点什么，按 Enter 立即接话…'
              }
              value={adHocText}
              onChange={(e) => setAdHocText(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void sendAdHoc()}
            />
            <Button
              size="sm"
              variant="ghost"
              className="h-7 gap-1 px-2.5 text-xs"
              disabled={!live || !adHocText.trim() || adHocBusy}
              onClick={() => void sendAdHoc()}
            >
              <SendHorizontal className="size-3.5" />
              插播
            </Button>
          </div>

          {/* 底部经典音乐播放器控台栏（三段式：左音轨/声波 · 中播放主控 · 右真人麦/结束） */}
          <footer className="grid h-16 shrink-0 grid-cols-3 items-center gap-3 border-t bg-card/90 px-5 backdrop-blur">
            {/* 左：动态音轨小封面 + 主播声音 + 静音 */}
            <div className="flex min-w-0 items-center gap-3">
              <div
                className={cn(
                  'flex size-10 shrink-0 items-end justify-center gap-[2.5px] rounded-lg border pb-2 transition-colors',
                  live && loopRunning
                    ? 'border-emerald-500/35 bg-emerald-500/10'
                    : 'bg-muted/60'
                )}
                title={live ? '实时音频电平' : '待开播'}
              >
                {[0.5, 0.9, 0.65, 0.8].map((mult, idx) => (
                  <span
                    key={idx}
                    style={{
                      height: live && loopRunning ? `${Math.max(22, Math.min(88, Math.round(levelPct * mult) + 18))}%` : '22%'
                    }}
                    className={cn(
                      'w-[3px] rounded-full transition-[height] duration-75',
                      live && loopRunning ? 'bg-emerald-500' : 'bg-muted-foreground/35'
                    )}
                  />
                ))}
              </div>
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold text-foreground">
                  {voiceSummary && !voiceSummary.broken ? voiceSummary.voiceName : '未选声音'}
                  {castList.length > 0 && (
                    <span className="ml-1 font-normal text-muted-foreground">+{castList.length} 角色</span>
                  )}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    const next = !muted
                    setMuted(next)
                    void window.api.audio.setMuted(next)
                  }}
                  className={cn(
                    'mt-0.5 inline-flex items-center gap-1 text-[11px] transition-colors',
                    muted ? 'font-medium text-destructive' : 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  {muted ? <VolumeX className="size-3" /> : <Volume2 className="size-3" />}
                  {muted ? '已静音（点恢复）' : '输出正常'}
                </button>
              </div>
            </div>

            {/* 中：经典音乐播放器居中大按钮组（策略循环 + 圆形播放/暂停大钮 + 下一句） */}
            <div className="flex items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => void cycleEndMode()}
                title={`当前：${currentEndMode.label}（${currentEndMode.hint}）· 点击切换`}
                className="inline-flex h-8 items-center gap-1 rounded-full px-2.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <EndModeIcon className="size-3.5" />
                <span className="hidden xl:inline">{currentEndMode.label}</span>
              </button>

              <button
                type="button"
                disabled={launching || !program}
                onClick={handlePrimaryTransport}
                title={!live ? '开始开播' : loopRunning ? '暂停播报' : '继续播报'}
                className={cn(
                  'flex size-11 items-center justify-center rounded-full shadow-sm transition-all active:scale-95 disabled:opacity-50',
                  !live
                    ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                    : loopRunning
                      ? 'bg-foreground text-background hover:bg-foreground/90'
                      : 'bg-emerald-600 text-white hover:bg-emerald-700'
                )}
              >
                {launching ? (
                  <Loader2 className="size-5 animate-spin" />
                ) : live && loopRunning ? (
                  <Pause className="size-5 fill-current" />
                ) : (
                  <Play className="ml-0.5 size-5 fill-current" />
                )}
              </button>

              <button
                type="button"
                disabled={!live}
                onClick={() => audioEngine.stopCurrent()}
                title="跳过当前这一句，播下一句"
                className="flex size-8 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-35"
              >
                <SkipForward className="size-4" />
              </button>
            </div>

            {/* 右：按住空格真人麦 + 结束本场 */}
            <div className="flex items-center justify-end gap-2">
              <Button
                size="sm"
                variant={pttActive ? 'default' : 'outline'}
                disabled={!live}
                className={cn(
                  'h-8 gap-1.5 rounded-full px-3 text-xs',
                  pttActive && 'bg-amber-600 text-white hover:bg-amber-600'
                )}
                onMouseDown={engagePtt}
                onMouseUp={releasePtt}
                onMouseLeave={releasePtt}
                title="按住此按钮或键盘空格键：AI 立即静音让位给真人说话，松开后自动恢复"
              >
                {pttActive ? <Mic className="size-3.5" /> : <MicOff className="size-3.5" />}
                {pttActive ? '说话中…' : '按住接管'}
              </Button>

              {live && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-8 gap-1 rounded-full px-2.5 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
                  onClick={() => setStopConfirm(true)}
                  title="结束本场直播"
                >
                  <Square className="size-3 fill-current" />
                  结束
                </Button>
              )}
            </div>
          </footer>
        </main>

        {/* 右栏：纯粹干净的「直播导演」面板（与工作台 AI 编剧风格统一，可一键收起） */}
        {directorOpen && (
          <aside className="flex w-[376px] shrink-0 flex-col overflow-hidden border-l bg-background">
            <div className="flex h-11 shrink-0 items-center justify-between border-b bg-background/90 px-3.5 backdrop-blur">
              <span className="flex items-center gap-2 text-xs font-semibold">
                <span className="flex size-6 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  <Bot className="size-3.5" />
                </span>
                <span>直播导演</span>
                {agent.busy && agent.scope === 'live' && (
                  <span className="rounded-full bg-primary/10 px-1.5 py-px text-[10px] font-medium text-primary">
                    控场中
                  </span>
                )}
              </span>
              <Button
                variant="ghost"
                size="icon-sm"
                className="size-7 rounded-lg text-muted-foreground hover:text-foreground"
                title="收起导演台"
                onClick={() => setDirectorOpen(false)}
              >
                <X className="size-3.5" />
              </Button>
            </div>
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <DirectorConsole scope="live" active={directorOpen} onUnread={() => {}} />
            </div>
          </aside>
        )}
      </div>

      {/* 弹窗 */}
      <AutoResponseDialog
        open={autoRespOpen}
        onOpenChange={setAutoRespOpen}
        program={program}
        session={session}
        onSessionSaved={setSession}
      />
      <AudioOutputDialog open={outputOpen} onOpenChange={setOutputOpen} />

      <Dialog open={stopConfirm} onOpenChange={setStopConfirm}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>确认结束本场直播？</DialogTitle>
          </DialogHeader>
          <p className="text-xs leading-relaxed text-muted-foreground">
            结束本场会立即停止当前音频输出并归档本场记录，已写好的文稿与配音均保留在「工作台」中。
          </p>
          <DialogFooter>
            <Button variant="ghost" size="sm" onClick={() => setStopConfirm(false)}>
              继续播
            </Button>
            <Button variant="destructive" size="sm" disabled={stopping} onClick={() => void stopLive()}>
              {stopping ? '正在结束…' : '确认结束'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

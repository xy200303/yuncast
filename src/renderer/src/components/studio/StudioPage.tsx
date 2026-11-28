import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AudioLines,
  AudioWaveform,
  BookA,
  Bot,
  CheckCircle2,
  ChevronDown,
  ClipboardPaste,
  Download,
  Loader2,
  Play,
  Plus,
  Radio,
  Sparkles,
  Square,
  Trash2,
  Users,
  X
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { cn } from '@/lib/utils'
import { AssetStaleBanner } from '../AssetStaleBanner'
import { DirectorConsole } from '../DirectorConsole'
import { UnifiedVoicePicker } from '../UnifiedVoicePicker'
import { SpeakerPicker } from '../live/SpeakerPicker'
import { TtsAdvancedParams } from '../live/TtsAdvancedParams'
import { AudioCloneDialog } from '../live/AudioCloneDialog'
import { ScriptBlock, speakerAccentColor } from './ScriptBlock'
import { STYLE_PACKS, type StylePack } from './stylePacks'
import { useAppStore, selectLlmReady } from '../../stores/useAppStore'
import { useLiveStore } from '../../stores/useLiveStore'
import { useDataRefresh } from '../../lib/useDataRefresh'
import { audition, auditionTitle, useAuditionStore } from '../../lib/audition'
import { voiceRouteSummary } from '../../lib/voice'
import { stripSpeechTags } from '../../../../shared/speechTags'
import {
  CONTENT_TYPE_LABELS,
  DEFAULT_SESSION_CONFIG,
  PROGRAM_LANGUAGE_LABELS,
  type ContentType,
  type DraftUnit,
  type Program,
  type ProgramLanguage,
  type ScriptScene,
  type SessionConfig
} from '../../../../shared/types'

const LANGUAGES = Object.entries(PROGRAM_LANGUAGE_LABELS).map(([value, label]) => ({
  value: value as ProgramLanguage,
  label
}))

const CONTENT_TYPES = (Object.keys(CONTENT_TYPE_LABELS) as ContentType[]).map((value) => ({
  value,
  label: CONTENT_TYPE_LABELS[value]
}))

/** 解析「词=读音」多行词典文本 */
function parsePronunciationDict(raw: string): Record<string, string> {
  const dict: Record<string, string> = {}
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const sep = trimmed.indexOf('=') >= 0 ? '=' : trimmed.indexOf('→') >= 0 ? '→' : ':'
    const idx = trimmed.indexOf(sep)
    if (idx <= 0) continue
    const k = trimmed.slice(0, idx).trim()
    const v = trimmed.slice(idx + 1).trim()
    if (k && v) dict[k] = v
  }
  return dict
}

function formatPronunciationDict(dict?: Record<string, string>): string {
  if (!dict) return ''
  return Object.entries(dict)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n')
}

type RoleModalTarget =
  | { mode: 'main' }
  | { mode: 'edit'; name: string }
  | { mode: 'create' }
  | null

/**
 * 极简文档式「工作台」：
 * - 顶条仅一行：角色声音胶囊（点谁弹窗配谁）+ 资料库快捷徽章 + 发音词典弹窗 + 右侧「AI 编剧」抽屉开关
 * - 彻底取消挤压右侧的「调音与词典」侧栏，所有角色配置、词典、单段微调均为宽敞弹窗
 * - 主画布：空态一屏直达写稿或整篇粘贴成稿；有稿后为满宽无边框文档流 + 连续试听
 */
export function StudioPage() {
  const activeProgramId = useAppStore((s) => s.config.live.activeProgramId)
  const connections = useAppStore((s) => s.connections)
  const director = useAppStore((s) => s.config.director)
  const voices = useAppStore((s) => s.voices)
  const ttsProviders = useAppStore((s) => s.ttsProviders)
  const ttsConnections = useAppStore((s) => s.ttsConnections)
  const agent = useAppStore((s) => s.agent)
  const setPage = useAppStore((s) => s.setPage)
  const openSettings = useAppStore((s) => s.openSettings)

  const drafts = useLiveStore((s) => s.drafts)
  const loadDrafts = useLiveStore((s) => s.loadDrafts)
  const displayMode = useLiveStore((s) => s.displayMode)
  const setDisplayMode = useLiveStore((s) => s.setDisplayMode)

  const [program, setProgram] = useState<Program | null>(null)
  const [scenes, setScenes] = useState<ScriptScene[]>([])
  const [session, setSession] = useState<SessionConfig | null>(null)

  // 右侧仅保留干净的「AI 编剧」对话抽屉（默认收起，不挤压画布）
  const [writerOpen, setWriterOpen] = useState(false)
  const [selectedId, setSelectedId] = useState('')
  const [showRawMarkup, setShowRawMarkup] = useState(false)
  const [playingId, setPlayingId] = useState('')
  const [continuousPlay, setContinuousPlay] = useState(false)
  const [polishingId, setPolishingId] = useState('')
  const [exporting, setExporting] = useState(false)
  const [synthesizingAll, setSynthesizingAll] = useState(false)
  const [writingBusy, setWritingBusy] = useState(false)
  const [clearingAll, setClearingAll] = useState(false)

  // 空态创作输入 / 整篇粘贴导入
  const [brief, setBrief] = useState('')
  const [activePackId, setActivePackId] = useState<string>('commerce')
  const [pasteBoxOpen, setPasteBoxOpen] = useState(false)
  const [pasteContent, setPasteContent] = useState('')
  const [cloneOpen, setCloneOpen] = useState(false)

  // 角色配置弹窗（点主讲 / 点任意角色 / 点 +加角色 统一打开）
  const [roleModal, setRoleModal] = useState<RoleModalTarget>(null)
  const [roleDraftName, setRoleDraftName] = useState('')
  const [roleDraftVoice, setRoleDraftVoice] = useState('')

  // 发音词典弹窗
  const [dictModalOpen, setDictModalOpen] = useState(false)
  const [dictText, setDictText] = useState('')

  // 单段调音弹窗
  const [tuneUnit, setTuneUnit] = useState<DraftUnit | null>(null)
  const [segVoice, setSegVoice] = useState('')
  const [segDelivery, setSegDelivery] = useState('')
  const [segRate, setSegRate] = useState('')
  const [segPitch, setSegPitch] = useState('')
  const [segExtraParams, setSegExtraParams] = useState<Record<string, string | number>>({})
  const [segSynthBusy, setSegSynthBusy] = useState(false)

  const continuousRef = useRef(false)
  continuousRef.current = continuousPlay

  const llmOk = selectLlmReady(connections, director)
  const ttsOk = ttsConnections.some((c) => c.ready)
  const writerBusy = Boolean(agent.busy) && agent.scope !== 'live'

  const loadWorkspace = useCallback(async () => {
    if (!('api' in window)) return
    const programList = await window.api.program.list()
    const current = programList.find((p) => p.id === activeProgramId) ?? programList[0] ?? null
    setProgram(current)
    if (!current) {
      setScenes([])
      setSession(null)
      return
    }
    const [sceneList, sess] = await Promise.all([
      window.api.program.scenes(current.id),
      window.api.sessionConfig.ensure(current.id)
    ])
    setScenes(sceneList ?? [])
    setSession(sess)
    setDictText(formatPronunciationDict(sess?.pronunciationDict))
    setBrief((prev) => prev || current.theme || '')
    await loadDrafts(current.id)
  }, [activeProgramId, loadDrafts])

  useEffect(() => {
    void loadWorkspace()
  }, [loadWorkspace])

  useDataRefresh(['drafts', 'scripts', 'knowledge', 'voices'], () => {
    void loadWorkspace()
  })

  useEffect(() => {
    if (!('api' in window)) return
    return window.api.draftUnit.onEvent(() => {
      if (program?.id) void loadDrafts(program.id)
    })
  }, [program?.id, loadDrafts])

  const updateSession = useCallback(
    async (patch: Partial<SessionConfig>): Promise<SessionConfig | null> => {
      if (!program) return null
      const base = session ?? {
        ...DEFAULT_SESSION_CONFIG,
        id: '',
        programId: program.id,
        createdAt: Date.now()
      }
      const saved = await window.api.sessionConfig.save({
        programId: program.id,
        language: patch.language ?? base.language,
        instruction: patch.instruction ?? base.instruction,
        contentType: patch.contentType ?? base.contentType,
        preset: patch.preset ?? base.preset,
        contentSource: 'script',
        synthMode: patch.synthMode ?? base.synthMode,
        endMode: patch.endMode ?? base.endMode,
        audioPolicy: 'reuse',
        allowLiveEvents: patch.allowLiveEvents ?? base.allowLiveEvents,
        enabledTriggerIds: patch.enabledTriggerIds ?? base.enabledTriggerIds,
        voiceId: patch.voiceId ?? base.voiceId,
        speakerVoices: patch.speakerVoices ?? base.speakerVoices ?? {},
        ttsParams: patch.ttsParams ?? base.ttsParams ?? {},
        pronunciationDict: patch.pronunciationDict ?? base.pronunciationDict ?? {},
        styleDna: patch.styleDna ?? base.styleDna ?? ''
      })
      if (!saved.ok) {
        toast.error('保存配置失败', { description: saved.error })
        return null
      }
      setSession(saved.config)
      return saved.config
    },
    [program, session]
  )

  // 打开角色配置弹窗
  const openMainRoleModal = () => {
    setRoleModal({ mode: 'main' })
  }

  const openEditRoleModal = (name: string) => {
    setRoleDraftName(name)
    setRoleDraftVoice(session?.speakerVoices?.[name] ?? '')
    setRoleModal({ mode: 'edit', name })
  }

  const openCreateRoleModal = () => {
    setRoleDraftName('')
    setRoleDraftVoice('')
    setRoleModal({ mode: 'create' })
  }

  const saveRoleModal = async () => {
    if (!roleModal || roleModal.mode === 'main') {
      setRoleModal(null)
      return
    }
    const nextName = roleDraftName.trim()
    if (!nextName) {
      toast.error('请先填写角色名')
      return
    }
    if (nextName === '主讲') {
      toast.info('「主讲」请直接点击顶栏的「主讲」胶囊配置')
      return
    }
    const current = { ...(session?.speakerVoices ?? {}) }
    if (roleModal.mode === 'edit' && roleModal.name !== nextName) {
      delete current[roleModal.name]
    }
    current[nextName] = roleDraftVoice.trim()
    await updateSession({ speakerVoices: current })
    setRoleModal(null)
    toast.success(roleModal.mode === 'create' ? `已添加角色「${nextName}」` : `已保存角色「${nextName}」`)
  }

  const removeRoleFromModal = async (name: string) => {
    const next = { ...(session?.speakerVoices ?? {}) }
    delete next[name]
    await updateSession({ speakerVoices: next })
    setRoleModal(null)
    toast.success(`已移除角色「${name}」`)
  }

  const openTuneModal = (unit: DraftUnit) => {
    setTuneUnit(unit)
    setSegVoice(unit.voiceId ?? '')
    setSegDelivery(unit.delivery ?? '')
    setSegRate(unit.rate ? String(unit.rate) : '')
    setSegPitch(unit.pitch ? String(unit.pitch) : '')
    setSegExtraParams({})
  }

  const switchContentType = async (nextType: ContentType) => {
    const isMulti = nextType === 'conversation' || nextType === 'roleplay'
    const existingCast = session?.speakerVoices ?? {}
    const shouldSeed = isMulti && Object.keys(existingCast).length === 0
    await updateSession({
      contentType: nextType,
      ...(shouldSeed ? { speakerVoices: { 搭档: '' } } : {})
    })
    if (shouldSeed) {
      toast.success('已切换为多角色模式', { description: '点击顶部「搭档」胶囊即可为其挑选声音' })
    }
  }

  const applyStylePack = async (pack: StylePack) => {
    setActivePackId(pack.id)
    const isMulti = pack.contentType === 'conversation' || pack.contentType === 'roleplay'
    const existingCast = session?.speakerVoices ?? {}
    const shouldSeed = isMulti && Object.keys(existingCast).length === 0
    await updateSession({
      contentType: pack.contentType,
      instruction: pack.instruction,
      ttsParams: { ...(session?.ttsParams ?? {}), rate: pack.rate },
      ...(shouldSeed ? { speakerVoices: { 搭档: '' } } : {})
    })
  }

  /** 启动 AI 生成首稿（可选传入刚保存的新 session，避免闭包读到旧 session 覆盖刚提取的说话风格 DNA / 音色） */
  const startWriting = async (overrideSession?: SessionConfig) => {
    if (!program || writingBusy) return
    if (!llmOk) {
      toast.error('请先配置语言模型', { description: '前往 设置 → 语言模型 配置接入后即可写稿' })
      openSettings('llm')
      return
    }
    setWritingBusy(true)
    try {
      const cleanBrief = brief.trim()
      if (cleanBrief !== program.theme) {
        await window.api.program.save(
          {
            name: program.name,
            theme: cleanBrief,
            plan: program.plan,
            knowledgeScope: program.knowledgeScope
          },
          program.id
        )
        setProgram((prev) => (prev ? { ...prev, theme: cleanBrief } : prev))
      }
      const effectiveSession = overrideSession ?? (await updateSession({})) ?? session
      setWriterOpen(true)
      const res = await window.api.agent.draftStart(program.id, {
        language: effectiveSession?.language ?? 'Chinese',
        instruction: effectiveSession?.instruction ?? '',
        contentType: effectiveSession?.contentType ?? 'solo',
        endMode: effectiveSession?.endMode ?? 'loop'
      })
      if (!res.ok) toast.error('启动写稿失败', { description: res.error })
      else toast.success('AI 编剧已开始写稿')
    } finally {
      setWritingBusy(false)
    }
  }

  /** 把一整篇文本按空行拆成自然段落直接写入文稿 */
  const importParagraphs = async (rawText: string, afterUnit?: DraftUnit) => {
    if (!program) return
    const parts = rawText
      .split(/\r?\n\s*\r?\n+/)
      .map((s) => s.trim())
      .filter(Boolean)
    if (parts.length === 0) return

    const sceneId = afterUnit?.sceneId ?? scenes[0]?.id ?? ''
    const baseSeq = afterUnit
      ? afterUnit.seq + 1
      : drafts.reduce((max, u) => Math.max(max, u.seq), 0) + 1

    const rolePattern = /^([\u4e00-\u9fa5A-Za-z0-9_]{1,8})[：:]\s*(.+)$/s
    const discoveredRoles: Record<string, string> = { ...(session?.speakerVoices ?? {}) }
    let addedNewRole = false

    for (let i = 0; i < parts.length; i++) {
      let text = parts[i]
      let sp = ''
      const m = text.match(rolePattern)
      if (m) {
        const candidate = m[1].trim()
        sp = candidate === '主讲' ? '' : candidate
        text = m[2].trim()
        if (sp && !(sp in discoveredRoles)) {
          discoveredRoles[sp] = ''
          addedNewRole = true
        }
      }
      await window.api.draftUnit.save({
        programId: program.id,
        sceneId,
        variantIdx: 0,
        seq: baseSeq + i,
        text,
        bitType: 'main',
        delivery: '',
        speaker: sp || undefined,
        voiceId: '',
        source: 'initial',
        sources: []
      })
    }

    if (addedNewRole) {
      await updateSession({ speakerVoices: discoveredRoles })
    }
    await loadDrafts(program.id)
    toast.success(`已排版为 ${parts.length} 段文稿`)
  }

  const appendParagraph = async () => {
    if (!program) return
    const last = drafts[drafts.length - 1]
    const sceneId = last?.sceneId ?? scenes[0]?.id ?? ''
    const nextSeq = drafts.reduce((max, u) => Math.max(max, u.seq), 0) + 1
    let nextSpeaker = ''
    if (speakers.length > 0) {
      const cycle = ['', ...speakers]
      const lastIdx = cycle.indexOf((last?.speaker ?? '').trim())
      nextSpeaker = cycle[(lastIdx + 1) % cycle.length]
    }
    const res = await window.api.draftUnit.save({
      programId: program.id,
      sceneId,
      variantIdx: 0,
      seq: nextSeq,
      text: '点击这里直接输入台本内容…',
      bitType: 'main',
      delivery: '',
      speaker: nextSpeaker || undefined,
      voiceId: '',
      source: 'initial',
      sources: []
    })
    if (res.ok && res.item) {
      await loadDrafts(program.id)
      setSelectedId(res.item.id)
    }
  }

  const synthesizeAll = async () => {
    if (!program || synthesizingAll) return
    if (!ttsOk) {
      toast.error('尚未配置语音合成服务', { description: '请先去 设置 → 语音合成 添加接入' })
      openSettings('tts')
      return
    }
    if (!(session?.voiceId ?? '').trim()) {
      toast.warning('请先选一个主讲声音')
      openMainRoleModal()
      return
    }
    setSynthesizingAll(true)
    try {
      const res = await window.api.program.produceAudio(program.id)
      if (!res.ok) toast.error('批量配音失败', { description: res.error })
      else toast.success('已开始批量配音')
    } finally {
      setSynthesizingAll(false)
    }
  }

  const exportAudio = async () => {
    if (!program || exporting) return
    setExporting(true)
    try {
      const pickedDir = await window.api.program.pickExportDir()
      if (!pickedDir) return
      const res = await window.api.program.exportAudio({
        programId: program.id,
        outputDir: pickedDir,
        mode: 'merged',
        format: 'mp3',
        loudness: true,
        onlyReady: true
      })
      if (res.ok) toast.success('成品音频已导出', { description: res.files?.[0] ?? pickedDir })
      else if (!res.cancelled) toast.error('导出失败', { description: res.error })
    } finally {
      setExporting(false)
    }
  }

  const clearAllDrafts = async () => {
    if (!program || clearingAll) return
    setClearingAll(true)
    try {
      const res = await window.api.draftUnit.clear(program.id)
      if (!res.ok) toast.error('清空失败', { description: res.error })
      else {
        setSelectedId('')
        await loadDrafts(program.id)
        toast.success('已清空本场文稿')
      }
    } finally {
      setClearingAll(false)
    }
  }

  const playUnitFrom = useCallback(
    (unit: DraftUnit, chain = false) => {
      const audioPath = unit.audioPath || unit.rendered?.audioPath
      if (!audioPath) {
        toast.info('这段还没配音，点左侧图标或下方「一键配音」即可生成')
        return
      }
      if (playingId === unit.id) {
        setContinuousPlay(false)
        setPlayingId('')
        audition.stop()
        return
      }
      setContinuousPlay(chain)
      setPlayingId(unit.id)
      audition.toggle({ key: `studio:${unit.id}`, title: auditionTitle(unit.text), audioPath })
    },
    [playingId]
  )

  useEffect(() => {
    const off = useAuditionStore.subscribe((st, prev) => {
      if (prev.playing && !st.playing && playingId) {
        const curId = playingId
        setPlayingId('')
        if (continuousRef.current) {
          const idx = drafts.findIndex((d) => d.id === curId)
          const nextReady = drafts
            .slice(idx + 1)
            .find((d) => Boolean(d.audioPath || d.rendered?.audioPath))
          if (nextReady) playUnitFrom(nextReady, true)
          else setContinuousPlay(false)
        }
      }
    })
    return off
  }, [playingId, drafts, playUnitFrom])

  const polishUnit = async (unit: DraftUnit, mode: 'oral' | 'casual' | 'concise' | 'pause') => {
    if (polishingId) return
    setPolishingId(unit.id)
    try {
      const res = await window.api.draftUnit.polish(unit.id, mode)
      if (!res.ok) toast.error('润色失败', { description: res.error })
      else if (program) {
        await loadDrafts(program.id)
        toast.success('已完成口语润色')
      }
    } finally {
      setPolishingId('')
    }
  }

  // 统计与角色
  const isMultiSpeakerMode = session?.contentType === 'conversation' || session?.contentType === 'roleplay'
  const speakers = useMemo(() => {
    const set = new Set<string>()
    for (const k of Object.keys(session?.speakerVoices ?? {})) {
      const s = k.trim()
      if (s && s !== '主讲') set.add(s)
    }
    for (const d of drafts) {
      const s = (d.speaker ?? '').trim()
      if (s && s !== '主讲') set.add(s)
    }
    return [...set]
  }, [session?.speakerVoices, drafts])

  const dictCount = Object.keys(session?.pronunciationDict ?? {}).length
  const isCrossBorder = useMemo(() => {
    const lang = session?.language ?? 'auto'
    if (lang !== 'auto' && lang !== 'Chinese') return true
    return drafts.some((d) => {
      const zh = (d.textZh ?? '').trim()
      return Boolean(zh && zh !== d.text.trim() && zh !== stripSpeechTags(d.text).trim())
    })
  }, [session?.language, drafts])

  const stats = useMemo(() => {
    let chars = 0
    let ready = 0
    for (const d of drafts) {
      chars += stripSpeechTags(d.text).trim().length
      if ((d.status === 'ready' && d.audioPath) || (d.rendered?.status === 'ready' && d.rendered?.audioPath)) {
        ready++
      }
    }
    const sec = Math.round(chars / 4.5)
    return {
      total: drafts.length,
      ready,
      chars,
      durationLabel: `${Math.floor(sec / 60)} 分 ${sec % 60} 秒`
    }
  }, [drafts])

  const voiceNameOf = useCallback(
    (vid?: string) => {
      const raw = (vid ?? '').trim()
      if (!raw) return ''
      return voiceRouteSummary(voices, ttsProviders, ttsConnections, raw).voiceName || '已选声音'
    },
    [voices, ttsProviders, ttsConnections]
  )

  const defaultVoiceName = voiceNameOf(session?.voiceId) || '未选声音'

  const resolveBlockVoiceLabel = (unit: DraftUnit): string => {
    if (unit.voiceId?.trim()) return voiceNameOf(unit.voiceId)
    const sp = (unit.speaker ?? '').trim()
    if (sp && session?.speakerVoices?.[sp]) return voiceNameOf(session.speakerVoices[sp])
    return defaultVoiceName
  }

  const documentGroups = useMemo(() => {
    const byScene = new Map<string, DraftUnit[]>()
    for (const u of drafts) {
      const list = byScene.get(u.sceneId) ?? []
      list.push(u)
      byScene.set(u.sceneId, list)
    }
    const nonEmpty: { id: string; title: string; units: DraftUnit[] }[] = []
    for (const sc of scenes) {
      const list = byScene.get(sc.id)
      if (list && list.length > 0) {
        nonEmpty.push({ id: sc.id, title: sc.title, units: list })
        byScene.delete(sc.id)
      }
    }
    for (const [sid, list] of byScene.entries()) {
      if (list.length > 0) nonEmpty.push({ id: sid, title: '', units: list })
    }
    return nonEmpty
  }, [drafts, scenes])

  const showSectionHeaders = documentGroups.length > 1

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      <AssetStaleBanner />

      {/* 极简一行顶条：角色下拉 + 语言 + 形态 + 双语切换 + 词典 + 右侧演法与 AI 编剧 */}
      <header className="flex h-11 shrink-0 items-center gap-2 border-b bg-background px-4">
        <div className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto">
          {/* 角色声音下拉菜单（收拢主讲 + 全部角色 + 新增/删除，干净不占宽） */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                title="管理本场主播与多角色声音"
                className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg border bg-card px-2.5 text-xs transition-colors hover:border-primary/45"
              >
                <Users className="size-3.5 text-muted-foreground" />
                <span
                  className={cn(
                    'size-1.5 rounded-full',
                    session?.voiceId ? 'bg-emerald-500' : 'bg-amber-500'
                  )}
                />
                <span className="max-w-28 truncate font-medium">{defaultVoiceName}</span>
                {speakers.length > 0 && (
                  <span className="rounded bg-muted px-1 py-px text-[10.5px] text-muted-foreground">
                    +{speakers.length}
                  </span>
                )}
                <ChevronDown className="size-3 opacity-55" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-60">
              <DropdownMenuLabel className="text-[11px] font-normal text-muted-foreground">
                本场角色声音（点击配置）
              </DropdownMenuLabel>
              <DropdownMenuItem onSelect={openMainRoleModal} className="flex items-center gap-2">
                <span
                  className={cn(
                    'size-2 shrink-0 rounded-full',
                    session?.voiceId ? 'bg-emerald-500' : 'bg-amber-500'
                  )}
                />
                <span className="shrink-0 text-muted-foreground">主讲</span>
                <span className="min-w-0 flex-1 truncate font-medium">{defaultVoiceName}</span>
              </DropdownMenuItem>

              {speakers.map((sp) => {
                const vid = session?.speakerVoices?.[sp] ?? ''
                const canRemove = sp in (session?.speakerVoices ?? {})
                return (
                  <DropdownMenuItem
                    key={sp}
                    onSelect={() => openEditRoleModal(sp)}
                    className="flex items-center gap-2"
                  >
                    <span
                      className="size-2 shrink-0 rounded-full"
                      style={{ backgroundColor: speakerAccentColor(sp) }}
                    />
                    <span className="max-w-18 shrink-0 truncate text-muted-foreground">{sp}</span>
                    <span
                      className={cn(
                        'min-w-0 flex-1 truncate font-medium',
                        !vid && 'text-amber-600 dark:text-amber-400'
                      )}
                    >
                      {vid ? voiceNameOf(vid) : '待选声音'}
                    </span>
                    {canRemove && (
                      <button
                        type="button"
                        title={`删除角色「${sp}」`}
                        onClick={(e) => {
                          e.preventDefault()
                          e.stopPropagation()
                          void removeRoleFromModal(sp)
                        }}
                        className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground/65 hover:bg-destructive/12 hover:text-destructive"
                      >
                        <X className="size-3" />
                      </button>
                    )}
                  </DropdownMenuItem>
                )
              })}

              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={openCreateRoleModal} className="text-primary focus:text-primary">
                <Plus className="size-3.5" />
                添加新角色…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          {/* 播报语言 */}
          <Select
            value={session?.language ?? 'Chinese'}
            onValueChange={(v) => void updateSession({ language: v as ProgramLanguage })}
          >
            <SelectTrigger className="h-7 w-auto min-w-[104px] shrink-0 border-border/70 text-xs" title="播报语言">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {LANGUAGES.map((l) => (
                <SelectItem key={l.value} value={l.value}>
                  {l.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          {/* 表达形态（单人 / 多人） */}
          <Select
            value={session?.contentType ?? 'solo'}
            onValueChange={(v) => void switchContentType(v as ContentType)}
          >
            <SelectTrigger className="h-7 w-auto min-w-[96px] shrink-0 border-border/70 text-xs" title="播报形态">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {CONTENT_TYPES.map((c) => (
                <SelectItem key={c.value} value={c.value}>
                  {c.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          {/* 跨境双语显示切换（并入同一排，仅外语/含译文时出现） */}
          {isCrossBorder && (
            <div
              className="inline-flex shrink-0 rounded-lg bg-muted/65 p-0.5 text-[11px]"
              title="跨境直播双语显示方式"
            >
              {(
                [
                  ['both', '双语对照'],
                  ['target', '播报原文'],
                  ['zh', '仅中文']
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

          <span className="h-3.5 w-px shrink-0 bg-border" />

          <button
            type="button"
            onClick={() => {
              setDictText(formatPronunciationDict(session?.pronunciationDict))
              setDictModalOpen(true)
            }}
            title="管理多音字与专有名词发音词典"
            className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <BookA className="size-3.5" />
            <span>词典{dictCount > 0 ? ` (${dictCount})` : ''}</span>
          </button>
        </div>

        {/* 右侧：演法胶囊切换 + AI 编剧抽屉开关 */}
        <div className="flex shrink-0 items-center gap-1">
          {drafts.length > 0 && (
            <Button
              variant={showRawMarkup ? 'secondary' : 'ghost'}
              size="sm"
              className="h-7 px-2 text-xs text-muted-foreground"
              onClick={() => setShowRawMarkup((v) => !v)}
              title="切换可视化停顿胶囊或原始标签源码"
            >
              {showRawMarkup ? '标签源码' : '演法胶囊'}
            </Button>
          )}

          <Button
            variant={writerOpen ? 'secondary' : 'ghost'}
            size="sm"
            className="relative h-7 gap-1.5 px-2.5 text-xs"
            onClick={() => setWriterOpen((v) => !v)}
          >
            <Bot className="size-3.5" />
            AI 编剧
            {writerBusy && <span className="size-1.5 animate-pulse rounded-full bg-primary" />}
          </Button>
        </div>
      </header>

      {/* 主体：满宽画布 + 按需展开的 AI 编剧抽屉 */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
            <div className="w-full">
              {session?.styleDna?.trim() && (
                <div className="mb-5 flex items-center justify-between gap-3 rounded-xl border border-primary/20 bg-primary/[0.03] px-4 py-2 text-xs">
                  <span className="truncate text-primary">
                    ✦ 已套用参考音频说话风格 DNA：{session.styleDna.replace(/\n/g, ' · ')}
                  </span>
                  <button
                    type="button"
                    onClick={openMainRoleModal}
                    className="shrink-0 text-primary hover:underline"
                  >
                    查看
                  </button>
                </div>
              )}

              {drafts.length === 0 ? (
                writerBusy ? (
                  <div className="mx-auto mt-10 max-w-xl rounded-2xl border bg-card p-7 shadow-xs">
                    <div className="flex items-center gap-3.5">
                      <div className="flex size-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
                        <Loader2 className="size-5 animate-spin" />
                      </div>
                      <div>
                        <p className="text-sm font-semibold">AI 编剧正在撰写口播稿…</p>
                        <p className="mt-0.5 text-xs text-muted-foreground">
                          写好的段落会实时滑入这里；右上角可随时打开「AI 编剧」插话调整
                        </p>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="mx-auto mt-6 max-w-3xl space-y-6">
                    <div className="space-y-1.5 text-center">
                      <h1 className="text-2xl font-semibold tracking-tight">今天准备聊什么？</h1>
                      <p className="text-xs text-muted-foreground">
                        写两句主题让 AI 写口播稿，或者直接粘贴整篇现成文章按空行自动排版
                      </p>
                    </div>

                    <div className="rounded-2xl border bg-card p-5 shadow-xs">
                      <div className="mb-3 flex flex-wrap gap-1.5">
                        {STYLE_PACKS.map((pack) => {
                          const active = activePackId === pack.id
                          return (
                            <button
                              key={pack.id}
                              type="button"
                              onClick={() => void applyStylePack(pack)}
                              className={cn(
                                'rounded-full border px-3 py-1 text-xs transition-colors',
                                active
                                  ? 'border-primary/45 bg-primary/10 font-medium text-primary'
                                  : 'border-transparent bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground'
                              )}
                            >
                              {pack.label}
                            </button>
                          )
                        })}
                      </div>

                      <Textarea
                        rows={5}
                        value={brief}
                        onChange={(e) => setBrief(e.target.value)}
                        placeholder="写主题要求（例如：聊宝马 3 系，重点帮听众算清落地价和养车成本，别像背说明书）…&#10;&#10;也可以直接粘贴一整篇现成口播稿（段落间空一行），点下方「直接成稿」立即配音。"
                        className="resize-none border-0 bg-transparent px-1 text-[14.5px] leading-relaxed shadow-none focus-visible:ring-0"
                      />

                      <div className="mt-3 flex flex-wrap items-center gap-2 border-t pt-3">
                        <Select
                          value={session?.contentType ?? 'solo'}
                          onValueChange={(v) => void switchContentType(v as ContentType)}
                        >
                          <SelectTrigger className="h-8 w-28 text-xs">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {CONTENT_TYPES.map((c) => (
                              <SelectItem key={c.value} value={c.value}>
                                {c.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>

                        <Select
                          value={session?.language ?? 'Chinese'}
                          onValueChange={(v) => void updateSession({ language: v as ProgramLanguage })}
                        >
                          <SelectTrigger className="h-8 w-24 text-xs">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {LANGUAGES.map((l) => (
                              <SelectItem key={l.value} value={l.value}>
                                {l.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>

                        <Button
                          variant="ghost"
                          size="sm"
                          className="h-8 gap-1.5 px-2.5 text-xs text-muted-foreground"
                          onClick={() => setCloneOpen(true)}
                          title="导入 10~30 秒参考人声，一键复刻音色并提取说话风格 DNA"
                        >
                          <AudioLines className="size-3.5 text-primary" />
                          音频复刻
                        </Button>

                        <div className="ml-auto flex items-center gap-2">
                          {brief.trim().length > 0 && (
                            <Button
                              variant="outline"
                              size="sm"
                              className="h-8 gap-1.5 text-xs"
                              onClick={() => void importParagraphs(brief)}
                              title="不经过 AI，直接把上面文本按空行拆段排版成文稿"
                            >
                              <ClipboardPaste className="size-3.5" />
                              直接成稿
                            </Button>
                          )}
                          <Button
                            size="sm"
                            className="h-8 gap-1.5 px-4 text-xs"
                            disabled={writingBusy}
                            onClick={() => void startWriting()}
                          >
                            {writingBusy ? <Loader2 className="size-3.5 animate-spin" /> : <Sparkles className="size-3.5" />}
                            AI 生成口播稿
                          </Button>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-center gap-4 text-[11.5px] text-muted-foreground">
                      <button
                        type="button"
                        onClick={() => openSettings('llm')}
                        className="inline-flex items-center gap-1.5 hover:text-foreground"
                      >
                        <CheckCircle2 className={cn('size-3.5', llmOk ? 'text-emerald-500' : 'text-amber-500')} />
                        {llmOk ? '创作模型已就绪' : '未配置创作模型（点击前往）'}
                      </button>
                      <button
                        type="button"
                        onClick={() => openSettings('tts')}
                        className="inline-flex items-center gap-1.5 hover:text-foreground"
                      >
                        <CheckCircle2 className={cn('size-3.5', ttsOk ? 'text-emerald-500' : 'text-amber-500')} />
                        {ttsOk ? '语音合成已就绪' : '未配置语音合成（点击前往）'}
                      </button>
                    </div>
                  </div>
                )
              ) : (
                <div className="space-y-1 pb-12">
                  {documentGroups.map((group, gIdx) => (
                    <div key={group.id || `g-${gIdx}`} className={cn(showSectionHeaders && gIdx > 0 && 'pt-5')}>
                      {showSectionHeaders && group.title && (
                        <h2 className="mb-1.5 px-3 text-xs font-semibold tracking-wide text-muted-foreground/75">
                          {group.title}
                        </h2>
                      )}
                      <div className="space-y-0.5">
                        {group.units.map((unit) => (
                          <ScriptBlock
                            key={unit.id}
                            unit={unit}
                            selected={selectedId === unit.id}
                            isPlaying={playingId === unit.id}
                            showRawMarkup={showRawMarkup}
                            displayMode={displayMode}
                            isCrossBorder={isCrossBorder}
                            polishing={polishingId === unit.id}
                            multiSpeaker={isMultiSpeakerMode || speakers.length > 0}
                            availableSpeakers={speakers}
                            voiceLabel={resolveBlockVoiceLabel(unit)}
                            onSelect={() => setSelectedId(unit.id)}
                            onSaveText={async (text, nextZh) => {
                              const res = await window.api.draftUnit.save(
                                {
                                  programId: unit.programId,
                                  sceneId: unit.sceneId,
                                  variantIdx: unit.variantIdx,
                                  seq: unit.seq,
                                  text,
                                  textZh: nextZh !== undefined ? nextZh : unit.textZh,
                                  bitType: unit.bitType,
                                  delivery: unit.delivery,
                                  rate: unit.rate,
                                  pitch: unit.pitch,
                                  pauseAfterMs: unit.pauseAfterMs,
                                  voiceId: unit.voiceId,
                                  speaker: unit.speaker,
                                  source: unit.source,
                                  sources: unit.sources
                                },
                                unit.id
                              )
                              if (!res.ok) toast.error('保存失败', { description: res.error })
                              else if (program) await loadDrafts(program.id)
                            }}
                            onSplitPaste={async (paragraphs) => {
                              const [first, ...rest] = paragraphs
                              if (first) {
                                await window.api.draftUnit.save(
                                  {
                                    programId: unit.programId,
                                    sceneId: unit.sceneId,
                                    variantIdx: unit.variantIdx,
                                    seq: unit.seq,
                                    text: first,
                                    bitType: unit.bitType,
                                    delivery: unit.delivery,
                                    rate: unit.rate,
                                    pitch: unit.pitch,
                                    pauseAfterMs: unit.pauseAfterMs,
                                    voiceId: unit.voiceId,
                                    speaker: unit.speaker,
                                    source: unit.source,
                                    sources: unit.sources
                                  },
                                  unit.id
                                )
                              }
                              if (rest.length > 0) await importParagraphs(rest.join('\n\n'), unit)
                              else if (program) await loadDrafts(program.id)
                            }}
                            onChangeSpeaker={async (nextSpeaker) => {
                              const res = await window.api.draftUnit.save(
                                {
                                  programId: unit.programId,
                                  sceneId: unit.sceneId,
                                  variantIdx: unit.variantIdx,
                                  seq: unit.seq,
                                  text: unit.text,
                                  textZh: unit.textZh,
                                  bitType: unit.bitType,
                                  delivery: unit.delivery,
                                  rate: unit.rate,
                                  pitch: unit.pitch,
                                  pauseAfterMs: unit.pauseAfterMs,
                                  voiceId: unit.voiceId,
                                  speaker: nextSpeaker || undefined,
                                  source: unit.source,
                                  sources: unit.sources
                                },
                                unit.id
                              )
                              if (res.ok && program) await loadDrafts(program.id)
                            }}
                            onPlayToggle={() => playUnitFrom(unit, false)}
                            onTune={() => openTuneModal(unit)}
                            onSynthesize={async () => {
                              const res = await window.api.draftUnit.synthesize(unit.id)
                              if (!res.ok) toast.error('配音失败', { description: res.error })
                              else if (program) {
                                await loadDrafts(program.id)
                                toast.success('本段配音完成')
                              }
                            }}
                            onPolish={(mode) => polishUnit(unit, mode)}
                            onDelete={async () => {
                              const res = await window.api.draftUnit.remove(unit.id)
                              if (!res.ok) toast.error('删除失败', { description: res.error })
                              else if (program) {
                                if (selectedId === unit.id) setSelectedId('')
                                await loadDrafts(program.id)
                              }
                            }}
                            onAddPronunciation={async (word, reading) => {
                              const nextDict = { ...(session?.pronunciationDict ?? {}), [word]: reading }
                              setDictText(formatPronunciationDict(nextDict))
                              await updateSession({ pronunciationDict: nextDict })
                            }}
                          />
                        ))}
                      </div>
                    </div>
                  ))}

                  <div className="mt-4 px-3 pt-2">
                    {pasteBoxOpen ? (
                      <div className="space-y-2 rounded-xl border bg-muted/20 p-3">
                        <Textarea
                          autoFocus
                          rows={4}
                          className="bg-background text-sm"
                          placeholder="粘贴整篇文章（段与段之间空一行自动拆段；支持「搭档：内容」格式自动标角色）…"
                          value={pasteContent}
                          onChange={(e) => setPasteContent(e.target.value)}
                        />
                        <div className="flex justify-end gap-2">
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-7 text-xs"
                            onClick={() => {
                              setPasteBoxOpen(false)
                              setPasteContent('')
                            }}
                          >
                            取消
                          </Button>
                          <Button
                            size="sm"
                            className="h-7 text-xs"
                            disabled={!pasteContent.trim()}
                            onClick={async () => {
                              await importParagraphs(pasteContent)
                              setPasteContent('')
                              setPasteBoxOpen(false)
                            }}
                          >
                            按空行追加到文稿
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2 text-xs text-muted-foreground">
                        <button
                          type="button"
                          onClick={() => void appendParagraph()}
                          className="inline-flex items-center gap-1 rounded-md px-2 py-1 transition-colors hover:bg-muted hover:text-foreground"
                        >
                          <Plus className="size-3.5" />
                          续写一段
                        </button>
                        <button
                          type="button"
                          onClick={() => setPasteBoxOpen(true)}
                          className="inline-flex items-center gap-1 rounded-md px-2 py-1 transition-colors hover:bg-muted hover:text-foreground"
                        >
                          <ClipboardPaste className="size-3.5" />
                          粘贴文章追加
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>

          <footer className="flex h-12 shrink-0 items-center justify-between gap-3 border-t bg-background/95 px-5">
            <div className="flex items-center gap-3 text-xs text-muted-foreground">
              <span>
                共 <strong className="font-medium text-foreground">{stats.total}</strong> 段 · 约 {stats.durationLabel}
              </span>
              {stats.total > 0 && (
                <>
                  <span className="h-3 w-px bg-border" />
                  <span>
                    已配音{' '}
                    <strong className={cn('font-medium', stats.ready === stats.total ? 'text-emerald-600' : 'text-foreground')}>
                      {stats.ready}/{stats.total}
                    </strong>
                  </span>
                </>
              )}
              {stats.ready > 0 && (
                <Button
                  variant={continuousPlay ? 'secondary' : 'ghost'}
                  size="sm"
                  className="h-7 gap-1 px-2 text-xs"
                  onClick={() => {
                    if (continuousPlay) {
                      setContinuousPlay(false)
                      setPlayingId('')
                      audition.stop()
                    } else {
                      const first = drafts.find((d) => Boolean(d.audioPath || d.rendered?.audioPath))
                      if (first) playUnitFrom(first, true)
                    }
                  }}
                >
                  {continuousPlay ? <Square className="size-3" /> : <Play className="size-3" />}
                  {continuousPlay ? '停止连播' : '连播试听'}
                </Button>
              )}
            </div>

            <div className="flex items-center gap-2">
              {stats.total > 0 && (
                <>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 px-2.5 text-xs text-muted-foreground hover:text-destructive"
                    disabled={clearingAll}
                    onClick={() => void clearAllDrafts()}
                  >
                    清空
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8 gap-1.5 text-xs"
                    disabled={synthesizingAll}
                    onClick={() => void synthesizeAll()}
                  >
                    {synthesizingAll ? (
                      <Loader2 className="size-3.5 animate-spin" />
                    ) : (
                      <AudioWaveform className="size-3.5" />
                    )}
                    {stats.ready === stats.total ? '重新配音' : '一键全部配音'}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-8 gap-1.5 text-xs"
                    disabled={exporting || stats.ready === 0}
                    onClick={() => void exportAudio()}
                  >
                    {exporting ? <Loader2 className="size-3.5 animate-spin" /> : <Download className="size-3.5" />}
                    导出成品
                  </Button>
                </>
              )}
              <Button size="sm" className="h-8 gap-1.5 px-3.5 text-xs" onClick={() => setPage('onair')}>
                <Radio className="size-3.5" />
                进入直播台
              </Button>
            </div>
          </footer>
        </main>

        {/* 右侧极简「AI 编剧」抽屉：只专注对话，不再被调音表单挤压 */}
        {writerOpen && (
          <aside className="flex w-[376px] shrink-0 flex-col overflow-hidden border-l bg-background">
            <div className="flex h-11 shrink-0 items-center justify-between border-b bg-background/90 px-3.5 backdrop-blur">
              <span className="flex items-center gap-2 text-xs font-semibold">
                <span className="flex size-6 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  <Bot className="size-3.5" />
                </span>
                <span>AI 编剧</span>
                {writerBusy && (
                  <span className="rounded-full bg-primary/10 px-1.5 py-px text-[10px] font-medium text-primary">
                    创作中
                  </span>
                )}
              </span>
              <Button
                variant="ghost"
                size="icon-sm"
                className="size-7 rounded-lg text-muted-foreground hover:text-foreground"
                title="收起 AI 编剧"
                onClick={() => setWriterOpen(false)}
              >
                <X className="size-3.5" />
              </Button>
            </div>
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <DirectorConsole scope="writer" active={writerOpen} onUnread={() => {}} />
            </div>
          </aside>
        )}
      </div>

      {/* 1. 角色配置弹窗（主讲配置 / 编辑角色 / 新增角色 统一弹窗，宽敞不拥挤） */}
      <Dialog open={Boolean(roleModal)} onOpenChange={(o) => !o && setRoleModal(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {roleModal?.mode === 'main'
                ? '主讲声音与全场风格'
                : roleModal?.mode === 'create'
                  ? '新增角色'
                  : `角色配置 · ${roleModal?.name ?? ''}`}
            </DialogTitle>
          </DialogHeader>

          {roleModal?.mode === 'main' ? (
            <div className="space-y-4 py-1">
              <div className="space-y-1.5">
                <Label className="text-xs font-medium">主讲默认声音</Label>
                <UnifiedVoicePicker
                  voiceId={session?.voiceId ?? ''}
                  onPick={(voiceId) => void updateSession({ voiceId })}
                  placeholder="选择一个默认主播声音"
                />
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs font-medium">整体说话风格（≤100 字）</Label>
                <Input
                  className="h-9 text-sm"
                  value={session?.instruction ?? ''}
                  placeholder="如：自然松弛、像和朋友聊天"
                  onChange={(e) =>
                    setSession((prev) =>
                      prev ? { ...prev, instruction: e.target.value.slice(0, 100) } : prev
                    )
                  }
                  onBlur={() => void updateSession({ instruction: session?.instruction ?? '' })}
                />
              </div>

              {session?.styleDna?.trim() && (
                <div className="space-y-1.5 rounded-lg border border-primary/20 bg-primary/[0.04] p-3 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-primary">说话风格 DNA</span>
                    <button
                      type="button"
                      className="inline-flex items-center gap-0.5 text-muted-foreground hover:text-destructive"
                      onClick={() => void updateSession({ styleDna: '' })}
                    >
                      <Trash2 className="size-3" />
                      清除
                    </button>
                  </div>
                  <p className="whitespace-pre-line leading-relaxed text-muted-foreground">
                    {session.styleDna}
                  </p>
                </div>
              )}

              <div className="space-y-1.5">
                <Label className="text-xs font-medium">模型专属高级参数</Label>
                <div className="rounded-lg border bg-muted/20 p-3">
                  <TtsAdvancedParams
                    voiceId={session?.voiceId ?? ''}
                    values={session?.ttsParams ?? {}}
                    onChange={(ttsParams) => void updateSession({ ttsParams })}
                    hideKeys={['instruction']}
                  />
                </div>
              </div>
            </div>
          ) : roleModal ? (
            <div className="space-y-4 py-1">
              <div className="space-y-1.5">
                <Label className="text-xs font-medium">角色名称</Label>
                <Input
                  autoFocus
                  className="h-9 text-sm"
                  placeholder="如：搭档 / 嘉宾 / 助播 / 女主播"
                  value={roleDraftName}
                  onChange={(e) => setRoleDraftName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && roleDraftName.trim()) void saveRoleModal()
                  }}
                />
                {roleModal.mode === 'create' && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {(['搭档', '嘉宾', '助播', '女主播', '男主播'] as const)
                      .filter((preset) => !speakers.includes(preset))
                      .map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => setRoleDraftName(preset)}
                          className="rounded-md border border-dashed bg-background px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:border-primary/45 hover:text-primary"
                        >
                          + {preset}
                        </button>
                      ))}
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs font-medium">专属声音</Label>
                <p className="text-[11.5px] text-muted-foreground">
                  写稿与多人直播时，凡是这个角色开口都会自动使用这里选的声音
                </p>
                <UnifiedVoicePicker
                  voiceId={roleDraftVoice}
                  onPick={setRoleDraftVoice}
                  emptyLabel="跟随主讲默认声音"
                  placeholder="为这个角色挑选一个声音"
                />
              </div>
            </div>
          ) : null}

          <DialogFooter className="flex items-center justify-between sm:justify-between">
            {roleModal?.mode === 'edit' && roleModal.name in (session?.speakerVoices ?? {}) ? (
              <Button
                variant="ghost"
                size="sm"
                className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                onClick={() => void removeRoleFromModal(roleModal.name)}
              >
                <Trash2 className="size-3.5" />
                移除角色
              </Button>
            ) : (
              <span />
            )}
            <div className="flex items-center gap-2">
              {roleModal?.mode === 'main' ? (
                <Button size="sm" onClick={() => setRoleModal(null)}>
                  完成
                </Button>
              ) : (
                <>
                  <Button variant="ghost" size="sm" onClick={() => setRoleModal(null)}>
                    取消
                  </Button>
                  <Button size="sm" disabled={!roleDraftName.trim()} onClick={() => void saveRoleModal()}>
                    {roleModal?.mode === 'create' ? '添加角色' : '保存配置'}
                  </Button>
                </>
              )}
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 2. 发音词典弹窗 */}
      <Dialog open={dictModalOpen} onOpenChange={setDictModalOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>多音字 / 专有名词发音词典</DialogTitle>
          </DialogHeader>
          <div className="space-y-2 py-1">
            <p className="text-xs text-muted-foreground">
              每行一条，用等号分隔（如 <code className="font-mono">BMW=宝马</code>、<code className="font-mono">3系=三系</code>）。仅影响语音合成念法，不修改台本展示原文。
            </p>
            <Textarea
              autoFocus
              rows={7}
              className="font-mono text-xs leading-relaxed"
              placeholder={'BMW=宝马\n3系=三系\n重装=重装'}
              value={dictText}
              onChange={(e) => setDictText(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button variant="ghost" size="sm" onClick={() => setDictModalOpen(false)}>
              取消
            </Button>
            <Button
              size="sm"
              onClick={async () => {
                await updateSession({ pronunciationDict: parsePronunciationDict(dictText) })
                setDictModalOpen(false)
                toast.success('发音词典已保存')
              }}
            >
              保存词典
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 3. 单段调音弹窗 */}
      <Dialog open={Boolean(tuneUnit)} onOpenChange={(o) => !o && setTuneUnit(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>单段声音与语气微调</DialogTitle>
          </DialogHeader>
          {tuneUnit && (
            <div className="space-y-3.5 py-1">
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">本段音色（留空 = 跟随主讲/角色）</Label>
                <SpeakerPicker value={segVoice} onChange={setSegVoice} placeholder="跟随本场默认" />
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">本段说话语气</Label>
                <Textarea
                  rows={2}
                  className="text-xs"
                  value={segDelivery}
                  placeholder="如：压低声音像说悄悄话，报价格前停一拍"
                  onChange={(e) => setSegDelivery(e.target.value)}
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">语速（0.85~1.3）</Label>
                  <Input
                    className="h-8 text-xs"
                    value={segRate}
                    placeholder="默认 1.0"
                    onChange={(e) => setSegRate(e.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">音调（0.9~1.1）</Label>
                  <Input
                    className="h-8 text-xs"
                    value={segPitch}
                    placeholder="默认 1.0"
                    onChange={(e) => setSegPitch(e.target.value)}
                  />
                </div>
              </div>

              <div className="rounded-lg border bg-muted/20 p-3">
                <TtsAdvancedParams
                  voiceId={segVoice.trim() || session?.voiceId || ''}
                  values={segExtraParams}
                  onChange={setSegExtraParams}
                  hideKeys={['instruction', 'rate', 'speech_rate', 'pitch']}
                />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="ghost" size="sm" onClick={() => setTuneUnit(null)}>
              取消
            </Button>
            <Button
              size="sm"
              disabled={segSynthBusy || !tuneUnit}
              onClick={async () => {
                if (!tuneUnit) return
                setSegSynthBusy(true)
                try {
                  const emotionVal =
                    typeof segExtraParams.emotion === 'string' && segExtraParams.emotion.trim()
                      ? segExtraParams.emotion.trim()
                      : undefined
                  const res = await window.api.draftUnit.synthesize(
                    tuneUnit.id,
                    segVoice.trim() || undefined,
                    {
                      delivery: segDelivery.trim(),
                      rate: segRate.trim() ? Number(segRate) : undefined,
                      pitch: segPitch.trim() ? Number(segPitch) : undefined,
                      emotion: emotionVal,
                      ttsParams: Object.keys(segExtraParams).length > 0 ? segExtraParams : undefined
                    }
                  )
                  if (!res.ok) toast.error('配音失败', { description: res.error })
                  else if (program) {
                    await loadDrafts(program.id)
                    setTuneUnit(null)
                    toast.success('本段已按新参数重新配音')
                  }
                } finally {
                  setSegSynthBusy(false)
                }
              }}
            >
              {segSynthBusy ? <Loader2 className="size-3.5 animate-spin" /> : <AudioWaveform className="size-3.5" />}
              保存并配音本段
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 4. 一键音频复刻弹窗 */}
      <AudioCloneDialog
        open={cloneOpen}
        onOpenChange={setCloneOpen}
        program={program}
        session={session}
        onApplied={(nextSession, openWrite) => {
          setSession(nextSession)
          if (openWrite) void startWriting(nextSession)
        }}
      />
    </div>
  )
}

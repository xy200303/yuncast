import { useEffect, useState } from 'react'
import {
  AlertTriangle,
  AudioWaveform,
  Check,
  ChevronDown,
  ChevronRight,
  HelpCircle,
  Mic,
  Play,
  Settings,
  Sparkles
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tabs, TabsContent } from '@/components/ui/tabs'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { UnifiedVoicePicker } from '@/components/UnifiedVoicePicker'
import { TtsAdvancedParams } from './TtsAdvancedParams'
import { voiceRouteSummary } from '../../lib/voice'
import { cn } from '@/lib/utils'
import { useAppStore } from '../../stores/useAppStore'
import {
  CONTENT_TYPE_LABELS,
  DEFAULT_SESSION_CONFIG,
  PROGRAM_LANGUAGE_LABELS,
  SESSION_PRESETS,
  type ContentType,
  type Program,
  type ProgramLanguage,
  type SessionConfig,
  type SessionConfigInput
} from '../../../../shared/types'

/**
 * 本场准备三步弹窗（写稿 / 配音 / 开播）：
 * - ① 写稿：只需要主题、语言、表达形式与可选风格，不强求音色，1 屏直达
 * - ② 配音：为主播/角色选音色，预设与高级配音时机收在这里
 * - ③ 开播：确认摘要与收尾方式后启动直播
 */

export type LaunchConfig = Omit<SessionConfigInput, 'programId'>

const LANGUAGES = Object.entries(PROGRAM_LANGUAGE_LABELS).map(([value, label]) => ({
  value: value as ProgramLanguage,
  label
}))

const CONTENT_TYPES = (Object.keys(CONTENT_TYPE_LABELS) as ContentType[]).map((value) => ({
  value,
  label: CONTENT_TYPE_LABELS[value]
}))

const SYNTH_MODE_LABELS: Record<LaunchConfig['synthMode'], string> = {
  pre: '开播前全部配好',
  async: '边播边配',
  realtime: '实时即兴'
}

const END_MODE_DESC: Record<LaunchConfig['endMode'], string> = {
  stop: '全部段子播完后自动收尾下播，适合定长节目或录播。',
  loop: '播完一轮后自动从头循环复用已配音频，适合长时间带货。',
  forever: '一轮播完后由导演接着续写新内容持续播（自动使用边播边配）。'
}

function HelpTip({ text }: { text: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="inline-flex size-4 items-center justify-center rounded-full text-muted-foreground/70 hover:text-foreground"
          tabIndex={-1}
        >
          <HelpCircle className="size-3.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-64 text-[11.5px] leading-relaxed">
        {text}
      </TooltipContent>
    </Tooltip>
  )
}

function Segmented<T extends string>({
  value,
  options,
  onChange
}: {
  value: T
  options: { value: T; label: string }[]
  onChange: (next: T) => void
}) {
  return (
    <div className="inline-flex w-full rounded-lg bg-muted/70 p-0.5">
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          onClick={() => onChange(option.value)}
          className={cn(
            'flex-1 rounded-[6px] px-3 py-1.5 text-[12.5px] whitespace-nowrap transition-colors',
            option.value === value
              ? 'bg-background font-medium text-foreground shadow-[0_1px_2px_rgba(0,0,0,.06)]'
              : 'text-muted-foreground hover:text-foreground'
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}

function Field({
  label,
  tip,
  children
}: {
  label: string
  tip?: string
  children: React.ReactNode
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5">
        <Label className="text-[12px] font-medium text-foreground/80">{label}</Label>
        {tip && <HelpTip text={tip} />}
      </div>
      {children}
    </div>
  )
}

function prefill(session: SessionConfig | null): LaunchConfig {
  if (session) {
    return {
      language: session.language,
      contentType: session.contentType,
      instruction: session.instruction,
      preset: session.preset,
      contentSource: session.synthMode === 'realtime' ? 'infinite' : 'script',
      synthMode: session.synthMode,
      endMode: session.endMode,
      audioPolicy: 'reuse',
      allowLiveEvents: session.allowLiveEvents,
      enabledTriggerIds: session.enabledTriggerIds,
      voiceId: session.voiceId ?? '',
      speakerVoices: session.speakerVoices ?? {},
      ttsParams: session.ttsParams ?? {},
      pronunciationDict: session.pronunciationDict ?? {},
      styleDna: session.styleDna ?? ''
    }
  }
  return {
    ...DEFAULT_SESSION_CONFIG
  }
}

export function LaunchConfigDialog({
  open,
  program,
  session,
  draftCount,
  readyCount,
  onCancel,
  onConfirm,
  onWrite,
  onSynthesize,
  defaultTab = 'write',
  brief = '',
  onBriefChange,
  launching = false
}: {
  open: boolean
  program: Program | null
  session: SessionConfig | null
  draftCount: number
  readyCount: number
  onCancel: () => void
  onConfirm: (config: LaunchConfig) => void
  onWrite?: (config: LaunchConfig) => void
  onSynthesize?: (config: LaunchConfig) => void
  defaultTab?: 'write' | 'synth' | 'play'
  brief?: string
  onBriefChange?: (value: string) => void
  launching?: boolean
}) {
  const [config, setConfig] = useState<LaunchConfig>(() =>
    program ? prefill(session) : { ...DEFAULT_SESSION_CONFIG }
  )
  const [tab, setTab] = useState<'write' | 'synth' | 'play'>(defaultTab)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [dictText, setDictText] = useState('')
  const [speakers, setSpeakers] = useState<string[]>([])
  const [voiceEditing, setVoiceEditing] = useState<{ key: string; label: string; value: string } | null>(null)
  const voices = useAppStore((state) => state.voices)
  const ttsProviders = useAppStore((state) => state.ttsProviders)
  const ttsConnections = useAppStore((state) => state.ttsConnections)
  const openSettings = useAppStore((state) => state.openSettings)
  const ttsReady = ttsConnections.some((c) => c.ready)

  useEffect(() => {
    if (!open) return
    setTab(defaultTab)
  }, [open, defaultTab])

  useEffect(() => {
    if (!open || !program) return
    const next = prefill(session)
    setConfig(next)
    setDictText(
      Object.entries(next.pronunciationDict ?? {})
        .map(([k, v]) => `${k}=${v}`)
        .join('\n')
    )
    setAdvancedOpen(false)
  }, [open, program, session])

  useEffect(() => {
    if (!open || !program) {
      setSpeakers([])
      return
    }
    let alive = true
    void window.api.draftUnit
      .list(program.id)
      .then((units) => {
        if (!alive) return
        const labels = new Set<string>()
        for (const unit of units) {
          const label = (unit.speaker ?? '').trim()
          if (label) labels.add(label)
        }
        setSpeakers([...labels])
      })
      .catch(() => alive && setSpeakers([]))
    return () => {
      alive = false
    }
  }, [open, program?.id, draftCount])

  const patch = (part: Partial<LaunchConfig>) => setConfig((prev) => ({ ...prev, ...part }))

  const applyPreset = (value: string) => {
    const preset = value as LaunchConfig['preset']
    if (!preset) return patch({ preset })
    const found = SESSION_PRESETS.find((item) => item.id === preset)
    if (!found) return
    patch({
      preset,
      contentSource: found.synthMode === 'realtime' ? 'infinite' : 'script',
      synthMode: found.synthMode,
      endMode: found.endMode
    })
  }

  const voiceReady =
    !!config.voiceId.trim() && speakers.every((label) => !!(config.speakerVoices?.[label] ?? '').trim())

  const defaultVoiceName = config.voiceId.trim()
    ? voiceRouteSummary(voices, ttsProviders, ttsConnections, config.voiceId).voiceName || '已选择'
    : '未选择'

  const steps: { id: 'write' | 'synth' | 'play'; label: string; done: boolean }[] = [
    { id: 'write', label: '写稿', done: draftCount > 0 },
    { id: 'synth', label: '配音', done: readyCount > 0 && voiceReady },
    { id: 'play', label: '开播', done: false }
  ]

  if (!program) return null

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onCancel()}>
      <DialogContent className="flex max-h-[86vh] w-[620px] max-w-[94vw] flex-col gap-0 overflow-hidden p-0 sm:max-w-[620px]">
        <DialogHeader className="shrink-0 px-6 pt-5 pb-3.5 pr-12">
          <DialogTitle className="text-[15px]">本场准备</DialogTitle>
          <p className="mt-0.5 text-[12px] text-muted-foreground">
            {program.name}
            <span className="mx-2 text-border">·</span>共 {draftCount} 段
            <span className="mx-2 text-border">·</span>已配音 {readyCount} 段
          </p>
        </DialogHeader>

        <Tabs value={tab} onValueChange={(value) => setTab(value as typeof tab)} className="flex min-h-0 flex-1 flex-col gap-0">
          <div className="shrink-0 border-y bg-muted/20 px-6">
            <div className="flex items-center justify-center gap-3 py-2.5">
              {steps.map((step, index) => {
                const active = tab === step.id
                return (
                  <div key={step.id} className="flex min-w-0 items-center gap-3">
                    <button
                      type="button"
                      onClick={() => setTab(step.id)}
                      className={cn(
                        'flex min-w-0 items-center gap-2 rounded-md px-2 py-1 transition-colors',
                        active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'
                      )}
                    >
                      <span
                        className={cn(
                          'flex size-5 shrink-0 items-center justify-center rounded-full border text-[11px] font-medium',
                          step.done
                            ? 'border-emerald-500/60 bg-emerald-500/10 text-emerald-600'
                            : active
                              ? 'border-primary bg-primary text-primary-foreground'
                              : 'border-border text-muted-foreground'
                        )}
                      >
                        {step.done ? <Check className="size-3" /> : index + 1}
                      </span>
                      <span className={cn('truncate text-[12.5px]', active && 'font-medium')}>{step.label}</span>
                    </button>
                    {index < steps.length - 1 && <span className="h-px w-14 shrink-0 bg-border" />}
                  </div>
                )
              })}
            </div>
          </div>

          {/* ① 写稿：极简 1 屏，无需选音色 */}
          <TabsContent value="write" className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
            <div className="flex flex-col gap-4">
              {config.synthMode === 'realtime' && (
                <div className="flex items-center justify-between gap-3 rounded-lg border border-amber-500/25 bg-amber-500/[0.06] px-3.5 py-2.5 text-[12px]">
                  <span className="text-foreground/85">当前为「实时即兴」模式，开播现场发挥无需备稿。</span>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 shrink-0 text-xs"
                    onClick={() => patch({ synthMode: 'async', contentSource: 'script', preset: '' })}
                  >
                    切回备稿模式
                  </Button>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3.5">
                <Field label="话术语言" tip="只决定导演用什么语言写稿；单条卡片可单独覆盖">
                  <Select
                    value={config.language}
                    onValueChange={(value) => patch({ language: value as ProgramLanguage })}
                  >
                    <SelectTrigger className="h-9 w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {LANGUAGES.map((item) => (
                        <SelectItem key={item.value} value={item.value}>
                          {item.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>

                <Field label="表达形式" tip="决定稿件结构：单人讲述、多人对谈、照稿朗读或分角色演绎">
                  <Select
                    value={config.contentType}
                    onValueChange={(value) => patch({ contentType: value as ContentType })}
                  >
                    <SelectTrigger className="h-9 w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {CONTENT_TYPES.map((item) => (
                        <SelectItem key={item.value} value={item.value}>
                          {item.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              </div>

              <Field
                label="写什么内容"
                tip="写清商品/话题、核心卖点、目标听众和大约时长；细节不够时导演会在对话里追问你"
              >
                <Textarea
                  value={brief}
                  rows={5}
                  placeholder="例如：介绍宝马 3 系，主打操控体验和本月置换补贴，面向 25~35 岁年轻职场人；自然聊天语气、别喊麦，大约准备 10 分钟内容"
                  onChange={(event) => onBriefChange?.(event.target.value)}
                />
              </Field>

              <Field
                label="整体说话风格（选填）"
                tip="≤100 字，会同时指导写稿口径与整体配音语气；单条卡片可单独覆盖"
              >
                <Input
                  value={config.instruction}
                  onChange={(event) => patch({ instruction: event.target.value.slice(0, 100) })}
                  placeholder="如：自然松弛、语速适中、像和朋友聊天"
                  className="h-9"
                />
              </Field>

              {config.styleDna?.trim() && (
                <div className="rounded-lg border border-primary/25 bg-primary/[0.04] px-3.5 py-2.5 text-[11.5px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-primary">已装载参考音频说话风格 DNA（写稿自动贴合口癖与节奏）</span>
                    <button
                      type="button"
                      className="text-muted-foreground hover:text-foreground"
                      onClick={() => patch({ styleDna: '' })}
                    >
                      清除
                    </button>
                  </div>
                  <p className="mt-1 whitespace-pre-line leading-relaxed text-muted-foreground">
                    {config.styleDna.trim()}
                  </p>
                </div>
              )}
            </div>
          </TabsContent>

          {/* ② 配音：选音色 + 预设与高级配音选项 */}
          <TabsContent value="synth" className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
            <div className="flex flex-col gap-4">
              {!ttsReady && (
                <div className="flex items-center justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/[0.06] px-3.5 py-2.5 text-[12px]">
                  <span className="text-foreground/85">尚未配置可用的语音合成服务，配音前请先接入 TTS。</span>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 shrink-0 gap-1 text-xs"
                    onClick={() => openSettings('tts')}
                  >
                    <Settings className="size-3.5" />
                    去配置
                  </Button>
                </div>
              )}

              <Field
                label="本场音色分配"
                tip="稿子里识别到的角色会自动列出，可分别指定音色；未标角色的段落使用默认音色"
              >
                <div className="overflow-hidden rounded-lg border">
                  <div className="flex items-center gap-3 px-3.5 py-2.5">
                    <span
                      className={cn(
                        'size-2 shrink-0 rounded-full',
                        config.voiceId.trim() ? 'bg-emerald-500' : 'bg-amber-500'
                      )}
                    />
                    <span className="w-20 shrink-0 text-[12.5px] text-muted-foreground">默认音色</span>
                    <span className="min-w-0 flex-1 truncate text-[13px] font-medium">
                      {defaultVoiceName}
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 gap-1 text-xs"
                      onClick={() => setVoiceEditing({ key: 'default', label: '默认音色', value: config.voiceId })}
                    >
                      <Mic className="size-3" />
                      {config.voiceId.trim() ? '更换' : '选择音色'}
                    </Button>
                  </div>
                  {speakers.map((label) => {
                    const picked = (config.speakerVoices?.[label] ?? '').trim()
                    return (
                      <div key={label} className="flex items-center gap-3 border-t px-3.5 py-2.5">
                        <span
                          className={cn(
                            'size-2 shrink-0 rounded-full',
                            picked ? 'bg-emerald-500' : 'bg-amber-500'
                          )}
                        />
                        <span className="w-20 shrink-0 truncate text-[12.5px] text-muted-foreground" title={label}>
                          {label}
                        </span>
                        <span className="min-w-0 flex-1 truncate text-[13px]">
                          {picked ? voiceRouteSummary(voices, ttsProviders, ttsConnections, picked).voiceName : '未选择'}
                        </span>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-7 gap-1 text-xs"
                          onClick={() => setVoiceEditing({ key: label, label, value: picked })}
                        >
                          <Mic className="size-3" />
                          {picked ? '更换' : '选择音色'}
                        </Button>
                      </div>
                    )
                  })}
                </div>
              </Field>

              <Field
                label="快捷场景预设"
                tip="一键套用「配音时机 + 播完收尾」组合，套完仍可在下方高级选项里微调"
              >
                <Select
                  value={config.preset || '__custom'}
                  onValueChange={(value) => applyPreset(value === '__custom' ? '' : value)}
                >
                  <SelectTrigger className="h-9 w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__custom">自定义组合</SelectItem>
                    {SESSION_PRESETS.map((item) => (
                      <SelectItem key={item.id} value={item.id}>
                        {item.label}
                        <span className="ml-2 text-[11px] text-muted-foreground">{item.example}</span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>

              <div className="rounded-lg border">
                <button
                  type="button"
                  onClick={() => setAdvancedOpen((v) => !v)}
                  className="flex w-full items-center justify-between px-3.5 py-2.5 text-[12px] font-medium text-muted-foreground hover:text-foreground"
                >
                  <span>
                    高级参数（{SYNTH_MODE_LABELS[config.synthMode]}
                    {Object.keys(config.ttsParams ?? {}).length > 0
                      ? ` · 已调 ${Object.keys(config.ttsParams ?? {}).length} 项`
                      : ''}
                    ）
                  </span>
                  {advancedOpen ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
                </button>
                {advancedOpen && (
                  <div className="space-y-4 border-t px-3.5 py-3.5">
                    <Field
                      label="合成调音参数"
                      tip="根据当前默认音色所属模型动态展示，只填需要调整的项，留空跟随模型默认"
                    >
                      <div className="rounded-lg bg-muted/25 p-3">
                        <TtsAdvancedParams
                          voiceId={config.voiceId}
                          values={config.ttsParams ?? {}}
                          onChange={(ttsParams) => patch({ ttsParams })}
                          hideKeys={['instruction']}
                        />
                      </div>
                    </Field>

                    <Field
                      label="整体说话风格（选填）"
                      tip="≤100 字，指导支持语气指令的模型（如百炼 / 火山 2.0），单段可单独覆盖"
                    >
                      <Input
                        value={config.instruction}
                        onChange={(event) => patch({ instruction: event.target.value.slice(0, 100) })}
                        placeholder="如：自然松弛、语速适中、像和朋友聊天"
                        className="h-8 text-xs"
                      />
                    </Field>

                    <Field
                      label="多音字 / 专有名词读音纠偏（选填）"
                      tip="仅影响语音合成念法，不改卡片文字。每行一条，用等号或冒号分隔，如：BMW=宝马、3系=三系"
                    >
                      <Textarea
                        rows={2}
                        className="font-mono text-xs"
                        placeholder={'BMW=宝马\n3系=三系'}
                        value={dictText}
                        onChange={(event) => {
                          const raw = event.target.value
                          setDictText(raw)
                          const dict: Record<string, string> = {}
                          for (const line of raw.split(/\r?\n/)) {
                            const idx = line.search(/[=：:]/)
                            if (idx <= 0) continue
                            const key = line.slice(0, idx).trim()
                            const val = line.slice(idx + 1).trim()
                            if (key && val) dict[key] = val
                          }
                          patch({ pronunciationDict: dict })
                        }}
                      />
                    </Field>

                    <Field
                      label="配音时机"
                      tip="开播前全部配好最稳；边播边配启动更快；实时即兴不依赖备稿、逐句现说现配"
                    >
                      <Segmented
                        value={config.synthMode}
                        options={[
                          { value: 'pre', label: '提前全部配好' },
                          { value: 'async', label: '边播边配' },
                          { value: 'realtime', label: '实时即兴' }
                        ]}
                        onChange={(synthMode) =>
                          patch({
                            synthMode,
                            preset: '',
                            contentSource: synthMode === 'realtime' ? 'infinite' : 'script'
                          })
                        }
                      />
                    </Field>

                    {config.synthMode !== 'realtime' && (
                      <Field label="已有音频处理">
                        <Segmented
                          value={config.audioPolicy}
                          options={[
                            { value: 'reuse', label: `复用已配（${readyCount} 段）` },
                            { value: 'rebuild', label: '清空全部重配' }
                          ]}
                          onChange={(audioPolicy) => patch({ audioPolicy })}
                        />
                        {config.audioPolicy === 'rebuild' && (
                          <p className="mt-2 flex items-start gap-1.5 rounded-md bg-amber-50 px-2.5 py-2 text-[11.5px] leading-relaxed text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
                            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                            将清空本场已有音频并按当前音色重新合成，期间不可开播。
                          </p>
                        )}
                      </Field>
                    )}
                  </div>
                )}
              </div>
            </div>
          </TabsContent>

          {/* ③ 开播：摘要确认 + 收尾方式 */}
          <TabsContent value="play" className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
            <div className="flex flex-col gap-4">
              <div className="grid grid-cols-2 gap-2.5 rounded-xl border bg-muted/25 p-3.5 text-[12px]">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">语言与形式</span>
                  <span className="truncate font-medium">
                    {PROGRAM_LANGUAGE_LABELS[config.language]} · {CONTENT_TYPE_LABELS[config.contentType]}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">主音色</span>
                  <button
                    type="button"
                    onClick={() => setTab('synth')}
                    className={cn(
                      'truncate font-medium hover:underline',
                      voiceReady ? 'text-foreground' : 'text-amber-600'
                    )}
                  >
                    {voiceReady ? defaultVoiceName : '未选择（点此去选）'}
                  </button>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">配音方式</span>
                  <span className="font-medium">{SYNTH_MODE_LABELS[config.synthMode]}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">稿件进度</span>
                  <span className="font-medium">
                    {config.synthMode === 'realtime' ? '现场即兴' : `已配音 ${readyCount} / ${draftCount} 段`}
                  </span>
                </div>
              </div>

              {config.synthMode === 'realtime' ? (
                <p className="rounded-lg bg-muted/50 px-3.5 py-2.5 text-[12px] leading-relaxed text-muted-foreground">
                  实时即兴模式由导演结合直播间动态逐句生成并配音，随时点击「结束本场」即可下播。
                </p>
              ) : (
                <Field label="播完一轮怎么收尾">
                  <Segmented
                    value={config.endMode}
                    options={[
                      { value: 'stop', label: '一遍播完' },
                      { value: 'loop', label: '循环返场' },
                      { value: 'forever', label: '持续续写' }
                    ]}
                    onChange={(endMode) =>
                      patch(
                        endMode === 'forever' && config.synthMode === 'pre'
                          ? { endMode, synthMode: 'async', preset: '' }
                          : { endMode, preset: '' }
                      )
                    }
                  />
                  <p className="text-[11.5px] leading-relaxed text-muted-foreground">{END_MODE_DESC[config.endMode]}</p>
                </Field>
              )}
            </div>
          </TabsContent>
        </Tabs>

        <div className="flex shrink-0 items-center justify-between gap-3 border-t bg-background px-6 py-3">
          <div className="min-w-0 text-[12px] text-amber-600">
            {tab !== 'write' && !voiceReady && '请先在第 ② 步选好音色'}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button variant="ghost" onClick={onCancel}>
              取消
            </Button>
            {tab === 'write' ? (
              <Button
                disabled={launching || !onWrite || config.synthMode === 'realtime'}
                onClick={() => onWrite?.(config)}
              >
                <Sparkles />
                {draftCount > 0 ? '重新写稿' : '开始写稿'}
              </Button>
            ) : tab === 'synth' ? (
              config.synthMode === 'pre' && (draftCount === 0 || readyCount < draftCount || config.audioPolicy === 'rebuild') ? (
                <Button
                  disabled={launching || !onSynthesize || !voiceReady}
                  onClick={() => onSynthesize?.(config)}
                >
                  <AudioWaveform />
                  {readyCount > 0 ? '重新批量配音' : '开始批量配音'}
                </Button>
              ) : (
                <Button disabled={launching || !voiceReady} onClick={() => setTab('play')}>
                  <Play />
                  下一步：确认开播
                </Button>
              )
            ) : (
              <Button
                disabled={launching || !voiceReady}
                onClick={() => onConfirm(config)}
              >
                <Play />
                确认开播
              </Button>
            )}
          </div>
        </div>

        {/* 音色选择弹窗 */}
        <Dialog open={voiceEditing !== null} onOpenChange={(next) => !next && setVoiceEditing(null)}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle className="text-[15px]">选择音色 · {voiceEditing?.label ?? ''}</DialogTitle>
            </DialogHeader>
            <UnifiedVoicePicker
              voiceId={voiceEditing?.value ?? ''}
              onPick={(voiceId) => setVoiceEditing((prev) => (prev ? { ...prev, value: voiceId } : prev))}
              emptyLabel={voiceEditing?.key === 'default' ? '暂不指定' : undefined}
              placeholder="选择音色"
            />
            <DialogFooter>
              <Button variant="ghost" onClick={() => setVoiceEditing(null)}>
                取消
              </Button>
              <Button
                disabled={voiceEditing?.key !== 'default' && !(voiceEditing?.value ?? '').trim()}
                onClick={() => {
                  if (!voiceEditing) return
                  if (voiceEditing.key === 'default') patch({ voiceId: voiceEditing.value })
                  else
                    patch({
                      speakerVoices: { ...(config.speakerVoices ?? {}), [voiceEditing.label]: voiceEditing.value }
                    })
                  setVoiceEditing(null)
                }}
              >
                确定
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </DialogContent>
    </Dialog>
  )
}

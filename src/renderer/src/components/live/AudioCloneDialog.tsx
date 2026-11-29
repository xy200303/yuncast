import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AudioLines,
  CheckCircle2,
  FileAudio,
  Loader2,
  Mic,
  Settings,
  Sparkles,
  Square,
  TriangleAlert,
  Upload,
  Volume2
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ProviderIcon } from '@/components/ProviderIcon'
import { cn } from '@/lib/utils'
import { useAppStore } from '../../stores/useAppStore'
import {
  DEFAULT_SESSION_CONFIG,
  TTS_PROVIDER_SHORT,
  type Program,
  type SessionConfig,
  type TtsModelSpec,
  type TtsProvider
} from '../../../../shared/types'

/**
 * 首页「音频一键复刻」弹窗：
 * 导入或现场录制一段 10~30 秒参考人声，一次完成两件事（可自由组合勾选）：
 * 1) 复刻音色（自动选支持克隆的接入/模型；百炼自动后台换公网直链；克隆完直接设为本场默认音色）
 * 2) 提取说话风格与语速（用百炼音频理解提取语气/节奏指令，自动填入本场「整体说话风格」供写稿和配音复用）
 */
export function AudioCloneDialog({
  open,
  onOpenChange,
  program,
  session,
  onApplied
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  program: Program | null
  session: SessionConfig | null
  onApplied: (nextSession: SessionConfig, openWriteAfter?: boolean) => void
}) {
  const ttsConnections = useAppStore((s) => s.ttsConnections)
  const ttsProviders = useAppStore((s) => s.ttsProviders)
  const llmConnections = useAppStore((s) => s.connections)
  const fetchRemoteVoices = useAppStore((s) => s.fetchRemoteVoices)
  const setVoices = useAppStore((s) => s.setVoices)
  const openSettings = useAppStore((s) => s.openSettings)

  // 可用于声音克隆的就绪接入（过滤出有支持 cloneTarget 模型的接入）
  const cloneCandidates = useMemo(() => {
    const out: {
      connectionId: string
      connectionName: string
      providerId: TtsProvider
      models: TtsModelSpec[]
    }[] = []
    for (const conn of ttsConnections) {
      if (!conn.ready) continue
      const def = ttsProviders.find((p) => p.id === conn.providerId)
      if (!def) continue
      const models = conn.models
        .map((m) => def.models.find((spec) => spec.id === m.id))
        .filter((spec): spec is TtsModelSpec => Boolean(spec?.cloneTarget))
      if (models.length > 0) {
        out.push({
          connectionId: conn.id,
          connectionName: conn.name,
          providerId: conn.providerId,
          models
        })
      }
    }
    return out
  }, [ttsConnections, ttsProviders])

  const hasBailianOrQwenKey = useMemo(
    () =>
      ttsConnections.some((c) => c.providerId === 'bailian' && c.hasSecret) ||
      llmConnections.some((c) => c.providerId === 'qwen' && c.ready),
    [ttsConnections, llmConnections]
  )
  const hasGoogleKey = useMemo(
    () => llmConnections.some((c) => c.providerId === 'google' && c.ready),
    [llmConnections]
  )
  const hasBailianKey = hasBailianOrQwenKey || hasGoogleKey

  const [samplePath, setSamplePath] = useState('')
  const [doCloneVoice, setDoCloneVoice] = useState(true)
  const [doExtractStyle, setDoExtractStyle] = useState(true)
  const [autoWriteAfter, setAutoWriteAfter] = useState(false)
  const [connectionId, setConnectionId] = useState('')
  const [modelId, setModelId] = useState('')
  const [voiceName, setVoiceName] = useState('')
  const [authorized, setAuthorized] = useState(false)
  const [recording, setRecording] = useState(false)
  const [seconds, setSeconds] = useState(0)
  const [busyStep, setBusyStep] = useState('')
  const [previewPlaying, setPreviewPlaying] = useState(false)
  const [sampleQc, setSampleQc] = useState<{
    grade: 'good' | 'warn' | 'bad'
    summary: string
    warnings: string[]
  } | null>(null)
  const [inspecting, setInspecting] = useState(false)

  const recorderRef = useRef<MediaRecorder | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)

  useEffect(() => {
    if (!open) return
    setBusyStep('')
    setDoCloneVoice(cloneCandidates.length > 0)
    setDoExtractStyle(hasBailianKey)
    if (!cloneCandidates.some((c) => c.connectionId === connectionId)) {
      const first = cloneCandidates[0]
      setConnectionId(first?.connectionId ?? '')
      setModelId(first?.models[0]?.id ?? '')
    }
  }, [open, cloneCandidates, hasBailianKey])

  const activeCandidate =
    cloneCandidates.find((c) => c.connectionId === connectionId) ?? cloneCandidates[0] ?? null

  useEffect(() => {
    if (!activeCandidate) return
    if (!activeCandidate.models.some((m) => m.id === modelId)) {
      setModelId(activeCandidate.models[0]?.id ?? '')
    }
  }, [activeCandidate, modelId])

  const stopRecording = () => {
    if (timerRef.current) {
      clearInterval(timerRef.current)
      timerRef.current = null
    }
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop()
    }
    recorderRef.current = null
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
    setRecording(false)
  }

  useEffect(() => {
    if (!open) stopRecording()
    return () => stopRecording()
  }, [open])

  // 选中或录完参考样本后，本地零成本跑一次质量体检（~30ms）
  useEffect(() => {
    if (!open || !samplePath) {
      setSampleQc(null)
      return
    }
    let cancelled = false
    setInspecting(true)
    void window.api.voice
      .inspectSample(samplePath)
      .then((res) => {
        if (!cancelled) setSampleQc({ grade: res.grade, summary: res.summary, warnings: res.warnings })
      })
      .catch(() => {
        if (!cancelled) setSampleQc(null)
      })
      .finally(() => {
        if (!cancelled) setInspecting(false)
      })
    return () => {
      cancelled = true
    }
  }, [open, samplePath])

  const pickAudio = async () => {
    const picked = await window.api.dialog.pickFile('参考音频或视频', ['mp3', 'wav', 'm4a', 'mp4', 'flac', 'ogg', 'webm', 'mov'])
    if (!picked) return
    setSamplePath(picked)
    if (!voiceName.trim()) {
      const base = picked.split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '') ?? ''
      if (base) setVoiceName(base.slice(0, 20))
    }
  }

  const startRecording = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      streamRef.current = stream
      chunksRef.current = []
      const recorder = new MediaRecorder(stream)
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data)
      }
      recorder.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || 'audio/webm' })
        void blob.arrayBuffer().then(async (buf) => {
          const saved = await window.api.voice.uploadSample(new Uint8Array(buf), 'webm')
          if (saved.ok) {
            setSamplePath(saved.path)
            if (!voiceName.trim()) setVoiceName('我的复刻音色')
            toast.success('录音已保存，可以开始复刻')
          } else {
            toast.error('保存录音失败', { description: saved.error })
          }
        })
      }
      recorder.start()
      recorderRef.current = recorder
      setRecording(true)
      setSeconds(0)
      timerRef.current = setInterval(() => setSeconds((n) => n + 1), 1000)
    } catch (error) {
      toast.error('无法访问麦克风', { description: error instanceof Error ? error.message : String(error) })
    }
  }

  const playSample = async () => {
    if (!samplePath) return
    if (previewPlaying) {
      await window.api.audio.stopAux()
      setPreviewPlaying(false)
      return
    }
    setPreviewPlaying(true)
    const res = await window.api.audio.playFile(samplePath)
    if (!res.ok) {
      setPreviewPlaying(false)
      toast.error('无法试听该音频', { description: res.error })
    }
  }

  const sampleName = samplePath ? samplePath.split(/[\\/]/).pop() ?? samplePath : ''
  const canRun =
    Boolean(samplePath) &&
    (doCloneVoice || doExtractStyle) &&
    (!doCloneVoice || (Boolean(activeCandidate) && Boolean(modelId) && Boolean(voiceName.trim()) && authorized)) &&
    (!doExtractStyle || hasBailianKey) &&
    !busyStep

  const execute = async (openWriteAfter: boolean) => {
    if (!canRun) return
    try {
      let tempUrl = ''
      let nextVoiceId = session?.voiceId ?? ''
      let nextInstruction = session?.instruction ?? ''
      let nextStyleDna = session?.styleDna ?? ''
      const nextTtsParams: Record<string, string | number> = { ...(session?.ttsParams ?? {}) }
      let clonedVoiceName = ''
      let extractedStyle = ''
      let extractedCatchphrases = ''

      // 1. 如需要公网直链（百炼复刻或百炼风格解析），只上传一次，两端共享；MiniMax/Fish/ElevenLabs/火山 + Gemini 全走本地文件直传
      const needsPublicUrl =
        (doCloneVoice && activeCandidate?.providerId === 'bailian') ||
        (doExtractStyle && hasBailianOrQwenKey)
      if (needsPublicUrl) {
        setBusyStep('正在上传参考音频以供云端解析…')
        const up = await window.api.voice.uploadTemp(samplePath)
        if (!up.ok || !up.url) {
          toast.error('音频上传失败', { description: up.error || '请检查网络连接后重试' })
          return
        }
        tempUrl = up.url
      }

      // 2. 提取完整说话风格 DNA（语气基调 + 口癖连接词 + 客观语速停顿节奏）
      if (doExtractStyle) {
        setBusyStep('正在听音并提取说话语气、口癖与语速 DNA…')
        const analyzed = await window.api.voice.analyzeStyle({ samplePath, sampleUrl: tempUrl || undefined })
        if (!analyzed.ok) {
          toast.warning('风格提取未成功', { description: analyzed.error || '将继续执行其余步骤' })
        } else {
          extractedStyle = analyzed.style.trim()
          extractedCatchphrases = (analyzed.catchphrases ?? '').trim()
          if (extractedStyle) nextInstruction = extractedStyle
          const resolvedDna = analyzed.styleDna?.trim() || (extractedStyle ? `说话基调：${extractedStyle}` : '')
          if (resolvedDna) nextStyleDna = resolvedDna
          if (analyzed.rate !== undefined) nextTtsParams.rate = Math.round(analyzed.rate * 100) / 100
          if (analyzed.pitch !== undefined) nextTtsParams.pitch = Math.round(analyzed.pitch * 100) / 100
        }
      }

      // 3. 声音克隆（如果勾选）
      if (doCloneVoice && activeCandidate) {
        setBusyStep('正在提交声音复刻…')
        const cloned = await window.api.voice.clone({
          name: voiceName.trim(),
          connectionId: activeCandidate.connectionId,
          model: modelId,
          samplePath: activeCandidate.providerId === 'bailian' ? undefined : samplePath,
          sampleUrl: activeCandidate.providerId === 'bailian' ? tempUrl : undefined,
          instruction: extractedStyle || undefined,
          authorized: true
        })
        if (!cloned.ok) {
          toast.error('声音复刻失败', { description: cloned.error })
          return
        }
        const latestVoices = await window.api.voice.list()
        setVoices(latestVoices)
        if (
          activeCandidate.providerId === 'minimax' ||
          activeCandidate.providerId === 'fish' ||
          activeCandidate.providerId === 'elevenlabs'
        ) {
          void fetchRemoteVoices(activeCandidate.connectionId)
        }
        const target =
          cloned.voice ?? latestVoices.find((v) => v.name === voiceName.trim() && v.model === modelId)
        if (target) {
          clonedVoiceName = target.name
          // 若已完成训练（如百炼同步返回 voiceType），立即设为本场默认音色
          if (target.voiceType) nextVoiceId = target.voiceType
        }
      }

      // 4. 应用到当前场次配置
      if (program) {
        setBusyStep('正在应用到当前本场配置…')
        const latest = await window.api.sessionConfig.latest(program.id)
        const base = latest ?? { ...DEFAULT_SESSION_CONFIG }
        const saved = await window.api.sessionConfig.save({
          language: base.language,
          contentType: base.contentType,
          instruction: nextInstruction,
          preset: base.preset,
          contentSource: base.contentSource,
          synthMode: base.synthMode,
          endMode: base.endMode,
          audioPolicy: base.audioPolicy,
          allowLiveEvents: base.allowLiveEvents,
          enabledTriggerIds: base.enabledTriggerIds,
          voiceId: nextVoiceId || base.voiceId,
          speakerVoices: base.speakerVoices ?? {},
          ttsParams: nextTtsParams,
          pronunciationDict: base.pronunciationDict ?? {},
          styleDna: nextStyleDna || base.styleDna || '',
          programId: program.id
        })
        if (saved.ok) {
          onApplied(saved.config, openWriteAfter)
        } else {
          toast.warning('复刻已完成，但本场配置保存失败', { description: saved.error })
        }
      }

      const summaryParts: string[] = []
      if (clonedVoiceName) {
        summaryParts.push(
          nextVoiceId ? `已复刻「${clonedVoiceName}」并设为本场音色` : `已提交「${clonedVoiceName}」训练（完成后可在音色库选用）`
        )
      }
      if (extractedStyle) {
        summaryParts.push(
          `已提取说话风格 DNA${extractedCatchphrases ? `（口癖：${extractedCatchphrases.slice(0, 24)}）` : ''}`
        )
      }
      toast.success('音频复刻完成', { description: summaryParts.join('；') || '已应用到本场' })
      onOpenChange(false)
    } finally {
      setBusyStep('')
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !busyStep && onOpenChange(next)}>
      <DialogContent className="flex max-h-[88vh] w-[560px] max-w-[94vw] flex-col gap-0 overflow-hidden p-0 sm:max-w-[560px]">
        <DialogHeader className="shrink-0 border-b px-6 pt-5 pb-3.5 pr-12">
          <DialogTitle className="flex items-center gap-2 text-[15px]">
            <AudioLines className="size-4 text-primary" />
            导入音频一键复刻
          </DialogTitle>
          <p className="mt-0.5 text-[12px] text-muted-foreground">
            导入或录制一段 10~30 秒清晰人声，一次完成声音克隆与说话风格提取
          </p>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5">
          {/* 步骤 1：选择或录制样本 */}
          <div className="rounded-xl border border-dashed bg-muted/20 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2.5">
                <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  <FileAudio className="size-4.5" />
                </div>
                <div className="min-w-0">
                  <p className="truncate text-[13px] font-medium">
                    {samplePath ? sampleName : '尚未选择参考音频'}
                  </p>
                  <p className="text-[11.5px] text-muted-foreground">
                    {recording
                      ? `正在录音… ${seconds} 秒（建议 10~20 秒清晰人声）`
                      : samplePath && /\.(mp4|mov|mkv)$/i.test(samplePath)
                        ? '已选视频文件：将自动提取人声并统一转为 MP3（24kHz 单声道）用于复刻'
                        : '支持 MP3 / WAV / M4A / MP4（视频自动转 MP3），无背景音乐效果最佳'}
                  </p>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {samplePath && !recording && (
                  <Button size="sm" variant="ghost" className="h-8 gap-1 px-2.5 text-xs" onClick={() => void playSample()}>
                    <Volume2 className="size-3.5" />
                    {previewPlaying ? '停止' : '试听'}
                  </Button>
                )}
                <Button size="sm" variant="outline" className="h-8 gap-1.5 text-xs" disabled={recording || Boolean(busyStep)} onClick={() => void pickAudio()}>
                  <Upload className="size-3.5" />
                  {samplePath ? '重选文件' : '选择音频 / MP4'}
                </Button>
                <Button
                  size="sm"
                  variant={recording ? 'destructive' : 'outline'}
                  className="h-8 gap-1.5 text-xs"
                  disabled={Boolean(busyStep)}
                  onClick={() => (recording ? stopRecording() : void startRecording())}
                >
                  {recording ? <Square className="size-3" /> : <Mic className="size-3.5" />}
                  {recording ? `停止 ${seconds}s` : '现场录音'}
                </Button>
              </div>
            </div>
            {/* 样本本地质量体检徽章 */}
            {samplePath && !recording && (inspecting || sampleQc) && (
              <div
                className={cn(
                  'mt-3 rounded-lg border px-3 py-2 text-[11.5px] leading-relaxed',
                  inspecting
                    ? 'border-border/70 bg-background/70 text-muted-foreground'
                    : sampleQc?.grade === 'good'
                      ? 'border-emerald-500/30 bg-emerald-500/[0.06] text-emerald-800 dark:text-emerald-300'
                      : sampleQc?.grade === 'bad'
                        ? 'border-destructive/35 bg-destructive/[0.06] text-destructive'
                        : 'border-amber-500/35 bg-amber-500/[0.07] text-amber-800 dark:text-amber-200'
                )}
              >
                {inspecting ? (
                  <span className="inline-flex items-center gap-1.5">
                    <Loader2 className="size-3 animate-spin" />
                    正在体检样本音质与黄金人声窗…
                  </span>
                ) : sampleQc ? (
                  <div className="space-y-1">
                    <div className="flex items-center gap-1.5 font-medium">
                      {sampleQc.grade === 'good' ? (
                        <CheckCircle2 className="size-3.5 shrink-0" />
                      ) : (
                        <TriangleAlert className="size-3.5 shrink-0" />
                      )}
                      <span>{sampleQc.summary}</span>
                    </div>
                    {sampleQc.warnings.length > 0 && (
                      <ul className="list-disc space-y-0.5 pl-5 text-[11px] opacity-90">
                        {sampleQc.warnings.map((w, i) => (
                          <li key={i}>{w}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                ) : null}
              </div>
            )}
          </div>

          {/* 步骤 2：复刻目标组合 */}
          <div className="space-y-3">
            {/* 目标 A：声音复刻 */}
            <div className={cn('rounded-xl border transition-colors', doCloneVoice ? 'border-primary/40 bg-background' : 'bg-muted/15')}>
              <label className="flex cursor-pointer items-start gap-3 px-4 py-3">
                <Checkbox
                  className="mt-0.5"
                  checked={doCloneVoice}
                  disabled={cloneCandidates.length === 0}
                  onCheckedChange={(v) => setDoCloneVoice(v === true)}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-medium">复刻声音（克隆专属音色）</span>
                    {cloneCandidates.length === 0 && (
                      <Button
                        type="button"
                        size="sm"
                        variant="link"
                        className="h-auto p-0 text-[11.5px]"
                        onClick={() => {
                          onOpenChange(false)
                          openSettings('tts')
                        }}
                      >
                        <Settings className="mr-1 size-3" />
                        去配语音服务
                      </Button>
                    )}
                  </div>
                  <p className="mt-0.5 text-[11.5px] text-muted-foreground">
                    {cloneCandidates.length > 0
                      ? '支持百炼 / MiniMax / Fish Audio / ElevenLabs / 火山，克隆完成后自动设为本场默认音色'
                      : '需在设置 → 语音合成添加任意语音服务（百炼 / MiniMax / Fish / ElevenLabs / 火山）'}
                  </p>
                </div>
              </label>

              {doCloneVoice && activeCandidate && (
                <div className="space-y-3 border-t px-4 py-3">
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <Label className="text-[11.5px] text-muted-foreground">音色名称</Label>
                      <Input
                        className="h-8 text-xs"
                        value={voiceName}
                        onChange={(e) => setVoiceName(e.target.value)}
                        placeholder="如：店主本人 / 对标主播"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-[11.5px] text-muted-foreground">克隆服务与模型</Label>
                      <Select
                        value={`${activeCandidate.connectionId}::${modelId}`}
                        onValueChange={(val) => {
                          const [cid, mid] = val.split('::')
                          setConnectionId(cid)
                          setModelId(mid)
                        }}
                      >
                        <SelectTrigger className="h-8 w-full text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent position="popper" sideOffset={4}>
                          {cloneCandidates.flatMap((cand) =>
                            cand.models.map((m) => (
                              <SelectItem key={`${cand.connectionId}::${m.id}`} value={`${cand.connectionId}::${m.id}`}>
                                <span className="flex items-center gap-1.5">
                                  <ProviderIcon providerId={cand.providerId} size="sm" />
                                  <span>
                                    {TTS_PROVIDER_SHORT[cand.providerId]} · {m.label}
                                  </span>
                                </span>
                              </SelectItem>
                            ))
                          )}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                  <label className="flex cursor-pointer items-center gap-2 text-[12px] text-foreground/85">
                    <Checkbox checked={authorized} onCheckedChange={(v) => setAuthorized(v === true)} />
                    <span>我确认已获得录音人本人的明确声音授权</span>
                  </label>
                </div>
              )}
            </div>

            {/* 目标 B：风格提取 */}
            <div className={cn('rounded-xl border transition-colors', doExtractStyle ? 'border-primary/40 bg-background' : 'bg-muted/15')}>
              <label className="flex cursor-pointer items-start gap-3 px-4 py-3">
                <Checkbox
                  className="mt-0.5"
                  checked={doExtractStyle}
                  disabled={!hasBailianKey}
                  onCheckedChange={(v) => setDoExtractStyle(v === true)}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[13px] font-medium">复刻说话风格（提取语气、节奏与语速）</span>
                    {!hasBailianKey && (
                      <Button
                        type="button"
                        size="sm"
                        variant="link"
                        className="h-auto p-0 text-[11.5px]"
                        onClick={() => {
                          onOpenChange(false)
                          openSettings('tts')
                        }}
                      >
                        <Settings className="mr-1 size-3" />
                        配百炼可用
                      </Button>
                    )}
                  </div>
                  <p className="mt-0.5 text-[11.5px] text-muted-foreground">
                    自动听出这段人声的语气和节奏特征并写入本场风格，导演写稿和配音都会贴合这段音频的口吻
                  </p>
                </div>
              </label>
            </div>
          </div>

          {busyStep && (
            <div className="flex items-center gap-2 rounded-lg bg-primary/8 px-3.5 py-2.5 text-[12px] text-primary">
              <Loader2 className="size-4 shrink-0 animate-spin" />
              <span>{busyStep}</span>
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center justify-between gap-3 border-t bg-background px-6 py-3">
          <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground hover:text-foreground">
            <Checkbox
              checked={autoWriteAfter}
              disabled={Boolean(busyStep)}
              onCheckedChange={(v) => setAutoWriteAfter(v === true)}
            />
            <span>完成后自动生成首稿</span>
          </label>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" disabled={Boolean(busyStep)} onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button size="sm" disabled={!canRun} onClick={() => void execute(autoWriteAfter)}>
              <Sparkles className="size-3.5" />
              复刻并应用
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

import { useReducer, useState } from 'react'
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  ExternalLink,
  Eye,
  EyeOff,
  Loader2,
  Plus,
  Trash2,
  Volume2
} from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { UnifiedVoicePicker } from '@/components/UnifiedVoicePicker'
import { ProviderIcon } from '@/components/ProviderIcon'
import { useAppStore, type ProviderFieldSpec, type TtsProviderManifest } from '../../stores/useAppStore'
import { ttsModelBadges } from '../../lib/modelBadges'
import { cn } from '@/lib/utils'
import { type TtsConnectionSafe, type TtsProvider } from '../../../../shared/types'

function HelpTip({ text }: { text: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="inline-flex size-4 items-center justify-center rounded-full text-muted-foreground/70 hover:text-foreground"
          tabIndex={-1}
          aria-label="说明"
        >
          <CircleHelp className="size-3.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-xs text-xs leading-5">
        {text}
      </TooltipContent>
    </Tooltip>
  )
}

/**
 * 语音合成与理解：
 * 语音服务商各有独立鉴权与模型能力（火山 V3 / 百炼 DashScope+Workspace），
 * 采用清晰卡片列表 + 逐模型行内试听测试，消除多余小字与重复测试按钮。
 */
export function TtsSection() {
  const providers = useAppStore((s) => s.ttsProviders)
  const connections = useAppStore((s) => s.ttsConnections)
  const setConnections = useAppStore((s) => s.setTtsConnections)
  const voices = useAppStore((s) => s.voices)
  const [editing, setEditing] = useState<{ providerId: TtsProvider; connection?: TtsConnectionSafe } | null>(null)
  const [deleting, setDeleting] = useState<TtsConnectionSafe | null>(null)
  const [testing, setTesting] = useState<TtsConnectionSafe | null>(null)

  const removeConnection = () => {
    const target = deleting
    setDeleting(null)
    if (!target) return
    void window.api.tts.removeConnection(target.id).then((result) => {
      setConnections(result.connections)
      toast.success(`已删除「${target.name}」`)
    })
  }

  const boundVoices = deleting ? voices.filter((voice) => voice.connectionId === deleting.id).length : 0

  if (editing) {
    return (
      <>
        <TtsConnectionEditor
          key={editing.connection?.id ?? 'new-tts-connection'}
          initialProviderId={editing.providerId}
          connection={editing.connection}
          onClose={() => setEditing(null)}
          onCustomTest={(connection) => setTesting(connection)}
          onDelete={(connection) => {
            setEditing(null)
            setDeleting(connection)
          }}
        />
        {testing && <TtsTestDialog connection={testing} onClose={() => setTesting(null)} />}
      </>
    )
  }

  return (
    <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto p-6">
      <div className="mx-auto flex max-w-3xl flex-col gap-5">
      <div className="rounded-xl border bg-card px-5 py-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-1.5">
            <h2 className="text-sm font-semibold">语音合成接入</h2>
            <HelpTip text="一条接入对应一个语音服务商账号（凭据 + 启用模型 + 实时流式开关）。点击进入可逐个模型试听验证。" />
          </div>
          <Button
            size="sm"
            disabled={providers.length === 0}
            onClick={() => setEditing({ providerId: providers[0].id })}
          >
            <Plus className="size-4" />
            添加接入
          </Button>
        </div>

        <div className="mt-3.5 flex flex-col gap-2">
          {connections.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed py-10 text-center">
              <p className="text-sm text-muted-foreground">还没有配置语音合成接入</p>
              <Button
                variant="outline"
                size="sm"
                disabled={providers.length === 0}
                onClick={() => setEditing({ providerId: providers[0].id })}
              >
                <Plus className="size-4" />
                添加语音服务商
              </Button>
            </div>
          ) : (
            connections.map((connection) => {
              const provider = providers.find((item) => item.id === connection.providerId)
              const unusable = connection.models.length - connection.usableModels.length
              return (
                <div
                  key={connection.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => setEditing({ providerId: connection.providerId, connection })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      setEditing({ providerId: connection.providerId, connection })
                    }
                  }}
                  className="flex cursor-pointer items-center gap-3 rounded-xl border px-4 py-3 transition-colors hover:bg-muted/50"
                >
                  <ProviderIcon providerId={connection.providerId} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium">{connection.name}</span>
                      {provider && (
                        <Badge variant="secondary" className="shrink-0 text-[11px] font-normal">
                          {provider.label}
                        </Badge>
                      )}
                      {connection.ready ? (
                        <Badge variant="outline" className="shrink-0 border-emerald-500/40 text-[11px] text-emerald-600">
                          {connection.usableModels.length} 个可用
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="shrink-0 border-amber-500/40 text-[11px] text-amber-600">
                          未配齐
                        </Badge>
                      )}
                      {unusable > 0 && connection.ready && (
                        <Badge variant="outline" className="shrink-0 border-amber-500/40 text-[11px] text-amber-600">
                          {unusable} 个缺配置
                        </Badge>
                      )}
                    </div>
                    <div className="mt-0.5 text-xs text-muted-foreground">
                      已启用 {connection.models.length} 个模型
                      {connection.realtime ? ' · 已开实时流式' : ''}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 gap-1 px-2 text-xs"
                      disabled={connection.usableModels.length === 0}
                      onClick={(e) => {
                        e.stopPropagation()
                        setTesting(connection)
                      }}
                      title="选音色合成一句试听"
                    >
                      <Volume2 className="size-3.5" />
                      试听
                    </Button>
                    <ChevronRight className="size-4 text-muted-foreground" />
                  </div>
                </div>
              )
            })
          )}
        </div>
      </div>

      {/* 音频风格理解（原独立 Tab 收口为次级折叠卡片） */}
      <AudioStyleCard />

      {testing && <TtsTestDialog connection={testing} onClose={() => setTesting(null)} />}

      <Dialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>删除语音接入</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            确认删除「{deleting?.name}」？
            {boundVoices > 0
              ? `该接入下有 ${boundVoices} 个克隆音色，删除后将无法合成（记录仍保留）。`
              : ''}
          </p>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDeleting(null)}>
              取消
            </Button>
            <Button variant="destructive" onClick={removeConnection}>
              删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      </div>
    </div>
  )
}

/** 音频风格理解：听人声样本解析风格指令（复用百炼 API Key） */
function AudioStyleCard() {
  const config = useAppStore((s) => s.config)
  const ttsConnections = useAppStore((s) => s.ttsConnections)
  const saveConfig = useAppStore((s) => s.saveConfig)
  const bailian = ttsConnections.filter((c) => c.providerId === 'bailian')
  const [open, setOpen] = useState(false)
  const [connectionId, setConnectionId] = useState(config.audioStyle.connectionId)
  const [model, setModel] = useState(config.audioStyle.model)
  const [busy, setBusy] = useState(false)

  const save = async () => {
    if (busy) return
    setBusy(true)
    try {
      await saveConfig({ audioStyle: { connectionId, model: model.trim() || 'qwen3.8-omni-flash' } })
      toast.success('音频理解配置已保存')
    } catch (error) {
      toast.error('保存失败', { description: error instanceof Error ? error.message : String(error) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="rounded-xl border bg-card px-5 py-3.5">
      <button
        type="button"
        className="flex w-full items-center justify-between text-left"
        onClick={() => setOpen((v) => !v)}
      >
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium">音频风格理解（可选）</span>
          <HelpTip text="听一段人声样本自动解析音色、语速与语气描述，复用阿里云百炼接入的 API Key。" />
          <Badge variant="secondary" className="text-[11px] font-normal">
            {bailian.length > 0 ? config.audioStyle.model || 'qwen3.8-omni-flash' : '需百炼接入'}
          </Badge>
        </div>
        {open ? (
          <ChevronDown className="size-4 text-muted-foreground" />
        ) : (
          <ChevronRight className="size-4 text-muted-foreground" />
        )}
      </button>

      {open && (
        <div className="mt-3.5 flex flex-col gap-3 border-t pt-3.5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <Label className="mb-1.5 text-xs text-muted-foreground">复用百炼接入</Label>
              <Select
                value={connectionId || '__auto'}
                onValueChange={(value) => setConnectionId(value === '__auto' ? '' : value)}
              >
                <SelectTrigger className="h-9 w-full text-sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" sideOffset={6}>
                  <SelectItem value="__auto">自动（首个有密钥的百炼接入）</SelectItem>
                  {bailian.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.name}
                      {item.hasSecret ? '' : '（缺密钥）'}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label className="mb-1.5 text-xs text-muted-foreground">理解模型</Label>
              <Input
                className="h-9 text-sm"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="qwen3.8-omni-flash"
              />
            </div>
          </div>
          <div className="flex justify-end">
            <Button size="sm" disabled={busy} onClick={() => void save()}>
              {busy ? '保存中…' : '保存'}
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}

function CredentialField({
  field,
  value,
  secretSaved,
  onChange
}: {
  field: ProviderFieldSpec
  value: string | number | boolean
  secretSaved: boolean
  onChange: (value: string | number | boolean) => void
}) {
  const [show, setShow] = useState(false)

  if (field.type === 'switch') {
    return <Switch checked={Boolean(value)} onCheckedChange={onChange} aria-label={field.label} />
  }
  if (field.type === 'select') {
    return (
      <Select value={String(value ?? '')} onValueChange={onChange}>
        <SelectTrigger className="h-9 w-full text-sm">
          <SelectValue placeholder={field.placeholder} />
        </SelectTrigger>
        <SelectContent position="popper" sideOffset={6}>
          {(field.options ?? []).map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    )
  }
  if (field.type === 'number') {
    return (
      <Input
        className="h-9 text-sm"
        type="number"
        value={String(value ?? '')}
        placeholder={field.placeholder}
        onChange={(e) => onChange(e.target.value === '' ? '' : Number(e.target.value))}
      />
    )
  }
  if (field.type === 'password') {
    return (
      <div className="relative">
        <Input
          className="h-9 pr-9 text-sm"
          type={show ? 'text' : 'password'}
          value={String(value ?? '')}
          placeholder={secretSaved ? '已保存，留空保持不变' : field.placeholder}
          onChange={(e) => onChange(e.target.value)}
        />
        <button
          type="button"
          className="absolute top-1/2 right-2.5 -translate-y-1/2 text-muted-foreground hover:text-foreground"
          aria-label={show ? '隐藏密钥' : '显示密钥'}
          onClick={() => setShow((prev) => !prev)}
        >
          {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
        </button>
      </div>
    )
  }
  return (
    <Input
      className="h-9 text-sm"
      type="text"
      value={String(value ?? '')}
      placeholder={field.placeholder}
      onChange={(e) => onChange(e.target.value)}
    />
  )
}

function TtsTestDialog({
  connection,
  onClose
}: {
  connection: TtsConnectionSafe
  onClose: () => void
}) {
  const [modelId, setModelId] = useState(connection.models[0]?.id ?? '')
  const [voice, setVoice] = useState('')
  const [text, setText] = useState('你好，欢迎来到直播间，今天给大家准备了特别惊喜。')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{
    ok: boolean
    error?: string
    latencyMs?: number
    audioPath?: string
    playing?: boolean
  } | null>(null)

  const run = async () => {
    if (busy) return
    setBusy(true)
    setResult(null)
    try {
      const res = await window.api.tts.test({
        connectionId: connection.id,
        model: modelId,
        voice: voice.trim() || undefined,
        text
      })
      setResult(res)
    } catch (error) {
      setResult({ ok: false, error: error instanceof Error ? error.message : String(error) })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[85vh] flex-col overflow-hidden sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <ProviderIcon providerId={connection.providerId} size="sm" />
            试听测试 · {connection.name}
          </DialogTitle>
        </DialogHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-1">
          <div>
            <Label className="mb-1.5 text-xs text-muted-foreground">模型与音色</Label>
            <UnifiedVoicePicker
              voiceId={voice}
              onPick={setVoice}
              onModelChange={setModelId}
              connections={[connection]}
              emptyLabel="（使用该模型默认音色）"
            />
          </div>
          <div>
            <Label className="mb-1.5 text-xs text-muted-foreground">试听文本</Label>
            <Input className="h-9 text-sm" value={text} onChange={(e) => setText(e.target.value)} />
          </div>

          {result && (
            <div
              className={cn(
                'flex items-start gap-2 rounded-lg border px-3 py-2 text-xs',
                result.ok
                  ? 'border-emerald-500/30 bg-emerald-500/5 text-emerald-700 dark:text-emerald-400'
                  : 'border-destructive/30 bg-destructive/5 text-destructive'
              )}
            >
              {result.ok ? (
                <CheckCircle2 className="mt-0.5 size-3.5 shrink-0" />
              ) : (
                <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
              )}
              <span>
                {result.ok
                  ? `合成成功${result.latencyMs ? ` · ${result.latencyMs}ms` : ''}${result.playing ? ' · 已播放' : ''}`
                  : result.error}
              </span>
            </div>
          )}
        </div>

        <DialogFooter className="gap-2">
          <Button variant="ghost" size="sm" onClick={onClose}>
            关闭
          </Button>
          <Button size="sm" disabled={busy || !modelId} onClick={() => void run()}>
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Volume2 className="size-3.5" />}
            {busy ? '合成中…' : '合成并试听'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

type TtsDraft = {
  providerId: TtsProvider
  name: string
  params: Record<string, string | number | boolean>
  enabled: string[]
  modelParams: Record<string, Record<string, string | number | boolean>>
  realtime: boolean
  expanded: string
}

type TtsDraftAction =
  | { type: 'name'; name: string }
  | { type: 'param'; key: string; value: string | number | boolean }
  | { type: 'toggleModel'; id: string; on: boolean }
  | { type: 'modelParam'; id: string; key: string; value: string | number | boolean }
  | { type: 'realtime'; realtime: boolean }
  | { type: 'toggleExpanded'; id: string }
  | {
      type: 'provider'
      providerId: TtsProvider
      name: string
      params: Record<string, string | number | boolean>
      enabled: string[]
      realtime: boolean
    }

function ttsDraftReducer(state: TtsDraft, action: TtsDraftAction): TtsDraft {
  switch (action.type) {
    case 'name':
      return { ...state, name: action.name }
    case 'param':
      return { ...state, params: { ...state.params, [action.key]: action.value } }
    case 'toggleModel':
      return {
        ...state,
        enabled: action.on ? [...state.enabled, action.id] : state.enabled.filter((item) => item !== action.id)
      }
    case 'modelParam': {
      const current = { ...(state.modelParams[action.id] ?? {}) }
      if (action.value === '') delete current[action.key]
      else current[action.key] = action.value
      return { ...state, modelParams: { ...state.modelParams, [action.id]: current } }
    }
    case 'realtime':
      return { ...state, realtime: action.realtime }
    case 'toggleExpanded':
      return { ...state, expanded: state.expanded === action.id ? '' : action.id }
    case 'provider':
      return {
        providerId: action.providerId,
        name: action.name,
        params: action.params,
        enabled: action.enabled,
        modelParams: {},
        realtime: action.realtime,
        expanded: ''
      }
  }
}

function initTtsDraft({
  connection,
  providerId,
  providers
}: {
  connection?: TtsConnectionSafe
  providerId: TtsProvider
  providers: TtsProviderManifest[]
}): TtsDraft {
  const def = providers.find((item) => item.id === providerId)
  const params: Record<string, string | number | boolean> = { ...(connection?.params ?? {}) }
  for (const field of def?.configFields ?? []) {
    if (params[field.key] === undefined && field.default !== undefined) params[field.key] = field.default
  }
  const specs = (def?.models ?? []).filter((spec) => spec.kind !== 'realtime')
  const firstTts = specs.find((spec) => spec.kind === 'tts')?.id ?? specs[0]?.id ?? ''
  return {
    providerId,
    name: connection?.name ?? def?.label ?? '',
    params,
    enabled: connection?.models.map((item) => item.id) ?? (firstTts ? [firstTts] : []),
    modelParams: Object.fromEntries((connection?.models ?? []).map((item) => [item.id, { ...item.params }])),
    realtime: connection?.realtime ?? false,
    expanded: ''
  }
}

function TtsConnectionEditor({
  initialProviderId,
  connection,
  onClose,
  onCustomTest,
  onDelete
}: {
  initialProviderId: TtsProvider
  connection?: TtsConnectionSafe
  onClose: () => void
  onCustomTest: (connection: TtsConnectionSafe) => void
  onDelete: (connection: TtsConnectionSafe) => void
}) {
  const providers = useAppStore((s) => s.ttsProviders)
  const setConnections = useAppStore((s) => s.setTtsConnections)
  const [draft, dispatch] = useReducer(
    ttsDraftReducer,
    { connection, providerId: initialProviderId, providers },
    initTtsDraft
  )
  const { providerId, name, params, enabled, modelParams, realtime } = draft
  const def = providers.find((item) => item.id === providerId)
  const specs = (def?.models ?? []).filter((spec) => spec.kind !== 'realtime')
  const fields = def?.configFields ?? []
  const [busy, setBusy] = useState(false)
  /** 按模型 ID 记录逐模型行内试听测试结果 */
  const [modelTests, setModelTests] = useState<
    Record<string, { state: 'running' | 'ok' | 'error'; detail?: string }>
  >({})

  const changeProvider = (next: TtsProvider) => {
    if (connection || next === providerId) return
    const nextDef = providers.find((item) => item.id === next)
    if (!nextDef) return
    const nextParams: Record<string, string | number | boolean> = {}
    for (const field of nextDef.configFields) {
      if (field.default !== undefined) nextParams[field.key] = field.default
    }
    const nextSpecs = nextDef.models.filter((spec) => spec.kind !== 'realtime')
    const nextFirst = nextSpecs.find((spec) => spec.kind === 'tts')?.id ?? nextSpecs[0]?.id ?? ''
    dispatch({
      type: 'provider',
      providerId: next,
      name: !name.trim() || name === def?.label ? nextDef.label : name,
      params: nextParams,
      enabled: nextFirst ? [nextFirst] : [],
      realtime: false
    })
    setModelTests({})
  }

  const restreamable = specs.some((spec) => enabled.includes(spec.id) && spec.streaming)

  const testModel = async (modelId: string) => {
    if (modelTests[modelId]?.state === 'running') return
    setModelTests((prev) => ({ ...prev, [modelId]: { state: 'running' } }))
    try {
      const result = await window.api.tts.testInput({
        id: connection?.id,
        providerId,
        name,
        params,
        models: enabled.includes(modelId)
          ? enabled.map((id) => ({ id, params: modelParams[id] ?? {} }))
          : [...enabled, modelId].map((id) => ({ id, params: modelParams[id] ?? {} })),
        model: modelId
      })
      setModelTests((prev) => ({
        ...prev,
        [modelId]: result.ok
          ? {
              state: 'ok',
              detail: `${result.latencyMs ? `${result.latencyMs}ms` : '成功'}${result.playing ? ' · 已播放' : ''}`
            }
          : { state: 'error', detail: result.error }
      }))
    } catch (error) {
      setModelTests((prev) => ({
        ...prev,
        [modelId]: { state: 'error', detail: error instanceof Error ? error.message : String(error) }
      }))
    }
  }

  const save = async () => {
    if (busy) return
    if (!name.trim()) {
      toast.warning('请填写接入名称')
      return
    }
    if (enabled.length === 0) {
      toast.warning('至少启用一个语音模型')
      return
    }
    setBusy(true)
    try {
      const result = await window.api.tts.saveConnection({
        id: connection?.id,
        providerId,
        name,
        params,
        models: enabled.map((id) => ({ id, params: modelParams[id] ?? {} })),
        realtime: restreamable ? realtime : false
      })
      if (!result.ok) {
        toast.error('保存失败', { description: result.error })
        return
      }
      setConnections(result.connections)
      toast.success(connection ? '接入已保存' : '接入已新建')
      onClose()
    } finally {
      setBusy(false)
    }
  }

  if (!def) return null

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* 固定顶栏（右侧留出弹窗关闭钮空间） */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b py-3.5 pr-12 pl-6">
        <div className="flex min-w-0 items-center gap-2">
          <Button variant="ghost" size="sm" className="-ml-2 shrink-0" onClick={onClose}>
            <ArrowLeft className="size-4" />
            返回
          </Button>
          <ProviderIcon providerId={def.icon} size="sm" />
          <p className="truncate text-sm font-semibold">
            {connection ? `编辑语音接入 · ${connection.name || '未命名'}` : '新建语音接入'}
          </p>
        </div>
        {def.links.length > 0 && (
          <div className="flex shrink-0 items-center gap-3 text-xs text-muted-foreground">
            {def.links.map((item) => (
              <button
                key={item.url}
                type="button"
                className="inline-flex items-center gap-1 hover:text-foreground"
                onClick={() => window.open(item.url, '_blank', 'noopener,noreferrer')}
              >
                {item.label.replace(/^去|^查看/, '')}
                <ExternalLink className="size-3" />
              </button>
            ))}
          </div>
        )}
      </div>

      {/* 中间独立滚动区 */}
      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-6 py-5">
      <div className="mx-auto flex max-w-3xl flex-col gap-5">

      {/* 区块 1：服务商与凭据 */}
      <div className="flex flex-col gap-3.5">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <Label className="mb-1.5 text-xs text-muted-foreground">语音服务商</Label>
            {connection ? (
              <div className="flex h-9 items-center gap-2 rounded-lg border bg-muted/30 px-3 text-sm">
                <ProviderIcon providerId={def.icon} size="sm" />
                <span className="truncate">{def.label}</span>
              </div>
            ) : (
              <Select value={providerId} onValueChange={(value) => changeProvider(value as TtsProvider)}>
                <SelectTrigger className="h-9 w-full text-sm">
                  <span className="flex min-w-0 items-center gap-2">
                    <ProviderIcon providerId={def.icon} size="sm" />
                    <span className="truncate">{def.label}</span>
                  </span>
                </SelectTrigger>
                <SelectContent position="popper" sideOffset={6}>
                  {providers.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      <span className="flex items-center gap-2">
                        <ProviderIcon providerId={item.icon} size="sm" />
                        <span>{item.label}</span>
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
          <div>
            <Label className="mb-1.5 text-xs text-muted-foreground">接入名称</Label>
            <Input
              className="h-9 text-sm"
              value={name}
              onChange={(e) => dispatch({ type: 'name', name: e.target.value })}
              placeholder={`如：${def.label} 主号`}
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {fields.map((field) => (
            <div key={field.key} className={field.wide ? 'sm:col-span-2' : undefined}>
              <div className="mb-1.5 flex items-center gap-1.5">
                <Label className="text-xs text-muted-foreground">
                  {field.label}
                  {field.required ? ' *' : ''}
                </Label>
                {field.help && <HelpTip text={field.help} />}
              </div>
              <CredentialField
                field={field}
                value={params[field.key] ?? ''}
                secretSaved={Boolean(connection?.hasSecret && field.secret)}
                onChange={(value) => dispatch({ type: 'param', key: field.key, value })}
              />
            </div>
          ))}
        </div>
      </div>

      {/* 区块 2：模型列表与逐模型行内试听 */}
      <div className="border-t pt-4">
        <div className="mb-2.5 flex items-center justify-between">
          <div className="flex items-center gap-1.5">
            <Label className="text-sm font-medium">启用模型（{enabled.length}/{specs.length}）</Label>
            <HelpTip text="勾选要使用的语音模型。语速、音调、情绪等合成调音参数已移至配音时的「高级参数」按需调整。" />
          </div>
        </div>

        <div className="flex flex-col gap-2">
          {specs.map((spec) => {
            const on = enabled.includes(spec.id)
            const missingWorkspace = Boolean(spec.needsWorkspace) && !String(params.workspaceId ?? '').trim()
            const test = modelTests[spec.id]
            const isStandard = (spec.capabilities?.kind ?? 'standard') === 'standard'
            const badges = ttsModelBadges(spec)

            return (
              <div key={spec.id} className={cn('rounded-xl border transition-colors', on ? 'bg-background' : 'bg-muted/20')}>
                <div className="flex items-center gap-3 px-3.5 py-2.5">
                  <Checkbox
                    checked={on}
                    onCheckedChange={(value) => dispatch({ type: 'toggleModel', id: spec.id, on: value === true })}
                    aria-label={`启用 ${spec.label}`}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-medium">{spec.label}</span>
                      {spec.note && <HelpTip text={spec.note} />}
                      {badges.map((badge) => (
                        <Tooltip key={badge.label}>
                          <TooltipTrigger asChild>
                            <span className="inline-flex items-center gap-0.5 rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                              <badge.icon className={cn('size-3', badge.className)} />
                              {badge.label}
                            </span>
                          </TooltipTrigger>
                          <TooltipContent className="text-xs">{badge.title}</TooltipContent>
                        </Tooltip>
                      ))}
                      {missingWorkspace && on && (
                        <Badge variant="outline" className="border-amber-500/40 text-[11px] text-amber-600">
                          需业务空间 ID
                        </Badge>
                      )}
                      {test?.state === 'ok' && (
                        <Badge
                          variant="outline"
                          className="gap-1 border-emerald-500/40 bg-emerald-500/8 text-[11px] font-normal text-emerald-600"
                        >
                          <CheckCircle2 className="size-3" />
                          {test.detail}
                        </Badge>
                      )}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    {isStandard && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-7 w-[68px] justify-center gap-1 px-2 text-xs"
                        disabled={!on || test?.state === 'running' || missingWorkspace}
                        onClick={() => void testModel(spec.id)}
                        title="用当前表单凭据合成一句试听"
                      >
                        {test?.state === 'running' ? (
                          <Loader2 className="size-3 animate-spin" />
                        ) : (
                          <Volume2 className="size-3" />
                        )}
                        试听
                      </Button>
                    )}
                  </div>
                </div>

                {test?.state === 'error' && (
                  <div className="mx-3.5 mb-2.5 flex items-start gap-1.5 rounded-md bg-destructive/8 px-2.5 py-1.5 text-xs text-destructive">
                    <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
                    <span className="break-words">{test.detail}</span>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>

      {/* 区块 3：实时流式合成 */}
      <label className="flex items-center justify-between gap-3 rounded-xl border px-4 py-3">
        <div className="flex items-center gap-1.5">
          <span className="text-sm font-medium">实时流式合成</span>
          <HelpTip
            text={
              restreamable
                ? '开启后，直播互动回复等动态内容会边合成边出声，显著降低首字延迟。'
                : '当前勾选的模型均不支持流式合成。'
            }
          />
        </div>
        <Switch
          checked={realtime && restreamable}
          disabled={!restreamable}
          onCheckedChange={(value) => dispatch({ type: 'realtime', realtime: value })}
          aria-label="实时流式合成"
        />
      </label>

      </div>
      </div>

      {/* 固定底栏：独立于滚动区，绝不穿帮遮挡 */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-t bg-background px-6 py-3">
        <div className="flex items-center gap-2">
          {connection && (
            <>
              <Button
                variant="outline"
                size="sm"
                disabled={connection.usableModels.length === 0}
                onClick={() => onCustomTest(connection)}
              >
                <Volume2 className="size-3.5" />
                选音色试听
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="text-destructive hover:text-destructive"
                onClick={() => onDelete(connection)}
              >
                <Trash2 className="size-3.5" />
                删除
              </Button>
            </>
          )}
        </div>
        <div className="flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={onClose}>
            取消
          </Button>
          <Button size="sm" disabled={busy} onClick={() => void save()}>
            {busy ? '保存中…' : '保存'}
          </Button>
        </div>
      </div>
    </div>
  )
}

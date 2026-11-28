import { useEffect, useState } from 'react'
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  ChevronRight,
  CircleHelp,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Loader2,
  Play,
  Plus,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Zap
} from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ProviderIcon } from '@/components/ProviderIcon'
import { cn } from '@/lib/utils'
import {
  providerLabel,
  useAppStore,
  type LlmProviderManifest,
  type ProviderFieldSpec
} from '../../stores/useAppStore'
import {
  LLM_API_PROTOCOLS,
  LLM_API_PROTOCOL_META,
  type LlmApiProtocol,
  type ModelAdvancedParams,
  type ModelConnectionSafe,
  type ModelTestResult,
  type ThinkingLevelChoice
} from '../../../../shared/types'
import { LLM_LINKS } from './shared'

function openExternal(url: string): void {
  window.open(url, '_blank', 'noopener,noreferrer')
}

let modelRowSeq = 0
const nextModelRowKey = (): string => `model-row-${++modelRowSeq}`

/** 轻量问号提示：把长段说明收进悬停气泡，主界面零小字墙 */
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

function protocolOf(connection: Pick<ModelConnectionSafe, 'providerId' | 'params'>, providers: LlmProviderManifest[]): LlmApiProtocol {
  const chosen = String(connection.params.apiProtocol ?? '')
  if (LLM_API_PROTOCOLS.includes(chosen as LlmApiProtocol)) return chosen as LlmApiProtocol
  return (providers.find((p) => p.id === connection.providerId)?.defaultApi ?? 'completions') as LlmApiProtocol
}

/**
 * 语言模型总览：
 * 1. 顶部：当前导演大脑（选接入 + 模型 + 即时真实测试）
 * 2. 下方：供应商接入库（围绕四大标准 API 协议统一配置与逐模型测试）
 */
export function LlmSection() {
  const connections = useAppStore((s) => s.connections)
  const providers = useAppStore((s) => s.llmProviders)
  const setConnections = useAppStore((s) => s.setConnections)
  const [editing, setEditing] = useState<{ connection?: ModelConnectionSafe } | null>(null)
  const [deleting, setDeleting] = useState<ModelConnectionSafe | null>(null)
  const [usedBy, setUsedBy] = useState(0)
  /** 列表页快捷测试状态（connectionId → 结果） */
  const [quickTests, setQuickTests] = useState<Record<string, { running: boolean; result?: ModelTestResult }>>({})

  const askDelete = async (connection: ModelConnectionSafe) => {
    const director = await window.api.director.get()
    setUsedBy(director.modelConnectionId === connection.id ? 1 : 0)
    setDeleting(connection)
  }

  const remove = () => {
    const connection = deleting
    if (!connection) return
    setDeleting(null)
    void window.api.model.remove(connection.id).then((result) => {
      setConnections(result.connections)
      toast.success(`已删除「${connection.name}」`)
    })
  }

  const runQuickTest = async (e: React.MouseEvent, connection: ModelConnectionSafe) => {
    e.stopPropagation()
    if (quickTests[connection.id]?.running) return
    setQuickTests((prev) => ({ ...prev, [connection.id]: { running: true } }))
    try {
      const result = await window.api.model.test(connection.id)
      setQuickTests((prev) => ({ ...prev, [connection.id]: { running: false, result } }))
      if (!result.ok) {
        toast.error(`「${connection.name}」测试失败`, { description: result.error })
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      setQuickTests((prev) => ({ ...prev, [connection.id]: { running: false, result: { ok: false, error: msg } } }))
    }
  }

  if (editing) {
    return (
      <ConnectionEditorView
        key={editing.connection?.id ?? 'new-llm-connection'}
        connection={editing.connection}
        providers={providers}
        onClose={() => setEditing(null)}
        onDelete={(connection) => {
          setEditing(null)
          void askDelete(connection)
        }}
      />
    )
  }

  return (
    <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto p-6">
      <div className="mx-auto flex max-w-3xl flex-col gap-5">
      {/* 当前导演大脑：与接入库同屏，配完直接选、直接测 */}
      <DirectorBrainCard connections={connections} />

      {/* 供应商接入库 */}
      <div className="rounded-xl border bg-card px-5 py-4">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-1.5">
            <h2 className="text-sm font-semibold">模型接入</h2>
            <HelpTip text="基于 OpenAI Completions / OpenAI Responses / Anthropic Messages / Google Gemini 四大标准协议统一接入任意大模型。" />
          </div>
          <Button size="sm" onClick={() => setEditing({})}>
            <Plus className="size-4" />
            新建接入
          </Button>
        </div>

        <div className="mt-3.5 flex flex-col gap-2">
          {connections.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed py-10 text-center">
              <p className="text-sm text-muted-foreground">还没有配置语言模型接入</p>
              <Button variant="outline" size="sm" onClick={() => setEditing({})}>
                <Plus className="size-4" />
                添加第一条接入
              </Button>
            </div>
          ) : (
            connections.map((connection) => {
              const proto = protocolOf(connection, providers)
              const qt = quickTests[connection.id]
              return (
                <div
                  key={connection.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => setEditing({ connection })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      setEditing({ connection })
                    }
                  }}
                  className="flex cursor-pointer items-center gap-3 rounded-xl border px-4 py-3 transition-colors hover:bg-muted/50"
                >
                  <ProviderIcon providerId={connection.providerId} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium">{connection.name}</span>
                      <Badge variant="secondary" className="shrink-0 text-[11px] font-normal">
                        {LLM_API_PROTOCOL_META[proto]?.shortLabel ?? proto}
                      </Badge>
                      {!connection.ready && (
                        <Badge variant="outline" className="shrink-0 border-amber-500/40 text-[11px] text-amber-600">
                          缺凭据/模型
                        </Badge>
                      )}
                    </div>
                    <div className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
                      <span>{providerLabel(providers, connection.providerId)}</span>
                      <span>·</span>
                      <span>{connection.models.length} 个模型</span>
                      {qt?.result && (
                        <>
                          <span>·</span>
                          {qt.result.ok ? (
                            <span className="inline-flex items-center gap-1 text-emerald-600">
                              <CheckCircle2 className="size-3" />
                              {qt.result.ttftMs ?? qt.result.latencyMs}ms
                            </span>
                          ) : (
                            <span className="inline-flex max-w-60 items-center gap-1 truncate text-destructive" title={qt.result.error}>
                              <AlertCircle className="size-3 shrink-0" />
                              {qt.result.error}
                            </span>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 gap-1 px-2 text-xs"
                      disabled={qt?.running || !connection.ready}
                      onClick={(e) => void runQuickTest(e, connection)}
                      title="真实调用首个模型验证连通"
                    >
                      {qt?.running ? <Loader2 className="size-3 animate-spin" /> : <Zap className="size-3" />}
                      测试
                    </Button>
                    <ChevronRight className="size-4 text-muted-foreground" />
                  </div>
                </div>
              )
            })
          )}
        </div>
      </div>

      <Dialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>删除模型接入</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            {usedBy > 0
              ? `「${deleting?.name}」当前正被导演大脑使用，删除前请先切换其他接入。`
              : `确认删除「${deleting?.name}」？`}
          </p>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDeleting(null)}>
              取消
            </Button>
            <Button variant="destructive" onClick={remove}>
              删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      </div>
    </div>
  )
}

/** 顶部导演大脑快捷指派与即时真实测试 */
function DirectorBrainCard({ connections }: { connections: ModelConnectionSafe[] }) {
  const [name, setName] = useState('')
  const [connectionId, setConnectionId] = useState('')
  const [model, setModel] = useState('')
  const [liveConnectionId, setLiveConnectionId] = useState('')
  const [liveModel, setLiveModel] = useState('')
  const [busy, setBusy] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<ModelTestResult | null>(null)

  useEffect(() => {
    if (!('api' in window)) return
    void window.api.director.get().then((director) => {
      setName(director.name)
      setConnectionId(director.modelConnectionId ?? '')
      setModel(director.model)
      setLiveConnectionId(director.liveModelConnectionId ?? '')
      setLiveModel(director.liveModel ?? '')
      setLoaded(true)
    })
  }, [])

  const connection = connections.find((item) => item.id === connectionId)
  const liveConnection = connections.find((item) => item.id === liveConnectionId)
  const configured = Boolean(connection?.ready && model && connection.models.includes(model))

  const save = async () => {
    if (busy) return
    setBusy(true)
    try {
      const result = await window.api.director.save({
        name: name.trim() || '小云',
        modelConnectionId: connectionId || null,
        model: connectionId ? model : '',
        liveModelConnectionId: liveConnectionId || null,
        liveModel: liveConnectionId ? liveModel : ''
      })
      if (!result.ok) {
        toast.error('保存失败', { description: result.error })
        return
      }
      await useAppStore.getState().loadConfig()
      toast.success('导演大脑已保存')
    } finally {
      setBusy(false)
    }
  }

  const testDirector = async () => {
    if (testing || !connectionId || !model) return
    setTesting(true)
    setTestResult(null)
    try {
      const res = await window.api.model.test(connectionId, model)
      setTestResult(res)
    } catch (error) {
      setTestResult({ ok: false, error: error instanceof Error ? error.message : String(error) })
    } finally {
      setTesting(false)
    }
  }

  return (
    <div className="rounded-xl border bg-card px-5 py-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-semibold">导演大脑</h2>
          <HelpTip text="写稿、场控与回复评论统一使用这里选定的模型；更改后下次对话或重启会话生效。" />
          {loaded && (
            <Badge
              variant="outline"
              className={cn(
                'text-[11px] font-normal',
                configured ? 'border-emerald-500/40 text-emerald-600' : 'border-amber-500/40 text-amber-600'
              )}
            >
              {configured ? '已配置' : '待配置'}
            </Badge>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <Button
            variant="outline"
            size="sm"
            className="h-7 gap-1 px-2.5 text-xs"
            disabled={testing || !connectionId || !model}
            onClick={() => void testDirector()}
          >
            {testing ? <Loader2 className="size-3 animate-spin" /> : <Play className="size-3" />}
            真实测试
          </Button>
          <Button size="sm" className="h-7 px-3 text-xs" disabled={busy || !loaded} onClick={() => void save()}>
            {busy ? '保存中…' : '保存'}
          </Button>
        </div>
      </div>

      <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div>
          <Label className="mb-1.5 text-xs text-muted-foreground">导演称呼</Label>
          <Input className="h-9 text-sm" value={name} onChange={(e) => setName(e.target.value)} placeholder="小云" />
        </div>
        <div>
          <Label className="mb-1.5 text-xs text-muted-foreground">主大脑接入（写稿 / 润色）</Label>
          <Select
            value={connectionId || 'none'}
            onValueChange={(v) => {
              const nextId = v === 'none' ? '' : v
              setConnectionId(nextId)
              const nextConn = connections.find((c) => c.id === nextId)
              setModel(nextConn?.models[0] ?? '')
              setTestResult(null)
            }}
          >
            <SelectTrigger className="h-9 w-full text-sm">
              <SelectValue placeholder="选一条接入" />
            </SelectTrigger>
            <SelectContent position="popper" sideOffset={6}>
              <SelectItem value="none">（未选）</SelectItem>
              {connections.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {item.name}
                  {item.ready ? '' : '（未配齐）'}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label className="mb-1.5 text-xs text-muted-foreground">主大脑模型</Label>
          <Select
            value={model || 'none'}
            onValueChange={(v) => {
              setModel(v === 'none' ? '' : v)
              setTestResult(null)
            }}
            disabled={!connection}
          >
            <SelectTrigger className="h-9 w-full text-sm">
              <SelectValue placeholder={connection ? '选一个模型' : '先选接入'} />
            </SelectTrigger>
            <SelectContent position="popper" sideOffset={6}>
              <SelectItem value="none">（未选）</SelectItem>
              {(connection?.models ?? []).map((m) => (
                <SelectItem key={m} value={m}>
                  {m}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* 可选双模型分工：开播互动走低延迟极速模型，留空则沿用主大脑 */}
      <div className="mt-3 grid grid-cols-1 gap-3 border-t border-border/50 pt-3 sm:grid-cols-3">
        <div className="flex flex-col justify-center">
          <div className="flex items-center gap-1 text-xs font-medium text-foreground">
            <span>直播互动极速模型</span>
            <Badge variant="outline" className="h-4 px-1 text-[10px] font-normal text-muted-foreground">
              选填
            </Badge>
          </div>
          <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">
            开播回复弹幕与临场接话时自动切换；留空沿用主大脑
          </p>
        </div>
        <div>
          <Label className="mb-1.5 text-xs text-muted-foreground">互动接入</Label>
          <Select
            value={liveConnectionId || 'same'}
            onValueChange={(v) => {
              const nextId = v === 'same' ? '' : v
              setLiveConnectionId(nextId)
              const nextConn = connections.find((c) => c.id === nextId)
              setLiveModel(nextConn?.models[0] ?? '')
            }}
          >
            <SelectTrigger className="h-9 w-full text-sm">
              <SelectValue placeholder="沿用主大脑" />
            </SelectTrigger>
            <SelectContent position="popper" sideOffset={6}>
              <SelectItem value="same">沿用主大脑</SelectItem>
              {connections.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {item.name}
                  {item.ready ? '' : '（未配齐）'}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label className="mb-1.5 text-xs text-muted-foreground">互动模型</Label>
          <Select
            value={liveModel || 'same'}
            onValueChange={(v) => setLiveModel(v === 'same' ? '' : v)}
            disabled={!liveConnection}
          >
            <SelectTrigger className="h-9 w-full text-sm">
              <SelectValue placeholder={liveConnection ? '选一个极速模型' : '沿用主大脑'} />
            </SelectTrigger>
            <SelectContent position="popper" sideOffset={6}>
              <SelectItem value="same">沿用主大脑</SelectItem>
              {(liveConnection?.models ?? []).map((m) => (
                <SelectItem key={m} value={m}>
                  {m}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {testResult && (
        <div
          className={cn(
            'mt-3 flex items-start gap-2 rounded-lg border px-3 py-2 text-xs',
            testResult.ok
              ? 'border-emerald-500/30 bg-emerald-500/5 text-emerald-700 dark:text-emerald-400'
              : 'border-destructive/30 bg-destructive/5 text-destructive'
          )}
        >
          {testResult.ok ? (
            <CheckCircle2 className="mt-0.5 size-3.5 shrink-0" />
          ) : (
            <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
          )}
          <div className="min-w-0 flex-1">
            {testResult.ok ? (
              <span>
                调用正常 · 首字 {testResult.ttftMs ?? testResult.latencyMs}ms · 总耗时 {testResult.latencyMs}ms
                {testResult.reply ? ` · 返回「${testResult.reply}」` : ''}
              </span>
            ) : (
              <span>{testResult.error}</span>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

interface ModelRowState {
  rowKey: string
  id: string
  window: string
  thinking: ThinkingLevelChoice
  vision: boolean
  temperature: string
  maxTokens: string
  advancedOpen: boolean
}

function ConnectionEditorView({
  connection,
  providers,
  onClose,
  onDelete
}: {
  connection?: ModelConnectionSafe
  providers: LlmProviderManifest[]
  onClose: () => void
  onDelete: (connection: ModelConnectionSafe) => void
}) {
  const setConnections = useAppStore((s) => s.setConnections)
  const initialProviderId = connection?.providerId ?? providers[0]?.id ?? 'deepseek'
  const [providerId, setProviderId] = useState(initialProviderId)
  const [name, setName] = useState(
    connection?.name ?? providers.find((item) => item.id === initialProviderId)?.label ?? ''
  )
  const [models, setModels] = useState<ModelRowState[]>(
    (connection?.models ?? []).map((id) => {
      const adv = connection?.modelParams?.[id]
      return {
        rowKey: nextModelRowKey(),
        id,
        window: connection?.modelContextWindows?.[id] ? String(connection.modelContextWindows[id]) : '',
        thinking: connection?.modelThinkingLevels?.[id] ?? 'off',
        vision: adv?.vision === true,
        temperature: adv?.temperature != null ? String(adv.temperature) : '',
        maxTokens: adv?.maxTokens != null ? String(adv.maxTokens) : '',
        advancedOpen: false
      }
    })
  )
  const [busy, setBusy] = useState(false)
  const [pickerMode, setPickerMode] = useState<'catalog' | 'remote' | null>(null)
  const [remoteModels, setRemoteModels] = useState<string[]>([])
  const [fetchingRemote, setFetchingRemote] = useState(false)
  /** 按模型 rowKey 记录单行真实测试状态 */
  const [rowTests, setRowTests] = useState<Record<string, { running: boolean; result?: ModelTestResult }>>({})
  const [testingAll, setTestingAll] = useState(false)
  const [focusIndex, setFocusIndex] = useState<number | null>(null)
  const [params, setParams] = useState<Record<string, string | number | boolean>>(() => {
    const def = providers.find((item) => item.id === connection?.providerId) ?? providers[0]
    const initial: Record<string, string | number | boolean> = { ...(connection?.params ?? {}) }
    for (const field of def?.configFields ?? []) {
      if (initial[field.key] === undefined && field.default !== undefined) initial[field.key] = field.default
    }
    if (!initial.apiProtocol) initial.apiProtocol = def?.defaultApi ?? 'completions'
    return initial
  })

  const def = providers.find((item) => item.id === providerId)
  const links = LLM_LINKS[providerId]
  const currentProtocol = (String(params.apiProtocol ?? '') || def?.defaultApi || 'completions') as LlmApiProtocol
  const patch = (key: string, value: string | number | boolean) =>
    setParams((prev) => ({ ...prev, [key]: value }))

  const changeProvider = (next: string) => {
    setProviderId(next)
    const nextDef = providers.find((item) => item.id === next)
    if (!connection && (!name.trim() || name === def?.label)) setName(nextDef?.label ?? name)
    const nextParams: Record<string, string | number | boolean> = {}
    for (const field of nextDef?.configFields ?? []) {
      // 换服务商时保留 apiKey，清空旧 baseUrl 避免把上一家的地址带过去
      if (field.key === 'apiKey' && params.apiKey !== undefined) {
        nextParams[field.key] = params.apiKey
      } else {
        nextParams[field.key] = field.default ?? ''
      }
    }
    nextParams.apiProtocol = nextDef?.defaultApi ?? 'completions'
    setParams(nextParams)
    setRowTests({})
  }

  const applyPreset = (protocol: LlmApiProtocol, baseUrl: string) => {
    setParams((prev) => ({ ...prev, apiProtocol: protocol, baseUrl }))
    setRowTests({})
  }

  /** 切换协议：如果当前地址为空或恰好是某预设地址，自动同步到新协议的首个预设地址 */
  const changeProtocol = (nextProto: LlmApiProtocol) => {
    const currentUrl = String(params.baseUrl ?? '').trim()
    const presets = def?.endpointPresets ?? []
    const isPresetUrl = !currentUrl || presets.some((p) => p.baseUrl === currentUrl)
    const matched = presets.find((p) => p.protocol === nextProto)
    setParams((prev) => ({
      ...prev,
      apiProtocol: nextProto,
      ...(isPresetUrl && matched ? { baseUrl: matched.baseUrl } : {})
    }))
    setRowTests({})
  }

  // 智能防呆：阿里云 Coding Plan 的 sk-sp- 密钥必须走 coding 端点
  const apiKeyStr = String(params.apiKey ?? '').trim()
  const baseUrlStr = String(params.baseUrl ?? '').trim()
  const codingPlanHint =
    providerId === 'qwen' && apiKeyStr.startsWith('sk-sp-') && !baseUrlStr.includes('coding')

  const setModelAt = (index: number, value: string) => {
    setModels((prev) =>
      prev.map((row, i) => {
        if (i !== index) return row
        const next = { ...row, id: value }
        const presetWindow = def?.modelContextWindows?.[value.trim()]
        if (presetWindow && !next.window) next.window = String(presetWindow)
        return next
      })
    )
  }

  const patchRowAt = (index: number, part: Partial<ModelRowState>) => {
    setModels((prev) => prev.map((row, i) => (i === index ? { ...row, ...part } : row)))
  }

  const removeModelAt = (index: number) => {
    setModels((prev) => prev.filter((_, i) => i !== index))
  }

  const addModels = (ids: string[]) => {
    setModels((prev) => {
      const next = [...prev]
      for (const id of ids) {
        const value = id.trim()
        if (value && !next.some((row) => row.id === value)) {
          const presetWindow = def?.modelContextWindows?.[value]
          next.push({
            rowKey: nextModelRowKey(),
            id: value,
            window: presetWindow ? String(presetWindow) : '',
            thinking: 'off',
            vision: false,
            temperature: '',
            maxTokens: '',
            advancedOpen: false
          })
        }
      }
      return next
    })
  }

  const addModelRow = () => {
    setFocusIndex(models.length)
    setModels((prev) => [
      ...prev,
      {
        rowKey: nextModelRowKey(),
        id: '',
        window: '',
        thinking: 'off',
        vision: false,
        temperature: '',
        maxTokens: '',
        advancedOpen: false
      }
    ])
  }

  const buildPayload = () => {
    const ids = [...new Set(models.map((row) => row.id.trim()).filter(Boolean))]
    const modelContextWindows: Record<string, number> = {}
    const modelThinkingLevels: Record<string, ThinkingLevelChoice> = {}
    const modelParams: Record<string, ModelAdvancedParams> = {}
    for (const row of models) {
      const id = row.id.trim()
      if (!id) continue
      const w = Math.floor(Number(row.window))
      if (row.window.trim() && w >= 4096) modelContextWindows[id] = w
      if (row.thinking !== 'off') modelThinkingLevels[id] = row.thinking
      const adv: ModelAdvancedParams = {}
      if (row.vision) adv.vision = true
      const temp = Number(row.temperature)
      if (row.temperature.trim() && Number.isFinite(temp) && temp >= 0 && temp <= 2) adv.temperature = temp
      const maxT = Math.floor(Number(row.maxTokens))
      if (row.maxTokens.trim() && Number.isFinite(maxT) && maxT >= 1024) adv.maxTokens = maxT
      if (Object.keys(adv).length > 0) modelParams[id] = adv
    }
    return { ids, modelContextWindows, modelThinkingLevels, modelParams }
  }

  const testSingleRow = async (row: ModelRowState) => {
    const modelId = row.id.trim()
    if (!modelId) {
      toast.warning('先填写模型 ID 再测试')
      return
    }
    const { ids, modelContextWindows, modelThinkingLevels, modelParams } = buildPayload()
    setRowTests((prev) => ({ ...prev, [row.rowKey]: { running: true } }))
    try {
      const result = await window.api.model.testInput({
        id: connection?.id,
        name,
        providerId,
        params,
        models: ids.length > 0 ? ids : [modelId],
        modelContextWindows,
        modelThinkingLevels,
        modelParams,
        model: modelId
      })
      setRowTests((prev) => ({ ...prev, [row.rowKey]: { running: false, result } }))
    } catch (error) {
      setRowTests((prev) => ({
        ...prev,
        [row.rowKey]: {
          running: false,
          result: { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      }))
    }
  }

  const testAllRows = async () => {
    if (testingAll) return
    const valid = models.filter((row) => row.id.trim())
    if (valid.length === 0) {
      toast.warning('先添加一个模型再测试')
      return
    }
    setTestingAll(true)
    try {
      for (const row of valid) {
        await testSingleRow(row)
      }
    } finally {
      setTestingAll(false)
    }
  }

  const fetchRemote = async () => {
    if (fetchingRemote) return
    setFetchingRemote(true)
    try {
      const res = await window.api.model.fetchModels({
        id: connection?.id,
        name,
        providerId,
        params
      })
      if (!res.ok || !res.models?.length) {
        toast.error('拉取模型失败', { description: res.error || '未能获取到模型列表' })
        return
      }
      setRemoteModels(res.models)
      setPickerMode('remote')
    } catch (error) {
      toast.error('拉取模型失败', { description: error instanceof Error ? error.message : String(error) })
    } finally {
      setFetchingRemote(false)
    }
  }

  const save = async () => {
    if (busy) return
    if (!name.trim()) {
      toast.warning('请填写接入名称')
      return
    }
    const { ids, modelContextWindows, modelThinkingLevels, modelParams } = buildPayload()
    if (ids.length === 0) {
      toast.warning('至少添加一个模型')
      return
    }
    setBusy(true)
    try {
      const result = await window.api.model.save({
        id: connection?.id,
        name,
        providerId,
        params,
        models: ids,
        modelContextWindows,
        modelThinkingLevels,
        modelParams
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

  const baseUrlField = def?.configFields.find((f) => f.key === 'baseUrl')
  const apiKeyField = def?.configFields.find((f) => f.key === 'apiKey')
  const otherFields = (def?.configFields ?? []).filter((f) => f.key !== 'baseUrl' && f.key !== 'apiKey')
  const presets = def?.endpointPresets ?? []

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      {/* 固定顶栏（右侧留出弹窗关闭钮空间） */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b py-3.5 pr-12 pl-6">
        <div className="flex min-w-0 items-center gap-2">
          <Button variant="ghost" size="sm" className="-ml-2 shrink-0" onClick={onClose}>
            <ArrowLeft className="size-4" />
            返回
          </Button>
          <p className="truncate text-sm font-semibold">
            {connection ? `编辑接入 · ${connection.name || '未命名'}` : '新建模型接入'}
          </p>
        </div>
        {links && (
          <div className="flex shrink-0 items-center gap-3 text-xs text-muted-foreground">
            <button
              type="button"
              className="inline-flex items-center gap-1 hover:text-foreground"
              onClick={() => openExternal(links.console)}
            >
              控制台
              <ExternalLink className="size-3" />
            </button>
            <button
              type="button"
              className="inline-flex items-center gap-1 hover:text-foreground"
              onClick={() => openExternal(links.docs)}
            >
              文档
              <ExternalLink className="size-3" />
            </button>
          </div>
        )}
      </div>

      {/* 中间独立滚动区 */}
      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-6 py-5">
      <div className="mx-auto flex max-w-3xl flex-col gap-5">

      {/* 区块 1：协议与连接 */}
      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <Label className="mb-1.5 text-xs text-muted-foreground">服务商预设</Label>
            <Select value={providerId} onValueChange={changeProvider}>
              <SelectTrigger className="h-9 w-full text-sm">
                <span className="flex min-w-0 items-center gap-2">
                  <ProviderIcon providerId={providerId} size="sm" />
                  <span className="truncate">{def?.label ?? providerId}</span>
                </span>
              </SelectTrigger>
              <SelectContent position="popper" sideOffset={6}>
                {providers.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    <span className="flex items-center gap-2">
                      <ProviderIcon providerId={item.id} size="sm" />
                      <span className="text-sm">{item.label}</span>
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label className="mb-1.5 text-xs text-muted-foreground">接入名称</Label>
            <Input
              className="h-9 text-sm"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={def ? `如：${def.label}` : '自定义名称'}
            />
          </div>
        </div>

        {/* 四大标准 API 协议直选 */}
        <div>
          <div className="mb-1.5 flex items-center gap-1.5">
            <Label className="text-xs text-muted-foreground">API 协议</Label>
            <HelpTip text="所有大模型统一按四大标准协议调用：OpenAI Completions、OpenAI Responses、Anthropic Messages、Google Gemini。请确保所选协议与下方 API 地址一致。" />
          </div>
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
            {LLM_API_PROTOCOLS.map((proto) => {
              const active = currentProtocol === proto
              return (
                <button
                  key={proto}
                  type="button"
                  onClick={() => changeProtocol(proto)}
                  title={LLM_API_PROTOCOL_META[proto].hint}
                  className={cn(
                    'rounded-lg border px-2.5 py-2 text-left text-xs transition-colors',
                    active
                      ? 'border-primary bg-primary/8 font-medium text-foreground'
                      : 'border-border text-muted-foreground hover:bg-muted/60 hover:text-foreground'
                  )}
                >
                  {LLM_API_PROTOCOL_META[proto].shortLabel}
                </button>
              )
            })}
          </div>
        </div>

        {/* 常用端点快填（阿里云百炼、Kimi、豆包、本地等一键填充协议 + 地址） */}
        {presets.length > 0 && (
          <div>
            <Label className="mb-1.5 block text-xs text-muted-foreground">快捷端点</Label>
            <div className="flex flex-wrap gap-1.5">
              {presets.map((preset) => {
                const matched =
                  currentProtocol === preset.protocol &&
                  (baseUrlStr === preset.baseUrl || (!baseUrlStr && preset.baseUrl === baseUrlField?.placeholder))
                return (
                  <button
                    key={`${preset.label}-${preset.baseUrl}`}
                    type="button"
                    onClick={() => applyPreset(preset.protocol, preset.baseUrl)}
                    className={cn(
                      'rounded-md border px-2 py-1 text-xs transition-colors',
                      matched
                        ? 'border-primary/60 bg-primary/10 font-medium text-foreground'
                        : 'border-border/80 bg-muted/30 text-muted-foreground hover:bg-muted hover:text-foreground'
                    )}
                  >
                    {preset.label}
                  </button>
                )
              })}
            </div>
          </div>
        )}

        {/* API 地址 & API Key */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {baseUrlField && (
            <div>
              <div className="mb-1.5 flex items-center gap-1.5">
                <Label className="text-xs text-muted-foreground">{baseUrlField.label}</Label>
                {baseUrlField.help && <HelpTip text={baseUrlField.help} />}
              </div>
              <FieldControl
                field={baseUrlField}
                value={params[baseUrlField.key] ?? ''}
                secretSaved={false}
                onChange={(v) => patch(baseUrlField.key, v)}
              />
            </div>
          )}
          {apiKeyField && (
            <div>
              <div className="mb-1.5 flex items-center gap-1.5">
                <Label className="text-xs text-muted-foreground">{apiKeyField.label}</Label>
                {apiKeyField.help && <HelpTip text={apiKeyField.help} />}
              </div>
              <FieldControl
                field={apiKeyField}
                value={params[apiKeyField.key] ?? ''}
                secretSaved={Boolean(connection?.hasSecret && apiKeyField.secret)}
                onChange={(v) => patch(apiKeyField.key, v)}
              />
            </div>
          )}
        </div>

        {codingPlanHint && (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/35 bg-amber-500/8 px-3 py-2 text-xs text-amber-700 dark:text-amber-400">
            <span>检测到阿里云 Coding Plan 密钥（sk-sp-），需使用 Coding 专属端点</span>
            <Button
              size="sm"
              variant="outline"
              className="h-6 shrink-0 border-amber-500/40 px-2 text-xs"
              onClick={() =>
                applyPreset(
                  currentProtocol === 'anthropic' ? 'anthropic' : 'completions',
                  currentProtocol === 'anthropic'
                    ? 'https://coding.dashscope.aliyuncs.com/apps/anthropic'
                    : 'https://coding.dashscope.aliyuncs.com/v1'
                )
              }
            >
              一键切换
            </Button>
          </div>
        )}

        {otherFields.map((field) => (
          <div key={field.key}>
            <div className="mb-1.5 flex items-center gap-1.5">
              <Label className="text-xs text-muted-foreground">{field.label}</Label>
              {field.help && <HelpTip text={field.help} />}
            </div>
            <FieldControl
              field={field}
              value={params[field.key] ?? ''}
              secretSaved={Boolean(connection?.hasSecret && field.secret)}
              onChange={(v) => patch(field.key, v)}
            />
          </div>
        ))}
      </div>

      {/* 区块 2：模型列表与逐模型真实调用测试 */}
      <div className="border-t pt-4">
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Label className="text-sm font-medium">模型列表（{models.length}）</Label>
            <HelpTip text="点击每行右侧的闪电图标，可直接按当前表单配置发起一次真实流式调用，验证模型名、协议与密钥是否完全可用。" />
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              variant="outline"
              size="sm"
              className="h-7 gap-1 px-2.5 text-xs"
              disabled={fetchingRemote}
              onClick={() => void fetchRemote()}
              title="从当前 API 地址的 /models 接口拉取可用模型"
            >
              {fetchingRemote ? <Loader2 className="size-3 animate-spin" /> : <Download className="size-3" />}
              拉取模型
            </Button>
            {(def?.modelSuggestions.length ?? 0) > 0 && (
              <Button
                variant="ghost"
                size="sm"
                className="h-7 gap-1 px-2 text-xs text-muted-foreground"
                onClick={() => setPickerMode('catalog')}
              >
                <Sparkles className="size-3" />
                推荐
              </Button>
            )}
            <Button variant="outline" size="sm" className="h-7 gap-1 px-2.5 text-xs" onClick={addModelRow}>
              <Plus className="size-3.5" />
              添加
            </Button>
          </div>
        </div>

        {models.length === 0 ? (
          <div className="rounded-xl border border-dashed px-4 py-6 text-center text-xs text-muted-foreground">
            点击上方「拉取模型」「推荐」或「添加」加入模型 ID
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {models.map((row, index) => {
              const test = rowTests[row.rowKey]
              return (
                <div key={row.rowKey} className="rounded-lg border bg-background/60 p-2">
                  <div className="flex items-center gap-2">
                    <Input
                      value={row.id}
                      autoFocus={index === focusIndex}
                      onFocus={() => {
                        if (focusIndex === index) setFocusIndex(null)
                      }}
                      onChange={(e) => setModelAt(index, e.target.value)}
                      placeholder="输入模型 ID，如 qwen3.5-plus / claude-sonnet-4-5"
                      className="h-8 flex-1 text-sm"
                    />
                    {test?.result?.ok && (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Badge
                            variant="outline"
                            className="shrink-0 gap-1 border-emerald-500/40 bg-emerald-500/8 text-[11px] font-normal text-emerald-600"
                          >
                            <CheckCircle2 className="size-3" />
                            {test.result.ttftMs ?? test.result.latencyMs}ms
                          </Badge>
                        </TooltipTrigger>
                        <TooltipContent className="text-xs">
                          首字 {test.result.ttftMs ?? test.result.latencyMs}ms · 总耗时 {test.result.latencyMs}ms
                          {test.result.reply ? ` · 返回「${test.result.reply}」` : ''}
                        </TooltipContent>
                      </Tooltip>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-8 gap-1 px-2.5 text-xs"
                      disabled={test?.running || !row.id.trim()}
                      onClick={() => void testSingleRow(row)}
                      title="真实调用该模型测试连通与响应"
                    >
                      {test?.running ? <Loader2 className="size-3 animate-spin" /> : <Zap className="size-3" />}
                      测试
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      title="高级参数（窗口 / 思考 / 多模态 / 温度）"
                      className={row.advancedOpen ? 'text-primary' : 'text-muted-foreground'}
                      onClick={() => patchRowAt(index, { advancedOpen: !row.advancedOpen })}
                    >
                      <SlidersHorizontal className="size-3.5" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="text-muted-foreground hover:text-destructive"
                      title="删除"
                      onClick={() => removeModelAt(index)}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>

                  {test?.result && !test.result.ok && (
                    <div className="mt-2 flex items-start gap-1.5 rounded-md bg-destructive/8 px-2.5 py-1.5 text-xs text-destructive">
                      <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
                      <div className="min-w-0 flex-1 break-words">
                        <span>{test.result.error}</span>
                        {test.result.detail && (
                          <details className="mt-1">
                            <summary className="cursor-pointer text-[11px] opacity-80">技术详情</summary>
                            <pre className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap break-all font-mono text-[11px] opacity-90">
                              {test.result.detail}
                            </pre>
                          </details>
                        )}
                      </div>
                    </div>
                  )}

                  <Dialog open={row.advancedOpen} onOpenChange={(v) => patchRowAt(index, { advancedOpen: v })}>
                    <DialogContent className="gap-4 sm:max-w-md">
                      <DialogHeader>
                        <DialogTitle className="text-base">模型参数 · {row.id.trim() || '未命名'}</DialogTitle>
                      </DialogHeader>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <div className="mb-1.5 flex items-center gap-1">
                            <Label className="text-xs">上下文窗口</Label>
                            <HelpTip text="tokens 数量，留空用服务商默认值，用于自动上下文压缩阈值计算。" />
                          </div>
                          <Input
                            value={row.window}
                            onChange={(e) => patchRowAt(index, { window: e.target.value.replace(/[^\d]/g, '') })}
                            placeholder="默认 128000"
                            inputMode="numeric"
                            className="h-9 text-sm"
                          />
                        </div>
                        <div>
                          <div className="mb-1.5 flex items-center gap-1">
                            <Label className="text-xs">思考强度</Label>
                            <HelpTip text="支持思考流/推理的模型可开启；普通模型保持关闭。" />
                          </div>
                          <Select
                            value={row.thinking}
                            onValueChange={(v) => patchRowAt(index, { thinking: v as ThinkingLevelChoice })}
                          >
                            <SelectTrigger className="h-9 w-full text-sm">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent position="popper" sideOffset={6}>
                              <SelectItem value="off">关闭</SelectItem>
                              <SelectItem value="low">低</SelectItem>
                              <SelectItem value="medium">中</SelectItem>
                              <SelectItem value="high">高</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                        <div>
                          <div className="mb-1.5 flex items-center gap-1">
                            <Label className="text-xs">温度 (0~2)</Label>
                            <HelpTip text="留空使用服务商默认值。" />
                          </div>
                          <Input
                            value={row.temperature}
                            onChange={(e) => patchRowAt(index, { temperature: e.target.value.replace(/[^\d.]/g, '') })}
                            placeholder="默认"
                            inputMode="decimal"
                            className="h-9 text-sm"
                          />
                        </div>
                        <div>
                          <div className="mb-1.5 flex items-center gap-1">
                            <Label className="text-xs">回复上限</Label>
                            <HelpTip text="单次最大输出 tokens，留空默认 8192。" />
                          </div>
                          <Input
                            value={row.maxTokens}
                            onChange={(e) => patchRowAt(index, { maxTokens: e.target.value.replace(/[^\d]/g, '') })}
                            placeholder="8192"
                            inputMode="numeric"
                            className="h-9 text-sm"
                          />
                        </div>
                      </div>
                      <label className="flex items-center justify-between rounded-lg border px-3 py-2.5 text-sm">
                        <span className="flex items-center gap-1.5">
                          支持识图（多模态）
                          <HelpTip text="开启后，发给导演的图片附件会直接进入模型上下文。" />
                        </span>
                        <Switch checked={row.vision} onCheckedChange={(v) => patchRowAt(index, { vision: v })} />
                      </label>
                      <DialogFooter>
                        <DialogClose asChild>
                          <Button size="sm">完成</Button>
                        </DialogClose>
                      </DialogFooter>
                    </DialogContent>
                  </Dialog>
                </div>
              )
            })}
          </div>
        )}
      </div>

      </div>
      </div>

      {/* 固定底栏：独立于滚动区，绝不穿帮遮挡 */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-t bg-background px-6 py-3">
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={testingAll || models.every((r) => !r.id.trim())}
            onClick={() => void testAllRows()}
          >
            {testingAll ? <Loader2 className="size-3.5 animate-spin" /> : <Zap className="size-3.5" />}
            测试全部
          </Button>
          {connection && (
            <Button
              variant="ghost"
              size="sm"
              className="text-destructive hover:text-destructive"
              onClick={() => onDelete(connection)}
            >
              <Trash2 className="size-3.5" />
              删除
            </Button>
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

      <ModelPickerDialog
        open={pickerMode !== null}
        mode={pickerMode ?? 'catalog'}
        remoteModels={remoteModels}
        onOpenChange={(open) => !open && setPickerMode(null)}
        providerId={providerId}
        providerLabel={def?.label ?? providerId}
        picked={models.map((row) => row.id)}
        onPick={(ids) => addModels(ids)}
      />
    </div>
  )
}

function FieldControl({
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
        type="number"
        className="h-9 text-sm"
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
          type={show ? 'text' : 'password'}
          className="h-9 pr-9 text-sm"
          value={String(value ?? '')}
          placeholder={secretSaved ? '已保存，留空保持不变' : field.placeholder}
          onChange={(e) => onChange(e.target.value)}
        />
        <button
          type="button"
          aria-label={show ? '隐藏密钥' : '显示密钥'}
          onClick={() => setShow((prev) => !prev)}
          className="absolute top-1/2 right-2.5 -translate-y-1/2 text-muted-foreground hover:text-foreground"
        >
          {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
        </button>
      </div>
    )
  }
  return (
    <Input
      type="text"
      className="h-9 text-sm"
      value={String(value ?? '')}
      placeholder={field.placeholder}
      onChange={(e) => onChange(e.target.value)}
    />
  )
}

function ModelPickerDialog({
  open,
  mode,
  remoteModels,
  onOpenChange,
  providerId,
  providerLabel,
  picked,
  onPick
}: {
  open: boolean
  mode: 'catalog' | 'remote'
  remoteModels: string[]
  onOpenChange: (open: boolean) => void
  providerId: string
  providerLabel: string
  picked: string[]
  onPick: (ids: string[]) => void
}) {
  const [available, setAvailable] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const [keyword, setKeyword] = useState('')

  useEffect(() => {
    if (!open) return
    setKeyword('')
    if (mode === 'remote') {
      setAvailable(remoteModels)
      setLoading(false)
      return
    }
    setLoading(true)
    window.api.providers
      .models(providerId)
      .then(setAvailable)
      .catch(() => setAvailable([]))
      .finally(() => setLoading(false))
  }, [open, mode, providerId, remoteModels])

  const filtered = available.filter((id) => id.toLowerCase().includes(keyword.trim().toLowerCase()))
  const typed = keyword.trim()

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[70vh] flex-col overflow-hidden sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="text-base">
            {mode === 'remote' ? `线上可用模型（${available.length}）` : `推荐模型 · ${providerLabel}`}
          </DialogTitle>
        </DialogHeader>

        <Input
          className="h-9 text-sm"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          placeholder="搜索或直接输入模型 ID"
        />

        <div className="flex min-h-32 flex-1 flex-col gap-1 overflow-y-auto">
          {typed && !available.includes(typed) && (
            <button
              type="button"
              className="flex items-center justify-between gap-2 rounded-lg border border-dashed px-3 py-2 text-left text-sm hover:bg-muted/60"
              onClick={() => {
                onPick([typed])
                setKeyword('')
              }}
            >
              <span className="min-w-0 truncate">添加「{typed}」</span>
              <Plus className="size-4 shrink-0" />
            </button>
          )}
          {loading ? (
            <p className="py-6 text-center text-sm text-muted-foreground">读取中…</p>
          ) : filtered.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">没有匹配的模型，可直接输入添加</p>
          ) : (
            filtered.map((id) => {
              const added = picked.includes(id)
              return (
                <button
                  key={id}
                  type="button"
                  disabled={added}
                  className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-sm hover:bg-muted/60 disabled:opacity-50"
                  onClick={() => onPick([id])}
                >
                  <span className="min-w-0 truncate font-mono text-xs">{id}</span>
                  {added ? (
                    <span className="shrink-0 text-xs text-muted-foreground">已添加</span>
                  ) : (
                    <Plus className="size-4 shrink-0" />
                  )}
                </button>
              )
            })
          )}
        </div>

        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

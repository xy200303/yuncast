import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AudioLines,
  ChevronLeft,
  ChevronRight,
  FileAudio,
  HelpCircle,
  Link2,
  Loader2,
  Mic,
  Pencil,
  Play,
  RefreshCw,
  Search,
  Settings,
  Square,
  Trash2,
  TriangleAlert,
  Upload,
  X
} from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Checkbox } from '@/components/ui/checkbox'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ProviderIcon } from '@/components/ProviderIcon'
import { cn } from '@/lib/utils'
import { AssetStaleBanner } from './AssetStaleBanner'
import { cloneVoiceHint, flattenModelCatalog, type CatalogModel } from '@/lib/voice'
import { useAppStore } from '../stores/useAppStore'
import { useDataRefresh } from '../lib/useDataRefresh'
import { TTS_PROVIDER_SHORT, type TtsProvider, type VoiceRecord, type VoiceUsage } from '../../../shared/types'

/** 只显示文件名：分隔符按字符码判断（92=\ 47=/），省得在字符串与正则里跟反斜杠较劲 */
function fileNameOf(path: string): string {
  let cut = -1
  for (let i = path.length - 1; i >= 0; i -= 1) {
    const code = path.charCodeAt(i)
    if (code === 92 || code === 47) {
      cut = i
      break
    }
  }
  return cut >= 0 ? path.slice(cut + 1) : path
}

function formatTime(ts: number): string {
  return new Date(ts).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

/** 音色库：克隆音色的管理、试听与引用关系。
 *  克隆在服务商侧异步训练，本页接收广播更新状态。克隆音色绑定「它克隆时那条接入 + 目标模型」
 *  （不可跨模型），合成时按这个绑定路由。音色的入口统一在人设卡/节目，这里没有「默认音色」。 */
const SYSTEM_PAGE_SIZE = 24

export function VoicesPage() {
  const voices = useAppStore((s) => s.voices)
  const ttsConnections = useAppStore((s) => s.ttsConnections)
  const ttsProviders = useAppStore((s) => s.ttsProviders)
  const remoteVoicesByConn = useAppStore((s) => s.remoteVoicesByConn)
  const fetchRemoteVoices = useAppStore((s) => s.fetchRemoteVoices)
  const openSettings = useAppStore((s) => s.openSettings)
  const catalog = flattenModelCatalog(ttsProviders)
  const [tab, setTab] = useState<'system' | 'clone'>('system')
  const [search, setSearch] = useState('')
  const [connectionFilter, setConnectionFilter] = useState('all')
  const [modelFilter, setModelFilter] = useState('all')
  const [page, setPage] = useState(1)
  const [syncingRemote, setSyncingRemote] = useState(false)
  /** 试听失败过的系统音色记录（实时标记可能已下线/无权限的音色） */
  const [failedSystem, setFailedSystem] = useState<Record<string, string>>({})
  const [adding, setAdding] = useState(false)
  const [addSession, setAddSession] = useState(0)
  const [deleting, setDeleting] = useState<VoiceRecord | null>(null)
  const [renaming, setRenaming] = useState<VoiceRecord | null>(null)
  const [usages, setUsages] = useState<Record<string, VoiceUsage>>({})
  const [previewing, setPreviewing] = useState('')

  const reload = () => void window.api.voice.list().then(useAppStore.getState().setVoices)

  useEffect(reload, [])
  useDataRefresh(['voices'], () => reload())

  useEffect(() => {
    let cancelled = false
    void Promise.all(
      voices.map(async (voice) => [voice.id, await window.api.voice.usage(voice.id)] as const)
    ).then((entries) => {
      if (!cancelled) setUsages(Object.fromEntries(entries))
    })
    return () => {
      cancelled = true
    }
  }, [voices])

  const shown = voices.filter(
    (voice) => connectionFilter === 'all' || voice.connectionId === connectionFilter
  )

  // 系统/云端音色（支持动态拉取的服务商优先使用远端实时拉取结果，避免硬编码过期）
  const readyConnections = useMemo(
    () => ttsConnections.filter((c) => c.usableModels.length > 0),
    [ttsConnections]
  )
  const dynamicConnections = useMemo(
    () =>
      readyConnections.filter((conn) =>
        ttsProviders.find((p) => p.id === conn.providerId)?.supportsDynamicVoices
      ),
    [readyConnections, ttsProviders]
  )

  // 进入音色库时，自动为支持实时拉取的服务商（MiniMax / Fish Audio / ElevenLabs）同步一次云端音色
  useEffect(() => {
    const missing = dynamicConnections.filter((conn) => !(conn.id in remoteVoicesByConn))
    if (missing.length === 0) return
    let alive = true
    setSyncingRemote(true)
    void Promise.all(missing.map((conn) => fetchRemoteVoices(conn.id))).finally(() => {
      if (alive) setSyncingRemote(false)
    })
    return () => {
      alive = false
    }
  }, [dynamicConnections, remoteVoicesByConn, fetchRemoteVoices])

  const syncAllRemote = async (): Promise<void> => {
    if (syncingRemote) return
    const targets = dynamicConnections.filter(
      (conn) => connectionFilter === 'all' || conn.id === connectionFilter
    )
    if (targets.length === 0) {
      reload()
      return
    }
    setSyncingRemote(true)
    try {
      const results = await Promise.all(
        targets.map((conn) => fetchRemoteVoices(conn.id, search.trim() || undefined))
      )
      const total = results.reduce((sum, r) => sum + (r.ok ? r.voices.length : 0), 0)
      const firstErr = results.find((r) => !r.ok)?.error
      if (firstErr) toast.error('部分云端音色同步失败', { description: firstErr })
      else toast.success(`已同步 ${total} 个云端最新音色`)
    } finally {
      setSyncingRemote(false)
    }
  }

  const availableModels = useMemo(() => {
    const map = new Map<string, string>()
    for (const conn of readyConnections) {
      if (connectionFilter !== 'all' && conn.id !== connectionFilter) continue
      const provider = ttsProviders.find((p) => p.id === conn.providerId)
      if (!provider) continue
      const hasRemote = (remoteVoicesByConn[conn.id]?.length ?? 0) > 0
      for (const modelId of conn.usableModels) {
        const spec = provider.models.find((m) => m.id === modelId)
        if (spec && (hasRemote || (spec.voices?.length ?? 0) > 0) && !map.has(modelId)) {
          map.set(modelId, spec.label)
        }
      }
    }
    return [...map.entries()].map(([id, label]) => ({ id, label }))
  }, [readyConnections, connectionFilter, ttsProviders, remoteVoicesByConn])

  const systemVoices = useMemo(() => {
    const q = search.trim().toLowerCase()
    const list: {
      key: string
      connectionId: string
      connectionName: string
      providerId: TtsProvider
      modelId: string
      modelLabel: string
      groupLabel: string
      id: string
      name: string
      desc?: string
      dynamic?: boolean
    }[] = []
    for (const conn of readyConnections) {
      if (connectionFilter !== 'all' && conn.id !== connectionFilter) continue
      const provider = ttsProviders.find((p) => p.id === conn.providerId)
      if (!provider) continue
      const remoteList = remoteVoicesByConn[conn.id]
      if (provider.supportsDynamicVoices && remoteList && remoteList.length > 0) {
        const targetModelId =
          modelFilter !== 'all' && conn.usableModels.includes(modelFilter)
            ? modelFilter
            : conn.usableModels[0]
        if (modelFilter !== 'all' && !conn.usableModels.includes(modelFilter)) continue
        const spec = provider.models.find((m) => m.id === targetModelId)
        for (const v of remoteList) {
          if (
            q &&
            !v.name.toLowerCase().includes(q) &&
            !v.id.toLowerCase().includes(q) &&
            !(v.desc ?? '').toLowerCase().includes(q) &&
            !(v.group ?? '').toLowerCase().includes(q)
          ) {
            continue
          }
          list.push({
            key: `remote:${conn.id}:${targetModelId}:${v.id}`,
            connectionId: conn.id,
            connectionName: conn.name,
            providerId: conn.providerId,
            modelId: targetModelId,
            modelLabel: spec?.label ?? targetModelId,
            groupLabel: v.group || '云端实时',
            id: v.id,
            name: v.name,
            desc: v.desc,
            dynamic: true
          })
        }
        continue
      }
      for (const modelId of conn.usableModels) {
        if (modelFilter !== 'all' && modelId !== modelFilter) continue
        const spec = provider.models.find((m) => m.id === modelId)
        if (!spec) continue
        for (const group of spec.voices ?? []) {
          for (const v of group.voices) {
            if (
              q &&
              !v.name.toLowerCase().includes(q) &&
              !v.id.toLowerCase().includes(q) &&
              !(v.desc ?? '').toLowerCase().includes(q) &&
              !spec.label.toLowerCase().includes(q)
            ) {
              continue
            }
            list.push({
              key: `${conn.id}:${modelId}:${v.id}`,
              connectionId: conn.id,
              connectionName: conn.name,
              providerId: conn.providerId,
              modelId,
              modelLabel: spec.label,
              groupLabel: group.label,
              id: v.id,
              name: v.name,
              desc: v.desc
            })
          }
        }
      }
    }
    return list
  }, [readyConnections, connectionFilter, modelFilter, ttsProviders, remoteVoicesByConn, search])

  const totalPages = Math.max(1, Math.ceil(systemVoices.length / SYSTEM_PAGE_SIZE))
  const currentPage = Math.min(page, totalPages)
  const pagedSystemVoices = useMemo(
    () => systemVoices.slice((currentPage - 1) * SYSTEM_PAGE_SIZE, currentPage * SYSTEM_PAGE_SIZE),
    [systemVoices, currentPage]
  )

  useEffect(() => {
    setPage(1)
  }, [search, connectionFilter, modelFilter])

  const preview = (voice: VoiceRecord) => {
    if (previewing) return
    setPreviewing(voice.id)
    void window.api.voice
      .preview(voice.id)
      .then((result) => {
        if (!result.ok) toast.error('试听失败', { description: result.error })
      })
      .catch((error: unknown) => {
        toast.error('试听失败', { description: error instanceof Error ? error.message : String(error) })
      })
      .finally(() => setPreviewing(''))
  }

  const previewSystem = (item: (typeof systemVoices)[number]) => {
    if (previewing) return
    setPreviewing(item.key)
    void window.api.tts
      .test({ connectionId: item.connectionId, model: item.modelId, voice: item.id })
      .then((result) => {
        if (!result.ok) {
          const err = result.error || '试听失败'
          setFailedSystem((prev) => ({ ...prev, [item.key]: err }))
          toast.error('试听失败', { description: err })
        } else {
          setFailedSystem((prev) => {
            if (!(item.key in prev)) return prev
            const next = { ...prev }
            delete next[item.key]
            return next
          })
        }
      })
      .catch((error: unknown) => {
        const err = error instanceof Error ? error.message : String(error)
        setFailedSystem((prev) => ({ ...prev, [item.key]: err }))
        toast.error('试听失败', { description: err })
      })
      .finally(() => setPreviewing(''))
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <AssetStaleBanner />
      <header className="flex h-11 shrink-0 items-center gap-2 border-b px-4">
        <AudioLines className="size-4 shrink-0 text-primary" />
        <h1 className="shrink-0 text-[13.5px] font-semibold">声音库</h1>

        {/* 单行切换：系统音色 / 主播声音（复刻） */}
        <div className="ml-2 inline-flex rounded-lg bg-muted/60 p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setTab('clone')}
            className={cn(
              'rounded-md px-2.5 py-1 transition-colors',
              tab === 'clone'
                ? 'bg-background font-medium text-foreground shadow-2xs'
                : 'text-muted-foreground hover:text-foreground'
            )}
          >
            主播声音 · {voices.length}
          </button>
          <button
            type="button"
            onClick={() => setTab('system')}
            className={cn(
              'rounded-md px-2.5 py-1 transition-colors',
              tab === 'system'
                ? 'bg-background font-medium text-foreground shadow-2xs'
                : 'text-muted-foreground hover:text-foreground'
            )}
          >
            系统音色 · {systemVoices.length}
          </button>
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-2">
          {tab === 'system' && readyConnections.length > 0 && (
            <>
              <div className="relative">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="搜索音色名或风格…"
                  className="h-7 w-40 pl-8 text-xs"
                />
              </div>
              {availableModels.length > 1 && (
                <Select value={modelFilter} onValueChange={setModelFilter}>
                  <SelectTrigger className="h-7 w-40 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">全部模型</SelectItem>
                    {availableModels.map((m) => (
                      <SelectItem key={m.id} value={m.id}>
                        {m.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </>
          )}
          {ttsConnections.length > 0 && (
            <Select
              value={connectionFilter}
              onValueChange={(v) => {
                setConnectionFilter(v)
                setModelFilter('all')
              }}
            >
              <SelectTrigger className="h-7 w-40 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部语音服务</SelectItem>
                {ttsConnections.map((connection) => (
                  <SelectItem key={connection.id} value={connection.id}>
                    {TTS_PROVIDER_SHORT[connection.providerId]} · {connection.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <Button
            variant="ghost"
            size="icon-sm"
            className="size-7"
            disabled={syncingRemote}
            title={dynamicConnections.length > 0 ? '刷新音色库并从云端同步最新音色' : '刷新音色库'}
            onClick={() => {
              reload()
              if (tab === 'system' && dynamicConnections.length > 0) void syncAllRemote()
            }}
          >
            {syncingRemote ? <Loader2 className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
          </Button>
          <Button
            size="sm"
            className="h-7 text-xs"
            onClick={() => {
              setTab('clone')
              setAddSession((n) => n + 1)
              setAdding(true)
            }}
          >
            <Mic className="size-3.5" />
            克隆新音色
          </Button>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-auto p-4">
        {tab === 'system' ? (
          readyConnections.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed py-14 text-center">
              <AudioLines className="size-8 text-muted-foreground/50" strokeWidth={1.25} />
              <div className="space-y-1">
                <p className="text-sm font-medium">尚未配置语音合成服务</p>
                <p className="text-xs text-muted-foreground">接入阿里云百炼或火山引擎后，即可浏览并试听全部内置系统音色</p>
              </div>
              <Button size="sm" onClick={() => openSettings('tts')}>
                <Settings className="size-3.5" />
                去配置语音服务
              </Button>
            </div>
          ) : systemVoices.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">没有匹配的系统音色</p>
          ) : (
            <div className="flex flex-col gap-4">
              <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 xl:grid-cols-3">
                {pagedSystemVoices.map((item) => {
                  const err = failedSystem[item.key]
                  return (
                    <div
                      key={item.key}
                      className={cn(
                        'flex items-start gap-3 rounded-xl border bg-card px-3.5 py-3 transition-colors hover:bg-muted/20',
                        err && 'border-amber-500/40 bg-amber-500/[0.04]'
                      )}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-[13.5px] font-medium">{item.name}</span>
                          <Badge variant="outline" className="h-5 gap-1 px-1.5 text-[10.5px]">
                            <ProviderIcon providerId={item.providerId} size="sm" />
                            {TTS_PROVIDER_SHORT[item.providerId]}
                          </Badge>
                        </div>
                        <p className="mt-1 truncate text-[11.5px] text-muted-foreground">
                          {item.modelLabel} · {item.groupLabel}
                        </p>
                        {err ? (
                          <p className="mt-1 flex items-center gap-1 truncate text-[11px] text-amber-700 dark:text-amber-400" title={err}>
                            <TriangleAlert className="size-3 shrink-0" />
                            <span className="truncate">{err}</span>
                          </p>
                        ) : item.desc ? (
                          <p className="mt-1 line-clamp-1 text-[11.5px] text-muted-foreground/80" title={item.desc}>
                            {item.desc}
                          </p>
                        ) : null}
                      </div>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 shrink-0 gap-1 px-2.5 text-xs"
                        disabled={previewing !== ''}
                        onClick={() => previewSystem(item)}
                      >
                        {previewing === item.key ? <Loader2 className="size-3 animate-spin" /> : <Play className="size-3" />}
                        试听
                      </Button>
                    </div>
                  )
                })}
              </div>

              {/* 分页条 */}
              {totalPages > 1 && (
                <div className="flex items-center justify-between border-t pt-3 text-xs text-muted-foreground">
                  <span>
                    第 {(currentPage - 1) * SYSTEM_PAGE_SIZE + 1}–
                    {Math.min(currentPage * SYSTEM_PAGE_SIZE, systemVoices.length)} 个，共 {systemVoices.length} 个音色
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 px-2 text-xs"
                      disabled={currentPage <= 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                    >
                      <ChevronLeft className="size-3.5" />
                      上一页
                    </Button>
                    <span className="px-2 tabular-nums text-foreground">
                      {currentPage} / {totalPages}
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 px-2 text-xs"
                      disabled={currentPage >= totalPages}
                      onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    >
                      下一页
                      <ChevronRight className="size-3.5" />
                    </Button>
                  </div>
                </div>
              )}
            </div>
          )
        ) : voices.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed py-14 text-center text-muted-foreground">
            <AudioLines className="size-8 opacity-50" strokeWidth={1.25} />
            <div className="space-y-1">
              <p className="text-sm font-medium text-foreground">还没有克隆音色</p>
              <p className="text-xs">上传或录制一段 10~30 秒清晰人声，即可复刻专属主播音色</p>
            </div>
            <Button
              size="sm"
              onClick={() => {
                setAddSession((n) => n + 1)
                setAdding(true)
              }}
            >
              <Mic className="size-3.5" />
              克隆新音色
            </Button>
          </div>
        ) : shown.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">
            这条服务接入下还没有克隆音色
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {shown.map((voice) => {
              const connection = ttsConnections.find((item) => item.id === voice.connectionId)
              const owner = TTS_PROVIDER_SHORT[voice.provider]
              const spec = catalog.find(
                (entry) => entry.provider === voice.provider && entry.model.id === voice.model
              )
              const hint = cloneVoiceHint(voice, ttsConnections)
              const usage = usages[voice.id]
              return (
                <div key={voice.id} className="flex flex-col gap-2 rounded-lg border bg-card px-4 py-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="min-w-0 truncate text-sm font-medium">{voice.name}</span>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Badge variant="outline" className="gap-1">
                        <ProviderIcon providerId={voice.provider} size="sm" />
                        {owner}
                      </Badge>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {voice.status === 'training' && (
                      <Badge variant="outline" className="gap-1">
                        <Loader2 className="size-3 animate-spin" />
                        训练中
                      </Badge>
                    )}
                    {voice.status === 'ready' && <Badge variant="secondary">就绪</Badge>}
                    {voice.status === 'failed' && <Badge variant="destructive">失败</Badge>}
                    <span className="text-xs text-muted-foreground">{formatTime(voice.createdAt)}</span>
                  </div>

                  {voice.voiceType && (
                    <button
                      type="button"
                      className="self-start truncate text-[11px] text-muted-foreground/70 underline-offset-2 hover:underline"
                      title={`复制音色标识：${voice.voiceType}`}
                      onClick={() => {
                        void navigator.clipboard
                          .writeText(voice.voiceType)
                          .then(() => toast.success('音色标识已复制'))
                          .catch(() => toast.error('复制失败'))
                      }}
                    >
                      标识 {voice.voiceType.length > 18 ? `${voice.voiceType.slice(0, 18)}…` : voice.voiceType}（点按复制）
                    </button>
                  )}
                  <p className="break-words text-[13px] text-muted-foreground" title={voice.model}>
                    模型 {spec?.model.label ?? (voice.model || '—')}
                    {connection ? ` · 接入「${connection.name}」` : ''}
                  </p>
                  {voice.instruction && (
                    <p className="truncate text-xs text-muted-foreground" title={voice.instruction}>
                      风格：{voice.instruction}
                    </p>
                  )}
                  {voice.status === 'failed' && voice.error && (
                    <p className="text-[13px] text-destructive">{voice.error}</p>
                  )}
                  <p className="text-[13px] text-muted-foreground">
                    {usage ? usageSummary(usage) : '统计引用关系…'}
                  </p>
                  {hint.hint && (
                    <p className={cn('text-[13px]', hint.ok ? 'text-muted-foreground' : 'text-destructive')}>
                      {hint.hint}
                    </p>
                  )}

                  <div className="mt-auto flex flex-wrap justify-end gap-1.5 pt-1">
                    {voice.samplePath && (
                      <Button
                        size="sm"
                        variant="ghost"
                        title="播放录制/上传的原始样本，与复刻效果做 AB 对比"
                        onClick={() => {
                          void window.api.audio.playFile(voice.samplePath).then((res) => {
                            if (!res.ok) toast.error('原声样本播放失败', { description: res.error })
                          })
                        }}
                      >
                        <FileAudio className="size-3.5" />
                        听原声
                      </Button>
                    )}
                    {voice.status === 'ready' && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={previewing !== ''}
                        title="用这个复刻声音合成一句试听（可与原声 AB 对比）"
                        onClick={() => preview(voice)}
                      >
                        {previewing === voice.id ? <Loader2 className="animate-spin" /> : <Play />}
                        听复刻
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      title="编辑（名称 / 风格指令）"
                      onClick={() => setRenaming(voice)}
                    >
                      <Pencil />
                    </Button>
                    <Button variant="ghost" size="icon-sm" title="删除" onClick={() => setDeleting(voice)}>
                      <Trash2 />
                    </Button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* key 换一个就整块重挂载：表单草稿自然回到初始值，不用在 effect 里按 open 逐个重置状态 */}
      <NewVoiceDialog key={addSession} open={adding} onOpenChange={setAdding} onDone={reload} />

      {/* 同理按音色 id 重挂载：换一个音色就是一份新草稿，同一音色内的重渲染不会冲掉已经输入的内容 */}
      <RenameVoiceDialog
        key={renaming?.id ?? 'closed'}
        voice={renaming}
        onOpenChange={(open) => !open && setRenaming(null)}
        onDone={reload}
      />

      <Dialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>删除音色</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            确认删除「{deleting?.name}」？样本文件会一并删除，平台侧的复刻音色需要在服务商控制台单独清理。
          </p>
          {deleting && usages[deleting.id] && usageCount(usages[deleting.id]) > 0 && (
            <div className="rounded-lg border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs">
              <p className="mb-1 text-[13px] text-destructive">这个音色正在被使用，删掉后这些地方会指向不存在的音色：</p>
              {usages[deleting.id].sessions.map((item) => (
                <p key={item.id}>「{item.programName}」最近一次本场配置里</p>
              ))}
              {usages[deleting.id].draftUnitCount > 0 && (
                <p>
                  话术库 {usages[deleting.id].draftUnitCount} 条
                  {usages[deleting.id].draftUnitSamples[0]
                    ? `（例如：${usages[deleting.id].draftUnitSamples[0].text.slice(0, 20)}…）`
                    : ''}
                </p>
              )}
            </div>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDeleting(null)}>
              取消
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                const target = deleting
                setDeleting(null)
                if (!target) return
                void window.api.voice.remove(target.id).then((r) => {
                  if (r.ok) {
                    toast.success('已删除')
                    reload()
                  } else toast.error('删除失败', { description: r.error })
                })
              }}
            >
              删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

/** 「被 2 场本场配置 · 12 条话术使用」 */
function usageSummary(usage: VoiceUsage): string {
  const parts: string[] = []
  if (usage.sessions.length) parts.push(`${usage.sessions.length} 场本场配置`)
  if (usage.draftUnitCount) parts.push(`${usage.draftUnitCount} 条话术`)
  return parts.length > 0 ? `被 ${parts.join(' · ')}使用` : '还没被本场配置 / 话术使用'
}

function usageCount(usage: VoiceUsage): number {
  return usage.sessions.length + usage.draftUnitCount
}

function VoiceHelpTip({ text }: { text: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          tabIndex={-1}
          className="inline-flex size-4 items-center justify-center rounded-full text-muted-foreground/70 hover:text-foreground"
        >
          <HelpCircle className="size-3.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-72 text-[11.5px] leading-relaxed">
        {text}
      </TooltipContent>
    </Tooltip>
  )
}

/** 编辑音色（显示名 + 风格指令；复刻标识与绑定不动） */
function RenameVoiceDialog({
  voice,
  onOpenChange,
  onDone
}: {
  voice: VoiceRecord | null
  onOpenChange: (open: boolean) => void
  onDone: () => void
}) {
  const [name, setName] = useState(voice?.name ?? '')
  const [instruction, setInstruction] = useState(voice?.instruction ?? '')
  const [busy, setBusy] = useState(false)

  const submit = () => {
    if (!voice || busy || !name.trim()) return
    setBusy(true)
    void window.api.voice
      .update(voice.id, { name, instruction: instruction.trim() })
      .then((r) => {
        if (r.ok) {
          toast.success('已保存')
          onOpenChange(false)
          onDone()
        } else toast.error('保存失败', { description: r.error })
      })
      .finally(() => setBusy(false))
  }

  return (
    <Dialog open={voice !== null} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle className="text-[15px]">编辑音色</DialogTitle>
        </DialogHeader>
        <div className="flex min-w-0 flex-col gap-3.5">
          <div className="space-y-1.5">
            <Label className="text-xs font-medium text-foreground/80">音色名称</Label>
            <Input
              className="h-9"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="如：店主本人 / 小助理"
              autoFocus
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) submit()
              }}
            />
          </div>
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5">
              <Label className="text-xs font-medium text-foreground/80">默认说话风格（选填）</Label>
              <VoiceHelpTip text="≤100 字，仅阿里云百炼音色生效；节目或单条卡片可单独覆盖" />
            </div>
            <Input
              className="h-9"
              value={instruction}
              onChange={(e) => setInstruction(e.target.value)}
              maxLength={100}
              placeholder="如：自然亲切、语速适中"
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button disabled={busy || !name.trim()} onClick={submit}>
            {busy ? '保存中…' : '保存'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** 克隆新音色：简洁分区表单（服务与模型 / 名称与风格 / 样本采集 / 授权提交） */
function NewVoiceDialog({
  open,
  onOpenChange,
  onDone
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onDone: () => void
}) {
  const ttsConnections = useAppStore((s) => s.ttsConnections)
  const ttsProviders = useAppStore((s) => s.ttsProviders)
  const fetchRemoteVoices = useAppStore((s) => s.fetchRemoteVoices)
  const openSettings = useAppStore((s) => s.openSettings)
  const catalog = flattenModelCatalog(ttsProviders)
  const readyConnections = ttsConnections.filter((item) => item.ready)
  const [connectionId, setConnectionId] = useState(readyConnections[0]?.id ?? '')
  const [model, setModel] = useState('')
  const [name, setName] = useState('')
  const [instruction, setInstruction] = useState('')
  const [samplePath, setSamplePath] = useState('')
  const [sampleUrl, setSampleUrl] = useState('')
  const [uploading, setUploading] = useState(false)
  const [uploadInfo, setUploadInfo] = useState('')
  const [authorized, setAuthorized] = useState(false)
  const [busy, setBusy] = useState(false)
  const [recording, setRecording] = useState(false)
  const [seconds, setSeconds] = useState(0)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)

  const connection = readyConnections.find((item) => item.id === connectionId) ?? readyConnections[0]
  const provider = connection?.providerId ?? 'volcano'
  const cloneTargets = (connection?.models ?? [])
    .map((item) =>
      catalog.find((entry) => entry.provider === connection?.providerId && entry.model.id === item.id)
    )
    .filter((entry): entry is CatalogModel => Boolean(entry?.model.cloneTarget))

  useEffect(() => {
    if (!cloneTargets.some((entry) => entry.model.id === model)) {
      setModel(cloneTargets[0]?.model.id ?? '')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectionId, open])

  const pickFile = async () => {
    const path = await window.api.dialog.pickFile('音频或视频文件', ['mp3', 'wav', 'm4a', 'mp4', 'flac', 'ogg', 'webm', 'mov'])
    if (path) {
      setSamplePath(path)
      setUploadInfo('')
      if (!name.trim()) {
        const base = fileNameOf(path).replace(/\.[^.]+$/, '')
        if (base) setName(base.slice(0, 20))
      }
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
          const result = await window.api.voice.uploadSample(new Uint8Array(buf), 'webm')
          if (result.ok) {
            setSamplePath(result.path)
            setUploadInfo('')
            toast.success('录音已保存')
          } else {
            toast.error('录音保存失败', { description: result.error })
          }
        })
      }
      recorder.start()
      recorderRef.current = recorder
      setRecording(true)
      setSeconds(0)
      timerRef.current = setInterval(() => setSeconds((s) => s + 1), 1000)
    } catch (error) {
      toast.error('无法访问麦克风', { description: error instanceof Error ? error.message : String(error) })
    }
  }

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

  const close = () => {
    stopRecording()
    onOpenChange(false)
  }

  const uploadSample = async () => {
    if (!samplePath || uploading) return
    setUploading(true)
    setUploadInfo('')
    try {
      const result = await window.api.voice.uploadTemp(samplePath)
      if (result.ok && result.url) {
        setSampleUrl(result.url)
        setUploadInfo(
          `已生成临时直链（${result.expiresIn ?? '短期'}有效${result.converted ? '，已自动转 MP3' : ''}）`
        )
      } else {
        toast.error('上传失败', { description: result.error })
      }
    } finally {
      setUploading(false)
    }
  }

  const submit = () => {
    if (busy) return
    if (!connection) {
      toast.warning('还没有可用的语音服务：请先到设置 → 语音合成添加')
      return
    }
    if (!model) {
      toast.warning('当前服务未启用可复刻的模型', { description: '请先在语音设置里勾选支持克隆的模型' })
      return
    }
    if (!name.trim()) {
      toast.warning('先给音色起个名字')
      return
    }
    if (provider !== 'bailian' && !samplePath) {
      toast.warning('请先选择或录制样本音频')
      return
    }
    if (provider === 'bailian' && !sampleUrl.trim() && !samplePath) {
      toast.warning('请先选择本地样本音频，或粘贴公网音频地址')
      return
    }
    setBusy(true)
    void window.api.voice
      .clone({
        name,
        samplePath: samplePath || undefined,
        sampleUrl: sampleUrl.trim() || undefined,
        authorized,
        connectionId: connection.id,
        model,
        instruction: instruction.trim() || undefined
      })
      .then((result) => {
        if (result.ok) {
          const isReady = result.voice?.status === 'ready'
          toast.success(
            isReady ? '声音克隆已完成，立即可用' : '克隆任务已提交',
            { description: isReady ? `已加入音色库：${result.voice?.name ?? name}` : '完成后音色卡片会自动变为「就绪」' }
          )
          if (provider === 'minimax' || provider === 'fish' || provider === 'elevenlabs') {
            void fetchRemoteVoices(connection.id)
          }
          close()
          onDone()
        } else {
          toast.error('提交失败', { description: result.error })
        }
      })
      .finally(() => setBusy(false))
  }

  const selectedTarget = cloneTargets.find((entry) => entry.model.id === model) ?? cloneTargets[0]
  const supportsCloneInstruction = Boolean(selectedTarget?.model.instruction)

  const sampleRuleTip =
    provider === 'volcano'
      ? model === 'seed-icl-3.0'
        ? '火山声音复刻 3.0 要求 10–60 秒清晰人声（≤10MB，无背景音乐），复刻后支持 100+ 语种跨语种合成与情感标签。首次正式合成激活计费，请先确认试听效果。'
        : '火山声音复刻 2.0 要求 14–30 秒清晰单声道人声（无背景音乐）。提交后异步训练，首次正式合成转正计费（¥130/音色），7 天未正式调用会清理。'
      : provider === 'minimax'
        ? 'MiniMax 支持本地样本直传、秒级同步复刻（10 秒–5 分钟清晰人声）。创建免费，首次合成时按官方标准扣 ¥9.9/音色，7 天未使用会自动清理。'
        : provider === 'fish'
          ? 'Fish Audio 支持本地样本直传即时克隆（10–30 秒清晰人声最佳），默认创建为账号私有（private）模型，秒级就绪。'
          : provider === 'elevenlabs'
            ? 'ElevenLabs 即时声音克隆（IVC）支持本地样本直传（推荐 20–60 秒无伴奏人声），秒级返回专属音色 ID。'
            : '阿里云百炼建议 10–20 秒干净人声（≤60 秒，无背景音乐）。支持直接选择本地音频自动换链或手填 URL，复刻免费且即时生效。'

  const canSubmit =
    !busy &&
    Boolean(connection) &&
    Boolean(model) &&
    Boolean(name.trim()) &&
    authorized &&
    (provider === 'bailian' ? Boolean(sampleUrl.trim() || samplePath) : Boolean(samplePath))

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : close())}>
      <DialogContent className="flex max-h-[86vh] w-[540px] max-w-[94vw] flex-col gap-0 overflow-hidden p-0 sm:max-w-[540px]">
        <DialogHeader className="shrink-0 border-b px-6 pt-5 pb-3.5 pr-12">
          <DialogTitle className="text-[15px]">克隆新音色</DialogTitle>
          <p className="mt-0.5 text-[12px] text-muted-foreground">
            上传或录制一段清晰人声，复刻为专属主播音色
          </p>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5">
          {/* 1. 语音服务 + 目标模型（2 列紧凑并排） */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <div className="flex items-center gap-1">
                <Label className="text-xs font-medium text-foreground/80">语音服务</Label>
                <VoiceHelpTip text="克隆音色会绑定在所选服务接入与目标模型上，后续合成也走该接入" />
              </div>
              <Select value={connection?.id ?? ''} onValueChange={setConnectionId}>
                <SelectTrigger className="h-9 w-full">
                  <SelectValue placeholder="选择语音服务" />
                </SelectTrigger>
                <SelectContent>
                  {readyConnections.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      <span className="flex items-center gap-1.5">
                        <ProviderIcon providerId={item.providerId} size="sm" />
                        <span className="truncate">{item.name}</span>
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center gap-1">
                <Label className="text-xs font-medium text-foreground/80">目标模型</Label>
                <VoiceHelpTip text="复刻音色与目标模型一一绑定，创建后不可跨模型使用" />
              </div>
              <Select value={model} onValueChange={setModel} disabled={cloneTargets.length === 0}>
                <SelectTrigger className="h-9 w-full">
                  <SelectValue placeholder="选择克隆模型" />
                </SelectTrigger>
                <SelectContent>
                  {cloneTargets.map((entry) => (
                    <SelectItem key={entry.model.id} value={entry.model.id}>
                      {entry.model.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {(readyConnections.length === 0 || (connection && cloneTargets.length === 0)) && (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/30 bg-amber-500/[0.06] px-3 py-2 text-xs">
              <span className="text-amber-800 dark:text-amber-200">
                {readyConnections.length === 0
                  ? '尚未配置语音合成服务'
                  : '当前服务未勾选支持复刻的模型'}
              </span>
              <Button
                size="sm"
                variant="outline"
                className="h-7 shrink-0 text-xs"
                onClick={() => {
                  close()
                  openSettings('tts')
                }}
              >
                去语音设置
              </Button>
            </div>
          )}

          {/* 2. 音色名称 + 风格指令 */}
          <div className={cn('grid gap-3', supportsCloneInstruction ? 'grid-cols-2' : 'grid-cols-1')}>
            <div className="space-y-1.5">
              <Label className="text-xs font-medium text-foreground/80">音色名称</Label>
              <Input
                className="h-9"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="如：店主本人 / 小助理"
              />
            </div>

            {supportsCloneInstruction && (
              <div className="space-y-1.5">
                <div className="flex items-center gap-1">
                  <Label className="text-xs font-medium text-foreground/80">默认风格（选填）</Label>
                  <VoiceHelpTip text="≤100 字，克隆完成后随时可改；节目或单条卡片可单独覆盖" />
                </div>
                <Input
                  className="h-9"
                  value={instruction}
                  onChange={(e) => setInstruction(e.target.value)}
                  maxLength={100}
                  placeholder="如：自然亲切、语速轻快"
                />
              </div>
            )}
          </div>

          {/* 3. 声音样本卡片 */}
          <div className="space-y-3 rounded-xl border bg-muted/20 p-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-medium text-foreground/85">声音样本</span>
                <VoiceHelpTip text={sampleRuleTip} />
              </div>
              <span className="text-[11px] text-muted-foreground">
                {provider === 'volcano'
                  ? model === 'seed-icl-3.0'
                    ? '建议 10–60 秒清晰人声'
                    : '建议 14–30 秒清晰人声'
                  : '建议 10–20 秒无背景音人声'}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" size="sm" className="h-8 bg-background text-xs" onClick={() => void pickFile()}>
                <Upload className="size-3.5" />
                选择音频 / MP4
              </Button>
              <Button
                type="button"
                variant={recording ? 'destructive' : 'outline'}
                size="sm"
                className={cn('h-8 text-xs', !recording && 'bg-background')}
                onClick={() => (recording ? stopRecording() : void startRecording())}
              >
                {recording ? <Square className="size-3.5" /> : <Mic className="size-3.5" />}
                {recording ? `停止录音 · ${seconds}s` : '现场录音'}
              </Button>

              {samplePath ? (
                <div className="ml-auto flex max-w-[210px] items-center gap-1.5 rounded-md border bg-background px-2 py-1 text-xs">
                  <FileAudio className="size-3.5 shrink-0 text-primary" />
                  <span className="truncate text-foreground/85" title={samplePath}>
                    {fileNameOf(samplePath)}
                  </span>
                  <button
                    type="button"
                    className="shrink-0 text-muted-foreground hover:text-foreground"
                    title="移除样本"
                    onClick={() => {
                      setSamplePath('')
                      setUploadInfo('')
                    }}
                  >
                    <X className="size-3" />
                  </button>
                </div>
              ) : (
                <span className="ml-auto text-xs text-muted-foreground">未选择样本</span>
              )}
            </div>

            {samplePath && !/\.(mp3|wav|m4a)$/i.test(samplePath) && (
              <p className="text-[11px] text-amber-600">
                {/\.(mp4|mov|mkv)$/i.test(samplePath)
                  ? '已选视频文件：提交或生成直链时会自动提取人声并转为 MP3（24kHz 单声道），无需手动转码。'
                  : '提交或生成直链时会自动转为 MP3 格式，无需手动转码。'}
              </p>
            )}

            {/* 百炼公网直链区：与样本一体，视觉不割裂 */}
            {provider === 'bailian' && (
              <div className="space-y-1.5 border-t pt-3">
                <div className="flex items-center gap-1.5">
                  <Label className="text-xs font-medium text-foreground/80">公网音频直链</Label>
                  <VoiceHelpTip text="阿里云百炼复刻只接受公网 URL。点右侧按钮会将上方本地样本临时传到文件站换取直链；如果介意隐私，也可自行托管后粘贴链接。" />
                </div>
                <div className="flex items-center gap-2">
                  <Input
                    className="h-8 flex-1 bg-background text-xs"
                    value={sampleUrl}
                    onChange={(e) => setSampleUrl(e.target.value)}
                    placeholder="https://…（可粘贴直链，或点右侧自动生成）"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-8 shrink-0 bg-background px-2.5 text-xs"
                    disabled={!samplePath || uploading}
                    onClick={() => void uploadSample()}
                  >
                    {uploading ? <Loader2 className="size-3.5 animate-spin" /> : <Link2 className="size-3.5" />}
                    {uploading ? '上传中…' : '生成直链'}
                  </Button>
                </div>
                {uploadInfo && <p className="text-[11px] text-emerald-600">{uploadInfo}</p>}
              </div>
            )}
          </div>

          {/* 4. 授权确认 */}
          <label className="flex cursor-pointer items-center gap-2.5 rounded-lg border px-3.5 py-2.5 text-xs transition-colors hover:bg-muted/30">
            <Checkbox
              checked={authorized}
              onCheckedChange={(v) => setAuthorized(v === true)}
              aria-label="授权确认"
            />
            <span className="text-[12.5px] text-foreground/90">我确认已获得录音人本人的明确授权</span>
          </label>
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2 border-t bg-muted/25 px-6 py-3.5">
          <Button variant="ghost" onClick={close}>
            取消
          </Button>
          <Button disabled={!canSubmit} onClick={submit}>
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Mic className="size-3.5" />}
            {busy ? '提交中…' : '开始克隆'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

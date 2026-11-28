import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { useAppStore, selectLlmReady, providerLabel } from '../stores/useAppStore'
import { voiceRouteSummary } from '../lib/voice'
import { cn } from '@/lib/utils'

/**
 * 底部精简环境条：只呈现可点击的全局运行环境状态（导演模型 / 语音音色 / 推流通道 / 评论连接器），
 * 不再与上方播放条重复显示播报状态或电平波形。
 */
export function StatusBar() {
  const config = useAppStore((s) => s.config)
  const connections = useAppStore((s) => s.connections)
  const llmProviders = useAppStore((s) => s.llmProviders)
  const ttsConnections = useAppStore((s) => s.ttsConnections)
  const ttsProviders = useAppStore((s) => s.ttsProviders)
  const voices = useAppStore((s) => s.voices)
  const agent = useAppStore((s) => s.agent)
  const pool = useAppStore((s) => s.pool)
  const stream = useAppStore((s) => s.stream)
  const connector = useAppStore((s) => s.connector)
  const openSettings = useAppStore((s) => s.openSettings)

  const llmOk = selectLlmReady(connections, config.director)
  const synthesizing = pool.items.filter((item) => item.status === 'synthesizing').length

  const directorConnection = config.director.modelConnectionId
    ? connections.find((item) => item.id === config.director.modelConnectionId)
    : undefined
  const directorText = llmOk
    ? `${config.director.name} · ${providerLabel(llmProviders, directorConnection?.providerId ?? '')}`
    : null
  const directorConfigured = Boolean(
    config.director.modelConnectionId &&
      directorConnection &&
      directorConnection.models.includes(config.director.model ?? '')
  )

  const [programVoice, setProgramVoice] = useState<{ voiceId: string } | null>(null)
  useEffect(() => {
    if (!('api' in window)) return
    let alive = true
    const load = () => {
      if (!config.live.activeProgramId) {
        setProgramVoice(null)
        return
      }
      void window.api.sessionConfig.latest(config.live.activeProgramId).then((session) => {
        if (!alive) return
        setProgramVoice({ voiceId: (session?.voiceId ?? '').trim() })
      })
    }
    load()
    const off = window.api.data.onChanged(() => load())
    return () => {
      alive = false
      off()
    }
  }, [config.live.activeProgramId, agent.live])

  const voice = programVoice?.voiceId
    ? voiceRouteSummary(voices, ttsProviders, ttsConnections, programVoice.voiceId)
    : null
  const castText =
    voice && !voice.broken
      ? `${voice.voiceName}${voice.providerShort ? ` · ${voice.providerShort}` : ''}`
      : null

  const streamBadge = (() => {
    if (stream.reconnecting) return { warn: true, error: false, text: `推流重连中(${stream.reconnectAttempt})` }
    if (stream.state === 'live') {
      return { warn: false, error: false, text: stream.mode === 'direct' ? `推流 ${stream.bitrateKbps}kbps` : '伴侣出声' }
    }
    if (stream.state === 'error') return { warn: false, error: true, text: '推流出错' }
    if (config.stream.mode === 'direct' && (!config.stream.serverUrl || !config.stream.streamKey)) {
      return { warn: false, error: false, text: '推流未配' }
    }
    return { warn: false, error: false, text: config.stream.mode === 'direct' ? '未推流' : '本机出声' }
  })()

  const gatewayBadge = (() => {
    if (connector.state === 'connected') return { ok: true, warn: false, text: '评论已连' }
    if (connector.state === 'connecting') return { ok: false, warn: true, text: '连接中…' }
    return { ok: false, warn: false, text: '评论未连' }
  })()

  const itemCls =
    'inline-flex items-center gap-1.5 rounded px-1.5 py-0.5 text-[11px] transition-colors hover:bg-muted/80 hover:text-foreground'

  return (
    <footer className="flex h-7 shrink-0 items-center gap-2 border-t bg-muted/25 px-3 text-[11px] text-muted-foreground">
      {/* 左侧：实时后台任务进度 */}
      {agent.busy ? (
        <span className="inline-flex items-center gap-1.5 text-primary">
          <Loader2 className="size-3 animate-spin" />
          导演生成中…
        </span>
      ) : synthesizing > 0 ? (
        <span className="inline-flex items-center gap-1.5 text-primary">
          <Loader2 className="size-3 animate-spin" />
          配音合成中 · {synthesizing} 段
        </span>
      ) : (
        <span className="text-muted-foreground/70">就绪</span>
      )}

      {/* 右侧：可直达设置的核心环境项 */}
      <div className="ml-auto flex min-w-0 items-center gap-1">
        <button
          type="button"
          className={cn(
            itemCls,
            !llmOk && (directorConfigured ? 'text-amber-600' : 'text-destructive')
          )}
          title="点击管理语言模型与导演大脑"
          onClick={() => openSettings('llm')}
        >
          <span
            className={cn(
              'size-1.5 rounded-full',
              llmOk ? 'bg-emerald-500' : directorConfigured ? 'bg-amber-500' : 'bg-destructive'
            )}
          />
          <span className="truncate">
            {directorText ?? (directorConfigured ? '模型凭据未就绪' : '未配语言模型')}
          </span>
        </button>

        <Dot />

        <button
          type="button"
          className={cn(itemCls, voice?.broken && 'text-destructive')}
          title="点击管理语音合成服务与音色"
          onClick={() => openSettings('tts')}
        >
          <span
            className={cn(
              'size-1.5 rounded-full',
              castText
                ? 'bg-emerald-500'
                : voice?.broken
                  ? 'bg-destructive'
                  : ttsConnections.some((c) => c.ready)
                    ? 'bg-muted-foreground/40'
                    : 'bg-amber-500'
            )}
          />
          <span className="truncate">
            {castText ?? (voice?.broken ? '音色已失效' : ttsConnections.some((c) => c.ready) ? '本场未选音色' : '未配语音服务')}
          </span>
        </button>

        <Dot />

        <button
          type="button"
          className={cn(itemCls, streamBadge.error && 'text-destructive', streamBadge.warn && 'text-amber-600')}
          title="点击管理推流与声音输出设置"
          onClick={() => openSettings('stream')}
        >
          {streamBadge.text}
        </button>

        <Dot />

        <button
          type="button"
          className={cn(itemCls, gatewayBadge.ok && 'text-emerald-600', gatewayBadge.warn && 'text-amber-600')}
          title="点击管理直播间评论连接器"
          onClick={() => openSettings('comment')}
        >
          {gatewayBadge.text}
        </button>
      </div>
    </footer>
  )
}

function Dot(): React.ReactElement {
  return <span className="text-border/80">·</span>
}

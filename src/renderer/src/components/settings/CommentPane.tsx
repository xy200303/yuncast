import { useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/utils'
import { useAppStore } from '../../stores/useAppStore'

/** 平台连接器配置卡：对齐的端口 + 令牌表单 + 实时连接状态点 */
export function CommentGatewayCard() {
  const connector = useAppStore((s) => s.connector)
  const config = useAppStore((s) => s.config)
  const saveConfig = useAppStore((s) => s.saveConfig)
  const [port, setPort] = useState(String(config.comment.connectorPort))
  const [token, setToken] = useState(config.comment.connectorToken)

  const STATE_META: Record<string, { label: string; dot: string; cls: string }> = {
    idle: { label: '未连接', dot: 'bg-muted-foreground/50', cls: 'bg-muted/60 text-muted-foreground' },
    connecting: { label: '连接中…', dot: 'animate-pulse bg-amber-500', cls: 'bg-amber-500/10 text-amber-700 dark:text-amber-400' },
    connected: {
      label: `已连接 · 已收 ${connector.receivedCount} 条`,
      dot: 'bg-emerald-500',
      cls: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
    },
    error: { label: '连接失败（重试中）', dot: 'bg-destructive', cls: 'bg-destructive/10 text-destructive' }
  }
  const meta = STATE_META[connector.state] ?? STATE_META.idle
  const dirty = port !== String(config.comment.connectorPort) || token !== config.comment.connectorToken

  const saveAccess = () => {
    const next = Number(port)
    if (!Number.isInteger(next) || next <= 0 || next >= 65536) {
      toast.error('端口无效', { description: '请填写 1–65535 的整数' })
      return
    }
    void saveConfig({ comment: { connectorPort: next, connectorToken: token.trim() } }).then(() =>
      toast.success('连接器配置已保存并重连')
    )
  }

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-[14px] font-semibold">平台连接器</h3>
        <p className="mt-0.5 text-xs text-muted-foreground">
          对接本机直播数据助手，实时接收观众评论、礼物与进场事件
        </p>
      </div>

      <div className="space-y-4 rounded-xl border bg-card p-4">
        <div className="flex items-center justify-between gap-3">
          <span className="text-[13px] font-medium">连接状态</span>
          <span
            className={cn('inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11.5px] font-medium', meta.cls)}
            title={connector.error}
          >
            <span className={cn('size-1.5 rounded-full', meta.dot)} />
            {meta.label}
          </span>
        </div>

        <div className="grid grid-cols-[110px_1fr] gap-3">
          <div className="space-y-1.5">
            <Label className="text-xs font-medium text-foreground/80">本地端口</Label>
            <Input className="h-9" value={port} onChange={(e) => setPort(e.target.value)} placeholder="8102" />
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs font-medium text-foreground/80">连接令牌</Label>
            <Input
              className="h-9"
              type="password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="从数据助手「设置 → 智能体接口」复制"
            />
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 border-t pt-3">
          <Button variant="ghost" size="sm" className="h-8 text-xs" onClick={() => void window.api.connector.restart()}>
            <RefreshCw className="size-3.5" />
            立即重连
          </Button>
          <Button size="sm" className="h-8 text-xs" disabled={!dirty} onClick={saveAccess}>
            保存并重连
          </Button>
        </div>
      </div>
    </div>
  )
}

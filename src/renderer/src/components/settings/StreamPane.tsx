import { useState } from 'react'
import { Radio, Square } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { cn } from '@/lib/utils'
import { useAppStore } from '../../stores/useAppStore'
import { type StreamConfig, type StreamMode } from '../../../../shared/types'
import { DocLinks } from './shared'
import { VirtualCableCard } from './VirtualCableCard'

/** 推流与声卡配置：伴侣模式（推荐）或直推 RTMP */
export function StreamSection() {
  const config = useAppStore((s) => s.config)
  const saveConfig = useAppStore((s) => s.saveConfig)
  const stream = useAppStore((s) => s.stream)
  const [form, setForm] = useState<StreamConfig>({ ...config.stream })
  const [saving, setSaving] = useState(false)

  const dirty =
    form.mode !== config.stream.mode ||
    form.serverUrl !== config.stream.serverUrl ||
    form.streamKey !== config.stream.streamKey
  const patch = (part: Partial<StreamConfig>) => setForm((prev) => ({ ...prev, ...part }))

  const save = () => {
    setSaving(true)
    saveConfig({
      stream: {
        ...form,
        outputDevices: config.stream.outputDevices
      }
    })
      .then(() => toast.success('推流配置已保存'))
      .catch((e) => toast.error('保存失败', { description: e instanceof Error ? e.message : String(e) }))
      .finally(() => setSaving(false))
  }

  const toggleStream = () => {
    void (stream.state === 'live' ? window.api.stream.stop() : window.api.stream.start()).then((result) => {
      if (result && 'ok' in result && !result.ok) {
        toast.error('开播失败', { description: result.error })
      }
    })
  }

  return (
    <div className="space-y-4">
      <div>
        <h3 className="text-[14px] font-semibold">推流与声卡</h3>
        <p className="mt-0.5 text-xs text-muted-foreground">选择伴侣采集出声或直接向平台推送 RTMP 音频流</p>
      </div>

      <div className="space-y-4 rounded-xl border bg-card p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-[13px] font-medium">输出方式</span>
            {stream.state === 'live' && (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                <span className="size-1.5 animate-pulse rounded-full bg-emerald-500" />
                推流中 · {stream.bitrateKbps} kbps
              </span>
            )}
          </div>
          <Button
            variant={stream.state === 'live' ? 'destructive' : 'default'}
            size="sm"
            className="h-7 gap-1.5 text-xs"
            onClick={toggleStream}
          >
            {stream.state === 'live' ? <Square className="size-3" /> : <Radio className="size-3.5" />}
            {stream.state === 'live' ? '停止推流' : '开始推流'}
          </Button>
        </div>

        {/* 清晰的分段切换 */}
        <div className="inline-flex w-full rounded-lg bg-muted/70 p-0.5">
          {(
            [
              ['companion', '伴侣模式（本机/虚拟声卡出声，推荐）'],
              ['direct', '直推 RTMP']
            ] as [StreamMode, string][]
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => patch({ mode: id })}
              className={cn(
                'flex-1 rounded-[6px] px-3 py-1.5 text-[12px] transition-colors',
                form.mode === id
                  ? 'bg-background font-medium text-foreground shadow-2xs'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {label}
            </button>
          ))}
        </div>

        {form.mode === 'direct' && (
          <div className="grid grid-cols-2 gap-3">
            <Field
              label="服务器地址"
              value={form.serverUrl}
              onChange={(v) => patch({ serverUrl: v })}
              placeholder="rtmp://…"
            />
            <Field
              label="推流密钥"
              value={form.streamKey}
              onChange={(v) => patch({ streamKey: v })}
              type="password"
              placeholder="从开播页复制"
            />
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
          <div className="-mt-2">
            <DocLinks
              items={[
                { label: '抖音直播伴侣', url: 'https://streamingtool.douyin.com/' },
                { label: '抖音开播页', url: 'https://creator.douyin.com/' }
              ]}
            />
          </div>
          <Button size="sm" variant="outline" className="h-8 text-xs" disabled={!dirty || saving} onClick={save}>
            {saving ? '保存中…' : dirty ? '保存改动' : '已保存'}
          </Button>
        </div>
      </div>

      <VirtualCableCard />
    </div>
  )
}

function Field(props: {
  label: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  type?: string
}) {
  return (
    <div className="space-y-1.5">
      <Label className="text-xs font-medium text-foreground/80">{props.label}</Label>
      <Input
        className="h-9"
        type={props.type ?? 'text'}
        value={props.value}
        placeholder={props.placeholder}
        onChange={(e) => props.onChange(e.target.value)}
      />
    </div>
  )
}

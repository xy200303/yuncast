import { useEffect, useState } from 'react'
import { Mic2, Volume2 } from 'lucide-react'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Slider } from '@/components/ui/slider'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'
import { listOutputDevices, syncOutputDevices, type OutputDevice } from '../../audio/outputDevice'
import { useAppStore } from '../../stores/useAppStore'
import type { AcousticProfile } from '../../../../shared/types'

const ACOUSTIC_OPTIONS: { id: AcousticProfile; label: string; desc: string }[] = [
  { id: 'live_mic', label: '直播间现场麦', desc: '轻微房感 + 齿音收敛 + 连续物理微底噪（带货推荐）' },
  { id: 'podcast', label: '自然播客近讲', desc: '温暖近讲人声 + 极轻空间空气感' },
  { id: 'raw', label: '纯原始干声', desc: '仅线性响度对齐，不加房感底噪' }
]

/**
 * 声音输出弹窗：收音质感预设 + 多设备独立开关与音量滑块（可同时输出给本机监听 + 虚拟声卡）。
 */
export function AudioOutputDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const stream = useAppStore((state) => state.config.stream)
  const acousticProfile: AcousticProfile = useAppStore((state) => state.config.tts.acousticProfile ?? 'live_mic')
  const saveConfig = useAppStore((state) => state.saveConfig)
  const [devices, setDevices] = useState<OutputDevice[]>([])

  useEffect(() => {
    if (!open) return
    void listOutputDevices().then(setDevices)
  }, [open])

  const entries = stream.outputDevices.length ? stream.outputDevices : [{ deviceId: 'default', volume: 1 }]
  const [dragging, setDragging] = useState<Record<string, number>>({})
  const enabled = new Map(entries.map((entry) => [entry.deviceId, entry.volume]))
  const volumeOf = (deviceId: string): number =>
    dragging[deviceId] ?? Math.round((enabled.get(deviceId) ?? 1) * 100)
  const options = [
    { deviceId: 'default', label: '系统默认扬声器' },
    ...devices.filter((device) => device.deviceId !== 'default' && device.deviceId !== 'communications')
  ]

  const apply = async (next: { deviceId: string; volume: number }[]): Promise<void> => {
    await saveConfig({ stream: { outputDevices: next } })
    await syncOutputDevices()
  }

  const toggle = (deviceId: string): void => {
    const next = entries.filter((entry) => entry.deviceId !== deviceId)
    if (!enabled.has(deviceId)) next.push({ deviceId, volume: 1 })
    void apply(next.length ? next : [{ deviceId: 'default', volume: 1 }])
  }

  const commitVolume = (deviceId: string, percent: number): void => {
    const value = Math.max(0, Math.min(100, percent)) / 100
    setDragging((prev) => {
      const next = { ...prev }
      delete next[deviceId]
      return next
    })
    void apply(entries.map((entry) => (entry.deviceId === deviceId ? { ...entry, volume: value } : entry)))
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[80vh] w-[440px] max-w-[94vw] flex-col gap-0 overflow-hidden p-0 sm:max-w-[440px]">
        <DialogHeader className="shrink-0 border-b px-6 pt-5 pb-3.5 pr-12">
          <DialogTitle className="flex items-center gap-2 text-[15px]">
            <Volume2 className="size-4 text-primary" />
            声音输出设备
          </DialogTitle>
          <p className="mt-0.5 text-[12px] text-muted-foreground">
            可同时勾选多个设备（如扬声器监听 + 虚拟声卡推给直播伴侣）
          </p>
        </DialogHeader>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-6 py-4">
          {/* 收音质感与连续房感预设（实时生效） */}
          <div className="space-y-2 rounded-xl border bg-muted/15 p-3">
            <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
              <Mic2 className="size-3.5 text-primary" />
              <span>收音质感与现场房感</span>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {ACOUSTIC_OPTIONS.map((opt) => {
                const active = acousticProfile === opt.id
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => void saveConfig({ tts: { acousticProfile: opt.id } })}
                    className={cn(
                      'rounded-lg border px-2 py-1.5 text-xs transition-colors',
                      active
                        ? 'border-primary/45 bg-primary/10 font-medium text-primary'
                        : 'border-border/70 bg-background text-muted-foreground hover:text-foreground'
                    )}
                  >
                    {opt.label}
                  </button>
                )
              })}
            </div>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              {ACOUSTIC_OPTIONS.find((o) => o.id === acousticProfile)?.desc}
            </p>
          </div>

          {options.map((device) => {
            const volume = enabled.get(device.deviceId)
            const on = volume !== undefined
            return (
              <div
                key={device.deviceId}
                className={cn(
                  'rounded-xl border px-3.5 py-2.5 transition-colors',
                  on ? 'border-primary/25 bg-primary/[0.03]' : 'bg-muted/20'
                )}
              >
                <div className="flex items-center justify-between gap-3">
                  <span className={cn('min-w-0 truncate text-[13px]', on ? 'font-medium text-foreground' : 'text-muted-foreground')}>
                    {device.label}
                  </span>
                  <Switch checked={on} onCheckedChange={() => toggle(device.deviceId)} />
                </div>
                {on && (
                  <div className="mt-2.5 flex items-center gap-3">
                    <Slider
                      className="flex-1"
                      value={[volumeOf(device.deviceId)]}
                      min={0}
                      max={100}
                      step={1}
                      aria-label={`${device.label} 音量`}
                      onValueChange={([value]) =>
                        setDragging((prev) => ({ ...prev, [device.deviceId]: value }))
                      }
                      onValueCommit={([value]) => commitVolume(device.deviceId, value)}
                    />
                    <span className="w-9 text-right text-[11.5px] font-medium tabular-nums text-muted-foreground">
                      {volumeOf(device.deviceId)}%
                    </span>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </DialogContent>
    </Dialog>
  )
}

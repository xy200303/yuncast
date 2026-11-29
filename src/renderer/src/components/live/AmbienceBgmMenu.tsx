import { useState } from 'react'
import { Check, FolderOpen, Music2, Sparkles, Volume2, VolumeX } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'

type PresetId = 'showroom' | 'commerce_groove' | 'warm_studio'

const PRESETS: Array<{ id: PresetId; label: string; desc: string; defaultVol: number }> = [
  {
    id: 'showroom',
    label: '门店/展厅实景声床',
    desc: '远场空间漫反射底声，彻底消除句间数字死寂',
    defaultVol: 0.28
  },
  {
    id: 'commerce_groove',
    label: '轻快带货暖场垫音',
    desc: '柔和中低频律动，主播开口自动压低不抢词',
    defaultVol: 0.24
  },
  {
    id: 'warm_studio',
    label: '直播间自然空气底声',
    desc: '纯净室内近讲空气层，无旋律填平接缝',
    defaultVol: 0.22
  }
]

const VOL_STORAGE_KEY = 'yuncast.bgm.volume'

/**
 * 直播台顶部「氛围声床 / BGM」一键菜单：
 * 对标商业级直播实录——铺一层真实空间声床或自动闪避垫音，彻底消除纯 TTS 句间 -70dBFS 数字黑洞感。
 */
export function AmbienceBgmMenu() {
  const [activeKey, setActiveKey] = useState<string>('')
  const [customName, setCustomName] = useState<string>('')
  const [volume, setVolume] = useState<number>(() => {
    const saved = Number(localStorage.getItem(VOL_STORAGE_KEY))
    return Number.isFinite(saved) && saved >= 0.05 && saved <= 0.8 ? saved : 0.26
  })

  const startPreset = async (preset: (typeof PRESETS)[number]) => {
    const res = await window.api.audio.setBgm({
      action: 'start',
      presetId: preset.id,
      volume
    })
    if (!res.ok) {
      toast.error('开启氛围声床失败', { description: res.error })
      return
    }
    setActiveKey(preset.id)
    setCustomName('')
    toast.success(`已开启「${preset.label}」（人声开口自动闪避）`)
  }

  const pickCustomFile = async () => {
    const picked = await window.api.dialog.pickFile('背景音乐或环境音', ['mp3', 'wav', 'm4a', 'ogg', 'flac'])
    if (!picked) return
    const res = await window.api.audio.setBgm({
      action: 'start',
      filePath: picked,
      volume
    })
    if (!res.ok) {
      toast.error('加载背景音频失败', { description: res.error })
      return
    }
    const base = picked.split(/[/\\]/).pop() ?? '自定义音频'
    setActiveKey('custom')
    setCustomName(base)
    toast.success(`已开启背景音：${base}`)
  }

  const stopAllBgm = async () => {
    await window.api.audio.setBgm({ action: 'stop' })
    setActiveKey('')
    setCustomName('')
  }

  const onVolumeChange = (next: number) => {
    setVolume(next)
    localStorage.setItem(VOL_STORAGE_KEY, String(next))
    if (activeKey) {
      void window.api.audio.setBgm({ action: 'volume', volume: next })
    }
  }

  const activeLabel =
    activeKey === 'custom'
      ? customName
      : PRESETS.find((p) => p.id === activeKey)?.label ?? ''

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="sm"
          variant="ghost"
          title={activeLabel ? `当前声床：${activeLabel}` : '开启直播间实景声床或背景垫音（消除数字干声违和感）'}
          className={cn(
            'h-7 gap-1 px-2 text-xs transition-colors',
            activeKey
              ? 'bg-primary/10 font-medium text-primary hover:bg-primary/15'
              : 'text-muted-foreground hover:text-foreground'
          )}
        >
          <Music2 className="size-3.5" />
          <span className="hidden xl:inline">{activeKey ? '声床已开' : '氛围声床'}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-68">
        <DropdownMenuLabel className="flex items-center gap-1.5 text-xs">
          <Sparkles className="size-3.5 text-primary" />
          直播间实景声床（人声开口自动闪避）
        </DropdownMenuLabel>
        {PRESETS.map((p) => {
          const selected = activeKey === p.id
          return (
            <DropdownMenuItem
              key={p.id}
              onSelect={() => void startPreset(p)}
              className="flex flex-col items-start gap-0.5 py-2"
            >
              <div className="flex w-full items-center justify-between text-xs font-medium">
                <span>{p.label}</span>
                {selected && <Check className="size-3.5 text-primary" />}
              </div>
              <span className="text-[11px] leading-tight text-muted-foreground">{p.desc}</span>
            </DropdownMenuItem>
          )
        })}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => void pickCustomFile()}>
          <FolderOpen className="size-3.5" />
          <span className="truncate">
            {activeKey === 'custom' && customName ? `本地：${customName}` : '选择本地音乐 / 门店环境音…'}
          </span>
        </DropdownMenuItem>

        <div className="px-2.5 py-2">
          <div className="mb-1 flex items-center justify-between text-[11px] text-muted-foreground">
            <span className="flex items-center gap-1">
              <Volume2 className="size-3" />
              垫音电平
            </span>
            <span className="tabular-nums">{Math.round(volume * 100)}%</span>
          </div>
          <input
            type="range"
            min={5}
            max={75}
            step={1}
            value={Math.round(volume * 100)}
            onChange={(e) => onVolumeChange(Number(e.target.value) / 100)}
            className="h-1.5 w-full cursor-pointer accent-primary"
          />
        </div>

        {activeKey && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => void stopAllBgm()} className="text-destructive focus:text-destructive">
              <VolumeX className="size-3.5" />
              关闭氛围声床
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

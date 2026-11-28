import { useState } from 'react'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { UnifiedVoicePicker } from '@/components/UnifiedVoicePicker'
import { voiceRouteSummary } from '../../lib/voice'
import { useAppStore } from '../../stores/useAppStore'

/** Radix Select 不允许空字符串值：默认档/更多档用哨兵，对外仍是空串 */
const DEFAULT_VALUE = '__default__'
const MORE_VALUE = '__more__'

/**
 * 音色选择：快捷下拉（本场默认 + 音色库克隆音色）+ 「其他音色…」展开三段式选择器。
 * 注意：三段式选择器在切换服务商 / 模型 / 手动输入时会触发 onPick('')，绝不能因此把面板自动收起！
 */
export function SpeakerPicker({
  value,
  onChange,
  emptyLabel = '本场默认音色',
  placeholder = '选择音色'
}: {
  value: string
  onChange: (voiceId: string) => void
  emptyLabel?: string
  placeholder?: string
}) {
  const voices = useAppStore((state) => state.voices)
  const providers = useAppStore((state) => state.ttsProviders)
  const connections = useAppStore((state) => state.ttsConnections)
  const [advanced, setAdvanced] = useState(false)
  const ready = voices.filter((voice) => voice.status === 'ready' && voice.voiceType)

  // 当前值不在克隆音色里（系统音色 / 云端音色 / 手动 ID）：在下拉里显示真实名称
  const cloneHit = ready.some((voice) => voice.voiceType === value)
  const currentLabel =
    value && !cloneHit ? voiceRouteSummary(voices, providers, connections, value).voiceName || value : ''

  const selected = advanced ? MORE_VALUE : value || DEFAULT_VALUE

  const handleChange = (next: string): void => {
    if (next === MORE_VALUE) {
      setAdvanced(true)
      return
    }
    setAdvanced(false)
    onChange(next === DEFAULT_VALUE ? '' : next)
  }

  return (
    <div className="flex flex-col gap-2">
      <Select value={selected} onValueChange={handleChange}>
        <SelectTrigger className="h-9 w-full">
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={DEFAULT_VALUE}>{emptyLabel}</SelectItem>
          {ready.map((voice) => (
            <SelectItem key={voice.id} value={voice.voiceType}>
              {voice.name}
            </SelectItem>
          ))}
          {currentLabel && <SelectItem value={value}>{currentLabel}</SelectItem>}
          <SelectItem value={MORE_VALUE}>其他音色（系统 / 云端 / 手动 ID）…</SelectItem>
        </SelectContent>
      </Select>
      {advanced && (
        <div className="space-y-2 rounded-lg border bg-muted/20 p-3">
          <UnifiedVoicePicker
            stacked
            voiceId={value}
            onPick={(next) => {
              // 切换服务商/模型/点击手动输入时 onPick('') 仅更新值，保持选择器展开不闪退
              onChange(next)
            }}
            placeholder={placeholder}
          />
          <div className="flex items-center justify-between text-[11.5px] text-muted-foreground">
            <span>
              {value
                ? `当前已选：${voiceRouteSummary(voices, providers, connections, value).voiceName || value}`
                : '请选择服务商、模型与音色'}
            </span>
            <button
              type="button"
              onClick={() => setAdvanced(false)}
              className="text-primary hover:underline"
            >
              完成收起
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

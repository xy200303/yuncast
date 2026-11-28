import { useMemo } from 'react'
import { HelpCircle, RotateCcw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useAppStore } from '../../stores/useAppStore'
import { findCloneVoice, parseManualVoice } from '../../../../shared/voiceProvider'
import type { ParamSpec, TtsModelSpec, TtsProvider } from '../../../../shared/types'

/** 不在配音时打扰用户的底层音频编码参数（保持各服务商最佳默认即可） */
const HIDDEN_ENCODING_KEYS = new Set([
  'format',
  'output_format',
  'encoding',
  'sample_rate',
  'sampleRate',
  'enable_subtitle'
])

/** 根据已选音色反推出所属服务商与模型 spec（支持克隆音色、复合串、静态目录音色） */
export function resolveVoiceModelSpec(
  voiceId: string,
  voices: ReturnType<typeof useAppStore.getState>['voices'],
  ttsProviders: ReturnType<typeof useAppStore.getState>['ttsProviders'],
  ttsConnections: ReturnType<typeof useAppStore.getState>['ttsConnections']
): { providerLabel: string; providerId: TtsProvider; model: TtsModelSpec } | null {
  const raw = voiceId.trim()
  if (!raw) return null

  const clone = findCloneVoice(voices, raw)
  if (clone) {
    const provider = ttsProviders.find((p) => p.id === clone.provider)
    const model = provider?.models.find((m) => m.id === clone.model)
    if (provider && model) return { providerLabel: provider.label, providerId: provider.id, model }
  }

  const manual = parseManualVoice(raw)
  if (manual) {
    const conn = ttsConnections.find((c) => c.id === manual.connectionId)
    const provider = conn ? ttsProviders.find((p) => p.id === conn.providerId) : undefined
    const model = provider?.models.find((m) => m.id === manual.modelId)
    if (provider && model) return { providerLabel: provider.label, providerId: provider.id, model }
  }

  for (const provider of ttsProviders) {
    for (const model of provider.models) {
      if (model.voices?.some((g) => g.voices.some((v) => v.id === raw || v.name === raw))) {
        return { providerLabel: provider.label, providerId: provider.id, model }
      }
    }
  }
  return null
}

/** 获取某个音色所属模型在合成时可调的「创意/表现力高级参数」列表 */
export function tunableParamsForVoice(
  voiceId: string,
  voices: ReturnType<typeof useAppStore.getState>['voices'],
  ttsProviders: ReturnType<typeof useAppStore.getState>['ttsProviders'],
  ttsConnections: ReturnType<typeof useAppStore.getState>['ttsConnections'],
  hideKeys: string[] = []
): { providerLabel: string; providerId: TtsProvider; modelLabel: string; specs: ParamSpec[] } | null {
  const resolved = resolveVoiceModelSpec(voiceId, voices, ttsProviders, ttsConnections)
  if (!resolved) return null
  const skip = new Set([...HIDDEN_ENCODING_KEYS, ...hideKeys])
  const specs = (resolved.model.params ?? []).filter((p) => !skip.has(p.key))
  return {
    providerLabel: resolved.providerLabel,
    providerId: resolved.providerId,
    modelLabel: resolved.model.label,
    specs
  }
}

function ParamTip({ text }: { text: string }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          className="inline-flex size-4 items-center justify-center rounded-full text-muted-foreground/70 hover:text-foreground"
          tabIndex={-1}
        >
          <HelpCircle className="size-3" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-60 text-[11.5px] leading-relaxed">
        {text}
      </TooltipContent>
    </Tooltip>
  )
}

/**
 * 按当前音色所属模型动态渲染的高级合成参数面板（语速、音调、情绪、稳定度、表现力等）：
 * 只在配音/单段微调弹窗的「高级参数」折叠区里使用，不再堆在全局设置页。
 */
export function TtsAdvancedParams({
  voiceId,
  values,
  onChange,
  hideKeys = []
}: {
  voiceId: string
  values: Record<string, string | number>
  onChange: (next: Record<string, string | number>) => void
  /** 需要隐藏的参数键（如单段弹窗已有独立语速/音调/语气输入框时传 ['instruction', 'rate', 'speech_rate', 'pitch']） */
  hideKeys?: string[]
}) {
  const voices = useAppStore((s) => s.voices)
  const ttsProviders = useAppStore((s) => s.ttsProviders)
  const ttsConnections = useAppStore((s) => s.ttsConnections)

  const resolved = useMemo(
    () => tunableParamsForVoice(voiceId, voices, ttsProviders, ttsConnections, hideKeys),
    [voiceId, voices, ttsProviders, ttsConnections, hideKeys]
  )

  if (!voiceId.trim()) {
    return (
      <p className="text-[12px] text-muted-foreground">
        先选好音色后，这里会自动显示该模型可调的专属参数（如情绪、稳定度、语速、音调等）。
      </p>
    )
  }

  if (!resolved || resolved.specs.length === 0) {
    return (
      <p className="text-[12px] text-muted-foreground">
        当前音色所属模型暂无额外高级调音参数，使用默认表现即可。
      </p>
    )
  }

  const activeCount = resolved.specs.filter(
    (s) => values[s.key] !== undefined && values[s.key] !== ''
  ).length

  const update = (key: string, value: string | number) => {
    const next = { ...values }
    if (value === '' || value === '__default') delete next[key]
    else next[key] = value
    onChange(next)
  }

  const resetAll = () => {
    const next = { ...values }
    for (const s of resolved.specs) delete next[s.key]
    onChange(next)
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11.5px] text-muted-foreground">
          当前生效模型：<span className="font-medium text-foreground/85">{resolved.modelLabel}</span>
        </span>
        {activeCount > 0 && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 gap-1 px-2 text-[11.5px] text-muted-foreground"
            onClick={resetAll}
          >
            <RotateCcw className="size-3" />
            恢复默认
          </Button>
        )}
      </div>

      <div className="grid grid-cols-2 gap-3">
        {resolved.specs.map((spec) => {
          const rawVal = values[spec.key]
          const isSelect = spec.type === 'select'
          const options = spec.options ?? []
          const hasEmptyOpt = options.some((o) => o.value === '')

          return (
            <div key={spec.key} className={spec.type === 'text' ? 'col-span-2' : undefined}>
              <div className="mb-1 flex items-center gap-1">
                <Label className="text-[12px] font-normal text-muted-foreground">{spec.label}</Label>
                {spec.help && <ParamTip text={spec.help} />}
              </div>
              {isSelect ? (
                <Select
                  value={
                    rawVal !== undefined && String(rawVal) !== ''
                      ? String(rawVal)
                      : hasEmptyOpt
                        ? '__default'
                        : String(spec.default ?? '__default')
                  }
                  onValueChange={(v) => update(spec.key, v === '__default' ? '' : v)}
                >
                  <SelectTrigger className="h-8 w-full text-xs">
                    <SelectValue placeholder="跟随模型默认" />
                  </SelectTrigger>
                  <SelectContent position="popper" sideOffset={4}>
                    {!hasEmptyOpt && <SelectItem value="__default">默认</SelectItem>}
                    {options.map((opt) => (
                      <SelectItem key={opt.value || '__empty'} value={opt.value === '' ? '__default' : opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <Input
                  className="h-8 text-xs"
                  type={spec.type === 'number' ? 'number' : 'text'}
                  min={spec.min}
                  max={spec.max}
                  step={spec.step}
                  placeholder={
                    spec.default !== undefined && spec.default !== ''
                      ? `默认 ${spec.default}`
                      : '留空使用默认'
                  }
                  value={rawVal !== undefined ? String(rawVal) : ''}
                  onChange={(e) => {
                    const text = e.target.value
                    if (text === '') return update(spec.key, '')
                    update(spec.key, spec.type === 'number' ? Number(text) : text)
                  }}
                />
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

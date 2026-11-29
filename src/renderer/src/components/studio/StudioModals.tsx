import { useEffect, useState } from 'react'
import { AudioWaveform, Loader2, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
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
import { Textarea } from '@/components/ui/textarea'
import { UnifiedVoicePicker } from '../UnifiedVoicePicker'
import { SpeakerPicker } from '../live/SpeakerPicker'
import { TtsAdvancedParams } from '../live/TtsAdvancedParams'
import type { DraftUnit, Program, SessionConfig } from '../../../../shared/types'

export type RoleModalTarget =
  | { mode: 'main' }
  | { mode: 'edit'; name: string }
  | { mode: 'create' }
  | null

/** 解析「词=读音」多行词典文本 */
export function parsePronunciationDict(raw: string): Record<string, string> {
  const dict: Record<string, string> = {}
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const sep = trimmed.indexOf('=') >= 0 ? '=' : trimmed.indexOf('→') >= 0 ? '→' : ':'
    const idx = trimmed.indexOf(sep)
    if (idx <= 0) continue
    const k = trimmed.slice(0, idx).trim()
    const v = trimmed.slice(idx + 1).trim()
    if (k && v) dict[k] = v
  }
  return dict
}

export function formatPronunciationDict(dict?: Record<string, string>): string {
  if (!dict) return ''
  return Object.entries(dict)
    .map(([k, v]) => `${k}=${v}`)
    .join('\n')
}

export interface StudioModalsProps {
  program: Program | null
  session: SessionConfig | null
  speakers: string[]
  roleModal: RoleModalTarget
  onCloseRoleModal: () => void
  dictModalOpen: boolean
  onDictModalOpenChange: (open: boolean) => void
  tuneUnit: DraftUnit | null
  onCloseTuneModal: () => void
  onSessionInstructionChange: (instruction: string) => void
  onUpdateSession: (patch: Partial<SessionConfig>) => Promise<SessionConfig | null>
  onRemoveRole: (name: string) => Promise<void>
  onDraftsChanged: () => Promise<void>
}

/**
 * 工作台三组宽敞配置弹窗（从 StudioPage 拆出以保持页面聚焦在文档流本身）：
 * 1. 角色声音与全场风格配置
 * 2. 多音字 / 专有名词发音词典
 * 3. 单段音色与语气微调
 */
export function StudioModals({
  program,
  session,
  speakers,
  roleModal,
  onCloseRoleModal,
  dictModalOpen,
  onDictModalOpenChange,
  tuneUnit,
  onCloseTuneModal,
  onSessionInstructionChange,
  onUpdateSession,
  onRemoveRole,
  onDraftsChanged
}: StudioModalsProps) {
  const [roleDraftName, setRoleDraftName] = useState('')
  const [roleDraftVoice, setRoleDraftVoice] = useState('')
  const [dictText, setDictText] = useState('')

  const [segVoice, setSegVoice] = useState('')
  const [segDelivery, setSegDelivery] = useState('')
  const [segRate, setSegRate] = useState('')
  const [segPitch, setSegPitch] = useState('')
  const [segExtraParams, setSegExtraParams] = useState<Record<string, string | number>>({})
  const [segSynthBusy, setSegSynthBusy] = useState(false)

  useEffect(() => {
    if (!roleModal) return
    if (roleModal.mode === 'edit') {
      setRoleDraftName(roleModal.name)
      setRoleDraftVoice(session?.speakerVoices?.[roleModal.name] ?? '')
    } else if (roleModal.mode === 'create') {
      setRoleDraftName('')
      setRoleDraftVoice('')
    }
  }, [roleModal, session?.speakerVoices])

  useEffect(() => {
    if (dictModalOpen) {
      setDictText(formatPronunciationDict(session?.pronunciationDict))
    }
  }, [dictModalOpen, session?.pronunciationDict])

  useEffect(() => {
    if (!tuneUnit) return
    setSegVoice(tuneUnit.voiceId ?? '')
    setSegDelivery(tuneUnit.delivery ?? '')
    setSegRate(tuneUnit.rate ? String(tuneUnit.rate) : '')
    setSegPitch(tuneUnit.pitch ? String(tuneUnit.pitch) : '')
    setSegExtraParams({})
  }, [tuneUnit])

  const saveRoleModal = async () => {
    if (!roleModal || roleModal.mode === 'main') {
      onCloseRoleModal()
      return
    }
    const nextName = roleDraftName.trim()
    if (!nextName) {
      toast.error('请先填写角色名')
      return
    }
    if (nextName === '主讲') {
      toast.info('「主讲」请直接点击顶栏的「主讲」胶囊配置')
      return
    }
    const current = { ...(session?.speakerVoices ?? {}) }
    if (roleModal.mode === 'edit' && roleModal.name !== nextName) {
      delete current[roleModal.name]
    }
    current[nextName] = roleDraftVoice.trim()
    await onUpdateSession({ speakerVoices: current })
    onCloseRoleModal()
    toast.success(roleModal.mode === 'create' ? `已添加角色「${nextName}」` : `已保存角色「${nextName}」`)
  }

  return (
    <>
      {/* 1. 角色配置弹窗 */}
      <Dialog open={Boolean(roleModal)} onOpenChange={(o) => !o && onCloseRoleModal()}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>
              {roleModal?.mode === 'main'
                ? '主讲声音与全场风格'
                : roleModal?.mode === 'create'
                  ? '新增角色'
                  : `角色配置 · ${roleModal?.name ?? ''}`}
            </DialogTitle>
          </DialogHeader>

          {roleModal?.mode === 'main' ? (
            <div className="space-y-4 py-1">
              <div className="space-y-1.5">
                <Label className="text-xs font-medium">主讲默认声音</Label>
                <UnifiedVoicePicker
                  voiceId={session?.voiceId ?? ''}
                  onPick={(voiceId) => void onUpdateSession({ voiceId })}
                  placeholder="选择一个默认主播声音"
                />
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs font-medium">整体说话风格（≤100 字）</Label>
                <Input
                  className="h-9 text-sm"
                  value={session?.instruction ?? ''}
                  placeholder="如：自然松弛、像和朋友聊天"
                  onChange={(e) => onSessionInstructionChange(e.target.value.slice(0, 100))}
                  onBlur={() => void onUpdateSession({ instruction: session?.instruction ?? '' })}
                />
              </div>

              {session?.styleDna?.trim() && (
                <div className="space-y-1.5 rounded-lg border border-primary/20 bg-primary/[0.04] p-3 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-primary">说话风格 DNA</span>
                    <button
                      type="button"
                      className="inline-flex items-center gap-0.5 text-muted-foreground hover:text-destructive"
                      onClick={() => void onUpdateSession({ styleDna: '' })}
                    >
                      <Trash2 className="size-3" />
                      清除
                    </button>
                  </div>
                  <p className="whitespace-pre-line leading-relaxed text-muted-foreground">
                    {session.styleDna}
                  </p>
                </div>
              )}

              <div className="space-y-1.5">
                <Label className="text-xs font-medium">模型专属高级参数</Label>
                <div className="rounded-lg border bg-muted/20 p-3">
                  <TtsAdvancedParams
                    voiceId={session?.voiceId ?? ''}
                    values={session?.ttsParams ?? {}}
                    onChange={(ttsParams) => void onUpdateSession({ ttsParams })}
                    hideKeys={['instruction']}
                  />
                </div>
              </div>
            </div>
          ) : roleModal ? (
            <div className="space-y-4 py-1">
              <div className="space-y-1.5">
                <Label className="text-xs font-medium">角色名称</Label>
                <Input
                  autoFocus
                  className="h-9 text-sm"
                  placeholder="如：搭档 / 嘉宾 / 助播 / 女主播"
                  value={roleDraftName}
                  onChange={(e) => setRoleDraftName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && roleDraftName.trim()) void saveRoleModal()
                  }}
                />
                {roleModal.mode === 'create' && (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {(['搭档', '嘉宾', '助播', '女主播', '男主播'] as const)
                      .filter((preset) => !speakers.includes(preset))
                      .map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => setRoleDraftName(preset)}
                          className="rounded-md border border-dashed bg-background px-2 py-0.5 text-[11px] text-muted-foreground transition-colors hover:border-primary/45 hover:text-primary"
                        >
                          + {preset}
                        </button>
                      ))}
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs font-medium">专属声音</Label>
                <p className="text-[11.5px] text-muted-foreground">
                  写稿与多人直播时，凡是这个角色开口都会自动使用这里选的声音
                </p>
                <UnifiedVoicePicker
                  voiceId={roleDraftVoice}
                  onPick={setRoleDraftVoice}
                  emptyLabel="跟随主讲默认声音"
                  placeholder="为这个角色挑选一个声音"
                />
              </div>
            </div>
          ) : null}

          <DialogFooter className="flex items-center justify-between sm:justify-between">
            {roleModal?.mode === 'edit' && roleModal.name in (session?.speakerVoices ?? {}) ? (
              <Button
                variant="ghost"
                size="sm"
                className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                onClick={() => void onRemoveRole(roleModal.name)}
              >
                <Trash2 className="size-3.5" />
                移除角色
              </Button>
            ) : (
              <span />
            )}
            <div className="flex items-center gap-2">
              {roleModal?.mode === 'main' ? (
                <Button size="sm" onClick={onCloseRoleModal}>
                  完成
                </Button>
              ) : (
                <>
                  <Button variant="ghost" size="sm" onClick={onCloseRoleModal}>
                    取消
                  </Button>
                  <Button size="sm" disabled={!roleDraftName.trim()} onClick={() => void saveRoleModal()}>
                    {roleModal?.mode === 'create' ? '添加角色' : '保存配置'}
                  </Button>
                </>
              )}
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 2. 发音词典弹窗 */}
      <Dialog open={dictModalOpen} onOpenChange={onDictModalOpenChange}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>多音字 / 专有名词发音词典</DialogTitle>
          </DialogHeader>
          <div className="space-y-2 py-1">
            <p className="text-xs text-muted-foreground">
              每行一条，用等号分隔（如 <code className="font-mono">BMW=宝马</code>、<code className="font-mono">3系=三系</code>）。仅影响语音合成念法，不修改台本展示原文。
            </p>
            <Textarea
              autoFocus
              rows={7}
              className="font-mono text-xs leading-relaxed"
              placeholder={'BMW=宝马\n3系=三系\n重装=重装'}
              value={dictText}
              onChange={(e) => setDictText(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button variant="ghost" size="sm" onClick={() => onDictModalOpenChange(false)}>
              取消
            </Button>
            <Button
              size="sm"
              onClick={async () => {
                await onUpdateSession({ pronunciationDict: parsePronunciationDict(dictText) })
                onDictModalOpenChange(false)
                toast.success('发音词典已保存')
              }}
            >
              保存词典
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 3. 单段调音弹窗 */}
      <Dialog open={Boolean(tuneUnit)} onOpenChange={(o) => !o && onCloseTuneModal()}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>单段声音与语气微调</DialogTitle>
          </DialogHeader>
          {tuneUnit && (
            <div className="space-y-3.5 py-1">
              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">本段音色（留空 = 跟随主讲/角色）</Label>
                <SpeakerPicker value={segVoice} onChange={setSegVoice} placeholder="跟随本场默认" />
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs text-muted-foreground">本段说话语气</Label>
                <Textarea
                  rows={2}
                  className="text-xs"
                  value={segDelivery}
                  placeholder="如：压低声音像说悄悄话，报价格前停一拍"
                  onChange={(e) => setSegDelivery(e.target.value)}
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">语速（0.85~1.3）</Label>
                  <Input
                    className="h-8 text-xs"
                    value={segRate}
                    placeholder="默认 1.0"
                    onChange={(e) => setSegRate(e.target.value)}
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">音调（0.9~1.1）</Label>
                  <Input
                    className="h-8 text-xs"
                    value={segPitch}
                    placeholder="默认 1.0"
                    onChange={(e) => setSegPitch(e.target.value)}
                  />
                </div>
              </div>

              <div className="rounded-lg border bg-muted/20 p-3">
                <TtsAdvancedParams
                  voiceId={segVoice.trim() || session?.voiceId || ''}
                  values={segExtraParams}
                  onChange={setSegExtraParams}
                  hideKeys={['instruction', 'rate', 'speech_rate', 'pitch']}
                />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="ghost" size="sm" onClick={onCloseTuneModal}>
              取消
            </Button>
            <Button
              size="sm"
              disabled={segSynthBusy || !tuneUnit}
              onClick={async () => {
                if (!tuneUnit) return
                setSegSynthBusy(true)
                try {
                  const emotionVal =
                    typeof segExtraParams.emotion === 'string' && segExtraParams.emotion.trim()
                      ? segExtraParams.emotion.trim()
                      : undefined
                  const res = await window.api.draftUnit.synthesize(
                    tuneUnit.id,
                    segVoice.trim() || undefined,
                    {
                      delivery: segDelivery.trim(),
                      rate: segRate.trim() ? Number(segRate) : undefined,
                      pitch: segPitch.trim() ? Number(segPitch) : undefined,
                      emotion: emotionVal,
                      ttsParams: Object.keys(segExtraParams).length > 0 ? segExtraParams : undefined
                    }
                  )
                  if (!res.ok) toast.error('配音失败', { description: res.error })
                  else if (program) {
                    await onDraftsChanged()
                    onCloseTuneModal()
                    toast.success('本段已按新参数重新配音')
                  }
                } finally {
                  setSegSynthBusy(false)
                }
              }}
            >
              {segSynthBusy ? <Loader2 className="size-3.5 animate-spin" /> : <AudioWaveform className="size-3.5" />}
              保存并配音本段
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

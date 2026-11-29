import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import {
  broadcastModeOf,
  type DraftUnit,
  type DraftUnitInput,
  type ProduceAudioResult,
  type ProducePlanInfo,
  type ProduceVoiceOverride
} from '../../shared/types'
import { stripSpeechTags } from '../../shared/speechTags'
import { findCloneVoice, parseManualVoice } from '../../shared/voiceProvider'
import { findTtsCatalogVoice } from './providers/registry'
import type { ProjectFiles } from './ProjectFiles'
import type { ScriptService } from './ScriptService'
import type { StorageService } from './StorageService'
import type { TtsService } from './TtsService'
import { orderedDraftUnits, resolveDraftVoice } from './programUnits'

/** 粗估时长：中文口播约 4.5 字/秒（合成计划预计时长用，不是承诺） */
const CHARS_PER_SECOND = 4.5

/**
 * 节目话术底稿库与音频生产服务（V3 瘦身版）。
 * 彻底删除旧 pre/rendered 有声书分支：每段 DraftUnit 直接持有 audioPath / status / synthVoice，
 * 内容寻址缓存落在项目 audio/，合成、试听、开播装载、导出成品四条线共用同一份数据。
 */
export class DraftUnitService {
  /** 底稿变更（写/改/删/清空）：index.ts 接上 → 广播 { scope:'drafts', programId } */
  onDraftChanged: ((programId: string) => void) | null = null
  /** 单条状态变化广播（预合成与底稿改后重合成共用） */
  onEvent: ((u: DraftUnit) => void) | null = null
  /** 一批合成结束广播（UI 整体刷新） */
  onBatchDone: ((programId: string) => void) | null = null

  /** 正在后台合成的节目（重入转 dirty，跑完补一轮） */
  private readonly synthRunning = new Set<string>()
  private readonly synthDirty = new Set<string>()
  private readonly synthOverride = new Map<string, ProduceVoiceOverride | undefined>()

  constructor(
    private readonly storage: StorageService,
    private readonly tts: TtsService,
    private readonly script: ScriptService,
    private readonly files: ProjectFiles
  ) {}

  /** 后台把节目里 pending/failed 的条目按台本顺序合成就绪（带节目锁） */
  async kickSynthesis(programId: string, voiceOverride?: ProduceVoiceOverride): Promise<void> {
    this.synthOverride.set(programId, voiceOverride)
    if (this.synthRunning.has(programId)) {
      this.synthDirty.add(programId)
      return
    }
    this.synthRunning.add(programId)
    try {
      do {
        this.synthDirty.delete(programId)
        try {
          await this.synthesizeAll(programId, (u) => this.onEvent?.(u), undefined, this.synthOverride.get(programId))
        } catch (error) {
          console.warn(`[话术库] 后台合成中断：${error instanceof Error ? error.message : String(error)}`)
        }
      } while (this.synthDirty.has(programId))
    } finally {
      this.synthRunning.delete(programId)
      this.synthOverride.delete(programId)
      this.onBatchDone?.(programId)
    }
  }

  list(programId: string): DraftUnit[] {
    return this.storage.draftUnitList(programId)
  }

  /** 生成 Agent 的 draft_write 工具走这里：一次写一场景的一批桥段 */
  saveMany(
    programId: string,
    sceneId: string,
    items: {
      text: string
      textZh?: string
      bitType?: string
      delivery?: string
      rate?: number
      pitch?: number
      pauseAfterMs?: number
      personaId?: string
      voiceId?: string
      speaker?: string
      sources?: DraftUnit['sources']
    }[]
  ): DraftUnit[] {
    const existing = this.storage.draftUnitList(programId).filter((u) => u.sceneId === sceneId)
    let variantIdx = existing.reduce((max, u) => Math.max(max, u.variantIdx + 1), 0)
    return items
      .filter((item) => item.text.trim().length > 0)
      .map((item) =>
        this.save({
          programId,
          sceneId,
          variantIdx: variantIdx++,
          text: item.text.trim(),
          textZh: item.textZh?.trim() || undefined,
          bitType: item.bitType?.trim() ?? '',
          delivery: item.delivery?.trim() ?? '',
          rate: item.rate,
          pitch: item.pitch,
          pauseAfterMs: item.pauseAfterMs,
          voiceId: item.voiceId?.trim() ?? '',
          speaker: item.speaker,
          source: 'initial',
          sources: item.sources ?? []
        })
      )
  }

  /** 新建/编辑。文本变了则作废旧音频（待重新合成） */
  save(input: DraftUnitInput, id?: string): DraftUnit {
    if (!input.text.trim()) throw new Error('话术文本不能为空')
    const existing = id
      ? (this.storage.draftUnitList(input.programId).find((u) => u.id === id) ?? null)
      : null
    const textChanged = existing !== null && existing.text !== input.text.trim()
    const existingZhWasSameAsText =
      existing !== null &&
      Boolean(existing.textZh) &&
      (existing.textZh === existing.text || existing.textZh === stripSpeechTags(existing.text).trim())
    const nextTextZh = input.textZh?.trim()
      ? stripSpeechTags(input.textZh.trim())
      : textChanged && existingZhWasSameAsText
        ? stripSpeechTags(input.text.trim())
        : existing?.textZh
    const draftUnit: DraftUnit = {
      id: id ?? `ut-${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      programId: input.programId,
      sceneId: input.sceneId,
      variantIdx: input.variantIdx,
      seq: input.seq ?? existing?.seq ?? this.storage.draftUnitNextSeq(input.programId, input.sceneId),
      text: input.text.trim(),
      textZh: nextTextZh,
      bitType: input.bitType?.trim() ?? existing?.bitType ?? '',
      delivery: input.delivery?.trim() ?? existing?.delivery ?? '',
      speaker: input.speaker !== undefined ? input.speaker.trim().slice(0, 20) : existing?.speaker,
      rate: input.rate ?? existing?.rate,
      pitch: input.pitch ?? existing?.pitch,
      pauseAfterMs: input.pauseAfterMs ?? existing?.pauseAfterMs,
      voiceId: input.voiceId ?? '',
      audioPath: textChanged ? null : (existing?.audioPath ?? null),
      status: textChanged ? 'pending' : (existing?.status ?? 'pending'),
      error: textChanged ? undefined : existing?.error,
      source: input.source ?? 'initial',
      sources: input.sources ?? [],
      createdAt: existing?.createdAt ?? Date.now()
    }
    this.storage.draftUnitSave(draftUnit)
    this.onDraftChanged?.(input.programId)
    return draftUnit
  }

  remove(id: string): void {
    const existing = this.storage.draftUnitGet(id)
    this.storage.draftUnitDelete(id)
    this.deleteOrphanAudio([existing?.audioPath])
    if (existing) this.onDraftChanged?.(existing.programId)
  }

  clear(programId: string, sceneId?: string): void {
    const doomed = this.storage
      .draftUnitList(programId)
      .filter((u) => sceneId === undefined || u.sceneId === sceneId)
      .map((u) => u.audioPath)
    this.storage.draftUnitDeleteWhere(programId, sceneId)
    this.deleteOrphanAudio(doomed)
    this.onDraftChanged?.(programId)
  }

  /** 清空已合成音频（文稿不动，全部回到 pending 待重合成） */
  clearAudio(programId: string): number {
    const doomed: (string | null | undefined)[] = []
    let cleared = 0
    for (const u of this.storage.draftUnitList(programId)) {
      if (u.audioPath || u.status !== 'pending') {
        doomed.push(u.audioPath)
        this.storage.draftUnitSetAudio(u.id, 'pending', null, undefined, '')
        this.onEvent?.({ ...u, status: 'pending', audioPath: null, error: undefined, synthVoice: '' })
        if (u.audioPath) cleared++
      }
    }
    this.deleteOrphanAudio(doomed)
    return cleared
  }

  private deleteOrphanAudio(paths: (string | null | undefined)[]): void {
    const candidates = [...new Set(paths.filter((p): p is string => Boolean(p)))]
    if (candidates.length === 0) return
    const normalize = (value: string) => resolve(value).toLowerCase()
    const referenced = new Set(
      [...this.storage.draftUnitAllAudioPaths(), ...this.storage.poolItemReferencedAudioPaths()].map(normalize)
    )
    for (const path of candidates) {
      if (!this.files.isManaged(path)) continue
      if (referenced.has(normalize(path))) continue
      void this.files
        .deleteIfUnreferenced(path)
        .then((removed) => removed && console.log(`[话术库] 底稿删除，孤儿音频一并清掉：${path}`))
        .catch(() => undefined)
    }
  }

  /** 单独合成一段（取台本真实前后句作为韵律上下文） */
  async synthesizeOne(
    id: string,
    voice?: string,
    overrides?: {
      delivery?: string
      rate?: number
      pitch?: number
      emotion?: string
      ttsParams?: Record<string, string | number>
      speaker?: string
    }
  ): Promise<{ ok: boolean; error?: string }> {
    const found = this.storage.draftUnitGet(id)
    if (!found) return { ok: false, error: '底稿不存在' }
    const unit =
      overrides === undefined
        ? found
        : (() => {
            const next = {
              ...found,
              delivery: overrides.delivery ?? found.delivery,
              rate: overrides.rate,
              pitch: overrides.pitch,
              speaker: overrides.speaker ?? found.speaker
            }
            this.storage.draftUnitSave(next)
            return next
          })()
    const resolved = this.unitVoice(unit, unit.programId, voice)
    if (!resolved) return { ok: false, error: '这段没有可用音色：先选一个，或设置本场默认音色' }
    const neighbors = this.neighborsOf(unit.programId, unit.id)
    this.storage.draftUnitSetAudio(unit.id, 'synthesizing', unit.audioPath)
    this.onEvent?.({ ...unit, status: 'synthesizing' })
    try {
      const path = await this.synthesizeWithRetry(
        unit,
        resolved,
        this.storage.getConfig().tts.synthRetries,
        undefined,
        {
          emotion: overrides?.emotion,
          ttsParams: overrides?.ttsParams,
          prevText: neighbors.prevText,
          nextText: neighbors.nextText
        }
      )
      const warn = this.tts.qualityWarningOf(path)
      this.storage.draftUnitSetAudio(unit.id, 'ready', path, warn, resolved)
      this.onEvent?.({ ...unit, status: 'ready', audioPath: path, error: warn, synthVoice: resolved })
      return { ok: true }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.storage.draftUnitSetAudio(unit.id, 'failed', null, message.slice(0, 200))
      this.onEvent?.({ ...unit, status: 'failed', error: message })
      return { ok: false, error: message }
    }
  }

  /** 批量预合成：按台本顺序逐段合成 pending/failed 条目，每段自动携带真实上下文 */
  async synthesizeAll(
    programId: string,
    onProgress?: (u: DraftUnit) => void,
    signal?: AbortSignal,
    voiceOverride?: ProduceVoiceOverride
  ): Promise<{ done: number; failed: number }> {
    const ordered = orderedDraftUnits(this.script.getScript(programId), this.storage.draftUnitList(programId))
    const pending = ordered.filter((u) => u.status === 'pending' || u.status === 'failed')
    const explicit = voiceOverride?.voiceId?.trim() ?? ''
    const voiceOf = (u: DraftUnit) => this.unitVoice(u, programId, explicit)

    let done = 0
    let failed = 0
    const { synthRetries } = this.storage.getConfig().tts
    const pace = this.makePacer()
    for (const u of pending) {
      if (signal?.aborted) break
      const voice = voiceOf(u)
      const idx = ordered.findIndex((item) => item.id === u.id)
      const prevText = idx > 0 ? stripSpeechTags(ordered[idx - 1].text).trim().slice(-100) : undefined
      const nextText = idx >= 0 && idx < ordered.length - 1 ? stripSpeechTags(ordered[idx + 1].text).trim().slice(0, 100) : undefined
      this.storage.draftUnitSetAudio(u.id, 'synthesizing', u.audioPath)
      onProgress?.({ ...u, status: 'synthesizing' })
      try {
        await pace(voice)
        const audioPath = await this.synthesizeWithRetry(u, voice, synthRetries, signal, { prevText, nextText })
        const warn = this.tts.qualityWarningOf(audioPath)
        this.storage.draftUnitSetAudio(u.id, 'ready', audioPath, warn, voice)
        onProgress?.({ ...u, status: 'ready', audioPath, error: warn, synthVoice: voice })
        done++
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        this.storage.draftUnitSetAudio(u.id, 'failed', null, message.slice(0, 200))
        onProgress?.({ ...u, status: 'failed', error: message })
        failed++
      }
    }
    return { done, failed }
  }

  /** 统一音频生产入口：后台逐段合成全部待合成底稿 */
  async produceProgramAudio(programId: string, voiceOverride?: ProduceVoiceOverride): Promise<ProduceAudioResult> {
    const program = this.storage.programList().find((p) => p.id === programId) ?? null
    if (!program) {
      return { ok: false, mode: 'rolling', total: 0, done: 0, failed: 0, skipped: 0, error: '剧本不存在' }
    }
    const session = this.storage.sessionConfigLatest(programId)
    const all = this.storage.draftUnitList(programId)
    const pending = all.filter((u) => u.status === 'pending' || u.status === 'failed')
    void this.kickSynthesis(programId, voiceOverride)
    return {
      ok: true,
      mode: broadcastModeOf(session),
      total: all.length,
      done: 0,
      failed: 0,
      skipped: all.length - pending.length,
      notice: `已开始后台合成 ${pending.length} 段待合成文稿（可边播边合成）`
    }
  }

  /** 合成计划摘要（配音弹窗 / Agent 确认卡共用） */
  describeProducePlan(programId: string): ProducePlanInfo {
    const program = this.storage.programList().find((p) => p.id === programId) ?? null
    if (!program) return { ok: false, error: '剧本不存在' }
    const all = this.storage.draftUnitList(program.id)
    if (all.length === 0) return { ok: false, error: '剧本还没有文稿：先写稿，再配音' }
    const pending = all.filter((u) => u.status === 'pending' || u.status === 'failed')
    const ready = all.filter((u) => u.status === 'ready').length
    const totalChars = pending.reduce((sum, u) => sum + stripSpeechTags(u.text).trim().length, 0)
    const voice = this.defaultVoice(program.id)
    return {
      ok: true,
      segments: all.length,
      readyCount: ready,
      pendingSegments: pending.length,
      totalChars,
      estMinutes: Math.round((totalChars / CHARS_PER_SECOND / 60) * 10) / 10,
      modelDesc: '跟随本场配置（本场默认音色的路由）',
      voiceDesc: voice ? `本场默认音色：${this.voiceDisplayName(voice)}` : '本场还没选音色'
    }
  }

  private neighborsOf(programId: string, unitId: string): { prevText?: string; nextText?: string } {
    const ordered = orderedDraftUnits(this.script.getScript(programId), this.storage.draftUnitList(programId))
    const idx = ordered.findIndex((item) => item.id === unitId)
    if (idx < 0) return {}
    return {
      prevText: idx > 0 ? stripSpeechTags(ordered[idx - 1].text).trim().slice(-100) : undefined,
      nextText: idx < ordered.length - 1 ? stripSpeechTags(ordered[idx + 1].text).trim().slice(0, 100) : undefined
    }
  }

  private voiceDisplayName(voiceId: string): string {
    const clone = findCloneVoice(this.storage.listVoices(), voiceId)
    if (clone) return clone.name
    const manual = parseManualVoice(voiceId)
    if (manual) return manual.voice
    const hit = findTtsCatalogVoice(voiceId)[0]
    if (hit) {
      for (const group of hit.model.voices) {
        const found = group.voices.find((v) => v.id === voiceId)
        if (found) return found.name
      }
    }
    return voiceId
  }

  private makePacer(): (voice: string) => Promise<void> {
    const { synthIntervalMs } = this.storage.getConfig().tts
    let lastRequestAt = 0
    return async (voice: string) => {
      const interval = synthIntervalMs > 0 ? synthIntervalMs : this.tts.synthIntervalFor(voice || undefined)
      const waitMs = interval - (Date.now() - lastRequestAt)
      if (waitMs > 0) await new Promise((resolvePromise) => setTimeout(resolvePromise, waitMs))
      lastRequestAt = Date.now()
    }
  }

  private defaultVoice(programId: string): string {
    return (this.storage.sessionConfigLatest(programId)?.voiceId ?? '').trim()
  }

  private unitVoice(unit: DraftUnit, programId: string, overrideVoice?: string): string {
    return (
      (overrideVoice ?? '').trim() ||
      resolveDraftVoice(unit, this.storage.sessionConfigLatest(programId))
    )
  }

  private async synthesizeWithRetry(
    u: DraftUnit,
    voice: string,
    retries: number,
    signal?: AbortSignal,
    extraPerf?: {
      emotion?: string
      ttsParams?: Record<string, string | number>
      prevText?: string
      nextText?: string
    }
  ): Promise<string> {
    const hardError = (message: string) => /401|403|鉴权|凭据|invalid|unauthorized|forbidden/i.test(message)
    let lastError: unknown
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (signal?.aborted) throw new Error('已中止')
      if (attempt > 0) {
        console.warn(`[话术库] 合成重试（${u.id} 第 ${attempt} 次）`)
        await new Promise((resolvePromise) => setTimeout(resolvePromise, 2000 * attempt))
      }
      try {
        return await this.tts.synthesize(
          `draftUnit-${u.id}`,
          u.text,
          voice || undefined,
          signal,
          {
            instruction: u.delivery || undefined,
            rate: u.rate,
            pitch: u.pitch,
            emotion: extraPerf?.emotion,
            ttsParams: extraPerf?.ttsParams,
            prevText: extraPerf?.prevText,
            nextText: extraPerf?.nextText
          },
          u.programId
        )
      } catch (error) {
        lastError = error
        const message = error instanceof Error ? error.message : String(error)
        if (signal?.aborted || hardError(message) || attempt === retries) break
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError))
  }
}

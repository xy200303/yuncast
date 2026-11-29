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
import { findTtsCatalogVoice } from '../providers/registry'
import type { ProjectFiles } from './ProjectFiles'
import type { ProgramService } from './ProgramService'
import type { StorageService } from '../db/StorageService'
import type { TtsService } from '../tts/TtsService'
import { computeEnergyArcRate } from '../audio/prosodyArc'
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

  /** 正在后台合成的节目（重入转 dirty，跑完补一轮；删稿/清音频/换模型时可立即 abort 在途合成） */
  private readonly synthRunning = new Set<string>()
  private readonly synthDirty = new Set<string>()
  private readonly synthOverride = new Map<string, ProduceVoiceOverride | undefined>()
  private readonly synthAborts = new Map<string, AbortController>()

  constructor(
    private readonly storage: StorageService,
    private readonly tts: TtsService,
    private readonly programs: ProgramService,
    private readonly files: ProjectFiles
  ) {}

  /** 中止某节目正在跑的在途批量合成任务（清稿、清音频、换音色时防止旧任务回来覆写新状态） */
  abortProgramSynthesis(programId: string): void {
    const ctrl = this.synthAborts.get(programId)
    if (ctrl) {
      ctrl.abort()
      this.synthAborts.delete(programId)
    }
    this.synthDirty.delete(programId)
  }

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
        const ctrl = new AbortController()
        this.synthAborts.set(programId, ctrl)
        try {
          await this.synthesizeAll(
            programId,
            (u) => this.onEvent?.(u),
            ctrl.signal,
            this.synthOverride.get(programId)
          )
        } catch (error) {
          if (!ctrl.signal.aborted) {
            console.warn(`[话术库] 后台合成中断：${error instanceof Error ? error.message : String(error)}`)
          }
        } finally {
          if (this.synthAborts.get(programId) === ctrl) {
            this.synthAborts.delete(programId)
          }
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

  /** 新建/编辑。任何会影响实际发声的字段（文本/角色/音色/演法/语速/音调）变了都立即作废旧音频与旧 synthVoice */
  save(input: DraftUnitInput, id?: string): DraftUnit {
    if (!input.text.trim()) throw new Error('话术文本不能为空')
    const existing = id
      ? (this.storage.draftUnitList(input.programId).find((u) => u.id === id) ?? null)
      : null
    const nextText = input.text.trim()
    const nextDelivery = input.delivery?.trim() ?? existing?.delivery ?? ''
    const nextSpeaker = input.speaker !== undefined ? input.speaker.trim().slice(0, 20) : (existing?.speaker ?? '')
    const nextRate = input.rate ?? existing?.rate
    const nextPitch = input.pitch ?? existing?.pitch
    const nextVoiceId = input.voiceId ?? ''

    const textChanged = existing !== null && existing.text !== nextText
    const audioInvalidated =
      existing !== null &&
      (textChanged ||
        (existing.speaker ?? '') !== nextSpeaker ||
        (existing.voiceId ?? '') !== nextVoiceId ||
        (existing.delivery ?? '') !== nextDelivery ||
        existing.rate !== nextRate ||
        existing.pitch !== nextPitch)

    const existingZhWasSameAsText =
      existing !== null &&
      Boolean(existing.textZh) &&
      (existing.textZh === existing.text || existing.textZh === stripSpeechTags(existing.text).trim())
    const nextTextZh = input.textZh?.trim()
      ? stripSpeechTags(input.textZh.trim())
      : textChanged && existingZhWasSameAsText
        ? stripSpeechTags(nextText)
        : existing?.textZh
    const draftUnit: DraftUnit = {
      id: id ?? `ut-${randomUUID().replace(/-/g, '').slice(0, 12)}`,
      programId: input.programId,
      sceneId: input.sceneId,
      variantIdx: input.variantIdx,
      seq: input.seq ?? existing?.seq ?? this.storage.draftUnitNextSeq(input.programId, input.sceneId),
      text: nextText,
      textZh: nextTextZh,
      bitType: input.bitType?.trim() ?? existing?.bitType ?? '',
      delivery: nextDelivery,
      speaker: nextSpeaker || undefined,
      rate: nextRate,
      pitch: nextPitch,
      pauseAfterMs: input.pauseAfterMs ?? existing?.pauseAfterMs,
      voiceId: nextVoiceId,
      synthVoice: audioInvalidated ? '' : (existing?.synthVoice ?? ''),
      audioPath: audioInvalidated ? null : (existing?.audioPath ?? null),
      status: audioInvalidated ? 'pending' : (existing?.status ?? 'pending'),
      error: audioInvalidated ? undefined : existing?.error,
      source: input.source ?? 'initial',
      sources: input.sources ?? [],
      createdAt: existing?.createdAt ?? Date.now()
    }
    this.storage.draftUnitSave(draftUnit)
    if (audioInvalidated && existing?.audioPath) {
      this.deleteOrphanAudio([existing.audioPath])
    }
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
    if (sceneId === undefined) this.abortProgramSynthesis(programId)
    const doomed = this.storage
      .draftUnitList(programId)
      .filter((u) => sceneId === undefined || u.sceneId === sceneId)
      .map((u) => u.audioPath)
    this.storage.draftUnitDeleteWhere(programId, sceneId)
    this.deleteOrphanAudio(doomed)
    this.onDraftChanged?.(programId)
  }

  /** 清空已合成音频（文稿不动，全部回到 pending 待重合成，同时中止在途旧合成防回写） */
  clearAudio(programId: string): number {
    this.abortProgramSynthesis(programId)
    const doomed: (string | null | undefined)[] = []
    let cleared = 0
    for (const u of this.storage.draftUnitList(programId)) {
      if (u.audioPath || u.status !== 'pending' || u.synthVoice) {
        doomed.push(u.audioPath)
        this.storage.draftUnitSetAudio(u.id, 'pending', null, undefined, '')
        this.onEvent?.({ ...u, status: 'pending', audioPath: null, error: undefined, synthVoice: '' })
        if (u.audioPath) cleared++
      }
    }
    this.deleteOrphanAudio(doomed)
    this.onDraftChanged?.(programId)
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
              voiceId: (voice ?? '').trim(),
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
    const textSnapshot = unit.text
    const deliverySnapshot = unit.delivery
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
      // 写回前防竞态校验：合成期间若段落已被删、或文本/演法/目标音色已被改写，绝不能把旧音频贴到新稿子上
      const latest = this.storage.draftUnitGet(unit.id)
      const latestVoice = latest ? this.unitVoice(latest, latest.programId, voice) : ''
      if (
        !latest ||
        latest.text !== textSnapshot ||
        (latest.delivery ?? '') !== (deliverySnapshot ?? '') ||
        latestVoice !== resolved
      ) {
        if (latest) {
          this.storage.draftUnitSetAudio(latest.id, 'pending', null, undefined, '')
          this.onEvent?.({ ...latest, status: 'pending', audioPath: null, synthVoice: '' })
        }
        return { ok: false, error: '合成期间文稿或音色已变更，旧音频已自动丢弃，请重新配音' }
      }
      const warn = this.tts.qualityWarningOf(path)
      this.storage.draftUnitSetAudio(unit.id, 'ready', path, warn, resolved)
      this.onEvent?.({ ...latest, status: 'ready', audioPath: path, error: warn, synthVoice: resolved })
      return { ok: true }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      const latest = this.storage.draftUnitGet(unit.id)
      if (latest && latest.text === textSnapshot) {
        this.storage.draftUnitSetAudio(unit.id, 'failed', null, message.slice(0, 200), '')
        this.onEvent?.({ ...latest, status: 'failed', audioPath: null, error: message, synthVoice: '' })
      }
      return { ok: false, error: message }
    }
  }

  /** 批量预合成：按台本顺序逐段合成 pending/failed（以及 synthVoice 与当前目标音色失配的过期段） */
  async synthesizeAll(
    programId: string,
    onProgress?: (u: DraftUnit) => void,
    signal?: AbortSignal,
    voiceOverride?: ProduceVoiceOverride
  ): Promise<{ done: number; failed: number }> {
    const ordered = orderedDraftUnits(this.programs.getOutline(programId), this.storage.draftUnitList(programId))
    const explicit = voiceOverride?.voiceId?.trim() ?? ''
    const voiceOf = (u: DraftUnit) => this.unitVoice(u, programId, explicit)
    const pending = ordered.filter(
      (u) =>
        u.status === 'pending' ||
        u.status === 'failed' ||
        !u.audioPath ||
        ((u.synthVoice ?? '') !== '' && u.synthVoice !== voiceOf(u))
    )

    let done = 0
    let failed = 0
    const { synthRetries } = this.storage.getConfig().tts
    const pace = this.makePacer()
    for (const u of pending) {
      if (signal?.aborted) break
      const freshBefore = this.storage.draftUnitGet(u.id)
      if (!freshBefore) continue
      const voice = voiceOf(freshBefore)
      const textSnapshot = freshBefore.text
      const deliverySnapshot = freshBefore.delivery
      const idx = ordered.findIndex((item) => item.id === u.id)
      const prevText = idx > 0 ? stripSpeechTags(ordered[idx - 1].text).trim().slice(-100) : undefined
      const nextText = idx >= 0 && idx < ordered.length - 1 ? stripSpeechTags(ordered[idx + 1].text).trim().slice(0, 100) : undefined
      this.storage.draftUnitSetAudio(u.id, 'synthesizing', null, undefined, '')
      onProgress?.({ ...freshBefore, status: 'synthesizing', audioPath: null, synthVoice: '' })
      try {
        await pace(voice)
        if (signal?.aborted) break
        const audioPath = await this.synthesizeWithRetry(freshBefore, voice, synthRetries, signal, { prevText, nextText })
        if (signal?.aborted) break
        // 写回前硬核防竞态：若合成耗时期间文稿文本或目标音色已被改写，丢弃旧音频重标 dirty 再跑一轮
        const latest = this.storage.draftUnitGet(u.id)
        if (!latest) continue
        if (
          latest.text !== textSnapshot ||
          (latest.delivery ?? '') !== (deliverySnapshot ?? '') ||
          voiceOf(latest) !== voice
        ) {
          this.storage.draftUnitSetAudio(u.id, 'pending', null, undefined, '')
          onProgress?.({ ...latest, status: 'pending', audioPath: null, synthVoice: '' })
          this.synthDirty.add(programId)
          continue
        }
        const warn = this.tts.qualityWarningOf(audioPath)
        this.storage.draftUnitSetAudio(u.id, 'ready', audioPath, warn, voice)
        onProgress?.({ ...latest, status: 'ready', audioPath, error: warn, synthVoice: voice })
        done++
      } catch (error) {
        if (signal?.aborted) {
          const latest = this.storage.draftUnitGet(u.id)
          if (latest && latest.status === 'synthesizing') {
            this.storage.draftUnitSetAudio(u.id, 'pending', null, undefined, '')
            onProgress?.({ ...latest, status: 'pending', audioPath: null, synthVoice: '' })
          }
          break
        }
        const message = error instanceof Error ? error.message : String(error)
        const latest = this.storage.draftUnitGet(u.id)
        if (latest && latest.text === textSnapshot) {
          this.storage.draftUnitSetAudio(u.id, 'failed', null, message.slice(0, 200), '')
          onProgress?.({ ...latest, status: 'failed', audioPath: null, error: message, synthVoice: '' })
        }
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
    const ordered = orderedDraftUnits(this.programs.getOutline(programId), this.storage.draftUnitList(programId))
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
            rate: computeEnergyArcRate({ id: u.id, bitType: u.bitType, explicitRate: u.rate }),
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

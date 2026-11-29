import { existsSync } from 'node:fs'
import type {
  DraftUnit,
  ProgramAudioProgress,
  Script,
  SessionConfig
} from '../../shared/types'

/** 段落在场景内的叙事顺序：创作序号优先，其次入库时间 */
export function narrativeOrder(list: DraftUnit[]): DraftUnit[] {
  return [...list].sort((a, b) => a.seq - b.seq || a.createdAt - b.createdAt)
}

/** 按剧本场景顺序 → 场内 seq → 入库时间排列全部底稿（导出、装播、进度统计统一口径） */
export function orderedDraftUnits(script: Script | null, draftUnits: DraftUnit[]): DraftUnit[] {
  const sceneOrder = new Map((script?.scenes ?? []).map((s, i) => [s.id, i]))
  const orderOf = (sceneId: string): number => sceneOrder.get(sceneId) ?? Number.MAX_SAFE_INTEGER
  return [...draftUnits].sort(
    (a, b) => orderOf(a.sceneId) - orderOf(b.sceneId) || a.seq - b.seq || a.createdAt - b.createdAt
  )
}

/**
 * 一段底稿最终用哪把嗓子：主播映射 > 段落音色快照 > 本场默认音色。
 * 合成、装载、卡片展示都走这一个口径，避免「库里合的是苏瑶、界面显示芊悦」。
 */
export function resolveDraftVoice(unit: DraftUnit, session?: SessionConfig | null): string {
  const speaker = (unit.speaker ?? '').trim()
  const mapped = speaker ? (session?.speakerVoices?.[speaker] ?? '').trim() : ''
  return mapped || unit.voiceId.trim() || (session?.voiceId ?? '').trim()
}

/** 节目音频进度统计：直接基于 DraftUnit 状态与音频文件存在性，零冗余 rendered 镜像层 */
export function audioProgress(draftUnits: DraftUnit[]): ProgramAudioProgress {
  const progress: ProgramAudioProgress = {
    total: draftUnits.length,
    ready: 0,
    synthesizing: 0,
    pending: 0,
    failed: 0,
    stale: 0
  }
  for (const unit of draftUnits) {
    if (unit.status === 'ready') {
      if (unit.audioPath && existsSync(unit.audioPath)) progress.ready++
      else progress.failed++
    } else if (unit.status === 'synthesizing') {
      progress.synthesizing++
    } else if (unit.status === 'failed') {
      progress.failed++
    } else {
      progress.pending++
    }
  }
  return progress
}

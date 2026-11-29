import type { DatabaseSync } from 'node:sqlite'
import type {
  BroadcastEvent,
  BroadcastSession,
  DraftUnit,
  PartialDeep,
  PoolItem,
  PoolItemStatus,
  PoolLane,
  PoolReplyTo,
  ProgramLanguage,
  SessionConfig,
  Trigger
} from '../../shared/types'

export type StoredValue = string | { __enc: string }

export const SECRET_KEYS = [
  'stream.streamKey',
  'comment.connectorToken',
  'mcp.token'
] as const

export const ACTIVE_STATUSES: PoolItemStatus[] = ['pending', 'synthesizing', 'ready', 'playing']

export function getPath(obj: Record<string, unknown>, path: string): unknown {
  return path.split('.').reduce<unknown>((acc, key) => {
    if (acc && typeof acc === 'object') return (acc as Record<string, unknown>)[key]
    return undefined
  }, obj)
}

export function setPath(obj: Record<string, unknown>, path: string, value: unknown): void {
  const segments = path.split('.')
  const last = segments.pop()!
  let parent = obj
  for (const seg of segments) parent = parent[seg] as Record<string, unknown>
  parent[last] = value
}

export function mergeDeep<T>(target: T, patch: PartialDeep<T>): T {
  if (!patch || typeof patch !== 'object') return target
  const out: Record<string, unknown> = { ...(target as Record<string, unknown>) }
  for (const [key, value] of Object.entries(patch)) {
    const current = out[key]
    if (
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      current &&
      typeof current === 'object'
    ) {
      out[key] = mergeDeep(current, value as PartialDeep<typeof current>)
    } else if (value !== undefined) {
      out[key] = value
    }
  }
  return out as T
}

export interface PoolItemRow {
  id: unknown
  live_session_id: unknown
  program_id: unknown
  text: unknown
  text_zh?: unknown
  turn_id: unknown
  seq: unknown
  voice_id: unknown
  source_actor_id: unknown
  source_kind: unknown
  lane: unknown
  dedupe_key: unknown
  expires_at: unknown
  reply_to: unknown
  status: unknown
  audio_path: unknown
  speech_text: unknown
  delivery: unknown
  rate: unknown
  pitch: unknown
  emotion: unknown
  emotion_scale: unknown
  pause_after_ms: unknown
  stream: unknown
  origin_draft_unit_id: unknown
  error: unknown
  sort_order: unknown
  queue_seq: unknown
  created_at: unknown
  played_at: unknown
}

export function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function num(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined
}

const PROGRAM_LANGUAGES: ProgramLanguage[] = [
  'auto', 'Chinese', 'English', 'Japanese', 'Korean', 'German', 'French', 'Russian',
  'Italian', 'Spanish', 'Portuguese', 'Thai', 'Vietnamese', 'Indonesian', 'Malay',
  'Filipino', 'Khmer', 'Lao', 'Burmese'
]

function programLanguageOf(value: unknown): ProgramLanguage {
  const raw = str(value)
  return (PROGRAM_LANGUAGES as string[]).includes(raw) ? (raw as ProgramLanguage) : 'auto'
}

export function parseJson<T>(value: unknown, fallback: T): T {
  const raw = str(value)
  if (!raw) return fallback
  try {
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

export function rowToItem(row: PoolItemRow): PoolItem {
  let replyTo: PoolReplyTo | undefined
  const rawReplyTo = str(row.reply_to)
  if (rawReplyTo) {
    try {
      replyTo = JSON.parse(rawReplyTo) as PoolReplyTo
    } catch {
      replyTo = undefined
    }
  }
  return {
    id: str(row.id),
    sessionId: str(row.live_session_id),
    programId: str(row.program_id),
    text: str(row.text),
    textZh: str(row.text_zh) || undefined,
    turnId: str(row.turn_id),
    seq: num(row.seq) ?? 0,
    voiceId: str(row.voice_id),
    source: {
      agentId: str(row.source_actor_id),
      kind: (str(row.source_kind) || 'manual') as PoolItem['source']['kind']
    },
    lane: (str(row.lane) || 'normal') as PoolLane,
    dedupeKey: str(row.dedupe_key) || undefined,
    expiresAt: num(row.expires_at),
    replyTo,
    status: (str(row.status) || 'pending') as PoolItemStatus,
    audioPath: str(row.audio_path) || undefined,
    speechText: str(row.speech_text) || undefined,
    delivery: str(row.delivery) || undefined,
    rate: num(row.rate),
    pitch: num(row.pitch),
    emotion: str(row.emotion) || undefined,
    emotionScale: num(row.emotion_scale),
    pauseAfterMs: num(row.pause_after_ms),
    stream: num(row.stream) === 1,
    originDraftUnitId: str(row.origin_draft_unit_id) || undefined,
    error: str(row.error) || undefined,
    sortOrder: num(row.sort_order),
    queueSeq: num(row.queue_seq),
    createdAt: num(row.created_at) ?? 0,
    playedAt: num(row.played_at)
  }
}

export function rowToSessionConfig(row: Record<string, unknown>): SessionConfig {
  const preset = str(row.preset)
  const triggerIds = parseJson<unknown>(row.enabled_trigger_ids, [])
  return {
    id: str(row.id),
    programId: str(row.program_id),
    language: programLanguageOf(row.language),
    contentType: (['solo', 'conversation', 'reading', 'roleplay'] as string[]).includes(str(row.content_type))
      ? (str(row.content_type) as SessionConfig['contentType'])
      : 'solo',
    instruction: str(row.instruction),
    preset: (['audiobook', 'commerce', 'chat', 'stage'].includes(preset) ? preset : '') as SessionConfig['preset'],
    contentSource: str(row.content_source) === 'infinite' ? 'infinite' : 'script',
    synthMode: str(row.synth_mode) === 'realtime' ? 'realtime' : 'async',
    endMode:
      str(row.end_mode) === 'stop' || str(row.end_mode) === 'forever'
        ? (str(row.end_mode) as SessionConfig['endMode'])
        : 'loop',
    audioPolicy: str(row.audio_policy) === 'rebuild' ? 'rebuild' : 'reuse',
    allowLiveEvents: num(row.allow_live_events) !== 0,
    enabledTriggerIds: Array.isArray(triggerIds) ? triggerIds.map(String).filter(Boolean) : [],
    voiceId: str(row.voice_id),
    speakerVoices: parseJson<Record<string, string>>(row.speaker_voices, {}),
    ttsParams: parseJson<Record<string, string | number>>(row.tts_params, {}),
    pronunciationDict: parseJson<Record<string, string>>(row.pronunciation_dict, {}),
    styleDna: str(row.style_dna),
    createdAt: num(row.created_at) ?? 0
  }
}

export function rowToSession(row: Record<string, unknown>): BroadcastSession {
  return {
    id: str(row.id),
    programId: str(row.program_id),
    programName: str(row.program_name),
    directorModelDesc: str(row.director_model_desc),
    startedAt: num(row.started_at) ?? 0,
    endedAt: num(row.ended_at) ?? 0,
    endReason: str(row.end_reason) as BroadcastSession['endReason'],
    stats: parseJson(row.stats, { played: 0, comments: 0, replies: 0 }),
    summary: str(row.summary)
  }
}

export function rowToEvent(row: Record<string, unknown>): BroadcastEvent {
  return {
    id: str(row.id),
    sessionId: str(row.live_session_id),
    ts: num(row.ts) ?? 0,
    kind: (str(row.kind) || 'event') as BroadcastEvent['kind'],
    payload: parseJson(row.payload, {})
  }
}

export function rowToDraftUnit(r: Record<string, unknown>): DraftUnit {
  return {
    id: str(r.id),
    programId: str(r.program_id),
    sceneId: str(r.scene_id),
    variantIdx: num(r.variant_idx) ?? 0,
    seq: num(r.seq) ?? 0,
    text: str(r.text),
    bitType: str(r.bit_type),
    delivery: str(r.delivery),
    speaker: str(r.speaker) || undefined,
    rate: num(r.rate),
    pitch: num(r.pitch),
    pauseAfterMs: num(r.pause_after_ms),
    voiceId: str(r.voice_id),
    textZh: str(r.text_zh) || undefined,
    audioPath: str(r.audio_path) || null,
    synthVoice: str(r.synth_voice),
    status: (str(r.status) || 'pending') as DraftUnit['status'],
    error: str(r.error) || undefined,
    source: str(r.source) === 'adopted' ? 'adopted' : 'initial',
    sources: parseJson<DraftUnit['sources']>(r.sources, []),
    createdAt: num(r.created_at) ?? 0
  }
}


export function rowToTrigger(r: Record<string, unknown>): Trigger {
  const json = (value: unknown): Record<string, unknown> | undefined => {
    try {
      const parsed = JSON.parse(str(value) || '')
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : undefined
    } catch {
      return undefined
    }
  }
  return {
    id: str(r.id),
    name: str(r.name),
    enabled: num(r.enabled) !== 0,
    on: { event: str(r.on_event), filter: json(r.on_filter) },
    target: (json(r.target) ?? { agentId: 'anchor', mode: 'task' }) as Trigger['target'],
    throttle: json(r.throttle) as Trigger['throttle']
  }
}

/** 初始化全局应用库（yuncast.db）表结构与索引，并无感升级旧列名 */
export function initAppTables(adb: DatabaseSync, createModelConnectionsTable: () => void): void {
    adb.exec(`
      CREATE TABLE IF NOT EXISTS triggers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        on_event TEXT NOT NULL,
        on_filter TEXT,
        target TEXT NOT NULL,
        throttle TEXT,
        created_at INTEGER NOT NULL
      )
    `)
    // 提示词模板（导演手册）：**有行 = 用户手改过，没行 = 用代码里的默认**。
    // 所以这里不播种、也不存「是否默认」标记——恢复默认就是把行删掉。
    adb.exec(`
      CREATE TABLE IF NOT EXISTS prompt_templates (
        key TEXT PRIMARY KEY,
        content TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `)
    // 项目清单：内容在各自的 <目录>/project.db，这里只记在哪、叫什么、最近打开
    adb.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        path TEXT NOT NULL,
        name TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        last_opened_at INTEGER NOT NULL DEFAULT 0
      )
    `)
    adb.exec('CREATE INDEX IF NOT EXISTS projects_recent ON projects(last_opened_at DESC)')
    // 音色库（M8 声音克隆）：全局资源，跨项目复用
    adb.exec(`
      CREATE TABLE IF NOT EXISTS voices (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        provider TEXT NOT NULL DEFAULT 'volcano',
        voice_type TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL DEFAULT '',
        connection_id TEXT NOT NULL DEFAULT '',
        instruction TEXT NOT NULL DEFAULT '',
        sample_path TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'training',
        error TEXT NOT NULL DEFAULT '',
        authorized INTEGER NOT NULL DEFAULT 0,
        authorized_at INTEGER,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `)
    createModelConnectionsTable()
    // 语音合成的服务商接入（设置 → 语音合成）：一个条目 = 一个服务商账号 + 一份凭据 + 它的模型与参数
    adb.exec(`
      CREATE TABLE IF NOT EXISTS tts_connections (
        id TEXT PRIMARY KEY,
        provider_id TEXT NOT NULL,
        name TEXT NOT NULL DEFAULT '',
        params TEXT NOT NULL DEFAULT '{}',
        models TEXT NOT NULL DEFAULT '[]',
        realtime INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `)
    // 用量采集（数据页用量看板）：LLM 每次请求一条 usage_records，TTS 每次合成一条 tts_records
    adb.exec(`
      CREATE TABLE IF NOT EXISTS usage_records (
        id TEXT PRIMARY KEY,
        ts INTEGER NOT NULL,
        program_id TEXT,
        connection_id TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL DEFAULT '',
        kind TEXT NOT NULL DEFAULT 'chat',
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        cache_read INTEGER NOT NULL DEFAULT 0,
        cache_write INTEGER NOT NULL DEFAULT 0,
        estimated INTEGER NOT NULL DEFAULT 0,
        cost REAL
      )
    `)
    const ensureProgramIdColumn = (table: 'usage_records' | 'tts_records'): void => {
      const cols = adb.prepare(`PRAGMA table_info(${table})`).all() as { name?: string }[]
      const names = new Set(cols.map((c) => c.name))
      if (names.has('program_id')) return
      if (names.has('script_id')) {
        adb.exec(`ALTER TABLE ${table} RENAME COLUMN script_id TO program_id`)
      } else {
        adb.exec(`ALTER TABLE ${table} ADD COLUMN program_id TEXT`)
      }
    }
    ensureProgramIdColumn('usage_records')
    adb.exec('DROP INDEX IF EXISTS usage_records_script')
    adb.exec('CREATE INDEX IF NOT EXISTS usage_records_ts ON usage_records(ts)')
    adb.exec('CREATE INDEX IF NOT EXISTS usage_records_program ON usage_records(program_id, ts)')
    adb.exec(`
      CREATE TABLE IF NOT EXISTS tts_records (
        id TEXT PRIMARY KEY,
        ts INTEGER NOT NULL,
        program_id TEXT,
        connection_id TEXT NOT NULL DEFAULT '',
        model_id TEXT NOT NULL DEFAULT '',
        voice_id TEXT NOT NULL DEFAULT '',
        chars INTEGER NOT NULL DEFAULT 0,
        cost REAL
      )
    `)
    ensureProgramIdColumn('tts_records')
    adb.exec('DROP INDEX IF EXISTS tts_records_script')
    adb.exec('CREATE INDEX IF NOT EXISTS tts_records_ts ON tts_records(ts)')
    adb.exec('CREATE INDEX IF NOT EXISTS tts_records_program ON tts_records(program_id, ts)')

}

/** 兼容已有项目库：若 session_configs 尚无扩展列则无感补齐 */
export function ensureSessionExtraColumns(db: DatabaseSync): void {
    try {
      const cols = db.prepare('PRAGMA table_info(session_configs)').all() as { name?: string }[]
      if (cols.length === 0) return
      const names = new Set(cols.map((c) => c.name))
      if (!names.has('tts_params')) {
        db.exec("ALTER TABLE session_configs ADD COLUMN tts_params TEXT NOT NULL DEFAULT '{}'")
      }
      if (!names.has('pronunciation_dict')) {
        db.exec("ALTER TABLE session_configs ADD COLUMN pronunciation_dict TEXT NOT NULL DEFAULT '{}'")
      }
      if (!names.has('style_dna')) {
        db.exec("ALTER TABLE session_configs ADD COLUMN style_dna TEXT NOT NULL DEFAULT ''")
      }
    } catch {
      // 忽略异常，避免影响旧库打开
    }
}

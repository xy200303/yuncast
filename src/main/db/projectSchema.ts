import { DatabaseSync } from 'node:sqlite'

/**
 * 单个项目的库结构（`<项目目录>/project.db`）。
 *
 * 一个项目 = 一个目录 = 一个库：项目信息、场次、底稿、导演对话都在同一个文件里，
 * 拷走目录就是完整备份。应用级数据（音色库、模型接入、全局设置）不在这里，见 StorageService。
 */
export const PROJECT_SCHEMA_VERSION = 11

export type ProjectMeta = {
  id: string
  name: string
  type: 'authored' | 'live' | 'realtime'
  createdAt: number
  updatedAt: number
}

const CONTENT_TABLES_WITH_PROGRAM_ID = [
  'session_configs',
  'draft_units',
  'pool_items',
  'live_sessions',
  'director_sessions',
  'director_timeline'
] as const

/** 项目库的业务表：场景、底稿、话术池、场次、对话——全部以 program_id 归属，彻底移除历史 script_id 概念 */
const CONTENT_DDL = `
  CREATE TABLE IF NOT EXISTS session_configs (
    id TEXT PRIMARY KEY,
    program_id TEXT NOT NULL,
    language TEXT NOT NULL DEFAULT 'Chinese',
    content_type TEXT NOT NULL DEFAULT 'solo',
    instruction TEXT NOT NULL DEFAULT '',
    preset TEXT NOT NULL DEFAULT '',
    content_source TEXT NOT NULL DEFAULT 'script',
    synth_mode TEXT NOT NULL DEFAULT 'async',
    end_mode TEXT NOT NULL DEFAULT 'loop',
    audio_policy TEXT NOT NULL DEFAULT 'reuse',
    allow_live_events INTEGER NOT NULL DEFAULT 1,
    enabled_trigger_ids TEXT NOT NULL DEFAULT '[]',
    voice_id TEXT NOT NULL DEFAULT '',
    speaker_voices TEXT NOT NULL DEFAULT '{}',
    tts_params TEXT NOT NULL DEFAULT '{}',
    pronunciation_dict TEXT NOT NULL DEFAULT '{}',
    style_dna TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS session_configs_program ON session_configs(program_id, created_at DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS session_configs_program_unique ON session_configs(program_id);

  CREATE TABLE IF NOT EXISTS draft_units (
    id TEXT PRIMARY KEY,
    program_id TEXT NOT NULL,
    scene_id TEXT NOT NULL DEFAULT '',
    variant_idx INTEGER NOT NULL DEFAULT 0,
    seq INTEGER NOT NULL DEFAULT 0,
    text TEXT NOT NULL,
    bit_type TEXT NOT NULL DEFAULT '',
    delivery TEXT NOT NULL DEFAULT '',
    speaker TEXT NOT NULL DEFAULT '',
    rate REAL,
    pitch REAL,
    pause_after_ms INTEGER,
    voice_id TEXT NOT NULL DEFAULT '',
    synth_voice TEXT NOT NULL DEFAULT '',
    audio_path TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    error TEXT,
    source TEXT NOT NULL DEFAULT 'initial',
    sources TEXT NOT NULL DEFAULT '[]',
    text_zh TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS draft_units_program ON draft_units(program_id, scene_id, status);

  CREATE TABLE IF NOT EXISTS pool_items (
    id TEXT PRIMARY KEY,
    live_session_id TEXT NOT NULL DEFAULT '',
    program_id TEXT NOT NULL DEFAULT '',
    text TEXT NOT NULL,
    turn_id TEXT NOT NULL,
    seq INTEGER NOT NULL DEFAULT 0,
    voice_id TEXT NOT NULL DEFAULT '',
    source_actor_id TEXT NOT NULL DEFAULT '',
    source_kind TEXT NOT NULL DEFAULT 'manual',
    lane TEXT NOT NULL DEFAULT 'normal',
    dedupe_key TEXT,
    expires_at INTEGER,
    reply_to TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    audio_path TEXT,
    error TEXT,
    sort_order INTEGER,
    queue_seq INTEGER,
    origin_draft_unit_id TEXT,
    stream INTEGER NOT NULL DEFAULT 0,
    speech_text TEXT,
    delivery TEXT,
    rate REAL,
    pitch REAL,
    emotion TEXT,
    emotion_scale REAL,
    pause_after_ms INTEGER,
    created_at INTEGER NOT NULL,
    played_at INTEGER,
    text_zh TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS pool_items_status ON pool_items(status, created_at);

  CREATE TABLE IF NOT EXISTS live_sessions (
    id TEXT PRIMARY KEY,
    program_id TEXT NOT NULL,
    program_name TEXT NOT NULL DEFAULT '',
    director_model_desc TEXT NOT NULL DEFAULT '',
    started_at INTEGER NOT NULL,
    ended_at INTEGER NOT NULL DEFAULT 0,
    end_reason TEXT NOT NULL DEFAULT '',
    stats TEXT NOT NULL DEFAULT '{}',
    summary TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS live_sessions_program ON live_sessions(program_id, started_at);

  CREATE TABLE IF NOT EXISTS broadcast_events (
    id TEXT PRIMARY KEY,
    live_session_id TEXT NOT NULL,
    ts INTEGER NOT NULL,
    kind TEXT NOT NULL,
    payload TEXT NOT NULL DEFAULT '{}'
  );
  CREATE INDEX IF NOT EXISTS broadcast_events_session ON broadcast_events(live_session_id, ts);

  CREATE TABLE IF NOT EXISTS director_sessions (
    program_id TEXT PRIMARY KEY,
    purpose TEXT NOT NULL DEFAULT 'prep',
    entries TEXT NOT NULL DEFAULT '[]',
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS director_timeline (
    program_id TEXT NOT NULL,
    entry_id TEXT NOT NULL,
    turn_id TEXT NOT NULL DEFAULT '',
    ts INTEGER NOT NULL,
    payload TEXT NOT NULL,
    PRIMARY KEY (program_id, entry_id)
  );
`

const MATERIAL_DDL = `
  CREATE TABLE IF NOT EXISTS materials (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    price REAL NOT NULL DEFAULT 0,
    selling_points TEXT NOT NULL DEFAULT '',
    faq TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'product',
    external_id TEXT NOT NULL DEFAULT '',
    meta TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS material_files (
    id TEXT PRIMARY KEY,
    material_id TEXT NOT NULL DEFAULT '',
    type TEXT NOT NULL DEFAULT 'file',
    url TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    file_path TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  );
`

const DDL = `
  CREATE TABLE IF NOT EXISTS meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS project (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT 'authored',
    theme TEXT NOT NULL DEFAULT '',
    scenes TEXT NOT NULL DEFAULT '[]',
    scene_idx INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS tts_cache (
    param_key TEXT PRIMARY KEY,
    path TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
`

/** 无感升级已有 v10 项目库：自动把旧列名 script_id 更正为 program_id，本地已有项目零损打开 */
function upgradeProjectColumnsIfNeeded(db: DatabaseSync): void {
  const ver = readSchemaVersion(db)
  if (ver === 10) {
    for (const table of CONTENT_TABLES_WITH_PROGRAM_ID) {
      const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name?: string }[]
      const names = new Set(cols.map((c) => c.name))
      if (names.has('script_id') && !names.has('program_id')) {
        db.exec(`ALTER TABLE ${table} RENAME COLUMN script_id TO program_id`)
      }
    }
    db.exec('DROP INDEX IF EXISTS session_configs_script')
    db.exec('DROP INDEX IF EXISTS session_configs_script_unique')
    db.exec('DROP INDEX IF EXISTS draft_units_script')
    db.exec('DROP INDEX IF EXISTS live_sessions_script')
    db.exec('CREATE INDEX IF NOT EXISTS session_configs_program ON session_configs(program_id, created_at DESC)')
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS session_configs_program_unique ON session_configs(program_id)')
    db.exec('CREATE INDEX IF NOT EXISTS draft_units_program ON draft_units(program_id, scene_id, status)')
    db.exec('CREATE INDEX IF NOT EXISTS live_sessions_program ON live_sessions(program_id, started_at)')
    db.exec(`PRAGMA user_version = ${PROJECT_SCHEMA_VERSION}`)
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('schema', ?)").run(String(PROJECT_SCHEMA_VERSION))
  }
}

export function openProjectDatabase(file: string, options: { create?: boolean } = {}): DatabaseSync {
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA busy_timeout = 5000')
  db.exec('PRAGMA foreign_keys = ON')
  upgradeProjectColumnsIfNeeded(db)
  if (options.create !== false) {
    db.exec(DDL)
    db.exec(CONTENT_DDL)
    db.exec(MATERIAL_DDL)
    db.exec(`PRAGMA user_version = ${PROJECT_SCHEMA_VERSION}`)
  }
  return db
}

export function readSchemaVersion(db: DatabaseSync): number {
  const row = db.prepare('PRAGMA user_version').get() as Record<string, unknown> | undefined
  return Number(row?.user_version ?? 0)
}

export function insertProjectMeta(db: DatabaseSync, meta: ProjectMeta): void {
  db.prepare(
    `INSERT OR REPLACE INTO project (id, name, type, theme, scenes, scene_idx, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(meta.id, meta.name, meta.type, '', '[]', 0, meta.createdAt, meta.updatedAt)
  const set = db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)')
  set.run('schema', String(PROJECT_SCHEMA_VERSION))
  set.run('projectId', meta.id)
  set.run('createdAt', String(meta.createdAt))
}

export function readProjectMeta(db: DatabaseSync): ProjectMeta | null {
  const row = db.prepare('SELECT id, name, type, created_at, updated_at FROM project LIMIT 1').get() as Record<string, unknown> | undefined
  if (!row) return null
  return {
    id: String(row.id),
    name: String(row.name),
    type: String(row.type) as ProjectMeta['type'],
    createdAt: Number(row.created_at ?? 0),
    updatedAt: Number(row.updated_at ?? 0)
  }
}

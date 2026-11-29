import { app } from 'electron'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { initSecretBox, isV2Sealed, open as openSeal, seal } from './secretBox'
import { openProjectDatabase } from './projectSchema'
import {
  ACTIVE_STATUSES,
  SECRET_KEYS,
  ensureSessionExtraColumns,
  getPath,
  initAppTables,
  mergeDeep,
  num,
  parseJson,
  rowToDraftUnit,
  rowToEvent,
  rowToItem,
  rowToSession,
  rowToSessionConfig,
  rowToTrigger,
  setPath,
  str,
  type PoolItemRow,
  type StoredValue
} from './appSchema'
import {
  queryStatsGlobal,
  queryStatsSession,
  queryTtsRecent,
  queryUsageDashboard,
  queryUsageRecent
} from './statsQueries'
import {
  DEFAULT_CONFIG,
  DEFAULT_DIRECTOR_CONFIG,
  DEFAULT_PROGRAM_KNOWLEDGE_SCOPE,
  ENTRY_KINDS,
  MCP_HOST,
  parseAppConfig,
  type AppConfig,
  type BroadcastEndReason,
  type BroadcastEvent,
  type BroadcastSession,
  type SessionConfig,
  type UsageDashboard,
  type MaterialFile,
  type ModelConnection,
  type ModelConnectionInput,
  type ModelConnectionSafe,
  type PartialDeep,
  type Program,
  type ProjectRecord,
  type Material,
  type ProgramScene,
  type EntryKind,
  type SessionStats,
  type PoolItem,
  type StatsGlobal,
  type StatsQuery,
  type Trigger,
  type TtsConnection,
  type TtsConnectionInput,
  type TtsConnectionModel,
  type TtsConnectionSafe,
  type TtsRecord,
  type UsageRecord,
  type DraftUnit,
  type DraftUnitStatus,
  type VoiceRecord,
  type DataChangeScope
} from '../../shared/types'
import {
  getLlmProvider,
  isModelConnectionReady,
  isTtsConnectionReady,
  isTtsModelUsable,
  getTtsProvider,
  secretFieldKeys,
  ttsSecretFieldKeys
} from '../providers/registry'

export class StorageService {
  private config: AppConfig
  private configListeners = new Set<(config: AppConfig) => void>()
  /** 应用库（全局）：设置/凭据、音色库、接入、用量、项目清单 */
  private appDb: DatabaseSync
  /** 当前项目库；没有打开项目时是一份内存空库，内容读写落在空表上（不报错、不串项目） */
  private projectDb: DatabaseSync
  /** 内容层统一走项目库 */
  private get db(): DatabaseSync {
    return this.projectDb
  }
  /** 全局层统一走应用库 */
  private get adb(): DatabaseSync {
    return this.appDb
  }
  /** 命令行在应用没开时按这个路径把它拉起来（main 启动时 setLaunch 写入） */
  private launchApp = ''
  private launchArgs: string[] = []

  /** 应用库文件名 */
  private static readonly DB_FILE = 'yuncast.db'

  private static dbFile(dir: string): string {
    return join(dir, StorageService.DB_FILE)
  }

  constructor() {
    const dir = app.getPath('userData')
    mkdirSync(dir, { recursive: true })
    initSecretBox(dir)

    this.appDb = new DatabaseSync(StorageService.dbFile(dir))
    this.appDb.exec('PRAGMA journal_mode = WAL')
    this.appDb.exec('PRAGMA busy_timeout = 5000')
    this.projectDb = StorageService.emptyContentDb()
    // 应用配置也存数据库（单行 JSON，敏感字段照样加密内联）：一份存储、一次初始化、不用等两个文件
    this.adb.exec(
      'CREATE TABLE IF NOT EXISTS app_config (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL)'
    )
    this.config = this.loadConfig()
    // 开放接口令牌：首次启动生成一次（randomUUID），之后随配置持久化（落库加密）
    if (!this.config.mcp.token) {
      this.config.mcp.token = randomUUID()
      this.saveConfig()
    } else {
      // 端点文件跟随最新配置（端口/开关可能被外部改过）
      this.writeMcpFile()
    }
  }

  /**
   * 建表 + 启动清扫。**必须在 app.whenReady 里 await 过再往下装配服务**——
   * 本类其余方法都假定结构已经就位。
   *
   * 结构只有「当前形态」一份，不做迁移。
   */
  async init(): Promise<void> {
    initAppTables(this.adb, () => this.createModelConnectionsTable())
  }

  /** 挂上当前项目库：之后所有内容读写都落在它上面 */
  attachProject(db: DatabaseSync): void {
    ensureSessionExtraColumns(db)
    this.projectDb = db
  }

  /** 关掉项目：内容层退回一份内存空库，应用库和全局数据不受影响 */
  detachProject(): void {
    if (this.projectDb === this.appDb) return
    this.projectDb = StorageService.emptyContentDb()
  }

  /** 没有项目时的内容层：一份建好全部业务表的内存库，读写安全落地、跨项目不串 */
  private static emptyContentDb(): DatabaseSync {
    return openProjectDatabase(':memory:')
  }


  // ---------- 节目会话持久化（全局单会话：key 固定 'director'，单条滚动存档） ----------

  /** 全局唯一导演会话的存档 key（director_sessions 退化而来的单条记录） */
  static readonly DIRECTOR_SESSION_KEY = 'director'


  /** 保存某节目的 pi 会话 entries（stop/切节目/每轮结束时覆盖写） */
  saveProgramSession(programId: string, purpose: string, entriesJson: string): void {
    this.db
      .prepare(
        `INSERT INTO director_sessions (program_id, purpose, entries, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(program_id) DO UPDATE SET purpose = excluded.purpose, entries = excluded.entries, updated_at = excluded.updated_at`
      )
      .run(programId, purpose, entriesJson, Date.now())
  }

  loadProgramSession(programId: string): { purpose: string; entries: string } | null {
    const row = this.db.prepare('SELECT purpose, entries FROM director_sessions WHERE program_id = ?').get(programId) as
      | { purpose: string; entries: string }
      | undefined
    return row ?? null
  }

  deleteProgramSession(programId: string): void {
    this.db.prepare('DELETE FROM director_sessions WHERE program_id = ?').run(programId)
    this.db.prepare('DELETE FROM director_timeline WHERE program_id = ?').run(programId)
  }

  /** 时间线条目落库（按 entry_id upsert：流式快照/工具状态更新都收敛到同一行），每节目修剪到最近 500 条 */
  timelineAppend(programId: string, entryId: string, turnId: string, ts: number, payload: string): void {
    this.db
      .prepare(
        `INSERT INTO director_timeline (program_id, entry_id, turn_id, ts, payload) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(program_id, entry_id) DO UPDATE SET payload = excluded.payload`
      )
      .run(programId, entryId, turnId, ts, payload)
    this.db
      .prepare(
        `DELETE FROM director_timeline WHERE program_id = ? AND entry_id NOT IN (
           SELECT entry_id FROM director_timeline WHERE program_id = ? ORDER BY ts DESC LIMIT 500
         )`
      )
      .run(programId, programId)
  }

  /** 拉某节目的可见时间线（最近 limit 条，按时间正序） */
  timelineList(programId: string, limit = 200): { turnId: string; payload: string }[] {
    const rows = this.db
      .prepare(
        `SELECT turn_id, payload FROM (
           SELECT turn_id, payload, ts FROM director_timeline WHERE program_id = ? ORDER BY ts DESC LIMIT ?
         ) ORDER BY ts ASC`
      )
      .all(programId, limit) as { turn_id: string; payload: string }[]
    return rows.map((r) => ({ turnId: r.turn_id, payload: r.payload }))
  }

  timelineClear(programId: string): void {
    this.db.prepare('DELETE FROM director_timeline WHERE program_id = ?').run(programId)
  }

  // ---------- 本场配置 ----------

  sessionConfigSave(config: SessionConfig): void {
    ensureSessionExtraColumns(this.db)
    this.db
      .prepare(
        `INSERT INTO session_configs (id, program_id, language, content_type, instruction, preset, content_source,
                                      synth_mode, end_mode, audio_policy, allow_live_events, enabled_trigger_ids, voice_id, speaker_voices, tts_params, pronunciation_dict, style_dna, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(program_id) DO UPDATE SET
           language = excluded.language,
           content_type = excluded.content_type,
           instruction = excluded.instruction,
           preset = excluded.preset,
           content_source = excluded.content_source,
           synth_mode = excluded.synth_mode,
           end_mode = excluded.end_mode,
           audio_policy = excluded.audio_policy,
           allow_live_events = excluded.allow_live_events,
           enabled_trigger_ids = excluded.enabled_trigger_ids,
           voice_id = excluded.voice_id,
           speaker_voices = excluded.speaker_voices,
           tts_params = excluded.tts_params,
           pronunciation_dict = excluded.pronunciation_dict,
           style_dna = excluded.style_dna,
           created_at = excluded.created_at`
      )
      .run(
        config.id,
        config.programId,
        config.language,
        config.contentType,
        config.instruction.trim(),
        config.preset,
        config.contentSource,
        config.synthMode,
        config.endMode,
        config.audioPolicy,
        config.allowLiveEvents ? 1 : 0,
        JSON.stringify(config.enabledTriggerIds),
        config.voiceId ?? '',
        JSON.stringify(config.speakerVoices ?? {}),
        JSON.stringify(config.ttsParams ?? {}),
        JSON.stringify(config.pronunciationDict ?? {}),
        (config.styleDna ?? '').trim(),
        config.createdAt
      )
  }

  /**
   * 确保这个剧本有一条本场配置（互动开关随时可改，不等开播）：
   * 没有就建一条空卡司的默认记录；开播时仍要重新过开播配置。
   */
  sessionConfigEnsure(programId: string): SessionConfig | null {
    const latest = this.sessionConfigLatest(programId)
    if (latest) return latest
    const program = this.programList().find((item) => item.id === programId)
    if (!program) return null
    const config: SessionConfig = {
      id: `session-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      programId,
      language: 'Chinese',
      contentType: 'solo',
      instruction: '',
      preset: '',
      contentSource: 'script',
      synthMode: 'async',
      endMode: 'loop',
      audioPolicy: 'reuse',
      allowLiveEvents: true,
      enabledTriggerIds: this.triggerList().filter((trigger) => trigger.enabled).map((trigger) => trigger.id),
      voiceId: '',
      speakerVoices: {},
      createdAt: Date.now()
    }
    this.sessionConfigSave(config)
    return config
  }

  /** 最近一次本场配置（开播弹窗预填、直播台顶栏、互动总闸都读它） */
  sessionConfigLatest(programId: string): SessionConfig | null {
    const row = this.db
      .prepare('SELECT * FROM session_configs WHERE program_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(programId) as Record<string, unknown> | undefined
    return row ? rowToSessionConfig(row) : null
  }

  /**
   * 改最近一次本场配置的互动开关/触发器（直播中调自动响应，不新开一场）：
   * 只允许这两项——人选、语言、播出开关属于开播那一下的确认，要改就重新做一次开播配置。
   */
  sessionConfigPatch(
    programId: string,
    patch: Pick<Partial<SessionConfig>, 'allowLiveEvents' | 'enabledTriggerIds'>
  ): SessionConfig | null {
    const latest = this.sessionConfigLatest(programId)
    if (!latest) return null
    if (patch.allowLiveEvents !== undefined) {
      this.db
        .prepare('UPDATE session_configs SET allow_live_events = ? WHERE id = ?')
        .run(patch.allowLiveEvents ? 1 : 0, latest.id)
    }
    if (patch.enabledTriggerIds !== undefined) {
      this.db
        .prepare('UPDATE session_configs SET enabled_trigger_ids = ? WHERE id = ?')
        .run(JSON.stringify(patch.enabledTriggerIds), latest.id)
    }
    return this.sessionConfigLatest(programId)
  }

  /** 全部本场配置（新的在前；音色引用统计用） */
  sessionConfigAll(): SessionConfig[] {
    return this.db
      .prepare('SELECT * FROM session_configs ORDER BY created_at DESC')
      .all()
      .map((row) => rowToSessionConfig(row as Record<string, unknown>))
  }

  // ---------- 音色库（M8） ----------

  listVoices(): VoiceRecord[] {
    return this.adb
      .prepare('SELECT * FROM voices ORDER BY created_at DESC')
      .all()
      .map((row) => {
        const r = row as Record<string, unknown>
        return {
          id: String(r.id),
          name: String(r.name),
          provider: r.provider as VoiceRecord['provider'],
          voiceType: String(r.voice_type ?? ''),
          model: String(r.model ?? ''),
          connectionId: String(r.connection_id ?? ''),
          instruction: String(r.instruction ?? ''),
          samplePath: String(r.sample_path ?? ''),
          status: r.status as VoiceRecord['status'],
          error: String(r.error ?? ''),
          authorized: Number(r.authorized) === 1,
          authorizedAt: (r.authorized_at as number | null) ?? null,
          createdAt: Number(r.created_at),
          updatedAt: Number(r.updated_at)
        }
      })
  }

  saveVoice(voice: VoiceRecord): void {
    this.adb
      .prepare(
        `INSERT INTO voices (id, name, provider, voice_type, model, connection_id, instruction, sample_path, status, error, authorized, authorized_at, created_at, updated_at)
         VALUES (@id, @name, @provider, @voiceType, @model, @connectionId, @instruction, @samplePath, @status, @error, @authorized, @authorizedAt, @createdAt, @updatedAt)
         ON CONFLICT(id) DO UPDATE SET
           name=@name, provider=@provider, voice_type=@voiceType, model=@model, connection_id=@connectionId, instruction=@instruction, sample_path=@samplePath,
           status=@status, error=@error, authorized=@authorized, authorized_at=@authorizedAt, updated_at=@updatedAt`
      )
      .run({
        ...voice,
        instruction: voice.instruction ?? '',
        authorized: voice.authorized ? 1 : 0
      })
  }

  deleteVoice(id: string): void {
    this.adb.prepare('DELETE FROM voices WHERE id = ?').run(id)
  }

  // ---------- 供应商接入（设置 → 语言模型） ----------

  /** 读出全部接入（密钥字段已解密），按创建顺序 */
  connectionList(): ModelConnection[] {
    return this.adb
      .prepare('SELECT * FROM llm_connections ORDER BY created_at ASC')
      .all()
      .map((row) => this.toModelConnection(row as Record<string, unknown>))
  }

  connectionGet(id: string): ModelConnection | null {
    const row = this.adb.prepare('SELECT * FROM llm_connections WHERE id = ?').get(id)
    return row ? this.toModelConnection(row as Record<string, unknown>) : null
  }

  /** 新建/更新接入。密钥字段留空表示不修改（沿用已保存的那个） */
  connectionSave(input: ModelConnectionInput): ModelConnection {
    const now = Date.now()
    const id = input.id || `model-${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`
    const existing = input.id ? this.connectionGet(input.id) : null
    const secrets = secretFieldKeys(input.providerId)
    const params: ModelConnection['params'] = {}
    for (const [key, value] of Object.entries(input.params ?? {})) {
      if (secrets.includes(key) && String(value ?? '') === '' && existing) {
        params[key] = existing.params[key] ?? ''
        continue
      }
      params[key] = value
    }
    for (const key of secrets) {
      if (!(key in params)) params[key] = existing?.params[key] ?? ''
    }
    const models = [...new Set((input.models ?? []).map((model) => model.trim()).filter(Boolean))]
    // 模型级窗口：只收 models 里存在的 id、正整数才留（4096 起步，再小没有实用价值）
    const modelContextWindows: Record<string, number> = {}
    for (const [key, value] of Object.entries(input.modelContextWindows ?? {})) {
      const id2 = key.trim()
      const window2 = typeof value === 'number' ? Math.floor(value) : 0
      if (models.includes(id2) && window2 >= 4096) modelContextWindows[id2] = window2
    }
    // 模型级思考强度：只收 models 里存在的 id、档位合法才留
    const modelThinkingLevels: Record<string, string> = {}
    for (const [key, value] of Object.entries(input.modelThinkingLevels ?? {})) {
      const id2 = key.trim()
      if (models.includes(id2) && ['off', 'low', 'medium', 'high'].includes(String(value))) {
        modelThinkingLevels[id2] = String(value)
      }
    }
    // 模型级高级参数：只收 models 里存在的 id；空对象（啥也没配）不落盘
    const modelParams: Record<string, Record<string, unknown>> = {}
    for (const [key, value] of Object.entries(input.modelParams ?? {})) {
      const id2 = key.trim()
      if (!models.includes(id2) || !value || typeof value !== 'object') continue
      const clean: Record<string, unknown> = {}
      if (value.vision === true) clean.vision = true
      const temperature = Number(value.temperature)
      if (Number.isFinite(temperature) && temperature >= 0 && temperature <= 2) clean.temperature = temperature
      const maxTokens = Math.floor(Number(value.maxTokens))
      if (Number.isFinite(maxTokens) && maxTokens >= 1024) clean.maxTokens = maxTokens
      if (Object.keys(clean).length > 0) modelParams[id2] = clean
    }
    this.adb
      .prepare(
        `INSERT INTO llm_connections (id, name, provider_id, params, models, model_windows, model_thinking, model_params, created_at, updated_at)
         VALUES (@id, @name, @providerId, @params, @models, @modelWindows, @modelThinking, @modelParams, @createdAt, @updatedAt)
         ON CONFLICT(id) DO UPDATE SET
           name = @name, provider_id = @providerId, params = @params,
           models = @models, model_windows = @modelWindows, model_thinking = @modelThinking, model_params = @modelParams, updated_at = @updatedAt`
      )
      .run({
        id,
        name: input.name.trim() || getLlmProvider(input.providerId)?.label || '未命名接入',
        providerId: input.providerId,
        params: JSON.stringify(this.encryptParams(params, input.providerId)),
        models: JSON.stringify(models),
        modelWindows: JSON.stringify(modelContextWindows),
        modelThinking: JSON.stringify(modelThinkingLevels),
        modelParams: JSON.stringify(modelParams),
        createdAt: existing?.createdAt ?? now,
        updatedAt: now
      })

    return this.connectionGet(id) as ModelConnection
  }

  connectionDelete(id: string): void {
    this.adb.prepare('DELETE FROM llm_connections WHERE id = ?').run(id)
  }

  /** 给渲染层的列表：密钥值置空，只留 hasSecret / ready 两个判断 */
  connectionListSafe(): ModelConnectionSafe[] {
    return this.connectionList().map((connection) => {
      const secrets = secretFieldKeys(connection.providerId)
      const hasSecret = secrets.some((key) => String(connection.params[key] ?? '').trim().length > 0)
      const params = { ...connection.params }
      for (const key of secrets) params[key] = ''
      return {
        ...connection,
        params,
        hasSecret,
        ready: isModelConnectionReady(connection, getLlmProvider(connection.providerId))
      }
    })
  }

  private toModelConnection(r: Record<string, unknown>): ModelConnection {
    const providerId = str(r.provider_id)
    const rawModels = parseJson<unknown>(r.models, [])
    const models = Array.isArray(rawModels)
      ? rawModels.map(String).filter((model) => model.trim().length > 0)
      : []
    const rawWindows = parseJson<unknown>(r.model_windows, {})
    const modelContextWindows: Record<string, number> = {}
    if (rawWindows && typeof rawWindows === 'object' && !Array.isArray(rawWindows)) {
      for (const [key, value] of Object.entries(rawWindows as Record<string, unknown>)) {
        if (typeof value === 'number' && value > 0) modelContextWindows[key] = Math.floor(value)
      }
    }
    const rawThinking = parseJson<unknown>(r.model_thinking, {})
    const modelThinkingLevels: Record<string, ModelConnection['modelThinkingLevels'][string]> = {}
    if (rawThinking && typeof rawThinking === 'object' && !Array.isArray(rawThinking)) {
      for (const [key, value] of Object.entries(rawThinking as Record<string, unknown>)) {
        if (value === 'off' || value === 'low' || value === 'medium' || value === 'high') {
          modelThinkingLevels[key] = value
        }
      }
    }
    const rawParams = parseJson<unknown>(r.model_params, {})
    const modelParams: ModelConnection['modelParams'] = {}
    if (rawParams && typeof rawParams === 'object' && !Array.isArray(rawParams)) {
      for (const [key, value] of Object.entries(rawParams as Record<string, unknown>)) {
        if (value && typeof value === 'object' && !Array.isArray(value)) {
          const v = value as Record<string, unknown>
          modelParams[key] = {
            vision: v.vision === true ? true : undefined,
            temperature: typeof v.temperature === 'number' ? v.temperature : undefined,
            maxTokens: typeof v.maxTokens === 'number' ? v.maxTokens : undefined
          }
        }
      }
    }
    return {
      id: str(r.id),
      name: str(r.name),
      providerId,
      params: this.decryptParams(r.params, providerId),
      models,
      modelContextWindows,
      modelThinkingLevels,
      modelParams,
      createdAt: num(r.created_at) ?? 0,
      updatedAt: num(r.updated_at) ?? 0
    }
  }

  // ---------- 语音合成的供应商接入（设置 → 语音合成） ----------

  /** 读出全部接入（密钥字段已解密），按创建顺序 */
  ttsConnectionList(): TtsConnection[] {
    return this.adb
      .prepare('SELECT * FROM tts_connections ORDER BY created_at ASC')
      .all()
      .map((row) => this.toTtsConnection(row as Record<string, unknown>))
  }

  ttsConnectionGet(id: string): TtsConnection | null {
    const row = this.adb.prepare('SELECT * FROM tts_connections WHERE id = ?').get(id)
    return row ? this.toTtsConnection(row as Record<string, unknown>) : null
  }

  /** 新建/更新接入（按 id UPSERT；id 空则新建）。密钥字段留空表示不修改（沿用已保存的那个） */
  ttsConnectionSave(input: TtsConnectionInput): TtsConnection {
    const now = Date.now()
    const id = input.id || `tts-${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`
    const existing = this.ttsConnectionGet(id)
    const secrets = ttsSecretFieldKeys(input.providerId)
    const params: TtsConnection['params'] = {}
    for (const [key, value] of Object.entries(input.params ?? {})) {
      if (secrets.includes(key) && String(value ?? '') === '' && existing) {
        params[key] = existing.params[key] ?? ''
        continue
      }
      params[key] = value
    }
    for (const key of secrets) {
      if (!(key in params)) params[key] = existing?.params[key] ?? ''
    }

    // 启用模型：去空去重，只保留 manifest 里声明过的模型 id
    const def = getTtsProvider(input.providerId)
    const seen = new Set<string>()
    const models: TtsConnectionModel[] = []
    for (const model of input.models ?? []) {
      const modelId = model.id.trim()
      if (!modelId || seen.has(modelId)) continue
      if (def && !def.models.some((spec) => spec.id === modelId)) continue
      seen.add(modelId)
      models.push({ id: modelId, params: model.params ?? {} })
    }
    this.adb
      .prepare(
        `INSERT INTO tts_connections (id, provider_id, name, params, models, realtime, created_at, updated_at)
         VALUES (@id, @providerId, @name, @params, @models, @realtime, @createdAt, @updatedAt)
         ON CONFLICT(id) DO UPDATE SET
           name = @name, provider_id = @providerId, params = @params,
           models = @models, realtime = @realtime, updated_at = @updatedAt`
      )
      .run({
        id,
        providerId: input.providerId,
        name: input.name.trim() || def?.label || '未命名接入',
        params: JSON.stringify(this.encryptTtsParams(params, input.providerId)),
        models: JSON.stringify(models),
        realtime: (input.realtime ?? existing?.realtime ?? false) ? 1 : 0,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now
      })

    return this.ttsConnectionGet(id) as TtsConnection
  }

  /** 删除接入（音色路由按接入 id 找接入：删掉的接入下的克隆音色会指过来报错，界面会提示补回） */
  ttsConnectionDelete(id: string): void {
    this.adb.prepare('DELETE FROM tts_connections WHERE id = ?').run(id)
  }

  /** 给渲染层的列表：密钥值置空，只留 hasSecret / ready 两个判断 */
  ttsConnectionListSafe(): TtsConnectionSafe[] {
    return this.ttsConnectionList().map((connection) => {
      const secrets = ttsSecretFieldKeys(connection.providerId)
      const hasSecret = secrets.some((key) => String(connection.params[key] ?? '').trim().length > 0)
      const params = { ...connection.params }
      for (const key of secrets) params[key] = ''
      const def = getTtsProvider(connection.providerId)
      return {
        ...connection,
        params,
        hasSecret,
        ready: isTtsConnectionReady(connection, def),
        // 逐模型给可用性：界面据此只禁用「这个模型不能用」，而不是整条接入一起废掉
        usableModels: connection.models
          .map((model) => model.id)
          .filter((id) => isTtsModelUsable(connection, def, id))
      }
    })
  }

  private toTtsConnection(r: Record<string, unknown>): TtsConnection {
    const providerId = str(r.provider_id) as TtsConnection['providerId']
    const rawModels = parseJson<unknown>(r.models, [])
    const models: TtsConnectionModel[] = Array.isArray(rawModels)
      ? rawModels
          .map((item) => {
            const row = item && typeof item === 'object' ? (item as Record<string, unknown>) : {}
            const params =
              row.params && typeof row.params === 'object'
                ? (row.params as TtsConnectionModel['params'])
                : {}
            return { id: String(row.id ?? ''), params }
          })
          .filter((model) => model.id.trim().length > 0)
      : []
    return {
      id: str(r.id),
      providerId,
      name: str(r.name),
      params: this.decryptTtsParams(r.params, providerId),
      models,
      realtime: Number(r.realtime) === 1,
      createdAt: num(r.created_at) ?? 0,
      updatedAt: num(r.updated_at) ?? 0
    }
  }

  /** 密钥字段按 {"__enc": base64} 加密后内联进 params，与 config.json 用同一套写法 */
  private encryptParams(
    params: ModelConnection['params'],
    providerId: string
  ): Record<string, string | number | boolean | { __enc: string }> {
    return this.encryptSecrets(params, secretFieldKeys(providerId))
  }

  private decryptParams(raw: unknown, providerId: string): ModelConnection['params'] {
    return this.decryptSecrets(raw, secretFieldKeys(providerId))
  }

  private encryptTtsParams(
    params: TtsConnection['params'],
    providerId: string
  ): Record<string, string | number | boolean | { __enc: string }> {
    return this.encryptSecrets(params, ttsSecretFieldKeys(providerId))
  }

  private decryptTtsParams(raw: unknown, providerId: string): TtsConnection['params'] {
    return this.decryptSecrets(raw, ttsSecretFieldKeys(providerId))
  }

  /** 解一个密文值；解不开返回 null，调用方置空——界面按「凭据缺失」提示重填 */
  private unsealValue(sealed: string): string | null {
    if (!isV2Sealed(sealed)) return null
    try {
      return openSeal(sealed)
    } catch {
      return null
    }
  }

  private encryptSecrets(
    params: Record<string, string | number | boolean>,
    secrets: string[]
  ): Record<string, string | number | boolean | { __enc: string }> {
    const out: Record<string, string | number | boolean | { __enc: string }> = {}
    for (const [key, value] of Object.entries(params)) {
      if (secrets.includes(key) && typeof value === 'string' && value.length > 0) {
        out[key] = { __enc: seal(value) }
        continue
      }
      out[key] = value
    }
    return out
  }

  private decryptSecrets(raw: unknown, secrets: string[]): Record<string, string | number | boolean> {
    const parsed = parseJson<Record<string, unknown>>(raw, {})
    const out: Record<string, string | number | boolean> = {}
    for (const [key, value] of Object.entries(parsed)) {
      if (secrets.includes(key) && value && typeof value === 'object' && '__enc' in value) {
        const plain = this.unsealValue(String((value as { __enc: unknown }).__enc))
        out[key] = plain ?? ''
        continue
      }
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') out[key] = value
    }
    return out
  }

  private createModelConnectionsTable(): void {
    this.adb.exec(`
      CREATE TABLE IF NOT EXISTS llm_connections (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        provider_id TEXT NOT NULL,
        params TEXT NOT NULL DEFAULT '{}',
        models TEXT NOT NULL DEFAULT '[]',
        model_windows TEXT NOT NULL DEFAULT '{}',
        model_thinking TEXT NOT NULL DEFAULT '{}',
        model_params TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      )
    `)
  }

  // ---------- 应用配置 ----------

  private loadConfig(): AppConfig {
    try {
      const row = this.adb.prepare('SELECT data FROM app_config WHERE id = 1').get() as
        | { data?: unknown }
        | undefined
      if (row && typeof row.data === 'string') {
        return this.parseStoredConfig(JSON.parse(row.data) as Record<string, unknown>)
      }
      return structuredClone(DEFAULT_CONFIG)
    } catch (error) {
      console.error('[YunCast] 读取配置失败，用默认值:', error)
      return structuredClone(DEFAULT_CONFIG)
    }
  }

  /** 解密敏感字段 + 校验成 AppConfig */
  private parseStoredConfig(raw: Record<string, unknown>): AppConfig {
    let dirty = false
    for (const key of SECRET_KEYS) {
      const value = getPath(raw, key) as StoredValue | undefined
      if (value && typeof value === 'object' && '__enc' in value) {
        setPath(raw, key, this.unsealValue(value.__enc) ?? '')
        dirty = true
      }
    }
    // 配置里没有导演这一段就补默认值
    if (!('director' in raw)) {
      raw.director = { name: DEFAULT_DIRECTOR_CONFIG.name, modelConnectionId: null, model: '' }
      dirty = true
    }
    const config = parseAppConfig(raw)
    if (dirty) {
      this.config = config
      this.saveConfig()
    }
    return config
  }

  getConfig(): AppConfig {
    return this.config
  }

  setConfig(patch: PartialDeep<AppConfig>): AppConfig {
    this.config = parseAppConfig(mergeDeep(this.config, patch))
    this.saveConfig()
    for (const listener of this.configListeners) listener(this.config)
    this.onDataChanged?.('settings')
    return this.config
  }

  /** 配置变了就回调（主进程里用来同步窗口 chrome） */
  onConfigChange(listener: (config: AppConfig) => void): () => void {
    this.configListeners.add(listener)
    return () => this.configListeners.delete(listener)
  }

  /** 命令行在应用没开时用这个路径把应用拉起来（main 启动时写入）。 */
  setLaunch(appPath: string, args: string[]): void {
    this.launchApp = appPath
    this.launchArgs = args
    this.writeMcpFile()
  }

  private saveConfig(): void {
    try {
      const clone = JSON.parse(JSON.stringify(this.config)) as Record<string, unknown>
      for (const key of SECRET_KEYS) {
        const value = getPath(clone, key)
        if (typeof value === 'string' && value.length > 0) {
          setPath(clone, key, { __enc: seal(value) })
        }
      }
      this.adb
        .prepare('INSERT INTO app_config (id, data) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data')
        .run(JSON.stringify(clone))
    } catch (error) {
      console.error('[YunCast] 写入配置失败:', error)
    }
    // 配置保存时重写端点文件（userData/mcp.json）：本机 Agent / CLI 从这里读地址和令牌
    this.writeMcpFile()
  }

  /** 给本机 Agent 和 CLI 自己注册 MCP 用。令牌只写在 userData，不进仓库。 */
  private writeMcpFile(): void {
    try {
      const mcp = this.config.mcp
      // Go 版 CLI（cli/dist/<os>-<arch>/，os 用 electron-builder 宏口径 win/mac/linux；打包后落在 resources/bin/）：不依赖 Node
      const exe = process.platform === 'win32' ? 'yuncast.exe' : 'yuncast'
      const osDir = process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'mac' : 'linux'
      const cli = app.isPackaged
        ? join(process.resourcesPath, 'bin', exe)
        : join(app.getAppPath(), 'cli', 'dist', `${osDir}-${process.arch}`, exe)
      writeFileSync(
        join(app.getPath('userData'), 'mcp.json'),
        `${JSON.stringify(
          {
            name: 'yuncast',
            url: `http://${MCP_HOST}:${mcp.port}/mcp`,
            token: mcp.token,
            enabled: mcp.enabled,
            cli,
            app: this.launchApp,
            args: this.launchArgs
          },
          null,
          2
        )}\n`,
        'utf8'
      )
    } catch (error) {
      console.warn('[YunCast] 写 MCP 端点文件失败:', error)
    }
  }

  // ---------- 话术池存储 ----------

  /**
   * 数据变更广播钩子（index.ts 接成 data:changed 推给所有窗口）。
   * 挂在存储层是刻意的：界面刷新只认「库真的变了」这一个信号，
   * IPC、agent 工具、MCP 三条写路径于是自动都覆盖，不用每个调用方各记得广播一次。
   */
  onDataChanged: ((scope: DataChangeScope, detail?: string) => void) | null = null

  poolItemInsert(item: PoolItem): void {
    this.db
      .prepare(
        `INSERT INTO pool_items
         (id, live_session_id, program_id, text, turn_id, seq, voice_id, source_actor_id, source_kind, lane,
          dedupe_key, expires_at, reply_to, status, audio_path, speech_text, delivery, rate, pitch, emotion, emotion_scale, pause_after_ms, stream,
          origin_draft_unit_id, error, sort_order, queue_seq, created_at, played_at, text_zh)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        item.id,
        item.sessionId,
        item.programId,
        item.text,
        item.turnId,
        item.seq,
        item.voiceId,
        item.source.agentId,
        item.source.kind,
        item.lane,
        item.dedupeKey ?? null,
        item.expiresAt ?? null,
        item.replyTo ? JSON.stringify(item.replyTo) : null,
        item.status,
        item.audioPath ?? null,
        item.speechText ?? null,
        item.delivery ?? null,
        item.rate ?? null,
        item.pitch ?? null,
        item.emotion ?? null,
        item.emotionScale ?? null,
        item.pauseAfterMs ?? null,
        item.stream ? 1 : 0,
        item.originDraftUnitId ?? null,
        item.error ?? null,
        item.sortOrder ?? null,
        item.queueSeq ?? null,
        item.createdAt,
        item.playedAt ?? null,
        item.textZh ?? ''
      )
  }

  poolItemUpdate(id: string, patch: Partial<PoolItem>): void {
    const columns: Record<string, unknown> = {}
    if (patch.text !== undefined) columns.text = patch.text
    if (patch.status !== undefined) columns.status = patch.status
    if (patch.audioPath !== undefined) columns.audio_path = patch.audioPath ?? null
    if (patch.error !== undefined) columns.error = patch.error ?? null
    if (patch.sortOrder !== undefined) columns.sort_order = patch.sortOrder ?? null
    if (patch.expiresAt !== undefined) columns.expires_at = patch.expiresAt ?? null
    if (patch.playedAt !== undefined) columns.played_at = patch.playedAt ?? null
    if (patch.voiceId !== undefined) columns.voice_id = patch.voiceId
    if (patch.pauseAfterMs !== undefined) columns.pause_after_ms = patch.pauseAfterMs ?? null
    if (patch.stream !== undefined) columns.stream = patch.stream ? 1 : 0
    if (patch.lane !== undefined) columns.lane = patch.lane
    if (patch.speechText !== undefined) columns.speech_text = patch.speechText ?? null
    if (patch.emotion !== undefined) columns.emotion = patch.emotion || null
    if (patch.emotionScale !== undefined) columns.emotion_scale = patch.emotionScale ?? null
    const keys = Object.keys(columns)
    if (keys.length === 0) return
    const sql = `UPDATE pool_items SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`
    this.db.prepare(sql).run(...(keys.map((k) => columns[k]) as never[]), id)
  }

  poolItemGet(id: string): PoolItem | null {
    const row = this.db.prepare('SELECT * FROM pool_items WHERE id = ?').get(id)
    return row ? rowToItem(row as unknown as PoolItemRow) : null
  }

  /** 未播完的条目（pending/synthesizing/ready/playing），排序由 SpeechPool 负责；传 scriptId 只取这本剧本的 */
  poolItemActive(programId?: string): PoolItem[] {
    const sql = programId
      ? `SELECT * FROM pool_items WHERE program_id = ? AND status IN (${ACTIVE_STATUSES.map(() => '?').join(',')})`
      : `SELECT * FROM pool_items WHERE status IN (${ACTIVE_STATUSES.map(() => '?').join(',')})`
    const rows = (
      programId
        ? this.db.prepare(sql).all(programId, ...ACTIVE_STATUSES)
        : this.db.prepare(sql).all(...ACTIVE_STATUSES)
    ) as unknown[]
    return rows.map((row) => rowToItem(row as PoolItemRow))
  }

  /** 某时间点之后进入终态失败的条目；sessionId 传了就只取这一场的 */
  poolItemFailedSince(since: number, sessionId?: string): PoolItem[] {
    const sql = sessionId
      ? "SELECT * FROM pool_items WHERE status = 'failed' AND created_at >= ? AND live_session_id = ? ORDER BY created_at DESC"
      : "SELECT * FROM pool_items WHERE status = 'failed' AND created_at >= ? ORDER BY created_at DESC"
    const rows = (
      sessionId
        ? this.db.prepare(sql).all(since, sessionId)
        : this.db.prepare(sql).all(since)
    ) as unknown[]
    return rows.map((row) => rowToItem(row as unknown as PoolItemRow))
  }

  /**
   * 最近播完的条目。
   * programId 传了就只取这个节目的（直播台的历史必须按节目隔离——否则切到别的节目，
   * 中间会混进上一场甚至别的节目的残留，看着像"这段话我没说过"）。
   * sessionId 传了就只取这一场的（播出中卡片流只展示本场播过什么，不混上一场）。
   */
  poolItemRecentPlayed(n: number, programId?: string, sessionId?: string): PoolItem[] {
    const conditions = ["p.status IN ('done', 'interrupted')"]
    const args: string[] = []
    if (programId) {
      conditions.push('s.program_id = ?')
      args.push(programId)
    }
    if (sessionId) {
      conditions.push('p.live_session_id = ?')
      args.push(sessionId)
    }
    const sql = `SELECT p.* FROM pool_items p
      ${programId ? 'JOIN live_sessions s ON s.id = p.live_session_id' : ''}
      WHERE ${conditions.join(' AND ')}
      ORDER BY p.played_at DESC LIMIT ?`
    const rows = this.db.prepare(sql).all(...args, n) as unknown[]
    return rows.map((row) => rowToItem(row as PoolItemRow))
  }

  /** 限流统计：某来源在 since 之后创建的条目数 */
  poolItemCountBySourceSince(sourceAgentId: string, sourceKind: string, since: number): number {
    const row = this.db
      .prepare(
        'SELECT COUNT(*) AS n FROM pool_items WHERE source_actor_id = ? AND source_kind = ? AND created_at >= ?'
      )
      .get(sourceAgentId, sourceKind, since)
    return typeof row?.n === 'number' ? row.n : 0
  }

  /** 按 dedupeKey 找未播条目（去重合并用）。playing 也算「在池里」：正在播的不能重装，否则一段话在队列里出现两次 */
  /**
   * 循环回卷：把本场已播/被打断的条目重置回就绪（同一批行、音频不动）。
   * 同时按上一轮的实际播出顺序重编号：下一轮严格从第一段重来，
   * 不依赖入库时可能为空或错位的 sort_order（否则回卷后会从中间某段开始）。
   * 返回回卷条数；0 = 没有可回卷的（需要重新装库）。
   */
  /**
   * 循环回卷：把本场已播/被打断的**稿子条目**重置回就绪（同一批行、音频不动）。
   * 只回卷带 queue_seq 的（= 从稿子装载进池的）；现场插话、评论回复、触发词这类一次性内容不复播。
   * 顺序一并恢复成装载时的稿子顺序：清掉 sort_order，让排序回落到 queue_seq。
   * 「上一段/仅播此条」写进去的临时队首只在当轮有效——否则播完一轮就再也回不到第一段。
   */
  poolRewind(sessionId: string, programId: string): number {
    const result = this.db
      .prepare(
        `UPDATE pool_items SET status = 'ready', played_at = NULL, sort_order = NULL
          WHERE live_session_id = ? AND program_id = ? AND queue_seq IS NOT NULL
            AND status IN ('done', 'interrupted')`
      )
      .run(sessionId, programId)
    return Number((result as { changes?: number }).changes ?? 0)
  }

  /** 按 dedupeKey 找最近一条（含已播）：上一段回退时复用同一行，不新增条目 */
  poolItemFindByDedupeKey(dedupeKey: string, sessionId: string): PoolItem | null {
    const row = this.db
      .prepare(
        `SELECT * FROM pool_items WHERE dedupe_key = ? AND live_session_id = ? ORDER BY created_at DESC LIMIT 1`
      )
      .get(dedupeKey, sessionId)
    return row ? rowToItem(row as unknown as PoolItemRow) : null
  }

  /** 单条回退：重置为就绪并排到队首（不改文本、不改音频） */
  poolItemRewind(id: string, sortOrder: number): void {
    this.db
      .prepare(`UPDATE pool_items SET status = 'ready', played_at = NULL, sort_order = ? WHERE id = ?`)
      .run(sortOrder, id)
  }

  poolItemFindActiveByDedupeKey(dedupeKey: string): PoolItem | null {
    const row = this.db
      .prepare(
        `SELECT * FROM pool_items WHERE dedupe_key = ? AND status IN ('pending', 'synthesizing', 'ready', 'playing') ORDER BY created_at DESC LIMIT 1`
      )
      .get(dedupeKey)
    return row ? rowToItem(row as unknown as PoolItemRow) : null
  }

  /**
   * 每条底稿（origin_draft_unit_id）最近一次进池的时间（轮播公平排序用：
   * 没播过的最优先，播过的按最久没播排，整个场景的话术轮得上，不饿死队尾）
   * sessionId 传了就只看这一场：下一场从稿子第一段重新排，不接着上一场的进度。
   */
  poolItemLastLoadedByOrigin(sessionId?: string): Map<string, number> {
    const rows = (
      sessionId
        ? this.db
            .prepare(
              `SELECT origin_draft_unit_id AS origin, MAX(created_at) AS last_at
               FROM pool_items WHERE origin_draft_unit_id IS NOT NULL AND origin_draft_unit_id != ''
                 AND live_session_id = ?
               GROUP BY origin_draft_unit_id`
            )
            .all(sessionId)
        : this.db
            .prepare(
              `SELECT origin_draft_unit_id AS origin, MAX(created_at) AS last_at
               FROM pool_items WHERE origin_draft_unit_id IS NOT NULL AND origin_draft_unit_id != ''
               GROUP BY origin_draft_unit_id`
            )
            .all()
    ) as { origin: unknown; last_at: unknown }[]
    const map = new Map<string, number>()
    for (const row of rows) map.set(str(row.origin), num(row.last_at) ?? 0)
    return map
  }

  /** 清理过期终态：done 只留最近 200 条，其余终态 1 小时后删除 */
  /** 仍被引用的音频路径（缓存清理时跳过）：话术池条目 + 底稿库条目（含段落切片的 wav） */
  poolItemReferencedAudioPaths(): string[] {
    return this.db
      .prepare(
        `SELECT DISTINCT audio_path AS path FROM pool_items WHERE audio_path IS NOT NULL AND audio_path != ''
         UNION
         SELECT DISTINCT audio_path AS path FROM draft_units WHERE audio_path IS NOT NULL AND audio_path != ''`
      )
      .all()
      .map((row) => str((row as Record<string, unknown>).path))
      .filter(Boolean)
  }

  poolItemPrune(): void {
    // 场记豁免：归到某个场次的条目是播出留档，不随池裁剪删除（删场次时才级联清掉）。
    const doomed = [
      ...(this.db
        .prepare(
          `SELECT id, audio_path FROM pool_items WHERE status IN ('skipped', 'failed', 'expired') AND created_at < ${Date.now() - 3600_000}
           AND live_session_id NOT IN (SELECT id FROM live_sessions)`
        )
        .all() as Record<string, unknown>[]),
      ...(this.db
        .prepare(
          `SELECT id, audio_path FROM pool_items WHERE status = 'done'
           AND live_session_id NOT IN (SELECT id FROM live_sessions)
           AND id NOT IN (
            SELECT id FROM pool_items WHERE status = 'done' ORDER BY played_at DESC LIMIT 200
          )`
        )
        .all() as Record<string, unknown>[])
    ]
    if (doomed.length === 0) return
    const del = this.db.prepare('DELETE FROM pool_items WHERE id = ?')
    for (const row of doomed) del.run(str(row.id))
  }

  // ---------- 场记（场次记录，docs 见 SessionRecorder） ----------

  sessionInsert(session: BroadcastSession): void {
    this.db
      .prepare(
        `INSERT INTO live_sessions (id, program_id, program_name, director_model_desc, started_at, ended_at, end_reason, stats, summary)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        session.id,
        session.programId,
        session.programName,
        session.directorModelDesc,
        session.startedAt,
        session.endedAt,
        session.endReason,
        JSON.stringify(session.stats),
        session.summary
      )
  }

  /** 下播复盘摘要写进场次（场记详情/session_history 工具都读这） */
  sessionSetSummary(id: string, summary: string): void {
    this.db.prepare('UPDATE live_sessions SET summary = ? WHERE id = ?').run(summary, id)
  }

  /** 收播：补结束时刻/原因，并当场结算统计（播出数/评论数/回复数） */
  sessionFinish(id: string, endReason: BroadcastEndReason): void {
    const session = this.sessionGet(id)
    if (!session || session.endedAt) return
    const played = Number(
      (this.db.prepare("SELECT COUNT(*) AS n FROM pool_items WHERE live_session_id = ? AND status IN ('done', 'interrupted')").get(id) as Record<string, unknown>)?.n ?? 0
    )
    const comments = Number(
      (this.db.prepare("SELECT COUNT(*) AS n FROM broadcast_events WHERE live_session_id = ? AND kind = 'comment'").get(id) as Record<string, unknown>)?.n ?? 0
    )
    const replies = Number(
      (this.db.prepare("SELECT COUNT(*) AS n FROM pool_items WHERE live_session_id = ? AND reply_to IS NOT NULL AND reply_to != ''").get(id) as Record<string, unknown>)?.n ?? 0
    )
    this.db
      .prepare('UPDATE live_sessions SET ended_at = ?, end_reason = ?, stats = ? WHERE id = ?')
      .run(Date.now(), endReason, JSON.stringify({ played, comments, replies }), id)
  }

  sessionGet(id: string): BroadcastSession | null {
    const row = this.db.prepare('SELECT * FROM live_sessions WHERE id = ?').get(id) as Record<string, unknown> | undefined
    return row ? rowToSession(row) : null
  }

  /** 还在播的场次（ended_at = 0）：启动时补尾（crash）与「当前是否开着场」判断都用它 */
  sessionListUnfinished(): BroadcastSession[] {
    return (this.db.prepare('SELECT * FROM live_sessions WHERE ended_at = 0').all() as Record<string, unknown>[]).map(rowToSession)
  }

  /** 场次列表：可按节目筛选，新场在前 */
  sessionList(programId?: string): BroadcastSession[] {
    const rows = programId
      ? this.db.prepare('SELECT * FROM live_sessions WHERE program_id = ? ORDER BY started_at DESC').all(programId)
      : this.db.prepare('SELECT * FROM live_sessions ORDER BY started_at DESC').all()
    return (rows as Record<string, unknown>[]).map(rowToSession)
  }

  /** 场次内的话术播出条目：按实际播出顺序（没播完的按入池时间排尾） */
  sessionSpeechItems(sessionId: string): PoolItem[] {
    const rows = this.db
      .prepare('SELECT * FROM pool_items WHERE live_session_id = ? ORDER BY COALESCE(played_at, created_at)')
      .all(sessionId) as unknown as PoolItemRow[]
    return rows.map(rowToItem)
  }

  sessionEvents(sessionId: string): BroadcastEvent[] {
    const rows = this.db
      .prepare('SELECT * FROM broadcast_events WHERE live_session_id = ? ORDER BY ts')
      .all(sessionId) as Record<string, unknown>[]
    return rows.map(rowToEvent)
  }

  /** 场次互动观众聚合：本场评论按作者分组（发言数 + 最近 5 条内容，新的在前），按发言数排序 */
  sessionViewerAgg(sessionId: string): { name: string; count: number; contents: string[] }[] {
    const rows = this.db
      .prepare("SELECT payload FROM broadcast_events WHERE live_session_id = ? AND kind = 'comment' ORDER BY ts")
      .all(sessionId) as Record<string, unknown>[]
    const map = new Map<string, { name: string; count: number; contents: string[] }>()
    for (const row of rows) {
      const payload = parseJson<Record<string, unknown>>(row.payload, {})
      const name = str(payload.author) || '匿名'
      const content = str(payload.content)
      const entry = map.get(name) ?? { name, count: 0, contents: [] }
      entry.count += 1
      if (content) entry.contents = [content, ...entry.contents].slice(0, 5)
      map.set(name, entry)
    }
    return [...map.values()].sort((a, b) => b.count - a.count)
  }

  broadcastEventInsert(event: BroadcastEvent): void {
    this.db
      .prepare('INSERT INTO broadcast_events (id, live_session_id, ts, kind, payload) VALUES (?, ?, ?, ?, ?)')
      .run(event.id, event.sessionId, event.ts, event.kind, JSON.stringify(event.payload))
  }

  /**
   * 开场时把**本剧本**的池里存货改挂到新场次：播出事实跟着实际播出的那场走。
   * 必须带 scriptId：以前不带，上一本剧本的存货会被算进这一场（串台）。
   */
  poolItemRestampActive(sessionId: string, programId: string): void {
    this.db
      .prepare(
        `UPDATE pool_items SET live_session_id = ?
          WHERE program_id = ? AND status IN ('pending', 'synthesizing', 'ready', 'playing')`
      )
      .run(sessionId, programId)
  }

  /** 删场次：连带删它的播出条目与事件镜像，最后删场次行 */
  sessionDelete(id: string): void {
    const items = this.db.prepare('SELECT id FROM pool_items WHERE live_session_id = ?').all(id) as Record<string, unknown>[]
    const delItem = this.db.prepare('DELETE FROM pool_items WHERE id = ?')
    for (const row of items) delItem.run(str(row.id))
    this.db.prepare('DELETE FROM broadcast_events WHERE live_session_id = ?').run(id)
    this.db.prepare('DELETE FROM live_sessions WHERE id = ?').run(id)
    this.onDataChanged?.('sessions')
  }

  // ---------- 统计可视化（docs/REDESIGN 4.11）：场次/互动聚合 SQL ----------

  // ---------- 统计可视化 ----------

  statsGlobal(query: StatsQuery = {}): StatsGlobal {
    return queryStatsGlobal(this.adb, this.db, query)
  }

  statsSession(sessionId: string): SessionStats | null {
    return queryStatsSession(
      this.sessionGet(sessionId),
      this.sessionSpeechItems(sessionId),
      this.sessionEvents(sessionId),
      this.sessionViewerAgg(sessionId)
    )
  }

  // ---------- 知识库 ----------

  materialList(): Material[] {
    return this.db
      .prepare('SELECT * FROM materials ORDER BY created_at ASC')
      .all()
      .map((row) => {
        const r = row as Record<string, unknown>
        const kind = str(r.kind)
        return {
          id: str(r.id),
          name: str(r.name),
          kind: (ENTRY_KINDS as readonly string[]).includes(kind) ? (kind as EntryKind) : 'product',
          price: num(r.price) ?? 0,
          sellingPoints: str(r.selling_points),
          faq: str(r.faq),
          content: str(r.content),
          externalId: str(r.external_id),
          meta: parseJson<Record<string, string>>(r.meta, {}),
          createdAt: num(r.created_at) ?? 0
        }
      })
  }

  materialSave(product: Material): void {
    this.db
      .prepare(
        `INSERT INTO materials (id, name, kind, price, selling_points, faq, content, external_id, meta, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name, kind = excluded.kind, price = excluded.price,
           selling_points = excluded.selling_points, faq = excluded.faq,
           content = excluded.content,
           external_id = excluded.external_id, meta = excluded.meta`
      )
      .run(
        product.id,
        product.name,
        product.kind,
        product.price,
        product.sellingPoints,
        product.faq,
        product.content,
        product.externalId,
        JSON.stringify(product.meta),
        product.createdAt
      )
  }

  materialDelete(id: string): void {
    this.db.prepare('DELETE FROM materials WHERE id = ?').run(id)
  }

  materialFileList(): MaterialFile[] {
    return this.db
      .prepare('SELECT * FROM material_files ORDER BY created_at DESC')
      .all()
      .map((row) => {
        const r = row as Record<string, unknown>
        return {
          id: str(r.id),
          materialId: str(r.material_id),
          type: (str(r.type) || 'file') as 'file' | 'url',
          url: str(r.url),
          name: str(r.name),
          kind: (str(r.kind) || 'text') as MaterialFile['kind'],
          content: str(r.content),
          filePath: str(r.file_path),
          createdAt: num(r.created_at) ?? 0
        }
      })
  }

  materialFileInsert(file: MaterialFile): void {
    this.db
      .prepare(
        'INSERT INTO material_files (id, material_id, type, url, name, kind, content, file_path, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      )
      .run(file.id, file.materialId, file.type ?? 'file', file.url ?? '', file.name, file.kind, file.content, file.filePath, file.createdAt)
    this.onDataChanged?.('knowledge', 'files')
  }

  materialFileDelete(id: string): void {
    this.db.prepare('DELETE FROM material_files WHERE id = ?').run(id)
    this.onDataChanged?.('knowledge', 'files')
  }

  // ---------- 触发器 ----------

  triggerList(): Trigger[] {
    return this.adb
      .prepare('SELECT * FROM triggers ORDER BY created_at ASC')
      .all()
      .map((row) => rowToTrigger(row as Record<string, unknown>))
  }

  triggerSave(trigger: Trigger): void {
    this.adb
      .prepare(
        `INSERT INTO triggers (id, name, enabled, on_event, on_filter, target, throttle, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name, enabled = excluded.enabled, on_event = excluded.on_event,
           on_filter = excluded.on_filter, target = excluded.target, throttle = excluded.throttle`
      )
      .run(
        trigger.id,
        trigger.name,
        trigger.enabled ? 1 : 0,
        trigger.on.event,
        trigger.on.filter ? JSON.stringify(trigger.on.filter) : null,
        JSON.stringify(trigger.target),
        trigger.throttle ? JSON.stringify(trigger.throttle) : null,
        Date.now()
      )
    this.onDataChanged?.('triggers')
  }

  triggerDelete(id: string): void {
    this.adb.prepare('DELETE FROM triggers WHERE id = ?').run(id)
    this.onDataChanged?.('triggers')
  }

  // ---------- 提示词模板（导演手册） ----------

  promptTemplateGet(key: string): { content: string; updatedAt: number } | null {
    const row = this.adb
      .prepare('SELECT content, updated_at FROM prompt_templates WHERE key = ?')
      .get(key) as Record<string, unknown> | undefined
    if (!row) return null
    return { content: String(row.content), updatedAt: Number(row.updated_at) }
  }

  /** 全部模板行（只有用户手改过的 key 才有行；启动时清理死 key / 旧默认残留用） */
  promptTemplateRows(): { key: string; content: string }[] {
    return (this.adb.prepare('SELECT key, content FROM prompt_templates').all() as Record<string, unknown>[]).map(
      (row) => ({ key: str(row.key), content: str(row.content) })
    )
  }

  /** 删模板行：恢复默认就是删行（没行 = 用代码里的默认文本） */
  promptTemplateDelete(key: string): void {
    this.adb.prepare('DELETE FROM prompt_templates WHERE key = ?').run(key)
  }

  promptTemplateUpsert(key: string, content: string): void {
    this.adb
      .prepare(
        `INSERT INTO prompt_templates (key, content, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at`
      )
      .run(key, content, Date.now())
  }

  // ---------- 用量采集（DB v3；cost 列已停用，恒 NULL） ----------

  usageInsert(record: UsageRecord): void {
    this.adb
      .prepare(
        `INSERT INTO usage_records
         (id, ts, program_id, connection_id, model, kind, input_tokens, output_tokens, cache_read, cache_write, estimated, cost)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        record.id,
        record.ts,
        record.programId,
        record.connectionId,
        record.model,
        record.kind,
        record.inputTokens,
        record.outputTokens,
        record.cacheRead,
        record.cacheWrite,
        record.estimated ? 1 : 0,
        record.cost
      )
  }

  ttsInsert(record: TtsRecord): void {
    this.adb
      .prepare(
        `INSERT INTO tts_records (id, ts, program_id, connection_id, model_id, voice_id, chars, cost)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        record.id,
        record.ts,
        record.programId,
        record.connectionId,
        record.modelId,
        record.voiceId,
        record.chars,
        record.cost
      )
  }


  usageDashboard(programId?: string): UsageDashboard {
    return queryUsageDashboard(this.adb, this.programList(), programId)
  }

  usageRecent(limit = 100, programId?: string): UsageRecord[] {
    return queryUsageRecent(this.adb, limit, programId)
  }

  ttsRecent(limit = 100, programId?: string): TtsRecord[] {
    return queryTtsRecent(this.adb, limit, programId)
  }

  // ---------- 项目清单（应用库）----------

  projectRows(): ProjectRecord[] {
    return this.adb
      .prepare('SELECT * FROM projects ORDER BY last_opened_at DESC, created_at DESC')
      .all()
      .map((row) => {
        const r = row as Record<string, unknown>
        return {
          id: str(r.id),
          path: str(r.path),
          name: str(r.name),
          createdAt: num(r.created_at) ?? 0,
          lastOpenedAt: num(r.last_opened_at) ?? 0
        }
      })
  }

  projectRowInsert(record: ProjectRecord): void {
    this.adb
      .prepare(
        'INSERT OR REPLACE INTO projects (id, path, name, created_at, last_opened_at) VALUES (?, ?, ?, ?, ?)'
      )
      .run(record.id, record.path, record.name, record.createdAt, record.lastOpenedAt)
    this.onDataChanged?.('programs')
  }

  projectRowTouch(id: string): void {
    this.adb.prepare('UPDATE projects SET last_opened_at = ? WHERE id = ?').run(Date.now(), id)
    this.onDataChanged?.('programs')
  }

  projectRowRemove(id: string): void {
    this.adb.prepare('DELETE FROM projects WHERE id = ?').run(id)
    this.onDataChanged?.('programs')
  }

  programList(): Program[] {
    return this.db
      .prepare('SELECT * FROM project ORDER BY created_at ASC')
      .all()
      .map((row) => {
        const r = row as Record<string, unknown>
        return {
          id: str(r.id),
          name: str(r.name),
          theme: str(r.theme),
          plan: { scenes: parseJson<ProgramScene[]>(r.scenes, []) },
          knowledgeScope: DEFAULT_PROGRAM_KNOWLEDGE_SCOPE,
          currentSceneIdx: num(r.scene_idx) ?? 0,
          createdAt: num(r.created_at) ?? 0,
          updatedAt: num(r.updated_at) ?? 0
        }
      })
  }

  programSave(program: Program): void {
    this.db
      .prepare(
        `INSERT INTO project (id, name, type, theme, scenes, scene_idx, created_at, updated_at)
         VALUES (?, ?, 'authored', ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           theme = excluded.theme,
           scenes = excluded.scenes,
           updated_at = excluded.updated_at`
      )
      .run(
        program.id,
        program.name,
        program.theme,
        JSON.stringify(program.plan.scenes ?? []),
        program.currentSceneIdx,
        program.createdAt,
        program.updatedAt
      )
    this.onDataChanged?.('programs', program.id)
  }

  programSetSceneIdx(id: string, idx: number): void {
    this.db.prepare('UPDATE project SET scene_idx = ?, updated_at = ? WHERE id = ?').run(idx, Date.now(), id)
  }

  // ---------- 话术库（draft_units） ----------

  draftUnitList(programId: string): DraftUnit[] {
    return this.db
      .prepare(
        `SELECT * FROM draft_units WHERE program_id = ?
         ORDER BY CASE WHEN scene_id = '' THEN 1 ELSE 0 END, scene_id ASC, seq ASC, created_at ASC`
      )
      .all(programId)
      .map((row) => rowToDraftUnit(row as Record<string, unknown>))
  }

  draftUnitNextSeq(programId: string, sceneId: string): number {
    const row = this.db
      .prepare('SELECT MAX(seq) AS m FROM draft_units WHERE program_id = ? AND scene_id = ?')
      .get(programId, sceneId) as Record<string, unknown>
    return (num(row.m) ?? 0) + 1
  }

  draftUnitSave(u: DraftUnit): void {
    this.db
      .prepare(
        `INSERT INTO draft_units (id, program_id, scene_id, variant_idx, seq, text, bit_type, delivery, speaker, rate, pitch, pause_after_ms, voice_id, synth_voice, audio_path,
                                 status, error, source, sources, created_at, text_zh)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           scene_id = excluded.scene_id, variant_idx = excluded.variant_idx, seq = excluded.seq,
           text = excluded.text, bit_type = excluded.bit_type, delivery = excluded.delivery, speaker = excluded.speaker,
           rate = excluded.rate, pitch = excluded.pitch, pause_after_ms = excluded.pause_after_ms,
           voice_id = excluded.voice_id, synth_voice = excluded.synth_voice, audio_path = excluded.audio_path,
           status = excluded.status, error = excluded.error, source = excluded.source,
           sources = excluded.sources, text_zh = excluded.text_zh`
      )
      .run(
        u.id,
        u.programId,
        u.sceneId,
        u.variantIdx,
        u.seq,
        u.text,
        u.bitType,
        u.delivery,
        u.speaker ?? '',
        u.rate ?? null,
        u.pitch ?? null,
        u.pauseAfterMs ?? null,
        u.voiceId,
        u.synthVoice ?? '',
        u.audioPath ?? null,
        u.status,
        u.error ?? null,
        u.source,
        JSON.stringify(u.sources),
        u.createdAt,
        u.textZh ?? ''
      )
  }

  draftUnitDelete(id: string): void {
    this.db.prepare('DELETE FROM draft_units WHERE id = ?').run(id)
  }

  /** 按 id 取单条底稿 */
  draftUnitGet(id: string): DraftUnit | null {
    const row = this.db.prepare('SELECT * FROM draft_units WHERE id = ?').get(id)
    return row ? rowToDraftUnit(row as Record<string, unknown>) : null
  }

  /** 批量删除（重生成某场景/清空节目话术库用） */
  draftUnitDeleteWhere(programId: string, sceneId?: string): void {
    if (sceneId === undefined) {
      this.db.prepare('DELETE FROM draft_units WHERE program_id = ?').run(programId)
    } else {
      this.db.prepare('DELETE FROM draft_units WHERE program_id = ? AND scene_id = ?').run(programId, sceneId)
    }
  }

  /** 预合成状态推进（批量合成时逐条更新） */
  draftUnitSetAudio(
    id: string,
    status: DraftUnitStatus,
    audioPath: string | null,
    error?: string,
    synthVoice?: string
  ): void {
    if (synthVoice === undefined) {
      this.db
        .prepare('UPDATE draft_units SET status = ?, audio_path = ?, error = ? WHERE id = ?')
        .run(status, audioPath, error ?? null, id)
    } else {
      this.db
        .prepare('UPDATE draft_units SET status = ?, audio_path = ?, error = ?, synth_voice = ? WHERE id = ?')
        .run(status, audioPath, error ?? null, synthVoice, id)
    }
  }

  /** 所有底稿引用的音频文件（清空/删除底稿时判断文件是否成孤儿） */
  draftUnitAllAudioPaths(): string[] {
    return (this.db
      .prepare("SELECT DISTINCT audio_path AS path FROM draft_units WHERE audio_path IS NOT NULL AND audio_path != ''")
      .all() as Record<string, unknown>[]).map((row) => str(row.path))
  }

  // ---------- 项目文件（audio/、assets/ 与 tts_cache） ----------

  /** 项目里还被「内容」引用的文件（归一化路径）：稿子、池、附件、场景预制产物。
   *  TTS 缓存不算引用——它只是备忘，文件没了下次重新合成即可。 */
  projectReferencedFiles(): Set<string> {
    return new Set(this.contentFilePaths().map((path) => resolve(path).toLowerCase()))
  }

  /** 项目引用的全部文件路径（含 TTS 缓存；重绑用） */
  projectFilePaths(): string[] {
    return this.contentFilePaths(true)
  }

  private contentFilePaths(includeCache = false): string[] {
    const out: string[] = []
    const add = (value: unknown): void => {
      const path = str(value)
      if (path) out.push(path)
    }
    const union = includeCache
      ? `SELECT audio_path AS p FROM draft_units WHERE audio_path IS NOT NULL AND audio_path != ''
         UNION SELECT audio_path AS p FROM pool_items WHERE audio_path IS NOT NULL AND audio_path != ''
         UNION SELECT file_path AS p FROM material_files WHERE file_path IS NOT NULL AND file_path != ''
         UNION SELECT path AS p FROM tts_cache`
      : `SELECT audio_path AS p FROM draft_units WHERE audio_path IS NOT NULL AND audio_path != ''
         UNION SELECT audio_path AS p FROM pool_items WHERE audio_path IS NOT NULL AND audio_path != ''
         UNION SELECT file_path AS p FROM material_files WHERE file_path IS NOT NULL AND file_path != ''`
    for (const row of this.db.prepare(union).all() as Record<string, unknown>[]) add(row.p)
    return out
  }

  /** 目录搬家后把失效的绝对路径改到当前目录 */
  projectRewriteFilePath(oldPath: string, newPath: string): void {
    for (const sql of [
      'UPDATE draft_units SET audio_path = ? WHERE audio_path = ?',
      'UPDATE pool_items SET audio_path = ? WHERE audio_path = ?',
      'UPDATE material_files SET file_path = ? WHERE file_path = ?',
      'UPDATE tts_cache SET path = ? WHERE path = ?'
    ]) {
      this.db.prepare(sql).run(newPath, oldPath)
    }
  }

  projectTtsCacheGet(paramKey: string): string | null {
    const row = this.db.prepare('SELECT path FROM tts_cache WHERE param_key = ?').get(paramKey) as
      | Record<string, unknown>
      | undefined
    return row ? str(row.path) : null
  }

  projectTtsCachePut(paramKey: string, path: string): void {
    this.db
      .prepare(
        `INSERT INTO tts_cache (param_key, path, created_at) VALUES (?, ?, ?)
         ON CONFLICT(param_key) DO UPDATE SET path = excluded.path`
      )
      .run(paramKey, path, Date.now())
  }

  projectTtsCacheDelete(paramKey: string): void {
    this.db.prepare('DELETE FROM tts_cache WHERE param_key = ?').run(paramKey)
  }

  /** 文件被回收后，指向它的缓存别名一起清掉 */
  projectTtsCacheDeleteByPath(path: string): void {
    this.db.prepare('DELETE FROM tts_cache WHERE path = ?').run(path)
  }

  /** 清掉指向已不存在文件的缓存别名 */
  projectTtsCachePruneMissing(): void {
    const rows = this.db.prepare('SELECT param_key, path FROM tts_cache').all() as Record<string, unknown>[]
    for (const row of rows) {
      const path = str(row.path)
      if (path && !existsSync(path)) this.projectTtsCacheDelete(str(row.param_key))
    }
  }

  close(): void {
    this.projectDb.close()
    this.appDb.close()
  }
}


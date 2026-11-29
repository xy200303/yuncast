import type { DatabaseSync } from 'node:sqlite'
import type {
  BroadcastEvent,
  BroadcastSession,
  PoolItem,
  PoolSourceKind,
  Program,
  SessionStats,
  StatsGlobal,
  StatsQuery,
  TtsRecord,
  UsageBucket,
  UsageDashboard,
  UsageRecord
} from '../../shared/types'
import { stripSpeechTags } from '../../shared/speechTags'
import { hotWords } from './statsWords'
import { num, parseJson, str } from './appSchema'

export function queryStatsGlobal(adb: DatabaseSync, db: DatabaseSync, query: StatsQuery = {}): StatsGlobal {
    const conds: string[] = []
    const args: Record<string, string | number> = {}
    if (query.from && query.from > 0) {
      conds.push('started_at >= @from')
      args.from = query.from
    }
    if (query.to && query.to > 0) {
      conds.push('started_at <= @to')
      args.to = query.to
    }
    if (query.programId) {
      conds.push('program_id = @pid')
      args.pid = query.programId
    }
    const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : ''
    const sessionIds = `SELECT id FROM live_sessions ${where}`
    const sessions = db
      .prepare(
        `SELECT id, program_id, program_name, started_at, ended_at FROM live_sessions ${where} ORDER BY started_at`
      )
      .all(args) as Record<string, unknown>[]
    const comments = db
      .prepare(`SELECT live_session_id, ts, payload FROM broadcast_events WHERE kind = 'comment' AND live_session_id IN (${sessionIds})`)
      .all(args) as Record<string, unknown>[]
    const playedItems = db
      .prepare(
        `SELECT text FROM pool_items WHERE status IN ('done', 'interrupted') AND live_session_id IN (${sessionIds})`
      )
      .all(args) as Record<string, unknown>[]
    // 合成量走 tts_records（合成事实表；它与场次的口径不同——按自己的 ts/script_id 筛）
    const ttsConds: string[] = []
    const ttsArgs: Record<string, string | number> = {}
    if (query.from && query.from > 0) {
      ttsConds.push('ts >= @from')
      ttsArgs.from = query.from
    }
    if (query.to && query.to > 0) {
      ttsConds.push('ts <= @to')
      ttsArgs.to = query.to
    }
    if (query.programId) {
      ttsConds.push('program_id = @pid')
      ttsArgs.pid = query.programId
    }
    const ttsChars = num(
      (
        adb
          .prepare(`SELECT COALESCE(SUM(chars), 0) AS n FROM tts_records ${ttsConds.length > 0 ? `WHERE ${ttsConds.join(' AND ')}` : ''}`)
          .get(ttsArgs) as Record<string, unknown>
      )?.n
    ) ?? 0

    const now = Date.now()
    const sessionMinutes = (row: Record<string, unknown>): number =>
      Math.max(0, ((num(row.ended_at) ?? 0) || now) - (num(row.started_at) ?? 0)) / 60000
    const dayKey = (ts: number): string => {
      const d = new Date(ts)
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    }

    // 趋势区间：到 query.to/今天为止，最多 30 天（from 更晚则从 from 起）
    const trendEnd = new Date(query.to && query.to > 0 ? query.to : now)
    const endDayStart = new Date(trendEnd.getFullYear(), trendEnd.getMonth(), trendEnd.getDate()).getTime()
    const trendStart = Math.max(query.from && query.from > 0 ? query.from : 0, endDayStart - 29 * 24 * 3600_000)
    const trendDays: string[] = []
    for (let t = trendStart; t <= endDayStart; t += 24 * 3600_000) trendDays.push(dayKey(t))
    const sessByDay = new Map<string, { sessions: number; minutes: number }>()
    const commentsByDay = new Map<string, number>()
    const viewersByDay = new Map<string, Set<string>>()
    const viewersAll = new Set<string>()
    for (const row of sessions) {
      const key = dayKey(num(row.started_at) ?? 0)
      const entry = sessByDay.get(key) ?? { sessions: 0, minutes: 0 }
      entry.sessions += 1
      entry.minutes += sessionMinutes(row)
      sessByDay.set(key, entry)
    }
    const programOf = new Map(sessions.map((row) => [str(row.id), str(row.program_id)]))
    const commentsByProgram = new Map<string, number>()
    for (const row of comments) {
      const key = dayKey(num(row.ts) ?? 0)
      commentsByDay.set(key, (commentsByDay.get(key) ?? 0) + 1)
      const author = str(parseJson<Record<string, unknown>>(row.payload, {}).author) || '匿名'
      if (!viewersByDay.has(key)) viewersByDay.set(key, new Set())
      viewersByDay.get(key)?.add(author)
      viewersAll.add(author)
      const pid = programOf.get(str(row.live_session_id)) ?? ''
      commentsByProgram.set(pid, (commentsByProgram.get(pid) ?? 0) + 1)
    }

    // 节目排行（场次数 / 总时长 / 场均评论），按场次数排
    const programAgg = new Map<string, { programId: string; programName: string; sessions: number; minutes: number }>()
    for (const row of sessions) {
      const pid = str(row.program_id)
      const entry = programAgg.get(pid) ?? { programId: pid, programName: str(row.program_name) || '未命名节目', sessions: 0, minutes: 0 }
      entry.sessions += 1
      entry.minutes += sessionMinutes(row)
      programAgg.set(pid, entry)
    }
    const byProgram = [...programAgg.values()]
      .map((entry) => ({
        ...entry,
        minutes: Math.round(entry.minutes),
        avgComments: Math.round(((commentsByProgram.get(entry.programId) ?? 0) / entry.sessions) * 10) / 10
      }))
      .sort((a, b) => b.sessions - a.sessions)

    return {
      totals: {
        sessions: sessions.length,
        broadcastMs: Math.round(sessions.reduce((sum, row) => sum + sessionMinutes(row) * 60000, 0)),
        comments: comments.length,
        viewers: viewersAll.size,
        speechChars: ttsChars,
        played: playedItems.length
      },
      trend: trendDays.map((day) => {
        const entry = sessByDay.get(day)
        return { day, sessions: entry?.sessions ?? 0, minutes: Math.round(entry?.minutes ?? 0) }
      }),
      interactionTrend: trendDays.map((day) => ({
        day,
        comments: commentsByDay.get(day) ?? 0,
        viewers: viewersByDay.get(day)?.size ?? 0
      })),
      byProgram,
      commentWords: hotWords(comments.map((row) => str(parseJson<Record<string, unknown>>(row.payload, {}).content))),
      speechWords: hotWords(playedItems.map((row) => stripSpeechTags(str(row.text))))
    }
}

export function queryStatsSession(
  session: BroadcastSession | null,
  items: PoolItem[],
  events: BroadcastEvent[],
  viewerAgg: { name: string; count: number }[]
): SessionStats | null {
  if (!session) return null
    const played = items.filter((item) => item.status === 'done' || item.status === 'interrupted')
    const commentEvents = events.filter((event) => event.kind === 'comment')
    const viewers = new Set(commentEvents.map((event) => str(event.payload.author) || '匿名'))

    // 分钟级热度：评论按事件时刻、播出按实际播出时刻（没播完的按入池时刻）
    const heatMap = new Map<number, { comments: number; speech: number }>()
    const bump = (ts: number, key: 'comments' | 'speech') => {
      const offsetMin = Math.max(0, Math.floor((ts - session.startedAt) / 60000))
      const entry = heatMap.get(offsetMin) ?? { comments: 0, speech: 0 }
      entry[key] += 1
      heatMap.set(offsetMin, entry)
    }
    for (const event of commentEvents) bump(event.ts, 'comments')
    for (const item of played) bump(item.playedAt ?? item.createdAt, 'speech')
    const heat = [...heatMap.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([offsetMin, entry]) => ({ offsetMin, ...entry }))

    const sourceAgg = new Map<PoolSourceKind, number>()
    for (const item of played) sourceAgg.set(item.source.kind, (sourceAgg.get(item.source.kind) ?? 0) + 1)
    const sourceMix = [...sourceAgg.entries()]
      .map(([kind, count]) => ({ kind, count }))
      .sort((a, b) => b.count - a.count)

    return {
      durationMs: Math.max(0, (session.endedAt || Date.now()) - session.startedAt),
      played: played.length,
      comments: commentEvents.length,
      viewers: viewers.size,
      heat,
      commentWords: hotWords(commentEvents.map((event) => str(event.payload.content))),
      sourceMix,
      topViewers: viewerAgg.slice(0, 10).map((v) => ({ name: v.name, count: v.count }))
    }
}

export function queryUsageDashboard(adb: DatabaseSync, programs: Program[], programId?: string): UsageDashboard {
    const now = new Date()
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
    const trendStart = todayStart - 29 * 24 * 3600_000
    const where = programId ? 'WHERE program_id = @pid' : ''
    const args: Record<string, string | number> = programId ? { pid: programId } : {}
    const bucket = (table: 'usage_records' | 'tts_records', since?: number): UsageBucket => {
      const row = (
        table === 'usage_records'
          ? adb
              .prepare(
                `SELECT COALESCE(SUM(input_tokens), 0) AS li, COALESCE(SUM(output_tokens), 0) AS lo,
                        COALESCE(SUM(cache_read), 0) AS lcr
                 FROM usage_records ${programId ? 'WHERE program_id = @pid' : ''}
                 ${since !== undefined ? (programId ? 'AND' : 'WHERE') + ' ts >= @since' : ''}`
              )
              .get({ ...args, ...(since !== undefined ? { since } : {}) }) as Record<string, unknown>
          : adb
              .prepare(
                `SELECT COALESCE(SUM(chars), 0) AS tc
                 FROM tts_records ${programId ? 'WHERE program_id = @pid' : ''}
                 ${since !== undefined ? (programId ? 'AND' : 'WHERE') + ' ts >= @since' : ''}`
              )
              .get({ ...args, ...(since !== undefined ? { since } : {}) }) as Record<string, unknown>
      )
      return table === 'usage_records'
        ? {
            llmInputTokens: num(row.li) ?? 0,
            llmOutputTokens: num(row.lo) ?? 0,
            llmCacheRead: num(row.lcr) ?? 0,
            ttsChars: 0
          }
        : {
            llmInputTokens: 0,
            llmOutputTokens: 0,
            llmCacheRead: 0,
            ttsChars: num(row.tc) ?? 0
          }
    }
    const merge = (a: UsageBucket, b: UsageBucket): UsageBucket => ({
      llmInputTokens: a.llmInputTokens + b.llmInputTokens,
      llmOutputTokens: a.llmOutputTokens + b.llmOutputTokens,
      llmCacheRead: a.llmCacheRead + b.llmCacheRead,
      ttsChars: a.ttsChars + b.ttsChars
    })
    const llmTrend = adb
      .prepare(
        `SELECT date(ts / 1000, 'unixepoch', 'localtime') AS day,
                COALESCE(SUM(input_tokens + output_tokens), 0) AS tokens
         FROM usage_records ${where === '' ? 'WHERE' : where + ' AND'} ts >= @start GROUP BY day`
      )
      .all({ ...args, start: trendStart }) as { day: string; tokens: number }[]
    const ttsTrend = adb
      .prepare(
        `SELECT date(ts / 1000, 'unixepoch', 'localtime') AS day, COALESCE(SUM(chars), 0) AS chars
         FROM tts_records ${where === '' ? 'WHERE' : where + ' AND'} ts >= @start GROUP BY day`
      )
      .all({ ...args, start: trendStart }) as { day: string; chars: number }[]
    const llmByDay = new Map(llmTrend.map((row) => [row.day, row.tokens]))
    const ttsByDay = new Map(ttsTrend.map((row) => [row.day, row.chars]))
    const trend: UsageDashboard['trend'] = []
    for (let i = 0; i < 30; i++) {
      const date = new Date(trendStart + i * 24 * 3600_000)
      const day = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
      trend.push({ day, llmTokens: llmByDay.get(day) ?? 0, ttsChars: ttsByDay.get(day) ?? 0 })
    }
    // 按节目分布（不受筛选影响，始终全量——它就是用来做对比的）
    const names = new Map(programs.map((program) => [program.id, program.name]))
    const byProgramMap = new Map<string | null, { llmTokens: number; ttsChars: number }>()
    const collect = (table: 'usage_records' | 'tts_records', key: 'llmTokens' | 'ttsChars') => {
      const rows =
        table === 'usage_records'
          ? (adb
              .prepare(
                'SELECT program_id AS pid, COALESCE(SUM(input_tokens + output_tokens), 0) AS value FROM usage_records GROUP BY program_id'
              )
              .all() as { pid: string | null; value: number }[])
          : (adb
              .prepare('SELECT program_id AS pid, COALESCE(SUM(chars), 0) AS value FROM tts_records GROUP BY program_id')
              .all() as { pid: string | null; value: number }[])
      for (const row of rows) {
        const entry = byProgramMap.get(row.pid) ?? { llmTokens: 0, ttsChars: 0 }
        entry[key] = row.value
        byProgramMap.set(row.pid, entry)
      }
    }
    collect('usage_records', 'llmTokens')
    collect('tts_records', 'ttsChars')
    const byProgram = [...byProgramMap.entries()]
      .map(([pid, usage]) => ({
        programId: pid,
        programName: pid ? (names.get(pid) ?? '已删除节目') : '未绑定节目',
        ...usage
      }))
      .filter((entry) => entry.llmTokens > 0 || entry.ttsChars > 0)
      .sort((a, b) => b.llmTokens + b.ttsChars - (a.llmTokens + a.ttsChars))
    return {
      today: merge(bucket('usage_records', todayStart), bucket('tts_records', todayStart)),
      total: merge(bucket('usage_records'), bucket('tts_records')),
      trend,
      byProgram
    }
}

export function queryUsageRecent(adb: DatabaseSync, limit = 100, programId?: string): UsageRecord[] {
    const rows = (
      programId
        ? adb
            .prepare('SELECT * FROM usage_records WHERE program_id = ? ORDER BY ts DESC LIMIT ?')
            .all(programId, limit)
        : adb.prepare('SELECT * FROM usage_records ORDER BY ts DESC LIMIT ?').all(limit)
    ) as Record<string, unknown>[]
    return rows.map((r) => ({
      id: str(r.id),
      ts: num(r.ts) ?? 0,
      programId: r.program_id ? str(r.program_id) : null,
      connectionId: str(r.connection_id),
      model: str(r.model),
      kind: (str(r.kind) || 'chat') as UsageRecord['kind'],
      inputTokens: num(r.input_tokens) ?? 0,
      outputTokens: num(r.output_tokens) ?? 0,
      cacheRead: num(r.cache_read) ?? 0,
      cacheWrite: num(r.cache_write) ?? 0,
      estimated: num(r.estimated) === 1,
      cost: typeof r.cost === 'number' ? r.cost : null
    }))
}

export function queryTtsRecent(adb: DatabaseSync, limit = 100, programId?: string): TtsRecord[] {
    const rows = (
      programId
        ? adb
            .prepare('SELECT * FROM tts_records WHERE program_id = ? ORDER BY ts DESC LIMIT ?')
            .all(programId, limit)
        : adb.prepare('SELECT * FROM tts_records ORDER BY ts DESC LIMIT ?').all(limit)
    ) as Record<string, unknown>[]
    return rows.map((r) => ({
      id: str(r.id),
      ts: num(r.ts) ?? 0,
      programId: r.program_id ? str(r.program_id) : null,
      connectionId: str(r.connection_id),
      modelId: str(r.model_id),
      voiceId: str(r.voice_id),
      chars: num(r.chars) ?? 0,
      cost: typeof r.cost === 'number' ? r.cost : null
    }))
}

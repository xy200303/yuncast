import { create } from 'zustand'
import type { DraftUnit, LiveComment, LiveInboxEvent, PoolItem } from '../../../shared/types'

/**
 * 直播台（工作台）的界面状态。
 * - drafts / history：单轨剧本与播出历史
 * - comments / inboxEvents：直播间实时评论与事件（供右侧场控「直播互动」Tab 使用）
 * - displayMode / density / showMarkup：阅读偏好（跨场记住）
 */

export type DisplayMode = 'target' | 'zh' | 'both'
export type Density = 'comfortable' | 'compact'

const PREFS_KEY = 'yuncast.live.prefs:v3'

type Prefs = { displayMode: DisplayMode; density: Density; showMarkup: boolean }

function readPrefs(): Prefs {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '')
    if (raw?.displayMode && raw?.density) {
      return {
        displayMode: raw.displayMode,
        density: raw.density,
        showMarkup: Boolean(raw.showMarkup)
      }
    }
  } catch {
    // 没存过或存坏了：用默认
  }
  return { displayMode: 'both', density: 'comfortable', showMarkup: false }
}

function writePrefs(prefs: Prefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs))
  } catch {
    // 存不下就算了，不影响播放
  }
}

interface LiveState {
  drafts: DraftUnit[]
  history: PoolItem[]
  historyLoading: boolean
  comments: LiveComment[]
  inboxEvents: LiveInboxEvent[]
  displayMode: DisplayMode
  density: Density
  showMarkup: boolean
  setDisplayMode: (mode: DisplayMode) => void
  setDensity: (density: Density) => void
  setShowMarkup: (show: boolean) => void
  pushComment: (comment: LiveComment) => void
  clearComments: () => void
  setInboxEvents: (events: LiveInboxEvent[]) => void
  loadHistory: (count?: number) => Promise<void>
  clearHistory: () => void
  resetLive: () => void
  loadDrafts: (programId: string) => Promise<void>
}

export const useLiveStore = create<LiveState>((set, get) => ({
  drafts: [],
  history: [],
  historyLoading: false,
  comments: [],
  inboxEvents: [],
  ...readPrefs(),
  setDisplayMode: (displayMode) => {
    set({ displayMode })
    writePrefs({ displayMode, density: get().density, showMarkup: get().showMarkup })
  },
  setDensity: (density) => {
    set({ density })
    writePrefs({ displayMode: get().displayMode, density, showMarkup: get().showMarkup })
  },
  setShowMarkup: (showMarkup) => {
    set({ showMarkup })
    writePrefs({ displayMode: get().displayMode, density: get().density, showMarkup })
  },
  pushComment: (comment) =>
    set((state) => ({ comments: [...state.comments.slice(-99), comment] })),
  clearComments: () => set({ comments: [] }),
  setInboxEvents: (inboxEvents) => set({ inboxEvents }),
  loadDrafts: async (programId) => {
    if (!('api' in window) || !programId) {
      set({ drafts: [] })
      return
    }
    try {
      set({ drafts: await window.api.draftUnit.list(programId) })
    } catch {
      set({ drafts: [] })
    }
  },
  loadHistory: async (count = 30) => {
    if (!('api' in window)) return
    set({ historyLoading: true })
    try {
      const items = await window.api.pool.recentPlayed(count)
      set({ history: items })
    } catch {
      set({ history: [] })
    } finally {
      set({ historyLoading: false })
    }
  },
  clearHistory: () => {
    if (get().history.length > 0) set({ history: [] })
  },
  resetLive: () => {
    set({ drafts: [], history: [], comments: [], inboxEvents: [] })
  }
}))

/** 本场卡片流的一行：位置固定跟着稿子，播放状态跟着池 */
export type CardRow = {
  item: PoolItem
  played: boolean
  /** 未开播时这一行对应的话术库条目（改稿改它，不是改话术池） */
  draft?: DraftUnit
}

/**
 * 稿子位置：卡片流按它排序，播放怎么跳（上一段/循环）都不会改写列表顺序。
 * 章级条目（预制场景单元）落在该章第一段的位置。
 */
function scriptRanks(drafts: DraftUnit[]): { byDraft: Map<string, number>; byScene: Map<string, number> } {
  const byDraft = new Map<string, number>()
  const byScene = new Map<string, number>()
  drafts.forEach((draft, index) => {
    byDraft.set(draft.id, index)
    if (draft.sceneId && !byScene.has(draft.sceneId)) byScene.set(draft.sceneId, index)
  })
  return { byDraft, byScene }
}

/** 一条池条目的稿子位置；-1 = 稿子里找不到（现场插话、评论回复这类） */
function rankOf(
  item: PoolItem,
  ranks: { byDraft: Map<string, number>; byScene: Map<string, number> }
): number {
  if (item.originDraftUnitId) {
    const index = ranks.byDraft.get(item.originDraftUnitId)
    if (index !== undefined) return index
  }
  const key = item.dedupeKey ?? ''
  if (key.startsWith('rendered:scene:')) {
    const index = ranks.byScene.get(key.slice('rendered:scene:'.length))
    if (index !== undefined) return index
  }
  return -1
}

/** 去重键：同一段稿子在「已播历史」和「未播队列」里各出现一次时只留一条（队列优先） */
function rowKey(item: PoolItem): string {
  return item.dedupeKey || item.originDraftUnitId || item.id
}

/**
 * 本场卡片流：历史 + 队列合成一列，按稿子顺序排。
 * 以前按「历史在前、队列在后」拼，播完一轮回卷后同一批稿子会重新出现在下面、序号整体改写；
 * 现在位置只由稿子决定，循环/上一段只改这一行的状态。
 */
export function mergeRows(history: PoolItem[], queue: PoolItem[], drafts: DraftUnit[] = []): CardRow[] {
  const ranks = scriptRanks(drafts)
  const draftById = new Map(drafts.map((draft) => [draft.id, draft]))
  const rows = new Map<string, CardRow>()
  for (const item of [...history, ...queue]) {
    const key = rowKey(item)
    const draft = item.originDraftUnitId ? draftById.get(item.originDraftUnitId) : undefined
    const next: CardRow = { item, played: item.status === 'done', draft }
    const prev = rows.get(key)
    // 队列里还有这条（没播完/刚回卷）就以队列为准，历史那份是上一轮的
    if (!prev || prev.played) rows.set(key, next)
  }
  const anchor = (row: CardRow): number => {
    const index = rankOf(row.item, ranks)
    return index < 0 ? Number.MAX_SAFE_INTEGER : index
  }
  return [...rows.values()].sort(
    (a, b) => anchor(a) - anchor(b) || a.item.createdAt - b.item.createdAt
  )
}

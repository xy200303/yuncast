import { create } from 'zustand'
import type { ProjectRecord } from '../../../shared/types'
import { useAppStore } from './useAppStore'
import { useLiveStore } from './useLiveStore'

/**
 * 项目状态（一个项目 = 一个目录 = 一个 project.db）。
 * 应用启动时不自动打开上一次的项目：先落在项目中心，由用户选择进入哪个项目。
 */
interface ProjectState {
  projects: ProjectRecord[]
  current: ProjectRecord | null
  loading: boolean
  createDialogOpen: boolean
  switchDialogOpen: boolean
  setCreateDialogOpen: (open: boolean) => void
  setSwitchDialogOpen: (open: boolean) => void
  refresh: () => Promise<void>
  create: (name: string, dir?: string) => Promise<ProjectRecord | null>
  open: (id: string) => Promise<ProjectRecord | null>
  openAt: (dir: string) => Promise<ProjectRecord | null>
  close: () => Promise<void>
  remove: (id: string) => Promise<void>
}

export const useProjectStore = create<ProjectState>((set, get) => ({
  projects: [],
  current: null,
  loading: false,
  createDialogOpen: false,
  switchDialogOpen: false,
  setCreateDialogOpen: (createDialogOpen) => set({ createDialogOpen }),
  setSwitchDialogOpen: (switchDialogOpen) => set({ switchDialogOpen }),

  refresh: async () => {
    set({ loading: true })
    try {
      set({ projects: await window.api.project.list() })
    } finally {
      set({ loading: false })
    }
  },

  create: async (name, dir) => {
    const result = await window.api.project.create({ name, dir })
    if (!result.ok) throw new Error(result.error)
    await get().refresh()
    return get().open(result.item.id)
  },

  open: async (id) => {
    const result = await window.api.project.open(id)
    if (!result.ok) throw new Error(result.error)
    set({ current: result.item })
    await get().refresh()
    await enterWorkspace()
    return result.item
  },

  openAt: async (dir) => {
    const result = await window.api.project.openAt(dir)
    if (!result.ok) throw new Error(result.error)
    set({ current: result.item })
    await get().refresh()
    await enterWorkspace()
    return result.item
  },

  close: async () => {
    await window.api.project.close()
    set({ current: null })
    useLiveStore.getState().resetLive()
    await get().refresh()
  },

  remove: async (id) => {
    const result = await window.api.project.remove(id)
    if (!result.ok) throw new Error(result.error)
    if (get().current?.id === id) {
      set({ current: null })
      useLiveStore.getState().resetLive()
    }
    await get().refresh()
  }
}))

/** 进入工作区：清空旧项目的瞬态列表，配置里的「当前节目」跟着项目走，切项目后默认进入「工作台」 */
async function enterWorkspace(): Promise<void> {
  useLiveStore.getState().resetLive()
  await useAppStore.getState().loadConfig()
  useAppStore.getState().setPage('studio')
}

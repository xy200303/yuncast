import { randomUUID } from 'node:crypto'
import {
  DEFAULT_PROGRAM_KNOWLEDGE_SCOPE,
  type Program,
  type ProgramInput,
  type ProgramOutline,
  type ProgramScene
} from '../../shared/types'
import type { StorageService } from '../db/StorageService'

/**
 * 节目与场景编排服务（V3 统一领域模型）：
 * 彻底移除旧「独立脚本（Script）」概念，节目（Program）直接内嵌场景序列（ProgramScene[]），
 * 当前节目持久化在 config.live.activeProgramId；场景推进进度落在 project.scene_idx（断播能续）。
 */
export class ProgramService {
  /**
   * 节目配置落库后的回调：
   * index.ts 接到 AgentService.refreshProgramGate，让播出中改的自动响应白名单/互动总闸立即生效
   */
  onProgramsChanged: ((programId: string) => void) | null = null

  constructor(private readonly storage: StorageService) {}

  /** 节目编排视图（id = 节目 id） */
  planOf(program: Program): ProgramOutline {
    return {
      id: program.id,
      title: `${program.name} · 编排`,
      theme: program.theme,
      scenes: program.plan.scenes,
      createdAt: program.createdAt,
      updatedAt: program.updatedAt
    }
  }

  getOutline(programId: string | null | undefined): ProgramOutline | null {
    if (!programId) return null
    const program = this.storage.programList().find((p) => p.id === programId)
    return program ? this.planOf(program) : null
  }

  scenesOf(programId: string): ProgramScene[] {
    return this.storage.programList().find((p) => p.id === programId)?.plan.scenes ?? []
  }

  /** 保存某节目的编排（场景序列） */
  saveScenes(programId: string, scenes: ProgramScene[]): ProgramScene[] {
    const program = this.storage.programList().find((p) => p.id === programId)
    if (!program) throw new Error('节目不存在')
    this.storage.programSave({ ...program, plan: { scenes }, updatedAt: Date.now() })
    this.onProgramsChanged?.(programId)
    return scenes
  }

  listPrograms(): Program[] {
    return this.storage.programList()
  }

  saveProgram(input: ProgramInput, id?: string, expectedUpdatedAt?: number): Program {
    if (!input.name.trim()) throw new Error('节目名称不能为空')
    const existing = id ? (this.storage.programList().find((p) => p.id === id) ?? null) : null
    assertFresh(expectedUpdatedAt, existing?.updatedAt, `节目「${existing?.name ?? ''}」`)
    const program: Program = {
      id: id ?? `prog-${randomUUID().replace(/-/g, '').slice(0, 10)}`,
      name: input.name.trim(),
      theme: input.theme.trim(),
      plan: input.plan ?? existing?.plan ?? { scenes: [] },
      currentSceneIdx: existing?.currentSceneIdx ?? 0,
      knowledgeScope: { ...DEFAULT_PROGRAM_KNOWLEDGE_SCOPE, ...input.knowledgeScope },
      createdAt: existing?.createdAt ?? Date.now(),
      updatedAt: Date.now()
    }
    this.storage.programSave(program)
    this.onProgramsChanged?.(program.id)
    return program
  }

  /** 场景排序：orderedIds 必须恰好是全部场景 id 的一个排列 */
  reorderScenes(programId: string, orderedIds: string[], expectedUpdatedAt?: number): ProgramOutline {
    const program = this.storage.programList().find((p) => p.id === programId)
    if (!program) throw new Error('节目不存在')
    assertFresh(expectedUpdatedAt, program.updatedAt, `节目「${program.name}」编排`)
    const base = program.plan.scenes
    const ids = orderedIds.map((id) => id.trim()).filter(Boolean)
    if (ids.length !== base.length || !base.every((scene) => ids.includes(scene.id))) {
      throw new Error(`顺序列表必须恰好包含全部 ${base.length} 个场景的 id（先用 scene_list 拿当前场景列表）`)
    }
    const scenes = ids.map((id) => base.find((scene) => scene.id === id)!)
    this.saveScenes(programId, scenes)
    return this.getOutline(programId)!
  }

  /** 设为当前节目（持久化进 config；空串 = 取消选择） */
  setActiveProgram(id: string): void {
    this.storage.setConfig({ live: { activeProgramId: id } })
    this.onProgramsChanged?.(id)
  }

  /** 当前节目 + 它的编排（导演启动时注入 system prompt 用） */
  getActive(): { program: Program | null; outline: ProgramOutline | null } {
    const id = this.storage.getConfig().live.activeProgramId
    const program = id ? (this.storage.programList().find((p) => p.id === id) ?? null) : null
    return { program, outline: program ? this.planOf(program) : null }
  }

  // ---------- 场景推进（scene_advance / scene_goto 工具的后端） ----------

  /** 当前场景（含进度），无场景/无节目返回 null */
  currentScene(): { scene: ProgramScene; index: number; total: number } | null {
    const { program } = this.getActive()
    const scenes = program?.plan.scenes ?? []
    if (!program || scenes.length === 0) return null
    const index = Math.min(program.currentSceneIdx, scenes.length - 1)
    return { scene: scenes[index], index, total: scenes.length }
  }

  /** 推进到下一场景并落库；已经是最后一场返回 null */
  advanceScene(): { scene: ProgramScene; index: number; total: number } | null {
    const { program } = this.getActive()
    const scenes = program?.plan.scenes ?? []
    if (!program || scenes.length === 0) return null
    const next = program.currentSceneIdx + 1
    if (next >= scenes.length) return null
    this.storage.programSetSceneIdx(program.id, next)
    return { scene: scenes[next], index: next, total: scenes.length }
  }

  /** 跳转到指定场景；越界返回 null */
  gotoScene(idx: number): { scene: ProgramScene; index: number; total: number } | null {
    const { program } = this.getActive()
    const scenes = program?.plan.scenes ?? []
    if (!program || scenes.length === 0) return null
    if (idx < 0 || idx >= scenes.length) return null
    this.storage.programSetSceneIdx(program.id, idx)
    return { scene: scenes[idx], index: idx, total: scenes.length }
  }

  // ---------- 导演自编场景（scene_create/scene_update/scene_remove 工具的后端） ----------

  appendScene(
    programId: string,
    scene: { title: string; goal: string; keyPoints: string; estDurationMin?: number },
    position?: number
  ): { outline: ProgramOutline; index: number; total: number } {
    const outline = this.getOutline(programId)
    if (!scene.title.trim()) throw new Error('场景名不能为空')
    const scenes: ProgramScene[] = [...(outline?.scenes ?? [])]
    const insertAt =
      position === undefined
        ? scenes.length
        : Math.min(Math.max(Math.floor(position) - 1, 0), scenes.length)
    const maxId = scenes.reduce((max, s) => {
      const m = /^scene-(\d+)$/.exec(s.id)
      return m ? Math.max(max, Number(m[1])) : max
    }, 0)
    scenes.splice(insertAt, 0, {
      id: `scene-${maxId + 1}`,
      title: scene.title.trim(),
      goal: scene.goal.trim(),
      keyPoints: scene.keyPoints.trim(),
      estDurationMin: Math.max(1, Math.round(scene.estDurationMin ?? 5))
    })
    this.saveScenes(programId, scenes)
    return { outline: this.getOutline(programId)!, index: insertAt, total: scenes.length }
  }

  /** 改某一场（序号从 1 数起）；只传要改的字段 */
  updateScene(
    programId: string,
    index: number,
    patch: { title?: string; goal?: string; keyPoints?: string; estDurationMin?: number }
  ): { outline: ProgramOutline; index: number; total: number } {
    const outline = this.getOutline(programId)
    const base: ProgramScene[] = outline?.scenes ?? []
    const i = Math.floor(index) - 1
    if (!outline || i < 0 || i >= base.length) throw new Error(`没有第 ${index} 场（现在共 ${base.length} 场）`)
    const scenes = base.map((s, at) =>
      at === i
        ? {
            ...s,
            title: patch.title?.trim() || s.title,
            goal: patch.goal?.trim() ?? s.goal,
            keyPoints: patch.keyPoints?.trim() ?? s.keyPoints,
            estDurationMin:
              patch.estDurationMin !== undefined ? Math.max(1, Math.round(patch.estDurationMin)) : s.estDurationMin
          }
        : s
    )
    this.saveScenes(programId, scenes)
    return { outline: this.getOutline(programId)!, index: i, total: scenes.length }
  }

  /** 删某一场（序号从 1 数起）；当前进度在被删场之后则回退一格 */
  removeScene(programId: string, index: number): { outline: ProgramOutline; total: number } {
    const program = this.storage.programList().find((p) => p.id === programId)
    const outline = this.getOutline(programId)
    const base: ProgramScene[] = outline?.scenes ?? []
    const i = Math.floor(index) - 1
    if (!program || i < 0 || i >= base.length) throw new Error(`没有第 ${index} 场（现在共 ${base.length} 场）`)
    const scenes = base.filter((_, at) => at !== i)
    this.saveScenes(programId, scenes)
    if (program.currentSceneIdx > i) this.storage.programSetSceneIdx(programId, program.currentSceneIdx - 1)
    return { outline: this.getOutline(programId)!, total: scenes.length }
  }
}

function assertFresh(expectedUpdatedAt: number | undefined, current: number | undefined, what: string): void {
  if (expectedUpdatedAt === undefined) return
  if (current !== expectedUpdatedAt) {
    throw new Error(
      `保存冲突：${what}在你读取后刚被改过（当前版本号 ${current ?? 0}）。先重新读取，再带新的版本号重试，不要强行覆盖`
    )
  }
}

import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { join } from 'node:path'
import { IPC } from '../../shared/ipc-channels'
import type {
  DraftBriefParams,
  DraftUnitInput,
  MaterialInput,
  ProduceVoiceOverride,
  ProgramExportOptions,
  ProgramInput,
  ScriptScene,
  SessionExportOptions,
  StatsQuery,
  TriggerInput
} from '../../shared/types'
import type { StorageService } from '../services/StorageService'
import type { KnowledgeService } from '../services/KnowledgeService'
import type { EventBus } from '../services/EventBus'
import type { TriggerRuntime } from '../services/TriggerRuntime'
import type { ScriptService } from '../services/ScriptService'
import type { ProjectService } from '../services/ProjectService'
import { ProjectTransferService } from '../services/ProjectTransferService'
import type { DraftUnitService } from '../services/DraftUnitService'
import type { ProgramPlaybackService } from '../services/ProgramPlaybackService'
import type { BroadcastCoordinator } from '../services/BroadcastCoordinator'
import type { ExportService } from '../services/ExportService'
import type { SessionRecorder } from '../services/SessionRecorder'
import type { AgentService } from '../services/AgentService'
import type { ConnectorService } from '../services/ConnectorService'
import { resolveVoiceRef } from '../services/voiceRef'
import { friendlyError } from '../services/errorTranslate'
import { guard } from './guard'

export interface ContentIpcDeps {
  storage: StorageService
  knowledge: KnowledgeService
  bus: EventBus
  triggers: TriggerRuntime
  script: ScriptService
  projects: ProjectService
  draftUnits: DraftUnitService
  programPlayback: ProgramPlaybackService
  coordinator: BroadcastCoordinator
  exporter: ExportService
  recorder: SessionRecorder
  agent: AgentService
  connector: ConnectorService
  getMainWindow: () => BrowserWindow | null
}

/** 知识库、触发器、统计、项目（含 ZIP 导入导出）、节目、导出成品、场记与底稿 IPC */
export function registerContentIpc(deps: ContentIpcDeps): void {
  const {
    storage,
    knowledge,
    bus,
    triggers,
    script,
    projects,
    draftUnits,
    programPlayback,
    coordinator,
    exporter,
    recorder,
    agent,
    connector
  } = deps

  // ---------- 知识库 ----------
  ipcMain.handle(IPC.knowledgeProductList, () => knowledge.listMaterials())
  ipcMain.handle(IPC.knowledgeProductSave, (_e, input: MaterialInput, id?: string) =>
    guard(() => {
      const before = id ? knowledge.listMaterials().find((p) => p.id === id) : undefined
      const saved = knowledge.saveMaterial(input, id)
      if (before && before.price !== saved.price) {
        bus.emit(
          'product.price_changed',
          { name: saved.name, oldPrice: before.price, newPrice: saved.price },
          'human'
        )
      }
      return saved
    })
  )
  ipcMain.handle(IPC.knowledgeProductDelete, (_e, id: string) => guard(() => knowledge.deleteMaterial(id)))
  ipcMain.handle(IPC.knowledgeProductSync, async () => {
    try {
      if (connector.status().state !== 'connected') {
        return { ok: false, error: '连接器未连接（先确认连接器在运行、设置里的端口和 Token 对）' }
      }
      const result = await knowledge.syncFromConnector(connector)
      return { ok: true, ...result }
    } catch (error) {
      return { ok: false, error: friendlyError(error) }
    }
  })
  ipcMain.handle(IPC.materialFileList, () => knowledge.listFiles())
  ipcMain.handle(IPC.knowledgeFileUpload, async (_e, filePath: string, description?: string, materialId?: string) => {
    try {
      return { ok: true, file: await knowledge.uploadFile(String(filePath), description, materialId) }
    } catch (error) {
      return { ok: false, error: friendlyError(error) }
    }
  })
  ipcMain.handle(IPC.materialAttachUrl, (_e, materialId: string, url: string, title?: string) => {
    try {
      return { ok: true, file: knowledge.attachUrl(String(materialId), String(url), title) }
    } catch (error) {
      return { ok: false, error: friendlyError(error) }
    }
  })
  ipcMain.handle(IPC.materialFileDelete, (_e, id: string) => guard(() => knowledge.deleteFile(id)))

  // ---------- 触发器 ----------
  ipcMain.handle(IPC.triggerList, () => triggers.list())
  ipcMain.handle(IPC.triggerSave, (_e, input: TriggerInput) => {
    triggers.save(input)
    return triggers.list()
  })
  ipcMain.handle(IPC.triggerDelete, (_e, id: string) => {
    triggers.remove(id)
    return triggers.list()
  })
  ipcMain.handle(IPC.triggerToggle, (_e, id: string, enabled: boolean) => {
    triggers.toggle(id, Boolean(enabled))
    return triggers.list()
  })

  // ---------- 用量与统计 ----------
  ipcMain.handle(IPC.statsUsageDashboard, (_e, programId?: string) =>
    storage.usageDashboard(String(programId ?? '') || undefined)
  )
  ipcMain.handle(IPC.statsUsageRecords, (_e, limit?: number, programId?: string) =>
    storage.usageRecent(Math.max(1, Math.min(Number(limit) || 100, 500)), String(programId ?? '') || undefined)
  )
  ipcMain.handle(IPC.statsTtsRecords, (_e, limit?: number, programId?: string) =>
    storage.ttsRecent(Math.max(1, Math.min(Number(limit) || 100, 500)), String(programId ?? '') || undefined)
  )
  ipcMain.handle(IPC.statsGlobal, (_e, query?: StatsQuery) =>
    storage.statsGlobal({
      from: Number(query?.from) || 0,
      to: Number(query?.to) || 0,
      programId: String(query?.programId ?? '') || undefined
    })
  )
  ipcMain.handle(IPC.statsSession, (_e, sessionId: string) => storage.statsSession(String(sessionId ?? '')))

  // ---------- 项目（一个项目 = 一个目录 = 一个 project.db，保留完整导入导出） ----------
  const projectTransfer = new ProjectTransferService(projects, storage)
  ipcMain.handle(IPC.projectList, () => projects.list())
  ipcMain.handle(IPC.projectCreate, (_e, input: { name: string; dir?: string }) =>
    guard(() => projects.create({ name: String(input?.name ?? ''), dir: input?.dir ? String(input.dir) : undefined }))
  )
  ipcMain.handle(IPC.projectOpen, (_e, id: string) => {
    if (coordinator.isLive || agent.status().live) return { ok: false, error: '直播中不能切换项目：先结束本场' }
    return guard(() => projects.open(String(id ?? '')))
  })
  ipcMain.handle(IPC.projectOpenAt, (_e, dir: string) => {
    if (coordinator.isLive || agent.status().live) return { ok: false, error: '直播中不能切换项目：先结束本场' }
    return guard(() => projects.openAt(String(dir ?? '')))
  })
  ipcMain.handle(IPC.projectClose, async () => {
    if (coordinator.isLive || agent.status().live) await coordinator.stop('manual')
    projects.close()
  })
  ipcMain.handle(IPC.projectRemove, (_e, id: string, deleteFiles?: boolean) => {
    if ((coordinator.isLive || agent.status().live) && projects.currentProject()?.id === String(id ?? '')) {
      return { ok: false, error: '直播中不能移除当前项目：先结束本场' }
    }
    projects.remove(String(id ?? ''), { deleteFiles: deleteFiles === true })
    return { ok: true }
  })
  ipcMain.handle(IPC.projectPickDir, async () => {
    const win = BrowserWindow.getAllWindows()[0]
    const picked = win
      ? await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] })
      : await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] })
    return { ok: !picked.canceled && picked.filePaths.length > 0, path: picked.filePaths[0] ?? '' }
  })
  ipcMain.handle(IPC.projectExport, async (_e, projectId?: string) => {
    const record = storage.projectRows().find((row) => row.id === (projectId ?? projects.currentProject()?.id))
    if (!record) return { ok: false, error: '没有可导出的项目' }
    const win = BrowserWindow.getAllWindows()[0]
    const picked = await dialog.showSaveDialog(win, {
      title: '导出项目',
      defaultPath: join(app.getPath('documents'), `${record.name.replace(/[\\/:*?"<>|]/g, '_')}.zip`),
      filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }]
    })
    if (picked.canceled || !picked.filePath) return { ok: false, canceled: true }
    try {
      const result = projectTransfer.exportProject(picked.filePath, record.id)
      return { ok: true, file: result.file }
    } catch (error) {
      return { ok: false, error: friendlyError(error) }
    }
  })
  ipcMain.handle(IPC.projectImport, async () => {
    if (coordinator.isLive || agent.status().live) return { ok: false, error: '直播中不能导入项目：先结束本场' }
    const win = BrowserWindow.getAllWindows()[0]
    const picked = await dialog.showOpenDialog(win, {
      title: '导入项目',
      properties: ['openFile'],
      filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }]
    })
    if (picked.canceled || !picked.filePaths[0]) return { ok: false, canceled: true }
    try {
      const record = projectTransfer.importProject(picked.filePaths[0])
      return { ok: true, item: record }
    } catch (error) {
      return { ok: false, error: friendlyError(error) }
    }
  })

  // ---------- 节目 ----------
  ipcMain.handle(IPC.programList, () => script.listPrograms())
  ipcMain.handle(IPC.programSave, (_e, input: ProgramInput, id?: string) =>
    guard(() => script.saveProgram(input, id))
  )
  ipcMain.handle(IPC.programSetActive, (_e, id: string) => {
    script.setActiveProgram(String(id ?? ''))
    if (id) void agent.warmupSession().catch(() => undefined)
    return storage.getConfig().live.activeProgramId
  })
  ipcMain.handle(IPC.programPreflight, (_e, id: string) => programPlayback.preflight(String(id ?? '')))
  ipcMain.handle(
    IPC.programLaunch,
    async (_e, id: string, opts?: { allowPartial?: boolean; startDraftUnitId?: string }) =>
      coordinator.launch(String(id ?? ''), {
        allowPartial: opts?.allowPartial === true,
        startDraftUnitId: opts?.startDraftUnitId ? String(opts.startDraftUnitId) : undefined,
        source: 'human'
      })
  )
  ipcMain.handle(IPC.programProduceAudio, (_e, programId: string, voiceOverride?: ProduceVoiceOverride) =>
    draftUnits.produceProgramAudio(String(programId ?? ''), voiceOverride)
  )
  ipcMain.handle(IPC.programProducePlan, (_e, programId: string) =>
    draftUnits.describeProducePlan(String(programId ?? ''))
  )
  ipcMain.handle(IPC.programPlans, () => script.listPrograms().map((program) => script.planOf(program)))
  ipcMain.handle(IPC.programScenesGet, (_e, programId: string) => script.scenesOf(String(programId ?? '')))
  ipcMain.handle(IPC.programScenesSave, (_e, programId: string, scenes: ScriptScene[]) =>
    guard(() => script.saveScenes(String(programId ?? ''), scenes))
  )
  ipcMain.handle(IPC.programAudioProgress, (_e, programId: string) =>
    programPlayback.audioProgress(String(programId ?? ''))
  )

  // ---------- 节目音频导出 ----------
  ipcMain.handle(IPC.programExport, async (_e, options: ProgramExportOptions) => {
    let outputDir = String(options?.outputDir ?? '').trim()
    if (!outputDir) {
      const win = BrowserWindow.getFocusedWindow() ?? deps.getMainWindow()
      if (!win) return { ok: false as const, error: '没有可用窗口' }
      const picked = await dialog.showOpenDialog(win, {
        title: '选择导出目录',
        properties: ['openDirectory', 'createDirectory']
      })
      if (picked.canceled || !picked.filePaths[0]) {
        return { ok: false as const, cancelled: true, error: '已取消选择输出目录' }
      }
      outputDir = picked.filePaths[0]
    }
    return exporter.export({
      programId: String(options?.programId ?? ''),
      mode: options?.mode === 'merged' ? 'merged' : 'separate',
      format: options?.format === 'wav' ? 'wav' : 'mp3',
      outputDir,
      fileNameTemplate: typeof options?.fileNameTemplate === 'string' ? options.fileNameTemplate : undefined,
      loudness: options?.loudness === true,
      onlyReady: options?.onlyReady === true
    })
  })
  ipcMain.handle(IPC.programExportCancel, () => ({ ok: exporter.cancel() }))
  ipcMain.handle(IPC.programExportPickDir, async () => {
    const win = BrowserWindow.getFocusedWindow() ?? deps.getMainWindow()
    if (!win) return null
    const picked = await dialog.showOpenDialog(win, {
      title: '选择导出目录',
      properties: ['openDirectory', 'createDirectory']
    })
    return picked.canceled ? null : (picked.filePaths[0] ?? null)
  })
  ipcMain.handle(IPC.programExportOpenDir, (_e, dir: string) => shell.openPath(String(dir ?? '')))

  // ---------- 场记 ----------
  ipcMain.handle(IPC.sessionList, (_e, programId?: string) =>
    storage.sessionList(typeof programId === 'string' && programId ? programId : undefined)
  )
  ipcMain.handle(IPC.sessionDetail, (_e, id: string) => {
    const session = storage.sessionGet(String(id ?? ''))
    if (!session) return null
    const viewers = storage.sessionViewerAgg(session.id).map((agg) => ({
      ...agg,
      profile: storage.viewerGet(agg.name) ?? undefined
    }))
    return { session, items: storage.sessionSpeechItems(session.id), events: storage.sessionEvents(session.id), viewers }
  })
  ipcMain.handle(IPC.sessionDelete, (_e, id: string) => {
    const sid = String(id ?? '')
    if (recorder.current() === sid) return { ok: false, error: '这场还在播，先收播再删' }
    storage.sessionDelete(sid)
    return { ok: true }
  })
  ipcMain.handle(IPC.sessionExport, async (_e, options: SessionExportOptions) => {
    let outputDir = String(options?.outputDir ?? '').trim()
    if (!outputDir) {
      const win = BrowserWindow.getFocusedWindow() ?? deps.getMainWindow()
      if (!win) return { ok: false as const, error: '没有可用窗口' }
      const picked = await dialog.showOpenDialog(win, {
        title: '选择导出目录',
        properties: ['openDirectory', 'createDirectory']
      })
      if (picked.canceled || !picked.filePaths[0]) {
        return { ok: false as const, cancelled: true, error: '已取消选择输出目录' }
      }
      outputDir = picked.filePaths[0]
    }
    return exporter.exportSession({
      sessionId: String(options?.sessionId ?? ''),
      mode: options?.mode === 'separate' ? 'separate' : 'merged',
      format: options?.format === 'wav' ? 'wav' : 'mp3',
      outputDir,
      loudness: options?.loudness === true
    })
  })

  // ---------- 话术库（节目底稿） ----------
  ipcMain.handle(IPC.draftUnitList, (_e, programId: string) => draftUnits.list(String(programId)))
  ipcMain.handle(IPC.draftUnitSave, (_e, input: DraftUnitInput, id?: string) =>
    guard(() => draftUnits.save(input, id))
  )
  ipcMain.handle(IPC.draftUnitDelete, (_e, id: string) => guard(() => draftUnits.remove(id)))
  ipcMain.handle(IPC.draftUnitClear, (_e, programId: string, sceneId?: string) =>
    guard(() => draftUnits.clear(String(programId), sceneId))
  )
  ipcMain.handle(IPC.draftUnitClearAudio, (_e, programId: string) =>
    guard(() => draftUnits.clearAudio(String(programId)))
  )
  ipcMain.handle(
    IPC.draftUnitSynthesize,
    async (
      _e,
      id: string,
      voiceId?: string,
      params?: {
        delivery?: string
        rate?: number
        pitch?: number
        emotion?: string
        ttsParams?: Record<string, string | number>
        speaker?: string
      }
    ) => {
      try {
        return await draftUnits.synthesizeOne(String(id), resolveVoiceRef(storage, voiceId), params)
      } catch (error) {
        return { ok: false, error: friendlyError(error) }
      }
    }
  )
  ipcMain.handle(
    IPC.draftUnitPolish,
    async (_e, id: string, mode: 'oral' | 'casual' | 'concise' | 'pause') => {
      try {
        return await agent.polishDraftUnit(String(id), mode)
      } catch (error) {
        return { ok: false, error: friendlyError(error) }
      }
    }
  )
  ipcMain.handle(
    IPC.draftUnitRewrite,
    async (_e, id: string, instruction: string) => {
      try {
        return await agent.rewriteDraftUnit(String(id), String(instruction ?? ''))
      } catch (error) {
        return { ok: false, error: friendlyError(error) }
      }
    }
  )
  ipcMain.handle(IPC.agentDraftStart, async (_e, programId: string, params?: DraftBriefParams) => {
    try {
      await agent.startDrafting(String(programId), params)
      return { ok: true }
    } catch (error) {
      return { ok: false, error: friendlyError(error) }
    }
  })
}

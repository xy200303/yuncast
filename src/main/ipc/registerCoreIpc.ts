import { app, BrowserWindow, ipcMain } from 'electron'
import { randomUUID } from 'node:crypto'
import { IPC } from '../../shared/ipc-channels'
import { BRAND_DISPLAY } from '../../shared/brand'
import type {
  AppConfig,
  AppInfo,
  DirectorConfig,
  McpConfig,
  McpRuntime,
  ModelConnectionInput,
  PartialDeep,
  TtsConnectionInput,
  TtsProvider,
  TtsTestInput
} from '../../shared/types'
import type { StorageService } from '../db/StorageService'
import type { TtsService } from '../tts/TtsService'
import type { PromptTemplateService } from '../agent/PromptTemplateService'
import type { AudioPipeline } from '../audio/AudioPipeline'
import type { UpdateService } from '../system/UpdateService'
import type { RecordingService } from '../system/RecordingService'
import type { McpService } from '../agent/McpService'
import { fetchConnectionModels, listProviderModels, testModelConnection } from '../providers/llmModel'
import { friendlyError } from '../system/errorTranslate'
import {
  getLlmProvider,
  getTtsProvider,
  listLlmProviders,
  listTtsProviders,
  secretFieldKeys,
  ttsSecretFieldKeys
} from '../providers/registry'

export interface CoreIpcDeps {
  storage: StorageService
  tts: TtsService
  prompts: PromptTemplateService
  pipeline: AudioPipeline
  updater: UpdateService
  screenRecorder: RecordingService
  mcp: McpService
  onMcpApplied: (sig: string) => void
}

/** 系统、配置、模型/TTS 接入、提示词手册、更新与 MCP IPC */
export function registerCoreIpc(deps: CoreIpcDeps): void {
  const { storage, tts, prompts, pipeline, updater, screenRecorder, mcp } = deps

  ipcMain.handle(IPC.appInfo, (): AppInfo => ({
    name: BRAND_DISPLAY,
    version: app.getVersion(),
    platform: process.platform
  }))

  ipcMain.handle(IPC.appEdit, (_e, action: string) => {
    const contents = BrowserWindow.getFocusedWindow()?.webContents
    if (!contents) return
    const map: Record<string, () => void> = {
      undo: () => contents.undo(),
      redo: () => contents.redo(),
      cut: () => contents.cut(),
      copy: () => contents.copy(),
      paste: () => contents.paste(),
      selectAll: () => contents.selectAll()
    }
    map[String(action)]?.()
  })

  ipcMain.handle(IPC.appView, (_e, action: string) => {
    const win = BrowserWindow.getFocusedWindow()
    if (!win) return
    const contents = win.webContents
    switch (String(action)) {
      case 'reload':
        contents.reload()
        break
      case 'zoom-in':
        contents.setZoomLevel(Math.min(contents.getZoomLevel() + 0.5, 5))
        break
      case 'zoom-out':
        contents.setZoomLevel(Math.max(contents.getZoomLevel() - 0.5, -5))
        break
      case 'zoom-reset':
        contents.setZoomLevel(0)
        break
      case 'fullscreen':
        win.setFullScreen(!win.isFullScreen())
        break
      case 'devtools':
        contents.toggleDevTools()
        break
    }
  })

  ipcMain.handle(IPC.configGet, () => storage.getConfig())
  ipcMain.handle(IPC.configSet, (_event, patch: PartialDeep<AppConfig>) => storage.setConfig(patch))

  // ---------- 导演大脑 ----------
  ipcMain.handle(IPC.directorGet, () => storage.getConfig().director)
  ipcMain.handle(IPC.directorSave, (_event, input: DirectorConfig) => {
    const name = String(input?.name ?? '').trim() || '小云'
    const modelConnectionId = String(input?.modelConnectionId ?? '').trim() || null
    const model = String(input?.model ?? '').trim()
    if (modelConnectionId) {
      const connection = storage.connectionGet(modelConnectionId)
      if (!connection) return { ok: false, error: '这条接入不存在（可能刚被删掉）' }
      if (!model) return { ok: false, error: '选了接入还要选一个模型' }
      if (!connection.models.includes(model)) {
        return { ok: false, error: `模型 ${model} 不在接入「${connection.name}」的模型列表里` }
      }
    }
    const liveModelConnectionId = String(input?.liveModelConnectionId ?? '').trim() || null
    const liveModel = String(input?.liveModel ?? '').trim()
    if (liveModelConnectionId) {
      const liveConn = storage.connectionGet(liveModelConnectionId)
      if (!liveConn) return { ok: false, error: '直播互动接入不存在（可能刚被删掉）' }
      if (!liveModel) return { ok: false, error: '选了直播互动接入还要选一个模型' }
      if (!liveConn.models.includes(liveModel)) {
        return { ok: false, error: `模型 ${liveModel} 不在接入「${liveConn.name}」的模型列表里` }
      }
    }
    const director: DirectorConfig = {
      name,
      modelConnectionId,
      model: modelConnectionId ? model : '',
      liveModelConnectionId,
      liveModel: liveModelConnectionId ? liveModel : ''
    }
    storage.setConfig({ director })
    return { ok: true, director }
  })

  // ---------- TTS 测试与接入 ----------
  ipcMain.handle(IPC.ttsTest, async (_e, input: TtsTestInput) => {
    const result = await tts.test({
      connectionId: String(input?.connectionId ?? ''),
      model: String(input?.model ?? ''),
      voice: input?.voice ? String(input.voice) : undefined,
      text: input?.text ? String(input.text).slice(0, 200) : undefined
    })
    if (!result.ok || !result.audioPath) return result
    const request = pipeline.playFile(`tts-test-${Date.now()}`, result.audioPath, { slot: 'aux' })
    const started = await request.started
    if (!started.ok) {
      return { ...result, error: started.error ?? '音频没能放出来（没有可用输出设备或播放被系统拒绝）' }
    }
    await request.done
    return { ...result, playing: true }
  })

  ipcMain.handle(IPC.ttsTestInput, async (_e, input: TtsConnectionInput & { model?: string; text?: string }) => {
    try {
      const providerId = String(input?.providerId ?? '') as TtsProvider
      const def = getTtsProvider(providerId)
      if (!def) return { ok: false, error: '服务商不认识：重新选一家' }
      const existing = input?.id ? storage.ttsConnectionGet(String(input.id)) : null
      const params: Record<string, string | number | boolean> = { ...(input?.params ?? {}) }
      for (const key of ttsSecretFieldKeys(providerId)) {
        if (String(params[key] ?? '') === '') params[key] = existing?.params[key] ?? ''
      }
      const models = (input?.models ?? [])
        .map((model) => ({
          id: String(model?.id ?? '').trim(),
          params: model?.params && typeof model.params === 'object' ? model.params : {}
        }))
        .filter((model) => model.id)
      if (models.length === 0) return { ok: false, error: '先在模型列表里勾一个模型再测' }
      const model = String(input?.model ?? '') || models[0].id
      const result = await tts.testConnection(
        {
          id: existing?.id ?? 'test-unsaved',
          providerId,
          name: String(input?.name ?? '') || def.label,
          params,
          models,
          realtime: false,
          createdAt: existing?.createdAt ?? 0,
          updatedAt: existing?.updatedAt ?? 0
        },
        model,
        input?.text ? String(input.text).slice(0, 200) : undefined
      )
      if (!result.ok || !result.audioPath) return result
      const request = pipeline.playFile(`tts-test-${Date.now()}`, result.audioPath, { slot: 'aux' })
      const started = await request.started
      if (!started.ok) {
        return { ...result, error: started.error ?? '音频没能放出来（没有可用输出设备或播放被系统拒绝）' }
      }
      await request.done
      return { ...result, playing: true }
    } catch (error) {
      return { ok: false, error: friendlyError(error) }
    }
  })

  ipcMain.handle(IPC.ttsListRemoteVoices, (_e, connectionId: string, query?: string) =>
    tts.fetchRemoteVoices(String(connectionId ?? ''), query ? String(query) : undefined)
  )
  ipcMain.handle(IPC.ttsConnectionList, () => storage.ttsConnectionListSafe())
  ipcMain.handle(IPC.ttsConnectionSave, (_e, input: TtsConnectionInput) => {
    try {
      const providerId = String(input?.providerId ?? '')
      if (!getTtsProvider(providerId)) return { ok: false, error: '服务商不认识：重新选一家' }
      const models = (input?.models ?? [])
        .map((model) => ({
          id: String(model?.id ?? '').trim(),
          params: model?.params && typeof model.params === 'object' ? model.params : {}
        }))
        .filter((model) => model.id)
      if (models.length === 0) return { ok: false, error: '至少启用一个模型：合成要靠它出声' }
      storage.ttsConnectionSave({
        id: input?.id ? String(input.id) : undefined,
        providerId: providerId as TtsConnectionInput['providerId'],
        name: String(input?.name ?? ''),
        params: input?.params ?? {},
        models,
        realtime: typeof input?.realtime === 'boolean' ? input.realtime : undefined
      })
      return { ok: true, connections: storage.ttsConnectionListSafe() }
    } catch (error) {
      return { ok: false, error: friendlyError(error) }
    }
  })
  ipcMain.handle(IPC.ttsConnectionRemove, (_e, id: string) => {
    storage.ttsConnectionDelete(String(id ?? ''))
    return { ok: true, connections: storage.ttsConnectionListSafe() }
  })

  // ---------- 语言模型接入 ----------
  ipcMain.handle(IPC.modelList, () => storage.connectionListSafe())
  ipcMain.handle(IPC.modelSave, (_e, input: ModelConnectionInput) => {
    try {
      const providerId = String(input?.providerId ?? '')
      if (!getLlmProvider(providerId)) return { ok: false, error: '服务商不认识：重新选一家' }
      const models = (input?.models ?? []).map((model) => String(model ?? '').trim()).filter(Boolean)
      if (models.length === 0) return { ok: false, error: '至少加一个模型：导演要靠它说话' }
      storage.connectionSave({
        id: input?.id,
        name: String(input?.name ?? ''),
        providerId,
        params: input?.params ?? {},
        models,
        modelContextWindows: input?.modelContextWindows ?? {},
        modelThinkingLevels: input?.modelThinkingLevels ?? {},
        modelParams: input?.modelParams ?? {}
      })
      return { ok: true, connections: storage.connectionListSafe() }
    } catch (error) {
      return { ok: false, error: friendlyError(error) }
    }
  })
  ipcMain.handle(IPC.modelRemove, (_e, id: string) => {
    storage.connectionDelete(String(id ?? ''))
    return { ok: true, connections: storage.connectionListSafe() }
  })
  ipcMain.handle(IPC.modelTest, async (_e, id: string, model?: string) => {
    const connection = storage.connectionGet(String(id ?? ''))
    if (!connection) return { ok: false, error: '这条接入不存在（可能刚被删掉）' }
    return testModelConnection(connection, model)
  })
  ipcMain.handle(IPC.modelTestInput, async (_e, input: ModelConnectionInput & { model?: string }) => {
    const providerId = String(input?.providerId ?? '')
    if (!getLlmProvider(providerId)) return { ok: false, error: '服务商不认识：重新选一家' }
    const existing = input?.id ? storage.connectionGet(String(input.id)) : null
    const params: Record<string, string | number | boolean> = { ...(input?.params ?? {}) }
    for (const key of secretFieldKeys(providerId)) {
      if (String(params[key] ?? '') === '') params[key] = existing?.params[key] ?? ''
    }
    const models = (input?.models ?? []).map((model) => String(model ?? '').trim()).filter(Boolean)
    if (models.length === 0) return { ok: false, error: '先在模型列表里加一个模型再测' }
    return testModelConnection(
      {
        id: existing?.id ?? 'test-unsaved',
        name: String(input?.name ?? ''),
        providerId,
        params,
        models,
        modelContextWindows: input?.modelContextWindows ?? {},
        modelThinkingLevels: input?.modelThinkingLevels ?? {},
        modelParams: input?.modelParams ?? {},
        createdAt: existing?.createdAt ?? 0,
        updatedAt: existing?.updatedAt ?? 0
      },
      input?.model ? String(input.model) : undefined
    )
  })
  ipcMain.handle(IPC.modelFetchModels, async (_e, input: Partial<ModelConnectionInput>) => {
    const providerId = String(input?.providerId ?? '')
    if (!getLlmProvider(providerId)) return { ok: false, error: '服务商不认识：重新选一家' }
    const existing = input?.id ? storage.connectionGet(String(input.id)) : null
    const params: Record<string, string | number | boolean> = { ...(input?.params ?? {}) }
    for (const key of secretFieldKeys(providerId)) {
      if (String(params[key] ?? '') === '') params[key] = existing?.params[key] ?? ''
    }
    return fetchConnectionModels({
      id: existing?.id ?? 'fetch-unsaved',
      name: String(input?.name ?? ''),
      providerId,
      params,
      models: [],
      modelContextWindows: {},
      modelThinkingLevels: {},
      modelParams: {},
      createdAt: existing?.createdAt ?? 0,
      updatedAt: existing?.updatedAt ?? 0
    })
  })
  ipcMain.handle(IPC.providersLlmList, () => listLlmProviders())
  ipcMain.handle(IPC.providersTtsList, () => listTtsProviders())
  ipcMain.handle(IPC.providersModels, (_e, providerId: string) => listProviderModels(String(providerId ?? '')))

  // ---------- 导演手册 ----------
  ipcMain.handle(IPC.promptTemplatesList, () => prompts.list())
  ipcMain.handle(IPC.promptTemplatesSave, (_e, key: string, content: string) => {
    try {
      prompts.save(String(key ?? ''), String(content ?? ''))
      return { ok: true }
    } catch (error) {
      return { ok: false, error: friendlyError(error) }
    }
  })
  ipcMain.handle(IPC.promptTemplatesReset, (_e, key: string) => {
    try {
      prompts.reset(String(key ?? ''))
      return { ok: true }
    } catch (error) {
      return { ok: false, error: friendlyError(error) }
    }
  })

  // ---------- 更新 ----------
  ipcMain.handle(IPC.updateCheck, () => updater.check())
  ipcMain.handle(IPC.updateDownload, () => updater.download())
  ipcMain.handle(IPC.updateInstall, () => updater.install())

  // ---------- MCP 开放接口 ----------
  ipcMain.handle(IPC.mcpGet, () => storage.getConfig().mcp)
  ipcMain.handle(
    IPC.mcpSave,
    async (_e, input: { enabled?: boolean; port?: number; regenerateToken?: boolean }) => {
      const current = storage.getConfig().mcp
      const port = Number(input?.port ?? current.port)
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        return { ok: false as const, error: '端口需要在 1–65535' }
      }
      const next: McpConfig = {
        enabled: Boolean(input?.enabled),
        port,
        token: input?.regenerateToken === true ? randomUUID() : current.token
      }
      storage.setConfig({ mcp: next })
      try {
        deps.onMcpApplied(`${next.enabled}|${next.port}|${next.token}`)
        await mcp.apply(next)
        return { ok: true as const, config: next }
      } catch (error) {
        return { ok: false as const, error: friendlyError(error) }
      }
    }
  )
  ipcMain.handle(
    IPC.mcpState,
    (): McpRuntime => mcp.state() ?? { running: false, port: storage.getConfig().mcp.port, clients: 0 }
  )

  // ---------- 应用窗口录屏与截图 ----------
  ipcMain.handle(IPC.recordStart, (_e, name?: string, showCursor?: boolean) => screenRecorder.start(name, showCursor))
  ipcMain.handle(IPC.recordStop, () => screenRecorder.stop())
  ipcMain.handle(IPC.recordState, () => screenRecorder.state())
  ipcMain.handle(IPC.recordScreenshot, (_e, name?: string) => screenRecorder.captureScreenshot(name))
  ipcMain.handle(IPC.recordOpenDir, (_e, targetFile?: string) => screenRecorder.openDir(targetFile))
  ipcMain.handle(IPC.recordChunk, (_e, base64: string) => screenRecorder.appendChunk(String(base64 ?? '')))
  ipcMain.handle(IPC.recordReady, (_e, container?: string) => screenRecorder.notifyReady(container))
  ipcMain.handle(IPC.recordFail, (_e, error: string) => screenRecorder.notifyFailed(String(error ?? '未知错误')))
  ipcMain.handle(IPC.recordDone, () => screenRecorder.notifyDone())
}

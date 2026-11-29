import { BrowserWindow, app, dialog, ipcMain } from 'electron'
import { readFile } from 'node:fs/promises'
import { IPC } from '../../shared/ipc-channels'
import { ensureAmbiencePresetFile, type AmbiencePresetId } from '../audio/ambiencePresets'
import { describeDraftParams } from '../../shared/draftParams'
import type {
  DirectorScope,
  DraftBriefParams,
  PoolSayInput,
  SessionConfig,
  SessionConfigInput,
  VoiceCloneInput
} from '../../shared/types'
import { StorageService } from '../db/StorageService'
import type { SpeechPool } from '../live/SpeechPool'
import type { AgentService } from '../agent/AgentService'
import type { ProgramPlaybackService } from '../live/ProgramPlaybackService'
import type { BroadcastCoordinator } from '../live/BroadcastCoordinator'
import type { AudioPipeline } from '../audio/AudioPipeline'
import type { VoiceService } from '../tts/VoiceService'
import type { TempUploadService } from '../tts/TempUpload'
import type { AudioStyleService } from '../tts/AudioStyleService'
import type { StreamService } from '../live/stream/StreamService'
import type { ConnectorService } from '../live/ConnectorService'
import { resolveVoiceRef } from '../tts/voiceRef'
import { friendlyError } from '../system/errorTranslate'
import { installVirtualCable } from '../live/VirtualCable'
import { inspectCloneSample } from '../audio/sampleAudio'
import { broadcastToWindows, guard } from './guard'

export interface LiveIpcDeps {
  storage: StorageService
  pool: SpeechPool
  agent: AgentService
  programPlayback: ProgramPlaybackService
  coordinator: BroadcastCoordinator
  pipeline: AudioPipeline
  voiceSvc: VoiceService
  tempUpload: TempUploadService
  audioStyle: AudioStyleService
  stream: StreamService
  connector: ConnectorService
  getMainWindow: () => BrowserWindow | null
}

const IMAGE_EXT_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif'
}

/** 播控、话术池、导演对话、音频管线、音色克隆、推流与连接器 IPC */
export function registerLiveIpc(deps: LiveIpcDeps): void {
  const { storage, pool, agent, programPlayback, coordinator, pipeline, voiceSvc, tempUpload, audioStyle, stream, connector } = deps

  // ---------- 话术池与本场配置 ----------
  ipcMain.handle(IPC.poolSay, (_e, input: PoolSayInput) =>
    guard(() => pool.say({ ...input, voiceId: resolveVoiceRef(storage, input.voiceId) }))
  )
  ipcMain.handle(IPC.poolInsertNext, (_e, input: Omit<PoolSayInput, 'lane'>) =>
    guard(() => pool.insertNext({ ...input, voiceId: resolveVoiceRef(storage, input.voiceId) }))
  )
  ipcMain.handle(IPC.poolRevoke, (_e, id: string) => guard(() => pool.revoke(id)))
  ipcMain.handle(IPC.sessionConfigSave, (_e, input: SessionConfigInput) => {
    const result = programPlayback.configureSession({ ...input, voiceId: resolveVoiceRef(storage, input.voiceId) ?? '' })
    if (result.ok) {
      agent.refreshProgramGate()
      coordinator.onSessionConfigChanged(input.programId)
    }
    return result
  })
  ipcMain.handle(IPC.sessionConfigLatest, (_e, programId: string) => storage.sessionConfigLatest(programId))
  ipcMain.handle(IPC.sessionConfigEnsure, (_e, programId: string) => storage.sessionConfigEnsure(programId))
  ipcMain.handle(
    IPC.sessionConfigPatch,
    (_e, programId: string, patch: Pick<Partial<SessionConfig>, 'allowLiveEvents' | 'enabledTriggerIds'>) => {
      const config = storage.sessionConfigPatch(programId, patch)
      if (config) agent.refreshProgramGate()
      return config
    }
  )

  ipcMain.handle(IPC.poolRevise, (_e, id: string, text: string, voiceId?: string) =>
    guard(() => pool.revise(id, text, voiceId ? { voiceId: resolveVoiceRef(storage, voiceId) } : undefined))
  )
  ipcMain.handle(IPC.poolPromote, (_e, id: string) =>
    guard(() => {
      const upcoming = pool.snapshot().items.filter((item) => item.status !== 'playing')
      const idx = upcoming.findIndex((item) => item.id === id)
      if (idx < 0) return
      const rotated = [...upcoming.slice(idx), ...upcoming.slice(0, idx)].map((item) => item.id)
      pool.reorder(rotated)
    })
  )
  ipcMain.handle(IPC.poolPlayOnly, (_e, id: string) => guard(() => pool.playOnly(id)))
  ipcMain.handle(IPC.poolRecentPlayed, (_e, n: number) =>
    pool.getRecentPlayed(n, storage.getConfig().live.activeProgramId || undefined)
  )
  ipcMain.handle(IPC.poolSnapshot, () => pool.snapshot())

  // ---------- 导演 Agent 与播控 ----------
  ipcMain.handle(IPC.agentStop, async () => {
    await coordinator.stop('manual')
  })
  ipcMain.handle(IPC.agentAbort, () => agent.stopGeneration())
  ipcMain.handle(IPC.agentRestart, async () => {
    try {
      const mode = await agent.applyAssets()
      return { ok: true, mode }
    } catch (error) {
      return { ok: false, error: friendlyError(error) }
    }
  })
  ipcMain.handle(IPC.agentStatus, () => agent.status())
  ipcMain.handle(IPC.agentInbox, () => agent.inboxSnapshot())
  {
    let inboxTimer: NodeJS.Timeout | null = null
    let inboxLastSent = 0
    agent.onInboxChange = () => {
      const send = () => {
        inboxLastSent = Date.now()
        broadcastToWindows(IPC.agentInboxEvent, agent.inboxSnapshot())
      }
      const wait = 250 - (Date.now() - inboxLastSent)
      if (wait <= 0 && !inboxTimer) return send()
      if (!inboxTimer) {
        inboxTimer = setTimeout(() => {
          inboxTimer = null
          send()
        }, Math.max(wait, 0))
        inboxTimer.unref?.()
      }
    }
  }
  ipcMain.handle(IPC.playbackSetPaused, (_e, paused: boolean) => coordinator.setPaused(Boolean(paused), 'manual'))

  // ---------- 导演对话 ----------
  ipcMain.handle(
    IPC.directorSend,
    async (
      _e,
      text: string,
      localId?: string,
      attachments?: { name: string; path: string }[],
      params?: DraftBriefParams,
      scope?: DirectorScope
    ) => {
      const targetScope: DirectorScope =
        scope === 'live' ? 'live' : scope === 'writer' ? 'writer' : agent.status().live ? 'live' : 'writer'
      let content = String(text ?? '').slice(0, 500)
      if (!attachments?.length && content.trim().toLowerCase() === '/clear') {
        return agent.clearConversation(targetScope)
      }
      let images: { type: 'image'; data: string; mimeType: string }[] | undefined
      const files = Array.isArray(attachments) ? attachments : []
      const IMAGE_MAX_BYTES = 4 * 1024 * 1024
      const lines: string[] = []
      for (const file of files.slice(0, 8)) {
        const name = String(file?.name ?? '')
        const path = String(file?.path ?? '')
        if (!path) continue
        const ext = name.split('.').pop()?.toLowerCase() ?? ''
        const mime = IMAGE_EXT_MIME[ext]
        if (mime) {
          try {
            const buf = await readFile(path)
            if (buf.byteLength > IMAGE_MAX_BYTES) {
              lines.push(`[附件] ${name}：图片超过 4MB，发不进去（压缩后再发）`)
              continue
            }
            images = images ?? []
            if (images.length >= 4) {
              lines.push(`[附件] ${name}：一次最多 4 张图，这张没发`)
              continue
            }
            images.push({ type: 'image', data: buf.toString('base64'), mimeType: mime })
            continue
          } catch {
            lines.push(`[附件] ${name}：图片读不出来（文件还在吗？）`)
            continue
          }
        }
        lines.push(`[附件] ${name}：${path}`)
      }
      if (lines.length > 0) content = `${content}\n${lines.join('\n')}`.trim()
      const baseKey = storage.getConfig().live.activeProgramId || StorageService.DIRECTOR_SESSION_KEY
      const timelineKey = targetScope === 'live' ? `${baseKey}:live` : baseKey
      const activeDna =
        baseKey && baseKey !== StorageService.DIRECTOR_SESSION_KEY
          ? (storage.sessionConfigLatest(baseKey)?.styleDna ?? '').trim()
          : ''
      const sysNotes: string[] = []
      if (params) sysNotes.push(`本场写稿参数——${describeDraftParams(params)}。写稿/改稿一律以此为准；拿不准先问导演`)
      if (activeDna) sysNotes.push(`本场参考音频说话风格 DNA（写稿/改稿/互动务必贴合其口吻、口癖与断句节奏）：\n${activeDna}`)
      const toAgent = sysNotes.length > 0 ? `${content}\n\n（系统：${sysNotes.join('\n')}）` : content
      if (content) {
        const id = String(localId ?? '').trim() || `dm-${Date.now()}`
        try {
          storage.timelineAppend(
            timelineKey,
            id,
            '',
            Date.now(),
            JSON.stringify({ type: 'director', id, ts: Date.now(), text: content })
          )
        } catch {
          // 落库失败不影响发送
        }
      }
      try {
        await agent.chat(toAgent, images, targetScope)
        return { ok: true }
      } catch (error) {
        return { ok: false, error: friendlyError(error) }
      }
    }
  )

  ipcMain.handle(IPC.directorTimelineList, (_e, projectId?: string, scope?: DirectorScope) => {
    const base =
      String(projectId ?? '').trim() ||
      storage.getConfig().live.activeProgramId ||
      StorageService.DIRECTOR_SESSION_KEY
    const key = scope === 'live' ? `${base}:live` : base
    return storage.timelineList(key).map((row) => JSON.parse(row.payload) as unknown)
  })

  // ---------- 音频管线 ----------
  ipcMain.handle(IPC.audioSetMasterVolume, (_e, volume: number) => {
    pipeline.setMasterVolume(Number(volume))
    return { ok: true }
  })
  ipcMain.handle(IPC.audioSetMuted, (_e, muted: boolean) => {
    pipeline.setMuted(Boolean(muted))
    return { ok: true }
  })
  ipcMain.handle(IPC.audioStopAll, () => {
    pipeline.stopAll()
    return { ok: true }
  })
  ipcMain.handle(
    IPC.audioSetBgm,
    async (
      _e,
      input: {
        action: 'start' | 'stop' | 'volume'
        presetId?: AmbiencePresetId
        filePath?: string
        volume?: number
      }
    ) => {
      const action = input?.action
      if (action === 'stop') return pipeline.setBgm('stop')
      if (action === 'volume') return pipeline.setBgm('volume', undefined, Number(input?.volume ?? 0.25))
      let targetPath = String(input?.filePath ?? '').trim()
      if (!targetPath && input?.presetId) {
        const validPresets: readonly AmbiencePresetId[] = ['showroom', 'commerce_groove', 'warm_studio']
        if (!validPresets.includes(input.presetId)) {
          return { ok: false, error: '未知的氛围声床预设' }
        }
        targetPath = ensureAmbiencePresetFile(app.getPath('userData'), input.presetId)
      }
      if (!targetPath) return { ok: false, error: '请选择环境声床预设或本地音频文件' }
      return pipeline.setBgm('start', targetPath, typeof input?.volume === 'number' ? input.volume : 0.25)
    }
  )
  ipcMain.handle(IPC.audioPlayFile, async (_e, filePath: string, itemId?: string) => {
    const path = String(filePath ?? '')
    if (!path) return { ok: false, error: '没有音频文件路径' }
    const id = typeof itemId === 'string' && itemId.startsWith('preview-') ? itemId : `preview-${Date.now()}`
    const request = pipeline.playFile(id, path, { slot: 'aux' })
    const started = await request.started
    if (!started.ok) return { ok: false, error: started.error ?? '音频没能放出来' }
    return { ok: true }
  })
  ipcMain.handle(IPC.audioStopAux, () => {
    pipeline.stopSlot('aux')
    return { ok: true }
  })
  ipcMain.handle(IPC.audioPauseAux, (_e, paused: boolean) => {
    pipeline.pauseAux(Boolean(paused))
    return { ok: true }
  })

  // ---------- 音色库与音频复刻 ----------
  ipcMain.handle(IPC.voiceList, () => voiceSvc.list())
  ipcMain.handle(IPC.voiceClone, (_e, input: VoiceCloneInput) => voiceSvc.clone(input))
  ipcMain.handle(IPC.voiceRemove, (_e, id: string) => voiceSvc.remove(id))
  ipcMain.handle(IPC.voiceUpdate, (_e, id: string, patch: { name?: string; instruction?: string }) =>
    voiceSvc.update(String(id ?? ''), {
      name: typeof patch?.name === 'string' ? patch.name : undefined,
      instruction: typeof patch?.instruction === 'string' ? patch.instruction : undefined
    })
  )
  ipcMain.handle(IPC.voicePreview, (_e, id: string) => voiceSvc.preview(String(id ?? '')))
  ipcMain.handle(IPC.voiceUsage, (_e, id: string) => voiceSvc.usage(String(id ?? '')))
  ipcMain.handle(IPC.voiceUploadSample, async (_e, bytes: Uint8Array, ext: string) => {
    const path = await voiceSvc.saveSample(bytes, ext)
    return { ok: true, path }
  })
  ipcMain.handle(IPC.voiceInspectSample, (_e, filePath: string) => inspectCloneSample(String(filePath ?? '')))
  ipcMain.handle(IPC.voiceUploadTemp, (_e, filePath: string) => tempUpload.upload(String(filePath ?? '')))
  ipcMain.handle(
    IPC.voiceAnalyzeStyle,
    async (_e, input: { samplePath?: string; sampleUrl?: string; focus?: string }) =>
      audioStyle.extractStyleDna({
        samplePath: input?.samplePath,
        sampleUrl: input?.sampleUrl,
        focus: input?.focus
      })
  )

  // ---------- 系统对话框 / 推流 / 连接器 ----------
  ipcMain.handle(IPC.dialogPickFile, async (_e, filtersName: string, extensions: string[]) => {
    const win = BrowserWindow.getFocusedWindow() ?? deps.getMainWindow()
    if (!win) return null
    const result = await dialog.showOpenDialog(win, {
      properties: ['openFile'],
      filters: [{ name: String(filtersName ?? '文件'), extensions: Array.isArray(extensions) ? extensions.map(String) : ['*'] }]
    })
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })

  ipcMain.handle(IPC.streamStart, () => stream.start())
  ipcMain.handle(IPC.streamStop, () => stream.stop())
  ipcMain.handle(IPC.streamStats, () => stream.getStats())
  ipcMain.on(IPC.streamMicPcm, (_e, pcm: Uint8Array) => stream.pushMicPcm(pcm))
  ipcMain.handle(IPC.streamInstallVirtualCable, (_e, opts?: { zipPath?: string; pick?: boolean }) =>
    installVirtualCable(opts ?? {})
  )

  ipcMain.handle(IPC.connectorStatus, () => connector.status())
  ipcMain.handle(IPC.connectorRestart, () => {
    connector.restart()
    return connector.status()
  })
}

import { app, BrowserWindow, desktopCapturer, Menu, shell } from 'electron'
import dns from 'node:dns'
import { appendFileSync, existsSync, mkdirSync, readlinkSync, rmSync, symlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

dns.setDefaultResultOrder('ipv4first')
// 禁用窗口遮挡节流：确保窗口在后台被其它软件遮挡时，应用内录屏与弹窗过渡动画照常全帧率推进
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')
import { BRAND_DISPLAY } from '../shared/brand'
import { IPC } from '../shared/ipc-channels'
import type {
  AgentStatus,
  AudioEndPayload,
  AudioLevelPayload,
  AudioPcmPayload,
  ConnectorStatus,
  DataChangeScope,
  DirectorTimelineEvent,
  DirectorTimelineReset,
  DraftUnit,
  LiveComment,
  McpConfig,
  PoolSnapshot,
  StreamStats,
  VoiceRecord
} from '../shared/types'
import { broadcastToWindows } from './ipc/guard'
import { registerContentIpc } from './ipc/registerContentIpc'
import { registerCoreIpc } from './ipc/registerCoreIpc'
import { registerLiveIpc } from './ipc/registerLiveIpc'
import { AgentService } from './agent/AgentService'
import { AudioStyleService } from './tts/AudioStyleService'
import { BroadcastCoordinator } from './live/BroadcastCoordinator'
import { ConnectorService } from './live/ConnectorService'
import { DraftUnitService } from './project/DraftUnitService'
import { EventBus } from './live/EventHub'
import { EventHub } from './live/EventHub'
import { ExportService } from './project/ExportService'
import { KnowledgeService } from './project/KnowledgeService'
import { McpService } from './agent/McpService'
import { ProgramPlaybackService } from './live/ProgramPlaybackService'
import { ProjectFiles } from './project/ProjectFiles'
import { ProjectService } from './project/ProjectService'
import { ProgramService } from './project/ProgramService'
import { PromptTemplateService } from './agent/PromptTemplateService'
import { SessionRecorder } from './live/SessionRecorder'
import { SpeechPool } from './live/SpeechPool'
import { StorageService } from './db/StorageService'
import { TempUploadService } from './tts/TempUpload'
import { TriggerRuntime } from './live/TriggerRuntime'
import { MicroPhraseCache } from './tts/MicroPhraseCache'
import { TtsService } from './tts/TtsService'
import { TtsStreamService } from './tts/TtsStreamService'
import { RecordingService } from './system/RecordingService'
import { UpdateService } from './system/UpdateService'
import { VoiceService } from './tts/VoiceService'
import { AudioPipeline } from './audio/AudioPipeline'
import { PlaybackLoop } from './audio/PlaybackLoop'
import { StreamService } from './live/stream/StreamService'
import { getFfmpegPath } from './live/stream/ffmpeg/bin'
import { followAppTheme, paintAllWindows, titleBarOverlay, watchSystemChrome, windowBackground } from './window-chrome'
import { resolveDraftVoice } from './project/programUnits'

function crashNote(kind: string, detail: string): void {
  try {
    const dir = app.getPath('userData')
    mkdirSync(dir, { recursive: true })
    appendFileSync(join(dir, 'crash.log'), `${new Date().toISOString()} ${kind} ${detail.slice(0, 800)}\n`)
  } catch {
    // 记不进去就算了
  }
}

function linkCliToPath(): void {
  if (!app.isPackaged || process.platform === 'win32') return
  const target = join(process.resourcesPath, 'bin', 'yuncast')
  if (!existsSync(target)) return
  const dirs =
    process.platform === 'darwin'
      ? ['/usr/local/bin', join(homedir(), '.local', 'bin')]
      : [join(homedir(), '.local', 'bin')]
  for (const dir of dirs) {
    try {
      mkdirSync(dir, { recursive: true })
      const link = join(dir, 'yuncast')
      if (existsSync(link)) {
        try {
          if (readlinkSync(link) === target) return
        } catch {
          // ignore
        }
        return
      }
      symlinkSync(target, link)
      return
    } catch {
      // ignore
    }
  }
}

process.on('uncaughtException', (error) => crashNote('uncaughtException', error.stack ?? String(error)))
process.on('unhandledRejection', (reason) =>
  crashNote('unhandledRejection', reason instanceof Error ? (reason.stack ?? reason.message) : String(reason))
)
process.on('exit', (code) => crashNote('exit', `code=${code}`))
app.on('before-quit', () => crashNote('before-quit', ''))
app.on('child-process-gone', (_e, details) => crashNote('child-process-gone', JSON.stringify(details)))

for (const method of ['error', 'warn', 'log'] as const) {
  const original = console[method]
  console[method] = (...args: unknown[]) => {
    try {
      original.apply(console, args)
    } catch {
      // 管道断了就算了
    }
  }
}

const userDataOverride = process.env['YUN_CAST_USER_DATA']
const userDataDir = join(app.getPath('appData'), 'YunCast')
app.setPath('userData', userDataOverride ?? userDataDir)

let mainWindow: BrowserWindow | null = null
let pool: SpeechPool | null = null
let agent: AgentService | null = null
let triggers: TriggerRuntime | null = null
let timerInterval: ReturnType<typeof setInterval> | null = null
let connector: ConnectorService | null = null
let streamSvc: StreamService | null = null
let pipeline: AudioPipeline | null = null
let recorder: SessionRecorder | null = null
let screenRecorder: RecordingService | null = null
let playback: PlaybackLoop | null = null
let coordinator: BroadcastCoordinator | null = null
let mcp: McpService | null = null
let mcpApplied = ''

function recoverBlankWindow(win: BrowserWindow): void {
  let loaded = false
  let nudged = false
  let reloads = 0

  const reload = (why: string) => {
    if (win.isDestroyed() || reloads >= 2) return
    reloads += 1
    console.error(`[YunCast] 窗口没有画出来（${why}），重新加载`)
    setTimeout(() => {
      if (!win.isDestroyed()) win.webContents.reload()
    }, 200)
  }

  const show = () => {
    if (win.isDestroyed()) return
    if (!win.isVisible()) win.show()
    if (nudged || !loaded || process.platform !== 'win32') return
    nudged = true
    setTimeout(() => {
      if (win.isDestroyed()) return
      const [width, height] = win.getContentSize()
      win.setContentSize(width, height + 1)
      win.setContentSize(width, height)
    }, 50)
  }

  win.once('ready-to-show', show)
  win.webContents.on('did-finish-load', () => {
    loaded = true
    show()
    setTimeout(() => {
      if (win.isDestroyed()) return
      void win.webContents
        .executeJavaScript(
          'Boolean(document.getElementById("root") && document.getElementById("root").childElementCount > 0)',
          true
        )
        .then((painted) => {
          if (!painted) reload('画面是空的')
        })
        .catch(() => reload('画面检查失败'))
    }, 400)
  })
  win.webContents.on('preload-error', (_event, _path, error) => reload(error instanceof Error ? error.message : 'preload'))
  win.webContents.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
    if (!isMainFrame || code === -3) return
    reload(`${code} ${description}`)
  })
  win.webContents.on('render-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit') return
    reload(details.reason)
  })
}

function createWindow(storage: StorageService): void {
  const dark = followAppTheme(storage.getConfig().theme)
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    show: false,
    backgroundColor: windowBackground(dark),
    title: BRAND_DISPLAY,
    ...(app.isPackaged ? {} : { icon: join(app.getAppPath(), 'resources', 'icon.png') }),
    autoHideMenuBar: true,
    ...(process.platform === 'win32'
      ? { titleBarStyle: 'hidden' as const, titleBarOverlay: titleBarOverlay(dark) }
      : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  })
  mainWindow = win

  win.webContents.session.setDisplayMediaRequestHandler((_request, callback) => {
    if (!screenRecorder?.isArmed) {
      callback({})
      return
    }
    desktopCapturer
      .getSources({ types: ['window'] })
      .then((sources) => {
        const mediaId = win.isDestroyed() ? '' : win.getMediaSourceId()
        const title = win.isDestroyed() ? '' : win.getTitle()
        const self =
          (mediaId ? sources.find((s) => s.id === mediaId) : undefined) ??
          sources.find((s) => s.name === title) ??
          sources.find((s) => Boolean(title) && s.name.includes(title)) ??
          sources[0]
        if (!self) {
          callback({})
          return
        }
        callback({ video: self })
      })
      .catch(() => callback({}))
  })

  win.webContents.on('render-process-gone', (_e, details) => crashNote('render-process-gone', JSON.stringify(details)))
  win.on('unresponsive', () => crashNote('unresponsive', ''))
  recoverBlankWindow(win)
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url)
    return { action: 'deny' }
  })

  if (process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

function syncMcp(config: McpConfig): void {
  const signature = `${config.enabled}|${config.port}|${config.token}`
  if (signature === mcpApplied) return
  mcpApplied = signature
  void mcp?.apply(config).catch((error) => {
    console.warn('[YunCast] MCP 启动失败:', error instanceof Error ? error.message : error)
  })
}

const single = app.requestSingleInstanceLock()
if (!single) {
  app.quit()
} else {
  if (!app.isPackaged) app.commandLine.appendSwitch('remote-debugging-port', '9222')
  app.on('second-instance', () => {
    const win = mainWindow
    if (!win || win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  })

  app.whenReady().then(async () => {
    Menu.setApplicationMenu(null)
    watchSystemChrome()

    const storage = new StorageService()
    await storage.init()
    if (storage.getConfig().live.activeProgramId) storage.setConfig({ live: { activeProgramId: '' } })
    storage.setLaunch(process.execPath, app.isPackaged ? [] : [app.getAppPath()])
    linkCliToPath()

    const programs = new ProgramService(storage)
    const projects = new ProjectService(storage, programs)
    const files = new ProjectFiles(projects, storage)
    const tts = new TtsService(storage, files)

    const broadcastPool = (snapshot: PoolSnapshot): void => {
      broadcastToWindows(IPC.poolSnapshotEvent, snapshot)
      coordinator?.onPoolSnapshot(snapshot)
    }
    const broadcastDataChanged = (scope: DataChangeScope, detail?: string): void =>
      broadcastToWindows(IPC.dataChanged, { scope, detail })
    const broadcastDraftUnit = (u: DraftUnit): void => broadcastToWindows(IPC.draftUnitEvent, u)
    const broadcastDraftUnitDone = (programId: string): void =>
      broadcastToWindows(IPC.draftUnitEvent, {
        id: '',
        programId,
        sceneId: '',
        variantIdx: 0,
        seq: 0,
        text: '',
        bitType: '',
        delivery: '',
        voiceId: '',
        audioPath: null,
        status: 'ready',
        source: 'initial',
        sources: [],
        createdAt: Date.now()
      } satisfies DraftUnit)

    pool = new SpeechPool(storage, tts, broadcastPool)
    pool.onWarmCache = (path) => files.warm(path)
    const prompts = new PromptTemplateService(storage)
    const knowledge = new KnowledgeService(storage, files)
    const bus = new EventBus()
    recorder = new SessionRecorder(storage, bus)
    recorder.fixUnfinished()

    const draftUnits = new DraftUnitService(storage, tts, programs, files)
    draftUnits.onBatchDone = (programId) => broadcastDraftUnitDone(programId)

    agent = new AgentService(
      storage,
      pool,
      prompts,
      knowledge,
      programs,
      draftUnits,
      (status: AgentStatus) => broadcastToWindows(IPC.agentStatusEvent, status),
      (event: DirectorTimelineEvent | DirectorTimelineReset) => {
        broadcastToWindows(IPC.directorTimeline, event)
        mcp?.feedTimeline(event)
      }
    )

    triggers = new TriggerRuntime(storage, bus, pool, agent, () => {
      const id = storage.getConfig().live.activeProgramId
      return (id ? (storage.sessionConfigLatest(id)?.voiceId ?? '') : '').trim()
    })
    triggers.gateProvider = () => agent!.currentProgramGate()

    streamSvc = new StreamService(storage, (stats: StreamStats) => broadcastToWindows(IPC.streamStatsEvent, stats))
    agent.getTriggers = () => triggers
    agent.getStream = () => streamSvc

    pipeline = new AudioPipeline({
      feedStream: (pcmStereo48k) => streamSvc?.pushTtsPcm(pcmStereo48k),
      setStreamBgm: (action, filePath, volume) => streamSvc?.setBgm(action, filePath, volume) ?? Promise.resolve(),
      sendPcm: (payload: AudioPcmPayload) => {
        broadcastToWindows(IPC.audioPcm, payload)
        screenRecorder?.pushAudio(payload.pcm)
      },
      sendLevel: (payload: AudioLevelPayload) => broadcastToWindows(IPC.audioLevel, payload),
      sendEnd: (payload: AudioEndPayload) => broadcastToWindows(IPC.audioEnd, payload)
    })
    pipeline.setAcousticProfile(storage.getConfig().tts.acousticProfile)
    storage.onConfigChange((cfg) => pipeline?.setAcousticProfile(cfg.tts.acousticProfile))

    const microPhrases = new MicroPhraseCache(storage, tts)
    const ttsStream = new TtsStreamService(tts, () => storage.getConfig().live.activeProgramId)
    playback = new PlaybackLoop(pool, () => ttsStream, pipeline, microPhrases)
    agent.microPhrases = microPhrases

    connector = new ConnectorService(storage, bus, (status: ConnectorStatus) =>
      broadcastToWindows(IPC.connectorStatusEvent, status)
    )
    connector.start()
    storage.onConfigChange(() => connector?.restart())
    agent.getConnector = () => connector

    const programPlayback = new ProgramPlaybackService(
      storage,
      programs,
      draftUnits,
      pool,
      agent,
      connector,
      streamSvc,
      tts
    )
    programPlayback.recorder = recorder
    programPlayback.microPhrases = microPhrases

    coordinator = new BroadcastCoordinator({
      storage,
      pool,
      agent,
      bus,
      recorder,
      pipeline,
      playback,
      programPlayback,
      onPlaybackControlBroadcast: (action) => broadcastToWindows(IPC.playbackControlEvent, action)
    })

    pool.onSynthHalt = (item, error) => coordinator?.onSynthHalt(item.id, item.text, error)

    bus.subscribe((event) => {
      if (event.type !== 'comment.new') return
      const comment: LiveComment = {
        id: String(event.payload.id ?? event.id),
        author: String(event.payload.author ?? '匿名'),
        content: String(event.payload.content ?? ''),
        ts: typeof event.payload.ts === 'number' ? event.payload.ts : event.ts
      }
      if (!comment.content) return
      agent?.onComment(comment)
      broadcastToWindows(IPC.commentEvent, comment)
    })

    const tempUpload = new TempUploadService()
    const audioStyle = new AudioStyleService(storage, tempUpload)
    agent.getAudioStyle = () => audioStyle

    const voiceSvc = new VoiceService(
      storage,
      tts,
      (voices: VoiceRecord[]) => {
        broadcastToWindows(IPC.voiceChanged, voices)
        broadcastDataChanged('voices')
      },
      async (itemId, filePath) => {
        const request = pipeline!.playFile(itemId, filePath, { slot: 'aux' })
        const started = await request.started
        if (started.ok) await request.done
        return started
      },
      tempUpload
    )
    agent.getVoices = () => voiceSvc

    knowledge.onChanged = (scope) => broadcastDataChanged('knowledge', scope)
    storage.onDataChanged = (scope, detail) => {
      if (scope === 'triggers') agent?.refreshProgramGate()
      broadcastDataChanged(scope, detail)
    }
    recorder.onChanged = () => broadcastDataChanged('sessions')

    draftUnits.onDraftChanged = (programId) => {
      broadcastDataChanged('drafts', programId)
      if (!coordinator?.isLive) return
      if (storage.getConfig().live.activeProgramId !== programId) return
      const program = storage.programList().find((p) => p.id === programId)
      const session = storage.sessionConfigLatest(programId)
      if (!program || !session || session.contentSource === 'infinite') return
      const unitMap = new Map(
        draftUnits.list(programId).map((u) => [
          u.id,
          {
            text: u.text,
            textZh: u.textZh,
            voiceId: resolveDraftVoice(u, session),
            audioPath: u.audioPath,
            status: u.status
          }
        ])
      )
      pool?.syncWithDraftUnits(programId, unitMap)
      void programPlayback.kickSynthesis(program.id)
    }

    draftUnits.onEvent = (u) => {
      broadcastDraftUnit(u)
      if (!u.id || u.status !== 'ready') return
      if (!coordinator?.isLive || storage.getConfig().live.activeProgramId !== u.programId) return
      const program = storage.programList().find((p) => p.id === u.programId)
      const session = storage.sessionConfigLatest(u.programId)
      if (!program || !session || session.contentSource === 'infinite') return
      const loaded = programPlayback.loadActiveSceneDraftUnits()
      if (loaded > 0) console.log(`[YunCast] 新就绪底稿补装 ${loaded} 条`)
    }

    projects.onSwitched = (id) => {
      coordinator?.onProjectSwitched()
      if (!id) {
        void agent?.stop({ skipSummarize: true }).catch(() => undefined)
        return
      }
      pool?.resetStalePlaying()
      files.rebind()
      files.cleanTemp()
      void files.sweep().catch((error) => console.warn('[项目文件] 清扫失败:', error))
      void agent?.switchProject().catch((error) => console.warn('[项目] 切换导演会话失败:', error))
    }
    projects.onChanged = () => {
      broadcastToWindows(IPC.projectChanged)
      broadcastDataChanged('programs')
    }

    const exporter = new ExportService(storage, programs)
    exporter.onProgress = (progress) => broadcastToWindows(IPC.programExportEvent, progress)
    agent.getExporter = () => exporter

    screenRecorder = new RecordingService()
    screenRecorder.bindContents(() => (mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null))
    screenRecorder.onStateChange = (state) => broadcastToWindows(IPC.recordStateEvent, state)
    screenRecorder.onEvent = (type, payload) => bus.emit(type, payload, 'human')
    agent.getRecorder = () => screenRecorder

    const eventHub = new EventHub(bus, storage)
    eventHub.start()
    mcp = new McpService({
      storage,
      tts,
      pool,
      agent,
      knowledge,
      programs,
      stream: streamSvc,
      draftUnits,
      programPlayback,
      exporter,
      voices: voiceSvc,
      getAudioStyle: () => audioStyle,
      eventHub,
      getConnector: () => connector,
      getTriggers: () => triggers,
      getRecorder: () => screenRecorder,
      hooks: {
        launchProgram: (programId, allowPartial) => coordinator!.launch(programId, { allowPartial, source: 'human' }),
        setPaused: (paused) => coordinator!.setPaused(paused, 'manual'),
        skipCurrent: () => coordinator!.skipCurrent()
      },
      getSender: () => (mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null)
    })
    storage.onConfigChange((config) => syncMcp(config.mcp))
    syncMcp(storage.getConfig().mcp)

    agent.onSceneAdvanced = () => {
      const loaded = programPlayback.loadActiveSceneDraftUnits()
      if (loaded > 0) console.log(`[YunCast] 场景推进补装话术 ${loaded} 条`)
    }
    agent.onGoLive = async () => {
      const programId = storage.getConfig().live.activeProgramId
      if (!programId) return '没有选中节目，开不了播'
      const result = await coordinator!.launch(programId, { source: 'agent' })
      if (!result.ok) return `开播被预检拦下了：${result.error}`
      return `已开播：装载 ${result.loaded} 条底稿，播出通道已打开，评论开始进来了`
    }
    agent.onEmergencyStop = async () => {
      await coordinator!.stop('emergency')
    }
    agent.onPlaybackControl = (action) => coordinator!.handlePlaybackControl(action)

    timerInterval = setInterval(() => bus.emit('timer.interval', {}, 'timer'), 5 * 60_000)
    timerInterval.unref?.()

    try {
      console.log(`[YunCast] ffmpeg: ${getFfmpegPath()}`)
    } catch (error) {
      console.warn('[YunCast] ffmpeg 不可用:', error instanceof Error ? error.message : error)
    }
    rmSync(join(app.getPath('userData'), 'tmp'), { recursive: true, force: true })

    storage.onConfigChange((config) => paintAllWindows(config.theme))
    const updater = new UpdateService()
    updater.init()

    const getMainWindow = () => mainWindow
    registerCoreIpc({
      storage,
      tts,
      prompts,
      pipeline,
      updater,
      screenRecorder,
      mcp,
      onMcpApplied: (sig) => {
        mcpApplied = sig
      }
    })
    registerLiveIpc({
      storage,
      pool,
      agent,
      programPlayback,
      coordinator,
      pipeline,
      voiceSvc,
      tempUpload,
      audioStyle,
      stream: streamSvc,
      connector,
      getMainWindow
    })
    registerContentIpc({
      storage,
      knowledge,
      bus,
      triggers,
      programs,
      projects,
      draftUnits,
      programPlayback,
      coordinator,
      exporter,
      recorder,
      agent,
      connector,
      getMainWindow
    })

    createWindow(storage)
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow(storage)
    })
  })
}

app.on('window-all-closed', () => {
  crashNote('window-all-closed', '')
  coordinator?.dispose()
  recorder?.end('app_quit')
  if (timerInterval) clearInterval(timerInterval)
  connector?.stop()
  void mcp?.stop()
  playback?.dispose()
  pipeline?.dispose()
  void streamSvc?.stop()
  triggers?.dispose()
  pool?.dispose()
  void agent?.stop()
  if (process.platform !== 'darwin') app.quit()
})

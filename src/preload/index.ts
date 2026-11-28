import { contextBridge, ipcRenderer } from 'electron'
import { IPC } from '../shared/ipc-channels'
import type {
  AgentStatus,
  AppEditAction,
  AppViewAction,
  AppConfig,
  AppInfo,
  UpdateStatus,
  AudioCommandResult,
  AudioEndPayload,
  AudioLevelPayload,
  AudioPcmPayload,
  AudioProgressPayload,
  BroadcastSession,
  ConnectorStatus,
  ChatEntry,
  UsageDashboard,
  DirectorConfig,
  DirectorScope,
  DirectorTimelineEvent,
  DirectorTimelineReset,
  DraftBriefParams,
  MaterialFile,
  LiveComment,
  LaunchResult,
  McpConfig,
  McpRuntime,
  RecordingState,
  ModelConnectionInput,
  ModelConnectionSafe,
  ModelFetchResult,
  ModelTestResult,
  PartialDeep,
  PromptTemplateInfo,
  PlaybackControlAction,
  PoolResult,
  PoolSayInput,
  PoolSnapshot,
  PreflightItem,
  ProduceAudioResult,
  ProducePlanInfo,
  ProduceVoiceOverride,
  Program,
  RemoteTtsVoicesResult,
  Script,
  ProjectRecord,
  SessionConfig,
  SessionConfigInput,
  ProgramAudioProgress,
  ProgramExportOptions,
  ProgramExportProgress,
  ProgramExportResult,
  ProgramGateResult,
  ProgramInput,
  Material,
  MaterialInput,
  LiveInboxEvent,
  SessionDetail,
  SessionExportOptions,
  SessionExportResult,
  SessionStats,
  PoolItem,
  StatsGlobal,
  StatsQuery,
  TtsConnectionInput,
  TtsConnectionSafe,
  TtsRecord,
  UsageRecord,
  DraftUnit,
  DraftUnitInput,
  ScriptScene,
  VoiceRecord,
  VoiceUsage,
  StreamStats,
  Trigger,
  TriggerInput
} from '../shared/types'
import type { LlmProviderManifest, TtsProviderManifest } from '../main/services/providers/registry'
import type { TtsTestInput, TtsTestResult } from '../main/services/TtsService'
import type { VoiceCloneInput } from '../main/services/VoiceService'
import type { TempUploadResult } from '../main/services/TempUpload'

/**
 * 渲染进程唯一可见的 API 白名单。
 * 不暴露 ipcRenderer 本体，不暴露任何文件/进程能力。
 */
const api = {
  platform: process.platform,
  app: {
    info: () => ipcRenderer.invoke(IPC.appInfo) as Promise<AppInfo>,
    /** 菜单栏：编辑动作（undo/redo/cut/copy/paste/selectAll） */
    edit: (action: AppEditAction) => ipcRenderer.invoke(IPC.appEdit, action) as Promise<void>,
    /** 菜单栏：视图动作（reload/zoom-in/zoom-out/zoom-reset/fullscreen/devtools） */
    view: (action: AppViewAction) => ipcRenderer.invoke(IPC.appView, action) as Promise<void>
  },
  update: {
    /** 手动检查更新；状态变化（含进度）走 onStatus 广播 */
    check: () => ipcRenderer.invoke(IPC.updateCheck) as Promise<UpdateStatus>,
    download: () => ipcRenderer.invoke(IPC.updateDownload) as Promise<void>,
    /** 重启并安装已下载的更新 */
    install: () => ipcRenderer.invoke(IPC.updateInstall) as Promise<void>,
    onStatus: (cb: (status: UpdateStatus) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, status: UpdateStatus) => cb(status)
      ipcRenderer.on(IPC.updateStatusEvent, listener)
      return () => {
        ipcRenderer.removeListener(IPC.updateStatusEvent, listener)
      }
    }
  },
  config: {
    get: () => ipcRenderer.invoke(IPC.configGet) as Promise<AppConfig>,
    set: (patch: PartialDeep<AppConfig>) =>
      ipcRenderer.invoke(IPC.configSet, patch) as Promise<AppConfig>
  },
  pool: {
    say: (input: PoolSayInput) => ipcRenderer.invoke(IPC.poolSay, input) as Promise<PoolResult<PoolItem>>,
    insertNext: (input: Omit<PoolSayInput, 'lane'>) =>
      ipcRenderer.invoke(IPC.poolInsertNext, input) as Promise<PoolResult<PoolItem>>,
    revoke: (id: string) => ipcRenderer.invoke(IPC.poolRevoke, id) as Promise<PoolResult>,
    /** 改未播条目的文本（可选同时切音色）：旧音频作废、重新合成（播过的不能改） */
    revise: (id: string, text: string, voiceId?: string) =>
      ipcRenderer.invoke(IPC.poolRevise, id, text, voiceId) as Promise<PoolResult>,
    /** 把某条提到队首（只影响未播顺序） */
    promote: (id: string) => ipcRenderer.invoke(IPC.poolPromote, id) as Promise<PoolResult>,
    /** 仅播此条：插到当前条之后，其余顺序不动 */
    playOnly: (id: string) => ipcRenderer.invoke(IPC.poolPlayOnly, id) as Promise<PoolResult>,
    recentPlayed: (n: number) => ipcRenderer.invoke(IPC.poolRecentPlayed, n) as Promise<PoolItem[]>,
    snapshot: () => ipcRenderer.invoke(IPC.poolSnapshot) as Promise<PoolSnapshot>,
    /** 订阅池快照广播，返回取消订阅函数 */
    onSnapshot: (cb: (snapshot: PoolSnapshot) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, snapshot: PoolSnapshot) => cb(snapshot)
      ipcRenderer.on(IPC.poolSnapshotEvent, listener)
      return () => {
        ipcRenderer.removeListener(IPC.poolSnapshotEvent, listener)
      }
    }
  },
  sessionConfig: {
    save: (input: SessionConfigInput) =>
      ipcRenderer.invoke(IPC.sessionConfigSave, input) as Promise<
        { ok: true; config: SessionConfig } | { ok: false; error: string }
      >,
    latest: (programId: string) => ipcRenderer.invoke(IPC.sessionConfigLatest, programId) as Promise<SessionConfig | null>,
    /** 没有本场配置就建一条默认的（互动开关随时可改，不等开播） */
    ensure: (programId: string) =>
      ipcRenderer.invoke(IPC.sessionConfigEnsure, programId) as Promise<SessionConfig | null>,
    patch: (programId: string, patch: Partial<Pick<SessionConfig, 'allowLiveEvents' | 'enabledTriggerIds'>>) =>
      ipcRenderer.invoke(IPC.sessionConfigPatch, programId, patch) as Promise<SessionConfig | null>
  },
  tts: {
    /** 测试发音：用指定的接入 + 模型合成一小段（voice 空 → 模型目录第一个音色或该接入 + 模型的克隆音色） */
    test: (input: TtsTestInput) => ipcRenderer.invoke(IPC.ttsTest, input) as Promise<TtsTestResult>,
    /** 表单直连测试：用表单当前未保存的值合成一句并出声（新建接入不必先保存；密钥留空 = 沿用已保存的） */
    testInput: (input: TtsConnectionInput & { model?: string; text?: string }) =>
      ipcRenderer.invoke(IPC.ttsTestInput, input) as Promise<TtsTestResult>,
    /** 实时拉取远端可用音色列表（MiniMax / Fish Audio / ElevenLabs） */
    listRemoteVoices: (connectionId: string, query?: string) =>
      ipcRenderer.invoke(IPC.ttsListRemoteVoices, connectionId, query) as Promise<RemoteTtsVoicesResult>,
    /**
     * 语音合成的供应商接入（设置 → 语音合成）：一家可多条（不同账号/参数）。
     * 密钥字段的值不出主进程，只有 hasSecret / ready 两个标记。
     */
    connections: () => ipcRenderer.invoke(IPC.ttsConnectionList) as Promise<TtsConnectionSafe[]>,
    /** 新建/编辑接入（id 空则新建）。密钥字段留空 = 不修改；没有默认模型/默认音色，音色自带接入与模型 */
    saveConnection: (input: TtsConnectionInput) =>
      ipcRenderer.invoke(IPC.ttsConnectionSave, input) as Promise<
        { ok: true; connections: TtsConnectionSafe[] } | { ok: false; error: string }
      >,
    /** 删除接入（音色路由按接入 id 找接入：绑它的克隆音色会报错，界面提示补回） */
    removeConnection: (id: string) =>
      ipcRenderer.invoke(IPC.ttsConnectionRemove, id) as Promise<{
        ok: true
        connections: TtsConnectionSafe[]
      }>
  },
  /**
   * 供应商接入（设置 → 语言模型）：一条 = 一个服务商 + 一份凭据 + 一串模型。
   * 密钥字段的值不出主进程，只有 hasSecret / ready 两个标记。
   */
  model: {
    list: () => ipcRenderer.invoke(IPC.modelList) as Promise<ModelConnectionSafe[]>,
    save: (input: ModelConnectionInput) =>
      ipcRenderer.invoke(IPC.modelSave, input) as Promise<
        { ok: true; connections: ModelConnectionSafe[] } | { ok: false; error: string }
      >,
    remove: (id: string) =>
      ipcRenderer.invoke(IPC.modelRemove, id) as Promise<{ ok: true; connections: ModelConnectionSafe[] }>,
    /** 真实模型流式调用测试；不传 model 就测该接入模型列表的第一个 */
    test: (id: string, model?: string) =>
      ipcRenderer.invoke(IPC.modelTest, id, model) as Promise<ModelTestResult>,
    /** 表单直连真实调用测试：用表单当前未保存的值测连通（密钥留空 = 沿用已保存的） */
    testInput: (input: ModelConnectionInput & { model?: string }) =>
      ipcRenderer.invoke(IPC.modelTestInput, input) as Promise<ModelTestResult>,
    /** 用表单当前地址与密钥拉取远端 /models 列表 */
    fetchModels: (input: Partial<ModelConnectionInput>) =>
      ipcRenderer.invoke(IPC.modelFetchModels, input) as Promise<ModelFetchResult>
  },
  providers: {
    /** 服务商能力与配置字段（表单由 manifest 驱动渲染） */
    llmList: () => ipcRenderer.invoke(IPC.providersLlmList) as Promise<LlmProviderManifest[]>,
    /** 语音合成服务商清单（设置页表单 + 音色选择的分组与能力位） */
    ttsList: () => ipcRenderer.invoke(IPC.providersTtsList) as Promise<TtsProviderManifest[]>,
    /** 该服务商真实可用的模型 id（模型列表的下拉建议） */
    models: (providerId: string) =>
      ipcRenderer.invoke(IPC.providersModels, providerId) as Promise<string[]>
  },
  agent: {
    stop: () => ipcRenderer.invoke(IPC.agentStop) as Promise<void>,
    /** 打断当前这一轮生成（会话保留）；对话输入框的停止钮 */
    abort: () => ipcRenderer.invoke(IPC.agentAbort) as Promise<void>,
    /** 应用改动后的资产：mode = hot（热更新，会话没断）/ cold（模型变了，重开会话） */
    restart: () => ipcRenderer.invoke(IPC.agentRestart) as Promise<{ ok: boolean; mode?: 'hot' | 'cold'; error?: string }>,
    status: () => ipcRenderer.invoke(IPC.agentStatus) as Promise<AgentStatus>,
    /** 写稿：派导演给该节目写底稿（直播台看过程，随时可插话改口径）。
     *  params = 界面当下选的语言/风格/形态/收尾：随任务书传给导演，改了语言立刻生效 */
    draftStart: (programId: string, params?: DraftBriefParams) =>
      ipcRenderer.invoke(IPC.agentDraftStart, programId, params) as Promise<{ ok: boolean; error?: string }>,
    /** 暂停/恢复主播产出（统一开播控制里的暂停：停播报 + 停生成） */
    setSpeakingPaused: (paused: boolean) =>
      ipcRenderer.invoke(IPC.playbackSetPaused, paused) as Promise<void>,
    /** 订阅 Agent 状态 + 生成中预览，返回取消订阅函数 */
    onStatus: (cb: (status: AgentStatus) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, status: AgentStatus) => cb(status)
      ipcRenderer.on(IPC.agentStatusEvent, listener)
      return () => {
        ipcRenderer.removeListener(IPC.agentStatusEvent, listener)
      }
    },
    /** 直播间动态收件箱快照（直播台「事件流」） */
    inboxList: () => ipcRenderer.invoke(IPC.agentInbox) as Promise<LiveInboxEvent[]>,
    /** 订阅收件箱变更（携带最新快照，主进程 250ms 节流），返回取消订阅函数 */
    onInbox: (cb: (events: LiveInboxEvent[]) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, events: LiveInboxEvent[]) => cb(events)
      ipcRenderer.on(IPC.agentInboxEvent, listener)
      return () => {
        ipcRenderer.removeListener(IPC.agentInboxEvent, listener)
      }
    }
  },
  director: {
    /** 导演大脑配置（全局一份：名字 + 接入 + 模型） */
    get: () => ipcRenderer.invoke(IPC.directorGet) as Promise<DirectorConfig>,
    save: (input: DirectorConfig) =>
      ipcRenderer.invoke(IPC.directorSave, input) as Promise<{ ok: boolean; error?: string; director?: DirectorConfig }>,
    /** 导演指令 → 主播（最高优先级，steer 插队）；localId = 本地回显条目 id，落库恢复不重复。
     * attachments = 随消息附的文件：图片（png/jpg/jpeg/webp/gif）由 main 读成图像内容进会话（模型需开多模态），
     * 其它类型降级成 [附件] 文本说明 */
    send: (
      text: string,
      localId?: string,
      attachments?: { name: string; path: string }[],
      params?: DraftBriefParams,
      scope?: DirectorScope
    ) =>
      ipcRenderer.invoke(IPC.directorSend, text, localId, attachments, params, scope) as Promise<{
        ok: boolean
        error?: string
      }>,
    /** 拉某节目的对话时间线（按 scope 隔离 AI 编剧与直播导演） */
    timelineList: (programId: string, scope?: DirectorScope) =>
      ipcRenderer.invoke(IPC.directorTimelineList, programId, scope) as Promise<ChatEntry[]>,
    /** 订阅对话时间线（文本流式 / 工具调用 / 请示卡片 / reset 整体替换；同一 entry.id 会重复推更新，渲染层按 id upsert） */
    onTimeline: (cb: (event: DirectorTimelineEvent | DirectorTimelineReset) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, event: DirectorTimelineEvent | DirectorTimelineReset) =>
        cb(event)
      ipcRenderer.on(IPC.directorTimeline, listener)
      return () => {
        ipcRenderer.removeListener(IPC.directorTimeline, listener)
      }
    }
  },
  /** 提示词模板（设置 → 导演手册）：导演身份/指令包装/直播间动态注入等全部可编辑 */
  promptTemplates: {
    list: () => ipcRenderer.invoke(IPC.promptTemplatesList) as Promise<PromptTemplateInfo[]>,
    save: (key: string, content: string) =>
      ipcRenderer.invoke(IPC.promptTemplatesSave, key, content) as Promise<{ ok: boolean; error?: string }>,
    reset: (key: string) =>
      ipcRenderer.invoke(IPC.promptTemplatesReset, key) as Promise<{ ok: boolean; error?: string }>
  },
  /** 订阅播报控制（主播工具 pause/resume/skip 触发），返回取消订阅函数 */
  playback: {
    onControl: (cb: (action: PlaybackControlAction) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, action: PlaybackControlAction) => cb(action)
      ipcRenderer.on(IPC.playbackControlEvent, listener)
      return () => {
        ipcRenderer.removeListener(IPC.playbackControlEvent, listener)
      }
    }
  },
  audio: {
    /** 主音量（本机监听）：交给主进程 AudioPipeline，它按这个增益推 PCM（不影响推流那一路） */
    setMasterVolume: (volume: number) =>
      ipcRenderer.invoke(IPC.audioSetMasterVolume, volume) as Promise<AudioCommandResult>,
    /** 紧急静音：AI 两路（本机监听 + 推流）一起哑，麦克风人声不受影响 */
    setMuted: (muted: boolean) => ipcRenderer.invoke(IPC.audioSetMuted, muted) as Promise<AudioCommandResult>,
    /** 停掉当前 AI 播报（跳过这条 / 紧急停止）：主进程掐断解码与排播，BGM 与推流不断 */
    stopAll: () => ipcRenderer.invoke(IPC.audioStopAll) as Promise<AudioCommandResult>,
    /** 试听：主进程把指定音频文件播到监听通道（aux 槽，不打断主槽播报；dev 下渲染层读不了 file://，统一走这里）。
     *  itemId 可选（preview- 前缀）：试听模块自带 id，audio:end 按它精确收尾 */
    playFile: (filePath: string, itemId?: string) =>
      ipcRenderer.invoke(IPC.audioPlayFile, filePath, itemId) as Promise<AudioCommandResult>,
    /** 停止试听（停 aux 槽，不动主槽播报） */
    stopAux: () => ipcRenderer.invoke(IPC.audioStopAux) as Promise<AudioCommandResult>,
    /** 试听暂停/继续（aux 槽用户级暂停：不消费队列，主槽播报照常） */
    pauseAux: (paused: boolean) => ipcRenderer.invoke(IPC.audioPauseAux, paused) as Promise<AudioCommandResult>,
    /** 章内 seek（预制节目长音频）：主槽从指定毫秒位置继续播 */
    seekMain: (offsetMs: number) =>
      ipcRenderer.invoke(IPC.audioSeekMain, offsetMs) as Promise<AudioCommandResult>,
    /** 订阅主槽播放进度（预制节目进度条用），返回取消订阅函数 */
    onProgress: (cb: (payload: AudioProgressPayload) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, payload: AudioProgressPayload) => cb(payload)
      ipcRenderer.on(IPC.audioProgressEvent, listener)
      return () => {
        ipcRenderer.removeListener(IPC.audioProgressEvent, listener)
      }
    },
    /** 订阅 PCM 片（本机监听唯一数据流），返回取消订阅函数 */
    onPcm: (cb: (payload: AudioPcmPayload) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, payload: AudioPcmPayload) => cb(payload)
      ipcRenderer.on(IPC.audioPcm, listener)
      return () => {
        ipcRenderer.removeListener(IPC.audioPcm, listener)
      }
    },
    /** 订阅电平（主进程按片算，渲染层只显示） */
    onLevel: (cb: (payload: AudioLevelPayload) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, payload: AudioLevelPayload) => cb(payload)
      ipcRenderer.on(IPC.audioLevel, listener)
      return () => {
        ipcRenderer.removeListener(IPC.audioLevel, listener)
      }
    },
    /** 订阅「一段播完」（渲染层据此收尾排播） */
    onEnd: (cb: (payload: AudioEndPayload) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, payload: AudioEndPayload) => cb(payload)
      ipcRenderer.on(IPC.audioEnd, listener)
      return () => {
        ipcRenderer.removeListener(IPC.audioEnd, listener)
      }
    }
  },
  /** 统一数据变更：按 scope 重拉（personas/voices/programs/drafts/knowledge/triggers/sessions/settings） */
  data: {
    onChanged: (cb: (payload: { scope: string; detail?: string }) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, payload: { scope: string; detail?: string }) => cb(payload)
      ipcRenderer.on(IPC.dataChanged, listener)
      return () => {
        ipcRenderer.removeListener(IPC.dataChanged, listener)
      }
    }
  },
  voice: {
    list: () => ipcRenderer.invoke(IPC.voiceList) as Promise<VoiceRecord[]>,
    /** 克隆到指定接入 + 模型（火山要本地样本 samplePath；百炼要公网音频地址 sampleUrl） */
    clone: (input: VoiceCloneInput) =>
      ipcRenderer.invoke(IPC.voiceClone, input) as Promise<{ ok: boolean; voice?: VoiceRecord; error?: string }>,
    remove: (id: string) =>
      ipcRenderer.invoke(IPC.voiceRemove, id) as Promise<{ ok: boolean; error?: string }>,
    update: (id: string, patch: { name?: string; instruction?: string }) =>
      ipcRenderer.invoke(IPC.voiceUpdate, id, patch) as Promise<{ ok: boolean; error?: string }>,
    /** 试听：合成一句固定文案，合成完由**主进程**直接出声（不再返回 audioPath 让渲染层播） */
    preview: (id: string) =>
      ipcRenderer.invoke(IPC.voicePreview, id) as Promise<
        { ok: true; audioPath: string } | { ok: false; error: string }
      >,
    usage: (id: string) => ipcRenderer.invoke(IPC.voiceUsage, id) as Promise<VoiceUsage>,
    uploadSample: (bytes: Uint8Array, ext: string) =>
      ipcRenderer.invoke(IPC.voiceUploadSample, bytes, ext) as Promise<
        { ok: true; path: string } | { ok: false; error: string }
      >,
    /** 传本地样本到临时文件站，换回公网直链（百炼复刻只接受 URL） */
    uploadTemp: (filePath: string) =>
      ipcRenderer.invoke(IPC.voiceUploadTemp, filePath) as Promise<TempUploadResult>,
    /** 从一段参考音频提取说话风格指令、完整风格 DNA（口癖/节奏/气质）与推荐语速/音调 */
    analyzeStyle: (input: { samplePath?: string; sampleUrl?: string; focus?: string }) =>
      ipcRenderer.invoke(IPC.voiceAnalyzeStyle, input) as Promise<{
        ok: boolean
        style: string
        styleDna: string
        personality?: string
        catchphrases?: string
        rate?: number
        pitch?: number
        sampleUrl?: string
        model: string
        error?: string
      }>,
    /** 音色列表变化（训练完成/失败等），返回取消订阅函数 */
    onChanged: (cb: (voices: VoiceRecord[]) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, voices: VoiceRecord[]) => cb(voices)
      ipcRenderer.on(IPC.voiceChanged, listener)
      return () => {
        ipcRenderer.removeListener(IPC.voiceChanged, listener)
      }
    }
  },
  comment: {
    /** 订阅评论事件（来自连接器），返回取消订阅函数 */
    onComment: (cb: (comment: LiveComment) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, comment: LiveComment) => cb(comment)
      ipcRenderer.on(IPC.commentEvent, listener)
      return () => {
        ipcRenderer.removeListener(IPC.commentEvent, listener)
      }
    }
  },
  knowledge: {
    listMaterials: () => ipcRenderer.invoke(IPC.knowledgeProductList) as Promise<Material[]>,
    saveMaterial: (input: MaterialInput, id?: string) =>
      ipcRenderer.invoke(IPC.knowledgeProductSave, input, id) as Promise<PoolResult<Material>>,
    deleteMaterial: (id: string) => ipcRenderer.invoke(IPC.knowledgeProductDelete, id) as Promise<PoolResult>,
    /** 从抖音商城同步商品（连接器在线时；按 externalId 去重更新） */
    syncProducts: () =>
      ipcRenderer.invoke(IPC.knowledgeProductSync) as Promise<
        { ok: true; added: number; updated: number; total: number } | { ok: false; error: string }
      >,
    listFiles: () => ipcRenderer.invoke(IPC.materialFileList) as Promise<MaterialFile[]>,
    /** 上传并解析资料文件；图片需带一句话描述 */
    uploadFile: (filePath: string, description?: string, materialId?: string) =>
      ipcRenderer.invoke(IPC.knowledgeFileUpload, filePath, description, materialId) as Promise<
        { ok: true; file: MaterialFile } | { ok: false; error: string }
      >,
    /** 给素材挂一条外部链接 */
    attachUrl: (materialId: string, url: string, title?: string) =>
      ipcRenderer.invoke(IPC.materialAttachUrl, materialId, url, title) as Promise<
        { ok: true; file: MaterialFile } | { ok: false; error: string }
      >,
    deleteFile: (id: string) => ipcRenderer.invoke(IPC.materialFileDelete, id) as Promise<PoolResult>
  },
  ui: {
    /** 主进程让界面切页（演示/录屏用） */
    onNavigate: (cb: (page: string) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, page: string) => cb(String(page))
      ipcRenderer.on(IPC.uiNavigate, listener)
      return () => {
        ipcRenderer.removeListener(IPC.uiNavigate, listener)
      }
    }
  },
  dialog: {
    /** 弹出文件选择框，取消返回 null */
    pickFile: (filtersName: string, extensions: string[]) =>
      ipcRenderer.invoke(IPC.dialogPickFile, filtersName, extensions) as Promise<string | null>
  },
  trigger: {
    list: () => ipcRenderer.invoke(IPC.triggerList) as Promise<Trigger[]>,
    save: (input: TriggerInput) => ipcRenderer.invoke(IPC.triggerSave, input) as Promise<Trigger[]>,
    remove: (id: string) => ipcRenderer.invoke(IPC.triggerDelete, id) as Promise<Trigger[]>,
    toggle: (id: string, enabled: boolean) =>
      ipcRenderer.invoke(IPC.triggerToggle, id, enabled) as Promise<Trigger[]>
  },
  stats: {
    /** 用量看板一屏数据：今日/累计合计 + 近 30 天趋势 + 按节目分布；programId 给了就只算那个节目 */
    dashboard: (programId?: string) =>
      ipcRenderer.invoke(IPC.statsUsageDashboard, programId) as Promise<UsageDashboard>,
    /** 最近的 LLM 请求记录（明细表） */
    usageRecords: (limit?: number, programId?: string) =>
      ipcRenderer.invoke(IPC.statsUsageRecords, limit, programId) as Promise<UsageRecord[]>,
    /** 最近的 TTS 合成记录（明细表） */
    ttsRecords: (limit?: number, programId?: string) =>
      ipcRenderer.invoke(IPC.statsTtsRecords, limit, programId) as Promise<TtsRecord[]>,
    /** 统计页全局图表：KPI + 播出/互动趋势 + 节目/主播排行 + 热词 */
    global: (query?: StatsQuery) => ipcRenderer.invoke(IPC.statsGlobal, query) as Promise<StatsGlobal>,
    /** 单场可视化（场次详情「图表」tab）；场次不存在返回 null */
    session: (sessionId: string) => ipcRenderer.invoke(IPC.statsSession, sessionId) as Promise<SessionStats | null>
  },
  // 项目（一个项目 = 一个目录 = 一个 project.db）
  project: {
    list: () => ipcRenderer.invoke(IPC.projectList) as Promise<ProjectRecord[]>,
    create: (input: { name: string; dir?: string }) =>
      ipcRenderer.invoke(IPC.projectCreate, input) as Promise<PoolResult<ProjectRecord>>,
    open: (id: string) => ipcRenderer.invoke(IPC.projectOpen, id) as Promise<PoolResult<ProjectRecord>>,
    openAt: (dir: string) => ipcRenderer.invoke(IPC.projectOpenAt, dir) as Promise<PoolResult<ProjectRecord>>,
    close: () => ipcRenderer.invoke(IPC.projectClose) as Promise<void>,
    /** 从列表移除，不删磁盘目录 */
    remove: (id: string, deleteFiles?: boolean) =>
      ipcRenderer.invoke(IPC.projectRemove, id, deleteFiles) as Promise<PoolResult>,
    pickDir: () => ipcRenderer.invoke(IPC.projectPickDir) as Promise<{ ok: boolean; path: string }>,
    /** 导出项目为 ZIP（含项目目录与本项目引用的音频；包内只有相对路径） */
    exportProject: (projectId?: string) =>
      ipcRenderer.invoke(IPC.projectExport, projectId) as Promise<
        { ok: true; file: string } | { ok: false; error?: string; canceled?: boolean }
      >,
    /** 导入项目 ZIP：解压到「文档/YunCast Projects」，登记并打开 */
    importProject: () =>
      ipcRenderer.invoke(IPC.projectImport) as Promise<
        { ok: true; item: ProjectRecord } | { ok: false; error?: string; canceled?: boolean }
      >,
    onChanged: (cb: () => void) => {
      const listener = () => cb()
      ipcRenderer.on(IPC.projectChanged, listener)
      return () => {
        ipcRenderer.removeListener(IPC.projectChanged, listener)
      }
    }
  },
  program: {
    list: () => ipcRenderer.invoke(IPC.programList) as Promise<Program[]>,
    save: (input: ProgramInput, id?: string) =>
      ipcRenderer.invoke(IPC.programSave, input, id) as Promise<PoolResult<Program>>,
    /** 设为当前节目，返回生效的 activeProgramId */
    setActive: (id: string) => ipcRenderer.invoke(IPC.programSetActive, id) as Promise<string>,
    /** 开播前预检：检查项清单（阻断/警告） */
    preflight: (id: string) => ipcRenderer.invoke(IPC.programPreflight, id) as Promise<PreflightItem[]>,
    /** 启动节目：加载配置 + 应用人设音色 + 装载话术库 + 启动主播；opts.allowPartial = 预制节目「仅播放已完成部分」 */
    launch: (id: string, opts?: { allowPartial?: boolean; startDraftUnitId?: string }) =>
      ipcRenderer.invoke(IPC.programLaunch, id, opts) as Promise<LaunchResult>,
    /** 统一音频生产入口：rolling=提前合成全部（立即返回，后台跑）；prepared=生成节目音频（跑完返回汇总，进度走 onAudioEvent / draftUnit.onEvent）。
     *  voiceOverride = 声音选择弹窗里显式选的声音（本次合成冻结它，不改节目配置） */
    produceAudio: (id: string, voiceOverride?: ProduceVoiceOverride) =>
      ipcRenderer.invoke(IPC.programProduceAudio, id, voiceOverride) as Promise<ProduceAudioResult>,
    /** 生产前的合成计划摘要（声音选择弹窗）：段数、就绪/待合成计数、声音描述、粗估时长 */
    producePlan: (id: string) => ipcRenderer.invoke(IPC.programProducePlan, id) as Promise<ProducePlanInfo>,
    /** 预制节目正式播放门禁：所有单元 ready + 文件存在 + 指纹一致才 ok；未通过时 failures 带原因，不静默跳过 */
    playGate: (id: string) => ipcRenderer.invoke(IPC.programPlayGate, id) as Promise<ProgramGateResult>,
    /** 节目的编排（场景序列） */
    scenes: (id: string) => ipcRenderer.invoke(IPC.programScenesGet, id) as Promise<ScriptScene[]>,
    plans: () => ipcRenderer.invoke(IPC.programPlans) as Promise<Script[]>,
    saveScenes: (id: string, scenes: ScriptScene[]) =>
      ipcRenderer.invoke(IPC.programScenesSave, id, scenes) as Promise<{ ok: boolean; error?: string }>,
    /** 节目音频进度（单元总数/ready/synthesizing/pending/failed/stale） */
    audioProgress: (id: string) => ipcRenderer.invoke(IPC.programAudioProgress, id) as Promise<ProgramAudioProgress>,
    /** 预制节目按章跳播：装池提到队首并打断当前条目立即播；already=true 表示这章正在播 */
    playUnit: (id: string, target: { kind: 'scene' | 'draftUnit'; id: string }) =>
      ipcRenderer.invoke(IPC.programPlayUnit, id, target) as Promise<{
        ok: boolean
        title?: string
        already?: boolean
        error?: string
      }>,
    /** 导入外部音频（预制节目）：主进程弹文件选择框（mp3/wav/m4a），挂到指定 Scene/DraftUnit；取消返回 ok:false */
    importAudio: (id: string, target: { kind: 'scene' | 'draftUnit'; id: string }) =>
      ipcRenderer.invoke(IPC.programImportAudio, id, target) as Promise<
        { ok: true; audioPath: string } | { ok: false; error: string }
      >,
    /** 订阅预制音频资产变化（rendered 更新），返回取消订阅函数 */
    onAudioEvent: (cb: (payload: { programId: string }) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, payload: { programId: string }) => cb(payload)
      ipcRenderer.on(IPC.programAudioEvent, listener)
      return () => {
        ipcRenderer.removeListener(IPC.programAudioEvent, listener)
      }
    },
    /** 选导出输出目录（系统目录选择框），取消返回 null */
    pickExportDir: () => ipcRenderer.invoke(IPC.programExportPickDir) as Promise<string | null>,
    /** 节目音频导出：分章/合并、MP3/WAV、响度归一；进度走 onExportEvent；outputDir 传空 = 主进程弹目录选择框 */
    exportAudio: (options: ProgramExportOptions) =>
      ipcRenderer.invoke(IPC.programExport, options) as Promise<ProgramExportResult>,
    /** 取消进行中的导出（杀 ffmpeg、清临时文件，已产出的成品文件保留） */
    exportCancel: () => ipcRenderer.invoke(IPC.programExportCancel) as Promise<{ ok: boolean }>,
    /** 用系统文件管理器打开导出输出目录 */
    openExportDir: (dir: string) => ipcRenderer.invoke(IPC.programExportOpenDir, dir) as Promise<string>,
    /** 订阅导出进度（当前第几个/共几个/当前段标题/终态），返回取消订阅函数 */
    onExportEvent: (cb: (progress: ProgramExportProgress) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, progress: ProgramExportProgress) => cb(progress)
      ipcRenderer.on(IPC.programExportEvent, listener)
      return () => {
        ipcRenderer.removeListener(IPC.programExportEvent, listener)
      }
    }
  },
  draftUnit: {
    list: (programId: string) => ipcRenderer.invoke(IPC.draftUnitList, programId) as Promise<DraftUnit[]>,
    save: (input: DraftUnitInput, id?: string) =>
      ipcRenderer.invoke(IPC.draftUnitSave, input, id) as Promise<PoolResult<DraftUnit>>,
    remove: (id: string) => ipcRenderer.invoke(IPC.draftUnitDelete, id) as Promise<PoolResult>,
    clear: (programId: string, sceneId?: string) =>
      ipcRenderer.invoke(IPC.draftUnitClear, programId, sceneId) as Promise<PoolResult>,
    /** 清空已合成音频（文稿保留；滚动段回待合成，预制资产摘除，可重新合成）。返回清掉的段数 */
    clearAudio: (programId: string) =>
      ipcRenderer.invoke(IPC.draftUnitClearAudio, programId) as Promise<PoolResult<number>>,
    /** 单独合成一段：voiceId 不传就用段落音色 / 本场默认 */
    synthesize: (
      id: string,
      voiceId?: string,
      params?: {
        delivery?: string
        rate?: number
        pitch?: number
        emotion?: string
        ttsParams?: Record<string, string | number>
      }
    ) => ipcRenderer.invoke(IPC.draftUnitSynthesize, id, voiceId, params) as Promise<{ ok: boolean; error?: string }>,
    /** 单卡一键口语润色（更口语 / 更松弛 / 更精简 / 加停顿） */
    polish: (id: string, mode: 'oral' | 'casual' | 'concise' | 'pause') =>
      ipcRenderer.invoke(IPC.draftUnitPolish, id, mode) as Promise<
        { ok: true; text: string } | { ok: false; error: string }
      >,
    onEvent: (cb: (draftUnit: DraftUnit) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, draftUnit: DraftUnit) => cb(draftUnit)
      ipcRenderer.on(IPC.draftUnitEvent, listener)
      return () => {
        ipcRenderer.removeListener(IPC.draftUnitEvent, listener)
      }
    }
  },
  session: {
    /** 场次列表（programId 传空串/省略 = 全部节目），新场在前 */
    list: (programId?: string) => ipcRenderer.invoke(IPC.sessionList, programId) as Promise<BroadcastSession[]>,
    /** 场次详情：场次行 + 播出话术条目 + 评论/事件时间线；场次不存在返回 null */
    detail: (id: string) => ipcRenderer.invoke(IPC.sessionDetail, id) as Promise<SessionDetail | null>,
    /** 删场次（连带播出条目与事件镜像；正在播的场次拒删） */
    remove: (id: string) => ipcRenderer.invoke(IPC.sessionDelete, id) as Promise<PoolResult>,
    /** 场次音频导出：实际播出的有音频条目按播放顺序导出；进度走 program.onExportEvent（programId 字段带场次 id） */
    exportAudio: (options: SessionExportOptions) =>
      ipcRenderer.invoke(IPC.sessionExport, options) as Promise<SessionExportResult>
  },
  stream: {
    start: () => ipcRenderer.invoke(IPC.streamStart) as Promise<{ ok: boolean; error?: string }>,
    stop: () => ipcRenderer.invoke(IPC.streamStop) as Promise<void>,
    stats: () => ipcRenderer.invoke(IPC.streamStats) as Promise<StreamStats>,
    /** 麦克风 PCM 帧（s16le 48k stereo）进混音器；TTS/BGM 由主进程 AudioPipeline 直连，不经这里 */
    pushMicPcm: (pcm: Uint8Array) => ipcRenderer.send(IPC.streamMicPcm, pcm),
    /** 一键装虚拟声卡（VB-CABLE）：会弹 UAC 并安装驱动，装完重新枚举输出设备即可 */
    installVirtualCable: (opts?: { zipPath?: string; pick?: boolean }) =>
      ipcRenderer.invoke(IPC.streamInstallVirtualCable, opts) as Promise<{
        ok: boolean
        error?: string
        canceled?: boolean
      }>,
    onStats: (cb: (stats: StreamStats) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, stats: StreamStats) => cb(stats)
      ipcRenderer.on(IPC.streamStatsEvent, listener)
      return () => {
        ipcRenderer.removeListener(IPC.streamStatsEvent, listener)
      }
    }
  },
  connector: {
    status: () => ipcRenderer.invoke(IPC.connectorStatus) as Promise<ConnectorStatus>,
    restart: () => ipcRenderer.invoke(IPC.connectorRestart) as Promise<ConnectorStatus>,
    /** 订阅连接器状态，返回取消订阅函数 */
    onStatus: (cb: (status: ConnectorStatus) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, status: ConnectorStatus) => cb(status)
      ipcRenderer.on(IPC.connectorStatusEvent, listener)
      return () => {
        ipcRenderer.removeListener(IPC.connectorStatusEvent, listener)
      }
    }
  },
  /** 开放接口（设置 → 开放接口）：本机 MCP / CLI，把 YunCast 能力开给本机 Agent */
  mcp: {
    get: () => ipcRenderer.invoke(IPC.mcpGet) as Promise<McpConfig>,
    /** 保存开关/端口（regenerateToken=true 重新生成令牌）；保存即重启服务 */
    save: (input: { enabled: boolean; port: number; regenerateToken?: boolean }) =>
      ipcRenderer.invoke(IPC.mcpSave, input) as Promise<{ ok: true; config: McpConfig } | { ok: false; error: string }>,
    state: () => ipcRenderer.invoke(IPC.mcpState) as Promise<McpRuntime>,
    /** 订阅 MCP 服务运行状态，返回取消订阅函数 */
    onState: (cb: (state: McpRuntime) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, state: McpRuntime) => cb(state)
      ipcRenderer.on(IPC.mcpStateEvent, listener)
      return () => {
        ipcRenderer.removeListener(IPC.mcpStateEvent, listener)
      }
    }
  },
  /**
   * 通用录屏：start/stop 由 UI 按钮或 MCP 工具发起；渲染层是采集本体——
   * onCmd 收到 start 就 getDisplayMedia 开录，分块走 chunk 回传，stop 时收尾后 done。
   */
  record: {
    start: (name?: string, showCursor?: boolean) =>
      ipcRenderer.invoke(IPC.recordStart, name, showCursor) as Promise<{ ok: true; file: string } | { ok: false; error: string }>,
    stop: () => ipcRenderer.invoke(IPC.recordStop) as Promise<{ ok: true; file: string } | { ok: false; error: string }>,
    state: () => ipcRenderer.invoke(IPC.recordState) as Promise<RecordingState>,
    chunk: (base64: string) => ipcRenderer.invoke(IPC.recordChunk, base64) as Promise<boolean>,
    ready: (container?: string) => ipcRenderer.invoke(IPC.recordReady, container) as Promise<void>,
    fail: (error: string) => ipcRenderer.invoke(IPC.recordFail, error) as Promise<void>,
    done: () => ipcRenderer.invoke(IPC.recordDone) as Promise<void>,
    onCmd: (cb: (cmd: { action: 'start' | 'stop'; showCursor?: boolean }) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, cmd: { action: 'start' | 'stop'; showCursor?: boolean }) => cb(cmd)
      ipcRenderer.on(IPC.recordCmdEvent, listener)
      return () => {
        ipcRenderer.removeListener(IPC.recordCmdEvent, listener)
      }
    },
    onState: (cb: (state: RecordingState) => void) => {
      const listener = (_e: Electron.IpcRendererEvent, state: RecordingState) => cb(state)
      ipcRenderer.on(IPC.recordStateEvent, listener)
      return () => {
        ipcRenderer.removeListener(IPC.recordStateEvent, listener)
      }
    }
  }
}

export type Api = typeof api

contextBridge.exposeInMainWorld('api', api)

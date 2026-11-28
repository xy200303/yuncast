import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  Bot,
  Brain,
  CheckCircle2,
  ChevronRight,
  Copy,
  Loader2,
  Paperclip,
  RotateCcw,
  SendHorizontal,
  Settings2,
  Square,
  Wrench,
  X,
  XCircle
} from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { Markdown } from '@/components/Markdown'
import { useAppStore } from '../stores/useAppStore'
import { audioEngine } from '../audio/engine'
import { pauseBroadcast, resumeBroadcast } from '../audio/liveControl'
import type { ChatEntry, DirectorMessage, DirectorScope } from '../../../shared/types'

const ToolCardMemo = memo(ToolCard)
const ToolGroupMemo = memo(ToolGroup)
const ThinkingBlockMemo = memo(ThinkingBlock)
const AskCardMemo = memo(AskCard, (a: { message: DirectorMessage }, b: { message: DirectorMessage }) => a.message === b.message)

/** 行首标记（日期分隔 / 每轮时间线）：拆出来是为了它也能被 memo 覆盖 */
function RowHead({ dayLabel }: { dayLabel?: string }) {
  return (
    <>
      {dayLabel && (
        <div className="my-1 flex items-center gap-2 text-[11px] text-muted-foreground">
          <span className="h-px flex-1 bg-border" />
          {dayLabel}
          <span className="h-px flex-1 bg-border" />
        </div>
      )}
    </>
  )
}

/**
 * 时间线的一行（memo）：只有真的变化的那条 entry 才重渲染——
 * 流式文本每 60ms 变一次时，历史里的 Markdown（streamdown 解析）、思考块、工具卡都不再跟着重跑。
 * 流式期间只有最后一行拿到 caret（isTail），其余行的 props 全不变。
 */
const TimelineLine = memo(function TimelineLine({
  entry,
  dayLabel,
  isTail,
  running,
  restored,
  onAnswer,
  onRetry
}: {
  entry: ChatEntry
  dayLabel?: string
  isTail: boolean
  running: boolean
  /** 存档恢复出来的条目（本次会话之前就落库的）：思考条目拿不到可信起点，不给秒表 */
  restored: boolean
  onAnswer: (message: DirectorMessage, answer: string) => void
  onRetry?: () => void
}) {
  /** 这一条能不能复制：只有"真的说过的话"（我的消息 / 导演正文 / 请示卡）；
   *  思考过程与工具卡不给复制入口（它们是过程，不是可引用的产出） */
  const copyText =
    entry.type === 'ask'
      ? entry.message.text
      : entry.type === 'error'
        ? entry.detail || entry.message
        : entry.type === 'text' || entry.type === 'director'
          ? entry.text
          : ''
  const copy = (): void => {
    if (!copyText) return
    void navigator.clipboard
      .writeText(copyText)
      .then(() => toast.success('已复制这条'))
      .catch(() => toast.error('复制失败'))
  }
  return (
    // select-text：应用全局是 user-select:none（桌面应用风格），消息文字要能选中复制
    <div className="group/line flex select-text flex-col">
      <RowHead dayLabel={dayLabel} />
      {entry.type === 'director' ? (
        // 自己的消息：圆润主色气泡，右对齐
        <div className="flex max-w-[88%] flex-col items-end gap-1 self-end">
          <div className="rounded-2xl rounded-br-sm bg-primary px-3.5 py-2 text-[13px] leading-[1.55] text-primary-foreground shadow-2xs">
            <span className="whitespace-pre-wrap break-words">{entry.text}</span>
            {entry.attachments?.map((file) => (
              <div
                key={file.path}
                className="mt-1.5 flex items-center gap-1 rounded-lg bg-primary-foreground/15 px-2 py-0.5 text-[11.5px]"
                title={file.path}
              >
                <Paperclip className="size-3 shrink-0" />
                <span className="truncate">{file.name}</span>
              </div>
            ))}
          </div>
        </div>
      ) : entry.type === 'text' && !entry.final ? (
        // 中间过渡说明：柔和淡色正文
        <p className="whitespace-pre-wrap break-words text-[12.5px] leading-[1.65] text-muted-foreground">
          {entry.text}
          {running && isTail && (
            <span className="ml-0.5 inline-block h-3.5 w-1.5 animate-pulse rounded-sm bg-primary/50 align-middle" />
          )}
        </p>
      ) : entry.type === 'text' ? (
        // 最终回复：无卡片包裹，干净舒展的流式排版
        <Markdown text={entry.text} />
      ) : entry.type === 'thinking' ? (
        <ThinkingBlockMemo entry={entry} restored={restored} isTail={isTail} />
      ) : entry.type === 'tool' ? (
        <ToolCardMemo entry={entry} />
      ) : entry.type === 'error' ? (
        <ErrorCard entry={entry} onRetry={isTail ? onRetry : undefined} />
      ) : (
        <AskCardMemo message={entry.message} onAnswer={onAnswer} />
      )}
      {/* 底部元信息：默认低干扰，悬停清晰显现复制与时间 */}
      {(copyText || entry.type === 'director') && (
        <div
          className={cn(
            'mt-1 flex items-center gap-1.5 px-1 transition-opacity',
            entry.type === 'director'
              ? 'justify-end opacity-60 group-hover/line:opacity-100'
              : 'opacity-45 group-hover/line:opacity-100'
          )}
        >
          <span className="font-mono text-[10px] text-muted-foreground">{clock(entry.ts)}</span>
          {copyText && (
            <button
              type="button"
              className="flex size-5 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              title="复制这条内容"
              onClick={copy}
            >
              <Copy className="size-3" />
            </button>
          )}
        </div>
      )}
    </div>
  )
})

/** 话轮卡片头：图标 + 颜色区分，不放原始 id/hash 这类机器串 */
function clock(ts: number): string {
  return new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
}

/** 对话调用出错卡片：清晰给出人话原因、可展开技术详情、以及一键重试/去检查模型设置 */
function ErrorCard({
  entry,
  onRetry
}: {
  entry: Extract<ChatEntry, { type: 'error' }>
  onRetry?: () => void
}) {
  const [showDetail, setShowDetail] = useState(false)
  const openSettings = useAppStore((s) => s.openSettings)
  return (
    <div className="rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-xs">
      <div className="flex items-start gap-2 text-destructive">
        <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
        <div className="min-w-0 flex-1 space-y-1.5">
          <p className="font-medium leading-5 text-destructive">{entry.message}</p>
          {entry.detail && (
            <div>
              <button
                type="button"
                className="flex items-center gap-1 text-[11px] text-destructive/80 hover:underline"
                onClick={() => setShowDetail((v) => !v)}
              >
                <ChevronRight className={cn('size-3 transition-transform', showDetail && 'rotate-90')} />
                {showDetail ? '收起技术详情' : '查看技术详情'}
              </button>
              {showDetail && (
                <pre className="mt-1 max-h-28 overflow-auto whitespace-pre-wrap break-all rounded-md bg-destructive/10 p-2 font-mono text-[11px] leading-4 text-destructive/90">
                  {entry.detail}
                </pre>
              )}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            {onRetry && (
              <Button
                variant="outline"
                size="sm"
                className="h-6 gap-1 border-destructive/30 bg-background px-2 text-[11px] text-foreground hover:bg-muted"
                onClick={onRetry}
              >
                <RotateCcw className="size-3" />
                重试
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              className="h-6 gap-1 px-2 text-[11px] text-muted-foreground hover:text-foreground"
              onClick={() => openSettings('llm')}
            >
              <Settings2 className="size-3" />
              检查模型设置
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}

/** 请示（ask_director）：带倒计时、默认策略与一键选项的卡片，不阻塞直播（docs/07 §8.8.6 ④） */
function AskCard({
  message,
  onAnswer
}: {
  message: DirectorMessage
  onAnswer: (message: DirectorMessage, answer: string) => void
}) {
  // 倒计时自己走秒：放在父组件会每秒把整条时间线都重渲染
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (message.answered || !message.timeoutSec) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [message.answered, message.timeoutSec])
  const remain = message.timeoutSec
    ? Math.max(0, Math.ceil((message.ts + message.timeoutSec * 1000 - now) / 1000))
    : null
  const expired = remain === 0
  const dim = expired || Boolean(message.answered)
  return (
    <div
      className={cn(
        'rounded-2xl rounded-tl-sm border px-3 py-2',
        dim ? 'border-border bg-muted/60' : 'border-primary/30 bg-primary/5'
      )}
    >
      <Markdown text={message.text} />
      {message.defaultAction && (
        <p className="mt-1 text-[12px] text-muted-foreground">没答就按这个走：{message.defaultAction}</p>
      )}
      {remain !== null && !dim && (
        <p className="mt-1 font-mono text-[11px] text-muted-foreground">剩 {remain}s 未答就按默认策略继续</p>
      )}
      {message.answered ? (
        <p className="mt-1.5 text-[12px] text-muted-foreground">已答复：{message.answered}</p>
      ) : expired ? (
        <p className="mt-1.5 text-[12px] text-muted-foreground">
          已过期（超过 {message.timeoutSec}s 未答，按默认策略继续）
        </p>
      ) : (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {(message.options ?? []).map((option) => (
            <Button
              key={option}
              variant="outline"
              size="sm"
              className="h-7 bg-background px-2.5 text-xs"
              onClick={() => onAnswer(message, option)}
            >
              {option}
            </Button>
          ))}
        </div>
      )}
    </div>
  )
}

const TOOL_LABEL: Record<string, string> = {
  // 底稿与场次
  draft_write: '写入新底稿',
  draft_add: '补充底稿',
  draft_edit: '修改底稿',
  draft_list: '查看底稿列表',
  draft_get: '读取底稿全文',
  draft_remove: '删除底稿',
  draft_clear: '清空底稿',
  scene_list: '查看场次编排',
  scene_create: '新增场次',
  scene_update: '更新场次',
  scene_remove: '删除场次',
  scene_reorder: '调整场次顺序',
  scene_advance: '推进到下一场',
  scene_goto: '切换到指定场次',
  // 资料与商品
  knowledge_search: '检索参考资料',
  knowledge_list: '查看资料库',
  knowledge_save: '保存资料条目',
  knowledge_remove: '删除资料条目',
  material_read: '阅读素材全文',
  price_check: '核对商品价格',
  search_knowledge: '查了商品资料',
  check_price: '核对了商品价格',
  // 播报与话术池
  speak: '安排现场播报',
  pool_status: '查看播报队列',
  pool_recent: '回看已播内容',
  pool_revise: '修订未播台词',
  pool_revoke: '撤销队列条目',
  pool_reorder: '调整播报顺序',
  broadcast_control: '执行播控指令',
  inbox_mark: '标记互动动态',
  // 节目、音色与记忆
  program_list: '查看节目列表',
  program_get: '读取节目信息',
  program_save: '保存节目配置',
  program_scaffold: '搭建节目框架',
  program_launch: '启动开播',
  program_produce_audio: '生成节目配音',
  voice_list: '查看声音库',
  voice_get: '查看音色详情',
  voice_update: '更新音色设置',
  voice_analyze_style: '解析参考音频风格',
  viewer_lookup: '查询观众画像',
  viewer_note: '记录观众信息',
  session_history: '查询历史场次',
  stats_query: '查询数据统计',
  web_search: '联网检索信息',
  context_compact: '整理对话上下文',
  // Tool RAG 包装器
  search_tools: '查找可用能力',
  call_tool: '调用工具',
  // 兼容旧名
  edit_draft: '修改了底稿',
  say: '安排了播报',
  insert_next: '安排了插播',
  save_program: '保存了节目',
  save_script: '保存了剧本'
}

/** 识别工具人话名：若为 call_tool 代理调用，尝试从 args 中解析真实子工具名 */
function toolLabel(name: string, args?: string): string {
  if (name === 'call_tool' && args) {
    const m = args.match(/"(?:tool|name)"\s*:\s*"([a-z0-9_]+)"/i) ?? args.match(/\b(?:tool|name)=([a-z0-9_]+)/i)
    if (m?.[1] && TOOL_LABEL[m[1]]) return TOOL_LABEL[m[1]]
  }
  return TOOL_LABEL[name] ?? '执行系统操作'
}

function formatMs(ms?: number): string {
  if (ms === undefined || ms < 0) return ''
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`
}

/** 连续同名工具并成一行，精致柔和折叠胶囊；点开看参数与返回详情 */
function ToolGroup({ items }: { items: Extract<ChatEntry, { type: 'tool' }>[] }) {
  const [open, setOpen] = useState(false)
  const first = items[0]
  const label = toolLabel(first.name, first.args)
  const running = items.some((item) => item.status === 'running')
  const failed = items.some((item) => item.status === 'error')
  return (
    <div className="flex flex-col">
      <button
        type="button"
        className="group -mx-1.5 flex w-[calc(100%+0.75rem)] items-center gap-2 rounded-md px-1.5 py-1 text-left text-muted-foreground transition-colors hover:bg-muted/45 hover:text-foreground"
        onClick={() => setOpen((prev) => !prev)}
      >
        <Wrench className="size-3 shrink-0 opacity-65" />
        <span className="truncate text-[11.5px] font-medium">{label}</span>
        <span className="shrink-0 font-mono text-[10.5px] opacity-60">×{items.length}</span>
        <span className="min-w-0 flex-1" />
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {running ? (
            <Loader2 className="size-3 animate-spin text-primary" />
          ) : failed ? (
            <XCircle className="size-3.5 text-destructive/85" />
          ) : (
            <CheckCircle2 className="size-3.5 text-emerald-600/80" />
          )}
          <ChevronRight className={cn('size-3 opacity-40 transition-transform', open && 'rotate-90')} />
        </span>
      </button>
      {open && (
        <div className="mt-1 ml-1.5 flex flex-col gap-1.5 border-l border-border/70 py-0.5 pl-3">
          {items.map((item) => (
            <div key={item.id} className="flex flex-col gap-0.5 font-mono text-[11px] leading-[17px] text-muted-foreground">
              {item.args && <p className="whitespace-pre-wrap break-all opacity-80">{item.args}</p>}
              {item.result && <p className="whitespace-pre-wrap break-all opacity-60">{item.result}</p>}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/** 单个工具调用：无卡片包裹的极简过程行，默认展示清晰人话，展开看原始参数与返回值 */
function ToolCard({ entry }: { entry: Extract<ChatEntry, { type: 'tool' }> }) {
  const [open, setOpen] = useState(false)
  const dur = formatMs(entry.durationMs)
  return (
    <div className="flex flex-col">
      <button
        type="button"
        className="group -mx-1.5 flex w-[calc(100%+0.75rem)] items-center gap-2 rounded-md px-1.5 py-1 text-left text-muted-foreground transition-colors hover:bg-muted/45 hover:text-foreground"
        onClick={() => setOpen((prev) => !prev)}
      >
        <Wrench className="size-3 shrink-0 opacity-65" />
        <span className="truncate text-[11.5px] font-medium">{toolLabel(entry.name, entry.args)}</span>
        <span className="min-w-0 flex-1" />
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {dur && <span className="font-mono text-[10px] opacity-55">{dur}</span>}
          {entry.status === 'running' ? (
            <Loader2 className="size-3 animate-spin text-primary" />
          ) : entry.status === 'ok' ? (
            <CheckCircle2 className="size-3.5 text-emerald-600/80" />
          ) : (
            <XCircle className="size-3.5 text-destructive/85" />
          )}
          <ChevronRight className={cn('size-3 opacity-40 transition-transform', open && 'rotate-90')} />
        </span>
      </button>
      {open && (
        <div className="mt-1 ml-1.5 flex flex-col gap-1 border-l border-border/70 py-0.5 pl-3 font-mono text-[11px] leading-[17px] text-muted-foreground">
          {entry.args && <p className="whitespace-pre-wrap break-all opacity-80">{entry.args}</p>}
          {entry.result && (
            <p className={cn('whitespace-pre-wrap break-all', entry.status === 'error' ? 'text-destructive' : 'opacity-70')}>
              {entry.result}
            </p>
          )}
        </div>
      )}
    </div>
  )
}

/**
 * 导演对话（docs/07 §8.8 / docs/09 §11）：导演的实时通道，右栏主区（铺满整栏高度）。
 * 时间线照 pi 事件流原样渲染：导演指令（右侧气泡）/ 中间文本（左侧淡色流式）/ 工具卡片 /
 * 最终回复（独立气泡）/ 请示卡片（一键作答）。不做二次抽文本，也没有单独的"汇报"通道。
 * 快速指令（暂停/跳过/恢复）本地解析直接执行，不过 LLM；其余文本 steer 插队给主播。
 * composer 对齐 Codex 桌面版：圆角盒内 附件（回形针）+ 发送；附件以路径形式随指令发给主播。
 */
export function DirectorConsole({
  active,
  onUnread,
  scope = 'writer'
}: {
  active: boolean
  onUnread: () => void
  /** writer = 工作台 AI 编剧；live = 直播台导演（独立会话、独立历史、独立快捷指令） */
  scope?: DirectorScope
}) {
  const agent = useAppStore((s) => s.agent)
  const loopRunning = useAppStore((s) => s.loopRunning)
  /** 会话按项目分开：切项目就换一份对话记录 */
  const projectId = useAppStore((s) => s.config.live.activeProgramId)
  const [entries, setEntries] = useState<ChatEntry[]>([])
  /** 已发出、还没等到导演第一条动静（占位提示用；首条时间线条目落地即清） */
  const [awaiting, setAwaiting] = useState(false)
  const [input, setInput] = useState('')
  const [attachments, setAttachments] = useState<{ name: string; path: string }[]>([])
  /** 最新值镜像（给异步回调读）：在 effect 里同步，不在渲染期写 ref——渲染可能被丢弃/重放 */
  const activeRef = useRef(active)
  const onUnreadRef = useRef(onUnread)
  useEffect(() => {
    activeRef.current = active
    onUnreadRef.current = onUnread
  })
  /** 见过的条目 id：只有首见的那次算未读（流式更新同一 id 不算新消息） */
  const seenRef = useRef(new Set<string>())
  /** 存档恢复出来的条目 id：它们的 ts 是"落库时刻"，不能当开始时间用（思考秒表会算出天文数字） */
  const restoredRef = useRef(new Set<string>())
  /** ?demo 演示模式（仅 dev）：置上之后存档恢复不再合并进来，免得演示条目跟真实历史混在一起 */
  const demoRef = useRef(false)
  /** 最近一条发给导演的指令文本：出错时点「重试」直接重发 */
  const lastSentRef = useRef('')

  const scopeMatches = !agent.scope || agent.scope === scope
  const scopeBusy = Boolean(agent.busy) && scopeMatches
  const writerLockedByLive = scope === 'writer' && agent.live === true

  // 兜底清零 awaiting：避免 LLM 直接失败/停止/切换项目时永远卡在「正在生成回复中…」
  useEffect(() => {
    setAwaiting(false)
  }, [projectId])
  useEffect(() => {
    // 只要本域主进程接手（scopeBusy=true）或明确进入 error/stopped，本地 awaiting 就交权清零
    if (scopeBusy || agent.state === 'error' || agent.state === 'stopped') {
      setAwaiting(false)
    }
  }, [scopeBusy, agent.state])

  /** 时间线顺序追加/按 id 覆盖（text 覆盖全文、tool 更新状态）；时间戳沿用首次那条，避免排序跳动 */
  const upsert = (entry: ChatEntry): void => {
    setEntries((prev) => {
      const index = prev.findIndex((item) => item.id === entry.id)
      if (index < 0) return [...prev.slice(-199), entry]
      const before = prev[index]
      const next = prev.slice()
      if ((entry.type === 'text' || entry.type === 'thinking') && entry.append) {
        // 流式增量：主进程只发新增片段，这里累加（定稿那次是全文，天然对账自愈）
        const merged = {
          ...before,
          ...entry,
          text: (before.type === entry.type ? before.text : '') + entry.text,
          ts: before.ts
        }
        delete merged.append
        next[index] = merged as ChatEntry
        return next
      }
      // 合并而不是替换：工具结束的更新不带 args，整体替换会把参数/结果冲掉
      next[index] = { ...before, ...entry, ts: before.ts } as ChatEntry
      return next
    })
  }

  /** 新条目（首见 id）落地；切走时在「对话」选项卡上累未读 */
  const landed = (id: string): void => {
    const first = !seenRef.current.has(id)
    seenRef.current.add(id)
    if (first && !activeRef.current) onUnreadRef.current()
    // 导演有动静了（思考/文本/工具任一条）就把"正在生成回复中"收掉
    if (first && !id.startsWith('dm-local-')) setAwaiting(false)
  }

  useEffect(() => {
    if (!('api' in window)) return
    let cancelled = false
    // 换项目 = 换一份对话：先清屏再拉这个项目的存档，避免把上一个项目的记录带进来
    seenRef.current = new Set()
    restoredRef.current = new Set()
    setEntries([])
    void window.api.director.timelineList(projectId, scope).then((stored) => {
      if (cancelled || demoRef.current) return
      for (const entry of stored) {
        seenRef.current.add(entry.id)
        restoredRef.current.add(entry.id)
      }
      setEntries([...stored].sort((a, b) => a.ts - b.ts))
    })
    return () => {
      cancelled = true
    }
  }, [projectId, scope])

  // 订阅对话时间线（按 scope 过滤：writer 与 live 彻底隔离）
  useEffect(() => {
    if (!('api' in window)) return
    const offTimeline = window.api.director.onTimeline((event) => {
      if (event.scope && event.scope !== scope) return
      // 压缩成功 → 可见历史整体替换（只剩压缩卡）：有多少记录 = 实际有多长上下文
      if ('type' in event && event.type === 'reset') {
        setEntries(event.entries)
        seenRef.current = new Set(event.entries.map((entry) => entry.id))
        return
      }
      if (!('entry' in event)) return
      const entry = event.entry
      if (entry.type === 'text') {
        upsert({
          type: 'text',
          id: entry.id,
          ts: Date.now(),
          turnId: event.turnId,
          text: entry.text,
          final: entry.final === true,
          append: entry.append === true,
        })
      } else if (entry.type === 'thinking') {
        upsert({
          type: 'thinking',
          id: entry.id,
          ts: Date.now(),
          turnId: event.turnId,
          text: entry.text,
          done: entry.done === true,
          append: entry.append === true,
          durationMs: entry.durationMs,
        })
      } else if (entry.type === 'ask') {
        // 主播请示卡片：与文本/工具同一条单通道
        upsert({ type: 'ask', id: entry.id, ts: entry.message.ts, message: entry.message })
      } else if (entry.type === 'error') {
        setAwaiting(false)
        upsert({
          type: 'error',
          id: entry.id,
          ts: Date.now(),
          turnId: event.turnId,
          message: entry.message,
          detail: entry.detail
        })
      } else {
        upsert({
          type: 'tool',
          id: entry.id,
          ts: Date.now(),
          turnId: event.turnId,
          name: entry.name,
          args: entry.args,
          status: entry.status,
          result: entry.result,
          durationMs: entry.durationMs,
        })
      }
      landed(entry.id)
    })
    return () => {
      offTimeline()
    }
  }, [scope])

  // 请示超时倒计时：到点卡片标过期（主播那边本来就不阻塞，docs/07 §8.8.6 ④）
  // 开发演示：?demo 时塞一组样例条目看布局（仅 dev，不进生产包行为）——纯演示，不与真实历史混排
  useEffect(() => {
    if (!import.meta.env.DEV) return
    if (!new URLSearchParams(window.location.search).has('demo')) return
    demoRef.current = true
    const t0 = Date.now()
    setEntries([
      {
        type: 'director',
        id: 'demo-1',
        ts: t0 - 120000,
        text: '语速放慢一点，多强调 316 不锈钢内胆',
        attachments: [{ name: '保温杯卖点.pdf', path: 'D:/docs/保温杯卖点.pdf' }]
      },
      { type: 'tool', id: 'demo-t1', ts: t0 - 118000, turnId: 'turn-1', name: 'search_knowledge', args: '保温杯 内胆', status: 'ok', result: '商品「316 保温杯」：内胆 316 不锈钢，容量 500ml', durationMs: 240 },
      { type: 'text', id: 'demo-2', ts: t0 - 117000, turnId: 'turn-1', text: '先查一下内胆材质的话术，再调下面几条。', final: false },
      { type: 'tool', id: 'demo-t2', ts: t0 - 116000, turnId: 'turn-1', name: 'revise_next', args: 'count=2', status: 'ok', result: '已改写 2 条未播话术', durationMs: 88 },
      { type: 'text', id: 'demo-3', ts: t0 - 60000, turnId: 'turn-1', text: '收到：接下来两条改成强调 316 不锈钢内胆，语速提示调慢了 10%，预计 30 秒后生效。', final: true },
      { type: 'text', id: 'demo-3b', ts: t0 - 59000, turnId: 'turn-1', text: '（同轮续写：这段也算这一轮的文本，不会再插分隔线。）', final: true },
      { type: 'tool', id: 'demo-s1', ts: t0 - 55000, turnId: 'turn-2', name: 'say', args: '{"text":"诸位欢迎进直播间"}', status: 'ok', result: '已排进队列', durationMs: 31 },
      { type: 'tool', id: 'demo-s2', ts: t0 - 54800, turnId: 'turn-2', name: 'say', args: '{"text":"今天咱们是保温杯专场"}', status: 'ok', result: '已排进队列', durationMs: 8 },
      { type: 'tool', id: 'demo-s3', ts: t0 - 54600, turnId: 'turn-2', name: 'say', args: '{"text":"316 内胆，12 小时保温"}', status: 'ok', result: '已排进队列', durationMs: 5 },
      { type: 'tool', id: 'demo-s4', ts: t0 - 54400, turnId: 'turn-2', name: 'say', args: '{"text":"价格给到位，59 块 9"}', status: 'ok', result: '已排进队列', durationMs: 3 },
      { type: 'text', id: 'demo-4', ts: t0 - 40000, turnId: 'turn-2', text: '第二轮只有这一段文本：中间文本与最终回复都铺满宽度，靠上面的时间分隔线区分是哪一轮。', final: true },
      {
        type: 'ask',
        id: 'demo-4',
        ts: t0 - 15000,
        message: {
          id: 'demo-4',
          ts: t0 - 15000,
          kind: 'ask',
          text: '有观众问能不能刻字，知识库里没有这一条。可以承诺免费刻字吗？',
          options: ['可以承诺', '别承诺，引导私信', '我确认下再回']
        }
      }
    ])
  }, [])

  /**
   * 贴底跟随：列表用 `flex-col-reverse` 逆序渲染（最后一行在 DOM 最前、视觉最底）。
   * 这样 scrollTop=0 天然就是底部——新消息追加、思考过程展开撑高行、流式定稿换富文本，
   * 浏览器都自动保持视口钉在底部，不需要任何 JS 补偿；用户向上翻（scrollTop 变负）时
   * 滚动锚定也天然保住阅读位置。JS 只维护「贴底模式」标志：
   * 只有真实用户动作（滚轮向上、拖到上方）才退出贴底；回到底部附近自动恢复。
   */
  const stickRef = useRef(true)
  const [atBottom, setAtBottom] = useState(true)
  const scrollerRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const el = scrollerRef.current
    if (!el) return
    const onScroll = (): void => {
      // column-reverse：scrollTop 0 = 视觉底部，向上翻为负值
      const dist = -el.scrollTop
      if (dist < 40) stickRef.current = true
      else if (dist > 200) stickRef.current = false
      setAtBottom((prev) => (prev === (dist < 120) ? prev : dist < 120))
    }
    const onWheel = (event: WheelEvent): void => {
      if (event.deltaY < 0) stickRef.current = false
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    el.addEventListener('wheel', onWheel, { passive: true })
    return () => {
      el.removeEventListener('scroll', onScroll)
      el.removeEventListener('wheel', onWheel)
    }
  }, [])

  // 条目变化（新消息/流式追加/恢复历史）时兜底钉一次：column-reverse 下本就近乎免费，
  // 这里防的是个别浏览器在「行高原地变化」时不做滚动锚定
  useEffect(() => {
    const el = scrollerRef.current
    if (!el || !stickRef.current) return
    el.scrollTop = 0
  }, [entries])

  const jumpToBottom = (): void => {
    stickRef.current = true
    setAtBottom(true)
    scrollerRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
  }

  /** 快速指令本地解析（仅直播导演域生效，工作台 AI 编剧输入「继续」是续写稿子、不应误触播控）。命中返回 true。 */
  const runQuickCommand = (text: string): boolean => {
    if (scope !== 'live') return false
    if (/^(暂停|暂停播报|停一下)$/.test(text)) {
      pauseBroadcast()
      // 正在生成/跑工具时连这一轮一起打断，否则「暂停」停不住正在执行的命令
      if (scopeBusy) void window.api.agent.abort()
      toast.message('播报已暂停', {
        description: scopeBusy ? '正在执行的那一步也停了；池里的内容保留，恢复后继续播' : '池里的内容保留，恢复后继续播'
      })
      return true
    }
    if (/^(恢复|继续|恢复播报|继续播报)$/.test(text)) {
      resumeBroadcast()
      return true
    }
    if (/^(跳过|跳过这条|下一条)$/.test(text)) {
      audioEngine.stopCurrent()
      toast.message('已跳过当前播报')
      return true
    }
    return false
  }

  const pickAttachment = async (): Promise<void> => {
    const filePath = await window.api.dialog.pickFile('选择附件', [
      'png', 'jpg', 'jpeg', 'webp', 'gif', 'pdf', 'docx', 'txt', 'md'
    ])
    if (!filePath) return
    setAttachments((prev) => [...prev, { name: filePath.split(/[\\/]/).pop() ?? filePath, path: filePath }])
  }

  const send = (raw: string): void => {
    if (writerLockedByLive) {
      toast.info('直播进行中，请先结束本场再使用工作台 AI 编剧')
      return
    }
    const text = raw.trim()
    const files = attachments
    if (!text && files.length === 0) return
    setInput('')
    setAttachments([])
    const id = `dm-local-${Date.now()}`
    upsert({
      type: 'director',
      id,
      ts: Date.now(),
      text,
      attachments: files.length > 0 ? files : undefined
    })
    landed(id)
    // 本地快速指令直接执行不过 LLM：绝不能先置 awaiting=true，否则永不清零
    if (text && runQuickCommand(text)) return
    if (text) lastSentRef.current = text
    setAwaiting(true)
    // 图片走第三参（main 读成图像内容进会话，模型需开多模态）；其它类型拼 [附件] 文本随指令发
    const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif'])
    const images = files.filter((f) => IMAGE_EXT.has((f.name.split('.').pop() ?? '').toLowerCase()))
    const others = files.filter((f) => !IMAGE_EXT.has((f.name.split('.').pop() ?? '').toLowerCase()))
    const payload =
      others.length > 0 ? `${text}\n${others.map((f) => `[附件] ${f.name}：${f.path}`).join('\n')}`.trim() : text
    // 本地回显的 id 一起发给 main：落库用同一 id，切场/重载恢复时不重复
    // 每轮都带当前写稿参数（语言/形态/风格/收尾）：system prompt 不存这些值，改了语言下一句就生效
    void (async () => {
      try {
        const programId = useAppStore.getState().config.live.activeProgramId
        const session = programId ? await window.api.sessionConfig.latest(programId) : null
        const result = await window.api.director.send(
          payload,
          id,
          images.length > 0 ? images : undefined,
          session
            ? {
                language: session.language,
                instruction: session.instruction,
                contentType: session.contentType,
                endMode: session.endMode
              }
            : undefined,
          scope
        )
        if (!result.ok) {
          setAwaiting(false)
          upsert({
            type: 'error',
            id: `err-local-${Date.now()}`,
            ts: Date.now(),
            turnId: 'local',
            message: result.error || '指令未能送达导演，请检查模型配置'
          })
          toast.error('指令没送达', { description: result.error })
        }
      } catch (error) {
        setAwaiting(false)
        const msg = error instanceof Error ? error.message : String(error)
        upsert({
          type: 'error',
          id: `err-local-${Date.now()}`,
          ts: Date.now(),
          turnId: 'local',
          message: `发送失败：${msg}`
        })
        toast.error('指令发送异常', { description: msg })
      }
    })()
  }

  const retryLast = (): void => {
    const text =
      lastSentRef.current ||
      [...entries].reverse().find((e): e is Extract<ChatEntry, { type: 'director' }> => e.type === 'director')?.text ||
      ''
    if (text) send(text)
  }
  const retryLastRef = useRef(retryLast)
  useEffect(() => {
    retryLastRef.current = retryLast
  })
  const retryLastStable = useCallback(() => retryLastRef.current(), [])

  const answerAsk = (message: DirectorMessage, answer: string): void => {
    upsert({ type: 'ask', id: message.id, ts: message.ts, message: { ...message, answered: answer } })
    send(answer)
  }
  // 传给行级 memo 的引用要稳：不然每次渲染都是新函数，memo 全被击穿。
  // 最新值镜像在 effect 里同步（渲染期写 ref 会被 react-doctor 判 no-ref-current-in-render）
  const answerAskRef = useRef(answerAsk)
  useEffect(() => {
    answerAskRef.current = answerAsk
  })
  const answerAskStable = useCallback((message: DirectorMessage, answer: string) => answerAskRef.current(message, answer), [])

  /** 连续同名工具并成一组（中间夹着文本就断开），避免 say 刷屏 */
  const rows = useMemo(() => {
    const list: (
      | { kind: 'entry'; entry: ChatEntry }
      | { kind: 'tools'; id: string; items: Extract<ChatEntry, { type: 'tool' }>[] }
    )[] = []
    for (const entry of entries) {
      const last = list[list.length - 1]
      if (entry.type === 'tool' && last?.kind === 'tools' && last.items[0].name === entry.name) {
        last.items.push(entry)
        continue
      }
      if (entry.type === 'tool') list.push({ kind: 'tools', id: `group-${entry.id}`, items: [entry] })
      else list.push({ kind: 'entry', entry })
    }
    return list
  }, [entries])

  /** 每行的分隔标记（日期/是否末行）按正序算好，渲染时才逆序——与视觉顺序解耦 */
  const displayRows = useMemo(() => {
    const metas = rows.map((row, index) => {
      const firstEntry = row.kind === 'tools' ? row.items[0] : row.entry
      const prevRow = index > 0 ? rows[index - 1] : undefined
      const prevEntry = prevRow?.kind === 'entry' ? prevRow.entry : prevRow?.items?.[0]
      const dayLabel =
        prevEntry && new Date(prevEntry.ts).toDateString() !== new Date(firstEntry.ts).toDateString()
          ? new Date(firstEntry.ts).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' })
          : undefined
      return { row, dayLabel, isTail: index === rows.length - 1 }
    })
    // column-reverse 列表：渲染顺序与视觉相反（最后一行 DOM 最前）
    return metas.reverse()
  }, [rows])

  /** 渲染一条时间线行（分隔标记由 displayRows 预算好） */
  const renderRow = (meta: {
    row:
      | { kind: 'entry'; entry: ChatEntry }
      | { kind: 'tools'; id: string; items: Extract<ChatEntry, { type: 'tool' }>[] }
    dayLabel?: string
    isTail: boolean
  }): React.ReactNode => {
    const { row, dayLabel, isTail } = meta
    if (row.kind === 'tools') {
      return (
        <>
          <RowHead dayLabel={dayLabel} />
          {row.items.length > 1 ? <ToolGroupMemo items={row.items} /> : <ToolCardMemo entry={row.items[0]} />}
        </>
      )
    }
    return (
      <TimelineLine
        entry={row.entry}
        dayLabel={dayLabel}
        isTail={isTail}
        running={agent.state === 'running' && scopeBusy}
        restored={restoredRef.current.has(row.entry.id)}
        onAnswer={answerAskStable}
        onRetry={retryLastStable}
      />
    )
  }

  const canSend = input.trim().length > 0 || attachments.length > 0

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* 对话时间线：column-reverse 逆序渲染，scrollTop=0 天然钉在底部。
          新消息/流式追加/行高变化都由浏览器自动保底，JS 只管「贴底模式」标志（见 stickRef 注释）。
          时间线上限 200 条，行组件都有 memo，全量渲染负担可控（虚拟化反而引入测量/贴底一串问题，已移除） */}
      {rows.length === 0 ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 text-muted-foreground">
          <Bot className="size-8" strokeWidth={1.25} />
          <p className="px-6 text-center text-xs leading-5">
            {scope === 'live' ? (
              <>
                直播导演已就绪（与写稿会话完全隔离）。
                <br />
                开播后负责自动回应弹幕、控场与临场接话。
              </>
            ) : (
              <>
                AI 编剧已就绪（与直播会话完全隔离）。
                <br />
                告诉我主题、风格或改稿意见，结果会实时同步到文稿区。
              </>
            )}
          </p>
        </div>
      ) : (
        <div ref={scrollerRef} className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto pt-2">
          {/* 生成中占位在 DOM 最前 = 视觉最底（紧挨最新一行） */}
          {(awaiting || scopeBusy) && (
            <div className="flex items-center gap-2 px-4 pt-1 pb-3 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/20 bg-primary/[0.06] px-2.5 py-1 text-[11.5px] text-primary">
                <Loader2 className="size-3 animate-spin" />
                正在思考与组织回复…
              </span>
            </div>
          )}
          {displayRows.map((meta) => (
            <div
              key={meta.row.kind === 'tools' ? meta.row.id : meta.row.entry.id}
              // 每行包一层 flex 列容器：导演消息靠 self-end 右对齐
              className={cn(
                'flex shrink-0 flex-col px-3.5',
                meta.row.kind === 'tools' || (meta.row.kind === 'entry' && meta.row.entry.type === 'thinking')
                  ? 'pb-1.5'
                  : 'pb-3'
              )}
            >
              {renderRow(meta)}
            </div>
          ))}
        </div>
      )}

      {/* 用户往上翻着看历史时，新内容不抢滚动条，给一个回到底部的入口 */}
      {!atBottom && (
        <div className="flex shrink-0 justify-center px-3 pb-1.5">
          <Button variant="secondary" size="sm" className="h-6 rounded-full px-3 text-[11px] shadow-xs" onClick={jumpToBottom}>
            ↓ 回到最新消息
          </Button>
        </div>
      )}

      {/* 底部输入区：轻盈快捷胶囊 + 悬浮圆角输入卡片 */}
      <div className="shrink-0 space-y-2 border-t border-border/60 bg-background/95 px-3 pt-2.5 pb-3">
        {/* 按会话域展示专属快捷指令胶囊 */}
        <div className="flex gap-1.5 overflow-x-auto pb-0.5">
          {scope === 'live' ? (
            <>
              <button
                type="button"
                className="h-6 shrink-0 rounded-full border border-border/70 bg-background px-2.5 text-[11px] text-muted-foreground transition-colors hover:border-primary/40 hover:bg-primary/[0.04] hover:text-foreground"
                onClick={() => send(loopRunning ? '暂停' : '继续')}
              >
                {loopRunning ? '暂停' : '继续'}
              </button>
              <button
                type="button"
                className="h-6 shrink-0 rounded-full border border-border/70 bg-background px-2.5 text-[11px] text-muted-foreground transition-colors hover:border-primary/40 hover:bg-primary/[0.04] hover:text-foreground"
                onClick={() => send('跳过')}
              >
                跳过这条
              </button>
              <button
                type="button"
                className="h-6 shrink-0 rounded-full border border-border/70 bg-background px-2.5 text-[11px] text-muted-foreground transition-colors hover:border-primary/40 hover:bg-primary/[0.04] hover:text-foreground"
                onClick={() => send('汇报一下当前直播状态')}
              >
                汇报状态
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={writerLockedByLive}
                className="h-6 shrink-0 rounded-full border border-border/70 bg-background px-2.5 text-[11px] text-muted-foreground transition-colors hover:border-primary/40 hover:bg-primary/[0.04] hover:text-foreground disabled:opacity-45"
                onClick={() => send('把现有稿子整体改得更像真人口语，去掉书面腔')}
              >
                更像真人口语
              </button>
              <button
                type="button"
                disabled={writerLockedByLive}
                className="h-6 shrink-0 rounded-full border border-border/70 bg-background px-2.5 text-[11px] text-muted-foreground transition-colors hover:border-primary/40 hover:bg-primary/[0.04] hover:text-foreground disabled:opacity-45"
                onClick={() => send('帮我精简一下字数，把节奏拉紧凑一点')}
              >
                精简节奏
              </button>
              <button
                type="button"
                disabled={writerLockedByLive}
                className="h-6 shrink-0 rounded-full border border-border/70 bg-background px-2.5 text-[11px] text-muted-foreground transition-colors hover:border-destructive/35 hover:bg-destructive/[0.04] hover:text-destructive disabled:opacity-45"
                onClick={() => send('/clear')}
              >
                清空对话
              </button>
            </>
          )}
        </div>

        {/* composer：悬浮圆角卡片 + 焦点高光 */}
        <div className="rounded-2xl border border-border/80 bg-card px-3 pt-2.5 pb-2 shadow-2xs transition-all focus-within:border-primary/45 focus-within:ring-2 focus-within:ring-primary/10">
          {attachments.length > 0 && (
            <div className="mb-1.5 flex flex-wrap gap-1.5">
              {attachments.map((file) => (
                <span
                  key={file.path}
                  className="flex items-center gap-1 rounded-full border bg-muted/50 px-2 py-0.5 text-[11px]"
                  title={file.path}
                >
                  <Paperclip className="size-3 shrink-0 text-muted-foreground" />
                  <span className="max-w-36 truncate">{file.name}</span>
                  <button
                    type="button"
                    className="text-muted-foreground hover:text-foreground"
                    aria-label={`移除附件 ${file.name}`}
                    title="移除这个附件"
                    onClick={() => setAttachments((prev) => prev.filter((f) => f.path !== file.path))}
                  >
                    <X className="size-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
          <textarea
            value={input}
            disabled={writerLockedByLive}
            onChange={(e) => setInput(e.target.value)}
            rows={2}
            placeholder={
              writerLockedByLive
                ? '直播进行中，请先结束本场再使用工作台 AI 编剧…'
                : scope === 'live'
                  ? '给直播导演发一条现场指令…'
                  : '告诉 AI 编剧怎么写稿或改稿…'
            }
            className="max-h-32 w-full resize-none bg-transparent text-[13px] leading-5 outline-none placeholder:text-muted-foreground/70 disabled:opacity-60"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                send(input)
              }
            }}
          />
          <div className="mt-1 flex items-center gap-1">
            <Button
              variant="ghost"
              size="icon-sm"
              className="size-7 rounded-lg text-muted-foreground hover:text-foreground"
              disabled={writerLockedByLive}
              onClick={() => void pickAttachment()}
              title="添加附件"
            >
              <Paperclip className="size-3.5" />
            </Button>
            <div className="ml-auto flex items-center gap-1.5">
              {scopeMatches && <ContextMeter tokens={agent.contextTokens} window={agent.contextWindow} />}
              {scopeBusy || awaiting ? (
                <Button
                  size="icon-sm"
                  variant="destructive"
                  className="size-7 rounded-xl"
                  onClick={() => {
                    setAwaiting(false)
                    void window.api.agent.abort()
                  }}
                  title="停止这一轮生成（会话保留，可继续对话）"
                >
                  <Square className="size-3 fill-current" />
                </Button>
              ) : (
                <Button
                  size="icon-sm"
                  className="size-7 rounded-xl shadow-2xs"
                  disabled={!canSend || writerLockedByLive}
                  onClick={() => send(input)}
                  title="发送（Enter）"
                >
                  <SendHorizontal className="size-3.5" />
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}


/** 上下文仪表：只显示圆环，悬停浮出「导演的短期记忆已用 Z%」，涨近上限变色 */
function ContextMeter({ tokens, window: contextWindow }: { tokens?: number; window?: number }) {
  if (!tokens || !contextWindow) return null
  const ratio = Math.min(1, tokens / contextWindow)
  const color = ratio > 0.85 ? 'text-red-500' : ratio > 0.65 ? 'text-amber-500' : 'text-emerald-500'
  // 环形进度：r=7 的圆，周长 ≈ 43.98，dasharray 按比例填充
  const r = 7
  const circumference = 2 * Math.PI * r
  return (
    <div className="group relative flex items-center pr-1">
      <div className="pointer-events-none absolute -top-8 right-0 whitespace-nowrap rounded-md bg-foreground px-2 py-1 text-[10px] text-background opacity-0 shadow-md transition-opacity group-hover:opacity-100">
        导演的短期记忆已用 {Math.round(ratio * 100)}%，快满时会自动整理
      </div>
      <svg viewBox="0 0 18 18" className={`size-4.5 -rotate-90 ${color}`}>
        <circle cx="9" cy="9" r={r} fill="none" stroke="currentColor" strokeOpacity="0.2" strokeWidth="2.5" />
        <circle
          cx="9"
          cy="9"
          r={r}
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeDasharray={`${(circumference * ratio).toFixed(2)} ${circumference.toFixed(2)}`}
        />
      </svg>
    </div>
  )
}

/** 思考过程条目：默认折叠（用户手动展开）；思考中显示「思考中… Ns」计时，写完收成「思考过程 · Ns」 */
function ThinkingBlock({
  entry,
  restored,
  isTail
}: {
  entry: Extract<ChatEntry, { type: 'thinking' }>
  /** 本次会话之前就存在于存档里的（恢复出来的）：它的 ts 不是"开始时刻"，不能拿来跑实时秒表 */
  restored: boolean
  /** 只有时间线上最后一行可能在"正在思考"：被别的条目顶下去，说明这段思考早结束了 */
  isTail: boolean
}) {
  const [open, setOpen] = useState(false)
  const [now, setNow] = useState(Date.now())
  /** 秒数只在两种情况下定下来：主进程给的 durationMs，或本会话里看着它写完的那一刻 */
  const [frozenSec, setFrozenSec] = useState<number | null>(null)
  const live = !entry.done && !restored && isTail
  useEffect(() => {
    if (!live) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [live])
  useEffect(() => {
    if (frozenSec !== null) return
    // 权威时长优先（主进程按 startedAt 算的）
    if (entry.durationMs !== undefined) {
      setFrozenSec(Math.max(0, Math.round(entry.durationMs / 1000)))
      return
    }
    // 兜底：本会话里看着它写完（ts 是本会话首见时刻，可信）——
    // 恢复出来的旧条目没有可信起点，就不给数字，只显示「思考过程」
    if (entry.done && !restored) setFrozenSec(Math.max(0, Math.round((Date.now() - entry.ts) / 1000)))
  }, [entry.done, entry.durationMs, entry.ts, frozenSec, restored])
  const sec: number | null = frozenSec ?? (live ? Math.max(0, Math.round((now - entry.ts) / 1000)) : null)
  return (
    <div className="flex flex-col">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="-mx-1.5 inline-flex w-fit items-center gap-1.5 rounded-md px-1.5 py-0.5 text-[11.5px] text-muted-foreground transition-colors hover:bg-muted/45 hover:text-foreground"
      >
        <Brain className={cn('size-3.5 shrink-0 opacity-75', !entry.done && 'animate-pulse text-primary opacity-100')} />
        <span>
          {sec === null
            ? '思考过程'
            : entry.done
              ? `思考过程${sec > 0 ? ` · ${sec}s` : ''}`
              : `思考中… ${sec}s`}
        </span>
        <ChevronRight className={cn('size-3 opacity-45 transition-transform', open && 'rotate-90')} />
      </button>
      {open && (
        <p className="mt-1 ml-1.5 whitespace-pre-wrap border-l border-primary/30 py-0.5 pl-3 text-[11.5px] leading-[1.6] text-muted-foreground/85">
          {entry.text}
          {!entry.done && (
            <span className="ml-0.5 inline-block h-3 w-1.5 animate-pulse rounded-sm bg-primary/45 align-middle" />
          )}
        </p>
      )}
    </div>
  )
}


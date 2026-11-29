import { Type } from 'typebox'
import { Value } from 'typebox/value'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import type { ToolCtx, ToolDef, ToolCaller, ToolRisk } from './types'
import { programTools, sceneTools } from './programTools'
import { draftTools, sessionTools, statsTools } from './draftTools'
import { speechTools, agentTools, triggerTools, connectorTools, eventsTools } from './liveTools'
import { knowledgeTools, voiceTools } from './assetTools'
import { fsTools, webTools, shellTools } from './systemTools'
import { recordTools } from './recordTools'

/**
 * 内置导演的高频常驻核心工具：始终直挂上下文（零检索延迟、静态不变保 Prompt Cache）。
 * 其余所有工具同样保持全部激活，不塞进初始上下文，通过 search_tools 检索后由 call_tool 直接调用。
 */
const CORE_AGENT_TOOL_NAMES = new Set<string>([
  // 写稿与编排
  'draft_list',
  'draft_get',
  'draft_write',
  'draft_edit',
  'scene_list',
  'scene_create',
  // 知识与事实护栏
  'knowledge_search',
  'material_read',
  'price_check',
  // 播报与互动核心
  'speak',
  'pool_status',
  'broadcast_control',
  'inbox_mark',
  'scene_advance',
  // 人机协同
  'ask_director'
])

/** 直播/播客业务同义词扩展表：让中文意图检索能稳定召回目标工具 */
const DOMAIN_SYNONYMS: Record<string, string[]> = {
  克隆: ['voice_clone_start', 'voice', '复刻', '音色', '声音'],
  复刻: ['voice_clone_start', 'voice_analyze_style', 'voice_transcribe', '克隆', '音色', '风格'],
  音色: ['voice', 'voice_list', 'voice_get', 'voice_update', 'voice_delete', 'voice_clone_start'],
  风格: ['voice_analyze_style', 'voice_update', '语气', '演法', '复刻'],
  转写: ['voice_transcribe', '听写', '音频', '原文'],
  校准: ['voice_calibrate', 'ab', '相似', '音色'],
  清空: ['draft_clear', 'program_clear_content', 'broadcast_control', '删除', '重来'],
  删稿: ['draft_remove', 'draft_clear', '删除', '底稿'],
  补稿: ['draft_add', '底稿'],
  跳场: ['scene_goto', '场景', '跳转'],
  排序: ['scene_reorder', 'pool_reorder', '顺序'],
  节目: ['program_list', 'program_get', 'program_save', 'program_activate', '剧本'],
  开播: ['program_launch', 'program_preflight', '预检', '启动'],
  预检: ['program_preflight', '检查'],
  合成: ['program_produce_audio', 'program_audio_progress', '配音', '音频'],
  导出: ['program_export', 'session_export', '音频'],
  推流: ['stream_start', 'rtmp', 'emergency_stop', '急停', '停播'],
  急停: ['emergency_stop', '停播', '暂停'],
  未播: ['pool_revise', 'pool_revoke', 'pool_reorder', 'pool_recent', '队列', '修订', '撤回'],
  修订: ['pool_revise', '改稿'],
  撤回: ['pool_revoke', '取消'],
  联网: ['web_search', 'curl', '搜索', '网页', '网络'],
  搜索: ['web_search', 'knowledge_search', '查资料'],
  抓取: ['curl', 'http', '下载', '网页'],
  商品: ['knowledge_save', 'knowledge_list', 'knowledge_remove', 'product_sync', '抖音'],
  同步: ['product_sync', 'connector_list', 'connector_call', '连接器'],
  连接器: ['connector_list', 'connector_call', 'connector_restart'],
  观众: ['viewer_lookup', 'viewer_note', '画像', '老粉'],
  触发器: ['trigger_list', 'trigger_get', 'trigger_set', '自动响应'],
  场次: ['session_history', 'session_export', 'session_delete', '复盘'],
  统计: ['stats_query', '数据', '用量', '热词'],
  状态: ['status', 'pool_status', '健康', '排查'],
  录屏: ['screen_record', 'screen_capture', '截屏', '截图'],
  截屏: ['screen_capture', '截图'],
  界面: ['ui_show', '切页', '页面'],
  文件: ['read', 'write', 'edit', '读取', '写入', '修改'],
  命令: ['bash', 'shell', '脚本', '终端']
}

/** 切分中英文检索词元（英文单词 + 中文双字切片 + 单字兜底） */
function tokenize(raw: string): string[] {
  const lower = raw.toLowerCase().trim()
  if (!lower) return []
  const tokens = new Set<string>()
  for (const word of lower.match(/[a-z0-9_]+/g) ?? []) {
    if (word.length >= 2) tokens.add(word)
    for (const part of word.split('_')) {
      if (part.length >= 2) tokens.add(part)
    }
  }
  const cjkRuns = lower.match(/[\u3400-\u9fff]+/g) ?? []
  for (const run of cjkRuns) {
    if (run.length <= 4) tokens.add(run)
    for (let i = 0; i < run.length - 1; i++) {
      tokens.add(run.slice(i, i + 2))
    }
    if (run.length === 1) tokens.add(run)
  }
  // 业务同义词扩展
  for (const [key, extras] of Object.entries(DOMAIN_SYNONYMS)) {
    if (lower.includes(key)) {
      for (const extra of extras) tokens.add(extra.toLowerCase())
    }
  }
  return [...tokens]
}

/** 从 TypeBox JSON Schema 提取紧凑可读的参数摘要，方便模型直接构造 call_tool.args */
function compactParamSpec(schema: ToolDef['parameters']): string {
  const root = schema as unknown as {
    properties?: Record<string, { type?: string; description?: string; anyOf?: { const?: string; type?: string }[] }>
    required?: string[]
  }
  const props = root?.properties ?? {}
  const entries = Object.entries(props)
  if (entries.length === 0) return '参数：无（传 {}）'
  const required = new Set(root?.required ?? [])
  const lines = entries.map(([key, def]) => {
    const req = required.has(key) ? '必填' : '可选'
    const enumVals = Array.isArray(def.anyOf)
      ? def.anyOf.map((item) => item.const).filter(Boolean)
      : []
    const typeLabel = enumVals.length > 0 ? enumVals.join('|') : (def.type ?? 'any')
    const desc = (def.description ?? '').trim()
    return `  - ${key} (${req}, ${typeLabel})${desc ? `：${desc}` : ''}`
  })
  return `参数：\n${lines.join('\n')}`
}

interface IndexedTool {
  def: ToolDef
  nameLower: string
  domainLower: string
  labelLower: string
  haystack: string
}

function buildIndex(tools: ToolDef[]): IndexedTool[] {
  return tools.map((def) => {
    const paramText = compactParamSpec(def.parameters)
    return {
      def,
      nameLower: def.name.toLowerCase(),
      domainLower: def.domain.toLowerCase(),
      labelLower: def.label.toLowerCase(),
      haystack: `${def.name} ${def.label} ${def.domain} ${def.description} ${paramText}`.toLowerCase()
    }
  })
}

function scoreTool(entry: IndexedTool, rawQuery: string, tokens: string[]): number {
  const q = rawQuery.toLowerCase().trim()
  let score = 0
  if (q && entry.nameLower === q) score += 100
  else if (q && entry.nameLower.includes(q)) score += 45
  if (q && entry.labelLower.includes(q)) score += 35
  if (q && entry.domainLower === q) score += 30
  for (const tok of tokens) {
    if (entry.nameLower === tok) score += 28
    else if (entry.nameLower.includes(tok)) score += 14
    if (entry.labelLower.includes(tok)) score += 12
    if (entry.domainLower === tok) score += 10
    if (entry.haystack.includes(tok)) score += 4
  }
  return score
}

function formatSchemaErrors(schema: ToolDef['parameters'], value: unknown): string | null {
  const errors = [...Value.Errors(schema, value)]
  if (errors.length === 0) return null
  return errors
    .slice(0, 5)
    .map((issue) => `${issue.instancePath.replace(/^\//, '').replace(/\//g, '.') || '(根)'}: ${issue.message}`)
    .join('\n')
}

/**
 * 构建 Tool RAG 元工具（search_tools + call_tool）：
 * - 全部工具始终保持激活、随时可直接经 call_tool 调用（无需动态激活步骤）；
 * - 初始上下文只放高频核心工具 + 这两个元工具，显著降低上下文噪声与 token 占用。
 */
function createRagMetaTools(allTools: ToolDef[], ctx: ToolCtx): AgentTool[] {
  const index = buildIndex(allTools)
  const byName = new Map(allTools.map((tool) => [tool.name, tool]))
  const domains = [...new Set(allTools.map((tool) => tool.domain))]

  const searchTool: AgentTool = {
    name: 'search_tools',
    label: '检索扩展工具',
    description:
      '按意图、关键词或领域（domain）检索全部可用工具的名称、说明与参数结构。' +
      '系统全部工具均已激活，搜到后直接用 call_tool 传入工具名与参数即可调用（无需再激活）。' +
      `可用领域：${domains.join(' / ')}。`,
    parameters: Type.Object({
      query: Type.Optional(
        Type.String({
          description: '中文或英文意图/关键词，如「克隆音色」「提取音频风格」「清空底稿」「联网搜索」「导出音频」「推流」；传 "*" 可浏览列表'
        })
      ),
      domain: Type.Optional(
        Type.String({
          description: `按领域过滤（可选）：${domains.join(' / ')}`
        })
      ),
      limit: Type.Optional(Type.Number({ description: '最多返回条数（1~12，默认 6）' }))
    }),
    execute: async (_id: string, rawParams: unknown) => {
      const params = (rawParams ?? {}) as { query?: string; domain?: string; limit?: number }
      const query = (params.query ?? '').trim()
      const domain = (params.domain ?? '').trim().toLowerCase()
      const limit = Math.max(1, Math.min(12, Math.floor(Number(params.limit) || 6)))

      let pool = domain ? index.filter((item) => item.domainLower === domain) : index
      if (domain && pool.length === 0) {
        return {
          content: [{ type: 'text' as const, text: `没有领域「${domain}」。可用领域：${domains.join('、')}` }],
          details: {}
        }
      }

      let matched: IndexedTool[]
      if (!query || query === '*') {
        matched = pool.slice(0, limit)
      } else {
        const tokens = tokenize(query)
        matched = pool
          .map((item) => ({ item, score: scoreTool(item, query, tokens) }))
          .filter((row) => row.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, limit)
          .map((row) => row.item)
      }

      if (matched.length === 0) {
        return {
          content: [
            {
              type: 'text' as const,
              text: `未找到与「${query}」匹配的工具。可换更短的关键词重试，或按 domain 浏览：${domains.join(' / ')}`
            }
          ],
          details: {}
        }
      }

      const body = matched
        .map((entry, idx) => {
          const coreTag = CORE_AGENT_TOOL_NAMES.has(entry.def.name) ? '（核心直调）' : '（通过 call_tool 调用）'
          return (
            `${idx + 1}. ${entry.def.name}｜${entry.def.label} [${entry.def.domain}] ${coreTag}\n` +
            `说明：${entry.def.description}\n` +
            `${compactParamSpec(entry.def.parameters)}`
          )
        })
        .join('\n\n')

      return {
        content: [
          {
            type: 'text' as const,
            text: `找到 ${matched.length} 个可用工具（全部已激活，可直接用 call_tool 调用）：\n\n${body}`
          }
        ],
        details: {}
      }
    }
  } as AgentTool

  const callToolProxy: AgentTool = {
    name: 'call_tool',
    label: '调用扩展工具',
    description:
      '直接调用系统里的任意已激活工具（先用 search_tools 确认工具名与参数，若已熟知名称与参数可直接调用）。' +
      '参数校验不通过时会返回具体缺少或错误的字段提示。',
    parameters: Type.Object({
      name: Type.String({ description: '目标工具名（如 voice_analyze_style、draft_clear、web_search）' }),
      args: Type.Optional(
        Type.Record(Type.String(), Type.Unknown(), {
          description: '传给目标工具的参数对象（无参数传 {}）'
        })
      )
    }),
    execute: async (_id: string, rawParams: unknown) => {
      const params = (rawParams ?? {}) as { name?: string; args?: Record<string, unknown> }
      const name = String(params.name ?? '').trim()
      if (!name) {
        return {
          content: [{ type: 'text' as const, text: '请传目标工具名 name（不确定先调 search_tools 查）' }],
          details: {}
        }
      }
      if (name === 'search_tools' || name === 'call_tool') {
        return {
          content: [{ type: 'text' as const, text: `${name} 是内置元工具，直接调用即可，无需嵌套 call_tool` }],
          details: {}
        }
      }
      const target = byName.get(name)
      if (!target) {
        const hints = index
          .map((item) => ({ name: item.def.name, score: scoreTool(item, name, tokenize(name)) }))
          .filter((r) => r.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, 4)
          .map((r) => r.name)
        return {
          content: [
            {
              type: 'text' as const,
              text: `未找到工具「${name}」${hints.length > 0 ? `，你是想找：${hints.join(' / ')}？` : '。请先用 search_tools 查准确名称'}`
            }
          ],
          details: {}
        }
      }
      const args = params.args && typeof params.args === 'object' ? params.args : {}
      const bad = formatSchemaErrors(target.parameters, args)
      if (bad) {
        return {
          content: [
            {
              type: 'text' as const,
              text: `调用 ${name} 参数不对：\n${bad}\n\n${compactParamSpec(target.parameters)}`
            }
          ],
          details: {}
        }
      }
      try {
        const text = await target.handler(ctx, args as never)
        return { content: [{ type: 'text' as const, text }], details: {} }
      } catch (error) {
        return {
          content: [
            {
              type: 'text' as const,
              text: `操作被拒绝：${error instanceof Error ? error.message : String(error)}`
            }
          ],
          details: {}
        }
      }
    }
  } as AgentTool

  return [searchTool, callToolProxy]
}

/**
 * 工具目录：唯一事实源。内置 agent 的 function-calling、MCP 的 tools/list、CLI 的 schema
 * 全从这里生成。新增工具 = 往对应域文件里加一个 defineTool。
 */
const ALL_TOOLS: ToolDef[] = [
  ...speechTools,
  ...draftTools,
  ...sceneTools,
  ...programTools,
  ...voiceTools,
  ...triggerTools,
  ...knowledgeTools,
  ...connectorTools,
  ...webTools,
  ...sessionTools,
  ...statsTools,
  ...agentTools,
  ...eventsTools,
  ...fsTools,
  ...shellTools,
  ...recordTools
]

function toolsForAgent(): ToolDef[] {
  return ALL_TOOLS.filter((tool) => tool.expose.agent)
}

function toolsForMcp(): ToolDef[] {
  return ALL_TOOLS.filter((tool) => tool.expose.mcp)
}

function findTool(name: string, caller: ToolCaller): ToolDef {
  const pool = caller === 'agent' ? toolsForAgent() : toolsForMcp()
  const tool = pool.find((item) => item.name === name)
  if (!tool) throw new Error(`未知工具: ${name}。先调 tools 看可用清单`)
  return tool
}

// ---------- 内置 agent 出口：包成 pi-agent-core 的 AgentTool ----------

function toAgentTool(def: ToolDef, ctx: ToolCtx): AgentTool {
  return {
    name: def.name,
    label: def.label,
    description: def.description,
    parameters: def.parameters,
    execute: async (_id: string, params: unknown) => {
      try {
        const text = await def.handler(ctx, params as never)
        return { content: [{ type: 'text' as const, text }], details: {} }
      } catch (error) {
        // 池/护栏错误如实告诉主播，让它换策略而不是崩溃
        return {
          content: [{ type: 'text' as const, text: `操作被拒绝：${error instanceof Error ? error.message : String(error)}` }],
          details: {}
        }
      }
    }
  } as AgentTool
}

/**
 * Tool RAG 模式（内置导演默认入口）：
 * 全部可用工具保持激活，不全部塞进上下文；只直挂高频核心工具 + search_tools + call_tool，
 * 显著降低上下文 token 占用，同时保持工具表静态不变以命中 LLM Prompt Cache。
 */
export function buildAgentRagTools(ctx: ToolCtx, excludeNames?: ReadonlySet<string>): AgentTool[] {
  const active = excludeNames?.size
    ? toolsForAgent().filter((def) => !excludeNames.has(def.name))
    : toolsForAgent()
  const core = active.filter((def) => CORE_AGENT_TOOL_NAMES.has(def.name)).map((def) => toAgentTool(def, ctx))
  return [...core, ...createRagMetaTools(active, ctx)]
}

// ---------- MCP / CLI 出口：JSON Schema 直出（TypeBox schema 本身就是 JSON Schema） ----------

export interface McpToolInfo {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  annotations?: { readOnlyHint: true }
  risk: ToolRisk
}

export function mcpToolList(): McpToolInfo[] {
  return toolsForMcp().map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.parameters as unknown as Record<string, unknown>,
    ...(tool.risk === 'read' ? { annotations: { readOnlyHint: true as const } } : {}),
    risk: tool.risk
  }))
}

/** 外部入口统一调用：校验参数 → 跑 handler → 错误翻译成 actionable 文案 */
export async function callTool(ctx: ToolCtx, name: string, raw: Record<string, unknown>): Promise<string> {
  const tool = findTool(name, 'external')
  const bad = formatSchemaErrors(tool.parameters, raw ?? {})
  if (bad) throw new Error(`参数不对：\n${bad}\n先看 schema ${name} 确认参数`)
  try {
    return await tool.handler(ctx, (raw ?? {}) as never)
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : String(error))
  }
}

/** CLI 的 tools/schema 文本 */
export function toolsText(): string {
  return JSON.stringify(
    toolsForMcp().map((tool) => ({ name: tool.name, description: tool.description })),
    null,
    2
  )
}

export function schemaText(name?: string): string {
  const list = name ? [findTool(name, 'external')] : toolsForMcp()
  return JSON.stringify(
    list.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.parameters
    })),
    null,
    2
  )
}

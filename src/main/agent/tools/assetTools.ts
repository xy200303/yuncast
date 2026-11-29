import { Type } from 'typebox'
import { ENTRY_KINDS, TTS_PROVIDER_SHORT, type EntryKind, type VoiceRecord } from '../../../shared/types'
import { defineTool, knowledgeScope, askConfirm, type ToolCtx } from './types'
import { randomUUID } from 'node:crypto'
import { copyFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

/**
 * 知识/商品域：知识库检索与条目维护 + 商品价格护栏 + 连接器商品同步。
 * 合并自旧 search_knowledge/save_knowledge_entry/remove_knowledge_entry/sync_products/check_price
 * （MCP 的 JSON 版 knowledge_search 废弃，统一用这份格式化文本输出）。
 */
export const knowledgeTools = [
  defineTool({
    name: 'material_read',
    label: '读素材全文',
    domain: 'knowledge',
    risk: 'read',
    expose: { agent: true, mcp: true },
    description:
      '按 id 或名称读一条素材的全文：正文 + 要点 + FAQ + 它挂的所有附件（文件解析文本 / 链接地址）。' +
      'knowledge_search 只给命中片段，需要把这份资料讲到准确时用它；附件文本会截断，超长只看前 2000 字。' +
      '节目只绑素材条目，附件随条目走——需要就调它，没有附件也不影响。',
    parameters: Type.Object({
      query: Type.String({ description: '素材 id（pd- 开头）或名称（可只给一部分）' })
    }),
    handler: (ctx, params) => {
      const key = params.query.trim()
      const all = ctx.knowledge.listMaterials()
      const found = all.find((item) => item.id === key) ?? all.find((item) => item.name.includes(key))
      if (!found) return `没找到素材「${key}」（用 knowledge_list 看现有条目）`
      const assets = ctx.storage.materialFileList().filter((file) => file.materialId === found.id)
      const lines: string[] = [
        `【${found.name}】类型：${found.kind}${found.kind === 'product' ? `｜价格：¥${found.price}` : ''}`,
        found.content.trim() ? `正文：\n${found.content.trim()}` : '正文：（无）',
        found.sellingPoints.trim() ? `要点：\n${found.sellingPoints.trim()}` : '',
        found.faq.trim() ? `问答/备注：\n${found.faq.trim()}` : ''
      ]
      if (assets.length === 0) {
        lines.push('附件：无')
      } else {
        lines.push(`附件 ${assets.length} 个：`)
        assets.forEach((asset, index) => {
          if (asset.type === 'url') {
            lines.push(`  ${index + 1}. [链接] ${asset.name} ${asset.url ?? ''}`)
            return
          }
          const text = asset.content.trim()
          const body = text ? `${text.slice(0, 2000)}${text.length > 2000 ? '…（截断）' : ''}` : '（未解析出文本）'
          lines.push(`  ${index + 1}. [文件] ${asset.name}：${body}`)
        })
      }
      return lines.filter(Boolean).join('\n')
    }
  }),

  defineTool({
    name: 'knowledge_search',
    label: '查知识库',
    domain: 'knowledge',
    risk: 'read',
    expose: { agent: true, mcp: true },
    description:
      '检索商品资料和知识文件（卖点/FAQ/资料描述）。观众问到商品细节先查再答，不要凭印象编。' +
      '只读无副作用；有节目时只查本节目配置的知识范围。返回编号列表（来源/名称/价格/命中片段），查不到就含糊带过或引导观众看小黄车，别编。',
    parameters: Type.Object({
      query: Type.String({ description: '检索关键词，比如商品名、材质、功效' }),
      limit: Type.Optional(Type.Number({ description: '返回条数，默认 3', default: 3 }))
    }),
    handler: (ctx, params) => {
      const hits = ctx.knowledge.searchKnowledge(params.query, params.limit ?? 3, knowledgeScope(ctx))
      if (hits.length === 0) return '知识库里没有相关内容（限本节目的知识范围），别编，含糊带过或引导观众看小黄车'
      return hits
        .map(
          (hit, i) =>
            `${i + 1}. [${hit.source === 'material' ? '商品' : '资料'}] ${hit.name}` +
            `${hit.price !== undefined ? `（¥${hit.price}）` : ''}\n${hit.snippet}`
        )
        .join('\n')
    }
  }),

  defineTool({
    name: 'knowledge_list',
    label: '列知识库',
    domain: 'knowledge',
    risk: 'read',
    expose: { agent: true, mcp: true },
    description:
      '列出知识库全部条目和资料文件：条目的 id/名称/类型/价格/要点摘要，文件的 id/名称/类型。只读无副作用。' +
      '和 knowledge_search 的区别：search 是按关键词模糊找内容，这个是全量清单——盘点库存、找条目 id（knowledge_save/knowledge_remove 要用 id）、看有哪些资料文件用它。',
    parameters: Type.Object({
      kind: Type.Optional(Type.String({ description: `按类型过滤：${ENTRY_KINDS.join('/')}；不传 = 全部` }))
    }),
    handler: (ctx, params) => {
      const kind = params.kind?.trim()
      if (kind && !ENTRY_KINDS.includes(kind as EntryKind)) return `类型只能是：${ENTRY_KINDS.join(' / ')}`
      const products = ctx.knowledge
        .listMaterials()
        .filter((p) => !kind || p.kind === kind)
        .map((p) => ({
          id: p.id,
          名称: p.name,
          类型: p.kind,
          价格: p.kind === 'product' ? p.price : undefined,
          要点: p.sellingPoints.slice(0, 60) || undefined,
          来源: p.externalId ? '同步' : '手工'
        }))
      const files = ctx.knowledge.listFiles().map((f) => ({ id: f.id, 名称: f.name, 类型: f.kind }))
      if (products.length === 0 && files.length === 0) {
        return '知识库是空的：用 knowledge_save 录条目，或让导演在知识库页上传资料/同步商品'
      }
      return JSON.stringify({ 条目: products, 资料文件: files }, null, 2)
    }
  }),

  defineTool({
    name: 'knowledge_save',
    label: '存知识条目',
    domain: 'knowledge',
    risk: 'write',
    expose: { agent: true, mcp: true },
    description:
      '往知识库写/更新一个条目（商品/书籍/话题/自定义）：观众提到的新商品、导演口头给的新卖点、自己查到的资料。' +
      '副作用：写库。**寻址一律用 knowledgeId**：带 knowledgeId 更新那一条（没传的字段沿用旧值），不带 knowledgeId 新建（名字只是显示，不参与查重）。' +
      '直播里要长期记住的商品信息用它落库，别只记在对话里。返回条目 id；删条目用 knowledge_remove。',
    parameters: Type.Object({
      knowledgeId: Type.Optional(Type.String({ description: '条目 id（knowledge_list/knowledge_search 拿）：更新时必传，不传 = 新建' })),
      name: Type.String({ description: '条目名（商品名/书名/话题名），只用于显示' }),
      kind: Type.Optional(Type.String({ description: `类型：${ENTRY_KINDS.join('/')}（商品默认 product）` })),
      price: Type.Optional(Type.Number({ description: '价格（元），只有商品有意义' })),
      sellingPoints: Type.Optional(Type.String({ description: '要点：商品=卖点；书籍=内容要点；话题=节目要点' })),
      faq: Type.Optional(Type.String({ description: '问答/备注' })),
      content: Type.Optional(Type.String({ description: '正文：文章/讲稿/说明书正文都可以直接放这里（附件和链接另挂）' })),
      author: Type.Optional(Type.String({ description: '作者（书籍类用）' }))
    }),
    handler: (ctx, params) => {
      const kind = (ENTRY_KINDS as readonly string[]).includes(params.kind ?? '') ? (params.kind as EntryKind) : 'product'
      const existing = params.knowledgeId?.trim()
        ? ctx.knowledge.listMaterials().find((p) => p.id === params.knowledgeId!.trim())
        : undefined
      if (params.knowledgeId?.trim() && !existing) return `知识条目 ${params.knowledgeId} 不存在（用 knowledge_list 拿正确的 id）`
      const saved = ctx.knowledge.saveMaterial(
        {
          name: params.name,
          kind,
          price: params.price ?? existing?.price ?? 0,
          sellingPoints: params.sellingPoints ?? existing?.sellingPoints ?? '',
          faq: params.faq ?? existing?.faq ?? '',
          content: params.content ?? existing?.content ?? '',
          externalId: existing?.externalId ?? '',
          meta: {
            ...(existing?.meta ?? {}),
            ...(params.author?.trim() ? { author: params.author.trim() } : {})
          }
        },
        existing?.id
      )
      return `${existing ? '已更新' : '已新建'}知识条目「${saved.name}」（id=${saved.id}，${saved.kind}）${saved.price > 0 ? `，¥${saved.price}` : ''}`
    }
  }),

  defineTool({
    name: 'knowledge_remove',
    label: '删知识条目',
    domain: 'knowledge',
    risk: 'write',
    expose: { agent: true, mcp: true },
    description:
      '按 knowledgeId 删一个知识库条目（过时/下架/录错）。副作用：真删，不可恢复——只有导演明确说删才用。' +
      'knowledgeId 从 knowledge_list / knowledge_search 拿。返回删除结果；条目不存在时如实告知。',
    parameters: Type.Object({
      knowledgeId: Type.String({ description: '条目 id（knowledge_list 拿）' })
    }),
    handler: (ctx, params) => {
      const found = ctx.knowledge.listMaterials().find((p) => p.id === params.knowledgeId.trim())
      if (!found) return `知识库里没有 id=${params.knowledgeId}`
      ctx.knowledge.deleteMaterial(found.id)
      return `已删知识条目：「${found.name}」`
    }
  }),

  defineTool({
    name: 'product_sync',
    label: '同步商品',
    domain: 'knowledge',
    risk: 'write',
    expose: { agent: true, mcp: true },
    description:
      '从抖音商城（连接器）同步商品数据进知识库：拉绑定商品列表，按外部 id 去重更新。' +
      '副作用：批量写知识库。上架/改价/换卖点后用这个拿最新数据；连接器能力先用 connector_list 探测。' +
      '返回新增/更新/总数统计；同步通道没接线时提示走界面。',
    parameters: Type.Object({}),
    handler: async (ctx) => {
      if (!ctx.syncProducts) return '同步通道没接上，让导演在知识库页点「同步商品」'
      const r = await ctx.syncProducts()
      return `同步完成：新增 ${r.added}、更新 ${r.updated}，共 ${r.total} 个商品`
    }
  }),

  defineTool({
    name: 'price_check',
    label: '查价格',
    domain: 'knowledge',
    risk: 'read',
    expose: { agent: true, mcp: true },
    description:
      '查商品价格。硬性规则：直播里报的任何价格/优惠数字必须来自这个工具的返回，查不到就说不确定，绝不许编造。' +
      '只读无副作用；不传商品名返回全部商品价格表。返回「名称：¥价格」列表，查不到时会明说不要报价。',
    parameters: Type.Object({
      product: Type.Optional(Type.String({ description: '商品名（模糊匹配），不传返回全部商品价格表' }))
    }),
    handler: (ctx, params) => {
      const rows = ctx.knowledge.checkPrice(params.product, knowledgeScope(ctx))
      if (rows.length === 0) return '没查到这个商品，价格不确定，不要在直播里报价'
      return rows.map((row) => `${row.name}：¥${row.price}`).join('\n')
    }
  })
]

function voiceStatusLabel(v: VoiceRecord): string {
  if (v.status === 'ready') return '可用'
  if (v.status === 'failed') return `失败（${v.error || '原因未知'}）`
  return '训练中'
}

function voiceRow(ctx: ToolCtx, v: VoiceRecord): Record<string, unknown> {
  return {
    id: v.id,
    voiceId: v.voiceType,
    name: v.name,
    provider: v.provider,
    providerLabel: TTS_PROVIDER_SHORT[v.provider] ?? v.provider,
    model: v.model,
    status: v.status,
    statusLabel: voiceStatusLabel(v),
    cloned: true,
    instruction: v.instruction || undefined,
    connection: ctx.storage.ttsConnectionGet(v.connectionId)?.name ?? `${v.connectionId}（已删除）`,
    error: v.error || undefined,
    updatedAt: v.updatedAt
  }
}

export const voiceTools = [
  defineTool({
    name: 'voice_list',
    label: '音色列表',
    domain: 'voice',
    risk: 'read',
    expose: { agent: true, mcp: true },
    description:
      '列出本地克隆音色库全部音色（不含云端系统音色目录）：id（记录 id，voice_get/voice_update/voice_delete 用）、voiceId（合成标识 voiceType）、名称（speak/draft_write 可直接填名字）、' +
      '服务商、模型、训练状态（training/ready/failed）、风格指令（instruction）、所属接入。返回 JSON 数组。',
    parameters: Type.Object({}),
    handler: (ctx) => {
      const svc = ctx.voices
      if (!svc) return '音色服务还没初始化'
      const list = svc.list()
      if (list.length === 0) return '音色库是空的：音色由导演在音色库页录制/克隆（或用 voice_clone_start 发起克隆）'
      return JSON.stringify(list.map((v) => voiceRow(ctx, v)), null, 2)
    }
  }),

  defineTool({
    name: 'voice_get',
    label: '看音色',
    domain: 'voice',
    risk: 'read',
    expose: { agent: true, mcp: true },
    description:
      '看一个音色的完整信息和引用关系：最近哪些本场配置把它当主播嗓子、多少条底稿用它、未播队列里有没有它。' +
      '删音色（voice_delete）前必须先查这个。voiceId 参数传音色库记录 id（voice_list 的 id 字段）。',
    parameters: Type.Object({
      voiceId: Type.String({ description: '音色库记录 id（voice_list 返回的 id 字段，不是合成标识 voiceId）' })
    }),
    handler: (ctx, params) => {
      const svc = ctx.voices
      if (!svc) return '音色服务还没初始化'
      const voice = svc.list().find((v) => v.id === params.voiceId.trim())
      if (!voice) return `音色 ${params.voiceId} 不存在（用 voice_list 拿正确的 id）`
      const usage = svc.usage(voice.id)
      const queueRefs = voice.voiceType
        ? ctx.pool.snapshot().items.filter((i) => i.voiceId === voice.voiceType).length
        : 0
      return JSON.stringify(
        {
          ...voiceRow(ctx, voice),
          音色标识: voice.voiceType || '（训练未完成，还没有标识）',
          授权时间: voice.authorizedAt ? new Date(voice.authorizedAt).toLocaleString() : '（未记录）',
          引用: {
            最近的本场配置: usage.sessions.map((s) => `${s.programName}@${new Date(s.at).toLocaleDateString()}`),
            底稿条目数: usage.draftUnitCount,
            底稿示例: usage.draftUnitSamples.map((s) => `「${s.programName}」${s.text.slice(0, 40)}`),
            未播队列条目数: queueRefs
          }
        },
        null,
        2
      )
    }
  }),

  defineTool({
    name: 'voice_update',
    label: '改音色',
    domain: 'voice',
    risk: 'write',
    expose: { agent: true, mcp: true },
    description:
      '改音色的显示名和/或风格指令（instruction：≤100 字的自然语言演法底色，如「年轻活泼的女性，语速较快，带货场景」）。' +
      '风格指令生效范围：阿里云百炼支持 instruction 的模型、火山 Seed-TTS 3.0 / 声音复刻 3.0 / Seed-TTS 2.0（仅火山声音复刻 2.0 不支持，写了也不发）。' +
      '只影响之后的新合成（已合成的音频不动）；节目级/agent 逐条指定的指令优先级更高。name 和 instruction 至少传一个。voiceId 传音色库记录 id（voice_list 的 id 字段）。',
    parameters: Type.Object({
      voiceId: Type.String({ description: '音色库记录 id（voice_list 的 id 字段）' }),
      name: Type.Optional(Type.String({ description: '新显示名' })),
      instruction: Type.Optional(
        Type.String({ description: '风格指令（≤100 字；传空字符串 = 清除）' })
      )
    }),
    handler: (ctx, params) => {
      const svc = ctx.voices
      if (!svc) return '音色服务还没初始化'
      const patch: { name?: string; instruction?: string } = {}
      if (params.name !== undefined) patch.name = params.name
      if (params.instruction !== undefined) patch.instruction = params.instruction
      if (Object.keys(patch).length === 0) return 'name 和 instruction 至少传一个'
      const result = svc.update(params.voiceId, patch)
      if (!result.ok) return `改音色失败：${result.error}`
      const changed = [
        patch.name !== undefined ? `名字→「${patch.name.trim()}」` : null,
        patch.instruction !== undefined
          ? patch.instruction.trim()
            ? `风格指令→「${patch.instruction.trim()}」`
            : '风格指令已清除'
          : null
      ].filter(Boolean)
      return `已更新音色：${changed.join('，')}（对之后的新合成生效）`
    }
  }),

  defineTool({
    name: 'voice_delete',
    label: '删音色',
    domain: 'voice',
    risk: 'danger',
    expose: { agent: true, mcp: true },
    description:
      '从音色库删除一个音色（登记删除，不可恢复；已生成的音频文件保留，后续合成需重选音色）。' +
      '被本场配置/未播队列引用的音色删不了——返回值会列出谁在引用、先怎么解。删之前先用 voice_get 看引用。' +
      '内置主播第一次调用不传 confirmed：向导演发确认卡；确认后带 confirmed=true 重调才执行。外部调用直接执行。voiceId 参数传音色库记录 id。',
    parameters: Type.Object({
      voiceId: Type.String({ description: '音色库记录 id（voice_list 的 id 字段）' }),
      confirmed: Type.Optional(Type.Boolean({ description: '导演已确认 = true；不传 = 先发确认卡（仅内置主播侧）' }))
    }),
    handler: async (ctx, params) => {
      const svc = ctx.voices
      if (!svc) return '音色服务还没初始化'
      const voice = svc.list().find((v) => v.id === params.voiceId.trim())
      if (!voice) return `音色 ${params.voiceId} 不存在（用 voice_list 拿正确的 id）`
      const usage = svc.usage(voice.id)
      const queueRefs = voice.voiceType
        ? ctx.pool.snapshot().items.filter((i) => i.voiceId === voice.voiceType).length
        : 0
      const blockers: string[] = []
      if (usage.sessions.length > 0) {
        blockers.push(`最近的本场配置：${usage.sessions.map((s) => s.programName).join('、')}`)
      }
      if (queueRefs > 0) blockers.push(`未播队列：${queueRefs} 条`)
      if (blockers.length > 0) {
        return (
          `删不了：音色「${voice.name}」还在被引用——\n${blockers.map((b) => `- ${b}`).join('\n')}\n` +
          `先解掉引用（开播配置里给主播换音色 / pool_revise 修订队列条目），再删除`
        )
      }
      if (!params.confirmed) {
        const msg = askConfirm(
          ctx,
          `删除音色「${voice.name}」（${TTS_PROVIDER_SHORT[voice.provider] ?? voice.provider} / ${voice.model}，${voiceStatusLabel(voice)}）：\n` +
            `- 没有被主播/节目/队列引用；${usage.draftUnitCount > 0 ? `底稿库里有 ${usage.draftUnitCount} 条旧底稿用过它（不受影响，重播时按当前音色合成）` : '底稿库也没有引用'}\n` +
            `- 已生成的音频文件保留\n不可恢复的是音色登记本身`
        )
        if (msg) return msg
      }
      const result = await svc.remove(voice.id)
      return result.ok ? `已删除音色「${voice.name}」（已生成的音频文件保留）` : `删除失败：${result.error}`
    }
  }),

  defineTool({
    name: 'voice_clone_start',
    label: '克隆音色',
    domain: 'voice',
    risk: 'write',
    expose: { agent: true, mcp: true },
    description:
      '发起音色克隆训练（对外副作用：消耗服务商克隆额度，克隆音色首次合成即可能计费）。' +
      '合规底线：authorized 必须为 true（确认已获得录音人授权），否则拒绝。' +
      '内置主播第一次调用不传 confirmed：向导演发确认卡（写清接入/模型/样本/计费提示）；确认后带 confirmed=true 重调才真正提交。外部调用直接提交。' +
      '返回新音色记录 id，状态训练中——用 voice_get 查进度，ready 就能用。',
    parameters: Type.Object({
      name: Type.String({ description: '新音色名称' }),
      connectionId: Type.String({ description: '用哪条语音合成接入的凭据克隆（tts_connections 或系统状态工具拿）' }),
      model: Type.String({ description: '克隆目标模型 id（该接入下支持复刻的模型，如火山 seed-icl 系）' }),
      samplePath: Type.Optional(Type.String({ description: '本地样本路径（支持 mp3/wav/m4a/mp4，视频自动提取人声转 mp3；火山/MiniMax/Fish/ElevenLabs/百炼均支持）' })),
      sampleUrl: Type.Optional(Type.String({ description: '公网可访问的样本地址（百炼可选直传 URL；不传时自动将 samplePath 转为临时直链）' })),
      authorized: Type.Boolean({ description: '已确认获得录音人授权 = true，否则拒绝' }),
      confirmed: Type.Optional(Type.Boolean({ description: '导演已确认 = true；不传 = 先发确认卡（仅内置主播侧）' }))
    }),
    handler: async (ctx, params) => {
      const svc = ctx.voices
      if (!svc) return '音色服务还没初始化'
      if (!params.authorized) {
        return '拒绝：克隆必须先确认「已获得录音人授权」（authorized=true）。没有授权不能发起克隆'
      }
      if (!params.samplePath?.trim() && !params.sampleUrl?.trim()) {
        return '需要样本：本地样本路径 samplePath（火山）或公网地址 sampleUrl（百炼）——让导演在音色库页录制/上传后给你路径'
      }
      const connection = ctx.storage.ttsConnectionGet(params.connectionId.trim())
      if (!connection) return `语音合成接入 ${params.connectionId} 不存在（用 tts_connections 看现有接入）`
      if (!params.confirmed) {
        const msg = askConfirm(
          ctx,
          `发起声音克隆：\n` +
            `- 音色名「${params.name.trim()}」，接入「${connection.name}」，模型 ${params.model}\n` +
            `- 样本：${params.samplePath?.trim() || params.sampleUrl?.trim()}\n` +
            `- 已确认获得录音人授权\n` +
            `注意：会消耗服务商克隆额度，克隆音色首次合成即可能计费（后付费模式）`
        )
        if (msg) return msg
      }
      const result = await svc.clone({
        name: params.name,
        connectionId: connection.id,
        model: params.model,
        samplePath: params.samplePath?.trim() || undefined,
        sampleUrl: params.sampleUrl?.trim() || undefined,
        authorized: true
      })
      if (!result.ok) return `克隆没发起来：${result.error}`
      return `已发起克隆训练：「${result.voice.name}」（id=${result.voice.id}），状态训练中——用 voice_get 查进度，ready 就能用`
    }
  }),

  defineTool({
    name: 'voice_transcribe',
    label: '听音频转写',
    domain: 'voice',
    risk: 'read',
    expose: { agent: true, mcp: true },
    description:
      '听一段人声，返回逐字转写 + 分句表演标注（每句什么语气/哪儿停顿/语速快慢）+ 整体听感。' +
      '和 voice_analyze_style 的分工：那个只产出下给 TTS 的表演指令（明确不许复述原文），' +
      '这个要的就是原文和现场演法，用来人工对照"复刻得像不像真人"、或从真人录音里提炼演法。' +
      'samplePath 是本地文件时会先上传临时文件站换公网直链（样本短暂公开可访问）。',
    parameters: Type.Object({
      samplePath: Type.Optional(Type.String({ description: '本地样本音频路径（mp3/wav/m4a）' })),
      sampleUrl: Type.Optional(Type.String({ description: '已有公网音频地址（和 samplePath 二选一）' })),
      model: Type.Optional(Type.String({ description: '音频理解模型（默认读设置 → 音频理解里的模型）' }))
    }),
    handler: async (ctx, params) => {
      if (!ctx.audioStyle) return '音频理解服务没接上'
      const result = await ctx.audioStyle.transcribe({
        samplePath: params.samplePath,
        sampleUrl: params.sampleUrl,
        model: params.model
      })
      if (!result.ok) return `转写失败：${result.error}`
      const lines: string[] = [`转写（${result.model}，${result.text.length} 字）：`, result.text]
      if (result.cues.length > 0) {
        lines.push('', '分句演法：')
        for (const cue of result.cues) {
          lines.push(`- ${cue.line}${cue.pauseMs ? ` 〔停顿 ${cue.pauseMs}ms〕` : ''} → ${cue.delivery || '（未标注）'}`)
        }
      }
      if (result.overall) lines.push('', `整体听感：${result.overall}`)
      if (result.sampleUrl) lines.push('', `本次样本地址：${result.sampleUrl}（临时，过期失效）`)
      lines.push('', '要落成合成参数：演法用 voice_update 的 instruction（或节目的 instruction），停顿写成正文里的 <pause>600</pause>，情绪用 <cot text=情绪>句子</cot>')
      return lines.join('\n')
    }
  }),

  defineTool({
    name: 'voice_analyze_style',
    label: '解析声音风格',
    domain: 'voice',
    risk: 'write',
    expose: { agent: true, mcp: true },
    description:
      '听一段人声样本，用百炼 Qwen-Audio 解析她的演法，返回 ≤100 字的风格指令建议——可直接用 voice_update 写进音色 instruction，或用作节目风格指令（program_save 的 instruction）。' +
      'samplePath 是本地文件时会先上传临时文件站换公网直链（样本短暂公开可访问），sampleUrl 则直接用已有地址。' +
      'focus 可指定关注点（如「甜美系，重点听句尾和气息」）；model 默认 qwen3.8-omni-flash（可换 qwen3.5-omni-flash / qwen3-omni-flash）。',
    parameters: Type.Object({
      samplePath: Type.Optional(Type.String({ description: '本地样本音频路径（mp3/wav/m4a）' })),
      sampleUrl: Type.Optional(Type.String({ description: '已有公网音频地址（和 samplePath 二选一）' })),
      scene: Type.Optional(
        Type.String({ description: '真实使用场景（强烈建议传）：如「深夜治愈电台朗读，正常音量、正常发声位置，像日常说话」——按场景判断真实音量/语速，避免把气声当耳语' })
      ),
      focus: Type.Optional(Type.String({ description: '解析关注点，一句话，如「甜美治愈系，音色/语速/句尾习惯」' })),
      model: Type.Optional(Type.String({ description: '音频理解模型（默认 qwen3.8-omni-flash；也可 qwen3.5-omni-flash / qwen3-omni-flash）' }))
    }),
    handler: async (ctx, params) => {
      if (!ctx.audioStyle) return '音频风格解析服务没接上'
      const result = await ctx.audioStyle.analyze({
        samplePath: params.samplePath,
        sampleUrl: params.sampleUrl,
        focus: [params.scene, params.focus].filter(Boolean).join('；') || undefined,
        model: params.model
      })
      if (!result.ok) return `解析失败：${result.error}`
      const lines = [`风格指令建议（${result.model}，${result.style.length} 字）：`, result.style]
      if (result.rate !== undefined || result.pitch !== undefined) {
        lines.push(
          `建议数值：rate=${result.rate ?? '默认'}${result.pitch !== undefined ? `，pitch=${result.pitch}` : ''}（合成/播报时作为逐条参数传，TTS 会钳制）`
        )
      }
      if (result.metrics) {
        const m = result.metrics
        lines.push(
          `客观测量：时长 ${m.duration}s / 有效发声 ${m.speechSeconds}s / 停顿占比 ${Math.round(m.silenceRatio * 100)}% / 字数 ${m.charCount} / 语速 ${m.charsPerSec} 字每秒` +
            (m.meanVolumeDb !== undefined ? ` / 平均响度 ${m.meanVolumeDb} dB` : '')
        )
      }
      if (result.sampleUrl) lines.push(`本次样本地址：${result.sampleUrl}（临时，过期自动失效）`)
      lines.push(
        '落到音色上用 voice_update（voiceId=音色记录 id、instruction=上面的句子）；整期基调用 program_save 的 instruction；rate/pitch 在 speak / draft_write / tts_synthesize 里传'
      )
      return lines.join('\n')
    }
  }),

  defineTool({
    name: 'tts_synthesize',
    label: '合成语音',
    domain: 'voice',
    risk: 'write',
    expose: { mcp: true },
    description:
      '合成一段语音到文件（真实调用语音合成服务，有费用）。voiceId 先 voice_list 拿（音色库里的 voiceId/voiceType 字段），不要自己编；也可以传手动复合串「接入id::模型id::音色」用系统音色。' +
      'instruction 是这条合成的风格指令（≤100 字，优先级高于节目级/音色级，只对支持语气指令的模型生效）。' +
      '产物默认落在应用内部缓存目录；传 outPath 会复制一份到该路径。返回最终路径。',
    parameters: Type.Object({
      text: Type.String({ description: '要合成的文本' }),
      voiceId: Type.String({ description: '音色标识（voice_list 返回的 voiceId 字段；或手动复合串「接入id::模型id::音色」）' }),
      instruction: Type.Optional(
        Type.String({ description: '风格指令（≤100 字，如「直播带货主播，语速偏快，像跟朋友聊天」）；只对支持语气指令的模型生效' })
      ),
      rate: Type.Optional(Type.Number({ description: '语速倍率（1.0 基准，0.5~2）' })),
      pitch: Type.Optional(Type.Number({ description: '音调倍率（1.0 基准，0.5~1.5）' })),
      emotion: Type.Optional(
        Type.String({ description: '情感（仅火山模型生效）：happy / angry / sad / surprised 等；留空 = 接入默认' })
      ),
      emotionScale: Type.Optional(Type.Number({ description: '情感强度（火山 emotion_scale，1~5）：只在传了 emotion 时生效' })),
      outPath: Type.Optional(Type.String({ description: '成品复制到的本机绝对路径（如 D:/out/a.mp3）；不传就只给缓存路径' }))
    }),
    handler: async (ctx, params) => {
      if (!ctx.tts) return '语音合成服务没接上'
      const audioPath = await ctx.tts.synthesize(`mcp-${randomUUID()}`, params.text, params.voiceId, undefined, {
        instruction: params.instruction,
        rate: params.rate,
        pitch: params.pitch,
        emotion: params.emotion,
        emotionScale: params.emotionScale
      })
      if (!params.outPath) {
        return `已合成：${audioPath}\n（缓存在应用内部目录；要落到指定位置就传 outPath 再合成一次，缓存命中不重复打接口）`
      }
      mkdirSync(dirname(params.outPath), { recursive: true })
      copyFileSync(audioPath, params.outPath)
      return `已合成并复制到：${params.outPath}`
    }
  }),

  defineTool({
    name: 'tts_connections',
    label: 'TTS 接入',
    domain: 'voice',
    risk: 'read',
    expose: { mcp: true },
    description:
      'TTS 接入清单：每条接入的 id、名称、服务商、启用/可用的模型、是否就绪。密钥不返回（只有 hasSecret 标记）。' +
      'voice_clone_start 的 connectionId 从这里取。返回 JSON 数组。',
    parameters: Type.Object({}),
    handler: (ctx) => {
      const list = ctx.storage.ttsConnectionListSafe().map((connection) => ({
        id: connection.id,
        name: connection.name,
        provider: connection.providerId,
        models: connection.models.map((model) => model.id),
        usableModels: connection.usableModels,
        ready: connection.ready,
        hasSecret: connection.hasSecret
      }))
      return JSON.stringify(list, null, 2)
    }
  })
]

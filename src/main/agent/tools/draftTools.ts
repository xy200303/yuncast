import { Type } from 'typebox'
import type { DraftUnitSource } from '../../../shared/types'
import { resolveVoiceRef, voiceDisplayName } from '../../tts/voiceRef'
import { formatOralityHint } from '../oralityLinter'
import { defineTool, MARKUP_HINT, DRAFT_STATUS, activeProgramId, requireProgram, draftCapHit, draftStockLine, sceneTitleOf, currentSceneId, bitTypeMonotony, // resolveVoice 不再写入默认音色到单段草稿
  deliveryLanguageIssue, speakerRefIssue, languageMismatch, languageMismatchOf, askConfirm, type ToolCtx } from './types'

/**
 * 底稿域：底稿库（开播前写好的桥段，轮播的骨架）的看/补/写/改/删/清。
 * 合并自旧 list_drafts/edit_draft/add_draft/remove_draft/clear_drafts/write_bits。
 */
export const draftTools = [
  defineTool({
    name: 'draft_list',
    label: '看底稿',
    domain: 'draft',
    risk: 'read',
    expose: { agent: true, mcp: true },
    description:
      '看本场底稿库（开播前写好的桥段，轮播的骨架）：按关键词搜，或看当前场景的。改/删底稿前先用它拿条目 id。' +
      '返回每条的 id/场景/状态/类型/主播标识/前 100 字概要（只读不改任何东西）；要看全文用 draft_get。' +
      '稿子里有多个人说话时，先看每条的主播标识，再决定怎么接。',
    parameters: Type.Object({
      keyword: Type.Optional(Type.String({ description: '按文本内容过滤，比如旧价格、卖点词' })),
      scope: Type.Optional(
        Type.Union([Type.Literal('scene'), Type.Literal('all')], {
          description: 'scene=当前场景+全场通用（默认），all=全节目'
        })
      )
    }),
    handler: (ctx, params) => {
      const noPlan = requireProgram(ctx)
      if (noPlan) return noPlan
      const all = ctx.draftUnits.list(activeProgramId(ctx)!)
      const sceneId = currentSceneId(ctx)
      let list = params.scope === 'all' ? all : all.filter((u) => u.sceneId === sceneId || u.sceneId === '')
      const kw = params.keyword?.trim()
      if (kw) list = list.filter((u) => u.text.includes(kw))
      if (list.length === 0) return kw ? `没有包含「${kw}」的底稿` : '这个范围还没有底稿'
      const shown = list.slice(0, 30)
      // 列表只给前 100 字（拿 id 和概要用；要看全文用 draft_get，改稿按 id 改）——
      // 底稿一多全文塞进来一条结果就是几万 token，上下文 compression 会被它顶爆
      const brief = (text: string) => (text.length > 100 ? `${text.slice(0, 100)}…` : text)
      return (
        `共 ${list.length} 条${list.length > 30 ? '，只列前 30 条' : ''}：\n` +
        shown
          .map(
            (u) =>
              `${u.id}｜${sceneTitleOf(ctx, u.sceneId)}｜${DRAFT_STATUS[u.status]}${u.bitType ? `[${u.bitType}] ` : ''}${brief(u.text)}` +
              (u.delivery ? `（演法：${u.delivery}）` : '')
          )
          .join('\n')
      )
    }
  }),

  defineTool({
    name: 'draft_get',
    label: '读底稿全文',
    domain: 'draft',
    risk: 'read',
    expose: { agent: true, mcp: true },
    description:
      '读一条底稿的完整内容：全文+场景+合成状态+主播+类型/演法/语速/音调参数（只读不改）。' +
      'draft_list 只给前 100 字概要，改稿前用它看全文。unitId 从 draft_list 拿。',
    parameters: Type.Object({
      unitId: Type.String({ description: '底稿条目 id（draft_list 拿）' })
    }),
    handler: (ctx, params) => {
      const noPlan = requireProgram(ctx)
      if (noPlan) return noPlan
      const found = ctx.draftUnits.list(activeProgramId(ctx)!).find((u) => u.id === params.unitId.trim())
      if (!found) return `找不到底稿 ${params.unitId}（用 draft_list 拿正确的 unitId）`
      return JSON.stringify({
        unitId: found.id,
        场景: sceneTitleOf(ctx, found.sceneId),
        场景id: found.sceneId,
        状态: DRAFT_STATUS[found.status],
        类型: found.bitType || '（旧式单句）',
        主播标识: found.speaker || '（未标）',
        音色: found.voiceId ? voiceDisplayName(ctx.storage, found.voiceId) : '跟随本场默认音色',
        演法: found.delivery || '（未设定）',
        语速: found.rate ?? '默认',
        音调: found.pitch ?? '默认',
        段后停顿: found.pauseAfterMs !== undefined ? `${found.pauseAfterMs}ms` : '连续播',
        参考来源: found.sources.map((s) => `${s.name}：${s.snippet}`),
        全文: found.text
      })
    }
  }),

  defineTool({
    name: 'draft_add',
    label: '补底稿',
    domain: 'draft',
    risk: 'write',
    expose: { agent: true, mcp: true },
    description:
      '临时补记 1 条新内容进底稿库（直播中灵光一现的好桥段用；入库后后台自动合成，不现场出声）。' +
      '直播前批量写稿请用 draft_write；想现在播给观众请用 speak。',
    parameters: Type.Object({
      text: Type.String({ description: `底稿文本（自然口语，短句断气）。${MARKUP_HINT}` }),
      textZh: Type.Optional(
        Type.String({
          description: '中文对照：外语节目必填；中文/自动节目可省略（自动沿用 text）'
        })
      ),
      type: Type.Optional(
        Type.String({
          description:
            '桥段类型（hook/story/scene/math/compare/punchline/interact/cta/transition/closer/general；closer=收尾段，不进自动轮播）'
        })
      ),
      delivery: Type.Optional(
        Type.String({
          description:
            '25~55 字具象声学导演讲戏描述（人物状态+距离感+情绪色彩+句内急缓起伏，如「像跟老友面对面吐槽早高峰烦心事，带点无奈又好笑的松弛感，开头轻叹慢入，痛点处加重语气」；严禁只写「轻松自然」四字空词）'
        })
      ),
      rate: Type.Optional(Type.Number({ description: '语速倍率（默认不传最稳；如需微调仅限 0.95~1.08，禁止轮次间大幅跳变）' })),
      pitch: Type.Optional(Type.Number({ description: '音调倍率（1.0 基准，0.9~1.1 保守），不传用默认' })),
      pauseAfterMs: Type.Optional(
        Type.Number({ description: '播完这段后的停顿毫秒（0~10000，默认连续播）。播放时调度，不进合成' })
      ),
      voice: Type.Optional(
        Type.String({ description: '这段用哪个音色：音色库里的名字（如「小满」）或音色 id；不传 = 本场默认音色' })
      ),
      speaker: Type.Optional(
        Type.String({ description: '角色名（≤20 字，如「主讲」「搭档」「嘉宾」）：多人直播时自动按角色匹配对应音色' })
      ),
      sceneId: Type.Optional(
        Type.String({ description: '记到哪个场景（scene_list 拿 id）；不传记到当前场景，节目还没有编排则记为全场通用' })
      )
    }),
    handler: (ctx, params) => {
      const noPlan = requireProgram(ctx)
      if (noPlan) return noPlan
      const capped = draftCapHit(ctx)
      if (capped) return capped
      const programId = activeProgramId(ctx)!
      const lang = ctx.storage.sessionConfigLatest(programId)?.language ?? 'auto'
      const needsZh = lang !== 'auto' && lang !== 'Chinese'
      const resolvedZh = params.textZh?.trim() || (needsZh ? '' : params.text.trim())
      if (!resolvedZh) return '外语节目必须填 textZh（准确中文对照）'
      const badSpeaker = speakerRefIssue(ctx, params.voice)
      if (badSpeaker) return badSpeaker
      const badDelivery = deliveryLanguageIssue(params.delivery)
      if (badDelivery) return badDelivery
      const wrongLanguage = languageMismatch(ctx, params.text)
      if (wrongLanguage) return wrongLanguage
      const sceneId = params.sceneId?.trim() ?? currentSceneId(ctx)
      const siblings = ctx.draftUnits.list(programId).filter((u) => u.sceneId === sceneId)
      const variantIdx = siblings.reduce((max, u) => Math.max(max, u.variantIdx + 1), 0)
      ctx.draftUnits.save({
        programId,
        sceneId,
        variantIdx,
        text: params.text,
        textZh: resolvedZh,
        bitType: params.type?.trim() ?? '',
        delivery: params.delivery?.trim() ?? '',
        rate: params.rate,
        pitch: params.pitch,
        pauseAfterMs:
          params.pauseAfterMs === undefined
            ? undefined
            : Math.max(0, Math.min(10000, Math.floor(Number(params.pauseAfterMs) || 0))),
        // 未显式指定本段音色时留空：合成和开播时动态跟随「本场默认音色」，换音色立刻对全稿生效
        voiceId: params.voice?.trim() ? (resolveVoiceRef(ctx.storage, params.voice) ?? '') : '',
        speaker: cleanSpeaker(params.speaker),
        source: 'initial',
        sources: []
      })
      void ctx.draftUnits.kickSynthesis(programId)
      const oralityHint = formatOralityHint([params.text], lang)
      return (
        `已记进底稿（${sceneTitleOf(ctx, sceneId)}），后台合成完成后进入轮播；想现在就说请用 speak` +
        (oralityHint ? `\n${oralityHint}` : '')
      )
    }
  }),

  defineTool({
    name: 'draft_write',
    label: '写桥段',
    domain: 'draft',
    risk: 'write',
    expose: { agent: true, mcp: true },
    description:
      '批量写稿入库（直播前备稿主工具，一次 1~4 段；sceneId 从 scene_list 拿）。' +
      '对标商业真人直播防衰减铁律：每段控制在 45~95 字（约 7~14 秒饱满口播句群，防止超长单段后半段 TTS 泄气变平），按「定心丸钩子 → 具象痛点/五感卖点 → 低门槛公屏/小风车指令」紧凑推进；closer 收尾不进自动轮播。' +
      '不自动合成：入库为待配音状态，用户审完统一配音。',
    parameters: Type.Object({
      sceneId: Type.String({ description: '写到哪个场景（scene_list 拿 id）' }),
      items: Type.Array(
        Type.Object({
          type: Type.String({ description: '桥段类型（hook/story/scene/math/compare/punchline/interact/cta/transition/closer/general）' }),
          text: Type.String({ description: `桥段口播正文：自然短句、长短错落。${MARKUP_HINT}` }),
          textZh: Type.Optional(
            Type.String({
              description: '中文对照：外语节目必填；中文/自动节目可省略（自动沿用 text）'
            })
          ),
          delivery: Type.Optional(
        Type.String({
          description:
            '20~45 字稳定声学状态描述（保持全场同一人设与语速连贯度，如「年轻干练的主播贴麦实声直给，语速轻快连贯有冲劲，核心卖点与结论处笃定加重」；严禁写「压低声音/悄悄话/耳语/慢悠悠放缓」）'
        })
      ),
          rate: Type.Optional(Type.Number({ description: '语速倍率（快节奏直播带货/答疑推荐 1.05~1.12，常规口播不传跟随本场默认；禁止相邻段落忽快忽慢）' })),
          pitch: Type.Optional(Type.Number({ description: '音调倍率（1.0 基准，0.9~1.1 保守），不传用默认' })),
          pauseAfterMs: Type.Optional(
            Type.Number({ description: '播完这段后的额外停顿毫秒（常规连贯直播请勿填写，交由引擎自动按 160~220ms 紧凑换气；仅大换场可填 350~500）' })
          ),
          voice: Type.Optional(
            Type.String({ description: '这一段的音色：音色库里的名字或音色 id；不传 = 本场默认音色' })
          ),
          speaker: Type.Optional(
            Type.String({ description: '这一段的角色名（≤20 字，如「主讲」「搭档」「嘉宾」）：多人直播时自动按角色匹配对应音色' })
          ),
          sources: Type.Optional(
            Type.Array(
              Type.Object({
                type: Type.Union([Type.Literal('file'), Type.Literal('url'), Type.Literal('product')]),
                name: Type.String({ description: '来源名（商品名/文件名/网址）' }),
                snippet: Type.String({ description: '引用的关键信息，一句话' })
              }),
              { description: '这段参考的来源' }
            )
          )
        }),
        { description: '本批桥段（1~4 段）' }
      )
    }),
    handler: (ctx, params) => {
      const noPlan = requireProgram(ctx)
      if (noPlan) return noPlan
      const capped = draftCapHit(ctx)
      if (capped) return capped
      const programId = activeProgramId(ctx)!
      const lang = ctx.storage.sessionConfigLatest(programId)?.language ?? 'auto'
      const needsZh = lang !== 'auto' && lang !== 'Chinese'
      if (needsZh) {
        const missing = params.items.findIndex((item) => !item.textZh?.trim())
        if (missing >= 0) {
          return `第 ${missing + 1} 段缺 textZh：外语节目每段都需附准确中文对照`
        }
      }
      const badSpeaker = params.items.findIndex((item) => speakerRefIssue(ctx, item.voice))
      if (badSpeaker >= 0) return `第 ${badSpeaker + 1} 段：${speakerRefIssue(ctx, params.items[badSpeaker].voice)}`
      const badDelivery = params.items.findIndex((item) => deliveryLanguageIssue(item.delivery))
      if (badDelivery >= 0) return `第 ${badDelivery + 1} 段：${deliveryLanguageIssue(params.items[badDelivery].delivery)}`
      const wrongLanguage = languageMismatchOf(
        ctx,
        params.items.map((item) => item.text)
      )
      if (wrongLanguage) return `第 ${wrongLanguage.index + 1} 段：${wrongLanguage.message}`
      // 默认音色留空由播放/合成阶段动态解析
      const saved = ctx.draftUnits.saveMany(
        programId,
        params.sceneId.trim(),
        params.items.map((item) => ({
          text: item.text,
          textZh: item.textZh?.trim() || (needsZh ? undefined : item.text.trim()),
          bitType: item.type,
          // 不显式传 voice 就留空，跟随本场默认音色（避免把写稿时的旧音色写死在每张卡片上）
          voiceId: item.voice?.trim() ? (resolveVoiceRef(ctx.storage, item.voice) ?? '') : '',
          speaker: cleanSpeaker(item.speaker),
          delivery: item.delivery,
          rate: item.rate,
          pitch: item.pitch,
          pauseAfterMs:
            item.pauseAfterMs === undefined
              ? undefined
              : Math.max(0, Math.min(10000, Math.floor(Number(item.pauseAfterMs) || 0))),
          sources: (item.sources ?? []).map(
            (s): DraftUnitSource => ({ type: s.type, id: '', name: s.name, snippet: s.snippet })
          )
        }))
      )
      // 不自动合成：写稿阶段量大，审阅后由「预合成全部」统一跑（draft_edit/draft_add 的单条急用才自动合成）
      const sceneCount = ctx.draftUnits.list(activeProgramId(ctx)!).filter((u) => u.sceneId === params.sceneId.trim()).length
      const monotony = bitTypeMonotony(params.items.map((item) => item.type))
      const oralityHint = formatOralityHint(
        params.items.map((item) => item.text),
        lang
      )
      return (
        `已入库 ${saved.length} 段到「${sceneTitleOf(ctx, params.sceneId.trim())}」（待合成；本场景现有 ${sceneCount} 段${draftStockLine(ctx)}）` +
        (monotony ? `\n注意：${monotony}——一场戏全是同一种形态会很平，下批换类型（故事/算账/包袱/场景化穿插着来）` : '') +
        (oralityHint ? `\n${oralityHint}` : '')
      )
    }
  }),

  defineTool({
    name: 'draft_edit',
    label: '改底稿',
    domain: 'draft',
    risk: 'write',
    expose: { agent: true, mcp: true },
    description:
      '改一条底稿（长期生效）：文本、类型、表演指示都能改（导演口径调整/价格修正/说法优化）。' +
      '副作用：改完旧音频作废、后台自动重新合成，好了之后轮播/装载就用新版；已经在池里没播的副本不受影响，要改用 pool_revise。' +
      'unitId 从 draft_list 拿，改前用 draft_get 看全文。',
    parameters: Type.Object({
      unitId: Type.String({ description: '底稿条目 id（draft_list 拿）' }),
      text: Type.String({ description: `新文本（桥段就传整段，单句就传一句）。${MARKUP_HINT}` }),
      textZh: Type.Optional(Type.String({ description: '新中文对照（外语节目改稿时一并更新；中文节目不传）' })),
      speaker: Type.Optional(Type.String({ description: '角色名（不改不传）' })),
      type: Type.Optional(Type.String({ description: '桥段类型（不改不传）' })),
      delivery: Type.Optional(Type.String({ description: '表演指示（不改不传）' })),
      rate: Type.Optional(Type.Number({ description: '语速倍率（不改不传）' })),
      pitch: Type.Optional(Type.Number({ description: '音调倍率（不改不传）' })),
      pauseAfterMs: Type.Optional(Type.Number({ description: '播完这段后的停顿毫秒（0~10000，0 = 连续播；不改不传）' }))
    }),
    handler: (ctx, params) => {
      const noPlan = requireProgram(ctx)
      if (noPlan) return noPlan
      const programId = activeProgramId(ctx)!
      const existing = ctx.draftUnits.list(programId).find((u) => u.id === params.unitId.trim())
      if (!existing) return `找不到底稿 ${params.unitId}（用 draft_list 拿正确的 unitId）`
      const wrongLanguage = languageMismatch(ctx, params.text)
      if (wrongLanguage) return wrongLanguage
      ctx.draftUnits.save(
        {
          programId,
          sceneId: existing.sceneId,
          variantIdx: existing.variantIdx,
          text: params.text,
          textZh: params.textZh?.trim() || undefined,
          speaker: params.speaker !== undefined ? cleanSpeaker(params.speaker) : existing.speaker,
          bitType: params.type?.trim() ?? existing.bitType,
          delivery: params.delivery?.trim() ?? existing.delivery,
          rate: params.rate ?? existing.rate,
          pitch: params.pitch ?? existing.pitch,
          pauseAfterMs:
            params.pauseAfterMs === undefined
              ? existing.pauseAfterMs
              : Math.max(0, Math.min(10000, Math.floor(Number(params.pauseAfterMs) || 0))),
          voiceId: existing.voiceId,
          source: existing.source,
          sources: existing.sources
        },
        existing.id
      )
      void ctx.draftUnits.kickSynthesis(programId)
      const editLang = ctx.storage.sessionConfigLatest(programId)?.language ?? 'auto'
      const oralityHint = formatOralityHint([params.text], editLang)
      return (
        `已改：「${params.text.slice(0, 40)}${params.text.length > 40 ? '…' : ''}」。旧音频作废，后台重新合成中，好了之后轮播/装载就用新版` +
        (oralityHint ? `\n${oralityHint}` : '')
      )
    }
  }),

  defineTool({
    name: 'draft_remove',
    label: '删底稿',
    domain: 'draft',
    risk: 'write',
    expose: { agent: true, mcp: true },
    description:
      '删一条底稿（说法过时/违规/不想再播，删掉不可恢复）。unitId 从 draft_list 拿。' +
      '已经在池里没播的副本不受影响，要撤用 pool_revise 或等它播完；大批量删除用 draft_clear，别逐条调本工具。',
    parameters: Type.Object({
      unitId: Type.String({ description: '底稿条目 id（draft_list 拿）' })
    }),
    handler: (ctx, params) => {
      const noPlan = requireProgram(ctx)
      if (noPlan) return noPlan
      const programId = activeProgramId(ctx)!
      const existing = ctx.draftUnits.list(programId).find((u) => u.id === params.unitId.trim())
      if (!existing) return `找不到底稿 ${params.unitId}（用 draft_list 拿正确的 unitId）`
      ctx.draftUnits.remove(existing.id)
      return `已删底稿：「${existing.text}」`
    }
  }),

  defineTool({
    name: 'draft_clear',
    label: '清空底稿',
    domain: 'draft',
    risk: 'danger',
    expose: { agent: true, mcp: true },
    description:
      '一次清空底稿库（全部或指定场景），清完不可恢复。只有导演明确说「清空 / 全部删掉 / 清稿重写」才用。' +
      '大批量删除必须用它——逐条 draft_remove 删几百条会把上下文顶爆，还慢。返回清掉的段数。',
    parameters: Type.Object({
      sceneId: Type.Optional(Type.String({ description: '只清某个场景（draft_list/scene_list 里的场景 id）；不传 = 全场清空' }))
    }),
    handler: (ctx, params) => {
      const noPlan = requireProgram(ctx)
      if (noPlan) return noPlan
      const programId = activeProgramId(ctx)!
      const sceneId = params.sceneId?.trim()
      const before = ctx.draftUnits.list(programId).filter((u) => sceneId === undefined || u.sceneId === sceneId).length
      if (before === 0) return sceneId ? `「${sceneTitleOf(ctx, sceneId)}」本来就没有底稿` : '底稿库本来就是空的'
      ctx.draftUnits.clear(programId, sceneId)
      return sceneId
        ? `已清空「${sceneTitleOf(ctx, sceneId)}」的 ${before} 段底稿（已在池里没播的副本不受影响，要撤用 pool_revise 或等它播完）`
        : `已清空全场 ${before} 段底稿（已在池里没播的副本不受影响）。段数归零，可以重新写稿了`
    }
  })
]

/** 主播标识：任意字符串，去掉换行/控制字符，最长 20 字；空 = 未标 */
function cleanSpeaker(input: string | undefined): string {
  let out = ''
  for (const ch of String(input ?? '')) {
    const code = ch.codePointAt(0) ?? 0
    out += code < 0x20 || code === 0x7f ? ' ' : ch
  }
  return out.replace(/ +/g, ' ').trim().slice(0, 20)
}

/**
 * 场次域：历史场次的场记查询（复盘用）。
 * 合并自旧 session_history（实现原样照搬）。
 */
export const sessionTools = [
  defineTool({
    name: 'session_history',
    label: '查场次记录',
    domain: 'session',
    risk: 'read',
    expose: { agent: true, mcp: true },
    description:
      '查历史场次的场记：每场播了什么、观众怎么互动、下播复盘摘要。只读无副作用。' +
      '不传 sessionId 返回最近场次列表（id/节目/时间/统计），详情要哪场就把列表里的 id 传进 sessionId；' +
      '传 sessionId 返回那场的详情（复盘摘要、统计、互动观众、评论与播出话术抽样）。复盘/写新稿想参考哪场，自己决定。',
    parameters: Type.Object({
      sessionId: Type.Optional(Type.String({ description: '场次 id（列表里的）；不传 = 列最近场次' })),
      limit: Type.Optional(Type.Number({ description: '列表条数，默认 10', default: 10 }))
    }),
    handler: (ctx, params) => {
      const { storage } = ctx
      const fmtTime = (ts: number) =>
        new Date(ts).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
      if (!params.sessionId) {
        const sessions = storage.sessionList().slice(0, params.limit ?? 10)
        if (sessions.length === 0) return '还没有任何场次记录'
        return sessions
          .map(
            (s) =>
              `${s.id}｜${s.programName}｜${fmtTime(s.startedAt)}｜播出 ${s.stats.played} · 评论 ${s.stats.comments} · 回复 ${s.stats.replies}` +
              (s.summary ? '｜有复盘' : '')
          )
          .join('\n')
      }
      const session = storage.sessionGet(params.sessionId)
      if (!session) return `没有找到场次 ${params.sessionId}`
      const lines: string[] = [
        `场次 ${session.id}｜${session.programName}｜${fmtTime(session.startedAt)} 开播` +
          (session.endedAt ? `，播了 ${Math.max(1, Math.round((session.endedAt - session.startedAt) / 60000))} 分钟` : '，进行中'),
        `统计：播出 ${session.stats.played} 条 · 评论 ${session.stats.comments} 条 · 回复 ${session.stats.replies} 条`
      ]
      if (session.summary) lines.push(`复盘摘要：${session.summary}`)
      const viewers = storage.sessionViewerAgg(session.id)
      if (viewers.length > 0) {
        lines.push(
          '互动观众：' +
            viewers.slice(0, 10).map((v) => `${v.name}（${v.count} 条）`).join('、')
        )
      }
      const comments = storage
        .sessionEvents(session.id)
        .filter((e) => e.kind === 'comment')
        .slice(-20)
      if (comments.length > 0) {
        lines.push('评论抽样（最近 20 条）：')
        for (const c of comments) lines.push(`- ${String(c.payload.author ?? '匿名')}：${String(c.payload.content ?? '')}`)
      }
      const played = storage
        .sessionSpeechItems(session.id)
        .filter((item) => item.status === 'done' || item.status === 'interrupted')
        .slice(0, 15)
      if (played.length > 0) {
        lines.push('播出话术抽样（前 15 条）：')
        for (const item of played) lines.push(`- ${item.text.slice(0, 60)}${item.text.length > 60 ? '…' : ''}`)
      }
      return lines.join('\n')
    }
  }),

  defineTool({
    name: 'session_export',
    label: '导出场次',
    domain: 'session',
    risk: 'danger',
    expose: { agent: true, mcp: true },
    description:
      '把某个历史场次实际播出的音频导出到本机目录：数据源是当场播出的音频文件，不重新调 TTS。' +
      'mode=merged 合并成一个文件（默认，复盘/上传播客平台用）/ separate 按播出顺序分文件；format=mp3（默认）/ wav；loudness=true 做响度归一（默认开）。' +
      '流式播报的条目没有音频文件，不在导出范围内（返回会报跳过条数）。' +
      '对外副作用：往磁盘写文件。内置主播第一次调用不传 confirmed：向导演发确认卡；确认后带 confirmed=true 重调才执行。外部调用直接执行。' +
      'sessionId 从 session_history 拿，outputDir 必填（本机绝对路径）。',
    parameters: Type.Object({
      sessionId: Type.String({ description: '场次 id（session_history 拿）' }),
      outputDir: Type.String({ description: '输出目录的本机绝对路径（如 D:/out/复盘）' }),
      mode: Type.Optional(
        Type.Union([Type.Literal('merged'), Type.Literal('separate')], { description: 'merged 合并成一个文件（默认）/ separate 分文件' })
      ),
      format: Type.Optional(Type.Union([Type.Literal('mp3'), Type.Literal('wav')], { description: '默认 mp3' })),
      loudness: Type.Optional(Type.Boolean({ description: '响度归一，默认 true' })),
      confirmed: Type.Optional(Type.Boolean({ description: '导演已确认 = true；不传 = 先发确认卡（仅内置主播侧）' }))
    }),
    handler: async (ctx, params) => {
      const exporter = ctx.exporter
      if (!exporter) return '导出服务还没接上，让导演在界面的场次详情里用导出功能'
      const session = ctx.storage.sessionGet(params.sessionId.trim())
      if (!session) return `没有找到场次 ${params.sessionId}（用 session_history 列场次拿 id）`
      const mode = params.mode ?? 'merged'
      const format = params.format ?? 'mp3'
      if (!params.confirmed) {
        const msg = askConfirm(
          ctx,
          `导出场次「${session.programName}」（${new Date(session.startedAt).toLocaleString('zh-CN')} 开播）的播出音频：\n` +
            `- ${mode === 'merged' ? '合并成一个文件' : '按播出顺序分文件'}，格式 ${format}，输出到 ${params.outputDir.trim()}\n` +
            `- 不重新调 TTS，不产生费用；流式播报条目无音频文件会被跳过`
        )
        if (msg) return msg
      }
      const result = await exporter.exportSession({
        sessionId: session.id,
        mode,
        format,
        outputDir: params.outputDir.trim(),
        loudness: params.loudness ?? true
      })
      if (!result.ok) return `导不了：${result.error}`
      const files = result.files ?? []
      return (
        `已导出到 ${result.outputDir ?? params.outputDir.trim()}：${files.length} 个文件` +
        (result.skippedStream ? `（${result.skippedStream} 条流式播报没有音频文件，已跳过）` : '') +
        (result.warning ? `\n注意：${result.warning}` : '') +
        `\n${files.slice(0, 20).join('\n')}${files.length > 20 ? `\n…共 ${files.length} 个` : ''}`
      )
    }
  }),

  defineTool({
    name: 'session_delete',
    label: '删场次',
    domain: 'session',
    risk: 'danger',
    expose: { agent: true, mcp: true },
    description:
      '删除一个历史场次的记录（场记/评论/播出条目一起删，不可恢复；节目本体和底稿不受影响）。' +
      '内置主播第一次调用不传 confirmed：向导演发确认卡；确认后带 confirmed=true 重调才执行。外部调用直接执行。' +
      'sessionId 从 session_history 拿。',
    parameters: Type.Object({
      sessionId: Type.String({ description: '场次 id（session_history 拿）' }),
      confirmed: Type.Optional(Type.Boolean({ description: '导演已确认 = true；不传 = 先发确认卡（仅内置主播侧）' }))
    }),
    handler: (ctx, params) => {
      const session = ctx.storage.sessionGet(params.sessionId.trim())
      if (!session) return `没有找到场次 ${params.sessionId}（用 session_history 列场次拿 id）`
      if (!session.endedAt) return `这场还在播（${session.programName}），不能删：先下播再删`
      if (!params.confirmed) {
        const msg = askConfirm(
          ctx,
          `删除场次「${session.programName}」（${new Date(session.startedAt).toLocaleString('zh-CN')} 开播）：\n` +
            `- 场记、评论记录、播出条目一起删除，不可恢复\n` +
            `- 节目本体和底稿不受影响`
        )
        if (msg) return msg
      }
      ctx.storage.sessionDelete(session.id)
      return `已删除场次「${session.programName}」（${new Date(session.startedAt).toLocaleString('zh-CN')}）的全部记录`
    }
  })
]

/**
 * 统计域：用量看板 + 播出/互动统计 + 单场统计。
 * 对应 UI 统计页的四组查询（usageDashboard/statsGlobal/statsSession），
 * 对外部 agent 是做报表、核算成本的入口。
 */
export const statsTools = [
  defineTool({
    name: 'stats_query',
    label: '查统计',
    domain: 'stats',
    risk: 'read',
    expose: { agent: true, mcp: true },
    description:
      '查用量与播出统计，只读无副作用。三种范围：' +
      'usage（默认）= LLM token 与 TTS 字符用量看板：今天/累计合计、近 30 天趋势、分节目用量——算成本、做用量报表用它；' +
      'global = 播出与互动统计：场次数/播出时长/评论数/互动观众、节目与主播排行、评论与话术热词——复盘选品、评估主播效果用它；' +
      'session = 单场统计：时长/播出段数/评论/观众/互动热度/来源构成/互动 TOP 观众，必须传 sessionId（session_history 拿）。' +
      'programId 可选，只统计某个节目。',
    parameters: Type.Object({
      scope: Type.Optional(
        Type.Union([Type.Literal('usage'), Type.Literal('global'), Type.Literal('session')], {
          description: 'usage 用量看板（默认）/ global 播出互动统计 / session 单场统计（要 sessionId）'
        })
      ),
      programId: Type.Optional(Type.String({ description: '只统计这个节目（program_list 拿 id）；不传 = 全部' })),
      sessionId: Type.Optional(Type.String({ description: 'scope=session 必填：场次 id（session_history 拿）' })),
      days: Type.Optional(Type.Number({ description: 'scope=global 的时间范围天数（默认 30，最大 90）', default: 30 }))
    }),
    handler: (ctx, params) => {
      const { storage } = ctx
      const scope = params.scope ?? 'usage'
      const programId = params.programId?.trim() || undefined

      if (scope === 'usage') {
        const dash = storage.usageDashboard(programId)
        return JSON.stringify(
          {
            今天: dash.today,
            累计: dash.total,
            近30天趋势: dash.trend,
            分节目: dash.byProgram
          },
          null,
          2
        )
      }

      if (scope === 'global') {
        const days = Math.max(1, Math.min(90, Math.floor(Number(params.days) || 30)))
        const stats = storage.statsGlobal({ from: Date.now() - days * 86400000, programId })
        return JSON.stringify(
          {
            范围天数: days,
            合计: stats.totals,
            播出趋势: stats.trend,
            互动趋势: stats.interactionTrend,
            节目排行: stats.byProgram,
            评论热词: stats.commentWords.slice(0, 20),
            话术热词: stats.speechWords.slice(0, 20)
          },
          null,
          2
        )
      }

      const sessionId = params.sessionId?.trim()
      if (!sessionId) return 'scope=session 必须传 sessionId（先用 session_history 列场次拿 id）'
      const stats = storage.statsSession(sessionId)
      if (!stats) return `场次 ${sessionId} 不存在或没有统计数据（用 session_history 拿正确的 id）`
      const hottest = [...stats.heat].sort((a, b) => b.comments + b.speech - (a.comments + a.speech)).slice(0, 10)
      return JSON.stringify(
        {
          时长分钟: Math.round(stats.durationMs / 60000),
          播出段数: stats.played,
          评论数: stats.comments,
          互动观众: stats.viewers,
          最热十分钟: hottest.map((h) => `第${h.offsetMin}分钟（评论${h.comments}·播出${h.speech}）`),
          来源构成: stats.sourceMix,
          互动TOP观众: stats.topViewers,
          评论热词: stats.commentWords.slice(0, 20)
        },
        null,
        2
      )
    }
  })
]

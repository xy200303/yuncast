import { Type } from 'typebox'
import { TTS_PROVIDER_SHORT, type PoolLane } from '../../../shared/types'
import { defineTool, activeProgramId, deliveryLanguageIssue, MARKUP_HINT, resolveVoice, speakerRefIssue, askConfirm, triggerLabel, type ToolCtx } from './types'
import { BrowserWindow } from 'electron'
import { IPC } from '../../../shared/ipc-channels'

const LANE_DESC = '车道：queue 排队顺序播（默认）/ next 当前这条播完就插播（回评论、急事用）/ interrupt 打断当前立刻说 / filler 垫底（没东西播时才轮到）'
const VOICE_DESC = '主播名称（音色库里的名字，如「小满」）或音色 id（voice_list 的 voiceId）：一般不用传；传了就用它，不再看本场默认音色'

/**
 * 播报域：开口说话 + 话术池管理 + 播出控制。
 * 合并自旧 say/insert_next/agent_say_on_air/get_pool_status/get_recent_played/revise_item/
 * pause_broadcast/resume_broadcast/skip_current/mark_live_events（set_gap 已随全局留白一起移除，段后停顿走 pauseAfterMs）。
 */
export const speechTools = [
  defineTool({
    name: 'speak',
    label: '说',
    domain: 'speech',
    risk: 'danger',
    expose: { agent: true, mcp: true },
    description:
      '开口说话：排进话术池播出并真的出声，直播间观众听得到。' +
      '回评论/过渡用一句自然短口语；完整桥段整段一次传入，别拆成单句多次调（语气会断）。' +
      '注意：未开播或播报暂停时会被拒，直播前备稿请用 draft_write。返回队列条目 id。',
    parameters: Type.Object({
      text: Type.String({ description: `要说的话：一句自然短评，或一整段桥段。${MARKUP_HINT}` }),
      textZh: Type.Optional(
        Type.String({
          description: '中文翻译对照：外语/跨境直播必填（方便运营在直播台实时看懂播报内容）；中文节目可省略'
        })
      ),
      lane: Type.Optional(
        Type.Union([Type.Literal('queue'), Type.Literal('next'), Type.Literal('interrupt'), Type.Literal('filler')], {
          description: LANE_DESC
        })
      ),
      voiceId: Type.Optional(Type.String({ description: VOICE_DESC })),
      speaker: Type.Optional(
        Type.String({
          description:
            '角色名（多人直播/双人播客时传，如「搭档」「嘉宾」）：未显式传 voiceId 时，自动使用本场为该角色配置的音色'
        })
      ),
      delivery: Type.Optional(
        Type.String({ description: '整段语气基调（中文一句话，如「松弛聊家常、真诚不喊麦」），模型支持语气指令时生效' })
      ),
      rate: Type.Optional(Type.Number({ description: '语速倍率（1.0 基准，0.85~1.3）：不传用默认' })),
      pitch: Type.Optional(Type.Number({ description: '音调倍率（1.0 基准，0.9~1.1 保守）：不传用默认' })),
      emotion: Type.Optional(
        Type.String({ description: '情感（火山 / MiniMax 模型生效）：happy / calm / sad / surprised 等，留空 = 默认' })
      ),
      emotionScale: Type.Optional(
        Type.Number({ description: '情感强度（火山 emotion_scale，1~5，默认 4）：只在传了 emotion 时生效' })
      ),
      pauseAfterMs: Type.Optional(
        Type.Number({
          description:
            '播完这条后的停顿毫秒（0~10000，默认 0 = 紧接着播下一条）。播放时调度，不进合成；段内停顿用 <pause> 演法标记。章节换气/悬念留白用它'
        })
      )
    }),
    handler: (ctx, params) => {
      if (ctx.caller === 'agent') {
        if (!ctx.isLiveActive?.()) return '还没开播：播出通道关着，备稿用 draft_write/draft_add 入库'
        if (ctx.getSpeakingPaused?.()) return '播报已暂停：说的话暂时播不出去，等导演恢复再说'
      }
      const programId = activeProgramId(ctx) ?? ''
      const badSpeaker = speakerRefIssue(ctx, params.voiceId)
      if (badSpeaker) return badSpeaker
      const badDelivery = deliveryLanguageIssue(params.delivery)
      if (badDelivery) return badDelivery
      const speakerName = (params.speaker ?? '').trim()
      const mappedRoleVoice =
        !params.voiceId && speakerName && programId
          ? (ctx.storage.sessionConfigLatest(programId)?.speakerVoices?.[speakerName] ?? '').trim()
          : ''
      const voiceId = resolveVoice(ctx, programId, params.voiceId || mappedRoleVoice || undefined)
      if (!voiceId) {
        return '本场还没给主播定嗓子：先在开播配置里选主播与音色，或 speak 显式传 voiceId'
      }
      const lane = params.lane ?? 'queue'
      const pauseAfterMs =
        params.pauseAfterMs === undefined
          ? undefined
          : Math.max(0, Math.min(10000, Math.floor(Number(params.pauseAfterMs) || 0)))
      if (lane === 'next') {
        const comment = ctx.getLastComment?.()
        const replyTo = comment ? { commentId: comment.id, author: comment.author } : undefined
        const item = ctx.pool.insertNext({
          text: params.text,
          textZh: params.textZh?.trim() || undefined,
          voiceId,
          delivery: params.delivery,
          rate: params.rate,
          pitch: params.pitch,
          emotion: params.emotion,
          emotionScale: params.emotionScale,
          pauseAfterMs,
          sourceAgentId: ctx.caller === 'agent' ? 'anchor' : undefined,
          sourceKind: 'reply' as const,
          replyTo
        })
        return `已插播（条目 ${item.id}）：「${params.text}」`
      }
      const item = ctx.pool.say({
        text: params.text,
        textZh: params.textZh?.trim() || undefined,
        voiceId,
        delivery: params.delivery,
        rate: params.rate,
        pitch: params.pitch,
        emotion: params.emotion,
        emotionScale: params.emotionScale,
        pauseAfterMs,
        lane: lane as PoolLane,
        sourceAgentId: ctx.caller === 'agent' ? 'anchor' : undefined,
        sourceKind: ctx.caller === 'agent' ? 'scene' : 'manual'
      })
      return `已排进队列（条目 ${item.id}，车道 ${item.lane}）：「${params.text}」${pauseAfterMs ? `，播完停 ${pauseAfterMs}ms` : ''}`
    }
  }),

  defineTool({
    name: 'pool_status',
    label: '看话术池',
    domain: 'speech',
    risk: 'read',
    expose: { agent: true, mcp: true },
    description:
      '查看话术池：各车道未播条数、正在播什么、未播条目的 id 和文本（pool_revise 要用 id）。队列快空了就主动补货。',
    parameters: Type.Object({}),
    handler: (ctx) => {
      const status = ctx.pool.getStatus()
      const pending = ctx.pool
        .snapshot()
        .items.filter((item) => item.status !== 'playing')
        .slice(0, 10)
        .map((item) => ({ id: item.id, lane: item.lane, status: item.status, text: item.text, pauseAfterMs: item.pauseAfterMs }))
      return JSON.stringify({
        未播总数: status.active,
        分车道: status.byLane,
        正在播: status.playing ? { id: status.playing.id, text: status.playing.text } : null,
        未播条目: pending
      })
    }
  }),

  defineTool({
    name: 'pool_recent',
    label: '回看已播',
    domain: 'speech',
    risk: 'read',
    expose: { agent: true, mcp: true },
    description: '回看最近播出的几条话术，避免重复和自相矛盾。',
    parameters: Type.Object({
      limit: Type.Optional(Type.Number({ description: '条数，默认 5', default: 5 }))
    }),
    handler: (ctx, params) => {
      const played = ctx.pool.getRecentPlayed(params.limit ?? 5)
      if (played.length === 0) return '还没有播过任何话术'
      return played.map((item, i) => `${i + 1}. ${item.text}`).join('\n')
    }
  }),

  defineTool({
    name: 'pool_revise',
    label: '修订未播话术',
    domain: 'speech',
    risk: 'write',
    expose: { agent: true, mcp: true },
    description:
      '修订话术池里还没播的条目：作废旧音频重合成。价格/库存/口径变了就用它改腹稿；也可以只调段后停顿（pauseAfterMs）。正在播和已播的不能改（说出去的话泼出去的水）。条目 id 从 pool_status 拿。',
    parameters: Type.Object({
      itemId: Type.String({ description: '要修订的条目 id' }),
      text: Type.String({ description: '修订后的文本' }),
      pauseAfterMs: Type.Optional(
        Type.Number({ description: '播完这条后的停顿毫秒（0~10000，0 = 连续播）；不传 = 保持原值' })
      )
    }),
    handler: (ctx, params) => {
      const pauseAfterMs =
        params.pauseAfterMs === undefined
          ? undefined
          : Math.max(0, Math.min(10000, Math.floor(Number(params.pauseAfterMs) || 0)))
      ctx.pool.revise(params.itemId, params.text, pauseAfterMs !== undefined ? { pauseAfterMs } : undefined)
      return `已修订 ${params.itemId}：「${params.text}」${pauseAfterMs !== undefined ? `（段后停顿 ${pauseAfterMs}ms）` : ''}`
    }
  }),

  defineTool({
    name: 'pool_revoke',
    label: '撤条目',
    domain: 'speech',
    risk: 'write',
    expose: { agent: true, mcp: true },
    description:
      '撤销一条还没播的话术：从池里撤掉不播了（标为 skipped，可逆性等同删除队列条目，原底稿不受影响）。' +
      '在播或播完的撤不了——在播的要掐用 broadcast_control skip。条目 id 从 pool_status 的未播条目里拿。',
    parameters: Type.Object({
      itemId: Type.String({ description: '要撤销的队列条目 id（pool_status 拿）' })
    }),
    handler: (ctx, params) => {
      const id = params.itemId.trim()
      const item = ctx.pool.snapshot().items.find((i) => i.id === id)
      if (!item) return `队列里没有条目 ${id}（用 pool_status 看未播条目；已播完的条目撤不了也不用撤）`
      try {
        ctx.pool.revoke(id)
      } catch (err) {
        return `撤不了：${err instanceof Error ? err.message : String(err)}`
      }
      return `已撤销条目 ${id}：「${item.text.slice(0, 40)}${item.text.length > 40 ? '…' : ''}」不会播了`
    }
  }),

  defineTool({
    name: 'pool_reorder',
    label: '调顺序',
    domain: 'speech',
    risk: 'write',
    expose: { agent: true, mcp: true },
    description:
      '调整未播话术的播出顺序：把要排的条目 id 按想要的顺序传入，没传的未播条目按原顺序跟在后面。' +
      '只对未播条目生效（在播/已播的不动）。itemId 从 pool_status 拿。把某条提前 = 把它放 itemIds 第一个。',
    parameters: Type.Object({
      itemIds: Type.Array(Type.String(), { description: '未播条目 id 按新顺序排列（pool_status 拿 id）' })
    }),
    handler: (ctx, params) => {
      const given = params.itemIds.map((id) => id.trim()).filter(Boolean)
      if (given.length === 0) return 'itemIds 是空的：把 pool_status 里的未播条目 id 按新顺序传进来'
      const activeIds = ctx.pool
        .snapshot()
        .items.filter((i) => i.status !== 'playing')
        .map((i) => i.id)
      const valid = given.filter((id) => activeIds.includes(id))
      if (valid.length === 0) return `传入的 id 都不在未播队列里（用 pool_status 拿当前未播条目的 id）`
      const ordered = [...valid, ...activeIds.filter((id) => !valid.includes(id))]
      ctx.pool.reorder(ordered)
      return `已重排未播条目：${valid.length} 条按给出的顺序排前${ordered.length > valid.length ? `，其余 ${ordered.length - valid.length} 条按原顺序跟在后面` : ''}`
    }
  }),

  defineTool({
    name: 'broadcast_control',
    label: '播出控制',
    domain: 'speech',
    risk: 'danger',
    expose: { agent: true, mcp: true },
    description:
      '播出控制：pause 暂停播报（池里内容保留，主播产出一起停）/ resume 恢复接着播 / skip 掐掉正在播的这条直接播下一条（说错了、卡住了、内容过时了用）/ ' +
      'clear 清空某条车道的未播条目（在播的不受影响；返工重来、换内容方向时用，清空后记得用 speak/draft 补货，不然冷场）。直接影响正在播出或待播出的内容。',
    parameters: Type.Object({
      action: Type.Union([Type.Literal('pause'), Type.Literal('resume'), Type.Literal('skip'), Type.Literal('clear')], {
        description: 'pause 暂停 / resume 恢复 / skip 跳过当前这条 / clear 清空车道未播条目'
      }),
      lane: Type.Optional(
        Type.Union([Type.Literal('queue'), Type.Literal('next'), Type.Literal('interrupt'), Type.Literal('filler')], {
          description: 'action=clear 时清哪条车道，默认 queue（正常排队车道）'
        })
      )
    }),
    handler: (ctx, params) => {
      if (params.action === 'clear') {
        const laneMap = { queue: 'normal', next: 'next', interrupt: 'interrupt', filler: 'filler' } as const
        const lane = laneMap[params.lane ?? 'queue']
        const count = ctx.pool.snapshot().items.filter((i) => i.lane === lane && i.status !== 'playing').length
        ctx.pool.clearLane(lane)
        return `已清空 ${params.lane ?? 'queue'} 车道的 ${count} 条未播条目（在播的不受影响）——记得补货，不然要冷场`
      }
      if (ctx.caller === 'agent') {
        if (!ctx.onPlaybackControl) return '播出控制没接上，让导演在界面操作'
        ctx.onPlaybackControl(params.action)
      } else {
        if (params.action === 'pause') ctx.setPaused?.(true)
        else if (params.action === 'resume') ctx.setPaused?.(false)
        else ctx.skipCurrent?.()
      }
      return params.action === 'pause'
        ? '已暂停播报（池里的内容保留）——主播现在说不出去，等恢复'
        : params.action === 'resume'
          ? '已恢复播报'
          : '已跳过当前这条'
    }
  }),

  defineTool({
    name: 'inbox_mark',
    label: '标记动态',
    domain: 'speech',
    risk: 'write',
    expose: { agent: true },
    description:
      '标记直播间动态批次的处理结果：回过的标 handled，不想理的标 ignored。不标也行——5 分钟后自动过期，不会再提醒。事件 id 在每批动态列表每条的 [方括号] 里。',
    parameters: Type.Object({
      eventIds: Type.Array(Type.String(), { description: '动态 id 列表（批次里每条的 [le-xxx]）' }),
      state: Type.Union([Type.Literal('handled'), Type.Literal('ignored')], {
        description: 'handled=已回应，ignored=不理'
      })
    }),
    handler: (ctx, params) => ctx.markLiveEvents?.(params.eventIds, params.state) ?? '收件箱没接上'
  })
]

export const agentTools = [
  defineTool({
    name: 'ask_director',
    label: '询问用户',
    domain: 'agent',
    risk: 'write',
    expose: { agent: true },
    description:
      '需要用户（真人场控）拍板时发一张快捷确认卡：指令有歧义、缺少必须报出的硬性价格/规则、或准备做超出资料库的承诺时使用。' +
      '问完立刻按 defaultAction 继续推进，不要干等；回哪条评论、冷场怎么救、语气怎么调由你自己决定，不用请示。',
    parameters: Type.Object({
      question: Type.String({ description: '要问用户的问题，一两句话说清背景' }),
      options: Type.Optional(
        Type.Array(Type.String(), { description: '给用户的快捷选项（2~3 个），点一下就能回复' })
      ),
      timeoutSec: Type.Optional(Type.Number({ description: '等多久未答自动按默认策略，默认 60 秒' })),
      defaultAction: Type.Optional(Type.String({ description: '没等到回复时的默认处理，如「先含糊带过」' }))
    }),
    handler: (ctx, params) => {
      const timeoutSec = Math.min(Math.max(Math.round(params.timeoutSec ?? 60), 10), 600)
      if (!ctx.onDirectorAsk) {
        return `请示通道没接上，别停：${params.defaultAction?.trim() || '照原节奏继续'}`
      }
      ctx.onDirectorAsk({
        text: params.question,
        options: (params.options ?? []).filter((o) => o.trim()).slice(0, 4),
        timeoutSec,
        defaultAction: params.defaultAction?.trim() || undefined
      })
      return (
        `已请示导演（${timeoutSec} 秒没答就算过期）。继续按你的默认策略播，不要停：` +
        `${params.defaultAction?.trim() || '照原节奏继续'}`
      )
    }
  }),

  defineTool({
    name: 'ui_show',
    label: '切换界面',
    domain: 'agent',
    risk: 'read',
    expose: { agent: true, mcp: true },
    description:
      '把应用界面切到指定页（live=直播台 / voices=音色库 / sessions=场次记录 / stats=统计）。' +
      '做演示、录屏、远程指导时用：外部调用切到直播台，观众就能看到话术队列在流动。只影响界面显示，不动任何数据。',
    parameters: Type.Object({
      page: Type.String({ description: '目标页面：live/voices/sessions/stats' })
    }),
    handler: (_ctx, params) => {
      const page = params.page.trim()
      const allowed = ['live', 'voices', 'sessions', 'stats']
      if (!allowed.includes(page)) return `没有这个页面：${page}（可选 ${allowed.join(' / ')}）`
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.webContents.send(IPC.uiNavigate, page)
      }
      return `界面已切到「${page}」`
    }
  }),

  defineTool({
    name: 'agent_chat',
    label: '和内置 AI 说话',
    domain: 'agent',
    risk: 'write',
    expose: { mcp: true },
    description:
      '给内置 AI 发一条导演指令，等它这轮说完再返回回复文本。需要先选中节目。' +
      'AI 正在生成时会拒绝，等上一轮说完再发（先 agent_status 看 busy）。timeoutSec 默认 120 秒。' +
      '返回 AI 这一轮的回复文本；只说动作没说话时用 agent_status / pool_status 看结果。',
    parameters: Type.Object({
      text: Type.String({ description: '导演指令，一两句话说清要什么' }),
      timeoutSec: Type.Optional(Type.Number({ description: '等待回复的秒数，默认 120' }))
    }),
    handler: async (ctx, params) => {
      if (!ctx.agentChat) return '导演通道没接上'
      return ctx.agentChat(params.text, (params.timeoutSec ?? 120) * 1000)
    }
  }),

  defineTool({
    name: 'agent_status',
    label: '内置 AI 状态',
    domain: 'agent',
    risk: 'read',
    expose: { mcp: true },
    description:
      '看内置 AI 的运行状态：会话状态、是否开播、是否在生成（busy）、当前场景、上下文用量等。' +
      '只读无副作用。发 agent_chat 前先调它确认 busy=false。返回状态 JSON。',
    parameters: Type.Object({}),
    handler: (ctx) => JSON.stringify(ctx.agent.status(), null, 2)
  }),

  defineTool({
    name: 'status',
    label: '系统状态',
    domain: 'agent',
    risk: 'read',
    expose: { agent: true, mcp: true },
    description:
      '系统健康总览：当前节目/AI 状态/话术池/导演配置/语言模型接入/语音合成接入/评论连接器/RTMP 推流，附可操作的修复建议。' +
      '只读无副作用；排查「为什么没动静/说不出话/收不到评论」先调它。密钥只报「已配置/未配置」，谁都读不到明文。返回聚合状态 JSON。',
    parameters: Type.Object({}),
    handler: (ctx) => {
      const status = ctx.getStatus?.() ?? ctx.agent.status()
      const cfg = ctx.storage.getConfig()
      const activeId = cfg.live.activeProgramId
      const active = activeId ? ctx.storage.programList().find((p) => p.id === activeId) : undefined
      const llmConnections = ctx.storage.connectionListSafe().map((c) => ({
        id: c.id,
        名称: c.name,
        服务商: c.providerId,
        密钥: c.hasSecret ? '已配置' : '未配置',
        可用: c.ready,
        模型数: c.models.length
      }))
      const ttsConnections = ctx.storage.ttsConnectionListSafe().map((c) => ({
        id: c.id,
        名称: c.name,
        服务商: TTS_PROVIDER_SHORT[c.providerId] ?? c.providerId,
        密钥: c.hasSecret ? '已配置' : '未配置',
        可用: c.ready,
        可用模型: c.usableModels
      }))
      const connector = ctx.connector?.status() ?? null
      const stream = ctx.stream?.getStats() ?? null
      const poolStatus = ctx.pool.getStatus()

      const suggestions: string[] = []
      if (!active) suggestions.push('还没有选中节目：先在界面里选中一个节目（或外部调 program_activate）')
      if (!llmConnections.some((c) => c.可用)) {
        suggestions.push('没有可用的语言模型接入：让导演到设置 → 语言模型添加接入并填密钥')
      }
      if (!cfg.director.modelConnectionId || !cfg.director.model) {
        suggestions.push('导演大脑还没配：让导演到设置 → 语言模型给导演选接入和模型（导演不配上不了工）')
      }
      if (!ttsConnections.some((c) => c.可用)) {
        suggestions.push('没有可用的语音合成接入：让导演到设置 → 语音合成补齐凭据')
      }
      if (cfg.tts.lastTestAt === 0) suggestions.push('还没测过发音：让导演在设置 → 语音合成点一次「测试发音」')
      if (connector && connector.state !== 'connected') {
        suggestions.push(`评论连接器未连接${connector.error ? `（${connector.error}）` : ''}：确认连接器在运行、设置里的端口和 Token 正确`)
      }
      if (cfg.stream.mode === 'direct' && (!cfg.stream.serverUrl || !cfg.stream.streamKey)) {
        suggestions.push('直推模式还没配推流地址/密钥：让导演到设置 → 接入 → 推流补齐')
      }
      if (status.assetsStale === 'brain') {
        suggestions.push('导演模型/接入在会话启动后改过：要重开会话才生效（点直播台黄条的「立即应用」，或下次开播自动应用）')
      }

      return JSON.stringify({
        节目: {
          当前节目: active ? active.name : null,
          播出中: status.live === true,
          AI会话: status.state === 'stopped' ? '未启动' : `${status.state}（${status.live ? '直播' : '写稿/待命'}）`,
          正在生成: status.busy === true,
          当前场景: status.scene ?? null
        },
        AI状态: ctx.agent.status(),
        话术池: {
          未播队列: poolStatus.active,
          分车道: poolStatus.byLane,
          正在播: poolStatus.playing?.text ?? null
        },
        导演: { 名称: cfg.director.name, 模型: cfg.director.model || '（未配大脑）' },
        本场音色: (() => {
          const program = ctx.programs.getActive().program
          const session = program ? ctx.storage.sessionConfigLatest(program.id) : null
          return {
            默认音色: session?.voiceId || '（未配置）',
            本场风格指令: session?.instruction || '（未配置）'
          }
        })(),
        语言模型接入: llmConnections,
        语音合成接入: ttsConnections,
        评论连接器: connector
          ? { 状态: connector.state, 端口: connector.port, 已收事件: connector.receivedCount, 错误: connector.error }
          : '未初始化',
        RTMP推流: stream
          ? {
              模式: cfg.stream.mode === 'direct' ? '直推' : '伴侣采集',
              状态: stream.state,
              推流地址: cfg.stream.serverUrl ? '已配置' : '未配置',
              推流密钥: cfg.stream.streamKey ? '已配置' : '未配置',
              连接口令: cfg.comment.connectorToken ? '已配置' : '未配置',
              码率kbps: stream.bitrateKbps,
              错误: stream.error
            }
          : '未初始化',
        音频输出: '本机出声走系统默认输出设备（主进程音频管线，不枚举声卡）；直播伴侣采集系统声音',
        修复建议: suggestions.length > 0 ? suggestions : ['一切就绪']
      })
    }
  }),

  defineTool({
    name: 'stream_start',
    label: '开始推流',
    domain: 'agent',
    risk: 'danger',
    expose: { agent: true, mcp: true },
    description:
      '启动 RTMP 直推（对外副作用：开始向已配置的推流地址推送音频流，观众侧可见）。伴侣模式下不需要也调不了（声音由直播伴侣采集）。' +
      '第一次调用不传 confirmed：向导演发确认卡；确认后带 confirmed=true 重调才执行。推流地址/密钥只能由导演在设置里填。' +
      '返回启动结果；推流状态用 status 看。停推流/停播出用 emergency_stop（紧急）或让导演在直播台操作。',
    parameters: Type.Object({
      confirmed: Type.Optional(Type.Boolean({ description: '导演已确认 = true；不传 = 先发确认卡' }))
    }),
    handler: async (ctx, params) => {
      const stream = ctx.stream
      if (!stream) return '推流服务还没初始化'
      const stats = stream.getStats()
      if (stats.streaming) return '推流已经在进行中，不用重复启动'
      const cfg = ctx.storage.getConfig().stream
      if (cfg.mode === 'companion') {
        return '当前是伴侣模式：不需要启动推流进程，声音由直播伴侣采集系统声音。要直推 RTMP 得让导演在设置 → 接入 → 推流改成直推模式并填地址/密钥'
      }
      if (!cfg.serverUrl || !cfg.streamKey) {
        return '直推模式还没配推流地址或密钥：让导演到设置 → 接入 → 推流补齐（密钥我只看得到配没配，读不到也改不了内容）'
      }
      if (!params.confirmed) {
        return askConfirm(ctx, '启动 RTMP 直推：开始向已配置的推流地址推送音频流。\n对外副作用：观众侧可见。可随时在直播台停止。', true)!
      }
      const result = await stream.start()
      return result.ok ? 'RTMP 推流已启动（直播中）' : `推流启动失败：${result.error}`
    }
  }),

  defineTool({
    name: 'emergency_stop',
    label: '紧急停止',
    domain: 'agent',
    risk: 'danger',
    expose: { agent: true, mcp: true },
    description:
      '紧急停止：安全优先，直接执行不用确认——掐断所有声音、暂停播报、停止 AI 会话，并立即通知导演。' +
      '说错话/内容违规/导演喊停时用。返回执行结果；恢复播出由导演确认后重新启动节目。',
    parameters: Type.Object({}),
    handler: async (ctx) => {
      try {
        await ctx.onEmergencyStop?.()
        ctx.notifyTimeline?.('—— 已执行紧急停止：声音已掐断、播报已暂停、会话已停止。恢复播出请导演确认后重新启动节目 ——')
        return '已紧急停止：所有声音掐断、播报暂停、会话停止。已立即执行并通知导演'
      } catch (error) {
        return `紧急停止执行出错：${error instanceof Error ? error.message : String(error)}（请导演立即在直播台手动停止）`
      }
    }
  })
]

/**
 * 触发器域：全局触发器库的查 + 本场事件规则勾选。
 * 触发器定义在全局库；勾选属于本场配置（assets 之间零引用，docs/12）。
 */

/** 最近一次本场配置里启用了某触发器的节目 */
const sessionsUsingTrigger = (ctx: ToolCtx, triggerId: string): { id: string; name: string }[] =>
  ctx.programs
    .listPrograms()
    .filter((p) => ctx.storage.sessionConfigLatest(p.id)?.enabledTriggerIds.includes(triggerId))
    .map((p) => ({ id: p.id, name: p.name }))

export const triggerTools = [
  defineTool({
    name: 'trigger_list',
    label: '触发器列表',
    domain: 'trigger',
    risk: 'read',
    expose: { agent: true, mcp: true },
    description:
      '列出全局触发器库：id、名称、事件、模式（tool=模板直连/steer=插一句/task=派任务）、全局是否启用、被哪些节目勾选。' +
      '给节目配事件规则（trigger_set）前用它拿 id。返回 JSON 数组。',
    parameters: Type.Object({}),
    handler: (ctx) => {
      const runtime = ctx.triggers
      if (!runtime) return '触发器运行时还没初始化'
      const list = runtime.list()
      if (list.length === 0) return '触发器库是空的'
      return JSON.stringify(
        list.map((t) => ({
          id: t.id,
          名称: t.name,
          事件: t.on.event,
          模式: t.target.mode,
          全局启用: t.enabled,
          最近本场启用它的节目: sessionsUsingTrigger(ctx, t.id).map((p) => p.name)
        }))
      )
    }
  }),

  defineTool({
    name: 'trigger_get',
    label: '看触发器',
    domain: 'trigger',
    risk: 'read',
    expose: { agent: true, mcp: true },
    description:
      '看一个触发器的完整定义：事件条件、聚合/冷却/单场预算、执行内容（模板或提示词），以及被哪些节目启用。triggerId 从 trigger_list 拿。',
    parameters: Type.Object({
      triggerId: Type.String({ description: '触发器 id（trigger_list 拿）' })
    }),
    handler: (ctx, params) => {
      const runtime = ctx.triggers
      if (!runtime) return '触发器运行时还没初始化'
      const found = runtime.list().find((t) => t.id === params.triggerId.trim())
      if (!found) return `触发器 ${params.triggerId} 不存在（用 trigger_list 拿正确的 id）`
      return JSON.stringify({
        id: found.id,
        名称: found.name,
        全局启用: found.enabled,
        事件: found.on.event,
        条件过滤: found.on.filter ?? null,
        模式: found.target.mode,
        执行内容: found.target.mode === 'tool' ? (found.target.toolAction ?? null) : (found.target.promptTemplate ?? null),
        节流: found.throttle ?? null,
        最近本场启用它的节目: sessionsUsingTrigger(ctx, found.id)
      })
    }
  }),

  defineTool({
    name: 'trigger_set',
    label: '设触发器',
    domain: 'trigger',
    risk: 'write',
    expose: { agent: true, mcp: true },
    description:
      '设置一个节目最近一次本场配置启用哪些触发器（全量替换；触发器定义在全局库，本场只存勾选）。' +
      'id 必须来自 trigger_list，不存在的会被拒绝。还没做过开播配置时无法设置——先在直播台做开播配置。',
    parameters: Type.Object({
      programId: Type.String({ description: '节目 id（program_list 拿）' }),
      triggerIds: Type.Array(Type.String(), { description: '启用的触发器 id 列表（空数组 = 全关）' })
    }),
    handler: (ctx, params) => {
      const program = ctx.programs.listPrograms().find((p) => p.id === params.programId.trim())
      if (!program) return `节目 ${params.programId} 不存在（用 program_list 拿正确的 id）`
      const known = new Set(ctx.triggers?.list().map((t) => t.id) ?? [])
      const ids = [...new Set(params.triggerIds.map((id) => id.trim()).filter(Boolean))]
      const unknown = ids.filter((id) => !known.has(id))
      if (unknown.length > 0) return `这些触发器 id 不在全局触发器库：${unknown.join('、')}`
      const saved = ctx.storage.sessionConfigPatch(program.id, { enabledTriggerIds: ids })
      if (!saved) return `「${program.name}」还没做过开播配置：先在直播台做一次开播配置，再设本场事件规则`
      const names = saved.enabledTriggerIds.map((id) => triggerLabel(ctx, id))
      return `节目「${program.name}」本场已启用 ${names.length} 项事件规则${names.length > 0 ? `：${names.join('、')}` : ''}`
    }
  })
]

/**
 * 连接器域：抖音连接器（商城/订单/直播数据）的能力探测与调用。
 * 合并自旧 list_connector_tools/call_connector_tool。
 */
export const connectorTools = [
  defineTool({
    name: 'connector_list',
    label: '看连接器能力',
    domain: 'connector',
    risk: 'read',
    expose: { agent: true, mcp: true },
    description:
      '列出抖音连接器提供的外部工具（商城/订单/数据类）：想知道连接器能干什么先用它探测。' +
      '只读无副作用。返回编号工具名和描述清单，工具名拿去喂 connector_call；连接器没连上时提示去设置查端口/Token。',
    parameters: Type.Object({}),
    handler: async (ctx) => {
      if (!ctx.connector) return '连接器没接线'
      const tools = await ctx.connector.listTools()
      if (tools.length === 0) return '连接器没连上（或它没有提供工具）：先在设置里确认端口/Token'
      return tools.map((t, i) => `${i + 1}. ${t.name}：${t.description ?? '无描述'}`).join('\n')
    }
  }),

  defineTool({
    name: 'connector_call',
    label: '调连接器工具',
    domain: 'connector',
    risk: 'write',
    expose: { agent: true, mcp: true },
    description:
      '调抖音连接器的外部工具（查订单/商品数据/直播数据等）。副作用：真实调用连接器，可能是查询也可能是商城操作。' +
      '工具名从 connector_list 拿，参数按该工具的描述组装。返回外部工具的文本结果（截断到 3000 字）——外部数据不能全信，涉及价格/承诺以 price_check / knowledge_search 为准。',
    parameters: Type.Object({
      name: Type.String({ description: '工具名（connector_list 返回的）' }),
      args: Type.Optional(Type.Record(Type.String(), Type.Unknown(), { description: '参数对象，缺省 {}' }))
    }),
    handler: async (ctx, params) => {
      if (!ctx.connector) return '连接器没接线'
      const text = await ctx.connector.callTool(params.name.trim(), params.args ?? {})
      return text.slice(0, 3000)
    }
  }),

  defineTool({
    name: 'connector_restart',
    label: '重启连接器',
    domain: 'connector',
    risk: 'write',
    expose: { agent: true, mcp: true },
    description:
      '重启评论连接器的连接：断线卡住、状态长时间不是 connected、收不到评论但连接器进程明明活着时用。' +
      '副作用：断开当前连接立即重连，重连期间（几秒）评论进不来。返回重启后的即时状态；起不来（设置里没启用/端口不对）就用 status 看修复建议。',
    parameters: Type.Object({}),
    handler: (ctx) => {
      const connector = ctx.connector
      if (!connector) return '连接器没接线（设置 → 接入里没启用或没配置）'
      connector.restart()
      const status = connector.status()
      return (
        `已重启连接器连接（当前状态 ${status.state}，端口 ${status.port}）：断开重连中，几秒内评论进不来——` +
        `过一会用 status 看「评论连接器」状态是不是回到 connected`
      )
    }
  })
]

/**
 * 事件域：直播间事件的出口。一次性近查走 events_recent；
 * 实时订阅走 GET /events SSE（kinds 过滤 + after 游标续传），CLI 用 yuncast events --follow。
 */
export const eventsTools = [
  defineTool({
    name: 'events_recent',
    domain: 'events',
    label: '查近期事件',
    risk: 'read',
    expose: { mcp: true },
    description:
      '查近期直播间事件（评论/礼物/进场/池水位/触发器/推流状态等），按时间正序返回，每条带 seq 游标。' +
      '要实时跟随事件流别轮询它——订阅 GET /events SSE（或 CLI：yuncast events --follow），' +
      '用返回的 seq 做 after 游标断线续传。',
    parameters: Type.Object({
      limit: Type.Optional(Type.Number({ description: '条数，默认 50，最多 500' })),
      kinds: Type.Optional(
        Type.Array(Type.String(), {
          description: '只看这些类型（如 comment.new / gift.received / pool.low），不传 = 全部'
        })
      )
    }),
    handler: (ctx, params) => {
      if (!ctx.eventsRecent) return '事件出口没接上'
      const limit = Math.min(Math.max(Math.round(params.limit ?? 50), 1), 500)
      const kinds = params.kinds?.length ? new Set(params.kinds.map((k) => k.trim())) : undefined
      return ctx.eventsRecent(limit, kinds)
    }
  })
]

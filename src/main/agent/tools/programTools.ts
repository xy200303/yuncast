import { Type } from 'typebox'
import { PROGRAM_LANGUAGE_LABELS, CONTENT_TYPE_LABELS, type Program, type ProgramOutline } from '../../../shared/types'
import { audioProgress } from '../../project/programUnits'
import { defineTool, activeProgramId, askConfirm, triggerLabel, type ToolCtx } from './types'

const activeId = (ctx: ToolCtx): string => ctx.storage.getConfig().live.activeProgramId

const findProgram = (ctx: ToolCtx, id: string): Program | undefined =>
  ctx.programs.listPrograms().find((p) => p.id === id.trim())

const draftStats = (ctx: ToolCtx, programId: string): { total: number; ready: number; pending: number; failed: number } => {
  const all = ctx.draftUnits.list(programId)
  return {
    total: all.length,
    ready: all.filter((u) => u.status === 'ready').length,
    pending: all.filter((u) => u.status === 'pending' || u.status === 'synthesizing').length,
    failed: all.filter((u) => u.status === 'failed').length
  }
}

export const programTools = [
  defineTool({
    name: 'program_list',
    label: '节目列表',
    domain: 'program',
    risk: 'read',
    expose: { agent: true, mcp: true },
    description:
      '列出全部剧本：id、名称、简介、场次数、底稿数/音频就绪数、是不是当前剧本、版本号（updatedAt，program_save 作 expectedUpdatedAt 用）。' +
      '剧本只描述结构；人选/嗓子/语言/播出开关在「本场配置」里，用 program_get 看。返回 JSON 数组。',
    parameters: Type.Object({}),
    handler: (ctx) => {
      const programs = ctx.programs.listPrograms()
      if (programs.length === 0) return '还没有剧本：用 program_save 新建一个'
      const active = activeId(ctx)
      return JSON.stringify(
        programs.map((p) => {
          const stats = draftStats(ctx, p.id)
          return {
            id: p.id,
            name: p.name,
            theme: p.theme,
            scenes: p.plan.scenes.length,
            active: p.id === active,
            drafts: stats.total,
            audioReady: stats.ready,
            updatedAt: p.updatedAt
          }
        })
      )
    }
  }),

  defineTool({
    name: 'program_get',
    label: '看节目',
    domain: 'program',
    risk: 'read',
    expose: { agent: true, mcp: true },
    description:
      '看一个剧本的结构与本场配置：简介/场次序列/知识范围/场景进度，最近一次本场配置（内容形态/语言/风格/播出开关/卡司/触发器），' +
      '附底稿与音频就绪统计和版本号（updatedAt）。改剧本（program_save）之前先用它读一遍。' +
      'programId 从 program_list 拿。',
    parameters: Type.Object({
      programId: Type.String({ description: '剧本 id（program_list 拿）' })
    }),
    handler: (ctx, params) => {
      const program = findProgram(ctx, params.programId)
      if (!program) return `剧本 ${params.programId} 不存在（用 program_list 拿正确的 id）`
      const bound = program.id ? ctx.programs.getOutline(program.id) : null
      const stats = draftStats(ctx, program.id)
      const session = ctx.storage.sessionConfigLatest(program.id)
      const renderedProgress = audioProgress(ctx.draftUnits.list(program.id))
      return JSON.stringify({
        id: program.id,
        名称: program.name,
        简介: program.theme || '（未设定）',
        本场配置: session
          ? {
              内容形态: CONTENT_TYPE_LABELS[session.contentType],
              语言: PROGRAM_LANGUAGE_LABELS[session.language] ?? session.language,
              风格指令: session.instruction || '（未配置）',
              内容来源: session.contentSource === 'infinite' ? '边播边无限生成' : '本场话术',
              合成时机: session.synthMode,
              收尾: session.endMode,
              音频策略: session.audioPolicy,
              直播间动态交给AI: session.allowLiveEvents,
              启用触发器: session.enabledTriggerIds.map((id) => ({ id, 名称: triggerLabel(ctx, id) })),
              本场音色: session.voiceId || '（未配置）'
            }
          : '（还没做过开播配置：开播前先在弹窗里选本场音色）',
        场次: bound
          ? `${bound.scenes.length} 场（${bound.scenes.map((item) => item.title).join(' → ')}）`
          : '还没编排（scene_create 加场）',
        场景进度: `第 ${program.currentSceneIdx + 1} 场`,
        知识范围: {
          条目: program.knowledgeScope.materials === '*' ? '全部' : `${program.knowledgeScope.materials.length} 个`,
        },
        底稿统计: stats,
        音频进度: {
          单元总数: renderedProgress.total,
          就绪: renderedProgress.ready,
          合成中: renderedProgress.synthesizing,
          待合成: renderedProgress.pending,
          失败: renderedProgress.failed,
          已过期: renderedProgress.stale
        },
        当前节目: program.id === activeId(ctx),
        版本号: program.updatedAt
      })
    }
  }),

  defineTool({
    name: 'program_save',
    label: '存节目',
    domain: 'program',
    risk: 'write',
    expose: { agent: true, mcp: true },
    description:
      '新建或修改剧本结构（名称/简介/场次/知识范围）。剧本不写人选、嗓子、语言、播出开关——那些在本场配置里。' +
      '带 programId 是修改（没传的字段保持原样），不带 programId 是新建（name 必填）。' +
      '修改时建议带 expectedUpdatedAt（program_get/program_list 里的版本号）：期间有人改过了会拒绝并告诉你新版本号，重新读取后再改，不会悄悄覆盖别人的修改。',
    parameters: Type.Object({
      programId: Type.Optional(Type.String({ description: '剧本 id：修改时必传（program_list 拿），不传 = 新建' })),
      name: Type.Optional(Type.String({ description: '剧本名称（新建必填）' })),
      theme: Type.Optional(Type.String({ description: '简介：这场讲什么、给谁看' })),
      knowledgeScope: Type.Optional(
        Type.Object({
          materials: Type.Optional(Type.Union([Type.Literal('*'), Type.Array(Type.String())], { description: '素材范围：* = 全部，否则素材 id 白名单（附件随条目走，不用单独配）' }))
        })
      ),
      expectedUpdatedAt: Type.Optional(Type.Number({ description: '你读到的版本号（并发保护）：不一致就拒绝，不会覆盖别人的修改' }))
    }),
    handler: (ctx, params) => {
      const existing = params.programId ? findProgram(ctx, params.programId) : undefined
      if (params.programId && !existing) return `剧本 ${params.programId} 不存在（用 program_list 拿正确的 id）`
      if (!existing && !params.name?.trim()) return '新建剧本必须给名称（name）'
      if (!existing) {
        const dup = ctx.programs.listPrograms().find((p) => p.name === params.name!.trim())
        if (dup) return `已存在同名节目「${dup.name}」（id=${dup.id}）：要改它带 programId 调用，别重复建`
      }

      const saved = ctx.programs.saveProgram(
        {
          name: params.name?.trim() ?? existing?.name ?? '',
          theme: params.theme ?? existing?.theme ?? '',
          plan: existing?.plan ?? { scenes: [] },
          knowledgeScope: params.knowledgeScope
            ? {
                materials: params.knowledgeScope.materials ?? existing?.knowledgeScope.materials ?? '*'
              }
            : (existing?.knowledgeScope ?? { materials: '*' })
        },
        existing?.id,
        params.expectedUpdatedAt
      )
      const status = ctx.getStatus?.()
      const runningNote =
        saved.id === activeId(ctx) && status && status.state !== 'stopped'
          ? '。注意：这是当前剧本且 AI 会话在跑——结构改动重开会话/重新开播才完全生效'
          : ''
      return `${existing ? '已更新' : '已新建'}剧本「${saved.name}」（id=${saved.id}，版本号 ${saved.updatedAt}）${runningNote}`
    }
  }),


  defineTool({
    name: 'program_activate',
    label: '选中节目',
    domain: 'program',
    risk: 'write',
    expose: { agent: true, mcp: true },
    description:
      '把某个节目设为当前节目（AI 的上下文、底稿工具都跟着它走；选中后 AI 就位于该节目——预热，接着它原来的对话记录）。' +
      '正在播出的节目不受影响——播出中想换节目要先结束再开播。programId 从 program_list 拿。',
    parameters: Type.Object({
      programId: Type.String({ description: '节目 id（program_list 拿）' })
    }),
    handler: (ctx, params) => {
      const program = findProgram(ctx, params.programId)
      if (!program) return `节目 ${params.programId} 不存在（用 program_list 拿正确的 id）`
      if (program.id === activeId(ctx)) return `「${program.name}」已经是当前节目`
      ctx.programs.setActiveProgram(program.id)
      ctx.warmupProgram?.(program.id)
      const liveNote = ctx.getStatus?.()?.live
        ? '（当前正在播出的节目不受影响：这场结束后开播才用新选择）'
        : '（AI 已就位于这个节目）'
      return `已选中节目「${program.name}」${liveNote}`
    }
  }),

  defineTool({
    name: 'program_clear_content',
    label: '清空节目内容',
    domain: 'program',
    risk: 'danger',
    expose: { agent: true, mcp: true },
    description:
      '清空一个节目的全部底稿和已合成音频（不可恢复；节目配置与编排保留）。整节目推倒重写时用；正在播出的节目清不了。' +
      '内置 AI 第一次调用不传 confirmed：向导演发确认卡；确认后带 confirmed=true 重调才执行。外部调用直接执行。',
    parameters: Type.Object({
      programId: Type.Optional(Type.String({ description: '节目 id（program_list 拿），不传 = 当前节目' })),
      confirmed: Type.Optional(Type.Boolean({ description: '导演已确认 = true；不传 = 先发确认卡（仅内置 AI 侧）' }))
    }),
    handler: (ctx, params) => {
      const programId = params.programId?.trim() || activeId(ctx)
      if (!programId) return '没有指定节目，也没有当前节目（programId 从 program_list 拿）'
      const program = findProgram(ctx, programId)
      if (!program) return `节目 ${programId} 不存在（用 program_list 拿正确的 id）`
      if (ctx.getStatus?.()?.live && activeId(ctx) === program.id) {
        return '清不了：这个节目正在播出，播着的内容不能清。先结束节目再清'
      }
      const stats = draftStats(ctx, program.id)
      if (stats.total === 0) return `「${program.name}」本来就是空的`
      if (!params.confirmed) {
        const msg = askConfirm(
          ctx,
          `清空节目「${program.name}」的全部内容：\n` +
            `- ${stats.total} 段底稿删除（含 ${stats.ready} 段已合成音频，音频文件一并清理）\n` +
            `- 节目配置与编排保留\n不可恢复`
        )
        if (msg) return msg
      }
      ctx.draftUnits.clear(program.id)
      return `已清空「${program.name}」的 ${stats.total} 段底稿（含 ${stats.ready} 段音频）。段数归零，可以重新写稿了`
    }
  }),

  defineTool({
    name: 'program_preflight',
    label: '开播预检',
    domain: 'program',
    risk: 'read',
    expose: { agent: true, mcp: true },
    description:
      '开播前预检：返回检查项清单（ok/warn/block 三级），block 项存在时 program_launch 会拒绝。开播前先用它看缺什么，按 detail 提示补齐。programId 从 program_list 拿。',
    parameters: Type.Object({
      programId: Type.String({ description: '节目 id（program_list 拿）' })
    }),
    handler: (ctx, params) => {
      if (!ctx.programPlayback) return '播出服务没接上，让导演在界面做开播预检'
      return JSON.stringify(ctx.programPlayback.preflight(params.programId.trim()), null, 2)
    }
  }),

  defineTool({
    name: 'program_launch',
    label: '开播',
    domain: 'program',
    risk: 'danger',
    expose: { agent: true, mcp: true },
    description:
      '正式启动节目开播（装载底稿、打开播出通道、开始接评论）。会真的开播。预检不过返回缺什么（先 program_preflight 看清单）。' +
      '内置 AI 只有导演明说开播才用（备稿、闲聊、彩排阶段别碰），开播的是当前节目，不用传 programId；' +
      '外部调用必须传 programId，allowPartial=true 表示预制节目音频没全就绪时只播已完成部分（默认 false=拒绝）。',
    parameters: Type.Object({
      programId: Type.Optional(Type.String({ description: '节目 id（program_list 拿）。外部调用必填；内置 AI 不用传（当前节目）' })),
      allowPartial: Type.Optional(Type.Boolean({ description: '预制节目音频没全就绪时，是否只播已完成部分（默认 false=拒绝）。仅外部调用有效' }))
    }),
    handler: async (ctx, params) => {
      if (ctx.caller === 'agent') {
        if (ctx.isLiveActive?.()) return '已经在直播了，不用重复开播'
        if (!ctx.onGoLive) return '开播通道没接上，让导演从界面点「启动节目」'
        return await ctx.onGoLive()
      }
      const programId = params.programId?.trim()
      if (!programId) return '外部调用必须传 programId（program_list 拿）'
      if (!ctx.launchProgram) return '开播编排没接上，让导演从界面点「启动节目」'
      const result = await ctx.launchProgram(programId, params.allowPartial ?? false)
      return JSON.stringify(result, null, 2)
    }
  }),

  defineTool({
    name: 'program_produce_audio',
    label: '生产音频',
    domain: 'program',
    risk: 'write',
    expose: { agent: true, mcp: true },
    description:
      '生成节目音频（统一生产入口）。rolling 边播边准备的节目是「提前合成全部」：立即返回、后台逐段跑（进度看 program_audio_progress）；' +
      'prepared 预制节目全量合成、同步跑完才返回汇总，段数多要等很久，且会真实调用语音合成服务、有外部费用。' +
      '内置 AI 跑预制节目必须先向导演发确认卡（卡里写清范围、预计时长、将用的模型和音色快照），导演确认后带 confirmed=true 重调；外部调用本身是导演角色，直接执行。' +
      '开始合成时把卡司声音冻结成快照写进产物，之后换卡司不改写已有音频。已就绪且文稿没改过的单元会跳过不重蒸。programId 不传 = 当前节目。',
    parameters: Type.Object({
      programId: Type.Optional(Type.String({ description: '节目 id（program_list 拿），不传 = 当前节目' })),
      confirmed: Type.Optional(Type.Boolean({ description: '导演已确认 = true；预制节目不传 = 先发确认卡（仅内置 AI 侧）' }))
    }),
    handler: async (ctx, params) => {
      const programId = params.programId?.trim() || activeId(ctx)
      if (!programId) return '没有指定节目，也没有当前节目（programId 从 program_list 拿）'
      const program = findProgram(ctx, programId)
      if (!program) return `节目 ${programId} 不存在（用 program_list 拿正确的 id）`
      const produce = ctx.produceProgramAudio ?? ((id: string) => ctx.draftUnits.produceProgramAudio(id))
      const result = await produce(program.id)
      return result.ok
        ? `已开始为「${program.name}」后台逐段合成全部待合成文稿（进度用 program_audio_progress 看）`
        : `发起失败：${result.error}`
    }
  }),

  defineTool({
    name: 'program_audio_progress',
    label: '音频进度',
    domain: 'program',
    risk: 'read',
    expose: { agent: true, mcp: true },
    description:
      '节目音频进度：合成单元总数 / ready / synthesizing / pending / failed / stale（已过期=文稿改过的旧音频）。' +
      'program_produce_audio 后台跑的时候用它盯进度。programId 从 program_list 拿。',
    parameters: Type.Object({
      programId: Type.String({ description: '节目 id（program_list 拿）' })
    }),
    handler: (ctx, params) => {
      if (!ctx.programPlayback) return '播出服务没接上，让导演在界面看音频进度'
      const program = findProgram(ctx, params.programId)
      if (!program) return `节目 ${params.programId} 不存在（用 program_list 拿正确的 id）`
      return JSON.stringify(ctx.programPlayback.audioProgress(program.id), null, 2)
    }
  }),

  defineTool({
    name: 'program_export',
    label: '导出音频',
    domain: 'program',
    risk: 'danger',
    expose: { agent: true, mcp: true },
    description:
      '导出预制节目已生成的音频到本机目录：数据源是节目单元的预制音频资产，不重新调 TTS，导出和播放用同一批音频。' +
      '范围 = 全部章节；mode=separate 分章文件（默认）/ merged 合并为一个文件；format=mp3（默认）/ wav。' +
      '部分章节缺音频时默认阻断并列出缺哪些，明确带 onlyReady=true 才只导出已完成部分（不静默跳过）。' +
      '对外副作用：往磁盘写文件。内置 AI 第一次调用不传 confirmed：向导演发确认卡（范围/方式/格式/输出目录/预计文件数）；确认后带 confirmed=true 重调才执行。外部调用直接执行。' +
      'programId 从 program_list 拿，outputDir 必填（本机绝对路径）。',
    parameters: Type.Object({
      programId: Type.String({ description: '节目 id（program_list 拿）' }),
      outputDir: Type.String({ description: '输出目录的本机绝对路径（如 D:/out/节目名）' }),
      mode: Type.Optional(
        Type.Union([Type.Literal('separate'), Type.Literal('merged')], { description: 'separate 分章文件（默认）/ merged 合并成一个文件' })
      ),
      format: Type.Optional(Type.Union([Type.Literal('mp3'), Type.Literal('wav')], { description: '默认 mp3' })),
      onlyReady: Type.Optional(Type.Boolean({ description: '只导出已完成部分（缺音频章节不静默跳过，默认 false=缺了报错）' })),
      confirmed: Type.Optional(Type.Boolean({ description: '导演已确认 = true；不传 = 先发确认卡（仅内置主播侧）' }))
    }),
    handler: async (ctx, params) => {
      const exporter = ctx.exporter
      if (!exporter) return '导出服务还没接上，让导演在界面用导出弹窗（直播台顶栏/节目卡）'
      const program = findProgram(ctx, params.programId)
      if (!program) return `节目 ${params.programId} 不存在（用 program_list 拿正确的 id）`
      const plan = exporter.describeExportPlan(program.id)
      if (!plan.ok) return `导不了：${plan.error}`
      const missing = plan.missing ?? []
      if (missing.length > 0 && !params.onlyReady) {
        return (
          `导不了：还有 ${missing.length} 个单元缺音频——\n` +
          missing.map((item) => `- ${item.title}（${item.reason}）`).join('\n') +
          '\n先用 program_produce_audio 补齐合成，或明确带 onlyReady=true 只导出已完成部分'
        )
      }
      const mode = params.mode === 'merged' ? ('merged' as const) : ('separate' as const)
      const format = params.format === 'wav' ? ('wav' as const) : ('mp3' as const)
      const readyCount = plan.ready ?? 0
      const fileCount = mode === 'merged' ? 1 : readyCount
      if (!params.confirmed) {
        const msg = askConfirm(
          ctx,
          `导出节目音频「${program.name}」：\n` +
            `- 范围：全部 ${plan.total} 章${missing.length > 0 ? `（缺 ${missing.length} 章，仅导出已完成 ${readyCount} 章）` : ''}\n` +
            `- 方式：${mode === 'merged' ? '合并为一个文件' : '分章文件'} · 格式 ${format.toUpperCase()}\n` +
            `- 输出目录：${params.outputDir.trim()}\n` +
            `- 预计文件数：${fileCount} 个\n` +
            `注意：往本机磁盘写文件；不改动节目与音频资产，删掉产出文件即可恢复`
        )
        if (msg) return msg
      }
      const result = await exporter.export({
        programId: program.id,
        mode,
        format,
        outputDir: params.outputDir.trim(),
        loudness: false,
        onlyReady: params.onlyReady === true
      })
      if (!result.ok) {
        return result.cancelled ? `导出已取消：${result.error}` : `导出失败：${result.error}`
      }
      return (
        `导出完成：${result.files?.length ?? 0} 个文件 → ${result.outputDir}\n` +
        (result.files ?? []).map((file) => `- ${file}`).join('\n') +
        (result.warning ? `\n警告：${result.warning}` : '')
      )
    }  }),

  defineTool({
    name: 'program_scaffold',
    label: '一键搭节目',
    risk: 'write',
    domain: 'program',
    expose: { agent: true, mcp: true },
    description:
      '一条命令把一场戏搭起来：建节目（含风格指令/写稿默认语言）→ 按给的场景清单把编排排好 → 选中开播预热。' +

      '它只搭骨架（不写稿）：搭完用 draft_write/program_produce_audio 补内容；开播前必须做一次开播配置（本场音色×语言×播出开关）。' +
      '以前这些要走 6~10 次调用且 scene_create 依赖"当前节目"，没切换就把场景写到别的节目上（实测踩过）。',
    parameters: Type.Object({
      name: Type.String({ description: '节目名（唯一标识）' }),
      theme: Type.Optional(Type.String({ description: '节目说明/主题' })),

      scenes: Type.Optional(
        Type.Array(
          Type.Object({
            title: Type.String({ description: '场景名' }),
            goal: Type.String({ description: '这场要达成什么' }),
            keyPoints: Type.Optional(Type.String({ description: '必讲要点，一行一条' })),
            estDurationMin: Type.Optional(Type.Number({ description: '预计时长（分钟）' }))
          }),
          { description: '场景清单（按顺序建）；不给就留空，之后用 scene_create 补' }
        )
      ),
      activate: Type.Optional(Type.Boolean({ description: '建完就选中并预热 AI 会话（默认 true）' }))
    }),
    handler: (ctx, params) => {
      const name = params.name.trim()
      if (!name) return '剧本名不能为空'
      const program = ctx.programs.saveProgram({
        name,
        theme: params.theme?.trim() ?? '',
        plan: { scenes: [] },
        knowledgeScope: { materials: '*' }
      })
      const scenes = params.scenes ?? []
      const outline = scenes.length > 0 ? ctx.programs.getOutline(program.id) : null
      let sceneTotal = 0
      for (const scene of params.scenes ?? []) {
        ctx.programs.appendScene(program.id, {
          title: scene.title,
          goal: scene.goal,
          keyPoints: scene.keyPoints ?? '',
          estDurationMin: scene.estDurationMin
        })
        sceneTotal++
      }
      if (params.activate !== false) {
        ctx.programs.setActiveProgram(program.id)
        ctx.warmupProgram?.(program.id)
        ctx.onSceneChanged?.()
      }
      const latest = outline ? ctx.programs.getOutline(outline.id) : null
      const lines = [
        `已搭好节目「${program.name}」（id=${program.id}）`,
        `编排：${latest?.scenes.length ?? sceneTotal} 场` +
          (latest && latest.scenes.length > 0
            ? `\n${latest.scenes.map((item, i) => `  ${i + 1}. ${item.title}｜${item.goal}`).join('\n')}`
            : ''),
        params.activate !== false ? '已选中并把 AI 会话预热好。' : '没选中（activate=false）。',
        '下一步：draft_write 按场景写稿（sceneId 从这里或 scene_list 拿）→ program_produce_audio 预合成 → program_launch 开播；也可以直接 program_launch 让 AI 现场补货。'
      ]
      return lines.join('\n')
    }
  })
]

/**
 * 场景工具的「目标节目」：显式 programId 优先（MCP/批量编排时常常还没切换当前节目），
 * 否则回落到当前节目。以前只认当前节目——没切换就调用，会把场景加到别的节目的编排上（实测踩过）。
 */
function targetProgram(ctx: ToolCtx, programId?: string): { id: string; name: string } | string {
  const wanted = programId?.trim()
  if (wanted) {
    const found = ctx.storage.programList().find((p) => p.id === wanted)
    if (!found) return `节目 ${wanted} 不存在（用 program_list 拿正确的 id）`
    return { id: found.id, name: found.name }
  }
  const active = activeProgramId(ctx)
  if (!active) return '当前没有节目：先 program_save 建一个并 program_activate，或给这个工具传 programId'
  const program = ctx.storage.programList().find((p) => p.id === active)
  return { id: active, name: program?.name ?? active }
}

/** 编排工具的统一回报：动作结果 + 最新场景序列（system prompt 里的清单是出生时快照，改完以这里为准） */
function sceneListReport(action: string, outline: ProgramOutline): string {
  if (outline.scenes.length === 0) return `${action}。这个节目还没有编排，用 scene_create 重新搭`
  const list = outline.scenes
    .map((s, i) => `${i + 1}. ${s.title}（约 ${s.estDurationMin} 分钟）目标：${s.goal}`)
    .join('\n')
  return `${action}。最新场景序列（system prompt 里那份是开播时的快照，以这份为准）：\n${list}`
}

/**
 * 场景域：节目编排（场景序列）的查看/推进/跳转/编辑。
 * 合并自旧 advance_scene/goto_scene/create_scene/update_scene/remove_scene + anchorSystemTools 的 reorder_scenes。
 */
export const sceneTools = [
  defineTool({
    name: 'scene_list',
    label: '看节目编排',
    domain: 'scene',
    risk: 'read',
    expose: { agent: true, mcp: true },
    description:
      '看当前节目的编排（场景序列）：序号/标题/目标/预计时长，标出当前演到哪场，附每场 sceneId（draft_write/draft_add 的 sceneId 从这拿）。' +
      '只读不改。场景变了想推进用 scene_advance，想跳场用 scene_goto。',
    parameters: Type.Object({
      programId: Type.Optional(Type.String({ description: '看哪个节目的编排（program_list 拿 id）；不传 = 当前节目' }))
    }),
    handler: (ctx, params) => {
      const wanted = params.programId?.trim()
      const target = wanted
        ? (ctx.storage.programList().find((item) => item.id === wanted) ?? null)
        : ctx.programs.getActive().program
      if (wanted && !target) return `节目 ${wanted} 不存在（用 program_list 拿正确的 id）`
      const program = target
      const outline = program ? ctx.programs.getOutline(program.id) : null
      if (!program) return '当前没有节目：先在界面里选中一个节目（或外部调 program_activate），再看场景'
      if (!outline || outline.scenes.length === 0) {
        return '当前节目还没有编排：scene_create 加第一场就会就地建起来'
      }
      const current = ctx.programs.currentScene()
      return (
        `编排「${outline.title}」共 ${outline.scenes.length} 场：\n` +
        outline.scenes
          .map(
            (s, i) =>
              `${i + 1}. [${s.id}] ${s.title}（约 ${s.estDurationMin} 分钟）目标：${s.goal}${current && current.index === i ? ' ← 当前场' : ''}`
          )
          .join('\n')
      )
    }
  }),

  defineTool({
    name: 'scene_advance',
    label: '推进场景',
    domain: 'scene',
    risk: 'write',
    expose: { agent: true, mcp: true },
    description:
      '把节目编排推进到下一场景：当前场讲完了用。副作用：提词器刷新、装载新场景话术库。' +
      '返回新场景的目标和要点；已经是最后一场时返回提示——收尾还是循环由你自己判断。要跳场用 scene_goto。',
    parameters: Type.Object({}),
    handler: (ctx) => {
      const next = ctx.programs.advanceScene()
      if (!next) return '已经是最后一场了（或这个节目还没有编排），收尾还是从头循环由你判断'
      ctx.onSceneChanged?.()
      // 补装兜底：装池是整库的，正常早已装好；这里有新就绪的顺带进池（去重落空）
      ctx.onSceneAdvanced?.(next.index)
      return `进入第 ${next.index + 1}/${next.total} 场「${next.scene.title}」\n目标：${next.scene.goal}\n要点：${next.scene.keyPoints}`
    }
  }),

  defineTool({
    name: 'scene_goto',
    label: '跳到场景',
    domain: 'scene',
    risk: 'write',
    expose: { agent: true, mcp: true },
    description:
      '直接跳到编排里的某一场景（序号从 1 数起，scene_list 拿序号）：要跳过某场或回到前面某场时用；按顺序推进用 scene_advance。' +
      '副作用：提词器刷新、装载目标场景话术库。返回目标场的目标和要点。',
    parameters: Type.Object({
      index: Type.Number({ description: '目标场景序号，从 1 开始' })
    }),
    handler: (ctx, params) => {
      const target = ctx.programs.gotoScene(Math.floor(params.index) - 1)
      if (!target) return '没有这个场景（或本场还没有编排），序号从 1 数起'
      ctx.onSceneChanged?.()
      ctx.onSceneAdvanced?.(target.index)
      return `已跳到第 ${target.index + 1}/${target.total} 场「${target.scene.title}」\n目标：${target.scene.goal}\n要点：${target.scene.keyPoints}`
    }
  }),

  defineTool({
    name: 'scene_create',
    label: '加一场',
    domain: 'scene',
    risk: 'write',
    expose: { agent: true, mcp: true },
    description:
      '给本场编排加一个场景（还没有编排时会自动建好）。按内容自然逻辑分 1~4 场即可（如引子/核心聊点/对比或案例/互动收束），小场次不用硬凑多幕。' +
      '建完后用返回里的 sceneId 调 draft_write 写稿。position 省略 = 追加到末尾。',
    parameters: Type.Object({
      title: Type.String({ description: '场景名，比如「痛点共鸣」「催单收尾」' }),
      goal: Type.String({ description: '这场要达成什么，一句话' }),
      keyPoints: Type.String({ description: '必讲要点，一行一条' }),
      estDurationMin: Type.Optional(Type.Number({ description: '预计时长（分钟），默认 5' })),
      position: Type.Optional(Type.Number({ description: '插到第几场（序号从 1 数起），省略 = 追加到末尾' })),
      programId: Type.Optional(
        Type.String({ description: '给哪个节目的编排加场（program_list 拿 id）；不传 = 当前节目' })
      )
    }),
    handler: (ctx, params) => {
      const program = targetProgram(ctx, params.programId)
      if (typeof program === 'string') return program
      const programId = program.id
      const result = ctx.programs.appendScene(
        programId,
        {
          title: params.title,
          goal: params.goal,
          keyPoints: params.keyPoints,
          estDurationMin: params.estDurationMin
        },
        params.position
      )
      ctx.onSceneChanged?.()
      return sceneListReport('已加一场', result.outline)
    }
  }),

  defineTool({
    name: 'scene_update',
    label: '改一场',
    domain: 'scene',
    risk: 'write',
    expose: { agent: true, mcp: true },
    description:
      '改某一场的名字/目标/要点/时长（序号从 1 数起，scene_list 拿序号，只传要改的字段）。临场调整编排结构用。' +
      '副作用：提词器刷新。返回最新场景序列。',
    parameters: Type.Object({
      index: Type.Number({ description: '第几场（序号从 1 数起）' }),
      title: Type.Optional(Type.String({ description: '场景名' })),
      goal: Type.Optional(Type.String({ description: '这场要达成什么' })),
      keyPoints: Type.Optional(Type.String({ description: '必讲要点，一行一条' })),
      estDurationMin: Type.Optional(Type.Number({ description: '预计时长（分钟）' })),
      programId: Type.Optional(Type.String({ description: '改哪个节目的编排（program_list 拿 id）；不传 = 当前节目' }))
    }),
    handler: (ctx, params) => {
      const program = targetProgram(ctx, params.programId)
      if (typeof program === 'string') return program
      const programId = program.id
      const result = ctx.programs.updateScene(programId, params.index, {
        title: params.title,
        goal: params.goal,
        keyPoints: params.keyPoints,
        estDurationMin: params.estDurationMin
      })
      ctx.onSceneChanged?.()
      return sceneListReport(`已改第 ${result.index + 1} 场`, result.outline)
    }
  }),

  defineTool({
    name: 'scene_remove',
    label: '删一场',
    domain: 'scene',
    risk: 'write',
    expose: { agent: true, mcp: true },
    description:
      '删掉某一场（序号从 1 数起，scene_list 拿序号）。副作用：提词器刷新；写在这个场景里的底稿不会跟着删（变成孤儿段，可按 sceneId 用 draft_clear 清理）。' +
      '返回最新场景序列。',
    parameters: Type.Object({
      index: Type.Number({ description: '第几场（序号从 1 数起）' }),
      programId: Type.Optional(Type.String({ description: '删哪个节目的编排（program_list 拿 id）；不传 = 当前节目' }))
    }),
    handler: (ctx, params) => {
      const program = targetProgram(ctx, params.programId)
      if (typeof program === 'string') return program
      const programId = program.id
      const result = ctx.programs.removeScene(programId, params.index)
      ctx.onSceneChanged?.()
      return sceneListReport('已删一场', result.outline)
    }
  }),

  defineTool({
    name: 'scene_reorder',
    label: '场景排序',
    domain: 'scene',
    risk: 'write',
    expose: { agent: true, mcp: true },
    description:
      '调整编排场景顺序：sceneIds 必须恰好包含全部场景 id 的一个排列（先用 scene_list 拿当前场景列表）。只调顺序，场景内容不动。' +
      '返回排完的新顺序列表。',
    parameters: Type.Object({
      programId: Type.Optional(Type.String({ description: '哪个节目的编排（program_list 拿）；不传 = 当前节目' })),
      sceneIds: Type.Array(Type.String(), { description: '全部场景 id 按新顺序排列' }),
      expectedUpdatedAt: Type.Optional(Type.Number({ description: '你读到的版本号（并发保护）' }))
    }),
    handler: (ctx, params) => {
      const program = targetProgram(ctx, params.programId)
      if (typeof program === 'string') return program
      const saved = ctx.programs.reorderScenes(program.id, params.sceneIds, params.expectedUpdatedAt)
      return `已调整「${saved.title}」的场景顺序：\n${saved.scenes.map((s, i) => `${i + 1}. ${s.title}`).join('\n')}`
    }
  })
]

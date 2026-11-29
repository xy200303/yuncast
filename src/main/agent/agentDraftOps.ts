import { normalizeContext, type Model } from '@earendil-works/pi-ai'
import { describeDraftParams } from '../../shared/draftParams'
import {
  PROGRAM_LANGUAGE_LABELS,
  type DraftBriefParams,
  type ProgramOutline
} from '../../shared/types'
import type { StorageService } from '../db/StorageService'
import type { DraftUnitService } from '../project/DraftUnitService'
import type { KnowledgeService } from '../project/KnowledgeService'
import type { ProgramService } from '../project/ProgramService'
import type { PromptTemplateService } from './PromptTemplateService'
import { prepareLlmModel, resolveModelForDirector, streamLlmModel } from '../providers/llmModel'
import type { LlmApi } from '../providers/registry'
import { translateError } from '../system/errorTranslate'

export function storedBriefParams(storage: StorageService, programId: string): DraftBriefParams {
  const session = storage.sessionConfigLatest(programId)
  if (!session) return {}
  return {
    language: session.language,
    instruction: session.instruction,
    contentType: session.contentType,
    endMode: session.endMode
  }
}

function draftParamsBlock(params: DraftBriefParams): string {
  const language = params.language ?? 'auto'
  const isChinese = language === 'auto' || language === 'Chinese'
  const languageRule = isChinese
    ? '- 正文语言：中文口语（draft_write / draft_add 无需重复填写 textZh）'
    : `- 正文（含 speak 的台词）必须用${PROGRAM_LANGUAGE_LABELS[language]}写，标点也用该语言的标点；中文对照放 textZh`
  return (
    `\n\n# 本次写作参数（以这里为准：与旧记忆不一致时按这里改）\n` +
    `- ${describeDraftParams(params)}\n` +
    `${languageRule}`
  )
}

export function composeDraftBrief(
  deps: {
    storage: StorageService
    programs: ProgramService
    knowledge: KnowledgeService
    prompts: PromptTemplateService
  },
  outline: ProgramOutline,
  params: DraftBriefParams
): string {
    const program = deps.programs.getActive().program
    const scenes =
      outline.scenes.length === 0
        ? '  （还没有场次——按主题用 scene_create 建 1~3 个自然段落再分批写）'
        : outline.scenes
            .map(
              (scene, i) =>
                `  ${i + 1}. 「${scene.title}」（sceneId=${scene.id}，约 ${scene.estDurationMin} 分钟）` +
                `目标：${scene.goal}；要点：${scene.keyPoints.replace(/\n/g, '；')}`
            )
            .join('\n')
    const materials = deps.knowledge.listMaterials()
    const files = deps.knowledge.listFiles()
    const materialLines: string[] = []
    if (materials.length > 0) {
      materialLines.push(
        `- 知识条目（${materials.length} 条，可用 material_read / price_check 读全文）：` +
          materials.slice(0, 8).map((m) => `${m.name}${m.kind === 'product' && m.price > 0 ? `(¥${m.price})` : ''}`).join('、')
      )
    }
    if (files.length > 0) {
      materialLines.push(
        `- 参考资料文件（${files.length} 份，可用 knowledge_search 检索）：` +
          files.slice(0, 8).map((f) => f.name).join('、')
      )
    }
    const session = program ? deps.storage.sessionConfigLatest(program.id) : null
    const castNames = Object.keys(session?.speakerVoices ?? {})
      .map((s) => s.trim())
      .filter(Boolean)
    const isMultiCast =
      castNames.length > 0 || params.contentType === 'conversation' || params.contentType === 'roleplay'
    const castBlock = isMultiCast
      ? `\n# 本场多角色分工（写稿必须严格对齐以下角色名）\n` +
        `- 主讲（默认声音，speaker 留空或写「主讲」）\n` +
        (castNames.length > 0
          ? castNames.map((name) => `- ${name}（已配置独立声音槽位，调 draft_write / draft_add 时 speaker 严格写「${name}」）`).join('\n')
          : '- 搭档（双人/多人对谈请交替使用「主讲」与「搭档」并填好 speaker 字段）') +
        `\n- 规则：不同角色交替接话、自然抢话/捧哏/提问，每段写清楚 speaker 字段，系统会自动按角色名匹配对应音色。`
      : ''
    const briefContext = [
      program?.theme?.trim() ? `\n# 本场主题要求\n${program.theme.trim()}` : '',
      castBlock,
      session?.styleDna?.trim()
        ? `\n# 【必须严格模仿】参考音频说话风格 DNA\n${session.styleDna.trim()}\n- 写作硬要求：每一段台本都必须贴合以上说话基调、句长与停顿节奏，并自然穿插上述口癖/衔接词（每 2~3 段自然点缀 1 处，不要生硬重复）。`
        : '',
      materialLines.length > 0 ? `\n# 已上传参考资料\n${materialLines.join('\n')}` : ''
    ]
      .filter(Boolean)
      .join('\n')
    return deps.prompts.render('user.draft_brief', { scenes }) + briefContext + draftParamsBlock(params)
}

export async function polishDraftUnitOp(
  storage: StorageService,
  draftUnits: DraftUnitService,
  unitId: string,
  mode: 'oral' | 'casual' | 'concise' | 'pause'
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
    const unit = storage.draftUnitGet(unitId)
    if (!unit) return { ok: false, error: '底稿不存在' }
    const resolved = resolveModelForDirector(storage, storage.getConfig().director)
    const { model, apiKey } = await prepareLlmModel(resolved)
    const session = storage.sessionConfigLatest(unit.programId)
    const styleDna = session?.styleDna?.trim()
    const goalMap: Record<typeof mode, string> = {
      oral:
        '把这段话彻底改写成高密度、干脆利落的真人直播间现场口语：去掉散文文艺腔与书面套话，打掉连环「…吧？对吧？是不是？」反问，句句顺畅连贯直奔痛点与干货，不要乱塞死寂 <pause> 或假笑标签，保留全部事实与数字。',
      casual:
        '把这段话改得更接地气、像懂行熟人当面交实底：自然用上「说白了」「咱讲实在的」等口语衔接，节奏明快连贯，最多在真正好笑/感慨处点缀 1 个 <fx>轻笑</fx> 或 <fx>叹气</fx>（严禁写压低声音/悄悄话/耳语），保留全部事实与价格。',
      concise:
        '把这段话精简得更利落有冲劲：删掉铺垫废话、散文抒情和车轱辘话，字数压缩 25%~35%，保留最抓人的核心干货与互动钩子。',
      pause:
        '在保持原意不变的前提下，梳理自然顺畅的口播呼吸气口：长定语拆成顺口短分句，仅在真正需要情绪停顿的转折处最多放 1 个 <pause>300</pause>，需要重音强调的结论句可套 <cot text="贴近麦克风笃定加重实声说">句子</cot>（严禁写压低声音/耳语/悄悄话）。'
    }
    const systemPrompt =
      '你是资深中文口播与播客台本润色编辑。只输出改写后的最终口播正文，不要解释、不要加引号、不要加标题或前缀。严禁篡改原稿中的任何价格、参数、优惠数字。'
    const userPrompt =
      `润色目标：${goalMap[mode]}\n` +
      (styleDna ? `\n参考说话风格 DNA：\n${styleDna}\n` : '') +
      `\n原稿：\n${unit.text}`

    const stream = streamLlmModel(
      model as Model<LlmApi>,
      normalizeContext({
        systemPrompt,
        messages: [{ role: 'user', content: [{ type: 'text', text: userPrompt }], timestamp: Date.now() }]
      }),
      { apiKey, timeoutMs: 30_000, maxRetries: 1 }
    )
    let out = ''
    for await (const ev of stream) {
      if (ev.type === 'text_delta') out += ev.delta
    }
    const finalMsg = await stream.result()
    if (finalMsg.stopReason === 'error') {
      const detail = finalMsg.errorMessage || '模型调用失败'
      return { ok: false, error: translateError(detail).friendly }
    }
    if (!out.trim()) {
      out = finalMsg.content.map((part) => (part.type === 'text' ? part.text : '')).join('')
    }
    const cleaned = out.trim().replace(/^["'“”「」]+|["'“”「」]+$/g, '').trim()
    if (!cleaned) return { ok: false, error: '润色结果为空，请重试' }
    draftUnits.save(
      {
        programId: unit.programId,
        sceneId: unit.sceneId,
        variantIdx: unit.variantIdx,
        seq: unit.seq,
        text: cleaned,
        textZh: session?.language === 'Chinese' || session?.language === 'auto' ? cleaned : unit.textZh,
        bitType: unit.bitType,
        delivery: unit.delivery,
        rate: unit.rate,
        pitch: unit.pitch,
        pauseAfterMs: unit.pauseAfterMs,
        voiceId: unit.voiceId,
        speaker: unit.speaker,
        source: unit.source,
        sources: unit.sources
      },
      unit.id
    )
    return { ok: true, text: cleaned }
}

export async function rewriteDraftUnitOp(
  storage: StorageService,
  unitId: string,
  instruction: string
): Promise<{ ok: true; text: string; textZh?: string } | { ok: false; error: string }> {
    const promptGoal = instruction.trim()
    if (!promptGoal) return { ok: false, error: '先写一句改写要求' }
    const unit = storage.draftUnitGet(unitId)
    if (!unit) return { ok: false, error: '底稿不存在' }
    const resolved = resolveModelForDirector(storage, storage.getConfig().director)
    const { model, apiKey } = await prepareLlmModel(resolved)
    const session = storage.sessionConfigLatest(unit.programId)
    const styleDna = session?.styleDna?.trim()
    const isCrossBorder = Boolean(
      session?.language && session.language !== 'auto' && session.language !== 'Chinese'
    )

    const all = storage.draftUnitList(unit.programId)
    const idx = all.findIndex((item) => item.id === unit.id)
    const prevText = idx > 0 ? all[idx - 1].text.trim().slice(-120) : ''
    const nextText = idx >= 0 && idx < all.length - 1 ? all[idx + 1].text.trim().slice(0, 120) : ''

    const systemPrompt = isCrossBorder
      ? `你是资深跨境直播口播编辑。严格按要求改写指定段落，播报语言保持 ${session?.language}。只输出一个 JSON 对象（不要代码块、不要解释）：{"text":"改写后的外语播报正文","textZh":"对应中文对照翻译"}。严禁篡改原稿中的任何价格、参数、优惠数字。`
      : '你是资深中文直播口播与播客台本编辑。严格按用户指令改写这段台词：6~14 字自然短气口，禁用分号/冒号与播音腔，严禁篡改任何价格、参数、优惠数字。只输出改写后的最终口播正文，不要解释、不要加引号、不要加标题或前缀。'

    const userPrompt =
      `改写指令：${promptGoal}\n` +
      (styleDna ? `\n参考说话风格 DNA：\n${styleDna}\n` : '') +
      (prevText ? `\n前一段语境（仅供衔接，不要重写）：${prevText}` : '') +
      (nextText ? `\n后一段语境（仅供衔接，不要重写）：${nextText}` : '') +
      `\n\n待改写原稿：\n${unit.text}`

    const stream = streamLlmModel(
      model as Model<LlmApi>,
      normalizeContext({
        systemPrompt,
        messages: [{ role: 'user', content: [{ type: 'text', text: userPrompt }], timestamp: Date.now() }]
      }),
      { apiKey, timeoutMs: 30_000, maxRetries: 1 }
    )
    let out = ''
    for await (const ev of stream) {
      if (ev.type === 'text_delta') out += ev.delta
    }
    const finalMsg = await stream.result()
    if (finalMsg.stopReason === 'error') {
      return { ok: false, error: translateError(finalMsg.errorMessage || '模型调用失败').friendly }
    }
    if (!out.trim()) {
      out = finalMsg.content.map((part) => (part.type === 'text' ? part.text : '')).join('')
    }
    const raw = out.trim()
    if (!raw) return { ok: false, error: '改写结果为空，请重试' }

    if (isCrossBorder) {
      const start = raw.indexOf('{')
      const end = raw.lastIndexOf('}')
      if (start >= 0 && end > start) {
        try {
          const parsed = JSON.parse(raw.slice(start, end + 1)) as { text?: string; textZh?: string }
          const text = String(parsed.text ?? '').trim()
          const textZh = String(parsed.textZh ?? '').trim() || undefined
          if (text) return { ok: true, text, textZh }
        } catch {
          // fall through to plain text
        }
      }
    }
    const cleaned = raw.replace(/^["'“”「」]+|["'“”「」]+$/g, '').trim()
    if (!cleaned) return { ok: false, error: '改写结果为空，请重试' }
    return { ok: true, text: cleaned }
}

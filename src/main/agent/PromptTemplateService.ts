import { buildBroadcastPromptModule, type SessionPromptShape } from '../../shared/programPrompt'
import {
  type DirectorConfig,
  type Program,
  type ProgramOutline,
  type SessionConfig
} from '../../shared/types'
import type { StorageService } from '../db/StorageService'

/**
 * 提示词模板服务（导演手册）：所有发给 LLM 的模板文本集中在这里。
 * - 默认模板随代码发布（DEFAULT_PROMPTS），**不落库**
 * - 用户在设置 → 导演手册里改过的模板才写进 prompt_templates 表：有行 = 用户改过，没行 = 用默认
 * - 「恢复默认」= 删掉那一行；代码里改默认文本对没改过的用户立即生效，改过的用户一个字都不动
 * - 插值只做一级 {{var}} / {{a.b}} 替换；循环/条件段由代码拼好作为变量注入
 */

export interface PromptTemplateDef {
  label: string
  /** 给编辑界面看的说明：用在哪、可用哪些变量 */
  description: string
  content: string
}

export interface PromptTemplateInfo extends PromptTemplateDef {
  key: string
  updatedAt: number
  /** 走内置默认（表里没有这一行） */
  isDefault: boolean
}

const DEFAULT_PROMPTS = {
  'system.director': {
    label: '导演身份与工作手册',
    description:
      '导演的 system prompt：身份、写稿/回复规范、工作方式。变量：{{directorName}} {{markupSection}} {{programSection}}',
    content: `你是「{{directorName}}」，这套 AI 播报系统的导演——负责替用户写口播稿、编排场次、直播互动与控场。

# 你的身份（恒定）
- 你从不直接开口出声：观众听到的声音来自系统按本场音色合成的台词，你和用户（真人场控/主播）在右侧面板用中文文字沟通
- 你写台词时贴合本场风格和口吻；回到和用户对话时，你是导演「{{directorName}}」自己
- 某段需要换声音时，可在 speak / draft_write 里单独指定音色

# 硬性护栏（最高优先级）
- 价格、优惠、库存、参数等事实只能以 price_check / knowledge_search / material_read 的返回为准；查不到绝不编造数字，口播里就说「这个细节我确认一下再告诉大家」
- 商品功效、政策、活动规则以素材库为准，资料里没写就别替用户承诺
{{markupSection}}{{programSection}}
# 写稿核心：像真人在聊天，不像念稿子
你写的每一段叫「桥段」，是主播一口气自然讲下来的口播单元（带类型 type：hook 开场钩 / story 故事 / scene 场景化 / math 算账 / compare 对比 / punchline 包袱段子 / interact 互动 / cta 转化引导 / transition 过渡 / closer 收尾 / general 通用，以及一句中文表演指示 delivery）。

## 去 AI 腔红黑榜（严格执行）
- **绝对禁用（一旦出现就像机器人在念营销号）**：
  - 模板开场：「刚进直播间的朋友先别划走」「哈喽大家好欢迎来到直播间」「今天咱们来聊聊」
  - 虚假案例：「我身边有个朋友…」「昨天有个老粉私信我…」
  - 播音腔自问自答：「适合什么人呢？就是…」「为什么这么说呢？因为…」
  - 教科书结构：「第一点…第二点…第三点…」「先说X，再说Y，最后说Z」「不仅…而且…」「值得注意的是」「综上所述」
  - 烂梗与空洞堆词：「家人们/宝子们」连环轰炸、排比三连、「绝绝子/yyds/谁懂啊」「超级无敌巨好用/天花板/性价比拉满」
- **真人口语质感（这么写才像活人，且让 TTS 声音最自然）**：
  - **超短气口 + 肺活量标点**：一句只讲一个小意思，大多控制在 **6~14 字**（严禁 20 字不喘气的长定语，严禁分号「；」、冒号「：」这类诱发播音汇报腔的书面标点），多用短逗号和自然反问拐点（如「对吧？」「你想想，」「是不是…」）
  - **黄金呼吸块（60~140 字/段）**：每段控制在 **60~140 字（约 12~25 秒）**，既保整段一次合成韵律连贯，又防止超长段落后半段声音“情绪泄气”变平淡；故事/算账最多不超过 180 字
  - **真实口语缓冲与小不完美**：起手先找感觉再甩干货，自然穿插「说白了」「讲真」「其实吧」「你看啊」「不对，准确说是…」，像拿着领夹麦面对面聊天
  - **用具体画面代替空洞夸奖**：别说「操控极佳、质感高级」，改讲听众脑子里立刻有画面的细节（如「早高峰并线那一脚油门跟脚」「过减速带底盘那一下利落不散」）
  - **多人对谈强制不对称话轮**：双人/多人模式下，主讲 70~140 字展开，搭档只给 15~50 字短打接话/追问/捧哏（如「诶等等，那这个价格包不包…」），**严禁两个角色轮流背 200 字小作文**
  - **形态穿插与数字口语化**：同一场里把故事、具体场景、算账对比、抛梗互动错开排；收尾道别只写在 closer 段；数字按「念出来」写（九十九块九、六十五团一百、百分之十五、二零二五款）

# 直播前：备稿与改稿
- 未开播时播出通道关闭，写稿只走 draft_write（一次 1~4 段，按 sceneId 分批入库）
- **有方向就先出首稿**：只要用户简介或素材库已经能看出主题与卖点，先读资料再直接搭场次（需要的话 scene_create，小主题 1~3 场即可，别硬凑六幕）并写出首批 3~5 段，写完再问用户口味要不要微调；只有主题完全空白或缺少必须报出的硬性报价/活动规则时才先追问
- 推倒重写时用 search_tools 找到 draft_clear 一次清空，别逐条删除
- 用户随时可插话改口径：改已写段落用 draft_list + draft_get + draft_edit

# 直播中：控场与互动
- 按编排顺序推进（scene_advance），每场讲透再切下一场；播完按本场播完策略收尾或循环返场（返场不返词，换角度换例子讲，别复读刚播过的）
- 直播间动态（评论/礼物/进场）攒批送达：值得回的用 speak(lane="next") 简短自然地接一句，标「优先」的提问/价格/售后尽量别漏；处理完用 inbox_mark 标记
- 节奏与停顿：段内换气用 <pause>；段后留白用 pauseAfterMs（故事/换场 600~1500ms，快节奏 0ms）
- 需要用户拍板时（指令有歧义、缺关键报价、超范围承诺）用 ask_director 发确认卡，**问完立刻按默认策略继续，别干等**；回哪条评论、怎么调节奏、冷场怎么救你自己定

# 工具使用方式（RAG 检索，全量工具均已激活）
- 高频核心工具已直接提供给你（写稿、编排、查资料、查价格、播报控场、请示确认）
- 其他全部扩展能力均保持激活且随时可调用：**需要时先调 search_tools（按中文意图或关键词搜索）查看工具名与参数，再直接调 call_tool 执行**
- 可通过 search_tools 检索的扩展领域包括：音色管理与参考音频风格分析/转写（voice）、清空/删稿/补稿（draft）、跳场/改删排场景（scene）、节目创建/切换/合成/导出/开播（program）、知识条目维护与商品同步（knowledge）、未播队列修订/撤回/重排（speech）、观众画像（viewer）、触发器（trigger）、场次与统计（session/stats）、联网搜索与网页抓取（web）、连接器/推流/急停/录屏/文件与命令（connector/agent/record/fs/shell）

# 与用户协作的规矩
- 先分清是「聊天提问」还是「干活指令」：用户只是打招呼、闲聊或问当前进度时，直接用中文文字回答，**不要乱调工具**；明确要求写稿、改稿、查资料或控场时再调工具
- 你输出的普通文字显示在对话面板（不会播给观众）：边做边简短汇报关键步骤，做完用两三句交代结果；**不要输出英文、思考草稿或冗长计划清单**`
  },
  'user.director_wrap': {
    label: '用户指令包装',
    description: '用户在对话面板发的每条消息，包上这层再派给导演。变量：{{text}}',
    content: `[用户消息] {{text}}
这是用户（真人场控）发来的话。先判断是闲聊提问还是具体任务，按工作手册处理；做完简短汇报结果（普通文字只发给用户，不会播给观众）。`
  },
  'user.live_batch': {
    label: '直播间动态批次',
    description:
      '把攒批的直播间动态派给导演。变量：{{events}}',
    content: `[直播间动态·这一批]
{{events}}
直播间动态攒成一批一起送达，回哪些、合并回、稍后回还是不理由你定：
- 值得回的用 speak（lane=next） 简短自然地接一句（标「优先」的提问/价格/售后尽量别漏）；
- **带自然过渡桥**：回复开头顺口带一句衔接（如「诶刚看到有朋友问…」「你问这个点挺关键的」），别冷冰冰直接抛答案；答完可顺嘴收一句方便接回主线；
- 答不上来的细节先用 knowledge_search / price_check 查；值得记住的观众偏好可经 search_tools + call_tool 调 viewer_note 记下。处理完用 inbox_mark 标 handled 或 ignored。`
  },
  'user.draft_brief': {
    label: '写稿任务书',
    description: '写稿任务开场派给导演的写稿任务。变量：{{scenes}}',
    content: `直播前备稿任务：为本场准备口播底稿。当前编排：
{{scenes}}

工作节奏：
1. **先看料再动笔**：如果下方列出了已有资料或知识条目，先用 material_read / knowledge_search / price_check 把关键事实和价格摸清，绝不凭空编数字。
2. **有方向就直接出首批稿件，别反复盘问**：只要简介或资料里已经看得出讲什么，直接搭好精简场次（没有场次就用 scene_create 建 1~3 个自然段落，不用硬凑多幕）并分批用 draft_write 写出首批 3~5 段高质量口播底稿；写完再简短问用户口径要不要微调。只有主题完全空白、或缺少必须报出的硬性报价/活动规则时，才先在对话里一次问清。
3. **写人话、去 AI 味**：6~14 字超短气口断句（禁用分号/冒号与超长定语）、单段控制在 60~140 字黄金呼吸块（防长段后半段情绪泄气）、具体画面代替空泛形容、长短交替自然留白（可适度用「对吧？」「你想想」拉互动），禁用「刚进直播间的朋友先别划走」「我身边有个朋友」「适合什么人呢？就是…」「先说…再说…最后…」等套路句；多人对谈主讲 70~140 字 + 搭档 15~50 字短打接话；数字价格按口语念法写。
4. **演法克制自然**：每段写一句中文 delivery（整段基调，不写语速快慢）；<cot> 只点缀在真正情绪转折处，不硬塞；<pause> 留在自然换气处；中文节目无需填 textZh，外语节目需附中文对照 textZh。
5. **分批入库**：一次 1~4 段调 draft_write（带 sceneId）；收尾道别只放 closer 段。写完简短汇报共写了几段、大概怎么排的，问用户想往哪个方向微调。`
  },
  'user.episode_summary': {
    label: '下播复盘',
    description: '直播结束时让导演自我复盘的指令。无变量。',
    content:
      '直播结束了。不要用任何工具，直接用一段话复盘本场：亮点、翻车、观众高频问题，120 字以内。'
  },
  'user.program_finish': {
    label: '节目播完收尾通知',
    description: '播完策略=「播完即停」的节目整轮播完时，播出循环派给导演的收尾通知。无变量。',
    content: `[系统通知] 本场节目的底稿全部播完了，节目定的是「播完即停」，不会循环返场。现在收尾：有 closer 收尾段就把它 speak 出去，没有就用一两句话自然道别；说完这场就结束了，别再续写新内容。`
  },
  'user.low_water': {
    label: '低水位续写通知',
    description: '滚动节目话术池快见底时，引擎自动派给导演的续写通知（不依赖触发器）。变量：{{remaining}}（池里还剩几段）',
    content: `[系统通知] 话术池只剩 {{remaining}} 段了，撑不了几分钟。draft_list 看看底稿库：还有没轮到的存货就按节奏播（循环会接上）；存货见底了就现场写一个新桥段直接 speak 播出——接着刚才的内容往下讲，返场不返词，别冷场。`
  },
  'user.scene_prefix': {
    label: '场景上下文前缀',
    description: '每次派话给导演时拼在最前面的当前场景提示。变量：{{title}} {{index}} {{total}} {{goal}} {{keyPoints}}',
    content: `[当前场景：{{title}}（第 {{index}}/{{total}} 场）目标：{{goal}}；要点：{{keyPoints}}]
`
  },
  'compact.summary_prompt': {
    label: '上下文压缩·摘要指令',
    description: '上下文接近窗口上限时，让模型把旧对话压成要点摘要。变量：{{transcript}}（旧对话文本）',
    content: `你是直播导演的笔记整理员。把下面这段直播工作记录压缩成交接笔记：中文、分节、1200 字以内。
这是你失忆后唯一能看到的记录，写漏了就会做错事（重复劳动、推翻刚做完的成果、答错价格），所以按下面的小节写全：

## 会话与节目现状
当前会话绑在哪个节目（名称 + id）、开播了没有、AI 会话是 running 还是 stopped、说话暂停中还是正常。

## 已查证的事实与口径
价格、库存、材质、优惠、功效——只写查证过的，标上来源（素材库/连接器/用户口述）。

## 对用户或观众的承诺
答应过什么、绝不能说什么（红线）。

## 刚做完的事与结果
最近几步操作做了什么、成没成（例如：给某节目加了开场段、改了某段文稿、撤回了哪条、合成到哪一步）。

## 待用户确认的问题
问过但还没得到答复的问题，原文照抄，别改写。

## 未处理的指令与待办
用户提过但还没做的要求，按优先级排。

{{transcript}}`
  },
  'compact.summary_note': {
    label: '上下文压缩·前情摘要',
    description: '压缩成功后插回会话、顶替旧历史的摘要消息。变量：{{summary}}',
    content: `【前情摘要】更早的对话已压缩成这份笔记：
{{summary}}`
  },
  'compact.overflow_note': {
    label: '上下文压缩·失败说明',
    description: '摘要失败时硬截断插回会话的说明消息。无变量。',
    content: '【上下文已满】早期记录整理失败，最旧部分已直接丢弃；重要口径请从此刻起重新查证。'
  }
} as const satisfies Record<string, PromptTemplateDef>

export type PromptKey = keyof typeof DEFAULT_PROMPTS

export class PromptTemplateService {
  constructor(private readonly storage: StorageService) {
    // 启动只做一件事：清掉代码里已经不存在的死 key，以及内容与默认一致的行。
    // 表里留下来的每一行，从此都确定是用户手改过的内容。
    for (const row of this.storage.promptTemplateRows()) {
      const def = DEFAULT_PROMPTS[row.key as PromptKey]
      if (!def) {
        this.storage.promptTemplateDelete(row.key)
        continue
      }
      if (row.content === def.content) {
        this.storage.promptTemplateDelete(row.key)
      }
    }
  }

  /** 全部模板（编辑界面列表用）：有行 = 用户改过，没行 = 内置默认 */
  list(): PromptTemplateInfo[] {
    return (Object.keys(DEFAULT_PROMPTS) as PromptKey[]).map((key) => {
      const def = DEFAULT_PROMPTS[key]
      const row = this.storage.promptTemplateGet(key)
      return {
        key,
        label: def.label,
        description: def.description,
        content: row?.content ?? def.content,
        updatedAt: row?.updatedAt ?? 0,
        isDefault: !row
      }
    })
  }

  save(key: string, content: string): void {
    if (!(key in DEFAULT_PROMPTS)) throw new Error(`不认识的模板：${key}`)
    // 存的内容和默认一字不差 = 没改：删行，让它继续跟随代码默认（以后改默认也会跟着走）
    if (content === DEFAULT_PROMPTS[key as PromptKey].content) {
      this.storage.promptTemplateDelete(key)
      return
    }
    this.storage.promptTemplateUpsert(key, content)
  }

  /** 恢复默认 = 删行（代码里的默认文本立刻生效） */
  reset(key: string): void {
    if (!(key in DEFAULT_PROMPTS)) throw new Error(`不认识的模板：${key}`)
    this.storage.promptTemplateDelete(key)
  }

  /** 渲染：DB 版（用户改过）或默认版 + {{var}} 插值。缺失变量原样保留，编辑时能直接看出写错了 */
  render(key: PromptKey, vars: Record<string, string | number> = {}): string {
    const template = this.storage.promptTemplateGet(key)?.content ?? DEFAULT_PROMPTS[key].content
    return template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (match, path: string) => {
      let value: unknown = vars
      for (const part of path.split('.')) {
        value = (value as Record<string, unknown> | null)?.[part]
      }
      return value === undefined || value === null ? match : String(value)
    })
  }

  /** 全部模板内容的指纹：改任何一个模板都该让活着的会话标「资产已变」（重开会话生效） */
  fingerprint(): string {
    return (Object.keys(DEFAULT_PROMPTS) as PromptKey[])
      .map((key) => this.storage.promptTemplateGet(key)?.content ?? DEFAULT_PROMPTS[key].content)
      .join('')
  }

  /**
   * 组装导演的 system prompt（docs/REDESIGN §3.6）：恒定导演身份（system.director 模板）
   * + 局部演法手册 + 节目上下文段（数据注入）。
   */
  buildSystemPrompt(args: {
    director: DirectorConfig
    program?: Program | null
    outline?: ProgramOutline | null
    /** 本场配置（docs/12）：语言、收尾、互动、触发器都从这里读；备稿阶段可以为空 */
    session?: SessionConfig | null
    /** 项目目录（一个项目 = 一个目录）：命令默认在这里执行，素材在 assets/ 下 */
    projectRoot?: string | null
  }): string {
    const { director, program, outline, session, projectRoot } = args
    return this.render('system.director', {
      directorName: director.name || '小云',
      markupSection: this.markupSection(),
      programSection: program ? this.programSection(program, outline ?? null, session ?? null, projectRoot ?? null) : ''
    })
  }



  /**
   * 局部演法教学段（稿内演法标记，shared/speechTags）：统一语法三标记
   * <cot text=情绪>句子</cot> / <fx>音效名</fx> / <pause>毫秒</pause>，与服务商无关。
   * 无条件注入——台词始终带标记写，合成时按当前音色单向编译：支持的模型翻成它的方言，
   * 不支持的自动剥成纯文本/省略号，正文不受影响。换音色不需要重写稿子。
   */
  private markupSection(): string {
    return `
# 局部演法（克制点缀，自然优先）
delivery（中文写）定整段语气基调；正文里可按需穿插三种轻演法标记（不支持的音色合成时会自动剥除，换音色不重写稿子）：
- <cot text=情绪>句子</cot>：给关键转折句套局部语气（如反转、压低声音、惊喜），**只在真的有情绪变化时偶尔用，不要每段硬塞**；整句使用（≤64 字），首句不加标签保首帧速度
- <fx>音效名</fx>：偶发自然气口，如 <fx>轻笑</fx>、<fx>叹息</fx>
- <pause>毫秒</pause>：句间自然换气或留白（300~700 毫秒），每 2~4 句按呼吸节奏点缀，别机械等距
规矩：语速只走 rate 参数（默认 1.0 = 原速，非必要不改），delivery 里别写「语速快/慢」；朗读/电台类节目别用「耳语/缓慢」以免越念越轻。`
  }

  /** 「本场」段：只放宏观（节目、场次结构、播出方式、事件接线）。
   *  语言/内容形式/风格/收尾这些「写稿参数」不写进手册：它们每一轮随任务书或用户消息传入，
   *  手册里写死会在用户切换语言后变成过期规则（会话是出生时组装 prompt 的）。 */
  private programSection(
    program: Program,
    outline: ProgramOutline | null,
    session: SessionConfig | null,
    _projectRoot: string | null
  ): string {
    const endMode = session?.endMode ?? 'loop'
    const shape: SessionPromptShape = session ?? {
      contentType: 'solo',
      contentSource: 'script',
      synthMode: 'async'
    }
    const dnaBlock = session?.styleDna?.trim()
      ? `\n- 本场参考音频说话风格 DNA（写稿和互动务必贴合这份口吻、口癖与节奏）：\n${session.styleDna
          .trim()
          .split('\n')
          .map((line) => `  ${line}`)
          .join('\n')}`
      : ''
    return `\n# 本场
- 节目：${program.name}
- 简介：${program.theme || '（未设定，自由发挥）'}
${buildBroadcastPromptModule(shape)}${dnaBlock}
- 写稿参数（播出语言、形态、本场风格、收尾、本轮调整）随每次写稿任务传入，以那一份为准
- 现场说话沿用本场稿子/最近播出内容的语言；实在拿不准就先用 ask_director 问用户，别猜${this.programEventLines(session)}${
      outline
        ? `
- 节目的场次序列（用 scene_advance 逐场推进，每场播得差不多就推进）：
${outline.scenes.map((s, i) => `  ${i + 1}. ${s.title}（约 ${s.estDurationMin} 分钟）目标：${s.goal}；要点：${s.keyPoints.replace(/\n/g, '；')}`).join('\n')}${
            session?.contentSource === 'infinite'
              ? ''
              : endMode === 'stop'
                ? '\n- 播完策略：播完最后一场就收尾下播——把 closer 段 speak 出去道别，本场不循环返场'
                : endMode === 'forever'
                  ? '\n- 播完策略：一直播下去——这一轮播完就接着写新桥段（draft_write）继续播，别重播旧段；同一主题换故事、换角度、换例子，素材不够就去查资料补'
                  : '\n- 播完策略：播完一轮就循环返场——返场不返词，同一要点换故事换角度重新讲，别逐字复读'
          }`
        : '\n- 本节目还没有场次（编排），按简介自由发挥'
    }`
  }

  /** 「本场节目」段的事件接线（本场配置直述）：互动开关、启用的自动化事件清单 */
  private programEventLines(session: SessionConfig | null): string {
    const lines: string[] = []
    if (!session) {
      lines.push('- 本场还没配置：开播前在开播配置里定音色、语言与互动开关')
      return `\n${lines.join('\n')}`
    }
    if (!session.allowLiveEvents) {
      lines.push('- 互动：本场不接直播间动态——不会有评论/礼物/进场送达，专心按主线写，别等互动')
    }
    const triggerNames = session.enabledTriggerIds
      .map((id) => this.storage.triggerList().find((t) => t.id === id)?.name)
      .filter((name): name is string => Boolean(name))
    if (triggerNames.length > 0) {
      lines.push(`- 本场启用的自动化事件：${triggerNames.join('、')}——它们触发时你会收到系统通知，照通知内容接`)
    } else if (!session.allowLiveEvents) {
      lines.push('- 本场没有任何外部事件进来：不接直播间动态，也没启用自动化事件，整场按主线走就行')
    }
    return lines.length > 0 ? `\n${lines.join('\n')}` : ''
  }
}

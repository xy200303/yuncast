/**
 * 稿内演法标记：统一语法 + 按目标模型单向编译（V3 全厂商原生拟真版）。
 *
 * 稿子里只有三种与服务商无关的标准标记：
 * - <cot text=情绪描述>要演的句子</cot>  作用域演法：局部情绪/语气
 * - <fx>音效名</fx>                      点位拟声：笑声/轻笑/叹息/清嗓/换气…
 * - <pause>600</pause>                   句间停顿（毫秒）
 *
 * 合成时按音色路由编译为各厂商原生拟真方言，绝不暴力拆句增次：
 * - volcano-cot：火山复刻 2.0 expressive（cot 透传 + use_tag_parser）
 * - bailian-brackets：百炼 Qwen-Audio 系（官方 23 控制标签 + 拟声标签）
 * - minimax：MiniMax Speech（原生 <#0.6#> 精确停顿 + (laughs)/(sighs)/(breath)/(clear-throat)/(emm)）
 * - fish：Fish Audio S1/S2（原生 [laugh]/[sigh]/[breath]/[whispering]/[pause]）
 * - elevenlabs-v3：ElevenLabs v3（原生 [laughs]/[sighs]/[pause]/[whispering]）
 * - elevenlabs-ssml：ElevenLabs v2/v2.5（原生 <break time="0.6s" />）
 * - plain：其他模型安全剥除标签，保留干净口语正文与自然标点
 */

export type SpeechSegment =
  | { kind: 'text'; text: string }
  | { kind: 'cot'; style: string; text: string }
  | { kind: 'fx'; name: string }
  | { kind: 'pause'; ms: number }

export type SpeechCompileTarget =
  | 'volcano-v3'
  | 'volcano-cot'
  | 'bailian-brackets'
  | 'minimax'
  | 'fish'
  | 'elevenlabs-v3'
  | 'elevenlabs-ssml'
  | 'plain'

interface FxDialect {
  volcano3: string
  bailian: string
  minimax: string
  fish: string
  elevenlabs: string
  word: string
  style: string
}

const FX_TABLE: Record<string, FxDialect> = {
  笑声: { volcano3: '[laughs]', bailian: 'laughing', minimax: '(laughs)', fish: '[laugh]', elevenlabs: '[laughs]', word: '哈哈', style: '开怀地笑出声' },
  大笑: { volcano3: '[laughs]', bailian: 'laughing', minimax: '(laughs)', fish: '[laugh]', elevenlabs: '[laughs]', word: '哈哈', style: '开怀大笑' },
  laugh: { volcano3: '[laughs]', bailian: 'laughing', minimax: '(laughs)', fish: '[laugh]', elevenlabs: '[laughs]', word: '哈哈', style: '开怀地笑出声' },
  咯咯笑: { volcano3: '[giggles]', bailian: 'giggles', minimax: '(chuckle)', fish: '[chuckle]', elevenlabs: '[chuckles]', word: '呵呵', style: '咯咯地轻笑' },
  轻笑: { volcano3: '[chuckles]', bailian: 'giggles', minimax: '(chuckle)', fish: '[chuckle]', elevenlabs: '[chuckles]', word: '呵呵', style: '轻轻笑了一声' },
  giggle: { volcano3: '[giggles]', bailian: 'giggles', minimax: '(chuckle)', fish: '[chuckle]', elevenlabs: '[chuckles]', word: '呵呵', style: '咯咯地轻笑' },
  叹息: { volcano3: '[sighs]', bailian: 'sighing', minimax: '(sighs)', fish: '[sigh]', elevenlabs: '[sighs]', word: '唉', style: '无奈地叹一口气' },
  叹气: { volcano3: '[sighs]', bailian: 'sighing', minimax: '(sighs)', fish: '[sigh]', elevenlabs: '[sighs]', word: '唉', style: '无奈地叹一口气' },
  sigh: { volcano3: '[sighs]', bailian: 'sighing', minimax: '(sighs)', fish: '[sigh]', elevenlabs: '[sighs]', word: '唉', style: '无奈地叹一口气' },
  倒吸气: { volcano3: '[gasps]', bailian: 'gasp', minimax: '(gasps)', fish: '[gasp]', elevenlabs: '[gasps]', word: '嘶', style: '惊讶地倒吸一口气' },
  gasp: { volcano3: '[gasps]', bailian: 'gasp', minimax: '(gasps)', fish: '[gasp]', elevenlabs: '[gasps]', word: '嘶', style: '惊讶地倒吸一口气' },
  换气: { volcano3: '[exhales]', bailian: 'breath', minimax: '(breath)', fish: '[breath]', elevenlabs: '[exhales]', word: '', style: '轻轻换一口气' },
  吸气: { volcano3: '[inhales]', bailian: 'breath', minimax: '(breath)', fish: '[breath]', elevenlabs: '[inhales]', word: '', style: '轻轻吸一口气' },
  呼气: { volcano3: '[exhales]', bailian: 'sighing', minimax: '(exhale)', fish: '[sigh]', elevenlabs: '[exhales]', word: '', style: '轻轻吐出一口气' },
  breath: { volcano3: '[exhales]', bailian: 'breath', minimax: '(breath)', fish: '[breath]', elevenlabs: '[exhales]', word: '', style: '轻轻换一口气' },
  清嗓: { volcano3: '[clears throat]', bailian: 'clears throat', minimax: '(clear-throat)', fish: '[clearing throat]', elevenlabs: '[clears throat]', word: '咳嗯', style: '轻轻清一下嗓子' },
  'clear throat': { volcano3: '[clears throat]', bailian: 'clears throat', minimax: '(clear-throat)', fish: '[clearing throat]', elevenlabs: '[clears throat]', word: '咳嗯', style: '轻轻清一下嗓子' },
  咳嗽: { volcano3: '[coughs]', bailian: 'cough', minimax: '(coughs)', fish: '[cough]', elevenlabs: '[coughs]', word: '咳咳', style: '轻咳一声' },
  cough: { volcano3: '[coughs]', bailian: 'cough', minimax: '(coughs)', fish: '[cough]', elevenlabs: '[coughs]', word: '咳咳', style: '轻咳一声' },
  哼声: { volcano3: '[grunts]', bailian: 'snorts', minimax: '(snorts)', fish: '[snort]', elevenlabs: '[snorts]', word: '哼', style: '哭笑不得地轻哼一声' },
  嗤笑: { volcano3: '[scoffs]', bailian: 'snorts', minimax: '(snorts)', fish: '[snort]', elevenlabs: '[snorts]', word: '噗', style: '忍不住噗嗤轻笑一声' },
  snort: { volcano3: '[grunts]', bailian: 'snorts', minimax: '(snorts)', fish: '[snort]', elevenlabs: '[snorts]', word: '哼', style: '轻哼一声' },
  咂嘴: { volcano3: '[smacks lips]', bailian: '', minimax: '(lip-smacking)', fish: '[tsk]', elevenlabs: '[tutting]', word: '啧', style: '无奈地啧了一声' },
  啧声: { volcano3: '[clicks tongue]', bailian: '', minimax: '(lip-smacking)', fish: '[tsk]', elevenlabs: '[tutting]', word: '啧', style: '嫌弃又无奈地啧了一声' },
  吸鼻子: { volcano3: '[sniffs]', bailian: '', minimax: '(sniffs)', fish: '[sniffle]', elevenlabs: '[sniffs]', word: '', style: '轻轻吸了下鼻子' },
  沉吟: { volcano3: '', bailian: '', minimax: '(humming)', fish: '[hmm]', elevenlabs: '[hmms]', word: '嗯', style: '若有所思地轻哼沉吟' },
  犹豫: { volcano3: '', bailian: '', minimax: '(emm)', fish: '[hesitates]', elevenlabs: '[hesitates]', word: '呃', style: '边想边找词地停顿一下' }
}

const COT_STYLE_TO_VOLCANO3_TAG: [RegExp, string][] = [
  [/asmr/i, 'whispering'],
  [/放轻|温柔|体贴|共情|暖心|安抚|安慰|gentle|warm|soft/i, 'reassuring'],
  [/兴奋|激动|热情|冲劲|excited|enthusiastic/i, 'excited'],
  [/开心|愉快|欢快|喜悦|笑意|调皮|俏皮|happy|playful/i, 'happy'],
  [/惊叹|惊讶|吃惊|震惊|amazed|surprised/i, 'surprised'],
  [/好奇|疑惑|纳闷|curious/i, 'curious'],
  [/笃定|自信|肯定|有力|confident/i, 'confident'],
  [/伤心|难过|委屈|低落|sad/i, 'sad'],
  [/愤怒|生气|恼火|angry/i, 'angry'],
  [/思考|沉思|若有所思|thoughtful/i, 'thoughtful'],
  [/严肃|认真|郑重|serious/i, 'serious']
]

const COT_STYLE_TO_ENGLISH_TAG: [RegExp, string][] = [
  [/asmr|耳语|\bwhisper/i, 'whispering'],
  [/压低声音|小声|悄悄话|咬耳朵|放轻|温柔|体贴|共情|暖心|gentle|warm|softly/i, 'softly'],
  [/兴奋|激动|热情|欢快|喜悦|excited|enthusiastic/i, 'excited'],
  [/惊叹|惊讶|吃惊|震惊|amazed|surprised/i, 'surprised'],
  [/伤心|难过|委屈|低落|sad/i, 'sad'],
  [/愤怒|生气|恼火|angry/i, 'angry'],
  [/调皮|俏皮|坏笑|playful|teasing/i, 'playfully'],
  [/好奇|疑惑|纳闷|curious/i, 'curious'],
  [/严肃|认真|郑重|serious/i, 'seriously']
]

/**
 * 中文四声调强依赖声带基频（F0 > 0）：一旦局部演法写「压低声音/悄悄话/咬耳朵/耳语」，
 * 模型极易切入清音耳语态（F0=0Hz 湍流摩擦音），听感会瞬间坍塌成无声调起伏的沙哑机械音。
 * 除非明确要求 ASMR，一律归一化为「有声带振动的贴麦近讲实声」。
 */
export function normalizeVoicedCotStyle(style: string): string {
  const raw = style.replace(/"/g, '').trim()
  if (!raw || /asmr/i.test(raw)) return raw
  return raw
    .replace(/压低声音(说悄悄话)?|压低声|说悄悄话|悄悄话|咬耳朵|气声耳语|耳语|小声耳语/g, '贴近麦克风放缓加重实声说')
    .trim()
}

const MARKUP_RE =
  /<cot\s+text=(?:"([^"]*)"|'([^']*)'|([^\s>]+))\s*>|<\/cot\s*>|<fx>([\s\S]*?)<\/fx>|<pause>\s*(\d{1,5})\s*<\/pause>|<pause\s*\/?>/gi

const DEFAULT_PAUSE_MS = 500

function pauseToPunctuation(ms: number): string {
  return ms >= 650 ? '。' : '，'
}

export function parseSpeechMarkup(raw: string): SpeechSegment[] {
  const segments: SpeechSegment[] = []
  let cursor = 0
  let cotStyle: string | null = null
  let cotStart = 0
  const pushText = (text: string) => {
    if (text) segments.push({ kind: 'text', text })
  }
  for (const match of raw.matchAll(MARKUP_RE)) {
    const index = match.index
    const [full, dq, sq, bare, fxName, pauseMs] = match
    if (full.startsWith('<cot ')) {
      if (cotStyle !== null) continue
      pushText(raw.slice(cursor, index))
      cotStyle = (dq ?? sq ?? bare ?? '').trim()
      cotStart = index + full.length
      cursor = index + full.length
    } else if (full.startsWith('</cot')) {
      if (cotStyle === null) {
        pushText(raw.slice(cursor, index))
        cursor = index + full.length
        continue
      }
      pushCot(segments, cotStyle, raw.slice(cotStart, index))
      cotStyle = null
      cursor = index + full.length
    } else if (full.startsWith('<fx>')) {
      if (cotStyle !== null) continue
      pushText(raw.slice(cursor, index))
      const name = (fxName ?? '').trim()
      if (name) segments.push({ kind: 'fx', name })
      cursor = index + full.length
    } else {
      const numbered = full.startsWith('<pause>') && Number(pauseMs) > 0
      const ms = numbered ? Math.min(5000, Math.max(100, Number(pauseMs))) : DEFAULT_PAUSE_MS
      if (cotStyle !== null) {
        pushCot(segments, cotStyle, raw.slice(cotStart, index))
        cotStart = index + full.length
      } else {
        pushText(raw.slice(cursor, index))
      }
      if (ms > 0) segments.push({ kind: 'pause', ms })
      cursor = index + full.length
    }
  }
  if (cotStyle !== null) {
    const rest = raw.slice(cotStart)
    const end = rest.search(/[。！？；…!?;]/)
    if (end >= 0) {
      pushCot(segments, cotStyle, rest.slice(0, end + 1))
      pushText(rest.slice(end + 1))
    } else {
      pushCot(segments, cotStyle, rest)
    }
  } else {
    pushText(raw.slice(cursor))
  }
  return segments
}

function pushCot(segments: SpeechSegment[], style: string, text: string): void {
  let rest = text
    .replace(/<\/?cot\b[^>]*>/gi, '')
    .replace(/<fx>[\s\S]*?<\/fx>/gi, '')
    .replace(/<pause>\s*\d{1,5}\s*<\/pause>/gi, '')
  while ([...rest].length > 64) {
    const chars = [...rest]
    const window = chars.slice(0, 64).join('')
    const at = Math.max(
      window.lastIndexOf('。'),
      window.lastIndexOf('！'),
      window.lastIndexOf('？'),
      window.lastIndexOf('；'),
      window.lastIndexOf('，'),
      window.lastIndexOf('、')
    )
    const cut = at > 0 ? at + 1 : 64
    const head = chars.slice(0, cut).join('')
    if (head.trim()) segments.push({ kind: 'cot', style, text: head })
    rest = chars.slice(cut).join('')
  }
  if (rest.trim()) segments.push({ kind: 'cot', style, text: rest })
}

function englishEmotionTag(style: string): string {
  for (const [re, tag] of COT_STYLE_TO_ENGLISH_TAG) {
    if (re.test(style)) return tag
  }
  return ''
}

function volcano3EmotionTag(style: string): string {
  for (const [re, tag] of COT_STYLE_TO_VOLCANO3_TAG) {
    if (re.test(style)) return tag
  }
  return ''
}

/** 编译到目标模型原生方言（整段一次合成，零拆句） */
export function compileSpeechMarkup(raw: string, target: SpeechCompileTarget): string {
  const segments = parseSpeechMarkup(raw)
  const out: string[] = []
  let lastWasPause = false

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]
    const hasSpokenAfter = segments.slice(i + 1).some((s) => s.kind === 'text' || s.kind === 'cot')
    if (seg.kind === 'text') {
      out.push(seg.text)
      lastWasPause = false
      continue
    }

    if (seg.kind === 'pause') {
      const sec = Math.min(3, Math.max(0.15, seg.ms / 1000))
      if (target === 'minimax') {
        // MiniMax 规定 <#x#> 只能夹在可发声文本之间且不能连续出现
        if (out.length > 0 && hasSpokenAfter && !lastWasPause) {
          out.push(`<#${sec.toFixed(2)}#>`)
          lastWasPause = true
        }
      } else if (target === 'elevenlabs-ssml') {
        if (out.length > 0 && hasSpokenAfter && !lastWasPause) {
          out.push(`<break time="${sec.toFixed(1)}s" />`)
          lastWasPause = true
        }
      } else if (target === 'elevenlabs-v3' || target === 'fish') {
        if (seg.ms >= 600 && out.length > 0 && hasSpokenAfter && !lastWasPause) {
          out.push(' [pause] ')
          lastWasPause = true
        } else if (out.length > 0 && !/[，,。.！!？?；;…\s]$/.test(out[out.length - 1])) {
          out.push(pauseToPunctuation(seg.ms))
        }
      } else {
        if (out.length > 0 && !/[，,。.！!？?；;…\s]$/.test(out[out.length - 1])) {
          out.push(pauseToPunctuation(seg.ms))
        }
      }
      continue
    }

    if (seg.kind === 'cot') {
      lastWasPause = false
      if (target === 'volcano-cot') {
        const safeStyle = normalizeVoicedCotStyle(seg.style)
        out.push(safeStyle ? `<cot text="${safeStyle}">${seg.text}</cot>` : seg.text)
      } else if (target === 'volcano-v3' && !hasSpokenAfter) {
        const tag = volcano3EmotionTag(seg.style)
        out.push(tag ? `[${tag}] ${seg.text}` : seg.text)
      } else if ((target === 'fish' || target === 'elevenlabs-v3') && !hasSpokenAfter) {
        // 方括号情绪标签无闭合符 [/tag]，仅允许在段尾无后续正常句时挂载，杜绝污染后半段基频
        const tag = englishEmotionTag(seg.style)
        out.push(tag ? `[${tag}] ${seg.text}` : seg.text)
      } else {
        // 百炼 Qwen-Audio 等无闭合方括号模型：绝不注入 [whispers]/[serious] 等未闭合全局状态标签（否则后半段声带停振变机械音），句级语气统一交由 instruction 控制
        out.push(seg.text)
      }
      continue
    }

    // fx 拟声点位
    const fx = FX_TABLE[seg.name]
    if (!fx) continue
    lastWasPause = false
    if (target === 'volcano-cot') {
      if (fx.word) out.push(`<cot text="${fx.style.replace(/"/g, '')}">${fx.word}</cot>`)
    } else if (target === 'volcano-v3') {
      if (fx.volcano3) {
        out.push(` ${fx.volcano3} `)
      } else if (fx.word) {
        out.push(`${fx.word}，`)
      }
    } else if (target === 'bailian-brackets') {
      if (fx.bailian && fx.bailian !== 'breath') out.push(`[${fx.bailian}]`)
    } else if (target === 'minimax') {
      if (fx.minimax) out.push(fx.minimax)
    } else if (target === 'fish') {
      if (fx.fish) out.push(` ${fx.fish} `)
    } else if (target === 'elevenlabs-v3') {
      if (fx.elevenlabs) out.push(` ${fx.elevenlabs} `)
    } else if (out.length > 0 && !/[，,。.！!？?；;…\s]$/.test(out[out.length - 1])) {
      out.push('，')
    }
  }
  let joined = out.join('').replace(/[ \t]{2,}/g, ' ').trim()
  if (target === 'volcano-v3') {
    // 火山 3.0 官方规范 3.2：副语言标签后不要紧跟重复拟声词（如 [laughs] 哈哈哈 → [laughs]）
    joined = joined
      .replace(/(\[(?:laughs|chuckles|giggles)\])\s*(?:哈哈+|呵呵+|嘿嘿+|嘻嘻+)[，,、\s]*/g, '$1 ')
      .replace(/(\[sighs\])\s*唉+[，,、\s]*/g, '$1 ')
      .replace(/(\[coughs\])\s*咳+[，,、\s]*/g, '$1 ')
      .replace(/[ \t]{2,}/g, ' ')
      .trim()
  }
  return joined
}

export function stripSpeechTags(raw: string): string {
  if (!raw.includes('<')) return raw
  return parseSpeechMarkup(raw)
    .filter(
      (seg): seg is Extract<SpeechSegment, { kind: 'text' | 'cot' }> =>
        seg.kind === 'text' || seg.kind === 'cot'
    )
    .map((seg) => seg.text)
    .join('')
}

export function hasSpeechMarkup(raw: string): boolean {
  return /<cot\s+text=|<fx>|<pause>/.test(raw)
}

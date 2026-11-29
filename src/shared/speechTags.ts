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
  | 'volcano-cot'
  | 'bailian-brackets'
  | 'minimax'
  | 'fish'
  | 'elevenlabs-v3'
  | 'elevenlabs-ssml'
  | 'plain'

interface FxDialect {
  bailian: string
  minimax: string
  fish: string
  elevenlabs: string
  word: string
  style: string
}

const FX_TABLE: Record<string, FxDialect> = {
  笑声: { bailian: 'laughing', minimax: '(laughs)', fish: '[laugh]', elevenlabs: '[laughs]', word: '哈哈', style: '开怀地笑出声' },
  大笑: { bailian: 'laughing', minimax: '(laughs)', fish: '[laugh]', elevenlabs: '[laughs]', word: '哈哈', style: '开怀大笑' },
  laugh: { bailian: 'laughing', minimax: '(laughs)', fish: '[laugh]', elevenlabs: '[laughs]', word: '哈哈', style: '开怀地笑出声' },
  咯咯笑: { bailian: 'giggles', minimax: '(chuckle)', fish: '[chuckle]', elevenlabs: '[chuckles]', word: '呵呵', style: '咯咯地轻笑' },
  轻笑: { bailian: 'giggles', minimax: '(chuckle)', fish: '[chuckle]', elevenlabs: '[chuckles]', word: '呵呵', style: '轻轻笑了一声' },
  giggle: { bailian: 'giggles', minimax: '(chuckle)', fish: '[chuckle]', elevenlabs: '[chuckles]', word: '呵呵', style: '咯咯地轻笑' },
  叹息: { bailian: 'sighing', minimax: '(sighs)', fish: '[sigh]', elevenlabs: '[sighs]', word: '唉', style: '无奈地叹一口气' },
  叹气: { bailian: 'sighing', minimax: '(sighs)', fish: '[sigh]', elevenlabs: '[sighs]', word: '唉', style: '无奈地叹一口气' },
  sigh: { bailian: 'sighing', minimax: '(sighs)', fish: '[sigh]', elevenlabs: '[sighs]', word: '唉', style: '无奈地叹一口气' },
  倒吸气: { bailian: 'gasp', minimax: '(gasps)', fish: '[gasp]', elevenlabs: '[gasps]', word: '嘶', style: '惊讶地倒吸一口气' },
  gasp: { bailian: 'gasp', minimax: '(gasps)', fish: '[gasp]', elevenlabs: '[gasps]', word: '嘶', style: '惊讶地倒吸一口气' },
  换气: { bailian: 'breath', minimax: '(breath)', fish: '[breath]', elevenlabs: '[exhales]', word: '', style: '轻轻换一口气' },
  吸气: { bailian: 'breath', minimax: '(breath)', fish: '[breath]', elevenlabs: '[inhales]', word: '', style: '轻轻吸一口气' },
  breath: { bailian: 'breath', minimax: '(breath)', fish: '[breath]', elevenlabs: '[exhales]', word: '', style: '轻轻换一口气' },
  清嗓: { bailian: 'clears throat', minimax: '(clear-throat)', fish: '[clearing throat]', elevenlabs: '[clears throat]', word: '咳咳', style: '清清嗓子' },
  'clear throat': { bailian: 'clears throat', minimax: '(clear-throat)', fish: '[clearing throat]', elevenlabs: '[clears throat]', word: '咳咳', style: '清清嗓子' },
  咳嗽: { bailian: 'cough', minimax: '(coughs)', fish: '[cough]', elevenlabs: '[coughs]', word: '咳咳', style: '咳嗽两声' },
  cough: { bailian: 'cough', minimax: '(coughs)', fish: '[cough]', elevenlabs: '[coughs]', word: '咳咳', style: '咳嗽两声' },
  哼声: { bailian: 'snorts', minimax: '(snorts)', fish: '[snort]', elevenlabs: '[snorts]', word: '哼', style: '不屑地哼了一声' },
  嗤笑: { bailian: 'snorts', minimax: '(snorts)', fish: '[snort]', elevenlabs: '[snorts]', word: '哼', style: '嗤笑一声' },
  snort: { bailian: 'snorts', minimax: '(snorts)', fish: '[snort]', elevenlabs: '[snorts]', word: '哼', style: '不屑地哼了一声' },
  犹豫: { bailian: '', minimax: '(emm)', fish: '[hesitates]', elevenlabs: '[hesitates]', word: '嗯', style: '略带思索地停顿' }
}

const COT_STYLE_TO_BAILIAN: [RegExp, string][] = [
  [/asmr/i, 'asmr'],
  [/悄悄话|耳语|咬耳朵|压低声音|小声|悄声|whisper|hush|softly/i, 'whispers'],
  [/深沉.*呐喊|呐喊/, 'deep and loud shouting'],
  [/大喊|高喊|喊|吆喝|叫卖|shout|yell|scream/i, 'shouting'],
  [/颤抖|发抖|哆嗦|打颤|trembl/i, 'trembling'],
  [/哭|哽咽|啜泣|抽泣|含泪|落泪|cry|sobbing|tearful/i, 'crying'],
  [/伤心|难过|悲伤|委屈|低落|沮丧|心碎|sad|sorrow|upset|heartbrok/i, 'sad'],
  [/愤怒|生气|发火|恼火|气愤|怒吼|气呼呼|咬牙切齿|angry|furious|mad\b|rage/i, 'angry'],
  [/兴奋|激动|热血|高亢|亢奋|热情|欢快|喜悦|excited|thrilled|energetic|enthusiastic/i, 'excited'],
  [/惊叹|惊讶|吃惊|震惊|惊呆|不可思议|amazed|surprised|astonish/i, 'amazed'],
  [/讽刺|阴阳怪气|挖苦|嘲讽|sarcas|sardonic/i, 'sarcastic'],
  [/轻蔑|不屑|鄙视|蔑视|scorn|disdain|contempt/i, 'scornful'],
  [/好奇|疑惑|疑问|纳闷|curious|wonder|puzzl/i, 'curious'],
  [/阴森|德古拉|恐怖|吸血鬼|dracula|spooky|horror/i, 'like dracula'],
  [/无聊|倦怠|没劲|乏味|bored|dull tone/i, 'bored'],
  [/疲惫|疲倦|累了|困倦|没精神|tired|weary|exhausted/i, 'tired'],
  [/恐慌|慌张|惊慌|紧张|慌乱|发慌|panic|nervous|anxious/i, 'panicked'],
  [/调皮|俏皮|顽皮|淘气|坏笑|playful|mischievous|teasing/i, 'mischievously'],
  [/共情|温柔|体贴|安慰|暖心|心疼|温情|gentle|warm|kind|empathetic|comforting/i, 'empathetic'],
  [/不情愿|勉强|无奈|被迫|reluctant|unwilling/i, 'reluctantly'],
  [/严肃|认真|郑重|正经|庄重|serious|solemn|earnest/i, 'serious']
]

const COT_STYLE_TO_ENGLISH_TAG: [RegExp, string][] = [
  [/悄悄话|耳语|压低声音|小声|whisper|softly/i, 'whispering'],
  [/兴奋|激动|热情|欢快|喜悦|excited|enthusiastic/i, 'excited'],
  [/惊叹|惊讶|吃惊|震惊|amazed|surprised/i, 'surprised'],
  [/温柔|体贴|共情|暖心|gentle|warm/i, 'softly'],
  [/伤心|难过|委屈|低落|sad/i, 'sad'],
  [/愤怒|生气|恼火|angry/i, 'angry'],
  [/调皮|俏皮|坏笑|playful|teasing/i, 'playfully'],
  [/好奇|疑惑|纳闷|curious/i, 'curious'],
  [/严肃|认真|郑重|serious/i, 'seriously']
]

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

function bailianControlTag(style: string): string {
  for (const [re, tag] of COT_STYLE_TO_BAILIAN) {
    if (re.test(style)) return tag
  }
  return ''
}

function englishEmotionTag(style: string): string {
  for (const [re, tag] of COT_STYLE_TO_ENGLISH_TAG) {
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
        out.push(`<cot text=${seg.style}>${seg.text}</cot>`)
      } else if (target === 'bailian-brackets') {
        const tag = bailianControlTag(seg.style)
        out.push(tag ? `[${tag}]${seg.text}` : seg.text)
      } else if (target === 'fish' || target === 'elevenlabs-v3') {
        const tag = englishEmotionTag(seg.style)
        out.push(tag ? `[${tag}] ${seg.text}` : seg.text)
      } else {
        out.push(seg.text)
      }
      continue
    }

    // fx 拟声点位
    const fx = FX_TABLE[seg.name]
    if (!fx) continue
    lastWasPause = false
    if (target === 'volcano-cot') {
      if (fx.word) out.push(`<cot text=${fx.style}>${fx.word}</cot>`)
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
  return out.join('').replace(/[ \t]{2,}/g, ' ').trim()
}

/** 仅保留供单测/历史脚本调用的分片辅助（V3 主合成链路不再拆句调 TTS） */
export function splitSpeechByPauses(
  raw: string,
  maxChunks = 5,
  minSplitMs = 700,
  minChunkChars = 14
): { text: string; pauseAfterMs: number }[] {
  const segments = parseSpeechMarkup(raw)
  const rawChunks: { text: string; pauseAfterMs: number }[] = []
  let buf = ''
  const serialize = (seg: Exclude<SpeechSegment, { kind: 'pause' }>): string => {
    if (seg.kind === 'text') return seg.text
    if (seg.kind === 'cot') return `<cot text=${seg.style}>${seg.text}</cot>`
    return `<fx>${seg.name}</fx>`
  }
  for (const seg of segments) {
    if (seg.kind === 'pause') {
      if (seg.ms < minSplitMs) {
        buf += `<pause>${seg.ms}</pause>`
        continue
      }
      if (buf.trim()) {
        rawChunks.push({ text: buf.trim(), pauseAfterMs: seg.ms })
        buf = ''
      } else if (rawChunks.length > 0) {
        rawChunks[rawChunks.length - 1].pauseAfterMs = Math.min(
          5000,
          rawChunks[rawChunks.length - 1].pauseAfterMs + seg.ms
        )
      }
    } else {
      buf += serialize(seg)
    }
  }
  if (buf.trim()) rawChunks.push({ text: buf.trim(), pauseAfterMs: 0 })
  if (rawChunks.length <= 1) return rawChunks

  const merged: { text: string; pauseAfterMs: number }[] = []
  for (const chunk of rawChunks) {
    const plainLen = stripSpeechTags(chunk.text).trim().length
    if (plainLen === 0) continue
    if (merged.length > 0) {
      const prev = merged[merged.length - 1]
      const prevLen = stripSpeechTags(prev.text).trim().length
      if (plainLen < minChunkChars || prevLen < minChunkChars || merged.length >= maxChunks) {
        const joinPause = prev.pauseAfterMs >= 200 ? `<pause>${prev.pauseAfterMs}</pause>` : ''
        prev.text = `${prev.text}${joinPause}${chunk.text}`
        prev.pauseAfterMs = chunk.pauseAfterMs
        continue
      }
    }
    merged.push({ ...chunk })
  }
  return merged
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

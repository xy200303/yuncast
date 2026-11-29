/**
 * 显示稿 → 语音稿（TTS 只念语音稿）。
 *
 * 包含四层拟真清洗与口语归一（仅作用于正文，严守不破坏 <cot>/<fx>/<pause> 演法标记）：
 * 1. 句首 @昵称 转自然称呼（"@桃子 ..." → "桃子朋友，..."）
 * 2. 括号舞台提示转标准 <fx>/<pause> 标记
 * 3. 项目级发音纠偏词典替换（多音字 / 专有名词 / 品牌简称，卡片展示原文不动）
 * 4. 中文口语文本归一（年份 2025款→二零二五款、百分比 15%→百分之十五、范围 25~35岁→二十五到三十五岁、
 *    温度 25℃→二十五度、价格 ¥99.9→九十九块九、分数 1/3→三分之一），避免不同 TTS 念崩
 */

/** 泛称：昵称不适合直接称呼时用 */
const GENERIC = '这位朋友'

/** 昵称里不该念出来的字符：emoji、装饰符号、空白 */
const UNSPEAKABLE =
  /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}·•_\-—~!！?？@#￥%…&*+=|/\\<>\[\]{}()（）「」""'']/u

function isSpeakableName(name: string): boolean {
  if (!name) return false
  if (name.length > 8) return false
  if (/\d/.test(name)) return false
  if (/^[a-zA-Z\s.]+$/.test(name)) return false
  if (UNSPEAKABLE.test(name)) return false
  return true
}

/** 括号内常见的舞台动作描述 → 标准演法标记，避免 TTS 原样念出“括号轻笑括号” */
const STAGE_CUE_RULES: [RegExp, string][] = [
  [/[（(]\s*(?:轻笑|笑声|微笑|笑了笑|哈哈|笑)\s*[）)]/g, '<fx>轻笑</fx>'],
  [/[（(]\s*(?:大笑|开怀大笑)\s*[）)]/g, '<fx>笑声</fx>'],
  [/[（(]\s*(?:叹气|叹息|轻叹)\s*[）)]/g, '<fx>叹息</fx>'],
  [/[（(]\s*(?:清嗓|清清嗓子|咳嗽)\s*[）)]/g, '<fx>清嗓</fx>'],
  [/[（(]\s*(?:停顿|稍顿|停一下|换气)\s*[）)]/g, '<pause>500</pause>']
]

const CN_DIGITS = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九']

/** 逐位念数字（用于年份 2025 → 二零二五） */
function digitsToZh(numStr: string): string {
  return [...numStr].map((ch) => CN_DIGITS[Number(ch)] ?? ch).join('')
}

/** 0~99999 整数转自然中文口语（15 → 十五，105 → 一百零五，200 → 两百，99 → 九十九） */
function intToZh(n: number): string {
  if (!Number.isFinite(n) || n < 0) return String(n)
  n = Math.floor(n)
  if (n < 10) return CN_DIGITS[n]
  if (n < 20) return `十${n % 10 === 0 ? '' : CN_DIGITS[n % 10]}`
  if (n < 100) {
    const tens = Math.floor(n / 10)
    const ones = n % 10
    return `${CN_DIGITS[tens]}十${ones === 0 ? '' : CN_DIGITS[ones]}`
  }
  if (n < 10000) {
    const units = ['', '十', '百', '千']
    const s = String(n)
    let out = ''
    let zero = false
    for (let i = 0; i < s.length; i++) {
      const d = Number(s[i])
      const pos = s.length - 1 - i
      if (d === 0) {
        zero = true
      } else {
        if (zero && out) out += '零'
        zero = false
        out += `${CN_DIGITS[d]}${units[pos]}`
      }
    }
    return out
  }
  const wan = Math.floor(n / 10000)
  const rest = n % 10000
  if (rest === 0) return `${intToZh(wan)}万`
  const padZero = rest < 1000 ? '零' : ''
  return `${intToZh(wan)}万${padZero}${intToZh(rest)}`
}

/** 小数或整数转中文口语（25.8 → 二十五点八） */
function numberToZh(raw: string): string {
  const [intPart, fracPart] = raw.split('.')
  const n = Number(intPart)
  if (!Number.isFinite(n) || intPart.length > 6) return raw
  const zhInt = intToZh(n)
  if (!fracPart) return zhInt
  return `${zhInt}点${digitsToZh(fracPart)}`
}

/** 价格转口语（¥99.9 → 九十九块九，¥199 → 一百九十九元） */
function priceToZh(raw: string): string {
  const [intPart, fracPart] = raw.split('.')
  const n = Number(intPart)
  if (!Number.isFinite(n) || intPart.length > 6) return raw
  const zhInt = intToZh(n)
  if (!fracPart || /^0+$/.test(fracPart)) return `${zhInt}元`
  if (fracPart.length === 1) return `${zhInt}块${CN_DIGITS[Number(fracPart)] ?? fracPart}`
  return `${zhInt}点${digitsToZh(fracPart)}元`
}

/** 仅对标签之外的纯文本段执行口语归一与词典替换，确保 <cot>/<fx>/<pause> 完整无损 */
const TAG_SPLIT_RE = /(<cot\s+text=(?:"[^"]*"|'[^']*'|[^\s>]+)\s*>|<\/cot\s*>|<fx>[\s\S]*?<\/fx>|<pause>\s*\d{1,5}\s*<\/pause>|<pause\s*\/?>)/gi

function normalizeSpokenChunk(chunk: string, lexiconEntries: [string, string][]): string {
  let out = chunk

  // 1. 项目自定义读音词典（长词优先，避免短词误抢）
  for (const [from, to] of lexiconEntries) {
    if (from && out.includes(from)) {
      out = out.split(from).join(to)
    }
  }

  // 2. 年份与年款（2025款 / 2024年 → 二零二五款 / 二零二四年）
  out = out.replace(/(?<!\d)(19\d{2}|20\d{2})(?=[年款届代])/g, (_m, yr: string) => digitsToZh(yr))

  // 3. 人民币价格（¥99.9 / ￥199 → 九十九块九 / 一百九十九元）
  out = out.replace(/[¥￥]\s*(\d+(?:\.\d{1,2})?)/g, (_m, num: string) => priceToZh(num))

  // 4. 百分比（15% / 3.5% → 百分之十五 / 百分之三点五）
  out = out.replace(/(?<!\d)(\d+(?:\.\d+)?)%/g, (_m, num: string) => `百分之${numberToZh(num)}`)

  // 5. 温度（25℃ / 36.5°C → 二十五度 / 三十六点五度）
  out = out.replace(/(?<!\d)(-?)(\d+(?:\.\d+)?)\s*(?:℃|°C)/gi, (_m, sign: string, num: string) =>
    `${sign ? '零下' : ''}${numberToZh(num)}度`
  )

  // 6. 数值范围（25~35岁 / 10-20秒 / 3～5天 → 二十五到三十五岁）
  out = out.replace(
    /(?<!\d)(\d+(?:\.\d+)?)\s*[~～\-—]\s*(\d+(?:\.\d+)?)(?=[岁秒分钟小时天周月年个单件箱瓶台万千百元块米厘米公里克千克斤度])/g,
    (_m, a: string, b: string) => `${numberToZh(a)}到${numberToZh(b)}`
  )

  // 7. 常见分数（1/3 → 三分之一，避免念成“一斜杠三”）
  out = out.replace(/(?<!\d)(\d{1,2})\/(\d{1,2})(?!\d)/g, (m, num: string, den: string) => {
    const a = Number(num)
    const b = Number(den)
    if (a <= 0 || b <= 1 || b > 20 || a > b) return m
    return `${intToZh(b)}分之${intToZh(a)}`
  })

  // 8. 常见复合斜杠单位（元/月、元/天、元/斤 → 元每月、元每天）
  out = out.replace(/([元块万千])\/([月天日年周次斤箱盒瓶件])/g, '$1每$2')

  // 9. 常见中文口播单位与团购表达（65团100 → 六十五团一百；300km → 三百公里；500ml → 五百毫升；24h → 二十四小时）
  out = out.replace(/(?<!\d)(\d{1,5})\s*团\s*(\d{1,5})(?!\d)/g, (_m, a: string, b: string) => `${intToZh(Number(a))}团${intToZh(Number(b))}`)
  out = out.replace(/(?<!\d)(\d+(?:\.\d+)?)\s*km\b/gi, (_m, n: string) => `${numberToZh(n)}公里`)
  out = out.replace(/(?<!\d)(\d+(?:\.\d+)?)\s*ml\b/gi, (_m, n: string) => `${numberToZh(n)}毫升`)
  out = out.replace(/(?<!\d)(\d+(?:\.\d+)?)\s*kg\b/gi, (_m, n: string) => `${numberToZh(n)}公斤`)
  out = out.replace(/(?<!\d)(\d+(?:\.\d+)?)\s*g\b/gi, (_m, n: string) => `${numberToZh(n)}克`)
  out = out.replace(/(?<!\d)(\d{1,3})\s*h\b/gi, (_m, n: string) => `${intToZh(Number(n))}小时`)
  // 书面分号/冒号容易诱发播音汇报腔：在中文语境下柔化为短逗号，提升口语自然度
  out = out.replace(/([一-鿿])[；;：:]/g, '$1，')

  return out
}

/**
 * 把显示稿清洗为更自然、无机器腔杂音的口语语音稿：
 * 1. 句首 @昵称 转自然称呼（"@桃子 ..." → "桃子朋友，..."）
 * 2. 括号内舞台提示转标准 <fx>/<pause> 标记
 * 3. 清理残留 Markdown 格式符号与不可念 Emoji，保留 <cot>/<fx>/<pause> 标记
 * 4. 应用项目发音词典 + 中文口语文本归一
 */
export function toSpeechText(display: string, pronunciationDict?: Record<string, string>): string {
  let text = display.trim()
  if (!text) return text

  // 句首的 @昵称（允许 @ 前后有空白）
  const match = text.match(/^\s*@\s*(\S+)\s*([\s\S]*)$/)
  if (match) {
    const rawName = match[1]
    const rest = match[2].trim()
    const name = isSpeakableName(rawName) ? `${rawName}朋友` : GENERIC
    if (!rest) return `${name}，`
    const joiner = /^[，,。.！!？?；;：:]/.test(rest) ? '' : '，'
    text = `${name}${joiner}${rest}`
  }

  // 括号舞台动作转标准演法标记
  for (const [pattern, replacement] of STAGE_CUE_RULES) {
    text = text.replace(pattern, replacement)
  }

  // 剥离误入台词的 Markdown 标记（保留 <cot>/<fx>/<pause>）与不可念 emoji
  text = text
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^\s*#{1,6}\s+/gm, '')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()

  // 按演法标签切分，只对正文做发音词典替换与中文口语归一
  const lexiconEntries = Object.entries(pronunciationDict ?? {})
    .map(([k, v]) => [k.trim(), String(v ?? '').trim()] as [string, string])
    .filter(([k, v]) => k.length > 0 && v.length > 0)
    .sort((a, b) => b[0].length - a[0].length)

  const parts = text.split(TAG_SPLIT_RE)
  return parts
    .map((part, idx) => (idx % 2 === 1 ? part : normalizeSpokenChunk(part, lexiconEntries)))
    .join('')
}

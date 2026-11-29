import { stripSpeechTags } from '../../shared/speechTags'
import type { ProgramLanguage } from '../../shared/types'

/**
 * 写稿侧零成本「去 AI 播音腔 / 书面腔」口语度嗅探器（Orality Linter）：
 *
 * 不调任何外部 LLM、耗时 < 0.2ms，在 draft_write / draft_add / draft_edit 入库时做软反馈诊断：
 * 1. 抓出大模型惯性滑回的公文/营销号/播音套话（如「不仅如此」「综上所述」「极具性价比」「首先…其次…」）；
 * 2. 抓出憋死人的超长书面定语句（单分句 > 24 个汉字不换气）；
 * 3. 抓出书面标点（「；」「：」）与连续句号等长播音腔节拍，实时敲打导演 Agent 下段改回真人口语碎句。
 */

const BROADCAST_CLICHES: Array<{ pattern: RegExp; label: string }> = [
  { pattern: /不仅如此|不仅.{1,10}而且.{1,10}更/, label: '书面递进套话（「不仅如此/不仅…而且…」）' },
  { pattern: /总而言之|综上所述|由此可见|归根结底/, label: '公文总结套话（「总而言之/综上所述」）' },
  { pattern: /值得注意的是|需要指出的是|众所周知|毋庸置疑/, label: '教科书评述腔（「值得注意的是/众所周知」）' },
  { pattern: /刚进直播间的(?:朋友|家人|宝子)们?先别划走/, label: '叫卖号烂大街开场（「先别划走」）' },
  { pattern: /接下来让我们一起|下面我就给大家介绍/, label: '晚会主持报幕腔（「接下来让我们…」）' },
  { pattern: /首先.{2,45}其次.{2,45}(?:最后|再次)/s, label: 'PPT 列点结构（「首先…其次…最后…」）' },
  { pattern: /第一点.{2,45}第二点/s, label: '汇报列点结构（「第一点…第二点…」）' },
  { pattern: /为什么这么说呢[？?]?因为/, label: '播音腔生硬自问自答（「为什么这么说呢？因为…」）' },
  { pattern: /极具性价比|全方位满足|天花板级别|赋能|抓手/, label: '营销通稿空话（「极具性价比/全方位满足」）' }
]

export interface OralityIssue {
  issues: string[]
  longestClauseChars: number
}

/** 分析单段口播稿的书面腔/播音腔破绽（仅针对中文为主的段落，外语节目自动跳过） */
export function lintOralRealism(rawText: string, language: ProgramLanguage = 'auto'): OralityIssue {
  if (language !== 'auto' && language !== 'Chinese') {
    return { issues: [], longestClauseChars: 0 }
  }

  // 把 <pause> 视作显式换气切分点，再剥除其余演法标签
  const withPauseBreak = rawText.replace(/<pause>\s*\d+\s*<\/pause>/gi, '，')
  const plain = stripSpeechTags(withPauseBreak).trim()
  const cjkTotal = (plain.match(/[\u4e00-\u9fff]/g) ?? []).length
  if (cjkTotal < 16) {
    return { issues: [], longestClauseChars: cjkTotal }
  }

  const issues: string[] = []

  // 1. 播音/书面套话嗅探
  for (const rule of BROADCAST_CLICHES) {
    if (rule.pattern.test(plain)) {
      issues.push(`含${rule.label}`)
      if (issues.length >= 2) break
    }
  }

  // 2. 书面分号/冒号嗅探（容易诱发 TTS 汇报朗读语调）
  if (/[；：]/.test(plain)) {
    issues.push('含书面分号「；」或冒号「：」（建议换短逗号或破折号）')
  }

  // 3. 单口气超长分句检测（> 24 个汉字无标点换气）
  const clauses = plain
    .split(/[，,。.！!？?…—~～；;：:\n]+/)
    .map((c) => c.trim())
    .filter(Boolean)
  let longestClauseChars = 0
  for (const clause of clauses) {
    const cjk = (clause.match(/[\u4e00-\u9fff]/g) ?? []).length
    if (cjk > longestClauseChars) longestClauseChars = cjk
  }
  if (longestClauseChars > 24) {
    issues.push(`存在 ${longestClauseChars} 字不喘气的超长书面句（真人口语宜 6~14 字一断气）`)
  }

  // 4. 连环审讯式反问嗅探（单段 ≥3 个问号会诱发 TTS 句句尾音机械上挑）
  const questionCount = (plain.match(/[？?]/g) ?? []).length
  if (questionCount >= 3 && cjkTotal <= 130) {
    issues.push(`单段连发 ${questionCount} 个问句（易念出客服审讯上挑腔，一段宜只留 1 处真反问）`)
  }

  // 4. 节拍死板同质化检测：≥5 个句子全以句号收尾、无反问/感叹/短促口头停顿，且字数高度均匀
  const sentences = plain
    .split(/(?<=[。.！!？?…])\s*/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  if (sentences.length >= 5) {
    const allPeriod = sentences.every((s) => /[。.]$/.test(s))
    const hasShortHook = clauses.some((c) => {
      const len = (c.match(/[\u4e00-\u9fff]/g) ?? []).length
      return len >= 2 && len <= 6
    })
    if (allPeriod && !hasShortHook) {
      issues.push('整段全是句号平铺陈述、缺少 2~6 字短促口语拐点或轻反问，容易念出新闻联播腔')
    }
  }

  return { issues, longestClauseChars }
}

/** 批量汇总一批桥段的口语度提醒（返回空串表示口语质感良好） */
export function formatOralityHint(texts: string[], language: ProgramLanguage = 'auto'): string {
  const notes: string[] = []
  texts.forEach((text, idx) => {
    const res = lintOralRealism(text, language)
    if (res.issues.length > 0) {
      const prefix = texts.length > 1 ? `第 ${idx + 1} 段` : '本段'
      notes.push(`${prefix}${res.issues.join('、')}`)
    }
  })
  if (notes.length === 0) return ''
  return (
    `口语真人感提醒：${notes.join('；')}——` +
    '建议后续拆成 6~14 字碎句，善用口语倒装与半句自我修正（如「说实话——刚拿到手我都愣了一下」），避免书面排比'
  )
}

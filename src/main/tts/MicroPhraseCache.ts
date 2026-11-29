import { existsSync } from 'node:fs'
import type { ProgramLanguage } from '../../shared/types'
import type { StorageService } from '../db/StorageService'
import type { TtsService } from './TtsService'

/**
 * 零延迟微短语预热与复用池（MicroPhraseCache）：
 *
 * 复用 TtsService 的内容寻址磁盘缓存（tts_cache）：每个音色一生只需合成一次极短口头禅（<1s），
 * 之后跨场次永久 0ms 磁盘直取、0 API 费用、0 Token 消耗！
 *
 * 支撑三大极致真人感场景：
 * 1. backchannel（听众轻附和）：主讲长段气口处，搭档在辅轨 -9dB 轻垫「嗯对」「确实」；
 * 2. comment / gift / enter（0ms 语义反应垫词）：公屏来提问或礼物时，气口瞬间 0ms 先接话头掩护 LLM 思考；
 * 3. resume（断点回扣主线桥）：插播完弹幕准备从气口 offsetSec 续播原底稿前，自然垫一句「好嘞，咱接着刚说的」。
 */

export type MicroPhraseKind = 'backchannel' | 'comment' | 'gift' | 'enter' | 'resume'

export interface ReadyMicroPhrase {
  kind: MicroPhraseKind
  text: string
  audioPath: string
}

const PHRASE_BANK_ZH: Record<MicroPhraseKind, readonly string[]> = {
  backchannel: ['嗯对。', '确实。', '没错。', '嗯嗯。'],
  comment: [
    '诶等下，刚看到公屏有朋友问。',
    '稍等哈，我瞄一眼弹幕这个问题。',
    '诶这个问题问到点子上了。'
  ],
  gift: ['哇，先谢谢刚送礼物的朋友！', '感谢老板大气支持哈！'],
  enter: ['欢迎刚进直播间的朋友们哈。'],
  resume: [
    '好嘞，咱接着刚才那个往下说。',
    '来，回到刚刚聊的那个点。',
    '嗯，咱继续说回刚才那儿。'
  ]
}

const PHRASE_BANK_EN: Record<MicroPhraseKind, readonly string[]> = {
  backchannel: ['Right.', 'Yeah.', 'True.', 'Uh-huh.'],
  comment: [
    'Hold on, just saw a great question in chat.',
    'Wait a sec, let me grab that question.'
  ],
  gift: ['Oh wow, thank you so much for the gift!'],
  enter: ['Welcome in everyone!'],
  resume: [
    'Alright, back to what we were just talking about.',
    'So, picking up right where we left off.'
  ]
}

const PHRASE_BANK_JA: Record<MicroPhraseKind, readonly string[]> = {
  backchannel: ['うんうん。', 'たしかに。', 'そうですね。'],
  comment: ['あ、ちょっと待ってくださいね、今コメントで質問いただきました。'],
  gift: ['わあ、ギフトありがとうございます！'],
  enter: ['いらっしゃいませ、ゆっくりしていってくださいね。'],
  resume: ['さて、さっきの話に戻りますね。']
}

function bankForLanguage(lang: ProgramLanguage | undefined): Record<MicroPhraseKind, readonly string[]> | null {
  if (!lang || lang === 'auto' || lang === 'Chinese') return PHRASE_BANK_ZH
  if (lang === 'English') return PHRASE_BANK_EN
  if (lang === 'Japanese') return PHRASE_BANK_JA
  return null
}

export class MicroPhraseCache {
  private readonly cursors = new Map<string, number>()
  private readonly warmingPrograms = new Set<string>()

  constructor(
    private readonly storage: StorageService,
    private readonly tts: TtsService
  ) {}

  private languageOf(programId?: string): ProgramLanguage | undefined {
    const pid = programId || this.storage.getConfig().live.activeProgramId
    return pid ? this.storage.sessionConfigLatest(pid)?.language : 'auto'
  }

  /**
   * 0ms 纯本地同步取件：只返回磁盘上已经就绪的缓存音频（绝不发起网络请求阻塞播放线程）。
   * 自动轮换同一分类下的不同短句，避免连续两次说出完全重样的口头禅。
   */
  pickReady(kind: MicroPhraseKind, voiceId?: string, programId?: string): ReadyMicroPhrase | null {
    const v = (voiceId ?? '').trim()
    if (!v) return null
    const pid = programId || this.storage.getConfig().live.activeProgramId || undefined
    const bank = bankForLanguage(this.languageOf(pid))
    if (!bank) return null

    const candidates = bank[kind]
    if (!candidates || candidates.length === 0) return null

    const ready: ReadyMicroPhrase[] = []
    for (const text of candidates) {
      const audioPath = this.tts.findCachedAudio(text, v, pid)
      if (audioPath && existsSync(audioPath)) {
        ready.push({ kind, text, audioPath })
      }
    }
    if (ready.length === 0) return null

    const cursorKey = `${v}:${kind}`
    const idx = this.cursors.get(cursorKey) ?? 0
    this.cursors.set(cursorKey, idx + 1)
    return ready[idx % ready.length]
  }

  /** 查找当前节目是否存在与当前说话人不同的「搭档音色」（用于双人播客/助播场的听众态轻附和） */
  findPartnerVoice(currentVoiceId: string, programId?: string): string | null {
    const current = currentVoiceId.trim()
    if (!current) return null
    const pid = programId || this.storage.getConfig().live.activeProgramId
    if (!pid) return null

    const session = this.storage.sessionConfigLatest(pid)
    const candidates = new Set<string>()
    if (session?.voiceId?.trim()) candidates.add(session.voiceId.trim())
    if (session?.speakerVoices) {
      for (const rv of Object.values(session.speakerVoices)) {
        if (rv?.trim()) candidates.add(rv.trim())
      }
    }
    for (const u of this.storage.draftUnitList(pid)) {
      const uv = (u.synthVoice || u.voiceId || '').trim()
      if (uv) candidates.add(uv)
    }
    for (const candidate of candidates) {
      if (candidate !== current) return candidate
    }
    return null
  }

  /**
   * 开播后台低优先级静默预热：
   * - 已命中的短语 0 请求跳过；
   * - 未命中的短语按服务商安全限流间隔合成落盘（主讲预热 comment/gift/resume 各 2 条，搭档预热 backchannel 3 条），
   *   任何网络/鉴权失败完全静默，绝不影响正常开播。
   */
  async warmProgramVoices(programId: string, signal?: AbortSignal): Promise<number> {
    if (!programId || this.warmingPrograms.has(programId)) return 0
    const bank = bankForLanguage(this.languageOf(programId))
    if (!bank) return 0

    const session = this.storage.sessionConfigLatest(programId)
    const hostVoice = (session?.voiceId ?? '').trim()
    if (!hostVoice) return 0

    try {
      this.tts.routeForVoice(hostVoice)
    } catch {
      return 0
    }

    const partnerVoice = this.findPartnerVoice(hostVoice, programId)
    const tasks: Array<{ voice: string; kind: MicroPhraseKind; text: string }> = []

    for (const text of bank.comment.slice(0, 2)) tasks.push({ voice: hostVoice, kind: 'comment', text })
    for (const text of bank.resume.slice(0, 2)) tasks.push({ voice: hostVoice, kind: 'resume', text })
    for (const text of bank.gift.slice(0, 1)) tasks.push({ voice: hostVoice, kind: 'gift', text })

    if (partnerVoice) {
      try {
        this.tts.routeForVoice(partnerVoice)
        for (const text of bank.backchannel.slice(0, 3)) {
          tasks.push({ voice: partnerVoice, kind: 'backchannel', text })
        }
      } catch {
        // 搭档音色未配置好路由时跳过
      }
    } else {
      // 即使单人默认配置，若后续临时切双人也能复用主音色的轻附和
      for (const text of bank.backchannel.slice(0, 2)) {
        tasks.push({ voice: hostVoice, kind: 'backchannel', text })
      }
    }

    this.warmingPrograms.add(programId)
    let synthesized = 0
    try {
      for (const task of tasks) {
        if (signal?.aborted) break
        const existing = this.tts.findCachedAudio(task.text, task.voice, programId)
        if (existing && existsSync(existing)) continue

        const waitMs = Math.max(350, this.tts.synthIntervalFor(task.voice))
        await new Promise((r) => setTimeout(r, waitMs))
        if (signal?.aborted) break

        try {
          await this.tts.synthesize(
            `micro-${task.kind}-${Date.now().toString(36)}`,
            task.text,
            task.voice,
            signal,
            undefined,
            programId
          )
          synthesized += 1
        } catch {
          // 预热失败静默跳过，绝不打扰主流程
          break
        }
      }
    } finally {
      this.warmingPrograms.delete(programId)
    }
    if (synthesized > 0) {
      console.log(`[真人感] 已为节目预热并永久缓存 ${synthesized} 条 0ms 微短语反应/回扣/附和音频`)
    }
    return synthesized
  }
}

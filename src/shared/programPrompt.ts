import type { BroadcastMode, SessionConfig } from './types'

/**
 * 「本场」提示词模块：只放播出方式（宏观运行方式）。
 * 内容形式（solo/conversation/reading/roleplay）属于「写稿参数」，每轮随任务书传入。
 */

const BROADCAST_MODE_MODULE: Record<BroadcastMode, string> = {
  improvised: `- 播出方式：现场发挥。没有固定底稿，内容全靠你现场组织；直播间有动态（评论/礼物/进场）就接着聊，没动态可以不说——自然停顿比硬凑废话强`,
  rolling: `- 播出方式：边播边准备。按底稿推进主线，滚动合成窗口跟在你后面；话术池快空了自己续写新桥段——返场不返词：同一要点换故事换角度重新讲，别逐字复读最近播过的`
}

export type SessionPromptShape = Pick<SessionConfig, 'contentType' | 'contentSource' | 'synthMode'>

function modeOf(session: SessionPromptShape): BroadcastMode {
  if (session.contentSource === 'infinite') return 'improvised'
  return 'rolling'
}

export function buildBroadcastPromptModule(session: SessionPromptShape): string {
  return BROADCAST_MODE_MODULE[modeOf(session)]
}

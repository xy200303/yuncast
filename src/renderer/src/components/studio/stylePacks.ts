import type { ContentType } from '../../../../shared/types'

export interface StylePack {
  id: string
  label: string
  tagline: string
  contentType: ContentType
  instruction: string
  rate: number
  briefHint: string
}

/** 5 套实测调优的一键「风格场景包」：新手不用调参数，一点同步定好文风、形态与语速基线 */
export const STYLE_PACKS: StylePack[] = [
  {
    id: 'commerce',
    label: '自然带货聊家常',
    tagline: '像懂行的朋友安利，真诚不喊麦',
    contentType: 'solo',
    instruction: '自然亲切、像和熟人面对面聊天安利，有真实细节，绝不喊麦不套话',
    rate: 1.02,
    briefHint: '例如：介绍宝马 3 系，重点聊操控体验和本月置换政策，面向 25~35 岁年轻职场人，准备约 8 分钟内容'
  },
  {
    id: 'podcast',
    label: '深度双人播客',
    tagline: '一捧一逗有视角碰撞，耐听不累耳',
    contentType: 'conversation',
    instruction: '自然松弛的日常播客聊天口吻，语速平稳均匀，亲切像老友面对面聊天',
    rate: 1.0,
    briefHint: '例如：两位主播对谈「2026 年普通人还要不要买电车」，A 偏理智算账、B 偏体验派，聊 10 分钟左右'
  },
  {
    id: 'radio',
    label: '深夜治愈电台',
    tagline: '温润舒缓、有气口留白与陪伴感',
    contentType: 'solo',
    instruction: '温和沉静、娓娓道来，像深夜老友聊天，吐字轻柔有呼吸留白',
    rate: 0.92,
    briefHint: '例如：深夜聊聊「为什么越长大越难好好休息」，结合两个日常小故事，娓娓道来约 6 分钟'
  },
  {
    id: 'review',
    label: '硬核测评拆解',
    tagline: '干货直给、讲具体体验、敢说小缺点',
    contentType: 'solo',
    instruction: '客观坦诚的测评博主口吻，用生活场景拆参数，敢说真实优缺点不吹捧',
    rate: 1.04,
    briefHint: '例如：实测两款热门降噪耳机，重点对比地铁通勤降噪、佩戴舒适度和真实缺点，约 6 分钟'
  },
  {
    id: 'talkshow',
    label: '轻松幽默脱口秀',
    tagline: '节奏明快、接地气吐槽、带反转包袱',
    contentType: 'solo',
    instruction: '松弛幽默、反应利落，像朋友聚会讲段子，有生活吐槽和轻微反转',
    rate: 1.06,
    briefHint: '例如：吐槽当代打工人买咖啡和选工位的迷惑行为，穿插 3 个反转段子，约 5 分钟'
  }
]

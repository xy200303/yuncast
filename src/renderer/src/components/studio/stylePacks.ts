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
    id: 'local_life',
    label: '本地生活团购',
    tagline: '餐饮/酒旅/美业门店实景感，五感诱人+随时退定心丸',
    contentType: 'solo',
    instruction:
      '用年轻明亮、热情亲切的门店主播实声说，语速轻快连贯有烟火气，句间气口短促利落，讲食材体验与团购福利时干脆诱人，全程饱满实声不耳语',
    rate: 1.09,
    briefHint: '例如：手工海鲜锅贴或理发店洗剪吹团购，讲清现包现煎口感、无套路随时退与右下角小黄车福利'
  },
  {
    id: 'lead_gen',
    label: '门店/企业获客答疑',
    tagline: '4S店/教育/企服顾问，不念宣传册、一分钟交实底促留资',
    contentType: 'solo',
    instruction:
      '用干练笃定、真诚靠谱的资深顾问实声说，语速明快利落有冲劲，报政策与核心优势时清晰有力，引导公屏扣需求或点小风车一对一报价，全程清晰实声',
    rate: 1.1,
    briefHint: '例如：大众 4S 店展厅直播或高校志愿答疑，透明讲清补贴政策/专业底子，引导公屏打车型或分数'
  },
  {
    id: 'commerce',
    label: '痛点种草带货',
    tagline: '像懂行老粉当面拆痛点，干货直给不喊麦',
    contentType: 'solo',
    instruction:
      '用年轻明亮、真诚亲切的主播实声说，语速轻快连贯，痛点共鸣与产品实测细节切换自然，重音落在核心卖点上，贴近麦克风饱满实声',
    rate: 1.07,
    briefHint: '例如：超轻纯钛防雾眼镜架，抓准通勤起雾与压鼻梁痛点，引导评论区报度数选框型'
  },
  {
    id: 'podcast',
    label: '深度双人播客',
    tagline: '一捧一逗有视角碰撞，耐听不累耳',
    contentType: 'conversation',
    instruction:
      '两位熟络老友对坐聊天的松弛实声感，语速自然连贯，接话紧促灵动，重点观点处笃定清晰，保持稳定胸腔实声不拿腔拿调',
    rate: 1.02,
    briefHint: '例如：两位主播对谈「2026 年普通人还要不要买电车」，A 偏理智算账、B 偏体验派，聊 10 分钟左右'
  },
  {
    id: 'radio',
    label: '深夜治愈电台',
    tagline: '温润舒缓、有气口留白与陪伴感',
    contentType: 'solo',
    instruction:
      '深夜台灯下跟知心朋友温和夜聊的陪伴感，嗓音柔和贴耳、胸腔共鸣饱满清晰，保持温暖实声不气声耳语，句尾自然轻收',
    rate: 0.96,
    briefHint: '例如：深夜聊聊「为什么越长大越难好好休息」，结合两个日常小故事，娓娓道来约 6 分钟'
  }
]

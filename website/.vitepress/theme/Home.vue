<script setup lang="ts">
import { nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { withBase } from 'vitepress'
import DotField from './components/DotField.vue'
import SignalStrip from './components/SignalStrip.vue'
import { EASE, hasFinePointer, initSmoothScroll, loadMotion, prefersReduced } from './motion/engine'
import shotStudio from '../../guide/screenshots/studio.png'
import shotLive from '../../guide/screenshots/live.png'
import shotMaterials from '../../guide/screenshots/materials.png'
import shotVoices from '../../guide/screenshots/voices.png'
import shotSessions from '../../guide/screenshots/sessions.png'
import shotStats from '../../guide/screenshots/stats.png'

/* lucide 风格线性图标（stroke, 24x24 viewBox）；v-html 需要完整 svg 外壳，只给内部路径点不渲染 */
const svg = (inner: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${inner}</svg>`
const ICONS = {
  pen: svg('<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>'),
  waveform: svg('<path d="M2 13a2 2 0 0 0 2-2V7a2 2 0 0 1 4 0v13a2 2 0 0 0 4 0V4a2 2 0 0 1 4 0v13a2 2 0 0 0 4 0v-4a2 2 0 0 1 2-2"/>'),
  message: svg('<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/><path d="M8 10h.01"/><path d="M12 10h.01"/><path d="M16 10h.01"/>'),
  chart: svg('<path d="M3 3v18h18"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/>'),
  monitor: svg('<rect width="20" height="14" x="2" y="3" rx="2"/><line x1="8" x2="16" y1="21" y2="21"/><line x1="12" x2="12" y1="17" y2="21"/>'),
  play: svg('<path d="M6 4.5v15l13-7.5Z"/>'),
  arrow: svg('<path d="M5 12h14"/><path d="m13 6 6 6-6 6"/>'),
  noAccount: svg('<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><line x1="17" x2="22" y1="8" y2="13"/><line x1="22" x2="17" y1="8" y2="13"/>'),
  drive: svg('<line x1="22" x2="2" y1="12" y2="12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11Z"/><line x1="6" x2="6.01" y1="16" y2="16"/><line x1="10" x2="10.01" y1="16" y2="16"/>'),
  key: svg('<circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3L22 7l-3-3"/>'),
  code: svg('<polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>')
}

/** 首屏数字条：只放本仓库可验证的事实，不编造"用户数 / 客户 logo"这类背书 */
const stats = [
  { value: '18 种语言', label: '跨境双语同屏对照', note: '中文录卖点，泰 / 越 / 印 / 英等母语直出并附中文字幕' },
  { value: '5 家语音', label: '主流 TTS 直连与复刻', note: '百炼 · 火山 · MiniMax · Fish · ElevenLabs' },
  { value: '0 服务端', label: '项目即目录只落本机', note: '文稿、音频、场次全在本地文件夹，拷走即备份' },
  { value: 'MIT', label: '完全开源免费', note: '无月租抽成，仅自备云 API Key 按量直连' }
]

/** 四条核心能力主线：跨境双语 / 写稿备场 / 实景播出 / 现场互动 */
const tracks = [
  {
    id: 'cross',
    name: '跨境双语降本',
    lead: '不用高薪聘请外籍主播与双语助播。资料库只需填中文商品参数，AI 直接生成地道泰语、印尼语、越南语、英语口播稿，同屏逐句对照中文，一人即可盯满东南亚与欧美专场。',
    to: '/guide/concepts',
    toText: '看跨境双语机制',
    items: [
      { t: '中文喂料外语出稿', d: '资料库填中文价格与卖点，AI 按当地母语直播语感写稿，严格核对数字不乱编' },
      { t: '双语三态一键切', d: '工作台与直播台顶栏随时切换「双语对照 / 播报原文 / 仅中文」，不懂小语种也能审稿盯场' },
      { t: '中文插播自动译外语', d: '开播中在底部输入框直接敲中文回车，导演自动译成地道目标外语并排入下一句播出' },
      { t: '循环返场零重复计费', d: '15–20 分钟精品双语稿合成一次即可整晚循环复用本地缓存，单场 API 成本仅数元' }
    ]
  },
  {
    id: 'write',
    name: '写稿与复刻',
    lead: '极简文档流工作台内置五套实战风格包，AI 编剧写出带自然气口与重音的口播短句群；支持拖入短视频一键复刻真人主播音色与说话风格 DNA。',
    to: '/guide/quickstart',
    toText: '看三步备稿流程',
    items: [
      { t: '五套实战风格包', d: '覆盖口语化日常感、商业获客答疑、痛点种草带货、深度双人播客与深夜治愈电台' },
      { t: '短视频直接复刻嗓音', d: '支持拖入 MP4/MOV 视频自动截取最清晰 18 秒人声段并降噪提纯，提取说话风格 DNA' },
      { t: '单段润色与差异对比', d: '任意段落可独立试听、一键口语润色，或输入指令原地改写并查看红绿增删对比' },
      { t: '多角色分轨配音', d: '双人搭档或多人圆桌节目可为每位说话人单独绑定不同服务商与音色' }
    ]
  },
  {
    id: 'play',
    name: '实景声场播出',
    lead: '音乐播放器式直播台居中滚屏高亮当前句，点击任意段随时跳播；内置直播间实景声床与 48kHz 四轨混音，彻底告别机器人干声感。',
    to: '/guide/concepts',
    toText: '看混音与声场设计',
    items: [
      { t: '直播间实景声床', d: '内置门店展厅实景、轻快带货暖场垫音与自然空气底声，主播开口自动压低 -13 dB 闪避' },
      { t: '四轨立体声混音', d: '支持双人换人句尾 130ms 自然交叠抢话、轻声附和、微吸气起音与气口余弦柔淡出' },
      { t: '多声卡独立路由', d: '同时勾选耳机监听与 VB-CABLE 虚拟声卡送入抖音直播伴侣 / OBS / TikTok Live Studio' },
      { t: '音稿强一致保护', d: '切换音色或改动文字后旧音频自动标为待重配，杜绝画面字幕与播报声音脱节' }
    ]
  },
  {
    id: 'chat',
    name: '实时互动控场',
    lead: '工作台 AI 编剧与直播台直播导演双会话物理隔离；观众弹幕去重攒批后交由导演自然接话，随时可插播或按住空格键真人麦克风接管。',
    to: '/guide/interface',
    toText: '看直播台控场说明',
    items: [
      { t: '写播双脑分配模型', d: '写稿可配深度推理模型打磨话术，现场互动可单配极速模型秒回公屏提问' },
      { t: '三档互动随时切', d: '顶栏一键切换「全自动回应 / 半自动审批 / 仅播主线」，夜间挂播切主线零大模型消耗' },
      { t: '自然气口平滑让位', d: '插播与弹幕回复就绪后等当前句读到气口再柔和淡出切入，绝不生硬切断半截字' },
      { t: '按住空格真人接管', d: '按住键盘空格键 AI 秒静音让位给真人麦克风说话，松开后自动续播原队列' }
    ]
  }
]

/** 更新日志：只写仓库里查得到的事实（与 CHANGELOG.md 对齐） */
const changelog = [
  {
    v: 'v0.5.1',
    when: '最新',
    items: [
      '接入火山引擎 Seed-TTS 3.0 与声音复刻 3.0：内置 59 款 3.0 预置音色与 10–60s 样本复刻，支持 100+ 语种与方言跨语种合成、表达指令及行内情感标签',
      '修复三段音色选择器丢失所选模型的问题：选系统目录音色时完整绑定「接入 + 模型 + 音色」，避免多模型共用音色在实际合成时串到首个模型报 404',
      '百炼子业务空间容错：调用 Qwen3-TTS Instruct Flash 遇子业务空间未授权 404 时自动回退至 Qwen3-TTS Flash',
      '工作台与直播台双页分离：连续文档流写稿配音 + 音乐播放器式 18 语种双语提词直播台，AI 编剧与直播导演双会话隔离',
      '补齐五大语音服务商与直播间实景声床：百炼、火山、MiniMax、Fish Audio、ElevenLabs 全部支持本地短视频复刻与 48kHz 四轨混音'
    ]
  },
  {
    v: 'v0.4.3',
    when: '多主播与多设备',
    items: [
      '合成前按稿子自动识别主播，每个主播单独配音色；卡片显示的就是这一段实际用的嗓子',
      '输出设备像直播软件一样从播放条喇叭配：设备可多选、每台单独调音量，同时送扬声器与虚拟声卡',
      '项目可删除：仅移出列表，或连同项目目录一起删（二次确认）',
      '直播台修正：主播标识/在播不再重复显示，旧场次卡在「在播」的条目自动清掉，进度条与卡片段数一致',
      '收播即清场：下一场从稿子第一段重新装载，不承接上一场的队列与历史',
      '项目结构升到 v9：旧项目拒绝打开，新增 session_configs.speaker_voices 列'
    ]
  },
  {
    v: 'v0.4.2',
    when: '录屏带声音',
    items: [
      '录屏带声音：音轨从应用监听旁路采集，停止时并进视频',
      '文案收口：清掉「主播/卡司」残留，统一成「导演」；统计页去掉恒为空的「主播排行」',
      '音色可以按名字选；主播标识与音色分离——标识是任意字符串，只用来区分多角色',
      '多语言口径：只有正文用本场语言，演法/场景/风格说明一律中文',
      '项目结构升到 v8：旧项目拒绝打开，新增 draft_units.speaker 列'
    ]
  },
  {
    v: 'v0.4.1',
    when: '存储收口',
    items: [
      '存储收口：合成音频进项目 audio/、附件进 assets/，整个目录拷走就是完整备份',
      'TTS 缓存改存项目库；应用级 BlobStore 与引用登记全部删除',
      '目录搬家/换机后按文件名自动重绑路径，打开即播',
      '打开项目时清空 .tmp、清扫没人引用的文件（1 小时宽限期）',
      '删除旧库补列、配置迁移、触发器模板升级等兼容层；项目结构版本不一致直接拒绝打开'
    ]
  },
  {
    v: 'v0.4.0',
    when: '项目制',
    items: [
      '项目制：一个项目 = 一个目录 = 一个数据库；欢迎页直接进最近项目，项目可导入导出（ZIP，包内相对路径）',
      '直播台收敛成单窗口：卡片流 + 带水位的播放条，评论流/事件流常驻，场次大纲与章节点播不再重复一份',
      '开播配置三步可回退；收尾新增「一直播」——播完接着写新桥段继续播',
      '播放顺序只认稿子：循环回卷复用同一批音频，不复制话术库；上一段回到同一行',
      '写稿参数随每轮任务书下发，写稿工具按本场语言校验；卡片显示本段音色与演法',
      '推流设置支持选输出设备、自动路由到虚拟声卡，并可一键安装 VB-CABLE',
      '工程清理：删除数据库迁移历史与历史兼容层，结构只保留当前形态'
    ]
  },
  {
    v: 'v0.3.2',
    when: '维护版',
    items: [
      '修复安装版语音合成全线失败：ffmpeg 被打进 app.asar，spawn 必然 ENOENT',
      '改为解析到 app.asar.unpacked 再校验存在，三端同一套处理',
      '启动日志打印实际 ffmpeg 路径，这类问题一眼可见'
    ]
  },
  {
    v: 'v0.3.0',
    when: '命名收口',
    items: [
      '编排并入节目：独立的「剧本」表退役，场景序列就是节目本身',
      '素材统一：条目带正文 / 附件 / 链接',
      '播完自动暂停：池子见底且没有在途内容才暂停，新内容进池自动续播',
      '克隆 AB 验收：同文本重合成探针，输出相似分并自动校准语速',
      '应用自带录屏与截图'
    ]
  },
  {
    v: 'v0.1.3',
    when: '工作台',
    items: [
      '工作台重做：吸底播放条、可停靠/悬浮的导演面板、场次记录与统计拆页',
      '声音统一到一个选择器，合成那一刻选定并冻结进每段产物',
      '时间线与流式的性能改造：状态广播 18.5 → 6.0 次/秒，长任务 0'
    ]
  }
]

/** 本地优先：把"数据在哪"讲清楚，比喊口号有用 */
const localFirst = [
  {
    icon: ICONS.noAccount,
    t: '没有账号，也没有我们的服务器',
    d: '下载即用，不注册、不登录、不收集遥测。',
    chips: ['无账号', '无登录', '无遥测']
  },
  {
    icon: ICONS.drive,
    t: '数据只落本机',
    d: '项目 = 目录：场次、稿子、对话在 project.db，合成音频在 audio/；整个目录拷走就是完整备份。'
  },
  {
    icon: ICONS.key,
    t: '云 API 只走你配的 Key',
    d: 'LLM 与 TTS 直连服务商，用多少、花多少在「统计 → 用量」里按项目可查。'
  },
  {
    icon: ICONS.code,
    t: '源码开放，可自行核对',
    d: 'MIT 许可，主进程与界面都在同一个仓库里，没有黑盒组件。',
    chips: ['主进程 / 界面同仓', '无黑盒组件', '可自行构建']
  }
]

/** 三种收尾与合成搭配：与工作台和直播台底部控台一致 */
const modes = [
  {
    name: '循环返场',
    tag: '最稳最省钱',
    synth: '在工作台一键全部配音并试听满意，开播后整轮循环复用本地音频缓存',
    fit: '主力爆品专场、跨境夜间挂播：循环重播零接口消耗，仅临时插播单句计费'
  },
  {
    name: '边播边续写',
    tag: '长时段不重样',
    synth: '待播队列快见底时自动唤醒直播导演，结合现场气氛接着写新段落合成续播',
    fit: '长时段陪伴电台、多话题连讲：整晚内容自然延展不断档'
  },
  {
    name: '一遍播完',
    tag: '定长专场 / 录制成片',
    synth: '按文稿顺序完整播完一轮后自动收尾下播，场次记录支持一键导出整场 MP3/WAV',
    fit: '双人深度播客、新品发布会、跨境短视频口播成片制作'
  }
]

/** 一条流水线：从填资料到留档导出 */
const pipeline = [
  { icon: ICONS.drive, title: '录中文资料', desc: '在资料库填入商品价格、卖点与售后口径，导入参考文档' },
  { icon: ICONS.pen, title: '生成双语稿', desc: '选中文或 18 种外语，AI 编剧写出自然口播稿并逐句附中文对照' },
  { icon: ICONS.waveform, title: '试听与配音', desc: '选五家服务商或复刻音色一键配音，不满意的句子可单独润色重配' },
  { icon: ICONS.monitor, title: '声床滚屏开播', desc: '开启直播间实景声床与虚拟声卡路由，双语歌词舞台居中滚屏播出' },
  { icon: ICONS.message, title: '中文插播控场', desc: '随时敲中文自动译成外语插播或按住空格真人接管，收播自动归档' }
]

const showcase = [
  { src: shotStudio, title: '工作台（双语文档流）', desc: '极简文档流编排口播稿，外语场同屏逐句对照中文，右侧 AI 编剧随时核价改词' },
  { src: shotLive, title: '直播台（滚屏提词与控场）', desc: '居中高亮在播句、顶栏一键开启实景声床，底部输入中文即可自动译为外语插播' },
  { src: shotMaterials, title: '资料库（商品与事实卡）', desc: '集中管理真实价格、规格与售后口径，写稿和答疑严格核实不瞎编' },
  { src: shotVoices, title: '声音库（五家服务商与复刻）', desc: '支持百炼、火山、MiniMax、Fish、ElevenLabs 云端多语种音色与短视频人声复刻' },
  { src: shotSessions, title: '场次记录（逐句回放与导出）', desc: '自动归档每场播出的全部话术、弹幕与事件，支持整场导出 MP3 / WAV' },
  { src: shotStats, title: '数据与用量（成本透明可查）', desc: '按项目汇总语言模型 tokens 与语音合成字符数趋势，命中本地缓存不计费' }
]

/** 技术规格：给评估接入的团队核对 */
const specs = [
  { k: '支持播报语种', v: '中文、泰语、越南语、印尼语、马来语、菲律宾语、英语、日语、韩语、西班牙语、葡萄牙语、法语、德语、俄语等 18 种语言（外语自动开启双语同屏对照）' },
  { k: '语言模型接入', v: 'OpenAI 兼容协议（DeepSeek / 通义千问 / 豆包 / Kimi / 智谱）、OpenAI Responses、Anthropic Claude，以及 Ollama / vLLM 等自定义本地地址' },
  { k: '语音合成接入', v: '阿里云百炼、火山引擎（Seed-TTS 3.0 / 2.0 与声音复刻 3.0 / 2.0）、MiniMax（Speech 2.8 多语种）、Fish Audio（S2.1 Pro）、ElevenLabs（v3 / Flash v2.5）' },
  { k: '声音复刻与风格 DNA', v: '支持上传 10–30 秒音频或直接拖入 MP4 / MOV 视频自动截取清晰人声段并降噪复刻，支持多模态提取说话风格 DNA' },
  { k: '混音与实景声床', v: '主进程 48kHz 四轨混音（主讲 / 双人尾音交叠 / 轻附和 / 试听），内置展厅实景、带货暖场垫音与空气底声（人声开口自动 -13 dB 闪避）' },
  { k: '声卡与推流输出', v: '伴侣模式支持多输出设备独立音量路由（耳机监听 + VB-CABLE 送直播伴侣 / OBS / TikTok Live Studio），或内置 FFmpeg 直推 RTMP' },
  { k: '内录录屏与导出', v: '标题栏内置窗口录屏与截图（仅采本软件窗口画面并合入 160kbps AAC 内录混音直出 MP4）；支持整场导出响度归一 MP3 / WAV' },
  { k: '开放自动化接口', v: '内置本机 HTTP MCP 服务与 CLI 工具，支持外部 AI 客户端直接驱动写稿、配音、开播、截图与录屏' },
  { k: '数据存储与协议', v: '项目独立存于「文档 / YunCast Projects / <项目名>」，全局加密配置存于 %APPDATA%\\YunCast；MIT 开源协议，零遥测无服务端' }
]

/** 传统开播 vs 小云播客坊 */
const compare = [
  { scene: '东南亚 / 跨境开播', manual: '高薪聘请外籍主播与双语助播，排班难、夜场贵，国内运营还听不懂主播现场有没有报错价', app: '中文填商品卡直出地道泰语/外语稿，全程中文副标题同屏对照，单场 API 成本仅几元钱' },
  { scene: '现场改福利与答疑', manual: '临时找翻译沟通，等翻好买家早划走了', app: '运营在直播台底部直接敲中文回车，自动译成地道外语排入下一句播出' },
  { scene: '开播前备稿配乐', manual: '手写长篇逐字稿、人工反复试音、到处找不抢人声的背景音乐', app: '五套实战风格包一键成稿配音，内置实景声床在人声开口时自动压低闪避' },
  { scene: '中途改价格改词', manual: '整段录音推倒重录，容易漏改导致文音对不上', app: '工作台原地改字或让 AI 改写，仅重配改动的那一段，旧音频自动失效防播错' },
  { scene: '复盘与二次分发', manual: '翻几小时直播回放找问题，切片还得重新剪辑调音', app: '每场话术、弹幕与用量自动归档，一键导出响度统一的整场 MP3/WAV 或窗口录屏' }
]

/* GEO：可见 FAQ 与 FAQPage JSON-LD 保持一致 */
const faqs = [
  {
    q: '小云播客坊 YunCast 是什么？适合谁用？',
    a: '一款免费开源（MIT）的 AI 直播与多语种带货桌面工作台。把资料管理、口播写稿、五家语音合成与复刻、双语滚屏播出、实景声床混音和弹幕互动整合在一个本地软件里。既适合国内实体店团购、品牌日播、双人播客制作，也非常适合东南亚（泰语、印尼语、越南语）及欧美跨境电商卖家低成本自建多语种直播间。'
  },
  {
    q: '不懂泰语、印尼语或英语，真能自己开跨境直播吗？',
    a: '完全可以，这正是软件的核心设计场景。你在资料库只用中文填写商品卖点、价格与度数/尺码规则，在工作台把语言切到泰语或目标外语，AI 编剧就会生成地道外语口播稿，并在每一句外语下方附上精准中文对照。开播时你想临时加福利或回答买家提问，直接在直播台底部输入框敲中文回车，系统会自动译成外语排入下一句念出。'
  },
  {
    q: '软件收费吗？播一场大概花多少钱？',
    a: '软件本体永久免费且开源（MIT），不设账号、不抽佣、不卖算力包。你只需在「设置」里填入自己在云厂商申请的语言模型与语音合成 API Key。一套 15 分钟精品带货稿首次合成约消耗四千字符，开启「循环返场」后整晚重播都直接读取本地音频缓存不再计费，单场综合 API 成本通常只有几元人民币。'
  },
  {
    q: '支持哪些语音合成服务商？能直接拿短视频克隆主播声音吗？',
    a: '内置阿里云百炼、火山引擎（豆包语音 2.0）、MiniMax（Speech 2.8 多语种）、Fish Audio、ElevenLabs 五家服务商。在「声音库 → 主播声音」支持上传 10–30 秒干声，也支持直接拖入 MP4/MOV 视频自动截取最清晰的 18 秒人声段并做降噪提纯，一键复刻音色并提取说话风格 DNA。'
  },
  {
    q: '怎么解决 AI 播报听起来像机器人、停顿生硬的问题？',
    a: '软件从三层做了实景声学优化：一是写稿内置五套口语化直播风格包并支持生理气口与停顿胶囊，编译时自动拦截会导致声带失调的坏标签并锁定复刻音色声线基座；二是主进程采用 48kHz 四轨混音，支持微吸气起音与双人句尾 130ms 自然交叠；三是直播台内置门店展厅实景声床与暖场律动垫音，主播开口自动压低 -13 dB，彻底消除句间数字死寂。'
  },
  {
    q: '怎么把声音送进抖音直播伴侣、TikTok Live Studio 或 OBS？',
    a: '推荐使用伴侣模式：在「设置 → 推流」一键安装免费的 VB-CABLE 虚拟声卡，然后在直播台顶栏点「声卡」，同时勾选你的耳机（方便自己监听）与 CABLE Input，再把直播软件的麦克风输入选为 CABLE Output 即可，电脑其他软件的系统提示音不会串进直播间。软件也内置 FFmpeg 支持直接推流 RTMP。'
  },
  {
    q: '数据安全吗？商品底价和克隆样本会不会上传到你们服务器？',
    a: '我们没有任何后台服务器，也不收集遥测数据。每个直播项目就是你电脑硬盘上的一个独立文件夹（含 SQLite 数据库与全部音频），API Key 用本机密钥（AES-256-GCM）加密存在本地配置目录，网络请求只发往你自己配置的模型与语音服务商。'
  },
  {
    q: '直播中途真人想临时插话接管怎么办？',
    a: '在直播台开播状态下，直接按住键盘空格键（或点右下角「按住接管」），AI 播报会立即静音暂停并把通道让给你的真人麦克风；松开空格键后自动平滑恢复原来的播报队列。'
  }
]

/** 跑马灯词带 */
const marquee = [
  '18 语种跨境双语同屏',
  '中文输入自动译外语插播',
  '短视频抽轨降噪复刻',
  '五大 TTS 服务商直连',
  '直播间实景声床自动闪避',
  '48kHz 四轨立体声混音',
  '双人句尾 130ms 自然交叠',
  '循环返场零重复计费',
  '按住空格真人接管',
  '多设备虚拟声卡路由',
  '窗口内录混音直出 MP4',
  'MCP 与 CLI 开放自动化'
]

/* ---------- 动效：滚入 / 数字滚动 / 指示器 / 平滑滚动 ---------- */
const heroEl = ref<HTMLElement | null>(null)
const shotEl = ref<HTMLElement | null>(null)
const tabsEl = ref<HTMLElement | null>(null)
const progressEl = ref<HTMLElement | null>(null)
const railEl = ref<HTMLElement | null>(null)
const panelEl = ref<HTMLElement | null>(null)
const finalEl = ref<HTMLElement | null>(null)
const spotEl = ref<HTMLElement | null>(null)
let stopScroll: (() => void) | null = null
const teardowns: (() => void)[] = []

/* 首屏大标题按字拆开做错峰上浮。
   在模板里拆（每字一个 span），不做 DOM 变异——否则 Vue 重渲染时会和拆出来的节点打架。
   进场动画走纯 CSS（见 .hero-title .ch），所以脚本没加载完也不会留白。 */
const heroLines = ['不会直播，', '也能自己开一场。']
const heroOffset = heroLines[0].length

onMounted(async () => {
  /* JSON-LD（FAQPage）与页面上的 FAQ 同步。放在任何 await 之前，尽早注入。 */
  const faqLd = document.createElement('script')
  faqLd.id = 'faq-jsonld'
  faqLd.type = 'application/ld+json'
  faqLd.textContent = JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: faqs.map((f) => ({
      '@type': 'Question',
      name: f.q,
      acceptedAnswer: { '@type': 'Answer', text: f.a }
    }))
  })
  document.head.appendChild(faqLd)

  const reduced = prefersReduced()
  if (!reduced) stopScroll = await initSmoothScroll()

  let M: typeof import('motion')
  try {
    M = await loadMotion()
  } catch {
    /* 动效引擎没加载成功（离线 / 被拦）：把所有可能被藏起来的元素放出来，页面保持完整 */
    for (const el of document.querySelectorAll('.reveal-pre')) el.classList.remove('reveal-pre')
    return
  }
  const { animate, inView, scroll } = M

  /* 滚动入场：先把「视口下方」的元素藏起来，滚到时用弹簧放出来。
     首屏内容不参与（首屏进场由 CSS 动画负责，不依赖 JS 也不会闪）。 */
  /* 错峰时间有两个来源：单个元素用 d1–d4 档位，网格用行内 transitionDelay（每格递增） */
  const STAGGER: Record<string, number> = { d1: 0.07, d2: 0.14, d3: 0.21, d4: 0.28 }
  const staggerOf = (el: HTMLElement) => {
    for (const k in STAGGER) if (el.classList.contains(k)) return STAGGER[k]
    return (parseFloat(el.style.transitionDelay) || 0) / 1000
  }
  if (!reduced && 'IntersectionObserver' in window) {
    const targets = Array.from(document.querySelectorAll<HTMLElement>('.reveal'))
    for (const el of targets) {
      if (el.getBoundingClientRect().top > window.innerHeight * 0.92) el.classList.add('reveal-pre')
    }
    for (const el of targets) {
      if (!el.classList.contains('reveal-pre')) continue
      /* 行内 transitionDelay 读完就清掉，不留死样式 */
      const delay = staggerOf(el)
      el.style.transitionDelay = ''
      teardowns.push(
        inView(
          el,
          () => {
            el.classList.remove('reveal-pre')
            animate(el, { opacity: [0, 1], y: [16, 0] }, { duration: 0.66, delay, easing: EASE })
          },
          { amount: 0.12, margin: '0px 0px -6% 0px' }
        )
      )
    }
    /* 兜底：2.5s 后只要在视口附近的，一律显示（防观察器在某些环境下不触发） */
    const t = window.setTimeout(() => {
      for (const el of document.querySelectorAll<HTMLElement>('.reveal-pre')) {
        if (el.getBoundingClientRect().top < window.innerHeight * 1.2) {
          el.classList.remove('reveal-pre')
          animate(el, { opacity: [0, 1], y: [16, 0] }, { duration: 0.5, easing: EASE })
        }
      }
    }, 2500)
    teardowns.push(() => clearTimeout(t))

    /* 兜底：拖滚动条、按 End、深链跳转时，IntersectionObserver 不会为「被跳过」的中间元素回调，
       这些元素会一直停在隐藏态。所以每次滚动后再按位置扫一遍：顶端已进视口就必须显示。 */
    const sweep = () => {
      sweepRaf = 0
      for (const el of document.querySelectorAll<HTMLElement>('.reveal-pre')) {
        if (el.getBoundingClientRect().top < window.innerHeight * 0.98) {
          el.classList.remove('reveal-pre')
          animate(el, { opacity: [0, 1], y: [16, 0] }, { duration: 0.5, easing: EASE })
        }
      }
    }
    let sweepRaf = 0
    const onScroll = () => {
      if (!sweepRaf) sweepRaf = requestAnimationFrame(sweep)
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', onScroll)
    teardowns.push(() => {
      cancelAnimationFrame(sweepRaf)
      window.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', onScroll)
    })
  }

  /* 流水线导轨：线从左画出来，五个节点依次点亮。
     初始态只在「确实要播这段动画」时才设（这里在视口下方），
     避免脚本没跑起来时元素停在隐藏态 */
  const rail = railEl.value
  if (rail && !reduced && rail.getBoundingClientRect().top > window.innerHeight * 0.92) {
    const line = rail.querySelector<HTMLElement>('.rail-line')
    const dots = Array.from(rail.querySelectorAll<HTMLElement>('.rail-dot'))
    if (line) line.style.transform = 'scaleX(0)'
    for (const d of dots) d.style.transform = 'scale(0)'
    teardowns.push(
      inView(
        rail,
        () => {
          if (line) animate(line, { scaleX: [0, 1] }, { duration: 0.95, easing: EASE })
          dots.forEach((d, i) =>
            animate(d, { scale: [0, 1] }, { type: 'spring', stiffness: 430, damping: 22, delay: 0.1 + i * 0.13 })
          )
        },
        { amount: 0.6 }
      )
    )
  }

  /* 界面截图与演示影片：从 1.045 收到 1，做出"浮上来"的层次
     （父级 .shot / .reveal 的淡入仍由 .reveal 负责，所以不会出现先亮后淡的跳变） */
  if (!reduced) {
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('.shot .window, .video-wrap'))) {
      teardowns.push(
        inView(
          el,
          () => animate(el, { scale: [1.045, 1], opacity: [0, 1] }, { duration: 0.72, easing: EASE }),
          { amount: 0.2 }
        )
      )
    }
  }

  /* 对比表：逐行滑入，"以前 / 现在"两列的差别靠行序自己讲 */
  const rows = Array.from(document.querySelectorAll<HTMLElement>('table.compare tbody tr'))
  if (rows.length && !reduced) {
    teardowns.push(
      inView(
        'table.compare',
        () => {
          rows.forEach((r, i) =>
            animate(r, { opacity: [0, 1], y: [10, 0] }, { duration: 0.5, delay: i * 0.07, easing: EASE })
          )
        },
        { amount: 0.25 }
      )
    )
  }

  /* 数字条：进入视口时从 0 滚到目标值（等宽数字，滚动过程中不跳位） */
  if (!reduced) {
    for (const el of Array.from(document.querySelectorAll<HTMLElement>('.stat strong'))) {
      const m = (el.textContent ?? '').trim().match(/^(\d+(?:\.\d+)?)(.*)$/)
      if (!m) continue
      const target = Number(m[1])
      const suffix = m[2]
      const dec = (m[1].split('.')[1] ?? '').length
      el.textContent = (0).toFixed(dec) + suffix
      teardowns.push(
        inView(
          el,
          () => {
            animate(0, target, {
              duration: 1.15,
              easing: EASE,
              onUpdate: (v: number) => {
                el.textContent = v.toFixed(dec) + suffix
              }
            })
          },
          { amount: 'all' }
        )
      )
    }
  }

  /* 收尾深色带：柔和光斑跟随指针，移出淡出（用极淡的品牌蓝，不是装饰渐变） */
  const fin = finalEl.value
  const spot = spotEl.value
  if (fin && spot && !reduced && hasFinePointer()) {
    const to = (x: number, y: number, opacity: number, stiffness: number) => {
      ctrlSpot?.stop()
      ctrlSpot = animate(spot, { x, y, opacity }, { type: 'spring', stiffness, damping: 26 })
    }
    let ctrlSpot: { stop: () => void } | null = null
    const onMove = (e: PointerEvent) => {
      const r = fin.getBoundingClientRect()
      to(e.clientX - r.left, e.clientY - r.top, 1, 130)
    }
    const onLeave = () => to(0, 0, 0, 90)
    fin.addEventListener('pointermove', onMove, { passive: true })
    fin.addEventListener('pointerleave', onLeave)
    teardowns.push(() => {
      ctrlSpot?.stop()
      fin.removeEventListener('pointermove', onMove)
      fin.removeEventListener('pointerleave', onLeave)
    })
  }

  /* 三条主线的下划线指示器：位置与宽度用弹簧滑过去，而不是跟着 class 跳 */
  const tabs = tabsEl.value
  if (tabs && !reduced) {
    const bar = tabs.querySelector<HTMLElement>('.tab-bar')
    const barNow = bar
    if (barNow) {
      const place = (animated: boolean) => {
        const on = tabs.querySelector<HTMLElement>('.tab.on')
        if (!on) return
        const a = tabs.getBoundingClientRect()
        const b = on.getBoundingClientRect()
        const x = b.left - a.left
        if (animated) animate(barNow, { x, width: b.width }, { type: 'spring', stiffness: 430, damping: 34 })
        else Object.assign(barNow.style, { transform: `translateX(${x}px)`, width: `${b.width}px` })
      }
      place(false)
      const stopW = watch(track, () =>
        nextTick(() => {
          place(true)
          /* 面板内容交叉淡入：切主线时不再硬切 */
          const panel = panelEl.value
          if (panel) animate(panel, { opacity: [0, 1], y: [8, 0] }, { duration: 0.34, easing: EASE })
        })
      )
      const onResize = () => place(false)
      window.addEventListener('resize', onResize)
      teardowns.push(stopW, () => window.removeEventListener('resize', onResize))
    }
  }

  /* 阅读进度条：整页滚动进度直接驱动一条 2px 细线 */
  const bar = progressEl.value
  if (bar && !reduced) {
    teardowns.push(scroll(animate(bar, { scaleX: [0, 1] }, { ease: 'linear' })))
  }

  /* 首屏点阵随滚动缓慢上移：做出前后景的深度差 */
  const hero = heroEl.value
  const field = hero?.querySelector<HTMLElement>('.dot-field')
  if (hero && field && !reduced) {
    teardowns.push(scroll(animate(field, { y: [0, -64] }, { ease: 'linear' }), { target: hero, offset: ['start start', 'end start'] }))
  }

  /* 产品窗：指针倾斜（幅度很小、弹簧跟随，回到 0 时也走弹簧，不会突然弹回去） */
  const frame = shotEl.value
  if (frame && !reduced && hasFinePointer()) {
    let ctrl: { stop: () => void } | null = null
    const aim = (rx: number, ry: number, stiffness = 150) => {
      ctrl?.stop()
      ctrl = animate(frame, { rotateX: rx, rotateY: ry }, { type: 'spring', stiffness, damping: 22 })
    }
    const onMove = (e: PointerEvent) => {
      const r = frame.getBoundingClientRect()
      const nx = (e.clientX - (r.left + r.width / 2)) / (r.width / 2)
      const ny = (e.clientY - (r.top + r.height / 2)) / (r.height / 2)
      const cx = Math.max(-1, Math.min(1, nx))
      const cy = Math.max(-1, Math.min(1, ny))
      aim(-cy * 2.4, cx * 3.2)
    }
    const reset = () => aim(0, 0, 190)
    window.addEventListener('pointermove', onMove, { passive: true })
    frame.addEventListener('pointerleave', reset)
    teardowns.push(() => {
      ctrl?.stop()
      window.removeEventListener('pointermove', onMove)
      frame.removeEventListener('pointerleave', reset)
    })
  }

  /* FAQ：把 <details> 的原生瞬开改成高度 + 透明度过渡 */
  if (!reduced) {
    const items = Array.from(document.querySelectorAll<HTMLDetailsElement>('.faq-item'))
    for (const d of items) {
      const body = d.querySelector<HTMLElement>('p')
      if (!body) continue
      const onClick = (e: MouseEvent) => {
        if (!(e.target as Element).closest('summary')) return
        e.preventDefault()
        body.style.overflow = 'hidden'
        if (d.open) {
          animate(body, { height: [`${body.offsetHeight}px`, '0px'], opacity: [1, 0] }, { duration: 0.24, easing: EASE }).then(() => {
            d.open = false
            body.style.overflow = ''
            body.style.height = ''
            body.style.opacity = ''
          })
        } else {
          d.open = true
          animate(body, { height: ['0px', `${body.offsetHeight}px`], opacity: [0, 1] }, { duration: 0.3, easing: EASE }).then(() => {
            body.style.overflow = ''
            body.style.height = ''
          })
        }
      }
      d.addEventListener('click', onClick)
      teardowns.push(() => d.removeEventListener('click', onClick))
    }
  }
})

/* ---------- 四条主线的 tab 状态 ---------- */
const track = ref('cross')

onUnmounted(() => {
  document.getElementById('faq-jsonld')?.remove()
  for (const off of teardowns) off()
  stopScroll?.()
})
</script>

<template>
  <div class="landing">
    <!-- 阅读进度：一条细线，随滚动增长 -->
    <div ref="progressEl" class="progress" aria-hidden="true" />
    <!-- ============ Hero ============ -->
    <section ref="heroEl" class="hero">
      <DotField class="hero-field" :gap="22" :radius="140" :push="34" />
      <a
        class="notice reveal"
        href="https://github.com/xy200303/yuncast/releases/latest"
        target="_blank"
        rel="noreferrer"
      >
        <span class="notice-tag">v0.5.1</span>
        <span class="notice-text">写播双台分离 · 18 语种双语同屏与中文直译插播 · 五家语音复刻与实景声床</span>
        <span class="notice-arrow" v-html="ICONS.arrow" />
      </a>
      <div class="hero-inner">
        <h1 class="hero-title">
          <span v-for="(line, li) in heroLines" :key="li" class="line">
            <span
              v-for="(ch, ci) in [...line]"
              :key="ci"
              class="ch"
              :style="{ '--ci': (li ? heroOffset : 0) + ci }"
              >{{ ch }}</span
            >
          </span>
        </h1>
        <p class="hero-sub reveal d1">
          国内日常团购带货，或是泰语、印尼语、英语跨境专场：资料库填中文卖点，AI 生成自然口语稿并同屏双语对照，一人即可低成本开播控场。
        </p>
        <div class="hero-cta reveal d2">
          <a v-press class="btn primary" :href="withBase('/download')">
            下载安装包
            <span class="arw" v-html="ICONS.arrow" />
          </a>
          <a v-press class="btn ghost" href="#demo">看泰语实播演示</a>
          <a v-press class="btn quiet" :href="withBase('/guide/quickstart')">使用文档</a>
        </div>

        <div class="hero-shot">
          <div ref="shotEl" class="shot-frame">
            <div class="window">
              <div class="window-bar"><i /><i /><i /><span class="window-url">小云播客坊 YunCast · 跨境双语直播台</span></div>
              <img class="hero-video" :src="shotLive" alt="小云播客坊直播台双语滚屏画面" />
            </div>
            <!-- 细线标注：把界面上的三个核心位置直接指出来 -->
            <span class="call call--left call-a"><em>双语滚屏提词</em><i /></span>
            <span class="call call--left call-b"><em>中文直译插播与播控</em><i /></span>
            <span class="call call--right call-c"><i /><em>直播导演控台</em></span>
          </div>
        </div>
      </div>
      <SignalStrip class="hero-signal" :height="72" :lines="3" />
    </section>

    <!-- ============ 数字条（只放实测值） ============ -->
    <section class="section statband">
      <div class="inner">
        <ul class="stats">
          <li v-for="(s, i) in stats" :key="s.label" class="stat reveal" :style="{ transitionDelay: i * 70 + 'ms' }">
            <strong>{{ s.value }}</strong>
            <span class="stat-label">{{ s.label }}</span>
            <span class="stat-note">{{ s.note }}</span>
          </li>
        </ul>
      </div>
    </section>

    <!-- ============ 能力跑马灯：一条会走的词带，给版面带节奏 ============ -->
    <div class="marquee" aria-hidden="true">
      <div class="marquee-track">
        <span v-for="(w, i) in [...marquee, ...marquee]" :key="i" class="marquee-word">
          {{ w }}<i>·</i>
        </span>
      </div>
    </div>

    <!-- ============ 四条主线：跨境 / 写稿 / 播出 / 互动 ============ -->
    <section class="section tracks-section">
      <div class="inner">
        <span class="eyebrow reveal"><i>01</i>核心场景</span>
        <h2 class="display reveal">跨境双语 · 写稿复刻 · 实景播出 · <span>现场控场</span></h2>
        <p class="lead reveal d1">点开切换四块核心能力，看每一块具体解决什么痛点。</p>
        <div ref="tabsEl" class="tabs reveal d2" role="tablist">
          <button
            v-for="t in tracks"
            :key="t.id"
            v-press
            type="button"
            role="tab"
            :aria-selected="track === t.id"
            :class="['tab', track === t.id && 'on']"
            @click="track = t.id"
          >
            {{ t.name }}
          </button>
          <span class="tab-bar" aria-hidden="true" />
        </div>
        <div ref="panelEl" class="track-panel reveal d3">
          <template v-for="t in tracks" :key="t.id">
            <div v-if="track === t.id" class="track-body">
              <p class="track-lead">{{ t.lead }}</p>
              <ul class="track-items">
                <li v-for="it in t.items" :key="it.t">
                  <strong>{{ it.t }}</strong>
                  <span>{{ it.d }}</span>
                </li>
              </ul>
              <a class="track-link" :href="withBase(t.to)">
                {{ t.toText }} <span v-html="ICONS.arrow" />
              </a>
            </div>
          </template>
        </div>
      </div>
    </section>

    <!-- ============ 流水线 ============ -->
    <section class="section pipeline-section">
      <div class="inner">
        <span class="eyebrow reveal"><i>02</i>一条流水线</span>
        <h2 class="display reveal">一条流水线，<span>从写稿到复盘</span></h2>
        <p class="lead reveal d1">每一步都有对应的界面，改哪一步都不会动到已经做好的部分。</p>
        <div ref="railEl" class="pipe-rail" aria-hidden="true">
          <span class="rail-line" />
          <span v-for="n in 5" :key="n" class="rail-dot" />
        </div>
        <ol class="pipeline">
          <li
            v-for="(p, i) in pipeline"
            :key="p.title"
            v-lift="3"
            v-spot
            class="pipe reveal"
            :style="{ transitionDelay: (i % 5) * 70 + 'ms' }"
          >
            <span class="pipe-step">{{ String(i + 1).padStart(2, '0') }}</span>
            <div class="pipe-icon" v-html="p.icon" />
            <h3>{{ p.title }}</h3>
            <p>{{ p.desc }}</p>
          </li>
        </ol>
      </div>
    </section>

    <!-- ============ 本地优先 ============ -->
    <section class="section alt">
      <div class="inner">
        <span class="eyebrow reveal"><i>03</i>免费开源</span>
        <h2 class="display reveal">免费、开源、<span>数据在本机</span></h2>
        <p class="lead reveal d1">软件本身 MIT 免费，运行成本只有你自配的语言模型与语音合成，用量在应用里可查。</p>
        <div class="bento">
          <article
            v-for="(l, i) in localFirst"
            :key="l.t"
            v-lift="4"
            v-spot
            class="card reveal"
            :style="{ transitionDelay: i * 60 + 'ms' }"
          >
            <div class="card-icon" v-html="l.icon" />
            <h3>{{ l.t }}</h3>
            <p>{{ l.d }}</p>
            <ul v-if="l.chips" class="card-chips">
              <li v-for="c in l.chips" :key="c">{{ c }}</li>
            </ul>
          </article>
        </div>
        <p class="more reveal">
          花费怎么估、按什么选模型，见 <a :href="withBase('/guide/cost')">费用与选型</a>
        </p>
      </div>
    </section>

    <!-- ============ 收尾策略 ============ -->
    <section class="section">
      <div class="inner">
        <span class="eyebrow reveal"><i>04</i>播出策略</span>
        <h2 class="display reveal">三种播出收尾，<span>按场景省心控本</span></h2>
        <p class="lead reveal d1">在直播台底部播放键旁一键切换，随时适配挂播轮播、长谈续写或成片录制。</p>
        <div class="modes">
          <article
            v-for="(m, i) in modes"
            :key="m.name"
            v-lift="4"
            v-spot
            class="mode reveal"
            :style="{ transitionDelay: i * 80 + 'ms' }"
          >
            <header>
              <h3>{{ m.name }}</h3>
              <span class="chip">{{ m.tag }}</span>
            </header>
            <dl>
              <dt>机制</dt>
              <dd>{{ m.synth }}</dd>
            </dl>
            <p class="fit">{{ m.fit }}</p>
          </article>
        </div>
      </div>
    </section>

    <!-- ============ 实机演示（双视频：泰语实播有声展示 + 纯点击功能全览） ============ -->
    <section id="demo" class="section video-section alt">
      <div class="inner">
        <span class="eyebrow reveal"><i>05</i>实机演示</span>
        <h2 class="display reveal">泰语卖眼镜<span>有声实播</span>，与从零建场<span>完整操作</span></h2>
        <p class="lead reveal d1">
          上方有声视频实录「泰语直播卖 6.8g 纯钛防雾眼镜」：打开声音可听曼谷女主播播报、暖场声床自动闪避，以及运营敲中文实时译成泰语插播；下方视频展示从空白项目录入中文资料到生成双语稿的完整点击过程。
        </p>
        <div class="video-wrap reveal d2">
          <video
            class="video-player"
            src="/demo-thai-live.mp4"
            poster="/demo-poster.jpg"
            controls
            playsinline
            preload="metadata"
          />
        </div>
        <ul class="video-notes reveal d3">
          <li><strong>效果实录（带内录原声，点击播放听泰语带货）：</strong>工作台试听双语首段 → 直播台开启「轻快带货暖场垫音」正式开播 → 底部敲中文「观众问 500 度能配吗？回他加 199 泰铢升超薄片」自动译为泰语排入下一句播出。</li>
        </ul>

        <div class="video-wrap reveal d3" style="margin-top: 36px;">
          <video
            class="video-player"
            src="/demo-feature.mp4"
            poster="/demo-feature.jpg"
            controls
            muted
            loop
            playsinline
            preload="metadata"
          />
        </div>
        <ul class="video-notes reveal d4">
          <li><strong>产品界面全览（22 秒点击实录）：</strong>资料库核对中文纯钛眼镜参数卡 → 声音库浏览五家语音服务商与音色复刻弹窗 → 工作台切换「双语对照 / 播报原文 / 仅中文」三态 → 场次记录归档与数据用量看板。</li>
        </ul>
      </div>
    </section>

    <!-- ============ 界面 ============ -->
    <section class="section">
      <div class="inner">
        <span class="eyebrow reveal"><i>06</i>界面一览</span>
        <h2 class="display reveal">界面<span>一览</span></h2>
        <div class="shots">
          <figure v-for="(s, i) in showcase" :key="s.title" class="shot reveal" :style="{ transitionDelay: (i % 2) * 80 + 'ms' }">
            <div class="window sm">
              <div class="window-bar"><i /><i /><i /></div>
              <img :src="s.src" :alt="s.title" loading="lazy" />
            </div>
            <figcaption>
              <h3>{{ s.title }}</h3>
              <p>{{ s.desc }}</p>
            </figcaption>
          </figure>
        </div>
      </div>
    </section>

    <!-- ============ 对照 ============ -->
    <section class="section alt">
      <div class="inner">
        <span class="eyebrow reveal"><i>07</i>前后对比</span>
        <h2 class="display reveal">以前怎么做，<span>现在谁做</span></h2>
        <div class="table-wrap reveal d1">
          <table class="compare">
            <thead>
              <tr><th>环节</th><th>没有工作台时</th><th>用工作台</th></tr>
            </thead>
            <tbody>
              <tr v-for="c in compare" :key="c.scene">
                <td class="scene">{{ c.scene }}</td>
                <td>{{ c.manual }}</td>
                <td class="app">{{ c.app }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </section>

    <!-- ============ 技术规格 ============ -->
    <section class="section">
      <div class="inner">
        <span class="eyebrow reveal"><i>08</i>技术规格</span>
        <h2 class="display reveal">技术规格</h2>
        <p class="lead reveal d1">给要评估接入的同学：下面是实际支持的协议、服务与落盘位置。</p>
        <div class="table-wrap reveal d2">
          <table class="specs">
            <tbody>
              <tr v-for="s in specs" :key="s.k">
                <th>{{ s.k }}</th>
                <td>{{ s.v }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </section>

    <!-- ============ 开源 ============ -->
    <section class="section alt">
      <div class="inner">
        <span class="eyebrow reveal"><i>09</i>本地运行</span>
        <h2 class="display reveal">开源，<span>本地跑</span></h2>
        <div class="dev-grid">
          <div class="dev-card reveal">
            <h3>本地起一个开发环境</h3>
            <pre><code>$ git clone https://github.com/xy200303/yuncast
$ npm install
$ npm run dev</code></pre>
            <p class="muted">打包用 <code>npm run dist:win</code>（或 <code>dist</code> 走三平台配置）。</p>
          </div>
          <div class="dev-card reveal d1">
            <h3>技术栈与边界</h3>
            <ul class="dev-list">
              <li>Electron + React + TypeScript，主进程负责音频调度与数据落盘</li>
              <li>MIT 许可，无服务端：除调用你自配的云 API 外不发数据</li>
              <li>平台连接器独立分发，主程序不内置任何平台 SDK</li>
              <li>遇到问题先看<a :href="withBase('/guide/troubleshooting')">运行要求与排错</a></li>
            </ul>
          </div>
        </div>
      </div>
    </section>

    <!-- ============ 更新日志 ============ -->
    <section class="section">
      <div class="inner">
        <span class="eyebrow reveal"><i>10</i>持续迭代</span>
        <h2 class="display reveal">在持续迭代</h2>
        <p class="lead reveal d1">
          每个版本都发布安装包与更新说明，应用内「设置 → 关于」可以直接检查更新。
        </p>
        <ol class="releases">
          <li
            v-for="(r, i) in changelog"
            :key="r.v"
            v-lift="3"
            v-spot
            class="rel reveal"
            :style="{ transitionDelay: i * 70 + 'ms' }"
          >
            <div class="rel-head">
              <span class="rel-v">{{ r.v }}</span>
              <span class="rel-when">{{ r.when }}</span>
            </div>
            <ul>
              <li v-for="item in r.items" :key="item">{{ item }}</li>
            </ul>
          </li>
        </ol>
        <p class="more reveal">
          完整历史见
          <a href="https://github.com/xy200303/yuncast/releases" target="_blank" rel="noreferrer">GitHub Releases</a>
        </p>
      </div>
    </section>

    <!-- ============ FAQ（与 JSON-LD 一致） ============ -->
    <section class="section faq-section alt">
      <div class="inner narrow">
        <span class="eyebrow reveal"><i>11</i>常见问题</span>
        <h2 class="display reveal">常见问题</h2>
        <div class="faq-list">
          <details
            v-for="(f, i) in faqs"
            :key="f.q"
            class="faq-item reveal"
            :open="i === 0"
            :style="{ transitionDelay: (i % 3) * 50 + 'ms' }"
          >
            <summary>{{ f.q }}</summary>
            <p>{{ f.a }}</p>
          </details>
        </div>
      </div>
    </section>

    <!-- ============ 收尾 ============ -->
    <section ref="finalEl" class="final">
      <div ref="spotEl" class="spot" aria-hidden="true" />
      <div class="final-inner reveal">
        <h2 class="display">下载，配好两把钥匙，<span>开一场试试</span></h2>
        <p class="final-sub">
          语言模型负责写与想，语音合成负责出声。两个 Key 填完就能开播，剩下的都在界面里。
        </p>
        <div class="hero-cta center">
          <a v-press class="btn primary big" href="https://github.com/xy200303/yuncast/releases/latest" target="_blank" rel="noreferrer">
            下载最新版
            <span class="arw" v-html="ICONS.arrow" />
          </a>
          <a v-press class="btn ghost" :href="withBase('/guide/quickstart')">三步上手</a>
          <a v-press class="btn ghost" href="https://github.com/xy200303/yuncast" target="_blank" rel="noreferrer">GitHub</a>
        </div>
        <p class="footnote">MIT License · © 2026 小云播客坊 YunCast · 安装包未做代码签名，安装提示按文档处理</p>
      </div>
    </section>

  </div>
</template>

<style scoped>
.landing {
  overflow-x: clip;
  color: var(--vp-c-text-1);
  background: #ffffff;
}
.inner {
  position: relative;
  max-width: var(--yc-container);
  margin: 0 auto;
  padding: 0 24px;
}
.inner.narrow { max-width: 860px; }

/* ---------- 通用区块 ---------- */
.section {
  position: relative;
  padding: var(--yc-section-y) 0;
}
/* 分区只用「浅底 + 上下 hairline」，不用渐变 */
.section.alt {
  background: var(--yc-bg-alt);
  border-top: 1px solid var(--yc-line-soft);
  border-bottom: 1px solid var(--yc-line-soft);
}
.display {
  font-family: var(--font-display);
  /* 中文大标题：40px 封顶、行高 1.32、字距 0（照飞书：中文不压字距） */
  font-size: clamp(26px, 3.2vw, 40px);
  font-weight: 540;
  line-height: 1.32;
  letter-spacing: 0;
  text-align: center;
  text-wrap: balance;
  margin: 0 0 16px;
}
/* 标题里的重点短语用品牌色点出来（实色，不做渐变字） */
.display > span { color: var(--yc-accent); }

/* 章节头：编号眉标 + 左对齐标题/说明。
   整页都居中是最像模板的做法，所以正文各节改成左对齐；
   首屏与收尾保持居中，形成"首尾收拢、中间松散"的节奏 */
.eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  margin-bottom: 14px;
  font-family: var(--vp-font-family-mono);
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.12em;
  color: var(--vp-c-text-3);
}
.eyebrow i { font-style: normal; color: var(--yc-accent); }
.section .inner > .display {
  text-align: left;
  font-size: clamp(23px, 2.6vw, 33px);
}
.section .inner > .lead {
  text-align: left;
  max-width: 620px;
  margin: 0 0 48px;
}
.lead {
  text-align: center;
  color: var(--vp-c-text-2);
  font-size: 16.5px;
  line-height: 1.75;
  max-width: 660px;
  margin: 0 auto 52px;
  text-wrap: pretty;
}
.more { text-align: center; color: var(--vp-c-text-3); font-size: 13.5px; margin-top: 30px; }

/* ---------- 阅读进度条 ---------- */
.progress {
  position: fixed;
  top: 0;
  left: 0;
  width: 100%;
  height: 2px;
  z-index: 60;
  background: var(--yc-accent);
  transform: scaleX(0);
  transform-origin: 0 50%;
  pointer-events: none;
}

/* ---------- 能力跑马灯 ---------- */
.marquee {
  overflow: hidden;
  padding: 20px 0;
  background: #fff;
  border-top: 1px solid var(--yc-line-soft);
  border-bottom: 1px solid var(--yc-line-soft);
  mask-image: linear-gradient(90deg, transparent, #000 7%, #000 93%, transparent);
}
.marquee-track {
  display: flex;
  width: max-content;
  animation: yc-marquee 52s linear infinite;
}
.marquee:hover .marquee-track { animation-play-state: paused; }
.marquee-word {
  display: inline-flex;
  align-items: center;
  gap: 16px;
  padding: 0 16px;
  font-size: 14px;
  color: var(--vp-c-text-2);
  white-space: nowrap;
}
.marquee-word i { font-style: normal; color: var(--yc-blue-300); }
@keyframes yc-marquee {
  to {
    transform: translate3d(-50%, 0, 0);
  }
}

/* ---------- 顶部公告条（迭代可见性） ---------- */
.notice {
  position: relative;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 10px;
  width: fit-content;
  max-width: 100%;
  margin: 0 auto 28px;
  padding: 6px 12px 6px 7px;
  border-radius: var(--yc-radius-xs);
  font-size: 13px;
  color: var(--vp-c-text-2);
  background: #fff;
  border: 1px solid var(--yc-line);
  transition: border-color 0.2s, color 0.2s;
}
.notice:hover { border-color: var(--yc-line-strong); color: var(--vp-c-text-1); }
.notice-tag {
  flex: none;
  padding: 2px 7px;
  border-radius: var(--yc-radius-xs);
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.01em;
  color: #fff;
  background: var(--yc-accent);
  font-variant-numeric: tabular-nums;
}
.notice-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.notice-arrow {
  flex: none;
  display: inline-flex;
  width: 14px;
  height: 14px;
  color: var(--vp-c-text-3);
  transition: transform 0.2s, color 0.2s;
}
.notice:hover .notice-arrow { transform: translateX(2px); color: var(--vp-c-text-1); }
.notice-arrow :deep(svg) { width: 100%; height: 100%; }

/* ---------- 数字条：一条带竖分隔的规格带，不是四张浮卡 ---------- */
.statband { padding: 56px 0 12px; }
.stats {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  list-style: none;
  margin: 0;
  padding: 0;
  background: #fff;
  border: 1px solid var(--yc-line);
  border-radius: var(--yc-radius);
  overflow: hidden;
}
.stat { padding: 22px 24px; border-left: 1px solid var(--yc-line-soft); }
.stat:first-child { border-left: none; }
.stat strong {
  display: block;
  font-family: var(--font-display);
  font-size: 25px;
  font-weight: 700;
  line-height: 1.2;
  letter-spacing: -0.018em;
  font-variant-numeric: tabular-nums;
  /* 中文不成词内断行：「8 段 · 约 4 分钟」在窄栏里断在分隔号后，而不是"分/钟"中间 */
  word-break: keep-all;
  color: var(--yc-accent);
}
.stat-label { display: block; margin-top: 8px; font-size: 13.5px; color: var(--vp-c-text-1); }
.stat-note { display: block; margin-top: 3px; font-size: 12px; color: var(--vp-c-text-3); line-height: 1.6; }

/* ---------- 三条主线：下划线 tab（不是胶囊切换器） ---------- */
.tracks-section { padding: var(--yc-section-y) 0 84px; }
.tabs {
  position: relative;
  display: flex;
  gap: 32px;
  width: fit-content;
  margin: 0 auto 30px;
  border-bottom: 1px solid var(--yc-line-soft);
}
.tab {
  position: relative;
  padding: 0 2px 12px;
  border: none;
  background: none;
  font-size: 15px;
  font-weight: 500;
  color: var(--vp-c-text-3);
  cursor: pointer;
  transition: color 0.2s;
}
.tab:hover { color: var(--vp-c-text-1); }
.tab.on { color: var(--vp-c-text-1); }
/* 下划线指示器由动效引擎驱动（位置与宽度弹簧滑动），初始位置在 JS 里落位 */
.tab-bar {
  position: absolute;
  left: 0;
  bottom: -1px;
  height: 2px;
  width: 0;
  background: var(--yc-ink);
  border-radius: 1px;
}
.track-panel {
  padding: 30px 32px 28px;
  border-radius: var(--yc-radius-lg);
  background: #fff;
  border: 1px solid var(--yc-line);
}
.track-body { display: flex; flex-direction: column; gap: 20px; }
.track-lead { margin: 0; font-size: 15.5px; line-height: 1.85; color: var(--vp-c-text-2); }
.track-items {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px 28px;
  list-style: none;
  margin: 0;
  padding: 0;
}
.track-items li {
  position: relative;
  padding-left: 16px;
  font-size: 14px;
  line-height: 1.75;
  color: var(--vp-c-text-2);
}
.track-items li::before {
  content: '';
  position: absolute;
  left: 0;
  top: 9px;
  width: 6px;
  height: 2px;
  background: var(--yc-accent);
}
.track-items strong { display: block; color: var(--vp-c-text-1); font-weight: 500; }
.track-link {
  align-self: flex-start;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 14px;
  font-weight: 500;
  color: var(--yc-accent);
}
.track-link :deep(svg) { width: 15px; height: 15px; transition: transform 0.2s; }
.track-link:hover :deep(svg) { transform: translateX(3px); }

/* 两列卡片（本地优先那节） */
.grid.two { grid-template-columns: repeat(2, minmax(0, 1fr)); }

/* bento：大小格交错，破掉"几张等大卡"的均质感。
   4 格排成 3 列 —— 第一格与第四格各跨两列，视觉重心左右交替 */
.bento {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
}
.bento > :nth-child(1),
.bento > :nth-child(4) { grid-column: span 2; }
.card-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin: 16px 0 0;
  padding: 0;
  list-style: none;
}
.card-chips li {
  padding: 3px 8px;
  border: 1px solid var(--yc-line);
  border-radius: var(--yc-radius-xs);
  font-family: var(--vp-font-family-mono);
  font-size: 11.5px;
  color: var(--vp-c-text-3);
}

/* ---------- 卡片内的指针跟随高光 ----------
   指针位置由 v-spot 指令写进元素的 --mx / --my，CSS 只负责画一层极淡的品牌色光。 */
.card,
.pipe,
.mode,
.rel { position: relative; }
.card::after,
.pipe::after,
.mode::after,
.rel::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background: radial-gradient(
    220px circle at var(--mx, 50%) var(--my, 0%),
    rgba(29, 78, 216, 0.07),
    transparent 68%
  );
  opacity: 0;
  transition: opacity 0.24s;
  pointer-events: none;
}
@media (hover: hover) and (pointer: fine) {
  .card:hover::after,
  .pipe:hover::after,
  .mode:hover::after,
  .rel:hover::after { opacity: 1; }
}

/* ---------- 更新日志 ---------- */
.releases {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
  list-style: none;
  margin: 0;
  padding: 0;
}
.rel {
  padding: 20px 22px;
  border-radius: var(--yc-radius);
  background: #fff;
  border: 1px solid var(--yc-line);
}
.rel-head { display: flex; align-items: baseline; gap: 10px; margin-bottom: 14px; }
.rel-v {
  font-family: var(--vp-font-family-mono);
  font-size: 15px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.01em;
  color: var(--yc-accent);
}
.rel-when { font-size: 12px; color: var(--vp-c-text-3); }
.rel ul { margin: 0; padding: 0; list-style: none; }
.rel li {
  position: relative;
  padding-left: 14px;
  font-size: 13.5px;
  line-height: 1.8;
  color: var(--vp-c-text-2);
}
.rel li + li { margin-top: 6px; }
.rel li::before {
  content: '';
  position: absolute;
  left: 0;
  top: 11px;
  width: 6px;
  height: 1px;
  background: var(--vp-c-text-3);
}

/* ---------- Hero ---------- */
/* 版面靠留白和字号跨度撑；背景是一层可交互的点阵（DotField），不是光效 */
.hero {
  position: relative;
  overflow: hidden;
  padding: 96px 24px 0;
  background: #fbfbfa;
}
.hero-field {
  /* 只在上半屏露面，往下淡出，避免和正文抢注意力 */
  mask-image: linear-gradient(#000 0 42%, transparent 88%);
}
.hero-inner { position: relative; max-width: 1020px; margin: 0 auto; text-align: center; }
/* 首屏信号带：出血到两侧，做 hero 的收口 */
.hero-signal { margin: 56px -24px 0; width: calc(100% + 48px); }

.hero-title {
  font-family: var(--font-display);
  font-size: clamp(30px, 4.6vw, 54px);
  font-weight: 540;
  line-height: 1.2;
  letter-spacing: -0.01em;
  margin: 10px 0 0;
}
/* 每行一个裁切盒：字从下方升上来，被行盒切住 */
.hero-title .line {
  display: block;
  overflow: hidden;
  padding-bottom: 0.14em;
  margin-bottom: -0.14em;
}
.hero-title .ch {
  display: inline-block;
  animation: yc-rise 0.92s cubic-bezier(0.16, 1, 0.3, 1) both;
  animation-delay: calc(var(--ci, 0) * 45ms + 0.12s);
  will-change: transform;
}
/* 第一行铺垫、第二行主张：主张那句用品牌色点出来 */
.hero-title .line:last-child .ch { color: var(--yc-accent); }
@keyframes yc-rise {
  from {
    transform: translate3d(0, 108%, 0);
  }
  to {
    transform: translate3d(0, 0, 0);
  }
}
.hero-sub {
  margin: 24px auto 0;
  max-width: 620px;
  font-size: 16.5px;
  line-height: 1.8;
  color: var(--vp-c-text-2);
  text-wrap: pretty;
  animation: yc-fade-up 0.8s cubic-bezier(0.16, 1, 0.3, 1) both;
  animation-delay: 0.62s;
}
@keyframes yc-fade-up {
  from {
    opacity: 0;
    transform: translate3d(0, 12px, 0);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

.hero-cta {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  justify-content: center;
  margin-top: 34px;
  animation: yc-fade-up 0.8s cubic-bezier(0.16, 1, 0.3, 1) both;
  animation-delay: 0.74s;
}
.hero-cta.center { margin-top: 26px; animation: none; }
/* ---------- 按钮：固定高度档位 + 内高光，光学居中对齐（不靠 padding 撑高） ---------- */
.btn {
  --btn-h: 42px;
  --btn-px: 20px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  height: var(--btn-h);
  padding: 0 var(--btn-px);
  border-radius: 8px;
  font-family: var(--font-display);
  font-size: 14.5px;
  font-weight: 500;
  letter-spacing: -0.003em;
  line-height: 1;
  cursor: pointer;
  border: 1px solid transparent;
  transition: background 0.18s, border-color 0.18s, color 0.18s, box-shadow 0.18s;
}
.btn.sm { --btn-h: 34px; --btn-px: 14px; font-size: 13.5px; }
.btn.big { --btn-h: 48px; --btn-px: 26px; font-size: 15.5px; }
/* 主按钮：内高光让它在浅底上像"成型的实体"而不是一块纯色 */
.btn.primary {
  color: #fff;
  background: var(--yc-btn);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.16), 0 1px 2px rgba(0, 0, 0, 0.18);
}
.btn.primary:hover {
  background: #000;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.2), 0 2px 6px rgba(0, 0, 0, 0.2);
}
.btn.ghost {
  color: var(--vp-c-text-1);
  background: #fff;
  border-color: var(--yc-line);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.9), 0 1px 2px rgba(9, 9, 11, 0.04);
}
.btn.ghost:hover { background: var(--yc-gray-50); border-color: var(--yc-line-strong); }
/* 三级：只有文字，hover 给一层浅底 */
.btn.quiet { background: transparent; color: var(--vp-c-text-2); --btn-px: 12px; }
.btn.quiet:hover { background: var(--yc-gray-100); color: var(--vp-c-text-1); }
/* 尾部箭头随 hover 右移 */
.btn .arw {
  display: inline-flex;
  width: 15px;
  height: 15px;
  transition: transform 0.22s cubic-bezier(0.16, 1, 0.3, 1);
}
.btn:hover .arw { transform: translateX(3px); }
.btn-ico { display: inline-flex; width: 15px; height: 15px; }
.btn-ico :deep(svg), .btn .arw :deep(svg), .card-icon :deep(svg), .pipe-icon :deep(svg), .dev-list :deep(svg) {
  width: 100%;
  height: 100%;
  stroke-width: 1.8;
}

/* 窗口 / 截图框：细边 + 收紧的投影，像真的应用窗口 */
.hero-shot {
  position: relative;
  margin-top: 56px;
  perspective: 1600px;
  animation: yc-window-in 1s cubic-bezier(0.16, 1, 0.3, 1) both;
  animation-delay: 0.86s;
}
@keyframes yc-window-in {
  from {
    opacity: 0;
    transform: translate3d(0, 26px, 0) scale(0.986);
  }
  to {
    opacity: 1;
    transform: none;
  }
}
.shot-frame { position: relative; }
/* 标注：极小号等宽字 + 1px 引线 + 端点圆点 */
.call {
  position: absolute;
  display: flex;
  align-items: center;
  gap: 8px;
  font-family: var(--vp-font-family-mono);
  font-size: 10.5px;
  letter-spacing: 0.04em;
  color: var(--vp-c-text-3);
  white-space: nowrap;
  opacity: 0;
  animation: yc-fade-up 0.7s cubic-bezier(0.16, 1, 0.3, 1) both;
}
.call em {
  font-style: normal;
  padding: 3px 7px;
  border-radius: var(--yc-radius-xs);
  background: rgba(255, 255, 255, 0.92);
  border: 1px solid var(--yc-line);
}
.call i {
  position: relative;
  display: block;
  width: 58px;
  height: 1px;
  background: var(--yc-line-strong);
}
.call i::after {
  content: '';
  position: absolute;
  top: -2.5px;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--yc-accent);
}
.call--left i::after { right: 0; }
.call--right i::after { left: 0; }
.call-a { left: 26px; top: 21%; animation-delay: 1.3s; }
.call-b { left: 30%; bottom: 13%; animation-delay: 1.44s; }
.call-c { right: 26px; top: 15%; animation-delay: 1.58s; }
.window {
  position: relative;
  border-radius: var(--yc-radius-lg);
  overflow: hidden;
  background: #fff;
  border: 1px solid var(--yc-line);
  box-shadow: var(--yc-shadow-lg);
}
.window-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 10px 14px;
  background: #fbfbfa;
  border-bottom: 1px solid var(--yc-line-soft);
}
.window-bar i { width: 10px; height: 10px; border-radius: 50%; background: #e4e4e7; }
.window-bar i:nth-child(1) { background: #ff5f57; }
.window-bar i:nth-child(2) { background: #febc2e; }
.window-bar i:nth-child(3) { background: #28c840; }
.window-url { margin-left: 8px; font-size: 12px; color: var(--vp-c-text-3); }
.window.sm { border-radius: var(--yc-radius); }
.window img, .hero-video { display: block; width: 100%; }
.hero-video { aspect-ratio: 1440 / 902; object-fit: cover; }
.play-hint {
  position: absolute;
  right: 18px;
  bottom: 18px;
  width: 52px;
  height: 52px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  border: none;
  color: #fff;
  background: rgba(23, 23, 22, 0.72);
  cursor: pointer;
  transition: background 0.18s;
}
.play-hint:hover { background: #1a1a19; }
.play-hint :deep(svg) { width: 22px; height: 22px; fill: currentColor; stroke: none; }

/* ---------- 流水线：一条五格的流程带，靠竖 hairline 分隔 ---------- */
/* 上方导轨：进入视口时线从左画出来，五个节点依次点亮（由动效引擎驱动） */
.pipe-rail {
  position: relative;
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  margin: 0 0 20px;
}
.rail-line {
  position: absolute;
  left: 0;
  right: 0;
  top: 50%;
  height: 1px;
  background: var(--yc-line);
  transform-origin: 0 50%;
}
.rail-dot {
  justify-self: center;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--yc-accent);
  box-shadow: 0 0 0 4px #fff;
}
.pipeline {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  list-style: none;
  padding: 0;
  margin: 0;
  background: #fff;
  border: 1px solid var(--yc-line);
  border-radius: var(--yc-radius);
  overflow: hidden;
}
.pipe { padding: 24px 22px; border-left: 1px solid var(--yc-line-soft); }
.pipe:first-child { border-left: none; }
.pipe-step {
  display: block;
  font-family: var(--vp-font-family-mono);
  font-size: 11.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.08em;
  color: var(--yc-accent);
  margin-bottom: 14px;
}
.pipe-icon { width: 20px; height: 20px; color: var(--yc-accent); margin-bottom: 12px; }
.pipe h3 { font-size: 15px; font-weight: 500; margin: 0 0 6px; }
.pipe p { font-size: 13.5px; color: var(--vp-c-text-2); margin: 0; line-height: 1.7; }

/* ---------- 功能卡 ---------- */
.grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 16px;
}
.card {
  position: relative;
  padding: 22px 20px 20px;
  border-radius: var(--yc-radius);
  background: #fff;
  border: 1px solid var(--yc-line);
  transition: border-color 0.2s;
}
.card:hover { border-color: var(--yc-line-strong); }
.card-icon {
  width: 34px;
  height: 34px;
  padding: 7px;
  border-radius: 8px;
  color: var(--yc-accent);
  background: rgba(29, 78, 216, 0.07);
  border: 1px solid rgba(29, 78, 216, 0.14);
  margin-bottom: 14px;
}
.card h3 { font-size: 15.5px; font-weight: 600; margin: 0 0 8px; letter-spacing: -0.005em; }
.card p { font-size: 13.5px; line-height: 1.72; color: var(--vp-c-text-2); margin: 0; }

/* ---------- 三种播出方式 ---------- */
.modes { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 16px; }
.mode {
  padding: 24px 22px;
  border-radius: var(--yc-radius);
  background: #fff;
  border: 1px solid var(--yc-line);
}
.mode header { display: flex; align-items: center; gap: 10px; margin-bottom: 18px; }
.mode h3 { font-size: 16.5px; font-weight: 600; margin: 0; letter-spacing: -0.005em; }
.chip {
  font-size: 11.5px;
  padding: 2px 7px;
  border-radius: var(--yc-radius-xs);
  color: #1a44be;
  background: rgba(29, 78, 216, 0.07);
  border: 1px solid rgba(29, 78, 216, 0.16);
}
.mode dl { display: grid; grid-template-columns: 52px 1fr; gap: 10px 10px; margin: 0; font-size: 13.5px; }
.mode dt { color: var(--vp-c-text-3); }
.mode dd { margin: 0; color: var(--vp-c-text-2); line-height: 1.65; }

/* ---------- 视频 ---------- */
.video-wrap {
  max-width: 980px;
  margin: 0 auto;
  border-radius: var(--yc-radius-lg);
  overflow: hidden;
  border: 1px solid var(--yc-line);
  box-shadow: var(--yc-shadow-lg);
  background: #1a1a19;
}
.video-player { display: block; width: 100%; aspect-ratio: 1920 / 1202; }
.video-notes {
  max-width: 980px;
  margin: 20px auto 0;
  padding-left: 18px;
  font-size: 13.5px;
  color: var(--vp-c-text-3);
  line-height: 1.9;
}

.video-notes a { color: var(--yc-accent); }
.demo-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
  max-width: 1180px;
  margin: 22px auto 0;
}
@media (max-width: 900px) {
  .demo-grid { grid-template-columns: 1fr; }
}
.demo-card {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border-radius: var(--yc-radius-lg);
  border: 1px solid var(--yc-line);
  background: #fff;
  box-shadow: var(--yc-shadow-md);
}
.demo-card video { display: block; width: 100%; aspect-ratio: 16 / 10; background: #1a1a19; }
.demo-card figcaption { padding: 12px 14px 14px; }
.demo-card strong { display: block; font-size: 14px; }
.demo-card p { margin: 6px 0 8px; font-size: 12.5px; line-height: 1.7; color: var(--vp-c-text-3); }
.demo-card .demo-meta { font-size: 11.5px; letter-spacing: 0.02em; color: var(--yc-accent); }

/* 视频弹窗 */
.video-modal {
  position: fixed;
  inset: 0;
  z-index: 100;
  display: grid;
  place-items: center;
  padding: 24px;
  background: rgba(23, 23, 22, 0.76);
  backdrop-filter: blur(8px);
}
.video-modal-inner {
  width: min(1100px, 100%);
  border-radius: var(--yc-radius);
  overflow: hidden;
  background: #1a1a19;
  border: 1px solid rgba(255, 255, 255, 0.14);
  box-shadow: 0 40px 90px -30px rgba(0, 0, 0, 0.7);
}
.video-modal-inner header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
  color: #fff;
}
.video-modal-inner header strong { font-size: 15px; font-weight: 600; }
.video-modal-inner header span { margin-left: 10px; font-size: 12.5px; color: rgba(255, 255, 255, 0.6); font-variant-numeric: tabular-nums; }
.modal-close {
  width: 30px;
  height: 30px;
  border-radius: 6px;
  border: 1px solid rgba(255, 255, 255, 0.2);
  background: transparent;
  color: #fff;
  cursor: pointer;
}
.modal-close:hover { background: rgba(255, 255, 255, 0.14); }
.video-modal-inner video { display: block; width: 100%; background: #000; }

/* ---------- 截图：静态展示，不做悬浮放大 ---------- */
.shots { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 24px; }
.shot { margin: 0; }
.shot figcaption { padding: 14px 2px 0; }
.shot h3 { font-size: 15px; font-weight: 600; margin: 0 0 4px; }
.shot p { font-size: 13px; color: var(--vp-c-text-3); margin: 0; line-height: 1.7; }

/* ---------- 表格 ---------- */
.table-wrap {
  overflow-x: auto;
  border-radius: var(--yc-radius);
  border: 1px solid var(--yc-line);
  background: #fff;
}
table.compare, table.specs { width: 100%; border-collapse: collapse; font-size: 14.5px; }
table.compare th {
  text-align: left;
  padding: 14px 18px;
  background: var(--yc-bg-alt);
  font-weight: 600;
  border-bottom: 1px solid var(--yc-line);
}
table.compare td { padding: 14px 18px; border-bottom: 1px solid var(--yc-line-soft); vertical-align: top; line-height: 1.7; color: var(--vp-c-text-2); }
table.compare tr:last-child td { border-bottom: none; }
table.compare td.scene { color: var(--vp-c-text-1); font-weight: 500; white-space: nowrap; }
table.compare td.app { color: var(--vp-c-text-1); background: rgba(29, 78, 216, 0.035); }
table.specs th {
  text-align: left;
  width: 190px;
  padding: 14px 18px;
  font-weight: 500;
  color: var(--vp-c-text-2);
  background: var(--yc-bg-alt);
  border-bottom: 1px solid var(--yc-line-soft);
  white-space: nowrap;
}
table.specs td { padding: 14px 18px; border-bottom: 1px solid var(--yc-line-soft); line-height: 1.7; color: var(--vp-c-text-1); }
table.specs tr:last-child th, table.specs tr:last-child td { border-bottom: none; }

/* ---------- 开发者 ---------- */
.dev-grid { display: grid; grid-template-columns: 1.1fr 1fr; gap: 18px; }
.dev-card {
  padding: 24px;
  border-radius: var(--yc-radius);
  background: #fff;
  border: 1px solid var(--yc-line);
}
.dev-card h3 { font-size: 15.5px; font-weight: 600; margin: 0 0 14px; }
.dev-card pre {
  margin: 0;
  padding: 16px;
  border-radius: var(--yc-radius-sm);
  background: #1c1b1a;
  color: #e4e4e7;
  font-size: 13px;
  line-height: 1.7;
  overflow-x: auto;
}
.dev-card code { font-family: var(--vp-font-family-mono); }
.muted { font-size: 13px; color: var(--vp-c-text-3); margin: 12px 0 0; }
.dev-list { margin: 0; padding-left: 18px; font-size: 14px; line-height: 1.9; color: var(--vp-c-text-2); }
.dev-list a { color: var(--yc-accent); }

/* ---------- FAQ：hairline 行，不是卡片堆 ---------- */
.faq-list { border-top: 1px solid var(--yc-line); }
.faq-item { border-bottom: 1px solid var(--yc-line); }
.faq-item summary {
  cursor: pointer;
  padding: 18px 4px;
  font-size: 15px;
  font-weight: 500;
  list-style: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  transition: color 0.18s;
}
.faq-item summary:hover { color: var(--yc-accent); }
.faq-item summary::-webkit-details-marker { display: none; }
.faq-item summary::after {
  content: '';
  flex: none;
  width: 8px;
  height: 8px;
  border-right: 1.5px solid var(--vp-c-text-3);
  border-bottom: 1.5px solid var(--vp-c-text-3);
  transform: rotate(45deg) translate(-2px, -2px);
  transition: transform 0.22s;
}
.faq-item[open] summary::after { transform: rotate(-135deg) translate(-2px, -2px); }
.faq-item p { margin: 0; padding: 0 4px 20px; font-size: 14px; line-height: 1.85; color: var(--vp-c-text-2); max-width: 760px; }

/* ---------- 收尾：一条深色带，给长页面一个落点 ---------- */
.final {
  position: relative;
  overflow: hidden;
  padding: 108px 24px 96px;
  text-align: center;
  background: #151513;
  color: #fff;
}
/* 跟随指针的柔和光斑（极淡品牌蓝，不是装饰渐变） */
.spot {
  position: absolute;
  left: 0;
  top: 0;
  width: 640px;
  height: 640px;
  margin: -320px 0 0 -320px;
  border-radius: 50%;
  background: radial-gradient(circle, rgba(147, 176, 255, 0.18), rgba(147, 176, 255, 0) 62%);
  opacity: 0;
  pointer-events: none;
}
.final .display { color: #fff; }
.final .display > span { color: #9db4ff; }
.final-inner { position: relative; max-width: 820px; margin: 0 auto; }
.final-sub { color: rgba(255, 255, 255, 0.66); font-size: 15.5px; line-height: 1.8; max-width: 620px; margin: 18px auto 0; }
.footnote { margin-top: 36px; font-size: 12.5px; color: rgba(255, 255, 255, 0.44); }
.final .btn.primary { background: var(--yc-accent); }
.final .btn.primary:hover { background: #1a44be; }
.final .btn.ghost { background: transparent; border-color: rgba(255, 255, 255, 0.24); color: #fff; }
.final .btn.ghost:hover { background: rgba(255, 255, 255, 0.08); border-color: rgba(255, 255, 255, 0.42); }

/* ---------- 响应式 ---------- */
@media (max-width: 1080px) {
  .grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .shots { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .pipeline { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .pipe:nth-child(3n + 1) { border-left: none; }
  .pipe:nth-child(n + 4) { border-top: 1px solid var(--yc-line-soft); }
  .stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .stat:nth-child(odd) { border-left: none; }
  .stat:nth-child(n + 3) { border-top: 1px solid var(--yc-line-soft); }
  .releases { grid-template-columns: 1fr; }
  .track-items { grid-template-columns: 1fr; }
}
@media (max-width: 860px) {
  .modes { grid-template-columns: 1fr; }
  .grid.two { grid-template-columns: 1fr; }
  .bento { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .bento > :nth-child(3) { grid-column: span 2; }
  .bento > :nth-child(4) { grid-column: span 1; }
  .notice-text { white-space: normal; }
  .track-panel { padding: 22px 20px; }
  .dev-grid { grid-template-columns: 1fr; }
}
@media (max-width: 680px) {
  .grid, .shots, .pipeline, .bento { grid-template-columns: 1fr; }
  .bento > :nth-child(1),
  .bento > :nth-child(3),
  .bento > :nth-child(4) { grid-column: auto; }
  .pipe { border-left: none; border-top: 1px solid var(--yc-line-soft); }
  .pipe:first-child { border-top: none; }
  .hero { padding-top: 68px; }
  .stat { border-left: none; }
  .stat:nth-child(n + 2) { border-top: 1px solid var(--yc-line-soft); }
  .stat strong { font-size: 21px; }
  .tabs { gap: 22px; }
  table.specs th { width: auto; }
  /* 窄屏不放细线标注：窗口本身已经装不下了 */
  .call { display: none; }
}
/* 减少动效：跑马灯与首屏逐字动画都停，内容保持完整 */
@media (prefers-reduced-motion: reduce) {
  .marquee-track { animation: none; }
  .hero-title .ch,
  .hero-sub,
  .hero-cta,
  .hero-shot,
  .call { animation: none; opacity: 1; transform: none; }
}
</style>

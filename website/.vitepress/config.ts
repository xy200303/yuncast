import { defineConfig } from 'vitepress'

const SITE_URL = 'https://yuncast.xyun.dev'
const SITE_NAME = '小云播客坊 YunCast'
const SITE_DESC =
  '开源免费（MIT）的 AI 直播与跨境多语种带货桌面工作台：资料库填中文卖点，AI 生成中文或泰语、印尼语、英语等 18 语种口播稿并同屏双语对照；内置五家语音复刻、直播间实景声床与中文实时译外语插播，一人即可低成本开播。'
const OG_IMAGE = `${SITE_URL}/og-image.png`

const softwareJsonLd = {
  '@context': 'https://schema.org',
  '@type': 'SoftwareApplication',
  name: SITE_NAME,
  alternateName: 'YunCast',
  description: SITE_DESC,
  url: SITE_URL,
  downloadUrl: 'https://github.com/xy200303/yuncast/releases/latest',
  softwareVersion: '0.5.0',
  applicationCategory: 'MultimediaApplication',
  operatingSystem: 'Windows',
  inLanguage: 'zh-CN',
  isAccessibleForFree: true,
  offers: { '@type': 'Offer', price: '0', priceCurrency: 'CNY' },
  license: 'https://opensource.org/licenses/MIT',
  author: { '@type': 'Person', name: '小云', email: '3483421977@qq.com', url: 'https://github.com/xy200303' },
  keywords: 'AI直播,跨境直播,泰语直播,多语种直播,AI主播,无人直播,直播带货,声音克隆,TTS,双语提词,虚拟主播',
  featureList:
    '工作台与直播台双页分离,18语种跨境双语同屏对照与中文实时译外语插播,五大语音服务商接入与视频声音复刻,直播间实景声床与自动闪避,四轨混音与双人交叠对谈,多设备虚拟声卡路由,窗口内录带声音MP4,整场音频导出MP3/WAV,本机MCP与CLI开放接口'
}

const websiteJsonLd = {
  '@context': 'https://schema.org',
  '@type': 'WebSite',
  name: SITE_NAME,
  alternateName: 'YunCast',
  url: SITE_URL,
  inLanguage: 'zh-CN',
  description: SITE_DESC
}

export default defineConfig({
  lang: 'zh-CN',
  title: SITE_NAME,
  titleTemplate: ':title | 小云播客坊 YunCast',
  description: SITE_DESC,
  appearance: 'force-light',
  base: '/',
  lastUpdated: true,
  sitemap: { hostname: SITE_URL },
  head: [
    ['link', { rel: 'icon', href: '/logo.svg' }],
    ['link', { rel: 'stylesheet', href: '/fonts/noto/noto-sans-sc.css' }],
    ['link', { rel: 'stylesheet', href: '/fonts/mono/jetbrains-mono.css' }],
    ['meta', { name: 'keywords', content: 'AI直播,跨境直播,泰语直播,东南亚直播,多语种带货,AI主播,直播带货,声音克隆,TTS语音合成,双语提词,播客制作,虚拟主播,小云播客坊,YunCast' }],
    ['meta', { name: 'author', content: '小云 (xy200303)' }],
    ['meta', { name: 'robots', content: 'index, follow, max-image-preview:large, max-snippet:-1' }],
    ['meta', { name: 'theme-color', content: '#fbfbf9' }],
    // Open Graph
    ['meta', { property: 'og:type', content: 'website' }],
    ['meta', { property: 'og:site_name', content: SITE_NAME }],
    ['meta', { property: 'og:locale', content: 'zh_CN' }],
    ['meta', { property: 'og:title', content: `${SITE_NAME} - 国内带货与跨境多语种 AI 直播工作台` }],
    ['meta', { property: 'og:description', content: SITE_DESC }],
    ['meta', { property: 'og:url', content: SITE_URL }],
    ['meta', { property: 'og:image', content: OG_IMAGE }],
    ['meta', { property: 'og:image:width', content: '1200' }],
    ['meta', { property: 'og:image:height', content: '630' }],
    ['meta', { property: 'og:image:alt', content: '小云播客坊 YunCast - AI 直播与跨境双语工作台' }],
    // Twitter
    ['meta', { name: 'twitter:card', content: 'summary_large_image' }],
    ['meta', { name: 'twitter:title', content: `${SITE_NAME} - 国内带货与跨境多语种 AI 直播工作台` }],
    ['meta', { name: 'twitter:description', content: SITE_DESC }],
    ['meta', { name: 'twitter:image', content: OG_IMAGE }],
    ['script', { type: 'application/ld+json' }, JSON.stringify(softwareJsonLd)],
    ['script', { type: 'application/ld+json' }, JSON.stringify(websiteJsonLd)]
  ],
  transformHead({ pageData }) {
    const path = pageData.relativePath.replace(/index\.md$/, '').replace(/\.md$/, '')
    const canonical = `${SITE_URL}/${path}`
    const head: [string, Record<string, string>][] = [['link', { rel: 'canonical', href: canonical }]]
    if (pageData.frontmatter.description) {
      head.push(['meta', { property: 'og:url', content: canonical }])
    }
    return head
  },
  themeConfig: {
    logo: '/logo.svg',
    nav: [
      { text: '首页', link: '/' },
      { text: '实播演示', link: '/#demo' },
      { text: '使用文档', link: '/guide/quickstart' },
      { text: '下载', link: '/download' }
    ],
    sidebar: {
      '/guide/': [
        {
          text: '上手',
          items: [
            { text: '快速上手', link: '/guide/quickstart' },
            { text: '核心概念', link: '/guide/concepts' },
            { text: '界面一览', link: '/guide/interface' }
          ]
        },
        {
          text: '使用与运维',
          items: [
            { text: '费用与选型', link: '/guide/cost' },
            { text: '运行要求与排错', link: '/guide/troubleshooting' }
          ]
        }
      ]
    },
    socialLinks: [{ icon: 'github', link: 'https://github.com/xy200303/yuncast' }],
    outline: { label: '本页目录' },
    docFooter: { prev: '上一页', next: '下一页' },
    lastUpdated: { text: '最后更新' },
    footer: {
      message:
        '基于 MIT 协议开源 · <a href="https://yuncast.xyun.dev/guide/quickstart.html">快速上手</a> · <a href="https://yuncast.xyun.dev/guide/concepts.html">核心概念</a> · <a href="https://yuncast.xyun.dev/guide/interface.html">界面一览</a> · <a href="https://yuncast.xyun.dev/guide/cost.html">费用与选型</a> · <a href="https://yuncast.xyun.dev/guide/troubleshooting.html">运行要求与排错</a> · <a href="https://yuncast.xyun.dev/download.html">下载</a> · <a href="https://github.com/xy200303/yuncast/releases">更新日志</a> · <a href="https://github.com/xy200303/yuncast/issues">反馈问题</a>',
      copyright: 'Copyright © 2026 小云播客坊 YunCast'
    }
  }
})

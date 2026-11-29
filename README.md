<p align="center">
  <img src="src/renderer/assets/logo.svg" width="80" height="80" alt="小云播客坊 Logo" />
</p>

<h1 align="center">小云播客坊 YunCast</h1>

<p align="center">
  <strong>不会直播，也能自己开一场；不懂小语种，也能一人播满跨境专场。</strong>
</p>

<p align="center">
  开源免费（MIT）的 AI 直播与多语种带货桌面工作台。<br>
  中文录入商品卖点，一键生成中文或泰语、印尼语、越南语、英语等 18 语种口播稿并同屏双语对照；<br>
  内置五家语音复刻、直播间实景声床与中文实时译外语插播，全部项目与音频落在本地目录。
</p>

<p align="center">
  <a href="https://yuncast.xyun.dev/">官方网站</a> •
  <a href="https://yuncast.xyun.dev/guide/quickstart.html">使用文档</a> •
  <a href="https://github.com/xy200303/yuncast/releases/latest">下载安装包</a> •
  <a href="https://github.com/xy200303/yuncast/issues">问题反馈</a>
</p>

<p align="center">
  <a href="https://github.com/xy200303/yuncast/releases/latest"><img src="https://img.shields.io/github/v/release/xy200303/yuncast?style=for-the-badge" alt="Release" /></a>
  <img src="https://img.shields.io/badge/Electron-44-47848F?style=for-the-badge&logo=electron&logoColor=white" alt="Electron 44" />
  <img src="https://img.shields.io/badge/React-19-61DAFB?style=for-the-badge&logo=react&logoColor=black" alt="React 19" />
  <img src="https://img.shields.io/badge/License-MIT-green?style=for-the-badge" alt="MIT" />
</p>

---

## 实机演示

### 1. 泰语跨境直播卖眼镜 · 实播效果（带内录原声）

<p align="center">
  <a href="docs/media/demo-thai-live.mp4"><img src="docs/media/demo-thai-poster.jpg" alt="泰语跨境直播卖眼镜有声实录" width="100%" /></a>
</p>

> ▶ **点图播放（有声）**：工作台试听泰中双语首段 → 直播台开启「轻快带货暖场垫音」正式开播 → 运营在底部直接敲中文「观众问 500 度能配吗？回他加 199 泰铢立即升级 1.67 超薄防蓝光镜片」，AI 自动译为地道泰语并排入下一句播出。

### 2. 从零建场到双语配音 · 功能全览导览

- 📹 [点击查看产品功能全览视频（docs/media/demo-feature.mp4）](docs/media/demo-feature.mp4)：实录巡览「资料库」中文商品卡、「声音库」多服务商音色与短视频复刻弹窗、「工作台」切换 `双语对照 / 播报原文 / 仅中文` 三态、「场次记录」逐句留档及「数据与用量」成本看板。

---

## 为什么做这个工作台

无论是国内实体店日常团购带货，还是 Shopee、TikTok Shop、Lazada 等东南亚及欧美跨境直播，商家最头疼的往往不是「缺货」，而是**主播人力贵、夜间难排班、小语种控不了场**：

- **跨境双语同屏，省掉外籍主播与翻译成本**：在「资料库」只需填写中文商品参数、价格与售后口径，选择泰语、越南语、印尼语、英语、日语、西班牙语等目标语种后，AI 编剧直接写出地道母语口播稿，并在每句外语下方附上精准中文对照。开播中途想临时改福利或回买家提问，在直播台底部直接输入中文回车，系统自动译为目标外语排入下一句念出。
- **工作台与直播台分离，写播双脑互不干扰**：备稿收进极简文档流「工作台」，盯场独立为音乐播放器式「直播台」，底层运行两套物理隔离的 Agent 会话，可为写稿配深度推理模型、为现场互动单配极速响应模型。
- **五家语音直连与短视频声音复刻**：内置阿里云百炼、火山引擎（豆包语音 Seed-TTS 3.0 / 2.0）、MiniMax（Speech 2.8 多语种）、Fish Audio、ElevenLabs 五家服务商；支持直接拖入 MP4 / MOV 短视频自动截取最清晰 18 秒人声段并做降噪提纯，一键复刻音色并提取说话风格 DNA。
- **直播间实景声床与 48kHz 四轨混音**：主进程统一调度主讲、双人句尾 130ms 自然交叠、轻声附和与独立试听四条音轨；直播台内置门店展厅实景声床、轻快带货暖场垫音与自然空气底声，主播开口自动压低 `-13 dB` 闪避，彻底消除句间数字死寂。
- **项目即本地文件夹，循环重播零重复计费**：一个项目就是硬盘上的一个普通目录（`project.db` + `audio/` + `assets/`），拷走文件夹就是完整备份；开启 `循环返场` 后整晚重播直接复用本地音频缓存，不再消耗合成费用。

---

## 三步快速开始

### 1. 下载安装

前往 [GitHub Releases](https://github.com/xy200303/yuncast/releases/latest) 下载最新版安装包：

| 平台 | 安装文件 | 说明 |
| --- | --- | --- |
| Windows 10 / 11 (x64) | `YunCast.Setup.<版本号>.exe` | 内置 FFmpeg，双击安装即可 |
| macOS / Linux | 源码构建 | 克隆仓库执行 `npm install && npm run dist` |

> [!WARNING]
> 安装包未购买商业代码签名证书。Windows SmartScreen 若提示「Windows 已保护你的电脑」，点击「更多信息」→「仍要运行」即可。

### 2. 填入模型与语音 API Key

打开左下角「设置」：

- **语言模型**：支持 DeepSeek、通义千问、豆包、Kimi、智谱等 OpenAI 兼容接口、OpenAI Responses、Anthropic Claude，也可连接本地 Ollama / vLLM。
- **语音合成**：支持阿里云百炼、火山引擎、MiniMax、Fish Audio、ElevenLabs，表单内可直接点「测试连通」现场试听。

### 3. 写稿、配音、开播

1. **录商品事实卡**：在「资料库」添加商品价格、规格与问答口径（或导入 PDF / Word 文档）。
2. **生成双语或中文底稿**：在「工作台」选好主播音色、播报语言与风格包（如「痛点种草带货」），点「AI 生成口播稿」再点「一键全部配音」。
3. **开启声床一键开播**：切到「直播台」打开顶部「氛围声床」，点底部绿色圆形播放键开播；勾选虚拟声卡 `CABLE Input` 即可把干净声音送进抖音直播伴侣、TikTok Live Studio 或 OBS。按住键盘**空格键**可随时切换真人麦克风接管。

完整图文说明见官网文档：[快速上手](https://yuncast.xyun.dev/guide/quickstart.html) · [核心概念](https://yuncast.xyun.dev/guide/concepts.html) · [界面一览](https://yuncast.xyun.dev/guide/interface.html) · [费用与选型](https://yuncast.xyun.dev/guide/cost.html) · [运行要求与排错](https://yuncast.xyun.dev/guide/troubleshooting.html)

---

## 功能速览

| 模块 | 核心能力 |
| --- | --- |
| **跨境多语种双显** | 支持中、泰、越、印、马、英、日、韩、西、葡、法、德、俄等 18 种语言，同屏双语对照，中文输入自动译外语插播 |
| **文档流工作台** | 五套商业直播与播客风格预设、多音字发音词典、单段口语润色与红绿差异改写、多角色独立绑定音色 |
| **五家 TTS 与视频复刻** | 百炼 / 火山 / MiniMax / Fish Audio / ElevenLabs 统一寻址，支持短视频抽轨降噪复刻与说话风格 DNA 提取 |
| **实景声床与四轨混音** | 内置三套无缝实景声床及本地音乐导入（开口 `-13 dB` 自动闪避），双人尾音自然交叠，评论插播等句间气口柔淡出 |
| **多声卡路由与推流** | 支持耳机监听与虚拟声卡多设备独立音量输出（内置 VB-CABLE 一键安装），也支持内置 FFmpeg 直推 RTMP |
| **窗口内录与成品导出** | 顶部栏一键录制应用窗口画面并合入 48kHz 内录混音直出 MP4（被其它窗口遮挡不受影响）；支持整场导出 MP3 / WAV |
| **开放接口（MCP / CLI）** | 内置本机 Streamable HTTP MCP 服务与跨平台命令行客户端，外部 AI Agent 可直接驱动备稿、开播、截图与录屏 |

---

## 本地开发与构建

```bash
npm install
npm run dev               # 启动开发环境（Vite + Electron）
npm run typecheck         # TypeScript 全仓类型检查
npm run selfcheck:fsm     # 播出状态机边界自检
npm run selfcheck:realism # 声学管线、实景声床与演法编译自检
npm run build             # 编译主进程、Preload 与渲染层到 out/
npm run dist:win          # 打包 Windows 安装包（产物在 release/）
```

官网与文档位于 `website/` 目录（VitePress）：

```bash
cd website
npm install
npm run dev               # 本地预览官网
npm run build             # 构建静态站点
```

## 仓库目录结构

```text
├── src/main/
│   ├── agent/            # AI 编剧与直播导演双会话、提示词模板、Tool RAG、MCP 服务
│   ├── audio/            # 48kHz 四轨混音管线、播放循环、实景声床发生器、响度与气口处理
│   ├── db/               # 全局配置库与项目库 SQLite 封装
│   ├── ipc/              # 主进程 IPC 分域注册
│   ├── live/             # 开播编排、四车道话术池、播出状态机、评论连接器、RTMP 推流、场次归档
│   ├── project/          # 项目目录管理、节目与场景、底稿合成、资料库、整场音频导出
│   ├── providers/        # 语言模型与五家 TTS 服务商清单及模型适配
│   ├── system/           # 应用窗口内录混音录屏与截图、自动更新、错误翻译
│   └── tts/              # 多服务商统一路由合成、流式通道、视频声音复刻、多模态风格解析
├── src/preload/          # 渲染进程安全 IPC 桥
├── src/renderer/         # React 19 界面（工作台、直播台、资料库、声音库、场次记录、数据与用量）
├── src/shared/           # 跨进程类型定义、演法标记单向编译器、IPC 通道常量
├── cli/                  # Go 命令行客户端源码
├── scripts/              # 构建辅助、演示录制与自动化自检脚本
└── website/              # VitePress 官方网站与使用指南
```

## 数据存放位置

- **直播项目目录**：默认位于 `文档/YunCast Projects/<项目名>`，内含 `project.db`、`audio/` 与 `assets/`。复制整个文件夹或导出 ZIP 即为完整备份，换电脑打开自动按文件名重绑音频路径。
- **全局配置目录**：Windows 位于 `%APPDATA%\YunCast`（macOS 为 `~/Library/Application Support/YunCast`，Linux 为 `~/.config/YunCast`），存放加密 API 凭据、`secret.key`、克隆样本与录屏成片。

---

## 协议与反馈

问题反馈与功能建议请提交至 [GitHub Issues](https://github.com/xy200303/yuncast/issues)。本项目基于 [MIT](LICENSE) 协议开源。

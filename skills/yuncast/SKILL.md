---
name: yuncast
description: >-
  通过 YunCast（小云播客坊）操作本机 AI 直播工作台：和导演 Agent 对话、让主播开口播出、
  写双语或中文底稿、五家 TTS 合成与视频声音复刻、节目开播、窗口录屏截图、订阅直播间事件流。
  用户要求接入 YunCast、注册 MCP、驱动主播说话、制作多语种节目或录制产品演示时使用。
---

# YunCast（小云播客坊）

YunCast 是本机 AI 直播与多语种带货工作台。外部 Agent 与窗口内置的导演 Agent 共用同一套工具目录。**播出类操作（`speak`、`program_launch`、`broadcast_control`、`stream_start`）会真实出声并进入推流**，调用前请确认用户意图。

## 接入方式

1. **一键写入（推荐）**：在 YunCast「设置 → 开放接口」打开开关，点击对应客户端的「写入配置」后重启客户端（需保持 YunCast 运行）。
2. **命令行（CLI）**：使用本机 `yuncast` 命令（路径见端点文件 `cli` 字段），无需手动复制令牌。
3. **手动配置 MCP**：读取本机端点文件（Windows `%APPDATA%\YunCast\mcp.json`、macOS `~/Library/Application Support/YunCast/mcp.json`、Linux `~/.config/YunCast/mcp.json`），将 `url` 与 `Authorization: Bearer <token>` 写入客户端 MCP 配置。严禁将本机令牌提交到代码仓库或公开分享。

## 常用命令行

```text
yuncast tools
yuncast schema speak
yuncast call status
yuncast chat "核对一下资料库里的商品价格"
yuncast tts "欢迎来到直播间" --voice <音色id> --out D:/preview.mp3
yuncast events --follow --kinds comment.new,gift.received
```

## 工具速览（按域分组，`yuncast tools` 查看全量 Schema）

| 域 | 工具 |
| --- | --- |
| 实时播报 | `speak`（**真实出声**，支持 `lane`: `queue`/`next`/`interrupt`/`filler`、`speaker` 角色名、`textZh` 跨境中文对照、`delivery`/`rate`/`pitch` 单条演法）· `pool_status` / `pool_recent` / `pool_revise` / `pool_revoke` / `pool_reorder` · `broadcast_control`（`pause`/`resume`/`skip`/`clear`） |
| 底稿编排 | `draft_list` / `draft_get` / `draft_add` / `draft_write`（批量写入 1–4 段，外语场需同步传 `textZh` 中文对照）/ `draft_edit` / `draft_remove` / `draft_clear` |
| 场景结构 | `scene_list` / `scene_advance` / `scene_goto` / `scene_create` / `scene_update` / `scene_remove` / `scene_reorder` |
| 节目与场次 | `program_list` / `program_get` / `program_save`（支持中文及 `Thai`/`Vietnamese`/`Indonesian`/`Malay`/`English`/`Japanese`/`Korean`/`Spanish` 等 18 种语言）· `program_activate` / `program_scaffold` / `program_preflight` / `program_launch`（**真实开播**）/ `program_produce_audio` / `program_audio_progress` / `program_export` / `program_clear_content` |
| 声音与合成 | `voice_list` / `voice_get` / `voice_update` / `voice_delete` / `voice_clone_start`（支持本地音频或 MP4/MOV 视频提取人声复刻，需 `authorized=true`）/ `voice_transcribe` / `voice_analyze_style` · `tts_synthesize`（支持 `voiceId` 或 `接入id::模型id::音色` 复合串，`outPath` 导出文件）/ `tts_connections` |
| 资料与报价 | `knowledge_list` / `knowledge_search` / `knowledge_save` / `knowledge_remove` / `material_read` / `product_sync` / `price_check`（直播报价唯一核验口径） |
| 互动与连接器 | `trigger_list` / `trigger_get` / `trigger_set` · `connector_list` / `connector_call` / `connector_restart` · `events_recent`（实时流可订阅 SSE `/events`） |
| 场次与统计 | `session_history` / `session_export`（整场导出 MP3/WAV）/ `session_delete` · `stats_query` |
| 录屏、截图与系统 | `status`（全景状态与修复建议）· `ui_show` · `screen_record`（录制应用窗口画面 + 48kHz 内录混音直出 MP4，支持虚拟指针，不受窗口遮挡影响）· `screen_capture`（应用窗口全分辨率 PNG 截图）· `stream_start` · `emergency_stop` · `agent_chat` / `agent_status` · `curl` / `web_search` / `read` / `write` / `edit` |

## 操作约定

- **先探后动**：先调 `status`、`program_list`、`voice_list` 或 `tts_connections` 拿真实 ID，不要猜测参数。
- **跨境多语种规则**：外语场次正文 `text` 写地道目标外语，`textZh` 写精准中文对照；演法 `delivery`、场景目标与全局 `instruction` 一律用中文描述。
- **声线保护**：避免使用未闭合的 `[whispers]` 等清音耳语标签，压低声音交流请用中文实声演法（如「压低一点实声像跟对面熟人递内部消息」）。

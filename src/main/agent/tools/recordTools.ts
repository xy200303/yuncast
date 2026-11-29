import { Type } from 'typebox'
import { defineTool, type ToolCtx } from './types'

function askConfirm(ctx: ToolCtx, summary: string): string | null {
  if (ctx.caller === 'external') return null
  if (!ctx.onDirectorAsk) return '确认通道不可用：请在顶部栏点击「录屏」按钮手动开启'
  ctx.onDirectorAsk({
    text: summary,
    options: ['确认执行', '取消'],
    timeoutSec: 300,
    defaultAction: '不录制'
  })
  return (
    `录屏是对外可见性较高的操作，已向导演发确认卡（5 分钟内有效）：\n${summary}\n` +
    `导演答复「确认执行」后，带 confirmed=true 重新调用本工具才真正开始录制`
  )
}

export const recordTools = [
  defineTool({
    name: 'screen_record',
    label: '录屏',
    domain: 'record',
    risk: 'danger',
    expose: { agent: true, mcp: true },
    description:
      '录屏：录制 YunCast 应用窗口的画面 + 内录混音声音（含试听、四轨对谈与 BGM），MP4 落在 userData/recordings 目录。' +
      '只采本应用窗口：窗口被遮挡、切换其它软件都不会录进去。' +
      'action=start 开始（可传 name 文件名后缀、showCursor 是否显示虚拟指针）；action=stop 停止并返回成品路径；action=status 查状态。',
    parameters: Type.Object({
      action: Type.Union([Type.Literal('start'), Type.Literal('stop'), Type.Literal('status')], {
        description: 'start 开始 / stop 停止 / status 查状态'
      }),
      name: Type.Optional(Type.String({ description: '文件名后缀（action=start 时可用），如「眼镜专场试播」' })),
      showCursor: Type.Optional(
        Type.Boolean({
          description: '画面里是否显示跟手虚拟指针（默认 true；系统真鼠标永远不会被录进画面）'
        })
      ),
      confirmed: Type.Optional(
        Type.Boolean({ description: '导演已确认 = true；不传 = 先发确认卡（仅内置 Agent 侧，action=start 时）' })
      )
    }),
    handler: async (ctx, params) => {
      const recorder = ctx.recorder
      if (!recorder) return '录屏服务尚未初始化'
      if (params.action === 'status') {
        const state = recorder.state()
        return state.recording
          ? `录制中：已录 ${Math.round((Date.now() - (state.startedAt ?? Date.now())) / 1000)} 秒，文件 ${state.file}`
          : '当前没在录制'
      }
      if (params.action === 'start') {
        if (!params.confirmed) {
          const msg = askConfirm(
            ctx,
            '开始录屏：录制应用窗口画面 + 内录混音声音，MP4 落盘到 recordings 目录。'
          )
          if (msg) return msg
        }
        const result = await recorder.start(params.name, params.showCursor ?? true)
        return result.ok
          ? `已开始录制：${result.file}\n停止请调 screen_record action=stop`
          : `启动失败：${result.error}`
      }
      const result = await recorder.stop()
      return result.ok ? `已停止录制，成品文件：${result.file}` : `停止失败：${result.error}`
    }
  }),

  defineTool({
    name: 'screen_capture',
    label: '截图',
    domain: 'record',
    risk: 'write',
    expose: { agent: true, mcp: true },
    description:
      '截图：抓一张应用窗口当前画面的全分辨率 PNG 截图（不受遮挡影响），落在 userData/screenshots 目录并返回路径。',
    parameters: Type.Object({
      name: Type.Optional(Type.String({ description: '文件名后缀，如「开播前检查」' }))
    }),
    handler: async (ctx, params) => {
      const recorder = ctx.recorder
      if (!recorder) return '录屏服务尚未初始化'
      const result = await recorder.captureScreenshot(params.name)
      return result.ok ? `截图完成：${result.file}` : `截图失败：${result.error}`
    }
  })
]

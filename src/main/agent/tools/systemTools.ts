import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, extname, isAbsolute, join, resolve, sep } from 'node:path'
import { Type } from 'typebox'
import { defineTool, type ToolCtx } from './types'
import { httpRequestGuarded, webSearchGuarded } from '../../project/fetchUrl'
import { spawn, type ChildProcess } from 'node:child_process'

/**
 * 文件工具（对齐 Pi Agent 的 read / write / edit）：
 * - 路径一律锁在项目目录内（相对路径按项目根解析，绝对路径越界直接拒绝）
 * - 读取只给文本（带行号）；二进制告诉类型和大小，处理交给 bash
 * - 写入/替换都是原子写（同目录 .tmp + rename），不会留下写一半的文件
 * - 改已有文件优先用 edit（精确替换），整篇重写才用 write
 */

const MAX_READ_BYTES = 2 * 1024 * 1024
const MAX_READ_CHARS = 200_000
const MAX_WRITE_BYTES = 1024 * 1024
const MAX_EDIT_BYTES = 2 * 1024 * 1024

function projectRootOf(ctx: ToolCtx): string | { error: string } {
  const root = ctx.projectRoot?.()
  if (!root) return { error: '还没有打开项目：文件工具只在项目目录里操作' }
  // 统一成绝对路径 + 本平台分隔符，后面做 "root + sep" 的越界判断才可靠
  return resolve(root)
}

/** 把用户给的路径解析到项目内；越界/不存在的情况返回中文错误 */
function resolveInProject(ctx: ToolCtx, raw: string): string | { error: string } {
  const root = projectRootOf(ctx)
  if (typeof root !== 'string') return root
  const input = raw.trim()
  if (!input) return { error: 'path 不能为空' }
  const target = isAbsolute(input) ? resolve(input) : resolve(root, input)
  if (target !== root && !target.startsWith(root + sep)) {
    return { error: `路径越界：只能操作项目目录内的文件（项目根：${root}）` }
  }
  return target
}

function isBinary(buf: Buffer): boolean {
  const sample = buf.subarray(0, 8000)
  for (const byte of sample) if (byte === 0) return true
  return false
}

function guessBinaryLabel(file: string, bytes: number): string {
  const ext = extname(file).toLowerCase()
  const kind = /\.(png|jpe?g|webp|gif|bmp|svg)$/.test(ext)
    ? '图片'
    : /\.(mp3|wav|m4a|aac|flac|ogg)$/.test(ext)
      ? '音频'
      : /\.(mp4|mov|mkv|webm)$/.test(ext)
        ? '视频'
        : /\.pdf$/.test(ext)
          ? 'PDF'
          : '二进制文件'
  return `${kind} · ${(bytes / 1024).toFixed(1)}KB`
}

/** 原子写：同目录先写 .tmp 再改名；Windows 目标存在时 rename 失败就退回「删了再改名」 */
function atomicWrite(file: string, content: string): void {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = join(dirname(file), `.${Date.now()}-${Math.random().toString(36).slice(2, 8)}.tmp`)
  writeFileSync(tmp, content, 'utf8')
  try {
    renameSync(tmp, file)
  } catch {
    try {
      unlinkSync(file)
    } catch {
      // 目标本来就不存在
    }
    renameSync(tmp, file)
  }
}

export const fsTools = [
  defineTool({
    name: 'read',
    label: '读文件',
    domain: 'fs',
    risk: 'read',
    expose: { agent: true, mcp: true },
    description:
      '读取项目内的文本文件（带行号，方便引用和改）。' +
      'path 是相对项目根的路径，比如 assets/产品介绍.txt、notes.md。' +
      '大文件用 offset/limit 分页读（默认前 2000 行）；超过 2MB 或二进制（图片/PDF/音视频）只返回类型和大小——' +
      '二进制要用 bash 处理（pdftotext / ffmpeg / python 等）。',
    parameters: Type.Object({
      path: Type.String({ description: '项目内的文件路径（相对项目根，或项目内的绝对路径）' }),
      offset: Type.Optional(Type.Number({ description: '从第几行开始读（1 起），默认 1' })),
      limit: Type.Optional(Type.Number({ description: '最多读多少行，默认 2000' }))
    }),
    handler: (ctx, params) => {
      const target = resolveInProject(ctx, params.path)
      if (typeof target !== 'string') return target.error
      if (!existsSync(target)) return `文件不存在：${params.path}`
      const stat = statSync(target)
      if (stat.isDirectory()) return `${params.path} 是目录（要看内容用 bash：ls / dir）`
      if (stat.size > MAX_READ_BYTES) {
        return `文件太大（${(stat.size / 1024 / 1024).toFixed(1)}MB > 2MB）：用 bash 分段处理（head/tail/sed/python）`
      }
      const buf = readFileSync(target)
      if (isBinary(buf)) {
        return `${params.path} 不是文本文件（${guessBinaryLabel(target, stat.size)}）。read 只读文本；需要处理就用 bash（pdftotext/ffmpeg/python）`
      }
      const lines = buf.toString('utf8').split(/\r?\n/)
      const offset = Math.max(1, Math.floor(Number(params.offset) || 1))
      const limit = Math.max(1, Math.floor(Number(params.limit) || 2000))
      const slice = lines.slice(offset - 1, offset - 1 + limit)
      let text = slice.map((line, i) => `${offset + i}\t${line}`).join('\n')
      if (text.length > MAX_READ_CHARS) text = `${text.slice(0, MAX_READ_CHARS)}\n…（本页超过 20 万字符，已截断；用 offset/limit 分页）`
      const tail =
        offset - 1 + slice.length < lines.length
          ? `\n…（共 ${lines.length} 行，已读到第 ${offset - 1 + slice.length} 行；继续读用 offset=${offset + slice.length}）`
          : ''
      return `# ${params.path}（${lines.length} 行）\n${text}${tail}`
    }
  }),
  defineTool({
    name: 'write',
    label: '写文件',
    domain: 'fs',
    risk: 'write',
    expose: { agent: true, mcp: true },
    description:
      '新建或整篇覆盖一个文本文件（自动建目录，原子写，不会留半截文件）。' +
      'path 相对项目根；content 是完整内容，上限 1MB。' +
      '改已有文件的一小段请用 edit（精确替换），别用 write 整篇重写。',
    parameters: Type.Object({
      path: Type.String({ description: '项目内的文件路径（相对项目根）' }),
      content: Type.String({ description: '完整文件内容（覆盖写）' })
    }),
    handler: (ctx, params) => {
      const target = resolveInProject(ctx, params.path)
      if (typeof target !== 'string') return target.error
      if (Buffer.byteLength(params.content, 'utf8') > MAX_WRITE_BYTES) {
        return '内容超过 1MB：拆成多个文件，或用 bash 生成'
      }
      atomicWrite(target, params.content)
      const lines = params.content.split(/\r?\n/).length
      return `已写入 ${params.path}（${Buffer.byteLength(params.content, 'utf8')} 字节 · ${lines} 行）`
    }
  }),
  defineTool({
    name: 'edit',
    label: '改文件',
    domain: 'fs',
    risk: 'write',
    expose: { agent: true, mcp: true },
    description:
      '对已有文本文件做精确字符串替换（最常用的改文件方式，比 write 安全）。' +
      'old_string 必须和文件里逐字一致（含缩进与换行）；默认只允许匹配 1 处，匹配多处以 replace_all=true 全改。' +
      '匹配不到就报错——说明文件和你想的不一样，先 read 再看。写入是原子的。',
    parameters: Type.Object({
      path: Type.String({ description: '项目内的文件路径' }),
      old_string: Type.String({ description: '要被替换的原文（逐字一致，含缩进/换行）' }),
      new_string: Type.String({ description: '替换后的内容；空串 = 删除这段' }),
      replace_all: Type.Optional(Type.Boolean({ description: '匹配到多处时是否全部替换，默认 false' }))
    }),
    handler: (ctx, params) => {
      const target = resolveInProject(ctx, params.path)
      if (typeof target !== 'string') return target.error
      if (!existsSync(target)) return `文件不存在：${params.path}（新文件用 write）`
      const stat = statSync(target)
      if (stat.isDirectory()) return `${params.path} 是目录，不能 edit`
      if (stat.size > MAX_EDIT_BYTES) return '文件超过 2MB，edit 不适合：用 bash 里的 sed/python 处理'
      const before = readFileSync(target, 'utf8')
      if (!params.old_string) return 'old_string 不能为空（想追加内容用 write，或在末尾用 edit 替换一段已知文本）'
      const count = before.split(params.old_string).length - 1
      if (count === 0) {
        return `没有匹配到 old_string：先 read ${params.path} 看清原文（空格/缩进/换行都要一致），再改`
      }
      if (count > 1 && params.replace_all !== true) {
        return `old_string 匹配到 ${count} 处：给更多上下文让它唯一，或传 replace_all=true 全部替换`
      }
      const after = params.replace_all === true
        ? before.split(params.old_string).join(params.new_string)
        : before.replace(params.old_string, params.new_string)
      atomicWrite(target, after)
      return `已替换 ${params.replace_all === true ? count : 1} 处：${params.path}（${Buffer.byteLength(after, 'utf8')} 字节）`
    }
  })
]

/**
 * 网络域：HTTP 请求 + 联网搜索。
 * - curl：GET/POST/PUT/PATCH/DELETE/HEAD/OPTIONS，自定义 headers/cookies/body/代理（内置实现，不走系统 curl）；
 *   返回状态行 + content-type + 大小（HTML 剥正文、JSON 美化）；二进制（图片/PDF/音视频）落进项目的 assets/downloads
 * - web_search：DuckDuckGo 搜索，返回前 N 条标题/链接/摘要
 * 结果都标注「外部信息，需人工确认」：数字与功效以项目素材为准，别直接照搬进承诺。
 */
export const webTools = [
  defineTool({
    name: 'curl',
    label: 'curl',
    domain: 'web',
    risk: 'write',
    expose: { agent: true, mcp: true },
    description:
      'HTTP 请求（名字叫 curl，但它是内置实现，不用系统 curl、也不起进程）：抓网页、调 API。' +
      '默认 GET；支持 POST/PUT/PATCH/DELETE/HEAD/OPTIONS，headers/cookies/body 都可自定义（body 是 JSON 会自动带 Content-Type）。' +
      '返回第一行是「HTTP 状态 · content-type · 大小」，后面是正文：HTML 自动剥标签取正文，JSON 自动美化，raw=true 强制原文。' +
      '图片/PDF/音视频这类二进制会存进项目的 assets/downloads 并返回本机路径（可用 bash 继续处理）；saveBinary=false 则只报告类型和大小。' +
      'followRedirect=false 时不跟随 3xx，Location 会出现在状态行里。超时默认 15 秒（最多 60）；被墙的站点传 proxy（如 http://127.0.0.1:7897）。' +
      '不需要自定义方法/头/体、只是想看一个网页正文时，用它最直接。',
    parameters: Type.Object({
      url: Type.String({ description: 'http/https 链接' }),
      method: Type.Optional(
        Type.String({ description: 'GET/POST/PUT/PATCH/DELETE/HEAD/OPTIONS，默认 GET' })
      ),
      headers: Type.Optional(
        Type.Record(Type.String(), Type.String(), {
          description: '请求头键值对，比如 { "Authorization": "Bearer xxx" }'
        })
      ),
      cookies: Type.Optional(
        Type.Record(Type.String(), Type.String(), { description: 'Cookie 键值对，会拼成 Cookie 头' })
      ),
      body: Type.Optional(Type.String({ description: '请求体（POST/PUT/PATCH 用），比如 JSON 字符串' })),
      raw: Type.Optional(Type.Boolean({ description: 'true 返回原始响应不剥 HTML/不美化 JSON，默认自动判断' })),
      followRedirect: Type.Optional(
        Type.Boolean({ description: '是否自动跟随 3xx，默认 true；false 时返回 Location 便于看跳转链' })
      ),
      saveBinary: Type.Optional(
        Type.Boolean({ description: '二进制响应是否落盘到项目 assets/downloads，默认 true' })
      ),
      timeoutSec: Type.Optional(Type.Number({ description: '超时秒数，默认 15，最多 60' })),
      proxy: Type.Optional(
        Type.String({ description: 'HTTP 代理，比如 http://127.0.0.1:7897；站点被墙或直连失败时用' })
      )
    }),
    handler: async (ctx, params) => {
      const url = params.url.trim()
      if (!url) return 'url 不能为空'
      const root = ctx.projectRoot?.()
      const text = await httpRequestGuarded({
        url,
        method: params.method,
        headers: params.headers,
        cookies: params.cookies,
        body: params.body,
        raw: params.raw,
        followRedirect: params.followRedirect,
        downloadDir: params.saveBinary === false || !root ? undefined : join(root, 'assets', 'downloads'),
        timeoutSec: params.timeoutSec,
        proxy: params.proxy
      })
      return `【外部信息，需人工确认】\n${text}`
    }
  }),
  defineTool({
    name: 'web_search',
    label: '联网搜索',
    domain: 'web',
    risk: 'read',
    expose: { agent: true, mcp: true },
    description:
      '联网搜索：给关键词，返回前 N 条「标题 / 链接 / 摘要」（默认 5，最多 10）。优先 DuckDuckGo，国内不可达时自动切必应（cn.bing.com）。' +
      '想细看某条就用 curl 打开它的链接。结果标注「外部信息，需人工确认」，数字/功效以项目素材为准。',
    parameters: Type.Object({
      query: Type.String({ description: '搜索关键词' }),
      limit: Type.Optional(Type.Number({ description: '返回条数，默认 5，最大 10' })),
      timeoutSec: Type.Optional(Type.Number({ description: '超时秒数，默认 15，最多 60' })),
      proxy: Type.Optional(Type.String({ description: 'HTTP 代理，比如 http://127.0.0.1:7897' }))
    }),
    handler: async (_ctx, params) => {
      const hits = await webSearchGuarded(params.query, params.timeoutSec, params.proxy, params.limit)
      const body = hits
        .map((hit, index) => `${index + 1}. ${hit.title}\n${hit.url}\n${hit.snippet.slice(0, 200)}`)
        .join('\n\n')
      return `【外部信息，需人工确认】\n${body}`
    }
  })
]

/**
 * 命令执行工具：让导演能像在终端里一样处理项目目录里的东西（转码、批量改名、pdftotext、python 脚本…）。
 *
 * 边界（护栏，不是沙箱）：
 * - 工作目录锁定在项目根目录内（cwd 只能是项目目录或它的子目录）
 * - 非交互执行（stdin 关闭）、有超时、输出有上限，超时杀整个进程树
 * - 平台适配：Windows 走 PowerShell（UTF-8 输出），macOS/Linux 走 /bin/sh
 * - 明显破坏性的命令直接拒绝（删根、格式化、关机…），其余交给系统权限
 */

const DEFAULT_TIMEOUT_SEC = 60
const MAX_TIMEOUT_SEC = 600
const MAX_OUTPUT = 200_000

/** 明显不该由主播执行的命令：只做第一道护栏，不假装是沙箱 */
const DENY_PATTERNS: RegExp[] = [
  /\brm\s+(-[a-z]*[rf][a-z]*\s+)+(\/|~|\$HOME)\s*$/i,
  /\brm\s+-rf\s+\/(\s|$)/i,
  /\bmkfs(\.|\s)/i,
  /\bformat\s+[a-z]:/i,
  /\bdiskpart\b/i,
  /\bshutdown\b/i,
  /\breboot\b/i,
  /\breg\s+delete\s+hklm/i,
  /\bdel\s+\/[sq]\s+[a-z]:\\/i,
  /\bRemove-Item\b.*-Recurse.*\b(C:\\|~|\$HOME)\b/i
]

function resolveCwd(rawRoot: string, cwd?: string): string | { error: string } {
  const root = resolve(rawRoot)
  const target = cwd?.trim() ? resolve(root, cwd.trim()) : root
  if (target !== root && !target.startsWith(root + sep)) {
    return { error: `cwd 只能指向项目目录内部：${root}` }
  }
  if (!existsSync(target) || !statSync(target).isDirectory()) return { error: `目录不存在：${target}` }
  return target
}

function buildInvocation(command: string): { file: string; args: string[] } {
  if (process.platform === 'win32') {
    // PowerShell：把控制台输出编码钉成 UTF-8，中文/emoji 才不变成乱码
    return {
      file: 'powershell.exe',
      args: [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        `[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new(); $OutputEncoding=[Console]::OutputEncoding; ${command}`
      ]
    }
  }
  return { file: '/bin/sh', args: ['-lc', command] }
}

/** 正在跑的命例子进程：暂停/急停/中断生成时统一掐掉，别让工具在后台继续跑 */
const runningCommands = new Set<ChildProcess>()

export function killRunningCommands(): void {
  for (const child of runningCommands) killTree(child)
  runningCommands.clear()
}

/** 超时杀整棵进程树：npm/python 这类会再拉起子进程，只杀父进程会留下孤儿 */
function killTree(child: ChildProcess): void {
  if (!child.pid) return
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
      return
    } catch {
      // 落到下面的 kill
    }
  }
  try {
    child.kill('SIGKILL')
  } catch {
    // 已经退出
  }
}

/**
 * 控制台字节解码：优先 UTF-8，失败再按 GBK（中文 Windows 上 curl/dir 这类老工具仍按系统代码页输出）。
 * 直接用 utf8 解码会把「状态码」变成「״̬??」这种乱码。
 */
function decodeChunk(chunk: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(chunk)
  } catch {
    try {
      return new TextDecoder('gbk').decode(chunk)
    } catch {
      return chunk.toString('utf8')
    }
  }
}

function formatResult(input: {
  code: number | null
  signal: NodeJS.Signals | null
  timedOut: boolean
  durationMs: number
  stdout: string
  stderr: string
  truncated: boolean
}): string {
  const status = input.timedOut
    ? `超时被终止（上限 ${Math.round(input.durationMs / 1000)}s）`
    : input.signal
      ? `被信号 ${input.signal} 终止`
      : `退出码 ${input.code ?? '未知'}`
  const parts = [`[${status} · ${(input.durationMs / 1000).toFixed(1)}s]`]
  if (input.stdout.trim()) parts.push(`stdout:\n${input.stdout.trimEnd()}`)
  if (input.stderr.trim()) parts.push(`stderr:\n${input.stderr.trimEnd()}`)
  if (!input.stdout.trim() && !input.stderr.trim()) parts.push('（没有任何输出）')
  if (input.truncated) parts.push('（输出超过上限，已截断）')
  return parts.join('\n\n')
}

function run(ctx: ToolCtx, params: { command: string; cwd?: string; timeoutSec?: number }): Promise<string> {
  const root = ctx.projectRoot?.()
  if (!root) return Promise.resolve('还没有打开项目：命令只在项目目录里执行，先在界面打开一个项目')
  const command = params.command.trim()
  if (!command) return Promise.resolve('command 不能为空')
  if (DENY_PATTERNS.some((rule) => rule.test(command))) {
    return Promise.resolve('这条命令属于破坏性操作（删根/格式化/关机/改注册表），我不会执行。换个做法，或者让用户自己来')
  }
  const cwd = resolveCwd(root, params.cwd)
  if (typeof cwd !== 'string') return Promise.resolve(cwd.error)

  const timeoutSec = Math.min(Math.max(Number(params.timeoutSec) || DEFAULT_TIMEOUT_SEC, 1), MAX_TIMEOUT_SEC)
  const { file, args } = buildInvocation(command)
  const startedAt = Date.now()

  return new Promise<string>((done) => {
    let settled = false
    let stdout = ''
    let stderr = ''
    let truncated = false

    const child = spawn(file, args, {
      cwd,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONIOENCODING: 'utf-8', NO_COLOR: '1' }
    })

    const append = (target: 'out' | 'err', chunk: Buffer): void => {
      const text = decodeChunk(chunk)
      if (target === 'out') {
        if (stdout.length < MAX_OUTPUT) stdout += text
        else truncated = true
      } else if (stderr.length < MAX_OUTPUT) stderr += text
      else truncated = true
    }

    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      killTree(child)
    }, timeoutSec * 1000)

    child.stdout?.on('data', (chunk: Buffer) => append('out', chunk))
    child.stderr?.on('data', (chunk: Buffer) => append('err', chunk))

    const finish = (code: number | null, signal: NodeJS.Signals | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      done(
        formatResult({
          code,
          signal,
          timedOut,
          durationMs: Date.now() - startedAt,
          stdout: stdout.slice(0, MAX_OUTPUT),
          stderr: stderr.slice(0, MAX_OUTPUT),
          truncated
        })
      )
    }

    runningCommands.add(child)
    child.on('error', (error) => {
      if (settled) return
      settled = true
      runningCommands.delete(child)
      clearTimeout(timer)
      done(`命令没起来：${error.message}`)
    })
    child.on('close', (code, signal) => {
      runningCommands.delete(child)
      finish(code, signal)
    })
  })
}

export const shellTools = [
  defineTool({
    name: 'bash',
    label: 'bash',
    domain: 'shell',
    risk: 'danger',
    expose: { agent: true, mcp: false },
    description:
      '在当前项目目录里执行一条非交互命令，返回退出码和输出（stdout/stderr）。' +
      'Windows 用 PowerShell，macOS/Linux 用 /bin/sh；工作目录默认项目根目录，cwd 只能是项目内的相对路径。' +
      '适合处理素材：pdftotext、ffmpeg、python 脚本、批量改名、查看目录等。' +
      '不要跑会一直等输入的命令（如 ssh、交互式 python），默认 60 秒超时、最长 600 秒。',
    parameters: Type.Object({
      command: Type.String({ description: '要执行的命令（一整条，平台差异按当前系统来写）' }),
      cwd: Type.Optional(Type.String({ description: '工作目录（相对项目根目录）；不传 = 项目根目录' })),
      timeoutSec: Type.Optional(
        Type.Number({ description: '超时秒数，默认 60，最大 600', minimum: 1, maximum: MAX_TIMEOUT_SEC })
      )
    }),
    handler: (ctx, params) => run(ctx, params)
  })
]

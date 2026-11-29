import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const ffmpeg = require('ffmpeg-static')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function connectCdp(port = 9222) {
  const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
  const page =
    targets.find((t) => t.type === 'page' && (t.url.includes('localhost:5173') || t.url.includes('index.html'))) ||
    targets.find((t) => t.type === 'page')
  if (!page) throw new Error('未找到运行中的 YunCast 窗口（CDP 9222）')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  let seq = 0
  const pending = new Map()
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data)
    const job = pending.get(msg.id)
    if (!job) return
    pending.delete(msg.id)
    msg.error ? job.reject(new Error(JSON.stringify(msg.error))) : job.resolve(msg.result)
  })
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve)
    ws.addEventListener('error', reject)
  })
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq
      pending.set(id, { resolve, reject })
      ws.send(JSON.stringify({ id, method, params }))
    })
  const evaluate = async (expression) => {
    const res = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (res.exceptionDetails) {
      throw new Error(
        `Eval 异常: ${JSON.stringify(res.exceptionDetails.exception?.description || res.exceptionDetails.text)}`
      )
    }
    return res.result?.value
  }
  return { send, evaluate, close: () => ws.close() }
}

async function main() {
  let ui = await connectCdp()
  const shotDir = join(process.cwd(), 'website', 'guide', 'screenshots')
  const pubDir = join(process.cwd(), 'website', 'public')
  const docsMediaDir = join(process.cwd(), 'docs', 'media')
  mkdirSync(shotDir, { recursive: true })
  mkdirSync(pubDir, { recursive: true })
  mkdirSync(docsMediaDir, { recursive: true })

  // 停掉任何残留录制与声音
  await ui.evaluate(`(async () => {
    try { await window.api.record.stop() } catch {}
    try { await window.api.agent.stop() } catch {}
    try { await window.api.audio.stopAux() } catch {}
    try { await window.api.audio.setBgm({ action: 'stop' }) } catch {}
  })()`)

  // 准备一个完全干净的空白项目（不往里面预塞任何商品卡或台本，全部靠录屏中的真实点击录入！）
  await ui.evaluate(`(async () => {
    const list = await window.api.project.list()
    for (const oldName of ['跨境泰语眼镜专场', '云感纯钛防雾眼镜']) {
      const found = list.find(p => p.name === oldName)
      if (found) await window.api.project.remove(found.id, true)
    }
    const created = await window.api.project.create({ name: '跨境泰语眼镜专场' })
    if (!created.ok) throw new Error(created.error || '创建空白项目失败')
    await window.api.project.open(created.item.id)
  })()`)

  await ui.send('Page.reload')
  ui.close()
  await sleep(2600)
  ui = await connectCdp()
  await ui.send('Page.bringToFront')
  await sleep(250)

  // 防止后台遮挡时浮层关闭动画挂起拦截后续点击（精确匹配 -content / -overlay 浮层，不触碰 -trigger 按钮）
  await ui.evaluate(`(() => {
    const s = document.createElement('style')
    s.textContent = '[data-slot$="-content"][data-state="closed"], [data-slot$="-overlay"][data-state="closed"], [role="dialog"][data-state="closed"], [data-ending-style] { animation: none !important; transition: none !important; pointer-events: none !important; }'
    document.head.appendChild(s)
  })()`)

  const waitNoDialog = async () => {
    for (let i = 0; i < 20; i++) {
      const open = await ui.evaluate(`Boolean([...document.querySelectorAll('[role="dialog"]')].find(d => !d.hasAttribute('data-closed') && !d.hasAttribute('data-ending-style') && d.getAttribute('data-state') !== 'closed'))`)
      if (!open) break
      await sleep(150)
    }
    await sleep(250)
  }

  // ---------- 真实光标滑移 + 点击 + 输入辅助函数（支持窗口在后台遮挡状态下稳定执行） ----------
  const realClick = async (x, y, durationMs = 440) => {
    const rx = Math.round(x)
    const ry = Math.round(y)
    await ui.evaluate(`(async () => {
      if (window.__vc) {
        await window.__vc.click(${rx}, ${ry}, ${durationMs})
      }
      const el = document.elementFromPoint(${rx}, ${ry})
      const inputEl = el?.closest?.('input, textarea, [contenteditable="true"]')
      inputEl?.focus?.()
    })()`)
    await sleep(240)
  }

  const typeHuman = async (text, delayMs = 18) => {
    for (const ch of text) {
      await ui.evaluate(`(() => {
        const el = document.activeElement
        if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) {
          const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype
          const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
          const next = (el.value || '') + ${JSON.stringify(ch)}
          setter?.call(el, next)
          el.dispatchEvent(new InputEvent('input', { bubbles: true, data: ${JSON.stringify(ch)}, inputType: 'insertText' }))
          el.scrollTop = el.scrollHeight
        }
      })()`)
      if (delayMs > 0) await sleep(delayMs)
    }
    await sleep(160)
  }

  const pressKey = async (key, code, vk) => {
    await ui.evaluate(`(() => {
      const target = document.activeElement || document.body
      target.dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(key)}, code: ${JSON.stringify(code)}, keyCode: ${vk}, which: ${vk}, bubbles: true, cancelable: true }))
      target.dispatchEvent(new KeyboardEvent('keyup', { key: ${JSON.stringify(key)}, code: ${JSON.stringify(code)}, keyCode: ${vk}, which: ${vk}, bubbles: true, cancelable: true }))
    })()`)
    await ui.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk })
    await sleep(25)
    await ui.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk })
    await sleep(220)
  }

  const clickNav = async (label, durationMs = 460) => {
    const pt = await ui.evaluate(`(() => {
      const btn = [...document.querySelectorAll('button')].find(b => b.getBoundingClientRect().x < 220 && (b.innerText || '').trim() === ${JSON.stringify(label)})
      if (!btn) return null
      const r = btn.getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    })()`)
    if (!pt) throw new Error(`找不到侧栏按钮: ${label}`)
    await realClick(pt.x, pt.y, durationMs)
  }

  const findAndClick = async (expr, desc, durationMs = 440) => {
    const pt = await ui.evaluate(`(() => {
      const vis = (sel) => [...document.querySelectorAll(sel)].filter(e => {
        const r = e.getBoundingClientRect()
        return r.width > 0 && r.height > 0
      })
      const el = (${expr})(vis)
      if (!el) return null
      el.scrollIntoView?.({ block: 'nearest' })
      const r = el.getBoundingClientRect()
      if (r.width <= 0 || r.height <= 0) return null
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    })()`)
    if (!pt) throw new Error(`找不到控件 [${desc}]`)
    await realClick(pt.x, pt.y, durationMs)
  }

  const selectRadixOption = async (containsText, durationMs = 360) => {
    const needle = containsText.toLowerCase()
    const pt = await ui.evaluate(`(() => {
      const opts = [...document.querySelectorAll('[role="option"], [role="menuitem"]')].filter(o => !o.closest('[data-state="closed"]'))
      const target = opts.find(o => (o.innerText || '').toLowerCase().includes(${JSON.stringify(needle)}))
      if (!target) return null
      target.scrollIntoView({ block: 'center' })
      const r = target.getBoundingClientRect()
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
    })()`)
    if (!pt) throw new Error(`下拉项未找到: ${containsText}`)
    await ui.evaluate(`window.__vc ? window.__vc.moveTo(${Math.round(pt.x)}, ${Math.round(pt.y)}, ${durationMs}) : Promise.resolve()`)
    await sleep(80)
    // 聚焦精确匹配的选项并回车选中（兼顾 DropdownMenuItem click），100% 杜绝滚动串行
    const clicked = await ui.evaluate(`(() => {
      const opts = [...document.querySelectorAll('[role="option"], [role="menuitem"]')].filter(o => !o.closest('[data-state="closed"]'))
      const target = opts.find(o => (o.innerText || '').toLowerCase().includes(${JSON.stringify(needle)}))
      if (!target) return false
      target.focus()
      const role = target.getAttribute('role')
      target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }))
      if (role === 'menuitem') {
        target.click()
      }
      return true
    })()`)
    if (!clicked) throw new Error(`点击下拉项失败: ${containsText}`)
    await sleep(320)
  }

  const takeShot = async (name, destName) => {
    await ui.evaluate(`(() => { const c = document.querySelector('.vc-cursor'); if (c) c.style.opacity = '0'; })()`)
    await sleep(80)
    const res = await ui.evaluate(`window.api.record.screenshot(${JSON.stringify(name)})`)
    await ui.evaluate(`(() => { const c = document.querySelector('.vc-cursor'); if (c) c.style.opacity = '1'; })()`)
    if (!res.ok) throw new Error(`截图失败 ${name}: ${res.error}`)
    copyFileSync(res.file, join(shotDir, destName))
    console.log(`Saved screenshot -> website/guide/screenshots/${destName}`)
  }

  // ============================================================================
  // 视频 1：产品功能全览导览（纯 CDP 真实点击录入商品、选泰语与音色、AI 写双语稿、一键配音）
  // ============================================================================
  console.log('=== Starting Video 1: Pure UI Feature Walkthrough ===')
  const rec1 = await ui.evaluate(`window.api.record.start('yuncast-v3-feature-tour', true)`)
  if (!rec1.ok) throw new Error(`启动视频 1 录屏失败: ${rec1.error}`)
  await sleep(600)

  // 如果当前在欢迎页，直接用虚拟光标点击进入刚建好的空白项目「跨境泰语眼镜专场」并等待侧栏就绪
  const onWelcome = await ui.evaluate(`!Boolean([...document.querySelectorAll('button')].find(b => b.getBoundingClientRect().x < 220 && (b.innerText || '').trim() === '资料库'))`)
  if (onWelcome) {
    await findAndClick(
      `() => [...document.querySelectorAll('[role="button"], button, span')].find(el => el.children.length <= 3 && (el.innerText || '').trim() === '跨境泰语眼镜专场')`,
      '欢迎页进入跨境泰语眼镜专场',
      450
    )
    for (let w = 0; w < 25; w++) {
      const ready = await ui.evaluate(`Boolean([...document.querySelectorAll('button')].find(b => b.getBoundingClientRect().x < 220 && (b.innerText || '').trim() === '资料库'))`)
      if (ready) break
      await sleep(250)
    }
    await sleep(400)
  }

  // 1) 切到「资料库」→ 点击「添加第一张事实卡」→ 现场敲入中文眼镜卖点
  await clickNav('资料库', 450)
  await sleep(500)
  await findAndClick(
    `() => [...document.querySelectorAll('button')].find(b => (b.innerText || '').includes('添加第一张事实卡') || (b.innerText || '').includes('新增事实卡'))`,
    '新增事实卡按钮',
    450
  )
  await sleep(350)

  await findAndClick(
    `() => document.querySelector('[role="dialog"] input[placeholder*="如："]') || document.querySelector('[role="dialog"] input')`,
    '事实卡名称输入框',
    320
  )
  await typeHuman('6.8g 日本 β 纯钛防雾近视眼镜', 20)

  await findAndClick(
    `() => document.querySelector('[role="dialog"] input[placeholder*="纯数字"]')`,
    '价格输入框',
    300
  )
  await typeHuman('599', 35)

  await findAndClick(
    `() => document.querySelector('[role="dialog"] textarea[placeholder*="写清真实参数"]')`,
    '核心卖点输入框',
    320
  )
  await typeHuman('整架仅 6.8g 久戴鼻梁零红印；双面纳米亲水防雾层，戴口罩进曼谷冷气轻轨不起白雾；特惠价 599 泰铢包邮送磁吸镜盒', 14)

  await findAndClick(
    `() => document.querySelector('[role="dialog"] textarea[placeholder*="问底价"]')`,
    '常见问答输入框',
    300
  )
  await typeHuman('400–700 度近视加 199 泰铢升级 1.67 超薄防蓝光镜片；签收 30 天度数不适免费重配一次', 14)

  await findAndClick(
    `(vis) => vis('[role="dialog"] button').find(b => (b.innerText || '').includes('添加卡片'))`,
    '保存事实卡 1',
    380
  )
  await waitNoDialog()

  // 再快速补一张「1.67 超薄防蓝光镜片升级包」卡片，让资料库商品与度数政策更丰满
  await findAndClick(
    `(vis) => vis('button').find(b => (b.innerText || '').includes('新增事实卡'))`,
    '新增事实卡按钮 2',
    400
  )
  await sleep(300)
  await findAndClick(
    `(vis) => vis('[role="dialog"] input[placeholder*="如："]')[0] || vis('[role="dialog"] input')[0]`,
    '事实卡名称输入框 2',
    280
  )
  await typeHuman('1.67 超薄防蓝光镜片升级与售后保障', 18)
  await findAndClick(`(vis) => vis('[role="dialog"] input[placeholder*="纯数字"]')[0]`, '价格输入框 2', 260)
  await typeHuman('199', 30)
  await findAndClick(`(vis) => vis('[role="dialog"] textarea[placeholder*="写清真实参数"]')[0]`, '卖点输入框 2', 280)
  await typeHuman('400–700 度近视边缘薄三分之一不显圈；高透防屏幕蓝光不发黄；签收 30 天度数不适免费重配一次', 12)
  await findAndClick(
    `(vis) => vis('[role="dialog"] button').find(b => (b.innerText || '').includes('添加卡片'))`,
    '保存事实卡 2',
    350
  )
  await waitNoDialog()

  // 2) 切到「声音库」→ 搜索原生泰语女主播音色 → 切到「主播声音」展示音色复刻入口
  await clickNav('声音库', 460)
  await sleep(1200) // 等待 MiniMax 远端音色列表自动拉取完成
  await findAndClick(
    `() => [...document.querySelectorAll('input')].find(i => i.getBoundingClientRect().width > 0 && (i.placeholder || '').includes('搜索音色'))`,
    '声音库搜索框',
    380
  )
  await typeHuman('Energetic Woman', 28)
  await sleep(1100)

  await findAndClick(
    `() => [...document.querySelectorAll('header button')].find(b => b.getBoundingClientRect().width > 0 && (b.innerText || '').includes('主播声音'))`,
    '切换主播声音页签',
    380
  )
  await sleep(450)
  const hasCloneBtn = await ui.evaluate(`Boolean([...document.querySelectorAll('button')].find(b => b.getBoundingClientRect().width > 0 && ((b.innerText || '').includes('克隆') || (b.innerText || '').includes('复刻'))))`)
  if (hasCloneBtn) {
    await findAndClick(
      `() => [...document.querySelectorAll('button')].find(b => b.getBoundingClientRect().width > 0 && ((b.innerText || '').includes('克隆') || (b.innerText || '').includes('复刻')))`,
      '克隆音色按钮',
      420
    )
    await sleep(1200)
    await pressKey('Escape', 'Escape', 27)
    await sleep(350)
  }
  await findAndClick(
    `() => [...document.querySelectorAll('header button')].find(b => b.getBoundingClientRect().width > 0 && (b.innerText || '').includes('系统音色'))`,
    '切回系统音色页签',
    350
  )
  await sleep(400)

  // 3) 切到「工作台」→ 配置主讲泰国女主播音色 → 选「痛点种草带货」+「泰语」→ AI 实时写双语稿
  await clickNav('工作台', 460)
  await sleep(500)

  await findAndClick(
    `(vis) => vis('button[title="管理本场主播与多角色声音"]')[0]`,
    '顶栏主讲角色胶囊',
    420
  )
  await sleep(250)
  await selectRadixOption('主讲', 320)
  await sleep(350)

  // 在弹窗里三段选择：MiniMax → Speech 2.8 HD → Energetic Woman（泰语活力女声）
  await findAndClick(`(vis) => vis('[role="dialog"] [title="服务商接入"]')[0]`, '服务商下拉', 340)
  await selectRadixOption('MiniMax', 340)
  await sleep(250)

  await findAndClick(`(vis) => vis('[role="dialog"] [title="模型"]')[0]`, '模型下拉', 340)
  await selectRadixOption('2.8', 340)
  await sleep(300)

  await findAndClick(`(vis) => vis('[role="dialog"] [title="音色"]')[0]`, '音色下拉', 340)
  await selectRadixOption('Energetic Woman', 380)
  await sleep(350)

  await findAndClick(
    `(vis) => vis('[role="dialog"] button').find(b => (b.innerText || '').trim() === '完成')`,
    '完成角色配置',
    360
  )
  await sleep(450)

  // 点选风格包「痛点种草带货」+ 语言「ภาษาไทย（泰语）」
  await findAndClick(
    `(vis) => vis('main button').find(b => (b.innerText || '').trim() === '痛点种草带货')`,
    '痛点种草带货风格包',
    380
  )
  await findAndClick(
    `(vis) => vis('main [role="combobox"]').find(b => (b.innerText || '').includes('中文') || (b.innerText || '').includes('自动'))`,
    '播报语言下拉',
    380
  )
  await selectRadixOption('泰语', 380)
  await sleep(300)

  await findAndClick(
    `(vis) => vis('main textarea')[0]`,
    '写稿主题输入框',
    380
  )
  await typeHuman(
    '面向泰国通勤族带货 6.8g 纯钛防雾眼镜：写 4 段简短有冲劲的泰语直播口播稿（每段 2 句，附中文对照），痛点抓戴口罩进空调轻轨起白雾和压鼻梁，报清 599 泰铢特价与 199 泰铢升超薄片！',
    14
  )

  await findAndClick(
    `(vis) => vis('main button').find(b => (b.innerText || '').includes('AI 生成口播稿'))`,
    'AI 生成口播稿按钮',
    420
  )

  // 等待 AI 编剧实时把泰中双语段落写进画布
  console.log('Waiting for AI writer to stream bilingual Thai + Chinese script...')
  for (let i = 0; i < 75; i++) {
    const st = await ui.evaluate(`(async () => {
      const s = await window.api.agent.status()
      const p = (await window.api.program.list())[0]
      const units = p ? await window.api.draftUnit.list(p.id) : []
      return { busy: s.busy, count: units.length }
    })()`)
    console.log(`Writer tick ${i}:`, st)
    if (!st.busy && st.count >= 2 && i >= 3) break
    await sleep(1200)
  }
  await sleep(900)

  // 演示跨境核心卖点：顶栏「双语对照 / 播报原文 / 仅中文」三态自由切换！
  const hasBilingualToggle = await ui.evaluate(`Boolean([...document.querySelectorAll('header button')].find(b => b.getBoundingClientRect().width > 0 && (b.innerText || '').trim() === '播报原文'))`)
  if (hasBilingualToggle) {
    await findAndClick(`(vis) => vis('header button').find(b => (b.innerText || '').trim() === '播报原文')`, '切换播报原文', 400)
    await sleep(950)
    await findAndClick(`(vis) => vis('header button').find(b => (b.innerText || '').trim() === '仅中文')`, '切换仅中文', 360)
    await sleep(950)
    await findAndClick(`(vis) => vis('header button').find(b => (b.innerText || '').trim() === '双语对照')`, '切回双语对照', 360)
    await sleep(800)
  }

  // 点击底部「一键全部配音」并等待全部泰语段落合成完毕
  await findAndClick(
    `(vis) => vis('footer button').find(b => (b.innerText || '').includes('配音'))`,
    '一键全部配音按钮',
    450
  )
  for (let i = 0; i < 45; i++) {
    const prog = await ui.evaluate(`(async () => {
      const p = (await window.api.program.list())[0]
      return await window.api.program.audioProgress(p.id)
    })()`)
    console.log('Thai TTS progress:', prog)
    if (prog.total > 0 && prog.ready >= prog.total) break
    await sleep(1300)
  }
  await sleep(1200)

  const rec1Stop = await ui.evaluate(`window.api.record.stop()`)
  if (!rec1Stop.ok) throw new Error(`停止视频 1 失败: ${rec1Stop.error}`)
  console.log('Video 1 recorded:', rec1Stop.file)

  // ============================================================================
  // 中场：抓取干净真实的 V3 静态截图（studio / materials / voices）
  // ============================================================================
  await sleep(500)
  await takeShot('studio', 'studio.png')

  await clickNav('资料库', 220)
  await sleep(500)
  await takeShot('materials', 'materials.png')

  await clickNav('声音库', 220)
  await sleep(500)
  // 清空搜索词展示完整多服务商音色网格
  await ui.evaluate(`(() => {
    const inp = [...document.querySelectorAll('input')].find(i => i.getBoundingClientRect().width > 0 && (i.placeholder || '').includes('搜索音色'))
    if (inp) {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
      setter?.call(inp, '')
      inp.dispatchEvent(new InputEvent('input', { bubbles: true }))
    }
  })()`)
  await sleep(500)
  await takeShot('voices', 'voices.png')

  await clickNav('工作台', 220)
  await sleep(700)

  // ============================================================================
  // 视频 2：泰语跨境直播卖眼镜效果实录（有声：双语对照滚屏 + 暖场垫音自动闪避 + 中文实时译泰语插播）
  // ============================================================================
  console.log('=== Starting Video 2: Thai Cross-Border Glasses Live Showcase ===')
  const rec2 = await ui.evaluate(`window.api.record.start('yuncast-v3-thai-glasses-live', true)`)
  if (!rec2.ok) throw new Error(`启动视频 2 录屏失败: ${rec2.error}`)
  await sleep(900)

  // 镜头 1：工作台点击第 1 段试听，先听 6 秒地道曼谷女主播泰语 + 看下方中文对照
  const hasPlayBtn = await ui.evaluate(`Boolean([...document.querySelectorAll('button')].find(b => b.getBoundingClientRect().width > 0 && (b.title || '').startsWith('试听本段')))`)
  if (hasPlayBtn) {
    await findAndClick(
      `(vis) => vis('button').find(b => (b.title || '').startsWith('试听本段'))`,
      '工作台试听第 1 段',
      480
    )
    await sleep(6200)
    await ui.evaluate(`window.api.audio.stopAux()`)
    await sleep(300)
  }

  // 点击右下角「进入直播台」
  await findAndClick(
    `(vis) => vis('footer button').find(b => (b.innerText || '').includes('进入直播台'))`,
    '进入直播台按钮',
    480
  )
  await sleep(800)

  // 镜头 2：直播台顶栏打开「氛围声床」→ 开启「轻快带货暖场垫音」→ 点底部绿色大播放键正式开播！
  await findAndClick(
    `(vis) => vis('button').find(b => (b.innerText || '').includes('氛围声床') || (b.title || '').includes('实景声床'))`,
    '氛围声床菜单',
    460
  )
  await sleep(320)
  await selectRadixOption('轻快带货暖场垫音', 400)
  await sleep(500)

  await findAndClick(
    `(vis) => vis('button[title="开始开播"]')[0]`,
    '开始开播绿色主按钮',
    520
  )
  await sleep(6500)

  // 镜头 3：不懂泰语照样控场——在底部插播框直接敲中文，AI 自动译为地道泰语排入下一句播出！
  await findAndClick(
    `(vis) => vis('input').find(i => (i.placeholder || '').includes('输入中文') || (i.placeholder || '').includes('插播'))`,
    '跨境中文插播输入框',
    480
  )
  await typeHuman('观众问500度能配吗？回他加199泰铢立即升级1.67超薄防蓝光镜片！', 24)
  await sleep(300)
  await pressKey('Enter', 'Enter', 13)

  // 等待导演完成泰语翻译并让主播把插播句也自然播出来（约 15 秒真声展示）
  await sleep(15000)

  const rec2Stop = await ui.evaluate(`window.api.record.stop()`)
  if (!rec2Stop.ok) throw new Error(`停止视频 2 失败: ${rec2Stop.error}`)
  console.log('Video 2 recorded:', rec2Stop.file)

  // 录屏已停（顶栏无录制红标），趁仍在热播中截一张干净的直播台双语滚屏高清图！
  await sleep(300)
  await takeShot('live', 'live.png')

  // 收播归档场次，截取真实的「场次记录」与「数据与用量」截图
  await ui.evaluate(`(async () => {
    await window.api.agent.stop()
    await window.api.audio.setBgm({ action: 'stop' })
  })()`)
  await sleep(1200)

  await clickNav('场次记录', 240)
  await sleep(600)
  // 点开刚归档的场次详情，展示泰中双语逐条播出留档与导出按钮
  const hasSessionRow = await ui.evaluate(`Boolean([...document.querySelectorAll('button, [role="button"], span')].find(el => el.getBoundingClientRect().width > 0 && (el.innerText || '').trim() === '手动收播'))`)
  if (hasSessionRow) {
    await findAndClick(`(vis) => vis('button, [role="button"], span').find(el => (el.innerText || '').trim() === '手动收播')`, '展开场次详情', 260)
    await sleep(600)
  }
  await takeShot('sessions', 'sessions.png')

  await clickNav('数据与用量', 240)
  await sleep(600)
  const hasUsageTab = await ui.evaluate(`Boolean([...document.querySelectorAll('button')].find(b => b.getBoundingClientRect().width > 0 && (b.innerText || '').includes('模型与配音用量')))`)
  if (hasUsageTab) {
    await findAndClick(`(vis) => vis('button').find(b => (b.innerText || '').includes('模型与配音用量'))`, '切换模型与配音用量', 260)
    await sleep(600)
  }
  await takeShot('stats', 'stats.png')

  await clickNav('工作台', 240)

  // ============================================================================
  // FFmpeg 网页高清转码：
  // 1) demo-feature.mp4：全流程功能导览（倍速精炼等待帧，1080p 流畅直出）
  // 2) demo-thai-live.mp4：泰语卖眼镜实播效果（1.0x 原速保留完整真声 + 暖场垫音 + AAC 160k）
  // ============================================================================
  const outTourWeb = join(pubDir, 'demo-feature.mp4')
  const outTourDocs = join(docsMediaDir, 'demo-feature.mp4')
  const outTourPoster = join(pubDir, 'demo-feature.jpg')

  const outLiveWeb = join(pubDir, 'demo-thai-live.mp4')
  const outLiveDocs = join(docsMediaDir, 'demo-thai-live.mp4')
  const outLegacyDocs = join(docsMediaDir, 'demo-0.4.mp4')
  const outLivePoster = join(pubDir, 'demo-poster.jpg')
  const outLivePoster2 = join(pubDir, 'demo-thai-poster.jpg')
  const outDocsPoster = join(docsMediaDir, 'demo-thai-poster.jpg')
  const outLegacyPoster = join(docsMediaDir, 'demo-0.4-poster.jpg')

  console.log('Transcoding Video 1 (Feature Tour, 1.35x brisk UI pace)...')
  const enc1 = spawnSync(
    ffmpeg,
    [
      '-y', '-v', 'error',
      '-i', rec1Stop.file,
      '-vf', 'setpts=0.74*PTS,scale=1920:-2:flags=lanczos,fps=30',
      '-an',
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '23', '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      outTourWeb
    ],
    { encoding: 'utf8' }
  )
  if (enc1.status !== 0) throw new Error(`Video 1 转码失败: ${enc1.stderr}`)
  copyFileSync(outTourWeb, outTourDocs)

  spawnSync(ffmpeg, ['-y', '-v', 'error', '-ss', '18', '-i', outTourWeb, '-frames:v', '1', '-q:v', '2', outTourPoster])

  console.log('Transcoding Video 2 (Thai Glasses Live Showcase with real 160k AAC audio)...')
  const enc2 = spawnSync(
    ffmpeg,
    [
      '-y', '-v', 'error',
      '-i', rec2Stop.file,
      '-vf', 'scale=1920:-2:flags=lanczos',
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '22', '-pix_fmt', 'yuv420p',
      '-c:a', 'aac', '-b:a', '160k',
      '-movflags', '+faststart',
      outLiveWeb
    ],
    { encoding: 'utf8' }
  )
  if (enc2.status !== 0) throw new Error(`Video 2 转码失败: ${enc2.stderr}`)
  copyFileSync(outLiveWeb, outLiveDocs)
  copyFileSync(outLiveWeb, outLegacyDocs)

  spawnSync(ffmpeg, ['-y', '-v', 'error', '-ss', '12', '-i', outLiveWeb, '-frames:v', '1', '-q:v', '2', outLivePoster])
  if (existsSync(outLivePoster)) {
    copyFileSync(outLivePoster, outLivePoster2)
    copyFileSync(outLivePoster, outDocsPoster)
    copyFileSync(outLivePoster, outLegacyPoster)
  }

  console.log('ALL DONE: 2 videos + posters + 6 screenshots generated via 100% real UI interactions!')
  ui.close()
}

main().catch(async (err) => {
  console.error(err)
  try {
    const clean = await connectCdp()
    await clean.evaluate(`(async () => {
      try { await window.api.record.stop() } catch {}
      try { await window.api.agent.stop() } catch {}
      try { await window.api.audio.setBgm({ action: 'stop' }) } catch {}
    })()`)
    clean.close()
  } catch {}
  process.exit(1)
})

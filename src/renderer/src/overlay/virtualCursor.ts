/**
 * 画出来的虚拟鼠标：录屏时不再采集系统真鼠标（getDisplayMedia 固定 cursor:'never'），
 * 改由这个覆盖层在窗口里画一个指针 + 点击波纹，视频里的光标和用户的真实鼠标完全脱钩。
 */

interface VcApi {
  moveTo: (x: number, y: number, durationMs?: number) => Promise<void>
  click: (x: number, y: number, durationMs?: number) => Promise<boolean>
}

declare global {
  interface Window {
    __vc?: VcApi
  }
}

const CURSOR_SVG = encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24">' +
    '<path d="M4 2 L4 19 L8.6 15.2 L11.2 21 L13.6 19.8 L11 13.6 L17.5 13.6 Z" ' +
    'fill="#ffffff" stroke="#111111" stroke-width="1.4" stroke-linejoin="round"/></svg>'
)

const STYLE_CSS = `
  .vc-cursor {
    position: fixed; left: 0; top: 0; z-index: 99999; pointer-events: none;
    width: 22px; height: 22px;
    background-image: url("data:image/svg+xml,${CURSOR_SVG}");
    background-size: contain; background-repeat: no-repeat;
    filter: drop-shadow(0 1px 2px rgba(0,0,0,.35));
    will-change: transform;
  }
  .vc-ripple {
    position: fixed; z-index: 99998; pointer-events: none;
    width: 28px; height: 28px; margin: -14px 0 0 -14px;
    border-radius: 9999px; border: 2px solid rgba(59,130,246,.85);
    animation: vc-ripple .45s ease-out forwards;
  }
  @keyframes vc-ripple {
    from { transform: scale(.35); opacity: 1; }
    to { transform: scale(1.6); opacity: 0; }
  }
`

let cursorEl: HTMLDivElement | null = null
let styleEl: HTMLStyleElement | null = null
let visible = false
let curX = window.innerWidth / 2
let curY = window.innerHeight / 2
let followUntil = 0

function place(x: number, y: number): void {
  curX = x
  curY = y
  if (cursorEl) cursorEl.style.transform = `translate(${x}px, ${y}px)`
}

function ripple(x: number, y: number): void {
  if (!visible) return
  const el = document.createElement('div')
  el.className = 'vc-ripple'
  el.style.left = `${x}px`
  el.style.top = `${y}px`
  document.body.appendChild(el)
  el.addEventListener('animationend', () => el.remove())
}

function dispatchClick(x: number, y: number): boolean {
  const target = document.elementFromPoint(x, y)
  if (!target) return false
  const common = { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, button: 0, ctrlKey: false }
  const popupTrigger = target.closest('[aria-haspopup="menu"], [aria-haspopup="listbox"], [role="combobox"]')
  if (popupTrigger) {
    popupTrigger.dispatchEvent(
      new PointerEvent('pointerdown', { ...common, buttons: 1, pointerId: 1, pointerType: 'mouse', isPrimary: true })
    )
    return true
  }
  target.dispatchEvent(
    new PointerEvent('pointerdown', { ...common, buttons: 1, pointerId: 1, pointerType: 'mouse', isPrimary: true })
  )
  target.dispatchEvent(new MouseEvent('mousedown', { ...common, buttons: 1 }))
  target.dispatchEvent(
    new PointerEvent('pointerup', { ...common, buttons: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true })
  )
  target.dispatchEvent(new MouseEvent('mouseup', { ...common, buttons: 0 }))
  target.dispatchEvent(new MouseEvent('click', { ...common, buttons: 0 }))
  return true
}

function animateTo(x: number, y: number, durationMs: number): Promise<void> {
  return new Promise((resolve) => {
    const fromX = curX
    const fromY = curY
    const start = performance.now()
    // 使用 16ms 定时器而非 requestAnimationFrame：窗口被其它软件遮挡时 rAF 会被系统合成器挂起导致录屏自动化卡死
    const step = () => {
      const now = performance.now()
      if (now < followUntil) {
        resolve()
        return
      }
      const t = durationMs <= 0 ? 1 : Math.min(1, (now - start) / durationMs)
      const eased = 1 - (1 - t) ** 3
      place(fromX + (x - fromX) * eased, fromY + (y - fromY) * eased)
      if (t < 1) setTimeout(step, 16)
      else resolve()
    }
    step()
  })
}

function ensureDom(): void {
  if (cursorEl) return
  styleEl = document.createElement('style')
  styleEl.textContent = STYLE_CSS
  document.head.appendChild(styleEl)
  cursorEl = document.createElement('div')
  cursorEl.className = 'vc-cursor'
  cursorEl.style.display = 'none'
  document.body.appendChild(cursorEl)
  place(curX, curY)
}

export function showVirtualCursor(): void {
  ensureDom()
  visible = true
  if (cursorEl) cursorEl.style.display = ''
}

export function hideVirtualCursor(): void {
  visible = false
  if (cursorEl) cursorEl.style.display = 'none'
}

let inited = false
export function initVirtualCursor(): void {
  if (inited) return
  inited = true

  window.addEventListener(
    'mousemove',
    (e) => {
      followUntil = performance.now() + 800
      if (visible) place(e.clientX, e.clientY)
    },
    { passive: true }
  )
  window.addEventListener(
    'mousedown',
    (e) => {
      if (visible) ripple(e.clientX, e.clientY)
    },
    { passive: true }
  )

  window.__vc = {
    moveTo: (x, y, durationMs = 600) => {
      followUntil = 0
      return animateTo(x, y, durationMs)
    },
    click: async (x, y, durationMs = 600) => {
      followUntil = 0
      await animateTo(x, y, durationMs)
      ripple(x, y)
      await new Promise((r) => setTimeout(r, 120))
      return dispatchClick(x, y)
    }
  }
}

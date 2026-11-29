import { BrowserWindow } from 'electron'
import type { PoolResult } from '../../shared/types'
import { friendlyError } from '../services/errorTranslate'

/** 广播事件到全部未销毁窗口 */
export function broadcastToWindows(channel: string, ...args: unknown[]): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, ...args)
  }
}

/** IPC 写操作统一保护：不把异常抛给渲染进程，统一返回 { ok, item?, error? } */
export function guard<T>(fn: () => T): { ok: true; item: T } | { ok: false; error: string }
export function guard(fn: () => void): PoolResult
export function guard(fn: () => unknown): { ok: true; item?: unknown } | { ok: false; error: string } {
  try {
    const result = fn()
    return result !== undefined ? { ok: true, item: result } : { ok: true }
  } catch (error) {
    return { ok: false, error: friendlyError(error) }
  }
}

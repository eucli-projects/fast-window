import { invoke } from '@tauri-apps/api/core'

function safeText(raw: unknown): string {
  return String(raw ?? '').trim()
}

export async function hostToast(message: unknown): Promise<void> {
  const msg = safeText(message)
  if (!msg) return

  try {
    await invoke('host_toast', { message: msg })
    return
  } catch {
    // 非 Tauri 环境（浏览器直连预览等）回落为 DOM 事件通知
  }

  try {
    window.dispatchEvent(new CustomEvent('fast-window:toast', { detail: { message: msg } }))
  } catch {
    // CustomEvent 在非浏览器环境不可用时忽略
  }
}

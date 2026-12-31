// 浏览器直连档的 `@tauri-apps/api/window` 适配层。
//
// 直连档只有普通页面，没有系统窗口：label 固定为主窗口，
// 窗口动作以「已经生效」的空操作回应并记录只读观测计数，
// 让无头浏览器验证可以直接核对窗口拖拽与最大化调用边界。

export type BrowserDirectWindowMetrics = {
  startDraggingCount: number
  toggleMaximizeCount: number
}

declare global {
  interface Window {
    __FW_BROWSER_DIRECT_WINDOW_METRICS__?: BrowserDirectWindowMetrics
  }
}

export type BrowserDirectWindow = {
  label: string
  hide: () => Promise<void>
  show: () => Promise<void>
  setFocus: () => Promise<void>
  startDragging: () => Promise<void>
  toggleMaximize: () => Promise<void>
  isVisible: () => Promise<boolean>
}

function recordWindowMetric(key: keyof BrowserDirectWindowMetrics): void {
  if (typeof window === 'undefined') return
  const metrics = window.__FW_BROWSER_DIRECT_WINDOW_METRICS__ ?? {
    startDraggingCount: 0,
    toggleMaximizeCount: 0,
  }
  metrics[key] += 1
  window.__FW_BROWSER_DIRECT_WINDOW_METRICS__ = metrics
}

const CURRENT_WINDOW: BrowserDirectWindow = {
  label: 'main',
  hide: () => Promise.resolve(),
  show: () => Promise.resolve(),
  setFocus: () => Promise.resolve(),
  startDragging: () => {
    recordWindowMetric('startDraggingCount')
    return Promise.resolve()
  },
  toggleMaximize: () => {
    recordWindowMetric('toggleMaximizeCount')
    return Promise.resolve()
  },
  isVisible: () => Promise.resolve(true),
}

export function getCurrentWindow(): BrowserDirectWindow {
  return CURRENT_WINDOW
}

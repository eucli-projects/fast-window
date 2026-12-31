// 浏览器直连档的 `@tauri-apps/api/core` 适配层。
//
// 只在 `FAST_WINDOW_BROWSER_DIRECT=1` 的 Vite 开发服务里被别名加载；
// 正常 Tauri 开发与生产构建完全不会引用本文件。

import { mockInvoke, readPreviewWallpaperBaseUrl } from './mockHost'

export type InvokeArgs = Record<string, unknown> | undefined

export function invoke<T>(command: string, args?: InvokeArgs): Promise<T> {
  return mockInvoke(command, args) as Promise<T>
}

/** 与 Tauri 的约定一致：协议 + 主机名 + 编码后的路径；直连壁纸预览时回落到受控本地回环地址。 */
export function convertFileSrc(path: string, protocol = 'asset'): string {
  if (protocol === 'wallpaper') {
    const previewBase = readPreviewWallpaperBaseUrl()
    if (previewBase) return `${previewBase}/${encodeURIComponent(path)}`
  }
  return `http://${protocol}.localhost/${encodeURIComponent(path)}`
}

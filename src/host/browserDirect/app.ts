// 浏览器直连档的 `@tauri-apps/api/app` 适配层。
// 默认版本号显式标注直连身份；当 URL 携带 `?previewHostUpdate=X.Y.Z` 时，
// 返回可与远端预览版本比对的标准 semver，方便实时联调宿主更新界面。

import { readCurrentBrowserDirectPreviewHostUpdate } from './previewHostUpdate'

const BROWSER_DIRECT_VERSION = '0.0.0-browser-direct'

export function getVersion(): Promise<string> {
  const preview = readCurrentBrowserDirectPreviewHostUpdate()
  if (preview) return Promise.resolve(preview.currentVersion)
  return Promise.resolve(BROWSER_DIRECT_VERSION)
}

export function getName(): Promise<string> {
  return Promise.resolve('Fast Window (browser-direct)')
}

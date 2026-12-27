export const DEFAULT_WAKE_SHORTCUT = 'control+alt+Space'
export const MAX_VIDEO_RATE = 16
export const PROJECT_GITHUB_URL = 'https://github.com/eucli-projects/fast-window'
export const APP_STORAGE_ID = '__app'
export const DISABLED_PLUGINS_KEY = 'disabledPlugins'

export type AutoStartStatus = {
  supported: boolean
  enabled: boolean
  scope: string
}

export type MainWindowFocusMode = 'autoHide' | 'normal' | 'alwaysOnTop'

export type WebviewVideoSpeedPreset = {
  label: string
  rate: number
  shortcut?: string | null
}

export type WebviewSettings = {
  video: {
    defaultRate: number
    maxRate: number
    presets: WebviewVideoSpeedPreset[]
  }
}

export type PluginManageItem = {
  id: string
  name: string
  version: string
  description: string
  icon?: string
}

export const DEFAULT_WEBVIEW_SETTINGS: WebviewSettings = {
  video: {
    defaultRate: 1,
    maxRate: MAX_VIDEO_RATE,
    presets: [
      { label: '1x', rate: 1, shortcut: null },
      { label: '1.5x', rate: 1.5, shortcut: null },
      { label: '2x', rate: 2, shortcut: null },
    ],
  },
}

export function normalizeStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const list: string[] = []
  for (const item of value) {
    if (typeof item === 'string' && item.trim()) list.push(item)
  }
  return list
}

export function clampRate(raw: number): number {
  if (!Number.isFinite(raw)) return 1
  return Math.min(MAX_VIDEO_RATE, Math.max(0.25, raw))
}

export async function pickImageFile(): Promise<File | null> {
  return new Promise(resolve => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = 'image/png,image/jpeg,image/webp'
    input.onchange = () => {
      const file = input.files?.[0] ?? null
      resolve(file)
      input.remove()
    }
    input.oncancel = () => {
      resolve(null)
      input.remove()
    }
    input.style.position = 'fixed'
    input.style.left = '-9999px'
    document.body.appendChild(input)
    input.click()
  })
}

export async function makeWallpaperDataUrl(file: File, maxPx: number): Promise<string> {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('读取图片失败'))
    reader.onload = () => resolve(String(reader.result || ''))
    reader.readAsDataURL(file)
  })

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image()
    el.onload = () => resolve(el)
    el.onerror = () => reject(new Error('加载图片失败'))
    el.src = dataUrl
  })

  const w = img.naturalWidth || img.width
  const h = img.naturalHeight || img.height
  if (!w || !h) throw new Error('图片尺寸无效')

  const scale = Math.min(1, maxPx / Math.max(w, h))
  const outW = Math.max(1, Math.round(w * scale))
  const outH = Math.max(1, Math.round(h * scale))

  const canvas = document.createElement('canvas')
  canvas.width = outW
  canvas.height = outH
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Canvas 不可用')
  ctx.drawImage(img, 0, 0, outW, outH)

  const webp = canvas.toDataURL('image/webp', 0.86)
  return webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/jpeg', 0.88)
}

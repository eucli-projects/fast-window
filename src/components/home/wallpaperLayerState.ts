import type { WallpaperView } from '../../wallpaper'

export interface WallpaperFrame {
  url: string
  view: WallpaperView
}

export interface ResolvedWallpaperLayer {
  url: string
  view: WallpaperView
  role: 'presented' | 'staging'
  visible: boolean
}

export function buildWallpaperImageUrl(
  baseUrl: string,
  activeId: string | null | undefined,
  rev: number,
): string {
  const params = new URLSearchParams()
  const cleanId = typeof activeId === 'string' ? activeId.trim() : ''
  if (cleanId) params.set('id', cleanId)
  params.set('rev', String(Number.isFinite(rev) ? rev : 0))
  return `${baseUrl}?${params.toString()}`
}

export function sameWallpaperView(a: WallpaperView, b: WallpaperView): boolean {
  return a.x === b.x && a.y === b.y && a.scale === b.scale
}

export function syncPresentedView(
  presented: WallpaperFrame | null,
  targetUrl: string,
  targetView: WallpaperView,
): WallpaperFrame | null {
  if (!targetUrl) return null
  if (!presented) return null
  if (presented.url !== targetUrl) return presented
  if (sameWallpaperView(presented.view, targetView)) return presented
  return { url: targetUrl, view: targetView }
}

export function resolveWallpaperLayers(
  presented: WallpaperFrame | null,
  targetUrl: string,
  targetView: WallpaperView,
): ResolvedWallpaperLayer[] {
  if (!targetUrl) return []
  if (!presented || presented.url === targetUrl) {
    return [{ url: targetUrl, view: targetView, role: 'presented', visible: true }]
  }
  return [
    { url: presented.url, view: presented.view, role: 'presented', visible: true },
    { url: targetUrl, view: targetView, role: 'staging', visible: false },
  ]
}

export function commitLoadedWallpaperFrame(args: {
  current: WallpaperFrame | null
  loadedUrl: string
  latestTargetUrl: string
  latestTargetView: WallpaperView
}): WallpaperFrame | null {
  if (!args.latestTargetUrl) return null
  if (args.loadedUrl !== args.latestTargetUrl) return args.current
  return {
    url: args.loadedUrl,
    view: args.latestTargetView,
  }
}

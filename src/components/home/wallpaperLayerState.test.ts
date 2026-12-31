import { describe, expect, it } from 'vitest'
import {
  buildWallpaperImageUrl,
  commitLoadedWallpaperFrame,
  resolveWallpaperLayers,
  sameWallpaperView,
  syncPresentedView,
  type WallpaperFrame,
} from './wallpaperLayerState'

const VIEW_A = { x: 42.9, y: 96.7, scale: 1.65 }
const VIEW_A_EDITED = { x: 25, y: 60, scale: 2.1 }
const VIEW_B = { x: 49.3, y: 4.1, scale: 1.0 }
const VIEW_C = { x: 80, y: 20, scale: 1.3 }

describe('wallpaperLayerState 原子双缓冲壁纸切换状态机', () => {
  it('buildWallpaperImageUrl 同时绑定壁纸 id 与 rev，防止同时间戳或快切时 URL 撞车', () => {
    const urlA = buildWallpaperImageUrl('wallpaper://localhost/wallpaper', 'wp-a', 100)
    const urlB = buildWallpaperImageUrl('wallpaper://localhost/wallpaper', 'wp-b', 100)
    const urlARev2 = buildWallpaperImageUrl('wallpaper://localhost/wallpaper', 'wp-a', 200)

    expect(urlA).not.toBe(urlB)
    expect(urlA).not.toBe(urlARev2)
    expect(urlA).toContain('id=wp-a')
    expect(urlA).toContain('rev=100')
    expect(buildWallpaperImageUrl('wallpaper://localhost/wallpaper', null, 42)).toBe(
      'wallpaper://localhost/wallpaper?rev=42',
    )
  })

  it('关闭壁纸时返回空图层；首次加载直接挂载目标壁纸与目标视角', () => {
    expect(resolveWallpaperLayers(null, '', VIEW_A)).toEqual([])
    expect(resolveWallpaperLayers({ url: 'u-a', view: VIEW_A }, '', VIEW_A)).toEqual([])

    expect(resolveWallpaperLayers(null, 'u-a', VIEW_A)).toEqual([
      { url: 'u-a', view: VIEW_A, role: 'presented', visible: true },
    ])
  })

  it('同张壁纸调整视角时立即生效，且 syncPresentedView 同步更新已展示帧视角', () => {
    const presented: WallpaperFrame = { url: 'u-a', view: VIEW_A }
    expect(sameWallpaperView(VIEW_A, VIEW_A_EDITED)).toBe(false)

    const layers = resolveWallpaperLayers(presented, 'u-a', VIEW_A_EDITED)
    expect(layers).toEqual([
      { url: 'u-a', view: VIEW_A_EDITED, role: 'presented', visible: true },
    ])

    const synced = syncPresentedView(presented, 'u-a', VIEW_A_EDITED)
    expect(synced).toEqual({ url: 'u-a', view: VIEW_A_EDITED })
  })

  it('回归核心：从壁纸 A 切往壁纸 B 解码期间，可见层必须锁死 A 的视角，B 在隐形层以自身视角预解码', () => {
    const presented: WallpaperFrame = { url: 'u-a', view: VIEW_A }
    const layers = resolveWallpaperLayers(presented, 'u-b', VIEW_B)

    expect(layers).toEqual([
      { url: 'u-a', view: VIEW_A, role: 'presented', visible: true },
      { url: 'u-b', view: VIEW_B, role: 'staging', visible: false },
    ])
    // 绝不允许可见层提前套用 B 的视角！
    expect(layers[0].view).toEqual(VIEW_A)
    expect(layers[1].view).toEqual(VIEW_B)
  })

  it('解码完成后原子切换为新帧；连续快切 A -> B -> C 时丢弃过期 B 解码回调，仅提交最新目标 C', () => {
    const presentedA: WallpaperFrame = { url: 'u-a', view: VIEW_A }

    // 已经连续切到 C，此时旧的 B 才解码完毕：必须忽略 B，继续保持 A！
    const afterStaleB = commitLoadedWallpaperFrame({
      current: presentedA,
      loadedUrl: 'u-b',
      latestTargetUrl: 'u-c',
      latestTargetView: VIEW_C,
    })
    expect(afterStaleB).toBe(presentedA)

    // 最新目标 C 解码完毕：原子翻转为 (C, VIEW_C)
    const afterC = commitLoadedWallpaperFrame({
      current: afterStaleB,
      loadedUrl: 'u-c',
      latestTargetUrl: 'u-c',
      latestTargetView: VIEW_C,
    })
    expect(afterC).toEqual({ url: 'u-c', view: VIEW_C })
    expect(resolveWallpaperLayers(afterC, 'u-c', VIEW_C)).toEqual([
      { url: 'u-c', view: VIEW_C, role: 'presented', visible: true },
    ])
  })
})

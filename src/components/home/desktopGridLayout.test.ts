import { describe, expect, it } from 'vitest'
import type { HomeListItem } from '../../constants'
import {
  cellToPixelOffset,
  computeDesktopColumnCount,
  moveDesktopItem,
  normalizeDesktopPositions,
  pixelToGridCell,
  resolveDesktopLayout,
  seedPositionsFromLegacyOrder,
} from './desktopGridLayout'

function makeItem(id: string): HomeListItem {
  return {
    id,
    kind: 'app',
    appId: id.replace(/^app:/, ''),
    name: id,
    description: '',
    icon: 'A',
    running: false,
  }
}

describe('V5 桌面自由网格坐标模型', () => {
  it('按容器宽度合理推导列数，最窄不低于 1 列', () => {
    expect(computeDesktopColumnCount(0)).toBe(1)
    expect(computeDesktopColumnCount(80)).toBe(1)
    expect(computeDesktopColumnCount(960)).toBeGreaterThanOrEqual(8)
  })

  it('normalizeDesktopPositions 过滤非法值、危险原型键与同格冲突坐标', () => {
    const raw = {
      ' app:a ': { col: 3, row: 1 },
      'app:dup': { col: 3, row: 1 },
      'app:neg': { col: -1, row: 0 },
      'app:float': { col: 1.5, row: 2 },
      'app:bad': 'not-a-coord',
      '__proto__': { col: 0, row: 0 },
      constructor: { col: 1, row: 0 },
    }
    expect(normalizeDesktopPositions(raw)).toEqual({
      'app:a': { col: 3, row: 1 },
    })
    expect(normalizeDesktopPositions(null)).toEqual({})
    expect(normalizeDesktopPositions([])).toEqual({})
  })

  it('允许自由拖拽到任意空格，留下原始空位且不让相邻未固化图标跳动', () => {
    const items = [makeItem('app:a'), makeItem('app:b'), makeItem('app:c')]
    const next = moveDesktopItem(items, {}, 8, 'app:a', { col: 5, row: 2 })

    expect(next['app:a']).toEqual({ col: 5, row: 2 })
    expect(next['app:b']).toEqual({ col: 1, row: 0 })
    expect(next['app:c']).toEqual({ col: 2, row: 0 })

    const resolved = resolveDesktopLayout(items, next, 8)
    expect(resolved.byId['app:a']).toMatchObject({ col: 5, row: 2, reflowed: false })
    expect(resolved.byId['app:b']).toMatchObject({ col: 1, row: 0, reflowed: false })
    expect(resolved.byId['app:c']).toMatchObject({ col: 2, row: 0, reflowed: false })
  })

  it('拖到已被占用的格子时仅与目标图标互换位置，不打乱其他图标', () => {
    const items = [makeItem('app:a'), makeItem('app:b'), makeItem('app:c')]
    const initial = {
      'app:a': { col: 0, row: 0 },
      'app:b': { col: 4, row: 1 },
      'app:c': { col: 6, row: 2 },
    }
    const next = moveDesktopItem(items, initial, 8, 'app:a', { col: 4, row: 1 })

    expect(next).toEqual({
      'app:a': { col: 4, row: 1 },
      'app:b': { col: 0, row: 0 },
      'app:c': { col: 6, row: 2 },
    })
  })

  it('窗口拉窄时超出列数的图标临时折行显示，但不篡改原坐标，拉宽后精确归位', () => {
    const items = [makeItem('app:left'), makeItem('app:far-right')]
    const saved = {
      'app:left': { col: 0, row: 0 },
      'app:far-right': { col: 7, row: 0 },
    }

    const narrow = resolveDesktopLayout(items, saved, 4)
    expect(narrow.byId['app:left']).toMatchObject({ col: 0, row: 0, reflowed: false })
    expect(narrow.byId['app:far-right'].col).toBeLessThan(4)
    expect(narrow.byId['app:far-right'].reflowed).toBe(true)

    // 在窄窗口里拖动其他图标到空格，不得破坏 app:far-right 保存的宽屏坐标 (7, 0)
    const afterMoveOther = moveDesktopItem(items, saved, 4, 'app:left', { col: 2, row: 1 })
    expect(afterMoveOther['app:far-right']).toEqual({ col: 7, row: 0 })

    // 窗口拉宽回 8 列后，app:far-right 精确回到 (7, 0)
    const wide = resolveDesktopLayout(items, afterMoveOther, 8)
    expect(wide.byId['app:far-right']).toMatchObject({ col: 7, row: 0, reflowed: false })
    expect(wide.byId['app:left']).toMatchObject({ col: 2, row: 1, reflowed: false })
  })

  it('支持由旧版线性排序列表 seedPositionsFromLegacyOrder 平滑过渡到网格坐标，且像素坐标互转准确', () => {
    expect(seedPositionsFromLegacyOrder(['app:c', 'app:a', 'app:b'], 2)).toEqual({
      'app:c': { col: 0, row: 0 },
      'app:a': { col: 1, row: 0 },
      'app:b': { col: 0, row: 1 },
    })

    const offset = cellToPixelOffset({ col: 3, row: 2 })
    expect(pixelToGridCell(offset.x + 10, offset.y + 10, 6)).toEqual({ col: 3, row: 2 })
    expect(pixelToGridCell(-50, -30, 6)).toEqual({ col: 0, row: 0 })
    expect(pixelToGridCell(9999, 10, 4)).toEqual({ col: 3, row: 0 })
  })
})

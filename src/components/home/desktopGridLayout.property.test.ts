import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { HomeListItem } from '../../constants'
import {
  moveDesktopItem,
  resolveDesktopLayout,
  type GridCoord,
  type HomeDesktopPositions,
  type ResolvedDesktopLayout,
} from './desktopGridLayout'

function makeItem(id: string): HomeListItem {
  return {
    id,
    kind: id.startsWith('app-shortcut:') ? 'appShortcut' : 'app',
    appId: id,
    name: id,
    description: '',
    icon: 'A',
    running: false,
  }
}

const LIVE_ID = fc
  .integer({ min: 1, max: 30 })
  .map(n => `app:live-${String(n).padStart(2, '0')}`)

const GHOST_ID = fc.oneof(
  fc.integer({ min: 1, max: 10 }).map(n => `app-shortcut:000-ghost:cmd-${n}`),
  fc.integer({ min: 1, max: 10 }).map(n => `plugin:retired-${n}`),
  fc.integer({ min: 1, max: 10 }).map(n => `app:zzz-deleted-${n}`),
)

const COORD = fc.record({
  col: fc.integer({ min: 0, max: 14 }),
  row: fc.integer({ min: 0, max: 8 }),
})

const SCENARIO = fc
  .record({
    liveIds: fc.uniqueArray(LIVE_ID, { minLength: 1, maxLength: 16 }),
    ghostEntries: fc.array(fc.tuple(GHOST_ID, COORD), { maxLength: 12 }),
    liveEntries: fc.array(fc.tuple(fc.nat({ max: 15 }), COORD), { maxLength: 16 }),
    columns: fc.integer({ min: 1, max: 12 }),
    dragIndex: fc.nat({ max: 15 }),
    target: fc.record({
      col: fc.integer({ min: -2, max: 15 }),
      row: fc.integer({ min: -2, max: 10 }),
    }),
  })
  .map(({ liveIds, ghostEntries, liveEntries, columns, dragIndex, target }) => {
    const items = liveIds.map(makeItem)
    const positions: HomeDesktopPositions = {}
    // 故意先把幽灵键写进对象最前面，最大化还原字母序靠前霸占空格的故障条件
    for (const [ghostId, coord] of ghostEntries) {
      positions[ghostId] = coord
    }
    for (const [idx, coord] of liveEntries) {
      const id = liveIds[idx % liveIds.length]
      positions[id] = coord
    }
    const draggedId = liveIds[dragIndex % liveIds.length]
    return { items, positions, columns, draggedId, target }
  })

function cellKey(coord: GridCoord): string {
  return `${coord.col},${coord.row}`
}

function assertUniqueCells(coords: readonly GridCoord[]): void {
  const seen = new Set<string>()
  for (const coord of coords) {
    const key = cellKey(coord)
    expect(seen.has(key)).toBe(false)
    seen.add(key)
  }
}

function assertNeighborStability(args: {
  beforeLayout: ResolvedDesktopLayout
  afterLayout: ResolvedDesktopLayout
  draggedId: string
  occupantId: string | undefined
  beforeDragged: GridCoord
}): void {
  const { beforeLayout, afterLayout, draggedId, occupantId, beforeDragged } = args
  if (occupantId) {
    expect(afterLayout.byId[occupantId]).toMatchObject({
      col: beforeDragged.col,
      row: beforeDragged.row,
    })
  }
  for (const before of beforeLayout.placements) {
    if (before.item.id === draggedId || before.item.id === occupantId || before.reflowed) continue
    expect(afterLayout.byId[before.item.id]).toMatchObject({
      col: before.col,
      row: before.row,
    })
  }
}

function assertWideCoordsPreserved(args: {
  beforeLayout: ResolvedDesktopLayout
  positions: HomeDesktopPositions
  next: HomeDesktopPositions
  columns: number
  draggedId: string
  occupantId: string | undefined
}): void {
  const { beforeLayout, positions, next, columns, draggedId, occupantId } = args
  const seenWideCells = new Set<string>()
  for (const before of beforeLayout.placements) {
    if (!before.reflowed) continue
    const id = before.item.id
    if (id === draggedId || id === occupantId) continue
    const savedWide = positions[id]
    if (!savedWide || savedWide.col < columns) continue
    const key = cellKey(savedWide)
    if (seenWideCells.has(key)) continue
    seenWideCells.add(key)
    expect(next[id]).toEqual(savedWide)
  }
}

describe('V5 桌面自由网格拖放不变量（属性测试）', () => {
  it('无论持久化数据残留多少幽灵键、碰撞坐标或窄屏折行，拖放始终满足落格主权、无碰撞、邻居稳定与宽屏保真不变量', () => {
    fc.assert(
      fc.property(SCENARIO, ({ items, positions, columns, draggedId, target }) => {
        const beforeLayout = resolveDesktopLayout(items, positions, columns)
        const clampedTarget: GridCoord = {
          col: Math.max(0, Math.min(columns - 1, Math.floor(target.col))),
          row: Math.max(0, Math.min(999, Math.floor(target.row))),
        }
        const beforeDragged = beforeLayout.byId[draggedId]!
        const occupant = beforeLayout.placements.find(
          p => p.item.id !== draggedId && p.col === clampedTarget.col && p.row === clampedTarget.row,
        )
        const moved = beforeDragged.col !== clampedTarget.col || beforeDragged.row !== clampedTarget.row

        const next = moveDesktopItem(items, positions, columns, draggedId, target)
        const afterLayout = resolveDesktopLayout(items, next, columns)

        // 1. 落格主权：被拖图标在结果与最终布局中必须精确落在目标格，绝不弹回
        expect(afterLayout.byId[draggedId]).toMatchObject({
          col: clampedTarget.col,
          row: clampedTarget.row,
          ...(moved ? { reflowed: false } : {}),
        })

        // 2. 零幽灵残留与严格双射无重叠
        const liveIdSet = new Set(items.map(item => item.id))
        if (moved) {
          expect(next[draggedId]).toEqual(clampedTarget)
          for (const key of Object.keys(next)) {
            expect(liveIdSet.has(key)).toBe(true)
          }
          assertUniqueCells(Object.values(next))
        }
        assertUniqueCells(afterLayout.placements)

        // 3. 邻居稳定与精准互换
        assertNeighborStability({
          beforeLayout,
          afterLayout,
          draggedId,
          occupantId: occupant?.item.id,
          beforeDragged,
        })

        // 4. 未卷入移动的宽屏折行原坐标保真
        if (moved) {
          assertWideCoordsPreserved({
            beforeLayout,
            positions,
            next,
            columns,
            draggedId,
            occupantId: occupant?.item.id,
          })
        }
      }),
      { numRuns: 200 },
    )
  })
})

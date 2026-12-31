import type { HomeListItem } from '../../constants'

export interface GridCoord {
  col: number
  row: number
}

export type HomeDesktopPositions = Record<string, GridCoord>

export interface ResolvedDesktopPlacement {
  item: HomeListItem
  col: number
  row: number
  reflowed: boolean
}

export interface ResolvedDesktopLayout {
  columns: number
  rows: number
  placements: ResolvedDesktopPlacement[]
  byId: Record<string, ResolvedDesktopPlacement>
}

export interface PointerDragGeometry {
  tx: number
  ty: number
  hover: GridCoord
}

export const DESKTOP_CELL_WIDTH = 104
export const DESKTOP_CELL_HEIGHT = 116
export const DESKTOP_CELL_GAP = 8
export const DEFAULT_DESKTOP_COLUMNS = 8

const MAX_GRID_COORD = 999
const FORBIDDEN_RECORD_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function cellKey(col: number, row: number): string {
  return `${col},${row}`
}

function isSafeRecordKey(rawKey: string): boolean {
  return rawKey.length > 0 && !FORBIDDEN_RECORD_KEYS.has(rawKey)
}

function parseGridCoord(raw: unknown): GridCoord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const candidate = raw as { col?: unknown; row?: unknown }
  const { col, row } = candidate
  if (typeof col !== 'number' || typeof row !== 'number') return null
  if (!Number.isInteger(col) || !Number.isInteger(row)) return null
  if (col < 0 || row < 0 || col > MAX_GRID_COORD || row > MAX_GRID_COORD) return null
  return { col, row }
}

export function computeDesktopColumnCount(containerWidth: number): number {
  if (!Number.isFinite(containerWidth) || containerWidth <= DESKTOP_CELL_WIDTH) return 1
  const stride = DESKTOP_CELL_WIDTH + DESKTOP_CELL_GAP
  return Math.max(1, Math.floor((containerWidth + DESKTOP_CELL_GAP) / stride))
}

export function normalizeDesktopPositions(raw: unknown): HomeDesktopPositions {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: HomeDesktopPositions = {}
  const usedCells = new Set<string>()
  for (const [rawKey, value] of Object.entries(raw as Record<string, unknown>)) {
    const key = rawKey.trim()
    if (!isSafeRecordKey(key) || Object.prototype.hasOwnProperty.call(out, key)) continue
    const coord = parseGridCoord(value)
    if (!coord) continue
    const cKey = cellKey(coord.col, coord.row)
    if (usedCells.has(cKey)) continue
    usedCells.add(cKey)
    out[key] = coord
  }
  return out
}

export function normalizeLegacyOrderIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const ids: string[] = []
  for (const entry of raw) {
    if (typeof entry !== 'string') continue
    const id = entry.trim()
    if (!isSafeRecordKey(id) || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  return ids
}

export function seedPositionsFromLegacyOrder(
  legacyOrderIds: readonly string[],
  columns: number,
): HomeDesktopPositions {
  const safeCols = Math.max(1, Math.floor(columns))
  const ids = normalizeLegacyOrderIds(legacyOrderIds)
  const out: HomeDesktopPositions = {}
  ids.forEach((id, index) => {
    out[id] = {
      col: index % safeCols,
      row: Math.floor(index / safeCols),
    }
  })
  return out
}

function findNextFreeCell(occupied: Set<string>, columns: number, cursor: { index: number }): GridCoord {
  while (true) {
    const col = cursor.index % columns
    const row = Math.floor(cursor.index / columns)
    cursor.index += 1
    const key = cellKey(col, row)
    if (!occupied.has(key)) {
      occupied.add(key)
      return { col, row }
    }
  }
}

export function resolveDesktopLayout(
  items: readonly HomeListItem[],
  canonicalPositions: HomeDesktopPositions,
  columns: number,
): ResolvedDesktopLayout {
  const safeCols = Math.max(1, Math.floor(columns))
  const occupied = new Set<string>()
  const byId: Record<string, ResolvedDesktopPlacement> = {}
  const pending: Array<{ item: HomeListItem; reflowed: boolean }> = []

  // 第一轮：优先落位所有拥有合法且在当前可视列范围内的持久化坐标。
  for (const item of items) {
    const saved = Object.prototype.hasOwnProperty.call(canonicalPositions, item.id)
      ? canonicalPositions[item.id]
      : undefined
    if (saved && saved.col < safeCols) {
      const key = cellKey(saved.col, saved.row)
      if (!occupied.has(key)) {
        occupied.add(key)
        byId[item.id] = { item, col: saved.col, row: saved.row, reflowed: false }
        continue
      }
    }
    pending.push({ item, reflowed: Boolean(saved && saved.col >= safeCols) })
  }

  // 第二轮：为新装条目与窄屏临时折行条目分配首个空闲可视格，绝不篡改原始宽屏坐标。
  const cursor = { index: 0 }
  for (const entry of pending) {
    const cell = findNextFreeCell(occupied, safeCols, cursor)
    byId[entry.item.id] = {
      item: entry.item,
      col: cell.col,
      row: cell.row,
      reflowed: entry.reflowed,
    }
  }

  const placements: ResolvedDesktopPlacement[] = []
  let maxRow = 0
  for (const item of items) {
    const placement = byId[item.id]
    if (!placement) continue
    placements.push(placement)
    if (placement.row > maxRow) maxRow = placement.row
  }

  return {
    columns: safeCols,
    rows: Math.max(1, maxRow + 1),
    placements,
    byId,
  }
}

export function moveDesktopItem(
  items: readonly HomeListItem[],
  canonicalPositions: HomeDesktopPositions,
  columns: number,
  draggedId: string,
  target: GridCoord,
): HomeDesktopPositions {
  const safeCols = Math.max(1, Math.floor(columns))
  const clampedTarget: GridCoord = {
    col: Math.max(0, Math.min(safeCols - 1, Math.floor(target.col))),
    row: Math.max(0, Math.min(MAX_GRID_COORD, Math.floor(target.row))),
  }

  const resolved = resolveDesktopLayout(items, canonicalPositions, safeCols)
  const dragged = resolved.byId[draggedId]
  if (!dragged) return canonicalPositions
  if (dragged.col === clampedTarget.col && dragged.row === clampedTarget.row) {
    return canonicalPositions
  }

  const occupant = resolved.placements.find(
    p => p.item.id !== draggedId && p.col === clampedTarget.col && p.row === clampedTarget.row,
  )

  // 只围绕当前现役 items 重建无冲突双射：
  // 1. 彻底清除已删除应用/快捷入口的幽灵坐标，绝不再让死键霸占可见空格导致拖放弹回；
  // 2. 优先落定本次被拖项与互换项，再锁住其余可见项当前格，最后保真未卷入移动的宽屏折行原坐标。
  const next: HomeDesktopPositions = {}
  const usedCells = new Set<string>()
  const assign = (id: string, coord: GridCoord) => {
    if (!isSafeRecordKey(id) || Object.prototype.hasOwnProperty.call(next, id)) return
    const key = cellKey(coord.col, coord.row)
    if (usedCells.has(key)) return
    usedCells.add(key)
    next[id] = { col: coord.col, row: coord.row }
  }

  assign(draggedId, clampedTarget)
  if (occupant) {
    assign(occupant.item.id, { col: dragged.col, row: dragged.row })
  }

  for (const placement of resolved.placements) {
    if (placement.item.id === draggedId || placement.item.id === occupant?.item.id) continue
    if (placement.reflowed) continue
    assign(placement.item.id, { col: placement.col, row: placement.row })
  }

  for (const placement of resolved.placements) {
    if (placement.item.id === draggedId || placement.item.id === occupant?.item.id) continue
    if (!placement.reflowed) continue
    const savedWide = Object.prototype.hasOwnProperty.call(canonicalPositions, placement.item.id)
      ? parseGridCoord(canonicalPositions[placement.item.id])
      : null
    if (savedWide && savedWide.col >= safeCols) {
      assign(placement.item.id, savedWide)
    }
  }

  return next
}

export function cellToPixelOffset(coord: GridCoord): { x: number; y: number } {
  return {
    x: coord.col * (DESKTOP_CELL_WIDTH + DESKTOP_CELL_GAP),
    y: coord.row * (DESKTOP_CELL_HEIGHT + DESKTOP_CELL_GAP),
  }
}

export function pixelToGridCell(localX: number, localY: number, columns: number): GridCoord {
  const safeCols = Math.max(1, Math.floor(columns))
  const strideX = DESKTOP_CELL_WIDTH + DESKTOP_CELL_GAP
  const strideY = DESKTOP_CELL_HEIGHT + DESKTOP_CELL_GAP
  const col = Math.max(0, Math.min(safeCols - 1, Math.floor(localX / strideX)))
  const row = Math.max(0, Math.min(MAX_GRID_COORD, Math.floor(localY / strideY)))
  return { col, row }
}

export function resolvePointerDragGeometry(params: {
  clientX: number
  clientY: number
  gridLeft: number
  gridTop: number
  grabOffsetX: number
  grabOffsetY: number
  columns: number
}): PointerDragGeometry {
  const tx = params.clientX - params.gridLeft - params.grabOffsetX
  const ty = params.clientY - params.gridTop - params.grabOffsetY
  const hover = pixelToGridCell(
    tx + DESKTOP_CELL_WIDTH / 2,
    ty + DESKTOP_CELL_HEIGHT / 2,
    params.columns,
  )
  return { tx, ty, hover }
}

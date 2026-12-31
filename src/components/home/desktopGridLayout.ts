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

  // 仅把尚未固化坐标的当前条目落定在各自当前展示格，防止拖走一格时邻居自动左移跳动；
  // 已经拥有宽屏原始坐标（col >= safeCols）且未卷入本次移动的条目绝不被覆写。
  const next: HomeDesktopPositions = { ...canonicalPositions }
  for (const placement of resolved.placements) {
    if (!Object.prototype.hasOwnProperty.call(next, placement.item.id)) {
      next[placement.item.id] = { col: placement.col, row: placement.row }
    }
  }

  const occupant = resolved.placements.find(
    p => p.item.id !== draggedId && p.col === clampedTarget.col && p.row === clampedTarget.row,
  )

  next[draggedId] = clampedTarget
  if (occupant) {
    next[occupant.item.id] = { col: dragged.col, row: dragged.row }
  }

  return normalizeDesktopPositions(next)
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

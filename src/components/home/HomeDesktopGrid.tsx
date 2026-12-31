import { useCallback, useMemo, useRef, useState } from 'react'
import { Box } from '@mui/material'
import { alpha } from '@mui/material/styles'
import type { HomeListItem } from '../../constants'
import { HomeItemCardContent, getHomeIconTileSx } from './HomeItemCard'
import {
  DEFAULT_DESKTOP_COLUMNS,
  DESKTOP_CELL_GAP,
  DESKTOP_CELL_HEIGHT,
  DESKTOP_CELL_WIDTH,
  cellToPixelOffset,
  computeDesktopColumnCount,
  resolveDesktopLayout,
  resolvePointerDragGeometry,
  type GridCoord,
  type HomeDesktopPositions,
} from './desktopGridLayout'

const DRAG_ACTIVATION_THRESHOLD_PX = 6
const AUTO_SCROLL_EDGE_PX = 44
const AUTO_SCROLL_STEP_PX = 14
const EXTRA_DRAG_ROWS = 2

type ActivePointerSession = {
  item: HomeListItem
  pointerId: number
  origin: GridCoord
  startX: number
  startY: number
  grabOffsetX: number
  grabOffsetY: number
  tx: number
  ty: number
  dragging: boolean
  hover: GridCoord
}

export interface HomeDesktopGridProps {
  items: HomeListItem[]
  positions: HomeDesktopPositions
  searchActive: boolean
  onMoveItem: (itemId: string, target: GridCoord, columns: number) => void
  onActivate: (item: HomeListItem) => void
  onContextMenu: (e: React.MouseEvent, item: HomeListItem) => void
}

function findScrollContainer(node: HTMLElement | null): HTMLElement | null {
  let cursor = node?.parentElement ?? null
  while (cursor) {
    const style = window.getComputedStyle(cursor)
    if (/(auto|scroll|overlay)/.test(style.overflowY) || /(auto|scroll|overlay)/.test(style.overflow)) {
      return cursor
    }
    cursor = cursor.parentElement
  }
  return null
}

function autoScrollContainer(scrollEl: HTMLElement | null, clientY: number) {
  if (!scrollEl) return
  const rect = scrollEl.getBoundingClientRect()
  if (clientY < rect.top + AUTO_SCROLL_EDGE_PX) {
    scrollEl.scrollTop = Math.max(0, scrollEl.scrollTop - AUTO_SCROLL_STEP_PX)
  } else if (clientY > rect.bottom - AUTO_SCROLL_EDGE_PX) {
    scrollEl.scrollTop += AUTO_SCROLL_STEP_PX
  }
}

function SearchIconGrid({
  items,
  onActivate,
  onContextMenu,
}: {
  items: HomeListItem[]
  onActivate: (item: HomeListItem) => void
  onContextMenu: (e: React.MouseEvent, item: HomeListItem) => void
}) {
  const clickStartRef = useRef<{ itemId: string; pointerId: number; x: number; y: number } | null>(null)

  return (
    <Box
      component="ul"
      data-testid="home-search-grid"
      sx={{
        display: 'grid',
        gridTemplateColumns: `repeat(auto-fill, ${DESKTOP_CELL_WIDTH}px)`,
        justifyContent: 'center',
        gap: `${DESKTOP_CELL_GAP}px`,
        p: 0.5,
        m: 0,
      }}
    >
      {items.map(item => (
        <Box
          key={item.id}
          component="li"
          data-home-item-id={item.id}
          data-updating={item.updating ? 'true' : undefined}
          onContextMenu={e => onContextMenu(e, item)}
          onPointerDown={e => {
            if (e.button !== 0) return
            clickStartRef.current = { itemId: item.id, pointerId: e.pointerId, x: e.clientX, y: e.clientY }
          }}
          onPointerUp={e => {
            const start = clickStartRef.current
            clickStartRef.current = null
            if (!start || start.pointerId !== e.pointerId || start.itemId !== item.id || e.button !== 0) return
            if (Math.hypot(e.clientX - start.x, e.clientY - start.y) <= DRAG_ACTIVATION_THRESHOLD_PX) {
              onActivate(item)
            }
          }}
          onPointerCancel={() => {
            clickStartRef.current = null
          }}
          sx={[
            getHomeIconTileSx(),
            {
              width: DESKTOP_CELL_WIDTH,
              height: DESKTOP_CELL_HEIGHT,
              listStyle: 'none',
              cursor: 'pointer',
              '&:hover': { bgcolor: 'action.hover' },
              '&:active': { transform: 'scale(0.98)' },
            },
          ]}
        >
          <HomeItemCardContent item={item} />
        </Box>
      ))}
    </Box>
  )
}

function measurePointerDrag(
  gridEl: HTMLDivElement | null,
  session: ActivePointerSession,
  clientX: number,
  clientY: number,
  columns: number,
) {
  const gridRect = gridEl?.getBoundingClientRect()
  if (gridRect && gridRect.width > 0) {
    return resolvePointerDragGeometry({
      clientX,
      clientY,
      gridLeft: gridRect.left,
      gridTop: gridRect.top,
      grabOffsetX: session.grabOffsetX,
      grabOffsetY: session.grabOffsetY,
      columns,
    })
  }
  const originPx = cellToPixelOffset(session.origin)
  return resolvePointerDragGeometry({
    clientX: originPx.x + (clientX - session.startX),
    clientY: originPx.y + (clientY - session.startY),
    gridLeft: 0,
    gridTop: 0,
    grabOffsetX: 0,
    grabOffsetY: 0,
    columns,
  })
}

export default function HomeDesktopGrid(props: HomeDesktopGridProps) {
  const { items, positions, searchActive, onMoveItem, onActivate, onContextMenu } = props
  const [columns, setColumns] = useState(DEFAULT_DESKTOP_COLUMNS)
  const [viewportMinRows, setViewportMinRows] = useState(4)
  const [dragSession, setDragSession] = useState<ActivePointerSession | null>(null)

  const gridRef = useRef<HTMLDivElement | null>(null)
  const scrollElRef = useRef<HTMLElement | null>(null)
  const observerCleanupRef = useRef<(() => void) | null>(null)
  const sessionRef = useRef<ActivePointerSession | null>(null)

  const attachWrapper = useCallback((node: HTMLDivElement | null) => {
    if (observerCleanupRef.current) {
      observerCleanupRef.current()
      observerCleanupRef.current = null
    }
    if (!node || typeof window === 'undefined') return

    scrollElRef.current = findScrollContainer(node)
    const measure = () => {
      const width = node.getBoundingClientRect().width
      if (width > 0) {
        const nextCols = computeDesktopColumnCount(width)
        setColumns(prev => (prev === nextCols ? prev : nextCols))
      }
      const scrollHeight = scrollElRef.current?.clientHeight ?? 0
      if (scrollHeight > 0) {
        const fitRows = Math.max(
          3,
          Math.floor((scrollHeight - 16 + DESKTOP_CELL_GAP) / (DESKTOP_CELL_HEIGHT + DESKTOP_CELL_GAP)),
        )
        setViewportMinRows(prev => (prev === fitRows ? prev : fitRows))
      }
    }

    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    if (scrollElRef.current && scrollElRef.current !== node) {
      observer.observe(scrollElRef.current)
    }
    observerCleanupRef.current = () => observer.disconnect()
  }, [])

  const layout = useMemo(
    () => resolveDesktopLayout(items, positions, columns),
    [items, positions, columns],
  )

  if (searchActive) {
    return (
      <SearchIconGrid
        items={items}
        onActivate={onActivate}
        onContextMenu={onContextMenu}
      />
    )
  }

  const activeDrag = dragSession?.dragging ? dragSession : null
  const gridPixelWidth = columns * DESKTOP_CELL_WIDTH + Math.max(0, columns - 1) * DESKTOP_CELL_GAP
  const totalRows = Math.max(
    viewportMinRows,
    layout.rows,
    activeDrag ? Math.max(layout.rows, activeDrag.hover.row + 1) + EXTRA_DRAG_ROWS : layout.rows,
  )
  const gridPixelHeight = totalRows * DESKTOP_CELL_HEIGHT + Math.max(0, totalRows - 1) * DESKTOP_CELL_GAP

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>, item: HomeListItem, coord: GridCoord) => {
    if (e.button !== 0) return
    e.currentTarget.setPointerCapture?.(e.pointerId)
    const originPx = cellToPixelOffset(coord)
    const tileRect = e.currentTarget.getBoundingClientRect()
    const grabOffsetX = tileRect.width > 0 ? e.clientX - tileRect.left : DESKTOP_CELL_WIDTH / 2
    const grabOffsetY = tileRect.height > 0 ? e.clientY - tileRect.top : DESKTOP_CELL_HEIGHT / 2
    sessionRef.current = {
      item,
      pointerId: e.pointerId,
      origin: coord,
      startX: e.clientX,
      startY: e.clientY,
      grabOffsetX,
      grabOffsetY,
      tx: originPx.x,
      ty: originPx.y,
      dragging: false,
      hover: coord,
    }
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const current = sessionRef.current
    if (!current || current.pointerId !== e.pointerId) return
    const dragging =
      current.dragging || Math.hypot(e.clientX - current.startX, e.clientY - current.startY) > DRAG_ACTIVATION_THRESHOLD_PX
    if (!dragging) return

    autoScrollContainer(scrollElRef.current, e.clientY)
    const geometry = measurePointerDrag(gridRef.current, current, e.clientX, e.clientY, columns)
    const updated: ActivePointerSession = {
      ...current,
      tx: geometry.tx,
      ty: geometry.ty,
      dragging: true,
      hover: geometry.hover,
    }
    sessionRef.current = updated
    setDragSession(updated)
  }

  const finishSession = (e: React.PointerEvent<HTMLDivElement>, commit: boolean) => {
    const current = sessionRef.current
    if (!current || current.pointerId !== e.pointerId) return
    sessionRef.current = null
    setDragSession(null)
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    if (!commit) return
    if (!current.dragging) {
      if (e.button === 0) onActivate(current.item)
      return
    }
    const finalGeometry = measurePointerDrag(gridRef.current, current, e.clientX, e.clientY, columns)
    onMoveItem(current.item.id, finalGeometry.hover, columns)
  }

  const dropIndicatorOffset = activeDrag ? cellToPixelOffset(activeDrag.hover) : null
  const swapTargetId = activeDrag
    ? layout.placements.find(
        p =>
          p.item.id !== activeDrag.item.id
          && p.col === activeDrag.hover.col
          && p.row === activeDrag.hover.row,
      )?.item.id ?? null
    : null

  return (
    <Box ref={attachWrapper} sx={{ width: '100%', minHeight: '100%', py: 0.5 }}>
      <Box
        ref={gridRef}
        data-testid="home-desktop-grid"
        data-grid-columns={columns}
        sx={{
          position: 'relative',
          width: gridPixelWidth,
          height: gridPixelHeight,
          mx: 'auto',
          touchAction: 'none',
        }}
      >
        {activeDrag && dropIndicatorOffset && !swapTargetId ? (
          <Box
            aria-hidden
            data-testid="home-desktop-drop-slot"
            sx={theme => ({
              position: 'absolute',
              left: 0,
              top: 0,
              width: DESKTOP_CELL_WIDTH,
              height: DESKTOP_CELL_HEIGHT,
              borderRadius: '12px',
              bgcolor: alpha(theme.palette.primary.main, 0.11),
              boxShadow: `inset 0 0 0 2px ${alpha(theme.palette.primary.main, 0.24)}`,
              transform: `translate3d(${dropIndicatorOffset.x}px, ${dropIndicatorOffset.y}px, 0)`,
              transition: 'transform 120ms cubic-bezier(0.22, 1, 0.36, 1)',
              pointerEvents: 'none',
              zIndex: 0,
            })}
          />
        ) : null}

        {layout.placements.map(({ item, col, row }) => {
          const isDragged = activeDrag?.item.id === item.id
          const isSwapTarget = swapTargetId === item.id
          const baseOffset = cellToPixelOffset({ col, row })
          const tx = isDragged && activeDrag ? activeDrag.tx : baseOffset.x
          const ty = isDragged && activeDrag ? activeDrag.ty : baseOffset.y

          return (
            <Box
              key={item.id}
              data-home-item-id={item.id}
              data-grid-col={col}
              data-grid-row={row}
              data-updating={item.updating ? 'true' : undefined}
              data-dragging={isDragged ? 'true' : undefined}
              onContextMenu={e => {
                if (sessionRef.current?.dragging) {
                  e.preventDefault()
                  sessionRef.current = null
                  setDragSession(null)
                  return
                }
                onContextMenu(e, item)
              }}
              onPointerDown={e => handlePointerDown(e, item, { col, row })}
              onPointerMove={handlePointerMove}
              onPointerUp={e => finishSession(e, true)}
              onPointerCancel={e => finishSession(e, false)}
              onLostPointerCapture={e => finishSession(e, false)}
              sx={{
                position: 'absolute',
                left: 0,
                top: 0,
                width: DESKTOP_CELL_WIDTH,
                height: DESKTOP_CELL_HEIGHT,
                transform: `translate3d(${tx}px, ${ty}px, 0)`,
                transition: isDragged ? 'none' : 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)',
                zIndex: isDragged ? 20 : 1,
                cursor: isDragged ? 'grabbing' : 'pointer',
              }}
            >
              <Box
                sx={[
                  getHomeIconTileSx(),
                  theme => ({
                    bgcolor: isDragged
                      ? alpha(theme.palette.background.paper, 0.92)
                      : isSwapTarget
                        ? alpha(theme.palette.primary.main, 0.14)
                        : 'transparent',
                    transform: isDragged ? 'scale(1.06)' : isSwapTarget ? 'scale(0.96)' : 'none',
                    boxShadow: isDragged
                      ? `0 14px 32px ${alpha('#1B162E', 0.18)}, 0 3px 8px ${alpha('#1B162E', 0.08)}`
                      : 'none',
                    '&:hover': isDragged ? undefined : { bgcolor: 'action.hover' },
                  }),
                ]}
              >
                <HomeItemCardContent item={item} />
              </Box>
            </Box>
          )
        })}
      </Box>
    </Box>
  )
}

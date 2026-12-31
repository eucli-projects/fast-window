import { useCallback, useRef } from 'react'
import { Box } from '@mui/material'
import { alpha } from '@mui/material/styles'
import type Muuri from 'muuri'
import type { HomeBrowseLayout, HomeListItem } from '../../constants'
import { HomeItemCardContent, getHomeCardSx } from './HomeItemCard'
import { extractMuuriOrderedIds } from './homeItemOrder'

const MUURI_ITEM_CLASS = 'fw-muuri-item'
const MUURI_LAYOUT_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)'

export interface MuuriSortableGridProps {
  items: HomeListItem[]
  browseLayout: HomeBrowseLayout
  onOrderChange: (orderedIds: string[]) => void
}

function createPlaceholderElement(): HTMLElement {
  const el = document.createElement('div')
  el.style.borderRadius = '14px'
  el.style.background = 'rgba(103, 80, 164, 0.12)'
  el.style.boxSizing = 'border-box'
  el.style.width = '100%'
  el.style.height = '100%'
  return el
}

function findScrollContainer(node: HTMLElement): HTMLElement | null {
  let cursor: HTMLElement | null = node.parentElement
  while (cursor) {
    const style = window.getComputedStyle(cursor)
    if (/(auto|scroll|overlay)/.test(style.overflowY) || /(auto|scroll|overlay)/.test(style.overflow)) {
      return cursor
    }
    cursor = cursor.parentElement
  }
  return null
}

function muuriItemWrapperSx(layout: HomeBrowseLayout) {
  const base = {
    position: 'absolute' as const,
    display: 'block',
    boxSizing: 'border-box' as const,
    cursor: 'grab',
    userSelect: 'none' as const,
    touchAction: 'none' as const,
    zIndex: 1,
    '&.muuri-item-releasing': { zIndex: 2 },
    '&.muuri-item-dragging': {
      zIndex: 3,
      cursor: 'grabbing',
      '& > .fw-muuri-item-content': {
        transform: 'scale(1.03)',
        boxShadow: '0 14px 32px rgba(27, 26, 34, 0.16), 0 3px 8px rgba(27, 26, 34, 0.08)',
      },
    },
    '&.muuri-item-hidden': { zIndex: 0 },
  }

  if (layout === 'icon') {
    return { ...base, width: 108, height: 116, p: 0.5 }
  }
  if (layout === 'grid') {
    return { ...base, width: 'calc(50% - 1px)', p: 0.5 }
  }
  return { ...base, width: '100%', pb: 0.5 }
}

export default function MuuriSortableGrid({
  items,
  browseLayout,
  onOrderChange,
}: MuuriSortableGridProps) {
  const cleanupRef = useRef<(() => void) | null>(null)
  const onOrderChangeRef = useRef(onOrderChange)
  onOrderChangeRef.current = onOrderChange

  const attachContainer = useCallback((node: HTMLDivElement | null) => {
    if (cleanupRef.current) {
      cleanupRef.current()
      cleanupRef.current = null
    }
    if (!node || typeof window === 'undefined') return

    let disposed = false
    let grid: Muuri | null = null
    let observer: ResizeObserver | null = null
    let detachListeners: (() => void) | null = null

    cleanupRef.current = () => {
      disposed = true
      observer?.disconnect()
      observer = null
      detachListeners?.()
      detachListeners = null
      grid?.destroy()
      grid = null
    }

    void import('muuri')
      .then(({ default: MuuriCtor }) => {
        if (disposed || !node.isConnected) return

        const scrollTarget = findScrollContainer(node)
        const instance = new MuuriCtor(node, {
          items: `.${MUURI_ITEM_CLASS}`,
          dragEnabled: true,
          dragSort: true,
          dragAxis: browseLayout === 'list' ? 'y' : 'xy',
          layoutOnResize: false,
          layoutDuration: 220,
          layoutEasing: MUURI_LAYOUT_EASING,
          // 不在内联样式里写死 transform: scale(1)，避免覆盖拖拽浮起时的缩放反馈。
          visibleStyles: { opacity: '1' },
          dragStartPredicate: { distance: 6, delay: 0 },
          dragSortHeuristics: {
            sortInterval: 40,
            minDragDistance: 6,
            minBounceBackAngle: 1,
          },
          dragRelease: {
            duration: 220,
            easing: MUURI_LAYOUT_EASING,
          },
          dragPlaceholder: {
            enabled: true,
            createElement: createPlaceholderElement,
          },
          dragAutoScroll: scrollTarget ? { targets: [scrollTarget] } : undefined,
        })

        const notifyOrder = () => {
          const ordered = extractMuuriOrderedIds(instance.getItems().map(item => item.getElement()))
          if (ordered.length) onOrderChangeRef.current(ordered)
        }

        instance.on('move', notifyOrder)
        instance.on('dragReleaseEnd', notifyOrder)
        detachListeners = () => {
          instance.off('move', notifyOrder)
          instance.off('dragReleaseEnd', notifyOrder)
        }
        grid = instance

        if (typeof ResizeObserver !== 'undefined') {
          let lastWidth = Math.round(node.getBoundingClientRect().width)
          observer = new ResizeObserver(entries => {
            const nextWidth = Math.round(entries[0]?.contentRect.width ?? node.getBoundingClientRect().width)
            // 仅在容器宽度真实变化时重排，忽略 Muuri 自身写高引发的回环触发与隐藏态 0 宽。
            if (nextWidth <= 0 || nextWidth === lastWidth) return
            lastWidth = nextWidth
            instance.refreshItems().layout()
          })
          observer.observe(node)
        }
      })
      .catch(error => {
        console.error('[home] failed to load muuri sortable grid:', error)
      })
  }, [browseLayout])

  return (
    <Box
      ref={attachContainer}
      data-testid="home-muuri-sortable-grid"
      sx={{
        position: 'relative',
        width: '100%',
        minHeight: 80,
      }}
    >
      {items.map(item => (
        <Box
          key={item.id}
          className={MUURI_ITEM_CLASS}
          data-home-item-id={item.id}
          sx={muuriItemWrapperSx(browseLayout)}
        >
          <Box
            className="fw-muuri-item-content"
            sx={[
              getHomeCardSx(browseLayout),
              theme => ({
                height: browseLayout === 'icon' ? '100%' : undefined,
                bgcolor: alpha(theme.palette.background.paper, 0.72),
                transition: 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 180ms ease',
              }),
            ]}
          >
            <HomeItemCardContent item={item} layout={browseLayout} />
          </Box>
        </Box>
      ))}
    </Box>
  )
}

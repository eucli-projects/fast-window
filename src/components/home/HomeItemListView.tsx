import { useRef } from 'react'
import { Box } from '@mui/material'
import type { HomeBrowseLayout, HomeListItem } from '../../constants'
import {
  HomeItemCardContent,
  getHomeCardPointerSurfaceSx,
  getHomeCardSx,
} from './HomeItemCard'
import MuuriSortableGrid from './MuuriSortableGrid'

const POINTER_ACTIVATION_MOVE_LIMIT_PX = 8

type PointerActivation = {
  itemId: string
  pointerId: number
  x: number
  y: number
}

export interface HomeItemListViewProps {
  items: HomeListItem[]
  browseLayout: HomeBrowseLayout
  reorderMode: boolean
  reorderSessionKey: number
  onOrderChange: (orderedIds: string[]) => void
  onActivate: (item: HomeListItem) => void
  onContextMenu: (e: React.MouseEvent, item: HomeListItem) => void
}

export default function HomeItemListView(props: HomeItemListViewProps) {
  const {
    items,
    browseLayout,
    reorderMode,
    reorderSessionKey,
    onOrderChange,
    onActivate,
    onContextMenu,
  } = props
  const pointerActivationRef = useRef<PointerActivation | null>(null)

  if (reorderMode) {
    return (
      <MuuriSortableGrid
        key={`${browseLayout}:${reorderSessionKey}`}
        items={items}
        browseLayout={browseLayout}
        onOrderChange={onOrderChange}
      />
    )
  }

  const beginPointerActivation = (e: React.PointerEvent, itemId: string) => {
    if (e.button !== 0) return
    pointerActivationRef.current = {
      itemId,
      pointerId: e.pointerId,
      x: e.clientX,
      y: e.clientY,
    }
  }

  const updatePointerActivation = (e: React.PointerEvent) => {
    const current = pointerActivationRef.current
    if (!current || current.pointerId !== e.pointerId) return
    const moved = Math.hypot(e.clientX - current.x, e.clientY - current.y)
    if (moved > POINTER_ACTIVATION_MOVE_LIMIT_PX) pointerActivationRef.current = null
  }

  const finishPointerActivation = (e: React.PointerEvent, item: HomeListItem) => {
    const current = pointerActivationRef.current
    pointerActivationRef.current = null
    if (!current || current.pointerId !== e.pointerId || current.itemId !== item.id) return
    if (e.button !== 0) return
    onActivate(item)
  }

  const clearPointerActivation = () => {
    pointerActivationRef.current = null
  }

  const renderItem = (item: HomeListItem) => (
    <Box
      key={item.id}
      component="li"
      data-home-item-id={item.id}
      onContextMenu={e => onContextMenu(e, item)}
      onPointerDown={e => beginPointerActivation(e, item.id)}
      onPointerMove={updatePointerActivation}
      onPointerUp={e => finishPointerActivation(e, item)}
      onPointerCancel={clearPointerActivation}
      sx={[getHomeCardSx(browseLayout), getHomeCardPointerSurfaceSx()]}
    >
      <HomeItemCardContent item={item} layout={browseLayout} />
    </Box>
  )

  if (browseLayout === 'grid') {
    return (
      <Box component="ul" sx={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 1, p: 0.5, m: 0 }}>
        {items.map(renderItem)}
      </Box>
    )
  }

  if (browseLayout === 'icon') {
    return (
      <Box component="ul" sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(96px, 1fr))', gap: 1, p: 0.5, m: 0 }}>
        {items.map(renderItem)}
      </Box>
    )
  }

  return (
    <Box component="ul" sx={{ display: 'flex', flexDirection: 'column', gap: 0.5, p: 0, m: 0 }}>
      {items.map(renderItem)}
    </Box>
  )
}

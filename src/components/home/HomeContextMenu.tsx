import { useCallback, useMemo, useState } from 'react'
import { ListItemText, Menu, MenuItem } from '@mui/material'
import KeyboardArrowRightRoundedIcon from '@mui/icons-material/KeyboardArrowRightRounded'

function suppressNativeContextMenu(event: React.MouseEvent) {
  event.preventDefault()
  event.stopPropagation()
}

const SUB_MENU_SLOT_PROPS = {
  root: {
    sx: { pointerEvents: 'none' },
  },
  paper: {
    onContextMenu: suppressNativeContextMenu,
    sx: { pointerEvents: 'auto' },
  },
}

export type ContextMenuAction = {
  id: string
  label: string
  disabled?: boolean
  color?: 'error' | 'inherit'
  onSelect?: () => void
  children?: ContextMenuAction[]
}

type ContextMenuLevel = 'root' | 'submenu'

type SubMenuState = {
  parentId: string
  anchorEl: HTMLElement
  openedByKeyboard: boolean
} | null

interface HomeContextMenuProps {
  open: boolean
  mouseX: number
  mouseY: number
  actions: ContextMenuAction[]
  onClose: () => void
}

export default function HomeContextMenu({
  open,
  mouseX,
  mouseY,
  actions,
  onClose,
}: HomeContextMenuProps) {
  const [subMenu, setSubMenu] = useState<SubMenuState>(null)

  const activeSubMenu = useMemo(() => {
    if (!open || !subMenu || !subMenu.anchorEl.isConnected) return null
    const parent = actions.find(action => action.id === subMenu.parentId && !!action.children?.length)
    return parent ? subMenu : null
  }, [actions, open, subMenu])

  const subMenuActions = useMemo(() => {
    if (!activeSubMenu) return []
    return actions.find(action => action.id === activeSubMenu.parentId)?.children ?? []
  }, [actions, activeSubMenu])

  const openSubMenu = useCallback(
    (action: ContextMenuAction, anchorEl: HTMLElement, openedByKeyboard: boolean) => {
      if (!action.children?.length || action.disabled) return
      setSubMenu({ parentId: action.id, anchorEl, openedByKeyboard })
    },
    [],
  )

  const closeAll = useCallback(() => {
    setSubMenu(null)
    onClose()
  }, [onClose])

  const closeSubMenu = useCallback(() => {
    setSubMenu(null)
  }, [])

  const rootMenuSlotProps = useMemo(
    () => ({
      backdrop: {
        onContextMenu: (event: React.MouseEvent) => {
          event.preventDefault()
          event.stopPropagation()
          closeAll()
        },
      },
      paper: {
        onContextMenu: suppressNativeContextMenu,
      },
    }),
    [closeAll],
  )

  const renderAction = (action: ContextMenuAction, level: ContextMenuLevel) => {
    const hasChildren = !!action.children?.length

    return (
      <MenuItem
        key={action.id}
        disabled={action.disabled}
        sx={action.color === 'error' ? { color: 'error.main' } : undefined}
        onMouseEnter={event => {
          if (level === 'root' && (!hasChildren || action.disabled)) {
            closeSubMenu()
            return
          }
          if (level !== 'root') return
          openSubMenu(action, event.currentTarget, false)
        }}
        onKeyDown={event => {
          if (level === 'root' && hasChildren && event.key === 'ArrowRight') {
            event.preventDefault()
            openSubMenu(action, event.currentTarget, true)
          }
          if (level === 'submenu' && event.key === 'ArrowLeft') {
            event.preventDefault()
            closeSubMenu()
          }
        }}
        onClick={event => {
          event.stopPropagation()
          if (hasChildren) {
            openSubMenu(action, event.currentTarget, true)
            return
          }
          closeAll()
          action.onSelect?.()
        }}
        aria-haspopup={hasChildren ? 'menu' : undefined}
        aria-expanded={hasChildren ? activeSubMenu?.parentId === action.id : undefined}
      >
        <ListItemText primary={action.label} />
        {hasChildren ? <KeyboardArrowRightRoundedIcon fontSize="small" sx={{ ml: 2, opacity: 0.64 }} /> : null}
      </MenuItem>
    )
  }

  return (
    <>
      <Menu
        open={open}
        onClose={closeAll}
        anchorReference="anchorPosition"
        anchorPosition={open ? { top: mouseY, left: mouseX } : { top: 0, left: 0 }}
        onClick={event => event.stopPropagation()}
        onKeyDown={event => {
          if (event.key === 'Escape') {
            event.stopPropagation()
            closeAll()
          }
        }}
        slotProps={rootMenuSlotProps}
      >
        {actions.map(action => renderAction(action, 'root'))}
      </Menu>
      <Menu
        open={!!activeSubMenu}
        anchorEl={activeSubMenu?.anchorEl ?? null}
        onClose={closeSubMenu}
        hideBackdrop
        autoFocus={activeSubMenu?.openedByKeyboard ?? false}
        disableAutoFocus={!activeSubMenu?.openedByKeyboard}
        disableAutoFocusItem={!activeSubMenu?.openedByKeyboard}
        disableEnforceFocus
        disableRestoreFocus
        anchorOrigin={{ vertical: 'top', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'left' }}
        onClick={event => event.stopPropagation()}
        onKeyDown={event => {
          if (event.key === 'Escape') {
            event.stopPropagation()
            closeSubMenu()
          }
        }}
        slotProps={SUB_MENU_SLOT_PROPS}
      >
        {subMenuActions.map(action => renderAction(action, 'submenu'))}
      </Menu>
    </>
  )
}

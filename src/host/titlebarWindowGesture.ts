import type { MouseEvent as ReactMouseEvent } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'

export const TITLEBAR_DRAG_SURFACE_ATTR = 'data-titlebar-drag-surface'
export const TITLEBAR_NO_DRAG_ATTR = 'data-titlebar-no-drag'

const DOUBLE_CLICK_MAX_INTERVAL_MS = 600
const DOUBLE_CLICK_MAX_DISTANCE_PX = 12

const INTERACTIVE_TAGS = new Set([
  'A',
  'BUTTON',
  'INPUT',
  'SELECT',
  'TEXTAREA',
  'LABEL',
  'SUMMARY',
])

const INTERACTIVE_ROLES = new Set([
  'button',
  'link',
  'menuitem',
  'tab',
  'checkbox',
  'radio',
  'switch',
  'option',
  'combobox',
  'listbox',
  'slider',
  'spinbutton',
  'textbox',
  'searchbox',
])

export type TitlebarSurfaceKind = 'drag-surface' | 'interactive'
export type TitlebarMouseDownAction = 'none' | 'start-dragging' | 'toggle-maximize'

export interface TitlebarPressRecord {
  surface: TitlebarSurfaceKind
  timestampMs: number
  x: number
  y: number
}

export interface TitlebarGestureState {
  lastPress: TitlebarPressRecord | null
}

export interface TitlebarMouseDownInput {
  button: number
  detail: number
  surface: TitlebarSurfaceKind
  clientX: number
  clientY: number
  nowMs: number
}

export interface TitlebarNodeLike {
  tagName?: string
  parentElement?: TitlebarNodeLike | null
  parentNode?: TitlebarNodeLike | null
  getAttribute?: (name: string) => string | null
  hasAttribute?: (name: string) => boolean
}

function isInteractiveNode(node: TitlebarNodeLike): boolean {
  if (node.getAttribute?.(TITLEBAR_NO_DRAG_ATTR) === 'true') return true
  const tag = typeof node.tagName === 'string' ? node.tagName.toUpperCase() : ''
  if (INTERACTIVE_TAGS.has(tag)) return true
  const role = node.getAttribute?.('role')?.toLowerCase() ?? ''
  if (INTERACTIVE_ROLES.has(role)) return true
  const editable = node.getAttribute?.('contenteditable')
  if (node.hasAttribute?.('contenteditable') && editable !== 'false') return true
  const tabIndex = node.getAttribute?.('tabindex')
  if (node.hasAttribute?.('tabindex') && tabIndex !== '-1') return true
  return false
}

function nextAncestor(node: TitlebarNodeLike): TitlebarNodeLike | null {
  return node.parentElement ?? node.parentNode ?? null
}

/**
 * 判定顶部栏指针命中点是否属于空白可拖拽区。
 * 只要从命中节点一路向上到标题栏根节点途中经过任意交互元素或 no-drag 容器，
 * 一律判定为 interactive，杜绝按钮（含禁用穿透）触发窗口拖拽或最大化。
 */
export function classifyTitlebarPointerTarget(
  target: EventTarget | TitlebarNodeLike | null,
  boundary: EventTarget | TitlebarNodeLike | null,
): TitlebarSurfaceKind {
  let cursor = target as TitlebarNodeLike | null
  while (cursor) {
    if (cursor === boundary) {
      return isInteractiveNode(cursor) ? 'interactive' : 'drag-surface'
    }
    if (isInteractiveNode(cursor)) return 'interactive'
    cursor = nextAncestor(cursor)
  }
  return 'drag-surface'
}

function isValidDragSurfaceDoubleClick(
  prev: TitlebarPressRecord | null,
  input: TitlebarMouseDownInput,
): boolean {
  if (!prev || prev.surface !== 'drag-surface') return false
  const elapsedMs = input.nowMs - prev.timestampMs
  if (elapsedMs < 0 || elapsedMs > DOUBLE_CLICK_MAX_INTERVAL_MS) return false
  return Math.hypot(input.clientX - prev.x, input.clientY - prev.y) <= DOUBLE_CLICK_MAX_DISTANCE_PX
}

/**
 * 顶部栏鼠标按下手势纯状态机：
 * - 只有左键按下在空白拖拽区才响应；
 * - 只有「前一次按下也在空白拖拽区」且时间/位移合法的双击才允许切换最大化；
 * - 任意按钮连点（即使首击触发切页卸载或按钮短暂禁用导致次击落到空白处）一律被拦截。
 */
export function decideTitlebarMouseDown(
  state: TitlebarGestureState,
  input: TitlebarMouseDownInput,
): { action: TitlebarMouseDownAction; nextState: TitlebarGestureState } {
  if (input.button !== 0) {
    return { action: 'none', nextState: state }
  }

  if (input.surface !== 'drag-surface') {
    return {
      action: 'none',
      nextState: {
        lastPress: {
          surface: 'interactive',
          timestampMs: input.nowMs,
          x: input.clientX,
          y: input.clientY,
        },
      },
    }
  }

  if (input.detail === 1) {
    return {
      action: 'start-dragging',
      nextState: {
        lastPress: {
          surface: 'drag-surface',
          timestampMs: input.nowMs,
          x: input.clientX,
          y: input.clientY,
        },
      },
    }
  }

  if (input.detail === 2 && isValidDragSurfaceDoubleClick(state.lastPress, input)) {
    return {
      action: 'toggle-maximize',
      nextState: { lastPress: null },
    }
  }

  return {
    action: 'none',
    nextState: {
      lastPress: {
        surface: 'interactive',
        timestampMs: input.nowMs,
        x: input.clientX,
        y: input.clientY,
      },
    },
  }
}

// 模块级共享状态：跨 TitleBar <-> HostPageHeader 切页卸载保持连击上下文，
// 防止首击切页按钮后紧接着的第二次点击落在新页空白顶栏而误触发最大化。
let sharedTitlebarGestureState: TitlebarGestureState = { lastPress: null }

export function resetTitlebarGestureStateForTest(): void {
  sharedTitlebarGestureState = { lastPress: null }
}

export function handleTitlebarMouseDown(event: ReactMouseEvent<HTMLElement>): void {
  const surface = classifyTitlebarPointerTarget(event.target, event.currentTarget)
  const { action, nextState } = decideTitlebarMouseDown(sharedTitlebarGestureState, {
    button: event.button,
    detail: event.detail,
    surface,
    clientX: event.clientX,
    clientY: event.clientY,
    nowMs: Date.now(),
  })
  sharedTitlebarGestureState = nextState
  if (action === 'none') return

  event.preventDefault()
  event.stopPropagation()

  const win = getCurrentWindow()
  if (action === 'toggle-maximize') {
    void win.toggleMaximize().catch(error => {
      console.warn('[titlebar] toggleMaximize failed:', error)
    })
    return
  }
  void win.startDragging().catch(error => {
    console.warn('[titlebar] startDragging failed:', error)
  })
}

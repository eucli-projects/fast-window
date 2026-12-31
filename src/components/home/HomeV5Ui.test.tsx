import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ThemeProvider } from '@mui/material/styles'
import { describe, expect, it, vi } from 'vitest'
import { appTheme } from '../../theme'
import type { HomeListItem } from '../../constants'
import type { RegisteredApp } from '../../apps/types'
import TitleBar from '../../TitleBar'
import { AppHomeEmptyState, buildAppContextMenuActions } from '../AppHomeShellParts'
import HomeContextMenu from './HomeContextMenu'
import HomeItemListView from './HomeItemListView'

const ITEMS: HomeListItem[] = [
  {
    id: 'app:demo',
    kind: 'app',
    appId: 'demo',
    name: 'Demo App',
    description: 'C:\\apps\\demo.exe',
    icon: 'D',
    running: true,
  },
  {
    id: 'app-shortcut:demo:open',
    kind: 'appShortcut',
    appId: 'demo',
    shortcutId: 'open',
    name: '打开主面板',
    description: 'Demo App · 快捷入口',
    icon: 'D',
    running: true,
    iconBadge: 'shortcut-command',
  },
]

function render(el: React.ReactElement): string {
  return renderToStaticMarkup(createElement(ThemeProvider, { theme: appTheme }, el))
}

function createMenuCallbacks() {
  return {
    onOpenAppDetail: vi.fn(),
    onChooseIcon: vi.fn(),
    onPasteIcon: vi.fn(),
    onResetIcon: vi.fn(),
    onRemoveAppShortcut: vi.fn(),
    onRestartApp: vi.fn(),
    onOpenAppFolder: vi.fn(),
    onRequestStopApp: vi.fn(),
    onRequestRegistrationEdit: vi.fn(),
  }
}

const DEMO_APP: RegisteredApp = {
  id: 'demo',
  name: 'Demo App',
  path: 'C:\\apps\\demo.exe',
  icon: 'D',
  displayMode: 'default',
  commands: [{ id: 'open', title: '打开主面板' }],
  autoStart: false,
}

function findAction(actions: ReturnType<typeof buildAppContextMenuActions>, id: string) {
  const action = actions.find(candidate => candidate.id === id)
  if (!action) throw new Error(`missing action: ${id}`)
  return action
}

describe('退役 V2 插件后的纯 V5 主页与顶部栏表现', () => {
  it('顶部栏不再包含导入插件入口，保留排序、布局切换、商店、后台管理与设置', () => {
    const html = render(
      createElement(TitleBar, {
        title: 'Fast Window',
        browseLayout: 'icon',
        onRefresh: () => {},
        onStore: () => {},
        onAppBackground: () => {},
        onToggleBrowseLayout: () => {},
        onStartReorder: () => {},
        onSettings: () => {},
      }),
    )
    expect(html).not.toContain('导入插件')
    expect(html).toContain('aria-label="拖拽排序模式"')
    expect(html).toContain('aria-label="应用商店"')
    expect(html).toContain('aria-label="后台管理"')
    expect(html).toContain('aria-label="设置"')

    const reorderBarHtml = render(
      createElement(TitleBar, {
        title: 'Fast Window',
        reorderMode: true,
        onCancelReorder: () => {},
        onSaveReorder: () => {},
        hostUpdateVersion: '1.11.0',
        onOpenHostUpdate: () => {},
        onDismissHostUpdate: () => {},
      }),
    )
    expect(reorderBarHtml).toContain('aria-label="取消排序"')
    expect(reorderBarHtml).toContain('aria-label="保存排序"')
    expect(reorderBarHtml).not.toContain('data-testid="host-update-badge"')
  })

  it('主页列表在正常模式渲染 V5 条目，在排序模式切换到 Muuri 拖拽排序网格', () => {
    const normalHtml = render(
      createElement(HomeItemListView, {
        items: ITEMS,
        browseLayout: 'icon',
        reorderMode: false,
        reorderSessionKey: 0,
        onOrderChange: () => {},
        onActivate: () => {},
        onContextMenu: () => {},
      }),
    )
    expect(normalHtml).toContain('data-home-item-id="app:demo"')
    expect(normalHtml).toContain('data-home-item-id="app-shortcut:demo:open"')
    expect(normalHtml).toContain('aria-label="运行中"')
    expect(normalHtml).toContain('aria-label="快捷入口"')
    expect(normalHtml).not.toContain('data-testid="home-muuri-sortable-grid"')

    const reorderHtml = render(
      createElement(HomeItemListView, {
        items: ITEMS,
        browseLayout: 'icon',
        reorderMode: true,
        reorderSessionKey: 1,
        onOrderChange: () => {},
        onActivate: () => {},
        onContextMenu: () => {},
      }),
    )
    expect(reorderHtml).toContain('data-testid="home-muuri-sortable-grid"')
    expect(reorderHtml).toContain('data-home-item-id="app:demo"')
    expect(reorderHtml).toContain('fw-muuri-item')
  })

  it('主页空状态仅使用纯应用语义，不再出现插件目录与插件商店文案', () => {
    const html = render(
      createElement(AppHomeEmptyState, {
        loading: false,
        onOpenStore: () => {},
        onRefresh: () => {},
      }),
    )
    expect(html).toContain('没有找到应用')
    expect(html).toContain('去应用商店')
    expect(html).not.toContain('插件')
  })

  it('V5 应用本体右键菜单仅保留应用动作并准确触发回调', () => {
    const callbacks = createMenuCallbacks()
    const appActions = buildAppContextMenuActions({ item: ITEMS[0], app: DEMO_APP, ...callbacks })
    expect(appActions.map(action => action.id)).toEqual([
      'restart-app',
      'open-app-folder',
      'stop-app',
      'force-stop-app',
      'registration-edit',
      'detail',
      'icon-actions',
    ])
    expect(appActions.some(action => action.label.includes('插件'))).toBe(false)

    const resetIcon = findAction(findAction(appActions, 'icon-actions').children ?? [], 'reset-icon')
    expect(resetIcon.label).toBe('恢复默认图标')
    expect(resetIcon.disabled).toBeUndefined()

    findAction(appActions, 'restart-app').onSelect?.()
    findAction(appActions, 'stop-app').onSelect?.()
    findAction(appActions, 'force-stop-app').onSelect?.()
    findAction(appActions, 'detail').onSelect?.()
    expect(callbacks.onRestartApp).toHaveBeenCalledWith(DEMO_APP)
    expect(callbacks.onRequestStopApp).toHaveBeenNthCalledWith(1, DEMO_APP, 'graceful')
    expect(callbacks.onRequestStopApp).toHaveBeenNthCalledWith(2, DEMO_APP, 'force')
    expect(callbacks.onOpenAppDetail).toHaveBeenCalledWith('demo')
  })

  it('V5 快捷入口右键菜单包含移除入口与图标跟随状态，且菜单组件关闭态渲染稳定', () => {
    const callbacks = createMenuCallbacks()
    const shortcutActions = buildAppContextMenuActions({ item: ITEMS[1], app: DEMO_APP, ...callbacks })
    const removeAction = findAction(shortcutActions, 'remove-app-shortcut-entry')
    expect(removeAction.label).toBe('从主页移除此快捷入口')
    removeAction.onSelect?.()
    expect(callbacks.onRemoveAppShortcut).toHaveBeenCalledWith(DEMO_APP, 'open')

    const defaultReset = findAction(findAction(shortcutActions, 'icon-actions').children ?? [], 'reset-icon')
    expect(defaultReset).toMatchObject({ label: '恢复为跟随应用图标', disabled: true })

    const appWithCustomShortcutIcon: RegisteredApp = {
      ...DEMO_APP,
      commands: [{ id: 'open', title: '打开主面板', icon: 'data:image/png;base64,AA==' }],
    }
    const customActions = buildAppContextMenuActions({
      item: ITEMS[1],
      app: appWithCustomShortcutIcon,
      ...callbacks,
    })
    const customReset = findAction(findAction(customActions, 'icon-actions').children ?? [], 'reset-icon')
    expect(customReset.disabled).toBe(false)

    const closedMenuHtml = render(
      createElement(HomeContextMenu, {
        open: false,
        mouseX: 100,
        mouseY: 120,
        actions: shortcutActions,
        onClose: () => {},
      }),
    )
    expect(closedMenuHtml).not.toContain('role="menuitem"')
    expect(closedMenuHtml).not.toContain('重启')
  })
})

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
import HomeDesktopGrid from './HomeDesktopGrid'

const ITEMS: HomeListItem[] = [
  {
    id: 'app:demo',
    kind: 'app',
    appId: 'demo',
    name: 'Demo App',
    description: 'C:\\apps\\demo.exe',
    icon: 'D',
    running: true,
    updating: true,
    updatingLabel: '正在下载更新…',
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

describe('纯单图标自由桌面网格、更新转圈与顶部栏表现', () => {
  it('顶部栏仅保留刷新、商店、后台管理与设置，不再包含导入插件、布局切换与拖拽排序模式入口', () => {
    const html = render(
      createElement(TitleBar, {
        title: 'Fast Window',
        onRefresh: () => {},
        onStore: () => {},
        onAppBackground: () => {},
        onSettings: () => {},
      }),
    )
    expect(html).not.toContain('导入插件')
    expect(html).not.toContain('拖拽排序模式')
    expect(html).not.toContain('切换为网格布局')
    expect(html).not.toContain('切换为列表布局')
    expect(html).not.toContain('切换为图标布局')
    expect(html).toContain('aria-label="刷新"')
    expect(html).toContain('data-testid="titlebar-store-btn"')
    expect(html).toContain('aria-label="应用商店"')
    expect(html).toContain('>应用商店</span>')
    expect(html.indexOf('data-testid="titlebar-store-btn"')).toBeLessThan(html.indexOf('aria-label="刷新"'))
    expect(html).toContain('aria-label="后台管理"')
    expect(html).toContain('aria-label="设置"')
  })

  it('主页自由桌面网格按坐标渲染纯单图标，并为更新中的应用在图标外围渲染转圈动效', () => {
    const html = render(
      createElement(HomeDesktopGrid, {
        items: ITEMS,
        positions: {
          'app:demo': { col: 3, row: 1 },
          'app-shortcut:demo:open': { col: 0, row: 0 },
        },
        searchActive: false,
        onMoveItem: () => {},
        onActivate: () => {},
        onContextMenu: () => {},
      }),
    )
    expect(html).toContain('data-testid="home-desktop-grid"')
    expect(html).toContain('data-home-item-id="app:demo"')
    expect(html).toContain('data-grid-col="3"')
    expect(html).toContain('data-grid-row="1"')
    expect(html).toContain('data-testid="home-item-updating-ring"')
    expect(html).toContain('aria-label="正在下载更新…"')
    expect(html).toContain('aria-label="运行中"')
    expect(html).toContain('aria-label="快捷入口"')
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

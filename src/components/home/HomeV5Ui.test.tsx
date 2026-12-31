import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ThemeProvider } from '@mui/material/styles'
import { describe, expect, it } from 'vitest'
import { appTheme } from '../../theme'
import type { HomeListItem } from '../../constants'
import TitleBar from '../../TitleBar'
import { AppHomeEmptyState } from '../AppHomeShellParts'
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
        reorderMode: false,
        loading: false,
        onOpenStore: () => {},
        onRefresh: () => {},
      }),
    )
    expect(html).toContain('没有找到应用')
    expect(html).toContain('去应用商店')
    expect(html).not.toContain('插件')
  })
})

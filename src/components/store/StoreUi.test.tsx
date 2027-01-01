import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ThemeProvider } from '@mui/material/styles'
import { describe, expect, it, vi } from 'vitest'
import type { StoreAppEntry } from '../../appStore/catalogTypes'
import { addCustomStoreSource, createDefaultStoreSourcesState } from '../../appStore/storeSources'
import { appTheme } from '../../theme'
import StoreAppCard from './StoreAppCard'
import StoreAppDetailDrawer from './StoreAppDetailDrawer'
import StoreSourceSwitcher from './StoreSourceSwitcher'
import { SourceListItem } from './StoreSourcesDialog'

const SHA = 'f'.repeat(64)

const SAMPLE_APP: StoreAppEntry = {
  type: 'desktop-app',
  id: 'agent-deck',
  name: 'Agent Deck',
  description: '多 Agent 调度服务端桌面可视化视窗',
  summary: 'Agent Deck 为调度服务端提供桌面控制台。\n支持实时会话追踪与任务排队控制。',
  version: '0.2.0',
  icon: { type: 'url', url: 'https://example.test/agent-deck.png' },
  platforms: {
    windows: {
      downloadUrl: 'https://example.test/agent-deck-0.2.0.zip',
      sha256: SHA,
      sizeBytes: 7_600_000,
    },
  },
  versions: [
    {
      version: '0.2.0',
      tag: 'vagent-deck-0.2.0',
      publishedAt: '2026-12-31T10:00:00Z',
      changelog: '- 新增任务时间线视图\n- 修复断线重连状态卡死',
      platforms: {
        windows: {
          downloadUrl: 'https://example.test/agent-deck-0.2.0.zip',
          sha256: SHA,
          sizeBytes: 7_600_000,
        },
      },
    },
    {
      version: '0.1.7',
      tag: 'vagent-deck-0.1.7',
      publishedAt: '2026-12-29T15:15:55Z',
      changelog: '- 优化首次启动加载速度',
      platforms: {
        windows: {
          downloadUrl: 'https://example.test/agent-deck-0.1.7.zip',
          sha256: SHA,
          sizeBytes: 7_500_000,
        },
      },
    },
  ],
  commands: [
    { id: 'open', title: '打开调度台', hotkey: 'Alt+D' },
  ],
}

function renderWithTheme(element: ReactElement): string {
  return renderToStaticMarkup(createElement(ThemeProvider, { theme: appTheme }, element))
}

function findElements(
  node: ReactNode,
  predicate: (el: ReactElement<Record<string, any>>) => boolean,
  found: ReactElement<Record<string, any>>[] = [],
): ReactElement<Record<string, any>>[] {
  if (Array.isArray(node)) {
    for (const child of node) findElements(child, predicate, found)
    return found
  }
  if (!isValidElement(node)) return found
  const el = node as ReactElement<Record<string, any>>
  if (predicate(el)) found.push(el)
  if (typeof el.type === 'function' && !String(el.type.name || '').startsWith('Mui')) {
    try {
      const rendered = (el.type as (props: Record<string, any>) => ReactNode)(el.props)
      if (rendered !== undefined) findElements(rendered, predicate, found)
    } catch {
      // 依赖 Context/Hook 的外部组件跳过浅展开，只遍历其显式 children
    }
  }
  if (el.props?.children !== undefined) findElements(el.props.children, predicate, found)
  return found
}

describe('商店卡片 StoreAppCard', () => {
  it('渲染主下载按钮、右侧历史版本选择按钮与版本数量摘要', () => {
    const html = renderWithTheme(
      createElement(StoreAppCard, {
        item: SAMPLE_APP,
        localState: { id: 'agent-deck', state: 'installed', version: '0.1.7' },
        selected: true,
        surfaceMode: 'solid',
        onSelect: () => {},
        onSelectVersion: () => {},
        onOpenVersionMenu: () => {},
        onCancelTask: () => {},
        onDismissTask: () => {},
      }),
    )

    expect(html).toContain('Agent Deck')
    expect(html).toContain('v0.1.7 → v0.2.0')
    expect(html).toContain('2 个版本')
    expect(html).toContain('更新')
    expect(html).toContain('aria-label="选择历史版本"')
    expect(html).toContain('data-selected="true"')
  })

  it('点击卡片本体选中详情；点击下载按钮或历史版本按钮阻止冒泡不触发选中', () => {
    const onSelect = vi.fn()
    const onSelectVersion = vi.fn()
    const onOpenVersionMenu = vi.fn()
    const tree = StoreAppCard({
      item: SAMPLE_APP,
      localState: undefined,
      selected: false,
      surfaceMode: 'solid',
      onSelect,
      onSelectVersion,
      onOpenVersionMenu,
      onCancelTask: () => {},
      onDismissTask: () => {},
    })

    tree.props.onClick?.()
    expect(onSelect).toHaveBeenCalledTimes(1)

    onSelect.mockClear()
    const primaryButtons = findElements(tree, el => el.props['data-testid'] === 'store-card-primary-action')
    const historyButtons = findElements(tree, el => el.props['data-testid'] === 'store-card-history-btn')
    expect(primaryButtons).toHaveLength(1)
    expect(historyButtons).toHaveLength(1)

    const stop1 = vi.fn()
    primaryButtons[0].props.onClick?.({ stopPropagation: stop1 })
    expect(stop1).toHaveBeenCalledTimes(1)
    expect(onSelectVersion).toHaveBeenCalledWith(SAMPLE_APP.versions[0])
    expect(onSelect).not.toHaveBeenCalled()

    const stop2 = vi.fn()
    const anchor = {} as HTMLElement
    historyButtons[0].props.onClick?.({ stopPropagation: stop2, currentTarget: anchor })
    expect(stop2).toHaveBeenCalledTimes(1)
    expect(onOpenVersionMenu).toHaveBeenCalledWith(anchor)
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('任务在取消中展示禁用按钮，收敛至 canceled 后立即恢复更新按钮并展示已取消提示', () => {
    const cancelingHtml = renderWithTheme(
      createElement(StoreAppCard, {
        item: SAMPLE_APP,
        localState: { id: 'agent-deck', state: 'installed', version: '0.1.7' },
        selected: false,
        task: {
          appId: 'agent-deck',
          appName: 'Agent Deck',
          action: 'update',
          phase: 'downloading',
          status: 'running',
          cancelRequested: true,
          startedAtMs: 1000,
          updatedAtMs: 1001,
        },
        surfaceMode: 'solid',
        onSelect: () => {},
        onSelectVersion: () => {},
        onOpenVersionMenu: () => {},
        onCancelTask: () => {},
        onDismissTask: () => {},
      }),
    )
    expect(cancelingHtml).toContain('正在取消…')
    expect(cancelingHtml).toContain('取消中')

    const canceledHtml = renderWithTheme(
      createElement(StoreAppCard, {
        item: SAMPLE_APP,
        localState: { id: 'agent-deck', state: 'installed', version: '0.1.7' },
        selected: false,
        task: {
          appId: 'agent-deck',
          appName: 'Agent Deck',
          action: 'update',
          phase: 'downloading',
          status: 'canceled',
          cancelRequested: true,
          startedAtMs: 1000,
          updatedAtMs: 1002,
          finishedAtMs: 1002,
        },
        surfaceMode: 'solid',
        onSelect: () => {},
        onSelectVersion: () => {},
        onOpenVersionMenu: () => {},
        onCancelTask: () => {},
        onDismissTask: () => {},
      }),
    )
    expect(canceledHtml).toContain('已取消')
    expect(canceledHtml).toContain('更新')
    expect(canceledHtml).not.toContain('正在取消…')
  })
})

describe('商店右侧挤压详情侧栏 StoreAppDetailDrawer', () => {
  it('展示应用详细介绍、内置快捷入口、版本历史与逐版更新日志，并可关闭与选择任意历史版本', () => {
    const onClose = vi.fn()
    const onSelectVersion = vi.fn()
    const html = renderWithTheme(
      createElement(StoreAppDetailDrawer, {
        item: SAMPLE_APP,
        localState: { id: 'agent-deck', state: 'installed', version: '0.2.0' },
        surfaceMode: 'solid',
        onClose,
        onSelectVersion,
        onOpenVersionMenu: () => {},
        onCancelTask: () => {},
        onDismissTask: () => {},
      }),
    )

    expect(html).toContain('data-testid="store-detail-drawer"')
    expect(html).toContain('应用介绍')
    expect(html).toContain('Agent Deck 为调度服务端提供桌面控制台。')
    expect(html).toContain('内置快捷入口')
    expect(html).toContain('打开调度台')
    expect(html).toContain('版本历史与更新日志')
    expect(html).toContain('新增任务时间线视图')
    expect(html).toContain('优化首次启动加载速度')
    expect(html).toContain('v0.2.0')
    expect(html).toContain('v0.1.7')
    expect(html).toContain('回退')
    expect(html).toContain('重装')
    expect(html).toContain('aria-label="关闭详情侧栏"')

    const tree = StoreAppDetailDrawer({
      item: SAMPLE_APP,
      localState: { id: 'agent-deck', state: 'installed', version: '0.2.0' },
      surfaceMode: 'solid',
      onClose,
      onSelectVersion,
      onOpenVersionMenu: () => {},
      onCancelTask: () => {},
      onDismissTask: () => {},
    })
    const closeBtns = findElements(tree, el => el.props['aria-label'] === '关闭详情侧栏')
    expect(closeBtns).toHaveLength(1)
    closeBtns[0].props.onClick?.()
    expect(onClose).toHaveBeenCalledTimes(1)

    const rollbackBtns = findElements(tree, el => el.props['data-testid'] === 'store-detail-version-action-0.1.7')
    expect(rollbackBtns).toHaveLength(1)
    rollbackBtns[0].props.onClick?.()
    expect(onSelectVersion).toHaveBeenCalledWith(SAMPLE_APP.versions[1])
  })

  it('未选中应用时收缩为 0 宽度且不渲染详情主体', () => {
    const html = renderWithTheme(
      createElement(StoreAppDetailDrawer, {
        item: null,
        localState: undefined,
        surfaceMode: 'solid',
        onClose: () => {},
        onSelectVersion: () => {},
        onOpenVersionMenu: () => {},
        onCancelTask: () => {},
        onDismissTask: () => {},
      }),
    )
    expect(html).not.toContain('data-testid="store-detail-drawer"')
  })
})

describe('多商店源顶栏切换器与管理弹窗', () => {
  it('StoreSourceSwitcher 渲染当前商店下拉与右侧加号按钮，点击加号打开管理弹窗', () => {
    const onOpenManage = vi.fn()
    const state = createDefaultStoreSourcesState()
    const html = renderWithTheme(
      createElement(StoreSourceSwitcher, {
        state,
        disabled: false,
        onSelectSource: () => {},
        onOpenManage,
      }),
    )
    expect(html).toContain('官方商店')
    expect(html).toContain('aria-label="管理商店源"')

    const tree = StoreSourceSwitcher({
      state,
      disabled: false,
      onSelectSource: () => {},
      onOpenManage,
    })
    const addBtns = findElements(tree, el => el.props['data-testid'] === 'store-source-manage-btn')
    expect(addBtns).toHaveLength(1)
    addBtns[0].props.onClick?.()
    expect(onOpenManage).toHaveBeenCalledTimes(1)
  })

  it('SourceListItem 正确展示官方内置项（不可删除）与自定义源切换/删除交互', () => {
    const added = addCustomStoreSource(createDefaultStoreSourcesState(), {
      name: '团队内测商店',
      url: 'https://team.example.test/catalog.json',
    })
    expect(added.ok).toBe(true)
    if (!added.ok) return

    const officialHtml = renderWithTheme(
      createElement(SourceListItem, {
        source: added.state.sources[0],
        active: true,
        onSelect: () => {},
        onRemove: () => {},
      }),
    )
    expect(officialHtml).toContain('官方商店')
    expect(officialHtml).toContain('内置')
    expect(officialHtml).toContain('当前使用')
    expect(officialHtml).not.toContain('data-testid="store-source-delete-official"')

    const customHtml = renderWithTheme(
      createElement(SourceListItem, {
        source: added.added,
        active: false,
        onSelect: () => {},
        onRemove: () => {},
      }),
    )
    expect(customHtml).toContain('团队内测商店')
    expect(customHtml).toContain('切换')
    expect(customHtml).toContain(`data-testid="store-source-delete-${added.added.id}"`)

    const onSelectCustom = vi.fn()
    const onRemoveCustom = vi.fn()
    const customTree = SourceListItem({
      source: added.added,
      active: false,
      onSelect: onSelectCustom,
      onRemove: onRemoveCustom,
    })
    const useBtns = findElements(
      customTree,
      el => el.props['data-testid'] === `store-source-use-${added.added.id}`,
    )
    const deleteBtns = findElements(
      customTree,
      el => el.props['data-testid'] === `store-source-delete-${added.added.id}`,
    )
    expect(useBtns).toHaveLength(1)
    expect(deleteBtns).toHaveLength(1)
    useBtns[0].props.onClick?.()
    deleteBtns[0].props.onClick?.()
    expect(onSelectCustom).toHaveBeenCalledTimes(1)
    expect(onRemoveCustom).toHaveBeenCalledTimes(1)
  })
})

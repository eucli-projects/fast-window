import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ThemeProvider } from '@mui/material/styles'
import { describe, expect, it, vi } from 'vitest'
import { appTheme } from '../theme'
import TitleBar from '../TitleBar'
import HostUpdateTitleBadge from './HostUpdateTitleBadge'
import SettingsHostUpdateCard from './settings/SettingsHostUpdateCard'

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
  if (el.props?.children !== undefined) findElements(el.props.children, predicate, found)
  if (el.props?.control !== undefined) findElements(el.props.control, predicate, found)
  return found
}

describe('顶部栏左侧宿主更新胶囊徽章', () => {
  it('存在新版本且处于主页时渲染醒目胶囊徽章、版本号与独立关闭按钮', () => {
    const html = renderWithTheme(
      createElement(TitleBar, {
        title: 'Fast Window',
        hostUpdateVersion: '1.11.0',
        onOpenHostUpdate: () => {},
        onDismissHostUpdate: () => {},
      }),
    )
    expect(html).toContain('data-testid="host-update-badge"')
    expect(html).toContain('data-testid="host-update-badge-open"')
    expect(html).toContain('data-testid="host-update-badge-dismiss"')
    expect(html).toContain('发现新版本 v1.11.0')
    expect(html).toContain('aria-label="忽略版本 v1.11.0"')

    const tree = HostUpdateTitleBadge({
      version: '1.11.0',
      onOpen: () => {},
      onDismiss: () => {},
    })
    const containerStyle = tree.props.sx(appTheme)
    expect(containerStyle.backgroundColor).toBe(appTheme.palette.primary.main)
    expect(containerStyle.background).toBeUndefined()
    expect(containerStyle['&:hover'].backgroundColor).toBe(appTheme.palette.primary.dark)
  })

  it('无新版本或处于子页面（含返回按钮）时不渲染胶囊徽章', () => {
    const noVersionHtml = renderWithTheme(createElement(TitleBar, { title: 'Fast Window' }))
    expect(noVersionHtml).not.toContain('data-testid="host-update-badge"')

    const subPageHtml = renderWithTheme(
      createElement(TitleBar, {
        title: '设置',
        onBack: () => {},
        hostUpdateVersion: '1.11.0',
        onOpenHostUpdate: () => {},
        onDismissHostUpdate: () => {},
      }),
    )
    expect(subPageHtml).not.toContain('data-testid="host-update-badge"')
  })

  it('点击胶囊主体触发跳转宿主更新；点击 × 按钮阻止冒泡并仅触发忽略版本', () => {
    const onOpen = vi.fn()
    const onDismiss = vi.fn()
    const tree = HostUpdateTitleBadge({
      version: '1.11.0',
      onOpen,
      onDismiss,
    })

    const openButtons = findElements(tree, el => el.props['data-testid'] === 'host-update-badge-open')
    const dismissButtons = findElements(tree, el => el.props['data-testid'] === 'host-update-badge-dismiss')
    expect(openButtons).toHaveLength(1)
    expect(dismissButtons).toHaveLength(1)

    openButtons[0].props.onClick?.()
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(onDismiss).not.toHaveBeenCalled()

    onOpen.mockClear()
    const stopPropagation = vi.fn()
    dismissButtons[0].props.onClick?.({ stopPropagation })
    expect(stopPropagation).toHaveBeenCalledTimes(1)
    expect(onDismiss).toHaveBeenCalledTimes(1)
    expect(onOpen).not.toHaveBeenCalled()
  })
})

describe('设置页自动定期检查宿主更新卡片', () => {
  it('渲染新标题、开关与 30 分钟 / 1 小时 / 6 小时频率选项', () => {
    const html = renderWithTheme(
      createElement(SettingsHostUpdateCard, {
        panelSx: () => ({}),
        enabled: true,
        intervalMinutes: 60,
        disabled: false,
        onToggleEnabled: () => {},
        onChangeInterval: () => {},
      }),
    )
    expect(html).toContain('自动定期检查宿主更新')
    expect(html).toContain('aria-label="自动定期检查宿主更新"')
    expect(html).toContain('30 分钟')
    expect(html).toContain('1 小时')
    expect(html).toContain('6 小时')
    expect(html).toContain('只提示，不自动安装')
  })

  it('切换开关和变更检查频率时分别派发精确回调且忽略空选/重复选', () => {
    const onToggleEnabled = vi.fn()
    const onChangeInterval = vi.fn()
    const tree = SettingsHostUpdateCard({
      panelSx: () => ({}),
      enabled: false,
      intervalMinutes: 60,
      disabled: false,
      onToggleEnabled,
      onChangeInterval,
    })

    const switches = findElements(tree, el => el.props?.slotProps?.input?.['aria-label'] === '自动定期检查宿主更新')
    expect(switches).toHaveLength(1)
    switches[0].props.onChange?.({ target: { checked: true } })
    expect(onToggleEnabled).toHaveBeenCalledWith(true)

    const groups = findElements(tree, el => el.props?.['aria-label'] === '宿主更新检查频率')
    expect(groups).toHaveLength(1)
    groups[0].props.onChange?.({}, null)
    groups[0].props.onChange?.({}, 60)
    expect(onChangeInterval).not.toHaveBeenCalled()

    groups[0].props.onChange?.({}, 30)
    expect(onChangeInterval).toHaveBeenCalledWith(30)

    groups[0].props.onChange?.({}, 360)
    expect(onChangeInterval).toHaveBeenCalledWith(360)
  })
})

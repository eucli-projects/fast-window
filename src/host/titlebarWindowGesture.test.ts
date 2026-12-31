import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ThemeProvider } from '@mui/material/styles'
import { describe, expect, it } from 'vitest'
import { appTheme } from '../theme'
import TitleBar from '../TitleBar'
import HostPageHeader from '../components/HostPageHeader'
import HostUpdateTitleBadge from '../components/HostUpdateTitleBadge'
import {
  classifyTitlebarPointerTarget,
  decideTitlebarMouseDown,
  TITLEBAR_DRAG_SURFACE_ATTR,
  TITLEBAR_NO_DRAG_ATTR,
  type TitlebarGestureState,
  type TitlebarNodeLike,
} from './titlebarWindowGesture'

function makeNode(spec: {
  tagName: string
  attrs?: Record<string, string>
  parent?: TitlebarNodeLike | null
}): TitlebarNodeLike {
  const attrs = spec.attrs ?? {}
  return {
    tagName: spec.tagName,
    parentElement: spec.parent ?? null,
    getAttribute(name: string) {
      return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null
    },
    hasAttribute(name: string) {
      return Object.prototype.hasOwnProperty.call(attrs, name)
    },
  }
}

function renderHtml(element: React.ReactElement): string {
  return renderToStaticMarkup(createElement(ThemeProvider, { theme: appTheme }, element))
}

describe('titlebarWindowGesture 顶部栏拖拽与双击最大化状态机', () => {
  it('命中空白标题栏或其非交互标题文案时归类为 drag-surface', () => {
    const titlebar = makeNode({ tagName: 'DIV', attrs: { [TITLEBAR_DRAG_SURFACE_ATTR]: 'true' } })
    const titleText = makeNode({ tagName: 'P', parent: titlebar })

    expect(classifyTitlebarPointerTarget(titlebar, titlebar)).toBe('drag-surface')
    expect(classifyTitlebarPointerTarget(titleText, titlebar)).toBe('drag-surface')
  })

  it('命中按钮、按钮内 SVG 图标、交互角色或 no-drag 容器（含禁用按钮穿透）一律归类为 interactive', () => {
    const titlebar = makeNode({ tagName: 'DIV', attrs: { [TITLEBAR_DRAG_SURFACE_ATTR]: 'true' } })
    const actionGroup = makeNode({
      tagName: 'DIV',
      attrs: { [TITLEBAR_NO_DRAG_ATTR]: 'true' },
      parent: titlebar,
    })
    const iconBtn = makeNode({ tagName: 'BUTTON', parent: actionGroup })
    const svgIcon = makeNode({ tagName: 'svg', parent: iconBtn })
    const svgPath = makeNode({ tagName: 'path', parent: svgIcon })
    const combobox = makeNode({ tagName: 'DIV', attrs: { role: 'combobox' }, parent: titlebar })

    expect(classifyTitlebarPointerTarget(svgPath, titlebar)).toBe('interactive')
    expect(classifyTitlebarPointerTarget(iconBtn, titlebar)).toBe('interactive')
    // 禁用按钮 pointer-events: none 时点击穿透到父级 no-drag 容器，仍必须判定为 interactive
    expect(classifyTitlebarPointerTarget(actionGroup, titlebar)).toBe('interactive')
    expect(classifyTitlebarPointerTarget(combobox, titlebar)).toBe('interactive')
  })

  it('空白标题栏单击发起拖拽、连续双击触发最大化，三连击与右键不触发', () => {
    let state: TitlebarGestureState = { lastPress: null }

    // 非左键直接忽略
    const rightClick = decideTitlebarMouseDown(state, {
      button: 2,
      detail: 1,
      surface: 'drag-surface',
      clientX: 300,
      clientY: 20,
      nowMs: 1_000,
    })
    expect(rightClick.action).toBe('none')

    // 空白处单击 -> start-dragging
    const click1 = decideTitlebarMouseDown(state, {
      button: 0,
      detail: 1,
      surface: 'drag-surface',
      clientX: 300,
      clientY: 20,
      nowMs: 1_000,
    })
    expect(click1.action).toBe('start-dragging')
    state = click1.nextState

    // 同位置快速第二次点击 -> toggle-maximize
    const click2 = decideTitlebarMouseDown(state, {
      button: 0,
      detail: 2,
      surface: 'drag-surface',
      clientX: 302,
      clientY: 21,
      nowMs: 1_180,
    })
    expect(click2.action).toBe('toggle-maximize')
    state = click2.nextState

    // 第三连击不能再次翻转
    const click3 = decideTitlebarMouseDown(state, {
      button: 0,
      detail: 3,
      surface: 'drag-surface',
      clientX: 302,
      clientY: 21,
      nowMs: 1_320,
    })
    expect(click3.action).toBe('none')
  })

  it('回归核心：快速连点顶部栏按钮（哪怕首击切页/卸载/禁用后次击落到空白处）绝不触发最大化或拖拽', () => {
    let state: TitlebarGestureState = { lastPress: null }

    // 首击命中按钮（如「应用商店」「设置」「返回」「下一张壁纸」「刷新」）
    const firstOnButton = decideTitlebarMouseDown(state, {
      button: 0,
      detail: 1,
      surface: 'interactive',
      clientX: 860,
      clientY: 20,
      nowMs: 2_000,
    })
    expect(firstOnButton.action).toBe('none')
    state = firstOnButton.nextState

    // 140ms 后二次点击：即使页面已切换、原按钮卸载导致落点变成新顶栏空白区域，也必须拦截最大化
    const secondOnExposedBar = decideTitlebarMouseDown(state, {
      button: 0,
      detail: 2,
      surface: 'drag-surface',
      clientX: 860,
      clientY: 20,
      nowMs: 2_140,
    })
    expect(secondOnExposedBar.action).toBe('none')
    state = secondOnExposedBar.nextState

    // 连击中的第三下同样拦截
    const thirdClick = decideTitlebarMouseDown(state, {
      button: 0,
      detail: 3,
      surface: 'drag-surface',
      clientX: 860,
      clientY: 20,
      nowMs: 2_260,
    })
    expect(thirdClick.action).toBe('none')
    state = thirdClick.nextState

    // 停顿后用户在空白处重新正常单击与双击，拖拽与最大化恢复正常
    const freshClick1 = decideTitlebarMouseDown(state, {
      button: 0,
      detail: 1,
      surface: 'drag-surface',
      clientX: 400,
      clientY: 20,
      nowMs: 3_500,
    })
    expect(freshClick1.action).toBe('start-dragging')
    const freshClick2 = decideTitlebarMouseDown(freshClick1.nextState, {
      button: 0,
      detail: 2,
      surface: 'drag-surface',
      clientX: 401,
      clientY: 20,
      nowMs: 3_680,
    })
    expect(freshClick2.action).toBe('toggle-maximize')
  })

  it('缺少有效首击记录，或两次点击间隔/位移过远时，detail=2 不得误触发最大化', () => {
    // 毫无首击历史直接收到 detail=2（例如首击落在窗口外或页内其他区域）
    const orphanDouble = decideTitlebarMouseDown(
      { lastPress: null },
      { button: 0, detail: 2, surface: 'drag-surface', clientX: 300, clientY: 20, nowMs: 5_000 },
    )
    expect(orphanDouble.action).toBe('none')

    // 两次空白点击距离过远（> 12px）
    const click1 = decideTitlebarMouseDown(
      { lastPress: null },
      { button: 0, detail: 1, surface: 'drag-surface', clientX: 200, clientY: 20, nowMs: 6_000 },
    )
    const farClick2 = decideTitlebarMouseDown(click1.nextState, {
      button: 0,
      detail: 2,
      surface: 'drag-surface',
      clientX: 260,
      clientY: 20,
      nowMs: 6_150,
    })
    expect(farClick2.action).toBe('none')

    // 两次点击超时（> 600ms）
    const lateClick2 = decideTitlebarMouseDown(click1.nextState, {
      button: 0,
      detail: 2,
      surface: 'drag-surface',
      clientX: 200,
      clientY: 20,
      nowMs: 6_800,
    })
    expect(lateClick2.action).toBe('none')
  })
})

describe('顶部栏组件防误触最大化结构契约', () => {
  it('TitleBar、HostPageHeader 与 HostUpdateTitleBadge 严禁使用原生 data-tauri-drag-region 或 app-region 绕过手势守卫', () => {
    const titleBarHtml = renderHtml(
      createElement(TitleBar, {
        title: 'Fast Window',
        onPrevWallpaper: () => {},
        onNextWallpaper: () => {},
        onStore: () => {},
        onRefresh: () => {},
        onAppBackground: () => {},
        onSettings: () => {},
        hostUpdateVersion: '2.1.2',
        onOpenHostUpdate: () => {},
        onDismissHostUpdate: () => {},
      }),
    )
    const pageHeaderHtml = renderHtml(
      createElement(HostPageHeader, {
        title: '设置',
        onBack: () => {},
      }),
    )
    const badgeHtml = renderHtml(
      createElement(HostUpdateTitleBadge, {
        version: '2.1.2',
        onOpen: () => {},
        onDismiss: () => {},
      }),
    )

    for (const html of [titleBarHtml, pageHeaderHtml, badgeHtml]) {
      expect(html).not.toContain('data-tauri-drag-region')
      expect(html).not.toContain('app-region')
    }
    expect(titleBarHtml).toContain(`${TITLEBAR_DRAG_SURFACE_ATTR}="true"`)
    expect(titleBarHtml).toContain(`${TITLEBAR_NO_DRAG_ATTR}="true"`)
    expect(pageHeaderHtml).toContain(`${TITLEBAR_DRAG_SURFACE_ATTR}="true"`)
    expect(pageHeaderHtml).toContain(`${TITLEBAR_NO_DRAG_ATTR}="true"`)
    expect(badgeHtml).toContain(`${TITLEBAR_NO_DRAG_ATTR}="true"`)
  })
})

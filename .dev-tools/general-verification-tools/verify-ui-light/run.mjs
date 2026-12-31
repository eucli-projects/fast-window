#!/usr/bin/env node
/**
 * verify-ui-light：基于仓内自隔离会话的轻量界面直连档验证原子。
 *
 * 在 localinst 临时隔离会话内拉起受控 Vite 开发服务（端口与缓存目录全部隔离），
 * 用无头 Chromium/Edge 经原生 CDP 验证宿主现役界面链路；
 * 结束后核验端口关闭、哨兵主目录全空与源码工作区零改动。
 *
 * 纯 Node ESM，零第三方依赖。
 */
import http from 'node:http'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  createSession,
  reserveLoopbackPort,
  waitForCondition,
} from '../../common/node-cdp/index.mjs'
import {
  attachPageTarget,
  bodyText,
  clickByAriaLabel,
  clickByText,
  collectDiagnostics,
  countBySelector,
  dragBetweenPoints,
  dragBetweenSelectors,
  evaluate,
  fetchJson,
  launchHeadlessBrowser,
  navigate,
  resolveBrowserExecutable,
  setInputByAriaLabel,
  waitForExpression,
  waitForPageTarget,
} from '../../common/host-harness/cdp.mjs'
import {
  VerificationError,
  assertNodeModules,
  assertRepoRoot,
  fail,
  formatDuration,
  pass,
  writeEvidence,
} from '../../common/host-harness/runtime.mjs'

const SCRIPT_PATH = fileURLToPath(import.meta.url)
export const SEARCH_LABEL = '搜索应用'

export function parseArgs(argv = []) {
  const options = { help: false }
  for (const token of argv) {
    if (token === '-h' || token === '--help') {
      options.help = true
      continue
    }
    throw new VerificationError(`未知参数：${token}`)
  }
  return options
}

async function fetchMetadata(baseUrl, harness) {
  return waitForCondition(
    'Vite browser-direct 元数据端点',
    async () => {
      if (harness.exited()) {
        throw new VerificationError(`dev-web-harness 提前退出：\n${harness.stderr() || harness.stdout()}`)
      }
      try {
        const payload = await fetchJson(new URL('/__fast_window_dev_endpoint', baseUrl).toString(), {
          timeoutMs: 3_000,
        })
        if (payload?.mode !== 'browser-direct') {
          throw new VerificationError(`元数据端点未报告 browser-direct：${JSON.stringify(payload)}`)
        }
        return payload
      } catch (error) {
        if (error instanceof VerificationError) throw error
        return null
      }
    },
    { timeoutMs: 60_000, intervalMs: 200 },
  )
}

async function runVerification(startedAt) {
  const root = assertRepoRoot(path.dirname(SCRIPT_PATH))
  assertNodeModules(root)
  const executablePath = resolveBrowserExecutable()
  if (!executablePath) {
    throw new VerificationError('未找到 Chromium/Edge；可用 FAST_WINDOW_CDP_BROWSER 指定')
  }

  const session = createSession('fast-window-ui-light', { repoRoot: root })
  let browser = null
  let connection = null
  let diagnostics = null
  let customStoreServer = null
  let wallpaperServer = null
  let keepOnFailure = false
  const report = {
    sessionId: session.id,
    port: null,
    browser: executablePath,
    startedAt: new Date().toISOString(),
    steps: [],
    consoleErrors: [],
    consoleWarnings: [],
    pageErrors: [],
  }

  try {
    console.log(`[verify-ui-light] 仓库根：${root}`)
    const port = session.trackPort(await reserveLoopbackPort())
    const baseUrl = `http://127.0.0.1:${port}/`
    report.port = port

    const harness = session.spawn(
      'dev-web-harness',
      process.execPath,
      [
        path.join(root, 'scripts', 'dev-web-harness.mjs'),
        '--port',
        String(port),
        '--vite-cache-dir',
        path.join(session.tempDir, 'vite-cache'),
      ],
      {
        cwd: root,
        env: session.isolatedEnv({ FAST_WINDOW_BROWSER_DIRECT: '1' }),
      },
    )

    const metadata = await fetchMetadata(baseUrl, harness)
    pass('dev server metadata', `mode=${metadata.mode} port=${port}`)

    browser = await launchHeadlessBrowser({
      executablePath,
      profileDir: path.join(session.tempDir, 'browser-profile'),
    })
    const targets = await waitForPageTarget(browser.port, { timeoutMs: 20_000 })
    connection = await attachPageTarget(targets[0])
    diagnostics = collectDiagnostics(connection)

    await navigate(connection, baseUrl, { timeoutMs: 30_000 })
    await waitForExpression(connection, `!!document.querySelector('input[aria-label=${JSON.stringify(SEARCH_LABEL)}]')`, {
      timeoutMs: 30_000,
      description: '宿主主页搜索框挂载',
    })
    pass('home mount', 'search input ready')
    report.steps.push({ step: 'home-mount', status: 'pass' })

    const initialText = await bodyText(connection)
    if (!initialText.includes('Browser Direct Demo') || !initialText.includes('Browser Direct Ledger')) {
      throw new VerificationError(`主页未展示预期的已注册应用：${initialText.slice(0, 400)}`)
    }
    const initialItems = await countBySelector(connection, '[data-home-item-id]')
    if (initialItems !== 3) {
      throw new VerificationError(`主页应仅展示两个应用和一个快捷入口，实际有 ${initialItems} 项`)
    }
    if (await countBySelector(connection, '[aria-label="能力登记簿"], [data-home-item-id^="app-capability:"], [aria-label="导入插件"], [aria-label="拖拽排序模式"], [aria-label="切换为网格布局"]')) {
      throw new VerificationError('主页仍显示已退役的能力消费、导入插件、旧布局切换或拖拽模式按钮')
    }
    pass('home app entries', `items=${initialItems}`)
    report.steps.push({ step: 'home-entries', status: 'pass', items: initialItems })

    // 验证纯单图标自由桌面网格日常直接拖拽：
    // 1. 拖到任意空格 (4, 2) 且邻居不左移跳动；
    // 2. 拖到已占格 (2, 0) 实现精准互换；
    // 3. 刷新后坐标完整保留。
    const readDesktopCoords = () =>
      evaluate(
        connection,
        `Object.fromEntries(Array.from(document.querySelectorAll('[data-testid="home-desktop-grid"] [data-home-item-id]')).map(el => [
          el.getAttribute('data-home-item-id'),
          { col: Number(el.getAttribute('data-grid-col')), row: Number(el.getAttribute('data-grid-row')) },
        ]))`,
      )

    await waitForExpression(
      connection,
      `!!document.querySelector('[data-testid="home-desktop-grid"]')
        && Number(document.querySelector('[data-testid="home-desktop-grid"]')?.getAttribute('data-grid-columns')) >= 5`,
      { timeoutMs: 10_000, description: '纯单图标自由桌面网格就绪' },
    )
    const initialCoords = await readDesktopCoords()
    const targetEmptyPoint = await evaluate(
      connection,
      `(() => {
        const grid = document.querySelector('[data-testid="home-desktop-grid"]')?.getBoundingClientRect()
        const src = document.querySelector('[data-home-item-id="app:browser-direct-demo"]')?.getBoundingClientRect()
        if (!grid || !src) return null
        return {
          x1: src.left + src.width / 2,
          y1: src.top + src.height / 2,
          x2: grid.left + 4 * (104 + 8) + 52,
          y2: grid.top + 2 * (116 + 8) + 58,
        }
      })()`,
    )
    await dragBetweenPoints(connection, targetEmptyPoint)
    await waitForExpression(
      connection,
      `(() => {
        const el = document.querySelector('[data-home-item-id="app:browser-direct-demo"]')
        return el?.getAttribute('data-grid-col') === '4' && el?.getAttribute('data-grid-row') === '2'
      })()`,
      { timeoutMs: 10_000, description: '日常直接拖拽图标到任意空格 (4, 2)' },
    )
    const coordsAfterEmptyDrop = await readDesktopCoords()
    if (
      coordsAfterEmptyDrop['app-shortcut:browser-direct-demo:open']?.col !== initialCoords['app-shortcut:browser-direct-demo:open']?.col
      || coordsAfterEmptyDrop['app:browser-direct-ledger']?.col !== initialCoords['app:browser-direct-ledger']?.col
    ) {
      throw new VerificationError(
        `拖到空格后邻居坐标意外跳动：before=${JSON.stringify(initialCoords)} after=${JSON.stringify(coordsAfterEmptyDrop)}`,
      )
    }

    // 再把 (4, 2) 拖到已被占用的 Ledger 格子上，验证互换位置且第三方不变
    const ledgerBeforeSwap = coordsAfterEmptyDrop['app:browser-direct-ledger']
    await dragBetweenSelectors(
      connection,
      '[data-home-item-id="app:browser-direct-demo"]',
      '[data-home-item-id="app:browser-direct-ledger"]',
    )
    await waitForExpression(
      connection,
      `(() => {
        const demo = document.querySelector('[data-home-item-id="app:browser-direct-demo"]')
        const ledger = document.querySelector('[data-home-item-id="app:browser-direct-ledger"]')
        return demo?.getAttribute('data-grid-col') === '${ledgerBeforeSwap.col}'
          && demo?.getAttribute('data-grid-row') === '${ledgerBeforeSwap.row}'
          && ledger?.getAttribute('data-grid-col') === '4'
          && ledger?.getAttribute('data-grid-row') === '2'
      })()`,
      { timeoutMs: 10_000, description: '拖到已占格子后精准互换坐标' },
    )
    const coordsAfterSwap = await readDesktopCoords()

    // 用一次性 MutationObserver 捕获短驻 Toast，避免 900ms 自动关闭在 CI 负载抖动下被轮询漏采。
    await evaluate(
      connection,
      `(() => {
        window.__fwSeenRefreshToast = false
        const observer = new MutationObserver(() => {
          if ((document.body.innerText || '').includes('已刷新')) {
            window.__fwSeenRefreshToast = true
            observer.disconnect()
          }
        })
        observer.observe(document.body, { childList: true, subtree: true, characterData: true })
      })()`,
    )
    await clickByAriaLabel(connection, '刷新')
    await waitForExpression(
      connection,
      `window.__fwSeenRefreshToast === true`,
      { timeoutMs: 10_000, description: '刷新主页列表完成' },
    )
    const coordsAfterRefresh = await readDesktopCoords()
    if (JSON.stringify(coordsAfterRefresh) !== JSON.stringify(coordsAfterSwap)) {
      throw new VerificationError(
        `刷新主页后保存的自由网格坐标丢失：expected=${JSON.stringify(coordsAfterSwap)} actual=${JSON.stringify(coordsAfterRefresh)}`,
      )
    }
    pass('home desktop free-grid drag', 'empty-cell(4,2) + swap + refresh verified')
    report.steps.push({ step: 'home-desktop-free-grid', status: 'pass', afterSwap: coordsAfterSwap })

    await setInputByAriaLabel(connection, SEARCH_LABEL, 'ledger')
    await waitForExpression(
      connection,
      `document.querySelectorAll('[data-home-item-id]').length === 1
        && (document.body.innerText || '').includes('Browser Direct Ledger')`,
      { timeoutMs: 10_000, description: '搜索过滤到 Ledger' },
    )
    pass('home search filter', 'query=ledger items=1')

    await setInputByAriaLabel(connection, SEARCH_LABEL, '打开主面板')
    await waitForExpression(
      connection,
      `document.querySelectorAll('[data-home-item-id]').length === 1
        && !!document.querySelector('[data-home-item-id="app-shortcut:browser-direct-demo:open"]')`,
      { timeoutMs: 10_000, description: '搜索过滤到已登记的快捷入口' },
    )
    pass('home shortcut search', 'shortcut=open items=1')
    report.steps.push({ step: 'shortcut-search', status: 'pass' })

    await setInputByAriaLabel(connection, SEARCH_LABEL, '')
    await waitForExpression(connection, `document.querySelectorAll('[data-home-item-id]').length === ${initialItems}`, {
      timeoutMs: 10_000,
      description: '清空搜索恢复列表',
    })
    report.steps.push({ step: 'search-filter', status: 'pass' })

    await clickByAriaLabel(connection, '设置')
    await waitForExpression(connection, `(document.body.innerText || '').includes('开机自启')`, {
      timeoutMs: 10_000,
      description: '设置页常规面板',
    })
    const settingsTabsText = await bodyText(connection)
    if (settingsTabsText.includes('插件管理') || settingsTabsText.includes('WebView')) {
      throw new VerificationError('设置页仍残留已退役的插件管理或 WebView 分类')
    }
    const tabsLayout = await evaluate(
      connection,
      `(() => {
        const row = document.querySelector('[data-testid="settings-tabs-row"]')?.getBoundingClientRect()
        const pill = document.querySelector('[data-testid="settings-tabs-pill"]')?.getBoundingClientRect()
        if (!row || !pill || row.width <= 0 || pill.width <= 0) return null
        return {
          rowWidth: row.width,
          pillWidth: pill.width,
          centerDiff: Math.abs((pill.left + pill.width / 2) - (row.left + row.width / 2)),
        }
      })()`,
    )
    if (!tabsLayout || tabsLayout.pillWidth >= tabsLayout.rowWidth - 16 || tabsLayout.centerDiff > 2) {
      throw new VerificationError(`设置页分类胶囊未按内容自然收束并居中：${JSON.stringify(tabsLayout)}`)
    }
    pass('settings view', `general panel visible; pill centered (width=${Math.round(tabsLayout.pillWidth)}/${Math.round(tabsLayout.rowWidth)})`)

    await clickByText(connection, '[role="tab"]', '外观')
    await waitForExpression(connection, `(document.body.innerText || '').includes('壁纸背景（主窗口）')`, {
      timeoutMs: 10_000,
      description: '设置外观面板',
    })
    pass('settings appearance view', 'wallpaper panel visible')

    await clickByText(connection, '[role="tab"]', '应用注册')
    await waitForExpression(
      connection,
      `(document.body.innerText || '').includes('管理可由 Fast Window 启动和唤醒的 v5 独立应用。')`,
      { timeoutMs: 10_000, description: '应用注册面板' },
    )
    const registrationText = await bodyText(connection)
    if (!registrationText.includes('Browser Direct Demo')) {
      throw new VerificationError('应用注册面板未展示已注册应用列表')
    }
    pass('settings app registration view', 'registered apps listed')

    await clickByAriaLabel(connection, '编辑 Browser Direct Demo')
    await waitForExpression(
      connection,
      `!!document.querySelector('[data-testid="app-registration-save-btn"]')
        && !document.querySelector('[data-testid="app-registration-unsaved-dot"]')`,
      { timeoutMs: 10_000, description: '选中应用后保存按钮无未保存黄点' },
    )
    await setInputByAriaLabel(connection, '应用名称', 'Browser Direct Demo Edited')
    await waitForExpression(
      connection,
      `!!document.querySelector('[data-testid="app-registration-unsaved-dot"]')
        && document.querySelector('[data-testid="app-registration-save-btn"]')?.getAttribute('data-unsaved-changes') === 'true'`,
      { timeoutMs: 10_000, description: '修改名称后保存按钮出现未保存黄点' },
    )
    await setInputByAriaLabel(connection, '应用名称', 'Browser Direct Demo')
    await waitForExpression(
      connection,
      `!document.querySelector('[data-testid="app-registration-unsaved-dot"]')
        && document.querySelector('[data-testid="app-registration-save-btn"]')?.getAttribute('data-unsaved-changes') === 'false'`,
      { timeoutMs: 10_000, description: '改回原值后未保存黄点消失' },
    )
    pass('settings app registration unsaved dot', 'clean -> dirty -> clean')
    report.steps.push({ step: 'settings-views', status: 'pass' })

    await clickByAriaLabel(connection, '返回')
    await waitForExpression(connection, `!!document.querySelector('input[aria-label=${JSON.stringify(SEARCH_LABEL)}]')`, {
      timeoutMs: 10_000,
      description: '返回主页',
    })

    const storeBtnBox = await evaluate(
      connection,
      `(() => {
        const el = document.querySelector('[data-testid="titlebar-store-btn"]')
        if (!el) return null
        const r = el.getBoundingClientRect()
        return { width: r.width, height: r.height, text: (el.innerText || '').trim() }
      })()`,
    )
    if (!storeBtnBox || storeBtnBox.text !== '应用商店' || storeBtnBox.width <= storeBtnBox.height * 2) {
      throw new VerificationError(`顶部栏应用商店按钮未按图文横版圆角矩形渲染：${JSON.stringify(storeBtnBox)}`)
    }
    await clickByAriaLabel(connection, '应用商店')
    await waitForExpression(connection, `(document.body.innerText || '').includes('应用商店')`, {
      timeoutMs: 10_000,
      description: '应用商店视图',
    })
    pass('store view', 'header visible')
    report.steps.push({ step: 'store-view', status: 'pass' })

    await clickByAriaLabel(connection, '返回')
    await waitForExpression(connection, `!!document.querySelector('input[aria-label=${JSON.stringify(SEARCH_LABEL)}]')`, {
      timeoutMs: 10_000,
      description: '从商店返回主页',
    })

    // 应用商店视觉改版 + 历史版本选择 + 右侧挤压详情侧栏闭环验证：
    const storePreviewUrl = `${baseUrl}?previewStoreDemo=1`
    await navigate(connection, storePreviewUrl, { timeoutMs: 30_000 })
    await waitForExpression(connection, `!!document.querySelector('input[aria-label=${JSON.stringify(SEARCH_LABEL)}]')`, {
      timeoutMs: 15_000,
      description: '商店预览态主页就绪',
    })
    await clickByAriaLabel(connection, '应用商店')
    await waitForExpression(
      connection,
      `!!document.querySelector('[data-testid="store-app-card-agent-deck"]')
        && !!document.querySelector('[data-testid="store-app-card-eucli-box"]')`,
      { timeoutMs: 15_000, description: '商店卡片列表加载完成' },
    )
    const storeToolbarLayout = await evaluate(
      connection,
      `(() => {
        const bar = document.querySelector('[data-testid="store-toolbar"]')?.getBoundingClientRect()
        const search = document.querySelector('[data-testid="store-search-field"]')?.getBoundingClientRect()
        if (!bar || !search) return null
        return {
          centerDiff: Math.abs((search.left + search.width / 2) - (bar.left + bar.width / 2)),
          searchWidth: search.width,
          hasHint: (document.querySelector('[data-testid="store-toolbar"]')?.innerText || '').includes('默认安装目录'),
        }
      })()`,
    )
    if (!storeToolbarLayout || storeToolbarLayout.centerDiff > 2 || storeToolbarLayout.searchWidth < 300 || storeToolbarLayout.hasHint) {
      throw new VerificationError(`商店顶栏搜索框居中或精简不符合预期：${JSON.stringify(storeToolbarLayout)}`)
    }
    const widthBeforeDrawer = await evaluate(
      connection,
      `document.querySelector('[data-testid="store-list-pane"]')?.getBoundingClientRect().width ?? 0`,
    )
    await evaluate(
      connection,
      `document.querySelector('[data-testid="store-app-card-agent-deck"]')?.click()`,
    )
    await waitForExpression(
      connection,
      `(() => {
        const drawer = document.querySelector('[data-testid="store-detail-drawer"]')?.getBoundingClientRect()
        const pane = document.querySelector('[data-testid="store-list-pane"]')?.getBoundingClientRect()
        return !!drawer && drawer.width >= 320 && !!pane && pane.width <= ${widthBeforeDrawer} - 280
      })()`,
      { timeoutMs: 10_000, description: '点击卡片右侧详情侧栏滑出并真实挤压左侧列表宽度' },
    )
    const drawerText = await evaluate(
      connection,
      `document.querySelector('[data-testid="store-detail-drawer"]')?.innerText || ''`,
    )
    if (!drawerText.includes('应用介绍') || !drawerText.includes('版本历史与更新日志') || !drawerText.includes('新增多会话时间线总览')) {
      throw new VerificationError(`商店详情侧栏缺少介绍或历史更新日志：${drawerText.slice(0, 300)}`)
    }
    pass('store split detail drawer', `squeezed left pane from ${Math.round(widthBeforeDrawer)}px`)

    // 验证全局无轨悬停自定义滚动条：
    // 1. 原生滚动条从根上隐藏（scrollbarWidth === 'none'）；
    // 2. 鼠标悬停在右侧详情块时显示属于该块的自绘滑块，悬停左侧列表时切换至左侧块；
    // 3. 鼠标移出至非滚动区域后平滑淡出并自动卸载。
    const nativeHidden = await evaluate(
      connection,
      `(() => {
        const list = document.querySelector('[data-testid="store-list-pane"]')
        const detail = document.querySelector('[data-testid="store-detail-scroll"]')
        return !!list && !!detail
          && window.getComputedStyle(list).scrollbarWidth === 'none'
          && window.getComputedStyle(detail).scrollbarWidth === 'none'
      })()`,
    )
    if (!nativeHidden) {
      throw new VerificationError('原生滚动条未被全局隐藏（scrollbar-width 应为 none）')
    }

    const detailPoint = await evaluate(
      connection,
      `(() => {
        const r = document.querySelector('[data-testid="store-detail-scroll"]')?.getBoundingClientRect()
        return r ? { x: r.left + r.width / 2, y: r.top + r.height / 2 } : null
      })()`,
    )
    await connection.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: detailPoint.x,
      y: detailPoint.y,
    })
    await waitForExpression(
      connection,
      `(() => {
        const detail = document.querySelector('[data-testid="store-detail-scroll"]')
        const vp = document.querySelector('[data-overlay-scrollbar-viewport="true"]')
        const thumb = vp?.querySelector('[data-scrollbar-thumb="y"]')
        if (!detail || !vp || !thumb || vp.getAttribute('data-scrollbar-state') !== 'pinned') return false
        const dr = detail.getBoundingClientRect()
        const vr = vp.getBoundingClientRect()
        return vr.left >= dr.left - 2 && vr.right <= dr.right + 2
      })()`,
      { timeoutMs: 10_000, description: '鼠标移入右侧详情滚动块后显示该块专属悬浮滑块' },
    )

    const listPoint = await evaluate(
      connection,
      `(() => {
        const el = document.querySelector('[data-testid="store-list-pane"]')
        if (!el || el.scrollHeight <= el.clientHeight + 1) return null
        const r = el.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
      })()`,
    )
    if (listPoint) {
      await connection.send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: listPoint.x,
        y: listPoint.y,
      })
      await waitForExpression(
        connection,
        `(() => {
          const list = document.querySelector('[data-testid="store-list-pane"]')
          const vp = document.querySelector('[data-overlay-scrollbar-viewport="true"]')
          if (!list || !vp || vp.getAttribute('data-scrollbar-state') !== 'pinned') return false
          const lr = list.getBoundingClientRect()
          const vr = vp.getBoundingClientRect()
          return vr.left >= lr.left - 2 && vr.right <= lr.right + 2
        })()`,
        { timeoutMs: 10_000, description: '鼠标移入左侧列表滚动块后滑块切换至左侧块' },
      )
    }

    await connection.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 8, y: 8 })
    await waitForExpression(
      connection,
      `!document.querySelector('[data-overlay-scrollbar-viewport="true"]')`,
      { timeoutMs: 10_000, description: '鼠标离开可滚动块后自定义悬浮滚动条平滑淡出卸载' },
    )
    pass('global overlay scrollbar', 'native hidden + hover reveal per block + leave fade-out verified')
    report.steps.push({ step: 'global-overlay-scrollbar', status: 'pass' })

    await evaluate(
      connection,
      `document.querySelector('[data-testid="store-app-card-agent-deck"] [data-testid="store-card-history-btn"]')?.click()`,
    )
    await waitForExpression(
      connection,
      `!!document.querySelector('[data-testid="store-version-option-0.1.4"]')`,
      { timeoutMs: 10_000, description: '点击右侧历史版本按钮展开版本选择器' },
    )
    await evaluate(
      connection,
      `document.querySelector('[data-testid="store-version-option-0.1.4"]')?.click()`,
    )
    await waitForExpression(
      connection,
      `(() => {
        const dlg = document.querySelector('[data-testid="store-confirm-dialog"]')
        return !!dlg && (dlg.innerText || '').includes('切换到历史版本') && (dlg.innerText || '').includes('v0.1.7 → v0.1.4')
      })()`,
      { timeoutMs: 10_000, description: '选择历史版本弹出回退确认弹窗' },
    )
    await clickByAriaLabel(connection, '关闭确认弹窗')
    await waitForExpression(
      connection,
      `!document.querySelector('[data-testid="store-confirm-dialog"]')`,
      { timeoutMs: 10_000, description: '关闭历史版本确认弹窗' },
    )
    await clickByAriaLabel(connection, '关闭详情侧栏')
    await waitForExpression(
      connection,
      `!document.querySelector('[data-testid="store-detail-drawer"]')
        && (document.querySelector('[data-testid="store-list-pane"]')?.getBoundingClientRect().width ?? 0) >= ${widthBeforeDrawer} - 4`,
      { timeoutMs: 10_000, description: '关闭右侧侧栏后左侧列表平滑恢复原始宽度' },
    )
    pass('store history version picker', 'menu + rollback confirm + drawer close verified')
    report.steps.push({ step: 'store-redesign-and-history', status: 'pass' })

    // 多商店源闭环验证：测试连接 -> 添加自定义商店 -> 切换拉取自定义目录 -> 删除后自动回落官方商店
    const customStorePort = session.trackPort(await reserveLoopbackPort())
    const customCatalogJson = JSON.stringify({
      catalogVersion: 2,
      generatedAt: '2026-12-31T12:00:00Z',
      apps: [
        {
          type: 'desktop-app',
          id: 'custom-lab-tool',
          name: '实验室工具',
          description: '来自自定义商店源的测试应用',
          version: '1.0.0',
          icon: {
            type: 'data',
            dataUrl: 'data:image/svg+xml;utf8,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20width%3D%2232%22%20height%3D%2232%22%3E%3Crect%20width%3D%2232%22%20height%3D%2232%22%20fill%3D%22%236750A4%22%2F%3E%3C%2Fsvg%3E',
          },
          platforms: {
            windows: {
              downloadUrl: 'https://example.test/custom-lab-tool-1.0.0.zip',
              sha256: 'a'.repeat(64),
              sizeBytes: 1_048_576,
            },
          },
        },
      ],
    })
    customStoreServer = http.createServer((req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*')
      res.setHeader('Cache-Control', 'no-store')
      if (req.url === '/catalog.json') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(customCatalogJson)
        return
      }
      res.writeHead(404)
      res.end('not found')
    })
    await new Promise(resolve => customStoreServer.listen(customStorePort, '127.0.0.1', resolve))
    const customStoreUrl = `http://127.0.0.1:${customStorePort}/catalog.json`

    await waitForExpression(
      connection,
      `(document.querySelector('[data-testid="store-source-select"]')?.innerText || '').includes('官方商店')`,
      { timeoutMs: 10_000, description: '顶栏默认展示官方商店下拉框' },
    )
    await clickByAriaLabel(connection, '管理商店源')
    await waitForExpression(
      connection,
      `!!document.querySelector('[data-testid="store-sources-dialog"]')`,
      { timeoutMs: 10_000, description: '点击加号弹出商店源管理模态窗' },
    )
    await setInputByAriaLabel(connection, '商店链接', customStoreUrl)
    await setInputByAriaLabel(connection, '商店名称', '实验室自建商店')
    await evaluate(
      connection,
      `document.querySelector('[data-testid="store-source-test-btn"]')?.click()`,
    )
    await waitForExpression(
      connection,
      `(document.querySelector('[data-testid="store-sources-dialog"]')?.innerText || '').includes('连接正常 · 检测到 1 款应用')`,
      { timeoutMs: 10_000, description: '点击测试校验自定义商店链接连通成功' },
    )
    await evaluate(
      connection,
      `document.querySelector('[data-testid="store-source-add-btn"]')?.click()`,
    )
    await waitForExpression(
      connection,
      `!!document.querySelector('[data-testid^="store-source-use-custom-"]')
        && (document.querySelector('[data-testid="store-sources-dialog"]')?.innerText || '').includes('实验室自建商店')`,
      { timeoutMs: 10_000, description: '添加自定义商店后出现在已注册列表' },
    )
    await evaluate(
      connection,
      `document.querySelector('[data-testid^="store-source-use-custom-"]')?.click()`,
    )
    await waitForExpression(
      connection,
      `!!document.querySelector('[data-testid="store-app-card-custom-lab-tool"]')
        && (document.querySelector('[data-testid="store-source-select"]')?.innerText || '').includes('实验室自建商店')`,
      { timeoutMs: 10_000, description: '切换至自定义商店后加载该商店目录' },
    )
    await evaluate(
      connection,
      `document.querySelector('[data-testid^="store-source-delete-custom-"]')?.click()`,
    )
    await waitForExpression(
      connection,
      `!document.querySelector('[data-testid^="store-source-delete-custom-"]')
        && !!document.querySelector('[data-testid="store-app-card-agent-deck"]')
        && (document.querySelector('[data-testid="store-source-select"]')?.innerText || '').includes('官方商店')`,
      { timeoutMs: 10_000, description: '删除当前自定义商店后自动回落官方商店' },
    )
    await clickByAriaLabel(connection, '关闭商店源管理')
    await waitForExpression(
      connection,
      `!document.querySelector('[data-testid="store-sources-dialog"]')`,
      { timeoutMs: 10_000, description: '关闭商店源管理模态窗' },
    )
    await new Promise(resolve => customStoreServer.close(resolve))
    customStoreServer = null
    pass('multi-store sources', 'test + add + switch + delete fallback verified')
    report.steps.push({ step: 'multi-store-sources', status: 'pass' })

    // 宿主定期更新徽章 + 应用更新转圈动效预览链路：
    const previewUrl = `${baseUrl}?previewHostUpdate=1.11.0&previewAppUpdating=browser-direct-demo`
    await navigate(connection, previewUrl, { timeoutMs: 30_000 })
    await waitForExpression(
      connection,
      `!!document.querySelector('[data-testid="host-update-badge"]')
        && (document.querySelector('[data-testid="host-update-badge"]')?.textContent || '').includes('发现新版本 v1.11.0')
        && !!document.querySelector('[data-home-item-id="app:browser-direct-demo"] [data-testid="home-item-updating-ring"]')
        && !document.querySelector('[data-home-item-id="app:browser-direct-ledger"] [data-testid="home-item-updating-ring"]')`,
      { timeoutMs: 15_000, description: '顶部栏新版本胶囊与应用图标更新转圈动效挂载' },
    )
    pass('home updating icon ring', 'app=browser-direct-demo ring visible')
    pass('host update badge mount', 'version=1.11.0')

    await clickByAriaLabel(connection, '发现新版本 v1.11.0，点击前往宿主更新')
    await waitForExpression(
      connection,
      `!!document.querySelector('[data-testid="host-update-panel"]')
        && (document.body.innerText || '').includes('可更新到 v1.11.0')`,
      { timeoutMs: 10_000, description: '点击胶囊主体直达设置-宿主更新面板' },
    )
    pass('host update badge jump', 'opened settings -> host update panel')

    await clickByText(connection, '[role="tab"]', '常规')
    await waitForExpression(
      connection,
      `!!document.querySelector('[data-testid="settings-host-auto-update-card"]')
        && (document.body.innerText || '').includes('自动定期检查宿主更新')`,
      { timeoutMs: 10_000, description: '设置页常规面板展示自动定期检查宿主更新卡片' },
    )
    await clickByAriaLabel(connection, '每 30 分钟')
    await waitForExpression(
      connection,
      `document.querySelector('[aria-label="每 30 分钟"]')?.getAttribute('aria-pressed') === 'true'`,
      { timeoutMs: 10_000, description: '切换宿主更新检查频率为 30 分钟' },
    )
    pass('host update interval switch', 'selected=30m')

    await clickByAriaLabel(connection, '返回')
    await waitForExpression(
      connection,
      `!!document.querySelector('[data-testid="host-update-badge-dismiss"]')`,
      { timeoutMs: 10_000, description: '返回主页后徽章保持可见' },
    )
    await clickByAriaLabel(connection, '忽略版本 v1.11.0')
    await waitForExpression(
      connection,
      `!document.querySelector('[data-testid="host-update-badge"]')
        && !!document.querySelector('input[aria-label=${JSON.stringify(SEARCH_LABEL)}]')`,
      { timeoutMs: 10_000, description: '点击 × 忽略当前版本且不误跳设置' },
    )
    pass('host update badge dismiss', 'dismissed without navigation')
    report.steps.push({ step: 'host-update-badge', status: 'pass', version: '1.11.0' })

    // 壁纸快速切换原子双缓冲实测（零视口跳变防回归）：
    // 用可控闸门暂停第二张壁纸响应，确定性核验加载解码期间可见层绝不提前套用下一张视角，
    // 放行解码完成后原子翻转为新图与新视角。
    const wallpaperPort = session.trackPort(await reserveLoopbackPort())
    const svgA = '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="#3B2F63"/></svg>'
    const svgB = '<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect width="800" height="600" fill="#205C4B"/></svg>'
    let releaseWpB = null
    let wpBRequested = false
    wallpaperServer = http.createServer((req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*')
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('Connection', 'close')
      res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8')
      const parsed = new URL(req.url || '/', `http://127.0.0.1:${wallpaperPort}`)
      const id = parsed.searchParams.get('id')
      if (id === 'wp-b') {
        wpBRequested = true
        const sendB = () => {
          if (res.writableEnded) return
          res.writeHead(200)
          res.end(svgB)
        }
        if (releaseWpB === 'released') sendB()
        else releaseWpB = sendB
        return
      }
      res.writeHead(200)
      res.end(svgA)
    })
    await new Promise(resolve => wallpaperServer.listen(wallpaperPort, '127.0.0.1', resolve))

    const wpPreviewUrl = `${baseUrl}?previewWallpaperBase=${encodeURIComponent(`http://127.0.0.1:${wallpaperPort}`)}`
    await navigate(connection, wpPreviewUrl, { timeoutMs: 30_000 })
    await waitForExpression(
      connection,
      `(() => {
        const img = document.querySelector('[data-wallpaper-role="presented"]')
        if (!img || !img.complete || !(img.getAttribute('src') || '').includes('id=wp-a')) return false
        const cs = window.getComputedStyle(img)
        return cs.objectPosition === '10% 95%' && cs.opacity === '1'
      })()`,
      { timeoutMs: 15_000, description: '壁纸 A 以自身视角 (10% 95%) 加载完成' },
    )

    await clickByAriaLabel(connection, '下一张壁纸')
    await waitForCondition(
      '切换壁纸后收到目标壁纸 wp-b 的网络请求',
      () => wpBRequested,
      { timeoutMs: 10_000, intervalMs: 25 },
    )
    await waitForExpression(
      connection,
      `(() => {
        const presented = document.querySelector('[data-wallpaper-role="presented"]')
        const staging = document.querySelector('[data-wallpaper-role="staging"]')
        if (!presented || !staging) return false
        const pStyle = window.getComputedStyle(presented)
        const sStyle = window.getComputedStyle(staging)
        return (presented.getAttribute('src') || '').includes('id=wp-a')
          && pStyle.objectPosition === '10% 95%'
          && pStyle.opacity === '1'
          && (staging.getAttribute('src') || '').includes('id=wp-b')
          && sStyle.objectPosition === '85% 5%'
          && sStyle.opacity === '0'
      })()`,
      { timeoutMs: 10_000, description: '壁纸 B 解码期间可见层锁死壁纸 A 原视角不跳变，隐藏层以 B 视角预加载' },
    )
    if (typeof releaseWpB === 'function') releaseWpB()
    releaseWpB = 'released'

    await waitForExpression(
      connection,
      `(() => {
        const staging = document.querySelector('[data-wallpaper-role="staging"]')
        const presented = document.querySelector('[data-wallpaper-role="presented"]')
        if (staging || !presented) return false
        const pStyle = window.getComputedStyle(presented)
        return (presented.getAttribute('src') || '').includes('id=wp-b')
          && pStyle.objectPosition === '85% 5%'
          && pStyle.opacity === '1'
      })()`,
      { timeoutMs: 10_000, description: '壁纸 B 解码完成后原子翻转为 B 图与 B 视角 (85% 5%)' },
    )
    pass('wallpaper atomic double-buffer switch', 'zero view jump during decode + atomic flip verified')
    report.steps.push({ step: 'wallpaper-atomic-switch', status: 'pass' })

    // 顶部栏快速连点按钮防误触发最大化实测（真实 CDP 鼠标点击）：
    // 1. 连点会短暂禁用的「下一张壁纸」与贴顶边沿绝不触发最大化/拖拽；
    // 2. 连点会立刻卸载切换顶栏的「应用商店」与「返回」绝不触发最大化/拖拽；
    // 3. 空白标题栏正中正常单击拖拽与连续双击最大化保持可用。
    const dispatchMouseClick = async (x, y, clickCount) => {
      await connection.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 })
      await connection.send('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x,
        y,
        button: 'left',
        buttons: 1,
        clickCount,
      })
      await connection.send('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x,
        y,
        button: 'left',
        buttons: 0,
        clickCount,
      })
    }
    const readWindowMetrics = async () => evaluate(
      connection,
      `(() => {
        const m = window.__FW_BROWSER_DIRECT_WINDOW_METRICS__ || { startDraggingCount: 0, toggleMaximizeCount: 0 }
        return { startDraggingCount: Number(m.startDraggingCount || 0), toggleMaximizeCount: Number(m.toggleMaximizeCount || 0) }
      })()`,
    )
    const rectCenterOf = async (selector) => evaluate(
      connection,
      `(() => {
        const el = document.querySelector(${JSON.stringify(selector)})
        if (!el) return null
        const r = el.getBoundingClientRect()
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, top: r.top, left: r.left, width: r.width, height: r.height }
      })()`,
    )

    await evaluate(
      connection,
      `window.__FW_BROWSER_DIRECT_WINDOW_METRICS__ = { startDraggingCount: 0, toggleMaximizeCount: 0 }`,
    )

    const nextWpRect = await rectCenterOf('[aria-label="下一张壁纸"]')
    if (!nextWpRect) throw new VerificationError('未找到顶部栏「下一张壁纸」按钮')
    await dispatchMouseClick(nextWpRect.x, nextWpRect.y, 1)
    await dispatchMouseClick(nextWpRect.x, nextWpRect.y, 2)
    await dispatchMouseClick(nextWpRect.x, 2, 1)
    await dispatchMouseClick(nextWpRect.x, 2, 2)
    const afterRapidWallpaper = await readWindowMetrics()
    if (afterRapidWallpaper.toggleMaximizeCount !== 0 || afterRapidWallpaper.startDraggingCount !== 0) {
      throw new VerificationError(`连点壁纸按钮误触发窗口手势：${JSON.stringify(afterRapidWallpaper)}`)
    }

    const storeBtnRect = await rectCenterOf('[data-testid="titlebar-store-btn"]')
    if (!storeBtnRect) throw new VerificationError('未找到顶部栏「应用商店」按钮')
    await dispatchMouseClick(storeBtnRect.x, storeBtnRect.y, 1)
    await waitForExpression(
      connection,
      `!!document.querySelector('[data-testid="store-source-switcher"]')`,
      { timeoutMs: 10_000, description: '首击应用商店按钮切入商店页' },
    )
    // 同坐标紧接着发送第二次点击（此时原按钮已卸载，落在新页 HostPageHeader 空白处）
    await dispatchMouseClick(storeBtnRect.x, storeBtnRect.y, 2)
    const afterRapidStore = await readWindowMetrics()
    if (afterRapidStore.toggleMaximizeCount !== 0 || afterRapidStore.startDraggingCount !== 0) {
      throw new VerificationError(`连点「应用商店」切页后误触发窗口手势：${JSON.stringify(afterRapidStore)}`)
    }

    const backBtnRect = await rectCenterOf('[aria-label="返回"]')
    if (!backBtnRect) throw new VerificationError('未找到商店页顶部栏「返回」按钮')
    await dispatchMouseClick(backBtnRect.x, backBtnRect.y, 1)
    await waitForExpression(
      connection,
      `!!document.querySelector('input[aria-label=${JSON.stringify(SEARCH_LABEL)}]')`,
      { timeoutMs: 10_000, description: '首击返回按钮切回主页' },
    )
    // 同坐标紧接着发送第二次点击（此时返回按钮已卸载，落在主页 TitleBar 左上空白处）
    await dispatchMouseClick(backBtnRect.x, backBtnRect.y, 2)
    const afterRapidBack = await readWindowMetrics()
    if (afterRapidBack.toggleMaximizeCount !== 0 || afterRapidBack.startDraggingCount !== 0) {
      throw new VerificationError(`连点「返回」切回主页后误触发窗口手势：${JSON.stringify(afterRapidBack)}`)
    }

    const blankTitlebarRect = await rectCenterOf('[data-titlebar-drag-surface="true"]')
    if (!blankTitlebarRect) throw new VerificationError('未找到顶部栏拖拽面')
    await dispatchMouseClick(blankTitlebarRect.x, blankTitlebarRect.y, 1)
    const afterBlankSingle = await readWindowMetrics()
    if (afterBlankSingle.startDraggingCount !== 1 || afterBlankSingle.toggleMaximizeCount !== 0) {
      throw new VerificationError(`空白标题栏单击未正常触发拖拽：${JSON.stringify(afterBlankSingle)}`)
    }
    await dispatchMouseClick(blankTitlebarRect.x, blankTitlebarRect.y, 2)
    const afterBlankDouble = await readWindowMetrics()
    if (afterBlankDouble.toggleMaximizeCount !== 1) {
      throw new VerificationError(`空白标题栏真实双击未触发最大化：${JSON.stringify(afterBlankDouble)}`)
    }
    pass('titlebar rapid-click maximize guard', 'rapid button clicks blocked; blank drag & double-click intact')
    report.steps.push({ step: 'titlebar-rapid-click-guard', status: 'pass' })
    wallpaperServer.closeAllConnections?.()
    await new Promise(resolve => wallpaperServer.close(resolve))
    wallpaperServer = null

    report.consoleErrors = diagnostics.consoleErrors.slice()
    report.consoleWarnings = diagnostics.consoleWarnings.slice()
    report.pageErrors = diagnostics.pageErrors.slice()
    if (report.consoleErrors.length > 0) {
      throw new VerificationError(`存在 console.error：\n${report.consoleErrors.join('\n')}`)
    }
    if (report.pageErrors.length > 0) {
      throw new VerificationError(`存在未捕获 pageerror：\n${JSON.stringify(report.pageErrors, null, 2)}`)
    }
    pass('console cleanliness', `console.error=0 pageerror=0 warning=${report.consoleWarnings.length}`)

    diagnostics.dispose()
    diagnostics = null
    connection.close()
    connection = null
    await browser.close()
    browser = null

    await session.stopAll()
    await session.assertTrackedPortsClosed()
    pass('port closed', `port=${port}`)

    session.assertSentinelClean('verify-ui-light')
    pass('sentinel home clean', 'HOME/XDG/USERPROFILE/APPDATA/LOCALAPPDATA empty')

    session.assertWorkspaceClean('verify-ui-light')
    pass('source tree untouched', 'git status identical')

    report.finishedAt = new Date().toISOString()
    report.durationMs = Date.now() - startedAt
    const evidencePath = writeEvidence(session.evidenceDir, 'ui-light-report.json', report)
    if (evidencePath) pass('evidence written', evidencePath)

    console.log(`ALL PASS | verify-ui-light | 总耗时 ${formatDuration(startedAt)}`)
  } catch (error) {
    keepOnFailure = true
    report.finishedAt = new Date().toISOString()
    report.error = String(error?.message || error)
    if (diagnostics) {
      report.consoleErrors = diagnostics.consoleErrors.slice()
      report.consoleWarnings = diagnostics.consoleWarnings.slice()
      report.pageErrors = diagnostics.pageErrors.slice()
    }
    writeEvidence(session.evidenceDir, 'ui-light-report.json', report)
    throw error
  } finally {
    diagnostics?.dispose()
    connection?.close()
    if (customStoreServer) await new Promise(resolve => customStoreServer.close(resolve))
    if (wallpaperServer) {
      wallpaperServer.closeAllConnections?.()
      await new Promise(resolve => wallpaperServer.close(resolve))
    }
    if (browser) await browser.close()
    await session.close({ keepDir: keepOnFailure, verifyPorts: false })
  }
}

const isDirectRun = process.argv[1] !== undefined
  && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url

if (isDirectRun) {
  let options
  try {
    options = parseArgs(process.argv.slice(2))
  } catch (error) {
    fail('verify-ui-light', error)
    process.exitCode = 2
  }
  if (options?.help) {
    console.log('用法：node run.mjs [-h|--help]')
  } else if (options) {
    runVerification(Date.now()).catch((error) => {
      fail('verify-ui-light', error)
      process.exitCode = 1
    })
  }
}

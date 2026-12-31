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
    if (await countBySelector(connection, '[aria-label="能力登记簿"], [data-home-item-id^="app-capability:"], [aria-label="导入插件"]')) {
      throw new VerificationError('主页仍显示已退役的宿主能力消费或导入插件入口')
    }
    pass('home app entries', `items=${initialItems}`)
    report.steps.push({ step: 'home-entries', status: 'pass', items: initialItems })

    // 验证 Muuri V5 真拖拽闭环：拖拽换序 -> 取消恢复原序 -> 再次拖拽保存 -> 刷新后仍保持新顺序。
    const readHomeItemIds = () =>
      evaluate(
        connection,
        `Array.from(document.querySelectorAll('[data-home-item-id]')).map(el => el.getAttribute('data-home-item-id'))`,
      )
    const waitMuuriReady = () =>
      waitForExpression(
        connection,
        `(() => {
          const grid = document.querySelector('[data-testid="home-muuri-sortable-grid"].muuri')
          if (!grid) return false
          const nodes = Array.from(grid.querySelectorAll('.fw-muuri-item.muuri-item-shown'))
          if (nodes.length !== ${initialItems}) return false
          // Muuri 首次 layout() 异步派发；必须等所有条目脱离 (0,0) 重叠态并落位到独立槽位后再开始真实拖拽。
          const rects = nodes.map(el => el.getBoundingClientRect())
          if (rects.some(rect => rect.width <= 0 || rect.height <= 0)) return false
          return rects.every((rect, idx) => idx === 0 || rect.top >= rects[idx - 1].top + rects[idx - 1].height * 0.8)
        })()`,
        { timeoutMs: 10_000, description: 'Muuri 拖拽网格初始化并完成首帧落位' },
      )
    const dragFirstBelowLast = async (firstId, secondId, lastId) => {
      const gridSel = '[data-testid="home-muuri-sortable-grid"]'
      await dragBetweenSelectors(
        connection,
        `${gridSel} [data-home-item-id=${JSON.stringify(firstId)}]`,
        `${gridSel} [data-home-item-id=${JSON.stringify(lastId)}]`,
      )
      await waitForExpression(
        connection,
        `(() => {
          if (document.querySelector('.muuri-item-dragging, .muuri-item-releasing')) return false
          const a = document.querySelector(${JSON.stringify(`${gridSel} [data-home-item-id=${JSON.stringify(firstId)}]`)})
          const b = document.querySelector(${JSON.stringify(`${gridSel} [data-home-item-id=${JSON.stringify(secondId)}]`)})
          if (!a || !b) return false
          return a.getBoundingClientRect().top > b.getBoundingClientRect().top
        })()`,
        { timeoutMs: 10_000, description: 'Muuri 真实拖拽落位并改变条目视觉位置' },
      )
    }

    const initialOrder = await readHomeItemIds()
    await clickByAriaLabel(connection, '拖拽排序模式')
    await waitMuuriReady()
    await dragFirstBelowLast(initialOrder[0], initialOrder[1], initialOrder[initialOrder.length - 1])
    await clickByAriaLabel(connection, '取消排序')
    await waitForExpression(
      connection,
      `!document.querySelector('[data-testid="home-muuri-sortable-grid"]')
        && document.querySelectorAll('[data-home-item-id]').length === ${initialItems}`,
      { timeoutMs: 10_000, description: '取消排序并回到主页列表' },
    )
    const orderAfterCancel = await readHomeItemIds()
    if (JSON.stringify(orderAfterCancel) !== JSON.stringify(initialOrder)) {
      throw new VerificationError(
        `取消排序后顺序被意外篡改：expected=${JSON.stringify(initialOrder)} actual=${JSON.stringify(orderAfterCancel)}`,
      )
    }

    await clickByAriaLabel(connection, '拖拽排序模式')
    await waitMuuriReady()
    await dragFirstBelowLast(initialOrder[0], initialOrder[1], initialOrder[initialOrder.length - 1])
    await clickByAriaLabel(connection, '保存排序')
    await waitForExpression(
      connection,
      `!document.querySelector('[data-testid="home-muuri-sortable-grid"]')
        && document.querySelectorAll('[data-home-item-id]').length === ${initialItems}`,
      { timeoutMs: 10_000, description: '保存 Muuri 排序并回到主页列表' },
    )
    const savedOrder = await readHomeItemIds()
    if (
      savedOrder.length !== initialOrder.length
      || JSON.stringify([...savedOrder].sort()) !== JSON.stringify([...initialOrder].sort())
      || savedOrder[0] === initialOrder[0]
    ) {
      throw new VerificationError(
        `保存 Muuri 拖拽排序后未生效：before=${JSON.stringify(initialOrder)} after=${JSON.stringify(savedOrder)}`,
      )
    }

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
    const orderAfterRefresh = await readHomeItemIds()
    if (JSON.stringify(orderAfterRefresh) !== JSON.stringify(savedOrder)) {
      throw new VerificationError(
        `刷新主页后保存的 Muuri 排序丢失：expected=${JSON.stringify(savedOrder)} actual=${JSON.stringify(orderAfterRefresh)}`,
      )
    }

    // 切换列表 -> 网格 -> 图标 -> 列表布局，校验排序不丢失且零报错。
    for (const nextLabel of ['切换为网格布局', '切换为图标布局', '切换为列表布局']) {
      await clickByAriaLabel(connection, nextLabel)
      const orderInLayout = await readHomeItemIds()
      if (JSON.stringify(orderInLayout) !== JSON.stringify(savedOrder)) {
        throw new VerificationError(
          `执行「${nextLabel}」后排序漂移：expected=${JSON.stringify(savedOrder)} actual=${JSON.stringify(orderInLayout)}`,
        )
      }
    }

    // 带着搜索词进入拖拽排序模式后按 Escape 取消：应自动退出排序并恢复原搜索词。
    await setInputByAriaLabel(connection, SEARCH_LABEL, 'ledger')
    await waitForExpression(
      connection,
      `document.querySelectorAll('[data-home-item-id]').length === 1`,
      { timeoutMs: 10_000, description: '排序前设置搜索过滤' },
    )
    await clickByAriaLabel(connection, '拖拽排序模式')
    await waitMuuriReady()
    await connection.send('Input.dispatchKeyEvent', {
      type: 'keyDown',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27,
      nativeVirtualKeyCode: 27,
    })
    await connection.send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key: 'Escape',
      code: 'Escape',
      windowsVirtualKeyCode: 27,
      nativeVirtualKeyCode: 27,
    })
    await waitForExpression(
      connection,
      `!document.querySelector('[data-testid="home-muuri-sortable-grid"]')
        && document.querySelector('input[aria-label=${JSON.stringify(SEARCH_LABEL)}]')?.value === 'ledger'
        && document.querySelectorAll('[data-home-item-id]').length === 1`,
      { timeoutMs: 10_000, description: 'Escape 取消排序并恢复搜索词' },
    )
    await setInputByAriaLabel(connection, SEARCH_LABEL, '')
    await waitForExpression(connection, `document.querySelectorAll('[data-home-item-id]').length === ${initialItems}`, {
      timeoutMs: 10_000,
      description: '清空排序验证后的搜索词',
    })
    pass('home muuri drag-reorder', `${initialOrder[0]} -> moved; cancel+save+refresh+layout+escape verified`)
    report.steps.push({ step: 'home-muuri-reorder', status: 'pass', before: initialOrder, after: savedOrder })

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

    // 宿主定期更新徽章预览链路：验证左侧醒目胶囊展示、点击跳转宿主更新、频率切换与 × 独立忽略。
    const previewUrl = `${baseUrl}?previewHostUpdate=1.11.0`
    await navigate(connection, previewUrl, { timeoutMs: 30_000 })
    await waitForExpression(
      connection,
      `!!document.querySelector('[data-testid="host-update-badge"]')
        && (document.querySelector('[data-testid="host-update-badge"]')?.textContent || '').includes('发现新版本 v1.11.0')`,
      { timeoutMs: 15_000, description: '顶部栏左侧显示新版本胶囊徽章' },
    )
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

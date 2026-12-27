/**
 * 服务发现验收辅助原语：轮询等待、fwin/宿主 HTTP 驱动、CDP 主页点击与 toast 捕获。
 * 纯 Node ESM，零第三方依赖。
 */
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import process from 'node:process'
import { spawnSync } from 'node:child_process'
import {
  attachPageTarget,
  evaluate,
  listPageTargets,
  waitForExpression,
} from '../../../common/host-harness/cdp.mjs'
import { VerificationError } from '../../../common/host-harness/runtime.mjs'

export function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export async function waitFor(check, { timeoutMs = 15_000, intervalMs = 100, description = '条件' } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const value = await check()
    if (value) return value
    await sleep(intervalMs)
  }
  throw new VerificationError(`等待超时（${timeoutMs}ms）：${description}`)
}

export function reserveLoopbackPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      server.close(err => (err ? reject(err) : resolve(port)))
    })
  })
}

export function runFwDev(binaryPath, port, args) {
  const result = spawnSync(binaryPath, ['--port', String(port), ...args], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 20_000,
  })
  if (result.error) throw new VerificationError(`无法执行 fw-dev：${result.error.message}`)
  return {
    status: result.status,
    stdout: String(result.stdout || ''),
    stderr: String(result.stderr || ''),
  }
}

export async function postHostAction(devConsolePort, action, target = '') {
  const res = await fetch(`http://127.0.0.1:${devConsolePort}/actions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, target }),
  })
  const json = await res.json()
  return { status: res.status, body: json }
}

export function assertCondition(cond, message) {
  if (!cond) throw new VerificationError(message)
}

export async function driveConsumer(driverPort, payload) {
  const res = await fetch(`http://127.0.0.1:${driverPort}/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  return res.json()
}

export function collectFilesRecursive(dir) {
  const out = []
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...collectFilesRecursive(full))
    else out.push(full)
  }
  return out
}

export function killTree(pid) {
  if (!pid) return
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true })
  } else {
    try { process.kill(pid, 'SIGKILL') } catch {}
  }
}

export async function findHostMainCdpConnection(cdpPort, { timeoutMs = 20_000 } = {}) {
  const deadline = Date.now() + timeoutMs
  let lastError = null
  while (Date.now() < deadline) {
    let targets = []
    try {
      targets = await listPageTargets(cdpPort, { timeoutMs: 2_000 })
    } catch (error) {
      lastError = error
    }
    for (const target of targets) {
      let connection = null
      try {
        connection = await attachPageTarget(target)
        await waitForExpression(
          connection,
          `document.readyState === 'complete' && !!document.querySelector('input[aria-label="搜索应用或插件"]')`,
          { timeoutMs: 4_000, intervalMs: 100, description: '宿主主页挂载' },
        )
        return { target, connection }
      } catch (error) {
        lastError = error
        connection?.close()
      }
    }
    await sleep(250)
  }
  throw new VerificationError(`连接宿主主界面 CDP 超时${lastError ? `：${lastError.message}` : ''}`)
}

export async function installToastCapture(connection) {
  await evaluate(connection, `(() => {
    window.__fwCapturedToasts = []
    const recordAlerts = () => {
      for (const el of document.querySelectorAll('[role="alert"]')) {
        const text = (el.textContent || '').trim()
        if (text && window.__fwCapturedToasts[window.__fwCapturedToasts.length - 1] !== text) {
          window.__fwCapturedToasts.push(text)
        }
      }
    }
    if (window.__fwToastObserver) window.__fwToastObserver.disconnect()
    window.__fwToastObserver = new MutationObserver(recordAlerts)
    window.__fwToastObserver.observe(document.body, { childList: true, subtree: true, characterData: true })
    recordAlerts()
  })()`)
}

export async function clearCapturedToasts(connection) {
  await evaluate(connection, `(() => { window.__fwCapturedToasts = [] })()`)
}

export async function clickHomeListItem(connection, pluginId) {
  const clicked = await evaluate(connection, `(() => {
    const el = document.querySelector('[data-plugin-id=' + ${JSON.stringify(JSON.stringify(pluginId))} + ']')
    if (!el) return false
    el.scrollIntoView({ block: 'center' })
    const rect = el.getBoundingClientRect()
    const x = Math.round(rect.left + Math.max(rect.width / 2, 1))
    const y = Math.round(rect.top + Math.max(rect.height / 2, 1))
    const init = {
      bubbles: true, cancelable: true, composed: true,
      isPrimary: true, pointerType: 'mouse', pointerId: 1,
      button: 0, clientX: x, clientY: y,
    }
    el.dispatchEvent(new PointerEvent('pointerdown', { ...init, buttons: 1 }))
    el.dispatchEvent(new PointerEvent('pointerup', { ...init, buttons: 0 }))
    return true
  })()`)
  assertCondition(clicked === true, `未能在宿主主页找到并点击条目：${pluginId}`)
}

export async function waitForCapturedToast(connection, description, { timeoutMs = 4_000 } = {}) {
  return waitFor(async () => {
    const toasts = await evaluate(connection, 'window.__fwCapturedToasts || []')
    return Array.isArray(toasts) && toasts.length > 0 ? toasts[toasts.length - 1] : null
  }, { timeoutMs, intervalMs: 50, description })
}

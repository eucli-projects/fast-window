/**
 * 路径切换冲突回归（桌面类/服务类）、真实主页 WebView2 CDP 点击提示回归、
 * A08 双宿主多实例隔离与 A06 连接机密零落盘校验。
 * 纯 Node ESM，零第三方依赖。
 */
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { spawn } from 'node:child_process'
import { collectDiagnostics, waitForExpression } from '../../../common/host-harness/cdp.mjs'
import { waitForPortClosed } from '../../../common/host-harness/process-probe.mjs'
import { pass } from '../../../common/host-harness/runtime.mjs'
import {
  assertCondition,
  clearCapturedToasts,
  clickHomeListItem,
  collectFilesRecursive,
  driveConsumer,
  findHostMainCdpConnection,
  installToastCapture,
  killTree,
  postHostAction,
  reserveLoopbackPort,
  runFwDev,
  sleep,
  waitFor,
  waitForCapturedToast,
} from './helpers.mjs'
import { consumerAppScript, createSimApp, providerAppScript } from './sim-apps.mjs'

export async function verifyPathSwitchRegressions({
  cdpPortA,
  devConsolePortA,
  fwDevBinary,
  consumerA,
  pathSwitchV1Stats,
  pathSwitchV2,
  serviceSwitchV2,
}) {
  // -------- 回归 2：同 appId 旧程序运行中改注册路径到新程序，严禁向旧进程索取连接 --------
  const connV1BeforeSwitch = await waitFor(async () => {
    const r = await driveConsumer(consumerA.driverPort, {
      op: 'host-fetch',
      method: 'POST',
      path: '/services/connect',
      body: { appId: 'sim-path-switch', protocol: 'text-selection.actions', version: '1.0.0' },
    })
    return r.status === 200 ? r : null
  }, { timeoutMs: 10_000, intervalMs: 150, description: 'sim-path-switch V1 就绪并可连接' })
  assertCondition(connV1BeforeSwitch.json?.connection?.variant === 'v1', `切换前应命中 V1：${JSON.stringify(connV1BeforeSwitch)}`)
  const v1CallsBeforeSwitch = JSON.parse(fs.readFileSync(pathSwitchV1Stats, 'utf8')).length

  // 在 V1 仍在运行的状态下，将同一 appId 改注册为 V2 路径
  const reRegV2 = runFwDev(fwDevBinary, devConsolePortA, ['register', pathSwitchV2.exePath])
  assertCondition(reRegV2.status === 0, `改注册 sim-path-switch 到 V2 失败：${reRegV2.stdout}\n${reRegV2.stderr}`)

  // 发现接口应立即看到 V2 的声明（1.0.0 + 2.0.0）
  const discAfterSwitch = await driveConsumer(consumerA.driverPort, {
    op: 'host-fetch',
    method: 'GET',
    path: '/services?protocol=text-selection.actions',
  })
  const switchedProvider = discAfterSwitch.json?.providers?.find(p => p.appId === 'sim-path-switch')
  assertCondition(
    switchedProvider && JSON.stringify(switchedProvider.versions) === JSON.stringify(['1.0.0', '2.0.0']),
    `改注册路径后发现应反映 V2 声明：${JSON.stringify(switchedProvider)}`,
  )

  // 连接 V2（无论 1.0.0 还是 2.0.0）必须报 503 FW_HOST_APP_NOT_RUNNING，且 V1 不得再收到任何控制请求
  for (const ver of ['1.0.0', '2.0.0']) {
    const connAfterSwitch = await driveConsumer(consumerA.driverPort, {
      op: 'host-fetch',
      method: 'POST',
      path: '/services/connect',
      body: { appId: 'sim-path-switch', protocol: 'text-selection.actions', version: ver },
    })
    assertCondition(
      connAfterSwitch.status === 503 && connAfterSwitch.json?.error?.code === 'FW_HOST_APP_NOT_RUNNING',
      `同 ID 旧程序运行中切换路径后，连接 ${ver} 必须报 503 APP_NOT_RUNNING：${JSON.stringify(connAfterSwitch)}`,
    )
  }
  const v1CallsAfterSwitch = JSON.parse(fs.readFileSync(pathSwitchV1Stats, 'utf8')).length
  assertCondition(
    v1CallsAfterSwitch === v1CallsBeforeSwitch,
    `切换路径后宿主不得向旧 V1 进程发控制请求：before=${v1CallsBeforeSwitch} after=${v1CallsAfterSwitch}`,
  )

  // 普通启动不得擅自关闭或强杀仍在运行的旧程序（即使旧程序明确拒绝关闭，也必须即时报冲突且零 close 调用）
  const v1Conn = connV1BeforeSwitch.json.connection
  const v1StatusBeforeStart = await postHostAction(devConsolePortA, 'status', 'sim-path-switch')
  const v1HostPid = v1StatusBeforeStart.body?.results?.[0]?.pid
  assertCondition(
    v1StatusBeforeStart.body?.results?.[0]?.running === true && Number.isInteger(v1HostPid),
    `切换前宿主应追踪到 V1 受管进程：${JSON.stringify(v1StatusBeforeStart)}`,
  )
  const startConflictStarted = Date.now()
  const startConflict = await postHostAction(devConsolePortA, 'start', 'sim-path-switch')
  const startConflictElapsed = Date.now() - startConflictStarted
  const startConflictResult = startConflict.body?.results?.[0]
  assertCondition(
    startConflict.status === 200
      && startConflictResult?.state === 'failed'
      && String(startConflictResult?.message || '').includes('不一致')
      && String(startConflictResult?.message || '').includes('停止或重启'),
    `路径不一致时普通启动必须明确反馈冲突，实际：${JSON.stringify(startConflict)}`,
  )
  assertCondition(
    startConflictElapsed < 1000,
    `普通启动遇路径冲突应即时返回，不得等待关闭超时：${startConflictElapsed}ms`,
  )
  const v1StatsAfterStart = JSON.parse(fs.readFileSync(pathSwitchV1Stats, 'utf8'))
  assertCondition(
    v1StatsAfterStart.filter(s => s.kind === 'close').length === 0,
    `普通启动绝不得向旧进程发送 close 指令：${JSON.stringify(v1StatsAfterStart)}`,
  )
  const v1StatusAfterStart = await postHostAction(devConsolePortA, 'status', 'sim-path-switch')
  assertCondition(
    v1StatusAfterStart.body?.results?.[0]?.running === true
      && v1StatusAfterStart.body?.results?.[0]?.pid === v1HostPid,
    `普通启动遇冲突后旧进程必须继续存活：${JSON.stringify(v1StatusAfterStart)}`,
  )
  const v1StillServing = await driveConsumer(consumerA.driverPort, {
    op: 'direct-call',
    url: `${v1Conn.baseUrl}/business/add`,
    bearer: v1Conn.auth.token,
    body: { text: 'v1-still-alive' },
  })
  assertCondition(
    v1StillServing.status === 200 && v1StillServing.json?.pid === v1Conn.pid,
    `普通启动遇冲突后旧进程业务端口应仍可响应：${JSON.stringify(v1StillServing)}`,
  )

  // 路径不一致时通过 fwin 实时查询快捷命令（即使带 --wake）同样必须拒绝冲突且不得关闭旧进程
  const liveShortcutConflict = runFwDev(fwDevBinary, devConsolePortA, ['app', 'shortcut', 'list', 'sim-path-switch', '--live', '--wake', '--json'])
  assertCondition(
    liveShortcutConflict.status !== 0 && (liveShortcutConflict.stdout + liveShortcutConflict.stderr).includes('不一致'),
    `路径冲突时 fwin app shortcut list --live --wake 必须拒绝冲突：${liveShortcutConflict.stdout}\n${liveShortcutConflict.stderr}`,
  )
  const v1StatsAfterShortcutLive = JSON.parse(fs.readFileSync(pathSwitchV1Stats, 'utf8'))
  assertCondition(
    v1StatsAfterShortcutLive.filter(s => s.kind === 'close').length === 0,
    `快捷命令实时查询遇冲突绝不得关闭旧进程：${JSON.stringify(v1StatsAfterShortcutLive)}`,
  )

  // 新注册应用默认空快捷图标（任务 203 语义保留）；显式通过 fwin 登记快捷入口后再验证真实主页双入口点击提示
  const beforeShortcutSet = runFwDev(fwDevBinary, devConsolePortA, ['app', 'shortcut', 'list', 'sim-path-switch', '--json'])
  assertCondition(beforeShortcutSet.status === 0, `读取 sim-path-switch 快捷命令失败：${beforeShortcutSet.stdout}`)
  const beforeShortcutJson = JSON.parse(beforeShortcutSet.stdout)
  assertCondition(
    Array.isArray(beforeShortcutJson?.data?.registered) && beforeShortcutJson.data.registered.length === 0,
    `新应用注册默认应保持空快捷图标：${beforeShortcutSet.stdout}`,
  )
  const setShortcutRes = runFwDev(fwDevBinary, devConsolePortA, [
    'app', 'shortcut', 'set', 'sim-path-switch', '--id', 'open', '--title', '打开路径切换 V2', '--json',
  ])
  assertCondition(
    setShortcutRes.status === 0,
    `fwin app shortcut set 登记快捷入口失败：${setShortcutRes.stdout}\n${setShortcutRes.stderr}`,
  )

  // 真实宿主主页点击回归：点击普通桌面应用与点击快捷入口均须弹出冲突提示，且不得关闭旧进程
  const attachedMain = await findHostMainCdpConnection(cdpPortA)
  const mainCdp = attachedMain.connection
  const mainDiagnostics = collectDiagnostics(mainCdp)
  try {
    await waitForExpression(
      mainCdp,
      `!!document.querySelector('[data-home-item-id="app:sim-path-switch"]')
        && !!document.querySelector('[data-home-item-id="app-shortcut:sim-path-switch:open"]')`,
      { timeoutMs: 10_000, intervalMs: 100, description: '主页出现路径切换应用及其快捷入口' },
    )
    await installToastCapture(mainCdp)

    await clearCapturedToasts(mainCdp)
    await clickHomeListItem(mainCdp, 'app-shortcut:sim-path-switch:open')
    const shortcutToast = await waitForCapturedToast(mainCdp, '主页点击快捷入口弹出路径冲突提示')
    assertCondition(
      shortcutToast.includes('不一致') && shortcutToast.includes('停止或重启'),
      `主页点击快捷入口提示文案不符：${shortcutToast}`,
    )

    await sleep(1100)
    await clearCapturedToasts(mainCdp)
    await clickHomeListItem(mainCdp, 'app:sim-path-switch')
    const appToast = await waitForCapturedToast(mainCdp, '主页点击普通桌面应用弹出路径冲突提示')
    assertCondition(
      appToast.includes('不一致') && appToast.includes('停止或重启'),
      `主页点击普通桌面应用提示文案不符：${appToast}`,
    )

    const v1StatsAfterUiClick = JSON.parse(fs.readFileSync(pathSwitchV1Stats, 'utf8'))
    assertCondition(
      v1StatsAfterUiClick.filter(s => s.kind === 'close').length === 0,
      `主页点击遇路径冲突后不得向旧进程发 close：${JSON.stringify(v1StatsAfterUiClick)}`,
    )
    const v1StatusAfterUiClick = await postHostAction(devConsolePortA, 'status', 'sim-path-switch')
    assertCondition(
      v1StatusAfterUiClick.body?.results?.[0]?.running === true
        && v1StatusAfterUiClick.body?.results?.[0]?.pid === v1HostPid,
      `主页点击遇冲突后旧进程必须继续存活：${JSON.stringify(v1StatusAfterUiClick)}`,
    )
    assertCondition(
      mainDiagnostics.pageErrors.length === 0 && mainDiagnostics.consoleErrors.length === 0,
      `主页点击回归出现前端异常：errors=${JSON.stringify(mainDiagnostics.consoleErrors)} pageErrors=${JSON.stringify(mainDiagnostics.pageErrors)}`,
    )
    pass('real home click shows conflict toast for both app and shortcut', 'verified via WebView2 CDP')
  } finally {
    mainDiagnostics.dispose()
    mainCdp.close()
  }

  // 显式执行 restart 保留原有语义（优雅关闭遭拒后按既定 2.5s 兜底强杀旧进程，再拉起新 V2）
  const restartToV2 = await postHostAction(devConsolePortA, 'restart', 'sim-path-switch')
  assertCondition(
    restartToV2.status === 200
      && restartToV2.body?.ok === true
      && restartToV2.body?.results?.[0]?.method === 'killed',
    `显式 restart 应保留旧程序拒关后的兜底强杀并切至新目标语义：${JSON.stringify(restartToV2)}`,
  )
  const v1StatsAfterRestart = JSON.parse(fs.readFileSync(pathSwitchV1Stats, 'utf8'))
  assertCondition(
    v1StatsAfterRestart.filter(s => s.kind === 'close').length === 1,
    `显式 restart 应先尝试优雅 close 一次：${JSON.stringify(v1StatsAfterRestart)}`,
  )
  const v1DeadAfterRestart = await driveConsumer(consumerA.driverPort, {
    op: 'direct-call',
    url: `${v1Conn.baseUrl}/business/add`,
    bearer: v1Conn.auth.token,
    body: { text: 'should-be-dead' },
  })
  assertCondition(v1DeadAfterRestart.error, '显式 restart 后旧 V1 进程应已结束')

  const connV2AfterRestart = await waitFor(async () => {
    const r = await driveConsumer(consumerA.driverPort, {
      op: 'host-fetch',
      method: 'POST',
      path: '/services/connect',
      body: { appId: 'sim-path-switch', protocol: 'text-selection.actions', version: '1.0.0' },
    })
    return r.status === 200 ? r : null
  }, { timeoutMs: 10_000, intervalMs: 150, description: 'sim-path-switch 显式 restart 后 V2 就绪并可连接' })
  assertCondition(
    connV2AfterRestart.json?.connection?.variant === 'v2'
      && connV2AfterRestart.json?.connection?.pid !== v1Conn.pid,
    `显式 restart 后应连接到 V2 进程：${JSON.stringify(connV2AfterRestart)}`,
  )

  const killV2 = await postHostAction(devConsolePortA, 'forceStop', 'sim-path-switch')
  assertCondition(
    killV2.status === 200 && killV2.body?.ok === true && killV2.body?.results?.[0]?.method === 'killed',
    `显式强制停止 V2 失败：${JSON.stringify(killV2)}`,
  )
  const startV2Clean = await postHostAction(devConsolePortA, 'start', 'sim-path-switch')
  assertCondition(startV2Clean.status === 200 && startV2Clean.body?.ok === true, `停止后普通启动 V2 失败：${JSON.stringify(startV2Clean)}`)
  pass('desktop path-conflict refusal & explicit stop/restart preserved', `v1Pid=${v1Conn.pid} v2Pid=${connV2AfterRestart.json.connection.pid}`)

  // -------- 回归 3：服务类应用同 appId 改注册路径，与桌面应用保持一致的冲突拒绝与显式停启语义 --------
  const svcV1Status = await waitFor(async () => {
    const st = await postHostAction(devConsolePortA, 'status', 'sim-service-switch')
    const item = st.body?.results?.[0]
    return item?.running === true && item?.phase === 'ready' ? item : null
  }, { timeoutMs: 10_000, intervalMs: 150, description: 'sim-service-switch V1 就绪' })
  const reRegSvcV2 = runFwDev(fwDevBinary, devConsolePortA, ['register', serviceSwitchV2.exePath])
  assertCondition(reRegSvcV2.status === 0, `改注册 sim-service-switch 到 V2 失败：${reRegSvcV2.stdout}\n${reRegSvcV2.stderr}`)

  const svcStartConflict = await postHostAction(devConsolePortA, 'start', 'sim-service-switch')
  const svcConflictItem = svcStartConflict.body?.results?.[0]
  assertCondition(
    svcStartConflict.status === 200
      && svcConflictItem?.state === 'failed'
      && String(svcConflictItem?.message || '').includes('不一致')
      && String(svcConflictItem?.message || '').includes('停止或重启'),
    `服务类应用路径不一致时普通启动必须明确反馈冲突：${JSON.stringify(svcStartConflict)}`,
  )
  const svcV1StillAlive = await postHostAction(devConsolePortA, 'status', 'sim-service-switch')
  assertCondition(
    svcV1StillAlive.body?.results?.[0]?.running === true
      && svcV1StillAlive.body?.results?.[0]?.pid === svcV1Status.pid,
    `服务类应用普通启动遇冲突时旧服务进程不得被结束：${JSON.stringify(svcV1StillAlive)}`,
  )

  const svcStop = await postHostAction(devConsolePortA, 'stop', 'sim-service-switch')
  assertCondition(
    svcStop.status === 200 && svcStop.body?.ok === true && svcStop.body?.results?.[0]?.method === 'terminated',
    `显式停止服务类应用失败：${JSON.stringify(svcStop)}`,
  )
  const svcStartV2 = await postHostAction(devConsolePortA, 'start', 'sim-service-switch')
  assertCondition(svcStartV2.status === 200 && svcStartV2.body?.ok === true, `停止后启动服务 V2 失败：${JSON.stringify(svcStartV2)}`)
  const svcV2Status = await waitFor(async () => {
    const st = await postHostAction(devConsolePortA, 'status', 'sim-service-switch')
    const item = st.body?.results?.[0]
    return item?.running === true && item?.phase === 'ready' ? item : null
  }, { timeoutMs: 10_000, intervalMs: 150, description: 'sim-service-switch V2 就绪' })
  assertCondition(svcV2Status.pid !== svcV1Status.pid, '停止后启动的服务 V2 应为新进程')

  const svcRestart = await postHostAction(devConsolePortA, 'restart', 'sim-service-switch')
  assertCondition(
    svcRestart.status === 200 && svcRestart.body?.ok === true && svcRestart.body?.results?.[0]?.method === 'terminated',
    `显式重启服务类应用失败：${JSON.stringify(svcRestart)}`,
  )
  const svcV2Restarted = await waitFor(async () => {
    const st = await postHostAction(devConsolePortA, 'status', 'sim-service-switch')
    const item = st.body?.results?.[0]
    return item?.running === true && item?.phase === 'ready' && item?.pid !== svcV2Status.pid ? item : null
  }, { timeoutMs: 10_000, intervalMs: 150, description: 'sim-service-switch 重启后新实例就绪' })
  pass('service-app path-conflict refusal & explicit stop/restart preserved', `v1Pid=${svcV1Status.pid} v2Pid=${svcV2Status.pid} restartedPid=${svcV2Restarted.pid}`)
}

export async function verifyDualHostIsolationAndZeroSecretPersistence({
  leaseId,
  tempDir,
  simRoot,
  stateDir,
  runnerExe,
  hostBinarySource,
  fwDevBinary,
  dataDirA,
  consumerA,
  providerA,
  bizMarker,
}) {
  const hostBDir = path.join(tempDir, 'host-b-app')
  const hostBDataDir = path.join(tempDir, 'host-b-data')
  fs.mkdirSync(hostBDir, { recursive: true })
  fs.mkdirSync(hostBDataDir, { recursive: true })
  const devConsolePortB = await reserveLoopbackPort()
  const hostBExe = path.join(hostBDir, 'fast-window.exe')
  fs.copyFileSync(hostBinarySource, hostBExe)

  let hostBStdout = ''
  let hostBStderr = ''
  const hostBProc = spawn(
    hostBExe,
    [
      '--instance',
      `${leaseId}-host-b`,
      '--data-dir',
      hostBDataDir,
      '--dev-console-port',
      String(devConsolePortB),
    ],
    {
      cwd: hostBDir,
      env: { ...process.env, FAST_WINDOW_HOST_PROFILE: 'dev', FW_SIM_NODE_BIN: process.execPath },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    },
  )
  hostBProc.stdout.on('data', chunk => { hostBStdout += chunk.toString('utf8') })
  hostBProc.stderr.on('data', chunk => { hostBStderr += chunk.toString('utf8') })

  const standaloneStats = path.join(stateDir, 'standalone-stats.json')
  const standaloneApp = createSimApp(simRoot, runnerExe, {
    id: 'sim-standalone-runner',
    name: 'Standalone',
    scriptSource: providerAppScript({ mode: 'healthy', statsFile: standaloneStats }),
  })
  const standaloneProc = spawn(standaloneApp.exePath, [], {
    cwd: standaloneApp.packageDir,
    env: { ...process.env },
    stdio: 'ignore',
    windowsHide: true,
  })

  try {
    await waitFor(async () => {
      try {
        const res = await fetch(`http://127.0.0.1:${devConsolePortB}/health`)
        return res.ok
      } catch {
        return false
      }
    }, { timeoutMs: 25_000, intervalMs: 200, description: 'Host B Dev 控制台就绪' })

    const consumerStateB = path.join(stateDir, 'consumer-b.json')
    const consumerAppB = createSimApp(simRoot, runnerExe, {
      id: 'sim-consumer-b',
      name: 'Sim Consumer B',
      scriptSource: consumerAppScript(consumerStateB),
    })

    for (const exe of [consumerAppB.exePath, providerA.exePath]) {
      const reg = runFwDev(fwDevBinary, devConsolePortB, ['register', exe])
      assertCondition(reg.status === 0, `Host B 注册失败：${reg.stdout}\n${reg.stderr}`)
    }
    const startB = await postHostAction(devConsolePortB, 'start', 'sim-consumer-b')
    assertCondition(startB.status === 200 && startB.body?.ok === true, 'Host B 启动消费方失败')

    const consumerB = await waitFor(
      () => (fs.existsSync(consumerStateB) ? JSON.parse(fs.readFileSync(consumerStateB, 'utf8')) : null),
      { description: 'Host B 消费方就绪' },
    )
    assertCondition(consumerB.hostServiceUrl !== consumerA.hostServiceUrl, 'A08 双宿主服务地址必须互相独立')

    const discB = await driveConsumer(consumerB.driverPort, {
      op: 'host-fetch',
      method: 'GET',
      path: '/services?protocol=text-selection.actions',
    })
    assertCondition(discB.status === 200 && discB.json.providers.some(p => p.appId === 'sim-provider-a'), 'A08 Host B 应能静态发现自己注册的声明')

    const connB = await driveConsumer(consumerB.driverPort, {
      op: 'host-fetch',
      method: 'POST',
      path: '/services/connect',
      body: { appId: 'sim-provider-a', protocol: 'text-selection.actions', version: '1.0.0' },
    })
    assertCondition(
      connB.status === 503 && connB.json?.error?.code === 'FW_HOST_APP_NOT_RUNNING',
      `A08 Host B 不得借用 Host A 或独立进程，必须报 APP_NOT_RUNNING：${JSON.stringify(connB)}`,
    )
    assertCondition(!fs.existsSync(standaloneStats), 'A08 独立进程不得收到任何宿主控制请求')
    pass('A08 dual-host isolation and standalone process non-interference', `hostA=${consumerA.hostServiceUrl} hostB=${consumerB.hostServiceUrl}`)

    assertCondition(!hostBStdout.includes('fw-host-service-'), 'A06 宿主 stdout 不得泄露平台会话凭据')
    assertCondition(!hostBStderr.includes(bizMarker) && !hostBStdout.includes(bizMarker), 'A06 宿主输出不得泄露业务连接凭据')
    for (const rootDir of [dataDirA, hostBDataDir]) {
      for (const file of collectFilesRecursive(rootDir)) {
        const baseName = path.basename(file)
        if (file.includes('webview2') || baseName === '.fast-window.lock') continue
        let stat
        let text
        try {
          stat = fs.statSync(file)
          if (stat.size > 2 * 1024 * 1024) continue
          text = fs.readFileSync(file, 'utf8')
        } catch (error) {
          if (error?.code === 'ENOENT' && baseName.startsWith('.tmp-')) continue
          throw error
        }
        assertCondition(!text.includes(bizMarker), `A06 连接机密不得落盘：${file}`)
        assertCondition(!text.includes('fw-host-service-'), `A06 会话凭据不得落盘：${file}`)
      }
    }
    pass('A06 zero secret persistence and zero stdout token leakage', 'verified')
  } finally {
    killTree(standaloneProc.pid)
    killTree(hostBProc.pid)
    await waitForPortClosed(devConsolePortB, { timeoutMs: 10_000 })
  }
}

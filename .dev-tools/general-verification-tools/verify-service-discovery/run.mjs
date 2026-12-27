#!/usr/bin/env node
/**
 * verify-service-discovery：FastWindow 服务发现与直连协议实机模拟应用验收原子（A01-A08）。
 *
 * 在仓内自隔离会话内拉起真实 fast-window.exe 与 fwin.exe，
 * 并通过模拟消费方 / 模拟提供方应用完整验收：
 *   - A01 多应用静态发现、零运行时探测、按需图标；
 *   - A02 损坏文件 / 错误单项 / 同三元组重复项隔离与合法兄弟项可用；
 *   - A03 多提供方、多版本分组、跳过发现精确连接、缺失版本不替换；
 *   - A04 声明变更（增项 / 改版本 / 撤下末项 / 恢复）读时最新无残留；
 *   - A05 未运行 / 启动中 / 控制通道未就绪即时反馈、3 秒超时上限与零重试；
 *   - A06 多结构嵌套连接对象原样转交、FW_HOST_/FW_APP_ 归属区分、非法响应与伪造错误拦截、零日志落盘泄露；
 *   - A07 消费方会话内存复用、普通业务错不驱逐缓存、>3s 直连业务不受限、提供方重启后被动失效重取；
 *   - A08 双宿主多实例隔离、独立进程不串用、受管启动统一注入 FW_HOST_SERVICE_*（无 Quick Bar 特判、无旧变量）；
 *   - 旧协议路由与 fwin cap / capability 彻底退役，fwin 宿主快捷命令实时查询与环境变量全量脱敏闭环。
 *
 * 纯 Node ESM，零第三方依赖。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createSession, reserveLoopbackPorts } from '../../common/node-cdp/index.mjs'
import { ensureHostBinaries } from '../../common/host-harness/host-binary.mjs'
import { processesMentioning, waitForPortClosed } from '../../common/host-harness/process-probe.mjs'
import {
  VerificationError,
  assertNodeModules,
  assertRepoRoot,
  fail,
  formatDuration,
  pass,
  writeEvidence,
} from '../../common/host-harness/runtime.mjs'
import {
  assertCondition,
  driveConsumer,
  postHostAction,
  runFwDev,
  waitFor,
} from './lib/helpers.mjs'
import {
  compileRunnerExe,
  consumerAppScript,
  createSimApp,
  providerAppScript,
  serviceAppScript,
} from './lib/sim-apps.mjs'
import {
  verifyDualHostIsolationAndZeroSecretPersistence,
  verifyPathSwitchRegressions,
} from './lib/scenarios-path-and-isolation.mjs'

const SCRIPT_PATH = fileURLToPath(import.meta.url)
const SKIP_BUILD_FLAG = '--skip-build'

export function parseArgs(argv = []) {
  const options = { skipBuild: false, help: false }
  for (const token of argv) {
    if (token === SKIP_BUILD_FLAG) {
      options.skipBuild = true
      continue
    }
    if (token === '-h' || token === '--help') {
      options.help = true
      continue
    }
    throw new VerificationError(`未知参数：${token}`)
  }
  return options
}

async function verifyInSession(startedAt, {
  leaseId,
  cdpPortA,
  devConsolePortA,
  dataDirA,
  tempDir,
  fwDevBinary,
  hostBinarySource,
  evidenceDir,
}) {
  process.env.FW_SIM_NODE_BIN = process.execPath
  const runnerExe = compileRunnerExe(tempDir)
  pass('compiled sim runner', runnerExe)

  const simRoot = path.join(tempDir, 'sim-apps')
  const stateDir = path.join(tempDir, 'sim-state')
  fs.mkdirSync(stateDir, { recursive: true })

  const consumerStateA = path.join(stateDir, 'consumer-a.json')
  const quickBarStateA = path.join(stateDir, 'quick-bar-a.json')
  const providerAStats = path.join(stateDir, 'provider-a-stats.json')
  const providerHangStats = path.join(stateDir, 'provider-hang-stats.json')
  const providerErrStats = path.join(stateDir, 'provider-err-stats.json')
  const providerDupStats = path.join(stateDir, 'provider-dup-stats.json')
  const providerKeepAliveStats = path.join(stateDir, 'provider-keepalive-stats.json')
  const pathSwitchV1Stats = path.join(stateDir, 'path-switch-v1-stats.json')
  const pathSwitchV2Stats = path.join(stateDir, 'path-switch-v2-stats.json')
  const bizMarker = `sim-biz-${crypto.randomBytes(12).toString('hex')}`

  const consumerApp = createSimApp(simRoot, runnerExe, {
    id: 'sim-consumer',
    name: 'Sim Consumer',
    scriptSource: consumerAppScript(consumerStateA),
  })
  const quickBarApp = createSimApp(simRoot, runnerExe, {
    id: 'quick-bar',
    name: 'Sim Quick Bar',
    scriptSource: consumerAppScript(quickBarStateA),
  })
  const providerA = createSimApp(simRoot, runnerExe, {
    id: 'sim-provider-a',
    name: '模拟收藏集',
    iconSvg: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"></svg>',
    capabilitiesJson: JSON.stringify({
      schemaVersion: '1.0.0',
      services: [
        { protocol: 'text-selection.actions', version: '1.0.0' },
        { protocol: 'text-selection.actions', version: '2.0.0' },
      ],
    }),
    scriptSource: providerAppScript({ mode: 'healthy', statsFile: providerAStats, businessMarker: bizMarker }),
  })
  const providerStopped = createSimApp(simRoot, runnerExe, {
    id: 'sim-provider-stopped',
    name: '模拟未启动提供方',
    iconText: 'S',
    capabilitiesJson: JSON.stringify({
      schemaVersion: '1.0.0',
      services: [{ protocol: 'text-selection.actions', version: '1.0.0' }],
    }),
    scriptSource: providerAppScript({ mode: 'healthy', statsFile: path.join(stateDir, 'stopped-stats.json') }),
  })
  const providerStarting = createSimApp(simRoot, runnerExe, {
    id: 'sim-provider-starting',
    name: '模拟启动中提供方',
    capabilitiesJson: JSON.stringify({
      schemaVersion: '1.0.0',
      services: [{ protocol: 'text-selection.actions', version: '1.0.0' }],
    }),
    scriptSource: providerAppScript({ mode: 'starting', statsFile: path.join(stateDir, 'starting-stats.json') }),
  })
  const providerNoCtrl = createSimApp(simRoot, runnerExe, {
    id: 'sim-provider-noctrl',
    name: '模拟无控制通道提供方',
    capabilitiesJson: JSON.stringify({
      schemaVersion: '1.0.0',
      services: [{ protocol: 'text-selection.actions', version: '1.0.0' }],
    }),
    scriptSource: providerAppScript({ mode: 'noctrl', statsFile: path.join(stateDir, 'noctrl-stats.json') }),
  })
  const providerHang = createSimApp(simRoot, runnerExe, {
    id: 'sim-provider-hang',
    name: '模拟超时提供方',
    capabilitiesJson: JSON.stringify({
      schemaVersion: '1.0.0',
      services: [{ protocol: 'text-selection.actions', version: '1.0.0' }],
    }),
    scriptSource: providerAppScript({ mode: 'hang', statsFile: providerHangStats }),
  })
  const providerErrors = createSimApp(simRoot, runnerExe, {
    id: 'sim-provider-errors',
    name: '模拟错误提供方',
    capabilitiesJson: JSON.stringify({
      schemaVersion: '1.0.0',
      services: [
        { protocol: 'text-selection.actions', version: '1.0.0' },
        { protocol: 'text-selection.actions', version: '2.0.0' },
        { protocol: 'text-selection.actions', version: '3.0.0' },
        { protocol: 'text-selection.actions', version: '4.0.0' },
      ],
    }),
    scriptSource: providerAppScript({ mode: 'errors', statsFile: providerErrStats }),
  })
  const corruptApp = createSimApp(simRoot, runnerExe, {
    id: 'sim-corrupt-file',
    name: '损坏声明应用',
    capabilitiesJson: '{ invalid json !!!',
    scriptSource: providerAppScript({ mode: 'starting', statsFile: path.join(stateDir, 'corrupt-stats.json') }),
  })
  const dupSiblingApp = createSimApp(simRoot, runnerExe, {
    id: 'sim-dup-sibling',
    name: '重复与兄弟共存应用',
    capabilitiesJson: JSON.stringify({
      schemaVersion: '1.0.0',
      services: [
        { protocol: 'text-selection.actions', version: '1.0.0' },
        { protocol: 'INVALID_PROTO', version: '1.0.0' },
        { protocol: 'text-selection.actions', version: '1.0.0' },
        { protocol: 'text-selection.actions', version: '2.0.0' },
      ],
    }),
    scriptSource: providerAppScript({ mode: 'healthy', statsFile: providerDupStats }),
  })
  const emptyApp = createSimApp(simRoot, runnerExe, {
    id: 'sim-empty-decl',
    name: '空声明应用',
    capabilitiesJson: JSON.stringify({ schemaVersion: '1.0.0', services: [] }),
    scriptSource: providerAppScript({ mode: 'starting', statsFile: path.join(stateDir, 'empty-stats.json') }),
  })
  const shortcutOnlyApp = createSimApp(simRoot, runnerExe, {
    id: 'sim-shortcut-only',
    name: '仅快捷命令应用',
    commands: [{ id: 'open', title: '打开' }],
    scriptSource: providerAppScript({ mode: 'starting', statsFile: path.join(stateDir, 'shortcut-stats.json') }),
  })
  const providerKeepAlive = createSimApp(simRoot, runnerExe, {
    id: 'sim-provider-keepalive',
    name: '模拟延迟关闭提供方',
    capabilitiesJson: JSON.stringify({
      schemaVersion: '1.0.0',
      services: [
        { protocol: 'text-selection.actions', version: '1.0.0' },
        { protocol: 'text-selection.actions', version: '2.0.0' },
      ],
    }),
    scriptSource: providerAppScript({ mode: 'keepalive-delay', statsFile: providerKeepAliveStats }),
  })
  const pathSwitchV1 = createSimApp(simRoot, runnerExe, {
    id: 'sim-path-switch',
    dirName: 'sim-path-switch-v1',
    name: '路径切换应用 V1',
    capabilitiesJson: JSON.stringify({
      schemaVersion: '1.0.0',
      services: [{ protocol: 'text-selection.actions', version: '1.0.0' }],
    }),
    scriptSource: providerAppScript({
      mode: 'healthy',
      statsFile: pathSwitchV1Stats,
      businessMarker: bizMarker,
      variant: 'v1',
      refuseClose: true,
    }),
  })
  const pathSwitchV2 = createSimApp(simRoot, runnerExe, {
    id: 'sim-path-switch',
    dirName: 'sim-path-switch-v2',
    name: '路径切换应用 V2',
    commands: [{ id: 'open', title: '打开路径切换 V2' }],
    capabilitiesJson: JSON.stringify({
      schemaVersion: '1.0.0',
      services: [
        { protocol: 'text-selection.actions', version: '1.0.0' },
        { protocol: 'text-selection.actions', version: '2.0.0' },
      ],
    }),
    scriptSource: providerAppScript({
      mode: 'healthy',
      statsFile: pathSwitchV2Stats,
      businessMarker: bizMarker,
      variant: 'v2',
    }),
  })
  const serviceSwitchV1 = createSimApp(simRoot, runnerExe, {
    id: 'sim-service-switch',
    dirName: 'sim-service-switch-v1',
    name: '路径切换服务 V1',
    appType: 'service-app',
    service: {
      ready: { type: 'log', match: 'SIM_SERVICE_READY', timeoutSeconds: 10 },
      stop: { type: 'terminate' },
    },
    scriptSource: serviceAppScript({ variant: 'v1' }),
  })
  const serviceSwitchV2 = createSimApp(simRoot, runnerExe, {
    id: 'sim-service-switch',
    dirName: 'sim-service-switch-v2',
    name: '路径切换服务 V2',
    appType: 'service-app',
    service: {
      ready: { type: 'log', match: 'SIM_SERVICE_READY', timeoutSeconds: 10 },
      stop: { type: 'terminate' },
    },
    scriptSource: serviceAppScript({ variant: 'v2' }),
  })

  for (const app of [
    consumerApp, quickBarApp, providerA, providerStopped, providerStarting,
    providerNoCtrl, providerHang, providerErrors, corruptApp, dupSiblingApp,
    emptyApp, shortcutOnlyApp, providerKeepAlive, pathSwitchV1, serviceSwitchV1,
  ]) {
    const res = runFwDev(fwDevBinary, devConsolePortA, ['register', app.exePath])
    assertCondition(res.status === 0, `注册 ${app.id} 失败：${res.stdout}\n${res.stderr}`)
  }
  pass('registered all simulated apps on Host A', '15 apps')

  // 验证 fwin 版本号、旧 cap/capability 彻底退役、/v1/capabilities/* 返回 404 以及 env 新变量全量脱敏
  const versionCli = runFwDev(fwDevBinary, devConsolePortA, ['--version', '--json'])
  assertCondition(versionCli.status === 0, `fwin --version 失败：${versionCli.stdout}\n${versionCli.stderr}`)
  const versionJson = JSON.parse(versionCli.stdout)
  assertCondition(
    versionJson?.ok === true && versionJson?.data?.name === 'fwin' && versionJson?.data?.version === '0.3.0',
    `fwin 版本号应为 0.3.0：${versionCli.stdout}`,
  )
  for (const retiredArgs of [
    ['capability', 'sim-provider-a'],
    ['cap'],
    ['cap', 'list', 'sim-provider-a'],
    ['cap', 'options', 'sim-provider-a', 'ask', '--source', 'models'],
    ['cap', 'invoke', 'sim-provider-a', 'ask'],
  ]) {
    const res = runFwDev(fwDevBinary, devConsolePortA, [...retiredArgs, '--json'])
    assertCondition(
      res.status === 2,
      `fwin ${retiredArgs.join(' ')} 应彻底退役并返回退出码 2：status=${res.status} out=${res.stdout} err=${res.stderr}`,
    )
  }
  for (const retiredRoute of ['/v1/capabilities/list', '/v1/capabilities/options', '/v1/capabilities/invoke']) {
    const res = await fetch(`http://127.0.0.1:${devConsolePortA}${retiredRoute}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    assertCondition(
      res.status === 404,
      `宿主控制面已退役路由 ${retiredRoute} 必须返回 404，实际 HTTP ${res.status}`,
    )
  }
  for (const envArgs of [['env', '--json'], ['host', 'env', '--json']]) {
    const envCli = runFwDev(fwDevBinary, devConsolePortA, envArgs)
    assertCondition(envCli.status === 0, `fwin ${envArgs.join(' ')} 失败：${envCli.stdout}\n${envCli.stderr}`)
    const envJson = JSON.parse(envCli.stdout)
    const vars = Array.isArray(envJson?.data?.vars) ? envJson.data.vars : []
    const byName = Object.fromEntries(vars.map(item => [item.name, item.value]))
    assertCondition(
      String(byName.FW_HOST_SERVICE_URL || '').startsWith('http://127.0.0.1:')
        && byName.FW_HOST_SERVICE_TOKEN === '…'
        && !vars.some(item => String(item.name || '').startsWith('FW_HOST_CAPABILITY_')),
      `fwin ${envArgs.join(' ')} 应展示新平台服务变量且令牌完全打码无旧变量：${envCli.stdout}`,
    )
  }
  pass('fwin 0.3.0 retired cap/capability routes and masks service token completely', 'verified')

  for (const appId of [
    'sim-consumer', 'quick-bar', 'sim-provider-a', 'sim-provider-starting',
    'sim-provider-noctrl', 'sim-provider-hang', 'sim-provider-errors',
    'sim-dup-sibling', 'sim-provider-keepalive', 'sim-path-switch', 'sim-service-switch',
  ]) {
    const startRes = await postHostAction(devConsolePortA, 'start', appId)
    assertCondition(startRes.status === 200 && startRes.body?.ok === true, `启动 ${appId} 失败：${JSON.stringify(startRes)}`)
  }

  const consumerA = await waitFor(
    () => (fs.existsSync(consumerStateA) ? JSON.parse(fs.readFileSync(consumerStateA, 'utf8')) : null),
    { description: 'Host A 模拟消费方就绪' },
  )
  const quickBarA = await waitFor(
    () => (fs.existsSync(quickBarStateA) ? JSON.parse(fs.readFileSync(quickBarStateA, 'utf8')) : null),
    { description: 'Host A 模拟 Quick Bar 就绪' },
  )
  for (const [label, info] of [['sim-consumer', consumerA], ['quick-bar', quickBarA]]) {
    assertCondition(info.hasServiceUrl && info.hasServiceToken, `${label} 未获得 FW_HOST_SERVICE_*`)
    assertCondition(!info.hasLegacyUrl && !info.hasLegacyToken, `${label} 不得获得旧 FW_HOST_CAPABILITY_*`)
  }
  assertCondition(consumerA.hostServiceUrl === quickBarA.hostServiceUrl, '同一宿主的受管应用应连接同一宿主服务地址')
  pass('unified env injection without Quick Bar special-case', consumerA.hostServiceUrl)

  let lastProbe = null
  try {
    await waitFor(async () => {
      const probe = await driveConsumer(consumerA.driverPort, {
        op: 'host-fetch',
        method: 'POST',
        path: '/services/connect',
        body: { appId: 'sim-provider-a', protocol: 'text-selection.actions', version: '1.0.0' },
      })
      lastProbe = probe
      return probe.status === 200
    }, { timeoutMs: 15_000, intervalMs: 150, description: 'sim-provider-a 控制通道就绪' })
  } catch (error) {
    throw new VerificationError(`${error.message}（最近探测结果：${JSON.stringify(lastProbe)}）`)
  }

  await waitFor(async () => {
    const rErr = await driveConsumer(consumerA.driverPort, {
      op: 'host-fetch',
      method: 'POST',
      path: '/services/connect',
      body: { appId: 'sim-provider-errors', protocol: 'text-selection.actions', version: '1.0.0' },
    })
    const rDup = await driveConsumer(consumerA.driverPort, {
      op: 'host-fetch',
      method: 'POST',
      path: '/services/connect',
      body: { appId: 'sim-dup-sibling', protocol: 'text-selection.actions', version: '2.0.0' },
    })
    return rErr.status === 503 && rErr.json?.error?.code === 'FW_APP_SERVICE_NOT_READY' && rDup.status === 200
  }, { timeoutMs: 15_000, intervalMs: 150, description: '其余就绪提供方启动完成' })

  const liveShortcutCli = runFwDev(fwDevBinary, devConsolePortA, ['app', 'shortcut', 'list', 'sim-provider-a', '--live', '--json'])
  assertCondition(
    liveShortcutCli.status === 0,
    `fwin app shortcut list --live 失败：status=${liveShortcutCli.status} out=${liveShortcutCli.stdout} err=${liveShortcutCli.stderr}`,
  )
  const liveShortcutJson = JSON.parse(liveShortcutCli.stdout)
  assertCondition(
    Array.isArray(liveShortcutJson?.data?.live)
      && liveShortcutJson.data.live.some(item => item.id === 'open' && item.title === '实时快捷入口-default'),
    `fwin app shortcut list --live 应返回新版实时快捷命令：${liveShortcutCli.stdout}`,
  )
  pass('fwin app shortcut list --live works via app_host_shortcuts', 'verified')

  // -------- A01 + A02 + A03：静态发现、错误隔离、按需图标、旧路由退场 --------
  const statsBeforeDiscover = fs.existsSync(providerAStats) ? JSON.parse(fs.readFileSync(providerAStats, 'utf8')).length : 0
  const discDefault = await driveConsumer(consumerA.driverPort, {
    op: 'host-fetch',
    method: 'GET',
    path: '/services?protocol=text-selection.actions',
  })
  assertCondition(discDefault.status === 200, `A01 发现失败：${JSON.stringify(discDefault)}`)
  const statsAfterDiscover = fs.existsSync(providerAStats) ? JSON.parse(fs.readFileSync(providerAStats, 'utf8')).length : 0
  assertCondition(statsAfterDiscover === statsBeforeDiscover, 'A01 发现期间不得触碰提供方控制通道')

  const providers = discDefault.json.providers
  const byId = Object.fromEntries(providers.map(p => [p.appId, p]))
  assertCondition(byId['sim-provider-a'] && JSON.stringify(byId['sim-provider-a'].versions) === JSON.stringify(['1.0.0', '2.0.0']), 'A03 多版本分组不符')
  assertCondition(byId['sim-provider-stopped'] && JSON.stringify(byId['sim-provider-stopped'].versions) === JSON.stringify(['1.0.0']), 'A01 未启动提供方应被静态发现')
  assertCondition(byId['sim-dup-sibling'] && JSON.stringify(byId['sim-dup-sibling'].versions) === JSON.stringify(['2.0.0']), 'A02 重复项应被全部隔离，合法兄弟项 2.0.0 应保留')
  assertCondition(!byId['sim-corrupt-file'] && !byId['sim-empty-decl'] && !byId['sim-shortcut-only'], 'A01/A02 无服务或损坏应用不得生成提供方记录')
  assertCondition(providers.every(p => !('icon' in p) && !('path' in p)), 'A01 默认发现不得返回图标或路径')

  const errors = discDefault.json.errors
  assertCondition(
    errors.some(e => e.appId === 'sim-corrupt-file' && e.code === 'FW_HOST_INVALID_DECLARATION' && !('index' in e)),
    `A02 缺少损坏文件错误：${JSON.stringify(errors)}`,
  )
  assertCondition(
    errors.some(e => e.appId === 'sim-dup-sibling' && e.code === 'FW_HOST_DUPLICATE_SERVICE' && e.index === 0)
      && errors.some(e => e.appId === 'sim-dup-sibling' && e.code === 'FW_HOST_DUPLICATE_SERVICE' && e.index === 2)
      && errors.some(e => e.appId === 'sim-dup-sibling' && e.code === 'FW_HOST_INVALID_DECLARATION' && e.index === 1),
    `A02 缺少单项/重复项精确定位错误：${JSON.stringify(errors)}`,
  )

  const discIcon = await driveConsumer(consumerA.driverPort, {
    op: 'host-fetch',
    method: 'GET',
    path: '/services?protocol=text-selection.actions&includeIcon=true',
  })
  assertCondition(discIcon.status === 200, 'includeIcon=true 失败')
  const iconById = Object.fromEntries(discIcon.json.providers.map(p => [p.appId, p]))
  assertCondition(String(iconById['sim-provider-a']?.icon || '').startsWith('data:image/svg+xml;base64,'), 'A01 按需图标应返回 data:image/ URL')
  assertCondition(!('icon' in iconById['sim-provider-stopped']), 'A01 缺失图标应省略 icon 字段并保留服务')

  const discEmpty = await driveConsumer(consumerA.driverPort, {
    op: 'host-fetch',
    method: 'GET',
    path: '/services?protocol=nonexistent.domain',
  })
  assertCondition(discEmpty.status === 200 && discEmpty.json.providers.length === 0, 'A01 无匹配应返回成功空集')

  const badAuth = await driveConsumer(consumerA.driverPort, {
    op: 'host-fetch',
    method: 'GET',
    path: '/services?protocol=text-selection.actions',
    overrideToken: 'bad-token',
  })
  assertCondition(badAuth.status === 401 && badAuth.json?.error?.code === 'FW_HOST_INVALID_SESSION', '非法凭据应返回 401 FW_HOST_INVALID_SESSION')
  for (const [method, oldPath] of [['GET', '/capabilities'], ['POST', '/capability/invoke'], ['POST', '/capability/query-options']]) {
    const oldRes = await driveConsumer(consumerA.driverPort, { op: 'host-fetch', method, path: oldPath })
    assertCondition(oldRes.status === 404 && oldRes.json?.error?.code === 'FW_HOST_INVALID_REQUEST', `旧路由 ${oldPath} 必须返回 404`)
  }
  pass('A01/A02/A03 discovery, error isolation, icons, and legacy retirement', `providers=${providers.length} errors=${errors.length}`)

  // -------- A03：缺失版本精确报错不替换 --------
  const missingVer = await driveConsumer(consumerA.driverPort, {
    op: 'host-fetch',
    method: 'POST',
    path: '/services/connect',
    body: { appId: 'sim-provider-a', protocol: 'text-selection.actions', version: '3.0.0' },
  })
  assertCondition(missingVer.status === 404 && missingVer.json?.error?.code === 'FW_HOST_VERSION_NOT_DECLARED', `缺失版本应报 404 VERSION_NOT_DECLARED：${JSON.stringify(missingVer)}`)
  pass('A03 exact version matching', 'missing version rejected without fallback')

  // -------- A05：未启动 / 启动中 / 控制通道未就绪 / 3 秒超时与零重试 --------
  const rStopped = await driveConsumer(consumerA.driverPort, {
    op: 'host-fetch',
    method: 'POST',
    path: '/services/connect',
    body: { appId: 'sim-provider-stopped', protocol: 'text-selection.actions', version: '1.0.0' },
  })
  assertCondition(rStopped.status === 503 && rStopped.json?.error?.code === 'FW_HOST_APP_NOT_RUNNING', `未启动应报 NOT_RUNNING：${JSON.stringify(rStopped)}`)
  const stoppedStatus = await postHostAction(devConsolePortA, 'status', 'sim-provider-stopped')
  assertCondition(stoppedStatus.body?.results?.[0]?.running === false, 'A05 连接失败不得隐式启动未运行应用')

  const rStarting = await driveConsumer(consumerA.driverPort, {
    op: 'host-fetch',
    method: 'POST',
    path: '/services/connect',
    body: { appId: 'sim-provider-starting', protocol: 'text-selection.actions', version: '1.0.0' },
  })
  assertCondition(rStarting.status === 503 && rStarting.json?.error?.code === 'FW_HOST_APP_STARTING', `启动中应报 APP_STARTING：${JSON.stringify(rStarting)}`)

  await waitFor(async () => {
    const probe = await driveConsumer(consumerA.driverPort, {
      op: 'host-fetch',
      method: 'POST',
      path: '/services/connect',
      body: { appId: 'sim-provider-noctrl', protocol: 'text-selection.actions', version: '1.0.0' },
    })
    return probe.status === 503 && probe.json?.error?.code === 'FW_HOST_SERVICE_NOT_READY'
  }, { timeoutMs: 8_000, intervalMs: 100, description: 'sim-provider-noctrl 进入控制通道未就绪态' })

  await waitFor(async () => {
    const r = await driveConsumer(consumerA.driverPort, {
      op: 'host-fetch',
      method: 'POST',
      path: '/services/connect',
      body: { appId: 'sim-provider-hang', protocol: 'text-selection.actions', version: '1.0.0' },
    })
    if (r.json?.error?.code === 'FW_HOST_APP_STARTING') return false
    assertCondition(r.status === 504 && r.json?.error?.code === 'FW_HOST_CONNECTION_TIMEOUT', `超时应报 504 CONNECTION_TIMEOUT：${JSON.stringify(r)}`)
    assertCondition(r.elapsedMs >= 2800 && r.elapsedMs <= 4500, `超时时长应在 3 秒附近：${r.elapsedMs}ms`)
    return true
  }, { timeoutMs: 15_000, intervalMs: 150, description: 'sim-provider-hang 3 秒超时验收' })
  const hangStats = JSON.parse(fs.readFileSync(providerHangStats, 'utf8'))
  assertCondition(hangStats.length === 1, `A05 超时不得自动重试，实际控制请求次数=${hangStats.length}`)
  pass('A05 status immediate feedback and 3s timeout cap (0 retries)', `hangRequests=${hangStats.length}`)

  // -------- A06：两种嵌套连接对象原样转交、FW_APP_/FW_HOST_ 区分与非法响应拦截 --------
  const connV1 = await driveConsumer(consumerA.driverPort, {
    op: 'host-fetch',
    method: 'POST',
    path: '/services/connect',
    body: { appId: 'sim-provider-a', protocol: 'text-selection.actions', version: '1.0.0' },
  })
  assertCondition(connV1.status === 200 && connV1.json.connection?.auth?.token === bizMarker && connV1.json.connection?.capabilities?.[1] === 'slow', 'A06 Schema A 嵌套字段未原样保留')

  const connV2 = await driveConsumer(consumerA.driverPort, {
    op: 'host-fetch',
    method: 'POST',
    path: '/services/connect',
    body: { appId: 'sim-provider-a', protocol: 'text-selection.actions', version: '2.0.0' },
  })
  assertCondition(
    connV2.status === 200
      && connV2.json.connection?.transport === 'http-v2'
      && connV2.json.connection?.nestedMeta?.flags?.[2] === null,
    'A06 Schema B 嵌套字段未原样保留',
  )

  for (const [ver, expStatus, expCode] of [
    ['1.0.0', 503, 'FW_APP_SERVICE_NOT_READY'],
    ['2.0.0', 502, 'FW_APP_CONNECTION_INFO_FAILED'],
    ['3.0.0', 502, 'FW_HOST_INVALID_RESPONSE'],
    ['4.0.0', 502, 'FW_HOST_INVALID_RESPONSE'],
  ]) {
    const r = await driveConsumer(consumerA.driverPort, {
      op: 'host-fetch',
      method: 'POST',
      path: '/services/connect',
      body: { appId: 'sim-provider-errors', protocol: 'text-selection.actions', version: ver },
    })
    assertCondition(r.status === expStatus && r.json?.error?.code === expCode, `A06 ver=${ver} 预期 ${expStatus}/${expCode}，实际 ${JSON.stringify(r)}`)
  }
  pass('A06 transparent forwarding & error attribution', '2 nested schemas + FW_APP/FW_HOST checks passed')

  // -------- A07：直连复用、>3s 长业务调用、普通业务错不驱逐、重启后被动失效重取 --------
  const cachedConn = connV1.json.connection
  const statsBeforeReuse = JSON.parse(fs.readFileSync(providerAStats, 'utf8')).filter(s => s.kind === 'getServiceConnection').length
  const biz1 = await driveConsumer(consumerA.driverPort, {
    op: 'direct-call',
    url: `${cachedConn.baseUrl}/business/add`,
    bearer: cachedConn.auth.token,
    body: { text: 'hello-direct-1' },
  })
  assertCondition(biz1.status === 200 && biz1.json.saved === 'hello-direct-1', 'A07 首次直连失败')

  const bizErr = await driveConsumer(consumerA.driverPort, {
    op: 'direct-call',
    url: `${cachedConn.baseUrl}/business/bad-arg`,
    bearer: cachedConn.auth.token,
    body: {},
  })
  assertCondition(bizErr.status === 400 && bizErr.json.code === 'INVALID_ARGUMENT', 'A07 普通业务错误未直达')

  const bizSlow = await driveConsumer(consumerA.driverPort, {
    op: 'direct-call',
    url: `${cachedConn.baseUrl}/business/slow`,
    bearer: cachedConn.auth.token,
    body: {},
  })
  assertCondition(bizSlow.status === 200 && bizSlow.json.slow === true && bizSlow.elapsedMs >= 3400, `A07 慢业务直连失败：${JSON.stringify(bizSlow)}`)
  const statsAfterReuse = JSON.parse(fs.readFileSync(providerAStats, 'utf8')).filter(s => s.kind === 'getServiceConnection').length
  assertCondition(statsAfterReuse === statsBeforeReuse, 'A07 有效期内复用缓存不得重复索取连接')

  const oldPid = cachedConn.pid
  const restartRes = await postHostAction(devConsolePortA, 'restart', 'sim-provider-a')
  assertCondition(restartRes.status === 200 && restartRes.body?.ok === true, 'A07 重启提供方失败')
  const staleCall = await driveConsumer(consumerA.driverPort, {
    op: 'direct-call',
    url: `${cachedConn.baseUrl}/business/add`,
    bearer: cachedConn.auth.token,
    body: { text: 'should-fail' },
  })
  assertCondition(staleCall.error, 'A07 提供方重启后旧业务端口应失效')

  const refreshedConn = await waitFor(async () => {
    const r = await driveConsumer(consumerA.driverPort, {
      op: 'host-fetch',
      method: 'POST',
      path: '/services/connect',
      body: { appId: 'sim-provider-a', protocol: 'text-selection.actions', version: '1.0.0' },
    })
    return r.status === 200 ? r.json.connection : null
  }, { timeoutMs: 10_000, intervalMs: 150, description: '提供方重启后重新获取连接' })
  assertCondition(refreshedConn.pid !== oldPid && refreshedConn.baseUrl !== cachedConn.baseUrl, 'A07 重启后应返回新实例连接信息')
  const bizAfterRestart = await driveConsumer(consumerA.driverPort, {
    op: 'direct-call',
    url: `${refreshedConn.baseUrl}/business/add`,
    bearer: refreshedConn.auth.token,
    body: { text: 'after-restart' },
  })
  assertCondition(bizAfterRestart.status === 200 && bizAfterRestart.json.saved === 'after-restart', 'A07 重连后直连业务失败')
  pass('A07 session reuse, >3s business call, and restart invalidation', `oldPid=${oldPid} newPid=${refreshedConn.pid}`)

  // -------- A04：声明随磁盘文件更新立即反映（含撤下末项） --------
  const capPathA = path.join(providerA.packageDir, 'fw-capabilities.json')
  const origCapA = fs.readFileSync(capPathA, 'utf8')
  fs.writeFileSync(capPathA, JSON.stringify({ schemaVersion: '1.0.0', services: [] }), 'utf8')
  const discAfterWithdraw = await driveConsumer(consumerA.driverPort, {
    op: 'host-fetch',
    method: 'GET',
    path: '/services?protocol=text-selection.actions',
  })
  assertCondition(!discAfterWithdraw.json.providers.some(p => p.appId === 'sim-provider-a'), 'A04 撤下末项后不得有残留服务')
  const connAfterWithdraw = await driveConsumer(consumerA.driverPort, {
    op: 'host-fetch',
    method: 'POST',
    path: '/services/connect',
    body: { appId: 'sim-provider-a', protocol: 'text-selection.actions', version: '1.0.0' },
  })
  assertCondition(connAfterWithdraw.status === 404 && connAfterWithdraw.json?.error?.code === 'FW_HOST_SERVICE_NOT_DECLARED', 'A04 撤下末项后连接应报 SERVICE_NOT_DECLARED')
  fs.writeFileSync(capPathA, origCapA, 'utf8')
  pass('A04 live declaration update & withdrawal reflected immediately', 'verified')

  // -------- 回归 1：HTTP 完整响应但对端延迟关闭（Content-Length 与 chunked+trailer） --------
  const kaCl = await waitFor(async () => {
    const r = await driveConsumer(consumerA.driverPort, {
      op: 'host-fetch',
      method: 'POST',
      path: '/services/connect',
      body: { appId: 'sim-provider-keepalive', protocol: 'text-selection.actions', version: '1.0.0' },
    })
    return r.json?.error?.code === 'FW_HOST_APP_STARTING' ? null : r
  }, { timeoutMs: 10_000, intervalMs: 150, description: 'sim-provider-keepalive 控制通道就绪' })
  assertCondition(
    kaCl.status === 200 && kaCl.json?.connection?.mode === 'content-length-keepalive' && kaCl.elapsedMs < 1500,
    `Content-Length 延迟关闭响应应立即完成且不得误超时：${JSON.stringify(kaCl)}`,
  )

  const kaChunked = await driveConsumer(consumerA.driverPort, {
    op: 'host-fetch',
    method: 'POST',
    path: '/services/connect',
    body: { appId: 'sim-provider-keepalive', protocol: 'text-selection.actions', version: '2.0.0' },
  })
  assertCondition(
    kaChunked.status === 200 && kaChunked.json?.connection?.mode === 'chunked-keepalive' && kaChunked.elapsedMs < 1500,
    `Chunked+trailer 延迟关闭响应应立即完成且不得误超时：${JSON.stringify(kaChunked)}`,
  )
  pass('HTTP framing completes without waiting for peer close', `cl=${kaCl.elapsedMs}ms chunked=${kaChunked.elapsedMs}ms`)

  // -------- 回归 2 & 3：路径切换冲突拒绝、真实主页 CDP 点击提示与显式停启 --------
  await verifyPathSwitchRegressions({
    cdpPortA,
    devConsolePortA,
    fwDevBinary,
    consumerA,
    pathSwitchV1Stats,
    pathSwitchV2,
    serviceSwitchV2,
  })

  // -------- A08 + A06：双宿主多实例隔离与零落盘泄露 --------
  await verifyDualHostIsolationAndZeroSecretPersistence({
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
  })

  await postHostAction(devConsolePortA, 'forceStop', '--all')

  const report = {
    sessionId: leaseId,
    ok: true,
    durationMs: Date.now() - startedAt,
    verified: ['A01', 'A02', 'A03', 'A04', 'A05', 'A06', 'A07', 'A08', 'legacy-retirement', 'http-framing-keepalive', 'process-path-consistency'],
    finishedAt: new Date().toISOString(),
  }
  const evidencePath = writeEvidence(evidenceDir, 'service-discovery-report.json', report)
  if (evidencePath) pass('evidence written', evidencePath)
}

async function runVerification(options) {
  const startedAt = Date.now()
  const root = assertRepoRoot(path.dirname(SCRIPT_PATH))
  assertNodeModules(root)
  const binaries = ensureHostBinaries(root, { skipBuild: options.skipBuild })
  const session = createSession('fast-window-service-discovery', { repoRoot: root })
  const [cdpPortA, devConsolePortA] = await reserveLoopbackPorts(2)
  session.trackPort(cdpPortA)
  session.trackPort(devConsolePortA)
  let keepOnFailure = false

  try {
    const launcher = session.spawn(
      'launch-host-silent',
      process.execPath,
      [
        path.join(root, 'scripts', 'launch-host-silent.mjs'),
        '--host-binary',
        binaries.fastWindowExe,
        '--instance',
        `sd-${process.pid}-${Date.now().toString(36)}`,
        '--data-dir',
        session.dataDir,
        '--temp-dir',
        session.tempDir,
        '--cdp-port',
        String(cdpPortA),
        '--dev-console-port',
        String(devConsolePortA),
      ],
      {
        cwd: root,
        env: session.isolatedEnv({ FW_SIM_NODE_BIN: process.execPath }, { preserveUserProfile: true }),
      },
    )

    await waitFor(async () => {
      if (launcher.exited()) {
        throw new VerificationError(`宿主启动器提前退出：\n${launcher.stderr() || launcher.stdout()}`)
      }
      try {
        const res = await fetch(`http://127.0.0.1:${devConsolePortA}/health`, { cache: 'no-store' })
        return res.ok
      } catch {
        return false
      }
    }, { timeoutMs: 30_000, intervalMs: 200, description: 'Host A Dev 控制台就绪' })

    await verifyInSession(startedAt, {
      leaseId: session.id,
      cdpPortA,
      devConsolePortA,
      dataDirA: session.dataDir,
      tempDir: session.tempDir,
      fwDevBinary: binaries.fwDevExe,
      hostBinarySource: binaries.fastWindowExe,
      evidenceDir: session.evidenceDir,
    })

    await session.stopAll()
    for (const [label, port] of [['cdp', cdpPortA], ['dev console', devConsolePortA]]) {
      if (!(await waitForPortClosed(port, { timeoutMs: 15_000 }))) {
        throw new VerificationError(`停机后 ${label} 端口仍在监听：${port}`)
      }
      pass('port closed', `${label}=${port}`)
    }

    await waitFor(
      () => processesMentioning(session.tempDir).length === 0,
      { timeoutMs: 15_000, intervalMs: 250, description: '隔离目录残留进程清零' },
    )
    pass('process tree reclaimed', 'no process references session temp')

    session.assertSentinelClean('verify-service-discovery', {
      ignoreEmptyDirs: ['localappdata/Microsoft/Windows/Caches'],
    })
    pass('sentinel home clean', 'HOME/XDG/APPDATA/LOCALAPPDATA clean (0 files)')

    session.assertWorkspaceClean('verify-service-discovery')
    pass('source tree untouched', 'git status identical')
    console.log(`ALL PASS | verify-service-discovery | 总耗时 ${formatDuration(startedAt)}`)
  } catch (error) {
    keepOnFailure = true
    throw error
  } finally {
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
    fail('verify-service-discovery', error)
    process.exitCode = 2
  }
  if (options?.help) {
    console.log('用法：node run.mjs [--skip-build] [-h|--help]')
  } else if (options) {
    runVerification(options).catch((error) => {
      fail('verify-service-discovery', error)
      process.exitCode = 1
    })
  }
}

/**
 * 模拟应用与启动器构造：负责编译最小 Rust Node 包装器并生成消费方/提供方/服务类模拟应用包。
 * 纯 Node ESM，零第三方依赖。
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { VerificationError } from '../../../common/host-harness/runtime.mjs'

const RUNNER_RUST_SOURCE = `
use std::process::{Command, Stdio};

fn main() {
    let exe = std::env::current_exe().expect("current_exe");
    let script = exe.parent().expect("parent").join("app.mjs");
    let node_bin = std::env::var("FW_SIM_NODE_BIN").unwrap_or_else(|_| "node".to_string());
    let args: Vec<String> = std::env::args().skip(1).collect();
    let status = Command::new(node_bin)
        .arg(script)
        .args(args)
        .stdin(Stdio::inherit())
        .stdout(Stdio::inherit())
        .stderr(Stdio::inherit())
        .status()
        .expect("spawn simulated app node script");
    std::process::exit(status.code().unwrap_or(1));
}
`

export function compileRunnerExe(tempDir) {
  const buildDir = path.join(tempDir, 'sim-runner-build')
  fs.mkdirSync(buildDir, { recursive: true })
  const srcPath = path.join(buildDir, 'runner.rs')
  const exePath = path.join(buildDir, 'sim-runner.exe')
  fs.writeFileSync(srcPath, RUNNER_RUST_SOURCE, 'utf8')
  const res = spawnSync('rustc', ['--edition=2021', '-O', srcPath, '-o', exePath], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 60_000,
  })
  if (res.error || res.status !== 0) {
    throw new VerificationError(
      `编译模拟应用启动器失败：${res.error?.message || res.stderr || res.stdout}`,
    )
  }
  return exePath
}

export function createSimApp(root, runnerExe, {
  id,
  dirName = id,
  name,
  appType = 'desktop-app',
  service = null,
  capabilitiesJson = null,
  iconSvg = null,
  iconText = null,
  commands = [],
  scriptSource,
}) {
  const packageDir = path.join(root, dirName, 'package')
  fs.mkdirSync(packageDir, { recursive: true })
  const packageIcon = iconSvg ? { icon: 'assets/icon.svg' } : (iconText ? { icon: iconText } : {})
  const manifest = {
    type: appType,
    id,
    name,
    version: '1.0.0',
    package: { windowsExecutable: `${id}.exe`, ...packageIcon },
    ...(service ? { service } : {}),
    ...(commands.length > 0 ? { commands } : {}),
  }
  fs.writeFileSync(path.join(packageDir, 'fw-app.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  if (capabilitiesJson !== null) {
    fs.writeFileSync(path.join(packageDir, 'fw-capabilities.json'), capabilitiesJson, 'utf8')
  }
  if (iconSvg) {
    fs.mkdirSync(path.join(packageDir, 'assets'), { recursive: true })
    fs.writeFileSync(path.join(packageDir, 'assets', 'icon.svg'), iconSvg, 'utf8')
  }
  const exePath = path.join(packageDir, `${id}.exe`)
  fs.copyFileSync(runnerExe, exePath)
  fs.writeFileSync(path.join(packageDir, 'app.mjs'), scriptSource, 'utf8')
  return { id, packageDir, exePath }
}

export function consumerAppScript(stateFile) {
  return `
import fs from 'node:fs'
import http from 'node:http'

const STATE_FILE = ${JSON.stringify(stateFile)}
const hostUrl = process.env.FW_HOST_SERVICE_URL || ''
const hostToken = process.env.FW_HOST_SERVICE_TOKEN || ''
const legacyUrl = process.env.FW_HOST_CAPABILITY_URL || ''
const legacyToken = process.env.FW_HOST_CAPABILITY_TOKEN || ''
const controlToken = 'sim-consumer-ctrl-' + process.pid

const controlServer = http.createServer((req, res) => {
  if (req.headers['x-fw-control-token'] !== controlToken) {
    res.writeHead(401, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: false }))
    return
  }
  let body = ''
  req.on('data', chunk => { body += chunk })
  req.on('end', () => {
    const payload = JSON.parse(body || '{}')
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ ok: true }))
    if (payload.action === 'close') {
      setTimeout(() => process.exit(0), 20)
    }
  })
})

const driverServer = http.createServer((req, res) => {
  let body = ''
  req.on('data', chunk => { body += chunk })
  req.on('end', async () => {
    try {
      const cmd = JSON.parse(body || '{}')
      if (cmd.op === 'host-fetch') {
        const headers = {}
        const token = cmd.overrideToken !== undefined ? cmd.overrideToken : hostToken
        if (token) headers['X-FW-Control-Token'] = token
        if (cmd.method === 'POST') headers['Content-Type'] = 'application/json'
        const started = Date.now()
        const response = await fetch(hostUrl + cmd.path, {
          method: cmd.method || 'GET',
          headers,
          body: cmd.method === 'POST' ? JSON.stringify(cmd.body ?? {}) : undefined,
        })
        const elapsedMs = Date.now() - started
        const text = await response.text()
        let json = null
        try { json = JSON.parse(text) } catch {}
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ status: response.status, elapsedMs, json, text }))
        return
      }
      if (cmd.op === 'direct-call') {
        const started = Date.now()
        const response = await fetch(cmd.url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(cmd.bearer ? { Authorization: 'Bearer ' + cmd.bearer } : {}),
          },
          body: JSON.stringify(cmd.body ?? {}),
        })
        const elapsedMs = Date.now() - started
        const json = await response.json()
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ status: response.status, elapsedMs, json }))
        return
      }
      res.writeHead(400, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'unknown op' }))
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: String(err?.message || err) }))
    }
  })
})

controlServer.listen(0, '127.0.0.1', () => {
  const ctrlPort = controlServer.address().port
  driverServer.listen(0, '127.0.0.1', () => {
    const driverPort = driverServer.address().port
    fs.writeFileSync(STATE_FILE, JSON.stringify({
      pid: process.pid,
      driverPort,
      hasServiceUrl: hostUrl.startsWith('http://127.0.0.1:'),
      hasServiceToken: hostToken.length > 16,
      hostServiceUrl: hostUrl,
      hostServiceTokenLength: hostToken.length,
      hasLegacyUrl: Boolean(legacyUrl),
      hasLegacyToken: Boolean(legacyToken),
    }))
    process.stdout.write(JSON.stringify({
      type: 'fw-app-control-ready',
      control: { url: 'http://127.0.0.1:' + ctrlPort, token: controlToken },
    }) + '\\n')
  })
})
`
}

export function providerAppScript({
  mode,
  statsFile,
  businessMarker = 'sim-biz-marker',
  variant = 'default',
  refuseClose = false,
}) {
  return `
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'

const MODE = ${JSON.stringify(mode)}
const STATS_FILE = ${JSON.stringify(statsFile)}
const BIZ_MARKER = ${JSON.stringify(businessMarker)}
const VARIANT = ${JSON.stringify(variant)}
const REFUSE_CLOSE = ${JSON.stringify(refuseClose)}
const controlToken = 'sim-provider-ctrl-' + VARIANT + '-' + process.pid

function recordStat(entry) {
  const existing = fs.existsSync(STATS_FILE) ? JSON.parse(fs.readFileSync(STATS_FILE, 'utf8')) : []
  existing.push({ ...entry, variant: VARIANT, pid: process.pid, ts: Date.now() })
  fs.writeFileSync(STATS_FILE, JSON.stringify(existing))
}

if (MODE === 'starting') {
  // 保持 stdout 打开但不输出 fw-app-control-ready，模拟启动中
  setInterval(() => {}, 60_000)
} else if (MODE === 'noctrl') {
  // 上报窗口位置但不上报 control-ready，模拟运行中但控制通道未就绪
  process.stdout.write(JSON.stringify({
    type: 'fw-app-window-bounds',
    windowBounds: { x: 100, y: 100, width: 600, height: 400 },
  }) + '\\n')
  setInterval(() => {}, 60_000)
} else if (MODE === 'keepalive-delay') {
  // 原始 TCP 服务器：发完完整 HTTP 响应（Content-Length 与 chunked+trailer）后刻意延迟 4.5 秒再关连接
  const heldTimers = new Set()
  const rawControlServer = net.createServer(socket => {
    socket.on('error', () => {})
    let buf = Buffer.alloc(0)
    socket.on('data', chunk => {
      buf = Buffer.concat([buf, chunk])
      const split = buf.indexOf('\\r\\n\\r\\n')
      if (split === -1) return
      const headText = buf.subarray(0, split).toString('utf8')
      const tokenMatch = /x-fw-control-token:\\s*([^\\r\\n]+)/i.exec(headText)
      const contentLenMatch = /content-length:\\s*(\\d+)/i.exec(headText)
      const contentLen = contentLenMatch ? Number(contentLenMatch[1]) : 0
      if (buf.length < split + 4 + contentLen) return
      if (!tokenMatch || tokenMatch[1].trim() !== controlToken) {
        const resBody = JSON.stringify({ ok: false })
        socket.end(
          'HTTP/1.1 401 Unauthorized\\r\\nContent-Type: application/json\\r\\nContent-Length: '
          + Buffer.byteLength(resBody) + '\\r\\nConnection: close\\r\\n\\r\\n' + resBody,
        )
        return
      }
      const bodyText = buf.subarray(split + 4, split + 4 + contentLen).toString('utf8')
      const payload = JSON.parse(bodyText || '{}')
      if (payload.action === 'close') {
        const resBody = JSON.stringify({ ok: true })
        socket.end(
          'HTTP/1.1 200 OK\\r\\nContent-Type: application/json\\r\\nContent-Length: '
          + Buffer.byteLength(resBody) + '\\r\\nConnection: close\\r\\n\\r\\n' + resBody,
        )
        setTimeout(() => process.exit(0), 20)
        return
      }
      if (payload.action === 'getServiceConnection') {
        recordStat({ kind: 'getServiceConnection', protocol: payload.protocol, version: payload.version })
        if (payload.version === '2.0.0') {
          const p1 = '{"connection":{"mode":"chunked-keepalive",'
          const p2 = '"pid":' + process.pid + '}}'
          const raw = 'HTTP/1.1 200 OK\\r\\nContent-Type: application/json\\r\\nTransfer-Encoding: chunked\\r\\nConnection: keep-alive\\r\\n\\r\\n'
            + Buffer.byteLength(p1).toString(16) + ';ext=1\\r\\n' + p1 + '\\r\\n'
            + Buffer.byteLength(p2).toString(16) + '\\r\\n' + p2 + '\\r\\n'
            + '0\\r\\nX-Sim-Trailer: done\\r\\n\\r\\n'
          socket.write(raw)
        } else {
          const resBody = JSON.stringify({ connection: { mode: 'content-length-keepalive', pid: process.pid } })
          const raw = 'HTTP/1.1 200 OK\\r\\nContent-Type: application/json\\r\\nContent-Length: '
            + Buffer.byteLength(resBody) + '\\r\\nConnection: keep-alive\\r\\n\\r\\n' + resBody
          socket.write(raw)
        }
        const timer = setTimeout(() => {
          heldTimers.delete(timer)
          try { socket.end() } catch {}
        }, 4500)
        heldTimers.add(timer)
        socket.on('close', () => {
          clearTimeout(timer)
          heldTimers.delete(timer)
        })
      }
    })
  })
  rawControlServer.listen(0, '127.0.0.1', () => {
    const ctrlPort = rawControlServer.address().port
    process.stdout.write(JSON.stringify({
      type: 'fw-app-control-ready',
      control: { url: 'http://127.0.0.1:' + ctrlPort, token: controlToken },
    }) + '\\n')
  })
} else {
  const bizServer = http.createServer((req, res) => {
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      const payload = JSON.parse(body || '{}')
      if (req.url === '/business/add') {
        if (req.headers.authorization !== 'Bearer ' + BIZ_MARKER) {
          res.writeHead(401, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ ok: false, code: 'UNAUTHORIZED' }))
          return
        }
        recordStat({ kind: 'business-add', text: payload.text })
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: true, saved: payload.text, pid: process.pid }))
        return
      }
      if (req.url === '/business/slow') {
        setTimeout(() => {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ ok: true, slow: true, pid: process.pid }))
        }, 3600)
        return
      }
      if (req.url === '/business/bad-arg') {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: false, code: 'INVALID_ARGUMENT', message: '业务参数不合法' }))
        return
      }
      res.writeHead(404, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: false }))
    })
  })

  const controlServer = http.createServer((req, res) => {
    if (req.headers['x-fw-control-token'] !== controlToken) {
      res.writeHead(401, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: false }))
      return
    }
    let body = ''
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      const payload = JSON.parse(body || '{}')
      if (payload.action === 'close') {
        recordStat({ kind: 'close' })
        if (REFUSE_CLOSE) {
          res.writeHead(409, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ ok: false, error: '模拟旧程序明确拒绝关闭' }))
          return
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: true }))
        setTimeout(() => process.exit(0), 20)
        return
      }
      if (payload.action === 'describeHostShortcuts') {
        recordStat({ kind: 'describeHostShortcuts' })
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({
          hostShortcuts: [{ id: 'open', title: '实时快捷入口-' + VARIANT }],
        }))
        return
      }
      if (payload.action === 'getServiceConnection') {
        recordStat({ kind: 'getServiceConnection', protocol: payload.protocol, version: payload.version })
        if (MODE === 'hang') {
          // 刻意挂起不回包，由宿主 3 秒上限超时断开
          return
        }
        if (MODE === 'errors') {
          if (payload.version === '1.0.0') {
            res.writeHead(503, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ error: { code: 'FW_APP_SERVICE_NOT_READY', message: '模拟业务尚未就绪' } }))
            return
          }
          if (payload.version === '2.0.0') {
            res.writeHead(500, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ error: { code: 'FW_APP_CONNECTION_INFO_FAILED', message: '模拟获取连接失败' } }))
            return
          }
          if (payload.version === '3.0.0') {
            res.writeHead(503, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ error: { code: 'FW_HOST_APP_NOT_RUNNING', message: '提供方不得伪造宿主错误码' } }))
            return
          }
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ connection: 'not-a-json-object' }))
          return
        }
        const bizPort = bizServer.address().port
        if (payload.version === '2.0.0') {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({
            connection: {
              transport: 'http-v2',
              endpoint: { host: '127.0.0.1', port: bizPort, path: '/business' },
              nestedMeta: { flags: [true, false, null], revision: 2 },
            },
          }))
          return
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({
          connection: {
            baseUrl: 'http://127.0.0.1:' + bizPort,
            auth: { scheme: 'bearer', token: BIZ_MARKER },
            capabilities: ['add', 'slow'],
            variant: VARIANT,
            pid: process.pid,
          },
        }))
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true }))
    })
  })

  bizServer.listen(0, '127.0.0.1', () => {
    controlServer.listen(0, '127.0.0.1', () => {
      const ctrlPort = controlServer.address().port
      process.stdout.write(JSON.stringify({
        type: 'fw-app-control-ready',
        control: { url: 'http://127.0.0.1:' + ctrlPort, token: controlToken },
      }) + '\\n')
    })
  })
}
`
}

export function serviceAppScript({ variant }) {
  return `
console.log('SIM_SERVICE_READY:' + ${JSON.stringify(variant)} + ':' + process.pid)
setInterval(() => {}, 60_000)
`
}

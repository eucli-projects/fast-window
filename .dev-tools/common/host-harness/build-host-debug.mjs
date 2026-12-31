#!/usr/bin/env node
/**
 * 统一预构建宿主与 fwin 的 debug 二进制，供后续并行实机验证原子通过 --skip-build 复用。
 *
 * 纯 Node ESM，零第三方依赖。
 */
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { ensureHostBinaries } from './host-binary.mjs'
import { assertNodeModules, assertRepoRoot } from './runtime.mjs'

const SCRIPT_PATH = fileURLToPath(import.meta.url)

const USAGE = `用法：node .dev-tools/common/host-harness/build-host-debug.mjs [选项]

选项：
  -h, --help  显示本帮助

说明：
  按需编译前端 dist/、src-tauri debug 宿主与 fastwindow-cli debug 客户端，
  供并行实机验证通过 --skip-build 共享同一份编译产物。`

export function parseArgs(argv = []) {
  const options = { help: false }
  for (const token of argv) {
    if (token === '-h' || token === '--help') {
      options.help = true
      continue
    }
    throw new Error(`未知参数：${token}`)
  }
  return options
}

function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    process.stdout.write(`${USAGE}\n`)
    return
  }
  const repoRoot = assertRepoRoot(path.dirname(SCRIPT_PATH))
  assertNodeModules(repoRoot)
  const binaries = ensureHostBinaries(repoRoot, { skipBuild: false })
  process.stdout.write(
    `[build-host-debug] READY | rebuilt=${binaries.rebuilt} | host=${binaries.fastWindowExe} | fwin=${binaries.fwDevExe}\n`,
  )
}

const isDirectRun =
  process.argv[1] !== undefined &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url

if (isDirectRun) {
  try {
    main()
  } catch (error) {
    process.stderr.write(`[build-host-debug] FAIL：${String(error?.message || error)}\n`)
    process.exitCode = 1
  }
}

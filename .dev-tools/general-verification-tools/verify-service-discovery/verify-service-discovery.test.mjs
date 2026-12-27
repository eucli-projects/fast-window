import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { parseArgs } from './run.mjs'
import { assertCondition, collectFilesRecursive } from './lib/helpers.mjs'
import { createSimApp } from './lib/sim-apps.mjs'

test('verify-service-discovery: parseArgs handles --skip-build, --help, and rejects unknown args', () => {
  assert.deepEqual(parseArgs([]), { skipBuild: false, help: false })
  assert.deepEqual(parseArgs(['--skip-build']), { skipBuild: true, help: false })
  assert.deepEqual(parseArgs(['--help']), { skipBuild: false, help: true })
  assert.throws(() => parseArgs(['--bogus']), /未知参数/)
})

test('verify-service-discovery: assertCondition and createSimApp generate valid isolated package layout', () => {
  assert.doesNotThrow(() => assertCondition(true, 'should pass'))
  assert.throws(() => assertCondition(false, 'boom'), /boom/)

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-verify-sd-'))
  try {
    const fakeRunner = path.join(dir, 'runner.exe')
    fs.writeFileSync(fakeRunner, 'MZ', 'utf8')
    const app = createSimApp(dir, fakeRunner, {
      id: 'sim-demo',
      name: 'Demo',
      iconSvg: '<svg/>',
      capabilitiesJson: '{"schemaVersion":"1.0.0","services":[]}',
      scriptSource: 'console.log("ok")\n',
    })
    const files = collectFilesRecursive(app.packageDir).map(f => path.relative(app.packageDir, f).replaceAll('\\', '/')).sort()
    assert.deepEqual(files, ['app.mjs', 'assets/icon.svg', 'fw-app.json', 'fw-capabilities.json', 'sim-demo.exe'])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

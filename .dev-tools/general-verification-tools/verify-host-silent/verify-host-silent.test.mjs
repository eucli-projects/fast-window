import assert from 'node:assert/strict'
import test from 'node:test'
import { isWithin, parseArgs, sameBytes } from './run.mjs'

test('verify-host-silent: parseArgs handles --skip-build, --help, and rejects unknown args', () => {
  assert.deepEqual(parseArgs([]), { skipBuild: false, help: false })
  assert.deepEqual(parseArgs(['--skip-build']), { skipBuild: true, help: false })
  assert.deepEqual(parseArgs(['--help']), { skipBuild: false, help: true })
  assert.throws(() => parseArgs(['--unknown']), /未知参数/)
})

test('verify-host-silent: isWithin and sameBytes enforce containment and exact byte equality', () => {
  assert.equal(isWithin('C:\\temp\\session', 'C:\\temp\\session\\data\\apps.json'), true)
  assert.equal(isWithin('C:\\temp\\session', 'C:\\temp\\session-other\\apps.json'), false)
  assert.equal(sameBytes(Buffer.from('abc'), Buffer.from('abc')), true)
  assert.equal(sameBytes(Buffer.from('abc'), Buffer.from('abd')), false)
  assert.equal(sameBytes(null, Buffer.from('abc')), false)
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { SEARCH_LABEL, parseArgs } from './run.mjs'

test('verify-ui-light: parseArgs handles defaults, help, and rejects unknown flags', () => {
  assert.deepEqual(parseArgs([]), { help: false })
  assert.deepEqual(parseArgs(['-h']), { help: true })
  assert.deepEqual(parseArgs(['--help']), { help: true })
  assert.throws(() => parseArgs(['--bad-flag']), /未知参数/)
  assert.equal(SEARCH_LABEL, '搜索应用或插件')
})

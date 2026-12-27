import assert from 'node:assert/strict'
import test from 'node:test'
import { mulberry32, parseArgs, pick, weightedPick } from './run.mjs'

test('verify-ui-property: parseArgs parses seed/steps and rejects out-of-range values', () => {
  assert.deepEqual(parseArgs(['--seed', '42', '--steps', '15']), {
    seed: 42,
    steps: 15,
    help: false,
  })
  assert.deepEqual(parseArgs(['--help']), { seed: 20261212, steps: 30, help: true })
  assert.throws(() => parseArgs(['--steps', '0']), /必须在 1-200 之间/)
  assert.throws(() => parseArgs(['--steps', '201']), /必须在 1-200 之间/)
  assert.throws(() => parseArgs(['--seed', 'abc']), /需要非负整数/)
  assert.throws(() => parseArgs(['--seed']), /需要跟一个整数/)
  assert.throws(() => parseArgs(['--unknown']), /未知参数/)
})

test('verify-ui-property: mulberry32 and pick helpers are deterministic for a fixed seed', () => {
  const rngA = mulberry32(20261212)
  const rngB = mulberry32(20261212)
  assert.deepEqual(
    Array.from({ length: 8 }, () => rngA()),
    Array.from({ length: 8 }, () => rngB()),
  )
  assert.equal(pick(['a', 'b', 'c'], () => 0.5), 'b')
  assert.throws(() => pick([], () => 0), /空候选集合/)
  assert.equal(weightedPick([{ action: 'x', weight: 1 }, { action: 'y', weight: 3 }], () => 0.5), 'y')
})

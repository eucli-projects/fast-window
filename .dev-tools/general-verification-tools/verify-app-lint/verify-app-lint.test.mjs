import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  assertRepoRoot,
  createRustPlaceholders,
  parseArgs,
  removeRustPlaceholders,
  resolveRustEnv,
  restoreSchemas,
  snapshotSchemas,
} from './run.mjs'

test('verify-app-lint: parseArgs handles defaults, scope flags, and rejects conflicts or unknown flags', () => {
  assert.deepEqual(parseArgs([]), { rustTest: false, frontendOnly: false, rustOnly: false, help: false })
  assert.deepEqual(parseArgs(['--rust-test']), { rustTest: true, frontendOnly: false, rustOnly: false, help: false })
  assert.deepEqual(parseArgs(['--frontend-only']), { rustTest: false, frontendOnly: true, rustOnly: false, help: false })
  assert.deepEqual(parseArgs(['--rust-only']), { rustTest: false, frontendOnly: false, rustOnly: true, help: false })
  assert.deepEqual(parseArgs(['-h']), { rustTest: false, frontendOnly: false, rustOnly: false, help: true })
  assert.deepEqual(parseArgs(['--help']), { rustTest: false, frontendOnly: false, rustOnly: false, help: true })
  assert.throws(() => parseArgs(['--frontend-only', '--rust-only']), /不能同时/)
  assert.throws(() => parseArgs(['--frontend-only', '--rust-test']), /不能同时/)
  assert.throws(() => parseArgs(['--rust-only', '--rust-test']), /不能同时/)
  assert.throws(() => parseArgs(['--unknown']), /未知参数/)
})

test('verify-app-lint: schema snapshot restores mutated/deleted json and deletes added json', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-verify-app-lint-'))
  try {
    const schemaDir = path.join(root, 'src-tauri', 'gen', 'schemas')
    fs.mkdirSync(schemaDir, { recursive: true })
    const kept = path.join(schemaDir, 'desktop-schema.json')
    const removed = path.join(schemaDir, 'acl-manifests.json')
    const added = path.join(schemaDir, 'extra.json')
    fs.writeFileSync(kept, '{"v":1}\n', 'utf8')
    fs.writeFileSync(removed, '{"acl":1}\n', 'utf8')

    const snap = snapshotSchemas(root)
    fs.writeFileSync(kept, '{"v":999}\n', 'utf8')
    fs.rmSync(removed)
    fs.writeFileSync(added, '{"extra":true}\n', 'utf8')

    restoreSchemas(snap)
    assert.equal(fs.readFileSync(kept, 'utf8'), '{"v":1}\n')
    assert.equal(fs.readFileSync(removed, 'utf8'), '{"acl":1}\n')
    assert.equal(fs.existsSync(added), false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('verify-app-lint: placeholders only remove self-created dist/index.html and preserve pre-existing dist', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-verify-app-lint-ph-'))
  try {
    const created = createRustPlaceholders(root)
    assert.equal(created.files.length, 1)
    assert.equal(fs.existsSync(path.join(root, 'dist', 'index.html')), true)
    removeRustPlaceholders(created)
    assert.equal(fs.existsSync(path.join(root, 'dist')), false)

    fs.mkdirSync(path.join(root, 'dist'), { recursive: true })
    fs.writeFileSync(path.join(root, 'dist', 'index.html'), 'real-build', 'utf8')
    const untouched = createRustPlaceholders(root)
    assert.equal(untouched.files.length, 0)
    removeRustPlaceholders(untouched)
    assert.equal(fs.readFileSync(path.join(root, 'dist', 'index.html'), 'utf8'), 'real-build')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('verify-app-lint: resolveRustEnv respects explicit CARGO_TARGET_DIR and redirects deep paths', () => {
  const deepRoot = path.join('E:\\', 'a'.repeat(110))
  const redirected = resolveRustEnv(deepRoot, 'src-tauri', {})
  assert.ok(redirected.CARGO_TARGET_DIR.includes('fast-window-cargo-target-src-tauri'))

  const explicit = resolveRustEnv(deepRoot, 'src-tauri', { CARGO_TARGET_DIR: 'E:\\custom-target' })
  assert.equal(explicit.CARGO_TARGET_DIR, 'E:\\custom-target')
})

test('verify-app-lint: assertRepoRoot rejects incomplete workspace', () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'fw-verify-app-lint-bad-'))
  try {
    assert.throws(() => assertRepoRoot(empty), /缺少 package\.json/)
  } finally {
    fs.rmSync(empty, { recursive: true, force: true })
  }
})

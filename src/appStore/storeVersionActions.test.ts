import { describe, expect, it } from 'vitest'
import type { StoreAppEntry, StoreAppVersionEntry } from './catalogTypes'
import {
  buildStoreConfirmCopy,
  filterStoreApps,
  formatStoreBytes,
  formatStoreDate,
  resolveCardPrimaryAction,
  resolveTargetVersionAction,
} from './storeVersionActions'

const SHA = 'a'.repeat(64)

function makeVersion(version: string, extra: Partial<StoreAppVersionEntry> = {}): StoreAppVersionEntry {
  return {
    version,
    publishedAt: '2026-12-29T10:00:00Z',
    platforms: {
      windows: {
        downloadUrl: `https://example.test/app-${version}.zip`,
        sha256: SHA,
        sizeBytes: 7_500_000,
      },
    },
    ...extra,
  }
}

function makeApp(overrides: Partial<StoreAppEntry> = {}): StoreAppEntry {
  const v2 = makeVersion('0.2.0', { changelog: '- 新增历史版本切换\n- 优化界面视觉' })
  const v1 = makeVersion('0.1.0', { changelog: '- 初始版本发布' })
  return {
    type: 'desktop-app',
    id: 'agent-deck',
    name: 'Agent Deck',
    description: '多 Agent 调度桌面视窗',
    summary: '提供集中化的多 Agent 运行态监控、日志回放与快速调度能力。',
    version: '0.2.0',
    icon: { type: 'url', url: 'https://example.test/icon.png' },
    platforms: v2.platforms,
    versions: [v2, v1],
    commands: [{ id: 'open', title: '打开调度台', hotkey: 'Alt+D' }],
    ...overrides,
  }
}

describe('storeVersionActions', () => {
  it('resolveCardPrimaryAction 覆盖未安装、失效、待更新、已是最新与本地版本缺失', () => {
    expect(resolveCardPrimaryAction(undefined, '0.2.0')).toEqual({
      action: 'install',
      broken: false,
      installedVersion: '',
      versionLabel: 'v0.2.0',
    })

    expect(resolveCardPrimaryAction({ id: 'agent-deck', state: 'broken' }, '0.2.0')).toEqual({
      action: 'install',
      broken: true,
      installedVersion: '',
      versionLabel: 'v0.2.0',
    })

    expect(resolveCardPrimaryAction({ id: 'agent-deck', state: 'installed', version: '0.1.0' }, '0.2.0')).toEqual({
      action: 'update',
      broken: false,
      installedVersion: '0.1.0',
      versionLabel: 'v0.1.0 → v0.2.0',
    })

    expect(resolveCardPrimaryAction({ id: 'agent-deck', state: 'installed', version: '0.2.0' }, '0.2.0')).toEqual({
      action: 'latest',
      broken: false,
      installedVersion: '0.2.0',
      versionLabel: 'v0.2.0',
    })

    expect(resolveCardPrimaryAction({ id: 'agent-deck', state: 'installed', version: '0.3.0' }, '0.2.0')).toEqual({
      action: 'latest',
      broken: false,
      installedVersion: '0.3.0',
      versionLabel: 'v0.3.0',
    })

    expect(resolveCardPrimaryAction({ id: 'agent-deck', state: 'installed' }, '0.2.0')).toEqual({
      action: 'update',
      broken: false,
      installedVersion: '',
      versionLabel: '未知 → v0.2.0',
    })
  })

  it('resolveTargetVersionAction 准确区分安装、更新、回退与重装四类意图', () => {
    expect(resolveTargetVersionAction(undefined, '0.1.0')).toEqual({
      taskAction: 'install',
      intent: 'install',
      label: '安装',
      isCurrent: false,
      broken: false,
    })

    expect(resolveTargetVersionAction({ id: 'agent-deck', state: 'broken' }, '0.2.0')).toEqual({
      taskAction: 'install',
      intent: 'install',
      label: '修复安装',
      isCurrent: false,
      broken: true,
    })

    expect(resolveTargetVersionAction({ id: 'agent-deck', state: 'installed', version: '0.1.0' }, '0.2.0')).toEqual({
      taskAction: 'update',
      intent: 'update',
      label: '更新',
      isCurrent: false,
      broken: false,
    })

    expect(resolveTargetVersionAction({ id: 'agent-deck', state: 'installed', version: '0.2.0' }, '0.1.0')).toEqual({
      taskAction: 'update',
      intent: 'downgrade',
      label: '回退',
      isCurrent: false,
      broken: false,
    })

    expect(resolveTargetVersionAction({ id: 'agent-deck', state: 'installed', version: '0.2.0' }, '0.2.0')).toEqual({
      taskAction: 'update',
      intent: 'reinstall',
      label: '重装',
      isCurrent: true,
      broken: false,
    })
  })

  it('buildStoreConfirmCopy 为安装、更新、回退、重装和失效修复生成精准提示文案', () => {
    const app = makeApp()
    const v2 = app.versions[0]
    const v1 = app.versions[1]

    const installCopy = buildStoreConfirmCopy(app, v2, undefined)
    expect(installCopy.title).toBe('安装应用')
    expect(installCopy.confirmLabel).toBe('选择目录并安装')
    expect(installCopy.taskAction).toBe('install')
    expect(installCopy.warning).toBeUndefined()

    const brokenCopy = buildStoreConfirmCopy(app, v2, { id: app.id, state: 'broken' })
    expect(brokenCopy.warning).toContain('失效')
    expect(brokenCopy.taskAction).toBe('install')

    const updateCopy = buildStoreConfirmCopy(app, v2, { id: app.id, state: 'installed', version: '0.1.0' })
    expect(updateCopy.title).toBe('更新应用')
    expect(updateCopy.versionTransition).toBe('v0.1.0 → v0.2.0')
    expect(updateCopy.confirmLabel).toBe('确认更新')

    const downgradeCopy = buildStoreConfirmCopy(app, v1, { id: app.id, state: 'installed', version: '0.2.0' })
    expect(downgradeCopy.title).toBe('切换到历史版本')
    expect(downgradeCopy.versionTransition).toBe('v0.2.0 → v0.1.0')
    expect(downgradeCopy.confirmLabel).toBe('确认回退')
    expect(downgradeCopy.note).toContain('替换')

    const reinstallCopy = buildStoreConfirmCopy(app, v2, { id: app.id, state: 'installed', version: '0.2.0' })
    expect(reinstallCopy.title).toBe('重新安装当前版本')
    expect(reinstallCopy.confirmLabel).toBe('确认重装')
  })

  it('filterStoreApps 按分类与名称/ID/简介/详细介绍/快捷指令关键词联合过滤', () => {
    const desktop = makeApp()
    const service = makeApp({
      type: 'service-app',
      id: 'eucli-box',
      name: 'eucli-box',
      description: 'Agent 核心服务端',
      summary: '后台常驻执行内核',
      commands: [],
    })

    expect(filterStoreApps([desktop, service], '', 'all')).toHaveLength(2)
    expect(filterStoreApps([desktop, service], '', 'desktop-app').map(a => a.id)).toEqual(['agent-deck'])
    expect(filterStoreApps([desktop, service], '', 'service-app').map(a => a.id)).toEqual(['eucli-box'])
    expect(filterStoreApps([desktop, service], '调度台', 'all').map(a => a.id)).toEqual(['agent-deck'])
    expect(filterStoreApps([desktop, service], '常驻执行', 'all').map(a => a.id)).toEqual(['eucli-box'])
    expect(filterStoreApps([desktop, service], 'EUCLI-BOX', 'desktop-app')).toEqual([])
  })

  it('formatStoreBytes 与 formatStoreDate 输出稳定可读文本', () => {
    expect(formatStoreBytes(undefined)).toBe('')
    expect(formatStoreBytes(0)).toBe('0 B')
    expect(formatStoreBytes(1024)).toBe('1.0 KB')
    expect(formatStoreBytes(7_602_529)).toBe('7.3 MB')
    expect(formatStoreDate(undefined)).toBe('')
    expect(formatStoreDate('2026-12-29T15:15:55.827Z')).toBe('2026-12-29')
    expect(formatStoreDate('2026-12-31')).toBe('2026-12-31')
    expect(formatStoreDate('not-a-date')).toBe('')
  })
})

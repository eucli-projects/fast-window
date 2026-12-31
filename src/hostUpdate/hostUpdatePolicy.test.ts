import { describe, expect, it } from 'vitest'
import type { HostUpdateEntry } from '../appStore/catalogTypes'
import type { HostUpdateCheckState } from './useHostUpdateCheck'
import {
  DEFAULT_HOST_UPDATE_CHECK_INTERVAL_MINUTES,
  HOST_UPDATE_CHECK_INTERVAL_OPTIONS,
  HOST_UPDATE_CHECK_INTERVAL_PRESETS,
  evaluateHostUpdateSettingsTransition,
  formatHostUpdateIntervalLabel,
  isHostUpdateVersionDismissed,
  normalizeDismissedHostUpdateVersion,
  normalizeHostAutoUpdatePreferences,
  normalizeHostUpdateCheckIntervalMinutes,
  resolveVisibleHostUpdateBadge,
  shouldShowHostUpdateBadge,
} from './hostUpdatePolicy'

function sampleUpdate(version: string): HostUpdateEntry {
  return {
    id: 'fast-window',
    name: 'Fast Window',
    version,
    platforms: {
      windows: {
        installerType: 'msi',
        downloadUrl: `https://example.com/fast-window-${version}.msi`,
        sha256: 'a'.repeat(64),
        sizeBytes: 18_450_000,
      },
    },
  }
}

describe('宿主自动更新间隔与旧版存储兼容', () => {
  it('默认检查间隔为 60 分钟，允许预设为 30 / 60 / 360', () => {
    expect(DEFAULT_HOST_UPDATE_CHECK_INTERVAL_MINUTES).toBe(60)
    expect(HOST_UPDATE_CHECK_INTERVAL_PRESETS).toEqual([30, 60, 360])
    expect(HOST_UPDATE_CHECK_INTERVAL_OPTIONS).toEqual([
      { value: 30, label: '30 分钟' },
      { value: 60, label: '1 小时' },
      { value: 360, label: '6 小时' },
    ])
    expect(formatHostUpdateIntervalLabel(30)).toBe('30 分钟')
    expect(formatHostUpdateIntervalLabel(60)).toBe('1 小时')
    expect(formatHostUpdateIntervalLabel(360)).toBe('6 小时')
  })

  it('合法预设原样保留，缺失或非法值安全回退为 60 分钟', () => {
    expect(normalizeHostUpdateCheckIntervalMinutes(30)).toBe(30)
    expect(normalizeHostUpdateCheckIntervalMinutes(60)).toBe(60)
    expect(normalizeHostUpdateCheckIntervalMinutes(360)).toBe(360)

    for (const invalid of [
      null,
      undefined,
      0,
      -30,
      15,
      45,
      120,
      720,
      30.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      '30',
      '60',
      '1h',
      true,
      false,
      {},
      [],
    ]) {
      expect(normalizeHostUpdateCheckIntervalMinutes(invalid), String(invalid)).toBe(60)
    }
  })

  it('兼容旧版仅存 hostAutoUpdateCheckEnabled 布尔值的配置', () => {
    expect(normalizeHostAutoUpdatePreferences({ enabled: true })).toEqual({
      enabled: true,
      intervalMinutes: 60,
      dismissedVersion: null,
    })
    expect(normalizeHostAutoUpdatePreferences({ enabled: false })).toEqual({
      enabled: false,
      intervalMinutes: 60,
      dismissedVersion: null,
    })
    expect(normalizeHostAutoUpdatePreferences({ enabled: 'true', intervalMinutes: 'bad', dismissedVersion: 123 })).toEqual({
      enabled: false,
      intervalMinutes: 60,
      dismissedVersion: null,
    })
  })

  it('规范化已忽略版本号：合法 semver 保留规范形态，非法值返回 null', () => {
    expect(normalizeDismissedHostUpdateVersion('1.10.2')).toBe('1.10.2')
    expect(normalizeDismissedHostUpdateVersion('  1.10.2  ')).toBe('1.10.2')
    expect(normalizeDismissedHostUpdateVersion('01.02.03')).toBe('1.2.3')
    for (const invalid of [null, undefined, '', '   ', 'v1.10.2', '1.10', '1.10.2-beta', 'abc', 1102, {}]) {
      expect(normalizeDismissedHostUpdateVersion(invalid), String(invalid)).toBeNull()
    }
  })
})

describe('宿主更新徽章显隐与按版本忽略状态机', () => {
  it('开启自动检查且有未忽略的新版本时展示徽章', () => {
    const update = sampleUpdate('1.11.0')
    const checkState: HostUpdateCheckState = { kind: 'available', update }
    expect(shouldShowHostUpdateBadge({ autoCheckEnabled: true, checkState, dismissedVersion: null })).toBe(true)
    expect(resolveVisibleHostUpdateBadge({ autoCheckEnabled: true, checkState, dismissedVersion: null })).toEqual(update)
  })

  it('忽略同一远端版本后隐藏徽章；更老版本亦保持隐藏', () => {
    const checkState: HostUpdateCheckState = { kind: 'available', update: sampleUpdate('1.10.2') }
    expect(isHostUpdateVersionDismissed('1.10.2', '1.10.2')).toBe(true)
    expect(isHostUpdateVersionDismissed('1.10.1', '1.10.2')).toBe(true)
    expect(shouldShowHostUpdateBadge({ autoCheckEnabled: true, checkState, dismissedVersion: '1.10.2' })).toBe(false)
    expect(resolveVisibleHostUpdateBadge({ autoCheckEnabled: true, checkState, dismissedVersion: '1.10.2' })).toBeNull()
  })

  it('出现高于已忽略版本的更新时自动重新展示徽章', () => {
    const newer = sampleUpdate('1.10.3')
    const checkState: HostUpdateCheckState = { kind: 'available', update: newer }
    expect(isHostUpdateVersionDismissed('1.10.3', '1.10.2')).toBe(false)
    expect(isHostUpdateVersionDismissed('2.0.0', '1.10.2')).toBe(false)
    expect(shouldShowHostUpdateBadge({ autoCheckEnabled: true, checkState, dismissedVersion: '1.10.2' })).toBe(true)
    expect(resolveVisibleHostUpdateBadge({ autoCheckEnabled: true, checkState, dismissedVersion: '1.10.2' })).toEqual(newer)
  })

  it('关闭自动检查时即使有新版本也不展示徽章', () => {
    const checkState: HostUpdateCheckState = { kind: 'available', update: sampleUpdate('1.11.0') }
    expect(shouldShowHostUpdateBadge({ autoCheckEnabled: false, checkState, dismissedVersion: null })).toBe(false)
    expect(resolveVisibleHostUpdateBadge({ autoCheckEnabled: false, checkState, dismissedVersion: null })).toBeNull()
  })

  it.each<HostUpdateCheckState>([
    { kind: 'idle' },
    { kind: 'checking' },
    { kind: 'current', remoteVersion: '1.10.1' },
    { kind: 'missing' },
    { kind: 'error', message: 'network timeout' },
  ])('检查状态为 $kind 时不展示徽章', checkState => {
    expect(shouldShowHostUpdateBadge({ autoCheckEnabled: true, checkState, dismissedVersion: null })).toBe(false)
    expect(resolveVisibleHostUpdateBadge({ autoCheckEnabled: true, checkState, dismissedVersion: null })).toBeNull()
  })
})

describe('设置实时联动判定（开关与频率变更）', () => {
  it('从关闭切到开启时立即触发一次检查', () => {
    expect(
      evaluateHostUpdateSettingsTransition(
        { enabled: false, intervalMinutes: 60, dismissedVersion: null },
        { enabled: true, intervalMinutes: 60, dismissedVersion: null },
      ),
    ).toEqual({
      shouldCheckImmediately: true,
      shouldResetCheckState: false,
    })
  })

  it('从开启切到关闭时停止并重置检查状态', () => {
    expect(
      evaluateHostUpdateSettingsTransition(
        { enabled: true, intervalMinutes: 60, dismissedVersion: null },
        { enabled: false, intervalMinutes: 60, dismissedVersion: null },
      ),
    ).toEqual({
      shouldCheckImmediately: false,
      shouldResetCheckState: true,
    })
  })

  it('开启状态下仅调整检查频率或忽略版本时，不重复触发立即检查也不重置状态', () => {
    expect(
      evaluateHostUpdateSettingsTransition(
        { enabled: true, intervalMinutes: 60, dismissedVersion: null },
        { enabled: true, intervalMinutes: 30, dismissedVersion: null },
      ),
    ).toEqual({
      shouldCheckImmediately: false,
      shouldResetCheckState: false,
    })

    expect(
      evaluateHostUpdateSettingsTransition(
        { enabled: true, intervalMinutes: 60, dismissedVersion: null },
        { enabled: true, intervalMinutes: 60, dismissedVersion: '1.11.0' },
      ),
    ).toEqual({
      shouldCheckImmediately: false,
      shouldResetCheckState: false,
    })
  })
})

import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { cmpSemver, parseSemverStrict } from '../appStore/semver'
import type { HostUpdateEntry } from '../appStore/catalogTypes'
import {
  HOST_UPDATE_CHECK_INTERVAL_PRESETS,
  isHostUpdateVersionDismissed,
  normalizeDismissedHostUpdateVersion,
  normalizeHostUpdateCheckIntervalMinutes,
  shouldShowHostUpdateBadge,
} from './hostUpdatePolicy'

const semverPart = fc.integer({ min: 0, max: 999 })
const semverString = fc.tuple(semverPart, semverPart, semverPart).map(([a, b, c]) => `${a}.${b}.${c}`)

function makeUpdate(version: string): HostUpdateEntry {
  return {
    id: 'fast-window',
    name: 'Fast Window',
    version,
    platforms: {
      windows: {
        installerType: 'msi',
        downloadUrl: `https://example.com/fast-window-${version}.msi`,
        sha256: 'b'.repeat(64),
      },
    },
  }
}

describe('宿主更新策略属性', () => {
  it('检查间隔规范化对任意输入恒落入合法预设集合且幂等', () => {
    fc.assert(
      fc.property(fc.anything(), raw => {
        const normalized = normalizeHostUpdateCheckIntervalMinutes(raw)
        expect(HOST_UPDATE_CHECK_INTERVAL_PRESETS).toContain(normalized)
        expect(normalizeHostUpdateCheckIntervalMinutes(normalized)).toBe(normalized)
      }),
    )
  })

  it('忽略版本规范化对任意输入不抛错且幂等', () => {
    fc.assert(
      fc.property(fc.anything(), raw => {
        const normalized = normalizeDismissedHostUpdateVersion(raw)
        if (normalized !== null) {
          expect(parseSemverStrict(normalized)).not.toBeNull()
        }
        expect(normalizeDismissedHostUpdateVersion(normalized)).toBe(normalized)
      }),
    )
  })

  it('版本忽略满足单调性：仅高于已忽略版本才重新展示', () => {
    fc.assert(
      fc.property(semverString, semverString, (remoteVersion, dismissedVersion) => {
        const remote = parseSemverStrict(remoteVersion)!
        const dismissed = parseSemverStrict(dismissedVersion)!
        const cmp = cmpSemver(remote, dismissed)
        const isDismissed = isHostUpdateVersionDismissed(remoteVersion, dismissedVersion)
        expect(isDismissed).toBe(cmp <= 0)

        const visible = shouldShowHostUpdateBadge({
          autoCheckEnabled: true,
          checkState: { kind: 'available', update: makeUpdate(remoteVersion) },
          dismissedVersion,
        })
        expect(visible).toBe(cmp > 0)
      }),
    )
  })

  it('关闭自动检查时对任意新版本与忽略状态恒隐藏徽章', () => {
    fc.assert(
      fc.property(semverString, fc.option(semverString, { nil: null }), (remoteVersion, dismissedVersion) => {
        expect(
          shouldShowHostUpdateBadge({
            autoCheckEnabled: false,
            checkState: { kind: 'available', update: makeUpdate(remoteVersion) },
            dismissedVersion,
          }),
        ).toBe(false)
      }),
    )
  })
})

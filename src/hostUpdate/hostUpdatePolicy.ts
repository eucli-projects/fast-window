import type { HostUpdateEntry } from '../appStore/catalogTypes'
import { cmpSemver, parseSemverStrict } from '../appStore/semver'
import type { HostUpdateCheckState } from './useHostUpdateCheck'

export const HOST_UPDATE_CHECK_INTERVAL_PRESETS = [30, 60, 360] as const

export type HostUpdateCheckIntervalMinutes = (typeof HOST_UPDATE_CHECK_INTERVAL_PRESETS)[number]

export const DEFAULT_HOST_UPDATE_CHECK_INTERVAL_MINUTES: HostUpdateCheckIntervalMinutes = 60

export const HOST_UPDATE_CHECK_INTERVAL_OPTIONS: ReadonlyArray<{
  value: HostUpdateCheckIntervalMinutes
  label: string
}> = [
  { value: 30, label: '30 分钟' },
  { value: 60, label: '1 小时' },
  { value: 360, label: '6 小时' },
]

export interface HostAutoUpdatePreferences {
  enabled: boolean
  intervalMinutes: HostUpdateCheckIntervalMinutes
  dismissedVersion: string | null
}

export interface HostUpdateBadgeVisibilityInput {
  autoCheckEnabled: boolean
  checkState: HostUpdateCheckState
  dismissedVersion: string | null
}

export interface HostUpdateSettingsTransition {
  shouldCheckImmediately: boolean
  shouldResetCheckState: boolean
}

export function formatHostUpdateIntervalLabel(minutes: HostUpdateCheckIntervalMinutes): string {
  const matched = HOST_UPDATE_CHECK_INTERVAL_OPTIONS.find(option => option.value === minutes)
  return matched ? matched.label : '1 小时'
}

export function normalizeHostUpdateCheckIntervalMinutes(raw: unknown): HostUpdateCheckIntervalMinutes {
  if (typeof raw !== 'number' || !Number.isInteger(raw)) {
    return DEFAULT_HOST_UPDATE_CHECK_INTERVAL_MINUTES
  }
  for (const preset of HOST_UPDATE_CHECK_INTERVAL_PRESETS) {
    if (preset === raw) return preset
  }
  return DEFAULT_HOST_UPDATE_CHECK_INTERVAL_MINUTES
}

export function normalizeDismissedHostUpdateVersion(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const parsed = parseSemverStrict(raw)
  if (!parsed) return null
  return `${parsed.major}.${parsed.minor}.${parsed.patch}`
}

export function normalizeHostAutoUpdatePreferences(raw: {
  enabled?: unknown
  intervalMinutes?: unknown
  dismissedVersion?: unknown
}): HostAutoUpdatePreferences {
  return {
    enabled: raw.enabled === true,
    intervalMinutes: normalizeHostUpdateCheckIntervalMinutes(raw.intervalMinutes),
    dismissedVersion: normalizeDismissedHostUpdateVersion(raw.dismissedVersion),
  }
}

export function isHostUpdateVersionDismissed(remoteVersion: string, dismissedVersion: string | null): boolean {
  const dismissed = normalizeDismissedHostUpdateVersion(dismissedVersion)
  if (!dismissed) return false
  const remoteParsed = parseSemverStrict(remoteVersion)
  const dismissedParsed = parseSemverStrict(dismissed)
  if (!remoteParsed || !dismissedParsed) {
    return String(remoteVersion || '').trim() === dismissed
  }
  return cmpSemver(remoteParsed, dismissedParsed) <= 0
}

export function resolveVisibleHostUpdateBadge(input: HostUpdateBadgeVisibilityInput): HostUpdateEntry | null {
  if (!input.autoCheckEnabled) return null
  if (input.checkState.kind !== 'available') return null
  if (isHostUpdateVersionDismissed(input.checkState.update.version, input.dismissedVersion)) {
    return null
  }
  return input.checkState.update
}

export function shouldShowHostUpdateBadge(input: HostUpdateBadgeVisibilityInput): boolean {
  return resolveVisibleHostUpdateBadge(input) !== null
}

export function evaluateHostUpdateSettingsTransition(
  prev: HostAutoUpdatePreferences,
  next: HostAutoUpdatePreferences,
): HostUpdateSettingsTransition {
  if (!prev.enabled && next.enabled) {
    return { shouldCheckImmediately: true, shouldResetCheckState: false }
  }
  if (prev.enabled && !next.enabled) {
    return { shouldCheckImmediately: false, shouldResetCheckState: true }
  }
  return { shouldCheckImmediately: false, shouldResetCheckState: false }
}

import {
  HOST_AUTO_UPDATE_CHECK_ENABLED_KEY,
  HOST_AUTO_UPDATE_CHECK_INTERVAL_MINUTES_KEY,
  HOST_UPDATE_DISMISSED_VERSION_KEY,
} from '../constants'
import {
  configureHostUpdateSchedule,
  readHostAppStorageValue,
  removeHostAppStorageValue,
  writeHostAppStorageValue,
} from '../host/hostUpdateBridge'
import {
  normalizeDismissedHostUpdateVersion,
  normalizeHostAutoUpdatePreferences,
  normalizeHostUpdateCheckIntervalMinutes,
  type HostAutoUpdatePreferences,
  type HostUpdateCheckIntervalMinutes,
} from './hostUpdatePolicy'

export const HOST_AUTO_UPDATE_CHECK_SETTINGS_CHANGED_EVENT = 'fast-window:host-auto-update-check-settings-changed'

function dispatchPreferencesChanged(preferences: HostAutoUpdatePreferences): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(
    new CustomEvent<HostAutoUpdatePreferences>(HOST_AUTO_UPDATE_CHECK_SETTINGS_CHANGED_EVENT, {
      detail: preferences,
    }),
  )
}

export async function getHostAutoUpdatePreferences(): Promise<HostAutoUpdatePreferences> {
  const [enabled, intervalMinutes, dismissedVersion] = await Promise.all([
    readHostAppStorageValue(HOST_AUTO_UPDATE_CHECK_ENABLED_KEY),
    readHostAppStorageValue(HOST_AUTO_UPDATE_CHECK_INTERVAL_MINUTES_KEY),
    readHostAppStorageValue(HOST_UPDATE_DISMISSED_VERSION_KEY),
  ])
  return normalizeHostAutoUpdatePreferences({
    enabled,
    intervalMinutes,
    dismissedVersion,
  })
}

export async function getHostAutoUpdateCheckEnabled(): Promise<boolean> {
  const saved = await readHostAppStorageValue(HOST_AUTO_UPDATE_CHECK_ENABLED_KEY)
  return saved === true
}

export async function syncHostUpdateSchedule(
  enabled: boolean,
  intervalMinutes: HostUpdateCheckIntervalMinutes,
): Promise<void> {
  await configureHostUpdateSchedule(enabled, normalizeHostUpdateCheckIntervalMinutes(intervalMinutes))
}

export async function setHostAutoUpdateCheckEnabled(enabled: boolean): Promise<HostAutoUpdatePreferences> {
  const current = await getHostAutoUpdatePreferences()
  await writeHostAppStorageValue(HOST_AUTO_UPDATE_CHECK_ENABLED_KEY, enabled)
  const next: HostAutoUpdatePreferences = {
    ...current,
    enabled,
  }
  await syncHostUpdateSchedule(next.enabled, next.intervalMinutes)
  dispatchPreferencesChanged(next)
  return next
}

export async function setHostAutoUpdateCheckIntervalMinutes(
  intervalMinutes: HostUpdateCheckIntervalMinutes,
): Promise<HostAutoUpdatePreferences> {
  const normalizedInterval = normalizeHostUpdateCheckIntervalMinutes(intervalMinutes)
  const current = await getHostAutoUpdatePreferences()
  await writeHostAppStorageValue(HOST_AUTO_UPDATE_CHECK_INTERVAL_MINUTES_KEY, normalizedInterval)
  const next: HostAutoUpdatePreferences = {
    ...current,
    intervalMinutes: normalizedInterval,
  }
  await syncHostUpdateSchedule(next.enabled, next.intervalMinutes)
  dispatchPreferencesChanged(next)
  return next
}

export async function dismissHostUpdateVersion(version: string): Promise<HostAutoUpdatePreferences> {
  const normalized = normalizeDismissedHostUpdateVersion(version)
  if (!normalized) {
    throw new Error('忽略的版本号不是 x.y.z 格式')
  }
  const current = await getHostAutoUpdatePreferences()
  await writeHostAppStorageValue(HOST_UPDATE_DISMISSED_VERSION_KEY, normalized)
  const next: HostAutoUpdatePreferences = {
    ...current,
    dismissedVersion: normalized,
  }
  dispatchPreferencesChanged(next)
  return next
}

export async function clearDismissedHostUpdateVersion(): Promise<HostAutoUpdatePreferences> {
  const current = await getHostAutoUpdatePreferences()
  await removeHostAppStorageValue(HOST_UPDATE_DISMISSED_VERSION_KEY)
  const next: HostAutoUpdatePreferences = {
    ...current,
    dismissedVersion: null,
  }
  dispatchPreferencesChanged(next)
  return next
}

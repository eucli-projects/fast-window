import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { APP_STORAGE_ID } from '../constants'
import type { HostUpdateCheckIntervalMinutes } from '../hostUpdate/hostUpdatePolicy'

export const HOST_UPDATE_CHECK_TICK_EVENT = 'fast-window:host-update-check-tick'
export type HostUpdateUnlistenFn = UnlistenFn

export async function readHostAppStorageValue(key: string): Promise<unknown> {
  return invoke<unknown | null>('storage_get', {
    pluginId: APP_STORAGE_ID,
    key,
  })
}

export async function writeHostAppStorageValue(key: string, value: unknown): Promise<void> {
  await invoke('storage_set', {
    pluginId: APP_STORAGE_ID,
    key,
    value,
  })
}

export async function removeHostAppStorageValue(key: string): Promise<void> {
  await invoke('storage_remove', {
    pluginId: APP_STORAGE_ID,
    key,
  })
}

export async function configureHostUpdateSchedule(
  enabled: boolean,
  intervalMinutes: HostUpdateCheckIntervalMinutes,
): Promise<void> {
  await invoke('host_update_schedule_configure', {
    enabled,
    intervalMinutes,
  })
}

export function listenHostUpdateCheckTick(handler: () => void): Promise<UnlistenFn> {
  return listen(HOST_UPDATE_CHECK_TICK_EVENT, () => {
    handler()
  })
}

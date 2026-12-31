import { invoke } from '@tauri-apps/api/core'
import { APP_STORAGE_ID, APP_STORE_SOURCES_KEY } from '../constants'
import {
  normalizeStoreSourcesState,
  toPersistedStoreSources,
  type StoreSourcesState,
} from '../appStore/storeSources'

export async function loadStoreSourcesState(): Promise<StoreSourcesState> {
  const saved = await invoke<unknown | null>('storage_get', {
    pluginId: APP_STORAGE_ID,
    key: APP_STORE_SOURCES_KEY,
  }).catch(() => null)
  return normalizeStoreSourcesState(saved)
}

export async function saveStoreSourcesState(state: StoreSourcesState): Promise<void> {
  await invoke('storage_set', {
    pluginId: APP_STORAGE_ID,
    key: APP_STORE_SOURCES_KEY,
    value: toPersistedStoreSources(state),
  })
}

import { invoke } from '@tauri-apps/api/core'
import {
  APP_STORAGE_ID,
  HOME_BROWSE_LAYOUT_KEY,
  HOME_ITEM_ORDER_KEY,
  LEGACY_PLUGIN_BROWSE_LAYOUT_KEY,
  type HomeBrowseLayout,
} from '../constants'
import { normalizeBrowseLayout } from '../utils'
import { normalizeHomeItemOrder } from '../components/home/homeItemOrder'

export async function loadHomeBrowseLayout(): Promise<HomeBrowseLayout> {
  const saved = await invoke<unknown | null>('storage_get', {
    pluginId: APP_STORAGE_ID,
    key: HOME_BROWSE_LAYOUT_KEY,
  }).catch(() => null)
  if (saved !== null && saved !== undefined) {
    return normalizeBrowseLayout(saved)
  }
  // 读旧写新：兼容旧版保存的布局偏好，不丢用户的视图习惯。
  const legacy = await invoke<unknown | null>('storage_get', {
    pluginId: APP_STORAGE_ID,
    key: LEGACY_PLUGIN_BROWSE_LAYOUT_KEY,
  }).catch(() => null)
  return normalizeBrowseLayout(legacy)
}

export async function saveHomeBrowseLayout(layout: HomeBrowseLayout): Promise<void> {
  await invoke('storage_set', {
    pluginId: APP_STORAGE_ID,
    key: HOME_BROWSE_LAYOUT_KEY,
    value: layout,
  })
}

export async function loadHomeItemOrder(): Promise<string[]> {
  const saved = await invoke<unknown | null>('storage_get', {
    pluginId: APP_STORAGE_ID,
    key: HOME_ITEM_ORDER_KEY,
  }).catch(() => null)
  return normalizeHomeItemOrder(saved)
}

export async function saveHomeItemOrder(orderIds: readonly string[]): Promise<void> {
  await invoke('storage_set', {
    pluginId: APP_STORAGE_ID,
    key: HOME_ITEM_ORDER_KEY,
    value: normalizeHomeItemOrder(orderIds),
  })
}

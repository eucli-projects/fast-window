import { invoke } from '@tauri-apps/api/core'
import {
  APP_STORAGE_ID,
  HOME_DESKTOP_POSITIONS_KEY,
  LEGACY_HOME_ITEM_ORDER_KEY,
} from '../constants'
import {
  normalizeDesktopPositions,
  normalizeLegacyOrderIds,
  type HomeDesktopPositions,
} from '../components/home/desktopGridLayout'

export interface LoadedHomeDesktopPositions {
  positions: HomeDesktopPositions
  legacyOrder: string[]
}

export async function loadHomeDesktopPositions(): Promise<LoadedHomeDesktopPositions> {
  const saved = await invoke<unknown | null>('storage_get', {
    pluginId: APP_STORAGE_ID,
    key: HOME_DESKTOP_POSITIONS_KEY,
  }).catch(() => null)
  const positions = normalizeDesktopPositions(saved)
  if (Object.keys(positions).length > 0) {
    return { positions, legacyOrder: [] }
  }
  // 读旧写新：兼容旧版线性排序列表，首次加载时无缝平铺到桌面网格坐标。
  const legacy = await invoke<unknown | null>('storage_get', {
    pluginId: APP_STORAGE_ID,
    key: LEGACY_HOME_ITEM_ORDER_KEY,
  }).catch(() => null)
  return { positions: {}, legacyOrder: normalizeLegacyOrderIds(legacy) }
}

export async function saveHomeDesktopPositions(positions: HomeDesktopPositions): Promise<void> {
  await invoke('storage_set', {
    pluginId: APP_STORAGE_ID,
    key: HOME_DESKTOP_POSITIONS_KEY,
    value: normalizeDesktopPositions(positions),
  })
}

import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  APP_STORAGE_ID,
  HOME_BROWSE_LAYOUT_KEY,
  HOME_ITEM_ORDER_KEY,
  LEGACY_PLUGIN_BROWSE_LAYOUT_KEY,
} from '../constants'
import {
  loadHomeBrowseLayout,
  loadHomeItemOrder,
  saveHomeBrowseLayout,
  saveHomeItemOrder,
} from './homePreferences'

const storage = new Map<string, unknown>()
const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke }))

function storageKey(pluginId: unknown, key: unknown): string {
  return `${String(pluginId)}:${String(key)}`
}

describe('主页布局与排序偏好（读旧写新与持久化）', () => {
  beforeEach(() => {
    storage.clear()
    invoke.mockReset()
    invoke.mockImplementation(async (command: string, args?: Record<string, unknown>) => {
      if (command === 'storage_get') {
        const composite = storageKey(args?.pluginId, args?.key)
        return storage.has(composite) ? storage.get(composite) : null
      }
      if (command === 'storage_set') {
        storage.set(storageKey(args?.pluginId, args?.key), args?.value)
        return null
      }
      throw new Error(`unexpected command: ${command}`)
    })
  })

  it('缺少新布局键时平滑继承旧版 pluginBrowseLayout，异常值安全回落到 list', async () => {
    storage.set(storageKey(APP_STORAGE_ID, LEGACY_PLUGIN_BROWSE_LAYOUT_KEY), 'icon')
    await expect(loadHomeBrowseLayout()).resolves.toBe('icon')

    storage.set(storageKey(APP_STORAGE_ID, LEGACY_PLUGIN_BROWSE_LAYOUT_KEY), 'unknown-mode')
    await expect(loadHomeBrowseLayout()).resolves.toBe('list')
  })

  it('同时存在新旧布局键时优先读取新键，写入时只落新键（读旧写新）', async () => {
    storage.set(storageKey(APP_STORAGE_ID, LEGACY_PLUGIN_BROWSE_LAYOUT_KEY), 'icon')
    await saveHomeBrowseLayout('grid')

    expect(storage.get(storageKey(APP_STORAGE_ID, HOME_BROWSE_LAYOUT_KEY))).toBe('grid')
    expect(storage.get(storageKey(APP_STORAGE_ID, LEGACY_PLUGIN_BROWSE_LAYOUT_KEY))).toBe('icon')
    await expect(loadHomeBrowseLayout()).resolves.toBe('grid')
  })

  it('主页排序顺序写入时自动归一去重，读取损坏数据时安全返回空数组', async () => {
    await saveHomeItemOrder([' app:b ', '', 'app:a', 'app:b'])
    expect(storage.get(storageKey(APP_STORAGE_ID, HOME_ITEM_ORDER_KEY))).toEqual(['app:b', 'app:a'])
    await expect(loadHomeItemOrder()).resolves.toEqual(['app:b', 'app:a'])

    storage.set(storageKey(APP_STORAGE_ID, HOME_ITEM_ORDER_KEY), { broken: true })
    await expect(loadHomeItemOrder()).resolves.toEqual([])
  })

  it('存储读取异常或新键存在非法值时安全回落而不抛错', async () => {
    storage.set(storageKey(APP_STORAGE_ID, HOME_BROWSE_LAYOUT_KEY), 'invalid-value')
    storage.set(storageKey(APP_STORAGE_ID, LEGACY_PLUGIN_BROWSE_LAYOUT_KEY), 'icon')
    await expect(loadHomeBrowseLayout()).resolves.toBe('list')

    invoke.mockRejectedValueOnce(new Error('io-error')).mockRejectedValueOnce(new Error('io-error'))
    await expect(loadHomeBrowseLayout()).resolves.toBe('list')

    invoke.mockRejectedValueOnce(new Error('io-error'))
    await expect(loadHomeItemOrder()).resolves.toEqual([])
  })
})

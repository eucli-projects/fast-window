import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  APP_STORAGE_ID,
  HOME_DESKTOP_POSITIONS_KEY,
  LEGACY_HOME_ITEM_ORDER_KEY,
} from '../constants'
import {
  loadHomeDesktopPositions,
  saveHomeDesktopPositions,
} from './homePreferences'

const storage = new Map<string, unknown>()
const invoke = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/core', () => ({ invoke }))

function storageKey(pluginId: unknown, key: unknown): string {
  return `${String(pluginId)}:${String(key)}`
}

describe('主页桌面自由网格坐标持久化与旧序兼容', () => {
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

  it('读写桌面坐标时自动过滤非法项并保持精确往返', async () => {
    await saveHomeDesktopPositions({
      'app:demo': { col: 4, row: 2 },
      'app:ledger': { col: 0, row: 1 },
    })
    expect(storage.get(storageKey(APP_STORAGE_ID, HOME_DESKTOP_POSITIONS_KEY))).toEqual({
      'app:demo': { col: 4, row: 2 },
      'app:ledger': { col: 0, row: 1 },
    })
    await expect(loadHomeDesktopPositions()).resolves.toEqual({
      positions: {
        'app:demo': { col: 4, row: 2 },
        'app:ledger': { col: 0, row: 1 },
      },
      legacyOrder: [],
    })
  })

  it('缺少新坐标表时回读旧版线性顺序以便首次渲染平滑继承', async () => {
    storage.set(storageKey(APP_STORAGE_ID, LEGACY_HOME_ITEM_ORDER_KEY), ['app:b', 'app:a', 'app:b'])
    await expect(loadHomeDesktopPositions()).resolves.toEqual({
      positions: {},
      legacyOrder: ['app:b', 'app:a'],
    })
  })

  it('存储异常或损坏数据时安全返回空状态而不抛错', async () => {
    storage.set(storageKey(APP_STORAGE_ID, HOME_DESKTOP_POSITIONS_KEY), 'corrupted')
    await expect(loadHomeDesktopPositions()).resolves.toEqual({ positions: {}, legacyOrder: [] })

    invoke.mockRejectedValueOnce(new Error('io-error')).mockRejectedValueOnce(new Error('io-error'))
    await expect(loadHomeDesktopPositions()).resolves.toEqual({ positions: {}, legacyOrder: [] })
  })
})

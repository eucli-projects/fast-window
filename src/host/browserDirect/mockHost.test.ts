import { describe, expect, it } from 'vitest'
import { mockInvoke, resetMockHostStateForTest } from './mockHost'
import { parseBrowserDirectPreviewHostUpdate } from './previewHostUpdate'

describe('browser-direct 宿主更新存储与预览配置', () => {
  it('默认无预览参数时保持关闭且支持读写检查间隔与忽略版本', async () => {
    resetMockHostStateForTest('')
    expect(await mockInvoke('storage_get', { pluginId: '__app', key: 'hostAutoUpdateCheckEnabled' })).toBe(false)
    expect(await mockInvoke('storage_get', { pluginId: '__app', key: 'hostAutoUpdateCheckIntervalMinutes' })).toBe(60)
    expect(await mockInvoke('storage_get', { pluginId: '__app', key: 'hostUpdateDismissedVersion' })).toBeNull()

    await mockInvoke('storage_set', { pluginId: '__app', key: 'hostAutoUpdateCheckEnabled', value: true })
    await mockInvoke('storage_set', { pluginId: '__app', key: 'hostAutoUpdateCheckIntervalMinutes', value: 30 })
    await mockInvoke('storage_set', { pluginId: '__app', key: 'hostUpdateDismissedVersion', value: '1.11.0' })

    expect(await mockInvoke('storage_get', { pluginId: '__app', key: 'hostAutoUpdateCheckEnabled' })).toBe(true)
    expect(await mockInvoke('storage_get', { pluginId: '__app', key: 'hostAutoUpdateCheckIntervalMinutes' })).toBe(30)
    expect(await mockInvoke('storage_get', { pluginId: '__app', key: 'hostUpdateDismissedVersion' })).toBe('1.11.0')

    await expect(
      mockInvoke('host_update_schedule_configure', { enabled: true, intervalMinutes: 30 }),
    ).resolves.toEqual({ enabled: true, intervalMinutes: 30 })
  })

  it('带 ?previewHostUpdate=1.11.0 时自动开启模拟检查并提供确定性目标版本', async () => {
    expect(parseBrowserDirectPreviewHostUpdate('')).toBeNull()
    expect(parseBrowserDirectPreviewHostUpdate('?previewHostUpdate=1.11.0')).toEqual({
      remoteVersion: '1.11.0',
      currentVersion: '1.10.1',
    })
    expect(parseBrowserDirectPreviewHostUpdate('?previewHostUpdate=1')).toEqual({
      remoteVersion: '1.11.0',
      currentVersion: '1.10.1',
    })
    expect(parseBrowserDirectPreviewHostUpdate('?previewHostUpdate=2.0.0&previewCurrentVersion=1.9.0')).toEqual({
      remoteVersion: '2.0.0',
      currentVersion: '1.9.0',
    })
    expect(parseBrowserDirectPreviewHostUpdate('?previewHostUpdate=invalid')).toBeNull()

    resetMockHostStateForTest('?previewHostUpdate=1.11.0')
    expect(await mockInvoke('storage_get', { pluginId: '__app', key: 'hostAutoUpdateCheckEnabled' })).toBe(true)
    expect(await mockInvoke('storage_get', { pluginId: '__app', key: 'hostAutoUpdateCheckIntervalMinutes' })).toBe(60)
  })
})

import { describe, expect, it } from 'vitest'
import { DEFAULT_APP_STORE_CATALOG_URL } from '../constants'
import {
  OFFICIAL_STORE_SOURCE,
  OFFICIAL_STORE_SOURCE_ID,
  addCustomStoreSource,
  createDefaultStoreSourcesState,
  deriveStoreSourceName,
  getActiveStoreSource,
  normalizeStoreSourcesState,
  removeCustomStoreSource,
  selectStoreSource,
  toPersistedStoreSources,
  validateStoreSourceUrl,
} from './storeSources'

describe('storeSources 多商店源模型', () => {
  it('默认仅包含内置官方商店且不可删除', () => {
    const initial = createDefaultStoreSourcesState()
    expect(initial.activeId).toBe(OFFICIAL_STORE_SOURCE_ID)
    expect(initial.sources).toEqual([OFFICIAL_STORE_SOURCE])
    expect(getActiveStoreSource(initial)).toEqual(OFFICIAL_STORE_SOURCE)

    const afterDeleteOfficial = removeCustomStoreSource(initial, OFFICIAL_STORE_SOURCE_ID)
    expect(afterDeleteOfficial.sources).toEqual([OFFICIAL_STORE_SOURCE])
    expect(afterDeleteOfficial.activeId).toBe(OFFICIAL_STORE_SOURCE_ID)
  })

  it('validateStoreSourceUrl 允许 https 与本地回环调试地址，拒绝远端明文 http 与非法协议', () => {
    expect(validateStoreSourceUrl('https://store.example.test/catalog.json')).toEqual({
      ok: true,
      url: 'https://store.example.test/catalog.json',
    })
    expect(validateStoreSourceUrl('  http://127.0.0.1:8080/catalog.json  ')).toEqual({
      ok: true,
      url: 'http://127.0.0.1:8080/catalog.json',
    })
    expect(validateStoreSourceUrl('http://localhost:3000/index.json').ok).toBe(true)

    expect(validateStoreSourceUrl('').ok).toBe(false)
    expect(validateStoreSourceUrl('http://remote.example.test/catalog.json').ok).toBe(false)
    expect(validateStoreSourceUrl('file:///C:/catalog.json').ok).toBe(false)
    expect(validateStoreSourceUrl('javascript:alert(1)').ok).toBe(false)
    expect(validateStoreSourceUrl('not a url').ok).toBe(false)
  })

  it('deriveStoreSourceName 优先使用自定义名称，留空时按链接自动命名', () => {
    expect(deriveStoreSourceName('https://store.example.test/catalog.json', ' 团队内测源 ')).toBe('团队内测源')
    expect(
      deriveStoreSourceName('https://raw.githubusercontent.com/acme/my-store/main/catalog.json', ''),
    ).toBe('acme/my-store')
    expect(deriveStoreSourceName('https://apps.example.test/v2/catalog.json')).toBe('apps.example.test')
  })

  it('支持添加、防重、切换与删除自定义商店；删除当前选中商店自动回落官方商店', () => {
    const base = createDefaultStoreSourcesState()

    // 与官方商店重复应拒绝
    const dupOfficial = addCustomStoreSource(base, { url: DEFAULT_APP_STORE_CATALOG_URL })
    expect(dupOfficial.ok).toBe(false)

    // 添加自定义商店 A
    const addedA = addCustomStoreSource(base, {
      name: '内测商店',
      url: 'https://beta.example.test/catalog.json',
    })
    expect(addedA.ok).toBe(true)
    if (!addedA.ok) return
    expect(addedA.added.builtin).toBe(false)
    expect(addedA.added.name).toBe('内测商店')
    expect(addedA.state.sources).toHaveLength(2)

    // 重复添加同一链接应拒绝
    const dupA = addCustomStoreSource(addedA.state, {
      name: '重复名',
      url: 'https://beta.example.test/catalog.json',
    })
    expect(dupA.ok).toBe(false)

    // 添加自定义商店 B 并切换至 A
    const addedB = addCustomStoreSource(addedA.state, {
      url: 'https://mirror.example.test/catalog.json',
    })
    expect(addedB.ok).toBe(true)
    if (!addedB.ok) return

    const switchedA = selectStoreSource(addedB.state, addedA.added.id)
    expect(switchedA.activeId).toBe(addedA.added.id)
    expect(getActiveStoreSource(switchedA).url).toBe('https://beta.example.test/catalog.json')

    // 删除非当前选中的 B，保持 A 仍为当前选中
    const removedB = removeCustomStoreSource(switchedA, addedB.added.id)
    expect(removedB.activeId).toBe(addedA.added.id)
    expect(removedB.sources).toHaveLength(2)

    // 删除当前选中的 A，自动回落到官方商店
    const removedA = removeCustomStoreSource(removedB, addedA.added.id)
    expect(removedA.activeId).toBe(OFFICIAL_STORE_SOURCE_ID)
    expect(removedA.sources).toEqual([OFFICIAL_STORE_SOURCE])
  })

  it('持久化序列化与恢复能过滤畸形项并保持官方商店唯一置顶', () => {
    const base = createDefaultStoreSourcesState()
    const added = addCustomStoreSource(base, {
      name: '团队源',
      url: 'https://team.example.test/catalog.json',
    })
    expect(added.ok).toBe(true)
    if (!added.ok) return
    const selected = selectStoreSource(added.state, added.added.id)
    const payload = toPersistedStoreSources(selected)
    expect(payload.customSources).toHaveLength(1)

    const restored = normalizeStoreSourcesState(payload)
    expect(restored).toEqual(selected)

    // 畸形与重复项自动过滤，缺失 activeId 回落官方商店
    const sanitized = normalizeStoreSourcesState({
      activeId: 'missing-id',
      customSources: [
        { id: 'official', name: '伪官方', url: 'https://evil.example.test/catalog.json' },
        { id: 'bad-http', name: '明文', url: 'http://remote.example.test/catalog.json' },
        { id: 'dup-official', name: '重复官方', url: DEFAULT_APP_STORE_CATALOG_URL },
        { id: 'custom-1', name: '合法源', url: 'https://ok.example.test/catalog.json' },
      ],
    })
    expect(sanitized.activeId).toBe(OFFICIAL_STORE_SOURCE_ID)
    expect(sanitized.sources.map(s => s.id)).toEqual([OFFICIAL_STORE_SOURCE_ID, 'custom-1'])
  })
})

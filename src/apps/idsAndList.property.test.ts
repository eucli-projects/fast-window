import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import type { HomeListItem } from '../constants'
import type { RegisteredApp } from './types'
import { generateSafeId } from './ids'
import {
  buildRegisteredAppListItems,
  parseRegisteredAppListItemId,
  registeredAppListItemId,
  registeredAppShortcutListItemId,
} from './listItems'
import { filterListItems } from '../searchFilter'
import {
  moveDesktopItem,
  normalizeDesktopPositions,
  resolveDesktopLayout,
  type HomeDesktopPositions,
} from '../components/home/desktopGridLayout'

const SAFE_ID = fc.stringMatching(/^[A-Za-z0-9_-]{1,16}$/)
const TEXT = fc.string({ maxLength: 24 }).map(value => `n${value}`)
const HOSTILE_TEXT = fc.constantFrom(
  '',
  ' ',
  '\t\n',
  '__proto__',
  'constructor',
  'prototype',
  '..\\..\\etc\\passwd',
  'a/b/c',
  'C:\\Program Files\\App',
  '🚀 emoji 应用',
  'İstanbul',
  'ＡＢＣ',
  'a'.repeat(31) + '-b',
  'x'.repeat(10_000),
)
const SHORTCUT = fc.record({
  id: SAFE_ID,
  title: TEXT,
  icon: fc.option(fc.constant('△'), { nil: undefined }),
  hotkey: fc.option(fc.constant('Alt+O'), { nil: undefined }),
})
const APP = fc.record({
  id: SAFE_ID,
  name: TEXT,
  path: fc.string({ maxLength: 40 }),
  icon: fc.option(fc.constant('△'), { nil: undefined }),
  commands: fc.uniqueArray(SHORTCUT, { selector: shortcut => shortcut.id, maxLength: 4 }),
})

function toRegisteredApp(raw: {
  id: string
  name: string
  path: string
  icon: string | undefined
  commands: Array<{ id: string; title: string; icon?: string; hotkey?: string }>
}): RegisteredApp {
  return {
    id: raw.id,
    name: raw.name,
    path: raw.path,
    icon: raw.icon ?? '',
    displayMode: 'default',
    commands: raw.commands,
    autoStart: false,
  }
}

function toHomeItem(raw: { id: string; name: string; keyword: string | undefined }): HomeListItem {
  return {
    id: `app:${raw.id}`,
    kind: 'app',
    appId: raw.id,
    name: raw.name,
    description: raw.name,
    icon: 'x',
    keyword: raw.keyword,
    running: false,
  }
}

const FILTER_ITEM = fc.record({
  id: SAFE_ID,
  name: fc.string({ maxLength: 20 }),
  keyword: fc.option(fc.string({ maxLength: 20 }), { nil: undefined }),
})

describe('应用 ID 归一属性', () => {
  it('任意文本生成的 ID 都是合法、可复现且幂等的安全标识', () => {
    fc.assert(
      fc.property(fc.oneof(fc.string(), HOSTILE_TEXT), name => {
        const id = generateSafeId(name)
        expect(id.length).toBeGreaterThan(0)
        expect(id.length).toBeLessThanOrEqual(32)
        expect(id).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
        expect(generateSafeId(id)).toBe(id)
        expect(generateSafeId(name)).toBe(id)
      }),
    )
  })

  it('空串与纯符号文本回落到默认 ID，不产生路径或原型污染键', () => {
    expect(generateSafeId('')).toBe('untitled')
    expect(generateSafeId('   ')).toBe('untitled')
    expect(generateSafeId('🚀🚀')).toBe('untitled')
    expect(generateSafeId('__proto__')).toBe('proto')
    expect(generateSafeId('constructor')).toBe('constructor')
    expect(generateSafeId('a'.repeat(31) + '-b')).toBe('a'.repeat(31))
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })
})

describe('列表项 ID 属性', () => {
  it('应用与快捷入口 ID 组合后解析回原选择', () => {
    fc.assert(
      fc.property(SAFE_ID, SAFE_ID, (appId, shortcutId) => {
        expect(parseRegisteredAppListItemId(registeredAppListItemId(appId))).toEqual({ type: 'app', appId })
        expect(parseRegisteredAppListItemId(registeredAppShortcutListItemId(appId, shortcutId))).toEqual({
          type: 'appShortcut',
          appId,
          shortcutId,
        })
      }),
    )
  })

  it('任意条目 ID 文本都不崩溃且落在三类选择之内', () => {
    fc.assert(
      fc.property(fc.oneof(fc.string(), HOSTILE_TEXT), itemId => {
        const selection = parseRegisteredAppListItemId(itemId)
        expect(['app', 'appShortcut', 'unknown']).toContain(selection.type)
        if (selection.type === 'app') expect(itemId.startsWith('app:')).toBe(true)
        if (selection.type === 'appShortcut') expect(itemId.startsWith('app-shortcut:')).toBe(true)
      }),
    )
  })
})

describe('注册应用列表构建属性', () => {
  it('每个应用只产生应用本体和已登记的快捷入口，数量、顺序和角标准确', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(APP, { selector: app => app.id, maxLength: 5 }),
        rawApps => {
          const apps = rawApps.map(toRegisteredApp)
          const items = buildRegisteredAppListItems(apps, {})
          const expectedCount = apps.length + apps.reduce((total, app) => total + app.commands.length, 0)
          expect(items).toHaveLength(expectedCount)

          let cursor = 0
          for (const app of apps) {
            const appItem = items[cursor]
            expect(appItem.kind).toBe('app')
            expect(appItem.iconBadge).toBeUndefined()
            expect(appItem.id).toBe(registeredAppListItemId(app.id))
            expect(parseRegisteredAppListItemId(appItem.id)).toEqual({ type: 'app', appId: app.id })
            cursor += 1

            for (const shortcut of app.commands) {
              const shortcutItem = items[cursor]
              expect(shortcutItem.kind).toBe('appShortcut')
              expect(shortcutItem.iconBadge).toBe('shortcut-command')
              expect(shortcutItem.icon).toBe(shortcut.icon || appItem.icon)
              expect(shortcutItem.id).toBe(registeredAppShortcutListItemId(app.id, shortcut.id))
              expect(parseRegisteredAppListItemId(shortcutItem.id)).toEqual({
                type: 'appShortcut',
                appId: app.id,
                shortcutId: shortcut.id,
              })
              cursor += 1
            }
          }
          expect(cursor).toBe(items.length)
          expect(buildRegisteredAppListItems(apps, {}).map(item => item.id)).toEqual(
            items.map(item => item.id),
          )
        },
      ),
    )
  })
})

describe('列表搜索过滤属性', () => {
  it('空查询保持原列表引用，非空查询保持输入顺序的子序列', () => {
    fc.assert(
      fc.property(fc.array(FILTER_ITEM, { maxLength: 10 }), fc.oneof(fc.string(), HOSTILE_TEXT), (rawItems, query) => {
        const items = rawItems.map(toHomeItem)
        expect(filterListItems(items, '')).toBe(items)

        const filtered = filterListItems(items, query)
        let lastIndex = -1
        for (const item of filtered) {
          const index = items.indexOf(item)
          expect(index).toBeGreaterThan(lastIndex)
          lastIndex = index
        }
      }),
    )
  })

  it('过滤是大小写与首尾空白不敏感的幂等谓词', () => {
    fc.assert(
      fc.property(fc.array(FILTER_ITEM, { maxLength: 10 }), fc.oneof(fc.string(), HOSTILE_TEXT), (rawItems, query) => {
        const items = rawItems.map(toHomeItem)
        const filtered = filterListItems(items, query)
        const needle = query.trim().toLowerCase()

        expect(filterListItems(items, query.trim())).toEqual(filtered)
        expect(filterListItems(items, needle)).toEqual(filtered)
        expect(filterListItems(filtered, query)).toEqual(filtered)

        const expected = items.filter(item => {
          const keyword = item.keyword?.toLowerCase() || ''
          return needle === '' || item.name.toLowerCase().includes(needle) || keyword.includes(needle)
        })
        expect(filtered).toEqual(expected)
      }),
    )
  })
})

describe('V5 主页自由桌面网格坐标属性', () => {
  const coordArb = fc.record({
    col: fc.integer({ min: 0, max: 14 }),
    row: fc.integer({ min: 0, max: 8 }),
  })

  it('resolveDesktopLayout 对任意坐标集与列数保持零重叠双射，且全部落于可视列内', () => {
    const scenarioArb = fc.uniqueArray(SAFE_ID, { maxLength: 12 }).chain(appIds => {
      const ids = appIds.map(id => `app:${id}`)
      const posEntries = ids.length > 0
        ? fc.array(fc.tuple(fc.oneof(fc.constantFrom(...ids), HOSTILE_TEXT), coordArb), { maxLength: 16 })
        : fc.constant([] as Array<[string, { col: number; row: number }]>)
      return fc.tuple(
        fc.constant(appIds),
        posEntries,
        fc.integer({ min: 1, max: 12 }),
      )
    })

    fc.assert(
      fc.property(scenarioArb, ([appIds, entries, columns]) => {
        const items = appIds.map(id => toHomeItem({ id, name: id, keyword: undefined }))
        const rawPositions: Record<string, unknown> = {}
        for (const [key, coord] of entries) rawPositions[key] = coord
        const normalized = normalizeDesktopPositions(rawPositions)

        const resolved = resolveDesktopLayout(items, normalized, columns)
        expect(resolved.placements).toHaveLength(items.length)
        expect(new Set(resolved.placements.map(p => p.item.id))).toEqual(new Set(items.map(i => i.id)))

        const occupiedCells = new Set<string>()
        for (const placement of resolved.placements) {
          expect(placement.col).toBeGreaterThanOrEqual(0)
          expect(placement.col).toBeLessThan(columns)
          expect(placement.row).toBeGreaterThanOrEqual(0)
          const cellKey = `${placement.col},${placement.row}`
          expect(occupiedCells.has(cellKey)).toBe(false)
          occupiedCells.add(cellKey)

          const saved = normalized[placement.item.id]
          if (saved && saved.col < columns) {
            expect(placement.col).toBe(saved.col)
            expect(placement.row).toBe(saved.row)
            expect(placement.reflowed).toBe(false)
          }
        }
      }),
    )
  })

  it('moveDesktopItem 拖到任意空格或已占格后始终保持零重叠且保留未涉宽屏坐标', () => {
    const moveScenarioArb = fc.uniqueArray(SAFE_ID, { minLength: 1, maxLength: 10 }).chain(appIds => {
      const ids = appIds.map(id => `app:${id}`)
      return fc.tuple(
        fc.constant(appIds),
        fc.array(fc.tuple(fc.constantFrom(...ids), coordArb), { maxLength: 12 }),
        fc.integer({ min: 1, max: 10 }),
        fc.constantFrom(...ids),
        coordArb,
      )
    })

    fc.assert(
      fc.property(moveScenarioArb, ([appIds, entries, columns, draggedId, target]) => {
        const items = appIds.map(id => toHomeItem({ id, name: id, keyword: undefined }))
        const raw: HomeDesktopPositions = {}
        for (const [key, coord] of entries) raw[key] = coord
        const initial = normalizeDesktopPositions(raw)

        const before = resolveDesktopLayout(items, initial, columns)
        const clampedTarget = {
          col: Math.max(0, Math.min(columns - 1, target.col)),
          row: Math.max(0, target.row),
        }
        const targetOccupant = before.placements.find(
          p => p.col === clampedTarget.col && p.row === clampedTarget.row,
        )?.item.id

        const next = moveDesktopItem(items, initial, columns, draggedId, clampedTarget)
        const after = resolveDesktopLayout(items, next, columns)

        expect(after.placements).toHaveLength(items.length)
        const cells = new Set(after.placements.map(p => `${p.col},${p.row}`))
        expect(cells.size).toBe(items.length)
        expect(after.byId[draggedId]).toMatchObject(clampedTarget)

        // 未卷入此次移动的宽屏折行条目，其原始列坐标必须完好保留
        for (const item of items) {
          if (item.id === draggedId || item.id === targetOccupant) continue
          const saved = initial[item.id]
          if (saved && saved.col >= columns) {
            expect(next[item.id]).toEqual(saved)
          }
        }
      }),
    )
  })
})

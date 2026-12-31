import { describe, expect, it } from 'vitest'
import type { HomeListItem } from '../../constants'
import {
  applyHomeItemOrder,
  extractMuuriOrderedIds,
  normalizeHomeItemOrder,
} from './homeItemOrder'

function makeItem(id: string, name = id): HomeListItem {
  return {
    id,
    kind: 'app',
    appId: id.replace(/^app:/, ''),
    name,
    description: '',
    icon: 'A',
    running: false,
  }
}

describe('V5 主页条目排序模型（Muuri 排序持久化）', () => {
  it('normalizeHomeItemOrder 过滤非字符串/空白并按首次出现去重', () => {
    expect(normalizeHomeItemOrder(null)).toEqual([])
    expect(normalizeHomeItemOrder('app:a')).toEqual([])
    expect(normalizeHomeItemOrder([' app:b ', '', '   ', 123, 'app:a', 'app:b'])).toEqual([
      'app:b',
      'app:a',
    ])
  })

  it('applyHomeItemOrder 按保存顺序重排，自动剔除已卸载条目并把新装条目追加到末尾', () => {
    const items = [makeItem('app:a'), makeItem('app:b'), makeItem('app:c'), makeItem('app:new')]
    const ordered = applyHomeItemOrder(items, ['app:c', 'app:deleted', 'app:a'])
    expect(ordered.map(item => item.id)).toEqual(['app:c', 'app:a', 'app:b', 'app:new'])
  })

  it('applyHomeItemOrder 在空排序时返回原引用', () => {
    const items = [makeItem('app:a'), makeItem('app:b')]
    expect(applyHomeItemOrder(items, [])).toBe(items)
  })

  it('extractMuuriOrderedIds 从 Muuri 节点读取 data-home-item-id 并忽略缺失或重复项', () => {
    const fakeNodes = [
      { dataset: { homeItemId: 'app:b' } },
      { dataset: {} },
      null,
      { dataset: { homeItemId: 'app:a' } },
      { dataset: { homeItemId: 'app:b' } },
    ] as unknown as Array<HTMLElement | null>
    expect(extractMuuriOrderedIds(fakeNodes)).toEqual(['app:b', 'app:a'])
  })
})

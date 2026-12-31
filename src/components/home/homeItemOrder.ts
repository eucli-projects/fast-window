import type { HomeListItem } from '../../constants'

export function normalizeHomeItemOrder(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const id = item.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

export function applyHomeItemOrder(
  items: readonly HomeListItem[],
  orderIds: readonly string[],
): HomeListItem[] {
  const normalizedOrder = normalizeHomeItemOrder(orderIds)
  if (!normalizedOrder.length || items.length <= 1) return items as HomeListItem[]

  const byId = new Map(items.map(item => [item.id, item]))
  const ordered: HomeListItem[] = []
  for (const id of normalizedOrder) {
    const hit = byId.get(id)
    if (!hit) continue
    ordered.push(hit)
    byId.delete(id)
  }
  for (const item of items) {
    if (byId.has(item.id)) ordered.push(item)
  }
  return ordered
}

export function extractMuuriOrderedIds(elements: Iterable<HTMLElement | undefined | null>): string[] {
  const seen = new Set<string>()
  const ids: string[] = []
  for (const el of elements) {
    const id = String(el?.dataset?.homeItemId ?? '').trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  return ids
}

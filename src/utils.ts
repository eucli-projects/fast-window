import type { HomeBrowseLayout } from './constants'

export function normalizeBrowseLayout(value: unknown): HomeBrowseLayout {
  if (value === 'grid') return 'grid'
  if (value === 'icon') return 'icon'
  return 'list'
}

export function isDataImageUrl(value: string): boolean {
  return value.startsWith('data:image/')
}

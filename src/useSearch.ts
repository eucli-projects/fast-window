import { useMemo, useState } from 'react'
import type { HomeListItem } from './constants'
import { filterListItems } from './searchFilter'

export function useSearch(items: HomeListItem[]) {
  const [query, setQuery] = useState('')

  const filtered = useMemo(() => filterListItems(items, query), [query, items])

  return { query, setQuery, filtered }
}

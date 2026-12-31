import { DEFAULT_APP_STORE_CATALOG_URL } from '../constants'

export const OFFICIAL_STORE_SOURCE_ID = 'official'
const MAX_SOURCE_NAME_LEN = 40
const SAFE_SOURCE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/

export interface StoreSource {
  id: string
  name: string
  url: string
  builtin: boolean
}

export interface StoreSourcesState {
  activeId: string
  sources: StoreSource[]
}

export interface PersistedStoreSourcesPayload {
  activeId: string
  customSources: Array<{
    id: string
    name: string
    url: string
  }>
}

export const OFFICIAL_STORE_SOURCE: StoreSource = {
  id: OFFICIAL_STORE_SOURCE_ID,
  name: '官方商店',
  url: DEFAULT_APP_STORE_CATALOG_URL,
  builtin: true,
}

export function createDefaultStoreSourcesState(): StoreSourcesState {
  return {
    activeId: OFFICIAL_STORE_SOURCE_ID,
    sources: [OFFICIAL_STORE_SOURCE],
  }
}

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase()
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '[::1]' || lower === '::1'
}

export function validateStoreSourceUrl(
  raw: string,
): { ok: true; url: string } | { ok: false; error: string } {
  const trimmed = String(raw ?? '').trim()
  if (!trimmed) return { ok: false, error: '请输入商店链接' }

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return { ok: false, error: '链接格式无效，请输入完整的 https:// 地址' }
  }

  if (parsed.protocol === 'https:') {
    return { ok: true, url: parsed.toString() }
  }
  if (parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname)) {
    return { ok: true, url: parsed.toString() }
  }
  if (parsed.protocol === 'http:') {
    return { ok: false, error: '远程商店链接必须使用 https:// 协议' }
  }
  return { ok: false, error: '链接协议不支持，请使用 https:// 地址' }
}

export function deriveStoreSourceName(url: string, rawName?: string): string {
  const custom = String(rawName ?? '').trim().slice(0, MAX_SOURCE_NAME_LEN)
  if (custom) return custom
  try {
    const parsed = new URL(url)
    if (parsed.hostname.toLowerCase() === 'raw.githubusercontent.com') {
      const segments = parsed.pathname.split('/').filter(Boolean)
      if (segments.length >= 2) return `${segments[0]}/${segments[1]}`.slice(0, MAX_SOURCE_NAME_LEN)
    }
    return (parsed.host || '自定义商店').slice(0, MAX_SOURCE_NAME_LEN)
  } catch {
    return '自定义商店'
  }
}

function buildUniqueCustomSourceId(name: string, existingIds: ReadonlySet<string>): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28)
  const base = `custom-${slug || 'store'}`
  if (!existingIds.has(base)) return base
  let index = 2
  while (existingIds.has(`${base}-${index}`)) index += 1
  return `${base}-${index}`
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

export function normalizeStoreSourcesState(raw: unknown): StoreSourcesState {
  const sources: StoreSource[] = [OFFICIAL_STORE_SOURCE]
  const seenIds = new Set<string>([OFFICIAL_STORE_SOURCE_ID])
  const seenUrls = new Set<string>([OFFICIAL_STORE_SOURCE.url.toLowerCase()])

  if (isPlainObject(raw) && Array.isArray(raw.customSources)) {
    for (const item of raw.customSources) {
      if (!isPlainObject(item)) continue
      const validated = validateStoreSourceUrl(typeof item.url === 'string' ? item.url : '')
      if (!validated.ok) continue
      const urlKey = validated.url.toLowerCase()
      if (seenUrls.has(urlKey)) continue

      const rawId = typeof item.id === 'string' ? item.id.trim() : ''
      if (rawId === OFFICIAL_STORE_SOURCE_ID) continue
      const name = deriveStoreSourceName(validated.url, typeof item.name === 'string' ? item.name : '')
      const id =
        rawId && SAFE_SOURCE_ID_RE.test(rawId) && !seenIds.has(rawId)
          ? rawId
          : buildUniqueCustomSourceId(name, seenIds)
      seenIds.add(id)
      seenUrls.add(urlKey)
      sources.push({ id, name, url: validated.url, builtin: false })
    }
  }

  const rawActiveId = isPlainObject(raw) && typeof raw.activeId === 'string' ? raw.activeId.trim() : ''
  const activeId = seenIds.has(rawActiveId) ? rawActiveId : OFFICIAL_STORE_SOURCE_ID
  return { activeId, sources }
}

export function toPersistedStoreSources(state: StoreSourcesState): PersistedStoreSourcesPayload {
  return {
    activeId: state.activeId,
    customSources: state.sources
      .filter(source => !source.builtin)
      .map(({ id, name, url }) => ({ id, name, url })),
  }
}

export function getActiveStoreSource(state: StoreSourcesState): StoreSource {
  return state.sources.find(source => source.id === state.activeId) ?? OFFICIAL_STORE_SOURCE
}

export function addCustomStoreSource(
  state: StoreSourcesState,
  input: { name?: string; url: string },
): { ok: true; state: StoreSourcesState; added: StoreSource } | { ok: false; error: string } {
  const validated = validateStoreSourceUrl(input.url)
  if (!validated.ok) return validated

  const urlKey = validated.url.toLowerCase()
  if (state.sources.some(source => source.url.toLowerCase() === urlKey)) {
    return { ok: false, error: '该商店链接已存在，无需重复添加' }
  }

  const existingIds = new Set(state.sources.map(source => source.id))
  const name = deriveStoreSourceName(validated.url, input.name)
  const added: StoreSource = {
    id: buildUniqueCustomSourceId(name, existingIds),
    name,
    url: validated.url,
    builtin: false,
  }
  return {
    ok: true,
    added,
    state: {
      activeId: state.activeId,
      sources: [...state.sources, added],
    },
  }
}

export function removeCustomStoreSource(state: StoreSourcesState, id: string): StoreSourcesState {
  const target = state.sources.find(source => source.id === id)
  if (!target || target.builtin) return state
  const nextSources = state.sources.filter(source => source.id !== id)
  const nextActiveId = state.activeId === id ? OFFICIAL_STORE_SOURCE_ID : state.activeId
  return { activeId: nextActiveId, sources: nextSources }
}

export function selectStoreSource(state: StoreSourcesState, id: string): StoreSourcesState {
  if (!state.sources.some(source => source.id === id)) return state
  if (state.activeId === id) return state
  return { ...state, activeId: id }
}

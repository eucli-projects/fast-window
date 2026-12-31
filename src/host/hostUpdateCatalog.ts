import { DEFAULT_APP_STORE_CATALOG_URL } from '../constants'
import { fetchStoreCatalog } from '../appStore/catalogClient'
import type { StoreCatalog } from '../appStore/catalogTypes'

const HOST_UPDATE_CATALOG_FETCH_TIMEOUT_MS = 25_000

export function fetchHostUpdateCatalog(signal?: AbortSignal): Promise<StoreCatalog> {
  return fetchStoreCatalog(DEFAULT_APP_STORE_CATALOG_URL, HOST_UPDATE_CATALOG_FETCH_TIMEOUT_MS, signal)
}

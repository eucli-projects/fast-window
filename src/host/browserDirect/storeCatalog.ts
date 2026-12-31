import { DEFAULT_APP_STORE_CATALOG_URL } from '../../constants'
import { fetchStoreCatalog } from '../../appStore/catalogClient'
import type { StoreCatalog } from '../../appStore/catalogTypes'
import { buildPreviewStoreDemoCatalog, isBrowserDirectStoreDemoEnabled } from './previewStoreDemo'

const STORE_CATALOG_FETCH_TIMEOUT_MS = 25_000

export function fetchMainStoreCatalog(
  url = DEFAULT_APP_STORE_CATALOG_URL,
  signal?: AbortSignal,
): Promise<StoreCatalog> {
  if (url === DEFAULT_APP_STORE_CATALOG_URL && isBrowserDirectStoreDemoEnabled()) {
    return Promise.resolve(buildPreviewStoreDemoCatalog())
  }
  return fetchStoreCatalog(url, STORE_CATALOG_FETCH_TIMEOUT_MS, signal)
}

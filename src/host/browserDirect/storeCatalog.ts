import { DEFAULT_APP_STORE_CATALOG_URL } from '../../constants'
import { fetchStoreCatalog } from '../../appStore/catalogClient'
import type { StoreCatalog } from '../../appStore/catalogTypes'
import { buildPreviewStoreDemoCatalog, isBrowserDirectStoreDemoEnabled } from './previewStoreDemo'

const STORE_CATALOG_FETCH_TIMEOUT_MS = 25_000

export function fetchMainStoreCatalog(signal?: AbortSignal): Promise<StoreCatalog> {
  if (isBrowserDirectStoreDemoEnabled()) {
    return Promise.resolve(buildPreviewStoreDemoCatalog())
  }
  return fetchStoreCatalog(DEFAULT_APP_STORE_CATALOG_URL, STORE_CATALOG_FETCH_TIMEOUT_MS, signal)
}

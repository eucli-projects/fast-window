import { DEFAULT_APP_STORE_CATALOG_URL } from '../../constants'
import { fetchStoreCatalog } from '../../appStore/catalogClient'
import type { StoreCatalog } from '../../appStore/catalogTypes'
import { readCurrentBrowserDirectPreviewHostUpdate } from './previewHostUpdate'

const HOST_UPDATE_CATALOG_FETCH_TIMEOUT_MS = 25_000
const PREVIEW_MOCK_SHA256 = '6f4b7e2c9a1d5f8034c7b2e19a0d4f6c8b3e2a1f5c9d7e0b4a6f8c2e1d3b5a79'
const PREVIEW_MOCK_SIZE_BYTES = 18_450_000

export function fetchHostUpdateCatalog(signal?: AbortSignal): Promise<StoreCatalog> {
  const preview = readCurrentBrowserDirectPreviewHostUpdate()
  if (preview) {
    return Promise.resolve({
      catalogVersion: 2,
      generatedAt: '2026-12-31T00:00:00Z',
      host: {
        id: 'fast-window',
        name: 'Fast Window',
        version: preview.remoteVersion,
        platforms: {
          windows: {
            installerType: 'msi',
            downloadUrl: `https://github.com/eucli-projects/fast-window/releases/download/v${preview.remoteVersion}/fast-window-${preview.remoteVersion}-windows-x64.msi`,
            sha256: PREVIEW_MOCK_SHA256,
            sizeBytes: PREVIEW_MOCK_SIZE_BYTES,
          },
        },
      },
      apps: [],
    })
  }
  return fetchStoreCatalog(DEFAULT_APP_STORE_CATALOG_URL, HOST_UPDATE_CATALOG_FETCH_TIMEOUT_MS, signal)
}

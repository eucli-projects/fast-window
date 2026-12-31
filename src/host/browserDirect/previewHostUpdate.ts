import { parseSemverStrict } from '../../appStore/semver'

export interface BrowserDirectPreviewHostUpdateConfig {
  remoteVersion: string
  currentVersion: string
}

const DEFAULT_PREVIEW_REMOTE_VERSION = '1.11.0'
const DEFAULT_PREVIEW_CURRENT_VERSION = '1.10.1'

function canonicalSemver(raw: string | null): string | null {
  if (!raw) return null
  const parsed = parseSemverStrict(raw)
  if (!parsed) return null
  return `${parsed.major}.${parsed.minor}.${parsed.patch}`
}

export function parseBrowserDirectPreviewHostUpdate(search: string): BrowserDirectPreviewHostUpdateConfig | null {
  const params = new URLSearchParams(search)
  const rawRemote = params.get('previewHostUpdate')
  if (rawRemote === null) return null

  const trimmed = rawRemote.trim()
  let remoteVersion: string | null = null
  if (trimmed === '1' || trimmed.toLowerCase() === 'true') {
    remoteVersion = DEFAULT_PREVIEW_REMOTE_VERSION
  } else {
    remoteVersion = canonicalSemver(trimmed)
  }
  if (!remoteVersion) return null

  const currentVersion = canonicalSemver(params.get('previewCurrentVersion')) ?? DEFAULT_PREVIEW_CURRENT_VERSION
  return { remoteVersion, currentVersion }
}

export function readCurrentBrowserDirectPreviewHostUpdate(): BrowserDirectPreviewHostUpdateConfig | null {
  if (typeof window === 'undefined' || !window.location) return null
  return parseBrowserDirectPreviewHostUpdate(window.location.search)
}

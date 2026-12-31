import type { AppKind, RegisteredAppShortcut } from '../apps/types'
import { cmpSemver, parseSemverStrict } from './semver'
import type {
  HostUpdateAsset,
  HostUpdateEntry,
  HostUpdateVersionEntry,
  StoreAppEntry,
  StoreAppVersionEntry,
  StoreCatalog,
  StoreDownloadAsset,
  StoreImageIconRef,
} from './catalogTypes'

const SAFE_ID_RE = /^[A-Za-z0-9_-]+$/
const SHA256_RE = /^[a-fA-F0-9]{64}$/
const COMMAND_ICON_DATA_URL_MAX_LEN = 700 * 1024

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function text(value: unknown, field: string, required = true): string {
  if (typeof value !== 'string') {
    if (!required && value === undefined) return ''
    throw new Error(`${field} must be a string`)
  }
  const s = value.replace(/\r\n?/g, '\n').trim()
  if (required && !s) throw new Error(`${field} is required`)
  return s
}

function optionalText(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined
  const s = text(value, field, false)
  return s || undefined
}

function pickOptionalText(
  primary: unknown,
  fallback: unknown,
  primaryField: string,
  fallbackField: string,
): string | undefined {
  const first = optionalText(primary, primaryField)
  const second = optionalText(fallback, fallbackField)
  return first ?? second
}

function safeId(value: unknown, field: string): string {
  const id = text(value, field)
  if (!SAFE_ID_RE.test(id)) throw new Error(`${field} is invalid`)
  return id
}

function semver(value: unknown, field: string): string {
  const version = text(value, field)
  if (!parseSemverStrict(version)) throw new Error(`${field} must be strict semver x.y.z`)
  return version
}

function httpsUrl(value: unknown, field: string): string {
  const url = text(value, field)
  if (!/^https:\/\//i.test(url)) throw new Error(`${field} must be an https URL`)
  return url
}

function optionalHttpsUrl(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined
  return httpsUrl(value, field)
}

function sha256(value: unknown, field: string): string {
  const hash = text(value, field).toLowerCase()
  if (!SHA256_RE.test(hash)) throw new Error(`${field} must be a sha256 hex string`)
  return hash
}

function appKind(value: unknown, field: string): AppKind {
  // 历史条目没有 type 字段，按桌面应用兼容处理。
  if (value === undefined) return 'desktop-app'
  const kind = text(value, field)
  if (kind === 'desktop-app' || kind === 'service-app') return kind
  throw new Error(`${field} must be desktop-app | service-app`)
}

function optionalSizeBytes(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${field} must be a non-negative integer`)
  }
  return value
}

function parseImageIcon(value: unknown, field: string): StoreImageIconRef {
  if (!isPlainObject(value)) throw new Error(`${field} must be an icon object`)
  const type = text(value.type, `${field}.type`)
  if (type === 'url') return { type, url: httpsUrl(value.url, `${field}.url`) }
  if (type === 'data') {
    const dataUrl = text(value.dataUrl, `${field}.dataUrl`)
    if (!dataUrl.startsWith('data:image/')) throw new Error(`${field}.dataUrl must be a data:image URL`)
    return { type, dataUrl }
  }
  throw new Error(`${field}.type must be url | data`)
}

function isShortIconText(icon: string): boolean {
  return icon.length <= 8 && !/[\\/.:]/.test(icon)
}

function parseCommandIcon(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined
  const icon = text(value, field)
  if (icon.startsWith('data:image/') && icon.length > COMMAND_ICON_DATA_URL_MAX_LEN) {
    throw new Error(`${field} is too long`)
  }
  if (!icon.startsWith('data:image/') && !isShortIconText(icon)) throw new Error(`${field} is invalid`)
  return icon
}

function parseCommands(value: unknown, field: string): RegisteredAppShortcut[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) throw new Error(`${field} must be an array`)
  const out: RegisteredAppShortcut[] = []
  const seen = new Set<string>()
  for (const [index, item] of value.entries()) {
    if (!isPlainObject(item)) throw new Error(`${field}[${index}] must be an object`)
    const id = safeId(item.id, `${field}[${index}].id`)
    if (seen.has(id)) throw new Error(`${field}[${index}].id is duplicated`)
    seen.add(id)
    const title = text(item.title, `${field}[${index}].title`)
    const icon = parseCommandIcon(item.icon, `${field}[${index}].icon`)
    const hotkey = item.hotkey === undefined ? undefined : text(item.hotkey, `${field}[${index}].hotkey`)
    out.push({ id, title, ...(icon ? { icon } : {}), ...(hotkey ? { hotkey } : {}) })
  }
  return out
}

function parseAsset(value: unknown, field: string): StoreDownloadAsset {
  if (!isPlainObject(value)) throw new Error(`${field} must be an object`)
  const sizeBytes = optionalSizeBytes(value.sizeBytes, `${field}.sizeBytes`)
  return {
    downloadUrl: httpsUrl(value.downloadUrl, `${field}.downloadUrl`),
    sha256: sha256(value.sha256, `${field}.sha256`),
    ...(sizeBytes === undefined ? {} : { sizeBytes }),
  }
}

function parseHostAsset(value: unknown, field: string): HostUpdateAsset {
  const base = parseAsset(value, field)
  const installerType = text((value as Record<string, unknown>).installerType, `${field}.installerType`)
  if (installerType !== 'msi') throw new Error(`${field}.installerType must be msi`)
  return { ...base, installerType: 'msi' }
}

function compareSemverDesc(a: { version: string }, b: { version: string }): number {
  return cmpSemver(parseSemverStrict(b.version)!, parseSemverStrict(a.version)!)
}

function parseVersionMeta(value: Record<string, unknown>, field: string) {
  const tag = optionalText(value.tag, `${field}.tag`)
  const publishedAt = pickOptionalText(value.publishedAt, value.updatedAt, `${field}.publishedAt`, `${field}.updatedAt`)
  const releaseUrl = optionalHttpsUrl(value.releaseUrl, `${field}.releaseUrl`)
  const changelog = pickOptionalText(value.changelog, value.releaseNotes, `${field}.changelog`, `${field}.releaseNotes`)
  return {
    ...(tag ? { tag } : {}),
    ...(publishedAt ? { publishedAt } : {}),
    ...(releaseUrl ? { releaseUrl } : {}),
    ...(changelog ? { changelog } : {}),
  }
}

function parseHostVersions(value: unknown, field: string): HostUpdateVersionEntry[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) throw new Error(`${field} must be an array`)
  const out: HostUpdateVersionEntry[] = []
  const seen = new Set<string>()
  for (const [index, item] of value.entries()) {
    const itemField = `${field}[${index}]`
    if (!isPlainObject(item)) throw new Error(`${itemField} must be an object`)
    if (!isPlainObject(item.platforms)) throw new Error(`${itemField}.platforms must be an object`)
    const version = semver(item.version, `${itemField}.version`)
    if (seen.has(version)) throw new Error(`${itemField}.version is duplicated`)
    seen.add(version)
    out.push({
      version,
      ...parseVersionMeta(item, itemField),
      platforms: { windows: parseHostAsset(item.platforms.windows, `${itemField}.platforms.windows`) },
    })
  }
  return out.sort(compareSemverDesc)
}

function parseHostEntry(value: unknown, field: string): HostUpdateEntry | undefined {
  if (value === undefined) return undefined
  if (!isPlainObject(value)) throw new Error(`${field} must be an object`)
  if (!isPlainObject(value.platforms)) throw new Error(`${field}.platforms must be an object`)
  const windows = parseHostAsset(value.platforms.windows, `${field}.platforms.windows`)
  const id = safeId(value.id, `${field}.id`)
  if (id !== 'fast-window') throw new Error(`${field}.id must be fast-window`)
  const versions = parseHostVersions(value.versions, `${field}.versions`)
  return {
    id,
    name: text(value.name, `${field}.name`),
    version: semver(value.version, `${field}.version`),
    platforms: { windows },
    ...(versions ? { versions } : {}),
  }
}

function parseAppVersions(
  value: unknown,
  latest: StoreAppVersionEntry,
  field: string,
): StoreAppVersionEntry[] {
  if (value === undefined) return [latest]
  if (!Array.isArray(value)) throw new Error(`${field} must be an array`)
  const out: StoreAppVersionEntry[] = []
  const seen = new Set<string>()
  for (const [index, item] of value.entries()) {
    const itemField = `${field}[${index}]`
    if (!isPlainObject(item)) throw new Error(`${itemField} must be an object`)
    if (!isPlainObject(item.platforms)) throw new Error(`${itemField}.platforms must be an object`)
    const version = semver(item.version, `${itemField}.version`)
    if (seen.has(version)) throw new Error(`${itemField}.version is duplicated`)
    seen.add(version)
    out.push({
      version,
      ...parseVersionMeta(item, itemField),
      platforms: { windows: parseAsset(item.platforms.windows, `${itemField}.platforms.windows`) },
    })
  }
  if (!seen.has(latest.version)) out.push(latest)
  return out.sort(compareSemverDesc)
}

function parseAppEntry(value: unknown, index: number): StoreAppEntry {
  const field = `apps[${index}]`
  if (!isPlainObject(value)) throw new Error(`${field} must be an object`)
  if (!isPlainObject(value.platforms)) throw new Error(`${field}.platforms must be an object`)
  const version = semver(value.version, `${field}.version`)
  const windows = parseAsset(value.platforms.windows, `${field}.platforms.windows`)
  const summary = pickOptionalText(value.summary, value.introduction, `${field}.summary`, `${field}.introduction`)
  const homepageUrl = optionalHttpsUrl(value.homepageUrl, `${field}.homepageUrl`)
  const latestVersionEntry: StoreAppVersionEntry = { version, platforms: { windows } }
  const versions = parseAppVersions(value.versions, latestVersionEntry, `${field}.versions`)
  return {
    type: appKind(value.type, `${field}.type`),
    id: safeId(value.id, `${field}.id`),
    name: text(value.name, `${field}.name`),
    description: text(value.description, `${field}.description`),
    ...(summary ? { summary } : {}),
    ...(homepageUrl ? { homepageUrl } : {}),
    version,
    icon: parseImageIcon(value.icon, `${field}.icon`),
    platforms: { windows },
    versions,
    commands: parseCommands(value.commands, `${field}.commands`),
  }
}

export function parseStoreCatalog(raw: unknown): StoreCatalog {
  if (!isPlainObject(raw)) throw new Error('store catalog must be an object')
  if (raw.catalogVersion !== 2) throw new Error('unsupported catalogVersion; expected 2')
  if (!Array.isArray(raw.apps)) throw new Error('catalog.apps must be an array')

  const generatedAt = raw.generatedAt === undefined ? undefined : text(raw.generatedAt, 'generatedAt')
  const host = parseHostEntry(raw.host, 'host')
  const apps = raw.apps.map(parseAppEntry).sort((a, b) => a.name.localeCompare(b.name))
  return { catalogVersion: 2, ...(generatedAt ? { generatedAt } : {}), ...(host ? { host } : {}), apps }
}

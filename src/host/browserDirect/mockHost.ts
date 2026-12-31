// 浏览器直连档的宿主应答场景。
//
// 这里只提供「现役界面链路演练」所需的最小、确定性的只读与内存会话事实：
// 主页应用条目、宿主设置默认值、宿主更新预览态与壁纸默认值。
// 任何未登记的命令都直接拒绝，绝不静默返回空值——
// 否则界面会把「没实现」伪装成「宿主说没有」，验证就失去意义。

import {
  DEFAULT_HOST_UPDATE_CHECK_INTERVAL_MINUTES,
  HOST_UPDATE_CHECK_INTERVAL_PRESETS,
} from '../../hostUpdate/hostUpdatePolicy'
import {
  parseBrowserDirectPreviewHostUpdate,
  readCurrentBrowserDirectPreviewHostUpdate,
} from './previewHostUpdate'
import {
  isBrowserDirectStoreDemoEnabled,
  previewStoreDemoAppState,
} from './previewStoreDemo'

type InvokeArgs = Record<string, unknown> | undefined
type InvokeHandler = (args: InvokeArgs) => Promise<unknown>

const REGISTERED_APPS = [
  {
    id: 'browser-direct-demo',
    name: 'Browser Direct Demo',
    icon: 'D',
    path: '/browser-direct/apps/browser-direct-demo/package/browser-direct-demo.exe',
    version: '1.2.3',
    appKind: 'desktop-app',
    displayMode: 'default',
    commands: [{ id: 'open', title: '打开主面板' }],
    autoStart: false,
  },
  {
    id: 'browser-direct-ledger',
    name: 'Browser Direct Ledger',
    icon: 'L',
    path: '/browser-direct/apps/browser-direct-ledger/package/browser-direct-ledger.exe',
    version: '0.4.0',
    appKind: 'desktop-app',
    displayMode: 'default',
    commands: [],
    autoStart: false,
  },
]

const DEFAULT_WALLPAPER = {
  enabled: false,
  opacity: 0.65,
  blur: 0,
  titlebarOpacity: 0.62,
  titlebarBlur: 12,
  filePath: null,
  rev: 0,
  items: [],
  activeId: null,
  view: { x: 50, y: 50, scale: 1 },
}

const mockStorage = new Map<string, unknown>()
let mockStorageInitialized = false

function storageCompositeKey(args: InvokeArgs): string {
  const pluginId = typeof args?.pluginId === 'string' && args.pluginId ? args.pluginId : '__app'
  const key = typeof args?.key === 'string' ? args.key : ''
  return `${pluginId}:${key}`
}

function readPreviewUpdatingAppIds(): string[] {
  if (typeof window === 'undefined' || !window.location) return []
  const raw = new URLSearchParams(window.location.search).get('previewAppUpdating')
  if (!raw) return []
  const trimmed = raw.trim()
  if (!trimmed) return []
  if (trimmed === '1' || trimmed.toLowerCase() === 'true') return ['browser-direct-demo']
  return trimmed
    .split(',')
    .map(id => id.trim())
    .filter(Boolean)
}

function previewStoreTaskList() {
  const now = Date.now()
  return readPreviewUpdatingAppIds().map(appId => ({
    appId,
    version: '1.3.0',
    action: 'update',
    phase: 'downloading',
    status: 'running',
    progress: { downloadedBytes: 4_800_000, totalBytes: 12_000_000 },
    updatedAtMs: now,
  }))
}

const PREVIEW_WALLPAPER_ITEMS = [
  { id: 'wp-a', rev: 1, filePath: '/browser-direct/wallpaper/wp-a.svg', view: { x: 10, y: 95, scale: 1.8 } },
  { id: 'wp-b', rev: 2, filePath: '/browser-direct/wallpaper/wp-b.svg', view: { x: 85, y: 5, scale: 1.0 } },
] as const

let previewWallpaperIndex = 0

export function readPreviewWallpaperBaseUrl(): string | null {
  if (typeof window === 'undefined' || !window.location) return null
  const raw = new URLSearchParams(window.location.search).get('previewWallpaperBase')
  if (!raw) return null
  try {
    const parsed = new URL(raw.trim())
    if (parsed.protocol !== 'http:') return null
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') return null
    return parsed.origin
  } catch {
    return null
  }
}

function buildCurrentWallpaperSettings() {
  if (!readPreviewWallpaperBaseUrl()) return DEFAULT_WALLPAPER
  const active = PREVIEW_WALLPAPER_ITEMS[previewWallpaperIndex] ?? PREVIEW_WALLPAPER_ITEMS[0]
  return {
    enabled: true,
    opacity: 0.9,
    blur: 0,
    titlebarOpacity: 0.62,
    titlebarBlur: 12,
    filePath: active.filePath,
    rev: active.rev,
    items: PREVIEW_WALLPAPER_ITEMS.map(({ id, rev }) => ({ id, rev })),
    activeId: active.id,
    view: active.view,
  }
}

function cyclePreviewWallpaper(args: InvokeArgs): Promise<unknown> {
  const delta = typeof args?.delta === 'number' && Number.isFinite(args.delta) ? Math.trunc(args.delta) : 1
  const len = PREVIEW_WALLPAPER_ITEMS.length
  previewWallpaperIndex = ((previewWallpaperIndex + delta) % len + len) % len
  return value(buildCurrentWallpaperSettings())
}

function seedMockStorage(previewEnabled: boolean): void {
  previewWallpaperIndex = 0
  mockStorage.clear()
  // 故意在 (4, 2) 预埋一条字母序靠前的已删除快捷入口幽灵坐标，
  // 让 verify-ui-light 每次实测都能直接验证幽灵坐标不会阻挡现役图标落格。
  mockStorage.set('__app:homeDesktopPositions', {
    'app-shortcut:000-retired:ghost': { col: 4, row: 2 },
  })
  mockStorage.set('__app:hostAutoUpdateCheckEnabled', previewEnabled)
  mockStorage.set('__app:hostAutoUpdateCheckIntervalMinutes', DEFAULT_HOST_UPDATE_CHECK_INTERVAL_MINUTES)
  mockStorage.set('__app:hostUpdateDismissedVersion', null)
  mockStorageInitialized = true
}

function ensureMockStorageInitialized(): void {
  if (mockStorageInitialized) return
  seedMockStorage(readCurrentBrowserDirectPreviewHostUpdate() !== null)
}

export function resetMockHostStateForTest(search = ''): void {
  seedMockStorage(parseBrowserDirectPreviewHostUpdate(search) !== null)
}

function value(payload: unknown): Promise<unknown> {
  return Promise.resolve(payload)
}

function readStorageValue(args: InvokeArgs): Promise<unknown> {
  ensureMockStorageInitialized()
  const key = storageCompositeKey(args)
  return value(mockStorage.has(key) ? mockStorage.get(key) : null)
}

function writeStorageValue(args: InvokeArgs): Promise<unknown> {
  ensureMockStorageInitialized()
  mockStorage.set(storageCompositeKey(args), args?.value ?? null)
  return value(null)
}

function removeStorageValue(args: InvokeArgs): Promise<unknown> {
  ensureMockStorageInitialized()
  mockStorage.delete(storageCompositeKey(args))
  return value(null)
}

function configureHostUpdateSchedule(args: InvokeArgs): Promise<unknown> {
  const enabled = Boolean(args?.enabled)
  const rawInterval = args?.intervalMinutes
  const intervalMinutes =
    typeof rawInterval === 'number' &&
    HOST_UPDATE_CHECK_INTERVAL_PRESETS.includes(rawInterval as (typeof HOST_UPDATE_CHECK_INTERVAL_PRESETS)[number])
      ? rawInterval
      : null
  if (intervalMinutes === null) {
    return Promise.reject(new Error(`宿主更新检查间隔仅支持 30、60 或 360 分钟，收到：${String(rawInterval)}`))
  }
  return value({ enabled, intervalMinutes })
}

function storeAppStates(args: InvokeArgs): Promise<unknown> {
  const storeIds = args?.storeIds
  if (!Array.isArray(storeIds)) return value([])
  const demo = isBrowserDirectStoreDemoEnabled()
  return value(
    storeIds
      .filter((id): id is string => typeof id === 'string' && id.trim() !== '')
      .map(id => (demo ? previewStoreDemoAppState(id) : { id, state: 'notInstalled' })),
  )
}

// 宿主提示在直连档回落为页面事件，让 Toast 与真实宿主保持同一条界面链路。
function dispatchToast(args: InvokeArgs): Promise<unknown> {
  const message = typeof args?.message === 'string' ? args.message.trim() : ''
  if (message) {
    window.dispatchEvent(new CustomEvent('fast-window:toast', { detail: { message } }))
  }
  return value(null)
}

const DEFAULT_CLI_CONTROL = {
  enabled: false,
  listening: false,
  port: 47821,
  defaultPort: 47821,
  portSource: 'default',
  pinnedByLaunchConfig: false,
  authRequired: false,
  tokenPreview: '',
}

const HANDLERS: Record<string, InvokeHandler> = {
  get_data_dir: () => value('/browser-direct/data'),
  get_apps_dir: () => value('/browser-direct/apps'),
  pick_app_install_dir: () => value('/browser-direct/apps'),
  storage_get: readStorageValue,
  storage_set: writeStorageValue,
  storage_remove: removeStorageValue,
  host_update_schedule_configure: configureHostUpdateSchedule,
  app_registry_save: () => value(null),
  app_registry_add: () => value(null),
  app_registry_replace: () => value(null),
  app_registry_remove: () => value(null),
  app_registry_update: () => value(null),
  app_registry_load: () => value(REGISTERED_APPS),
  app_status_many: () => value({}),
  app_status: () => value({ running: false }),
  app_store_task_list: () => value(previewStoreTaskList()),
  app_store_task_start: () => value(null),
  app_store_task_cancel: () => value(null),
  app_store_task_dismiss: () => value(null),
  inspect_store_app_states: storeAppStates,
  get_wallpaper_settings: () => value(buildCurrentWallpaperSettings()),
  cycle_wallpaper: cyclePreviewWallpaper,
  get_wake_shortcut: () => value('control+alt+Space'),
  get_auto_start: () => value({ supported: false, enabled: false, scope: 'unsupported' }),
  get_main_window_focus_mode: () => value('autoHide'),
  get_main_window_mode_shortcut: () => value(''),
  app_icon_data_url: () => value(''),
  host_toast: dispatchToast,
  cli_control_status: () => value(DEFAULT_CLI_CONTROL),
  cli_control_set_enabled: args => value({ ...DEFAULT_CLI_CONTROL, enabled: Boolean(args?.enabled) }),
  cli_control_set_port: args => value({ ...DEFAULT_CLI_CONTROL, port: Number(args?.port) || 47821 }),
  cli_control_set_token: () => value({ ...DEFAULT_CLI_CONTROL, authRequired: true, tokenPreview: 'fwin_moc…0000' }),
  cli_control_generate_token: () =>
    value({
      token: 'fwin_mock_generated_token_0000',
      status: { ...DEFAULT_CLI_CONTROL, authRequired: true, tokenPreview: 'fwin_moc…0000' },
    }),
  cli_control_clear_token: () => value({ ...DEFAULT_CLI_CONTROL, authRequired: false, tokenPreview: '' }),
}

export function mockInvoke(command: string, args?: InvokeArgs): Promise<unknown> {
  const handler = HANDLERS[command]
  if (!handler) {
    return Promise.reject(new Error(`[browser-direct] 未登记的宿主命令：${command}`))
  }
  return handler(args)
}

import { HOST_APP_TITLE } from './hostProfile'

export const APP_TITLE = HOST_APP_TITLE

export const APP_STORAGE_ID = '__app'
export const HOME_DESKTOP_POSITIONS_KEY = 'homeDesktopPositions'
export const LEGACY_HOME_ITEM_ORDER_KEY = 'homeItemOrder'
export const HOST_AUTO_UPDATE_CHECK_ENABLED_KEY = 'hostAutoUpdateCheckEnabled'
export const HOST_AUTO_UPDATE_CHECK_INTERVAL_MINUTES_KEY = 'hostAutoUpdateCheckIntervalMinutes'
export const HOST_UPDATE_DISMISSED_VERSION_KEY = 'hostUpdateDismissedVersion'
export const APP_STORE_SOURCES_KEY = 'appStoreSources'
export const DEFAULT_APP_STORE_CATALOG_URL = 'https://raw.githubusercontent.com/eucli-projects/fast-window-plugins-download/main/catalog.json'

export interface HomeListItem {
  id: string
  kind: 'app' | 'appShortcut'
  appId: string
  shortcutId?: string
  name: string
  description: string
  icon: string
  keyword?: string
  running: boolean
  updating?: boolean
  updatingLabel?: string
  iconBadge?: 'shortcut-command'
}

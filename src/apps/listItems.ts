import type { HomeListItem } from '../constants'
import type { StoreTaskSnapshot } from '../appStore/storeTasks'
import type { AppStatus, RegisteredApp } from './types'

const REGISTERED_APP_ITEM_PREFIX = 'app:'
const REGISTERED_APP_SHORTCUT_ITEM_PREFIX = 'app-shortcut:'

export type RegisteredAppListSelection =
  | { type: 'app'; appId: string }
  | { type: 'appShortcut'; appId: string; shortcutId: string }
  | { type: 'unknown' }

export function registeredAppListItemId(appId: string) {
  return `${REGISTERED_APP_ITEM_PREFIX}${appId}`
}

export function registeredAppShortcutListItemId(appId: string, shortcutId: string) {
  return `${REGISTERED_APP_SHORTCUT_ITEM_PREFIX}${appId}:${shortcutId}`
}

export function parseRegisteredAppListItemId(itemId: string): RegisteredAppListSelection {
  if (itemId.startsWith(REGISTERED_APP_SHORTCUT_ITEM_PREFIX)) {
    const rest = itemId.slice(REGISTERED_APP_SHORTCUT_ITEM_PREFIX.length)
    const separator = rest.indexOf(':')
    if (separator > 0 && separator < rest.length - 1) {
      return {
        type: 'appShortcut',
        appId: rest.slice(0, separator),
        shortcutId: rest.slice(separator + 1),
      }
    }
  }

  if (itemId.startsWith(REGISTERED_APP_ITEM_PREFIX)) {
    const appId = itemId.slice(REGISTERED_APP_ITEM_PREFIX.length)
    if (appId.length > 0) return { type: 'app', appId }
  }

  return { type: 'unknown' }
}

export function registeredAppFromListItem(apps: RegisteredApp[], itemId: string): RegisteredApp | null {
  const selection = parseRegisteredAppListItemId(itemId)
  if (selection.type === 'unknown') return null
  return apps.find(app => app.id === selection.appId) ?? null
}

function updatingLabelForTask(task: StoreTaskSnapshot): string {
  const verb = task.action === 'install' ? '安装' : '更新'
  if (task.phase === 'downloading') return `正在下载${verb}…`
  if (task.phase === 'extracting') return `正在解压${verb}…`
  return `正在应用${verb}…`
}

export function buildRegisteredAppListItems(
  apps: RegisteredApp[],
  statuses: Record<string, AppStatus>,
  storeTasks?: ReadonlyMap<string, StoreTaskSnapshot>,
): HomeListItem[] {
  return apps.flatMap(app => {
    const icon = app.icon || app.name[0] || 'A'
    const running = statuses[app.id]?.running === true
    const task = storeTasks?.get(app.id)
    const updating = task?.status === 'running'
    const updatingLabel = updating && task ? updatingLabelForTask(task) : undefined
    const appItem: HomeListItem = {
      id: registeredAppListItemId(app.id),
      kind: 'app',
      appId: app.id,
      name: app.name,
      description: app.path,
      icon,
      keyword: app.id,
      running,
      ...(updating ? { updating: true, updatingLabel } : {}),
    }

    const shortcutItems: HomeListItem[] = (app.commands || []).map(shortcut => ({
      id: registeredAppShortcutListItemId(app.id, shortcut.id),
      kind: 'appShortcut',
      appId: app.id,
      shortcutId: shortcut.id,
      name: shortcut.title,
      description: `${app.name} · 快捷入口`,
      icon: shortcut.icon || icon,
      keyword: `${app.id} ${shortcut.id} ${shortcut.title}`,
      running,
      iconBadge: 'shortcut-command',
    }))

    return [appItem, ...shortcutItems]
  })
}

import type { AppKind } from '../apps/types'
import type { StoreAppEntry, StoreAppVersionEntry } from './catalogTypes'
import type { StoreAppState } from './localApps'
import { cmpSemver, parseSemverStrict } from './semver'
import type { StoreTaskAction } from './storeTasks'

export type StoreCategoryFilter = 'all' | AppKind
export type StoreCardPrimaryAction = 'install' | 'update' | 'latest'
export type StoreVersionActionIntent = 'install' | 'update' | 'downgrade' | 'reinstall'

export interface StoreCardActionState {
  action: StoreCardPrimaryAction
  broken: boolean
  installedVersion: string
  versionLabel: string
}

export interface StoreTargetVersionAction {
  taskAction: StoreTaskAction
  intent: StoreVersionActionIntent
  label: string
  isCurrent: boolean
  broken: boolean
}

export interface StoreConfirmCopy {
  taskAction: StoreTaskAction
  intent: StoreVersionActionIntent
  title: string
  versionTransition: string
  confirmLabel: string
  note: string
  warning?: string
}

function compareStrictSemver(remote: string, local: string): number | null {
  const remoteParsed = parseSemverStrict(remote)
  const localParsed = parseSemverStrict(local)
  if (!remoteParsed || !localParsed) return null
  return cmpSemver(remoteParsed, localParsed)
}

function normalizedLocalVersion(localState: StoreAppState | undefined): string {
  if (localState?.state !== 'installed') return ''
  return String(localState.version || '').trim()
}

export function resolveCardPrimaryAction(
  localState: StoreAppState | undefined,
  latestVersion: string,
): StoreCardActionState {
  const state = localState?.state ?? 'notInstalled'
  if (state !== 'installed') {
    return {
      action: 'install',
      broken: state === 'broken',
      installedVersion: '',
      versionLabel: `v${latestVersion}`,
    }
  }

  const installedVersion = normalizedLocalVersion(localState)
  const cmp = installedVersion ? compareStrictSemver(latestVersion, installedVersion) : null
  const needsUpdate = !installedVersion || cmp === null || cmp > 0
  if (needsUpdate) {
    return {
      action: 'update',
      broken: false,
      installedVersion,
      versionLabel: `${installedVersion ? `v${installedVersion}` : '未知'} → v${latestVersion}`,
    }
  }

  return {
    action: 'latest',
    broken: false,
    installedVersion,
    versionLabel: `v${installedVersion}`,
  }
}

export function resolveTargetVersionAction(
  localState: StoreAppState | undefined,
  targetVersion: string,
): StoreTargetVersionAction {
  const state = localState?.state ?? 'notInstalled'
  if (state !== 'installed') {
    const broken = state === 'broken'
    return {
      taskAction: 'install',
      intent: 'install',
      label: broken ? '修复安装' : '安装',
      isCurrent: false,
      broken,
    }
  }

  const installedVersion = normalizedLocalVersion(localState)
  const cmp = installedVersion ? compareStrictSemver(targetVersion, installedVersion) : null
  if (cmp === 0) {
    return {
      taskAction: 'update',
      intent: 'reinstall',
      label: '重装',
      isCurrent: true,
      broken: false,
    }
  }
  if (cmp !== null && cmp < 0) {
    return {
      taskAction: 'update',
      intent: 'downgrade',
      label: '回退',
      isCurrent: false,
      broken: false,
    }
  }
  return {
    taskAction: 'update',
    intent: 'update',
    label: '更新',
    isCurrent: false,
    broken: false,
  }
}

export function buildStoreConfirmCopy(
  _item: StoreAppEntry,
  target: StoreAppVersionEntry,
  localState: StoreAppState | undefined,
): StoreConfirmCopy {
  const resolved = resolveTargetVersionAction(localState, target.version)
  const installedVersion = normalizedLocalVersion(localState)

  if (resolved.intent === 'install') {
    return {
      taskAction: 'install',
      intent: 'install',
      title: resolved.broken ? '修复并安装应用' : '安装应用',
      versionTransition: `v${target.version}`,
      confirmLabel: '选择目录并安装',
      note: '下一步会弹出目录选择窗口，下载校验完成后将自动注册到 Fast Window。',
      ...(resolved.broken
        ? { warning: '检测到一条已失效的注册记录（应用文件已丢失）。继续安装将覆盖修复该记录。' }
        : {}),
    }
  }

  if (resolved.intent === 'downgrade') {
    return {
      taskAction: 'update',
      intent: 'downgrade',
      title: '切换到历史版本',
      versionTransition: `v${installedVersion} → v${target.version}`,
      confirmLabel: '确认回退',
      note: '将沿用当前安装目录替换应用文件，替换前会先停止正在运行的应用实例。',
    }
  }

  if (resolved.intent === 'reinstall') {
    return {
      taskAction: 'update',
      intent: 'reinstall',
      title: '重新安装当前版本',
      versionTransition: `v${target.version}`,
      confirmLabel: '确认重装',
      note: '将重新下载并覆盖当前安装目录中的应用文件，替换前会先停止正在运行的应用实例。',
    }
  }

  return {
    taskAction: 'update',
    intent: 'update',
    title: '更新应用',
    versionTransition: installedVersion ? `v${installedVersion} → v${target.version}` : `未知 → v${target.version}`,
    confirmLabel: '确认更新',
    note: '更新会沿用已注册应用的安装目录，并在替换文件前停止正在运行的应用。',
  }
}

export function filterStoreApps(
  apps: readonly StoreAppEntry[],
  query: string,
  category: StoreCategoryFilter,
): StoreAppEntry[] {
  const needle = query.trim().toLowerCase()
  return apps.filter(app => {
    if (category !== 'all' && app.type !== category) return false
    if (!needle) return true
    if (app.name.toLowerCase().includes(needle)) return true
    if (app.id.toLowerCase().includes(needle)) return true
    if (app.description.toLowerCase().includes(needle)) return true
    if (app.summary && app.summary.toLowerCase().includes(needle)) return true
    return (app.commands ?? []).some(cmd => cmd.title.toLowerCase().includes(needle))
  })
}

export function formatStoreBytes(bytes?: number): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return ''
  if (bytes === 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value >= 100 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`
}

export function formatStoreDate(iso?: string): string {
  if (!iso) return ''
  const trimmed = iso.trim()
  const prefixMatch = /^(\d{4}-\d{2}-\d{2})/.exec(trimmed)
  if (prefixMatch) return prefixMatch[1]
  return ''
}

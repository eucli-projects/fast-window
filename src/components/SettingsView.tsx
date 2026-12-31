import { useEffect, useMemo, useState } from 'react'
import { convertFileSrc, invoke } from '@tauri-apps/api/core'
import { getVersion as getAppVersion } from '@tauri-apps/api/app'
import {
  Box,
  Button,
  FormControlLabel,
  Stack,
  Switch,
  Tab,
  Tabs,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material'
import {
  DEFAULT_WALLPAPER_VIEW,
  type WallpaperView,
  type WallpaperSettings,
} from '../wallpaper'
import HostPageHeader from './HostPageHeader'
import HostUpdatePanel from './HostUpdatePanel'
import HostDevToolsPanel from './HostDevToolsPanel'
import HostCliControlPanel from './HostCliControlPanel'
import SettingsAppearanceTab from './settings/SettingsAppearanceTab'
import SettingsHostUpdateCard from './settings/SettingsHostUpdateCard'
import SettingsPluginsTab from './settings/SettingsPluginsTab'
import SettingsShortcutTab from './settings/SettingsShortcutTab'
import SettingsWebviewTab from './settings/SettingsWebviewTab'
import {
  APP_STORAGE_ID,
  DEFAULT_WAKE_SHORTCUT,
  DEFAULT_WEBVIEW_SETTINGS,
  DISABLED_PLUGINS_KEY,
  PROJECT_GITHUB_URL,
  makeWallpaperDataUrl,
  normalizeStringList,
  pickImageFile,
  type AutoStartStatus,
  type MainWindowFocusMode,
  type PluginManageItem,
  type WebviewSettings,
} from './settings/settingsTypes'
import {
  hostButtonSx,
  hostPageRootSx,
  hostPageScrollSx,
  hostSurfaceSx,
  hostTabsSx,
  hostToggleGroupSx,
} from './hostUiStyles'
import { useHostAppearance } from './hostAppearance'
import { hostToast } from '../host/hostPrimitives'
import type { HostUpdateCheckResult } from '../hostUpdate/hostUpdateClient'
import {
  DEFAULT_HOST_UPDATE_CHECK_INTERVAL_MINUTES,
  formatHostUpdateIntervalLabel,
  type HostAutoUpdatePreferences,
  type HostUpdateCheckIntervalMinutes,
} from '../hostUpdate/hostUpdatePolicy'
import {
  getHostAutoUpdatePreferences,
  setHostAutoUpdateCheckEnabled,
  setHostAutoUpdateCheckIntervalMinutes,
} from '../hostUpdate/hostUpdatePreferences'
import type { HostUpdateCheckState } from '../hostUpdate/useHostUpdateCheck'
import { buildShortcutFromEvent, pauseShortcutRecordingGuards, resumeShortcutRecordingGuards } from '../shortcuts'
import { getPluginAssetMime, isDataImageUrl, resolveLocalPluginIconPath } from '../plugins/pluginIcon'
import AppRegistrationPanel from '../apps/AppRegistrationPanel'
import type { AppRegistrationEditRequest, RegisteredApp, RegisteredAppUpdatePatch } from '../apps/types'
import { IS_HOST_DEV_PROFILE } from '../hostProfile'

const TAB_GENERAL = 0
const TAB_APPEARANCE = 1
const TAB_DATA = 2
const TAB_PLUGINS = 3
const TAB_APP_REGISTRATION = 4
const TAB_SHORTCUT = 5
const TAB_WEBVIEW = 6
const TAB_ABOUT = 7
const TAB_DEV = 8

const hostPageFillSx = {
  p: 2,
  flex: 1,
  minHeight: 0,
  display: 'flex',
  flexDirection: 'column',
  boxSizing: 'border-box',
} as const

function toast(message: string) {
  void hostToast(message)
}

async function resolvePluginIcon(pluginId: string, icon: unknown): Promise<string | undefined> {
  const raw = typeof icon === 'string' ? icon.trim() : ''
  if (!raw) return undefined
  if (isDataImageUrl(raw)) return raw

  const path = resolveLocalPluginIconPath(raw)
  const mime = path ? getPluginAssetMime(path) : ''
  if (mime) {
    try {
      const b64 = await invoke<string>('read_plugin_file_base64', { pluginId, path })
      return `data:${mime};base64,${b64}`
    } catch (e) {
      console.warn(`[plugin-manage] "${pluginId}" icon ignored: failed to read icon file "${path}".`, e)
      return undefined
    }
  }

  return raw
}

export default function SettingsView(props: {
  onBack: () => void
  wallpaper: WallpaperSettings | null
  onWallpaperSettingsChange: (payload: { enabled: boolean; opacity: number; blur: number; titlebarOpacity?: number; titlebarBlur?: number }) => Promise<WallpaperSettings>
  onWallpaperImageAdd: (dataUrl: string) => Promise<WallpaperSettings>
  onWallpaperImageSelect: (id: string) => Promise<WallpaperSettings>
  onWallpaperImageRemove: (id: string) => Promise<WallpaperSettings>
  onWallpaperViewChange: (payload: { id?: string | null; x: number; y: number; scale: number }) => Promise<WallpaperSettings>
  onWallpaperPreviewChange: (wallpaper: WallpaperSettings | null) => void
  registeredApps?: RegisteredApp[]
  onAddRegisteredApp?: (app: RegisteredApp) => void
  onReplaceRegisteredApp?: (previousId: string, app: RegisteredApp) => void
  onRemoveRegisteredApp?: (id: string) => void
  onUpdateRegisteredApp?: (id: string, patch: RegisteredAppUpdatePatch) => void
  appRegistrationEditRequest?: AppRegistrationEditRequest | null
  onAppRegistrationEditRequestHandled?: (requestId: number) => void
  initialTab?: 'general' | 'about'
  focusHostUpdate?: boolean
  hostUpdateState: HostUpdateCheckState
  onCheckHostUpdate: () => Promise<HostUpdateCheckResult | null>
}) {
  const {
    onBack,
    wallpaper,
    onWallpaperSettingsChange,
    onWallpaperImageAdd,
    onWallpaperImageSelect,
    onWallpaperImageRemove,
    onWallpaperViewChange,
    onWallpaperPreviewChange,
    registeredApps = [],
    onAddRegisteredApp = () => {},
    onReplaceRegisteredApp = () => {},
    onRemoveRegisteredApp = () => {},
    onUpdateRegisteredApp = () => {},
    appRegistrationEditRequest = null,
    onAppRegistrationEditRequestHandled,
    initialTab = 'general',
    focusHostUpdate = false,
    hostUpdateState,
    onCheckHostUpdate,
  } = props
  const [dataDir, setDataDir] = useState<string>('')
  const [pluginsDir, setPluginsDir] = useState<string>('')
  const [appVersion, setAppVersion] = useState<string>('')
  const [current, setCurrent] = useState<string>('')
  const [input, setInput] = useState<string>('')
  const [saving, setSaving] = useState(false)
  const [recording, setRecording] = useState(false)
  const [webview, setWebview] = useState<WebviewSettings | null>(null)
  const [webviewSaving, setWebviewSaving] = useState(false)
  const [wallpaperSaving, setWallpaperSaving] = useState(false)
  const [wallpaperViewOpen, setWallpaperViewOpen] = useState(false)
  const [targetAspect, setTargetAspect] = useState(() => {
    const w = window.innerWidth || 0
    const h = window.innerHeight || 0
    return w > 0 && h > 0 ? w / h : 16 / 9
  })
  const [recordingPresetIndex, setRecordingPresetIndex] = useState<number | null>(null)
  const [autoStart, setAutoStart] = useState<AutoStartStatus>({ supported: false, enabled: false, scope: 'unknown' })
  const [autoStartSaving, setAutoStartSaving] = useState(false)
  const [hostAutoUpdatePrefs, setHostAutoUpdatePrefs] = useState<HostAutoUpdatePreferences>({
    enabled: false,
    intervalMinutes: DEFAULT_HOST_UPDATE_CHECK_INTERVAL_MINUTES,
    dismissedVersion: null,
  })
  const [hostAutoUpdateCheckSaving, setHostAutoUpdateCheckSaving] = useState(false)
  const [mainWindowMode, setMainWindowMode] = useState<MainWindowFocusMode>('autoHide')
  const [mainWindowModeSaving, setMainWindowModeSaving] = useState(false)
  const [modeShortcutCurrent, setModeShortcutCurrent] = useState<string>('')
  const [modeShortcutInput, setModeShortcutInput] = useState<string>('')
  const [modeShortcutSaving, setModeShortcutSaving] = useState(false)
  const [modeShortcutRecording, setModeShortcutRecording] = useState(false)
  const [tabIndex, setTabIndex] = useState(() => {
    if (appRegistrationEditRequest) return TAB_APP_REGISTRATION
    return initialTab === 'about' ? TAB_ABOUT : TAB_GENERAL
  })
  const [pluginManageList, setPluginManageList] = useState<PluginManageItem[]>([])
  const [pluginManageDisabledIds, setPluginManageDisabledIds] = useState<string[]>([])
  const [pluginManageLoading, setPluginManageLoading] = useState(false)
  const [pluginManageSavingId, setPluginManageSavingId] = useState<string>('')

  const hostAppearance = useHostAppearance()
  const panelSx = hostSurfaceSx(hostAppearance.surfaceMode)
  const toolbarSx = hostSurfaceSx(hostAppearance.surfaceMode, { tone: 'toolbar', dense: true })
  const itemSx = hostSurfaceSx(hostAppearance.surfaceMode, { tone: 'item' })
  const noticeSx = hostSurfaceSx(hostAppearance.surfaceMode, { tone: 'notice', dense: true })
  const appRegistrationActive = tabIndex === TAB_APP_REGISTRATION

  const wallpaperBaseUrl = useMemo(() => convertFileSrc('wallpaper', 'wallpaper'), [])
  const wallpaperView: WallpaperView = useMemo(() => {
    const v: any = wallpaper?.view || null
    const x = typeof v?.x === 'number' ? v.x : DEFAULT_WALLPAPER_VIEW.x
    const y = typeof v?.y === 'number' ? v.y : DEFAULT_WALLPAPER_VIEW.y
    const scale = typeof v?.scale === 'number' ? v.scale : DEFAULT_WALLPAPER_VIEW.scale
    return {
      x: Math.max(0, Math.min(100, x)),
      y: Math.max(0, Math.min(100, y)),
      scale: Math.max(1, Math.min(4, scale)),
    }
  }, [wallpaper?.view])

  useEffect(() => {
    const onResize = () => {
      const w = window.innerWidth || 0
      const h = window.innerHeight || 0
      if (w > 0 && h > 0) setTargetAspect(w / h)
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => {
    async function load() {
      const [ver, dir, pdir, cur, st, hostUpdatePrefs, mode, modeShot, wv] = await Promise.all([
        getAppVersion().catch(() => ''),
        invoke<string>('get_data_dir').catch(() => ''),
        invoke<string>('get_plugins_dir').catch(() => ''),
        invoke<string>('get_wake_shortcut').catch(() => ''),
        invoke<AutoStartStatus>('get_auto_start').catch(() => ({ supported: false, enabled: false, scope: 'unknown' })),
        getHostAutoUpdatePreferences().catch(error => {
          console.warn('[host-update] failed to load auto check setting:', error)
          return {
            enabled: false,
            intervalMinutes: DEFAULT_HOST_UPDATE_CHECK_INTERVAL_MINUTES,
            dismissedVersion: null,
          }
        }),
        invoke<MainWindowFocusMode>('get_main_window_focus_mode').catch(() => 'autoHide' as MainWindowFocusMode),
        invoke<string>('get_main_window_mode_shortcut').catch(() => ''),
        invoke<WebviewSettings>('get_webview_settings').catch(() => null),
      ])
      setAppVersion(ver)
      setDataDir(dir)
      setPluginsDir(pdir)
      setCurrent(cur)
      setInput(cur || DEFAULT_WAKE_SHORTCUT)
      setAutoStart(st)
      setHostAutoUpdatePrefs(hostUpdatePrefs)
      setMainWindowMode(mode)
      setModeShortcutCurrent(modeShot)
      setModeShortcutInput(modeShot)
      setWebview(wv || DEFAULT_WEBVIEW_SETTINGS)
    }
    void load()
  }, [])

  async function applyWallpaperSettings(next: {
    enabled?: boolean
    opacity?: number
    blur?: number
    titlebarOpacity?: number
    titlebarBlur?: number
  }) {
    setWallpaperSaving(true)
    try {
      const prev = wallpaper || { enabled: false, opacity: 0.65, blur: 0, titlebarOpacity: 0.62, titlebarBlur: 12, filePath: null }
      const payload: any = {
        enabled: typeof next.enabled === 'boolean' ? next.enabled : prev.enabled,
        opacity: typeof next.opacity === 'number' ? next.opacity : prev.opacity,
        blur: typeof next.blur === 'number' ? next.blur : prev.blur,
      }
      if (typeof next.titlebarOpacity === 'number') payload.titlebarOpacity = next.titlebarOpacity
      if (typeof next.titlebarBlur === 'number') payload.titlebarBlur = next.titlebarBlur
      await onWallpaperSettingsChange(payload)
    } catch (e: any) {
      toast(String(e?.message || e || '设置失败'))
    } finally {
      setWallpaperSaving(false)
    }
  }

  async function saveWallpaperView(next: WallpaperView) {
    if (!wallpaper?.filePath) return
    setWallpaperSaving(true)
    try {
      await onWallpaperViewChange({ id: wallpaper.activeId || null, x: next.x, y: next.y, scale: next.scale })
      toast('已保存取景')
      setWallpaperViewOpen(false)
    } catch (e) {
      console.warn('[wallpaper] failed to save view:', e)
      toast('保存取景失败（详情见控制台）')
    } finally {
      setWallpaperSaving(false)
    }
  }

  async function chooseWallpaperImage() {
    setWallpaperSaving(true)
    try {
      const file = await pickImageFile()
      if (!file) return
      if (file.size > 80 * 1024 * 1024) {
        toast('图片过大（> 80MB）')
        return
      }
      const dataUrl = await makeWallpaperDataUrl(file, 2560)
      await onWallpaperImageAdd(dataUrl)
      toast('壁纸已添加')
    } catch (e: any) {
      toast(String(e?.message || e || '设置失败'))
    } finally {
      setWallpaperSaving(false)
    }
  }

  async function setActiveWallpaper(id: string) {
    const wid = String(id || '').trim()
    if (!wid) return
    setWallpaperSaving(true)
    try {
      await onWallpaperImageSelect(wid)
    } catch (e: any) {
      toast(String(e?.message || e || '切换失败'))
    } finally {
      setWallpaperSaving(false)
    }
  }

  async function deleteWallpaperItem(id: string) {
    const wid = String(id || '').trim()
    if (!wid) return
    setWallpaperSaving(true)
    try {
      await onWallpaperImageRemove(wid)
      toast('已删除壁纸')
    } catch (e: any) {
      toast(String(e?.message || e || '删除失败'))
    } finally {
      setWallpaperSaving(false)
    }
  }

  async function loadPluginManage() {
    setPluginManageLoading(true)
    try {
      const [ids, disabledRaw, iconOverrides] = await Promise.all([
        invoke<string[]>('list_plugins').catch(() => [] as string[]),
        invoke<unknown | null>('storage_get', { pluginId: APP_STORAGE_ID, key: DISABLED_PLUGINS_KEY }).catch(() => null),
        invoke<Record<string, string>>('get_plugin_icon_overrides').catch(() => ({} as Record<string, string>)),
      ])
      const disabledIds = normalizeStringList(disabledRaw)
      const uniqueDisabledIds = Array.from(new Set(disabledIds))

      const manifests = await Promise.all(ids.map(async (id): Promise<PluginManageItem | null> => {
        const pluginId = String(id || '').trim()
        if (!pluginId) return null
        try {
          const manifestText = await invoke<string>('read_plugin_file', { pluginId, path: 'manifest.json' })
          const m = JSON.parse(manifestText || '{}') as any
          const name = typeof m?.name === 'string' ? m.name.trim() : ''
          const version = typeof m?.version === 'string' ? m.version.trim() : ''
          const description = typeof m?.description === 'string' ? m.description : ''
          const rawIcon = typeof m?.icon === 'string' ? m.icon.trim() : ''
          const resolvedIcon = iconOverrides[pluginId] || (await resolvePluginIcon(pluginId, rawIcon))
          return {
            id: pluginId,
            name: name || pluginId,
            version: version || '-',
            description,
            icon: resolvedIcon || undefined,
          }
        } catch (e) {
          console.warn('[plugin-manage] failed to read manifest:', pluginId, e)
          const resolvedIcon = iconOverrides[pluginId]
          return {
            id: pluginId,
            name: pluginId,
            version: '-',
            description: '',
            icon: resolvedIcon || undefined,
          }
        }
      }))

      const list = manifests.filter(Boolean) as PluginManageItem[]
      list.sort((a, b) => a.name.localeCompare(b.name))
      setPluginManageList(list)
      setPluginManageDisabledIds(uniqueDisabledIds)
    } finally {
      setPluginManageLoading(false)
    }
  }

  async function setPluginDisabled(pluginId: string, disabled: boolean) {
    const id = String(pluginId || '').trim()
    if (!id || pluginManageSavingId) return
    setPluginManageSavingId(id)
    try {
      const nextSet = new Set(pluginManageDisabledIds)
      if (disabled) nextSet.add(id)
      else nextSet.delete(id)
      const next = Array.from(nextSet)
      await invoke('storage_set', { pluginId: APP_STORAGE_ID, key: DISABLED_PLUGINS_KEY, value: next })
      setPluginManageDisabledIds(next)
      window.dispatchEvent(new CustomEvent('fast-window:plugins-changed'))
      toast(disabled ? '插件已禁用' : '插件已启用')
    } catch (e: any) {
      toast(String(e?.message || e || '设置失败'))
      await loadPluginManage()
    } finally {
      setPluginManageSavingId('')
    }
  }

  useEffect(() => {
    if (tabIndex !== TAB_PLUGINS) return
    void loadPluginManage()
  }, [tabIndex])

  useEffect(() => {
    if (!appRegistrationEditRequest) return
    setTabIndex(TAB_APP_REGISTRATION)
  }, [appRegistrationEditRequest?.requestId])

  async function openDataDir() {
    try {
      await invoke('open_data_dir')
    } catch (e: any) {
      toast(String(e?.message || e || '打开目录失败'))
    }
  }

  async function openPluginsDir() {
    try {
      await invoke('open_plugins_dir')
    } catch (e: any) {
      toast(String(e?.message || e || '打开目录失败'))
    }
  }

  async function openProjectGithub() {
    try {
      await invoke('open_external_url', { url: PROJECT_GITHUB_URL })
    } catch (e: any) {
      toast(String(e?.message || e || '打开链接失败'))
    }
  }

  async function save(next: string) {
    const raw = next.trim()
    if (!raw) {
      toast('快捷键不能为空')
      return
    }

    setSaving(true)
    try {
      const normalized = await invoke<string>('set_wake_shortcut', { shortcut: raw })
      setCurrent(normalized)
      setInput(normalized)
      toast('已更新快捷键')
    } catch (e: any) {
      toast(String(e?.message || e || '设置失败'))
    } finally {
      setSaving(false)
    }
  }

  const recordHint = useMemo(() => {
    if (!recording) return '点击“开始录制”，然后按下你想要的组合键（ESC 取消）。'
    return '录制中…按下组合键（修饰键 + 主键），ESC 取消。'
  }, [recording])

  async function saveAutoStart(nextEnabled: boolean) {
    setAutoStartSaving(true)
    try {
      const st = await invoke<AutoStartStatus>('set_auto_start', { enabled: nextEnabled })
      setAutoStart(st)
      toast(nextEnabled ? '已开启开机自启' : '已关闭开机自启')
    } catch (e: any) {
      toast(String(e?.message || e || '设置失败'))
    } finally {
      setAutoStartSaving(false)
    }
  }

  async function saveHostAutoUpdateCheckEnabled(nextEnabled: boolean) {
    setHostAutoUpdateCheckSaving(true)
    try {
      const next = await setHostAutoUpdateCheckEnabled(nextEnabled)
      setHostAutoUpdatePrefs(next)
      toast(next.enabled ? '已开启自动定期检查宿主更新' : '已关闭自动定期检查宿主更新')
    } catch (e: any) {
      toast(String(e?.message || e || '设置失败'))
    } finally {
      setHostAutoUpdateCheckSaving(false)
    }
  }

  async function saveHostAutoUpdateCheckInterval(nextInterval: HostUpdateCheckIntervalMinutes) {
    setHostAutoUpdateCheckSaving(true)
    try {
      const next = await setHostAutoUpdateCheckIntervalMinutes(nextInterval)
      setHostAutoUpdatePrefs(next)
      toast(`已将宿主更新检查频率调整为每 ${formatHostUpdateIntervalLabel(next.intervalMinutes)}`)
    } catch (e: any) {
      toast(String(e?.message || e || '设置失败'))
    } finally {
      setHostAutoUpdateCheckSaving(false)
    }
  }

  async function saveMainWindowMode(nextMode: MainWindowFocusMode) {
    setMainWindowModeSaving(true)
    try {
      const normalized = await invoke<MainWindowFocusMode>('set_main_window_focus_mode', { mode: nextMode })
      setMainWindowMode(normalized)
    } catch (e: any) {
      toast(String(e?.message || e || '设置失败'))
    } finally {
      setMainWindowModeSaving(false)
    }
  }

  async function saveMainWindowModeShortcut(next: string) {
    setModeShortcutSaving(true)
    try {
      const normalized = await invoke<string>('set_main_window_mode_shortcut', { shortcut: next })
      setModeShortcutCurrent(normalized)
      setModeShortcutInput(normalized)
      toast(normalized ? '已更新模式切换快捷键' : '已关闭模式切换快捷键')
    } catch (e: any) {
      toast(String(e?.message || e || '设置失败'))
    } finally {
      setModeShortcutSaving(false)
    }
  }

  const modeShortcutHint = useMemo(() => {
    if (!modeShortcutRecording) return '点击“开始录制”，然后按下你想要的组合键（ESC 取消）。'
    return '录制中…按下组合键（修饰键 + 主键），ESC 取消。'
  }, [modeShortcutRecording])

  useEffect(() => {
    if (!recording) return

    pauseShortcutRecordingGuards()

    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault()
      e.stopPropagation()
      ;(e as any).stopImmediatePropagation?.()

      if (e.key === 'Escape') {
        setRecording(false)
        toast('已取消录制')
        return
      }

      if (e.repeat) return
      const shot = buildShortcutFromEvent(e)
      if (!shot) return

      setRecording(false)
      setInput(shot)
      void save(shot)
    }

    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      resumeShortcutRecordingGuards()
    }
  }, [recording])

  useEffect(() => {
    if (recordingPresetIndex == null) return

    pauseShortcutRecordingGuards()

    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault()
      e.stopPropagation()
      ;(e as any).stopImmediatePropagation?.()

      if (e.key === 'Escape') {
        setRecordingPresetIndex(null)
        toast('已取消录制')
        return
      }

      if (e.repeat) return
      const shot = buildShortcutFromEvent(e)
      if (!shot) return

      setRecordingPresetIndex(null)
      setWebview(prev => {
        if (!prev) return prev
        const nextPresets = prev.video.presets.map((p, idx) => (idx === recordingPresetIndex ? { ...p, shortcut: shot } : p))
        return { ...prev, video: { ...prev.video, presets: nextPresets } }
      })
    }

    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      resumeShortcutRecordingGuards()
    }
  }, [recordingPresetIndex])

  useEffect(() => {
    if (!modeShortcutRecording) return

    pauseShortcutRecordingGuards()

    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault()
      e.stopPropagation()
      ;(e as any).stopImmediatePropagation?.()

      if (e.key === 'Escape') {
        setModeShortcutRecording(false)
        toast('已取消录制')
        return
      }

      if (e.repeat) return
      const shot = buildShortcutFromEvent(e)
      if (!shot) return

      setModeShortcutRecording(false)
      setModeShortcutInput(shot)
      void saveMainWindowModeShortcut(shot)
    }

    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      resumeShortcutRecordingGuards()
    }
  }, [modeShortcutRecording])

  async function saveWebview(next: WebviewSettings) {
    setWebviewSaving(true)
    try {
      const normalized = await invoke<WebviewSettings>('set_webview_settings', { settings: next })
      setWebview(normalized)
      toast('已更新 WebView 设置')
    } catch (e: any) {
      toast(String(e?.message || e || '设置失败'))
    } finally {
      setWebviewSaving(false)
    }
  }

  return (
    <Box sx={hostPageRootSx}>
      <HostPageHeader title="设置" onBack={onBack} translucent={hostAppearance.glassEnabled} />

      <Box sx={appRegistrationActive ? hostPageFillSx : hostPageScrollSx}>
        <Box sx={toolbarSx}>
          <Tabs
            value={tabIndex}
            onChange={(_, next) => {
              const nextIndex = typeof next === 'number' ? next : TAB_GENERAL
              if ((recording || recordingPresetIndex != null || modeShortcutRecording) && nextIndex !== tabIndex) {
                setRecording(false)
                setRecordingPresetIndex(null)
                setModeShortcutRecording(false)
                toast('已取消录制')
              }
              setTabIndex(nextIndex)
            }}
            variant="scrollable"
            allowScrollButtonsMobile
            aria-label="设置分类"
            sx={hostTabsSx}
          >
            <Tab value={TAB_GENERAL} label="常规" id="settings-tab-0" aria-controls="settings-tabpanel-0" />
            <Tab value={TAB_APPEARANCE} label="外观" id="settings-tab-1" aria-controls="settings-tabpanel-1" />
            <Tab value={TAB_DATA} label="数据" id="settings-tab-2" aria-controls="settings-tabpanel-2" />
            <Tab value={TAB_PLUGINS} label="插件管理" id="settings-tab-3" aria-controls="settings-tabpanel-3" />
            <Tab value={TAB_APP_REGISTRATION} label="应用注册" id="settings-tab-4" aria-controls="settings-tabpanel-4" />
            <Tab value={TAB_SHORTCUT} label="快捷键" id="settings-tab-5" aria-controls="settings-tabpanel-5" />
            <Tab value={TAB_WEBVIEW} label="WebView" id="settings-tab-6" aria-controls="settings-tabpanel-6" />
            <Tab value={TAB_ABOUT} label="关于" id="settings-tab-7" aria-controls="settings-tabpanel-7" />
            {IS_HOST_DEV_PROFILE ? <Tab value={TAB_DEV} label="Dev" id="settings-tab-8" aria-controls="settings-tabpanel-8" /> : null}
          </Tabs>
        </Box>

        <Box role="tabpanel" hidden={tabIndex !== TAB_GENERAL} id="settings-tabpanel-0" aria-labelledby="settings-tab-0" sx={{ pt: 0.5 }}>
          {tabIndex === TAB_GENERAL ? (
            <Stack spacing={1.25}>
              <Box sx={panelSx}>
                <Typography variant="body2" sx={{ fontWeight: 700 }}>
                  开机自启
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  {autoStart.supported
                    ? `开启后会在 Windows 登录后自动运行（${autoStart.scope === 'currentUser' ? '当前用户' : autoStart.scope}）。配置写入 ${
                        dataDir ? `${dataDir}/__app/app.json` : 'data/__app/app.json'
                      } 的 autoStart`
                    : '当前平台不支持开机自启设置'}
                </Typography>
                <Box sx={{ mt: 1, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 1 }}>
                  <FormControlLabel
                    sx={{ m: 0 }}
                    control={
                      <Switch
                        checked={autoStart.enabled}
                        disabled={!autoStart.supported || autoStartSaving || saving || recording}
                        onChange={e => void saveAutoStart(e.target.checked)}
                        inputProps={{ 'aria-label': '开机自启' }}
                      />
                    }
                    label={autoStart.enabled ? '已开启' : '已关闭'}
                  />
                  <Typography variant="caption" color="text.secondary">
                    {autoStart.supported ? '仅影响本机当前用户' : '不可用'}
                  </Typography>
                </Box>
              </Box>

              <SettingsHostUpdateCard
                panelSx={panelSx}
                enabled={hostAutoUpdatePrefs.enabled}
                intervalMinutes={hostAutoUpdatePrefs.intervalMinutes}
                disabled={hostAutoUpdateCheckSaving || saving || recording}
                onToggleEnabled={next => void saveHostAutoUpdateCheckEnabled(next)}
                onChangeInterval={next => void saveHostAutoUpdateCheckInterval(next)}
              />

              <HostCliControlPanel panelSx={panelSx} />

              <Box sx={panelSx}>
                <Typography variant="body2" sx={{ fontWeight: 700 }}>
                  主窗口模式
                </Typography>
                <Typography variant="caption" color="text.secondary" sx={{ whiteSpace: 'pre-line' }}>
                  默认模式：主窗口失焦后自动隐藏
                  {'\n'}窗口模式：主窗口失焦不隐藏，只会被其它窗口盖住
                  {'\n'}置顶模式：主窗口失焦不隐藏，并保持在最上层
                </Typography>

                <Box sx={{ mt: 1 }}>
                  <ToggleButtonGroup
                    exclusive
                    value={mainWindowMode}
                    onChange={(_, next) => {
                      if (!next || next === mainWindowMode) return
                      void saveMainWindowMode(next as MainWindowFocusMode)
                    }}
                    aria-label="主窗口模式"
                    size="small"
                    disabled={mainWindowModeSaving || saving || recording || modeShortcutRecording}
                    sx={hostToggleGroupSx}
                  >
                    <ToggleButton value="autoHide" aria-label="默认模式">
                      默认模式
                    </ToggleButton>
                    <ToggleButton value="normal" aria-label="窗口模式">
                      窗口模式
                    </ToggleButton>
                    <ToggleButton value="alwaysOnTop" aria-label="置顶模式">
                      置顶模式
                    </ToggleButton>
                  </ToggleButtonGroup>
                </Box>
              </Box>
            </Stack>
          ) : null}
        </Box>

        <Box role="tabpanel" hidden={tabIndex !== TAB_APPEARANCE} id="settings-tabpanel-1" aria-labelledby="settings-tab-1" sx={{ pt: 0.5 }}>
          {tabIndex === TAB_APPEARANCE ? (
            <SettingsAppearanceTab
              panelSx={panelSx}
              wallpaper={wallpaper}
              wallpaperBaseUrl={wallpaperBaseUrl}
              wallpaperView={wallpaperView}
              wallpaperViewOpen={wallpaperViewOpen}
              targetAspect={targetAspect}
              busy={wallpaperSaving || saving || recording}
              onChooseWallpaperImage={() => void chooseWallpaperImage()}
              onOpenWallpaperView={() => setWallpaperViewOpen(true)}
              onCloseWallpaperView={() => setWallpaperViewOpen(false)}
              onSaveWallpaperView={v => void saveWallpaperView(v)}
              onSelectWallpaper={id => void setActiveWallpaper(id)}
              onDeleteWallpaper={id => void deleteWallpaperItem(id)}
              onPreviewChange={onWallpaperPreviewChange}
              onApplySettings={next => void applyWallpaperSettings(next)}
            />
          ) : null}
        </Box>

        <Box role="tabpanel" hidden={tabIndex !== TAB_DATA} id="settings-tabpanel-2" aria-labelledby="settings-tab-2" sx={{ pt: 0.5 }}>
          {tabIndex === TAB_DATA ? (
            <Stack spacing={1.25}>
              <Box sx={panelSx}>
                <Typography variant="body2" sx={{ fontWeight: 700 }}>
                  数据与插件位置
                </Typography>
                <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                  data: {dataDir || '-'}
                </Typography>
                <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
                  plugins: {pluginsDir || '-'}
                </Typography>
                <Box sx={{ mt: 1, display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                  <Button size="small" variant="text" sx={hostButtonSx} onClick={() => void openDataDir()}>
                    打开数据目录
                  </Button>
                  <Button size="small" variant="text" sx={hostButtonSx} onClick={() => void openPluginsDir()} disabled={!pluginsDir}>
                    打开插件目录
                  </Button>
                </Box>
              </Box>
            </Stack>
          ) : null}
        </Box>

        <Box role="tabpanel" hidden={tabIndex !== TAB_PLUGINS} id="settings-tabpanel-3" aria-labelledby="settings-tab-3" sx={{ pt: 0.5 }}>
          {tabIndex === TAB_PLUGINS ? (
            <SettingsPluginsTab
              panelSx={panelSx}
              itemSx={itemSx}
              noticeSx={noticeSx}
              plugins={pluginManageList}
              disabledIds={pluginManageDisabledIds}
              loading={pluginManageLoading}
              savingId={pluginManageSavingId}
              onRefresh={() => void loadPluginManage()}
              onToggleDisabled={(id, disabled) => void setPluginDisabled(id, disabled)}
            />
          ) : null}
        </Box>

        <Box
          role="tabpanel"
          hidden={tabIndex !== TAB_APP_REGISTRATION}
          id="settings-tabpanel-4"
          aria-labelledby="settings-tab-4"
          sx={appRegistrationActive
            ? { pt: 0.5, flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }
            : { pt: 0.5 }}
        >
          {tabIndex === TAB_APP_REGISTRATION ? (
            <Box sx={theme => ({ ...panelSx(theme), flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' })}>
              <AppRegistrationPanel
                apps={registeredApps}
                onAdd={onAddRegisteredApp}
                onReplace={onReplaceRegisteredApp}
                onRemove={onRemoveRegisteredApp}
                onUpdate={onUpdateRegisteredApp}
                editRequest={appRegistrationEditRequest}
                onEditRequestHandled={onAppRegistrationEditRequestHandled}
              />
            </Box>
          ) : null}
        </Box>

        <Box role="tabpanel" hidden={tabIndex !== TAB_SHORTCUT} id="settings-tabpanel-5" aria-labelledby="settings-tab-5" sx={{ pt: 0.5 }}>
          {tabIndex === TAB_SHORTCUT ? (
            <SettingsShortcutTab
              panelSx={panelSx}
              noticeSx={noticeSx}
              dataDir={dataDir}
              current={current}
              input={input}
              recording={recording}
              recordHint={recordHint}
              wakeDisabled={saving || recordingPresetIndex != null || webviewSaving || modeShortcutRecording || modeShortcutSaving}
              modeShortcutCurrent={modeShortcutCurrent}
              modeShortcutInput={modeShortcutInput}
              modeShortcutRecording={modeShortcutRecording}
              modeShortcutHint={modeShortcutHint}
              modeDisabled={modeShortcutSaving || saving || recording || recordingPresetIndex != null || webviewSaving}
              onInputChange={setInput}
              onToggleRecording={() => setRecording(v => !v)}
              onSaveWakeShortcut={shot => void save(shot)}
              onModeInputChange={setModeShortcutInput}
              onToggleModeRecording={() => setModeShortcutRecording(v => !v)}
              onSaveModeShortcut={shot => void saveMainWindowModeShortcut(shot)}
            />
          ) : null}
        </Box>

        <Box role="tabpanel" hidden={tabIndex !== TAB_WEBVIEW} id="settings-tabpanel-6" aria-labelledby="settings-tab-6" sx={{ pt: 0.5 }}>
          {tabIndex === TAB_WEBVIEW ? (
            <SettingsWebviewTab
              panelSx={panelSx}
              itemSx={itemSx}
              dataDir={dataDir}
              webview={webview}
              busy={webviewSaving || saving || recording}
              recordingPresetIndex={recordingPresetIndex}
              onChangeWebview={updater => setWebview(prev => (prev ? updater(prev) : prev))}
              onToggleRecordPreset={idx => setRecordingPresetIndex(v => (v === idx ? null : idx))}
              onSaveWebview={next => void saveWebview(next)}
            />
          ) : null}
        </Box>

        <Box role="tabpanel" hidden={tabIndex !== TAB_ABOUT} id="settings-tabpanel-7" aria-labelledby="settings-tab-7" sx={{ pt: 0.5 }}>
          {tabIndex === TAB_ABOUT ? (
            <Stack spacing={1.25}>
              <Box sx={panelSx}>
                <Typography variant="body2" sx={{ fontWeight: 700 }}>
                  关于
                </Typography>
                <Typography variant="caption" color="text.secondary">
                  Fast Window · 开源项目
                </Typography>
                <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
                  版本：{appVersion || '未知'}
                </Typography>
                <Box sx={{ mt: 1, display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                  <Button size="small" variant="text" sx={hostButtonSx} onClick={() => void openProjectGithub()}>
                    打开 GitHub
                  </Button>
                </Box>
              </Box>
              <HostUpdatePanel
                currentVersion={appVersion}
                panelSx={panelSx}
                checkState={hostUpdateState}
                onCheck={onCheckHostUpdate}
                focusOnMount={focusHostUpdate}
              />
            </Stack>
          ) : null}
        </Box>

        {IS_HOST_DEV_PROFILE ? (
          <Box role="tabpanel" hidden={tabIndex !== TAB_DEV} id="settings-tabpanel-8" aria-labelledby="settings-tab-8" sx={{ pt: 0.5 }}>
            {tabIndex === TAB_DEV ? <HostDevToolsPanel panelSx={panelSx} /> : null}
          </Box>
        ) : null}
      </Box>
    </Box>
  )
}

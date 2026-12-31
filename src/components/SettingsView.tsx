import { useEffect, useMemo, useState } from 'react'
import { convertFileSrc, invoke } from '@tauri-apps/api/core'
import { getVersion as getAppVersion } from '@tauri-apps/api/app'
import {
  Box,
  Button,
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
import SettingsShortcutTab from './settings/SettingsShortcutTab'
import {
  DEFAULT_WAKE_SHORTCUT,
  PROJECT_GITHUB_URL,
  makeWallpaperDataUrl,
  pickImageFile,
  type AutoStartStatus,
  type MainWindowFocusMode,
} from './settings/settingsTypes'
import {
  hostButtonSx,
  hostCanvasSx,
  hostPageRootSx,
  hostPageScrollSx,
  hostSurfaceSx,
  hostTabsSx,
  hostToggleGroupSx,
} from './hostUiStyles'
import {
  SETTINGS_CONTENT_MAX_WIDTH,
  SETTINGS_WIDE_CONTENT_MAX_WIDTH,
  SettingCardHeader,
  SettingStatusBadge,
  settingInsetTraySx,
  settingMonoSx,
} from './settings/settingsUiParts'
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
import AppRegistrationPanel from '../apps/AppRegistrationPanel'
import type { AppRegistrationEditRequest, RegisteredApp, RegisteredAppUpdatePatch } from '../apps/types'
import { IS_HOST_DEV_PROFILE } from '../hostProfile'

const TAB_GENERAL = 0
const TAB_APPEARANCE = 1
const TAB_DATA = 2
const TAB_APP_REGISTRATION = 3
const TAB_SHORTCUT = 4
const TAB_ABOUT = 5
const TAB_DEV = 6

const hostPageFillSx = {
  px: 2.5,
  pt: 1.75,
  pb: 2.5,
  flex: 1,
  minHeight: 0,
  display: 'flex',
  flexDirection: 'column',
  boxSizing: 'border-box',
} as const

const MAIN_WINDOW_MODE_DESCRIPTIONS: Array<{
  mode: MainWindowFocusMode
  title: string
  detail: string
}> = [
  { mode: 'autoHide', title: '默认模式', detail: '失焦后自动隐藏，随时唤出即用' },
  { mode: 'normal', title: '窗口模式', detail: '失焦不隐藏，可被其他窗口覆盖' },
  { mode: 'alwaysOnTop', title: '置顶模式', detail: '失焦不隐藏，始终悬浮在最上层' },
]

function toast(message: string) {
  void hostToast(message)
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
  const [appVersion, setAppVersion] = useState<string>('')
  const [current, setCurrent] = useState<string>('')
  const [input, setInput] = useState<string>('')
  const [saving, setSaving] = useState(false)
  const [recording, setRecording] = useState(false)
  const [wallpaperSaving, setWallpaperSaving] = useState(false)
  const [wallpaperViewOpen, setWallpaperViewOpen] = useState(false)
  const [targetAspect, setTargetAspect] = useState(() => {
    const w = window.innerWidth || 0
    const h = window.innerHeight || 0
    return w > 0 && h > 0 ? w / h : 16 / 9
  })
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

  const hostAppearance = useHostAppearance()
  const panelSx = hostSurfaceSx(hostAppearance.surfaceMode)
  const toolbarSx = hostSurfaceSx(hostAppearance.surfaceMode, { tone: 'toolbar', dense: true })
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
      const [ver, dir, cur, st, hostUpdatePrefs, mode, modeShot] = await Promise.all([
        getAppVersion().catch(() => ''),
        invoke<string>('get_data_dir').catch(() => ''),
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
      ])
      setAppVersion(ver)
      setDataDir(dir)
      setCurrent(cur)
      setInput(cur || DEFAULT_WAKE_SHORTCUT)
      setAutoStart(st)
      setHostAutoUpdatePrefs(hostUpdatePrefs)
      setMainWindowMode(mode)
      setModeShortcutCurrent(modeShot)
      setModeShortcutInput(modeShot)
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

  return (
    <Box sx={[hostPageRootSx, hostCanvasSx(hostAppearance.surfaceMode)]}>
      <HostPageHeader title="设置" onBack={onBack} translucent={hostAppearance.glassEnabled} />

      <Box sx={appRegistrationActive ? hostPageFillSx : hostPageScrollSx}>
        <Box
          data-testid="settings-tabs-row"
          sx={{ display: 'flex', justifyContent: 'center', width: '100%', flexShrink: 0, mb: 2.25 }}
        >
          <Box
            data-testid="settings-tabs-pill"
            sx={[
              toolbarSx,
              {
                display: 'inline-flex',
                width: 'fit-content',
                maxWidth: '100%',
                minWidth: 0,
                borderRadius: '12px',
                p: 0.5,
              },
            ]}
          >
            <Tabs
              value={tabIndex}
              onChange={(_, next) => {
                const nextIndex = typeof next === 'number' ? next : TAB_GENERAL
                if ((recording || modeShortcutRecording) && nextIndex !== tabIndex) {
                  setRecording(false)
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
              <Tab value={TAB_APP_REGISTRATION} label="应用注册" id="settings-tab-3" aria-controls="settings-tabpanel-3" />
              <Tab value={TAB_SHORTCUT} label="快捷键" id="settings-tab-4" aria-controls="settings-tabpanel-4" />
              <Tab value={TAB_ABOUT} label="关于" id="settings-tab-5" aria-controls="settings-tabpanel-5" />
              {IS_HOST_DEV_PROFILE ? <Tab value={TAB_DEV} label="Dev" id="settings-tab-6" aria-controls="settings-tabpanel-6" /> : null}
            </Tabs>
          </Box>
        </Box>

        <Box
          role="tabpanel"
          hidden={tabIndex !== TAB_GENERAL}
          id="settings-tabpanel-0"
          aria-labelledby="settings-tab-0"
          sx={{ maxWidth: SETTINGS_CONTENT_MAX_WIDTH, width: '100%', mx: 'auto' }}
        >
          {tabIndex === TAB_GENERAL ? (
            <Stack spacing={1.75}>
              <Box sx={panelSx}>
                <SettingCardHeader
                  title="开机自启"
                  description={
                    autoStart.supported
                      ? `开启后会在 Windows 登录后自动运行（${autoStart.scope === 'currentUser' ? '当前用户' : autoStart.scope}）。`
                      : '当前平台不支持开机自启设置。'
                  }
                >
                  <SettingStatusBadge
                    tone={autoStart.supported ? (autoStart.enabled ? 'success' : 'default') : 'default'}
                    label={autoStart.supported ? (autoStart.enabled ? '已开启' : '未开启') : '不可用'}
                    showDot={autoStart.supported}
                  />
                  <Switch
                    checked={autoStart.enabled}
                    disabled={!autoStart.supported || autoStartSaving || saving || recording}
                    onChange={e => void saveAutoStart(e.target.checked)}
                    inputProps={{ 'aria-label': '开机自启' }}
                  />
                </SettingCardHeader>
                {autoStart.supported ? (
                  <Box
                    sx={theme => ({
                      ...settingInsetTraySx(theme),
                      mt: 1.5,
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 1.5,
                      flexWrap: 'wrap',
                    })}
                  >
                    <Typography variant="caption" color="text.secondary">
                      仅影响本机当前用户
                    </Typography>
                    <Typography variant="caption" color="text.secondary" sx={{ ...settingMonoSx, wordBreak: 'break-all' }}>
                      {dataDir ? `${dataDir}/__app/app.json` : 'data/__app/app.json'}
                    </Typography>
                  </Box>
                ) : null}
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
                <SettingCardHeader
                  title="主窗口模式"
                  description="控制主窗口在失去焦点时的显示与层级行为。"
                >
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
                </SettingCardHeader>

                <Box
                  sx={{
                    mt: 1.5,
                    display: 'grid',
                    gridTemplateColumns: { xs: '1fr', sm: 'repeat(3, 1fr)' },
                    gap: 1,
                  }}
                >
                  {MAIN_WINDOW_MODE_DESCRIPTIONS.map(item => {
                    const active = mainWindowMode === item.mode
                    const modeDisabled = mainWindowModeSaving || saving || recording || modeShortcutRecording
                    return (
                      <Box
                        key={item.mode}
                        component="button"
                        type="button"
                        disabled={modeDisabled}
                        onClick={() => {
                          if (!active) void saveMainWindowMode(item.mode)
                        }}
                        sx={theme => ({
                          ...settingInsetTraySx(theme),
                          border: 0,
                          textAlign: 'left',
                          cursor: modeDisabled ? 'default' : 'pointer',
                          py: 1,
                          px: 1.25,
                          bgcolor: active
                            ? `${theme.palette.primary.main}14`
                            : settingInsetTraySx(theme).bgcolor,
                          transition: 'background-color 160ms ease',
                          '&:hover': modeDisabled
                            ? undefined
                            : { bgcolor: active ? `${theme.palette.primary.main}1C` : `${theme.palette.text.primary}0D` },
                        })}
                      >
                        <Typography
                          variant="caption"
                          sx={{
                            display: 'block',
                            fontWeight: 650,
                            color: active ? 'primary.main' : 'text.primary',
                          }}
                        >
                          {item.title}
                        </Typography>
                        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.25, lineHeight: 1.45 }}>
                          {item.detail}
                        </Typography>
                      </Box>
                    )
                  })}
                </Box>
              </Box>
            </Stack>
          ) : null}
        </Box>

        <Box
          role="tabpanel"
          hidden={tabIndex !== TAB_APPEARANCE}
          id="settings-tabpanel-1"
          aria-labelledby="settings-tab-1"
          sx={{ maxWidth: SETTINGS_CONTENT_MAX_WIDTH, width: '100%', mx: 'auto' }}
        >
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

        <Box
          role="tabpanel"
          hidden={tabIndex !== TAB_DATA}
          id="settings-tabpanel-2"
          aria-labelledby="settings-tab-2"
          sx={{ maxWidth: SETTINGS_CONTENT_MAX_WIDTH, width: '100%', mx: 'auto' }}
        >
          {tabIndex === TAB_DATA ? (
            <Stack spacing={1.75}>
              <Box sx={panelSx}>
                <SettingCardHeader
                  title="数据位置"
                  description="宿主配置、应用登记簿、壁纸与偏好均保存在以下目录中。"
                >
                  <Button size="small" variant="text" sx={hostButtonSx} onClick={() => void openDataDir()}>
                    打开数据目录
                  </Button>
                </SettingCardHeader>
                <Box sx={theme => ({ ...settingInsetTraySx(theme), mt: 1.5 })}>
                  <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.35 }}>
                    当前数据目录
                  </Typography>
                  <Typography
                    variant="caption"
                    sx={{ ...settingMonoSx, display: 'block', color: 'text.primary', wordBreak: 'break-all', userSelect: 'text' }}
                  >
                    data: {dataDir || '-'}
                  </Typography>
                </Box>
              </Box>
            </Stack>
          ) : null}
        </Box>

        <Box
          role="tabpanel"
          hidden={tabIndex !== TAB_APP_REGISTRATION}
          id="settings-tabpanel-3"
          aria-labelledby="settings-tab-3"
          sx={appRegistrationActive
            ? {
                maxWidth: SETTINGS_WIDE_CONTENT_MAX_WIDTH,
                width: '100%',
                mx: 'auto',
                flex: 1,
                minHeight: 0,
                display: 'flex',
                flexDirection: 'column',
              }
            : { maxWidth: SETTINGS_WIDE_CONTENT_MAX_WIDTH, width: '100%', mx: 'auto' }}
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

        <Box
          role="tabpanel"
          hidden={tabIndex !== TAB_SHORTCUT}
          id="settings-tabpanel-4"
          aria-labelledby="settings-tab-4"
          sx={{ maxWidth: SETTINGS_CONTENT_MAX_WIDTH, width: '100%', mx: 'auto' }}
        >
          {tabIndex === TAB_SHORTCUT ? (
            <SettingsShortcutTab
              panelSx={panelSx}
              dataDir={dataDir}
              current={current}
              input={input}
              recording={recording}
              recordHint={recordHint}
              wakeDisabled={saving || modeShortcutRecording || modeShortcutSaving}
              modeShortcutCurrent={modeShortcutCurrent}
              modeShortcutInput={modeShortcutInput}
              modeShortcutRecording={modeShortcutRecording}
              modeShortcutHint={modeShortcutHint}
              modeDisabled={modeShortcutSaving || saving || recording}
              onInputChange={setInput}
              onToggleRecording={() => setRecording(v => !v)}
              onSaveWakeShortcut={shot => void save(shot)}
              onModeInputChange={setModeShortcutInput}
              onToggleModeRecording={() => setModeShortcutRecording(v => !v)}
              onSaveModeShortcut={shot => void saveMainWindowModeShortcut(shot)}
            />
          ) : null}
        </Box>

        <Box
          role="tabpanel"
          hidden={tabIndex !== TAB_ABOUT}
          id="settings-tabpanel-5"
          aria-labelledby="settings-tab-5"
          sx={{ maxWidth: SETTINGS_CONTENT_MAX_WIDTH, width: '100%', mx: 'auto' }}
        >
          {tabIndex === TAB_ABOUT ? (
            <Stack spacing={1.75}>
              <Box sx={panelSx}>
                <SettingCardHeader
                  title="Fast Window"
                  description="轻量、可插拔的 V5 桌面应用启动与工作台宿主 · 开源项目"
                >
                  <SettingStatusBadge tone="primary" label={`v${appVersion || '未知'}`} mono />
                  <Button size="small" variant="text" sx={hostButtonSx} onClick={() => void openProjectGithub()}>
                    打开 GitHub
                  </Button>
                </SettingCardHeader>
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
          <Box
            role="tabpanel"
            hidden={tabIndex !== TAB_DEV}
            id="settings-tabpanel-6"
            aria-labelledby="settings-tab-6"
            sx={{ maxWidth: SETTINGS_CONTENT_MAX_WIDTH, width: '100%', mx: 'auto' }}
          >
            {tabIndex === TAB_DEV ? <HostDevToolsPanel panelSx={panelSx} /> : null}
          </Box>
        ) : null}
      </Box>
    </Box>
  )
}

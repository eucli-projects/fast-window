import { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { getVersion as getAppVersion } from '@tauri-apps/api/app'
import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import {
  Box, CircularProgress, TextField,
  InputAdornment, Typography,
} from '@mui/material'
import SearchRoundedIcon from '@mui/icons-material/SearchRounded'
import SettingsView from './components/SettingsView'
import AppStoreView from './components/AppStoreView'
import AppBackgroundPage from './components/AppBackgroundPage'
import {
  AppHomeEmptyState,
  AppStopConfirmDialog,
  AppWallpaperLayer,
  ToastBar,
  buildAppContextMenuActions,
} from './components/AppHomeShellParts'
import { hostTextFieldSx } from './components/hostUiStyles'
import TitleBar from './TitleBar'
import { useHostAutoUpdateController } from './hostUpdate/useHostUpdateCheck'
import HomeItemListView from './components/home/HomeItemListView'
import HomeContextMenu, { type ContextMenuAction } from './components/home/HomeContextMenu'
import { applyHomeItemOrder } from './components/home/homeItemOrder'
import AppDetailDialog from './apps/AppDetailDialog'
import { useRegisteredApps } from './apps/useRegisteredApps'
import { getAppStatuses, launchAppWithFeedback, openAppFolder, restartApp } from './apps/appLauncher'
import {
  appStopToastMessage,
  stopRegisteredApp,
  type AppStopConfirmState,
} from './apps/appStop'
import {
  buildRegisteredAppListItems,
  parseRegisteredAppListItemId,
  registeredAppFromListItem,
} from './apps/listItems'
import type { AppRegistrationEditRequest, AppStatus, RegisteredApp, RegisteredAppShortcut } from './apps/types'
import { useWallpaper } from './useWallpaper'
import { useHostHomeRefresh } from './host/useHostHomeRefresh'
import {
  loadHomeBrowseLayout,
  loadHomeItemOrder,
  saveHomeBrowseLayout,
  saveHomeItemOrder,
} from './host/homePreferences'
import { useSearch } from './useSearch'
import { blockShortcutActivationLeak } from './shortcutActivationGuard'
import type { HomeBrowseLayout, HomeListItem } from './constants'
import { APP_TITLE } from './constants'
import { readIconImageDataUrl, type IconImageSource } from './iconImageInput'
import { HostAppearanceProvider, useHostAppearanceValue } from './components/hostAppearance'

type HostPageId = 'settings' | 'store' | 'appBackground'

function nextBrowseLayout(current: HomeBrowseLayout): HomeBrowseLayout {
  if (current === 'list') return 'grid'
  if (current === 'grid') return 'icon'
  return 'list'
}

function browseLayoutToastLabel(layout: HomeBrowseLayout): string {
  if (layout === 'grid') return '已切换：网格布局'
  if (layout === 'icon') return '已切换：图标布局'
  return '已切换：列表布局'
}

function App() {
  // Toast
  const [toast, setToast] = useState<{ open: boolean; message: string; key: number }>({
    open: false, message: '', key: 0,
  })
  const showToast = useCallback((message: string) => {
    setToast(prev => ({ open: true, message, key: prev.key + 1 }))
  }, [])

  // Registered Apps (v5)
  const registeredAppsCtx = useRegisteredApps()
  const {
    apps: registeredApps,
    loading,
    load: loadRegisteredApps,
    add: addRegisteredApp,
    replace: replaceRegisteredApp,
    remove: removeRegisteredApp,
    update: updateRegisteredApp,
  } = registeredAppsCtx
  const [registeredAppStatuses, setRegisteredAppStatuses] = useState<Record<string, AppStatus>>({})
  const [browseLayout, setBrowseLayout] = useState<HomeBrowseLayout>('list')
  const [homeItemOrder, setHomeItemOrder] = useState<string[]>([])
  const userEditedLayoutRef = useRef(false)
  const userEditedOrderRef = useRef(false)
  const [appVersion, setAppVersion] = useState('')
  const {
    checkState: hostUpdateState,
    check: checkHostUpdate,
    prompt: hostUpdatePrompt,
    dismissPrompt: dismissHostUpdatePrompt,
  } = useHostAutoUpdateController(appVersion)
  const [settingsTarget, setSettingsTarget] = useState<{ initialTab: 'general' | 'about'; focusHostUpdate: boolean }>({
    initialTab: 'general',
    focusHostUpdate: false,
  })

  const rawHomeItems: HomeListItem[] = useMemo(() => {
    return buildRegisteredAppListItems(registeredApps, registeredAppStatuses)
  }, [registeredApps, registeredAppStatuses])

  const homeItems: HomeListItem[] = useMemo(() => {
    return applyHomeItemOrder(rawHomeItems, homeItemOrder)
  }, [rawHomeItems, homeItemOrder])

  // Search
  const search = useSearch(homeItems)
  const { query, setQuery, filtered: displayItems } = search

  // Active host page
  const [activeHostPage, setActiveHostPage] = useState<HostPageId | null>(null)

  // Wallpaper
  const wallpaperCtx = useWallpaper()
  const { wallpaper, switching: wallpaperSwitching, cycle: cycleWallpaper } = wallpaperCtx
  const hostAppearance = useHostAppearanceValue(wallpaper)

  // Reorder (Muuri)
  const [reorderMode, setReorderMode] = useState(false)
  const [reorderSessionKey, setReorderSessionKey] = useState(0)
  const [reorderSessionItems, setReorderSessionItems] = useState<HomeListItem[]>([])
  const reorderDraftOrderRef = useRef<string[]>([])
  const reorderQueryBackupRef = useRef<string>('')

  // Context menu
  const [itemMenu, setItemMenu] = useState<{ item: HomeListItem; mouseX: number; mouseY: number } | null>(null)
  const closeItemMenu = useCallback(() => setItemMenu(null), [])
  const [stopAppConfirm, setStopAppConfirm] = useState<AppStopConfirmState>(null)
  const [stoppingAppId, setStoppingAppId] = useState<string | null>(null)

  // Detail dialog & registration jump
  const [appDetailId, setAppDetailId] = useState<string | null>(null)
  const [appRegistrationEditRequest, setAppRegistrationEditRequest] = useState<AppRegistrationEditRequest | null>(null)

  // === Effects ===

  useEffect(() => {
    void getAppVersion().then(setAppVersion).catch(error => {
      console.warn('[host-update] failed to read host version:', error)
    })
    void loadRegisteredApps()
    void loadHomeBrowseLayout().then(layout => {
      if (!userEditedLayoutRef.current) setBrowseLayout(layout)
    })
    void loadHomeItemOrder().then(order => {
      if (!userEditedOrderRef.current) setHomeItemOrder(order)
    })
    void wallpaperCtx.load()
  }, [])

  useEffect(() => {
    const onChanged = () => { void wallpaperCtx.load() }
    window.addEventListener('fast-window:wallpaper-changed', onChanged as any)
    return () => window.removeEventListener('fast-window:wallpaper-changed', onChanged as any)
  }, [wallpaperCtx])

  useEffect(() => {
    let unlisten: UnlistenFn | null = null
    const reloadRegisteredApps = () => { void loadRegisteredApps() }

    window.addEventListener('fast-window:registered-apps-changed', reloadRegisteredApps)
    void (async () => {
      unlisten = await listen('fast-window:registered-apps-changed', reloadRegisteredApps)
    })().catch(() => {})

    return () => {
      window.removeEventListener('fast-window:registered-apps-changed', reloadRegisteredApps)
      if (unlisten) unlisten()
    }
  }, [loadRegisteredApps])

  const refreshRegisteredAppStatuses = useCallback(async (apps: RegisteredApp[]) => {
    if (!apps.length) {
      setRegisteredAppStatuses({})
      return
    }
    try {
      const result = await getAppStatuses(apps.map(app => app.id))
      setRegisteredAppStatuses(result)
    } catch (error) {
      console.warn('[app] main list status refresh failed:', error)
    }
  }, [])

  const refreshCurrentAppStatuses = useCallback(
    () => refreshRegisteredAppStatuses(registeredApps),
    [refreshRegisteredAppStatuses, registeredApps],
  )

  useEffect(() => {
    void refreshCurrentAppStatuses()
    if (!registeredApps.length) return
    const timer = window.setInterval(() => {
      void refreshCurrentAppStatuses()
    }, 5_000)
    return () => window.clearInterval(timer)
  }, [refreshCurrentAppStatuses, registeredApps.length])

  const { refreshHome, refreshingHome } = useHostHomeRefresh({
    reloadRegisteredApps: loadRegisteredApps,
    refreshRegisteredAppStatuses,
    notify: showToast,
  })

  useEffect(() => {
    const onToast = (event: Event) => {
      const custom = event as CustomEvent<{ message?: unknown }>
      const message = typeof custom.detail?.message === 'string' ? custom.detail.message : ''
      if (!message) return
      showToast(message)
    }
    window.addEventListener('fast-window:toast', onToast)
    return () => window.removeEventListener('fast-window:toast', onToast)
  }, [showToast])

  useEffect(() => {
    let unlisten: UnlistenFn | null = null
    void (async () => {
      unlisten = await listen<{ message?: unknown }>('fast-window:toast', event => {
        const message = typeof (event as any)?.payload?.message === 'string' ? String((event as any).payload.message) : ''
        if (!message) return
        showToast(message)
      })
    })().catch(() => {})
    return () => { if (unlisten) unlisten() }
  }, [showToast])

  // === Handlers ===

  const toggleBrowseLayout = useCallback(() => {
    const next = nextBrowseLayout(browseLayout)
    userEditedLayoutRef.current = true
    setBrowseLayout(next)
    void saveHomeBrowseLayout(next).catch(error => {
      console.warn('[home] failed to save browse layout:', error)
    })
    showToast(browseLayoutToastLabel(next))
  }, [browseLayout, showToast])

  const activateRegisteredAppShortcut = useCallback(async (app: RegisteredApp, shortcut: RegisteredAppShortcut) => {
    try {
      await launchAppWithFeedback(app, 'show', showToast, {
        command: shortcut.id,
        fallbackMessage: '打开快捷入口失败',
      })
    } finally {
      window.setTimeout(() => void refreshCurrentAppStatuses(), 500)
    }
  }, [refreshCurrentAppStatuses, showToast])

  const launchRegisteredApp = useCallback(async (app: RegisteredApp) => {
    try {
      await launchAppWithFeedback(app, 'show', showToast, {
        fallbackMessage: '启动应用失败',
      })
    } finally {
      window.setTimeout(() => void refreshCurrentAppStatuses(), 500)
    }
  }, [refreshCurrentAppStatuses, showToast])

  const activateListItem = useCallback((item: HomeListItem) => {
    const selection = parseRegisteredAppListItemId(item.id)
    if (selection.type === 'appShortcut') {
      const app = registeredApps.find(candidate => candidate.id === selection.appId)
      if (!app) return
      const shortcut = app.commands.find(command => command.id === selection.shortcutId)
      if (!shortcut) {
        showToast(`快捷入口不存在：${selection.shortcutId}`)
        return
      }
      void activateRegisteredAppShortcut(app, shortcut).catch(error => {
        showToast(String(error?.message || error || '打开应用失败'))
      })
      return
    }
    if (selection.type === 'app') {
      const app = registeredApps.find(candidate => candidate.id === selection.appId)
      if (app) void launchRegisteredApp(app)
    }
  }, [activateRegisteredAppShortcut, launchRegisteredApp, registeredApps, showToast])

  const registeredAppFromMenuItem = useCallback((item: HomeListItem): RegisteredApp | null => {
    return registeredAppFromListItem(registeredApps, item.id)
  }, [registeredApps])

  const updateRegisteredAppShortcut = useCallback(async (
    app: RegisteredApp,
    shortcutId: string,
    updateShortcut: (shortcut: RegisteredAppShortcut) => RegisteredAppShortcut,
  ) => {
    const shortcutExists = app.commands.some(shortcut => shortcut.id === shortcutId)
    if (!shortcutExists) return false
    await updateRegisteredApp(app.id, {
      commands: app.commands.map(shortcut => shortcut.id === shortcutId ? updateShortcut(shortcut) : shortcut),
    })
    return true
  }, [updateRegisteredApp])

  const appDetail = useMemo(() => {
    if (!appDetailId) return null
    return registeredApps.find(app => app.id === appDetailId) ?? null
  }, [appDetailId, registeredApps])

  const requestAppRegistrationEdit = useCallback((app: RegisteredApp) => {
    setAppDetailId(null)
    setActiveHostPage('settings')
    setAppRegistrationEditRequest(prev => ({ appId: app.id, requestId: (prev?.requestId ?? 0) + 1 }))
  }, [])

  const handleAppRegistrationEditRequestHandled = useCallback((requestId: number) => {
    setAppRegistrationEditRequest(prev => (prev?.requestId === requestId ? null : prev))
  }, [])

  const changeMenuItemIcon = useCallback(async (source: IconImageSource) => {
    const item = itemMenu?.item
    if (!item) return
    const app = registeredAppFromMenuItem(item)
    if (!app) return

    try {
      const dataUrl = await readIconImageDataUrl(source)
      if (!dataUrl) return
      const selection = parseRegisteredAppListItemId(item.id)
      if (selection.type === 'appShortcut') {
        const updated = await updateRegisteredAppShortcut(app, selection.shortcutId, shortcut => ({ ...shortcut, icon: dataUrl }))
        showToast(updated ? '快捷入口图标已更新' : '快捷入口不存在，未更改图标')
        return
      }
      await updateRegisteredApp(app.id, { icon: dataUrl })
      showToast('应用图标已更新')
    } catch (error: any) {
      console.error('Failed to change registered app icon:', error)
      const msg = typeof error === 'string' ? error : typeof error?.message === 'string' ? error.message : ''
      showToast(msg ? `更改图标失败：${msg}` : '更改图标失败')
    }
  }, [itemMenu?.item, registeredAppFromMenuItem, showToast, updateRegisteredApp, updateRegisteredAppShortcut])

  const resetMenuItemIcon = useCallback(async () => {
    const item = itemMenu?.item
    if (!item) return
    const app = registeredAppFromMenuItem(item)
    if (!app) return

    try {
      const selection = parseRegisteredAppListItemId(item.id)
      if (selection.type === 'appShortcut') {
        const updated = await updateRegisteredAppShortcut(app, selection.shortcutId, shortcut => {
          const { icon: _icon, ...nextShortcut } = shortcut
          return nextShortcut
        })
        showToast(updated ? '快捷入口图标已恢复为跟随应用' : '快捷入口不存在，未恢复图标')
        return
      }
      const icon = await invoke<string>('app_icon_data_url', { exePath: app.path }).catch(() => '')
      await updateRegisteredApp(app.id, { icon })
      showToast('应用图标已恢复默认')
    } catch (error: any) {
      console.error('Failed to reset registered app icon:', error)
      showToast('恢复默认图标失败（详情见控制台）')
    }
  }, [itemMenu?.item, registeredAppFromMenuItem, showToast, updateRegisteredApp, updateRegisteredAppShortcut])

  const removeRegisteredAppShortcutFromMenu = useCallback(async (app: RegisteredApp, shortcutId: string) => {
    const shortcut = app.commands.find(command => command.id === shortcutId)
    if (!shortcut) return

    try {
      await updateRegisteredApp(app.id, {
        commands: app.commands.filter(command => command.id !== shortcutId),
      })
      showToast(`已从主页移除快捷入口：${shortcut.title}`)
    } catch (error: any) {
      showToast(String(error?.message || error || '移除快捷入口失败'))
    }
  }, [showToast, updateRegisteredApp])

  const closeStopAppConfirm = useCallback(() => {
    if (stoppingAppId) return
    setStopAppConfirm(null)
  }, [stoppingAppId])

  const confirmStopApp = useCallback(async () => {
    const app = stopAppConfirm?.app
    if (!app) return
    setStoppingAppId(app.id)
    try {
      const result = await stopRegisteredApp(app, stopAppConfirm.mode)
      showToast(appStopToastMessage(app.name, result, stopAppConfirm.mode))
      setStopAppConfirm(null)
      window.setTimeout(() => void refreshCurrentAppStatuses(), 300)
    } catch (error: any) {
      showToast(String(error?.message || error || '停止应用失败'))
    } finally {
      setStoppingAppId(null)
    }
  }, [refreshCurrentAppStatuses, showToast, stopAppConfirm?.app, stopAppConfirm?.mode])

  const restartRegisteredAppFromMenu = useCallback(async (app: RegisteredApp) => {
    try {
      await restartApp(app)
      showToast(`已重启：${app.name}`)
      window.setTimeout(() => void refreshCurrentAppStatuses(), 500)
    } catch (error: any) {
      showToast(String(error?.message || error || '重启应用失败'))
    }
  }, [refreshCurrentAppStatuses, showToast])

  const openRegisteredAppFolderFromMenu = useCallback(async (app: RegisteredApp) => {
    try {
      await openAppFolder(app)
    } catch (error: any) {
      showToast(String(error?.message || error || '打开应用文件夹失败'))
    }
  }, [showToast])

  const itemMenuActions = useMemo<ContextMenuAction[]>(() => {
    const item = itemMenu?.item ?? null
    return buildAppContextMenuActions({
      item,
      app: item ? registeredAppFromMenuItem(item) : null,
      onOpenAppDetail: setAppDetailId,
      onChooseIcon: () => void changeMenuItemIcon('file'),
      onPasteIcon: () => void changeMenuItemIcon('clipboard'),
      onResetIcon: () => void resetMenuItemIcon(),
      onRemoveAppShortcut: (app, shortcutId) => void removeRegisteredAppShortcutFromMenu(app, shortcutId),
      onRestartApp: app => void restartRegisteredAppFromMenu(app),
      onOpenAppFolder: app => void openRegisteredAppFolderFromMenu(app),
      onRequestStopApp: (app, mode) => setStopAppConfirm({ app, mode }),
      onRequestRegistrationEdit: requestAppRegistrationEdit,
    })
  }, [
    changeMenuItemIcon,
    itemMenu?.item,
    openRegisteredAppFolderFromMenu,
    registeredAppFromMenuItem,
    removeRegisteredAppShortcutFromMenu,
    requestAppRegistrationEdit,
    resetMenuItemIcon,
    restartRegisteredAppFromMenu,
  ])

  const handleItemActivate = useCallback((item: HomeListItem) => {
    if (reorderMode) return
    activateListItem(item)
  }, [reorderMode, activateListItem])

  const handleContextMenu = useCallback((e: React.MouseEvent, item: HomeListItem) => {
    e.preventDefault()
    e.stopPropagation()
    if (reorderMode) return
    setItemMenu({ item, mouseX: e.clientX, mouseY: e.clientY })
  }, [reorderMode])

  // Muuri reorder
  const startReorder = useCallback(() => {
    if (homeItems.length < 2) {
      showToast('至少需要两个应用条目才能排序')
      return
    }
    setItemMenu(null)
    reorderQueryBackupRef.current = query
    reorderDraftOrderRef.current = homeItems.map(item => item.id)
    setReorderSessionItems(homeItems)
    setReorderSessionKey(prev => prev + 1)
    setQuery('')
    setReorderMode(true)
    showToast('进入拖拽排序模式：拖动应用调整顺序，点右上角保存')
  }, [homeItems, query, setQuery, showToast])

  const handleMuuriOrderChange = useCallback((orderedIds: string[]) => {
    reorderDraftOrderRef.current = orderedIds
  }, [])

  const cancelReorder = useCallback(() => {
    setReorderMode(false)
    setReorderSessionItems([])
    reorderDraftOrderRef.current = []
    setQuery(reorderQueryBackupRef.current)
    showToast('已取消排序')
  }, [setQuery, showToast])

  const saveReorder = useCallback(() => {
    const nextOrder = reorderDraftOrderRef.current.slice()
    userEditedOrderRef.current = true
    setHomeItemOrder(nextOrder)
    setReorderMode(false)
    setReorderSessionItems([])
    setQuery(reorderQueryBackupRef.current)
    void saveHomeItemOrder(nextOrder).catch(error => {
      console.warn('[home] failed to save home item order:', error)
    })
    showToast('排序已保存')
  }, [setQuery, showToast])

  // === Render helpers ===

  const showContentView = !!activeHostPage
  const closeActiveView = useCallback(() => {
    setActiveHostPage(null)
    setSettingsTarget({ initialTab: 'general', focusHostUpdate: false })
  }, [])

  const handleShellKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key !== 'Escape') return
    if (reorderMode) {
      cancelReorder()
      return
    }
    if (activeHostPage) {
      closeActiveView()
      return
    }
    void getCurrentWindow().hide()
  }, [activeHostPage, cancelReorder, closeActiveView, reorderMode])
  const blockListShortcutActivationLeak = useCallback((e: React.KeyboardEvent) => {
    if (showContentView) return
    blockShortcutActivationLeak(e)
  }, [showContentView])

  // Wallpaper
  const wallpaperUrl = hostAppearance.wallpaperUrl
  const hasWallpaper = !!wallpaperUrl
  const wallpaperView = hostAppearance.wallpaperView
  const canSwitchWallpaper = !!(
    wallpaper?.enabled && wallpaper.filePath &&
    Array.isArray(wallpaper.items) && wallpaper.items.length > 1
  )
  const titlebarOpacity = hostAppearance.titlebarOpacity
  const titlebarBlur = hostAppearance.titlebarBlur

  const wallpaperLayer = (
    <AppWallpaperLayer
      wallpaperUrl={wallpaperUrl}
      wallpaper={wallpaper}
      wallpaperView={wallpaperView}
    />
  )

  const shellRootSx = { height: '100vh', outline: 'none' } as const
  const shellContainerSx = {
    height: '100%', display: 'flex', flexDirection: 'column',
    borderRadius: '0 0 16px 16px', overflow: 'hidden', bgcolor: 'background.default',
  } as const

  const openHostPage = (page: HostPageId) => {
    if (page === 'settings') setSettingsTarget({ initialTab: 'general', focusHostUpdate: false })
    setActiveHostPage(page)
  }
  const openHostUpdateSettings = () => {
    setSettingsTarget({ initialTab: 'about', focusHostUpdate: true })
    setActiveHostPage('settings')
  }

  const renderHostPage = (page: HostPageId) => {
    if (page === 'settings') {
      return (
        <SettingsView
          onBack={closeActiveView}
          wallpaper={wallpaper}
          onWallpaperSettingsChange={wallpaperCtx.updateSettings}
          onWallpaperImageAdd={wallpaperCtx.addImage}
          onWallpaperImageSelect={wallpaperCtx.selectImage}
          onWallpaperImageRemove={wallpaperCtx.removeImage}
          onWallpaperViewChange={wallpaperCtx.updateView}
          onWallpaperPreviewChange={wallpaperCtx.setWallpaper}
          registeredApps={registeredApps}
          onAddRegisteredApp={addRegisteredApp}
          onReplaceRegisteredApp={replaceRegisteredApp}
          onRemoveRegisteredApp={removeRegisteredApp}
          onUpdateRegisteredApp={updateRegisteredApp}
          appRegistrationEditRequest={appRegistrationEditRequest}
          onAppRegistrationEditRequestHandled={handleAppRegistrationEditRequestHandled}
          initialTab={settingsTarget.initialTab}
          focusHostUpdate={settingsTarget.focusHostUpdate}
          hostUpdateState={hostUpdateState}
          onCheckHostUpdate={checkHostUpdate}
        />
      )
    }

    if (page === 'store') {
      return <AppStoreView onBack={closeActiveView} />
    }

    if (page === 'appBackground') {
      return <AppBackgroundPage onBack={closeActiveView} apps={registeredApps} />
    }

    return null
  }

  const overlays = (
    <>
      <ToastBar toast={toast} onClose={() => setToast(prev => ({ ...prev, open: false }))} />
      <HomeContextMenu
        open={!!itemMenu}
        mouseX={itemMenu?.mouseX ?? 0}
        mouseY={itemMenu?.mouseY ?? 0}
        actions={itemMenuActions}
        onClose={closeItemMenu}
      />
      {!loading ? (
        <AppStopConfirmDialog
          state={stopAppConfirm}
          stoppingAppId={stoppingAppId}
          onClose={closeStopAppConfirm}
          onConfirm={() => void confirmStopApp()}
        />
      ) : null}
      <AppDetailDialog
        app={appDetail}
        status={appDetail ? registeredAppStatuses[appDetail.id] : undefined}
        onClose={() => setAppDetailId(null)}
      />
    </>
  )

  const visibleItems = reorderMode ? reorderSessionItems : displayItems

  return (
    <HostAppearanceProvider value={hostAppearance}>
      <Box
        onKeyDown={handleShellKeyDown}
        onKeyDownCapture={blockListShortcutActivationLeak}
        onKeyUpCapture={blockListShortcutActivationLeak}
        tabIndex={0}
        sx={shellRootSx}
      >
        <Box
          sx={[
            shellContainerSx,
            { position: 'relative', '& > :not([aria-hidden])': { position: 'relative', zIndex: 1 } } as any,
          ]}
        >
          {wallpaperLayer}
          {loading ? (
            <>
              <TitleBar title={APP_TITLE} translucent={hasWallpaper} translucentOpacity={titlebarOpacity} translucentBlur={titlebarBlur} />
              <Box sx={{ flex: 1, display: 'grid', placeItems: 'center' }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25 }}>
                  <CircularProgress size={18} />
                  <Typography variant="body2" color="text.secondary">加载应用中...</Typography>
                </Box>
              </Box>
            </>
          ) : (
            <>
              {showContentView ? null : (
                <TitleBar
                  title={APP_TITLE}
                  translucent={hasWallpaper}
                  translucentOpacity={titlebarOpacity}
                  translucentBlur={titlebarBlur}
                  onPrevWallpaper={canSwitchWallpaper ? () => cycleWallpaper(-1) : undefined}
                  onNextWallpaper={canSwitchWallpaper ? () => cycleWallpaper(1) : undefined}
                  wallpaperSwitchDisabled={wallpaperSwitching}
                  onRefresh={reorderMode ? undefined : refreshHome}
                  refreshDisabled={refreshingHome || loading}
                  browseLayout={browseLayout}
                  onToggleBrowseLayout={reorderMode ? undefined : toggleBrowseLayout}
                  onStartReorder={reorderMode ? undefined : startReorder}
                  reorderMode={reorderMode}
                  onCancelReorder={reorderMode ? cancelReorder : undefined}
                  onSaveReorder={reorderMode ? saveReorder : undefined}
                  onSettings={reorderMode ? undefined : () => openHostPage('settings')}
                  onStore={reorderMode ? undefined : () => openHostPage('store')}
                  onAppBackground={reorderMode ? undefined : () => openHostPage('appBackground')}
                  hostUpdateVersion={hostUpdatePrompt?.version}
                  onOpenHostUpdate={hostUpdatePrompt ? openHostUpdateSettings : undefined}
                  onDismissHostUpdate={hostUpdatePrompt ? dismissHostUpdatePrompt : undefined}
                />
              )}

              <Box sx={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
                <Box sx={{ height: '100%', display: showContentView ? 'block' : 'none', overflow: 'hidden' }}>
                  {activeHostPage ? (
                    <Box sx={{ height: '100%', overflow: 'hidden' }}>
                      {renderHostPage(activeHostPage)}
                    </Box>
                  ) : null}
                </Box>

                <Box sx={{ height: '100%', display: showContentView ? 'none' : 'flex', flexDirection: 'column', minHeight: 0 }}>
                  <Box sx={{ p: 2, bgcolor: 'transparent' }}>
                    <TextField
                      fullWidth autoFocus
                      value={query}
                      onChange={e => setQuery(e.target.value)}
                      placeholder="输入关键词搜索应用..."
                      disabled={reorderMode}
                      sx={hostTextFieldSx}
                      InputProps={{
                        startAdornment: (
                          <InputAdornment position="start"><SearchRoundedIcon fontSize="small" /></InputAdornment>
                        ),
                      }}
                      inputProps={{ 'aria-label': '搜索应用', autoComplete: 'off' }}
                    />
                  </Box>

                  <Box sx={{ flex: 1, overflow: 'auto', p: 1 }}>
                    {visibleItems.length === 0 ? (
                      <AppHomeEmptyState
                        loading={loading}
                        onOpenStore={() => openHostPage('store')}
                        onRefresh={() => void refreshHome()}
                      />
                    ) : (
                      <HomeItemListView
                        items={visibleItems}
                        browseLayout={browseLayout}
                        reorderMode={reorderMode}
                        reorderSessionKey={reorderSessionKey}
                        onOrderChange={handleMuuriOrderChange}
                        onActivate={handleItemActivate}
                        onContextMenu={handleContextMenu}
                      />
                    )}
                  </Box>
                </Box>
              </Box>
            </>
          )}
        </Box>
        {overlays}
      </Box>
    </HostAppearanceProvider>
  )
}

export default App

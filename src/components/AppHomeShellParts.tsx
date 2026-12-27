import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Snackbar,
  Typography,
} from '@mui/material'
import StorefrontRoundedIcon from '@mui/icons-material/StorefrontRounded'
import { hostButtonSx } from './hostUiStyles'
import type { ContextMenuAction } from '../PluginContextMenu'
import type { Plugin } from '../constants'
import type { PluginLoadRejection } from '../plugins/pluginLoader'
import type { WallpaperSettings, WallpaperView } from '../wallpaper'
import {
  appStopConfirmLabel,
  appStopDialogDescription,
  appStopDialogTitle,
  appStopMenuLabel,
  type AppStopConfirmState,
} from '../apps/appStop'
import { parseRegisteredAppListItemId } from '../apps/listItems'
import type { RegisteredApp } from '../apps/types'
import { movePluginById } from '../utils'

export type IconContextMenuHandlers = {
  chooseImage: () => void
  pasteImage: () => void
  resetDefault: () => void
  resetDefaultLabel?: string
  resetDefaultDisabled?: boolean
}

export function buildIconContextMenuAction(handlers: IconContextMenuHandlers): ContextMenuAction {
  return {
    id: 'icon-actions',
    label: '图标',
    children: [
      { id: 'change-icon', label: '选择图片更改图标…', onSelect: handlers.chooseImage },
      { id: 'paste-icon', label: '粘贴图片为图标', onSelect: handlers.pasteImage },
      {
        id: 'reset-icon',
        label: handlers.resetDefaultLabel ?? '恢复默认图标',
        disabled: handlers.resetDefaultDisabled,
        onSelect: handlers.resetDefault,
      },
    ],
  }
}

export function buildPluginContextMenuActions(params: {
  plugin: Plugin | null
  app: RegisteredApp | null
  loading: boolean
  refreshingId: string | null
  uninstallingPluginId: string | null
  onOpenAppDetail: (appId: string) => void
  onOpenPluginDetail: (plugin: Plugin) => void
  onChooseIcon: () => void
  onPasteIcon: () => void
  onResetIcon: () => void
  onRemoveAppShortcut: (app: RegisteredApp, shortcutId: string) => void
  onRestartApp: (app: RegisteredApp) => void
  onOpenAppFolder: (app: RegisteredApp) => void
  onRequestStopApp: (app: RegisteredApp, mode: 'graceful' | 'force') => void
  onRequestRegistrationEdit: (app: RegisteredApp) => void
  onRefreshPlugin: (plugin: Plugin) => void
  onRequestPluginUninstall: (plugin: Plugin) => void
}): ContextMenuAction[] {
  const { plugin, app } = params
  if (!plugin) return []
  const selection = parseRegisteredAppListItemId(plugin.id)
  const detailAction: ContextMenuAction = app
    ? { id: 'detail', label: '详情', onSelect: () => params.onOpenAppDetail(app.id) }
    : { id: 'detail', label: '详情', onSelect: () => params.onOpenPluginDetail(plugin) }
  const selectedShortcut = app && selection.type === 'appShortcut'
    ? app.commands.find(shortcut => shortcut.id === selection.shortcutId)
    : null
  const iconAction = buildIconContextMenuAction({
    chooseImage: params.onChooseIcon,
    pasteImage: params.onPasteIcon,
    resetDefault: params.onResetIcon,
    resetDefaultLabel: selectedShortcut ? '恢复为跟随 App 图标' : undefined,
    resetDefaultDisabled: selectedShortcut ? !selectedShortcut.icon : undefined,
  })
  const commonActions: ContextMenuAction[] = [detailAction, iconAction]

  if (app) {
    const entryActions: ContextMenuAction[] = selection.type === 'appShortcut'
      ? [{
          id: 'remove-app-shortcut-entry',
          label: '从主页移除此快捷入口',
          color: 'error',
          onSelect: () => params.onRemoveAppShortcut(app, selection.shortcutId),
        }]
      : []
    return [
      { id: 'restart-app', label: '重启', onSelect: () => params.onRestartApp(app) },
      { id: 'open-app-folder', label: '打开 App 文件夹', onSelect: () => params.onOpenAppFolder(app) },
      { id: 'stop-app', label: appStopMenuLabel('graceful'), color: 'error', onSelect: () => params.onRequestStopApp(app, 'graceful') },
      { id: 'force-stop-app', label: appStopMenuLabel('force'), color: 'error', onSelect: () => params.onRequestStopApp(app, 'force') },
      { id: 'registration-edit', label: '注册编辑', onSelect: () => params.onRequestRegistrationEdit(app) },
      ...entryActions,
      ...commonActions,
    ]
  }

  return [
    {
      id: 'refresh-plugin',
      label: '刷新',
      disabled: params.loading || params.refreshingId === plugin.id,
      onSelect: () => params.onRefreshPlugin(plugin),
    },
    {
      id: 'uninstall-plugin',
      label: '卸载',
      color: 'error',
      disabled: params.loading || params.uninstallingPluginId === plugin.id,
      onSelect: () => params.onRequestPluginUninstall(plugin),
    },
    ...commonActions,
  ]
}

export function reorderEnabledPlugins(
  allPlugins: Plugin[],
  draggingId: string,
  targetId: string,
  dragOverAfter: boolean,
): Plugin[] | null {
  const enabled = allPlugins.filter(p => !p.disabled)
  const nextEnabled = movePluginById(enabled, draggingId, targetId, dragOverAfter)
  if (nextEnabled === enabled) return null
  const nextAll: Plugin[] = []
  let enabledIndex = 0
  for (const p of allPlugins) {
    if (p.disabled) {
      nextAll.push(p)
    } else {
      const hit = nextEnabled[enabledIndex]
      enabledIndex += 1
      nextAll.push(hit || p)
    }
  }
  return nextAll.length === allPlugins.length ? nextAll : null
}

export function AppWallpaperLayer(props: {
  wallpaperUrl: string | null
  wallpaper: WallpaperSettings | null
  wallpaperView: WallpaperView
}) {
  const { wallpaperUrl, wallpaper, wallpaperView } = props
  if (!wallpaperUrl) return null
  return (
    <Box
      aria-hidden
      sx={{
        position: 'absolute', inset: 0, zIndex: 0, pointerEvents: 'none',
        opacity: Math.max(0, Math.min(1, wallpaper?.opacity ?? 0.65)),
      }}
    >
      <Box
        component="img" alt="" draggable={false} src={wallpaperUrl}
        sx={{
          position: 'absolute', inset: 0, width: '100%', height: '100%',
          objectFit: 'cover',
          objectPosition: `${wallpaperView.x}% ${wallpaperView.y}%`,
          transform: `scale(${wallpaperView.scale * 1.05})`,
          transformOrigin: `${wallpaperView.x}% ${wallpaperView.y}%`,
          filter: `blur(${Math.max(0, Math.min(40, wallpaper?.blur ?? 0))}px)`,
          userSelect: 'none',
        }}
      />
    </Box>
  )
}

export function AppHomeEmptyState(props: {
  pluginsDir: string
  reorderMode: boolean
  loading: boolean
  pluginRejected: PluginLoadRejection[]
  onOpenPluginsDir: () => void
  onOpenStore: () => void
  onReloadPlugins: () => void
}) {
  const {
    pluginsDir,
    reorderMode,
    loading,
    pluginRejected,
    onOpenPluginsDir,
    onOpenStore,
    onReloadPlugins,
  } = props
  return (
    <Box sx={{ py: 4, textAlign: 'center' }}>
      <Typography variant="body2" color="text.secondary">没有找到应用或插件</Typography>
      {pluginsDir ? (
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 1, px: 2, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          插件目录：{pluginsDir}
        </Typography>
      ) : null}
      <Box sx={{ mt: 1, display: 'flex', justifyContent: 'center', gap: 1, flexWrap: 'wrap' }}>
        <Button size="small" variant="text" sx={hostButtonSx} onClick={onOpenPluginsDir}>
          打开插件目录
        </Button>
        <Button size="small" variant="contained" onClick={onOpenStore} disabled={reorderMode} startIcon={<StorefrontRoundedIcon fontSize="small" />} sx={hostButtonSx}>
          去插件商店
        </Button>
        <Button size="small" variant="text" sx={hostButtonSx} onClick={onReloadPlugins} disabled={loading}>
          重新扫描
        </Button>
      </Box>
      {pluginRejected.length ? (
        <Box sx={{ mt: 2, mx: 'auto', maxWidth: 720, textAlign: 'left', px: 2 }}>
          <Alert severity="warning" sx={{ border: 0, borderRadius: 2.5 }}>
            <Typography variant="body2" sx={{ fontWeight: 700 }}>
              发现 {pluginRejected.length} 个插件目录，但加载被拒绝
            </Typography>
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.5 }}>
              常见原因：apiVersion 不匹配、ui.type 不是 iframe、requires 缺失/含未知能力、manifest.id 与目录名不一致。
            </Typography>
            <Box component="ul" sx={{ mt: 1, mb: 0, pl: 2 }}>
              {pluginRejected.slice(0, 6).map(r => (
                <li key={`${r.pluginId}:${r.reason}`}>
                  <Typography variant="caption">{r.pluginId}：{r.reason}</Typography>
                </li>
              ))}
              {pluginRejected.length > 6 ? (
                <li><Typography variant="caption" color="text.secondary">…还有 {pluginRejected.length - 6} 个（详情见控制台日志）</Typography></li>
              ) : null}
            </Box>
          </Alert>
        </Box>
      ) : null}
    </Box>
  )
}

export function AppStopConfirmDialog(props: {
  state: AppStopConfirmState
  stoppingAppId: string | null
  onClose: () => void
  onConfirm: () => void
}) {
  const { state, stoppingAppId, onClose, onConfirm } = props
  return (
    <Dialog open={!!state} onClose={onClose} fullWidth maxWidth="xs">
      <DialogTitle>{state ? appStopDialogTitle(state.mode) : '停止 v5 应用'}</DialogTitle>
      <DialogContent sx={{ pt: '8px !important' }}>
        <Typography variant="body2">
          {state ? appStopDialogDescription(state.mode, state.app.name) : ''}
        </Typography>
      </DialogContent>
      <DialogActions>
        <Button disabled={!!stoppingAppId} onClick={onClose}>取消</Button>
        <Button
          color="error"
          variant="contained"
          disabled={!!stoppingAppId}
          onClick={onConfirm}
          sx={{ boxShadow: 'none' }}
        >
          {state ? appStopConfirmLabel(state.mode) : '停止'}
        </Button>
      </DialogActions>
    </Dialog>
  )
}

export function ToastBar(props: {
  toast: { open: boolean; message: string; key: number }
  onClose: () => void
}) {
  const { toast, onClose } = props
  return (
    <Snackbar
      key={toast.key}
      open={toast.open}
      autoHideDuration={900}
      onClose={onClose}
      anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      sx={{ mb: 4 }}
    >
      <Alert variant="filled" severity="success" onClose={onClose} sx={{ borderRadius: 999, py: 0.25, alignItems: 'center' }}>
        {toast.message}
      </Alert>
    </Snackbar>
  )
}

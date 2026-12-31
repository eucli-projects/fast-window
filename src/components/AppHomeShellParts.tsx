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
import type { ContextMenuAction } from './home/HomeContextMenu'
import type { HomeListItem } from '../constants'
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

export function buildAppContextMenuActions(params: {
  item: HomeListItem | null
  app: RegisteredApp | null
  onOpenAppDetail: (appId: string) => void
  onChooseIcon: () => void
  onPasteIcon: () => void
  onResetIcon: () => void
  onRemoveAppShortcut: (app: RegisteredApp, shortcutId: string) => void
  onRestartApp: (app: RegisteredApp) => void
  onOpenAppFolder: (app: RegisteredApp) => void
  onRequestStopApp: (app: RegisteredApp, mode: 'graceful' | 'force') => void
  onRequestRegistrationEdit: (app: RegisteredApp) => void
}): ContextMenuAction[] {
  const { item, app } = params
  if (!item || !app) return []

  const selection = parseRegisteredAppListItemId(item.id)
  const selectedShortcut = selection.type === 'appShortcut'
    ? app.commands.find(shortcut => shortcut.id === selection.shortcutId)
    : null
  const iconAction = buildIconContextMenuAction({
    chooseImage: params.onChooseIcon,
    pasteImage: params.onPasteIcon,
    resetDefault: params.onResetIcon,
    resetDefaultLabel: selectedShortcut ? '恢复为跟随应用图标' : undefined,
    resetDefaultDisabled: selectedShortcut ? !selectedShortcut.icon : undefined,
  })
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
    { id: 'open-app-folder', label: '打开应用文件夹', onSelect: () => params.onOpenAppFolder(app) },
    { id: 'stop-app', label: appStopMenuLabel('graceful'), color: 'error', onSelect: () => params.onRequestStopApp(app, 'graceful') },
    { id: 'force-stop-app', label: appStopMenuLabel('force'), color: 'error', onSelect: () => params.onRequestStopApp(app, 'force') },
    { id: 'registration-edit', label: '注册编辑', onSelect: () => params.onRequestRegistrationEdit(app) },
    ...entryActions,
    { id: 'detail', label: '详情', onSelect: () => params.onOpenAppDetail(app.id) },
    iconAction,
  ]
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
  reorderMode: boolean
  loading: boolean
  onOpenStore: () => void
  onRefresh: () => void
}) {
  const { reorderMode, loading, onOpenStore, onRefresh } = props
  return (
    <Box sx={{ py: 4, textAlign: 'center' }}>
      <Typography variant="body2" color="text.secondary">没有找到应用</Typography>
      <Box sx={{ mt: 1.5, display: 'flex', justifyContent: 'center', gap: 1, flexWrap: 'wrap' }}>
        <Button
          size="small"
          variant="contained"
          onClick={onOpenStore}
          disabled={reorderMode}
          startIcon={<StorefrontRoundedIcon fontSize="small" />}
          sx={hostButtonSx}
        >
          去应用商店
        </Button>
        <Button size="small" variant="text" sx={hostButtonSx} onClick={onRefresh} disabled={loading}>
          重新扫描
        </Button>
      </Box>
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
      <DialogTitle>{state ? appStopDialogTitle(state.mode) : '停止应用'}</DialogTitle>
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

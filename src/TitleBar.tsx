import { Box, IconButton, Typography } from '@mui/material'
import { alpha } from '@mui/material/styles'
import ArrowBackRoundedIcon from '@mui/icons-material/ArrowBackRounded'
import RefreshRoundedIcon from '@mui/icons-material/RefreshRounded'
import SettingsRoundedIcon from '@mui/icons-material/SettingsRounded'
import StorageRoundedIcon from '@mui/icons-material/StorageRounded'
import StorefrontRoundedIcon from '@mui/icons-material/StorefrontRounded'
import NavigateBeforeRoundedIcon from '@mui/icons-material/NavigateBeforeRounded'
import NavigateNextRoundedIcon from '@mui/icons-material/NavigateNextRounded'
import HostUpdateTitleBadge from './components/HostUpdateTitleBadge'

export interface TitleBarProps {
  title: string
  translucent?: boolean
  translucentOpacity?: number
  translucentBlur?: number
  onBack?: () => void
  onPrevWallpaper?: () => void
  onNextWallpaper?: () => void
  wallpaperSwitchDisabled?: boolean
  onStore?: () => void
  onAppBackground?: () => void
  onSettings?: () => void
  onRefresh?: () => void
  refreshDisabled?: boolean
  hostUpdateVersion?: string
  onOpenHostUpdate?: () => void
  onDismissHostUpdate?: () => void
}

export default function TitleBar(props: TitleBarProps) {
  const {
    title,
    translucent,
    translucentOpacity,
    translucentBlur,
    onBack,
    onPrevWallpaper,
    onNextWallpaper,
    wallpaperSwitchDisabled,
    onStore,
    onAppBackground,
    onSettings,
    onRefresh,
    refreshDisabled,
    hostUpdateVersion,
    onOpenHostUpdate,
    onDismissHostUpdate,
  } = props
  return (
    <Box
      data-tauri-drag-region="true"
      sx={{
        height: 40,
        display: 'flex',
        alignItems: 'center',
        position: 'relative',
        px: 0.5,
        bgcolor: translucent
          ? (theme: any) =>
              alpha(theme.palette.background.paper, Math.max(0, Math.min(1, typeof translucentOpacity === 'number' ? translucentOpacity : 0.62)))
          : 'background.paper',
        backdropFilter: translucent
          ? `blur(${Math.max(0, Math.min(40, typeof translucentBlur === 'number' ? translucentBlur : 12))}px)`
          : undefined,
        boxShadow: translucent ? (theme: any) => `0 10px 28px ${alpha(theme.palette.common.black, 0.06)}` : 'none',
        WebkitAppRegion: 'drag',
      }}
    >
      {onBack ? (
        <Box
          data-tauri-drag-region="false"
          sx={{ position: 'absolute', left: 6, display: 'flex', alignItems: 'center', gap: 0.5, WebkitAppRegion: 'no-drag' }}
        >
          <IconButton aria-label="返回" size="small" onClick={onBack}>
            <ArrowBackRoundedIcon fontSize="small" />
          </IconButton>
        </Box>
      ) : null}

      {!onBack ? (
        <Box
          data-tauri-drag-region="false"
          sx={{ position: 'absolute', right: 6, display: 'flex', alignItems: 'center', gap: 0.5, WebkitAppRegion: 'no-drag' }}
        >
          {onPrevWallpaper && onNextWallpaper ? (
            <>
              <IconButton aria-label="上一张壁纸" size="small" onClick={onPrevWallpaper} disabled={wallpaperSwitchDisabled}>
                <NavigateBeforeRoundedIcon fontSize="small" />
              </IconButton>
              <IconButton aria-label="下一张壁纸" size="small" onClick={onNextWallpaper} disabled={wallpaperSwitchDisabled}>
                <NavigateNextRoundedIcon fontSize="small" />
              </IconButton>
            </>
          ) : null}
          {onRefresh ? (
            <IconButton aria-label="刷新" size="small" onClick={onRefresh} disabled={refreshDisabled}>
              <RefreshRoundedIcon fontSize="small" />
            </IconButton>
          ) : null}
          {onStore ? (
            <IconButton aria-label="应用商店" size="small" onClick={onStore}>
              <StorefrontRoundedIcon fontSize="small" />
            </IconButton>
          ) : null}
          {onAppBackground ? (
            <IconButton aria-label="后台管理" size="small" onClick={onAppBackground}>
              <StorageRoundedIcon fontSize="small" />
            </IconButton>
          ) : null}
          {onSettings ? (
            <IconButton aria-label="设置" size="small" onClick={onSettings}>
              <SettingsRoundedIcon fontSize="small" />
            </IconButton>
          ) : null}
        </Box>
      ) : null}

      {!onBack && hostUpdateVersion && onOpenHostUpdate && onDismissHostUpdate ? (
        <HostUpdateTitleBadge
          version={hostUpdateVersion}
          onOpen={onOpenHostUpdate}
          onDismiss={onDismissHostUpdate}
        />
      ) : null}

      <Typography
        variant="body2"
        color="text.secondary"
        sx={{
          width: '100%',
          textAlign: 'center',
          fontWeight: 600,
          letterSpacing: 0.2,
          px: 4,
          userSelect: 'none',
          pointerEvents: 'none',
        }}
      >
        {title}
      </Typography>
    </Box>
  )
}

import { Box, ButtonBase, IconButton, Typography } from '@mui/material'
import { alpha } from '@mui/material/styles'
import ArrowBackRoundedIcon from '@mui/icons-material/ArrowBackRounded'
import RefreshRoundedIcon from '@mui/icons-material/RefreshRounded'
import SettingsRoundedIcon from '@mui/icons-material/SettingsRounded'
import StorageRoundedIcon from '@mui/icons-material/StorageRounded'
import StorefrontRoundedIcon from '@mui/icons-material/StorefrontRounded'
import NavigateBeforeRoundedIcon from '@mui/icons-material/NavigateBeforeRounded'
import NavigateNextRoundedIcon from '@mui/icons-material/NavigateNextRounded'
import HostUpdateTitleBadge from './components/HostUpdateTitleBadge'
import {
  handleTitlebarMouseDown,
  TITLEBAR_DRAG_SURFACE_ATTR,
  TITLEBAR_NO_DRAG_ATTR,
} from './host/titlebarWindowGesture'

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
      {...{ [TITLEBAR_DRAG_SURFACE_ATTR]: 'true' }}
      onMouseDown={handleTitlebarMouseDown}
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
        userSelect: 'none',
      }}
    >
      {onBack ? (
        <Box
          {...{ [TITLEBAR_NO_DRAG_ATTR]: 'true' }}
          sx={{
            position: 'absolute',
            left: 0,
            top: 0,
            bottom: 0,
            pl: 0.75,
            pr: 0.5,
            display: 'flex',
            alignItems: 'center',
            gap: 0.5,
          }}
        >
          <IconButton aria-label="返回" size="small" onClick={onBack}>
            <ArrowBackRoundedIcon fontSize="small" />
          </IconButton>
        </Box>
      ) : null}

      {!onBack ? (
        <Box
          {...{ [TITLEBAR_NO_DRAG_ATTR]: 'true' }}
          sx={{
            position: 'absolute',
            right: 0,
            top: 0,
            bottom: 0,
            pl: 0.5,
            pr: 0.75,
            display: 'flex',
            alignItems: 'center',
            gap: 0.5,
          }}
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
          {onStore ? (
            <ButtonBase
              type="button"
              aria-label="应用商店"
              data-testid="titlebar-store-btn"
              onClick={onStore}
              sx={theme => ({
                height: 28,
                px: 1.125,
                mx: 0.25,
                borderRadius: '8px',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 0.625,
                color: theme.palette.primary.main,
                bgcolor: translucent
                  ? alpha(theme.palette.background.paper, 0.78)
                  : alpha(theme.palette.primary.main, 0.1),
                transition:
                  'background-color 150ms cubic-bezier(0.22, 1, 0.36, 1), transform 120ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 150ms ease',
                '&:hover': {
                  bgcolor: translucent
                    ? alpha(theme.palette.background.paper, 0.94)
                    : alpha(theme.palette.primary.main, 0.17),
                },
                '&:active': {
                  transform: 'scale(0.97)',
                },
                '&:focus-visible': {
                  boxShadow: `0 0 0 2px ${alpha(theme.palette.primary.main, 0.38)}`,
                },
              })}
            >
              <StorefrontRoundedIcon sx={{ fontSize: 15, flexShrink: 0 }} />
              <Typography
                component="span"
                sx={{
                  fontSize: '0.76rem',
                  fontWeight: 650,
                  lineHeight: 1,
                  letterSpacing: '0.01em',
                  whiteSpace: 'nowrap',
                  color: 'inherit',
                }}
              >
                应用商店
              </Typography>
            </ButtonBase>
          ) : null}
          {onRefresh ? (
            <IconButton aria-label="刷新" size="small" onClick={onRefresh} disabled={refreshDisabled}>
              <RefreshRoundedIcon fontSize="small" />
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

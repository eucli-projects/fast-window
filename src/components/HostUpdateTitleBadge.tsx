import { Box, ButtonBase, IconButton, Typography } from '@mui/material'
import { alpha, keyframes, type Theme } from '@mui/material/styles'
import CloseRoundedIcon from '@mui/icons-material/CloseRounded'
import { TITLEBAR_NO_DRAG_ATTR } from '../host/titlebarWindowGesture'

const pulseGlow = keyframes`
  0%, 100% {
    box-shadow: 0 0 0 0 rgba(252, 211, 77, 0.55);
    opacity: 1;
  }
  50% {
    box-shadow: 0 0 0 5px rgba(252, 211, 77, 0);
    opacity: 0.88;
  }
`

export interface HostUpdateTitleBadgeProps {
  version: string
  onOpen: () => void
  onDismiss: () => void
}

function capsuleContainerSx(theme: Theme) {
  return {
    position: 'absolute',
    left: 8,
    top: '50%',
    transform: 'translateY(-50%)',
    height: 28,
    maxWidth: 'calc(50% - 64px)',
    display: 'inline-flex',
    alignItems: 'center',
    borderRadius: 999,
    border: 0,
    backgroundColor: theme.palette.primary.main,
    color: theme.palette.primary.contrastText,
    boxShadow: `0 4px 14px ${alpha(theme.palette.primary.main, 0.3)}, 0 1px 3px ${alpha(theme.palette.common.black, 0.14)}`,
    overflow: 'hidden',
    transition: 'transform 160ms ease, background-color 160ms ease, box-shadow 160ms ease',
    '&:hover': {
      transform: 'translateY(calc(-50% - 0.5px))',
      backgroundColor: theme.palette.primary.dark,
      boxShadow: `0 6px 18px ${alpha(theme.palette.primary.main, 0.38)}, 0 2px 4px ${alpha(theme.palette.common.black, 0.18)}`,
    },
  }
}

export default function HostUpdateTitleBadge({ version, onOpen, onDismiss }: HostUpdateTitleBadgeProps) {
  return (
    <Box
      role="group"
      aria-label={`发现新版本 v${version}`}
      data-testid="host-update-badge"
      {...{ [TITLEBAR_NO_DRAG_ATTR]: 'true' }}
      sx={capsuleContainerSx}
    >
      <ButtonBase
        type="button"
        data-testid="host-update-badge-open"
        aria-label={`发现新版本 v${version}，点击前往宿主更新`}
        onClick={onOpen}
        sx={theme => ({
          height: '100%',
          minWidth: 0,
          display: 'inline-flex',
          alignItems: 'center',
          gap: 0.75,
          pl: 1.25,
          pr: 0.75,
          color: 'inherit',
          borderRadius: '999px 0 0 999px',
          '&:focus-visible': {
            boxShadow: `inset 0 0 0 2px ${alpha(theme.palette.common.white, 0.75)}`,
          },
        })}
      >
        <Box
          component="span"
          aria-hidden="true"
          sx={{
            width: 7,
            height: 7,
            flexShrink: 0,
            borderRadius: '50%',
            bgcolor: '#FCD34D',
            animation: `${pulseGlow} 2.2s ease-in-out infinite`,
            '@media (prefers-reduced-motion: reduce)': {
              animation: 'none',
            },
          }}
        />
        <Typography
          component="span"
          variant="caption"
          sx={{
            fontSize: 12,
            fontWeight: 700,
            lineHeight: 1,
            letterSpacing: 0.15,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            color: 'inherit',
          }}
        >
          发现新版本 v{version}
        </Typography>
      </ButtonBase>

      <IconButton
        type="button"
        size="small"
        data-testid="host-update-badge-dismiss"
        aria-label={`忽略版本 v${version}`}
        title={`忽略 v${version}`}
        onClick={event => {
          event.stopPropagation()
          onDismiss()
        }}
        sx={theme => ({
          width: 20,
          height: 20,
          mr: 0.5,
          p: 0,
          flexShrink: 0,
          color: alpha(theme.palette.common.white, 0.86),
          borderRadius: '50%',
          transition: 'background-color 140ms ease, color 140ms ease',
          '&:hover': {
            bgcolor: alpha(theme.palette.common.white, 0.2),
            color: theme.palette.common.white,
          },
          '&:focus-visible': {
            boxShadow: `0 0 0 2px ${alpha(theme.palette.common.white, 0.8)}`,
          },
        })}
      >
        <CloseRoundedIcon sx={{ fontSize: 13 }} />
      </IconButton>
    </Box>
  )
}

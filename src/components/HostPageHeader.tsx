import type { ReactNode } from 'react'
import { Box, IconButton, Typography } from '@mui/material'
import { alpha } from '@mui/material/styles'
import ArrowBackRoundedIcon from '@mui/icons-material/ArrowBackRounded'
import { hostButtonSx } from './hostUiStyles'
import {
  handleTitlebarMouseDown,
  TITLEBAR_DRAG_SURFACE_ATTR,
  TITLEBAR_NO_DRAG_ATTR,
} from '../host/titlebarWindowGesture'

type HostPageHeaderProps = {
  title: string
  onBack: () => void
  translucent?: boolean
  leftSlot?: ReactNode
  action?: ReactNode
}

export default function HostPageHeader({ title, onBack, translucent, leftSlot, action }: HostPageHeaderProps) {
  return (
    <Box
      {...{ [TITLEBAR_DRAG_SURFACE_ATTR]: 'true' }}
      onMouseDown={handleTitlebarMouseDown}
      sx={theme => ({
        height: 44,
        flexShrink: 0,
        display: 'grid',
        gridTemplateColumns: 'minmax(0, 1fr) auto minmax(0, 1fr)',
        alignItems: 'center',
        gap: 1,
        px: 0,
        bgcolor: translucent ? alpha(theme.palette.background.paper, 0.62) : theme.palette.background.paper,
        backdropFilter: translucent ? 'blur(12px)' : undefined,
        boxShadow: translucent ? `0 10px 28px ${alpha(theme.palette.common.black, 0.06)}` : 'none',
        userSelect: 'none',
      })}
    >
      <Box
        {...{ [TITLEBAR_NO_DRAG_ATTR]: 'true' }}
        sx={{
          justifySelf: 'start',
          height: '100%',
          pl: 0.75,
          pr: 0.5,
          display: 'flex',
          alignItems: 'center',
          gap: 0.75,
          minWidth: 0,
        }}
      >
        <IconButton
          aria-label="返回"
          size="small"
          onClick={onBack}
          sx={{ ...hostButtonSx, flexShrink: 0 }}
        >
          <ArrowBackRoundedIcon fontSize="small" />
        </IconButton>
        {leftSlot}
      </Box>

      <Typography
        variant="body2"
        color="text.secondary"
        sx={{ justifySelf: 'center', textAlign: 'center', fontWeight: 700, userSelect: 'none', pointerEvents: 'none' }}
      >
        {title}
      </Typography>

      <Box
        {...{ [TITLEBAR_NO_DRAG_ATTR]: 'true' }}
        sx={{
          justifySelf: 'end',
          height: '100%',
          pl: 0.5,
          pr: 0.75,
          minWidth: 44,
          display: 'grid',
          placeItems: 'center',
        }}
      >
        {action}
      </Box>
    </Box>
  )
}

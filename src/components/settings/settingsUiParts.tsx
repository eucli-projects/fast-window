import type { ReactNode } from 'react'
import { Box, Typography } from '@mui/material'
import { alpha, type Theme } from '@mui/material/styles'

export type StatusTone = 'success' | 'warning' | 'error' | 'default' | 'primary'

export const SETTINGS_CONTENT_MAX_WIDTH = 740
export const SETTINGS_WIDE_CONTENT_MAX_WIDTH = 1080

export const settingCardTitleSx = {
  fontSize: '0.92rem',
  fontWeight: 650,
  letterSpacing: '-0.01em',
  color: 'text.primary',
  lineHeight: 1.35,
} as const

export const settingCardDescSx = {
  display: 'block',
  mt: 0.4,
  fontSize: '0.78rem',
  lineHeight: 1.55,
  color: 'text.secondary',
} as const

export const settingInsetTraySx = (theme: Theme) => ({
  borderRadius: '10px',
  px: 1.5,
  py: 1.25,
  bgcolor: alpha(theme.palette.text.primary, 0.036),
})

export const settingMonoSx = {
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
  fontVariantNumeric: 'tabular-nums',
} as const

function statusColors(theme: Theme, tone: StatusTone): { bg: string; fg: string; dot: string } {
  if (tone === 'success') {
    return {
      bg: alpha(theme.palette.success.main, 0.11),
      fg: theme.palette.success.dark,
      dot: theme.palette.success.main,
    }
  }
  if (tone === 'warning') {
    return {
      bg: alpha(theme.palette.warning.main, 0.13),
      fg: theme.palette.warning.dark,
      dot: theme.palette.warning.main,
    }
  }
  if (tone === 'error') {
    return {
      bg: alpha(theme.palette.error.main, 0.11),
      fg: theme.palette.error.main,
      dot: theme.palette.error.main,
    }
  }
  if (tone === 'primary') {
    return {
      bg: alpha(theme.palette.primary.main, 0.11),
      fg: theme.palette.primary.main,
      dot: theme.palette.primary.main,
    }
  }
  return {
    bg: alpha(theme.palette.text.primary, 0.06),
    fg: theme.palette.text.secondary,
    dot: alpha(theme.palette.text.secondary, 0.55),
  }
}

export function SettingStatusBadge({
  tone = 'default',
  label,
  title,
  showDot = false,
  mono = false,
}: {
  tone?: StatusTone
  label: string
  title?: string
  showDot?: boolean
  mono?: boolean
}) {
  return (
    <Box
      component="span"
      title={title}
      sx={theme => {
        const colors = statusColors(theme, tone)
        return {
          display: 'inline-flex',
          alignItems: 'center',
          gap: 0.75,
          px: 1.125,
          py: 0.375,
          borderRadius: '8px',
          bgcolor: colors.bg,
          color: colors.fg,
          fontSize: '0.75rem',
          fontWeight: 550,
          lineHeight: 1.35,
          whiteSpace: 'nowrap',
          ...(mono ? settingMonoSx : { fontVariantNumeric: 'tabular-nums' }),
        }
      }}
    >
      {showDot ? (
        <Box
          component="span"
          aria-hidden
          sx={theme => ({
            width: 6,
            height: 6,
            borderRadius: '50%',
            bgcolor: statusColors(theme, tone).dot,
            flexShrink: 0,
          })}
        />
      ) : null}
      {label}
    </Box>
  )
}

export function SettingCardHeader({
  title,
  description,
  children,
}: {
  title: string
  description?: ReactNode
  children?: ReactNode
}) {
  return (
    <Box
      sx={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'flex-start',
        gap: 2,
        flexWrap: 'wrap',
      }}
    >
      <Box sx={{ flex: '1 1 280px', minWidth: 0 }}>
        <Typography sx={settingCardTitleSx}>{title}</Typography>
        {description ? (
          <Typography component="div" sx={settingCardDescSx}>
            {description}
          </Typography>
        ) : null}
      </Box>
      {children ? (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexShrink: 0 }}>
          {children}
        </Box>
      ) : null}
    </Box>
  )
}

import { alpha, type Theme } from '@mui/material/styles'
import type { HostSurfaceMode } from './hostAppearance'

export type HostSurfaceSx = (theme: Theme) => object

type HostSurfaceTone = 'panel' | 'toolbar' | 'item' | 'field' | 'notice'

type HostSurfaceOptions = {
  tone?: HostSurfaceTone
  dense?: boolean
}

// 显式像素圆角阶梯（避免乘以 theme.shape.borderRadius=16 膨胀成 48px 气泡）：
// 外层卡片 14px，内嵌托盘/条目/输入框 10px，工具栏胶囊 12px，按钮与徽章 8-9px，保持同心弧度且不生硬。
const SURFACE_RADIUS = {
  panel: '14px',
  toolbar: '12px',
  item: '10px',
  field: '10px',
  notice: '10px',
} as const satisfies Record<HostSurfaceTone, string>

const SURFACE_PADDING = {
  panel: { px: 2.25, py: 2 },
  toolbar: { px: 0.75, py: 0.5 },
  item: { px: 1.5, py: 1.25 },
  field: { px: 1.25, py: 0.875 },
  notice: { px: 1.5, py: 1.125 },
} as const satisfies Record<HostSurfaceTone, { px: number; py: number }>

const GLASS_SURFACE_OPACITY = {
  panel: 0.74,
  toolbar: 0.66,
  item: 0.56,
  field: 0.58,
  notice: 0.52,
} as const satisfies Record<HostSurfaceTone, number>

const SOLID_NEUTRAL_OPACITY = {
  toolbar: 0.045,
  item: 0.036,
  field: 0.048,
  notice: 0.038,
} as const

const UI_TRANSITION = 'background-color 160ms cubic-bezier(0.22, 1, 0.36, 1), color 160ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 180ms cubic-bezier(0.22, 1, 0.36, 1), transform 140ms cubic-bezier(0.22, 1, 0.36, 1)'

function hostNeutralTint(theme: Theme, opacity: number) {
  return alpha(theme.palette.text.primary, opacity)
}

function surfaceBackground(theme: Theme, surfaceMode: HostSurfaceMode, tone: HostSurfaceTone) {
  if (surfaceMode === 'glass') return alpha(theme.palette.background.paper, GLASS_SURFACE_OPACITY[tone])
  if (tone === 'panel') return '#FFFFFF'
  return hostNeutralTint(theme, SOLID_NEUTRAL_OPACITY[tone])
}

function surfaceShadow(surfaceMode: HostSurfaceMode, tone: HostSurfaceTone): string {
  if (surfaceMode === 'glass') {
    if (tone === 'panel') return `0 8px 24px -10px ${alpha('#1B162E', 0.12)}, 0 1px 2px ${alpha('#1B162E', 0.05)}`
    return 'none'
  }
  if (tone === 'panel') {
    return `0 1px 2px ${alpha('#1B162E', 0.045)}, 0 8px 22px -12px ${alpha('#1B162E', 0.09)}`
  }
  return 'none'
}

export function hostSurfaceSx(surfaceMode: HostSurfaceMode, options: HostSurfaceOptions = {}): HostSurfaceSx {
  const tone = options.tone ?? 'panel'
  const padding = SURFACE_PADDING[tone]

  return theme => ({
    borderRadius: SURFACE_RADIUS[tone],
    px: options.dense ? Math.max(0.75, padding.px - 0.5) : padding.px,
    py: options.dense ? Math.max(0.5, padding.py - 0.375) : padding.py,
    bgcolor: surfaceBackground(theme, surfaceMode, tone),
    backdropFilter: surfaceMode === 'glass' && (tone === 'panel' || tone === 'toolbar') ? 'blur(14px)' : undefined,
    boxShadow: surfaceShadow(surfaceMode, tone),
  })
}

export function hostCanvasSx(surfaceMode: HostSurfaceMode): HostSurfaceSx {
  return theme => ({
    bgcolor: surfaceMode === 'glass' ? 'transparent' : alpha(theme.palette.primary.main, 0.032),
  })
}

export const hostPageRootSx = {
  height: '100%',
  display: 'flex',
  flexDirection: 'column',
  minHeight: 0,
} as const

export const hostPageScrollSx = {
  px: 2.5,
  pt: 1.75,
  pb: 3,
  flex: 1,
  minHeight: 0,
  overflowY: 'auto',
  overflowX: 'hidden',
  boxSizing: 'border-box',
} as const

export const hostButtonSx = {
  borderRadius: '9px',
  boxShadow: 'none',
  textTransform: 'none',
  fontWeight: 500,
  px: 1.5,
  transition: UI_TRANSITION,
  '&:active': { transform: 'scale(0.98)' },
  '&.MuiButton-text': {
    bgcolor: (theme: Theme) => hostNeutralTint(theme, 0.055),
    color: 'text.primary',
    '&:hover': { bgcolor: (theme: Theme) => hostNeutralTint(theme, 0.095) },
  },
  '&.MuiButton-contained': {
    boxShadow: 'none',
    '&:hover': { boxShadow: 'none' },
  },
} as const

export const hostDangerButtonSx = {
  ...hostButtonSx,
  '&.MuiButton-text': {
    bgcolor: (theme: Theme) => alpha(theme.palette.error.main, 0.085),
    color: 'error.main',
    '&:hover': { bgcolor: (theme: Theme) => alpha(theme.palette.error.main, 0.14) },
  },
} as const

export const hostTextFieldSx = {
  '& .MuiOutlinedInput-root': {
    borderRadius: '10px',
    bgcolor: (theme: Theme) => hostNeutralTint(theme, 0.048),
    transition: UI_TRANSITION,
    '& .MuiOutlinedInput-notchedOutline': { border: 0 },
    '&:hover': { bgcolor: (theme: Theme) => hostNeutralTint(theme, 0.072) },
    '&:hover .MuiOutlinedInput-notchedOutline': { border: 0 },
    '&.Mui-focused': {
      bgcolor: (theme: Theme) => alpha(theme.palette.background.paper, 0.96),
      boxShadow: (theme: Theme) => `0 0 0 2.5px ${alpha(theme.palette.primary.main, 0.22)}`,
    },
  },
} as const

export const hostSelectSx = {
  borderRadius: '10px',
  bgcolor: (theme: Theme) => hostNeutralTint(theme, 0.048),
  '& .MuiOutlinedInput-notchedOutline': { border: 0 },
  '&:hover .MuiOutlinedInput-notchedOutline': { border: 0 },
  '&.Mui-focused': {
    boxShadow: (theme: Theme) => `0 0 0 2.5px ${alpha(theme.palette.primary.main, 0.22)}`,
  },
} as const

export const hostToggleGroupSx = {
  display: 'inline-flex',
  gap: 0.5,
  p: 0.5,
  borderRadius: '11px',
  bgcolor: (theme: Theme) => hostNeutralTint(theme, 0.048),
  flexWrap: 'wrap',
  '& .MuiToggleButton-root': {
    border: 0,
    borderRadius: '8px !important',
    px: 1.5,
    py: 0.5,
    fontSize: '0.8125rem',
    fontWeight: 500,
    textTransform: 'none',
    color: 'text.secondary',
    bgcolor: 'transparent',
    transition: UI_TRANSITION,
    '&:hover': {
      bgcolor: (theme: Theme) => hostNeutralTint(theme, 0.06),
      color: 'text.primary',
    },
    '&.Mui-selected': {
      bgcolor: '#FFFFFF',
      color: 'primary.main',
      fontWeight: 600,
      boxShadow: `0 1px 2px ${alpha('#1B162E', 0.08)}, 0 2px 6px -2px ${alpha('#1B162E', 0.08)}`,
      '&:hover': {
        bgcolor: '#FFFFFF',
      },
    },
  },
} as const

export const hostTabsSx = {
  minHeight: 36,
  maxWidth: '100%',
  '& .MuiTabs-indicator': { display: 'none' },
  '& .MuiTabs-flexContainer': { alignItems: 'center', gap: 0.375 },
  '& .MuiTab-root': {
    minHeight: 34,
    minWidth: 'auto',
    px: 2,
    py: 0.625,
    borderRadius: '9px',
    fontSize: '0.84rem',
    fontWeight: 500,
    textTransform: 'none',
    color: 'text.secondary',
    transition: UI_TRANSITION,
    '&:hover': {
      color: 'text.primary',
      bgcolor: (theme: Theme) => hostNeutralTint(theme, 0.045),
    },
    '&.Mui-selected': {
      bgcolor: '#FFFFFF',
      color: 'primary.main',
      fontWeight: 600,
      boxShadow: `0 1px 2px ${alpha('#1B162E', 0.08)}, 0 3px 8px -3px ${alpha('#1B162E', 0.09)}`,
    },
  },
} as const

export const hostSoftChipSx = {
  border: 0,
  borderRadius: '8px',
  bgcolor: (theme: Theme) => hostNeutralTint(theme, 0.065),
  color: 'text.secondary',
  fontWeight: 500,
} as const

export const hostHiddenScrollbarSx = {
  scrollbarWidth: 'none',
  msOverflowStyle: 'none',
  '&::-webkit-scrollbar': { display: 'none', width: 0, height: 0 },
} as const

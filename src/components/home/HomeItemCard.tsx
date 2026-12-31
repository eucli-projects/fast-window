import { Avatar, Box, SvgIcon, Typography } from '@mui/material'
import { alpha, keyframes } from '@mui/material/styles'
import type { HomeListItem } from '../../constants'
import { isDataImageUrl } from '../../utils'

const ICON_SIZE = 56
const RING_OUTSET = 5
const RING_BOX_SIZE = ICON_SIZE + RING_OUTSET * 2

const spinUpdateRing = keyframes`
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
`

const iconTileSx = {
  width: '100%',
  height: '100%',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'flex-start',
  borderRadius: '12px',
  pt: 1.65,
  pb: 1,
  px: 0.75,
  gap: 1.15,
  boxSizing: 'border-box',
  userSelect: 'none',
  transition: 'background-color 140ms ease, transform 140ms ease, box-shadow 160ms ease',
} as const

function ShortcutBadge({ avatarSize }: { avatarSize: number }) {
  const label = '快捷入口'
  const badgeSize = Math.max(14, Math.round(avatarSize * 0.34))
  const iconSize = Math.max(9, Math.round(badgeSize * 0.68))

  return (
    <Box
      title={label}
      aria-label={label}
      role="img"
      sx={theme => ({
        position: 'absolute',
        right: -2,
        bottom: -2,
        zIndex: 2,
        width: badgeSize,
        height: badgeSize,
        borderRadius: '999px',
        display: 'grid',
        placeItems: 'center',
        color: theme.palette.common.white,
        bgcolor: theme.palette.primary.main,
        boxShadow: `0 0 0 2px ${theme.palette.background.paper}`,
      })}
    >
      <SvgIcon viewBox="0 0 24 24" sx={{ fontSize: iconSize }}>
        <path d="M13.2 3 5.5 13.4h5.2L9.8 21l8.7-11.4h-5.3L13.2 3Z" />
      </SvgIcon>
    </Box>
  )
}

function UpdatingRing({ label }: { label: string }) {
  return (
    <Box
      role="status"
      aria-label={label}
      title={label}
      data-testid="home-item-updating-ring"
      sx={{
        position: 'absolute',
        inset: -RING_OUTSET,
        width: RING_BOX_SIZE,
        height: RING_BOX_SIZE,
        pointerEvents: 'none',
        zIndex: 1,
      }}
    >
      <Box
        component="svg"
        viewBox="0 0 66 66"
        sx={{
          width: '100%',
          height: '100%',
          display: 'block',
          animation: `${spinUpdateRing} 1.05s linear infinite`,
        }}
      >
        <Box
          component="circle"
          cx="33"
          cy="33"
          r="30.5"
          fill="none"
          strokeWidth="2.5"
          sx={theme => ({ stroke: alpha(theme.palette.primary.main, 0.16) })}
        />
        <Box
          component="circle"
          cx="33"
          cy="33"
          r="30.5"
          fill="none"
          strokeWidth="2.75"
          strokeLinecap="round"
          strokeDasharray="64 130"
          sx={theme => ({ stroke: theme.palette.primary.main })}
        />
      </Box>
    </Box>
  )
}

function AvatarWithBadges({ item }: { item: HomeListItem }) {
  const hasImage = isDataImageUrl(item.icon)

  return (
    <Box sx={{ position: 'relative', width: ICON_SIZE, height: ICON_SIZE, flexShrink: 0 }}>
      {item.updating ? <UpdatingRing label={item.updatingLabel || '正在更新…'} /> : null}
      <Avatar
        src={hasImage ? item.icon : undefined}
        imgProps={{ alt: item.name, draggable: false }}
        sx={{
          width: ICON_SIZE,
          height: ICON_SIZE,
          fontSize: 26,
          bgcolor: 'action.hover',
          color: 'text.primary',
        }}
      >
        {hasImage ? null : item.icon}
      </Avatar>
      {item.running ? (
        <Box
          title="运行中"
          aria-label="运行中"
          sx={theme => ({
            position: 'absolute',
            right: -1,
            top: -1,
            zIndex: 2,
            width: 12,
            height: 12,
            borderRadius: '999px',
            bgcolor: theme.palette.success.main,
            boxShadow: `0 0 0 2px ${theme.palette.background.paper}`,
          })}
        />
      ) : null}
      {item.iconBadge === 'shortcut-command' ? <ShortcutBadge avatarSize={ICON_SIZE} /> : null}
    </Box>
  )
}

export function HomeItemCardContent({ item }: { item: HomeListItem }) {
  return (
    <>
      <AvatarWithBadges item={item} />
      <Typography
        variant="caption"
        sx={{
          fontWeight: 650,
          lineHeight: 1.25,
          textAlign: 'center',
          maxWidth: '100%',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          display: '-webkit-box',
          WebkitLineClamp: 2,
          WebkitBoxOrient: 'vertical',
          wordBreak: 'break-word',
        }}
      >
        {item.name}
      </Typography>
    </>
  )
}

export function getHomeIconTileSx() {
  return iconTileSx
}

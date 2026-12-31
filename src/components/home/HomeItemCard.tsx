import { Avatar, Box, SvgIcon, Typography } from '@mui/material'
import type { HomeBrowseLayout, HomeListItem } from '../../constants'
import { isDataImageUrl } from '../../utils'

const gridCardSx = {
  display: 'flex',
  borderRadius: 2,
  alignItems: 'stretch',
  flexDirection: 'column',
  gap: 1,
  py: 1.25,
  px: 1.25,
  border: 'none',
} as const

const iconCardSx = {
  display: 'flex',
  borderRadius: 2,
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  py: 1.25,
  px: 1,
  gap: 0.75,
} as const

const listCardSx = {
  display: 'flex',
  alignItems: 'center',
  borderRadius: 2,
  py: 1,
  px: 1.25,
} as const

const cardPointerSurfaceSx = {
  listStyle: 'none',
  cursor: 'pointer',
  userSelect: 'none',
  transition: 'background-color 120ms ease, transform 120ms ease',
  '&:hover': { bgcolor: 'action.hover' },
  '&:active': { transform: 'scale(0.995)' },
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

function AvatarWithBadges(props: { item: HomeListItem; size: number; avatar: React.ReactNode }) {
  const { item, size, avatar } = props
  return (
    <Box sx={{ position: 'relative', width: size, height: size, flexShrink: 0 }}>
      {avatar}
      {item.running ? (
        <Box
          title="运行中"
          aria-label="运行中"
          sx={theme => ({
            position: 'absolute',
            right: -1,
            top: -1,
            width: 12,
            height: 12,
            borderRadius: '999px',
            bgcolor: theme.palette.success.main,
            boxShadow: `0 0 0 2px ${theme.palette.background.paper}`,
          })}
        />
      ) : null}
      {item.iconBadge === 'shortcut-command' ? <ShortcutBadge avatarSize={size} /> : null}
    </Box>
  )
}

export function HomeItemCardContent(props: { item: HomeListItem; layout: HomeBrowseLayout }) {
  const { item, layout } = props
  const hasImage = isDataImageUrl(item.icon)

  if (layout === 'icon') {
    return (
      <>
        <AvatarWithBadges
          item={item}
          size={56}
          avatar={
            <Avatar
              src={hasImage ? item.icon : undefined}
              imgProps={{ alt: item.name, draggable: false }}
              sx={{
                width: 56,
                height: 56,
                fontSize: 26,
                bgcolor: 'action.hover',
                color: 'text.primary',
              }}
            >
              {hasImage ? null : item.icon}
            </Avatar>
          }
        />
        <Typography
          variant="caption"
          sx={{
            fontWeight: 700,
            lineHeight: 1.2,
            textAlign: 'center',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            display: '-webkit-box',
            WebkitLineClamp: 2,
            WebkitBoxOrient: 'vertical',
          }}
        >
          {item.name}
        </Typography>
      </>
    )
  }

  if (layout === 'grid') {
    return (
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
        <AvatarWithBadges
          item={item}
          size={36}
          avatar={
            <Avatar
              variant="rounded"
              src={hasImage ? item.icon : undefined}
              imgProps={{ alt: item.name, draggable: false }}
              sx={theme => ({
                width: 36,
                height: 36,
                fontSize: 18,
                bgcolor: theme.palette.action.hover,
                color: theme.palette.text.primary,
              })}
            >
              {hasImage ? null : item.icon}
            </Avatar>
          }
        />
        <Box sx={{ minWidth: 0, flex: 1, overflow: 'hidden' }}>
          <Typography
            variant="body2"
            sx={{ fontWeight: 700, lineHeight: 1.2, overflow: 'hidden', textOverflow: 'ellipsis' }}
            noWrap
          >
            {item.name}
          </Typography>
          <Typography
            variant="caption"
            color="text.secondary"
            sx={{ overflow: 'hidden', textOverflow: 'ellipsis' }}
            noWrap
          >
            {item.description}
          </Typography>
        </Box>
      </Box>
    )
  }

  return (
    <>
      <Box component="span" sx={{ minWidth: 44, display: 'inline-flex', flexShrink: 0 }}>
        <AvatarWithBadges
          item={item}
          size={32}
          avatar={
            <Avatar
              variant="rounded"
              src={hasImage ? item.icon : undefined}
              imgProps={{ alt: item.name, draggable: false }}
              sx={theme => ({
                width: 32,
                height: 32,
                fontSize: 18,
                bgcolor: theme.palette.action.hover,
                color: theme.palette.text.primary,
              })}
            >
              {hasImage ? null : item.icon}
            </Avatar>
          }
        />
      </Box>
      <Box component="span" sx={{ minWidth: 0, flex: 1, display: 'flex', flexDirection: 'column' }}>
        <Typography variant="body1" fontWeight={600} noWrap>
          {item.name}
        </Typography>
        <Typography variant="body2" color="text.secondary" noWrap>
          {item.description}
        </Typography>
      </Box>
    </>
  )
}

export function getHomeCardSx(layout: HomeBrowseLayout) {
  if (layout === 'grid') return gridCardSx
  if (layout === 'icon') return iconCardSx
  return listCardSx
}

export function getHomeCardPointerSurfaceSx() {
  return cardPointerSurfaceSx
}

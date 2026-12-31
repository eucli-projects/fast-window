import { Avatar, Box, Button, Tooltip, Typography } from '@mui/material'
import { alpha } from '@mui/material/styles'
import CheckRoundedIcon from '@mui/icons-material/CheckRounded'
import HistoryRoundedIcon from '@mui/icons-material/HistoryRounded'
import type { StoreAppEntry, StoreAppVersionEntry } from '../../appStore/catalogTypes'
import type { StoreAppState } from '../../appStore/localApps'
import type { StoreTaskSnapshot } from '../../appStore/storeTasks'
import { formatStoreBytes, resolveCardPrimaryAction } from '../../appStore/storeVersionActions'
import type { HostSurfaceMode } from '../hostAppearance'
import { hostButtonSx, hostDangerButtonSx, hostSurfaceSx } from '../hostUiStyles'
import { SettingStatusBadge, settingMonoSx } from '../settings/settingsUiParts'
import { resolveStoreIconDisplay } from './storeIconDisplay'
import StoreTaskLine from './StoreTaskLine'

export default function StoreAppCard({
  item,
  localState,
  selected,
  task,
  surfaceMode,
  onSelect,
  onSelectVersion,
  onOpenVersionMenu,
  onCancelTask,
  onDismissTask,
}: {
  item: StoreAppEntry
  localState: StoreAppState | undefined
  selected: boolean
  task?: StoreTaskSnapshot
  surfaceMode: HostSurfaceMode
  onSelect: () => void
  onSelectVersion: (version: StoreAppVersionEntry) => void
  onOpenVersionMenu: (anchorEl: HTMLElement) => void
  onCancelTask: () => void
  onDismissTask: () => void
}) {
  const cardAction = resolveCardPrimaryAction(localState, item.version)
  const latestVersionEntry = item.versions.find(v => v.version === item.version) ?? item.versions[0]
  const display = resolveStoreIconDisplay(item)
  const running = task?.status === 'running'
  const cancelBlocked = Boolean(task && (task.cancelRequested || task.phase === 'applying'))
  const sizeText = formatStoreBytes(item.platforms.windows.sizeBytes)
  const versionMeta = [
    `${item.versions.length} 个版本`,
    sizeText,
  ].filter(Boolean).join(' · ')
  const isService = item.type === 'service-app'

  return (
    <Box
      role="button"
      tabIndex={0}
      data-testid={`store-app-card-${item.id}`}
      data-selected={selected ? 'true' : 'false'}
      onClick={onSelect}
      onKeyDown={event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onSelect()
        }
      }}
      sx={theme => {
        const base = hostSurfaceSx(surfaceMode)(theme) as Record<string, unknown>
        return {
          ...base,
          px: 2,
          py: 1.875,
          display: 'flex',
          flexDirection: 'column',
          gap: 1.375,
          height: '100%',
          boxSizing: 'border-box',
          cursor: 'pointer',
          outline: 'none',
          userSelect: 'none',
          transition:
            'transform 180ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 200ms cubic-bezier(0.22, 1, 0.36, 1), background-color 180ms cubic-bezier(0.22, 1, 0.36, 1)',
          ...(selected
            ? {
                bgcolor: surfaceMode === 'glass'
                  ? alpha(theme.palette.background.paper, 0.88)
                  : '#FFFFFF',
                boxShadow: `0 0 0 1.5px ${alpha(theme.palette.primary.main, 0.72)}, 0 12px 26px -12px ${alpha(theme.palette.primary.main, 0.24)}`,
              }
            : {}),
          '&:hover': {
            transform: 'translateY(-1.5px)',
            boxShadow: selected
              ? `0 0 0 1.5px ${alpha(theme.palette.primary.main, 0.82)}, 0 14px 30px -12px ${alpha(theme.palette.primary.main, 0.28)}`
              : `0 2px 6px ${alpha('#1B162E', 0.06)}, 0 14px 28px -14px ${alpha('#1B162E', 0.14)}`,
          },
          '&:focus-visible': {
            boxShadow: `0 0 0 2.5px ${alpha(theme.palette.primary.main, 0.42)}`,
          },
        }
      }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.375, minWidth: 0 }}>
        <Avatar
          variant="rounded"
          src={display.src || undefined}
          imgProps={{ alt: `${item.name} 图标` }}
          sx={theme => ({
            width: 44,
            height: 44,
            borderRadius: '11px',
            fontSize: 18,
            fontWeight: 700,
            flexShrink: 0,
            bgcolor: alpha(theme.palette.text.primary, 0.05),
            color: 'text.primary',
          })}
        >
          {display.src ? null : display.text}
        </Avatar>

        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, minWidth: 0 }}>
            <Typography
              noWrap
              sx={{
                fontSize: '0.95rem',
                fontWeight: 700,
                letterSpacing: '-0.015em',
                color: 'text.primary',
                lineHeight: 1.3,
              }}
            >
              {item.name}
            </Typography>
            <Box
              component="span"
              sx={theme => ({
                display: 'inline-flex',
                alignItems: 'center',
                px: 0.75,
                py: 0.175,
                borderRadius: '7px',
                fontSize: '0.67rem',
                fontWeight: 650,
                lineHeight: 1.3,
                flexShrink: 0,
                bgcolor: isService ? alpha('#2E5EA8', 0.1) : alpha(theme.palette.text.primary, 0.055),
                color: isService ? '#2E5EA8' : theme.palette.text.secondary,
              })}
            >
              {isService ? '服务' : '桌面'}
            </Box>
          </Box>

          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, mt: 0.25, minWidth: 0 }}>
            <Typography
              noWrap
              sx={{
                ...settingMonoSx,
                fontSize: '0.71rem',
                color: 'text.secondary',
                opacity: 0.82,
              }}
            >
              {item.id}
            </Typography>
            {cardAction.broken ? <SettingStatusBadge tone="warning" label="需修复" /> : null}
          </Box>
        </Box>
      </Box>

      <Typography
        sx={{
          flex: 1,
          fontSize: '0.8rem',
          lineHeight: 1.58,
          color: 'text.secondary',
          display: '-webkit-box',
          WebkitLineClamp: 2,
          WebkitBoxOrient: 'vertical',
          overflow: 'hidden',
          minHeight: '2.5em',
        }}
      >
        {item.description}
      </Typography>

      {task ? <StoreTaskLine task={task} onDismiss={onDismissTask} /> : null}

      <Box
        sx={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 1,
          pt: 0.25,
        }}
      >
        <Box sx={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 0.25 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, minWidth: 0 }}>
            <SettingStatusBadge
              tone={cardAction.action === 'update' ? 'primary' : 'default'}
              label={cardAction.versionLabel}
              mono
            />
          </Box>
          {versionMeta ? (
            <Typography
              noWrap
              sx={{
                fontSize: '0.7rem',
                color: 'text.secondary',
                opacity: 0.78,
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              {versionMeta}
            </Typography>
          ) : null}
        </Box>

        <Box
          sx={{ display: 'flex', alignItems: 'center', gap: 0.625, flexShrink: 0 }}
          onClick={event => event.stopPropagation()}
        >
          {running ? (
            <Button
              variant="text"
              size="small"
              disabled={cancelBlocked}
              onClick={event => {
                event.stopPropagation()
                onCancelTask()
              }}
              sx={{ ...hostDangerButtonSx, height: 32, px: 1.5, fontSize: '0.78rem' }}
            >
              {task?.cancelRequested ? '取消中' : '取消'}
            </Button>
          ) : (
            <>
              {cardAction.action === 'latest' ? (
                <Box
                  data-testid="store-card-primary-action"
                  sx={theme => ({
                    height: 32,
                    px: 1.25,
                    borderRadius: '9px',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 0.5,
                    bgcolor: alpha(theme.palette.success.main, 0.11),
                    color: theme.palette.success.dark,
                    fontSize: '0.76rem',
                    fontWeight: 650,
                    whiteSpace: 'nowrap',
                  })}
                >
                  <CheckRoundedIcon sx={{ fontSize: 15 }} />
                  已是最新
                </Box>
              ) : (
                <Button
                  variant="contained"
                  size="small"
                  data-testid="store-card-primary-action"
                  onClick={event => {
                    event.stopPropagation()
                    onSelectVersion(latestVersionEntry)
                  }}
                  sx={{
                    ...hostButtonSx,
                    height: 32,
                    minWidth: 64,
                    px: 1.625,
                    fontSize: '0.78rem',
                    fontWeight: 600,
                  }}
                >
                  {cardAction.action === 'update' ? '更新' : '安装'}
                </Button>
              )}

              <Tooltip title="选择历史版本下载" arrow placement="top">
                <Button
                  variant="text"
                  size="small"
                  aria-label="选择历史版本"
                  data-testid="store-card-history-btn"
                  onClick={event => {
                    event.stopPropagation()
                    onOpenVersionMenu(event.currentTarget)
                  }}
                  sx={theme => ({
                    ...hostButtonSx,
                    minWidth: 32,
                    width: 32,
                    height: 32,
                    p: 0,
                    bgcolor: alpha(theme.palette.text.primary, 0.06),
                    color: 'text.secondary',
                    '&:hover': {
                      bgcolor: alpha(theme.palette.primary.main, 0.12),
                      color: 'primary.main',
                    },
                  })}
                >
                  <HistoryRoundedIcon sx={{ fontSize: 17 }} />
                </Button>
              </Tooltip>
            </>
          )}
        </Box>
      </Box>
    </Box>
  )
}

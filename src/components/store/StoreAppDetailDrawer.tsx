import { Avatar, Box, Button, IconButton, Stack, Typography } from '@mui/material'
import { alpha } from '@mui/material/styles'
import CheckRoundedIcon from '@mui/icons-material/CheckRounded'
import CloseRoundedIcon from '@mui/icons-material/CloseRounded'
import HistoryRoundedIcon from '@mui/icons-material/HistoryRounded'
import type { StoreAppEntry, StoreAppVersionEntry } from '../../appStore/catalogTypes'
import type { StoreAppState } from '../../appStore/localApps'
import type { StoreTaskSnapshot } from '../../appStore/storeTasks'
import {
  formatStoreBytes,
  formatStoreDate,
  resolveCardPrimaryAction,
  resolveTargetVersionAction,
} from '../../appStore/storeVersionActions'
import type { HostSurfaceMode } from '../hostAppearance'
import { hostButtonSx, hostDangerButtonSx, hostSurfaceSx } from '../hostUiStyles'
import { SettingStatusBadge, settingMonoSx } from '../settings/settingsUiParts'
import { resolveStoreIconDisplay } from './storeIconDisplay'
import StoreTaskLine from './StoreTaskLine'

function MetricCell({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <Box
      sx={theme => ({
        borderRadius: '10px',
        px: 1.25,
        py: 1,
        bgcolor: alpha(theme.palette.text.primary, 0.032),
        minWidth: 0,
      })}
    >
      <Typography sx={{ fontSize: '0.68rem', color: 'text.secondary', opacity: 0.8 }}>
        {label}
      </Typography>
      <Typography
        noWrap
        sx={{
          ...(mono ? settingMonoSx : { fontVariantNumeric: 'tabular-nums' }),
          fontSize: '0.8rem',
          fontWeight: 650,
          color: 'text.primary',
          mt: 0.25,
        }}
      >
        {value}
      </Typography>
    </Box>
  )
}

function VersionHistoryCard({
  ver,
  isLatest,
  localState,
  busy,
  onSelectVersion,
}: {
  ver: StoreAppVersionEntry
  isLatest: boolean
  localState: StoreAppState | undefined
  busy: boolean
  onSelectVersion: (version: StoreAppVersionEntry) => void
}) {
  const action = resolveTargetVersionAction(localState, ver.version)
  const dateText = formatStoreDate(ver.publishedAt)
  const sizeText = formatStoreBytes(ver.platforms.windows.sizeBytes)
  const metaText = [dateText, sizeText].filter(Boolean).join(' · ')

  return (
    <Box
      data-testid={`store-detail-version-item-${ver.version}`}
      sx={theme => ({
        borderRadius: '11px',
        px: 1.5,
        py: 1.375,
        bgcolor: action.isCurrent
          ? alpha(theme.palette.success.main, 0.065)
          : isLatest
            ? alpha(theme.palette.primary.main, 0.048)
            : alpha(theme.palette.text.primary, 0.032),
      })}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.625, flexWrap: 'wrap', minWidth: 0 }}>
          <Typography sx={{ ...settingMonoSx, fontSize: '0.84rem', fontWeight: 700, color: 'text.primary' }}>
            v{ver.version}
          </Typography>
          {isLatest ? <SettingStatusBadge tone="primary" label="最新" /> : null}
          {action.isCurrent ? <SettingStatusBadge tone="success" label="当前" /> : null}
        </Box>

        <Button
          variant="text"
          size="small"
          disabled={busy}
          data-testid={`store-detail-version-action-${ver.version}`}
          onClick={() => onSelectVersion(ver)}
          sx={theme => ({
            ...hostButtonSx,
            height: 27,
            minWidth: 52,
            px: 1.25,
            borderRadius: '8px',
            fontSize: '0.73rem',
            fontWeight: 600,
            flexShrink: 0,
            '&.MuiButton-text': {
              bgcolor: action.intent === 'downgrade'
                ? alpha(theme.palette.warning.main, 0.14)
                : action.intent === 'reinstall'
                  ? alpha(theme.palette.text.primary, 0.06)
                  : alpha(theme.palette.primary.main, 0.12),
              color: action.intent === 'downgrade'
                ? theme.palette.warning.dark
                : action.intent === 'reinstall'
                  ? theme.palette.text.secondary
                  : theme.palette.primary.main,
              '&:hover': {
                bgcolor: action.intent === 'downgrade'
                  ? alpha(theme.palette.warning.main, 0.22)
                  : action.intent === 'reinstall'
                    ? alpha(theme.palette.text.primary, 0.11)
                    : alpha(theme.palette.primary.main, 0.18),
              },
            },
          })}
        >
          {action.label}
        </Button>
      </Box>

      {metaText ? (
        <Typography
          sx={{
            fontSize: '0.71rem',
            color: 'text.secondary',
            mt: 0.375,
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {metaText}
        </Typography>
      ) : null}

      {ver.changelog ? (
        <Typography
          sx={{
            mt: 0.875,
            fontSize: '0.775rem',
            lineHeight: 1.65,
            color: 'text.primary',
            whiteSpace: 'pre-line',
            wordBreak: 'break-word',
          }}
        >
          {ver.changelog}
        </Typography>
      ) : (
        <Typography sx={{ mt: 0.75, fontSize: '0.725rem', color: 'text.secondary', opacity: 0.72 }}>
          该版本未附带更新说明
        </Typography>
      )}
    </Box>
  )
}

export default function StoreAppDetailDrawer({
  item,
  localState,
  task,
  surfaceMode,
  onClose,
  onSelectVersion,
  onOpenVersionMenu,
  onCancelTask,
  onDismissTask,
}: {
  item: StoreAppEntry | null
  localState: StoreAppState | undefined
  task?: StoreTaskSnapshot
  surfaceMode: HostSurfaceMode
  onClose: () => void
  onSelectVersion: (version: StoreAppVersionEntry) => void
  onOpenVersionMenu: (anchorEl: HTMLElement) => void
  onCancelTask: () => void
  onDismissTask: () => void
}) {
  const open = item !== null

  return (
    <Box
      data-testid="store-detail-slot"
      data-open={open ? 'true' : 'false'}
      sx={{
        width: open ? 'clamp(340px, 39%, 440px)' : '0px',
        minWidth: 0,
        flexShrink: 0,
        height: '100%',
        overflow: 'hidden',
        opacity: open ? 1 : 0,
        transition:
          'width 280ms cubic-bezier(0.22, 1, 0.36, 1), opacity 220ms cubic-bezier(0.22, 1, 0.36, 1)',
      }}
    >
      {item ? (
        <DetailPanelBody
          item={item}
          localState={localState}
          task={task}
          surfaceMode={surfaceMode}
          onClose={onClose}
          onSelectVersion={onSelectVersion}
          onOpenVersionMenu={onOpenVersionMenu}
          onCancelTask={onCancelTask}
          onDismissTask={onDismissTask}
        />
      ) : null}
    </Box>
  )
}

function resolveDetailStatusBadge(
  cardAction: ReturnType<typeof resolveCardPrimaryAction>,
): { tone: 'warning' | 'success' | 'primary' | 'default'; label: string } {
  if (cardAction.broken) return { tone: 'warning', label: '注册已失效' }
  if (cardAction.action === 'latest') return { tone: 'success', label: `已安装 v${cardAction.installedVersion}` }
  if (cardAction.action === 'update') return { tone: 'primary', label: `当前 v${cardAction.installedVersion || '未知'}` }
  return { tone: 'default', label: '未安装' }
}

function DetailActionBar({
  item,
  cardAction,
  latestVersionEntry,
  task,
  onSelectVersion,
  onOpenVersionMenu,
  onCancelTask,
}: {
  item: StoreAppEntry
  cardAction: ReturnType<typeof resolveCardPrimaryAction>
  latestVersionEntry: StoreAppVersionEntry
  task?: StoreTaskSnapshot
  onSelectVersion: (version: StoreAppVersionEntry) => void
  onOpenVersionMenu: (anchorEl: HTMLElement) => void
  onCancelTask: () => void
}) {
  const running = task?.status === 'running'
  const cancelBlocked = Boolean(task && (task.cancelRequested || task.phase === 'applying'))

  if (running) {
    return (
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, mt: 2 }}>
        <Button
          variant="text"
          fullWidth
          disabled={cancelBlocked}
          onClick={onCancelTask}
          sx={{ ...hostDangerButtonSx, height: 36, fontSize: '0.82rem', fontWeight: 600 }}
        >
          {task?.cancelRequested ? '正在取消…' : '取消当前任务'}
        </Button>
      </Box>
    )
  }

  return (
    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, mt: 2 }}>
      {cardAction.action === 'latest' ? (
        <Box
          sx={theme => ({
            flex: 1,
            height: 36,
            px: 1.5,
            borderRadius: '9px',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 0.625,
            bgcolor: alpha(theme.palette.success.main, 0.11),
            color: theme.palette.success.dark,
            fontSize: '0.81rem',
            fontWeight: 650,
          })}
        >
          <CheckRoundedIcon sx={{ fontSize: 16 }} />
          已是最新 v{item.version}
        </Box>
      ) : (
        <Button
          variant="contained"
          sx={{ ...hostButtonSx, flex: 1, height: 36, fontSize: '0.82rem', fontWeight: 650 }}
          onClick={() => onSelectVersion(latestVersionEntry)}
        >
          {cardAction.action === 'update' ? `更新至 v${item.version}` : `安装 v${item.version}`}
        </Button>
      )}

      <Button
        variant="text"
        startIcon={<HistoryRoundedIcon sx={{ fontSize: 16 }} />}
        onClick={event => onOpenVersionMenu(event.currentTarget)}
        sx={{
          ...hostButtonSx,
          height: 36,
          px: 1.375,
          fontSize: '0.78rem',
          fontWeight: 600,
          flexShrink: 0,
        }}
      >
        历史版本
      </Button>
    </Box>
  )
}

function DetailPanelBody({
  item,
  localState,
  task,
  surfaceMode,
  onClose,
  onSelectVersion,
  onOpenVersionMenu,
  onCancelTask,
  onDismissTask,
}: {
  item: StoreAppEntry
  localState: StoreAppState | undefined
  task?: StoreTaskSnapshot
  surfaceMode: HostSurfaceMode
  onClose: () => void
  onSelectVersion: (version: StoreAppVersionEntry) => void
  onOpenVersionMenu: (anchorEl: HTMLElement) => void
  onCancelTask: () => void
  onDismissTask: () => void
}) {
  const cardAction = resolveCardPrimaryAction(localState, item.version)
  const latestVersionEntry = item.versions.find(v => v.version === item.version) ?? item.versions[0]
  const display = resolveStoreIconDisplay(item)
  const running = task?.status === 'running'
  const sizeText = formatStoreBytes(item.platforms.windows.sizeBytes) || '未知'
  const kindLabel = item.type === 'service-app' ? '服务应用' : '桌面应用'
  const statusBadge = resolveDetailStatusBadge(cardAction)

  return (
    <Box
      sx={{
        width: '100%',
        minWidth: 340,
        height: '100%',
        pr: 2.5,
        pt: 1.5,
        pb: 2.5,
        boxSizing: 'border-box',
      }}
    >
      <Box
        data-testid="store-detail-drawer"
        sx={theme => ({
          ...(hostSurfaceSx(surfaceMode)(theme) as Record<string, unknown>),
          p: 0,
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        })}
      >
        <Box
          sx={{
            px: 2.25,
            pt: 1.75,
            pb: 1,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexShrink: 0,
          }}
        >
          <Typography
            sx={{
              fontSize: '0.74rem',
              fontWeight: 650,
              color: 'text.secondary',
              letterSpacing: '0.02em',
            }}
          >
            应用详情 · {kindLabel}
          </Typography>
          <IconButton
            aria-label="关闭详情侧栏"
            size="small"
            onClick={onClose}
            sx={theme => ({
              width: 30,
              height: 30,
              borderRadius: '9px',
              bgcolor: alpha(theme.palette.text.primary, 0.055),
              color: 'text.secondary',
              '&:hover': {
                bgcolor: alpha(theme.palette.text.primary, 0.1),
                color: 'text.primary',
              },
            })}
          >
            <CloseRoundedIcon sx={{ fontSize: 17 }} />
          </IconButton>
        </Box>

        <Box
          data-testid="store-detail-scroll"
          sx={{ flex: 1, minHeight: 0, overflowY: 'auto', px: 2.25, pb: 2.5 }}
        >
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5 }}>
            <Avatar
              variant="rounded"
              src={display.src || undefined}
              imgProps={{ alt: `${item.name} 图标` }}
              sx={theme => ({
                width: 54,
                height: 54,
                borderRadius: '13px',
                fontSize: 22,
                fontWeight: 700,
                flexShrink: 0,
                bgcolor: alpha(theme.palette.text.primary, 0.05),
                color: 'text.primary',
              })}
            >
              {display.src ? null : display.text}
            </Avatar>
            <Box sx={{ flex: 1, minWidth: 0 }}>
              <Typography
                sx={{
                  fontSize: '1.08rem',
                  fontWeight: 750,
                  letterSpacing: '-0.02em',
                  color: 'text.primary',
                  lineHeight: 1.25,
                }}
              >
                {item.name}
              </Typography>
              <Typography
                noWrap
                sx={{ ...settingMonoSx, fontSize: '0.73rem', color: 'text.secondary', mt: 0.25 }}
              >
                {item.id}
              </Typography>
              <Box sx={{ mt: 0.625 }}>
                <SettingStatusBadge tone={statusBadge.tone} label={statusBadge.label} showDot />
              </Box>
            </Box>
          </Box>

          <DetailActionBar
            item={item}
            cardAction={cardAction}
            latestVersionEntry={latestVersionEntry}
            task={task}
            onSelectVersion={onSelectVersion}
            onOpenVersionMenu={onOpenVersionMenu}
            onCancelTask={onCancelTask}
          />

          {task ? (
            <Box sx={{ mt: 1.25 }}>
              <StoreTaskLine task={task} onDismiss={onDismissTask} />
            </Box>
          ) : null}

          <Box sx={{ mt: 1.75 }}>
            <Typography sx={{ fontSize: '0.82rem', fontWeight: 700, color: 'text.primary', mb: 0.75 }}>
              应用介绍
            </Typography>
            <Box
              sx={theme => ({
                borderRadius: '11px',
                px: 1.5,
                py: 1.25,
                bgcolor: alpha(theme.palette.text.primary, 0.032),
              })}
            >
              <Typography
                sx={{
                  fontSize: '0.8rem',
                  fontWeight: 550,
                  lineHeight: 1.56,
                  color: 'text.primary',
                }}
              >
                {item.description}
              </Typography>
              {item.summary ? (
                <Typography
                  sx={{
                    mt: 0.875,
                    fontSize: '0.765rem',
                    lineHeight: 1.66,
                    color: 'text.secondary',
                    whiteSpace: 'pre-line',
                    wordBreak: 'break-word',
                  }}
                >
                  {item.summary}
                </Typography>
              ) : null}
            </Box>

            <Box
              sx={{
                mt: 1,
                display: 'grid',
                gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
                gap: 0.75,
              }}
            >
              <MetricCell label="最新版本" value={`v${item.version}`} mono />
              <MetricCell label="安装包体积" value={sizeText} />
              <MetricCell label="收录版本" value={`${item.versions.length} 个`} />
            </Box>
          </Box>

          {item.commands && item.commands.length > 0 ? (
            <Box sx={{ mt: 1.875 }}>
              <Typography sx={{ fontSize: '0.82rem', fontWeight: 700, color: 'text.primary', mb: 0.75 }}>
                内置快捷入口
              </Typography>
              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75 }}>
                {item.commands.map(command => (
                  <Box
                    key={command.id}
                    sx={theme => ({
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 0.75,
                      borderRadius: '9px',
                      px: 1.125,
                      py: 0.625,
                      bgcolor: alpha(theme.palette.text.primary, 0.042),
                    })}
                  >
                    <Typography sx={{ fontSize: '0.76rem', fontWeight: 550, color: 'text.primary' }}>
                      {command.title}
                    </Typography>
                    {command.hotkey ? (
                      <Typography
                        component="span"
                        sx={theme => ({
                          ...settingMonoSx,
                          fontSize: '0.68rem',
                          px: 0.625,
                          py: 0.125,
                          borderRadius: '6px',
                          bgcolor: alpha(theme.palette.background.paper, 0.85),
                          color: 'text.secondary',
                        })}
                      >
                        {command.hotkey}
                      </Typography>
                    ) : null}
                  </Box>
                ))}
              </Box>
            </Box>
          ) : null}

          <Box sx={{ mt: 1.875 }}>
            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', mb: 0.875 }}>
              <Typography sx={{ fontSize: '0.82rem', fontWeight: 700, color: 'text.primary' }}>
                版本历史与更新日志
              </Typography>
              <SettingStatusBadge label={`共 ${item.versions.length} 版`} />
            </Box>

            <Stack spacing={1}>
              {item.versions.map(ver => (
                <VersionHistoryCard
                  key={ver.version}
                  ver={ver}
                  isLatest={ver.version === item.version}
                  localState={localState}
                  busy={running}
                  onSelectVersion={onSelectVersion}
                />
              ))}
            </Stack>
          </Box>
        </Box>
      </Box>
    </Box>
  )
}

import { Box, ButtonBase, Popover, Stack, Typography } from '@mui/material'
import { alpha } from '@mui/material/styles'
import type { StoreAppEntry, StoreAppVersionEntry } from '../../appStore/catalogTypes'
import type { StoreAppState } from '../../appStore/localApps'
import {
  formatStoreBytes,
  formatStoreDate,
  resolveTargetVersionAction,
} from '../../appStore/storeVersionActions'
import { SettingStatusBadge, settingMonoSx } from '../settings/settingsUiParts'

export default function StoreVersionMenu({
  anchorEl,
  item,
  localState,
  busy,
  onClose,
  onSelectVersion,
}: {
  anchorEl: HTMLElement | null
  item: StoreAppEntry | null
  localState: StoreAppState | undefined
  busy: boolean
  onClose: () => void
  onSelectVersion: (version: StoreAppVersionEntry) => void
}) {
  const open = Boolean(anchorEl && item)

  return (
    <Popover
      open={open}
      anchorEl={anchorEl}
      onClose={onClose}
      anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
      transformOrigin={{ vertical: 'top', horizontal: 'right' }}
      slotProps={{
        paper: {
          'data-testid': 'store-version-menu',
          sx: {
            mt: 0.75,
            width: 326,
            maxWidth: 'calc(100vw - 24px)',
            maxHeight: 380,
            borderRadius: '14px',
            bgcolor: '#FFFFFF',
            border: 0,
            boxShadow: `0 18px 42px -10px ${alpha('#1B162E', 0.2)}, 0 2px 8px ${alpha('#1B162E', 0.06)}`,
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
          },
        } as Record<string, unknown>,
      }}
    >
      {item ? (
        <>
          <Box sx={{ px: 2, pt: 1.75, pb: 1.125, flexShrink: 0 }}>
            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
              <Typography sx={{ fontSize: '0.88rem', fontWeight: 700, color: 'text.primary' }}>
                选择历史版本
              </Typography>
              <SettingStatusBadge label={`共 ${item.versions.length} 个版本`} />
            </Box>
            <Typography sx={{ fontSize: '0.73rem', color: 'text.secondary', mt: 0.375 }}>
              点击任意版本即可安装、更新或回退
            </Typography>
          </Box>

          <Stack
            spacing={0.5}
            sx={{
              px: 1.125,
              pb: 1.25,
              overflowY: 'auto',
              overflowX: 'hidden',
              flex: 1,
              minHeight: 0,
            }}
          >
            {item.versions.map(ver => {
              const targetAction = resolveTargetVersionAction(localState, ver.version)
              const isLatest = ver.version === item.version
              const dateText = formatStoreDate(ver.publishedAt)
              const sizeText = formatStoreBytes(ver.platforms.windows.sizeBytes)
              const metaText = [dateText, sizeText].filter(Boolean).join(' · ')
              const firstChangelogLine = ver.changelog?.split('\n').find(line => line.trim())?.trim() ?? ''

              return (
                <ButtonBase
                  key={ver.version}
                  disabled={busy}
                  data-testid={`store-version-option-${ver.version}`}
                  onClick={() => {
                    onClose()
                    onSelectVersion(ver)
                  }}
                  sx={theme => ({
                    width: '100%',
                    textAlign: 'left',
                    borderRadius: '10px',
                    px: 1.25,
                    py: 1,
                    display: 'flex',
                    alignItems: 'flex-start',
                    justifyContent: 'space-between',
                    gap: 1.25,
                    bgcolor: targetAction.isCurrent
                      ? alpha(theme.palette.success.main, 0.065)
                      : 'transparent',
                    transition: 'background-color 140ms cubic-bezier(0.22, 1, 0.36, 1)',
                    '&:hover': {
                      bgcolor: alpha(theme.palette.primary.main, 0.075),
                    },
                  })}
                >
                  <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.625, flexWrap: 'wrap' }}>
                      <Typography sx={{ ...settingMonoSx, fontSize: '0.82rem', fontWeight: 700, color: 'text.primary' }}>
                        v{ver.version}
                      </Typography>
                      {isLatest ? <SettingStatusBadge tone="primary" label="最新" /> : null}
                      {targetAction.isCurrent ? <SettingStatusBadge tone="success" label="当前" /> : null}
                    </Box>
                    {metaText ? (
                      <Typography
                        sx={{
                          fontSize: '0.71rem',
                          color: 'text.secondary',
                          mt: 0.25,
                          fontVariantNumeric: 'tabular-nums',
                        }}
                      >
                        {metaText}
                      </Typography>
                    ) : null}
                    {firstChangelogLine ? (
                      <Typography
                        noWrap
                        sx={{
                          fontSize: '0.72rem',
                          color: 'text.secondary',
                          opacity: 0.85,
                          mt: 0.375,
                        }}
                      >
                        {firstChangelogLine}
                      </Typography>
                    ) : null}
                  </Box>

                  <Typography
                    sx={theme => ({
                      fontSize: '0.74rem',
                      fontWeight: 650,
                      flexShrink: 0,
                      mt: 0.25,
                      color: targetAction.intent === 'downgrade'
                        ? theme.palette.warning.dark
                        : targetAction.intent === 'reinstall'
                          ? theme.palette.text.secondary
                          : theme.palette.primary.main,
                    })}
                  >
                    {targetAction.label}
                  </Typography>
                </ButtonBase>
              )
            })}
          </Stack>
        </>
      ) : null}
    </Popover>
  )
}

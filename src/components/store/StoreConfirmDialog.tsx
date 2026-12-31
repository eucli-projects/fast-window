import { Alert, Box, Button, Dialog, IconButton, Typography } from '@mui/material'
import { alpha } from '@mui/material/styles'
import CloseRoundedIcon from '@mui/icons-material/CloseRounded'
import type { StoreAppEntry, StoreAppVersionEntry } from '../../appStore/catalogTypes'
import type { StoreAppState } from '../../appStore/localApps'
import {
  buildStoreConfirmCopy,
  formatStoreBytes,
  formatStoreDate,
} from '../../appStore/storeVersionActions'
import { hostButtonSx } from '../hostUiStyles'
import { SettingStatusBadge, settingMonoSx } from '../settings/settingsUiParts'

export interface StoreConfirmSelection {
  item: StoreAppEntry
  version: StoreAppVersionEntry
}

export default function StoreConfirmDialog({
  confirm,
  localState,
  onClose,
  onConfirm,
}: {
  confirm: StoreConfirmSelection | null
  localState: StoreAppState | undefined
  onClose: () => void
  onConfirm: () => void
}) {
  const copy = confirm ? buildStoreConfirmCopy(confirm.item, confirm.version, localState) : null
  const dateText = formatStoreDate(confirm?.version.publishedAt)
  const sizeText = formatStoreBytes(confirm?.version.platforms.windows.sizeBytes)
  const metaText = [dateText, sizeText].filter(Boolean).join(' · ')

  return (
    <Dialog
      open={Boolean(confirm)}
      onClose={onClose}
      fullWidth
      maxWidth="xs"
      slotProps={{
        paper: {
          'data-testid': 'store-confirm-dialog',
          sx: {
            borderRadius: '14px',
            bgcolor: '#FFFFFF',
            border: 0,
            boxShadow: `0 22px 48px -12px ${alpha('#1B162E', 0.24)}`,
            overflow: 'hidden',
          },
        } as Record<string, unknown>,
      }}
    >
      {confirm && copy ? (
        <Box sx={{ p: 2.5 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
            <Typography sx={{ fontSize: '0.98rem', fontWeight: 700, color: 'text.primary' }}>
              {copy.title}
            </Typography>
            <IconButton
              aria-label="关闭确认弹窗"
              size="small"
              onClick={onClose}
              sx={theme => ({
                width: 28,
                height: 28,
                borderRadius: '8px',
                bgcolor: alpha(theme.palette.text.primary, 0.055),
                color: 'text.secondary',
              })}
            >
              <CloseRoundedIcon sx={{ fontSize: 16 }} />
            </IconButton>
          </Box>

          <Box
            sx={theme => ({
              mt: 1.75,
              borderRadius: '10px',
              px: 1.5,
              py: 1.25,
              bgcolor: alpha(theme.palette.text.primary, 0.036),
            })}
          >
            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
              <Typography sx={{ fontSize: '0.88rem', fontWeight: 700, color: 'text.primary' }} noWrap>
                {confirm.item.name}
              </Typography>
              <SettingStatusBadge
                tone={copy.intent === 'downgrade' ? 'warning' : 'primary'}
                label={copy.versionTransition}
                mono
              />
            </Box>
            <Typography sx={{ ...settingMonoSx, fontSize: '0.72rem', color: 'text.secondary', mt: 0.375 }}>
              {confirm.item.id}{metaText ? ` · ${metaText}` : ''}
            </Typography>
          </Box>

          {confirm.version.changelog ? (
            <Box
              sx={theme => ({
                mt: 1.25,
                borderRadius: '10px',
                px: 1.5,
                py: 1.125,
                maxHeight: 140,
                overflowY: 'auto',
                bgcolor: alpha(theme.palette.primary.main, 0.045),
              })}
            >
              <Typography sx={{ fontSize: '0.72rem', fontWeight: 650, color: 'primary.main', mb: 0.5 }}>
                v{confirm.version.version} 更新说明
              </Typography>
              <Typography
                sx={{
                  fontSize: '0.76rem',
                  lineHeight: 1.6,
                  color: 'text.primary',
                  whiteSpace: 'pre-line',
                }}
              >
                {confirm.version.changelog}
              </Typography>
            </Box>
          ) : null}

          <Typography sx={{ mt: 1.5, fontSize: '0.79rem', lineHeight: 1.6, color: 'text.secondary' }}>
            {copy.note}
          </Typography>

          {copy.warning ? (
            <Alert severity="warning" sx={{ mt: 1.25, border: 0, borderRadius: '10px', fontSize: '0.77rem' }}>
              {copy.warning}
            </Alert>
          ) : null}

          <Box sx={{ mt: 2.25, display: 'flex', justifyContent: 'flex-end', gap: 1 }}>
            <Button variant="text" size="small" onClick={onClose} sx={{ ...hostButtonSx, height: 34 }}>
              取消
            </Button>
            <Button
              variant="contained"
              size="small"
              onClick={onConfirm}
              sx={{ ...hostButtonSx, height: 34, px: 2, fontWeight: 600 }}
            >
              {copy.confirmLabel}
            </Button>
          </Box>
        </Box>
      ) : null}
    </Dialog>
  )
}

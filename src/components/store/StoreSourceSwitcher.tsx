import { Box, IconButton, MenuItem, Select, Tooltip, Typography } from '@mui/material'
import { alpha } from '@mui/material/styles'
import AddRoundedIcon from '@mui/icons-material/AddRounded'
import StorefrontRoundedIcon from '@mui/icons-material/StorefrontRounded'
import type { StoreSourcesState } from '../../appStore/storeSources'
import { SettingStatusBadge } from '../settings/settingsUiParts'

export default function StoreSourceSwitcher({
  state,
  disabled,
  onSelectSource,
  onOpenManage,
}: {
  state: StoreSourcesState
  disabled: boolean
  onSelectSource: (sourceId: string) => void
  onOpenManage: () => void
}) {
  return (
    <Box
      data-testid="store-source-switcher"
      sx={{ display: 'flex', alignItems: 'center', gap: 0.625, minWidth: 0 }}
    >
      <Select
        size="small"
        value={state.activeId}
        disabled={disabled}
        onChange={event => onSelectSource(String(event.target.value))}
        inputProps={{ 'aria-label': '切换商店源' }}
        data-testid="store-source-select"
        renderValue={selected => {
          const matched = state.sources.find(item => item.id === selected)
          return (
            <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, minWidth: 0 }}>
              <StorefrontRoundedIcon sx={{ fontSize: 15, color: 'primary.main', flexShrink: 0 }} />
              <Typography
                noWrap
                sx={{ fontSize: '0.8rem', fontWeight: 600, color: 'text.primary' }}
              >
                {matched?.name ?? '官方商店'}
              </Typography>
            </Box>
          )
        }}
        MenuProps={{
          PaperProps: {
            'data-testid': 'store-source-menu',
            sx: {
              mt: 0.75,
              minWidth: 240,
              maxWidth: 340,
              borderRadius: '12px',
              bgcolor: '#FFFFFF',
              border: 0,
              p: 0.5,
              boxShadow: `0 16px 38px -10px ${alpha('#1B162E', 0.2)}, 0 2px 8px ${alpha('#1B162E', 0.06)}`,
              '& .MuiMenuItem-root': {
                borderRadius: '9px',
                py: 0.875,
                px: 1.25,
                my: 0.25,
              },
            },
          } as Record<string, unknown>,
        }}
        sx={theme => ({
          height: 30,
          minWidth: 148,
          maxWidth: 228,
          borderRadius: '9px',
          bgcolor: alpha(theme.palette.text.primary, 0.052),
          transition: 'background-color 140ms cubic-bezier(0.22, 1, 0.36, 1)',
          '&:hover': { bgcolor: alpha(theme.palette.text.primary, 0.082) },
          '& .MuiOutlinedInput-notchedOutline': { border: 0 },
          '&:hover .MuiOutlinedInput-notchedOutline': { border: 0 },
          '&.Mui-focused': {
            bgcolor: alpha(theme.palette.background.paper, 0.96),
            boxShadow: `0 0 0 2px ${alpha(theme.palette.primary.main, 0.22)}`,
          },
          '& .MuiSelect-select': {
            py: 0.5,
            pl: 1.25,
            pr: '28px !important',
            display: 'flex',
            alignItems: 'center',
          },
          '& .MuiSelect-icon': {
            right: 6,
            fontSize: 18,
            color: theme.palette.text.secondary,
          },
        })}
      >
        {state.sources.map(source => (
          <MenuItem
            key={source.id}
            value={source.id}
            data-testid={`store-source-option-${source.id}`}
          >
            <Box sx={{ width: '100%', minWidth: 0 }}>
              <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
                <Typography noWrap sx={{ fontSize: '0.82rem', fontWeight: 600, color: 'text.primary' }}>
                  {source.name}
                </Typography>
                {source.builtin ? <SettingStatusBadge tone="primary" label="官方" /> : null}
              </Box>
              {!source.builtin ? (
                <Typography
                  noWrap
                  sx={{ fontSize: '0.7rem', color: 'text.secondary', opacity: 0.8, mt: 0.2 }}
                >
                  {source.url}
                </Typography>
              ) : null}
            </Box>
          </MenuItem>
        ))}
      </Select>

      <Tooltip title="添加或管理商店源" arrow placement="bottom">
        <IconButton
          aria-label="管理商店源"
          size="small"
          data-testid="store-source-manage-btn"
          onClick={onOpenManage}
          sx={theme => ({
            width: 30,
            height: 30,
            borderRadius: '9px',
            bgcolor: alpha(theme.palette.text.primary, 0.055),
            color: 'text.secondary',
            transition: 'background-color 140ms cubic-bezier(0.22, 1, 0.36, 1), color 140ms ease',
            '&:hover': {
              bgcolor: alpha(theme.palette.primary.main, 0.12),
              color: 'primary.main',
            },
          })}
        >
          <AddRoundedIcon sx={{ fontSize: 18 }} />
        </IconButton>
      </Tooltip>
    </Box>
  )
}

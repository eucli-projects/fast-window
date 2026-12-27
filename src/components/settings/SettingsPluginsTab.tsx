import {
  Avatar,
  Box,
  Button,
  CircularProgress,
  FormControlLabel,
  Stack,
  Switch,
  Typography,
  type Theme,
} from '@mui/material'
import { hostButtonSx } from '../hostUiStyles'
import { isDataImageUrl } from '../../plugins/pluginIcon'
import type { PluginManageItem } from './settingsTypes'

type SxFn = (theme: Theme) => Record<string, any>

export default function SettingsPluginsTab(props: {
  panelSx: SxFn
  itemSx: SxFn
  noticeSx: SxFn
  plugins: PluginManageItem[]
  disabledIds: string[]
  loading: boolean
  savingId: string
  onRefresh: () => void
  onToggleDisabled: (pluginId: string, disabled: boolean) => void
}) {
  const {
    panelSx,
    itemSx,
    noticeSx,
    plugins,
    disabledIds,
    loading,
    savingId,
    onRefresh,
    onToggleDisabled,
  } = props

  return (
    <Stack spacing={1.25}>
      <Box sx={theme => ({ ...panelSx(theme), display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 1 })}>
        <Box>
          <Typography variant="body2" sx={{ fontWeight: 700 }}>
            插件管理
          </Typography>
          <Typography variant="caption" color="text.secondary">
            禁用后插件不会出现在主页，也不会启动后台（如有）。
          </Typography>
        </Box>
        <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          <Button
            size="small"
            variant="text"
            sx={hostButtonSx}
            onClick={onRefresh}
            disabled={loading || !!savingId}
          >
            刷新
          </Button>
        </Box>
      </Box>

      {loading ? (
        <Box sx={theme => ({ ...noticeSx(theme), display: 'flex', alignItems: 'center', gap: 1 })}>
          <CircularProgress size={16} />
          <Typography variant="body2" color="text.secondary">
            加载插件列表中…
          </Typography>
        </Box>
      ) : null}

      <Stack spacing={1}>
        {plugins.map(p => {
          const disabled = disabledIds.includes(p.id)
          const busy = savingId === p.id
          const icon = typeof p.icon === 'string' ? p.icon.trim() : ''
          const safeIcon = icon && !icon.includes(':') ? '' : icon

          return (
            <Box
              key={p.id}
              sx={theme => ({
                ...itemSx(theme),
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 1,
              })}
            >
              <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, minWidth: 0, flex: 1 }}>
                <Avatar
                  variant="rounded"
                  src={safeIcon && isDataImageUrl(safeIcon) ? safeIcon : undefined}
                  sx={{ width: 32, height: 32, fontSize: 18, bgcolor: 'action.hover', color: 'text.primary' }}
                >
                  {safeIcon && !isDataImageUrl(safeIcon) ? safeIcon : '📦'}
                </Avatar>
                <Box sx={{ minWidth: 0, flex: 1 }}>
                  <Typography variant="body2" sx={{ fontWeight: 700 }} noWrap>
                    {p.name}
                  </Typography>
                  <Typography
                    variant="caption"
                    color="text.secondary"
                    sx={{ display: 'block', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace' }}
                    noWrap
                  >
                    {p.id} · v{p.version}
                  </Typography>
                  {p.description ? (
                    <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }} noWrap>
                      {p.description}
                    </Typography>
                  ) : null}
                </Box>
              </Box>

              <Stack direction="column" spacing={0} sx={{ alignItems: 'flex-end' }}>
                <FormControlLabel
                  sx={{ m: 0 }}
                  control={
                    <Switch
                      size="small"
                      checked={!disabled}
                      disabled={busy || loading || !!savingId}
                      onChange={e => onToggleDisabled(p.id, !e.target.checked)}
                      inputProps={{ 'aria-label': `启用插件 ${p.name}` }}
                    />
                  }
                  label={disabled ? '已禁用' : '已启用'}
                />
              </Stack>
            </Box>
          )
        })}
        {!loading && plugins.length === 0 ? (
          <Box sx={noticeSx}>
            <Typography variant="body2" color="text.secondary">
              未发现任何插件
            </Typography>
          </Box>
        ) : null}
      </Stack>
    </Stack>
  )
}

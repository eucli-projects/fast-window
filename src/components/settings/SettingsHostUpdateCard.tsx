import { Box, FormControlLabel, Switch, ToggleButton, ToggleButtonGroup, Typography } from '@mui/material'
import {
  HOST_UPDATE_CHECK_INTERVAL_OPTIONS,
  formatHostUpdateIntervalLabel,
  type HostUpdateCheckIntervalMinutes,
} from '../../hostUpdate/hostUpdatePolicy'
import { hostToggleGroupSx, type HostSurfaceSx } from '../hostUiStyles'

export interface SettingsHostUpdateCardProps {
  panelSx: HostSurfaceSx
  enabled: boolean
  intervalMinutes: HostUpdateCheckIntervalMinutes
  disabled: boolean
  onToggleEnabled: (enabled: boolean) => void
  onChangeInterval: (intervalMinutes: HostUpdateCheckIntervalMinutes) => void
}

export default function SettingsHostUpdateCard({
  panelSx,
  enabled,
  intervalMinutes,
  disabled,
  onToggleEnabled,
  onChangeInterval,
}: SettingsHostUpdateCardProps) {
  const intervalLabel = formatHostUpdateIntervalLabel(intervalMinutes)

  return (
    <Box sx={panelSx} data-testid="settings-host-auto-update-card">
      <Typography variant="body2" sx={{ fontWeight: 700 }}>
        自动定期检查宿主更新
      </Typography>
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mt: 0.25 }}>
        开启后会在启动 Fast Window 时及后台按所选频率定期读取远程清单；发现新宿主版本会在主窗口顶部栏左侧显示醒目提示，仅通知不自动安装。
      </Typography>

      <Box sx={{ mt: 1, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
        <FormControlLabel
          sx={{ m: 0 }}
          control={
            <Switch
              checked={enabled}
              disabled={disabled}
              onChange={event => onToggleEnabled(event.target.checked)}
              slotProps={{ input: { 'aria-label': '自动定期检查宿主更新' } }}
            />
          }
          label={enabled ? '已开启' : '已关闭'}
        />
        <Typography variant="caption" color="text.secondary">
          只提示，不自动安装
        </Typography>
      </Box>

      <Box sx={{ mt: 1.25, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
        <Box>
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.5, fontWeight: 600 }}>
            检查频率
          </Typography>
          <ToggleButtonGroup
            exclusive
            size="small"
            value={intervalMinutes}
            disabled={disabled}
            aria-label="宿主更新检查频率"
            onChange={(_event, next) => {
              if (typeof next !== 'number' || next === intervalMinutes) return
              onChangeInterval(next as HostUpdateCheckIntervalMinutes)
            }}
            sx={hostToggleGroupSx}
          >
            {HOST_UPDATE_CHECK_INTERVAL_OPTIONS.map(option => (
              <ToggleButton
                key={option.value}
                value={option.value}
                aria-label={`每 ${option.label}`}
              >
                {option.label}
              </ToggleButton>
            ))}
          </ToggleButtonGroup>
        </Box>

        <Typography variant="caption" color="text.secondary">
          {enabled
            ? `启动时检查，随后每 ${intervalLabel}检查一次`
            : `开启后每 ${intervalLabel}检查一次`}
        </Typography>
      </Box>
    </Box>
  )
}

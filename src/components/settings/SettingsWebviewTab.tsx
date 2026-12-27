import {
  Box,
  Button,
  IconButton,
  Slider,
  Stack,
  TextField,
  Typography,
  type Theme,
} from '@mui/material'
import DeleteRoundedIcon from '@mui/icons-material/DeleteRounded'
import FiberManualRecordRoundedIcon from '@mui/icons-material/FiberManualRecordRounded'
import StopRoundedIcon from '@mui/icons-material/StopRounded'
import BackspaceRoundedIcon from '@mui/icons-material/BackspaceRounded'
import { hostButtonSx, hostTextFieldSx } from '../hostUiStyles'
import { MAX_VIDEO_RATE, clampRate, type WebviewSettings, type WebviewVideoSpeedPreset } from './settingsTypes'

type SxFn = (theme: Theme) => Record<string, any>

function WebviewPresetRow(props: {
  itemSx: SxFn
  preset: WebviewVideoSpeedPreset
  idx: number
  rowBusy: boolean
  fieldDisabled: boolean
  recordDisabled: boolean
  onUpdate: (patch: Partial<WebviewVideoSpeedPreset>) => void
  onToggleRecord: () => void
  onDelete: () => void
}) {
  const {
    itemSx,
    preset,
    idx,
    rowBusy,
    fieldDisabled,
    recordDisabled,
    onUpdate,
    onToggleRecord,
    onDelete,
  } = props

  return (
    <Box
      sx={theme => ({
        ...itemSx(theme),
        display: 'grid',
        gridTemplateColumns: '1fr 120px 1fr auto auto auto',
        gap: 1,
        alignItems: 'center',
      })}
    >
      <TextField
        label="名称"
        size="small"
        value={preset.label}
        onChange={e => onUpdate({ label: e.target.value })}
        inputProps={{ 'aria-label': `倍速预设名称 ${idx + 1}` }}
        disabled={fieldDisabled}
        sx={hostTextFieldSx}
      />

      <TextField
        label="倍速"
        type="number"
        size="small"
        value={preset.rate}
        onChange={e => {
          const rate = Number.parseFloat(e.target.value)
          if (Number.isFinite(rate)) onUpdate({ rate })
        }}
        inputProps={{ min: 0.25, max: MAX_VIDEO_RATE, step: 0.25, 'aria-label': `倍速预设倍速 ${idx + 1}` }}
        disabled={fieldDisabled}
        sx={hostTextFieldSx}
      />

      <TextField
        label="快捷键（只读）"
        size="small"
        value={preset.shortcut || ''}
        placeholder="点击右侧录制"
        inputProps={{ readOnly: true, 'aria-readonly': true }}
        disabled={fieldDisabled}
        sx={hostTextFieldSx}
      />

      <Button
        size="small"
        variant={rowBusy ? 'contained' : 'text'}
        sx={hostButtonSx}
        color={rowBusy ? 'warning' : 'primary'}
        disabled={recordDisabled}
        onClick={onToggleRecord}
        startIcon={rowBusy ? <StopRoundedIcon fontSize="small" /> : <FiberManualRecordRoundedIcon fontSize="small" />}
      >
        {rowBusy ? '录制中…' : '录制'}
      </Button>

      <IconButton
        aria-label="清除快捷键"
        size="small"
        disabled={fieldDisabled}
        onClick={() => onUpdate({ shortcut: null })}
      >
        <BackspaceRoundedIcon fontSize="small" />
      </IconButton>

      <IconButton
        aria-label="删除预设"
        size="small"
        disabled={fieldDisabled}
        onClick={onDelete}
      >
        <DeleteRoundedIcon fontSize="small" />
      </IconButton>
    </Box>
  )
}

export default function SettingsWebviewTab(props: {
  panelSx: SxFn
  itemSx: SxFn
  dataDir: string
  webview: WebviewSettings | null
  busy: boolean
  recordingPresetIndex: number | null
  onChangeWebview: (updater: (prev: WebviewSettings) => WebviewSettings) => void
  onToggleRecordPreset: (idx: number) => void
  onSaveWebview: (settings: WebviewSettings) => void
}) {
  const {
    panelSx,
    itemSx,
    dataDir,
    webview,
    busy,
    recordingPresetIndex,
    onChangeWebview,
    onToggleRecordPreset,
    onSaveWebview,
  } = props
  const fieldDisabled = !webview || busy || recordingPresetIndex != null

  return (
    <Stack spacing={1.25}>
      <Box sx={panelSx}>
        <Typography variant="body2" sx={{ fontWeight: 700 }}>
          WebView（浏览）
        </Typography>
        <Typography variant="caption" color="text.secondary">
          配置写入 {dataDir ? `${dataDir}/__app/app.json` : 'data/__app/app.json'} 的 webview.video（快捷键仅在浏览窗口内生效）
        </Typography>
      </Box>

      <Box sx={theme => ({ ...panelSx(theme), display: 'flex', flexDirection: 'column', gap: 1 })}>
        <Box>
          <Typography variant="body2" sx={{ fontWeight: 700 }}>
            视频默认倍速
          </Typography>
          <Typography variant="caption" color="text.secondary">
            当前：{`${clampRate(webview?.video.defaultRate ?? 1)}x`}（范围 0.25 ~ {MAX_VIDEO_RATE}）
          </Typography>
          <Slider
            aria-label="视频默认倍速"
            value={clampRate(webview?.video.defaultRate ?? 1)}
            min={0.25}
            max={MAX_VIDEO_RATE}
            step={0.25}
            valueLabelDisplay="auto"
            disabled={fieldDisabled}
            onChange={(_, next) => {
              const v = Array.isArray(next) ? next[0] : next
              onChangeWebview(prev => ({
                ...prev,
                video: { ...prev.video, defaultRate: clampRate(Number(v)) },
              }))
            }}
          />
        </Box>

        <Typography variant="caption" color="text.secondary">
          倍速预设与快捷键映射（允许不带修饰键；在输入框/可编辑区域内不会抢按键）
        </Typography>

        <Stack spacing={1}>
          {(webview?.video.presets || []).map((preset, idx) => {
            const rowBusy = recordingPresetIndex === idx
            return (
              <WebviewPresetRow
                key={`${idx}-${preset.label}-${preset.rate}`}
                itemSx={itemSx}
                preset={preset}
                idx={idx}
                rowBusy={rowBusy}
                fieldDisabled={fieldDisabled}
                recordDisabled={!webview || busy || (recordingPresetIndex != null && !rowBusy)}
                onUpdate={patch => {
                  onChangeWebview(prev => ({
                    ...prev,
                    video: {
                      ...prev.video,
                      presets: prev.video.presets.map((it, i) => (i === idx ? { ...it, ...patch } : it)),
                    },
                  }))
                }}
                onToggleRecord={() => onToggleRecordPreset(idx)}
                onDelete={() => {
                  onChangeWebview(prev => ({
                    ...prev,
                    video: {
                      ...prev.video,
                      presets: prev.video.presets.filter((_, i) => i !== idx),
                    },
                  }))
                }}
              />
            )
          })}
        </Stack>

        <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap' }}>
          <Button
            size="small"
            variant="text"
            sx={hostButtonSx}
            disabled={fieldDisabled}
            onClick={() => {
              onChangeWebview(prev => ({
                ...prev,
                video: {
                  ...prev.video,
                  presets: prev.video.presets.concat([{ label: '新预设', rate: 2, shortcut: null }]),
                },
              }))
            }}
          >
            添加预设
          </Button>
          <Button
            size="small"
            variant="contained"
            sx={hostButtonSx}
            disabled={fieldDisabled}
            onClick={() => { if (webview) onSaveWebview(webview) }}
          >
            保存 WebView 设置
          </Button>
        </Stack>

        <Typography variant="caption" color={recordingPresetIndex != null ? 'warning.main' : 'text.secondary'}>
          {recordingPresetIndex != null ? '录制中…按下组合键（ESC 取消）。' : '提示：快捷键会在浏览窗口里即时生效。'}
        </Typography>
      </Box>
    </Stack>
  )
}

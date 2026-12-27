import {
  Box,
  Button,
  Stack,
  TextField,
  Typography,
  type Theme,
} from '@mui/material'
import { hostButtonSx, hostTextFieldSx } from '../hostUiStyles'
import { DEFAULT_WAKE_SHORTCUT } from './settingsTypes'

type SxFn = (theme: Theme) => Record<string, any>

export default function SettingsShortcutTab(props: {
  panelSx: SxFn
  noticeSx: SxFn
  dataDir: string
  current: string
  input: string
  recording: boolean
  recordHint: string
  wakeDisabled: boolean
  modeShortcutCurrent: string
  modeShortcutInput: string
  modeShortcutRecording: boolean
  modeShortcutHint: string
  modeDisabled: boolean
  onInputChange: (value: string) => void
  onToggleRecording: () => void
  onSaveWakeShortcut: (shortcut: string) => void
  onModeInputChange: (value: string) => void
  onToggleModeRecording: () => void
  onSaveModeShortcut: (shortcut: string) => void
}) {
  const {
    panelSx,
    noticeSx,
    dataDir,
    current,
    input,
    recording,
    recordHint,
    wakeDisabled,
    modeShortcutCurrent,
    modeShortcutInput,
    modeShortcutRecording,
    modeShortcutHint,
    modeDisabled,
    onInputChange,
    onToggleRecording,
    onSaveWakeShortcut,
    onModeInputChange,
    onToggleModeRecording,
    onSaveModeShortcut,
  } = props

  return (
    <Stack spacing={1.25}>
      <Box sx={panelSx}>
        <Typography variant="body2" sx={{ fontWeight: 700 }}>
          唤醒窗口快捷键
        </Typography>
        <Typography variant="caption" color="text.secondary">
          保存后立即生效，并写入 {dataDir ? `${dataDir}/__app/app.json` : 'data/__app/app.json'} 的 wakeShortcut
        </Typography>
      </Box>

      <Box sx={theme => ({ ...noticeSx(theme), display: 'flex', justifyContent: 'space-between', gap: 1 })}>
        <Typography variant="caption" color="text.secondary">
          当前
        </Typography>
        <Typography variant="caption" sx={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace' }}>
          {current || '-'}
        </Typography>
      </Box>

      <TextField
        label="新的组合"
        value={input}
        onChange={e => onInputChange(e.target.value)}
        placeholder="Ctrl+Alt+Space / Shift+Alt+KeyQ"
        size="small"
        autoComplete="off"
        helperText="用 + 连接，修饰键在前，主键在最后（例如 Ctrl+Alt+Space）"
        inputProps={{ readOnly: true, 'aria-readonly': true }}
        sx={hostTextFieldSx}
      />

      <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap' }}>
        <Button
          variant={recording ? 'contained' : 'text'}
          sx={hostButtonSx}
          color={recording ? 'warning' : 'primary'}
          disabled={wakeDisabled}
          onClick={onToggleRecording}
        >
          {recording ? '录制中…' : '开始录制'}
        </Button>
        <Button variant="text" sx={hostButtonSx} disabled={wakeDisabled} onClick={() => onSaveWakeShortcut(DEFAULT_WAKE_SHORTCUT)}>
          恢复默认
        </Button>
        <Button variant="text" sx={hostButtonSx} disabled={wakeDisabled} onClick={() => onSaveWakeShortcut('alt+Space')}>
          预设 Alt+Space（Windows）
        </Button>
        <Button variant="text" sx={hostButtonSx} disabled={wakeDisabled} onClick={() => onSaveWakeShortcut('control+alt+KeyQ')}>
          预设 Ctrl+Alt+Q
        </Button>
        <Button variant="text" sx={hostButtonSx} disabled={wakeDisabled} onClick={() => onSaveWakeShortcut('control+alt+KeyW')}>
          预设 Ctrl+Alt+W
        </Button>
      </Stack>

      <Box sx={noticeSx}>
        <Typography variant="caption" color={recording ? 'warning.main' : 'text.secondary'}>
          {recordHint}
        </Typography>
      </Box>

      <Box sx={panelSx}>
        <Typography variant="body2" sx={{ fontWeight: 700 }}>
          主窗口模式切换快捷键
        </Typography>
        <Typography variant="caption" color="text.secondary">
          按下后会在三种“主窗口模式”之间循环切换，并弹出小提醒。
        </Typography>
      </Box>

      <Box sx={theme => ({ ...noticeSx(theme), display: 'flex', justifyContent: 'space-between', gap: 1 })}>
        <Typography variant="caption" color="text.secondary">
          当前
        </Typography>
        <Typography variant="caption" sx={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace' }}>
          {modeShortcutCurrent || '-'}
        </Typography>
      </Box>

      <TextField
        label="新的组合"
        value={modeShortcutInput}
        onChange={e => onModeInputChange(e.target.value)}
        placeholder="点击“开始录制”"
        size="small"
        autoComplete="off"
        helperText="录制后会立即生效（用于循环切换主窗口模式）"
        inputProps={{ readOnly: true, 'aria-readonly': true }}
        sx={hostTextFieldSx}
      />

      <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap' }}>
        <Button
          variant={modeShortcutRecording ? 'contained' : 'text'}
          sx={hostButtonSx}
          color={modeShortcutRecording ? 'warning' : 'primary'}
          disabled={modeDisabled}
          onClick={onToggleModeRecording}
        >
          {modeShortcutRecording ? '录制中…' : '开始录制'}
        </Button>
        <Button variant="text" sx={hostButtonSx} disabled={modeDisabled} onClick={() => onSaveModeShortcut('')}>
          清除/关闭
        </Button>
      </Stack>

      <Box sx={noticeSx}>
        <Typography variant="caption" color={modeShortcutRecording ? 'warning.main' : 'text.secondary'}>
          {modeShortcutHint}
        </Typography>
      </Box>
    </Stack>
  )
}

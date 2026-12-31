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
import {
  SettingCardHeader,
  SettingStatusBadge,
  settingInsetTraySx,
  settingMonoSx,
} from './settingsUiParts'

const insetInputSx = {
  ...hostTextFieldSx,
  flex: '1 1 220px',
  '& .MuiOutlinedInput-root': {
    ...hostTextFieldSx['& .MuiOutlinedInput-root'],
    bgcolor: '#FFFFFF',
    '&:hover': { bgcolor: '#FFFFFF' },
  },
  '& input': { ...settingMonoSx },
} as const

const insetSecondaryBtnSx = {
  ...hostButtonSx,
  '&.MuiButton-text': {
    ...hostButtonSx['&.MuiButton-text'],
    bgcolor: '#FFFFFF',
    '&:hover': { bgcolor: 'rgba(255, 255, 255, 0.82)' },
  },
} as const

type SxFn = (theme: Theme) => Record<string, any>

export default function SettingsShortcutTab(props: {
  panelSx: SxFn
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
    <Stack spacing={1.75}>
      <Box sx={theme => ({ ...panelSx(theme), display: 'flex', flexDirection: 'column', gap: 1.5 })}>
        <SettingCardHeader
          title="唤醒窗口快捷键"
          description={`保存后立即生效，写入 ${dataDir ? `${dataDir}/__app/app.json` : 'data/__app/app.json'}。`}
        >
          <SettingStatusBadge
            tone={recording ? 'warning' : 'primary'}
            label={recording ? '等待按键…' : current || '未设置'}
            mono={!recording}
          />
        </SettingCardHeader>

        <Box sx={theme => ({ ...settingInsetTraySx(theme), display: 'flex', flexDirection: 'column', gap: 1.25 })}>
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
            <TextField
              value={input}
              onChange={e => onInputChange(e.target.value)}
              placeholder="Ctrl+Alt+Space / Shift+Alt+KeyQ"
              size="small"
              autoComplete="off"
              inputProps={{ readOnly: true, 'aria-readonly': true, 'aria-label': '唤醒窗口快捷键组合' }}
              sx={insetInputSx}
            />
            <Button
              size="small"
              variant="contained"
              sx={{ ...hostButtonSx, height: 36 }}
              color={recording ? 'warning' : 'primary'}
              disabled={wakeDisabled}
              onClick={onToggleRecording}
            >
              {recording ? '录制中…' : '开始录制'}
            </Button>
            <Button
              size="small"
              variant="text"
              sx={{ ...insetSecondaryBtnSx, height: 36 }}
              disabled={wakeDisabled}
              onClick={() => onSaveWakeShortcut(DEFAULT_WAKE_SHORTCUT)}
            >
              恢复默认
            </Button>
          </Stack>

          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, flexWrap: 'wrap' }}>
            <Typography variant="caption" color="text.secondary" sx={{ mr: 0.5 }}>
              常用预设：
            </Typography>
            <Button size="small" variant="text" sx={insetSecondaryBtnSx} disabled={wakeDisabled} onClick={() => onSaveWakeShortcut('alt+Space')}>
              Alt+Space
            </Button>
            <Button size="small" variant="text" sx={insetSecondaryBtnSx} disabled={wakeDisabled} onClick={() => onSaveWakeShortcut('control+alt+KeyQ')}>
              Ctrl+Alt+Q
            </Button>
            <Button size="small" variant="text" sx={insetSecondaryBtnSx} disabled={wakeDisabled} onClick={() => onSaveWakeShortcut('control+alt+KeyW')}>
              Ctrl+Alt+W
            </Button>
          </Box>

          <Typography variant="caption" color={recording ? 'warning.dark' : 'text.secondary'}>
            {recordHint}
          </Typography>
        </Box>
      </Box>

      <Box sx={theme => ({ ...panelSx(theme), display: 'flex', flexDirection: 'column', gap: 1.5 })}>
        <SettingCardHeader
          title="主窗口模式切换快捷键"
          description="按下后在默认、窗口、置顶三种主窗口模式之间循环切换，并弹出提醒。"
        >
          <SettingStatusBadge
            tone={modeShortcutRecording ? 'warning' : modeShortcutCurrent ? 'primary' : 'default'}
            label={modeShortcutRecording ? '等待按键…' : modeShortcutCurrent || '未设置'}
            mono={!modeShortcutRecording && Boolean(modeShortcutCurrent)}
          />
        </SettingCardHeader>

        <Box sx={theme => ({ ...settingInsetTraySx(theme), display: 'flex', flexDirection: 'column', gap: 1.25 })}>
          <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
            <TextField
              value={modeShortcutInput}
              onChange={e => onModeInputChange(e.target.value)}
              placeholder="点击“开始录制”录入组合键"
              size="small"
              autoComplete="off"
              inputProps={{ readOnly: true, 'aria-readonly': true, 'aria-label': '主窗口模式切换快捷键组合' }}
              sx={insetInputSx}
            />
            <Button
              size="small"
              variant="contained"
              sx={{ ...hostButtonSx, height: 36 }}
              color={modeShortcutRecording ? 'warning' : 'primary'}
              disabled={modeDisabled}
              onClick={onToggleModeRecording}
            >
              {modeShortcutRecording ? '录制中…' : '开始录制'}
            </Button>
            <Button
              size="small"
              variant="text"
              sx={{ ...insetSecondaryBtnSx, height: 36 }}
              disabled={modeDisabled}
              onClick={() => onSaveModeShortcut('')}
            >
              清除/关闭
            </Button>
          </Stack>

          <Typography variant="caption" color={modeShortcutRecording ? 'warning.dark' : 'text.secondary'}>
            {modeShortcutHint}
          </Typography>
        </Box>
      </Box>
    </Stack>
  )
}

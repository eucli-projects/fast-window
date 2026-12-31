import { useState } from 'react'
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Dialog,
  IconButton,
  Stack,
  TextField,
  Typography,
} from '@mui/material'
import { alpha } from '@mui/material/styles'
import CloseRoundedIcon from '@mui/icons-material/CloseRounded'
import DeleteOutlineRoundedIcon from '@mui/icons-material/DeleteOutlineRounded'
import {
  validateStoreSourceUrl,
  type StoreSource,
  type StoreSourcesState,
} from '../../appStore/storeSources'
import { hostButtonSx, hostDangerButtonSx, hostTextFieldSx } from '../hostUiStyles'
import { SettingStatusBadge, settingMonoSx } from '../settings/settingsUiParts'

type TestResultState =
  | { status: 'idle' }
  | { status: 'testing' }
  | { status: 'ok'; appCount: number }
  | { status: 'error'; message: string }

export function SourceListItem({
  source,
  active,
  onSelect,
  onRemove,
}: {
  source: StoreSource
  active: boolean
  onSelect: () => void
  onRemove: () => void
}) {
  return (
    <Box
      data-testid={`store-source-row-${source.id}`}
      sx={theme => ({
        borderRadius: '11px',
        px: 1.625,
        py: 1.375,
        bgcolor: active
          ? alpha(theme.palette.primary.main, 0.055)
          : alpha(theme.palette.text.primary, 0.032),
      })}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, minWidth: 0, flexWrap: 'wrap' }}>
          <Typography sx={{ fontSize: '0.86rem', fontWeight: 700, color: 'text.primary' }} noWrap>
            {source.name}
          </Typography>
          {source.builtin ? <SettingStatusBadge tone="primary" label="内置" /> : null}
          {active ? <SettingStatusBadge tone="success" label="当前使用" showDot /> : null}
        </Box>

        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.625, flexShrink: 0 }}>
          {!active ? (
            <Button
              variant="text"
              size="small"
              data-testid={`store-source-use-${source.id}`}
              onClick={onSelect}
              sx={{ ...hostButtonSx, height: 28, px: 1.25, fontSize: '0.74rem' }}
            >
              切换
            </Button>
          ) : null}
          {!source.builtin ? (
            <Button
              variant="text"
              size="small"
              aria-label={`删除商店 ${source.name}`}
              data-testid={`store-source-delete-${source.id}`}
              startIcon={<DeleteOutlineRoundedIcon sx={{ fontSize: 15 }} />}
              onClick={onRemove}
              sx={{ ...hostDangerButtonSx, height: 28, px: 1.125, fontSize: '0.74rem' }}
            >
              删除
            </Button>
          ) : null}
        </Box>
      </Box>

      <Typography
        sx={{
          ...settingMonoSx,
          fontSize: '0.71rem',
          color: 'text.secondary',
          opacity: 0.85,
          mt: 0.5,
          wordBreak: 'break-all',
          lineHeight: 1.45,
        }}
      >
        {source.url}
      </Typography>
    </Box>
  )
}

function TestFeedback({ state }: { state: TestResultState }) {
  if (state.status === 'idle') return null
  if (state.status === 'testing') {
    return (
      <Box sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.75 }}>
        <CircularProgress size={14} />
        <Typography sx={{ fontSize: '0.76rem', color: 'text.secondary' }}>正在测试连接…</Typography>
      </Box>
    )
  }
  if (state.status === 'ok') {
    return (
      <SettingStatusBadge
        tone="success"
        label={`连接正常 · 检测到 ${state.appCount} 款应用`}
        showDot
      />
    )
  }
  return (
    <Alert severity="error" sx={{ border: 0, borderRadius: '10px', py: 0.25, fontSize: '0.75rem' }}>
      {state.message}
    </Alert>
  )
}

export default function StoreSourcesDialog({
  open,
  state,
  onClose,
  onTestUrl,
  onAddSource,
  onSelectSource,
  onRemoveSource,
}: {
  open: boolean
  state: StoreSourcesState
  onClose: () => void
  onTestUrl: (url: string) => Promise<{ appCount: number }>
  onAddSource: (input: { name: string; url: string }) => Promise<{ ok: true } | { ok: false; error: string }>
  onSelectSource: (sourceId: string) => void
  onRemoveSource: (sourceId: string) => void
}) {
  const [urlInput, setUrlInput] = useState('')
  const [nameInput, setNameInput] = useState('')
  const [testState, setTestState] = useState<TestResultState>({ status: 'idle' })
  const [formError, setFormError] = useState('')
  const [adding, setAdding] = useState(false)

  const handleClose = () => {
    setFormError('')
    setTestState({ status: 'idle' })
    onClose()
  }

  const handleTest = async () => {
    setFormError('')
    const validated = validateStoreSourceUrl(urlInput)
    if (!validated.ok) {
      setTestState({ status: 'error', message: validated.error })
      return
    }
    setTestState({ status: 'testing' })
    try {
      const result = await onTestUrl(validated.url)
      setTestState({ status: 'ok', appCount: result.appCount })
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error || '连接失败')
      setTestState({ status: 'error', message: message.trim() || '连接失败' })
    }
  }

  const handleAdd = async () => {
    setFormError('')
    setAdding(true)
    try {
      const result = await onAddSource({ name: nameInput, url: urlInput })
      if (!result.ok) {
        setFormError(result.error)
        return
      }
      setUrlInput('')
      setNameInput('')
      setTestState({ status: 'idle' })
    } finally {
      setAdding(false)
    }
  }

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      fullWidth
      maxWidth="sm"
      slotProps={{
        paper: {
          'data-testid': 'store-sources-dialog',
          sx: {
            height: 'min(540px, calc(100vh - 64px))',
            borderRadius: '14px',
            bgcolor: '#FFFFFF',
            border: 0,
            boxShadow: `0 24px 54px -14px ${alpha('#1B162E', 0.24)}`,
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
          },
        } as Record<string, unknown>,
      }}
    >
      <Box
        sx={{
          px: 2.5,
          pt: 2.25,
          pb: 1.5,
          flexShrink: 0,
          display: 'flex',
          alignItems: 'flex-start',
          justifyContent: 'space-between',
          gap: 1.5,
        }}
      >
        <Box sx={{ minWidth: 0 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.875 }}>
            <Typography sx={{ fontSize: '1rem', fontWeight: 700, color: 'text.primary' }}>
              商店源管理
            </Typography>
            <SettingStatusBadge label={`共 ${state.sources.length} 个`} />
          </Box>
          <Typography sx={{ fontSize: '0.76rem', color: 'text.secondary', mt: 0.375 }}>
            添加自定义商店索引链接，测试连通后即可随时切换或移除
          </Typography>
        </Box>
        <IconButton
          aria-label="关闭商店源管理"
          size="small"
          onClick={handleClose}
          sx={theme => ({
            width: 30,
            height: 30,
            borderRadius: '9px',
            bgcolor: alpha(theme.palette.text.primary, 0.055),
            color: 'text.secondary',
            '&:hover': { bgcolor: alpha(theme.palette.text.primary, 0.1), color: 'text.primary' },
          })}
        >
          <CloseRoundedIcon sx={{ fontSize: 17 }} />
        </IconButton>
      </Box>

      <Box
        data-testid="store-sources-dialog-scroll"
        sx={{ flex: 1, minHeight: 0, overflowY: 'auto', px: 2.5, pb: 2.5 }}
      >
        <Box
          sx={theme => ({
            borderRadius: '12px',
            p: 2,
            bgcolor: alpha(theme.palette.text.primary, 0.032),
          })}
        >
          <Typography sx={{ fontSize: '0.84rem', fontWeight: 700, color: 'text.primary', mb: 1.25 }}>
            注册新商店
          </Typography>

          <Stack spacing={1.125}>
            <TextField
              size="small"
              fullWidth
              value={urlInput}
              onChange={event => {
                setUrlInput(event.target.value)
                setFormError('')
                if (testState.status !== 'idle') setTestState({ status: 'idle' })
              }}
              placeholder="商店目录链接（例如 https://.../catalog.json）"
              inputProps={{ 'aria-label': '商店链接' }}
              sx={{
                ...hostTextFieldSx,
                '& .MuiOutlinedInput-root': {
                  ...hostTextFieldSx['& .MuiOutlinedInput-root'],
                  bgcolor: '#FFFFFF',
                  '&:hover': { bgcolor: '#FFFFFF' },
                },
                '& .MuiOutlinedInput-input': { fontSize: '0.82rem', py: 0.95 },
              }}
            />

            <TextField
              size="small"
              fullWidth
              value={nameInput}
              onChange={event => {
                setNameInput(event.target.value)
                setFormError('')
              }}
              placeholder="商店名称（可选，留空将按链接自动命名）"
              inputProps={{ 'aria-label': '商店名称' }}
              sx={{
                ...hostTextFieldSx,
                '& .MuiOutlinedInput-root': {
                  ...hostTextFieldSx['& .MuiOutlinedInput-root'],
                  bgcolor: '#FFFFFF',
                  '&:hover': { bgcolor: '#FFFFFF' },
                },
                '& .MuiOutlinedInput-input': { fontSize: '0.82rem', py: 0.95 },
              }}
            />

            <Box
              sx={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 1,
                flexWrap: 'wrap',
                pt: 0.25,
              }}
            >
              <Box sx={{ flex: '1 1 200px', minWidth: 0 }}>
                {testState.status === 'testing' || testState.status === 'ok' ? (
                  <TestFeedback state={testState} />
                ) : null}
              </Box>

              <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75, flexShrink: 0 }}>
                <Button
                  variant="text"
                  size="small"
                  data-testid="store-source-test-btn"
                  disabled={!urlInput.trim() || testState.status === 'testing' || adding}
                  onClick={() => void handleTest()}
                  sx={{ ...hostButtonSx, height: 34, px: 1.75, fontSize: '0.8rem' }}
                >
                  测试
                </Button>
                <Button
                  variant="contained"
                  size="small"
                  data-testid="store-source-add-btn"
                  disabled={!urlInput.trim() || adding}
                  onClick={() => void handleAdd()}
                  sx={{ ...hostButtonSx, height: 34, px: 2, fontSize: '0.8rem', fontWeight: 600 }}
                >
                  添加
                </Button>
              </Box>
            </Box>

            {testState.status === 'error' ? <TestFeedback state={testState} /> : null}
            {formError ? (
              <Alert severity="error" sx={{ border: 0, borderRadius: '10px', py: 0.25, fontSize: '0.75rem' }}>
                {formError}
              </Alert>
            ) : null}
          </Stack>
        </Box>

        <Box sx={{ mt: 2.25 }}>
          <Typography sx={{ fontSize: '0.84rem', fontWeight: 700, color: 'text.primary', mb: 1.125 }}>
            已注册商店
          </Typography>
          <Stack spacing={1}>
            {state.sources.map(source => (
              <SourceListItem
                key={source.id}
                source={source}
                active={source.id === state.activeId}
                onSelect={() => onSelectSource(source.id)}
                onRemove={() => onRemoveSource(source.id)}
              />
            ))}
          </Stack>
        </Box>
      </Box>
    </Dialog>
  )
}

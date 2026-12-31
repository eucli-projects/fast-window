import { Box, IconButton, LinearProgress, Typography } from '@mui/material'
import { alpha } from '@mui/material/styles'
import CloseRoundedIcon from '@mui/icons-material/CloseRounded'
import { formatStoreBytes } from '../../appStore/storeVersionActions'
import type { StoreTaskSnapshot } from '../../appStore/storeTasks'

function taskPhaseLabel(task: StoreTaskSnapshot): string {
  if (task.cancelRequested) return '正在取消…'
  if (task.phase === 'downloading') return '下载中'
  if (task.phase === 'extracting') return '解压中'
  return task.action === 'update' ? '正在应用变更' : '正在安装'
}

function taskProgressDetail(task: StoreTaskSnapshot, percent: number | null): string {
  if (task.cancelRequested) return ''
  const done = task.progress?.done ?? 0
  const total = task.progress?.total
  if (task.phase === 'downloading') {
    if (typeof total === 'number' && total > 0) {
      return `${formatStoreBytes(done)} / ${formatStoreBytes(total)} · ${percent}%`
    }
    return formatStoreBytes(done)
  }
  if (task.phase === 'extracting' && typeof total === 'number' && total > 0) {
    return `${done} / ${total} 个文件 · ${percent}%`
  }
  return ''
}

export default function StoreTaskLine({
  task,
  onDismiss,
}: {
  task: StoreTaskSnapshot
  onDismiss: () => void
}) {
  if (task.status === 'running') {
    const done = task.progress?.done ?? 0
    const total = task.progress?.total
    const determinate = typeof total === 'number' && total > 0
    const percent = determinate ? Math.min(100, Math.round((done / total) * 100)) : null
    return (
      <Box
        onClick={event => event.stopPropagation()}
        sx={theme => ({
          borderRadius: '10px',
          px: 1.25,
          py: 1,
          bgcolor: alpha(theme.palette.primary.main, 0.06),
        })}
      >
        <LinearProgress
          variant={determinate ? 'determinate' : 'indeterminate'}
          value={percent ?? undefined}
          sx={theme => ({
            height: 6,
            borderRadius: '999px',
            bgcolor: alpha(theme.palette.primary.main, 0.14),
            '& .MuiLinearProgress-bar': { borderRadius: '999px' },
          })}
        />
        <Box sx={{ display: 'flex', justifyContent: 'space-between', gap: 1, mt: 0.625 }}>
          <Typography variant="caption" color="primary.main" sx={{ fontWeight: 600 }} noWrap>
            {taskPhaseLabel(task)}
          </Typography>
          <Typography
            variant="caption"
            color="text.secondary"
            sx={{ fontVariantNumeric: 'tabular-nums' }}
            noWrap
          >
            {taskProgressDetail(task, percent)}
          </Typography>
        </Box>
      </Box>
    )
  }

  const isFailed = task.status === 'failed'
  const isSucceeded = task.status === 'succeeded'
  const resultText = isSucceeded
    ? '操作已完成'
    : task.status === 'canceled'
      ? '已取消'
      : `失败：${task.error || '未知错误'}`

  return (
    <Box
      onClick={event => event.stopPropagation()}
      sx={theme => ({
        borderRadius: '9px',
        px: 1.125,
        py: 0.5,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 0.75,
        bgcolor: isFailed
          ? alpha(theme.palette.error.main, 0.09)
          : isSucceeded
            ? alpha(theme.palette.success.main, 0.1)
            : alpha(theme.palette.text.primary, 0.05),
      })}
    >
      <Typography
        variant="caption"
        sx={{
          color: isFailed ? 'error.main' : isSucceeded ? 'success.dark' : 'text.secondary',
          fontWeight: 550,
          wordBreak: 'break-word',
          lineHeight: 1.4,
        }}
      >
        {resultText}
      </Typography>
      <IconButton
        aria-label="清除任务结果"
        size="small"
        onClick={event => {
          event.stopPropagation()
          onDismiss()
        }}
        sx={{ p: 0.25, flexShrink: 0 }}
      >
        <CloseRoundedIcon sx={{ fontSize: 14 }} />
      </IconButton>
    </Box>
  )
}

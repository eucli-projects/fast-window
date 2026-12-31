import { useEffect, useState } from 'react'
import { Box, Button, Stack, TextField, Typography } from '@mui/material'
import {
  loadDevConsolePort,
  loadDevConsoleServerStatus,
  openDevConsole,
  saveDevConsolePort,
  type DevConsolePortView,
  type DevConsoleServerStatus,
} from '../devConsole/devConsoleApi'
import { IS_HOST_DEV_PROFILE } from '../hostProfile'
import { hostToast } from '../host/hostPrimitives'
import { hostButtonSx, hostTextFieldSx } from './hostUiStyles'
import {
  SettingCardHeader,
  SettingStatusBadge,
  settingInsetTraySx,
  type StatusTone,
} from './settings/settingsUiParts'

type HostDevToolsPanelProps = {
  panelSx: (theme: any) => any
}

function toast(message: string) {
  void hostToast(message)
}

function isValidDevPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1024 && port <= 65535
}

function serverStatusBadgeProps(status: DevConsoleServerStatus | null): {
  tone: StatusTone
  label: string
} {
  if (status?.listening) return { tone: 'success', label: `脚本入口 127.0.0.1:${status.port}` }
  if (status?.error) return { tone: 'error', label: '脚本入口启动失败' }
  return { tone: 'default', label: '脚本入口未启动' }
}

function portHelperText(portPinned: boolean, portView: DevConsolePortView | null): string {
  if (portPinned) {
    return `由 ${portView?.launchConfigFile ?? 'launch.local.json'} 按分支指定，本面板不可改`
  }
  if (portView) return `默认 ${portView.defaultPort}；fwin 需设为同一个值`
  return '仅在 dev 宿主可配置'
}

export default function HostDevToolsPanel({ panelSx }: HostDevToolsPanelProps) {
  const [openingConsole, setOpeningConsole] = useState(false)
  const [serverStatus, setServerStatus] = useState<DevConsoleServerStatus | null>(null)
  const [portView, setPortView] = useState<DevConsolePortView | null>(null)
  const [portInput, setPortInput] = useState('')
  const [savingPort, setSavingPort] = useState(false)

  useEffect(() => {
    void loadDevConsoleServerStatus()
      .then(setServerStatus)
      .catch(() => setServerStatus(null))
    void loadDevConsolePort()
      .then(view => {
        setPortView(view)
        setPortInput(String(view.port))
      })
      .catch(() => setPortView(null))
  }, [])

  if (!IS_HOST_DEV_PROFILE) return null

  const pendingPort = Number(portInput.trim())
  const portDirty = Boolean(portView && pendingPort !== portView.port)
  const portValid = isValidDevPort(pendingPort)
  // 端口由启动配置按分支指定时，宿主配置改不动它：输入与保存一起锁住，
  // 让人在面板里改一个永远不生效的值，比不给改更糟。
  const portPinned = portView?.source === 'launchConfig'
  const portInputDisabled = savingPort || !portView || portPinned
  const badge = serverStatusBadgeProps(serverStatus)
  const showActivePortNotice = Boolean(portView?.activePort && portView.activePort !== portView.port)

  async function savePort() {
    if (!portValid) {
      toast('端口需为 1024-65535 之间的整数')
      return
    }
    setSavingPort(true)
    try {
      const view = await saveDevConsolePort(pendingPort)
      setPortView(view)
      setPortInput(String(view.port))
      toast(`已保存端口 ${view.port}，重启宿主后生效`)
    } catch (error: any) {
      toast(String(error?.message || error || '保存端口失败'))
    } finally {
      setSavingPort(false)
    }
  }

  async function openConsole() {
    setOpeningConsole(true)
    try {
      await openDevConsole()
    } catch (error: any) {
      toast(String(error?.message || error || '打开 Dev 控制台失败'))
    } finally {
      setOpeningConsole(false)
    }
  }

  return (
    <Stack spacing={1.75}>
      <Box sx={theme => ({ ...panelSx(theme), display: 'flex', flexDirection: 'column', gap: 1.5 })}>
        <SettingCardHeader
          title="Dev 控制台"
          description="仅 dev 宿主显示。独立窗口可输入短命令调度宿主下的应用，同时开放本地脚本入口。"
        >
          <SettingStatusBadge
            tone={badge.tone}
            label={badge.label}
            title={serverStatus?.error}
            showDot
            mono={Boolean(serverStatus?.listening)}
          />
          <Button
            size="small"
            variant="contained"
            disabled={openingConsole}
            onClick={() => void openConsole()}
            sx={hostButtonSx}
          >
            打开 Dev 控制台
          </Button>
        </SettingCardHeader>

        <Box sx={settingInsetTraySx}>
          <Stack direction="row" spacing={1.25} sx={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
            <TextField
              size="small"
              label="脚本入口端口"
              value={portInput}
              onChange={event => setPortInput(event.target.value)}
              placeholder={String(portView?.defaultPort ?? 47821)}
              disabled={portInputDisabled}
              error={portInput.trim() !== '' && !portValid}
              helperText={portHelperText(portPinned, portView)}
              inputProps={{ 'aria-label': 'Dev 控制台端口' }}
              sx={{ ...hostTextFieldSx, minWidth: 200, flex: '1 1 200px' }}
            />
            <Button
              size="small"
              variant="text"
              disabled={portInputDisabled || !portDirty || !portValid}
              onClick={() => void savePort()}
              sx={{ ...hostButtonSx, mt: 0.5 }}
            >
              保存端口
            </Button>
          </Stack>
        </Box>

        {portPinned ? (
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
            要换这个分支的端口，请改启动配置里的 devConsolePort。
          </Typography>
        ) : null}

        {showActivePortNotice && portView ? (
          <Typography variant="caption" color="warning.dark" sx={{ display: 'block' }}>
            当前仍在 {portView.activePort} 上监听，重启宿主后切到 {portView.port}。
          </Typography>
        ) : null}
      </Box>

      <Box sx={panelSx}>
        <SettingCardHeader
          title="发布宿主发行版"
          description="宿主正式版已迁移至 GitHub Actions 云端发布（.github/workflows/release-host.yml）。请先执行 node scripts/bump-host-version.mjs --bump <patch|minor|major> 升版并合入 main，再手动触发工作流发布。"
        />
      </Box>
    </Stack>
  )
}

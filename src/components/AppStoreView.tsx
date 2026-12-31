import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Alert,
  Box,
  CircularProgress,
  IconButton,
  InputAdornment,
  Stack,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material'
import { alpha } from '@mui/material/styles'
import CloseRoundedIcon from '@mui/icons-material/CloseRounded'
import RefreshRoundedIcon from '@mui/icons-material/RefreshRounded'
import SearchRoundedIcon from '@mui/icons-material/SearchRounded'
import { pickAppInstallDir } from '../appStore/appInstaller'
import type { StoreAppEntry, StoreAppVersionEntry, StoreCatalog } from '../appStore/catalogTypes'
import { loadStoreAppStates, type StoreAppState } from '../appStore/localApps'
import {
  addCustomStoreSource,
  createDefaultStoreSourcesState,
  getActiveStoreSource,
  removeCustomStoreSource,
  selectStoreSource,
  type StoreSourcesState,
} from '../appStore/storeSources'
import { cancelStoreTask, dismissStoreTask, startStoreTask, type StoreTaskSnapshot } from '../appStore/storeTasks'
import {
  buildStoreConfirmCopy,
  filterStoreApps,
  type StoreCategoryFilter,
} from '../appStore/storeVersionActions'
import { useStoreTasks } from '../appStore/useStoreTasks'
import { hostToast } from '../host/hostPrimitives'
import { fetchMainStoreCatalog } from '../host/storeCatalog'
import { loadStoreSourcesState, saveStoreSourcesState } from '../host/storeSourcesPreferences'
import HostPageHeader from './HostPageHeader'
import { useHostAppearance } from './hostAppearance'
import {
  hostCanvasSx,
  hostPageRootSx,
  hostTextFieldSx,
  hostToggleGroupSx,
} from './hostUiStyles'
import StoreAppCard from './store/StoreAppCard'
import StoreAppDetailDrawer from './store/StoreAppDetailDrawer'
import StoreConfirmDialog, { type StoreConfirmSelection } from './store/StoreConfirmDialog'
import StoreSourceSwitcher from './store/StoreSourceSwitcher'
import StoreSourcesDialog from './store/StoreSourcesDialog'
import StoreVersionMenu from './store/StoreVersionMenu'

type Props = {
  onBack: () => void
}

type VersionMenuState = {
  app: StoreAppEntry
  anchorEl: HTMLElement
}

function toast(message: string) {
  void hostToast(message)
}

function splitAppsByType(apps: StoreAppEntry[]): { desktop: StoreAppEntry[]; service: StoreAppEntry[] } {
  const desktop: StoreAppEntry[] = []
  const service: StoreAppEntry[] = []
  for (const item of apps) {
    if (item.type === 'service-app') service.push(item)
    else desktop.push(item)
  }
  return { desktop, service }
}

export default function AppStoreView(props: Props) {
  const { onBack } = props

  const [sourcesState, setSourcesState] = useState<StoreSourcesState>(createDefaultStoreSourcesState)
  const [manageSourcesOpen, setManageSourcesOpen] = useState(false)
  const [catalog, setCatalog] = useState<StoreCatalog | null>(null)
  const [localApps, setLocalApps] = useState<Map<string, StoreAppState>>(new Map())
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<StoreCategoryFilter>('all')
  const [selectedAppId, setSelectedAppId] = useState<string | null>(null)
  const [versionMenu, setVersionMenu] = useState<VersionMenuState | null>(null)
  const [confirm, setConfirm] = useState<StoreConfirmSelection | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const requestSeqRef = useRef(0)

  useEffect(() => {
    return () => {
      abortRef.current?.abort()
    }
  }, [])

  const refreshLocalState = useCallback(async (storeIds: readonly string[]) => {
    const states = await loadStoreAppStates(storeIds)
    setLocalApps(states)
  }, [])

  const onTaskFinished = useCallback((task: StoreTaskSnapshot) => {
    if (task.status !== 'succeeded') return
    void refreshLocalState((catalog?.apps ?? []).map(item => item.id))
  }, [catalog, refreshLocalState])

  const tasks = useStoreTasks(onTaskFinished)

  const loadCatalogForUrl = useCallback(async (url: string) => {
    const requestId = ++requestSeqRef.current
    abortRef.current?.abort()
    const ac = new AbortController()
    abortRef.current = ac

    setLoading(true)
    setError('')
    try {
      const next = await fetchMainStoreCatalog(url, ac.signal)
      if (requestId !== requestSeqRef.current) return
      setCatalog(next)
      await refreshLocalState(next.apps.map(item => item.id))
    } catch (e: any) {
      if (requestId !== requestSeqRef.current) return
      const msg = String(e?.message || e || '').trim()
      const isAbort = String(e?.name || '') === 'AbortError' || msg.toLowerCase().includes('abort')
      setCatalog(null)
      setError(isAbort ? '加载超时或已取消，请重试' : (msg || '加载失败'))
    } finally {
      if (requestId === requestSeqRef.current) setLoading(false)
    }
  }, [refreshLocalState])

  useEffect(() => {
    let active = true
    void loadStoreSourcesState().then(loaded => {
      if (!active) return
      setSourcesState(loaded)
      void loadCatalogForUrl(getActiveStoreSource(loaded).url)
    })
    return () => {
      active = false
    }
  }, [loadCatalogForUrl])

  const persistSources = useCallback((next: StoreSourcesState) => {
    void saveStoreSourcesState(next).catch((e: any) => {
      toast(String(e?.message || e || '保存商店配置失败'))
    })
  }, [])

  const handleSelectSource = useCallback((sourceId: string) => {
    const next = selectStoreSource(sourcesState, sourceId)
    if (next === sourcesState) return
    setSourcesState(next)
    setSelectedAppId(null)
    setVersionMenu(null)
    persistSources(next)
    void loadCatalogForUrl(getActiveStoreSource(next).url)
  }, [loadCatalogForUrl, persistSources, sourcesState])

  const handleAddSource = useCallback(async (input: { name: string; url: string }) => {
    const result = addCustomStoreSource(sourcesState, input)
    if (!result.ok) return result
    setSourcesState(result.state)
    await saveStoreSourcesState(result.state)
    toast(`已添加商店「${result.added.name}」`)
    return { ok: true as const }
  }, [sourcesState])

  const handleRemoveSource = useCallback((sourceId: string) => {
    const next = removeCustomStoreSource(sourcesState, sourceId)
    if (next === sourcesState) return
    const activeChanged = next.activeId !== sourcesState.activeId
    setSourcesState(next)
    persistSources(next)
    if (activeChanged) {
      setSelectedAppId(null)
      setVersionMenu(null)
      void loadCatalogForUrl(getActiveStoreSource(next).url)
    }
  }, [loadCatalogForUrl, persistSources, sourcesState])

  const handleTestSourceUrl = useCallback(async (url: string) => {
    const probed = await fetchMainStoreCatalog(url)
    return { appCount: probed.apps.length }
  }, [])

  const handleCancel = useCallback(async (appId: string) => {
    try {
      await cancelStoreTask(appId)
    } catch (e: any) {
      toast(String(e?.message || e || '取消失败'))
    }
  }, [])

  const handleDismiss = useCallback(async (appId: string) => {
    try {
      await dismissStoreTask(appId)
    } catch (e: any) {
      toast(String(e?.message || e || '清除失败'))
    }
  }, [])

  const handleSelectVersion = useCallback((item: StoreAppEntry, version: StoreAppVersionEntry) => {
    setConfirm({ item, version })
  }, [])

  async function doConfirm() {
    if (!confirm) return
    const current = confirm
    setConfirm(null)
    setError('')
    const copy = buildStoreConfirmCopy(current.item, current.version, localApps.get(current.item.id))
    try {
      let installDir: string | undefined
      if (copy.taskAction === 'install') {
        const picked = await pickAppInstallDir()
        if (!picked) return
        installDir = picked
      }
      await startStoreTask({
        action: copy.taskAction,
        url: current.version.platforms.windows.downloadUrl,
        expectedSha256: current.version.platforms.windows.sha256,
        expectedId: current.item.id,
        expectedVersion: current.version.version,
        appName: current.item.name,
        installDir,
      })
    } catch (e: any) {
      setError(String(e?.message || e || '启动任务失败'))
    }
  }

  const activeSource = useMemo(() => getActiveStoreSource(sourcesState), [sourcesState])
  const allApps = catalog?.apps ?? []
  const counts = useMemo(() => {
    const split = splitAppsByType(allApps)
    return { all: allApps.length, desktop: split.desktop.length, service: split.service.length }
  }, [allApps])
  const filteredApps = useMemo(() => filterStoreApps(allApps, query, category), [allApps, query, category])
  const grouped = useMemo(() => splitAppsByType(filteredApps), [filteredApps])
  const selectedApp = useMemo(
    () => (selectedAppId ? allApps.find(app => app.id === selectedAppId) ?? null : null),
    [allApps, selectedAppId],
  )

  const hostAppearance = useHostAppearance()

  return (
    <Box sx={[hostPageRootSx, hostCanvasSx(hostAppearance.surfaceMode)]}>
      <HostPageHeader
        title="应用商店"
        onBack={onBack}
        translucent={hostAppearance.glassEnabled}
        leftSlot={(
          <StoreSourceSwitcher
            state={sourcesState}
            disabled={loading}
            onSelectSource={handleSelectSource}
            onOpenManage={() => setManageSourcesOpen(true)}
          />
        )}
        action={(
          <IconButton
            aria-label="刷新"
            size="small"
            onClick={() => void loadCatalogForUrl(activeSource.url)}
            disabled={loading}
          >
            <RefreshRoundedIcon fontSize="small" />
          </IconButton>
        )}
      />

      <StoreToolbar
        query={query}
        category={category}
        counts={counts}
        onQueryChange={setQuery}
        onCategoryChange={setCategory}
      />

      <Box
        data-testid="store-split-layout"
        sx={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          overflow: 'hidden',
          position: 'relative',
        }}
      >
        <StoreListPane
          error={error}
          loading={loading}
          hasCatalog={catalog !== null}
          filteredCount={filteredApps.length}
          grouped={grouped}
          query={query}
          localApps={localApps}
          tasks={tasks}
          selectedAppId={selectedApp?.id ?? null}
          surfaceMode={hostAppearance.surfaceMode}
          onResetFilter={() => { setQuery(''); setCategory('all') }}
          onSelectApp={app => setSelectedAppId(prev => (prev === app.id ? null : app.id))}
          onSelectVersion={handleSelectVersion}
          onOpenVersionMenu={(app, anchorEl) => setVersionMenu({ app, anchorEl })}
          onCancelTask={appId => void handleCancel(appId)}
          onDismissTask={appId => void handleDismiss(appId)}
        />

        <StoreAppDetailDrawer
          item={selectedApp}
          localState={selectedApp ? localApps.get(selectedApp.id) : undefined}
          task={selectedApp ? tasks.get(selectedApp.id) : undefined}
          surfaceMode={hostAppearance.surfaceMode}
          onClose={() => setSelectedAppId(null)}
          onSelectVersion={ver => {
            if (selectedApp) handleSelectVersion(selectedApp, ver)
          }}
          onOpenVersionMenu={anchorEl => {
            if (selectedApp) setVersionMenu({ app: selectedApp, anchorEl })
          }}
          onCancelTask={() => {
            if (selectedApp) void handleCancel(selectedApp.id)
          }}
          onDismissTask={() => {
            if (selectedApp) void handleDismiss(selectedApp.id)
          }}
        />
      </Box>

      <StoreVersionMenu
        anchorEl={versionMenu?.anchorEl ?? null}
        item={versionMenu?.app ?? null}
        localState={versionMenu ? localApps.get(versionMenu.app.id) : undefined}
        busy={Boolean(versionMenu && tasks.get(versionMenu.app.id)?.status === 'running')}
        onClose={() => setVersionMenu(null)}
        onSelectVersion={ver => {
          if (versionMenu) handleSelectVersion(versionMenu.app, ver)
        }}
      />

      <StoreConfirmDialog
        confirm={confirm}
        localState={confirm ? localApps.get(confirm.item.id) : undefined}
        onClose={() => setConfirm(null)}
        onConfirm={() => void doConfirm()}
      />

      <StoreSourcesDialog
        open={manageSourcesOpen}
        state={sourcesState}
        onClose={() => setManageSourcesOpen(false)}
        onTestUrl={handleTestSourceUrl}
        onAddSource={handleAddSource}
        onSelectSource={handleSelectSource}
        onRemoveSource={handleRemoveSource}
      />
    </Box>
  )
}

function StoreListPane({
  error,
  loading,
  hasCatalog,
  filteredCount,
  grouped,
  query,
  localApps,
  tasks,
  selectedAppId,
  surfaceMode,
  onResetFilter,
  onSelectApp,
  onSelectVersion,
  onOpenVersionMenu,
  onCancelTask,
  onDismissTask,
}: {
  error: string
  loading: boolean
  hasCatalog: boolean
  filteredCount: number
  grouped: { desktop: StoreAppEntry[]; service: StoreAppEntry[] }
  query: string
  localApps: Map<string, StoreAppState>
  tasks: Map<string, StoreTaskSnapshot>
  selectedAppId: string | null
  surfaceMode: 'solid' | 'glass'
  onResetFilter: () => void
  onSelectApp: (app: StoreAppEntry) => void
  onSelectVersion: (app: StoreAppEntry, version: StoreAppVersionEntry) => void
  onOpenVersionMenu: (app: StoreAppEntry, anchorEl: HTMLElement) => void
  onCancelTask: (appId: string) => void
  onDismissTask: (appId: string) => void
}) {
  return (
    <Box
      data-testid="store-list-pane"
      sx={{
        flex: '1 1 0%',
        minWidth: 0,
        height: '100%',
        overflowY: 'auto',
        overflowX: 'hidden',
        px: 2.5,
        pt: 1.5,
        pb: 3,
        boxSizing: 'border-box',
      }}
    >
      <Stack spacing={2.5}>
        {error ? (
          <Alert severity="error" sx={{ border: 0, borderRadius: '10px' }}>
            {error}
          </Alert>
        ) : null}

        {loading ? (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.25, py: 4, justifyContent: 'center' }}>
            <CircularProgress size={18} />
            <Typography variant="body2" color="text.secondary">
              正在获取应用目录…
            </Typography>
          </Box>
        ) : null}

        {!loading && hasCatalog ? (
          filteredCount === 0 ? (
            <StoreEmptyState query={query} onReset={onResetFilter} />
          ) : (
            <>
              {grouped.desktop.length > 0 ? (
                <StoreSectionBlock
                  title="桌面应用"
                  count={grouped.desktop.length}
                  items={grouped.desktop}
                  localApps={localApps}
                  tasks={tasks}
                  selectedAppId={selectedAppId}
                  surfaceMode={surfaceMode}
                  onSelectApp={onSelectApp}
                  onSelectVersion={onSelectVersion}
                  onOpenVersionMenu={onOpenVersionMenu}
                  onCancelTask={onCancelTask}
                  onDismissTask={onDismissTask}
                />
              ) : null}

              {grouped.service.length > 0 ? (
                <StoreSectionBlock
                  title="服务应用"
                  count={grouped.service.length}
                  items={grouped.service}
                  localApps={localApps}
                  tasks={tasks}
                  selectedAppId={selectedAppId}
                  surfaceMode={surfaceMode}
                  onSelectApp={onSelectApp}
                  onSelectVersion={onSelectVersion}
                  onOpenVersionMenu={onOpenVersionMenu}
                  onCancelTask={onCancelTask}
                  onDismissTask={onDismissTask}
                />
              ) : null}
            </>
          )
        ) : null}
      </Stack>
    </Box>
  )
}

function StoreToolbar({
  query,
  category,
  counts,
  onQueryChange,
  onCategoryChange,
}: {
  query: string
  category: StoreCategoryFilter
  counts: { all: number; desktop: number; service: number }
  onQueryChange: (next: string) => void
  onCategoryChange: (next: StoreCategoryFilter) => void
}) {
  return (
    <Box
      data-testid="store-toolbar"
      sx={{
        px: 2.5,
        pt: 1.5,
        pb: 0.75,
        flexShrink: 0,
        display: 'grid',
        gridTemplateColumns: {
          xs: '1fr',
          md: 'minmax(max-content, 1fr) minmax(300px, 520px) minmax(0, 1fr)',
        },
        alignItems: 'center',
        gap: 1.5,
      }}
    >
      <Box sx={{ justifySelf: 'start' }}>
        <ToggleButtonGroup
          exclusive
          value={category}
          aria-label="应用分类筛选"
          onChange={(_event, next: StoreCategoryFilter | null) => {
            if (next) onCategoryChange(next)
          }}
          sx={hostToggleGroupSx}
        >
          <ToggleButton value="all" aria-label="全部应用">
            全部{counts.all > 0 ? ` (${counts.all})` : ''}
          </ToggleButton>
          <ToggleButton value="desktop-app" aria-label="桌面应用">
            桌面应用{counts.desktop > 0 ? ` (${counts.desktop})` : ''}
          </ToggleButton>
          <ToggleButton value="service-app" aria-label="服务应用">
            服务应用{counts.service > 0 ? ` (${counts.service})` : ''}
          </ToggleButton>
        </ToggleButtonGroup>
      </Box>

      <TextField
        size="small"
        fullWidth
        data-testid="store-search-field"
        value={query}
        onChange={event => onQueryChange(event.target.value)}
        placeholder="搜索应用、简介或快捷指令…"
        inputProps={{ 'aria-label': '搜索商店应用' }}
        sx={{
          ...hostTextFieldSx,
          justifySelf: 'center',
          width: '100%',
          '& .MuiOutlinedInput-input': {
            py: 0.875,
            fontSize: '0.82rem',
          },
        }}
        InputProps={{
          startAdornment: (
            <InputAdornment position="start" sx={{ mr: 0.5 }}>
              <SearchRoundedIcon sx={{ fontSize: 17, color: 'text.secondary', opacity: 0.7 }} />
            </InputAdornment>
          ),
          endAdornment: query ? (
            <InputAdornment position="end">
              <IconButton aria-label="清空搜索" size="small" onClick={() => onQueryChange('')} sx={{ p: 0.25 }}>
                <CloseRoundedIcon sx={{ fontSize: 15 }} />
              </IconButton>
            </InputAdornment>
          ) : undefined,
        }}
      />

      <Box aria-hidden sx={{ display: { xs: 'none', md: 'block' } }} />
    </Box>
  )
}

function StoreSectionBlock({
  title,
  count,
  items,
  localApps,
  tasks,
  selectedAppId,
  surfaceMode,
  onSelectApp,
  onSelectVersion,
  onOpenVersionMenu,
  onCancelTask,
  onDismissTask,
}: {
  title: string
  count: number
  items: StoreAppEntry[]
  localApps: Map<string, StoreAppState>
  tasks: Map<string, StoreTaskSnapshot>
  selectedAppId: string | null
  surfaceMode: 'solid' | 'glass'
  onSelectApp: (app: StoreAppEntry) => void
  onSelectVersion: (app: StoreAppEntry, version: StoreAppVersionEntry) => void
  onOpenVersionMenu: (app: StoreAppEntry, anchorEl: HTMLElement) => void
  onCancelTask: (appId: string) => void
  onDismissTask: (appId: string) => void
}) {
  return (
    <Box>
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.875, mb: 1.25 }}>
        <Typography
          sx={{
            fontSize: '0.86rem',
            fontWeight: 700,
            letterSpacing: '-0.01em',
            color: 'text.primary',
          }}
        >
          {title}
        </Typography>
        <Box
          component="span"
          sx={theme => ({
            px: 0.875,
            py: 0.175,
            borderRadius: '8px',
            bgcolor: alpha(theme.palette.text.primary, 0.06),
            color: 'text.secondary',
            fontSize: '0.72rem',
            fontWeight: 600,
            fontVariantNumeric: 'tabular-nums',
          })}
        >
          {count}
        </Box>
      </Box>

      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(292px, 1fr))',
          gap: 1.5,
          alignItems: 'stretch',
        }}
      >
        {items.map(item => (
          <StoreAppCard
            key={item.id}
            item={item}
            localState={localApps.get(item.id)}
            selected={selectedAppId === item.id}
            task={tasks.get(item.id)}
            surfaceMode={surfaceMode}
            onSelect={() => onSelectApp(item)}
            onSelectVersion={version => onSelectVersion(item, version)}
            onOpenVersionMenu={anchorEl => onOpenVersionMenu(item, anchorEl)}
            onCancelTask={() => onCancelTask(item.id)}
            onDismissTask={() => onDismissTask(item.id)}
          />
        ))}
      </Box>
    </Box>
  )
}

function StoreEmptyState({ query, onReset }: { query: string; onReset: () => void }) {
  return (
    <Box
      sx={theme => ({
        borderRadius: '14px',
        px: 3,
        py: 5,
        textAlign: 'center',
        bgcolor: alpha(theme.palette.text.primary, 0.03),
      })}
    >
      <Typography sx={{ fontSize: '0.9rem', fontWeight: 650, color: 'text.primary' }}>
        {query.trim() ? `未找到与「${query.trim()}」匹配的应用` : '当前分类暂无应用'}
      </Typography>
      <Typography sx={{ fontSize: '0.78rem', color: 'text.secondary', mt: 0.5 }}>
        试试调整关键词或切换回全部分类
      </Typography>
      <Typography
        component="button"
        type="button"
        onClick={onReset}
        sx={theme => ({
          mt: 1.5,
          border: 0,
          cursor: 'pointer',
          borderRadius: '9px',
          px: 1.75,
          py: 0.75,
          bgcolor: alpha(theme.palette.primary.main, 0.1),
          color: theme.palette.primary.main,
          fontSize: '0.78rem',
          fontWeight: 600,
          '&:hover': { bgcolor: alpha(theme.palette.primary.main, 0.16) },
        })}
      >
        重置筛选
      </Typography>
    </Box>
  )
}

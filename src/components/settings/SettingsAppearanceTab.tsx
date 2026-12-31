import {
  Box,
  Button,
  FormControlLabel,
  IconButton,
  Slider,
  Stack,
  Switch,
  Typography,
  type Theme,
} from '@mui/material'
import DeleteRoundedIcon from '@mui/icons-material/DeleteRounded'
import WallpaperViewEditorDialog from '../WallpaperViewEditorDialog'
import { hostButtonSx } from '../hostUiStyles'
import type { WallpaperSettings, WallpaperView } from '../../wallpaper'

type PanelSxFn = (theme: Theme) => Record<string, any>

function sliderNumber(value: number | number[]): number {
  return typeof value === 'number' ? value : value[0] ?? 0
}

function WallpaperPreviewBox(props: {
  wallpaper: WallpaperSettings | null
  wallpaperBaseUrl: string
  wallpaperView: WallpaperView
}) {
  const { wallpaper, wallpaperBaseUrl, wallpaperView } = props
  return (
    <Box
      sx={{
        position: 'relative',
        height: 120,
        borderRadius: 2,
        overflow: 'hidden',
        bgcolor: 'action.hover',
      }}
    >
      {wallpaper?.filePath ? (
        <>
          <Box
            component="img"
            alt=""
            draggable={false}
            src={`${wallpaperBaseUrl}?rev=${wallpaper.rev ?? 0}`}
            aria-hidden
            sx={{
              position: 'absolute',
              inset: 0,
              width: '100%',
              height: '100%',
              objectFit: 'cover',
              objectPosition: `${wallpaperView.x}% ${wallpaperView.y}%`,
              transform: `scale(${(wallpaperView.scale || 1) * 1.05})`,
              transformOrigin: `${wallpaperView.x}% ${wallpaperView.y}%`,
              opacity: Math.max(0, Math.min(1, wallpaper.opacity || 0)),
              filter: `blur(${Math.max(0, Math.min(40, wallpaper.blur || 0))}px)`,
            }}
          />
          <Box sx={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <Typography
              variant="caption"
              sx={{ px: 1, py: 0.25, borderRadius: 999, bgcolor: 'rgba(0,0,0,0.35)', color: '#fff' }}
            >
              预览
            </Typography>
          </Box>
        </>
      ) : (
        <Box sx={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <Typography variant="caption" color="text.secondary">
            未设置壁纸
          </Typography>
        </Box>
      )}
    </Box>
  )
}

function WallpaperThumbnailGallery(props: {
  wallpaper: WallpaperSettings | null
  wallpaperBaseUrl: string
  busy: boolean
  onSelect: (id: string) => void
  onDelete: (id: string) => void
}) {
  const { wallpaper, wallpaperBaseUrl, busy, onSelect, onDelete } = props
  if (!Array.isArray(wallpaper?.items) || !wallpaper.items.length) return null
  return (
    <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
      {wallpaper.items.map(it => {
        const active = !!wallpaper.activeId && wallpaper.activeId === it.id
        const thumbUrl = `${wallpaperBaseUrl}?id=${encodeURIComponent(it.id)}&rev=${it.rev ?? 0}`
        return (
          <Box
            key={it.id}
            role="button"
            tabIndex={0}
            aria-label={active ? '当前壁纸' : '切换壁纸'}
            onClick={() => onSelect(it.id)}
            onKeyDown={e => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault()
                onSelect(it.id)
              }
            }}
            sx={{
              width: 88,
              height: 52,
              borderRadius: 1.5,
              overflow: 'hidden',
              position: 'relative',
              cursor: busy ? 'not-allowed' : 'pointer',
              pointerEvents: busy ? 'none' : 'auto',
              boxShadow: active ? 4 : 0,
              transform: active ? 'translateY(-1px)' : 'none',
              bgcolor: 'action.hover',
            }}
          >
            <Box
              aria-hidden
              sx={{
                position: 'absolute',
                inset: 0,
                backgroundImage: `url(${thumbUrl})`,
                backgroundSize: 'cover',
                backgroundPosition: 'center',
                transform: 'scale(1.02)',
              }}
            />
            <Box sx={{ position: 'absolute', top: 2, right: 2 }}>
              <IconButton
                aria-label="删除壁纸"
                size="small"
                color="error"
                onClick={e => {
                  e.stopPropagation()
                  onDelete(it.id)
                }}
                sx={{
                  bgcolor: 'rgba(0,0,0,0.35)',
                  color: '#fff',
                  '&:hover': { bgcolor: 'rgba(0,0,0,0.55)' },
                }}
              >
                <DeleteRoundedIcon fontSize="inherit" />
              </IconButton>
            </Box>
          </Box>
        )
      })}
    </Box>
  )
}

function WallpaperTuningSliders(props: {
  wallpaper: WallpaperSettings | null
  disabled: boolean
  onPreviewChange: (wallpaper: WallpaperSettings | null) => void
  onApplySettings: (next: {
    opacity?: number
    blur?: number
    titlebarOpacity?: number
    titlebarBlur?: number
  }) => void
}) {
  const { wallpaper, disabled, onPreviewChange, onApplySettings } = props
  const opacityPct = Math.round(((wallpaper?.opacity ?? 0.65) || 0) * 100)
  const blurPx = Math.round((wallpaper?.blur ?? 0) || 0)
  const titlebarOpacityPct = Math.round(((wallpaper?.titlebarOpacity ?? 0.62) || 0) * 100)
  const titlebarBlurPx = Math.round((wallpaper?.titlebarBlur ?? 12) || 0)

  return (
    <>
      <Box>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
          透明度：{opacityPct}%
        </Typography>
        <Slider
          value={opacityPct}
          min={0}
          max={100}
          step={1}
          disabled={disabled}
          onChange={(_, v) => {
            const val = sliderNumber(v)
            onPreviewChange(wallpaper ? { ...wallpaper, opacity: val / 100 } : wallpaper)
          }}
          onChangeCommitted={(_, v) => onApplySettings({ opacity: sliderNumber(v) / 100 })}
          aria-label="壁纸透明度"
        />
      </Box>

      <Box>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
          模糊：{blurPx}px
        </Typography>
        <Slider
          value={blurPx}
          min={0}
          max={40}
          step={1}
          disabled={disabled}
          onChange={(_, v) => {
            const val = sliderNumber(v)
            onPreviewChange(wallpaper ? { ...wallpaper, blur: val } : wallpaper)
          }}
          onChangeCommitted={(_, v) => onApplySettings({ blur: sliderNumber(v) })}
          aria-label="壁纸模糊程度"
        />
      </Box>

      <Box>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
          顶部栏透明度（仅壁纸启用时生效）：{titlebarOpacityPct}%
        </Typography>
        <Slider
          value={titlebarOpacityPct}
          min={0}
          max={100}
          step={1}
          disabled={disabled}
          onChange={(_, v) => {
            const val = sliderNumber(v)
            onPreviewChange(wallpaper ? { ...wallpaper, titlebarOpacity: val / 100 } : wallpaper)
          }}
          onChangeCommitted={(_, v) => onApplySettings({ titlebarOpacity: sliderNumber(v) / 100 })}
          aria-label="顶部栏透明度"
        />
      </Box>

      <Box>
        <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>
          顶部栏磨砂（仅壁纸启用时生效）：{titlebarBlurPx}px
        </Typography>
        <Slider
          value={titlebarBlurPx}
          min={0}
          max={40}
          step={1}
          disabled={disabled}
          onChange={(_, v) => {
            const val = sliderNumber(v)
            onPreviewChange(wallpaper ? { ...wallpaper, titlebarBlur: val } : wallpaper)
          }}
          onChangeCommitted={(_, v) => onApplySettings({ titlebarBlur: sliderNumber(v) })}
          aria-label="顶部栏磨砂程度"
        />
      </Box>
    </>
  )
}

export default function SettingsAppearanceTab(props: {
  panelSx: PanelSxFn
  wallpaper: WallpaperSettings | null
  wallpaperBaseUrl: string
  wallpaperView: WallpaperView
  wallpaperViewOpen: boolean
  targetAspect: number
  busy: boolean
  onChooseWallpaperImage: () => void
  onOpenWallpaperView: () => void
  onCloseWallpaperView: () => void
  onSaveWallpaperView: (view: WallpaperView) => void
  onSelectWallpaper: (id: string) => void
  onDeleteWallpaper: (id: string) => void
  onPreviewChange: (wallpaper: WallpaperSettings | null) => void
  onApplySettings: (next: {
    enabled?: boolean
    opacity?: number
    blur?: number
    titlebarOpacity?: number
    titlebarBlur?: number
  }) => void
}) {
  const {
    panelSx,
    wallpaper,
    wallpaperBaseUrl,
    wallpaperView,
    wallpaperViewOpen,
    targetAspect,
    busy,
    onChooseWallpaperImage,
    onOpenWallpaperView,
    onCloseWallpaperView,
    onSaveWallpaperView,
    onSelectWallpaper,
    onDeleteWallpaper,
    onPreviewChange,
    onApplySettings,
  } = props
  const controlsDisabled = busy || !wallpaper?.filePath

  return (
    <Stack spacing={1.25}>
      <Box sx={theme => ({ ...panelSx(theme), display: 'grid', gap: 1 })}>
        <Box>
          <Typography variant="body2" sx={{ fontWeight: 700 }}>
            壁纸背景（主窗口）
          </Typography>
          <Typography variant="caption" color="text.secondary">
            仅影响宿主主窗口；可调透明度与模糊，不影响独立应用窗口。
          </Typography>
        </Box>

        <WallpaperPreviewBox
          wallpaper={wallpaper}
          wallpaperBaseUrl={wallpaperBaseUrl}
          wallpaperView={wallpaperView}
        />

        <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
          <Button size="small" variant="text" sx={hostButtonSx} onClick={onChooseWallpaperImage} disabled={busy}>
            添加壁纸
          </Button>
          <Button
            size="small"
            variant="text"
            sx={hostButtonSx}
            onClick={onOpenWallpaperView}
            disabled={controlsDisabled}
          >
            调整取景
          </Button>
        </Box>

        {wallpaper?.filePath ? (
          <WallpaperViewEditorDialog
            open={wallpaperViewOpen}
            imageUrl={`${wallpaperBaseUrl}?rev=${wallpaper.rev ?? 0}`}
            targetAspect={targetAspect}
            initialView={wallpaperView}
            onClose={onCloseWallpaperView}
            onSave={onSaveWallpaperView}
          />
        ) : null}

        <WallpaperThumbnailGallery
          wallpaper={wallpaper}
          wallpaperBaseUrl={wallpaperBaseUrl}
          busy={busy}
          onSelect={onSelectWallpaper}
          onDelete={onDeleteWallpaper}
        />

        <FormControlLabel
          sx={{ m: 0 }}
          control={
            <Switch
              checked={!!wallpaper?.enabled}
              disabled={controlsDisabled}
              onChange={e => onApplySettings({ enabled: e.target.checked })}
              inputProps={{ 'aria-label': '启用壁纸背景' }}
            />
          }
          label={wallpaper?.enabled ? '已启用' : '未启用'}
        />

        <WallpaperTuningSliders
          wallpaper={wallpaper}
          disabled={controlsDisabled}
          onPreviewChange={onPreviewChange}
          onApplySettings={onApplySettings}
        />
      </Box>
    </Stack>
  )
}

import {
  Box,
  Button,
  IconButton,
  Slider,
  Stack,
  Switch,
  Typography,
  type Theme,
} from '@mui/material'
import { alpha } from '@mui/material/styles'
import DeleteRoundedIcon from '@mui/icons-material/DeleteRounded'
import WallpaperViewEditorDialog from '../WallpaperViewEditorDialog'
import { hostButtonSx } from '../hostUiStyles'
import type { WallpaperSettings, WallpaperView } from '../../wallpaper'
import { SettingCardHeader, SettingStatusBadge, settingInsetTraySx } from './settingsUiParts'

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
      sx={theme => ({
        position: 'relative',
        height: 152,
        borderRadius: '10px',
        overflow: 'hidden',
        bgcolor: alpha(theme.palette.text.primary, 0.045),
      })}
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
          <Box sx={{ position: 'absolute', bottom: 10, right: 10 }}>
            <Typography
              variant="caption"
              sx={{
                px: 1.125,
                py: 0.35,
                borderRadius: '8px',
                bgcolor: 'rgba(18, 16, 28, 0.48)',
                backdropFilter: 'blur(6px)',
                color: '#fff',
                fontWeight: 500,
              }}
            >
              预览
            </Typography>
          </Box>
        </>
      ) : (
        <Box sx={{ height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 0.5 }}>
          <Typography variant="body2" color="text.secondary" sx={{ fontWeight: 500 }}>
            未设置壁纸
          </Typography>
          <Typography variant="caption" color="text.disabled">
            添加图片后可自定义取景、透明度与磨砂质感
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
            sx={theme => ({
              width: 92,
              height: 54,
              borderRadius: '8px',
              overflow: 'hidden',
              position: 'relative',
              cursor: busy ? 'not-allowed' : 'pointer',
              pointerEvents: busy ? 'none' : 'auto',
              boxShadow: active ? `0 0 0 2.5px ${theme.palette.primary.main}` : 'none',
              transform: active ? 'translateY(-1px)' : 'none',
              transition: 'transform 160ms ease, box-shadow 160ms ease',
              bgcolor: 'action.hover',
            })}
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
            <Box sx={{ position: 'absolute', top: 3, right: 3 }}>
              <IconButton
                aria-label="删除壁纸"
                size="small"
                color="error"
                onClick={e => {
                  e.stopPropagation()
                  onDelete(it.id)
                }}
                sx={{
                  p: 0.35,
                  bgcolor: 'rgba(18, 16, 28, 0.45)',
                  color: '#fff',
                  '&:hover': { bgcolor: 'rgba(18, 16, 28, 0.7)' },
                }}
              >
                <DeleteRoundedIcon sx={{ fontSize: 14 }} />
              </IconButton>
            </Box>
          </Box>
        )
      })}
    </Box>
  )
}

function SliderCell(props: {
  label: string
  valueText: string
  value: number
  min: number
  max: number
  disabled: boolean
  ariaLabel: string
  onChange: (value: number) => void
  onCommit: (value: number) => void
}) {
  const { label, valueText, value, min, max, disabled, ariaLabel, onChange, onCommit } = props
  return (
    <Box sx={settingInsetTraySx}>
      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 1, mb: 0.25 }}>
        <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 550 }}>
          {label}
        </Typography>
        <Typography
          variant="caption"
          sx={{ fontWeight: 650, color: disabled ? 'text.disabled' : 'primary.main', fontVariantNumeric: 'tabular-nums' }}
        >
          {valueText}
        </Typography>
      </Box>
      <Slider
        size="small"
        value={value}
        min={min}
        max={max}
        step={1}
        disabled={disabled}
        onChange={(_, v) => onChange(sliderNumber(v))}
        onChangeCommitted={(_, v) => onCommit(sliderNumber(v))}
        aria-label={ariaLabel}
        sx={{ py: 0.75 }}
      />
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
    <Box
      sx={{
        display: 'grid',
        gridTemplateColumns: { xs: '1fr', sm: '1fr 1fr' },
        gap: 1.25,
      }}
    >
      <SliderCell
        label="壁纸透明度"
        valueText={`${opacityPct}%`}
        value={opacityPct}
        min={0}
        max={100}
        disabled={disabled}
        ariaLabel="壁纸透明度"
        onChange={val => onPreviewChange(wallpaper ? { ...wallpaper, opacity: val / 100 } : wallpaper)}
        onCommit={val => onApplySettings({ opacity: val / 100 })}
      />
      <SliderCell
        label="壁纸模糊"
        valueText={`${blurPx}px`}
        value={blurPx}
        min={0}
        max={40}
        disabled={disabled}
        ariaLabel="壁纸模糊程度"
        onChange={val => onPreviewChange(wallpaper ? { ...wallpaper, blur: val } : wallpaper)}
        onCommit={val => onApplySettings({ blur: val })}
      />
      <SliderCell
        label="顶部栏透明度"
        valueText={`${titlebarOpacityPct}%`}
        value={titlebarOpacityPct}
        min={0}
        max={100}
        disabled={disabled}
        ariaLabel="顶部栏透明度"
        onChange={val => onPreviewChange(wallpaper ? { ...wallpaper, titlebarOpacity: val / 100 } : wallpaper)}
        onCommit={val => onApplySettings({ titlebarOpacity: val / 100 })}
      />
      <SliderCell
        label="顶部栏磨砂"
        valueText={`${titlebarBlurPx}px`}
        value={titlebarBlurPx}
        min={0}
        max={40}
        disabled={disabled}
        ariaLabel="顶部栏磨砂程度"
        onChange={val => onPreviewChange(wallpaper ? { ...wallpaper, titlebarBlur: val } : wallpaper)}
        onCommit={val => onApplySettings({ titlebarBlur: val })}
      />
    </Box>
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
    <Stack spacing={1.75}>
      <Box sx={theme => ({ ...panelSx(theme), display: 'flex', flexDirection: 'column', gap: 1.75 })}>
        <SettingCardHeader
          title="壁纸背景（主窗口）"
          description="仅影响宿主主窗口；可调透明度、模糊与顶部栏磨砂，不影响独立应用窗口。"
        >
          <SettingStatusBadge
            tone={wallpaper?.enabled ? 'success' : 'default'}
            label={wallpaper?.enabled ? '已启用' : '未启用'}
            showDot
          />
          <Switch
            checked={!!wallpaper?.enabled}
            disabled={controlsDisabled}
            onChange={e => onApplySettings({ enabled: e.target.checked })}
            inputProps={{ 'aria-label': '启用壁纸背景' }}
          />
        </SettingCardHeader>

        <WallpaperPreviewBox
          wallpaper={wallpaper}
          wallpaperBaseUrl={wallpaperBaseUrl}
          wallpaperView={wallpaperView}
        />

        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
          <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
            <Button size="small" variant="contained" sx={hostButtonSx} onClick={onChooseWallpaperImage} disabled={busy}>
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
            <Typography variant="caption" color="text.secondary">
              顶部栏透明度与磨砂仅在壁纸启用时生效
            </Typography>
          ) : null}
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

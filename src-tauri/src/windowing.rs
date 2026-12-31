use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::Manager;
use tauri_plugin_global_shortcut::Shortcut;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum MainWindowFocusMode {
    /// 失焦自动隐藏（原交互）
    #[default]
    AutoHide,
    /// 像普通窗口一样：失焦不隐藏（仅被其它窗口覆盖）
    Normal,
    /// 失焦不隐藏 + 一直置顶
    AlwaysOnTop,
}

#[derive(Default)]
pub(crate) struct WindowState {
    pub(crate) last_bounds: Mutex<Option<(tauri::PhysicalPosition<i32>, tauri::PhysicalSize<u32>)>>,
    pub(crate) save_seq: AtomicU64,
    pub(crate) focus_mode: Mutex<MainWindowFocusMode>,
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedWindowBounds {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

pub(crate) struct WakeShortcutState {
    pub(crate) current: Mutex<Shortcut>,
    pub(crate) paused: Mutex<bool>,
}

pub(crate) struct MainWindowModeShortcutState {
    pub(crate) current: Mutex<Option<Shortcut>>,
    pub(crate) paused: Mutex<bool>,
}

pub(crate) trait Boundsable {
    fn outer_position(&self) -> tauri::Result<tauri::PhysicalPosition<i32>>;
    fn inner_size(&self) -> tauri::Result<tauri::PhysicalSize<u32>>;
    fn set_position(&self, position: tauri::PhysicalPosition<i32>) -> tauri::Result<()>;
    fn set_size(&self, size: tauri::PhysicalSize<u32>) -> tauri::Result<()>;
    fn center(&self) -> tauri::Result<()>;
    fn available_monitors(&self) -> tauri::Result<Vec<tauri::Monitor>>;
}

impl Boundsable for tauri::Window {
    fn outer_position(&self) -> tauri::Result<tauri::PhysicalPosition<i32>> {
        tauri::Window::outer_position(self)
    }

    fn inner_size(&self) -> tauri::Result<tauri::PhysicalSize<u32>> {
        tauri::Window::inner_size(self)
    }

    fn set_position(&self, position: tauri::PhysicalPosition<i32>) -> tauri::Result<()> {
        tauri::Window::set_position(self, position)
    }

    fn set_size(&self, size: tauri::PhysicalSize<u32>) -> tauri::Result<()> {
        tauri::Window::set_size(self, size)
    }

    fn center(&self) -> tauri::Result<()> {
        tauri::Window::center(self)
    }

    fn available_monitors(&self) -> tauri::Result<Vec<tauri::Monitor>> {
        tauri::Window::available_monitors(self)
    }
}

impl Boundsable for tauri::WebviewWindow {
    fn outer_position(&self) -> tauri::Result<tauri::PhysicalPosition<i32>> {
        tauri::WebviewWindow::outer_position(self)
    }

    fn inner_size(&self) -> tauri::Result<tauri::PhysicalSize<u32>> {
        tauri::WebviewWindow::inner_size(self)
    }

    fn set_position(&self, position: tauri::PhysicalPosition<i32>) -> tauri::Result<()> {
        tauri::WebviewWindow::set_position(self, position)
    }

    fn set_size(&self, size: tauri::PhysicalSize<u32>) -> tauri::Result<()> {
        tauri::WebviewWindow::set_size(self, size)
    }

    fn center(&self) -> tauri::Result<()> {
        tauri::WebviewWindow::center(self)
    }

    fn available_monitors(&self) -> tauri::Result<Vec<tauri::Monitor>> {
        tauri::WebviewWindow::available_monitors(self)
    }
}

pub(crate) fn save_bounds_if_valid(window: &impl Boundsable, state: &WindowState) {
    let Ok(pos) = window.outer_position() else {
        return;
    };
    if pos.x <= -9000 || pos.y <= -9000 {
        return;
    }
    let Ok(size) = window.inner_size() else {
        return;
    };
    if size.width < 200 || size.height < 150 {
        return;
    }
    if let Ok(mut guard) = state.last_bounds.lock() {
        *guard = Some((pos, size));
    }
}

fn rect_intersects(
    a_pos: tauri::PhysicalPosition<i32>,
    a_size: tauri::PhysicalSize<u32>,
    b_pos: tauri::PhysicalPosition<i32>,
    b_size: tauri::PhysicalSize<u32>,
) -> bool {
    let ax1 = a_pos.x as i64;
    let ay1 = a_pos.y as i64;
    let ax2 = ax1 + a_size.width as i64;
    let ay2 = ay1 + a_size.height as i64;

    let bx1 = b_pos.x as i64;
    let by1 = b_pos.y as i64;
    let bx2 = bx1 + b_size.width as i64;
    let by2 = by1 + b_size.height as i64;

    ax1 < bx2 && ax2 > bx1 && ay1 < by2 && ay2 > by1
}

fn clamp_i32(v: i32, min: i32, max: i32) -> i32 {
    if v < min {
        return min;
    }
    if v > max {
        return max;
    }
    v
}

pub(crate) fn restore_bounds_or_center(window: &impl Boundsable, state: &WindowState) {
    let last = state.last_bounds.lock().ok().and_then(|g| *g);

    if let Some((pos, size)) = last {
        let monitors = window.available_monitors().unwrap_or_default();
        if monitors.is_empty() {
            let _ = window.set_size(size);
            let _ = window.set_position(pos);
            return;
        }

        let mut picked: Option<tauri::PhysicalRect<i32, u32>> = None;
        for m in &monitors {
            let wa = *m.work_area();
            if rect_intersects(
                pos,
                size,
                wa.position,
                tauri::PhysicalSize::new(wa.size.width, wa.size.height),
            ) {
                picked = Some(wa);
                break;
            }
        }

        if let Some(wa) = picked {
            let max_w = wa.size.width.max(1);
            let max_h = wa.size.height.max(1);
            let next_size = tauri::PhysicalSize::new(size.width.min(max_w), size.height.min(max_h));

            let min_x = wa.position.x;
            let min_y = wa.position.y;
            let max_x = wa.position.x + wa.size.width as i32 - next_size.width as i32;
            let max_y = wa.position.y + wa.size.height as i32 - next_size.height as i32;
            let next_pos = tauri::PhysicalPosition::new(
                clamp_i32(pos.x, min_x, max_x),
                clamp_i32(pos.y, min_y, max_y),
            );

            let _ = window.set_size(next_size);
            let _ = window.set_position(next_pos);
            return;
        }
    }

    let _ = window.center();
}

pub(crate) fn load_main_window_bounds_from_config(
    app: &tauri::AppHandle,
) -> Option<(tauri::PhysicalPosition<i32>, tauri::PhysicalSize<u32>)> {
    let map = crate::read_app_config_map(app);
    let raw = map.get(crate::MAIN_WINDOW_BOUNDS_KEY)?.clone();
    let parsed = serde_json::from_value::<PersistedWindowBounds>(raw).ok()?;

    if parsed.x <= -9000 || parsed.y <= -9000 {
        return None;
    }
    if parsed.width < 200 || parsed.height < 150 {
        return None;
    }
    if parsed.width > 20000 || parsed.height > 20000 {
        return None;
    }

    Some((
        tauri::PhysicalPosition::new(parsed.x, parsed.y),
        tauri::PhysicalSize::new(parsed.width, parsed.height),
    ))
}

pub(crate) fn persist_main_window_bounds(app: &tauri::AppHandle, state: &WindowState) {
    let saved = state.last_bounds.lock().ok().and_then(|g| *g);
    let Some((pos, size)) = saved else {
        return;
    };

    let bounds = PersistedWindowBounds {
        x: pos.x,
        y: pos.y,
        width: size.width,
        height: size.height,
    };

    let Ok(v) = serde_json::to_value(bounds) else {
        return;
    };
    if let Err(e) = crate::update_app_config_map(app, |map| {
        map.insert(crate::MAIN_WINDOW_BOUNDS_KEY.to_string(), v);
        Ok(())
    }) {
        eprintln!("[config] failed to persist main window bounds: {e}");
    }
}

pub(crate) fn schedule_persist_main_window_bounds(app: &tauri::AppHandle) {
    let state = app.state::<WindowState>();
    let next = state
        .save_seq
        .fetch_add(1, Ordering::Relaxed)
        .saturating_add(1);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(350)).await;
        let state = app.state::<WindowState>();
        if state.save_seq.load(Ordering::Relaxed) != next {
            return;
        }
        persist_main_window_bounds(&app, &state);
    });
}

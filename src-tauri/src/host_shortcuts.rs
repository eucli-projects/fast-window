#[cfg(debug_assertions)]
use std::path::Path;
use std::str::FromStr;

use serde::Serialize;
use serde_json::Value;
use tauri::Manager;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

#[cfg(target_os = "windows")]
use crate::auto_start;
use crate::browser_stack::*;
use crate::config_store::{app_config_path, read_app_config_map, update_app_config_map};
use crate::host_primitives::emit_toast;
use crate::wake_logic;
use crate::windowing::*;
use crate::{
    AUTO_START_KEY, DEFAULT_WAKE_SHORTCUT, MAIN_WINDOW_FOCUS_MODE_KEY,
    MAIN_WINDOW_MODE_SHORTCUT_KEY, WAKE_SHORTCUT_KEY,
};
#[cfg(target_os = "windows")]
use crate::AUTO_START_REG_VALUE;

#[cfg(debug_assertions)]
pub(crate) fn same_path(a: &Path, b: &Path) -> bool {
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(a), Ok(b)) => a == b,
        _ => a == b,
    }
}

#[derive(Clone, Serialize)]
pub(crate) struct AutoStartStatus {
    supported: bool,
    enabled: bool,
    scope: &'static str,
}

pub(crate) fn load_auto_start_pref(app: &tauri::AppHandle) -> Option<bool> {
    let map = read_app_config_map(app);

    if map.contains_key(AUTO_START_KEY) {
        return map.get(AUTO_START_KEY).and_then(|v| v.as_bool());
    }
    if map.contains_key("auto_start") {
        return map.get("auto_start").and_then(|v| v.as_bool());
    }
    None
}

pub(crate) fn load_main_window_focus_mode_pref(app: &tauri::AppHandle) -> MainWindowFocusMode {
    let map = read_app_config_map(app);
    let raw = map
        .get(MAIN_WINDOW_FOCUS_MODE_KEY)
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();

    if raw.eq_ignore_ascii_case("autoHide") || raw.eq_ignore_ascii_case("autohide") {
        return MainWindowFocusMode::AutoHide;
    }
    if raw.eq_ignore_ascii_case("normal") {
        return MainWindowFocusMode::Normal;
    }
    if raw.eq_ignore_ascii_case("alwaysOnTop") || raw.eq_ignore_ascii_case("alwaysontop") {
        return MainWindowFocusMode::AlwaysOnTop;
    }

    // 兼容上一版（短暂存在过的 bool 开关）：true => Normal；false/缺失 => AutoHide
    if map
        .get("mainWindowKeepVisibleOnBlur")
        .and_then(|v| v.as_bool())
        == Some(true)
    {
        return MainWindowFocusMode::Normal;
    }

    MainWindowFocusMode::AutoHide
}

pub(crate) fn load_main_window_mode_shortcut(app: &tauri::AppHandle) -> (Option<Shortcut>, String) {
    let cfg_path = app_config_path(app);
    let map = read_app_config_map(app);
    let raw = map
        .get(MAIN_WINDOW_MODE_SHORTCUT_KEY)
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim()
        .to_string();

    if raw.is_empty() {
        return (None, "-".to_string());
    }

    match Shortcut::from_str(raw.trim()) {
        Ok(s) => (Some(s), s.to_string()),
        Err(e) => {
            eprintln!(
                "[config] invalid mainWindowModeShortcut \"{}\" in {:?}: {}",
                raw, cfg_path, e
            );
            (None, "-".to_string())
        }
    }
}

pub(crate) fn load_wake_shortcut(app: &tauri::AppHandle) -> (Shortcut, String) {
    let cfg_path = app_config_path(app);
    let map = read_app_config_map(app);

    let raw = map
        .get(WAKE_SHORTCUT_KEY)
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .or_else(|| {
            map.get("wake_shortcut")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
        })
        .unwrap_or_else(|| DEFAULT_WAKE_SHORTCUT.to_string());

    match Shortcut::from_str(raw.trim()) {
        Ok(s) => (s, s.to_string()),
        Err(e) => {
            eprintln!(
                "[config] invalid wakeShortcut \"{}\" in {:?}: {}",
                raw, cfg_path, e
            );
            let fallback = Shortcut::from_str(DEFAULT_WAKE_SHORTCUT)
                .expect("DEFAULT_WAKE_SHORTCUT must be parseable");
            (fallback, fallback.to_string())
        }
    }
}

pub(crate) fn browser_ui_get_mode(app: &tauri::AppHandle) -> wake_logic::UiMode {
    let state = app.state::<BrowserWindowState>();
    state
        .ui_mode
        .lock()
        .ok()
        .map(|g| *g)
        .unwrap_or(wake_logic::UiMode::Hidden)
}

pub(crate) fn browser_ui_set_mode(app: &tauri::AppHandle, mode: wake_logic::UiMode) {
    let state = app.state::<BrowserWindowState>();
    let _ = state.ui_mode.lock().map(|mut g| {
        *g = mode;
    });
}

pub(crate) fn show_main_window(app: &tauri::AppHandle) {
    // 强制不变量：主窗口与浏览栈不允许同时可见。
    // 任何入口（托盘菜单/窗口事件/命令）只要要显示主窗口，就先把浏览栈隐藏起来。
    browser_stack_hide(app);
    if let Some(window) = app.get_webview_window("main") {
        let state = app.state::<WindowState>();
        restore_bounds_or_center(&window, &state);
        let _ = window.show();
        let _ = window.set_focus();
    }
    browser_ui_set_mode(app, wake_logic::UiMode::MainVisible);
}

pub(crate) fn focus_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.set_focus();
    }
}

pub(crate) fn hide_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let state = app.state::<WindowState>();
        save_bounds_if_valid(&window, &state);
        persist_main_window_bounds(app, &state);
        let _ = window.set_position(tauri::PhysicalPosition::new(-10000, -10000));
        let _ = window.hide();
    }
    browser_ui_set_mode(app, wake_logic::UiMode::Hidden);
}

pub(crate) fn handle_wake_shortcut(app: &tauri::AppHandle) {
    let state = app.state::<BrowserWindowState>();
    let mode = browser_ui_get_mode(app);
    let browser_active = state.active.lock().ok().map(|g| *g).unwrap_or(false);
    let browser_exists = browser_stack_exists(app);
    let browser_visible = browser_exists && browser_stack_is_visible(app);
    let browser_focused = browser_exists && browser_stack_is_focused(app);
    let main_window = app.get_webview_window("main");
    let main_visible = main_window
        .as_ref()
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    let main_focused = main_window
        .as_ref()
        .and_then(|w| w.is_focused().ok())
        .unwrap_or(false);

    let (next_mode, action) = wake_logic::decide(
        wake_logic::Snapshot {
            mode,
            browser_active,
            browser_exists,
            browser_visible,
            browser_focused,
            main_visible,
            main_focused,
        },
        wake_logic::WakeEvent::WakeKey,
    );

    match action {
        wake_logic::WakeAction::ShowBrowser => {
            hide_main_window(app);
            browser_stack_show(app);
        }
        wake_logic::WakeAction::HideBrowser => {
            browser_stack_hide(app);
            hide_main_window(app);
        }
        wake_logic::WakeAction::ShowMain => {
            browser_stack_hide(app);
            show_main_window(app);
        }
        wake_logic::WakeAction::FocusMain => {
            focus_main_window(app);
        }
        wake_logic::WakeAction::HideMain => {
            hide_main_window(app);
        }
    }

    browser_ui_set_mode(app, next_mode);
}


pub(crate) fn get_wake_shortcut_internal(app: &tauri::AppHandle) -> String {
    let state = app.state::<WakeShortcutState>();
    state
        .current
        .lock()
        .map(|s| s.to_string())
        .unwrap_or_else(|_| DEFAULT_WAKE_SHORTCUT.to_string())
}

pub(crate) fn set_wake_shortcut_internal(
    app: &tauri::AppHandle,
    shortcut: String,
) -> Result<String, String> {
    set_wake_shortcut(app.clone(), shortcut)
}

#[tauri::command]
pub(crate) fn get_wake_shortcut(app: tauri::AppHandle) -> String {
    get_wake_shortcut_internal(&app)
}

#[tauri::command]
pub(crate) fn set_wake_shortcut(app: tauri::AppHandle, shortcut: String) -> Result<String, String> {
    let raw = shortcut.trim();
    if raw.is_empty() {
        return Err("快捷键不能为空".to_string());
    }

    let next = Shortcut::from_str(raw).map_err(|e| format!("快捷键格式不合法: {e}"))?;
    let normalized = next.to_string();

    let state = app.state::<WakeShortcutState>();
    let mut guard = state
        .current
        .lock()
        .map_err(|_| "内部状态锁失败".to_string())?;
    let prev = *guard;
    let was_paused = state.paused.lock().map(|g| *g).unwrap_or(false);

    if prev.id() == next.id() {
        update_app_config_map(&app, |map| {
            map.insert(
                WAKE_SHORTCUT_KEY.to_string(),
                Value::String(normalized.clone()),
            );
            Ok(())
        })?;
        *guard = next;

        if was_paused {
            app.global_shortcut()
                .on_shortcut(prev, move |app, _shortcut, event| {
                    if event.state != ShortcutState::Pressed {
                        return;
                    }
                    handle_wake_shortcut(app);
                })
                .map_err(|e| format!("注册全局快捷键失败: {e}"))?;

            if let Ok(mut p) = state.paused.lock() {
                *p = false;
            }
        }
        return Ok(normalized);
    }

    // 先尝试注册新快捷键：避免先删后加导致用户短暂失去可用热键。
    app.global_shortcut()
        .on_shortcut(next, move |app, _shortcut, event| {
            if event.state != ShortcutState::Pressed {
                return;
            }
            handle_wake_shortcut(app);
        })
        .map_err(|e| format!("注册全局快捷键失败: {e}"))?;

    if let Err(e) = update_app_config_map(&app, |map| {
        map.insert(
            WAKE_SHORTCUT_KEY.to_string(),
            Value::String(normalized.clone()),
        );
        Ok(())
    }) {
        let _ = app.global_shortcut().unregister(next);
        return Err(e);
    }

    let _ = app.global_shortcut().unregister(prev);
    *guard = next;
    if let Ok(mut p) = state.paused.lock() {
        *p = false;
    }
    Ok(normalized)
}

#[tauri::command]
pub(crate) fn pause_wake_shortcut(app: tauri::AppHandle) -> Result<(), String> {
    let state = app.state::<WakeShortcutState>();
    let current = state
        .current
        .lock()
        .map_err(|_| "内部状态锁失败".to_string())?;

    if let Ok(mut p) = state.paused.lock() {
        if *p {
            return Ok(());
        }
        let _ = app.global_shortcut().unregister(*current);
        *p = true;
    }

    Ok(())
}

#[tauri::command]
pub(crate) fn resume_wake_shortcut(app: tauri::AppHandle) -> Result<(), String> {
    let state = app.state::<WakeShortcutState>();
    let current = state
        .current
        .lock()
        .map_err(|_| "内部状态锁失败".to_string())?;

    let mut should_resume = false;
    if let Ok(p) = state.paused.lock() {
        should_resume = *p;
    }
    if !should_resume {
        return Ok(());
    }

    app.global_shortcut()
        .on_shortcut(*current, move |app, _shortcut, event| {
            if event.state != ShortcutState::Pressed {
                return;
            }
            handle_wake_shortcut(app);
        })
        .map_err(|e| format!("注册全局快捷键失败: {e}"))?;

    if let Ok(mut p) = state.paused.lock() {
        *p = false;
    }
    Ok(())
}

pub(crate) fn main_window_focus_mode_title(mode: MainWindowFocusMode) -> &'static str {
    match mode {
        MainWindowFocusMode::AutoHide => "默认模式",
        MainWindowFocusMode::Normal => "窗口模式",
        MainWindowFocusMode::AlwaysOnTop => "置顶模式",
    }
}

pub(crate) fn apply_main_window_focus_mode(app: &tauri::AppHandle, mode: MainWindowFocusMode) {
    let state = app.state::<WindowState>();
    let mut g = state.focus_mode.lock().unwrap_or_else(|e| e.into_inner());
    *g = mode;

    if let Some(w) = app.get_webview_window("main") {
        // 默认窗口配置本身是 alwaysOnTop=true（tauri.conf.json）。
        // 这里仅在“窗口模式”时取消置顶；其余模式保持与历史一致（仍为置顶）。
        let _ = w.set_always_on_top(mode != MainWindowFocusMode::Normal);
    }
}

pub(crate) fn persist_main_window_focus_mode(
    app: &tauri::AppHandle,
    mode: MainWindowFocusMode,
) -> Result<(), String> {
    update_app_config_map(app, |map| {
        // 清理 legacy（上一版 bool key）
        map.remove("mainWindowKeepVisibleOnBlur");

        if mode == MainWindowFocusMode::AutoHide {
            // 默认行为：不写配置（避免污染用户空间）
            map.remove(MAIN_WINDOW_FOCUS_MODE_KEY);
        } else {
            let v = match mode {
                MainWindowFocusMode::AutoHide => "autoHide",
                MainWindowFocusMode::Normal => "normal",
                MainWindowFocusMode::AlwaysOnTop => "alwaysOnTop",
            };
            map.insert(
                MAIN_WINDOW_FOCUS_MODE_KEY.to_string(),
                Value::String(v.to_string()),
            );
        }

        Ok(())
    })
}

pub(crate) fn cycle_main_window_focus_mode_internal(
    app: &tauri::AppHandle,
) -> Result<MainWindowFocusMode, String> {
    let state = app.state::<WindowState>();
    let cur = state.focus_mode.lock().map(|g| *g).unwrap_or_default();
    let next = match cur {
        MainWindowFocusMode::AutoHide => MainWindowFocusMode::Normal,
        MainWindowFocusMode::Normal => MainWindowFocusMode::AlwaysOnTop,
        MainWindowFocusMode::AlwaysOnTop => MainWindowFocusMode::AutoHide,
    };
    persist_main_window_focus_mode(app, next)?;
    apply_main_window_focus_mode(app, next);
    Ok(next)
}

pub(crate) fn handle_main_window_mode_shortcut(app: &tauri::AppHandle) {
    match cycle_main_window_focus_mode_internal(app) {
        Ok(next) => emit_toast(
            app,
            format!("已切换到：{}", main_window_focus_mode_title(next)),
        ),
        Err(e) => emit_toast(app, format!("切换模式失败：{e}")),
    }
}

pub(crate) fn get_main_window_focus_mode_internal(app: &tauri::AppHandle) -> MainWindowFocusMode {
    let state = app.state::<WindowState>();
    state.focus_mode.lock().map(|g| *g).unwrap_or_default()
}

pub(crate) fn set_main_window_focus_mode_internal(
    app: &tauri::AppHandle,
    mode: MainWindowFocusMode,
) -> Result<MainWindowFocusMode, String> {
    persist_main_window_focus_mode(app, mode)?;
    apply_main_window_focus_mode(app, mode);
    Ok(mode)
}

#[tauri::command]
pub(crate) fn get_main_window_focus_mode(app: tauri::AppHandle) -> MainWindowFocusMode {
    get_main_window_focus_mode_internal(&app)
}

#[tauri::command]
pub(crate) fn set_main_window_focus_mode(
    app: tauri::AppHandle,
    mode: MainWindowFocusMode,
) -> Result<MainWindowFocusMode, String> {
    set_main_window_focus_mode_internal(&app, mode)
}

#[tauri::command]
pub(crate) fn cycle_main_window_focus_mode(app: tauri::AppHandle) -> Result<MainWindowFocusMode, String> {
    let next = cycle_main_window_focus_mode_internal(&app)?;
    emit_toast(
        &app,
        format!("已切换到：{}", main_window_focus_mode_title(next)),
    );
    Ok(next)
}

#[tauri::command]
pub(crate) fn get_main_window_mode_shortcut(app: tauri::AppHandle) -> String {
    let state = app.state::<MainWindowModeShortcutState>();
    state
        .current
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(|s| s.to_string()))
        .unwrap_or_else(|| "".to_string())
}

#[tauri::command]
pub(crate) fn set_main_window_mode_shortcut(
    app: tauri::AppHandle,
    shortcut: String,
) -> Result<String, String> {
    let raw = shortcut.trim();

    let state = app.state::<MainWindowModeShortcutState>();
    let prev = state.current.lock().ok().and_then(|g| *g);

    // 空字符串：视为“禁用快捷键”
    if raw.is_empty() {
        if let Some(s) = prev {
            let _ = app.global_shortcut().unregister(s);
        }
        update_app_config_map(&app, |map| {
            map.remove(MAIN_WINDOW_MODE_SHORTCUT_KEY);
            Ok(())
        })?;

        if let Ok(mut g) = state.current.lock() {
            *g = None;
        }
        if let Ok(mut p) = state.paused.lock() {
            *p = false;
        }
        return Ok("".to_string());
    }

    let next = Shortcut::from_str(raw).map_err(|e| format!("快捷键格式不合法: {e}"))?;
    let normalized = next.to_string();

    // 先尝试注册新快捷键：避免先删后加导致用户短暂失去可用热键。
    app.global_shortcut()
        .on_shortcut(next, move |app, _shortcut, event| {
            if event.state != ShortcutState::Pressed {
                return;
            }
            handle_main_window_mode_shortcut(app);
        })
        .map_err(|e| format!("注册全局快捷键失败: {e}"))?;

    if let Err(e) = update_app_config_map(&app, |map| {
        map.insert(
            MAIN_WINDOW_MODE_SHORTCUT_KEY.to_string(),
            Value::String(normalized.clone()),
        );
        Ok(())
    }) {
        let _ = app.global_shortcut().unregister(next);
        return Err(e);
    }

    if let Some(s) = prev {
        let _ = app.global_shortcut().unregister(s);
    }

    if let Ok(mut g) = state.current.lock() {
        *g = Some(next);
    }
    if let Ok(mut p) = state.paused.lock() {
        *p = false;
    }
    Ok(normalized)
}

#[tauri::command]
pub(crate) fn pause_main_window_mode_shortcut(app: tauri::AppHandle) -> Result<(), String> {
    let state = app.state::<MainWindowModeShortcutState>();
    let current = *state
        .current
        .lock()
        .map_err(|_| "内部状态锁失败".to_string())?;

    if let Ok(mut p) = state.paused.lock() {
        if *p {
            return Ok(());
        }
        if let Some(s) = current {
            let _ = app.global_shortcut().unregister(s);
        }
        *p = true;
    }

    Ok(())
}

#[tauri::command]
pub(crate) fn resume_main_window_mode_shortcut(app: tauri::AppHandle) -> Result<(), String> {
    let state = app.state::<MainWindowModeShortcutState>();
    let current = *state
        .current
        .lock()
        .map_err(|_| "内部状态锁失败".to_string())?;

    let mut should_resume = false;
    if let Ok(p) = state.paused.lock() {
        should_resume = *p;
    }
    if !should_resume {
        return Ok(());
    }

    let Some(s) = current else {
        if let Ok(mut p) = state.paused.lock() {
            *p = false;
        }
        return Ok(());
    };

    app.global_shortcut()
        .on_shortcut(s, move |app, _shortcut, event| {
            if event.state != ShortcutState::Pressed {
                return;
            }
            handle_main_window_mode_shortcut(app);
        })
        .map_err(|e| format!("注册全局快捷键失败: {e}"))?;

    if let Ok(mut p) = state.paused.lock() {
        *p = false;
    }
    Ok(())
}

pub(crate) fn get_auto_start_internal(app: &tauri::AppHandle) -> AutoStartStatus {
    get_auto_start(app.clone())
}

pub(crate) fn set_auto_start_internal(
    app: &tauri::AppHandle,
    enabled: bool,
) -> Result<AutoStartStatus, String> {
    set_auto_start(app.clone(), enabled)
}

#[tauri::command]
pub(crate) fn get_auto_start(_app: tauri::AppHandle) -> AutoStartStatus {
    #[cfg(target_os = "windows")]
    {
        AutoStartStatus {
            supported: true,
            enabled: auto_start::is_enabled(AUTO_START_REG_VALUE),
            scope: "currentUser",
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        AutoStartStatus {
            supported: false,
            enabled: false,
            scope: "unsupported",
        }
    }
}

#[tauri::command]
pub(crate) fn set_auto_start(app: tauri::AppHandle, enabled: bool) -> Result<AutoStartStatus, String> {
    #[cfg(not(target_os = "windows"))]
    {
        let _ = app;
        let _ = enabled;
        return Err("当前平台不支持开机自启设置".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        let prev_registry = auto_start::is_enabled(AUTO_START_REG_VALUE);
        let next_registry = auto_start::set_enabled(AUTO_START_REG_VALUE, enabled)?;

        if let Err(e) = update_app_config_map(&app, |map| {
            map.insert(AUTO_START_KEY.to_string(), Value::Bool(enabled));
            Ok(())
        }) {
            let _ = auto_start::set_enabled(AUTO_START_REG_VALUE, prev_registry);
            return Err(e);
        }

        Ok(AutoStartStatus {
            supported: true,
            enabled: next_registry,
            scope: "currentUser",
        })
    }
}


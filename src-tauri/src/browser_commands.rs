use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{Emitter, EventTarget, Manager};

use crate::browser_stack::*;
use crate::config_store::{read_app_config_map, update_app_config_map};
use crate::core::is_http_url;
use crate::host_shortcuts::{browser_ui_set_mode, hide_main_window};
use crate::launch_config;
use crate::plugins::is_safe_id;
use crate::wake_logic;
use crate::windowing::*;
use crate::{
    BROWSER_BAR_HEIGHT, BROWSER_BAR_WINDOW_LABEL, BROWSER_STACK_TOTAL_HEIGHT,
    BROWSER_WINDOW_LABEL, WEBVIEW_SETTINGS_KEY, WEBVIEW_SETTINGS_UPDATED_EVENT,
};
#[cfg(windows)]
pub(crate) fn apply_bottom_rounded_corners(window: &tauri::WebviewWindow, radius_dip: f64) {
    use windows::Win32::Graphics::Gdi::{
        CombineRgn, CreateRectRgn, CreateRoundRectRgn, DeleteObject, SetWindowRgn, GDI_REGION_TYPE,
        RGN_OR,
    };

    let hwnd = match window.hwnd() {
        Ok(v) => v,
        Err(_) => return,
    };
    let scale = window.scale_factor().unwrap_or(1.0);
    let size = match window.outer_size() {
        Ok(v) => v,
        Err(_) => return,
    };

    let w = size.width as i32;
    let h = size.height as i32;
    if w <= 0 || h <= 0 {
        return;
    }

    let mut r = (radius_dip * scale).round() as i32;
    r = r.max(0).min(w / 2).min(h / 2);

    unsafe {
        // r=0：移除 region（恢复矩形窗口）
        if r == 0 {
            let _ = SetWindowRgn(hwnd, None, true);
            return;
        }

        // 先做“全圆角”的 round rect，再把顶部条形区域并回去 => 只保留底部两角圆角
        let round = CreateRoundRectRgn(0, 0, w + 1, h + 1, r * 2, r * 2);
        if round.0.is_null() {
            return;
        }
        let top = CreateRectRgn(0, 0, w + 1, r + 1);
        if top.0.is_null() {
            let _ = DeleteObject(round.into());
            return;
        }
        let combined = CreateRectRgn(0, 0, 0, 0);
        if combined.0.is_null() {
            let _ = DeleteObject(round.into());
            let _ = DeleteObject(top.into());
            return;
        }

        // combined = round OR top
        let ok = CombineRgn(Some(combined), Some(round), Some(top), RGN_OR);
        let _ = DeleteObject(round.into());
        let _ = DeleteObject(top.into());
        if ok == GDI_REGION_TYPE(0) {
            let _ = DeleteObject(combined.into());
            return;
        }

        // 成功后 combined 归系统所有，不能 DeleteObject
        if SetWindowRgn(hwnd, Some(combined), true) == 0 {
            let _ = DeleteObject(combined.into());
        }
    }
}

#[cfg(not(windows))]
pub(crate) fn apply_bottom_rounded_corners(_window: &tauri::WebviewWindow, _radius_dip: f64) {}



pub(crate) async fn open_browser_window_impl(
    app: tauri::AppHandle,
    url: String,
    plugin_id: String,
) -> Result<(), String> {
    if !is_safe_id(&plugin_id) {
        return Err("pluginId 不合法".to_string());
    }

    let mut u = url.trim().to_string();
    if u.chars().any(|c| c.is_whitespace()) {
        return Err("url 不允许包含空白字符，请先进行 URL 编码（例如空格用 %20）".to_string());
    }
    if u.contains('\\') {
        u = u.replace('\\', "/");
    }
    if !is_http_url(&u) {
        return Err("url 必须以 http(s):// 开头".to_string());
    }

    let parsed = tauri::Url::parse(&u).map_err(|e| format!("url 解析失败: {e}"))?;

    {
        let state = app.state::<BrowserWindowState>();
        if let Ok(mut g) = state.return_to_plugin_id.lock() {
            *g = Some(plugin_id);
        }
        if let Ok(mut g) = state.active.lock() {
            *g = true;
        };
        if let Ok(mut g) = state.closing.lock() {
            *g = false;
        };
    }
    // 首次打开会经历“创建两个窗口 + 定位 + 聚焦”的抖动期，先加门闩避免误隐藏。
    browser_stack_set_suppress_hide(&app, 1500);

    // 进入“浏览栈模式”时隐藏主窗口：快捷键将优先唤醒这个浏览栈。
    // 首次打开时把主窗口位置当作浏览栈初始位置，避免“只顶部栏居中”造成的错位感。
    if !browser_stack_exists(&app) {
        if let Some(main) = app.get_webview_window("main") {
            if let Ok(pos) = main.outer_position() {
                if pos.x > -9000 && pos.y > -9000 {
                    let state = app.state::<BrowserWindowState>();
                    if let Ok(mut g) = state.last_position.lock() {
                        *g = Some(pos);
                    };
                }
            }
        }
    }
    hide_main_window(&app);

    if browser_stack_exists(&app) {
        if let Some(w) = app.get_webview_window(BROWSER_WINDOW_LABEL) {
            let _ = w.navigate(parsed);
        }
        browser_stack_show(&app);
        return Ok(());
    }

    let title = "Web";
    let webview_settings = load_webview_settings(&app);
    let video_script = browser_video_injection_script(&webview_settings.video)?;

    let mut bar_builder = tauri::WebviewWindowBuilder::new(
        &app,
        BROWSER_BAR_WINDOW_LABEL,
        tauri::WebviewUrl::App("index.html".into()),
    )
    .title(title)
    .inner_size(1020.0, BROWSER_BAR_HEIGHT)
    .resizable(false)
    .maximizable(false)
    .minimizable(false)
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .visible(false);
    if let Some(dir) = launch_config::prepared_webview_data_dir() {
        bar_builder = bar_builder.data_directory(dir.to_path_buf());
    }
    let bar = bar_builder
        .build()
        .map_err(|e| format!("创建顶部栏窗口失败: {e}"))?;

    let app_ = app.clone();
    let mut content_builder = tauri::WebviewWindowBuilder::new(
        &app,
        BROWSER_WINDOW_LABEL,
        tauri::WebviewUrl::External(parsed),
    )
    .title(title)
    .initialization_script(video_script)
    .on_new_window(move |url, _features| {
        // 很多网站会用 window.open / target=_blank 打开“新标签页”。
        // 我们没有标签页：把它折叠成“当前窗口跳转”。
        if is_http_url(url.as_str()) {
            if let Some(w) = app_.get_webview_window(BROWSER_WINDOW_LABEL) {
                let _ = w.navigate(url);
            }
        } else {
            let _ = open::that(url.as_str());
        }
        tauri::webview::NewWindowResponse::Deny
    })
    .inner_size(
        1020.0,
        (BROWSER_STACK_TOTAL_HEIGHT - BROWSER_BAR_HEIGHT).max(200.0),
    )
    .resizable(true)
    .maximizable(false)
    .minimizable(false)
    .decorations(false)
    .transparent(false)
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .visible(false);
    if let Some(dir) = launch_config::prepared_webview_data_dir() {
        content_builder = content_builder.data_directory(dir.to_path_buf());
    }
    let content = content_builder
        .build()
        .map_err(|e| format!("创建浏览窗口失败: {e}"))?;

    // 初次创建时不要跟随 main（因为 main 已被移到屏幕外隐藏了），用浏览栈的恢复/居中逻辑。
    let saved = {
        let state = app.state::<BrowserWindowState>();
        state
            .last_bounds
            .lock()
            .ok()
            .and_then(|g| *g)
            .or_else(|| load_browser_window_bounds_from_config(&app))
    };
    if let Some((pos, total)) = saved {
        let state = app.state::<BrowserWindowState>();
        if let Ok(mut g) = state.last_bounds.lock() {
            *g = Some((pos, total));
        };
        restore_browser_stack_bounds_or_center(&app, &bar, &content, pos, total);
        if let Ok(p) = bar.outer_position() {
            if p.x > -9000 && p.y > -9000 {
                if let Ok(mut g) = state.last_position.lock() {
                    *g = Some(p);
                }
            }
        }
        // 兜底：把“实际应用后的尺寸/位置”同步回内存（供 hide/show 使用）
        save_browser_stack_bounds_if_valid(&app);
    } else {
        browser_stack_restore_or_center(&app);
    }

    // 让“网页主体窗口”只有底部两个角是圆角（顶部两个角会和顶部栏拼接，不要圆角）。
    apply_bottom_rounded_corners(&content, 16.0);

    let _ = bar.show();
    let _ = content.show();
    let _ = content.set_focus();
    browser_ui_set_mode(&app, wake_logic::UiMode::BrowserVisible);
    Ok(())
}

#[tauri::command]
pub(crate) async fn close_browser_window(app: tauri::AppHandle) -> Result<(), String> {
    browser_stack_close(&app);
    Ok(())
}

#[tauri::command]
pub(crate) async fn hide_browser_stack(app: tauri::AppHandle) -> Result<(), String> {
    browser_stack_hide(&app);
    Ok(())
}

#[tauri::command]
pub(crate) async fn browser_go_back(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window(BROWSER_WINDOW_LABEL) {
        let _ = w.eval("history.back()");
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn browser_go_forward(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window(BROWSER_WINDOW_LABEL) {
        let _ = w.eval("history.forward()");
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn browser_reload(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window(BROWSER_WINDOW_LABEL) {
        let _ = w.eval("location.reload()");
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn get_webview_settings(app: tauri::AppHandle) -> WebviewSettings {
    load_webview_settings(&app)
}

#[tauri::command]
pub(crate) fn set_webview_settings(
    app: tauri::AppHandle,
    settings: WebviewSettings,
) -> Result<WebviewSettings, String> {
    let next = write_webview_settings(&app, settings)?;

    if let Some(w) = app.get_webview_window(BROWSER_WINDOW_LABEL) {
        if let Ok(script) = browser_video_injection_script(&next.video) {
            let _ = w.eval(&script);
        }
    }

    let _ = app.emit_to(
        EventTarget::webview_window(BROWSER_BAR_WINDOW_LABEL),
        WEBVIEW_SETTINGS_UPDATED_EVENT,
        next.clone(),
    );
    let _ = app.emit_to(
        EventTarget::webview_window("main"),
        WEBVIEW_SETTINGS_UPDATED_EVENT,
        next.clone(),
    );

    Ok(next)
}

#[tauri::command]
pub(crate) fn browser_video_set_rate(app: tauri::AppHandle, rate: f64) -> Result<(), String> {
    let settings = load_webview_settings(&app);
    let r = clamp_video_rate(rate, settings.video.max_rate);

    let Some(w) = app.get_webview_window(BROWSER_WINDOW_LABEL) else {
        return Ok(());
    };

    let js = format!(
        r#"(function () {{
  try {{
    if (window.__fastwindowVideoSpeedToggleState) {{
      window.__fastwindowVideoSpeedToggleState.activeKey = null;
      window.__fastwindowVideoSpeedToggleState.prevRate = null;
    }}
    if (typeof window.__fastwindowVideoSpeedApplyRate === 'function') {{
      window.__fastwindowVideoSpeedApplyRate({r});
      return;
    }}
    const list = document.querySelectorAll('video');
    for (const v of list) {{
      try {{
        v.playbackRate = {r};
        v.defaultPlaybackRate = {r};
      }} catch (_) {{}}
    }}
    window.__fastwindowVideoSpeedCurrentRate = {r};
  }} catch (_) {{}}
}})();"#
    );
    let _ = w.eval(&js);
    Ok(())
}

#[tauri::command]
pub(crate) fn browser_video_toggle_preset(
    app: tauri::AppHandle,
    shortcut: String,
    rate: f64,
) -> Result<(), String> {
    let key = shortcut.trim();
    if key.is_empty() {
        return Err("shortcut 不能为空".to_string());
    }
    let settings = load_webview_settings(&app);
    let r = clamp_video_rate(rate, settings.video.max_rate);

    let Some(w) = app.get_webview_window(BROWSER_WINDOW_LABEL) else {
        return Ok(());
    };

    let key_js = serde_json::to_string(&key).map_err(|e| format!("序列化快捷键失败: {e}"))?;
    let js = format!(
        r#"(function () {{
  try {{
    if (typeof window.__fastwindowVideoSpeedTogglePreset === 'function') {{
      window.__fastwindowVideoSpeedTogglePreset({key_js}, {r});
      return;
    }}
    if (typeof window.__fastwindowVideoSpeedApplyRate === 'function') {{
      window.__fastwindowVideoSpeedApplyRate({r});
      return;
    }}
    const list = document.querySelectorAll('video');
    for (const v of list) {{
      try {{
        v.playbackRate = {r};
        v.defaultPlaybackRate = {r};
      }} catch (_) {{}}
    }}
    window.__fastwindowVideoSpeedCurrentRate = {r};
  }} catch (_) {{}}
}})();"#,
    );
    let _ = w.eval(&js);
    Ok(())
}

#[tauri::command]
pub(crate) async fn browser_stack_toggle_fullscreen(app: tauri::AppHandle) -> Result<(), String> {
    let state = app.state::<BrowserWindowState>();
    let next = state.fullscreen.lock().ok().map(|g| !*g).unwrap_or(true);
    browser_stack_apply_fullscreen(&app, next)?;
    Ok(())
}

#[tauri::command]
pub(crate) async fn browser_stack_get_pinned(app: tauri::AppHandle) -> Result<bool, String> {
    Ok(browser_stack_is_pinned(&app))
}

#[tauri::command]
pub(crate) async fn browser_stack_toggle_pinned(app: tauri::AppHandle) -> Result<bool, String> {
    let state = app.state::<BrowserWindowState>();
    let next = {
        let mut g = state
            .pinned
            .lock()
            .map_err(|_| "浏览窗口状态锁定失败".to_string())?;
        *g = !*g;
        *g
    };
    if next {
        // 保险：确保窗口处于置顶态
        browser_stack_set_always_on_top(&app, true);
    }
    Ok(next)
}


#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WebviewVideoSpeedPreset {
    label: String,
    rate: f64,
    #[serde(default)]
    shortcut: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WebviewVideoSettings {
    default_rate: f64,
    max_rate: f64,
    #[serde(default)]
    presets: Vec<WebviewVideoSpeedPreset>,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WebviewSettings {
    video: WebviewVideoSettings,
}

impl Default for WebviewVideoSettings {
    fn default() -> Self {
        Self {
            default_rate: 1.0,
            max_rate: 16.0,
            presets: vec![
                WebviewVideoSpeedPreset {
                    label: "1x".to_string(),
                    rate: 1.0,
                    shortcut: None,
                },
                WebviewVideoSpeedPreset {
                    label: "1.5x".to_string(),
                    rate: 1.5,
                    shortcut: None,
                },
                WebviewVideoSpeedPreset {
                    label: "2x".to_string(),
                    rate: 2.0,
                    shortcut: None,
                },
            ],
        }
    }
}

pub(crate) fn clamp_video_rate(rate: f64, max_rate: f64) -> f64 {
    let max_rate = if max_rate.is_finite() { max_rate } else { 16.0 };
    let max_rate = max_rate.clamp(0.25, 16.0);
    let mut r = if rate.is_finite() { rate } else { 1.0 };
    r = r.clamp(0.25, max_rate);
    (r * 100.0).round() / 100.0
}

pub(crate) fn normalize_shortcut(raw: &str) -> Option<(String, bool)> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }

    let mut has_modifier = false;
    let mut control = false;
    let mut alt = false;
    let mut shift = false;
    let mut super_key = false;

    let parts: Vec<&str> = s
        .split('+')
        .map(|p| p.trim())
        .filter(|p| !p.is_empty())
        .collect();
    if parts.is_empty() {
        return None;
    }

    let code = parts[parts.len() - 1];
    if code.eq_ignore_ascii_case("control")
        || code.eq_ignore_ascii_case("ctrl")
        || code.eq_ignore_ascii_case("alt")
        || code.eq_ignore_ascii_case("shift")
        || code.eq_ignore_ascii_case("super")
        || code.eq_ignore_ascii_case("meta")
        || code.eq_ignore_ascii_case("cmd")
    {
        return None;
    }

    for p in &parts[..parts.len() - 1] {
        if p.eq_ignore_ascii_case("control") || p.eq_ignore_ascii_case("ctrl") {
            control = true;
            has_modifier = true;
        } else if p.eq_ignore_ascii_case("alt") {
            alt = true;
            has_modifier = true;
        } else if p.eq_ignore_ascii_case("shift") {
            shift = true;
            has_modifier = true;
        } else if p.eq_ignore_ascii_case("super")
            || p.eq_ignore_ascii_case("meta")
            || p.eq_ignore_ascii_case("cmd")
        {
            super_key = true;
            has_modifier = true;
        } else {
            return None;
        }
    }

    let mut out: Vec<String> = Vec::new();
    if control {
        out.push("control".to_string());
    }
    if alt {
        out.push("alt".to_string());
    }
    if shift {
        out.push("shift".to_string());
    }
    if super_key {
        out.push("super".to_string());
    }
    out.push(code.to_string());
    Some((out.join("+"), has_modifier))
}

pub(crate) fn sanitize_webview_settings_for_load(mut settings: WebviewSettings) -> WebviewSettings {
    settings.video.max_rate = clamp_video_rate(settings.video.max_rate, 16.0);
    settings.video.default_rate =
        clamp_video_rate(settings.video.default_rate, settings.video.max_rate);

    let mut seen_shortcuts: HashMap<String, ()> = HashMap::new();
    let mut presets: Vec<WebviewVideoSpeedPreset> = Vec::new();
    for mut p in settings.video.presets.into_iter().take(64) {
        p.rate = clamp_video_rate(p.rate, settings.video.max_rate);
        p.label = p.label.trim().to_string();
        if p.label.is_empty() {
            p.label = format!("{}x", p.rate);
        }

        p.shortcut = match p.shortcut.take().and_then(|s| normalize_shortcut(&s)) {
            Some((normalized, _has_modifier)) => {
                if seen_shortcuts.contains_key(&normalized) {
                    None
                } else {
                    seen_shortcuts.insert(normalized.clone(), ());
                    Some(normalized)
                }
            }
            _ => None,
        };

        presets.push(p);
    }

    settings.video.presets = presets;
    settings
}

pub(crate) fn validate_webview_settings_for_save(
    mut settings: WebviewSettings,
) -> Result<WebviewSettings, String> {
    settings.video.max_rate = clamp_video_rate(settings.video.max_rate, 16.0);
    settings.video.default_rate =
        clamp_video_rate(settings.video.default_rate, settings.video.max_rate);

    let mut seen_shortcuts: HashMap<String, ()> = HashMap::new();
    let mut presets: Vec<WebviewVideoSpeedPreset> = Vec::new();
    for (idx, mut p) in settings.video.presets.into_iter().take(64).enumerate() {
        p.rate = clamp_video_rate(p.rate, settings.video.max_rate);
        p.label = p.label.trim().to_string();
        if p.label.is_empty() {
            p.label = format!("{}x", p.rate);
        }

        if let Some(raw) = p.shortcut.take() {
            let raw = raw.trim().to_string();
            if raw.is_empty() {
                p.shortcut = None;
            } else {
                let Some((normalized, has_modifier)) = normalize_shortcut(&raw) else {
                    return Err(format!("预设快捷键格式不合法（第 {} 条）", idx + 1));
                };
                let _ = has_modifier;
                if seen_shortcuts.contains_key(&normalized) {
                    return Err(format!("快捷键重复: {normalized}"));
                }
                seen_shortcuts.insert(normalized.clone(), ());
                p.shortcut = Some(normalized);
            }
        }

        presets.push(p);
    }

    settings.video.presets = presets;
    Ok(settings)
}

pub(crate) fn load_webview_settings(app: &tauri::AppHandle) -> WebviewSettings {
    let map = read_app_config_map(app);
    let v = map
        .get(WEBVIEW_SETTINGS_KEY)
        .cloned()
        .unwrap_or(Value::Null);
    let parsed = serde_json::from_value::<WebviewSettings>(v).unwrap_or_default();
    sanitize_webview_settings_for_load(parsed)
}

pub(crate) fn write_webview_settings(
    app: &tauri::AppHandle,
    settings: WebviewSettings,
) -> Result<WebviewSettings, String> {
    let normalized = validate_webview_settings_for_save(settings)?;
    update_app_config_map(app, |map| {
        map.insert(
            WEBVIEW_SETTINGS_KEY.to_string(),
            serde_json::to_value(normalized.clone()).map_err(|e| format!("序列化配置失败: {e}"))?,
        );
        Ok(())
    })?;
    Ok(normalized)
}

pub(crate) fn browser_video_injection_script(video: &WebviewVideoSettings) -> Result<String, String> {
    let json = serde_json::to_string(video).map_err(|e| format!("序列化配置失败: {e}"))?;
    let quoted = serde_json::to_string(&json).map_err(|e| format!("序列化配置失败: {e}"))?;

    Ok(format!(
        r#"(function () {{
  const cfg = JSON.parse({quoted});
  const clamp = (r) => {{
    const max = (Number.isFinite(cfg.maxRate) ? cfg.maxRate : 16);
    const max2 = Math.min(16, Math.max(0.25, max));
    const v = (Number.isFinite(r) ? r : 1);
    return Math.min(max2, Math.max(0.25, v));
  }};

  const normalizeEvent = (e) => {{
    const parts = [];
    if (e.ctrlKey) parts.push('control');
    if (e.altKey) parts.push('alt');
    if (e.shiftKey) parts.push('shift');
    if (e.metaKey) parts.push('super');
    const code = typeof e.code === 'string' ? e.code : '';
    if (!code || code === 'Unidentified') return null;
    parts.push(code);
    return parts.join('+');
  }};

  const isEditable = (t) => {{
    try {{
      const el = t && t.nodeType === 1 ? t : null;
      if (!el) return false;
      const tag = (el.tagName || '').toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
      if (el.isContentEditable) return true;
      if (typeof el.closest === 'function' && el.closest('[contenteditable=\"true\"],[role=\"textbox\"]')) return true;
      return false;
    }} catch (_) {{
      return false;
    }}
  }};

  const applyRate = (rate) => {{
    const r = clamp(rate);
    const list = document.querySelectorAll('video');
    for (const v of list) {{
      try {{
        v.playbackRate = r;
        v.defaultPlaybackRate = r;
      }} catch (_) {{}}
    }}
    return r;
  }};

  const ensure = () => {{
    const r = applyRate(cfg.defaultRate);
    window.__fastwindowVideoSpeedCurrentRate = r;
    window.__fastwindowVideoSpeedToggleState = {{ activeKey: null, prevRate: null }};
  }};

  if (!window.__fastwindowVideoSpeedInstalled) {{
    window.__fastwindowVideoSpeedInstalled = true;

    window.__fastwindowVideoSpeedApplyRate = (rate) => {{
      const r = applyRate(rate);
      window.__fastwindowVideoSpeedCurrentRate = r;
      return r;
    }};

    window.__fastwindowVideoSpeedTogglePreset = (key, rate) => {{
      try {{
        const st = window.__fastwindowVideoSpeedToggleState || {{ activeKey: null, prevRate: null }};
        if (st.activeKey === key) {{
          const back = (typeof st.prevRate === 'number') ? st.prevRate : cfg.defaultRate;
          st.activeKey = null;
          st.prevRate = null;
          window.__fastwindowVideoSpeedToggleState = st;
          return window.__fastwindowVideoSpeedApplyRate(back);
        }}
        const cur = (typeof window.__fastwindowVideoSpeedCurrentRate === 'number')
          ? window.__fastwindowVideoSpeedCurrentRate
          : cfg.defaultRate;
        st.activeKey = key;
        st.prevRate = cur;
        window.__fastwindowVideoSpeedToggleState = st;
        return window.__fastwindowVideoSpeedApplyRate(rate);
      }} catch (_) {{
        return window.__fastwindowVideoSpeedApplyRate(rate);
      }}
    }};

    window.addEventListener('keydown', (e) => {{
      try {{
        if (e.repeat) return;
        if (isEditable(e.target)) return;
        const key = normalizeEvent(e);
        if (!key) return;
        const presets = Array.isArray(window.__fastwindowVideoSpeedConfig?.presets)
          ? window.__fastwindowVideoSpeedConfig.presets
          : [];
        for (const p of presets) {{
          if (!p || typeof p.shortcut !== 'string') continue;
          if (p.shortcut === key && typeof p.rate === 'number') {{
            e.preventDefault();
            e.stopPropagation();
            if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
            window.__fastwindowVideoSpeedTogglePreset(key, p.rate);
            return;
          }}
        }}
      }} catch (_) {{}}
    }}, true);

    let scheduled = false;
    const scheduleApply = () => {{
      if (scheduled) return;
      scheduled = true;
      setTimeout(() => {{
        scheduled = false;
        try {{
          if (typeof window.__fastwindowVideoSpeedCurrentRate !== 'number') return;
          applyRate(window.__fastwindowVideoSpeedCurrentRate);
        }} catch (_) {{}}
      }}, 200);
    }};
    const obs = new MutationObserver(scheduleApply);
    obs.observe(document.documentElement || document, {{ childList: true, subtree: true }});
  }}

  window.__fastwindowVideoSpeedConfig = cfg;
  ensure();
}})();"#,
    ))
}


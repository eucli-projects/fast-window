use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::AppHandle;

use super::super::control_channel::{send_control_json, AppControlEndpoint};
use super::super::ManagedAppChild;
use super::{AppLifecycleManager, STOP_GRACE_POLL};
use crate::app_installer::InstalledServiceApp;
use crate::service_platform::connect::ManagedRuntimeState;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum AppColdStartPolicy {
    Allow,
    Skip,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum AppLaunchOutcome {
    Activated,
    SkippedColdStart,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum AppRuntimePhase {
    Starting,
    Ready,
    Failed,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RegisteredAppLaunchConfig {
    pub(crate) id: String,
    pub(crate) path: String,
    #[serde(default)]
    pub(crate) display_mode: Option<String>,
    #[serde(default)]
    pub(crate) window_width: Option<u32>,
    #[serde(default)]
    pub(crate) window_height: Option<u32>,
    #[serde(default)]
    pub(crate) window_x: Option<i32>,
    #[serde(default)]
    pub(crate) window_y: Option<i32>,
    #[serde(default)]
    pub(crate) auto_start: bool,
}

#[derive(Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AppLaunchOptions {
    #[serde(default)]
    pub(crate) extra_envs: Vec<(String, String)>,
}

impl AppLaunchOptions {
    pub(super) fn env_vars(&self) -> Vec<(String, String)> {
        self.extra_envs.clone()
    }
}

#[derive(Clone)]
pub(super) enum AppControlChannelState {
    Starting,
    Ready(AppControlEndpoint),
    NotReady,
}

impl AppControlChannelState {
    pub(super) fn endpoint(&self) -> Option<AppControlEndpoint> {
        match self {
            Self::Ready(endpoint) => Some(endpoint.clone()),
            Self::Starting | Self::NotReady => None,
        }
    }
}

pub(super) struct AppProcessEntry {
    pub(super) instance_seq: u64,
    pub(super) exe_path: PathBuf,
    pub(super) pid: u32,
    pub(super) started_at_ms: u64,
    pub(super) child: Mutex<Option<ManagedAppChild>>,
    pub(super) exit_code: Mutex<Option<i32>>,
    pub(super) control: Mutex<AppControlChannelState>,
    pub(super) service_phase: Mutex<Option<AppRuntimePhase>>,
}

pub(super) enum AppRuntimeMessage {
    ControlReady(AppControlEndpoint),
    WindowBounds(crate::app_registry::AppWindowBounds),
    Ignore,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum AppStopMode {
    Graceful,
    Force,
}

impl Drop for AppLifecycleManager {
    fn drop(&mut self) {
        let entries: Vec<Arc<AppProcessEntry>> = self
            .processes
            .lock()
            .map(|g| g.values().cloned().collect())
            .unwrap_or_default();
        for entry in entries {
            if let Ok(mut child) = entry.child.try_lock() {
                if let Some(ch) = child.as_mut() {
                    let _ = ch.start_kill();
                }
            }
        }
    }
}

pub(super) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_else(|_| Duration::from_millis(0))
        .as_millis() as u64
}

pub(super) fn normalize_app_id(app_id: impl AsRef<str>) -> Result<String, String> {
    let id = app_id.as_ref().trim().to_string();
    if id.is_empty() {
        return Err("appId 不能为空".to_string());
    }
    if id.len() > 128 || id.contains(|c: char| !c.is_ascii_alphanumeric() && c != '-' && c != '_') {
        return Err("appId 不合法".to_string());
    }
    Ok(id)
}

pub(super) fn strip_windows_verbatim_prefix(raw: &str) -> String {
    if let Some(unc) = raw.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{unc}");
    }
    if let Some(stripped) = raw.strip_prefix(r"\\?\") {
        return stripped.to_string();
    }
    raw.to_string()
}

pub(super) fn normalize_executable_path_key(path: &Path) -> String {
    let raw = path.to_string_lossy();
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let resolved =
        std::fs::canonicalize(Path::new(trimmed)).unwrap_or_else(|_| PathBuf::from(trimmed));
    let cleaned = strip_windows_verbatim_prefix(&resolved.to_string_lossy());
    #[cfg(target_os = "windows")]
    let normalized_sep = cleaned.replace('/', r"\");
    #[cfg(not(target_os = "windows"))]
    let normalized_sep = cleaned;

    let mut prefix_or_root = Vec::new();
    let mut stack: Vec<std::ffi::OsString> = Vec::new();
    for comp in Path::new(&normalized_sep).components() {
        match comp {
            std::path::Component::Prefix(prefix) => {
                prefix_or_root.push(prefix.as_os_str().to_os_string());
            }
            std::path::Component::RootDir => {
                prefix_or_root.push(comp.as_os_str().to_os_string());
            }
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                let _ = stack.pop();
            }
            std::path::Component::Normal(part) => stack.push(part.to_os_string()),
        }
    }
    let mut out = PathBuf::new();
    for part in prefix_or_root {
        out.push(part);
    }
    for part in stack {
        out.push(part);
    }
    let text = out.to_string_lossy().to_string();
    #[cfg(target_os = "windows")]
    {
        text.to_lowercase()
    }
    #[cfg(not(target_os = "windows"))]
    {
        text
    }
}

pub(crate) fn canonical_or_normalized_path(path: &Path) -> PathBuf {
    std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

/// 比较两份可执行文件路径是否指向同一程序目标（兼容真实路径规范化、Windows 大小写、斜杠及已移动旧文件回退）。
pub(crate) fn same_executable_path(a: &Path, b: &Path) -> bool {
    let key_a = normalize_executable_path_key(a);
    let key_b = normalize_executable_path_key(b);
    !key_a.is_empty() && key_a == key_b
}

pub(super) fn app_executable_path(exe_path: String) -> Result<PathBuf, String> {
    let raw = exe_path.trim();
    if raw.is_empty() {
        return Err("应用文件路径不能为空".to_string());
    }

    let path = PathBuf::from(raw);
    if !path.is_file() {
        return Err(format!("应用文件不存在: {}", path.display()));
    }
    Ok(path)
}

pub(super) fn app_executable_dir(exe_path: String) -> Result<PathBuf, String> {
    let path = app_executable_path(exe_path)?;
    let Some(dir) = path.parent() else {
        return Err("应用文件没有所在目录".to_string());
    };
    if !dir.is_dir() {
        return Err(format!("应用目录不存在: {}", dir.display()));
    }
    Ok(dir.to_path_buf())
}

pub(super) fn launch_action(args: &[String]) -> String {
    let mut i = 0;
    while i < args.len() {
        if args[i] == "--fw-action" && i + 1 < args.len() {
            let action = args[i + 1].trim();
            if matches!(action, "toggle" | "show" | "hide" | "close") {
                return action.to_string();
            }
        }
        i += 1;
    }
    "show".to_string()
}

pub(super) fn launch_command(args: &[String]) -> Option<String> {
    let mut i = 0;
    while i < args.len() {
        if args[i] == "--fw-command" && i + 1 < args.len() {
            let command = args[i + 1].trim();
            if !command.is_empty() && !command.starts_with("--") {
                return Some(command.to_string());
            }
        }
        i += 1;
    }
    None
}

pub(super) fn launch_display_mode(args: &[String]) -> String {
    let mut i = 0;
    while i < args.len() {
        if args[i] == "--fw-mode" && i + 1 < args.len() {
            let mode = args[i + 1].trim();
            if matches!(mode, "default" | "window" | "top") {
                return mode.to_string();
            }
        }
        i += 1;
    }
    "default".to_string()
}

pub(crate) fn build_registered_app_launch_args(
    app: &RegisteredAppLaunchConfig,
    action: &str,
    command: Option<&str>,
) -> Vec<String> {
    let mut args = vec![
        "--fw-launched".to_string(),
        "--fw-action".to_string(),
        if matches!(action, "toggle" | "show" | "hide" | "close") {
            action.to_string()
        } else {
            "show".to_string()
        },
    ];

    let mode = app
        .display_mode
        .as_deref()
        .filter(|mode| matches!(*mode, "default" | "window" | "top"))
        .unwrap_or("default");
    args.push("--fw-mode".to_string());
    args.push(mode.to_string());

    if let Some(width) = app.window_width {
        args.push("--fw-width".to_string());
        args.push(width.to_string());
    }
    if let Some(height) = app.window_height {
        args.push("--fw-height".to_string());
        args.push(height.to_string());
    }
    if let Some(x) = app.window_x {
        args.push("--fw-x".to_string());
        args.push(x.to_string());
    }
    if let Some(y) = app.window_y {
        args.push("--fw-y".to_string());
        args.push(y.to_string());
    }

    if let Some(command) = command.map(str::trim).filter(|command| !command.is_empty()) {
        args.push("--fw-command".to_string());
        args.push(command.to_string());
    }

    args
}

pub(super) fn action_for_running_instance(action: &str) -> &'static str {
    match action {
        "hide" => "hide",
        "close" => "close",
        "toggle" => "toggle",
        _ => "show",
    }
}

pub(super) fn running_instance_action(
    action: &str,
    display_mode: &str,
    is_foreground: Option<bool>,
) -> &'static str {
    let action = action_for_running_instance(action);
    if action == "toggle" && display_mode == "window" {
        match is_foreground {
            Some(true) => return "hide",
            Some(false) => return "show",
            None => return "toggle",
        }
    }
    action
}

#[cfg(target_os = "windows")]
pub(super) fn process_has_foreground_window(pid: u32) -> Option<bool> {
    if pid == 0 {
        return None;
    }

    unsafe {
        let hwnd = windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow();
        if hwnd.0.is_null() {
            return None;
        }

        let mut foreground_pid = 0u32;
        let _ = windows::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId(
            hwnd,
            Some(&mut foreground_pid),
        );
        if foreground_pid == 0 {
            return None;
        }
        Some(foreground_pid == pid)
    }
}

#[cfg(not(target_os = "windows"))]
pub(super) fn process_has_foreground_window(_pid: u32) -> Option<bool> {
    None
}

#[cfg(target_os = "windows")]
pub(super) fn allow_foreground_for_process(pid: u32) {
    if pid == 0 {
        return;
    }

    unsafe {
        let _ = windows::Win32::UI::WindowsAndMessaging::AllowSetForegroundWindow(pid);
    }
}

#[cfg(not(target_os = "windows"))]
pub(super) fn allow_foreground_for_process(_pid: u32) {}

pub(super) fn should_allow_foreground(action: &str) -> bool {
    matches!(action, "show" | "toggle")
}

pub(super) fn entry_exit_code(entry: &AppProcessEntry) -> Result<Option<i32>, String> {
    entry
        .exit_code
        .lock()
        .map(|code| *code)
        .map_err(|_| "应用退出状态锁定失败".to_string())
}

pub(super) fn entry_service_phase(entry: &AppProcessEntry) -> Result<Option<AppRuntimePhase>, String> {
    entry
        .service_phase
        .lock()
        .map(|phase| *phase)
        .map_err(|_| "应用运行阶段锁定失败".to_string())
}

pub(super) fn set_service_phase(entry: &AppProcessEntry, phase: AppRuntimePhase) {
    if let Ok(mut guard) = entry.service_phase.lock() {
        *guard = Some(phase);
    }
}

pub(super) fn refresh_entry_exit_status(entry: &AppProcessEntry) -> Result<Option<i32>, String> {
    if let Some(code) = entry_exit_code(entry)? {
        return Ok(Some(code));
    }
    let observed = {
        let mut guard = entry
            .child
            .lock()
            .map_err(|_| "应用进程句柄锁定失败".to_string())?;
        if let Some(child) = guard.as_mut() {
            match child.try_wait() {
                Ok(Some(status)) => {
                    let code = status.code().unwrap_or(-1);
                    let _ = guard.take();
                    Some(code)
                }
                Ok(None) => None,
                Err(_) => {
                    let _ = guard.take();
                    Some(-1)
                }
            }
        } else {
            None
        }
    };
    if let Some(code) = observed {
        if let Ok(mut exit_guard) = entry.exit_code.lock() {
            *exit_guard = Some(code);
        }
        return Ok(Some(code));
    }
    entry_exit_code(entry)
}

pub(super) fn entry_is_running(entry: &AppProcessEntry) -> Result<bool, String> {
    if entry_service_phase(entry)? == Some(AppRuntimePhase::Failed) {
        return Ok(false);
    }
    refresh_entry_exit_status(entry).map(|code| code.is_none())
}

pub(super) fn inspect_entry_service_runtime(entry: &AppProcessEntry) -> Result<ManagedRuntimeState, String> {
    if !entry_is_running(entry)? {
        return Ok(ManagedRuntimeState::NotRunning);
    }
    if let Some(phase) = entry_service_phase(entry)? {
        return Ok(match phase {
            AppRuntimePhase::Starting => ManagedRuntimeState::Starting,
            AppRuntimePhase::Ready => {
                let control = entry
                    .control
                    .lock()
                    .map_err(|_| "应用控制状态锁定失败".to_string())?
                    .clone();
                match control {
                    AppControlChannelState::Ready(endpoint) => ManagedRuntimeState::ControlReady {
                        instance_seq: entry.instance_seq,
                        endpoint,
                    },
                    AppControlChannelState::Starting | AppControlChannelState::NotReady => {
                        ManagedRuntimeState::ControlNotReady
                    }
                }
            }
            AppRuntimePhase::Failed => ManagedRuntimeState::NotRunning,
        });
    }

    let control = entry
        .control
        .lock()
        .map_err(|_| "应用控制状态锁定失败".to_string())?
        .clone();
    Ok(match control {
        AppControlChannelState::Starting => ManagedRuntimeState::Starting,
        AppControlChannelState::NotReady => ManagedRuntimeState::ControlNotReady,
        AppControlChannelState::Ready(endpoint) => ManagedRuntimeState::ControlReady {
            instance_seq: entry.instance_seq,
            endpoint,
        },
    })
}

/// 统一组装受管子应用环境变量：所有受管启动路径均无差别注入当前宿主的平台服务连接信息。
pub(super) fn merge_managed_app_envs(
    mut base_envs: Vec<(String, String)>,
    extra_envs: Vec<(String, String)>,
    host_service_envs: Vec<(String, String)>,
) -> Vec<(String, String)> {
    base_envs.extend(extra_envs);
    base_envs.extend(host_service_envs);
    base_envs
}

pub(super) fn registered_app_is_service(app_handle: &AppHandle, app_id: &str) -> bool {
    match crate::app_registry::load_registered_app_record(app_handle, app_id) {
        Ok(Some(record)) => {
            record
                .get("appKind")
                .and_then(serde_json::Value::as_str)
                .map(str::trim)
                == Some("service-app")
        }
        // 注册记录读取失败时保持窗口应用既有启动行为
        Ok(None) | Err(_) => false,
    }
}

pub(super) fn service_app_for_launch(
    app_handle: &AppHandle,
    app_id: &str,
    exe_path: &str,
) -> Result<Option<InstalledServiceApp>, String> {
    if !registered_app_is_service(app_handle, app_id) {
        return Ok(None);
    }
    let path = app_executable_path(exe_path.to_string())?;
    let app = crate::app_installer::resolve_installed_service_app(&path)?
        .ok_or_else(|| "服务类应用缺少服务声明（fw-app.json 的 service 段）".to_string())?;
    Ok(Some(app))
}

pub(super) async fn wait_control_endpoint(entry: &Arc<AppProcessEntry>) -> Result<AppControlEndpoint, String> {
    for _ in 0..60 {
        if let Some(endpoint) = entry
            .control
            .lock()
            .map_err(|_| "应用控制状态锁定失败".to_string())?
            .endpoint()
        {
            return Ok(endpoint);
        }

        if refresh_entry_exit_status(entry)?.is_some() {
            return Err("应用已退出".to_string());
        }

        tokio::time::sleep(Duration::from_millis(50)).await;
    }

    Err("应用控制通道尚未就绪".to_string())
}

pub(super) fn send_control_action(
    endpoint: AppControlEndpoint,
    action: String,
    command: Option<String>,
) -> Result<serde_json::Value, String> {
    let mut body_value = serde_json::json!({ "action": action });
    if let Some(command) = command {
        body_value["command"] = serde_json::Value::String(command);
    }
    send_control_json(endpoint, body_value)
}

pub(super) async fn send_control_action_async(
    entry: Arc<AppProcessEntry>,
    action: String,
    command: Option<String>,
) -> Result<(), String> {
    let endpoint = wait_control_endpoint(&entry).await?;

    tokio::task::spawn_blocking(move || send_control_action(endpoint, action, command))
        .await
        .map_err(|e| format!("应用控制任务失败: {e}"))??;
    Ok(())
}

pub(super) async fn wait_for_process_exit(
    entry: &Arc<AppProcessEntry>,
    timeout: Duration,
) -> Result<bool, String> {
    let start = tokio::time::Instant::now();
    while start.elapsed() < timeout {
        if refresh_entry_exit_status(entry)?.is_some() {
            return Ok(true);
        }
        let has_no_child = entry
            .child
            .lock()
            .map_err(|_| "应用进程句柄锁定失败".to_string())?
            .is_none();
        if has_no_child {
            return Ok(true);
        }
        tokio::time::sleep(STOP_GRACE_POLL).await;
    }
    Ok(false)
}

pub(super) async fn kill_process_entry(entry: &Arc<AppProcessEntry>) -> Result<bool, String> {
    let mut g = entry
        .child
        .lock()
        .map_err(|_| "应用进程句柄锁定失败".to_string())?;
    if let Some(ch) = g.as_mut() {
        ch.start_kill()?;
        let _ = g.take();
        return Ok(true);
    }
    Ok(false)
}

pub(super) fn spawn_process_reaper(entry: Arc<AppProcessEntry>) {
    tauri::async_runtime::spawn(async move {
        loop {
            let done = {
                let Ok(mut g) = entry.child.lock() else {
                    return;
                };
                if let Some(ch) = g.as_mut() {
                    match ch.try_wait() {
                        Ok(Some(st)) => {
                            let code = st.code().unwrap_or(-1);
                            let _ = g.take();
                            if let Ok(mut exit) = entry.exit_code.lock() {
                                *exit = Some(code);
                            }
                            true
                        }
                        Ok(None) => false,
                        Err(_) => {
                            let _ = g.take();
                            if let Ok(mut exit) = entry.exit_code.lock() {
                                *exit = Some(-1);
                            }
                            true
                        }
                    }
                } else {
                    true
                }
            };
            if done {
                return;
            }
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
    });
}

pub(super) fn runtime_message_from_stdout_line(line: &str) -> AppRuntimeMessage {
    let Ok(value) = serde_json::from_str::<serde_json::Value>(line) else {
        return AppRuntimeMessage::Ignore;
    };
    match value.get("type").and_then(|v| v.as_str()) {
        Some("fw-app-control-ready") => control_from_stdout_value(&value)
            .map(AppRuntimeMessage::ControlReady)
            .unwrap_or(AppRuntimeMessage::Ignore),
        Some("fw-app-window-bounds") => value
            .get("windowBounds")
            .and_then(crate::app_registry::AppWindowBounds::from_value)
            .map(AppRuntimeMessage::WindowBounds)
            .unwrap_or(AppRuntimeMessage::Ignore),
        Some("fw-app-commands") => AppRuntimeMessage::Ignore,
        _ => AppRuntimeMessage::Ignore,
    }
}

pub(super) fn control_from_stdout_value(value: &serde_json::Value) -> Option<AppControlEndpoint> {
    if value.get("type").and_then(|v| v.as_str()) != Some("fw-app-control-ready") {
        return None;
    }
    let control = value.get("control")?;
    let url = control
        .get("url")
        .and_then(|v| v.as_str())?
        .trim()
        .to_string();
    let token = control
        .get("token")
        .and_then(|v| v.as_str())?
        .trim()
        .to_string();
    if url.is_empty() || token.is_empty() {
        return None;
    }
    Some(AppControlEndpoint { url, token })
}

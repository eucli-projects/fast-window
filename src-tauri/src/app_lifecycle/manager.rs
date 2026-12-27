use base64::Engine as _;
use serde::Serialize;
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::AppHandle;
use tokio::io::{AsyncBufReadExt, BufReader};

use super::control_channel::AppControlEndpoint;
use super::{ManagedAppChild, ManagedAppCommand, ManagedAppPipe};
use crate::service_platform::connect::ManagedRuntimeState;

const STOP_GRACE_TIMEOUT: Duration = Duration::from_millis(2_500);
const STOP_GRACE_POLL: Duration = Duration::from_millis(100);

static NEXT_INSTANCE_SEQ: AtomicU64 = AtomicU64::new(1);

pub(super) fn next_instance_seq() -> u64 {
    NEXT_INSTANCE_SEQ.fetch_add(1, Ordering::Relaxed)
}

#[derive(Default)]
pub(crate) struct AppLifecycleManager {
    processes: Mutex<HashMap<String, Arc<AppProcessEntry>>>,
}

impl AppLifecycleManager {
    /// 当前仍在运行的已登记应用 id。
    ///
    /// 这是「一键全停」唯一的目标来源：只认宿主自己拉起、且尚未退出的进程，
    /// 不向系统反查同名外部进程。
    pub(crate) fn running_app_ids(&self) -> Vec<String> {
        let Ok(guard) = self.processes.lock() else {
            eprintln!("[app-launcher] failed to lock process state while listing running apps");
            return Vec::new();
        };

        guard
            .iter()
            .filter_map(|(id, entry)| match entry_is_running(entry) {
                Ok(true) => Some(id.clone()),
                Ok(false) => None,
                Err(error) => {
                    eprintln!("[app-launcher] failed to read exit status for {id}: {error}");
                    None
                }
            })
            .collect()
    }

    /// 供平台服务连接协调即时读取当前受管进程与控制通道状态（零等待、零轮询、零唤醒）。
    ///
    /// 必须同时核验受管进程启动时的可执行文件路径与当前注册目标路径一致：
    /// 若同一 appId 下仍在运行的旧进程属于另一份程序，按目标未运行处理，绝不向旧进程索取连接。
    pub(crate) fn inspect_service_runtime(
        &self,
        app_id: &str,
        expected_exe_path: &Path,
    ) -> Result<ManagedRuntimeState, String> {
        let id = normalize_app_id(app_id)?;
        let entry = self
            .processes
            .lock()
            .map_err(|_| "进程状态锁定失败".to_string())?
            .get(&id)
            .cloned();
        let Some(entry) = entry else {
            return Ok(ManagedRuntimeState::NotRunning);
        };
        if !entry_is_running(&entry)? {
            return Ok(ManagedRuntimeState::NotRunning);
        }
        if !same_executable_path(&entry.exe_path, expected_exe_path) {
            return Ok(ManagedRuntimeState::PathMismatch);
        }
        inspect_entry_service_runtime(&entry)
    }

    /// 校验 `instance_seq` 对应的受管实例是否仍为当前存活实例且与注册目标路径一致。
    pub(crate) fn is_instance_current(
        &self,
        app_id: &str,
        instance_seq: u64,
        expected_exe_path: &Path,
    ) -> Result<bool, String> {
        let id = normalize_app_id(app_id)?;
        let entry = self
            .processes
            .lock()
            .map_err(|_| "进程状态锁定失败".to_string())?
            .get(&id)
            .cloned();
        let Some(entry) = entry else {
            return Ok(false);
        };
        if entry.instance_seq != instance_seq
            || !same_executable_path(&entry.exe_path, expected_exe_path)
        {
            return Ok(false);
        }
        entry_is_running(&entry)
    }
}

mod runtime_helpers;
mod service_launch;

pub(crate) use runtime_helpers::{
    build_registered_app_launch_args, canonical_or_normalized_path, same_executable_path,
    AppColdStartPolicy, AppLaunchOptions, AppLaunchOutcome, AppRuntimePhase, AppStopMode,
    RegisteredAppLaunchConfig,
};
use runtime_helpers::*;
use service_launch::launch_service_app;

type AppStopOutcome = Result<AppStopResult, String>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AppStatusResult {
    pub running: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub phase: Option<AppRuntimePhase>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub started_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exit_code: Option<i32>,
}

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum AppStopMethod {
    AlreadyStopped,
    Graceful,
    Killed,
    Terminated,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AppStopResult {
    pub(crate) stopped: bool,
    pub(crate) method: AppStopMethod,
}

impl AppStopResult {
    fn already_stopped() -> Self {
        Self {
            stopped: false,
            method: AppStopMethod::AlreadyStopped,
        }
    }

    fn graceful() -> Self {
        Self {
            stopped: true,
            method: AppStopMethod::Graceful,
        }
    }

    fn killed() -> Self {
        Self {
            stopped: true,
            method: AppStopMethod::Killed,
        }
    }

    fn terminated() -> Self {
        Self {
            stopped: true,
            method: AppStopMethod::Terminated,
        }
    }
}

impl AppStatusResult {
    fn stopped() -> Self {
        Self {
            running: false,
            phase: None,
            pid: None,
            started_at: None,
            exit_code: None,
        }
    }
}

fn running_entry(
    state: &Arc<AppLifecycleManager>,
    app_id: &str,
) -> Result<Option<Arc<AppProcessEntry>>, String> {
    let entry = state
        .processes
        .lock()
        .map_err(|_| "进程状态锁定失败".to_string())?
        .get(app_id)
        .cloned();
    match entry {
        Some(entry) if entry_is_running(&entry)? => Ok(Some(entry)),
        _ => Ok(None),
    }
}

fn running_path_mismatch_error(
    app_id: &str,
    running_exe_path: &Path,
    target_exe_path: &Path,
) -> String {
    let running_display = strip_windows_verbatim_prefix(&running_exe_path.to_string_lossy());
    let target_display = strip_windows_verbatim_prefix(&target_exe_path.to_string_lossy());
    format!(
        "应用 {app_id} 当前正在运行旧程序（{running_display}），与已注册目标路径（{target_display}）不一致；请先手动停止或重启该应用",
    )
}

enum RunningEntryTargetMatch {
    NotRunning,
    SameExecutable(Arc<AppProcessEntry>),
}

/// 核验同 appId 下当前受管运行实例与目标可执行文件路径是否一致。
///
/// 路径不一致时只返回明确冲突错误，绝不擅自关闭或终止正在运行的旧进程，
/// 交由用户显式决定停止、强制停止或重启。
fn resolve_running_entry_for_target(
    state: &Arc<AppLifecycleManager>,
    app_id: &str,
    target_exe_path: &Path,
) -> Result<RunningEntryTargetMatch, String> {
    let Some(entry) = running_entry(state, app_id)? else {
        return Ok(RunningEntryTargetMatch::NotRunning);
    };
    if same_executable_path(&entry.exe_path, target_exe_path) {
        return Ok(RunningEntryTargetMatch::SameExecutable(entry));
    }
    Err(running_path_mismatch_error(
        app_id,
        &entry.exe_path,
        target_exe_path,
    ))
}



pub(crate) async fn ensure_app_control_endpoint(
    app_handle: AppHandle,
    state: Arc<AppLifecycleManager>,
    app: &RegisteredAppLaunchConfig,
    launch_options: AppLaunchOptions,
) -> Result<AppControlEndpoint, String> {
    let id = normalize_app_id(&app.id)?;
    let expected_exe_path = Path::new(app.path.trim());
    match resolve_running_entry_for_target(&state, &id, expected_exe_path)? {
        RunningEntryTargetMatch::SameExecutable(entry) => {
            return wait_control_endpoint(&entry).await;
        }
        RunningEntryTargetMatch::NotRunning => {}
    }

    let args = build_registered_app_launch_args(app, "hide", None);
    app_launch_inner_with_cold_start_policy_and_options(
        app_handle,
        state.clone(),
        id.clone(),
        app.path.clone(),
        args,
        AppColdStartPolicy::Allow,
        launch_options,
    )
    .await?;

    let entry = running_entry(&state, &id)?
        .filter(|entry| same_executable_path(&entry.exe_path, expected_exe_path))
        .ok_or_else(|| "应用唤醒后未进入运行状态".to_string())?;
    wait_control_endpoint(&entry).await
}

pub(crate) async fn running_app_control_endpoint(
    state: Arc<AppLifecycleManager>,
    app_id: &str,
    expected_exe_path: &Path,
) -> Result<Option<AppControlEndpoint>, String> {
    let id = normalize_app_id(app_id)?;
    match resolve_running_entry_for_target(&state, &id, expected_exe_path)? {
        RunningEntryTargetMatch::SameExecutable(entry) => {
            wait_control_endpoint(&entry).await.map(Some)
        }
        RunningEntryTargetMatch::NotRunning => Ok(None),
    }
}

#[tauri::command]
pub(crate) async fn app_launch(
    app_handle: AppHandle,
    state: tauri::State<'_, Arc<AppLifecycleManager>>,
    app_id: String,
    exe_path: String,
    args: Vec<String>,
    options: Option<AppLaunchOptions>,
) -> Result<(), String> {
    app_launch_inner_with_options(
        app_handle,
        state.inner().clone(),
        app_id,
        exe_path,
        args,
        options.unwrap_or_default(),
    )
    .await
}

#[tauri::command]
pub(crate) async fn app_restart(
    app_handle: AppHandle,
    state: tauri::State<'_, Arc<AppLifecycleManager>>,
    app_id: String,
    exe_path: String,
    args: Vec<String>,
    options: Option<AppLaunchOptions>,
) -> Result<AppStopResult, String> {
    let id = normalize_app_id(app_id)?;
    let path = app_executable_path(exe_path)?;
    let stop_result = app_stop_with_mode(state.inner(), id.clone(), AppStopMode::Graceful).await?;

    app_launch_inner_with_options(
        app_handle,
        state.inner().clone(),
        id,
        path.to_string_lossy().to_string(),
        args,
        options.unwrap_or_default(),
    )
    .await?;

    Ok(stop_result)
}

#[tauri::command]
pub(crate) fn app_open_folder(exe_path: String) -> Result<(), String> {
    let dir = app_executable_dir(exe_path)?;
    crate::workspace::open_absolute_existing_dir(&dir)
}

pub(crate) async fn app_launch_inner_with_options(
    app_handle: AppHandle,
    state: Arc<AppLifecycleManager>,
    app_id: String,
    exe_path: String,
    args: Vec<String>,
    launch_options: AppLaunchOptions,
) -> Result<(), String> {
    app_launch_inner_with_cold_start_policy_and_options(
        app_handle,
        state,
        app_id,
        exe_path,
        args,
        AppColdStartPolicy::Allow,
        launch_options,
    )
    .await
    .map(|_| ())
}

pub(crate) async fn app_launch_inner_with_cold_start_policy(
    app_handle: AppHandle,
    state: Arc<AppLifecycleManager>,
    app_id: String,
    exe_path: String,
    args: Vec<String>,
    cold_start_policy: AppColdStartPolicy,
) -> Result<AppLaunchOutcome, String> {
    app_launch_inner_with_cold_start_policy_and_options(
        app_handle,
        state,
        app_id,
        exe_path,
        args,
        cold_start_policy,
        AppLaunchOptions::default(),
    )
    .await
}

pub(crate) async fn app_launch_inner_with_cold_start_policy_and_options(
    app_handle: AppHandle,
    state: Arc<AppLifecycleManager>,
    app_id: String,
    exe_path: String,
    args: Vec<String>,
    cold_start_policy: AppColdStartPolicy,
    launch_options: AppLaunchOptions,
) -> Result<AppLaunchOutcome, String> {
    let id = normalize_app_id(app_id)?;
    let requested_path = Path::new(exe_path.trim());

    // 先统一核验当前受管进程与目标路径是否冲突（覆盖桌面应用、服务类应用及跨类型切换）：
    // 普通启动、快捷键启动（含 runningOnly）与快捷命令绝不擅自关闭或强杀仍在运行的旧程序。
    let _ = resolve_running_entry_for_target(&state, &id, requested_path)?;

    if let Some(service_app) = service_app_for_launch(&app_handle, &id, &exe_path)? {
        return launch_service_app(
            &state,
            id,
            service_app,
            cold_start_policy,
            launch_options,
        )
        .await;
    }

    // 以下为窗口应用既有启动路径
    match resolve_running_entry_for_target(&state, &id, requested_path)? {
        RunningEntryTargetMatch::SameExecutable(entry) => {
            let requested_action = launch_action(&args);
            let display_mode = launch_display_mode(&args);
            let action = running_instance_action(
                &requested_action,
                &display_mode,
                process_has_foreground_window(entry.pid),
            )
            .to_string();
            let command = launch_command(&args);
            if should_allow_foreground(&action) {
                allow_foreground_for_process(entry.pid);
            }
            send_control_action_async(entry, action, command).await?;
            return Ok(AppLaunchOutcome::Activated);
        }
        RunningEntryTargetMatch::NotRunning => {
            if cold_start_policy == AppColdStartPolicy::Skip {
                return Ok(AppLaunchOutcome::SkippedColdStart);
            }
        }
    }

    let path = app_executable_path(exe_path)?;

    let action = launch_action(&args);
    let envs = merge_managed_app_envs(
        Vec::new(),
        launch_options.env_vars(),
        crate::service_platform::host_service_env_vars(),
    );
    let command = ManagedAppCommand::new(&path)
        .args(args)
        .stdout(ManagedAppPipe::Piped)
        .envs(envs);
    let mut child = ManagedAppChild::spawn(command)?;
    let pid = child.id();
    if should_allow_foreground(&action) {
        allow_foreground_for_process(pid);
    }
    let started_at_ms = now_ms();
    let stdout = child.stdout();
    let initial_control = if stdout.is_some() {
        AppControlChannelState::Starting
    } else {
        AppControlChannelState::NotReady
    };

    let entry = Arc::new(AppProcessEntry {
        instance_seq: next_instance_seq(),
        exe_path: canonical_or_normalized_path(&path),
        pid,
        started_at_ms,
        child: Mutex::new(Some(child)),
        exit_code: Mutex::new(None),
        control: Mutex::new(initial_control),
        service_phase: Mutex::new(None),
    });

    if let Some(stdout) = stdout {
        let entry_stdout = entry.clone();
        let app_stdout = app_handle.clone();
        let id_stdout = id.clone();
        tauri::async_runtime::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                match runtime_message_from_stdout_line(&line) {
                    AppRuntimeMessage::ControlReady(endpoint) => {
                        if let Ok(mut g) = entry_stdout.control.lock() {
                            *g = AppControlChannelState::Ready(endpoint);
                        }
                    }
                    AppRuntimeMessage::WindowBounds(bounds) => {
                        if let Ok(mut g) = entry_stdout.control.lock() {
                            if matches!(*g, AppControlChannelState::Starting) {
                                *g = AppControlChannelState::NotReady;
                            }
                        }
                        if let Err(error) = crate::app_registry::persist_app_window_bounds(
                            &app_stdout,
                            &id_stdout,
                            bounds,
                        ) {
                            eprintln!("[app-launcher] failed to persist window bounds for {id_stdout}: {error}");
                        }
                    }
                    AppRuntimeMessage::Ignore => {}
                }
            }
            if let Ok(mut g) = entry_stdout.control.lock() {
                if matches!(*g, AppControlChannelState::Starting) {
                    *g = AppControlChannelState::NotReady;
                }
            }
        });
    }

    // spawn reaper
    spawn_process_reaper(entry.clone());

    if let Ok(mut g) = state.processes.lock() {
        g.insert(id, entry);
    }

    Ok(AppLaunchOutcome::Activated)
}

#[tauri::command]
pub(crate) async fn app_stop(
    state: tauri::State<'_, Arc<AppLifecycleManager>>,
    app_id: String,
) -> Result<AppStopResult, String> {
    app_stop_with_mode(state.inner(), app_id, AppStopMode::Graceful).await
}

#[tauri::command]
pub(crate) async fn app_force_stop(
    state: tauri::State<'_, Arc<AppLifecycleManager>>,
    app_id: String,
) -> Result<AppStopResult, String> {
    app_stop_with_mode(state.inner(), app_id, AppStopMode::Force).await
}

pub(crate) async fn app_stop_with_mode(
    state: &Arc<AppLifecycleManager>,
    app_id: String,
    mode: AppStopMode,
) -> Result<AppStopResult, String> {
    let id = normalize_app_id(&app_id)?;

    let entry = state
        .processes
        .lock()
        .map_err(|_| "进程状态锁定失败".to_string())?
        .get(&id)
        .cloned();

    let Some(entry) = entry else {
        return Ok(AppStopResult::already_stopped());
    };

    let result = if entry_service_phase(&entry)?.is_some() {
        // 服务类应用没有控制通道，停止即结束进程
        if kill_process_entry(&entry).await? {
            AppStopResult::terminated()
        } else {
            AppStopResult::already_stopped()
        }
    } else {
        match mode {
            AppStopMode::Graceful => {
                let _ = send_control_action_async(entry.clone(), "close".to_string(), None).await;
                if wait_for_process_exit(&entry, STOP_GRACE_TIMEOUT).await? {
                    AppStopResult::graceful()
                } else if kill_process_entry(&entry).await? {
                    AppStopResult::killed()
                } else {
                    AppStopResult::already_stopped()
                }
            }
            AppStopMode::Force => {
                if kill_process_entry(&entry).await? {
                    AppStopResult::killed()
                } else {
                    AppStopResult::already_stopped()
                }
            }
        }
    };

    if let Ok(mut g) = state.processes.lock() {
        if g.get(&id).is_some_and(|current| Arc::ptr_eq(current, &entry)) {
            g.remove(&id);
        }
    }

    Ok(result)
}

pub(crate) async fn stop_registered_app_for_update(
    state: &Arc<AppLifecycleManager>,
    app_id: &str,
) -> Result<AppStopResult, String> {
    app_stop_with_mode(state, app_id.to_string(), AppStopMode::Graceful).await
}

pub(crate) async fn stop_all_running_apps(
    state: &Arc<AppLifecycleManager>,
) -> Vec<(String, AppStopOutcome)> {
    let app_ids: Vec<String> = state
        .processes
        .lock()
        .map(|g| {
            g.iter()
                .filter_map(|(id, entry)| match entry_is_running(entry) {
                    Ok(true) => Some(id.clone()),
                    Ok(false) => None,
                    Err(error) => {
                        eprintln!("[app-launcher] failed to read exit status for {id}: {error}");
                        None
                    }
                })
                .collect()
        })
        .unwrap_or_else(|_| {
            eprintln!("[app-launcher] failed to lock process state before stopping apps");
            Vec::new()
        });

    let mut results = Vec::with_capacity(app_ids.len());
    for app_id in app_ids {
        let result = app_stop_with_mode(state, app_id.clone(), AppStopMode::Graceful).await;
        results.push((app_id, result));
    }
    results
}

#[tauri::command]
pub(crate) fn app_status(
    state: tauri::State<'_, Arc<AppLifecycleManager>>,
    app_id: String,
) -> Result<AppStatusResult, String> {
    let id = normalize_app_id(&app_id)?;
    app_status_inner(state.inner(), &id)
}

#[tauri::command]
pub(crate) fn app_status_many(
    state: tauri::State<'_, Arc<AppLifecycleManager>>,
    app_ids: Vec<String>,
) -> Result<HashMap<String, AppStatusResult>, String> {
    let mut out = HashMap::new();
    for id in app_ids {
        let id = normalize_app_id(&id)?;
        let status = app_status_inner(state.inner(), &id)?;
        out.insert(id, status);
    }
    Ok(out)
}

#[tauri::command]
pub(crate) fn app_icon_data_url(exe_path: String) -> Result<String, String> {
    let path = app_executable_path(exe_path)?;
    if let Some(svg) = app_svg_icon_data_url(&path)? {
        return Ok(svg);
    }
    app_icon_data_url_inner(&path)
}

fn app_svg_icon_data_url(exe_path: &Path) -> Result<Option<String>, String> {
    let Some(app_dir) = exe_path.parent() else {
        return Ok(None);
    };
    let icon_path = app_dir.join("assets").join("icon.svg");
    if !icon_path.is_file() {
        return Ok(None);
    }

    let svg =
        std::fs::read_to_string(&icon_path).map_err(|e| format!("读取应用 SVG 图标失败: {e}"))?;
    let b64 = base64::engine::general_purpose::STANDARD.encode(svg.as_bytes());
    Ok(Some(format!("data:image/svg+xml;base64,{b64}")))
}

#[cfg(target_os = "windows")]
fn app_icon_data_url_inner(path: &Path) -> Result<String, String> {
    crate::thumbnails::file_thumbnail_png_data_url(path, 64, 64)
}

#[cfg(not(target_os = "windows"))]
fn app_icon_data_url_inner(_path: &Path) -> Result<String, String> {
    Err("当前系统不支持读取应用图标".to_string())
}

pub(crate) fn app_status_inner(
    state: &Arc<AppLifecycleManager>,
    id: &str,
) -> Result<AppStatusResult, String> {
    let entry = state
        .processes
        .lock()
        .map_err(|_| "进程状态锁定失败".to_string())?
        .get(id)
        .cloned();

    let Some(entry) = entry else {
        return Ok(AppStatusResult::stopped());
    };

    let exit_code = entry_exit_code(&entry)?;
    let phase = entry_service_phase(&entry)?;

    let failed = phase == Some(AppRuntimePhase::Failed)
        || (phase == Some(AppRuntimePhase::Starting) && exit_code.is_some());
    if failed {
        return Ok(AppStatusResult {
            running: false,
            phase: Some(AppRuntimePhase::Failed),
            pid: Some(entry.pid),
            started_at: Some(entry.started_at_ms),
            exit_code,
        });
    }

    if exit_code.is_some() {
        return Ok(AppStatusResult::stopped());
    }

    Ok(AppStatusResult {
        running: true,
        phase,
        pid: Some(entry.pid),
        started_at: Some(entry.started_at_ms),
        exit_code: None,
    })
}


#[cfg(test)]
mod tests;

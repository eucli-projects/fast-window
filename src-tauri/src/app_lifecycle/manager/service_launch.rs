use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::io::{AsyncBufReadExt, BufReader};

use super::super::service_declaration;
use super::super::{ManagedAppChild, ManagedAppCommand, ManagedAppPipe};
use super::runtime_helpers::*;
use super::{
    next_instance_seq, resolve_running_entry_for_target, AppLifecycleManager,
    RunningEntryTargetMatch,
};
use crate::app_installer::InstalledServiceApp;

const SERVICE_EXIT_POLL: Duration = Duration::from_millis(200);
pub(super) async fn launch_service_app(
    state: &Arc<AppLifecycleManager>,
    app_id: String,
    service_app: InstalledServiceApp,
    cold_start_policy: AppColdStartPolicy,
    launch_options: AppLaunchOptions,
) -> Result<AppLaunchOutcome, String> {
    let path = service_app.executable_path;
    match resolve_running_entry_for_target(state, &app_id, &path)? {
        RunningEntryTargetMatch::SameExecutable(_) => {
            return if cold_start_policy == AppColdStartPolicy::Skip {
                Ok(AppLaunchOutcome::Activated)
            } else {
                Err("应用已在运行".to_string())
            };
        }
        RunningEntryTargetMatch::NotRunning => {
            if cold_start_policy == AppColdStartPolicy::Skip {
                return Ok(AppLaunchOutcome::SkippedColdStart);
            }
        }
    }

    let declaration = service_app.declaration;
    let envs = merge_managed_app_envs(
        declaration.environment.clone(),
        launch_options.env_vars(),
        crate::service_platform::host_service_env_vars(),
    );

    let command = ManagedAppCommand::new(&path)
        .args(declaration.args.clone())
        .stdout(ManagedAppPipe::Piped)
        .stderr(ManagedAppPipe::Piped)
        .envs(envs);
    let mut child = ManagedAppChild::spawn(command)?;
    let pid = child.id();
    let (Some(stdout), Some(stderr)) = (child.stdout(), child.stderr()) else {
        let _ = child.start_kill();
        return Err("服务应用输出管道不可用".to_string());
    };
    let started_at_ms = now_ms();

    let entry = Arc::new(AppProcessEntry {
        instance_seq: next_instance_seq(),
        exe_path: canonical_or_normalized_path(&path),
        pid,
        started_at_ms,
        child: Mutex::new(Some(child)),
        exit_code: Mutex::new(None),
        control: Mutex::new(AppControlChannelState::NotReady),
        service_phase: Mutex::new(Some(AppRuntimePhase::Starting)),
    });

    spawn_service_readiness_watcher(
        entry.clone(),
        app_id.clone(),
        stdout,
        stderr,
        declaration.ready_match,
        declaration.ready_timeout,
    );
    spawn_process_reaper(entry.clone());

    if let Ok(mut g) = state.processes.lock() {
        g.insert(app_id, entry);
    }

    Ok(AppLaunchOutcome::Activated)
}

fn spawn_service_readiness_watcher(
    entry: Arc<AppProcessEntry>,
    app_id: String,
    stdout: tokio::process::ChildStdout,
    stderr: tokio::process::ChildStdout,
    ready_match: String,
    ready_timeout: Duration,
) {
    spawn_service_log_drain(entry.clone(), stdout, ready_match.clone());
    spawn_service_log_drain(entry.clone(), stderr, ready_match);
    spawn_service_readiness_watchdog(entry, app_id, ready_timeout);
}

/// 持续排空服务日志流（stdout/stderr）：命中 ready.match 即标记就绪；
/// 排空本身也是防止服务在管道写满后阻塞的必要动作。
fn spawn_service_log_drain(
    entry: Arc<AppProcessEntry>,
    stream: tokio::process::ChildStdout,
    ready_match: String,
) {
    tauri::async_runtime::spawn(async move {
        let mut lines = BufReader::new(stream).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            if matches!(
                entry_service_phase(&entry),
                Ok(Some(AppRuntimePhase::Starting))
            ) && service_declaration::is_ready_line(&line, &ready_match)
            {
                set_service_phase(&entry, AppRuntimePhase::Ready);
            }
        }
    });
}

/// 就绪看门狗：进程在就绪前退出或超过 ready.timeoutSeconds 仍未就绪 → 标记失败；
/// 超时同时结束进程。
fn spawn_service_readiness_watchdog(
    entry: Arc<AppProcessEntry>,
    app_id: String,
    ready_timeout: Duration,
) {
    tauri::async_runtime::spawn(async move {
        let deadline = tokio::time::Instant::now() + ready_timeout;
        loop {
            if !matches!(
                entry_service_phase(&entry),
                Ok(Some(AppRuntimePhase::Starting))
            ) {
                return;
            }
            if matches!(entry_exit_code(&entry), Ok(Some(_))) {
                set_service_phase(&entry, AppRuntimePhase::Failed);
                return;
            }
            if tokio::time::Instant::now() >= deadline {
                set_service_phase(&entry, AppRuntimePhase::Failed);
                if let Err(error) = kill_process_entry(&entry).await {
                    eprintln!("[app-launcher] failed to stop service {app_id} after ready timeout: {error}");
                }
                return;
            }
            tokio::time::sleep(SERVICE_EXIT_POLL).await;
        }
    });
}

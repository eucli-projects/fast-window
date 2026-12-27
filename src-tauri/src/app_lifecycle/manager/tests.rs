use super::*;
use super::runtime_helpers::*;

#[cfg(test)]
mod unit_tests {
    use std::path::{Path, PathBuf};
    use std::sync::{Arc, Mutex};

    use super::{
        app_status_inner, entry_is_running, launch_display_mode, merge_managed_app_envs,
        running_instance_action, same_executable_path, AppControlChannelState, AppControlEndpoint,
        AppLifecycleManager, AppProcessEntry, AppRuntimePhase, AppStatusResult,
        ManagedRuntimeState,
    };

    fn args(parts: &[&str]) -> Vec<String> {
        parts.iter().map(|part| (*part).to_string()).collect()
    }

    #[test]
    fn parses_registered_app_window_mode() {
        let parts = args(&["app", "--fw-mode", "window"]);

        assert_eq!(launch_display_mode(&parts), "window");
    }

    #[test]
    fn defaults_unknown_registered_app_mode_to_default() {
        let parts = args(&["app", "--fw-mode", "weird"]);

        assert_eq!(launch_display_mode(&parts), "default");
    }

    #[test]
    fn window_mode_toggle_hides_when_app_is_foreground() {
        assert_eq!(
            running_instance_action("toggle", "window", Some(true)),
            "hide"
        );
    }

    #[test]
    fn window_mode_toggle_shows_when_app_is_not_foreground() {
        assert_eq!(
            running_instance_action("toggle", "window", Some(false)),
            "show"
        );
    }

    #[test]
    fn window_mode_toggle_keeps_existing_action_when_foreground_is_unknown() {
        assert_eq!(running_instance_action("toggle", "window", None), "toggle");
    }

    #[test]
    fn default_mode_toggle_keeps_existing_toggle_action() {
        assert_eq!(
            running_instance_action("toggle", "default", Some(false)),
            "toggle"
        );
        assert_eq!(
            running_instance_action("toggle", "default", Some(true)),
            "toggle"
        );
    }

    #[test]
    fn explicit_show_and_hide_keep_their_action() {
        assert_eq!(
            running_instance_action("show", "window", Some(true)),
            "show"
        );
        assert_eq!(
            running_instance_action("hide", "window", Some(false)),
            "hide"
        );
    }

    fn service_entry(phase: AppRuntimePhase, exit_code: Option<i32>) -> AppProcessEntry {
        AppProcessEntry {
            instance_seq: 1,
            exe_path: PathBuf::from(r"C:\apps\svc\svc.exe"),
            pid: 4242,
            started_at_ms: 1000,
            child: Mutex::new(None),
            exit_code: Mutex::new(exit_code),
            control: Mutex::new(AppControlChannelState::NotReady),
            service_phase: Mutex::new(Some(phase)),
        }
    }

    fn window_entry(exit_code: Option<i32>) -> AppProcessEntry {
        AppProcessEntry {
            instance_seq: 2,
            exe_path: PathBuf::from(r"C:\apps\win\win.exe"),
            pid: 4242,
            started_at_ms: 1000,
            child: Mutex::new(None),
            exit_code: Mutex::new(exit_code),
            control: Mutex::new(AppControlChannelState::Starting),
            service_phase: Mutex::new(None),
        }
    }

    fn status_for(app_id: &str, entry: AppProcessEntry) -> AppStatusResult {
        let state = Arc::new(AppLifecycleManager::default());
        state
            .processes
            .lock()
            .expect("进程状态锁定失败")
            .insert(app_id.to_string(), Arc::new(entry));
        app_status_inner(&state, app_id).expect("读取应用状态失败")
    }

    #[test]
    fn starting_service_reports_starting_phase() {
        let status = status_for("svc", service_entry(AppRuntimePhase::Starting, None));

        assert!(status.running);
        assert_eq!(status.phase, Some(AppRuntimePhase::Starting));
        assert_eq!(status.exit_code, None);
    }

    #[test]
    fn ready_service_reports_ready_phase() {
        let status = status_for("svc", service_entry(AppRuntimePhase::Ready, None));

        assert!(status.running);
        assert_eq!(status.phase, Some(AppRuntimePhase::Ready));
    }

    #[test]
    fn failed_service_reports_failed_phase() {
        let status = status_for("svc", service_entry(AppRuntimePhase::Failed, Some(1)));

        assert!(!status.running);
        assert_eq!(status.phase, Some(AppRuntimePhase::Failed));
        assert_eq!(status.exit_code, Some(1));
    }

    #[test]
    fn service_exiting_before_ready_reports_failed_phase() {
        let status = status_for("svc", service_entry(AppRuntimePhase::Starting, Some(1)));

        assert!(!status.running);
        assert_eq!(status.phase, Some(AppRuntimePhase::Failed));
    }

    #[test]
    fn ready_service_that_exited_is_reported_stopped() {
        let status = status_for("svc", service_entry(AppRuntimePhase::Ready, Some(0)));

        assert!(!status.running);
        assert_eq!(status.phase, None);
        assert_eq!(status.pid, None);
        assert_eq!(status.exit_code, None);
    }

    #[test]
    fn failed_service_entry_is_not_running() {
        let entry = service_entry(AppRuntimePhase::Failed, None);

        assert!(!entry_is_running(&entry).expect("读取运行状态失败"));
    }

    #[test]
    fn window_app_status_keeps_legacy_shape() {
        let running = status_for("win", window_entry(None));

        assert!(running.running);
        assert_eq!(running.phase, None);
        assert_eq!(running.pid, Some(4242));

        let stopped = status_for("win", window_entry(Some(0)));

        assert!(!stopped.running);
        assert_eq!(stopped.phase, None);
        assert_eq!(stopped.pid, None);
    }

    #[test]
    fn merge_managed_app_envs_appends_host_service_vars_uniformly_with_highest_precedence() {
        let merged = merge_managed_app_envs(
            vec![
                ("APP_MODE".to_string(), "1".to_string()),
                ("FW_HOST_SERVICE_URL".to_string(), "http://stale".to_string()),
            ],
            vec![("EXTRA".to_string(), "2".to_string())],
            vec![
                (
                    "FW_HOST_SERVICE_URL".to_string(),
                    "http://127.0.0.1:41234".to_string(),
                ),
                (
                    "FW_HOST_SERVICE_TOKEN".to_string(),
                    "fw-host-service-abc".to_string(),
                ),
            ],
        );
        assert_eq!(
            merged.last().map(|(k, v)| (k.as_str(), v.as_str())),
            Some(("FW_HOST_SERVICE_TOKEN", "fw-host-service-abc"))
        );
        let final_url = merged
            .iter()
            .rev()
            .find(|(k, _)| k == "FW_HOST_SERVICE_URL")
            .map(|(_, v)| v.as_str());
        assert_eq!(final_url, Some("http://127.0.0.1:41234"));
    }

    #[test]
    fn inspect_service_runtime_distinguishes_all_four_states_and_tracks_instance_seq() {
        let state = Arc::new(AppLifecycleManager::default());
        let win_exe = Path::new(r"C:\apps\win\win.exe");
        let svc_exe = Path::new(r"C:\apps\svc\svc.exe");
        assert!(matches!(
            state.inspect_service_runtime("missing", win_exe).unwrap(),
            ManagedRuntimeState::NotRunning
        ));

        let mut starting = window_entry(None);
        starting.instance_seq = 101;
        state
            .processes
            .lock()
            .unwrap()
            .insert("win-start".to_string(), Arc::new(starting));
        assert!(matches!(
            state.inspect_service_runtime("win-start", win_exe).unwrap(),
            ManagedRuntimeState::Starting
        ));

        let mut not_ready = window_entry(None);
        not_ready.instance_seq = 102;
        *not_ready.control.lock().unwrap() = AppControlChannelState::NotReady;
        state
            .processes
            .lock()
            .unwrap()
            .insert("win-noctrl".to_string(), Arc::new(not_ready));
        assert!(matches!(
            state.inspect_service_runtime("win-noctrl", win_exe).unwrap(),
            ManagedRuntimeState::ControlNotReady
        ));

        let mut ready = window_entry(None);
        ready.instance_seq = 103;
        *ready.control.lock().unwrap() = AppControlChannelState::Ready(AppControlEndpoint {
            url: "http://127.0.0.1:50001".to_string(),
            token: "ctrl-tok".to_string(),
        });
        state
            .processes
            .lock()
            .unwrap()
            .insert("win-ready".to_string(), Arc::new(ready));
        assert!(matches!(
            state.inspect_service_runtime("win-ready", win_exe).unwrap(),
            ManagedRuntimeState::ControlReady { instance_seq: 103, .. }
        ));
        assert!(state.is_instance_current("win-ready", 103, win_exe).unwrap());
        assert!(!state.is_instance_current("win-ready", 999, win_exe).unwrap());

        let svc_starting = service_entry(AppRuntimePhase::Starting, None);
        state
            .processes
            .lock()
            .unwrap()
            .insert("svc-start".to_string(), Arc::new(svc_starting));
        assert!(matches!(
            state.inspect_service_runtime("svc-start", svc_exe).unwrap(),
            ManagedRuntimeState::Starting
        ));

        let svc_ready = service_entry(AppRuntimePhase::Ready, None);
        state
            .processes
            .lock()
            .unwrap()
            .insert("svc-ready".to_string(), Arc::new(svc_ready));
        assert!(matches!(
            state.inspect_service_runtime("svc-ready", svc_exe).unwrap(),
            ManagedRuntimeState::ControlNotReady
        ));
    }

    #[test]
    fn same_executable_path_handles_normalization_and_rejects_different_targets() {
        assert!(!same_executable_path(Path::new(""), Path::new("")));
        assert!(!same_executable_path(
            Path::new(r"C:\apps\v1\app.exe"),
            Path::new(r"C:\apps\v2\app.exe")
        ));
        #[cfg(target_os = "windows")]
        {
            assert!(same_executable_path(
                Path::new(r"C:\Apps\Demo\.\sub\..\app.exe"),
                Path::new(r"\\?\c:/apps/demo/app.exe")
            ));
        }
    }

    #[test]
    fn inspect_service_runtime_and_instance_check_reject_mismatched_executable_path() {
        let state = Arc::new(AppLifecycleManager::default());
        let old_exe = PathBuf::from(r"C:\apps\folders-v1\folders.exe");
        let new_exe = PathBuf::from(r"C:\apps\folders-v2\folders.exe");

        let mut running_old = window_entry(None);
        running_old.instance_seq = 201;
        running_old.exe_path = old_exe.clone();
        *running_old.control.lock().unwrap() = AppControlChannelState::Ready(AppControlEndpoint {
            url: "http://127.0.0.1:50002".to_string(),
            token: "old-ctrl".to_string(),
        });
        state
            .processes
            .lock()
            .unwrap()
            .insert("folders".to_string(), Arc::new(running_old));

        // 对旧路径：运行且控制通道就绪
        assert!(matches!(
            state.inspect_service_runtime("folders", &old_exe).unwrap(),
            ManagedRuntimeState::ControlReady { instance_seq: 201, .. }
        ));
        assert!(state.is_instance_current("folders", 201, &old_exe).unwrap());

        // 注册路径已切换至新程序后：旧进程绝不能冒充新目标，并明确区分路径冲突与未运行
        assert!(matches!(
            state.inspect_service_runtime("folders", &new_exe).unwrap(),
            ManagedRuntimeState::PathMismatch
        ));
        assert!(!state.is_instance_current("folders", 201, &new_exe).unwrap());

        // 若旧进程已退出，则应报告 NotRunning，不再误报冲突
        let mut exited_old = window_entry(Some(0));
        exited_old.instance_seq = 202;
        exited_old.exe_path = old_exe;
        state
            .processes
            .lock()
            .unwrap()
            .insert("folders".to_string(), Arc::new(exited_old));
        assert!(matches!(
            state.inspect_service_runtime("folders", &new_exe).unwrap(),
            ManagedRuntimeState::NotRunning
        ));
    }

    #[test]
    fn desktop_and_service_path_mismatch_share_consistent_conflict_and_allow_after_exit() {
        use super::{resolve_running_entry_for_target, RunningEntryTargetMatch};

        let old_exe = PathBuf::from(r"C:\apps\shared-v1\app.exe");
        let new_exe = PathBuf::from(r"C:\apps\shared-v2\app.exe");

        // 1. 桌面应用运行中 + 路径不一致 -> 明确冲突，且旧进程保留在表内
        let desktop_state = Arc::new(AppLifecycleManager::default());
        let mut desktop_old = window_entry(None);
        desktop_old.exe_path = old_exe.clone();
        let desktop_arc = Arc::new(desktop_old);
        desktop_state
            .processes
            .lock()
            .unwrap()
            .insert("shared".to_string(), Arc::clone(&desktop_arc));
        let desktop_err = match resolve_running_entry_for_target(&desktop_state, "shared", &new_exe)
        {
            Err(err) => err,
            Ok(_) => panic!("桌面应用路径不一致必须返回冲突错误"),
        };

        // 2. 服务应用运行中 + 路径不一致 -> 返回与桌面应用完全一致的冲突语义，且旧进程保留在表内
        let service_state = Arc::new(AppLifecycleManager::default());
        let mut service_old = service_entry(AppRuntimePhase::Ready, None);
        service_old.exe_path = old_exe.clone();
        let service_arc = Arc::new(service_old);
        service_state
            .processes
            .lock()
            .unwrap()
            .insert("shared".to_string(), Arc::clone(&service_arc));
        let service_err = match resolve_running_entry_for_target(&service_state, "shared", &new_exe)
        {
            Err(err) => err,
            Ok(_) => panic!("服务应用路径不一致必须返回冲突错误"),
        };

        assert_eq!(
            desktop_err, service_err,
            "桌面应用与服务类应用在路径不一致时的冲突反馈必须完全一致"
        );
        assert!(desktop_err.contains("不一致") && desktop_err.contains("停止或重启"));
        assert!(Arc::ptr_eq(
            desktop_state.processes.lock().unwrap().get("shared").unwrap(),
            &desktop_arc
        ));
        assert!(Arc::ptr_eq(
            service_state.processes.lock().unwrap().get("shared").unwrap(),
            &service_arc
        ));

        // 3. 相同路径时正常命中同一受管实例
        assert!(matches!(
            resolve_running_entry_for_target(&desktop_state, "shared", &old_exe).unwrap(),
            RunningEntryTargetMatch::SameExecutable(_)
        ));
        assert!(matches!(
            resolve_running_entry_for_target(&service_state, "shared", &old_exe).unwrap(),
            RunningEntryTargetMatch::SameExecutable(_)
        ));

        // 4. 旧进程退出后，新目标不再报冲突，可正常启动
        *desktop_arc.exit_code.lock().unwrap() = Some(0);
        *service_arc.exit_code.lock().unwrap() = Some(0);
        assert!(matches!(
            resolve_running_entry_for_target(&desktop_state, "shared", &new_exe).unwrap(),
            RunningEntryTargetMatch::NotRunning
        ));
        assert!(matches!(
            resolve_running_entry_for_target(&service_state, "shared", &new_exe).unwrap(),
            RunningEntryTargetMatch::NotRunning
        ));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn real_live_child_process_is_not_killed_on_path_conflict_and_can_still_be_explicitly_stopped()
    {
        use super::{
            app_stop_with_mode, launch_service_app, running_app_control_endpoint,
            AppColdStartPolicy, AppLaunchOptions, AppStopMethod, AppStopMode, ManagedAppChild,
            ManagedAppCommand, ManagedAppPipe,
        };
        use crate::app_installer::InstalledServiceApp;
        use crate::app_lifecycle::ServiceDeclaration;
        use std::time::{Duration, Instant};

        tauri::async_runtime::block_on(async {
            // 拉起一个真实存活子进程模拟正在运行的旧程序
            let command = ManagedAppCommand::new(r"C:\Windows\System32\cmd.exe")
                .args(vec![
                    "/C".to_string(),
                    "ping -n 30 127.0.0.1 >nul".to_string(),
                ])
                .stdout(ManagedAppPipe::Null)
                .stderr(ManagedAppPipe::Null);
            let child = ManagedAppChild::spawn(command).expect("拉起模拟存活进程失败");
            let pid = child.id();
            let old_exe = PathBuf::from(r"C:\apps\live-v1\app.exe");
            let new_exe = PathBuf::from(r"C:\apps\live-v2\app.exe");

            let entry = Arc::new(AppProcessEntry {
                instance_seq: 401,
                exe_path: old_exe,
                pid,
                started_at_ms: 1000,
                child: Mutex::new(Some(child)),
                exit_code: Mutex::new(None),
                control: Mutex::new(AppControlChannelState::NotReady),
                service_phase: Mutex::new(Some(AppRuntimePhase::Ready)),
            });
            let state = Arc::new(AppLifecycleManager::default());
            state
                .processes
                .lock()
                .unwrap()
                .insert("live-app".to_string(), Arc::clone(&entry));

            let target_service = InstalledServiceApp {
                manifest_dir: PathBuf::from(r"C:\apps\live-v2"),
                executable_relative: PathBuf::from("app.exe"),
                executable_path: new_exe.clone(),
                declaration: ServiceDeclaration {
                    args: Vec::new(),
                    environment: Vec::new(),
                    ready_match: "ready".to_string(),
                    ready_timeout: Duration::from_secs(5),
                    stop_type: "terminate".to_string(),
                },
            };

            let started = Instant::now();
            let launch_err = launch_service_app(
                &state,
                "live-app".to_string(),
                target_service,
                AppColdStartPolicy::Allow,
                AppLaunchOptions::default(),
            )
            .await
            .expect_err("路径不一致时普通启动必须明确拒绝");
            assert!(launch_err.contains("不一致"));
            assert!(
                started.elapsed() < Duration::from_millis(500),
                "冲突拒绝必须即时返回，不得等待关闭超时"
            );

            let ctrl_err = running_app_control_endpoint(Arc::clone(&state), "live-app", &new_exe)
                .await
                .expect_err("快捷命令控制通道读取遇到路径冲突也必须拒绝");
            assert!(ctrl_err.contains("不一致"));

            // 真实 OS 子进程必须仍然存活且仍在受管表中
            assert!(entry_is_running(&entry).unwrap(), "真实旧进程绝不能被擅自结束");
            assert!(state.processes.lock().unwrap().contains_key("live-app"));

            // 显式停止仍能正常终止该旧进程
            let stop_result = app_stop_with_mode(&state, "live-app".to_string(), AppStopMode::Force)
                .await
                .expect("显式停止旧进程应成功");
            assert!(stop_result.stopped);
            assert!(matches!(
                stop_result.method,
                AppStopMethod::Terminated | AppStopMethod::Killed
            ));
            assert!(!state.processes.lock().unwrap().contains_key("live-app"));
        });
    }

    #[test]
    fn launch_service_app_rejects_path_mismatch_in_both_policies_without_stopping_old_process() {
        use super::{
            app_stop_with_mode, launch_service_app, AppColdStartPolicy, AppLaunchOptions,
            AppStopMode,
        };
        use crate::app_installer::InstalledServiceApp;
        use crate::app_lifecycle::ServiceDeclaration;
        use std::time::Duration;

        let state = Arc::new(AppLifecycleManager::default());
        let old_exe = PathBuf::from(r"C:\apps\svc-v1\svc.exe");
        let new_exe = PathBuf::from(r"C:\apps\svc-v2\svc.exe");

        let mut old_entry = service_entry(AppRuntimePhase::Ready, None);
        old_entry.instance_seq = 301;
        old_entry.exe_path = old_exe.clone();
        let old_arc = Arc::new(old_entry);
        state
            .processes
            .lock()
            .unwrap()
            .insert("svc".to_string(), Arc::clone(&old_arc));

        let make_target = || InstalledServiceApp {
            manifest_dir: PathBuf::from(r"C:\apps\svc-v2"),
            executable_relative: PathBuf::from("svc.exe"),
            executable_path: new_exe.clone(),
            declaration: ServiceDeclaration {
                args: Vec::new(),
                environment: Vec::new(),
                ready_match: "ready".to_string(),
                ready_timeout: Duration::from_secs(5),
                stop_type: "terminate".to_string(),
            },
        };

        tauri::async_runtime::block_on(async {
            for policy in [AppColdStartPolicy::Allow, AppColdStartPolicy::Skip] {
                let err = launch_service_app(
                    &state,
                    "svc".to_string(),
                    make_target(),
                    policy,
                    AppLaunchOptions::default(),
                )
                .await
                .expect_err("路径不一致时服务应用启动（含 Skip）必须明确报错冲突，不得静默放过或关闭旧进程");
                assert!(
                    err.contains("不一致") && err.contains("停止或重启"),
                    "冲突错误应明确说明路径不一致并交由用户停止或重启，实际: {err}"
                );
                let current = state
                    .processes
                    .lock()
                    .unwrap()
                    .get("svc")
                    .cloned()
                    .expect("旧服务进程不得被移出受管表");
                assert!(Arc::ptr_eq(&current, &old_arc));
                assert_eq!(current.instance_seq, 301);
                assert!(entry_is_running(&current).unwrap());
            }

            // 显式停止仍保留原有语义，能够清理受管旧服务进程
            let stopped = app_stop_with_mode(&state, "svc".to_string(), AppStopMode::Graceful)
                .await
                .expect("显式停止应成功");
            assert!(!stopped.stopped); // mock 无 child 句柄但应从表移除
            assert!(state.processes.lock().unwrap().get("svc").is_none());
        });
    }

    #[test]
    fn running_app_control_endpoint_reports_conflict_when_registered_path_mismatches() {
        use super::running_app_control_endpoint;

        let state = Arc::new(AppLifecycleManager::default());
        let old_exe = PathBuf::from(r"C:\apps\win-v1\win.exe");
        let new_exe = PathBuf::from(r"C:\apps\win-v2\win.exe");

        let mut old_entry = window_entry(None);
        old_entry.instance_seq = 302;
        old_entry.exe_path = old_exe;
        *old_entry.control.lock().unwrap() = AppControlChannelState::Ready(AppControlEndpoint {
            url: "http://127.0.0.1:50123".to_string(),
            token: "old-ctrl".to_string(),
        });
        let old_arc = Arc::new(old_entry);
        state
            .processes
            .lock()
            .unwrap()
            .insert("win".to_string(), Arc::clone(&old_arc));

        tauri::async_runtime::block_on(async {
            let err = running_app_control_endpoint(Arc::clone(&state), "win", &new_exe)
                .await
                .expect_err("快捷命令仅运行读取遇到路径不一致时应明确报冲突，不得静默伪装未运行或连向旧进程");
            assert!(
                err.contains("不一致") && err.contains("停止或重启"),
                "实际错误: {err}"
            );
            let current = state.processes.lock().unwrap().get("win").cloned().unwrap();
            assert!(Arc::ptr_eq(&current, &old_arc));
        });
    }
}


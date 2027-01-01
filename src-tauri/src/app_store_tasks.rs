//! 商店安装/更新任务：宿主侧的任务状态机。
//!
//! 职责边界：
//! - 本模块拥有「一次商店操作」的生命周期（阶段、进度、取消、结果），并把状态
//!   通过事件广播给任意界面；
//! - 下载、解压、写入安装等物理动作仍由 `app_installer` 提供；
//! - 取消信号通过 `TaskCancelToken` 经 `PackageTaskObserver` 注入物理动作，点击取消
//!   立刻唤醒并打断挂起的网络/解压等待，而不是等下一块数据回来再被动检查；
//! - 阶段跃迁与取消请求在同一把任务锁内串行互斥，每次运行绑定单调递增的 `run_id`，
//!   保证状态跃迁与时间戳严格单调、零跨任务串味。

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter};

use crate::app_installer::{
    self, AppStoreInstallRequest, AppStoreUpdateRequest, ExtractedAppPackage, PackageTaskObserver,
    TASK_CANCELED_MESSAGE,
};
use crate::app_lifecycle::{stop_registered_app_for_update, AppLifecycleManager};
use crate::download_transfer::TaskCancelToken;
use crate::host_primitives::emit_toast;
use crate::{is_safe_id, now_ms};

pub(crate) const STORE_TASKS_CHANGED_EVENT: &str = "fast-window:app-store-tasks-changed";

/// 进度事件的最小节流间隔；阶段与结束状态不受节流，始终即时广播。
const PROGRESS_EMIT_INTERVAL: Duration = Duration::from_millis(120);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum StoreTaskAction {
    Install,
    Update,
}

impl StoreTaskAction {
    fn label(self) -> &'static str {
        match self {
            Self::Install => "安装",
            Self::Update => "更新",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum StoreTaskPhase {
    Downloading,
    Extracting,
    Applying,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum StoreTaskStatus {
    Running,
    Succeeded,
    Failed,
    Canceled,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StoreTaskProgress {
    done: u64,
    total: Option<u64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StoreTaskSnapshot {
    pub(crate) app_id: String,
    pub(crate) app_name: String,
    pub(crate) action: StoreTaskAction,
    pub(crate) phase: StoreTaskPhase,
    pub(crate) status: StoreTaskStatus,
    pub(crate) cancel_requested: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) progress: Option<StoreTaskProgress>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) error: Option<String>,
    pub(crate) started_at_ms: u64,
    pub(crate) updated_at_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) finished_at_ms: Option<u64>,
}

/// 任务事件载荷：更新携带任务快照，清除携带被移除的条目 id，两者互斥。
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct StoreTasksChangedPayload {
    #[serde(skip_serializing_if = "Option::is_none")]
    task: Option<StoreTaskSnapshot>,
    #[serde(skip_serializing_if = "Option::is_none")]
    removed_app_id: Option<String>,
}

struct StoreTaskEntry {
    run_id: u64,
    snapshot: StoreTaskSnapshot,
    cancel: TaskCancelToken,
    last_progress_emit: Option<Instant>,
}

struct BegunTask {
    run_id: u64,
    snapshot: StoreTaskSnapshot,
    cancel: TaskCancelToken,
}

/// 任务注册表：按应用 id 索引，同一条目同时只允许一个进行中任务。
/// 已结束任务保留到用户清除或同条目新任务替换为止。
#[derive(Default)]
pub(crate) struct StoreTaskManager {
    tasks: Mutex<HashMap<String, StoreTaskEntry>>,
    next_run_id: AtomicU64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StoreTaskStartRequest {
    pub(crate) action: StoreTaskAction,
    pub(crate) url: String,
    pub(crate) expected_sha256: String,
    pub(crate) expected_id: String,
    pub(crate) expected_version: String,
    pub(crate) app_name: String,
    #[serde(default)]
    pub(crate) install_dir: Option<String>,
}

/// 启动前的完整执行计划：准备阶段失败会在创建任务之前直接返回错误。
struct StoreTaskPlan {
    app_id: String,
    app_name: String,
    action: StoreTaskAction,
    install_req: AppStoreInstallRequest,
    app_container: PathBuf,
    existing_record: Option<Value>,
    registry_id: Option<String>,
}

fn next_monotonic_ts(prev_ms: u64) -> u64 {
    now_ms().max(prev_ms.saturating_add(1))
}

fn build_plan(app: &AppHandle, req: StoreTaskStartRequest) -> Result<StoreTaskPlan, String> {
    let app_name = req.app_name.trim().to_string();
    if app_name.is_empty() {
        return Err("appName 不能为空".to_string());
    }

    match req.action {
        StoreTaskAction::Install => {
            let install_dir = req
                .install_dir
                .map(|dir| dir.trim().to_string())
                .filter(|dir| !dir.is_empty())
                .ok_or_else(|| "installDir 不能为空".to_string())?;
            let prepared = app_installer::prepare_install_target(
                app,
                AppStoreInstallRequest {
                    url: req.url,
                    expected_sha256: req.expected_sha256,
                    expected_id: req.expected_id,
                    expected_version: req.expected_version,
                    install_dir,
                },
            )?;
            Ok(StoreTaskPlan {
                app_id: prepared.req.expected_id.clone(),
                app_name,
                action: StoreTaskAction::Install,
                install_req: prepared.req,
                app_container: prepared.app_container,
                existing_record: prepared.existing_record,
                registry_id: prepared.registry_id,
            })
        }
        StoreTaskAction::Update => {
            let prepared = app_installer::prepare_update_target(
                app,
                AppStoreUpdateRequest {
                    url: req.url,
                    expected_sha256: req.expected_sha256,
                    expected_id: req.expected_id,
                    expected_version: req.expected_version,
                },
            )?;
            Ok(StoreTaskPlan {
                app_id: prepared.install_req.expected_id.clone(),
                app_name,
                action: StoreTaskAction::Update,
                install_req: prepared.install_req,
                app_container: prepared.app_container,
                existing_record: Some(prepared.existing_record),
                registry_id: Some(prepared.registry_id),
            })
        }
    }
}

impl StoreTaskManager {
    fn lock_tasks(&self) -> Result<MutexGuard<'_, HashMap<String, StoreTaskEntry>>, String> {
        self.tasks
            .lock()
            .map_err(|_| "商店任务状态锁定失败".to_string())
    }

    fn begin_entry(
        &self,
        app_id: &str,
        app_name: &str,
        action: StoreTaskAction,
    ) -> Result<BegunTask, String> {
        let mut tasks = self.lock_tasks()?;
        let prev_updated = match tasks.get(app_id) {
            Some(existing) if existing.snapshot.status == StoreTaskStatus::Running => {
                return Err(format!("{app_name} 已有进行中的任务"));
            }
            Some(existing) => existing.snapshot.updated_at_ms,
            None => 0,
        };
        let now = if prev_updated > 0 {
            next_monotonic_ts(prev_updated)
        } else {
            now_ms()
        };
        let run_id = self.next_run_id.fetch_add(1, Ordering::Relaxed) + 1;
        let cancel = TaskCancelToken::new();
        let snapshot = StoreTaskSnapshot {
            app_id: app_id.to_string(),
            app_name: app_name.to_string(),
            action,
            phase: StoreTaskPhase::Downloading,
            status: StoreTaskStatus::Running,
            cancel_requested: false,
            progress: None,
            error: None,
            started_at_ms: now,
            updated_at_ms: now,
            finished_at_ms: None,
        };
        tasks.insert(
            app_id.to_string(),
            StoreTaskEntry {
                run_id,
                snapshot: snapshot.clone(),
                cancel: cancel.clone(),
                last_progress_emit: None,
            },
        );
        Ok(BegunTask {
            run_id,
            snapshot,
            cancel,
        })
    }

    fn begin(&self, app: &AppHandle, plan: &StoreTaskPlan) -> Result<BegunTask, String> {
        let begun = self.begin_entry(&plan.app_id, &plan.app_name, plan.action)?;
        emit_task_changed(app, begun.snapshot.clone());
        Ok(begun)
    }

    fn cancel_entry(&self, app_id: &str) -> Result<(StoreTaskSnapshot, bool), String> {
        let mut tasks = self.lock_tasks()?;
        let entry = tasks
            .get_mut(app_id)
            .ok_or_else(|| "任务不存在".to_string())?;
        if entry.snapshot.status != StoreTaskStatus::Running {
            return Err("任务已结束，无法取消".to_string());
        }
        if entry.snapshot.phase == StoreTaskPhase::Applying {
            return Err("正在写入文件，无法取消".to_string());
        }
        if !entry.snapshot.cancel_requested {
            entry.snapshot.cancel_requested = true;
            entry.snapshot.updated_at_ms = next_monotonic_ts(entry.snapshot.updated_at_ms);
            entry.cancel.cancel();
            return Ok((entry.snapshot.clone(), true));
        }
        Ok((entry.snapshot.clone(), false))
    }

    fn cancel(&self, app: &AppHandle, app_id: &str) -> Result<StoreTaskSnapshot, String> {
        let (snapshot, changed) = self.cancel_entry(app_id)?;
        if changed {
            emit_task_changed(app, snapshot.clone());
        }
        Ok(snapshot)
    }

    /// 原子推进任务阶段：在同一把锁内校验运行代次与取消状态，防止刚接受取消却仍切入 `Applying`。
    fn transition_phase_entry(
        &self,
        app_id: &str,
        run_id: u64,
        phase: StoreTaskPhase,
    ) -> Result<Option<StoreTaskSnapshot>, String> {
        let mut tasks = self.lock_tasks()?;
        let Some(entry) = tasks.get_mut(app_id) else {
            return Err(TASK_CANCELED_MESSAGE.to_string());
        };
        if entry.run_id != run_id || entry.snapshot.status != StoreTaskStatus::Running {
            return Err(TASK_CANCELED_MESSAGE.to_string());
        }
        if entry.snapshot.cancel_requested || entry.cancel.is_canceled() {
            return Err(TASK_CANCELED_MESSAGE.to_string());
        }
        if entry.snapshot.phase == phase {
            return Ok(None);
        }
        entry.snapshot.phase = phase;
        entry.snapshot.progress = None;
        entry.snapshot.updated_at_ms = next_monotonic_ts(entry.snapshot.updated_at_ms);
        entry.last_progress_emit = None;
        Ok(Some(entry.snapshot.clone()))
    }

    fn transition_phase(
        &self,
        app: &AppHandle,
        app_id: &str,
        run_id: u64,
        phase: StoreTaskPhase,
    ) -> Result<(), String> {
        if let Some(snapshot) = self.transition_phase_entry(app_id, run_id, phase)? {
            emit_task_changed(app, snapshot);
        }
        Ok(())
    }

    fn report_progress_entry(
        &self,
        app_id: &str,
        run_id: u64,
        done: u64,
        total: Option<u64>,
    ) -> Option<StoreTaskSnapshot> {
        let now = Instant::now();
        let mut tasks = self.lock_tasks().ok()?;
        let entry = tasks.get_mut(app_id)?;
        if entry.run_id != run_id
            || entry.snapshot.status != StoreTaskStatus::Running
            || entry.snapshot.cancel_requested
            || entry.cancel.is_canceled()
        {
            return None;
        }
        entry.snapshot.progress = Some(StoreTaskProgress { done, total });
        entry.snapshot.updated_at_ms = next_monotonic_ts(entry.snapshot.updated_at_ms);
        let due = match entry.last_progress_emit {
            None => true,
            Some(last) => now.duration_since(last) >= PROGRESS_EMIT_INTERVAL,
        };
        if due {
            entry.last_progress_emit = Some(now);
            Some(entry.snapshot.clone())
        } else {
            None
        }
    }

    fn report_progress(
        &self,
        app: &AppHandle,
        app_id: &str,
        run_id: u64,
        done: u64,
        total: Option<u64>,
    ) {
        if let Some(snapshot) = self.report_progress_entry(app_id, run_id, done, total) {
            emit_task_changed(app, snapshot);
        }
    }

    fn finish_entry(
        &self,
        app_id: &str,
        run_id: u64,
        status: StoreTaskStatus,
        error: Option<String>,
    ) -> Option<StoreTaskSnapshot> {
        let mut tasks = self.lock_tasks().ok()?;
        let entry = tasks.get_mut(app_id)?;
        if entry.run_id != run_id {
            return None;
        }
        entry.snapshot.status = status;
        entry.snapshot.error = error;
        entry.snapshot.progress = None;
        let now = next_monotonic_ts(entry.snapshot.updated_at_ms);
        entry.snapshot.updated_at_ms = now;
        entry.snapshot.finished_at_ms = Some(now);
        Some(entry.snapshot.clone())
    }

    fn finish(
        &self,
        app: &AppHandle,
        app_id: &str,
        run_id: u64,
        status: StoreTaskStatus,
        error: Option<String>,
    ) {
        if let Some(snapshot) = self.finish_entry(app_id, run_id, status, error) {
            emit_task_changed(app, snapshot);
        }
    }

    fn list(&self) -> Vec<StoreTaskSnapshot> {
        match self.lock_tasks() {
            Ok(tasks) => tasks
                .values()
                .map(|entry| entry.snapshot.clone())
                .collect(),
            Err(_) => Vec::new(),
        }
    }

    fn dismiss(&self, app: &AppHandle, app_id: &str) -> Result<(), String> {
        let mut tasks = self.lock_tasks()?;
        let entry = tasks
            .get(app_id)
            .ok_or_else(|| "任务不存在".to_string())?;
        if entry.snapshot.status == StoreTaskStatus::Running {
            return Err("任务进行中，无法清除".to_string());
        }
        tasks.remove(app_id);
        drop(tasks);
        emit_tasks_changed(
            app,
            StoreTasksChangedPayload {
                task: None,
                removed_app_id: Some(app_id.to_string()),
            },
        );
        Ok(())
    }
}

fn emit_task_changed(app: &AppHandle, task: StoreTaskSnapshot) {
    emit_tasks_changed(
        app,
        StoreTasksChangedPayload {
            task: Some(task),
            removed_app_id: None,
        },
    );
}

fn emit_tasks_changed(app: &AppHandle, payload: StoreTasksChangedPayload) {
    let _ = app.emit(STORE_TASKS_CHANGED_EVENT, payload);
}

fn normalize_task_app_id(raw: &str) -> Result<String, String> {
    let id = raw.trim().to_string();
    if !is_safe_id(&id) {
        return Err("appId 不合法".to_string());
    }
    Ok(id)
}

fn ensure_not_canceled(cancel: &TaskCancelToken) -> Result<(), String> {
    if cancel.is_canceled() {
        Err(TASK_CANCELED_MESSAGE.to_string())
    } else {
        Ok(())
    }
}

pub(crate) fn start_store_task_inner(
    app: AppHandle,
    manager: Arc<StoreTaskManager>,
    lifecycle: Arc<AppLifecycleManager>,
    req: StoreTaskStartRequest,
) -> Result<StoreTaskSnapshot, String> {
    let plan = build_plan(&app, req)?;
    let begun = manager.begin(&app, &plan)?;
    let snapshot = begun.snapshot;
    tauri::async_runtime::spawn(run_store_task(
        app,
        manager,
        lifecycle,
        plan,
        begun.run_id,
        begun.cancel,
    ));
    Ok(snapshot)
}

pub(crate) fn cancel_store_task_inner(
    app: &AppHandle,
    manager: &StoreTaskManager,
    app_id: &str,
) -> Result<StoreTaskSnapshot, String> {
    let id = normalize_task_app_id(app_id)?;
    manager.cancel(app, &id)
}

pub(crate) fn list_store_tasks_inner(manager: &StoreTaskManager) -> Vec<StoreTaskSnapshot> {
    manager.list()
}

pub(crate) fn dismiss_store_task_inner(
    app: &AppHandle,
    manager: &StoreTaskManager,
    app_id: &str,
) -> Result<(), String> {
    let id = normalize_task_app_id(app_id)?;
    manager.dismiss(app, &id)
}

#[tauri::command]
pub(crate) fn app_store_task_start(
    app: AppHandle,
    manager: tauri::State<'_, Arc<StoreTaskManager>>,
    lifecycle: tauri::State<'_, Arc<AppLifecycleManager>>,
    req: StoreTaskStartRequest,
) -> Result<StoreTaskSnapshot, String> {
    start_store_task_inner(app, manager.inner().clone(), lifecycle.inner().clone(), req)
}

#[tauri::command]
pub(crate) fn app_store_task_cancel(
    app: AppHandle,
    manager: tauri::State<'_, Arc<StoreTaskManager>>,
    app_id: String,
) -> Result<StoreTaskSnapshot, String> {
    cancel_store_task_inner(&app, manager.inner(), &app_id)
}

#[tauri::command]
pub(crate) fn app_store_task_list(
    manager: tauri::State<'_, Arc<StoreTaskManager>>,
) -> Vec<StoreTaskSnapshot> {
    list_store_tasks_inner(manager.inner())
}

#[tauri::command]
pub(crate) fn app_store_task_dismiss(
    app: AppHandle,
    manager: tauri::State<'_, Arc<StoreTaskManager>>,
    app_id: String,
) -> Result<(), String> {
    dismiss_store_task_inner(&app, manager.inner(), &app_id)
}

async fn run_store_task(
    app: AppHandle,
    manager: Arc<StoreTaskManager>,
    lifecycle: Arc<AppLifecycleManager>,
    plan: StoreTaskPlan,
    run_id: u64,
    cancel: TaskCancelToken,
) {
    let app_id = plan.app_id.clone();
    let observer = PackageTaskObserver::new(cancel.clone(), {
        let app = app.clone();
        let manager = manager.clone();
        let app_id = app_id.clone();
        Arc::new(move |done, total| manager.report_progress(&app, &app_id, run_id, done, total))
    });

    let result =
        run_store_task_steps(&app, &manager, &lifecycle, &plan, run_id, &observer, &cancel).await;

    match result {
        Ok(()) => {
            manager.finish(&app, &app_id, run_id, StoreTaskStatus::Succeeded, None);
            emit_toast(
                &app,
                format!("已{}应用：{}", plan.action.label(), plan.app_name),
            );
        }
        Err(_) if cancel.is_canceled() => {
            manager.finish(&app, &app_id, run_id, StoreTaskStatus::Canceled, None);
        }
        Err(error) => {
            manager.finish(
                &app,
                &app_id,
                run_id,
                StoreTaskStatus::Failed,
                Some(error.clone()),
            );
            emit_toast(
                &app,
                format!(
                    "应用{}失败：{}（{}）",
                    plan.action.label(),
                    plan.app_name,
                    error
                ),
            );
        }
    }
}

async fn run_store_task_steps(
    app: &AppHandle,
    manager: &Arc<StoreTaskManager>,
    lifecycle: &Arc<AppLifecycleManager>,
    plan: &StoreTaskPlan,
    run_id: u64,
    observer: &PackageTaskObserver,
    cancel: &TaskCancelToken,
) -> Result<(), String> {
    ensure_not_canceled(cancel)?;
    let zip_path = app_installer::download_app_package(&plan.install_req, observer).await?;

    manager.transition_phase(app, &plan.app_id, run_id, StoreTaskPhase::Extracting)?;
    let extract_result = spawn_extract(plan, observer, zip_path.clone()).await;
    let _ = tokio::fs::remove_file(&zip_path).await;
    let package = extract_result?;

    manager.transition_phase(app, &plan.app_id, run_id, StoreTaskPhase::Applying)?;
    if let Some(registry_id) = plan.registry_id.as_deref() {
        let _ = stop_registered_app_for_update(lifecycle, registry_id).await?;
    }
    app_installer::install_extracted_app_package(
        app,
        package,
        plan.app_container.clone(),
        plan.existing_record.clone(),
    )
    .await?;
    Ok(())
}

async fn spawn_extract(
    plan: &StoreTaskPlan,
    observer: &PackageTaskObserver,
    zip_path: PathBuf,
) -> Result<ExtractedAppPackage, String> {
    let apps_dir = PathBuf::from(plan.install_req.install_dir.trim());
    let expected_id = plan.install_req.expected_id.clone();
    let expected_version = plan.install_req.expected_version.clone();
    let observer = observer.clone();
    tokio::task::spawn_blocking(move || {
        app_installer::extract_app_package(
            &apps_dir,
            &zip_path,
            &expected_id,
            &expected_version,
            &observer,
        )
    })
    .await
    .map_err(|_| "安装应用失败: 后台任务异常退出".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snapshot_serializes_to_frontend_contract() {
        let snapshot = StoreTaskSnapshot {
            app_id: "demo-app".to_string(),
            app_name: "Demo".to_string(),
            action: StoreTaskAction::Install,
            phase: StoreTaskPhase::Downloading,
            status: StoreTaskStatus::Running,
            cancel_requested: false,
            progress: Some(StoreTaskProgress {
                done: 512,
                total: Some(2048),
            }),
            error: None,
            started_at_ms: 1,
            updated_at_ms: 2,
            finished_at_ms: None,
        };

        let value = serde_json::to_value(&snapshot).expect("快照应可序列化");
        assert_eq!(value["appId"], "demo-app");
        assert_eq!(value["action"], "install");
        assert_eq!(value["phase"], "downloading");
        assert_eq!(value["status"], "running");
        assert_eq!(value["cancelRequested"], false);
        assert_eq!(value["progress"]["done"], 512);
        assert_eq!(value["progress"]["total"], 2048);
        assert!(value.get("error").is_none());
        assert!(value.get("finishedAtMs").is_none());
    }

    #[test]
    fn changed_payload_removes_task() {
        let payload = StoreTasksChangedPayload {
            task: None,
            removed_app_id: Some("demo-app".to_string()),
        };
        let value = serde_json::to_value(&payload).expect("载荷应可序列化");
        assert_eq!(value["removedAppId"], "demo-app");
        assert!(value.get("task").is_none());
    }

    #[test]
    fn cancel_atomically_blocks_transition_into_applying_and_rejects_after_applying() {
        let manager = StoreTaskManager::default();
        let begun = manager
            .begin_entry("demo-app", "Demo", StoreTaskAction::Update)
            .expect("启动任务失败");
        let extracting = manager
            .transition_phase_entry("demo-app", begun.run_id, StoreTaskPhase::Extracting)
            .expect("进入解压阶段应成功")
            .expect("阶段变化应产出新快照");
        assert_eq!(extracting.phase, StoreTaskPhase::Extracting);
        assert!(extracting.updated_at_ms > begun.snapshot.updated_at_ms);

        let (canceled, changed) = manager
            .cancel_entry("demo-app")
            .expect("解压阶段应允许取消");
        assert!(changed);
        assert!(canceled.cancel_requested);
        assert!(begun.cancel.is_canceled());
        assert!(canceled.updated_at_ms > extracting.updated_at_ms);

        let err = manager
            .transition_phase_entry("demo-app", begun.run_id, StoreTaskPhase::Applying)
            .expect_err("已取消任务绝不能继续切入 Applying 覆写文件");
        assert_eq!(err, TASK_CANCELED_MESSAGE);

        let finished = manager
            .finish_entry("demo-app", begun.run_id, StoreTaskStatus::Canceled, None)
            .expect("结束任务应产出终态快照");
        assert_eq!(finished.status, StoreTaskStatus::Canceled);
        assert!(finished.updated_at_ms > canceled.updated_at_ms);

        // 第二轮直接进入 Applying，验证 Applying 阶段拒绝取消。
        let second = manager
            .begin_entry("demo-app", "Demo", StoreTaskAction::Update)
            .expect("已结束任务允许重新启动");
        assert!(second.snapshot.started_at_ms > finished.updated_at_ms);
        manager
            .transition_phase_entry("demo-app", second.run_id, StoreTaskPhase::Applying)
            .expect("未取消任务应可进入 Applying");
        let applying_err = manager
            .cancel_entry("demo-app")
            .expect_err("Applying 写入阶段应拒绝取消");
        assert_eq!(applying_err, "正在写入文件，无法取消");
    }

    #[test]
    fn stale_run_id_cannot_overwrite_restarted_task_and_canceled_task_ignores_progress() {
        let manager = StoreTaskManager::default();
        let first = manager
            .begin_entry("demo-app", "Demo", StoreTaskAction::Install)
            .expect("首次启动失败");

        let (cancel_snap, _) = manager.cancel_entry("demo-app").expect("首次取消失败");
        assert!(
            manager
                .report_progress_entry("demo-app", first.run_id, 128, Some(1024))
                .is_none(),
            "已请求取消后应忽略迟到的进度回报"
        );
        let first_done = manager
            .finish_entry("demo-app", first.run_id, StoreTaskStatus::Canceled, None)
            .expect("首次终态应产出");
        assert!(first_done.updated_at_ms > cancel_snap.updated_at_ms);

        let second = manager
            .begin_entry("demo-app", "Demo", StoreTaskAction::Install)
            .expect("重新启动失败");
        assert_ne!(first.run_id, second.run_id);

        assert!(manager
            .report_progress_entry("demo-app", first.run_id, 999, Some(1024))
            .is_none());
        assert!(manager
            .finish_entry("demo-app", first.run_id, StoreTaskStatus::Failed, Some("stale".into()))
            .is_none());

        let active = manager
            .list()
            .into_iter()
            .find(|item| item.app_id == "demo-app")
            .expect("应保留第二轮任务");
        assert_eq!(active.status, StoreTaskStatus::Running);
        assert!(!active.cancel_requested);
        assert!(active.error.is_none());
    }

    #[test]
    fn canceling_stalled_store_download_transitions_manager_to_canceled_immediately() {
        use std::io::{Read as _, Write as _};
        use std::net::TcpListener;
        use std::sync::mpsc;

        let root = std::env::temp_dir().join(format!(
            "fw-store-task-cancel-e2e-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let apps_dir = root.join("apps");
        std::fs::create_dir_all(&apps_dir).expect("创建测试目录失败");

        let listener = TcpListener::bind(("127.0.0.1", 0)).expect("绑定本地端口失败");
        let addr = listener.local_addr().expect("获取本地端口失败");
        let (release_tx, release_rx) = mpsc::channel::<()>();
        let first_chunk = vec![0x33u8; 512];
        let first_len = first_chunk.len() as u64;
        let server_join = std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut buf = [0u8; 1024];
                let _ = stream.read(&mut buf);
                let header =
                    "HTTP/1.1 200 OK\r\nContent-Length: 41943040\r\nConnection: close\r\n\r\n";
                let _ = stream.write_all(header.as_bytes());
                let _ = stream.write_all(&first_chunk);
                let _ = stream.flush();
                let _ = release_rx.recv();
            }
        });

        let manager = Arc::new(StoreTaskManager::default());
        let begun = manager
            .begin_entry("demo-app", "Demo App", StoreTaskAction::Update)
            .expect("启动任务失败");
        let (progress_tx, progress_rx) = mpsc::channel::<u64>();
        let manager_for_bg = manager.clone();
        let req = AppStoreInstallRequest {
            url: format!("http://{addr}/demo-app.zip"),
            expected_sha256: "b".repeat(64),
            expected_id: "demo-app".to_string(),
            expected_version: "0.4.33".to_string(),
            install_dir: apps_dir.to_string_lossy().to_string(),
        };

        let rt = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .expect("创建 tokio 运行时失败");

        rt.block_on(async {
            let cancel_for_bg = begun.cancel.clone();
            let run_id = begun.run_id;
            let bg = tokio::spawn(async move {
                let observer = PackageTaskObserver::new(cancel_for_bg.clone(), {
                    let manager = manager_for_bg.clone();
                    Arc::new(move |done, total| {
                        let _ = manager.report_progress_entry("demo-app", run_id, done, total);
                        if done >= first_len {
                            let _ = progress_tx.send(done);
                        }
                    })
                });
                let res = app_installer::download_app_package(&req, &observer).await;
                match res {
                    Err(_) if cancel_for_bg.is_canceled() => {
                        manager_for_bg.finish_entry(
                            "demo-app",
                            run_id,
                            StoreTaskStatus::Canceled,
                            None,
                        );
                    }
                    Err(err) => {
                        manager_for_bg.finish_entry(
                            "demo-app",
                            run_id,
                            StoreTaskStatus::Failed,
                            Some(err),
                        );
                    }
                    Ok(_) => {
                        manager_for_bg.finish_entry(
                            "demo-app",
                            run_id,
                            StoreTaskStatus::Succeeded,
                            None,
                        );
                    }
                }
            });

            progress_rx
                .recv_timeout(Duration::from_secs(3))
                .expect("应先收到首块下载进度");
            tokio::time::sleep(Duration::from_millis(40)).await;

            let (canceling_snap, changed) = manager
                .cancel_entry("demo-app")
                .expect("应接受取消请求");
            assert!(changed);
            assert!(canceling_snap.cancel_requested);

            tokio::time::timeout(Duration::from_millis(400), bg)
                .await
                .expect("挂起下载收到取消后必须在 400ms 内完成收敛，不能卡在正在取消")
                .expect("后台任务不应 panic");

            let final_snap = manager
                .list()
                .into_iter()
                .find(|item| item.app_id == "demo-app")
                .expect("应存在终态任务快照");
            assert_eq!(final_snap.status, StoreTaskStatus::Canceled);
            assert!(final_snap.updated_at_ms > canceling_snap.updated_at_ms);
            assert!(final_snap.finished_at_ms.is_some());
        });

        drop(release_tx);
        let _ = server_join.join();
        let leftovers: Vec<String> = std::fs::read_dir(&apps_dir)
            .expect("读取安装目录失败")
            .filter_map(Result::ok)
            .map(|entry| entry.file_name().to_string_lossy().to_string())
            .filter(|name| name.starts_with(".tmp-app-download-"))
            .collect();
        assert!(leftovers.is_empty(), "不应残留临时下载文件：{leftovers:?}");
        let _ = std::fs::remove_dir_all(&root);
    }
}

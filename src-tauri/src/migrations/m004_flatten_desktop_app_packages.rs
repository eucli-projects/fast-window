//! 一次性启动前迁移：将历史 `package/` 子目录布局下的桌面应用无损拍平至应用根目录。
//!
//! 设计红线：
//! 1. **严格一次性**：迁移完成后在 `data/__app/migrations.json` 记账封存，此后启动直接短路
//!    返回，绝不演变为常驻目录黑名单，不会误伤未来任何自带 `package/` 目录的新应用；
//! 2. **只拍平桌面应用**：通过 `app_installer` 唯一清单源识别，明确跳过全部 `service-app`，
//!    不触碰服务应用内置数据与配置路径；
//! 3. **不动用户数据路径**：外层既有 `data/`、`webview2/` 及零散配置一字节不动；仅把 `package/`
//!    中的程序与清单提至外层容器目录，然后删除空 `package/` 并更新注册记录中的 `path`；
//! 4. **冲突跳过 + 占用完整回滚**：先做零同名冲突预检；任一文件移动失败（如被运行中进程占用）
//!    立即按逆序完整回滚已移动条目并保持原注册路径不变，推迟记账待下次启动补齐。

use std::ffi::OsString;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::app_installer::{
    inspect_registered_desktop_app_for_flatten, LegacyDesktopPackageLocation,
};

const APP_ID: &str = "__app";
const MIGRATIONS_LEDGER_FILE: &str = "migrations.json";
pub(crate) const MIGRATION_ID: &str = "m004_flatten_desktop_app_packages";

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct MigrationsLedger {
    #[serde(default)]
    completed: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct FlattenMigrationReport {
    pub(crate) skipped_already_completed: bool,
    pub(crate) flattened_count: usize,
    pub(crate) skipped_count: usize,
    pub(crate) conflict_count: usize,
    pub(crate) deferred_busy_count: usize,
    pub(crate) registry_updated: bool,
    pub(crate) marked_completed: bool,
}

enum FlattenAppOutcome {
    Flattened(PathBuf),
    Conflict(String),
    DeferredBusy(String),
}

fn ledger_path(app: &tauri::AppHandle) -> PathBuf {
    crate::app_data_dir(app)
        .join(APP_ID)
        .join(MIGRATIONS_LEDGER_FILE)
}

fn is_migration_completed(path: &Path) -> Result<bool, String> {
    if !path.is_file() {
        return Ok(false);
    }
    let text =
        std::fs::read_to_string(path).map_err(|e| format!("读取宿主迁移账本失败: {e}"))?;
    let ledger: MigrationsLedger =
        serde_json::from_str(&text).map_err(|e| format!("解析宿主迁移账本失败: {e}"))?;
    Ok(ledger.completed.iter().any(|id| id == MIGRATION_ID))
}

fn mark_migration_completed(path: &Path) -> Result<(), String> {
    crate::json_file::with_exclusive_path(path, || {
        let mut ledger = if path.is_file() {
            let text = std::fs::read_to_string(path)
                .map_err(|e| format!("读取宿主迁移账本失败: {e}"))?;
            serde_json::from_str::<MigrationsLedger>(&text)
                .map_err(|e| format!("解析宿主迁移账本失败: {e}"))?
        } else {
            MigrationsLedger::default()
        };
        if !ledger.completed.iter().any(|id| id == MIGRATION_ID) {
            ledger.completed.push(MIGRATION_ID.to_string());
        }
        let value = serde_json::to_value(&ledger)
            .map_err(|e| format!("序列化宿主迁移账本失败: {e}"))?;
        crate::json_file::write_pretty_unlocked(path, &value)
    })
}

fn collect_top_level_names(dir: &Path) -> Result<Vec<OsString>, String> {
    let entries = std::fs::read_dir(dir).map_err(|e| format!("读取目录失败: {e}"))?;
    let mut names = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|e| format!("读取目录条目失败: {e}"))?;
        names.push(entry.file_name());
    }
    Ok(names)
}

fn rollback_moved_entries(
    moved: &[OsString],
    container_dir: &Path,
    legacy_package_dir: &Path,
) -> Vec<String> {
    let mut errors = Vec::new();
    for name in moved.iter().rev() {
        let src = container_dir.join(name);
        let dst = legacy_package_dir.join(name);
        if let Err(error) = std::fs::rename(&src, &dst) {
            errors.push(format!("{}: {error}", name.to_string_lossy()));
        }
    }
    errors
}

fn flatten_single_desktop_package_dir(
    location: &LegacyDesktopPackageLocation,
) -> FlattenAppOutcome {
    let names = match collect_top_level_names(&location.legacy_package_dir) {
        Ok(names) => names,
        Err(error) => return FlattenAppOutcome::DeferredBusy(error),
    };

    for name in &names {
        let dst = location.container_dir.join(name);
        if std::fs::symlink_metadata(&dst).is_ok() {
            return FlattenAppOutcome::Conflict(format!(
                "目标目录已存在同名项，跳过拍平以避免覆盖数据: {}",
                dst.display()
            ));
        }
    }

    let mut moved: Vec<OsString> = Vec::with_capacity(names.len());
    for name in names {
        let src = location.legacy_package_dir.join(&name);
        let dst = location.container_dir.join(&name);
        if let Err(error) = std::fs::rename(&src, &dst) {
            let rollback_errors =
                rollback_moved_entries(&moved, &location.container_dir, &location.legacy_package_dir);
            let detail = if rollback_errors.is_empty() {
                format!("移动 {} 失败（已完整回滚）: {error}", name.to_string_lossy())
            } else {
                format!(
                    "移动 {} 失败: {error}; 部分回滚失败: {}",
                    name.to_string_lossy(),
                    rollback_errors.join("; ")
                )
            };
            return FlattenAppOutcome::DeferredBusy(detail);
        }
        moved.push(name);
    }

    if let Err(error) = std::fs::remove_dir(&location.legacy_package_dir) {
        let rollback_errors =
            rollback_moved_entries(&moved, &location.container_dir, &location.legacy_package_dir);
        let detail = if rollback_errors.is_empty() {
            format!("删除空 package 目录失败（已完整回滚）: {error}")
        } else {
            format!(
                "删除空 package 目录失败: {error}; 部分回滚失败: {}",
                rollback_errors.join("; ")
            )
        };
        return FlattenAppOutcome::DeferredBusy(detail);
    }

    FlattenAppOutcome::Flattened(location.container_dir.join(&location.executable_relative))
}

fn record_exe_path(record: &Value) -> Option<PathBuf> {
    record
        .get("path")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|path| !path.is_empty())
        .map(PathBuf::from)
}

fn flatten_records(records: &mut [Value]) -> FlattenMigrationReport {
    let mut report = FlattenMigrationReport::default();

    for record in records.iter_mut() {
        let Some(exe_path) = record_exe_path(record) else {
            report.skipped_count += 1;
            continue;
        };
        let location = match inspect_registered_desktop_app_for_flatten(&exe_path) {
            Ok(Some(location)) => location,
            Ok(None) => {
                report.skipped_count += 1;
                continue;
            }
            Err(error) => {
                eprintln!(
                    "[migrations:{MIGRATION_ID}] 跳过无法解析的记录 {}: {error}",
                    exe_path.display()
                );
                report.skipped_count += 1;
                continue;
            }
        };

        match flatten_single_desktop_package_dir(&location) {
            FlattenAppOutcome::Flattened(new_exe_path) => {
                if let Some(obj) = record.as_object_mut() {
                    obj.insert(
                        "path".to_string(),
                        Value::String(new_exe_path.to_string_lossy().to_string()),
                    );
                }
                report.flattened_count += 1;
                report.registry_updated = true;
            }
            FlattenAppOutcome::Conflict(reason) => {
                eprintln!("[migrations:{MIGRATION_ID}] {reason}");
                report.conflict_count += 1;
            }
            FlattenAppOutcome::DeferredBusy(reason) => {
                eprintln!("[migrations:{MIGRATION_ID}] 暂缓拍平（下次启动自动重试）: {reason}");
                report.deferred_busy_count += 1;
            }
        }
    }

    report
}

#[cfg(test)]
pub(crate) fn run_with_records(
    migrations_ledger_path: &Path,
    records: &mut [Value],
) -> Result<FlattenMigrationReport, String> {
    if is_migration_completed(migrations_ledger_path)? {
        return Ok(FlattenMigrationReport {
            skipped_already_completed: true,
            ..FlattenMigrationReport::default()
        });
    }

    let mut report = flatten_records(records);
    if report.deferred_busy_count == 0 {
        mark_migration_completed(migrations_ledger_path)?;
        report.marked_completed = true;
    }

    Ok(report)
}

pub(crate) fn run(app: &tauri::AppHandle) -> Result<bool, String> {
    let ledger = ledger_path(app);
    if is_migration_completed(&ledger)? {
        return Ok(false);
    }
    let mut final_report = FlattenMigrationReport::default();
    crate::app_registry::update_persisted_app_records_for_migration(app, |records| {
        final_report = flatten_records(records);
        Ok(final_report.registry_updated)
    })?;
    // 严格先确保 registeredApps.json 落盘成功，再封存一次性迁移账本。
    if final_report.deferred_busy_count == 0 {
        mark_migration_completed(&ledger)?;
    }
    Ok(final_report.registry_updated)
}

#[cfg(test)]
#[path = "m004_flatten_desktop_app_packages_tests.rs"]
mod tests;

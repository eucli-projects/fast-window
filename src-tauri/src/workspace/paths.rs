//! 宿主数据根目录唯一事实源：启动期一次性裁定并终身冻结。
//!
//! 优先级严格为：
//!   1. 显式指定（`--data-dir` > `FAST_WINDOW_DATA_DIR` > `launch.local.json` `dataDir`）：
//!      无条件绑定该目录，无法创建或持锁即拒绝启动，绝不回退；
//!   2. 便携模式（程序本体目录可写）：
//!      启动早期直接尝试在程序本体目录持有独占锁；持锁成功即终身冻结该目录；
//!      若目录已被另一实例占用（`FAST_WINDOW_DATA_DIR_IN_USE`）或遇到非权限类 I/O 错误，
//!      一律立即拒绝启动，绝不静默切往系统目录；
//!   3. 只读安装形态（如 MSI 安装于 Program Files 触发 `PermissionDenied`）：
//!      仅此一种明确形态才延后到 Tauri `setup` 阶段一次性解析系统应用数据目录、
//!      持有独占锁并终身冻结；解析失败直接报错退出，绝不退回当前工作目录（CWD）。
//!
//! 冻结完成后，整个进程生命周期内所有读取只返回内存中的不可变路径，
//! 零磁盘探测、零运行期回退，从结构上杜绝单进程跨目录读写污染与配置回滚。

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use tauri::Manager;

use super::writable::ensure_writable_dir;
use crate::data_dir_lock::{self, DataDirLockError};
use crate::launch_config::{self, LaunchConfig};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum HostBaseDirKind {
    ExplicitOverride,
    PortableExeDir,
    SystemAppData,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ResolvedHostBaseDir {
    pub(crate) path: PathBuf,
    pub(crate) kind: HostBaseDirKind,
}

pub(crate) struct HostBaseDirStore {
    frozen: OnceLock<ResolvedHostBaseDir>,
}

impl HostBaseDirStore {
    pub(crate) const fn new() -> Self {
        Self {
            frozen: OnceLock::new(),
        }
    }

    /// 启动早期（Tauri / WebView2 初始化之前）裁定显式覆盖目录或便携本体目录。
    ///
    /// 返回 `Ok(Some(resolved))` 表示已成功持锁并冻结；
    /// 返回 `Ok(None)` 仅表示未显式覆盖且程序本体目录为只读安装目录（`PermissionDenied`），
    /// 需由 `finalize_on_setup` 在 Tauri 启动阶段完成系统目录冻结。
    pub(crate) fn resolve_early<F>(
        &self,
        data_dir_override: Option<&Path>,
        exe_dir: &Path,
        mut acquire_lock: F,
    ) -> Result<Option<ResolvedHostBaseDir>, DataDirLockError>
    where
        F: FnMut(&Path) -> Result<(), DataDirLockError>,
    {
        if let Some(existing) = self.frozen.get() {
            return Ok(Some(existing.clone()));
        }

        if let Some(override_dir) = data_dir_override {
            acquire_lock(override_dir)?;
            let resolved = ResolvedHostBaseDir {
                path: override_dir.to_path_buf(),
                kind: HostBaseDirKind::ExplicitOverride,
            };
            let _ = self.frozen.set(resolved.clone());
            return Ok(Some(resolved));
        }

        match acquire_lock(exe_dir) {
            Ok(()) => {
                let resolved = ResolvedHostBaseDir {
                    path: exe_dir.to_path_buf(),
                    kind: HostBaseDirKind::PortableExeDir,
                };
                let _ = self.frozen.set(resolved.clone());
                Ok(Some(resolved))
            }
            Err(error) if error.is_permission_denied() => Ok(None),
            Err(error) => Err(error),
        }
    }

    /// Tauri `setup` 入口完成根目录冻结：
    /// 若早期阶段已冻结，则复用既有目录并核验锁一致性（绝不触碰系统目录）；
    /// 否则（仅只读安装形态）一次性解析系统应用数据目录、持有独占锁并终身冻结。
    pub(crate) fn finalize_on_setup<S, F>(
        &self,
        resolve_system_app_data: S,
        mut acquire_lock: F,
    ) -> Result<ResolvedHostBaseDir, String>
    where
        S: FnOnce() -> Result<PathBuf, String>,
        F: FnMut(&Path) -> Result<(), DataDirLockError>,
    {
        if let Some(existing) = self.frozen.get() {
            acquire_lock(&existing.path).map_err(String::from)?;
            return Ok(existing.clone());
        }

        let sys_dir = resolve_system_app_data()?;
        acquire_lock(&sys_dir).map_err(String::from)?;
        let resolved = ResolvedHostBaseDir {
            path: sys_dir,
            kind: HostBaseDirKind::SystemAppData,
        };
        let _ = self.frozen.set(resolved.clone());
        Ok(resolved)
    }

    pub(crate) fn frozen(&self) -> Option<&ResolvedHostBaseDir> {
        self.frozen.get()
    }
}

static HOST_BASE_DIR: HostBaseDirStore = HostBaseDirStore::new();

pub(crate) fn init_early_host_base_dir(launch: &LaunchConfig) -> Result<Option<PathBuf>, String> {
    let exe_dir = launch_config::current_exe_dir()?;
    let resolved = HOST_BASE_DIR
        .resolve_early(launch.data_dir_override(), &exe_dir, data_dir_lock::acquire)
        .map_err(String::from)?;
    Ok(resolved.map(|item| item.path))
}

pub(crate) fn finalize_host_base_dir_on_setup(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let resolved = HOST_BASE_DIR.finalize_on_setup(
        || {
            app.path()
                .app_data_dir()
                .map_err(|error| format!("无法获取系统应用数据目录: {error}"))
        },
        data_dir_lock::acquire,
    )?;
    Ok(resolved.path)
}

pub(crate) fn app_local_base_dir(app: &tauri::AppHandle) -> PathBuf {
    let _ = app;
    HOST_BASE_DIR
        .frozen()
        .expect("Fast Window 数据根目录必须在启动阶段完成冻结")
        .path
        .clone()
}

pub(crate) fn app_data_dir(app: &tauri::AppHandle) -> PathBuf {
    app_local_base_dir(app).join("data")
}

pub(crate) fn app_plugins_dir(app: &tauri::AppHandle) -> PathBuf {
    app_local_base_dir(app).join("plugins")
}

pub(crate) fn app_apps_dir(app: &tauri::AppHandle) -> PathBuf {
    app_local_base_dir(app).join("apps")
}

pub(crate) fn resolve_plugin_output_dir(app: &tauri::AppHandle, plugin_id: &str) -> PathBuf {
    // 配置优先；若不可用则回退到默认目录（避免破坏用户空间）
    if let Some(p) = crate::config_store::read_plugin_output_dir_from_config(app, plugin_id) {
        if ensure_writable_dir(&p).is_ok() {
            return p;
        }
    }
    crate::config_store::plugin_default_output_dir(app, plugin_id)
}

pub(crate) fn resolve_plugin_library_dir(app: &tauri::AppHandle, plugin_id: &str) -> PathBuf {
    // 配置优先；若不可用则回退到默认目录（避免破坏用户空间）
    if let Some(p) = crate::config_store::read_plugin_library_dir_from_config(app, plugin_id) {
        if ensure_writable_dir(&p).is_ok() {
            return p;
        }
    }
    crate::config_store::plugin_default_library_dir(app, plugin_id)
}

#[cfg(test)]
#[path = "paths_tests.rs"]
mod tests;

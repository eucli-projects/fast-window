//! 应用安装目录布局约定。
//!
//! 现行布局为**扁平自包含便携包**：新安装的应用直接落入 `<install_root>/<app_id>/`，
//! 程序本体、清单与运行期数据目录自然平级共存，不再额外嵌套 `package/` 子目录。
//! `legacy_*` 辅助函数仅用于兼容识别尚未拍平的既有服务应用，以及一次性启动前桌面迁移。

use std::path::{Path, PathBuf};

pub(crate) const LEGACY_PACKAGE_DIR_NAME: &str = "package";

/// 新应用的扁平安装目录：`<install_root>/<app_id>`。
pub(crate) fn app_install_dir(install_root: &Path, app_id: &str) -> PathBuf {
    install_root.join(app_id)
}

/// 历史双层布局下的 `package/` 子目录（仅用于旧布局识别与一次性迁移）。
pub(crate) fn legacy_app_package_dir(app_container: &Path) -> PathBuf {
    app_container.join(LEGACY_PACKAGE_DIR_NAME)
}

pub(crate) fn app_container_dir_from_manifest_dir(manifest_dir: &Path) -> Result<PathBuf, String> {
    if is_legacy_package_dir(manifest_dir) {
        return manifest_dir
            .parent()
            .map(Path::to_path_buf)
            .ok_or_else(|| "应用 package 目录没有父目录".to_string());
    }
    Ok(manifest_dir.to_path_buf())
}

pub(crate) fn is_legacy_package_dir(path: &Path) -> bool {
    path.file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.eq_ignore_ascii_case(LEGACY_PACKAGE_DIR_NAME))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_install_root_and_id_to_flat_install_dir() {
        assert_eq!(
            app_install_dir(Path::new("apps"), "demo-app"),
            PathBuf::from("apps").join("demo-app")
        );
    }

    #[test]
    fn identifies_legacy_package_dir_case_insensitively() {
        assert!(is_legacy_package_dir(Path::new("apps/demo-app/package")));
        assert!(is_legacy_package_dir(Path::new("apps/demo-app/Package")));
        assert!(!is_legacy_package_dir(Path::new("apps/demo-app")));
    }

    #[test]
    fn maps_legacy_package_manifest_dir_to_container() {
        assert_eq!(
            app_container_dir_from_manifest_dir(Path::new("apps/demo-app/package")).unwrap(),
            PathBuf::from("apps/demo-app")
        );
    }

    #[test]
    fn keeps_flat_manifest_dir_as_container() {
        assert_eq!(
            app_container_dir_from_manifest_dir(Path::new("apps/demo-app")).unwrap(),
            PathBuf::from("apps/demo-app")
        );
    }
}

use std::path::{Path, PathBuf};

use base64::Engine as _;
use serde_json::Value;
use tauri::AppHandle;

use crate::install_fs::begin_overlay_dir_from_tmp;

use super::archive::safe_relative_path_no_curdir;
use super::{
    registered_app_id, AppPackageCommand, AppPackageManifest, AppStoreInstallResult,
    ExtractedAppPackage, ResolvedInstalledApp, FW_APP_MANIFEST,
};
pub(crate) async fn install_extracted_app_package(
    app: &AppHandle,
    package: ExtractedAppPackage,
    app_container: PathBuf,
    existing: Option<Value>,
) -> Result<AppStoreInstallResult, String> {
    let app_id = package.manifest.id.trim().to_string();
    let package_dir = crate::app_layout::app_package_dir(&app_container);
    let exe_rel = safe_relative_path_no_curdir(&package.manifest.package.windows_executable)?;
    let exe_path = package_dir.join(exe_rel);
    let record = build_registered_app_record(
        &package.manifest,
        &exe_path,
        &package.tmp_dir,
        existing.as_ref(),
    )?;

    let created_container = prepare_app_container(&app_container)?;
    let tag = format!("app-package-{app_id}");
    let overlay = match begin_overlay_dir_from_tmp(&package_dir, &package.tmp_dir, &tag) {
        Ok(overlay) => overlay,
        Err(error) => {
            cleanup_created_app_container(&app_container, created_container)?;
            return Err(format!("安装应用失败: {error}"));
        }
    };

    let registry_result = match existing.as_ref() {
        Some(existing) => {
            let previous_id = registered_app_id(existing)?;
            crate::app_registry::replace_registered_app_record(app, &previous_id, record)
        }
        None => crate::app_registry::upsert_registered_app_record(app, record),
    };

    if let Err(error) = registry_result {
        let rollback = overlay.rollback().err();
        let cleanup = cleanup_created_app_container(&app_container, created_container).err();
        return Err(match rollback {
            Some(rollback_error) => format_with_cleanup_error(
                format!("注册应用失败: {error}; 回滚失败: {rollback_error}"),
                cleanup,
            ),
            None => format_with_cleanup_error(format!("注册应用失败: {error}"), cleanup),
        });
    }
    overlay.commit()?;

    Ok(AppStoreInstallResult {
        app_id,
        version: package.manifest.version.trim().to_string(),
        path: exe_path.to_string_lossy().to_string(),
    })
}

fn prepare_app_container(app_container: &Path) -> Result<bool, String> {
    if app_container.exists() {
        if app_container.is_dir() {
            return Ok(false);
        }
        return Err("应用安装路径已存在但不是目录，拒绝安装".to_string());
    }
    std::fs::create_dir_all(app_container).map_err(|e| format!("创建应用容器目录失败: {e}"))?;
    Ok(true)
}

fn cleanup_created_app_container(app_container: &Path, created: bool) -> Result<(), String> {
    if !created {
        return Ok(());
    }
    match std::fs::remove_dir(app_container) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("清理应用容器目录失败: {e}")),
    }
}

fn format_with_cleanup_error(message: String, cleanup: Option<String>) -> String {
    match cleanup {
        Some(cleanup_error) => format!("{message}; {cleanup_error}"),
        None => message,
    }
}

/// 组装注册记录：写入注册事实（id、path）并原样保留既有注册信息。
/// 首次安装时由应用清单提供名称与图标默认值，宿主快捷命令默认置空不自动添加；
/// 后续商店更新只更新注册事实，不覆盖注册信息里用户可编辑的内容（含已登记的快捷命令）。
pub(super) fn build_registered_app_record(
    manifest: &AppPackageManifest,
    registry_exe_path: &Path,
    package_root: &Path,
    existing: Option<&Value>,
) -> Result<Value, String> {
    let mut record = existing
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    record.insert(
        "id".to_string(),
        Value::String(manifest.id.trim().to_string()),
    );
    record.insert(
        "path".to_string(),
        Value::String(registry_exe_path.to_string_lossy().to_string()),
    );

    if existing.is_none() {
        // 首次安装：名称与图标以清单为默认值写入，宿主快捷命令默认为空，待用户按需登记。
        record.insert(
            "name".to_string(),
            Value::String(manifest.name.trim().to_string()),
        );
        let exe_rel = safe_relative_path_no_curdir(&manifest.package.windows_executable)?;
        let resolve_exe = package_root.join(&exe_rel);
        let icon = resolve_app_icon(manifest, package_root, &resolve_exe)?;
        record.insert("icon".to_string(), Value::String(icon));
        record.insert("commands".to_string(), Value::Array(Vec::new()));
    }

    Ok(Value::Object(record))
}

pub(super) fn resolve_installed_app_icon(installed: &ResolvedInstalledApp) -> Result<String, String> {
    match resolve_app_icon(
        &installed.manifest,
        &installed.manifest_dir,
        &installed.exe_path,
    ) {
        Ok(icon) => Ok(icon),
        Err(error) if installed.legacy => {
            // 一次性迁移通道：历史包图标提取失败不阻断识别，界面按名称回退。
            eprintln!("[app-installer] 旧形态应用图标解析失败，降级为空图标: {error}");
            Ok(String::new())
        }
        Err(error) => Err(error),
    }
}

fn resolve_app_icon(
    manifest: &AppPackageManifest,
    app_root: &Path,
    exe_path: &Path,
) -> Result<String, String> {
    if let Some(icon) = manifest
        .package
        .icon
        .as_deref()
        .map(str::trim)
        .filter(|icon| !icon.is_empty())
    {
        return resolve_manifest_icon(icon, app_root, "应用图标");
    }
    crate::thumbnails::file_thumbnail_png_data_url(exe_path, 64, 64)
        .map_err(|e| format!("提取应用图标失败: {e}"))
}

pub(super) fn resolve_app_commands(
    manifest: &AppPackageManifest,
    app_root: &Path,
) -> Result<Vec<AppPackageCommand>, String> {
    manifest
        .commands
        .iter()
        .map(|command| {
            let icon = match command
                .icon
                .as_deref()
                .map(str::trim)
                .filter(|icon| !icon.is_empty())
            {
                Some(icon) if icon.starts_with("data:image/") || is_short_icon_text(icon) => {
                    Some(icon.to_string())
                }
                Some(icon) => Some(resolve_manifest_icon(icon, app_root, "宿主快捷命令图标")?),
                None => None,
            };
            Ok(AppPackageCommand {
                id: command.id.trim().to_string(),
                title: command.title.trim().to_string(),
                icon,
                hotkey: command
                    .hotkey
                    .as_deref()
                    .map(str::trim)
                    .filter(|hotkey| !hotkey.is_empty())
                    .map(str::to_string),
            })
        })
        .collect()
}

pub(super) fn resolve_manifest_icon(icon: &str, app_root: &Path, label: &str) -> Result<String, String> {
    if icon.starts_with("data:image/") || is_short_icon_text(icon) {
        return Ok(icon.to_string());
    }
    let rel = safe_relative_path_no_curdir(icon)?;
    let full = app_root.join(rel);
    let bytes = std::fs::read(&full).map_err(|e| format!("读取{label}失败: {e}"))?;
    if bytes.len() > 512 * 1024 {
        return Err(format!("{label}过大（>512KB）"));
    }
    let mime = image_mime_by_ext(&full);
    let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
    Ok(format!("data:{mime};base64,{b64}"))
}

pub(super) fn is_short_icon_text(icon: &str) -> bool {
    icon.len() <= 8
        && !icon.contains('/')
        && !icon.contains('\\')
        && !icon.contains('.')
        && !icon.contains(':')
}

fn image_mime_by_ext(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "svg" => "image/svg+xml",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "ico" => "image/x-icon",
        _ => "image/png",
    }
}

pub(crate) fn resolve_installed_app_icon_data_url(exe_path: &Path) -> Option<String> {
    let cap_path =
        crate::service_platform::declaration::resolve_declaration_path_from_exe(exe_path)?;
    let manifest_dir = cap_path.parent()?;
    let manifest_path = manifest_dir.join(FW_APP_MANIFEST);
    let text = std::fs::read_to_string(&manifest_path).ok()?;
    let value: Value = serde_json::from_str(&text).ok()?;
    let raw_icon = value
        .get("package")
        .and_then(|pkg| pkg.get("icon"))
        .and_then(Value::as_str)
        .or_else(|| value.get("icon").and_then(Value::as_str))
        .map(str::trim)
        .filter(|icon| !icon.is_empty())?;
    resolve_manifest_icon(raw_icon, manifest_dir, "应用图标")
        .ok()
        .filter(|url| url.starts_with("data:image/"))
}

pub(crate) fn same_path(a: &Path, b: &Path) -> bool {
    match (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        (Ok(a), Ok(b)) => a == b,
        _ => a == b,
    }
}


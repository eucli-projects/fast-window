use std::collections::BTreeMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::Duration;

use sha2::{Digest, Sha256};
use tauri_plugin_global_shortcut::Shortcut;
use tokio::io::AsyncWriteExt;

use crate::{
    ensure_writable_dir, normalize_zip_name, now_ms, parse_sha256_hex_32, rand_u32,
    safe_relative_path, to_hex_lower,
};

use super::install::is_short_icon_text;
use super::{
    normalize_app_id, normalize_version, AppPackageCommand, AppPackageManifest,
    AppStoreInstallRequest, ExtractedAppPackage, PackageTaskObserver, FW_APP_MANIFEST,
    TASK_CANCELED_MESSAGE,
};

const APP_PACKAGE_MAX_ZIP_BYTES: usize = 200 * 1024 * 1024;
const APP_PACKAGE_MAX_EXTRACT_BYTES: usize = 500 * 1024 * 1024;
const APP_PACKAGE_MAX_FILES: usize = 4096;
pub(super) const APP_ICON_DATA_URL_MAX_LEN: usize = 700 * 1024;
/// 下载应用压缩包到临时文件并完成 sha256 校验；取消或失败时清理临时文件。
pub(crate) async fn download_app_package(
    req: &AppStoreInstallRequest,
    observer: &PackageTaskObserver,
) -> Result<PathBuf, String> {
    let apps_dir = PathBuf::from(req.install_dir.trim());
    ensure_writable_dir(&apps_dir)?;
    let expected = parse_sha256_hex_32(&req.expected_sha256)?;
    let stamp = now_ms();
    let rnd = rand_u32(stamp);
    let tmp_zip = apps_dir.join(format!(".tmp-app-download-{stamp}-{rnd:08x}.zip"));
    if tmp_zip.exists() {
        let _ = tokio::fs::remove_file(&tmp_zip).await;
    }

    let client = reqwest::Client::builder()
        .user_agent(format!("fast-window/{}", env!("CARGO_PKG_VERSION")))
        .timeout(Duration::from_secs(15 * 60))
        .build()
        .map_err(|e| format!("创建 http client 失败: {e}"))?;

    let resp = client
        .get(&req.url)
        .send()
        .await
        .map_err(|e| format!("下载失败: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("下载失败: HTTP {}", resp.status().as_u16()));
    }
    let total_bytes = resp.content_length();

    let mut downloaded = 0u64;
    let mut hasher = Sha256::new();
    let mut f = tokio::fs::File::create(&tmp_zip)
        .await
        .map_err(|e| format!("创建临时文件失败: {e}"))?;
    let mut r = resp;
    let download_result: Result<(), String> = async {
        while let Some(chunk) = r
            .chunk()
            .await
            .map_err(|e| format!("读取下载流失败: {e}"))?
        {
            if observer.canceled() {
                return Err(TASK_CANCELED_MESSAGE.to_string());
            }
            downloaded = downloaded.saturating_add(chunk.len() as u64);
            if downloaded > APP_PACKAGE_MAX_ZIP_BYTES as u64 {
                return Err("应用压缩包过大（>200MB）".to_string());
            }
            hasher.update(&chunk);
            f.write_all(&chunk)
                .await
                .map_err(|e| format!("写入临时文件失败: {e}"))?;
            observer.progress(downloaded, total_bytes);
        }
        f.flush()
            .await
            .map_err(|e| format!("写入临时文件失败: {e}"))?;
        Ok(())
    }
    .await;

    if let Err(e) = download_result {
        let _ = tokio::fs::remove_file(&tmp_zip).await;
        return Err(e);
    }

    let actual = hasher.finalize();
    if actual.as_slice() != expected.as_slice() {
        let _ = tokio::fs::remove_file(&tmp_zip).await;
        return Err(format!(
            "sha256 校验失败：expected={}, got={}",
            to_hex_lower(&expected),
            to_hex_lower(actual.as_slice())
        ));
    }

    observer.progress(downloaded, total_bytes.or(Some(downloaded)));
    Ok(tmp_zip)
}

/// 解压并校验应用包；取消或失败时清理临时目录。
pub(crate) fn extract_app_package(
    apps_dir: &Path,
    zip_path: &Path,
    expected_id: &str,
    expected_version: &str,
    observer: &PackageTaskObserver,
) -> Result<ExtractedAppPackage, String> {
    let file = std::fs::File::open(zip_path).map_err(|e| format!("打开压缩包失败: {e}"))?;
    let mut zip = zip::ZipArchive::new(file).map_err(|e| format!("解析压缩包失败: {e}"))?;

    let (manifest_idx, manifest_name) = find_fw_app_manifest(&mut zip)?;
    let prefix = manifest_name
        .strip_suffix(FW_APP_MANIFEST)
        .unwrap_or("")
        .to_string();

    let manifest = read_manifest_at(&mut zip, manifest_idx)?;
    validate_package_manifest(&manifest, expected_id, expected_version)?;

    let total_entries = count_extractable_entries(&mut zip, &prefix);
    observer.progress(0, Some(total_entries as u64));

    let stamp = now_ms();
    let tmp_dir = apps_dir.join(format!(".tmp-app-install-{expected_id}-{stamp}"));
    if tmp_dir.exists() {
        let _ = std::fs::remove_dir_all(&tmp_dir);
    }
    std::fs::create_dir_all(&tmp_dir).map_err(|e| format!("创建临时目录失败: {e}"))?;

    if let Err(e) = extract_zip_tree(&mut zip, &prefix, &tmp_dir, observer, total_entries) {
        let _ = std::fs::remove_dir_all(&tmp_dir);
        return Err(e);
    }

    if let Err(e) = validate_extracted_app(&tmp_dir, &manifest) {
        let _ = std::fs::remove_dir_all(&tmp_dir);
        return Err(e);
    }
    Ok(ExtractedAppPackage { tmp_dir, manifest })
}

/// 统计将实际解压的文件条目数（不含目录），作为解压进度的分母。
fn count_extractable_entries(zip: &mut zip::ZipArchive<std::fs::File>, prefix: &str) -> usize {
    let mut count = 0usize;
    for i in 0..zip.len() {
        let Ok(zf) = zip.by_index(i) else {
            continue;
        };
        if zf.is_dir() {
            continue;
        }
        let name = normalize_zip_name(zf.name());
        if !name.starts_with(prefix) || name[prefix.len()..].is_empty() {
            continue;
        }
        count += 1;
    }
    count
}

fn find_fw_app_manifest(
    zip: &mut zip::ZipArchive<std::fs::File>,
) -> Result<(usize, String), String> {
    let mut manifest_idx = None;
    let mut manifest_name = String::new();
    for i in 0..zip.len() {
        let zf = zip
            .by_index(i)
            .map_err(|e| format!("读取压缩包条目失败: {e}"))?;
        if zf.is_dir() {
            continue;
        }
        let name = normalize_zip_name(zf.name());
        if name.ends_with(FW_APP_MANIFEST) {
            if manifest_idx.is_some() {
                return Err("压缩包内存在多个 fw-app.json，拒绝安装".to_string());
            }
            manifest_idx = Some(i);
            manifest_name = name;
        }
    }
    let idx = manifest_idx.ok_or_else(|| "压缩包缺少 fw-app.json".to_string())?;
    Ok((idx, manifest_name))
}

fn read_manifest_at(
    zip: &mut zip::ZipArchive<std::fs::File>,
    manifest_idx: usize,
) -> Result<AppPackageManifest, String> {
    let mut mf = zip
        .by_index(manifest_idx)
        .map_err(|e| format!("读取 fw-app.json 失败: {e}"))?;
    let mut manifest_text = String::new();
    mf.read_to_string(&mut manifest_text)
        .map_err(|e| format!("读取 fw-app.json 失败: {e}"))?;
    serde_json::from_str(&manifest_text).map_err(|e| format!("fw-app.json 解析失败: {e}"))
}

pub(super) fn validate_package_manifest(
    manifest: &AppPackageManifest,
    expected_id: &str,
    expected_version: &str,
) -> Result<(), String> {
    let id = normalize_app_id(&manifest.id, "fw-app.id")?;
    if id != expected_id {
        return Err(format!(
            "fw-app.id 不匹配：expected={}, got={}",
            expected_id, id
        ));
    }
    if manifest.name.trim().is_empty() {
        return Err("fw-app.name 不能为空".to_string());
    }
    let version = normalize_version(&manifest.version, "fw-app.version")?;
    if version != expected_version {
        return Err(format!(
            "fw-app.version 不匹配：expected={}, got={}",
            expected_version, version
        ));
    }
    let exe = safe_relative_path_no_curdir(&manifest.package.windows_executable)?;
    if !exe
        .extension()
        .and_then(|s| s.to_str())
        .map(|ext| ext.eq_ignore_ascii_case("exe"))
        .unwrap_or(false)
    {
        return Err("fw-app.package.windowsExecutable 必须指向 .exe 文件".to_string());
    }
    validate_icon(manifest.package.icon.as_deref(), "fw-app.package.icon")?;
    validate_app_type_consistency(manifest)?;
    validate_commands(&manifest.commands)?;
    Ok(())
}

/// 校验清单类别与 service 段的一致性：service-app 必带段，desktop-app 不得带段。
pub(super) fn validate_app_type_consistency(manifest: &AppPackageManifest) -> Result<(), String> {
    match (manifest.app_type.is_service(), manifest.service.is_some()) {
        (true, false) => Err("fw-app.type 为 service-app 时必须提供 service 段".to_string()),
        (false, true) => Err("fw-app.type 为 desktop-app 时不允许提供 service 段".to_string()),
        _ => Ok(()),
    }
}

fn validate_icon(icon: Option<&str>, field: &str) -> Result<(), String> {
    let Some(icon) = icon.map(str::trim).filter(|icon| !icon.is_empty()) else {
        return Ok(());
    };
    if icon.starts_with("data:image/") && icon.len() > APP_ICON_DATA_URL_MAX_LEN {
        return Err(format!("{field} data URL 过大"));
    }
    if icon.starts_with("data:image/") || is_short_icon_text(icon) {
        return Ok(());
    }
    safe_relative_path_no_curdir(icon).map_err(|e| format!("{field} 不合法: {e}"))?;
    Ok(())
}

fn validate_commands(commands: &[AppPackageCommand]) -> Result<(), String> {
    if commands.len() > 128 {
        return Err("fw-app.commands 数量过多".to_string());
    }
    let mut seen = BTreeMap::<String, ()>::new();
    for command in commands {
        let id = normalize_app_id(&command.id, "fw-app.commands.id")?;
        if seen.insert(id.clone(), ()).is_some() {
            return Err(format!("fw-app.commands.id 重复: {id}"));
        }
        let title = command.title.trim();
        if title.is_empty() || title.len() > 80 {
            return Err(format!("fw-app.commands.title 不合法: {id}"));
        }
        validate_icon(
            command.icon.as_deref(),
            &format!("fw-app.commands.icon[{id}]"),
        )?;
        if let Some(hotkey) = command
            .hotkey
            .as_deref()
            .map(str::trim)
            .filter(|hotkey| !hotkey.is_empty())
        {
            hotkey
                .parse::<Shortcut>()
                .map_err(|e| format!("fw-app.commands.hotkey 不合法: {id}, {e}"))?;
        }
    }
    Ok(())
}

pub(super) fn safe_relative_path_no_curdir(rel: &str) -> Result<PathBuf, String> {
    let p = safe_relative_path(rel)?;
    for c in Path::new(rel).components() {
        if matches!(c, std::path::Component::CurDir) {
            return Err("路径不合法（不允许包含 .）".to_string());
        }
    }
    Ok(p)
}

fn extract_zip_tree(
    zip: &mut zip::ZipArchive<std::fs::File>,
    prefix: &str,
    tmp_dir: &Path,
    observer: &PackageTaskObserver,
    total_entries: usize,
) -> Result<(), String> {
    let mut extracted_bytes = 0usize;
    let mut extracted_files = 0usize;
    for i in 0..zip.len() {
        if observer.canceled() {
            return Err(TASK_CANCELED_MESSAGE.to_string());
        }
        let mut zf = zip
            .by_index(i)
            .map_err(|e| format!("读取压缩包条目失败: {e}"))?;
        let raw_name = normalize_zip_name(zf.name());
        if !raw_name.starts_with(prefix) {
            continue;
        }
        let rel_raw = raw_name[prefix.len()..].to_string();
        if rel_raw.is_empty() {
            continue;
        }

        if zf.is_dir() {
            let rel = safe_relative_path_no_curdir(&rel_raw)?;
            let full = tmp_dir.join(rel);
            std::fs::create_dir_all(&full).map_err(|e| format!("创建目录失败: {e}"))?;
            continue;
        }

        extracted_files += 1;
        if extracted_files > APP_PACKAGE_MAX_FILES {
            return Err("文件数量过多（>4096）".to_string());
        }
        let rel = safe_relative_path_no_curdir(&rel_raw)?;
        let full = tmp_dir.join(rel);
        if let Some(parent) = full.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
        }
        let mut out = std::fs::File::create(&full).map_err(|e| format!("写入文件失败: {e}"))?;
        let copied =
            std::io::copy(&mut zf, &mut out).map_err(|e| format!("解压失败: {e}"))? as usize;
        extracted_bytes = extracted_bytes.saturating_add(copied);
        if extracted_bytes > APP_PACKAGE_MAX_EXTRACT_BYTES {
            return Err("解压后体积过大（>500MB）".to_string());
        }
        observer.progress(extracted_files as u64, Some(total_entries as u64));
    }
    Ok(())
}

pub(super) fn validate_extracted_app(root: &Path, manifest: &AppPackageManifest) -> Result<(), String> {
    if !root.join(FW_APP_MANIFEST).is_file() {
        return Err("解压后的应用缺少 fw-app.json".to_string());
    }
    let exe = safe_relative_path_no_curdir(&manifest.package.windows_executable)?;
    if !root.join(exe).is_file() {
        return Err("应用入口文件不存在（fw-app.package.windowsExecutable）".to_string());
    }
    if let Some(icon) = manifest.package.icon.as_deref().map(str::trim).filter(|icon| {
        !icon.is_empty() && !icon.starts_with("data:image/") && !is_short_icon_text(icon)
    }) {
        let rel = safe_relative_path_no_curdir(icon)?;
        if !root.join(rel).is_file() {
            return Err("应用图标文件不存在（fw-app.package.icon）".to_string());
        }
    }
    for command in &manifest.commands {
        let Some(icon) = command.icon.as_deref().map(str::trim).filter(|icon| {
            !icon.is_empty() && !icon.starts_with("data:image/") && !is_short_icon_text(icon)
        }) else {
            continue;
        };
        let rel = safe_relative_path_no_curdir(icon)?;
        if !root.join(rel).is_file() {
            return Err(format!(
                "宿主快捷命令图标文件不存在（fw-app.commands.icon）: {}",
                command.id
            ));
        }
    }
    Ok(())
}


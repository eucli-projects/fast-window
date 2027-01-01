use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use tauri_plugin_global_shortcut::Shortcut;

use crate::download_transfer::{
    download_verified_temp_file, DownloadTimeouts, DownloadTransferSpec,
};
use crate::{
    ensure_writable_dir, normalize_zip_name, now_ms, parse_sha256_hex_32, rand_u32,
    safe_relative_path,
};

use super::install::is_short_icon_text;
use super::{
    normalize_app_id, normalize_version, AppPackageCommand, AppPackageManifest,
    AppStoreInstallRequest, ExtractedAppPackage, PackageTaskObserver, ReservedNameExemption,
    FW_APP_MANIFEST, TASK_CANCELED_MESSAGE,
};

const APP_PACKAGE_MAX_ZIP_BYTES: u64 = 200 * 1024 * 1024;
const APP_PACKAGE_MAX_EXTRACT_BYTES: usize = 500 * 1024 * 1024;
const APP_PACKAGE_MAX_FILES: usize = 4096;
const EXTRACT_COPY_CHUNK_BYTES: usize = 64 * 1024;
pub(super) const APP_ICON_DATA_URL_MAX_LEN: usize = 700 * 1024;
const RESERVED_EXEMPTION_NAME_MAX_LEN: usize = 64;
const RESERVED_EXEMPTION_REASON_MAX_LEN: usize = 240;
/// 扁平便携包默认受保护的顶层目录名：禁止安装包无豁免写入，防止覆盖用户数据或缓存。
/// 若某个应用自身运行时必须随包携带同名只读资产目录，须在 `fw-app.json` 的
/// `reservedNameExemptions` 中显式声明豁免。
const RESERVED_TOP_LEVEL_PACKAGE_ENTRIES: &[&str] = &["package", "data", "webview2"];

/// 下载应用压缩包到临时文件并完成 sha256 校验；取消或失败时释放句柄并清理临时文件。
pub(crate) async fn download_app_package(
    req: &AppStoreInstallRequest,
    observer: &PackageTaskObserver,
) -> Result<PathBuf, String> {
    download_app_package_with_timeouts(req, observer, DownloadTimeouts::standard()).await
}

pub(super) async fn download_app_package_with_timeouts(
    req: &AppStoreInstallRequest,
    observer: &PackageTaskObserver,
    timeouts: DownloadTimeouts,
) -> Result<PathBuf, String> {
    let apps_dir = PathBuf::from(req.install_dir.trim());
    ensure_writable_dir(&apps_dir)?;
    let expected = parse_sha256_hex_32(&req.expected_sha256)?;
    let stamp = now_ms();
    let rnd = rand_u32(stamp);
    let tmp_zip = apps_dir.join(format!(".tmp-app-download-{stamp}-{rnd:08x}.zip"));

    let spec = DownloadTransferSpec {
        url: &req.url,
        tmp_path: &tmp_zip,
        expected_sha256: &expected,
        max_bytes: APP_PACKAGE_MAX_ZIP_BYTES,
        max_bytes_error: "应用压缩包过大（>200MB）",
        timeouts,
    };
    download_verified_temp_file(&spec, observer.cancel_token(), |done, total| {
        observer.progress(done, total);
    })
    .await
    .map_err(|error| error.into_message(TASK_CANCELED_MESSAGE))?;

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

    if let Err(e) = extract_zip_tree(
        &mut zip,
        &prefix,
        &tmp_dir,
        &manifest.reserved_name_exemptions,
        observer,
        total_entries,
    ) {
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
    validate_reserved_name_exemptions(&manifest.reserved_name_exemptions)?;
    let exe = safe_relative_path_no_curdir(&manifest.package.windows_executable)?;
    assert_not_reserved_package_path(
        &exe,
        "fw-app.package.windowsExecutable",
        &manifest.reserved_name_exemptions,
    )?;
    if !exe
        .extension()
        .and_then(|s| s.to_str())
        .map(|ext| ext.eq_ignore_ascii_case("exe"))
        .unwrap_or(false)
    {
        return Err("fw-app.package.windowsExecutable 必须指向 .exe 文件".to_string());
    }
    validate_icon(
        manifest.package.icon.as_deref(),
        "fw-app.package.icon",
        &manifest.reserved_name_exemptions,
    )?;
    validate_app_type_consistency(manifest)?;
    validate_commands(&manifest.commands, &manifest.reserved_name_exemptions)?;
    Ok(())
}

fn validate_reserved_name_exemptions(exemptions: &[ReservedNameExemption]) -> Result<(), String> {
    let mut seen = BTreeMap::<String, ()>::new();
    for (index, item) in exemptions.iter().enumerate() {
        let name = item.name.trim();
        let reason = item.reason.trim();
        if name.is_empty() || name.len() > RESERVED_EXEMPTION_NAME_MAX_LEN {
            return Err(format!("fw-app.reservedNameExemptions[{index}].name 不合法"));
        }
        if name == "." || name == ".." || name.contains('/') || name.contains('\\') {
            return Err(format!(
                "fw-app.reservedNameExemptions[{index}].name 必须是单个目录名: {name}"
            ));
        }
        if reason.is_empty() || reason.len() > RESERVED_EXEMPTION_REASON_MAX_LEN {
            return Err(format!(
                "fw-app.reservedNameExemptions[{index}].reason 不能为空且不得超过 {RESERVED_EXEMPTION_REASON_MAX_LEN} 字符"
            ));
        }
        let key = name.to_ascii_lowercase();
        if seen.insert(key, ()).is_some() {
            return Err(format!(
                "fw-app.reservedNameExemptions[{index}].name 重复: {name}"
            ));
        }
    }
    Ok(())
}

fn is_reserved_name_exempted(exemptions: &[ReservedNameExemption], name: &str) -> bool {
    exemptions
        .iter()
        .any(|item| item.name.trim().eq_ignore_ascii_case(name))
}

fn assert_not_reserved_package_path(
    rel: &Path,
    field: &str,
    exemptions: &[ReservedNameExemption],
) -> Result<(), String> {
    let Some(std::path::Component::Normal(first)) = rel.components().next() else {
        return Ok(());
    };
    let Some(first_str) = first.to_str() else {
        return Ok(());
    };
    let is_reserved = RESERVED_TOP_LEVEL_PACKAGE_ENTRIES
        .iter()
        .any(|reserved| reserved.eq_ignore_ascii_case(first_str));
    if is_reserved && !is_reserved_name_exempted(exemptions, first_str) {
        return Err(format!(
            "安装包不允许包含保留顶层目录（{first_str}）（位于 {field}）；若该目录确为程序运行资产，请在 fw-app.json 的 reservedNameExemptions 中显式声明豁免"
        ));
    }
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

fn validate_icon(
    icon: Option<&str>,
    field: &str,
    exemptions: &[ReservedNameExemption],
) -> Result<(), String> {
    let Some(icon) = icon.map(str::trim).filter(|icon| !icon.is_empty()) else {
        return Ok(());
    };
    if icon.starts_with("data:image/") && icon.len() > APP_ICON_DATA_URL_MAX_LEN {
        return Err(format!("{field} data URL 过大"));
    }
    if icon.starts_with("data:image/") || is_short_icon_text(icon) {
        return Ok(());
    }
    let rel = safe_relative_path_no_curdir(icon).map_err(|e| format!("{field} 不合法: {e}"))?;
    assert_not_reserved_package_path(&rel, field, exemptions)?;
    Ok(())
}

fn validate_commands(
    commands: &[AppPackageCommand],
    exemptions: &[ReservedNameExemption],
) -> Result<(), String> {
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
            exemptions,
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
    exemptions: &[ReservedNameExemption],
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
            assert_not_reserved_package_path(&rel, &rel_raw, exemptions)?;
            let full = tmp_dir.join(rel);
            std::fs::create_dir_all(&full).map_err(|e| format!("创建目录失败: {e}"))?;
            continue;
        }

        extracted_files += 1;
        if extracted_files > APP_PACKAGE_MAX_FILES {
            return Err("文件数量过多（>4096）".to_string());
        }
        let rel = safe_relative_path_no_curdir(&rel_raw)?;
        assert_not_reserved_package_path(&rel, &rel_raw, exemptions)?;
        let full = tmp_dir.join(rel);
        if let Some(parent) = full.parent() {
            std::fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
        }
        let mut out = std::fs::File::create(&full).map_err(|e| format!("写入文件失败: {e}"))?;
        extracted_bytes =
            copy_entry_cancelable(&mut zf, &mut out, observer, extracted_bytes)?;
        drop(out);
        observer.progress(extracted_files as u64, Some(total_entries as u64));
    }
    Ok(())
}

/// 分块流式解压单文件条目：大文件解压中途也能及时响应取消与体积上限，不阻塞整文件拷贝。
pub(super) fn copy_entry_cancelable(
    src: &mut impl Read,
    dst: &mut impl Write,
    observer: &PackageTaskObserver,
    mut extracted_bytes: usize,
) -> Result<usize, String> {
    let mut buf = [0u8; EXTRACT_COPY_CHUNK_BYTES];
    loop {
        if observer.canceled() {
            return Err(TASK_CANCELED_MESSAGE.to_string());
        }
        let n = src.read(&mut buf).map_err(|e| format!("解压失败: {e}"))?;
        if n == 0 {
            break;
        }
        extracted_bytes = extracted_bytes.saturating_add(n);
        if extracted_bytes > APP_PACKAGE_MAX_EXTRACT_BYTES {
            return Err("解压后体积过大（>500MB）".to_string());
        }
        dst.write_all(&buf[..n])
            .map_err(|e| format!("写入文件失败: {e}"))?;
    }
    Ok(extracted_bytes)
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


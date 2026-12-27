use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::{engine::general_purpose, Engine as _};
use serde::Deserialize;

use crate::browser_commands::open_browser_window_impl;
use crate::config_store::{
    plugin_default_ref_images_dir, write_plugin_library_dir_to_config,
    write_plugin_output_dir_to_config,
};
use crate::host_dialog;
use crate::plugins::{is_safe_id, safe_relative_path};
use crate::workspace::{
    ensure_writable_dir, resolve_plugin_library_dir, resolve_plugin_output_dir,
};
pub(crate) fn decode_base64_image_payload(raw: &str) -> Result<(Vec<u8>, String), String> {
    let s = raw.trim();
    if s.is_empty() {
        return Err("图片数据为空".to_string());
    }

    // data URL: data:image/png;base64,....
    if s.starts_with("data:") {
        let base64_pos = s
            .find("base64,")
            .ok_or_else(|| "data URL 缺少 base64,".to_string())?;
        let meta = &s["data:".len()..base64_pos];
        let b64 = &s[(base64_pos + "base64,".len())..];

        let ext = if meta.contains("image/png") {
            "png"
        } else if meta.contains("image/gif") {
            "gif"
        } else if meta.contains("image/jpeg") {
            "jpg"
        } else if meta.contains("image/webp") {
            "webp"
        } else {
            "png"
        };

        if b64.len() > 40 * 1024 * 1024 {
            return Err("图片数据过大".to_string());
        }
        let bytes = general_purpose::STANDARD
            .decode(b64.trim())
            .map_err(|e| format!("base64 解码失败: {e}"))?;
        if bytes.len() > 25 * 1024 * 1024 {
            return Err("图片过大".to_string());
        }
        return Ok((bytes, ext.to_string()));
    }

    if s.len() > 40 * 1024 * 1024 {
        return Err("图片数据过大".to_string());
    }
    let bytes = general_purpose::STANDARD
        .decode(s)
        .map_err(|e| format!("base64 解码失败: {e}"))?;
    if bytes.len() > 25 * 1024 * 1024 {
        return Err("图片过大".to_string());
    }
    Ok((bytes, "png".to_string()))
}

#[tauri::command]
pub(crate) fn plugin_get_output_dir(app: tauri::AppHandle, plugin_id: String) -> Result<String, String> {
    if !is_safe_id(&plugin_id) {
        return Err("pluginId 不合法".to_string());
    }
    let dir = resolve_plugin_output_dir(&app, &plugin_id);
    let _ = std::fs::create_dir_all(&dir);
    Ok(dir.to_string_lossy().to_string())
}

#[tauri::command]
pub(crate) fn plugin_get_library_dir(app: tauri::AppHandle, plugin_id: String) -> Result<String, String> {
    if !is_safe_id(&plugin_id) {
        return Err("pluginId 不合法".to_string());
    }
    let dir = resolve_plugin_library_dir(&app, &plugin_id);
    let _ = std::fs::create_dir_all(&dir);
    Ok(dir.to_string_lossy().to_string())
}

#[tauri::command]
pub(crate) fn plugin_pick_output_dir(
    app: tauri::AppHandle,
    plugin_id: String,
) -> Result<Option<String>, String> {
    if !is_safe_id(&plugin_id) {
        return Err("pluginId 不合法".to_string());
    }

    let picked = host_dialog::pick_folder(&app, "选择输出目录");

    let Some(dir) = picked else {
        return Ok(None);
    };

    ensure_writable_dir(&dir)?;
    write_plugin_output_dir_to_config(&app, &plugin_id, &dir)?;
    Ok(Some(dir.to_string_lossy().to_string()))
}

#[tauri::command]
pub(crate) fn plugin_pick_library_dir(
    app: tauri::AppHandle,
    plugin_id: String,
) -> Result<Option<String>, String> {
    if !is_safe_id(&plugin_id) {
        return Err("pluginId 不合法".to_string());
    }

    let picked = host_dialog::pick_folder(&app, "选择库目录");

    let Some(dir) = picked else {
        return Ok(None);
    };

    ensure_writable_dir(&dir)?;
    write_plugin_library_dir_to_config(&app, &plugin_id, &dir)?;
    Ok(Some(dir.to_string_lossy().to_string()))
}

#[tauri::command]
pub(crate) fn plugin_pick_dir(app: tauri::AppHandle, plugin_id: String) -> Result<Option<String>, String> {
    if !is_safe_id(&plugin_id) {
        return Err("pluginId 不合法".to_string());
    }

    let picked = host_dialog::pick_folder(&app, "选择文件夹");
    let Some(dir) = picked else {
        return Ok(None);
    };
    Ok(Some(dir.to_string_lossy().to_string()))
}

#[tauri::command]
pub(crate) async fn open_browser_window(
    app: tauri::AppHandle,
    url: String,
    plugin_id: String,
) -> Result<(), String> {
    open_browser_window_impl(app, url, plugin_id).await
}

#[tauri::command]
pub(crate) fn host_dialog_pick_output_dir(
    app: tauri::AppHandle,
    plugin_id: String,
) -> Result<Option<String>, String> {
    // v3 稳定宿主原语：不再依赖 plugin_pick_* 的 command 名
    plugin_pick_output_dir(app, plugin_id)
}

#[tauri::command]
pub(crate) fn host_dialog_pick_library_dir(
    app: tauri::AppHandle,
    plugin_id: String,
) -> Result<Option<String>, String> {
    plugin_pick_library_dir(app, plugin_id)
}

#[tauri::command]
pub(crate) fn host_dialog_pick_dir(
    app: tauri::AppHandle,
    plugin_id: String,
) -> Result<Option<String>, String> {
    plugin_pick_dir(app, plugin_id)
}

#[tauri::command]
pub(crate) fn host_dialog_pick_app_executable(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let picked = host_dialog::pick_executable_file(&app, "选择应用可执行文件");
    Ok(picked.map(|path| path.to_string_lossy().to_string()))
}

#[tauri::command]
pub(crate) fn plugin_open_output_dir(app: tauri::AppHandle, plugin_id: String) -> Result<(), String> {
    if !is_safe_id(&plugin_id) {
        return Err("pluginId 不合法".to_string());
    }
    crate::workspace::open_plugin_output_dir(&app, &plugin_id)
}

#[tauri::command]
pub(crate) fn plugin_open_dir(_app: tauri::AppHandle, plugin_id: String, dir: String) -> Result<(), String> {
    if !is_safe_id(&plugin_id) {
        return Err("pluginId 不合法".to_string());
    }

    let s = dir.trim();
    if s.is_empty() {
        return Err("dir 不能为空".to_string());
    }

    let p = PathBuf::from(s);
    crate::workspace::open_absolute_existing_dir(&p)
}

#[tauri::command]
pub(crate) fn path_has_image_ext(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "webp" | "gif")
}

pub(crate) fn normalize_image_ext(ext: &str) -> String {
    let e = ext.trim().to_ascii_lowercase();
    if e == "jpeg" {
        "jpg".to_string()
    } else {
        e
    }
}

pub(crate) fn image_ext_from_path(path: &Path) -> Option<String> {
    let ext = path.extension().and_then(|s| s.to_str())?;
    Some(normalize_image_ext(ext))
}

pub(crate) fn resolve_plugin_images_root(
    app: &tauri::AppHandle,
    plugin_id: &str,
    scope: &str,
) -> Result<PathBuf, String> {
    match scope {
        // 插件私有数据：固定在 data/<pluginId>/ref-images（历史目录，保留以避免破坏旧数据）
        "data" => Ok(plugin_default_ref_images_dir(app, plugin_id)),
        // 用户输出目录：可配置（新默认 data/<pluginId>/output；兼容旧目录 output-images）
        "output" => Ok(resolve_plugin_output_dir(app, plugin_id)),
        // 用户库目录：可配置（默认 data/<pluginId>/library）
        "library" => Ok(resolve_plugin_library_dir(app, plugin_id)),
        _ => Err("scope 不支持（仅支持 data/output/library）".to_string()),
    }
}

pub(crate) fn resolve_image_path_in_scope(
    app: &tauri::AppHandle,
    plugin_id: &str,
    scope: &str,
    path: &str,
    must_exist: bool,
) -> Result<(PathBuf, PathBuf), String> {
    let root = resolve_plugin_images_root(app, plugin_id, scope)?;
    ensure_writable_dir(&root)?;
    let root_c = std::fs::canonicalize(&root).map_err(|e| format!("图片目录不可用: {e}"))?;

    let raw = path.trim();
    if raw.is_empty() {
        return Err("图片路径不能为空".to_string());
    }

    let input = PathBuf::from(raw);
    let full = if input.is_absolute() {
        input
    } else {
        let rel = safe_relative_path(raw)?;
        root.join(rel)
    };

    if must_exist {
        if !full.exists() {
            return Err("图片不存在".to_string());
        }
        let full_c = std::fs::canonicalize(&full).map_err(|e| format!("图片路径无效: {e}"))?;
        if !full_c.starts_with(&root_c) {
            return Err("图片路径越界".to_string());
        }
        return Ok((root_c, full_c));
    }

    // must_exist=false：用于写入，full 可能尚不存在；改为校验 parent 目录是否仍在 root 内。
    let parent = full
        .parent()
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| root.clone());
    std::fs::create_dir_all(&parent).map_err(|e| format!("创建目录失败: {e}"))?;
    let parent_c = std::fs::canonicalize(&parent).map_err(|e| format!("目录路径无效: {e}"))?;
    if !parent_c.starts_with(&root_c) {
        return Err("图片路径越界".to_string());
    }
    Ok((root_c, full))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PluginImagesWriteBase64Req {
    scope: String,
    data_url_or_base64: String,
    rel_path: Option<String>,
    overwrite: Option<bool>,
}

#[tauri::command]
pub(crate) fn plugin_images_write_base64(
    app: tauri::AppHandle,
    plugin_id: String,
    req: PluginImagesWriteBase64Req,
) -> Result<String, String> {
    if !is_safe_id(&plugin_id) {
        return Err("pluginId 不合法".to_string());
    }

    let scope = req.scope.trim().to_string();
    let data = req.data_url_or_base64;
    let rel_path = req
        .rel_path
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let overwrite = req.overwrite.unwrap_or(false);

    let (bytes, payload_ext) = decode_base64_image_payload(&data)?;
    let payload_ext = normalize_image_ext(&payload_ext);

    if let Some(rp) = rel_path {
        let rel = safe_relative_path(&rp)?;
        if !path_has_image_ext(&rel) {
            return Err("不支持的图片类型（仅支持 png/jpg/jpeg/webp/gif）".to_string());
        }
        let Some(rel_ext) = image_ext_from_path(&rel) else {
            return Err("图片路径缺少后缀".to_string());
        };
        if rel_ext != payload_ext {
            return Err("图片类型与目标后缀不一致".to_string());
        }

        let (_root_c, full) = resolve_image_path_in_scope(&app, &plugin_id, &scope, &rp, false)?;
        if full.exists() && !overwrite {
            return Err("图片已存在（overwrite=false）".to_string());
        }
        std::fs::write(&full, bytes).map_err(|e| format!("写入图片失败: {e}"))?;
        return Ok(full.to_string_lossy().to_string());
    }

    let root = resolve_plugin_images_root(&app, &plugin_id, &scope)?;
    ensure_writable_dir(&root)?;

    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_else(|_| Duration::from_millis(0))
        .as_millis();
    let filename = format!("image-{stamp}.{payload_ext}");
    let full = root.join(filename);

    std::fs::write(&full, bytes).map_err(|e| format!("写入图片失败: {e}"))?;
    Ok(full.to_string_lossy().to_string())
}

pub(crate) fn image_mime_by_ext(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        _ => "image/png",
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PluginImagesListReq {
    scope: String,
    dir: Option<String>,
}

#[tauri::command]
pub(crate) fn plugin_images_list(
    app: tauri::AppHandle,
    plugin_id: String,
    req: PluginImagesListReq,
) -> Result<Vec<String>, String> {
    if !is_safe_id(&plugin_id) {
        return Err("pluginId 不合法".to_string());
    }

    let scope = req.scope.trim().to_string();
    let root = resolve_plugin_images_root(&app, &plugin_id, &scope)?;
    ensure_writable_dir(&root)?;
    let root_c = std::fs::canonicalize(&root).map_err(|e| format!("图片目录不可用: {e}"))?;

    let dir_rel = req
        .dir
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let dir = if let Some(dr) = dir_rel {
        let rel = safe_relative_path(&dr)?;
        let full = root.join(rel);
        std::fs::create_dir_all(&full).map_err(|e| format!("创建目录失败: {e}"))?;
        let full_c = std::fs::canonicalize(&full).map_err(|e| format!("目录路径无效: {e}"))?;
        if !full_c.starts_with(&root_c) {
            return Err("目录路径越界".to_string());
        }
        full_c
    } else {
        root_c.clone()
    };

    let mut items: Vec<(SystemTime, PathBuf)> = Vec::new();
    let rd = std::fs::read_dir(&dir).map_err(|e| format!("读取目录失败: {e}"))?;
    for entry in rd {
        let entry = entry.map_err(|e| format!("读取目录项失败: {e}"))?;
        let path = entry.path();
        if !path.is_file() || !path_has_image_ext(&path) {
            continue;
        }
        let modified = entry
            .metadata()
            .and_then(|m| m.modified())
            .unwrap_or(UNIX_EPOCH);
        items.push((modified, path));
    }

    items.sort_by_key(|entry| std::cmp::Reverse(entry.0));
    Ok(items
        .into_iter()
        .map(|(_, p)| p.to_string_lossy().to_string())
        .collect())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PluginImagesReadReq {
    scope: String,
    path: String,
}

#[tauri::command]
pub(crate) fn plugin_images_read(
    app: tauri::AppHandle,
    plugin_id: String,
    req: PluginImagesReadReq,
) -> Result<String, String> {
    if !is_safe_id(&plugin_id) {
        return Err("pluginId 不合法".to_string());
    }

    let scope = req.scope.trim().to_string();
    let (_root_c, full_c) = resolve_image_path_in_scope(&app, &plugin_id, &scope, &req.path, true)?;

    if !full_c.is_file() {
        return Err("图片不存在".to_string());
    }
    if !path_has_image_ext(&full_c) {
        return Err("不支持的图片类型".to_string());
    }

    let bytes = std::fs::read(&full_c).map_err(|e| format!("读取图片失败: {e}"))?;
    if bytes.len() > 25 * 1024 * 1024 {
        return Err("图片过大".to_string());
    }
    let mime = image_mime_by_ext(&full_c);
    let b64 = general_purpose::STANDARD.encode(bytes);
    Ok(format!("data:{mime};base64,{b64}"))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PluginImagesDeleteReq {
    scope: String,
    path: String,
}

#[tauri::command]
pub(crate) fn plugin_images_delete(
    app: tauri::AppHandle,
    plugin_id: String,
    req: PluginImagesDeleteReq,
) -> Result<(), String> {
    if !is_safe_id(&plugin_id) {
        return Err("pluginId 不合法".to_string());
    }

    let scope = req.scope.trim().to_string();
    let (root_c, full_c) = resolve_image_path_in_scope(&app, &plugin_id, &scope, &req.path, true)?;

    if !full_c.is_file() {
        return Err("图片不存在".to_string());
    }
    if !path_has_image_ext(&full_c) {
        return Err("不支持的图片类型".to_string());
    }

    std::fs::remove_file(&full_c).map_err(|e| format!("删除图片失败: {e}"))?;

    // 仅清理 plugin 私有 data scope 产生的空目录；output scope 不做清理（避免误删用户目录结构）。
    if scope == "data" {
        let mut cur = full_c.parent().map(|p| p.to_path_buf());
        while let Some(dir) = cur {
            if dir == root_c {
                break;
            }
            let Ok(mut rd) = std::fs::read_dir(&dir) else {
                break;
            };
            if rd.next().is_some() {
                break;
            }
            let _ = std::fs::remove_dir(&dir);
            cur = dir.parent().map(|p| p.to_path_buf());
        }
    }

    Ok(())
}

#[tauri::command]
pub(crate) fn plugin_pick_images(
    app: tauri::AppHandle,
    plugin_id: String,
    max_count: Option<usize>,
) -> Result<Vec<host_dialog::PickedImage>, String> {
    if !is_safe_id(&plugin_id) {
        return Err("pluginId 不合法".to_string());
    }

    let max = max_count.unwrap_or(8);
    let picked = host_dialog::pick_image_files(&app, "选择图片");
    let Some(files) = picked else {
        return Ok(vec![]);
    };

    host_dialog::images_to_data_urls(
        files,
        max,
        |p| path_has_image_ext(p),
        |p| image_mime_by_ext(p),
    )
}

#[tauri::command]
pub(crate) fn host_dialog_pick_images(
    app: tauri::AppHandle,
    plugin_id: String,
    max_count: Option<usize>,
) -> Result<Vec<host_dialog::PickedImage>, String> {
    plugin_pick_images(app, plugin_id, max_count)
}

#[tauri::command]
pub(crate) fn host_dialog_confirm(
    app: tauri::AppHandle,
    plugin_id: String,
    message: String,
) -> Result<bool, String> {
    if !is_safe_id(&plugin_id) {
        return Err("pluginId 不合法".to_string());
    }
    let msg = message.trim();
    if msg.is_empty() {
        return Err("message 不能为空".to_string());
    }
    Ok(host_dialog::confirm(&app, "确认", msg))
}

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use serde_json::{Map, Value};

use crate::json_file;
use crate::migrations;
use crate::plugins::{is_safe_id, safe_relative_path};
use crate::workspace::app_data_dir;
pub(crate) fn migrate_legacy_plugin_store_files(app: &tauri::AppHandle) -> Result<(), String> {
    let data_root = app_data_dir(app);
    let legacy_dir = data_root.join("plugins");
    if !legacy_dir.is_dir() {
        return Ok(());
    }

    let entries =
        std::fs::read_dir(&legacy_dir).map_err(|e| format!("读取 legacy plugins 目录失败: {e}"))?;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();

    for ent in entries.flatten() {
        let Ok(ty) = ent.file_type() else { continue };
        if !ty.is_file() {
            continue;
        }

        let path = ent.path();
        let Some(name_os) = path.file_name() else {
            continue;
        };
        let name = name_os.to_string_lossy().to_string();
        if !name.to_ascii_lowercase().ends_with(".json") {
            continue;
        }

        // 约定：store 文件名为 `<pluginId>.json` 或 `<pluginId>.<suffix>.json`（pluginId 不含 '.'）
        let plugin_id = name.split('.').next().unwrap_or("").trim().to_string();
        if !is_safe_id(&plugin_id) {
            continue;
        }

        let target_dir = data_root.join(&plugin_id);
        let target = target_dir.join(&name);
        if let Some(parent) = target.parent() {
            let _ = std::fs::create_dir_all(parent);
        }

        let legacy_size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        let target_size = std::fs::metadata(&target).map(|m| m.len()).unwrap_or(0);

        if !target.is_file() {
            let _ = std::fs::copy(&path, &target);
            continue;
        }

        // 若新路径明显是“新生成的空白/默认数据”，而 legacy 有更大体量的数据，则备份后还原。
        // 备份不破坏用户空间：保留新文件到 `.bak-*`，并且不删除 legacy 文件。
        let mut target_looks_blank = target_size > 0 && target_size < 32 * 1024;
        if target_looks_blank {
            // 进一步用 key 数量判断（小文件解析成本低）：少量 key 通常意味着“新初始化默认数据”。
            if let Ok(bytes) = std::fs::read(&target) {
                if let Ok(map) =
                    serde_json::from_slice::<std::collections::HashMap<String, Value>>(&bytes)
                {
                    // 经验阈值：<= 10 个 key 基本就是空白/默认（例如仅 meta/index + 1 个 chat）。
                    if map.len() > 10 {
                        target_looks_blank = false;
                    }
                }
            }
        }

        let legacy_has_more = legacy_size > target_size;
        if target_looks_blank && legacy_has_more && legacy_size > 0 {
            let bak = target_dir.join(format!(".bak-{stamp}-{name}"));
            let _ = std::fs::rename(&target, &bak);
            let _ = std::fs::copy(&path, &target);
        }
    }

    Ok(())
}

pub(crate) fn read_json_value(path: &Path) -> Result<Value, String> {
    json_file::read_value(path)
}

pub(crate) fn write_json_value(path: &Path, value: &Value) -> Result<(), String> {
    json_file::write_pretty(path, value)
}

static STORAGE_LOCKS: OnceLock<Mutex<HashMap<String, Arc<Mutex<()>>>>> = OnceLock::new();

pub(crate) fn storage_lock_for(plugin_id: &str) -> Arc<Mutex<()>> {
    let locks = STORAGE_LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut guard = locks.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(v) = guard.get(plugin_id) {
        return v.clone();
    }
    let v = Arc::new(Mutex::new(()));
    guard.insert(plugin_id.to_string(), v.clone());
    v
}

pub(crate) fn storage_file_path(app: &tauri::AppHandle, plugin_id: &str) -> Result<PathBuf, String> {
    if !is_safe_id(plugin_id) {
        return Err("pluginId 不合法".to_string());
    }

    // 统一：每个插件的数据都放在 data/<pluginId>/ 目录内，避免 data 根目录杂乱。
    // legacy：历史遗留存储文件（对象 map）。新版存储使用 storage/<key>.json。
    Ok(app_data_dir(app).join(plugin_id).join("storage.json"))
}

pub(crate) fn storage_flat_legacy_file_path(
    app: &tauri::AppHandle,
    plugin_id: &str,
) -> Result<PathBuf, String> {
    if !is_safe_id(plugin_id) {
        return Err("pluginId 不合法".to_string());
    }
    Ok(app_data_dir(app).join(format!("{plugin_id}.json")))
}

pub(crate) fn storage_kv_dir_path(app: &tauri::AppHandle, plugin_id: &str) -> Result<PathBuf, String> {
    if !is_safe_id(plugin_id) {
        return Err("pluginId 不合法".to_string());
    }
    Ok(app_data_dir(app).join(plugin_id).join("storage"))
}

pub(crate) fn storage_value_path(
    app: &tauri::AppHandle,
    plugin_id: &str,
    key: &str,
) -> Result<PathBuf, String> {
    if !is_safe_id(plugin_id) {
        return Err("pluginId 不合法".to_string());
    }
    let k = key.replace('\\', "/");
    if k.trim().is_empty() {
        return Err("key 不能为空".to_string());
    }
    if k.ends_with('/') {
        return Err("key 不允许以 / 结尾".to_string());
    }
    let rel = safe_relative_path(&k)?;
    let dir = storage_kv_dir_path(app, plugin_id)?;
    let mut full = dir.join(rel);

    let name = full
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "value".to_string());
    full.set_file_name(format!("{name}.json"));
    Ok(full)
}

pub(crate) fn read_json_object_map(path: &Path) -> Option<Map<String, Value>> {
    let v = read_json_value(path).ok()?;
    match v {
        Value::Object(map) => Some(map),
        _ => None,
    }
}

pub(crate) fn read_legacy_storage_value(app: &tauri::AppHandle, plugin_id: &str, key: &str) -> Option<Value> {
    let legacy_storage_json = storage_file_path(app, plugin_id).ok();
    if let Some(p) = legacy_storage_json.as_ref().filter(|p| p.is_file()) {
        if let Some(map) = read_json_object_map(p) {
            if let Some(v) = map.get(key) {
                return Some(v.clone());
            }
        }
    }

    let legacy_flat = storage_flat_legacy_file_path(app, plugin_id).ok();
    if let Some(p) = legacy_flat.as_ref().filter(|p| p.is_file()) {
        if let Some(map) = read_json_object_map(p) {
            if let Some(v) = map.get(key) {
                return Some(v.clone());
            }
        }
    }

    None
}

pub(crate) fn read_legacy_storage_all(app: &tauri::AppHandle, plugin_id: &str) -> Vec<Map<String, Value>> {
    let mut out: Vec<Map<String, Value>> = Vec::new();

    if let Ok(p) = storage_file_path(app, plugin_id) {
        if p.is_file() {
            if let Some(map) = read_json_object_map(&p) {
                out.push(map);
            }
        }
    }

    if let Ok(p) = storage_flat_legacy_file_path(app, plugin_id) {
        if p.is_file() {
            if let Some(map) = read_json_object_map(&p) {
                out.push(map);
            }
        }
    }

    out
}

pub(crate) fn remove_key_from_legacy_storage(app: &tauri::AppHandle, plugin_id: &str, key: &str) {
    let paths = [
        storage_file_path(app, plugin_id).ok(),
        storage_flat_legacy_file_path(app, plugin_id).ok(),
    ];

    for p in paths.into_iter().flatten() {
        if !p.is_file() {
            continue;
        }
        let Some(mut map) = read_json_object_map(&p) else {
            continue;
        };
        if map.remove(key).is_none() {
            continue;
        }
        if map.is_empty() {
            let _ = std::fs::remove_file(&p);
            continue;
        }
        let _ = write_json_value(&p, &Value::Object(map));
    }
}

pub(crate) fn storage_walk_json_files(root: &Path) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = Vec::new();
    if !root.is_dir() {
        return out;
    }
    let mut stack: Vec<PathBuf> = vec![root.to_path_buf()];
    while let Some(cur) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&cur) else {
            continue;
        };
        for ent in entries.flatten() {
            let p = ent.path();
            if p.is_dir() {
                stack.push(p);
                continue;
            }
            if !p.is_file() {
                continue;
            }
            if p.extension().and_then(|s| s.to_str()) != Some("json") {
                continue;
            }
            out.push(p);
        }
    }
    out
}

pub(crate) fn storage_file_key_from_value_path(root: &Path, path: &Path) -> Option<String> {
    let rel = path.strip_prefix(root).ok()?;
    let mut s = rel.to_string_lossy().replace('\\', "/");
    if !s.ends_with(".json") {
        return None;
    }
    s.truncate(s.len().saturating_sub(5));
    Some(s)
}

pub(crate) fn storage_cleanup_empty_dirs(storage_root: &Path, from_file: &Path) {
    let mut cur = from_file.parent().map(|p| p.to_path_buf());
    while let Some(dir) = cur {
        if dir == storage_root {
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

#[tauri::command]
pub(crate) fn storage_get(
    app: tauri::AppHandle,
    plugin_id: String,
    key: String,
) -> Result<Option<Value>, String> {
    if !is_safe_id(&plugin_id) {
        return Err("pluginId 不合法".to_string());
    }
    let lock = storage_lock_for(&plugin_id);
    let _g = lock.lock().unwrap_or_else(|e| e.into_inner());

    let vp = storage_value_path(&app, &plugin_id, &key)?;
    if !vp.is_file() {
        return Ok(read_legacy_storage_value(&app, &plugin_id, &key));
    }
    read_json_value(&vp).map(Some)
}

#[tauri::command]
pub(crate) fn storage_set(
    app: tauri::AppHandle,
    plugin_id: String,
    key: String,
    value: Value,
) -> Result<(), String> {
    if !is_safe_id(&plugin_id) {
        return Err("pluginId 不合法".to_string());
    }
    let lock = storage_lock_for(&plugin_id);
    let _g = lock.lock().unwrap_or_else(|e| e.into_inner());

    let vp = storage_value_path(&app, &plugin_id, &key)?;
    write_json_value(&vp, &value)
}

#[tauri::command]
pub(crate) fn storage_remove(app: tauri::AppHandle, plugin_id: String, key: String) -> Result<(), String> {
    if !is_safe_id(&plugin_id) {
        return Err("pluginId 不合法".to_string());
    }
    let lock = storage_lock_for(&plugin_id);
    let _g = lock.lock().unwrap_or_else(|e| e.into_inner());

    let storage_root = storage_kv_dir_path(&app, &plugin_id)?;
    let vp = storage_value_path(&app, &plugin_id, &key)?;
    if vp.exists() {
        let _ = std::fs::remove_file(&vp);
        storage_cleanup_empty_dirs(&storage_root, &vp);
    }

    // 兼容 legacy：允许移除旧 map 中的 key，避免“删不掉”。
    remove_key_from_legacy_storage(&app, &plugin_id, &key);
    Ok(())
}

#[tauri::command]
pub(crate) fn storage_get_all(app: tauri::AppHandle, plugin_id: String) -> Result<Map<String, Value>, String> {
    if !is_safe_id(&plugin_id) {
        return Err("pluginId 不合法".to_string());
    }
    let lock = storage_lock_for(&plugin_id);
    let _g = lock.lock().unwrap_or_else(|e| e.into_inner());

    let mut out: Map<String, Value> = Map::new();
    let storage_root = storage_kv_dir_path(&app, &plugin_id)?;
    for p in storage_walk_json_files(&storage_root) {
        let Some(key) = storage_file_key_from_value_path(&storage_root, &p) else {
            continue;
        };
        let v = read_json_value(&p)?;
        out.insert(key, v);
    }

    // 兼容 legacy：只补齐“新存储中不存在的 key”。
    for legacy in read_legacy_storage_all(&app, &plugin_id) {
        for (k, v) in legacy {
            if out.contains_key(&k) {
                continue;
            }
            out.insert(k, v);
        }
    }

    Ok(out)
}

#[tauri::command]
pub(crate) fn storage_set_all(
    app: tauri::AppHandle,
    plugin_id: String,
    data: Map<String, Value>,
) -> Result<(), String> {
    if !is_safe_id(&plugin_id) {
        return Err("pluginId 不合法".to_string());
    }
    let lock = storage_lock_for(&plugin_id);
    let _g = lock.lock().unwrap_or_else(|e| e.into_inner());
    let storage_root = storage_kv_dir_path(&app, &plugin_id)?;
    if storage_root.exists() {
        std::fs::remove_dir_all(&storage_root).map_err(|e| format!("清空插件存储失败: {e}"))?;
    }
    std::fs::create_dir_all(&storage_root).map_err(|e| format!("创建插件存储目录失败: {e}"))?;

    // 新逻辑：全部按 key->文件存储
    for (k, v) in data {
        let vp = storage_value_path(&app, &plugin_id, &k)?;
        write_json_value(&vp, &v)?;
    }

    // setAll 是“权威覆盖”：写入成功后清理 legacy 文件，避免后续 getAll 混入旧数据。
    if let Ok(p) = storage_file_path(&app, &plugin_id) {
        let _ = std::fs::remove_file(&p);
    }
    if let Ok(p) = storage_flat_legacy_file_path(&app, &plugin_id) {
        let _ = std::fs::remove_file(&p);
    }

    Ok(())
}

#[tauri::command]
pub(crate) fn storage_migrate(app: tauri::AppHandle, plugin_id: String) -> Result<bool, String> {
    migrations::migrate_plugin_storage(&app, &plugin_id)
}


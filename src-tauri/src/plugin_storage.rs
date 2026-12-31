use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use serde_json::{Map, Value};

use crate::core::{is_safe_id, safe_relative_path};
use crate::json_file;
use crate::workspace::app_data_dir;

pub(crate) fn read_json_value(path: &Path) -> Result<Value, String> {
    json_file::read_value(path)
}

pub(crate) fn write_json_value(path: &Path, value: &Value) -> Result<(), String> {
    json_file::write_pretty(path, value)
}

static STORAGE_LOCKS: OnceLock<Mutex<HashMap<String, Arc<Mutex<()>>>>> = OnceLock::new();

pub(crate) fn storage_lock_for(namespace: &str) -> Arc<Mutex<()>> {
    let locks = STORAGE_LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut guard = locks.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(v) = guard.get(namespace) {
        return v.clone();
    }
    let v = Arc::new(Mutex::new(()));
    guard.insert(namespace.to_string(), v.clone());
    v
}

pub(crate) fn storage_file_path(app: &tauri::AppHandle, namespace: &str) -> Result<PathBuf, String> {
    if !is_safe_id(namespace) {
        return Err("pluginId 不合法".to_string());
    }
    Ok(app_data_dir(app).join(namespace).join("storage.json"))
}

pub(crate) fn storage_flat_legacy_file_path(
    app: &tauri::AppHandle,
    namespace: &str,
) -> Result<PathBuf, String> {
    if !is_safe_id(namespace) {
        return Err("pluginId 不合法".to_string());
    }
    Ok(app_data_dir(app).join(format!("{namespace}.json")))
}

pub(crate) fn storage_kv_dir_path(app: &tauri::AppHandle, namespace: &str) -> Result<PathBuf, String> {
    if !is_safe_id(namespace) {
        return Err("pluginId 不合法".to_string());
    }
    Ok(app_data_dir(app).join(namespace).join("storage"))
}

pub(crate) fn storage_value_path(
    app: &tauri::AppHandle,
    namespace: &str,
    key: &str,
) -> Result<PathBuf, String> {
    if !is_safe_id(namespace) {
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
    let dir = storage_kv_dir_path(app, namespace)?;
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

pub(crate) fn read_legacy_storage_value(
    app: &tauri::AppHandle,
    namespace: &str,
    key: &str,
) -> Option<Value> {
    let legacy_storage_json = storage_file_path(app, namespace).ok();
    if let Some(p) = legacy_storage_json.as_ref().filter(|p| p.is_file()) {
        if let Some(map) = read_json_object_map(p) {
            if let Some(v) = map.get(key) {
                return Some(v.clone());
            }
        }
    }

    let legacy_flat = storage_flat_legacy_file_path(app, namespace).ok();
    if let Some(p) = legacy_flat.as_ref().filter(|p| p.is_file()) {
        if let Some(map) = read_json_object_map(p) {
            if let Some(v) = map.get(key) {
                return Some(v.clone());
            }
        }
    }

    None
}

fn remove_key_from_legacy_storage(app: &tauri::AppHandle, namespace: &str, key: &str) {
    let paths = [
        storage_file_path(app, namespace).ok(),
        storage_flat_legacy_file_path(app, namespace).ok(),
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

fn storage_cleanup_empty_dirs(storage_root: &Path, from_file: &Path) {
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
pub(crate) fn storage_remove(
    app: tauri::AppHandle,
    plugin_id: String,
    key: String,
) -> Result<(), String> {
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

    remove_key_from_legacy_storage(&app, &plugin_id, &key);
    Ok(())
}

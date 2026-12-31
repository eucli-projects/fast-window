use std::path::{Path, PathBuf};

use serde_json::{Map, Value};

pub(crate) fn app_config_path(app: &tauri::AppHandle) -> PathBuf {
    crate::app_data_dir(app)
        .join(crate::APP_STORAGE_ID)
        .join(crate::APP_CONFIG_FILE)
}

pub(crate) fn app_config_legacy_path(app: &tauri::AppHandle) -> PathBuf {
    crate::app_data_dir(app).join(crate::APP_CONFIG_FILE)
}

fn read_json_map_opt(path: &Path) -> Option<Map<String, Value>> {
    if !path.is_file() {
        return None;
    }
    let content = std::fs::read_to_string(path).ok()?;
    let v = serde_json::from_str::<Value>(&content).ok()?;
    match v {
        Value::Object(map) => Some(map),
        _ => None,
    }
}

fn read_app_config_map_at_unlocked(primary: &Path, legacy: &Path) -> Map<String, Value> {
    if let Some(map) = read_json_map_opt(primary) {
        return map;
    }
    read_json_map_opt(legacy).unwrap_or_default()
}

pub(crate) fn read_app_config_map(app: &tauri::AppHandle) -> Map<String, Value> {
    let lock = crate::storage_lock_for(crate::APP_STORAGE_ID);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let primary = app_config_path(app);
    let legacy = app_config_legacy_path(app);
    crate::json_file::with_exclusive_path(&primary, || {
        Ok(read_app_config_map_at_unlocked(&primary, &legacy))
    })
    .unwrap_or_else(|e| panic!("锁定宿主配置失败: {e}"))
}

pub(crate) fn update_app_config_map<T>(
    app: &tauri::AppHandle,
    update: impl FnOnce(&mut Map<String, Value>) -> Result<T, String>,
) -> Result<T, String> {
    let lock = crate::storage_lock_for(crate::APP_STORAGE_ID);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let primary = app_config_path(app);
    let legacy = app_config_legacy_path(app);

    crate::json_file::with_exclusive_path(&primary, || {
        let mut map = read_app_config_map_at_unlocked(&primary, &legacy);
        let result = update(&mut map)?;
        crate::json_file::write_pretty_unlocked(&primary, &Value::Object(map))?;
        Ok(result)
    })
}

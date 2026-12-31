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

fn update_app_config_map_at_unlocked<T>(
    primary: &Path,
    legacy: &Path,
    update: impl FnOnce(&mut Map<String, Value>) -> Result<T, String>,
) -> Result<T, String> {
    let mut map = read_app_config_map_at_unlocked(primary, legacy);
    let result = update(&mut map)?;
    crate::json_file::write_pretty_unlocked(primary, &Value::Object(map))?;
    Ok(result)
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
        update_app_config_map_at_unlocked(&primary, &legacy, update)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::sync::atomic::{AtomicU64, Ordering};

    struct TestDir(PathBuf);

    impl TestDir {
        fn new(tag: &str) -> Self {
            static COUNTER: AtomicU64 = AtomicU64::new(0);
            let seq = COUNTER.fetch_add(1, Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!(
                "fw-config-store-test-{tag}-{}-{seq}",
                std::process::id()
            ));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).expect("create test tempdir");
            Self(dir)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn legacy_app_json_with_retired_plugin_and_webview_fields_loads_and_updates_cleanly() {
        let dir = TestDir::new("legacy-fields");
        let primary = dir.path().join("__app").join("app.json");
        let legacy = dir.path().join("app.json");
        std::fs::create_dir_all(primary.parent().unwrap()).expect("mkdir");

        let legacy_payload = json!({
            "webview": { "proxy": "http://127.0.0.1:7890", "userAgent": "legacy" },
            "browserWindowBounds": { "x": 100, "y": 100, "width": 1024, "height": 768 },
            "pluginOutputDirs": { "legacy-plugin": "C:\\legacy-plugins" },
            "pluginLibraryDirs": { "legacy-plugin": "C:\\legacy-lib" },
            "cliControlEnabled": true,
            "wakeShortcut": "control+alt+Space"
        });
        std::fs::write(&primary, serde_json::to_string_pretty(&legacy_payload).unwrap())
            .expect("write legacy app.json");

        let loaded = read_app_config_map_at_unlocked(&primary, &legacy);
        assert_eq!(loaded.get("cliControlEnabled"), Some(&json!(true)));
        assert_eq!(loaded.get("wakeShortcut"), Some(&json!("control+alt+Space")));

        update_app_config_map_at_unlocked(&primary, &legacy, |map| {
            map.insert("wakeShortcut".to_string(), json!("alt+Space"));
            Ok(())
        })
        .expect("update config with retired fields");

        let after = read_app_config_map_at_unlocked(&primary, &legacy);
        assert_eq!(after.get("wakeShortcut"), Some(&json!("alt+Space")));
        assert_eq!(after.get("cliControlEnabled"), Some(&json!(true)));
    }

    #[test]
    fn missing_primary_config_reads_legacy_root_path_and_writes_forward_to_primary() {
        let dir = TestDir::new("legacy-root");
        let primary = dir.path().join("__app").join("app.json");
        let legacy = dir.path().join("app.json");
        std::fs::write(&legacy, r#"{"wakeShortcut":"alt+K","webview":{"zoom":1.2}}"#)
            .expect("write legacy root app.json");

        let loaded = read_app_config_map_at_unlocked(&primary, &legacy);
        assert_eq!(loaded.get("wakeShortcut"), Some(&json!("alt+K")));

        update_app_config_map_at_unlocked(&primary, &legacy, |map| {
            map.insert("mainWindowFocusMode".to_string(), json!("alwaysOnTop"));
            Ok(())
        })
        .expect("write forward to primary");

        assert!(primary.is_file(), "更新后应落盘到主路径");
        let persisted = read_app_config_map_at_unlocked(&primary, &legacy);
        assert_eq!(persisted.get("wakeShortcut"), Some(&json!("alt+K")));
        assert_eq!(
            persisted.get("mainWindowFocusMode"),
            Some(&json!("alwaysOnTop"))
        );
    }

    #[test]
    fn corrupt_or_non_object_config_does_not_panic_on_read() {
        let dir = TestDir::new("corrupt");
        let primary = dir.path().join("__app").join("app.json");
        let legacy = dir.path().join("app.json");
        std::fs::create_dir_all(primary.parent().unwrap()).expect("mkdir");

        std::fs::write(&primary, "{not-valid-json").expect("write corrupt");
        assert!(read_app_config_map_at_unlocked(&primary, &legacy).is_empty());

        std::fs::write(&primary, "[1, 2, 3]").expect("write array");
        assert!(read_app_config_map_at_unlocked(&primary, &legacy).is_empty());
    }
}

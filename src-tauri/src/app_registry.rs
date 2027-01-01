mod validation;
use validation::{
    app_id_from_value, validate_app_host_shortcuts, validate_app_hotkey_launch_behaviors,
    validate_app_hotkeys, validate_app_value,
};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tauri::{AppHandle, Emitter};

const REGISTRY_KEY: &str = "registeredApps";
const REGISTERED_APPS_CHANGED_EVENT: &str = "fast-window:registered-apps-changed";
/// 应用侧内容键：默认值在首次安装时由应用清单写入注册信息，之后以注册信息为准、允许用户编辑。
const APP_CONTENT_KEYS: [&str; 2] = ["name", "icon"];
/// 宿主配置键：由宿主持久化，只由用户操作改变，商店更新不得改动。
/// 窗口模式属于宿主配置，应用侧不再声明。
const HOST_CONFIG_KEYS: [&str; 8] = [
    "displayMode",
    "hotkey",
    "hotkeyLaunchBehavior",
    "autoStart",
    "windowX",
    "windowY",
    "windowWidth",
    "windowHeight",
];
const HIDDEN_POSITION_THRESHOLD: i32 = -9_000;
const MAX_ABS_POSITION: i32 = 100_000;
const MIN_WINDOW_WIDTH: u32 = 200;
const MIN_WINDOW_HEIGHT: u32 = 150;
const MAX_WINDOW_SIZE: u32 = 20_000;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AppWindowBounds {
    pub(crate) x: i32,
    pub(crate) y: i32,
    pub(crate) width: u32,
    pub(crate) height: u32,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AppRuntimeDeclaration {
    pub(crate) id: String,
    pub(crate) title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) icon: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) hotkey: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) description: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) config_fields: Vec<AppCapabilityConfigField>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AppCapabilityConfigField {
    pub(crate) id: String,
    pub(crate) label: String,
    pub(crate) option_source: String,
}

#[derive(Clone, Debug)]
pub(super) struct AppCapabilityConfigFieldInput {
    pub(super) id: Option<String>,
    pub(super) label: Option<String>,
    pub(super) option_source: Option<String>,
}

impl From<AppCapabilityConfigField> for AppCapabilityConfigFieldInput {
    fn from(field: AppCapabilityConfigField) -> Self {
        Self {
            id: Some(field.id),
            label: Some(field.label),
            option_source: Some(field.option_source),
        }
    }
}

fn without_app_runtime_declarations(mut value: Value) -> Value {
    if let Some(record) = value.as_object_mut() {
        record.remove("availableCommands");
        record.remove("capabilities");
        record.remove("hostShortcuts");
    }
    value
}

impl AppWindowBounds {
    pub(crate) fn from_value(value: &Value) -> Option<Self> {
        let x = i32::try_from(value.get("x")?.as_i64()?).ok()?;
        let y = i32::try_from(value.get("y")?.as_i64()?).ok()?;
        let width = u32::try_from(value.get("width")?.as_u64()?).ok()?;
        let height = u32::try_from(value.get("height")?.as_u64()?).ok()?;
        let bounds = Self {
            x,
            y,
            width,
            height,
        };
        bounds.is_valid().then_some(bounds)
    }

    fn is_valid(self) -> bool {
        if self.x <= HIDDEN_POSITION_THRESHOLD || self.y <= HIDDEN_POSITION_THRESHOLD {
            return false;
        }
        if self.x.abs() > MAX_ABS_POSITION || self.y.abs() > MAX_ABS_POSITION {
            return false;
        }
        if self.width < MIN_WINDOW_WIDTH || self.height < MIN_WINDOW_HEIGHT {
            return false;
        }
        self.width <= MAX_WINDOW_SIZE && self.height <= MAX_WINDOW_SIZE
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct RegisteredAppsChangedPayload {
    app_id: String,
    reason: &'static str,
    window_bounds: AppWindowBounds,
}

fn emit_registry_changed(app: &AppHandle) {
    let _ = app.emit(
        REGISTERED_APPS_CHANGED_EVENT,
        serde_json::json!({ "reason": "registryChanged" }),
    );
}

fn load_registry_array(app: &AppHandle) -> Result<Vec<Value>, String> {
    match load_registry_value(app)? {
        Value::Array(items) => Ok(items),
        _ => Ok(Vec::new()),
    }
}

/// 读取持久化登记记录（未装配展示字段）。调用方不必持锁。
fn load_persisted_app_records(app: &AppHandle) -> Result<Vec<Value>, String> {
    let lock = crate::storage_lock_for(crate::APP_STORAGE_ID);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    load_persisted_app_records_locked(app)
}

/// 读取持久化登记记录（未装配展示字段）。调用方必须已持有宿主存储锁。
fn load_persisted_app_records_locked(app: &AppHandle) -> Result<Vec<Value>, String> {
    Ok(load_registry_array(app)?
        .into_iter()
        .map(without_app_runtime_declarations)
        .collect())
}

fn record_path(value: &Value) -> Option<&str> {
    value
        .get("path")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|path| !path.is_empty())
}

fn non_empty_string(value: &Value, key: &str) -> Option<String> {
    value
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_string)
}

/// 读取应用侧内容字段：注册信息为准，缺失时回落到应用清单默认值。
fn app_content_string(record: &Value, manifest: &Value, key: &str) -> String {
    non_empty_string(record, key)
        .or_else(|| non_empty_string(manifest, key))
        .unwrap_or_default()
}

fn manifest_view_for_exe_path(exe_path: &str) -> Option<Value> {
    let path = std::path::PathBuf::from(exe_path.trim());
    if path.as_os_str().is_empty() {
        return None;
    }
    match crate::app_installer::resolve_installed_app_info(&path) {
        Ok(Some(info)) => match serde_json::to_value(info) {
            Ok(value) => Some(value),
            Err(error) => {
                eprintln!("[app-registry] failed to serialize installed app info: {error}");
                None
            }
        },
        Ok(None) => None,
        Err(error) => {
            eprintln!(
                "[app-registry] failed to read installed app manifest at {}: {error}",
                path.display()
            );
            None
        }
    }
}

/// 读取命令列表：仅以注册信息为准；未显式登记时默认为空，不再从应用清单自动填充快捷图标。
fn app_content_commands(record: &Value) -> Value {
    record
        .get("commands")
        .filter(|value| value.is_array())
        .cloned()
        .unwrap_or_else(|| Value::Array(Vec::new()))
}

/// 合成应用视图：宿主侧（注册事实 + 宿主配置 + 应用侧内容）取自注册记录，
/// 应用元数据（版本、类别）实时取自应用清单。应用侧内容缺失时回落清单默认值。
fn merge_app_view(record: &Value, manifest: &Value) -> Value {
    let mut out = Map::new();
    for key in ["id", "path"] {
        if let Some(value) = record.get(key) {
            out.insert(key.to_string(), value.clone());
        }
    }

    // 应用侧内容：名称、图标，注册信息为准。
    out.insert(
        "name".to_string(),
        Value::String(app_content_string(record, manifest, "name")),
    );
    out.insert(
        "icon".to_string(),
        Value::String(app_content_string(record, manifest, "icon")),
    );

    // 应用元数据：实时读清单。
    if let Some(version) = non_empty_string(manifest, "version") {
        out.insert("version".to_string(), Value::String(version));
    }
    if let Some(app_kind) = non_empty_string(manifest, "appKind") {
        out.insert("appKind".to_string(), Value::String(app_kind));
    }

    out.insert("commands".to_string(), app_content_commands(record));

    // 宿主配置：注册信息为准。
    for key in HOST_CONFIG_KEYS {
        if let Some(value) = record.get(key) {
            out.insert(key.to_string(), value.clone());
        }
    }
    if !out.contains_key("displayMode") {
        out.insert("displayMode".to_string(), Value::String("default".to_string()));
    }
    if !out.contains_key("autoStart") {
        out.insert("autoStart".to_string(), Value::Bool(false));
    }

    Value::Object(out)
}

/// 清单不可用时的视图：注册事实、应用侧内容与宿主配置照旧取自注册信息。
fn compose_host_only_view(record: &Value) -> Value {
    let mut out = Map::new();
    for key in ["id", "path"] {
        if let Some(value) = record.get(key) {
            out.insert(key.to_string(), value.clone());
        }
    }
    for key in APP_CONTENT_KEYS {
        let value = non_empty_string(record, key).unwrap_or_default();
        out.insert(key.to_string(), Value::String(value));
    }
    for key in HOST_CONFIG_KEYS {
        if let Some(value) = record.get(key) {
            out.insert(key.to_string(), value.clone());
        }
    }
    if !out.contains_key("displayMode") {
        out.insert("displayMode".to_string(), Value::String("default".to_string()));
    }
    if !out.contains_key("autoStart") {
        out.insert("autoStart".to_string(), Value::Bool(false));
    }
    out.insert(
        "commands".to_string(),
        record
            .get("commands")
            .cloned()
            .unwrap_or_else(|| Value::Array(Vec::new())),
    );
    Value::Object(out)
}

fn compose_registered_app_view(record: &Value) -> Value {
    match record_path(record).and_then(manifest_view_for_exe_path) {
        Some(manifest) => merge_app_view(record, &manifest),
        None => compose_host_only_view(record),
    }
}

/// 提取宿主侧持久化内容：注册事实（id、path）、应用侧内容（名称、图标、命令）与宿主配置。
/// 应用侧内容允许用户编辑，落盘后即注册信息的事实来源。
fn extract_persisted_app_record(record: &Value) -> Result<Value, String> {
    let id = app_id_from_value(record)
        .ok_or_else(|| "appId 不能为空".to_string())?
        .to_string();
    if !crate::is_safe_id(&id) {
        return Err("appId 不合法".to_string());
    }

    let mut out = Map::new();
    out.insert("id".to_string(), Value::String(id));
    out.insert(
        "path".to_string(),
        Value::String(record_path(record).unwrap_or("").to_string()),
    );

    for key in APP_CONTENT_KEYS.iter().copied().chain(HOST_CONFIG_KEYS) {
        let Some(value) = record.get(key) else {
            continue;
        };
        if value.is_null() {
            continue;
        }
        out.insert(key.to_string(), value.clone());
    }
    if let Some(commands) = record.get("commands") {
        if !commands.is_null() {
            out.insert("commands".to_string(), commands.clone());
        }
    }

    Ok(Value::Object(out))
}

pub(crate) fn load_registered_app_records(app: &AppHandle) -> Result<Vec<Value>, String> {
    Ok(load_persisted_app_records(app)?
        .iter()
        .map(compose_registered_app_view)
        .collect())
}

/// 供平台服务发现读取的轻量已注册应用视图：
/// 仅从持久化注册记录做内存投影，不读取任何磁盘清单或图标文件；
/// 仅在 `include_icon == true` 时保留已持久化图标引用，名称回落与图标解析由发现层按匹配项懒加载。
pub(crate) fn load_registered_app_metas(
    app: &AppHandle,
    include_icon: bool,
) -> Result<Vec<crate::service_platform::discovery::RegisteredAppMeta>, String> {
    Ok(load_persisted_app_records(app)?
        .iter()
        .filter_map(|record| registered_app_meta_from_persisted(record, include_icon))
        .collect())
}

/// 供 `POST /services/connect` 精确查询单个已注册应用的轻量入口：
/// 先按 `app_id` 过滤持久化记录，绝不读取无关应用元信息，也不拷贝任何图标。
pub(crate) fn load_registered_app_meta(
    app: &AppHandle,
    app_id: &str,
) -> Result<Option<crate::service_platform::discovery::RegisteredAppMeta>, String> {
    let id = app_id.trim();
    if !crate::is_safe_id(id) {
        return Err("appId 不合法".to_string());
    }
    let records = load_persisted_app_records(app)?;
    Ok(find_registered_app_meta_in_records(&records, id))
}

/// 仅当发现阶段命中的提供方缺少已持久化名称时，按需读取该单个应用的清单名称。
pub(crate) fn resolve_registered_app_name_fallback(
    meta: &crate::service_platform::discovery::RegisteredAppMeta,
) -> Option<String> {
    read_manifest_name_only(&meta.exe_path)
}

/// 按需读取单个匹配提供方的图片数据 URL 图标（仅用于 `includeIcon=true`）。
/// 图标缺失或不是 `data:image/` 数据 URL（如纯文本字母标）时返回 `None`，由调用方省略字段；
/// 不读取命令图标，不触发壳层缩略图提取。
pub(crate) fn resolve_registered_app_icon_data_url(
    meta: &crate::service_platform::discovery::RegisteredAppMeta,
) -> Option<String> {
    if let Some(icon) = meta.persisted_icon.as_deref() {
        return icon.starts_with("data:image/").then(|| icon.to_string());
    }
    if !meta.exe_path.is_file() {
        return None;
    }
    crate::app_installer::resolve_installed_app_icon_data_url(&meta.exe_path)
}

fn find_persisted_app_record_by_id<'a>(records: &'a [Value], id: &str) -> Option<&'a Value> {
    records
        .iter()
        .find(|item| app_id_from_value(item) == Some(id))
}

fn find_registered_app_meta_in_records(
    records: &[Value],
    id: &str,
) -> Option<crate::service_platform::discovery::RegisteredAppMeta> {
    find_persisted_app_record_by_id(records, id)
        .and_then(|record| registered_app_meta_from_persisted(record, false))
}

fn registered_app_meta_from_persisted(
    record: &Value,
    include_icon: bool,
) -> Option<crate::service_platform::discovery::RegisteredAppMeta> {
    let app_id = app_id_from_value(record)?.to_string();
    let exe_path = std::path::PathBuf::from(record_path(record).unwrap_or_default());
    let name = non_empty_string(record, "name");
    let persisted_icon = if include_icon {
        non_empty_string(record, "icon")
    } else {
        None
    };
    Some(crate::service_platform::discovery::RegisteredAppMeta {
        app_id,
        name,
        exe_path,
        persisted_icon,
    })
}

fn read_manifest_name_only(exe_path: &std::path::Path) -> Option<String> {
    let cap_path =
        crate::service_platform::declaration::resolve_declaration_path_from_exe(exe_path)?;
    let manifest_path = cap_path.parent()?.join("fw-app.json");
    let text = std::fs::read_to_string(manifest_path).ok()?;
    let value: Value = serde_json::from_str(&text).ok()?;
    non_empty_string(&value, "name")
}

pub(crate) fn load_registered_app_record(
    app: &AppHandle,
    app_id: &str,
) -> Result<Option<Value>, String> {
    let id = app_id.trim();
    if !crate::is_safe_id(id) {
        return Err("appId 不合法".to_string());
    }

    let records = load_persisted_app_records(app)?;
    Ok(find_persisted_app_record_by_id(&records, id).map(compose_registered_app_view))
}

pub(crate) fn upsert_registered_app_record(
    app: &AppHandle,
    app_record: Value,
) -> Result<(), String> {
    let id = validate_app_value(&app_record)?;
    let lock = crate::storage_lock_for(crate::APP_STORAGE_ID);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());

    let mut registry = load_persisted_app_records_locked(app)?;
    if let Some(existing) = registry
        .iter_mut()
        .find(|item| app_id_from_value(item) == Some(id.as_str()))
    {
        *existing = app_record;
    } else {
        registry.push(app_record);
    }
    save_registry_and_refresh_shortcuts_locked(app, registry)
}

pub(crate) fn replace_registered_app_record(
    app: &AppHandle,
    previous_id: &str,
    app_record: Value,
) -> Result<(), String> {
    let previous_id = previous_id.trim();
    if !crate::is_safe_id(previous_id) {
        return Err("previousAppId 不合法".to_string());
    }

    let next_id = validate_app_value(&app_record)?;
    let lock = crate::storage_lock_for(crate::APP_STORAGE_ID);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());

    let mut registry = load_persisted_app_records_locked(app)?;
    let mut replaced = false;
    let mut next = Vec::with_capacity(registry.len());

    for item in registry.drain(..) {
        let item_id = app_id_from_value(&item);
        if item_id == Some(previous_id) {
            if !replaced {
                next.push(app_record.clone());
                replaced = true;
            }
            continue;
        }
        if item_id == Some(next_id.as_str()) {
            continue;
        }
        next.push(item);
    }

    if !replaced {
        next.push(app_record);
    }

    save_registry_and_refresh_shortcuts_locked(app, next)
}

fn save_registry_array(app: &AppHandle, items: &[Value]) -> Result<(), String> {
    let path = crate::storage_value_path(app, crate::APP_STORAGE_ID, REGISTRY_KEY)?;
    crate::write_json_value(&path, &Value::Array(items.to_vec()))
}

/// 供启动早期一次性迁移使用：持宿主存储锁读取持久化注册记录，仅在回调返回 `Ok(true)` 时写回。
/// 不触发热键刷新与前端事件，确保可在窗口和热键状态初始化之前安全执行。
pub(crate) fn update_persisted_app_records_for_migration<F>(
    app: &AppHandle,
    mutator: F,
) -> Result<bool, String>
where
    F: FnOnce(&mut [Value]) -> Result<bool, String>,
{
    let lock = crate::storage_lock_for(crate::APP_STORAGE_ID);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());

    let mut records = load_persisted_app_records_locked(app)?;
    let changed = mutator(&mut records)?;
    if changed {
        save_registry_array(app, &records)?;
    }
    Ok(changed)
}

fn normalize_registry_records(registry: Vec<Value>) -> Result<Vec<Value>, String> {
    registry
        .iter()
        .map(extract_persisted_app_record)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("注册应用配置不合法: {error}"))
}

/// 保存注册表并刷新快捷键。调用方不必持锁，本函数负责整体互斥。
fn save_registry_and_refresh_shortcuts(
    app: &AppHandle,
    registry: Vec<Value>,
) -> Result<(), String> {
    let lock = crate::storage_lock_for(crate::APP_STORAGE_ID);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    save_registry_and_refresh_shortcuts_locked(app, registry)
}

/// 保存注册表并刷新快捷键。
/// 调用方必须已持有宿主存储锁：保证「读-改-写」在并发下不互相覆盖。
fn save_registry_and_refresh_shortcuts_locked(
    app: &AppHandle,
    registry: Vec<Value>,
) -> Result<(), String> {
    let registry = normalize_registry_records(registry)?;
    for item in &registry {
        validate_app_value(item)?;
    }
    validate_app_host_shortcuts(&registry)?;
    validate_app_hotkeys(&registry)?;
    validate_app_hotkey_launch_behaviors(&registry)?;
    crate::app_shortcuts::validate_registered_app_shortcuts_available(app, &registry)?;

    save_registry_array(app, &registry)?;

    crate::app_shortcuts::refresh_registered_app_shortcuts_for_records(app, &registry)?;
    emit_registry_changed(app);
    Ok(())
}


#[tauri::command]
pub(crate) fn app_registry_load(app: AppHandle) -> Result<Vec<Value>, String> {
    load_registered_app_records(&app)
}

#[tauri::command]
pub(crate) fn app_registry_save(app: AppHandle, apps: Vec<Value>) -> Result<(), String> {
    save_registry_and_refresh_shortcuts(&app, apps)
}

#[tauri::command]
pub(crate) fn app_registry_add(app: AppHandle, app_record: Value) -> Result<(), String> {
    upsert_registered_app_record(&app, app_record)
}

#[tauri::command]
pub(crate) fn app_registry_replace(
    app: AppHandle,
    previous_app_id: String,
    app_record: Value,
) -> Result<(), String> {
    replace_registered_app_record(&app, &previous_app_id, app_record)
}

#[tauri::command]
pub(crate) fn app_registry_remove(app: AppHandle, app_id: String) -> Result<(), String> {
    let id = app_id.trim().to_string();
    if !crate::is_safe_id(&id) {
        return Err("appId 不合法".to_string());
    }

    let lock = crate::storage_lock_for(crate::APP_STORAGE_ID);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());

    let registry = load_persisted_app_records_locked(&app)?;
    let next: Vec<Value> = registry
        .into_iter()
        .filter(|item| app_id_from_value(item) != Some(id.as_str()))
        .collect();
    save_registry_and_refresh_shortcuts_locked(&app, next)
}

#[tauri::command]
pub(crate) fn app_registry_update(
    app: AppHandle,
    app_id: String,
    patch: Map<String, Value>,
) -> Result<(), String> {
    let id = app_id.trim().to_string();
    if !crate::is_safe_id(&id) {
        return Err("appId 不合法".to_string());
    }

    let lock = crate::storage_lock_for(crate::APP_STORAGE_ID);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());

    let mut registry = load_persisted_app_records_locked(&app)?;
    let mut changed = false;
    for item in &mut registry {
        if app_id_from_value(item) != Some(id.as_str()) {
            continue;
        }
        let Some(record) = item.as_object_mut() else {
            continue;
        };
        for (key, value) in patch {
            if key == "id" {
                continue;
            }
            if value.is_null() {
                record.remove(&key);
                continue;
            }
            record.insert(key, value);
        }
        changed = true;
        break;
    }
    if changed {
        save_registry_and_refresh_shortcuts_locked(&app, registry)?;
    }
    Ok(())
}

fn load_registry_value(app: &AppHandle) -> Result<Value, String> {
    let path = crate::storage_value_path(app, crate::APP_STORAGE_ID, REGISTRY_KEY)?;
    if path.is_file() {
        return crate::read_json_value(&path);
    }
    Ok(
        crate::read_legacy_storage_value(app, crate::APP_STORAGE_ID, REGISTRY_KEY)
            .unwrap_or_else(|| Value::Array(Vec::new())),
    )
}

fn app_bounds_unchanged(app: &Map<String, Value>, bounds: AppWindowBounds) -> bool {
    app.get("windowX").and_then(Value::as_i64) == Some(bounds.x as i64)
        && app.get("windowY").and_then(Value::as_i64) == Some(bounds.y as i64)
        && app.get("windowWidth").and_then(Value::as_u64) == Some(bounds.width as u64)
        && app.get("windowHeight").and_then(Value::as_u64) == Some(bounds.height as u64)
}

fn update_app_bounds(app: &mut Map<String, Value>, bounds: AppWindowBounds) {
    app.insert("windowX".to_string(), Value::from(bounds.x));
    app.insert("windowY".to_string(), Value::from(bounds.y));
    app.insert("windowWidth".to_string(), Value::from(bounds.width));
    app.insert("windowHeight".to_string(), Value::from(bounds.height));
}

pub(crate) fn persist_app_window_bounds(
    app: &AppHandle,
    app_id: &str,
    bounds: AppWindowBounds,
) -> Result<bool, String> {
    if !crate::is_safe_id(app_id) {
        return Err("appId 不合法".to_string());
    }
    if !bounds.is_valid() {
        return Ok(false);
    }

    let lock = crate::storage_lock_for(crate::APP_STORAGE_ID);
    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());

    let mut registry = load_registry_value(app)?;
    let Value::Array(items) = &mut registry else {
        return Ok(false);
    };

    let mut changed = false;
    for item in items {
        let Some(app_record) = item.as_object_mut() else {
            continue;
        };
        if app_record.get("id").and_then(Value::as_str) != Some(app_id) {
            continue;
        }
        if app_bounds_unchanged(app_record, bounds) {
            return Ok(false);
        }
        update_app_bounds(app_record, bounds);
        changed = true;
        break;
    }

    if !changed {
        return Ok(false);
    }

    let normalized = normalize_registry_records(
        registry
            .as_array()
            .cloned()
            .unwrap_or_default(),
    )?;
    let path = crate::storage_value_path(app, crate::APP_STORAGE_ID, REGISTRY_KEY)?;
    crate::write_json_value(&path, &Value::Array(normalized))?;

    let _ = app.emit(
        REGISTERED_APPS_CHANGED_EVENT,
        RegisteredAppsChangedPayload {
            app_id: app_id.to_string(),
            reason: "windowBoundsChanged",
            window_bounds: bounds,
        },
    );

    Ok(true)
}


#[cfg(test)]
mod tests;

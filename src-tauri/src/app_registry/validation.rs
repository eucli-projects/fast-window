use std::collections::HashMap;
use std::str::FromStr;

use serde_json::Value;
use tauri_plugin_global_shortcut::Shortcut;

use super::AppCapabilityConfigFieldInput;

const COMMAND_ICON_DATA_URL_MAX_LEN: usize = 700 * 1024;
pub(super) fn app_id_from_value(value: &Value) -> Option<&str> {
    value
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|id| !id.is_empty())
}

pub(super) fn validate_app_value(value: &Value) -> Result<String, String> {
    let id = app_id_from_value(value).ok_or_else(|| "appId 不能为空".to_string())?;
    if !crate::is_safe_id(id) {
        return Err("appId 不合法".to_string());
    }
    Ok(id.to_string())
}

fn app_hotkey_from_value(value: &Value) -> Option<&str> {
    value
        .get("hotkey")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|hotkey| !hotkey.is_empty())
}

pub(super) fn validate_app_hotkeys(apps: &[Value]) -> Result<(), String> {
    let mut seen: HashMap<String, String> = HashMap::new();
    for item in apps {
        let app_id = app_id_from_value(item).unwrap_or("");
        if let Some(raw_hotkey) = app_hotkey_from_value(item) {
            register_unique_shortcut(
                &mut seen,
                raw_hotkey,
                format!("{app_id} 的应用快捷键"),
                format!("{app_id} 的快捷键格式不合法"),
            )?;
        }

        let Some(commands) = item.get("commands").and_then(Value::as_array) else {
            continue;
        };
        for command in commands {
            let command_id = command
                .get("id")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let Some(raw_hotkey) = command_hotkey_from_value(command) else {
                continue;
            };
            register_unique_shortcut(
                &mut seen,
                raw_hotkey,
                format!("{app_id}/{command_id} 的宿主快捷命令快捷键"),
                format!("{app_id}/{command_id} 的宿主快捷命令快捷键格式不合法"),
            )?;
        }
    }
    Ok(())
}

fn command_hotkey_from_value(command: &Value) -> Option<&str> {
    command
        .get("hotkey")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|hotkey| !hotkey.is_empty())
}

fn register_unique_shortcut(
    seen: &mut HashMap<String, String>,
    raw_hotkey: &str,
    owner: String,
    invalid_message: String,
) -> Result<(), String> {
    let shortcut = Shortcut::from_str(raw_hotkey).map_err(|e| format!("{invalid_message}: {e}"))?;
    let normalized = shortcut.to_string();
    if let Some(existing_owner) = seen.insert(normalized.clone(), owner.clone()) {
        return Err(format!(
            "快捷键重复: {normalized}（{existing_owner} 和 {owner}）"
        ));
    }
    Ok(())
}

pub(super) fn validate_app_hotkey_launch_behaviors(apps: &[Value]) -> Result<(), String> {
    for item in apps {
        let app_id = app_id_from_value(item).unwrap_or("");
        let Some(behavior) = item
            .get("hotkeyLaunchBehavior")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|behavior| !behavior.is_empty())
        else {
            continue;
        };
        if !matches!(behavior, "launch" | "runningOnly") {
            return Err(format!("{app_id} 的快捷键启动方式不合法: {behavior}"));
        }
    }
    Ok(())
}

pub(super) fn validate_app_host_shortcuts(apps: &[Value]) -> Result<(), String> {
    for item in apps {
        let app_id = app_id_from_value(item).unwrap_or("");
        validate_host_shortcut_array(app_id, item.get("commands"), "宿主快捷命令")?;
    }
    Ok(())
}

fn validate_host_shortcut_array(
    app_id: &str,
    value: Option<&Value>,
    label: &str,
) -> Result<(), String> {
    let Some(commands) = value.and_then(Value::as_array) else {
        return Ok(());
    };

    let mut seen: HashMap<String, ()> = HashMap::new();
    for command in commands {
        let command_id = command
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .ok_or_else(|| format!("{app_id} 的{label} ID 不能为空"))?;
        if !crate::is_safe_id(command_id) {
            return Err(format!("{app_id} 的{label} ID 不合法: {command_id}"));
        }
        let title = command
            .get("title")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|title| !title.is_empty())
            .ok_or_else(|| format!("{app_id} 的{label}名称不能为空"))?;
        if seen.insert(command_id.to_string(), ()).is_some() {
            return Err(format!("{app_id} 的{label} ID 重复: {command_id}"));
        }
        if title.chars().count() > 80 {
            return Err(format!("{app_id} 的{label}名称过长: {title}"));
        }
        validate_declaration_description(command.get("description"), app_id, label, command_id)?;
        validate_declaration_config_fields(command.get("configFields"), app_id, label, command_id)?;
        validate_host_shortcut_icon(command.get("icon"), app_id, label, command_id)?;
        if let Some(raw_hotkey) = command_hotkey_from_value(command) {
            Shortcut::from_str(raw_hotkey)
                .map_err(|e| format!("{app_id} 的{label}快捷键格式不合法: {e}"))?;
        }
    }
    Ok(())
}

fn validate_declaration_description(
    value: Option<&Value>,
    app_id: &str,
    label: &str,
    command_id: &str,
) -> Result<(), String> {
    let Some(value) = value else {
        return Ok(());
    };
    let Some(description) = value.as_str().map(str::trim) else {
        return Err(format!("{app_id} 的{label}说明必须是字符串: {command_id}"));
    };
    if description.len() > 240 {
        return Err(format!("{app_id} 的{label}说明过长: {command_id}"));
    }
    Ok(())
}

fn validate_declaration_config_fields(
    value: Option<&Value>,
    app_id: &str,
    label: &str,
    command_id: &str,
) -> Result<(), String> {
    let Some(value) = value else {
        return Ok(());
    };
    let Some(fields) = value.as_array() else {
        return Err(format!("{app_id} 的{label}配置项必须是数组: {command_id}"));
    };
    let fields = fields
        .iter()
        .map(config_field_input_from_value)
        .collect::<Vec<_>>();
    let message_subject = format!("{app_id} 的{label}");
    normalize_config_field_inputs(&message_subject, command_id, fields)?;
    Ok(())
}

fn config_field_input_from_value(value: &Value) -> AppCapabilityConfigFieldInput {
    AppCapabilityConfigFieldInput {
        id: value.get("id").and_then(Value::as_str).map(str::to_string),
        label: value
            .get("label")
            .and_then(Value::as_str)
            .map(str::to_string),
        option_source: value
            .get("optionSource")
            .and_then(Value::as_str)
            .map(str::to_string),
    }
}

fn normalize_config_field_inputs(
    message_subject: &str,
    command_id: &str,
    fields: Vec<AppCapabilityConfigFieldInput>,
) -> Result<Vec<Value>, String> {
    let mut seen: HashMap<String, ()> = HashMap::new();
    let mut normalized = Vec::with_capacity(fields.len());
    for field in fields {
        let id = field
            .id
            .as_deref()
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .ok_or_else(|| format!("{message_subject}配置项 ID 不能为空: {command_id}"))?
            .to_string();
        if !crate::is_safe_id(&id) {
            return Err(format!(
                "{message_subject}配置项 ID 不合法: {command_id}/{id}"
            ));
        }
        if seen.insert(id.clone(), ()).is_some() {
            return Err(format!(
                "{message_subject}配置项 ID 重复: {command_id}/{id}"
            ));
        }
        let field_label = field
            .label
            .as_deref()
            .map(str::trim)
            .filter(|label| !label.is_empty())
            .ok_or_else(|| format!("{message_subject}配置项名称不能为空: {command_id}/{id}"))?
            .to_string();
        if field_label.len() > 80 {
            return Err(format!(
                "{message_subject}配置项名称过长: {command_id}/{id}"
            ));
        }
        let option_source = field
            .option_source
            .as_deref()
            .map(str::trim)
            .filter(|source| !source.is_empty())
            .ok_or_else(|| format!("{message_subject}配置项选项来源不能为空: {command_id}/{id}"))?
            .to_string();
        if !crate::is_safe_id(&option_source) {
            return Err(format!(
                "{message_subject}配置项选项来源不合法: {command_id}/{id}"
            ));
        }
        normalized.push(serde_json::json!({
            "id": id,
            "label": field_label,
            "optionSource": option_source,
        }));
    }
    Ok(normalized)
}

fn validate_host_shortcut_icon(
    value: Option<&Value>,
    app_id: &str,
    label: &str,
    command_id: &str,
) -> Result<(), String> {
    let Some(value) = value else {
        return Ok(());
    };
    let Some(icon) = value
        .as_str()
        .map(str::trim)
        .filter(|icon| !icon.is_empty())
    else {
        return Err(format!("{app_id} 的{label}图标必须是字符串: {command_id}"));
    };
    if icon.starts_with("data:image/") && icon.len() > COMMAND_ICON_DATA_URL_MAX_LEN {
        return Err(format!("{app_id} 的{label}图标过大: {command_id}"));
    }
    if is_valid_host_shortcut_icon(icon) {
        return Ok(());
    }
    Err(format!("{app_id} 的{label}图标不合法: {command_id}"))
}

fn is_short_icon_text(icon: &str) -> bool {
    icon.len() <= 8
        && !icon.contains('/')
        && !icon.contains('\\')
        && !icon.contains('.')
        && !icon.contains(':')
}

fn is_valid_host_shortcut_icon(icon: &str) -> bool {
    if icon.starts_with("data:image/") {
        return icon.len() <= COMMAND_ICON_DATA_URL_MAX_LEN;
    }
    is_short_icon_text(icon)
}


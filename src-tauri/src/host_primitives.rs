use serde::Serialize;
use tauri::{Emitter, EventTarget};

pub(crate) const TOAST_EVENT: &str = "fast-window:toast";

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ToastPayload {
    pub(crate) message: String,
}

pub(crate) fn emit_toast(app: &tauri::AppHandle, message: impl Into<String>) {
    let _ = app.emit_to(
        EventTarget::webview_window("main"),
        TOAST_EVENT,
        ToastPayload {
            message: message.into(),
        },
    );
}

#[tauri::command]
pub(crate) fn host_toast(app: tauri::AppHandle, message: String) -> Result<(), String> {
    let msg = message.trim().to_string();
    if msg.is_empty() {
        return Err("message 不能为空".to_string());
    }
    let capped = if msg.len() > 2048 {
        msg.chars().take(2048).collect::<String>()
    } else {
        msg
    };

    emit_toast(&app, capped);
    Ok(())
}

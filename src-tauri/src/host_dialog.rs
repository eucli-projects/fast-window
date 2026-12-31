use std::path::PathBuf;

use tauri::Manager;

pub(crate) struct AlwaysOnTopGuard {
    window: Option<tauri::WebviewWindow>,
    restore_always_on_top: bool,
}

impl AlwaysOnTopGuard {
    pub(crate) fn new(app: &tauri::AppHandle) -> Self {
        let mut guard = Self {
            window: None,
            restore_always_on_top: false,
        };
        if let Some(w) = app.get_webview_window("main") {
            let was_on_top = w.is_always_on_top().unwrap_or(false);
            if was_on_top {
                let _ = w.set_always_on_top(false);
                guard.restore_always_on_top = true;
                guard.window = Some(w);
            }
        }
        guard
    }
}

impl Drop for AlwaysOnTopGuard {
    fn drop(&mut self) {
        if self.restore_always_on_top {
            if let Some(w) = self.window.take() {
                let _ = w.set_always_on_top(true);
            }
        }
    }
}

pub(crate) fn with_main_window_dialog_focus<T>(app: &tauri::AppHandle, f: impl FnOnce() -> T) -> T {
    let _guard = AlwaysOnTopGuard::new(app);
    f()
}

pub(crate) fn pick_folder_with_default(
    app: &tauri::AppHandle,
    title: &str,
    default_dir: &PathBuf,
) -> Option<PathBuf> {
    with_main_window_dialog_focus(app, || {
        rfd::FileDialog::new()
            .set_title(title)
            .set_directory(default_dir)
            .pick_folder()
    })
}

pub(crate) fn pick_executable_file(app: &tauri::AppHandle, title: &str) -> Option<PathBuf> {
    with_main_window_dialog_focus(app, || {
        let dialog = rfd::FileDialog::new().set_title(title);
        #[cfg(target_os = "windows")]
        let dialog = dialog.add_filter("Executable", &["exe"]);
        #[cfg(not(target_os = "windows"))]
        let dialog = dialog.add_filter("Application", &["app", "sh", "bin"]);
        dialog.pick_file()
    })
}

#[tauri::command]
pub(crate) fn host_dialog_pick_app_executable(
    app: tauri::AppHandle,
) -> Result<Option<String>, String> {
    let picked = pick_executable_file(&app, "选择应用可执行文件");
    Ok(picked.map(|path| path.to_string_lossy().to_string()))
}

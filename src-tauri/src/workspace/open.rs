use std::path::Path;
#[cfg(debug_assertions)]
use std::path::PathBuf;

use super::paths::{app_data_dir, app_local_base_dir};
use crate::open_dir_in_file_manager;

#[cfg(debug_assertions)]
fn is_dir_empty(dir: &Path) -> bool {
    match std::fs::read_dir(dir) {
        Ok(mut it) => it.next().is_none(),
        Err(_) => true,
    }
}

#[cfg(debug_assertions)]
fn copy_dir_all(src: &Path, dst: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let ty = entry.file_type()?;
        let from = entry.path();
        let to = dst.join(entry.file_name());
        if ty.is_dir() {
            copy_dir_all(&from, &to)?;
        } else if ty.is_file() {
            if let Some(parent) = to.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            std::fs::copy(&from, &to)?;
        }
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn get_data_dir(app: tauri::AppHandle) -> String {
    let data_dir = app_data_dir(&app);
    let _ = std::fs::create_dir_all(&data_dir);

    #[cfg(debug_assertions)]
    {
        if is_dir_empty(&data_dir) {
            let workspace_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .parent()
                .map(|p| p.to_path_buf())
                .unwrap_or_else(|| std::env::current_dir().unwrap_or_default());
            let repo_data = workspace_root.join("data");
            if repo_data.is_dir() && !crate::same_path(&repo_data, &data_dir) {
                let _ = copy_dir_all(&repo_data, &data_dir);
            }
        }
    }

    data_dir.to_string_lossy().to_string()
}

#[tauri::command]
pub(crate) fn open_data_root_dir(app: tauri::AppHandle) -> Result<(), String> {
    let root = app_local_base_dir(&app);
    open_dir_in_file_manager(&root)
}

#[tauri::command]
pub(crate) fn open_data_dir(app: tauri::AppHandle) -> Result<(), String> {
    let dir = app_data_dir(&app);
    open_dir_in_file_manager(&dir)
}

pub(crate) fn open_absolute_existing_dir(dir: &Path) -> Result<(), String> {
    if !dir.is_absolute() {
        return Err("dir 必须是绝对路径".to_string());
    }
    if !dir.exists() {
        return Err("目录不存在".to_string());
    }
    if !dir.is_dir() {
        return Err("路径不是目录".to_string());
    }
    open_dir_in_file_manager(dir)
}

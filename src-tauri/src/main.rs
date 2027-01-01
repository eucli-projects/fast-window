#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod app;
mod app_autostart;
mod app_host_shortcuts;
mod app_installer;
mod app_layout;
mod app_lifecycle;
mod app_registry;
mod app_service_config;
mod app_service_info;
mod app_service_profile;
mod app_shortcuts;
mod app_store_tasks;
mod cli_control;
mod config_store;
mod core;
mod data_dir_lock;
mod dev_console;
mod dev_profile;
mod download_transfer;
mod host_actions;
mod host_dialog;
mod host_lifecycle;
mod host_primitives;
mod host_shortcuts;
mod host_update_scheduler;
mod host_updater;
mod install_fs;
pub(crate) mod json_file;
mod launch_config;
mod local_http;
mod migrations;
mod os_actions;
mod plugin_storage;
mod service_platform;
mod thumbnails;
mod wake_logic;
mod wallpaper;
mod windowing;
mod workspace;

#[cfg(target_os = "windows")]
mod auto_start;

pub(crate) use crate::core::{
    decode_base64_image_payload, image_mime_by_ext, is_dir_writable, is_http_url, is_https_url,
    is_safe_id, normalize_zip_name, now_ms, parse_sha256_hex_32, query_get_param, rand_u32,
    safe_relative_path, to_hex_lower,
};
use crate::wallpaper::{
    cycle_wallpaper, get_wallpaper_settings, remove_wallpaper, remove_wallpaper_item,
    set_active_wallpaper, set_wallpaper_image, set_wallpaper_settings, set_wallpaper_view,
};
pub(crate) use config_store::{read_app_config_map, update_app_config_map};
pub(crate) use host_shortcuts::*;
pub(crate) use os_actions::{open_dir_in_file_manager, open_external_url};
pub(crate) use plugin_storage::*;
use windowing::*;
pub(crate) use workspace::{
    app_apps_dir, app_data_dir, app_local_base_dir, ensure_writable_dir, get_data_dir,
    open_data_dir, open_data_root_dir,
};

pub(crate) const DEFAULT_WAKE_SHORTCUT: &str = "control+alt+Space";
pub(crate) const APP_STORAGE_ID: &str = "__app";
pub(crate) const APP_CONFIG_FILE: &str = "app.json";
pub(crate) const WAKE_SHORTCUT_KEY: &str = "wakeShortcut";
pub(crate) const AUTO_START_KEY: &str = "autoStart";
pub(crate) const MAIN_WINDOW_BOUNDS_KEY: &str = "mainWindowBounds";
pub(crate) const MAIN_WINDOW_FOCUS_MODE_KEY: &str = "mainWindowFocusMode";
pub(crate) const MAIN_WINDOW_MODE_SHORTCUT_KEY: &str = "mainWindowModeShortcut";

// 避免开发版把“开机启动”写到正式版同一个注册表项里（会导致装了 MSI 以后仍然自启 debug exe）。
#[cfg(debug_assertions)]
pub(crate) const AUTO_START_REG_VALUE: &str = "Fast Window-dev";
#[cfg(not(debug_assertions))]
pub(crate) const AUTO_START_REG_VALUE: &str = "Fast Window";

fn main() {
    let launch = match launch_config::init() {
        Ok(config) => config,
        Err(error) => {
            eprintln!("[fast-window] {error}");
            std::process::exit(1);
        }
    };
    launch_config::sanitize_webview_env();
    let early_base_dir = match workspace::init_early_host_base_dir(launch) {
        Ok(dir) => dir,
        Err(error) => {
            eprintln!("[fast-window] {error}");
            std::process::exit(1);
        }
    };
    if let Err(error) = launch_config::prepare_webview_data_dir(early_base_dir.as_deref()) {
        eprintln!("[fast-window] {error}");
        std::process::exit(1);
    }
    let builder = app::builder_base().invoke_handler(tauri::generate_handler![
        get_data_dir,
        get_wallpaper_settings,
        set_wallpaper_settings,
        set_wallpaper_view,
        set_wallpaper_image,
        remove_wallpaper,
        set_active_wallpaper,
        remove_wallpaper_item,
        cycle_wallpaper,
        open_data_root_dir,
        open_data_dir,
        app_installer::get_apps_dir,
        app_installer::open_apps_dir,
        app_installer::pick_app_install_dir,
        app_installer::inspect_installed_app,
        app_installer::inspect_store_app_states,
        app_store_tasks::app_store_task_start,
        app_store_tasks::app_store_task_cancel,
        app_store_tasks::app_store_task_list,
        app_store_tasks::app_store_task_dismiss,
        app_service_info::app_service_info,
        app_service_config::app_service_config_save,
        host_updater::host_update_download_msi,
        host_updater::host_update_install_msi,
        host_update_scheduler::host_update_schedule_configure,
        app_lifecycle::manager::app_launch,
        app_host_shortcuts::app_host_shortcut_list,
        app_lifecycle::manager::app_restart,
        app_lifecycle::manager::app_open_folder,
        app_lifecycle::manager::app_force_stop,
        app_lifecycle::manager::app_stop,
        app_lifecycle::manager::app_status,
        app_lifecycle::manager::app_status_many,
        app_lifecycle::manager::app_icon_data_url,
        host_actions::host_action_run_command,
        cli_control::cli_control_status,
        cli_control::cli_control_set_enabled,
        cli_control::cli_control_set_port,
        cli_control::cli_control_set_token,
        cli_control::cli_control_generate_token,
        cli_control::cli_control_clear_token,
        dev_console::dev_console_open,
        dev_console::dev_console_server_status,
        dev_console::dev_console_port_get,
        dev_console::dev_console_port_set,
        app_registry::app_registry_load,
        app_registry::app_registry_save,
        app_registry::app_registry_add,
        app_registry::app_registry_replace,
        app_registry::app_registry_remove,
        app_registry::app_registry_update,
        app_shortcuts::pause_registered_app_shortcuts,
        app_shortcuts::resume_registered_app_shortcuts,
        open_external_url,
        storage_get,
        storage_set,
        storage_remove,
        host_dialog::host_dialog_pick_app_executable,
        get_wake_shortcut,
        set_wake_shortcut,
        pause_wake_shortcut,
        resume_wake_shortcut,
        get_main_window_focus_mode,
        set_main_window_focus_mode,
        cycle_main_window_focus_mode,
        get_main_window_mode_shortcut,
        set_main_window_mode_shortcut,
        pause_main_window_mode_shortcut,
        resume_main_window_mode_shortcut,
        get_auto_start,
        set_auto_start,
        host_primitives::host_toast,
    ]);
    app::builder_tail(builder)
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| {
            if let tauri::RunEvent::ExitRequested { api, .. } = event {
                if !host_lifecycle::host_shutdown_in_progress(app_handle) {
                    api.prevent_exit();
                    host_lifecycle::request_host_shutdown(app_handle.clone());
                }
            }
        });
}

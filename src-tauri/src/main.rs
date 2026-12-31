#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::sync::atomic::{AtomicU32, Ordering};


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
mod browser_commands;
mod browser_stack;
mod host_shortcuts;
mod plugin_images;
mod plugin_storage;
mod cli_control;
mod clipboard;
mod clipboard_snapshot;
mod clipboard_watch;
mod config_store;
mod core;
mod data_dir_lock;
mod dev_console;
mod dev_profile;
mod host_actions;
mod host_dialog;
mod host_lifecycle;
mod host_primitives;
mod host_update_scheduler;
mod host_updater;
mod http_api;
mod install_fs;
pub(crate) mod json_file;
mod launch_config;
mod local_http;
mod migrations;
mod os_actions;
mod plugin_assets;
mod plugin_files;
mod plugin_files_delete_tree;
mod plugin_uninstall;
mod plugins;
mod process_commands;
mod process_runtime;
mod service_platform;
mod sqlite_gateway;
mod tasks;
mod thumbnails;
mod wake_logic;
mod wallpaper;
mod windowing;
mod workspace;

#[cfg(target_os = "windows")]
mod auto_start;

use crate::clipboard::{
    clipboard_read_image_data_url, clipboard_read_text, clipboard_write_image_data_url,
    clipboard_write_text,
};
use crate::clipboard_watch::{clipboard_watch_get, clipboard_watch_start, clipboard_watch_stop};
pub(crate) use crate::core::{
    is_dir_writable, is_http_url, is_https_url, normalize_zip_name, now_ms, parse_sha256_hex_32,
    rand_u32, to_hex_lower,
};
use crate::plugin_files::{
    plugin_files_copy, plugin_files_delete, plugin_files_list_dir, plugin_files_mkdir,
    plugin_files_read_base64, plugin_files_read_stream, plugin_files_read_stream_cancel,
    plugin_files_read_text, plugin_files_rename, plugin_files_stat, plugin_files_thumbnail,
    plugin_files_write_base64, plugin_files_write_stream_cancel, plugin_files_write_stream_chunk,
    plugin_files_write_stream_close, plugin_files_write_stream_open, plugin_files_write_text,
};
use crate::plugin_files_delete_tree::plugin_files_delete_tree;
use crate::plugins::{
    get_data_dir, get_plugins_dir, install_plugin_files, list_plugins, open_data_dir,
    open_data_root_dir, open_plugins_dir, read_plugin_file,
    read_plugin_file_base64, read_plugins_dir,
};
use crate::sqlite_gateway::{
    plugin_sqlite_batch, plugin_sqlite_close, plugin_sqlite_execute, plugin_sqlite_query,
};
use crate::tasks::{task_cancel, task_create, task_get, task_list};
use crate::wallpaper::{
    cycle_wallpaper, get_plugin_icon_overrides, get_wallpaper_settings,
    remove_plugin_icon_override, remove_wallpaper, remove_wallpaper_item, set_active_wallpaper,
    set_plugin_icon_override, set_wallpaper_image, set_wallpaper_settings, set_wallpaper_view,
};
pub(crate) use browser_commands::*;
pub(crate) use host_shortcuts::*;
pub(crate) use plugin_images::*;
pub(crate) use plugin_storage::*;
pub(crate) use config_store::{read_app_config_map, update_app_config_map};
use http_api::*;
pub(crate) use os_actions::{open_dir_in_file_manager, open_external_uri, open_external_url};
pub(crate) use plugins::{is_safe_id, query_get_param, safe_relative_path};
use windowing::*;
pub(crate) use workspace::{
    app_apps_dir, app_data_dir, app_local_base_dir, app_plugins_dir, ensure_writable_dir,
    resolve_existing_file_in_scope, resolve_plugin_files_root, resolve_plugin_library_dir,
    resolve_plugin_output_dir, resolve_write_path_in_scope,
};

pub(crate) const DEFAULT_WAKE_SHORTCUT: &str = "control+alt+Space";
pub(crate) const APP_STORAGE_ID: &str = "__app";
pub(crate) const APP_CONFIG_FILE: &str = "app.json";
pub(crate) const WAKE_SHORTCUT_KEY: &str = "wakeShortcut";
pub(crate) const AUTO_START_KEY: &str = "autoStart";
pub(crate) const MAIN_WINDOW_BOUNDS_KEY: &str = "mainWindowBounds";
pub(crate) const MAIN_WINDOW_FOCUS_MODE_KEY: &str = "mainWindowFocusMode";
pub(crate) const MAIN_WINDOW_MODE_SHORTCUT_KEY: &str = "mainWindowModeShortcut";
pub(crate) const BROWSER_WINDOW_BOUNDS_KEY: &str = "browserWindowBounds";
pub(crate) const PLUGIN_OUTPUT_DIRS_KEY: &str = "pluginOutputDirs";
pub(crate) const PLUGIN_LIBRARY_DIRS_KEY: &str = "pluginLibraryDirs";
pub(crate) const WEBVIEW_SETTINGS_KEY: &str = "webview";
static HTTP_STREAM_ID_SEQ: AtomicU32 = AtomicU32::new(0);

// 避免开发版把“开机启动”写到正式版同一个注册表项里（会导致装了 MSI 以后仍然自启 debug exe）。
#[cfg(debug_assertions)]
pub(crate) const AUTO_START_REG_VALUE: &str = "Fast Window-dev";
#[cfg(not(debug_assertions))]
pub(crate) const AUTO_START_REG_VALUE: &str = "Fast Window";

pub(crate) const BROWSER_WINDOW_LABEL: &str = "browser";
pub(crate) const BROWSER_BAR_WINDOW_LABEL: &str = "browser_bar";
pub(crate) const WEBVIEW_SETTINGS_UPDATED_EVENT: &str = "fast-window:webview-settings-updated";
pub(crate) const BROWSER_BAR_HEIGHT: f64 = 40.0;
pub(crate) const BROWSER_STACK_TOTAL_HEIGHT: f64 = 605.0;


fn make_http_stream_id() -> String {
    let stamp = now_ms();
    let seq = HTTP_STREAM_ID_SEQ.fetch_add(1, Ordering::Relaxed);
    let rnd = format!("{:08x}", rand_u32(stamp ^ (seq as u64)));
    format!("httpstream-{stamp}-{seq:08x}-{rnd}")
}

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
        get_plugins_dir,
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
        open_plugins_dir,
        list_plugins,
        read_plugin_file,
        read_plugin_file_base64,
        read_plugins_dir,
        install_plugin_files,
        plugin_uninstall::uninstall_plugin,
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
        // v3 稳定 process 命令入口（v2 旧命令仍保留在后面）
        process_commands::process_open_external_url,
        process_commands::process_open_external_uri,
        process_commands::process_open_browser_window,
        process_commands::process_run,
        process_commands::process_spawn,
        process_commands::process_kill,
        process_commands::process_wait,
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
        open_external_uri,
        open_browser_window,
        close_browser_window,
        hide_browser_stack,
        browser_go_back,
        browser_go_forward,
        browser_reload,
        get_webview_settings,
        set_webview_settings,
        browser_video_set_rate,
        browser_video_toggle_preset,
        browser_stack_toggle_fullscreen,
        browser_stack_get_pinned,
        browser_stack_toggle_pinned,
        http_request,
        http_request_base64,
        http_request_stream,
        http_request_stream_cancel,
        gateway_test_channel,
        clipboard_read_text,
        clipboard_write_text,
        clipboard_write_image_data_url,
        clipboard_read_image_data_url,
        clipboard_watch_start,
        clipboard_watch_get,
        clipboard_watch_stop,
        storage_get,
        storage_set,
        storage_remove,
        storage_get_all,
        storage_set_all,
        storage_migrate,
        get_plugin_icon_overrides,
        set_plugin_icon_override,
        remove_plugin_icon_override,
        plugin_get_output_dir,
        plugin_get_library_dir,
        plugin_pick_output_dir,
        plugin_pick_library_dir,
        plugin_pick_dir,
        host_dialog_pick_output_dir,
        host_dialog_pick_library_dir,
        host_dialog_pick_dir,
        host_dialog_pick_app_executable,
        plugin_open_output_dir,
        plugin_open_dir,
        plugin_files_list_dir,
        plugin_files_stat,
        plugin_files_mkdir,
        plugin_files_read_text,
        plugin_files_write_text,
        plugin_files_read_base64,
        plugin_files_read_stream,
        plugin_files_read_stream_cancel,
        plugin_files_thumbnail,
        plugin_files_write_base64,
        plugin_files_write_stream_open,
        plugin_files_write_stream_chunk,
        plugin_files_write_stream_close,
        plugin_files_write_stream_cancel,
        plugin_files_rename,
        plugin_files_copy,
        plugin_files_delete,
        plugin_files_delete_tree,
        plugin_images_write_base64,
        plugin_images_list,
        plugin_images_read,
        plugin_images_delete,
        plugin_pick_images,
        host_dialog_pick_images,
        host_dialog_confirm,
        plugin_sqlite_execute,
        plugin_sqlite_query,
        plugin_sqlite_batch,
        plugin_sqlite_close,
        task_create,
        task_get,
        task_list,
        task_cancel,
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
        // v3 host 原语（稳定入口）
        host_primitives::host_toast,
        host_primitives::host_activate_plugin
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


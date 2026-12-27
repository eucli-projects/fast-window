use crate::cli::{Command, ParseFailure};

use super::{
    expect_empty, next_value, parse_bool, parse_port, resolve_text_input, single_positional,
    usage_err,
};

pub(super) fn parse_store(tail: &[String], json: bool) -> Result<Command, ParseFailure> {
    let Some(sub) = tail.first().map(String::as_str) else {
        return Ok(Command::Help(Some("store".to_string())));
    };
    let rest = &tail[1..];
    match sub {
        "list" => parse_store_list(rest, json),
        "install" => parse_store_install(rest, json),
        "update" => parse_store_update(rest, json),
        "tasks" => {
            expect_empty(rest, "store tasks", json)?;
            Ok(Command::StoreTasks)
        }
        "cancel" => Ok(Command::StoreCancel {
            app_id: single_positional(rest, "store cancel 需要应用 id", json)?,
        }),
        "dismiss" => Ok(Command::StoreDismiss {
            app_id: single_positional(rest, "store dismiss 需要应用 id", json)?,
        }),
        other => Err(usage_err(format!("不认识的 store 子命令「{other}」"), json)),
    }
}

fn parse_store_list(args: &[String], json: bool) -> Result<Command, ParseFailure> {
    let mut outdated_only = false;
    let mut catalog_url: Option<String> = None;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--outdated" => {
                outdated_only = true;
                i += 1;
            }
            "--catalog-url" => {
                catalog_url = Some(next_value(args, i, "--catalog-url", json)?.to_string());
                i += 2;
            }
            other => return Err(usage_err(format!("store list 不支持参数「{other}」"), json)),
        }
    }
    Ok(Command::StoreList {
        outdated_only,
        catalog_url,
    })
}

fn parse_store_install(args: &[String], json: bool) -> Result<Command, ParseFailure> {
    let mut app_id: Option<String> = None;
    let mut install_dir: Option<String> = None;
    let mut catalog_url: Option<String> = None;
    let mut wait = false;
    let mut dry_run = false;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--dir" => {
                install_dir = Some(next_value(args, i, "--dir", json)?.to_string());
                i += 2;
            }
            "--catalog-url" => {
                catalog_url = Some(next_value(args, i, "--catalog-url", json)?.to_string());
                i += 2;
            }
            "--wait" => {
                wait = true;
                i += 1;
            }
            "--dry-run" => {
                dry_run = true;
                i += 1;
            }
            flag if flag.starts_with('-') => {
                return Err(usage_err(format!("store install 不支持参数「{flag}」"), json));
            }
            val => {
                if app_id.is_some() {
                    return Err(usage_err("store install 只接受一个应用 id", json));
                }
                app_id = Some(val.to_string());
                i += 1;
            }
        }
    }
    Ok(Command::StoreInstall {
        app_id: app_id.ok_or_else(|| usage_err("store install 需要商店应用 id", json))?,
        install_dir,
        catalog_url,
        wait,
        dry_run,
    })
}

fn parse_store_update(args: &[String], json: bool) -> Result<Command, ParseFailure> {
    let mut target: Option<String> = None;
    let mut all = false;
    let mut catalog_url: Option<String> = None;
    let mut wait = false;
    let mut dry_run = false;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--all" => {
                all = true;
                i += 1;
            }
            "--catalog-url" => {
                catalog_url = Some(next_value(args, i, "--catalog-url", json)?.to_string());
                i += 2;
            }
            "--wait" => {
                wait = true;
                i += 1;
            }
            "--dry-run" => {
                dry_run = true;
                i += 1;
            }
            flag if flag.starts_with('-') => {
                return Err(usage_err(format!("store update 不支持参数「{flag}」"), json));
            }
            val => {
                if target.is_some() {
                    return Err(usage_err("store update 只接受一个目标应用", json));
                }
                target = Some(val.to_string());
                i += 1;
            }
        }
    }
    if all && target.is_some() {
        return Err(usage_err("store update 中 --all 与具体目标不能同时使用", json));
    }
    if !all && target.is_none() {
        return Err(usage_err("store update 需要目标应用或 --all", json));
    }
    Ok(Command::StoreUpdate {
        target,
        all,
        catalog_url,
        wait,
        dry_run,
    })
}

pub(super) fn parse_service(tail: &[String], json: bool) -> Result<Command, ParseFailure> {
    let Some(sub) = tail.first().map(String::as_str) else {
        return Ok(Command::Help(Some("service".to_string())));
    };
    let rest = &tail[1..];
    match sub {
        "info" => Ok(Command::ServiceInfo {
            target: single_positional(rest, "service info 需要目标应用", json)?,
        }),
        "set" => parse_service_set(rest, json),
        other => Err(usage_err(format!("不认识的 service 子命令「{other}」"), json)),
    }
}

fn parse_service_set(args: &[String], json: bool) -> Result<Command, ParseFailure> {
    let mut target: Option<String> = None;
    let mut port: Option<u16> = None;
    let mut key_inline: Option<String> = None;
    let mut key_file: Option<String> = None;
    let mut dry_run = false;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--port" => {
                let raw = next_value(args, i, "--port", json)?;
                port = Some(parse_port(raw, json)?);
                i += 2;
            }
            "--key" => {
                key_inline = Some(next_value(args, i, "--key", json)?.to_string());
                i += 2;
            }
            "--key-file" => {
                key_file = Some(next_value(args, i, "--key-file", json)?.to_string());
                i += 2;
            }
            "--dry-run" => {
                dry_run = true;
                i += 1;
            }
            flag if flag.starts_with('-') => {
                return Err(usage_err(format!("service set 不支持参数「{flag}」"), json));
            }
            val => {
                if target.is_some() {
                    return Err(usage_err("service set 只接受一个目标应用", json));
                }
                target = Some(val.to_string());
                i += 1;
            }
        }
    }
    let target = target.ok_or_else(|| usage_err("service set 需要目标应用", json))?;
    let key = if key_inline.is_some() || key_file.is_some() {
        Some(resolve_text_input(
            key_inline,
            key_file,
            "service set 的 key 参数冲突",
            json,
        )?)
    } else {
        None
    };
    if port.is_none() && key.is_none() {
        return Err(usage_err(
            "service set 至少需要提供 --port 或 --key/--key-file",
            json,
        ));
    }
    Ok(Command::ServiceSet {
        target,
        port,
        key,
        dry_run,
    })
}

pub(super) fn parse_host(tail: &[String], json: bool) -> Result<Command, ParseFailure> {
    let Some(sub) = tail.first().map(String::as_str) else {
        return Ok(Command::Help(Some("host".to_string())));
    };
    let rest = &tail[1..];
    match sub {
        "info" => {
            expect_empty(rest, "host info", json)?;
            Ok(Command::HostInfo)
        }
        "env" => {
            expect_empty(rest, "host env", json)?;
            Ok(Command::HostEnv)
        }
        "settings" => {
            expect_empty(rest, "host settings", json)?;
            Ok(Command::HostSettings)
        }
        "set" => parse_host_set(rest, json),
        "window" => Ok(Command::HostWindow {
            action: single_positional(
                rest,
                "host window 需要动作：show / hide / toggle / cycle-focus-mode",
                json,
            )?,
        }),
        "toast" => parse_host_toast(rest, json),
        "update" => parse_host_update(rest, json),
        other => Err(usage_err(format!("不认识的 host 子命令「{other}」"), json)),
    }
}

fn parse_host_set(args: &[String], json: bool) -> Result<Command, ParseFailure> {
    let mut wake_shortcut: Option<String> = None;
    let mut focus_mode: Option<String> = None;
    let mut auto_start: Option<bool> = None;
    let mut dry_run = false;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--wake-shortcut" => {
                wake_shortcut = Some(next_value(args, i, "--wake-shortcut", json)?.to_string());
                i += 2;
            }
            "--focus-mode" => {
                focus_mode = Some(next_value(args, i, "--focus-mode", json)?.to_string());
                i += 2;
            }
            "--auto-start" => {
                let raw = next_value(args, i, "--auto-start", json)?;
                auto_start = Some(parse_bool(raw, "--auto-start", json)?);
                i += 2;
            }
            "--dry-run" => {
                dry_run = true;
                i += 1;
            }
            other => return Err(usage_err(format!("host set 不支持参数「{other}」"), json)),
        }
    }
    if wake_shortcut.is_none() && focus_mode.is_none() && auto_start.is_none() {
        return Err(usage_err("host set 至少需要提供一项设置参数", json));
    }
    Ok(Command::HostSet {
        wake_shortcut,
        focus_mode,
        auto_start,
        dry_run,
    })
}

fn parse_host_toast(args: &[String], json: bool) -> Result<Command, ParseFailure> {
    let mut inline: Option<String> = None;
    let mut file: Option<String> = None;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--message-file" => {
                file = Some(next_value(args, i, "--message-file", json)?.to_string());
                i += 2;
            }
            flag if flag.starts_with('-') => {
                return Err(usage_err(format!("host toast 不支持参数「{flag}」"), json));
            }
            val => {
                if inline.is_some() {
                    return Err(usage_err("host toast 只接受一条消息文本", json));
                }
                inline = Some(val.to_string());
                i += 1;
            }
        }
    }
    let message = resolve_text_input(
        inline,
        file,
        "host toast 需要消息文本或 --message-file <路径|->",
        json,
    )?;
    Ok(Command::HostToast { message })
}

fn parse_host_update(args: &[String], json: bool) -> Result<Command, ParseFailure> {
    let Some(sub) = args.first().map(String::as_str) else {
        return Err(usage_err("host update 需要子命令：check / download", json));
    };
    let rest = &args[1..];
    let mut catalog_url: Option<String> = None;
    let mut dry_run = false;
    let mut i = 0;
    while i < rest.len() {
        match rest[i].as_str() {
            "--catalog-url" => {
                catalog_url = Some(next_value(rest, i, "--catalog-url", json)?.to_string());
                i += 2;
            }
            "--dry-run" if sub == "download" => {
                dry_run = true;
                i += 1;
            }
            other => {
                return Err(usage_err(
                    format!("host update {sub} 不支持参数「{other}」"),
                    json,
                ));
            }
        }
    }
    match sub {
        "check" => Ok(Command::HostUpdateCheck { catalog_url }),
        "download" => Ok(Command::HostUpdateDownload {
            catalog_url,
            dry_run,
        }),
        other => Err(usage_err(
            format!("不认识的 host update 子命令「{other}」"),
            json,
        )),
    }
}

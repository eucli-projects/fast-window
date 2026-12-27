use crate::cli::{AppUpdateFields, Command, ParseFailure};

use super::{
    expect_empty, next_value, parse_bool, parse_i64, parse_legacy_action, parse_u64,
    single_positional, usage_err,
};

pub(super) fn parse_app(tail: &[String], json: bool) -> Result<Command, ParseFailure> {
    let Some(sub) = tail.first().map(String::as_str) else {
        return Ok(Command::Help(Some("app".to_string())));
    };
    let rest = &tail[1..];
    match sub {
        "list" => {
            expect_empty(rest, "app list", json)?;
            Ok(Command::Apps)
        }
        "get" => Ok(Command::AppGet {
            target: single_positional(rest, "app get 需要应用名称或 id", json)?,
        }),
        "register" => parse_app_register(rest, json),
        "unregister" => parse_app_unregister(rest, json),
        "update" => parse_app_update(rest, json),
        "shortcut" => parse_app_shortcut(rest, json),
        "start" | "stop" | "kill" | "restart" | "status" | "info" | "folder" => {
            parse_legacy_action(sub, rest, json)
        }
        other => Err(usage_err(format!("不认识的 app 子命令「{other}」"), json)),
    }
}

pub(super) fn parse_app_register(args: &[String], json: bool) -> Result<Command, ParseFailure> {
    let mut path: Option<String> = None;
    let mut dry_run = false;
    for arg in args {
        match arg.as_str() {
            "--dry-run" => dry_run = true,
            flag if flag.starts_with('-') => {
                return Err(usage_err(format!("register 不支持参数「{flag}」"), json));
            }
            val => {
                if path.is_some() {
                    return Err(usage_err("register 只接受一个可执行文件路径", json));
                }
                path = Some(val.to_string());
            }
        }
    }
    let path = path.ok_or_else(|| usage_err("register 需要应用的可执行文件路径", json))?;
    Ok(Command::AppRegister { path, dry_run })
}

fn parse_app_unregister(args: &[String], json: bool) -> Result<Command, ParseFailure> {
    let mut target: Option<String> = None;
    let mut stop_first = false;
    let mut dry_run = false;
    for arg in args {
        match arg.as_str() {
            "--stop" => stop_first = true,
            "--dry-run" => dry_run = true,
            flag if flag.starts_with('-') => {
                return Err(usage_err(format!("app unregister 不支持参数「{flag}」"), json));
            }
            val => {
                if target.is_some() {
                    return Err(usage_err("app unregister 只接受一个目标应用", json));
                }
                target = Some(val.to_string());
            }
        }
    }
    let target = target.ok_or_else(|| usage_err("app unregister 需要目标应用", json))?;
    Ok(Command::AppUnregister {
        target,
        stop_first,
        dry_run,
    })
}

fn parse_app_update(args: &[String], json: bool) -> Result<Command, ParseFailure> {
    let mut target: Option<String> = None;
    let mut patch_inline: Option<String> = None;
    let mut patch_file: Option<String> = None;
    let mut fields = AppUpdateFields::default();
    let mut dry_run = false;
    let mut i = 0;

    while i < args.len() {
        let arg = args[i].as_str();
        match arg {
            "--dry-run" => {
                dry_run = true;
                i += 1;
            }
            "--name" => {
                fields.name = Some(next_value(args, i, "--name", json)?.to_string());
                i += 2;
            }
            "--path" => {
                fields.path = Some(next_value(args, i, "--path", json)?.to_string());
                i += 2;
            }
            "--icon" => {
                fields.icon = Some(next_value(args, i, "--icon", json)?.to_string());
                i += 2;
            }
            "--display-mode" => {
                fields.display_mode = Some(next_value(args, i, "--display-mode", json)?.to_string());
                i += 2;
            }
            "--hotkey" => {
                fields.hotkey = Some(Some(next_value(args, i, "--hotkey", json)?.to_string()));
                i += 2;
            }
            "--clear-hotkey" => {
                fields.hotkey = Some(None);
                i += 1;
            }
            "--hotkey-behavior" => {
                fields.hotkey_launch_behavior = Some(Some(
                    next_value(args, i, "--hotkey-behavior", json)?.to_string(),
                ));
                i += 2;
            }
            "--clear-hotkey-behavior" => {
                fields.hotkey_launch_behavior = Some(None);
                i += 1;
            }
            "--auto-start" => {
                let raw = next_value(args, i, "--auto-start", json)?;
                fields.auto_start = Some(parse_bool(raw, "--auto-start", json)?);
                i += 2;
            }
            "--window-x" => {
                let raw = next_value(args, i, "--window-x", json)?;
                fields.window_x = Some(parse_i64(raw, "--window-x", json)?);
                i += 2;
            }
            "--window-y" => {
                let raw = next_value(args, i, "--window-y", json)?;
                fields.window_y = Some(parse_i64(raw, "--window-y", json)?);
                i += 2;
            }
            "--window-width" => {
                let raw = next_value(args, i, "--window-width", json)?;
                fields.window_width = Some(parse_u64(raw, "--window-width", json)?);
                i += 2;
            }
            "--window-height" => {
                let raw = next_value(args, i, "--window-height", json)?;
                fields.window_height = Some(parse_u64(raw, "--window-height", json)?);
                i += 2;
            }
            "--patch" => {
                patch_inline = Some(next_value(args, i, "--patch", json)?.to_string());
                i += 2;
            }
            "--patch-file" => {
                patch_file = Some(next_value(args, i, "--patch-file", json)?.to_string());
                i += 2;
            }
            flag if flag.starts_with('-') => {
                return Err(usage_err(format!("app update 不支持参数「{flag}」"), json));
            }
            val => {
                if target.is_some() {
                    return Err(usage_err("app update 只接受一个目标应用", json));
                }
                target = Some(val.to_string());
                i += 1;
            }
        }
    }

    if patch_inline.is_some() && patch_file.is_some() {
        return Err(usage_err("--patch 与 --patch-file 不能同时使用", json));
    }
    let target = target.ok_or_else(|| usage_err("app update 需要目标应用", json))?;
    if patch_inline.is_none() && patch_file.is_none() && fields.is_empty() {
        return Err(usage_err(
            "app update 至少需要指定一项修改参数或 --patch/--patch-file",
            json,
        ));
    }

    Ok(Command::AppUpdate {
        target,
        patch_inline,
        patch_file,
        fields,
        dry_run,
    })
}

fn parse_app_shortcut(args: &[String], json: bool) -> Result<Command, ParseFailure> {
    let Some(sub) = args.first().map(String::as_str) else {
        return Err(usage_err("app shortcut 需要子命令：list / set / remove", json));
    };
    let rest = &args[1..];
    match sub {
        "list" => parse_shortcut_list(rest, json),
        "set" => parse_shortcut_set(rest, json),
        "remove" => parse_shortcut_remove(rest, json),
        other => Err(usage_err(format!("不认识的 app shortcut 子命令「{other}」"), json)),
    }
}

fn parse_shortcut_list(args: &[String], json: bool) -> Result<Command, ParseFailure> {
    let mut target: Option<String> = None;
    let mut live = false;
    let mut wake = false;
    for arg in args {
        match arg.as_str() {
            "--live" => live = true,
            "--wake" => {
                live = true;
                wake = true;
            }
            flag if flag.starts_with('-') => {
                return Err(usage_err(
                    format!("app shortcut list 不支持参数「{flag}」"),
                    json,
                ));
            }
            val => {
                if target.is_some() {
                    return Err(usage_err("app shortcut list 只接受一个目标应用", json));
                }
                target = Some(val.to_string());
            }
        }
    }
    let target = target.ok_or_else(|| usage_err("app shortcut list 需要目标应用", json))?;
    Ok(Command::AppShortcutList { target, live, wake })
}

fn parse_shortcut_set(args: &[String], json: bool) -> Result<Command, ParseFailure> {
    let mut target: Option<String> = None;
    let mut id: Option<String> = None;
    let mut title: Option<String> = None;
    let mut hotkey: Option<String> = None;
    let mut icon: Option<String> = None;
    let mut dry_run = false;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--id" => {
                id = Some(next_value(args, i, "--id", json)?.to_string());
                i += 2;
            }
            "--title" => {
                title = Some(next_value(args, i, "--title", json)?.to_string());
                i += 2;
            }
            "--hotkey" => {
                hotkey = Some(next_value(args, i, "--hotkey", json)?.to_string());
                i += 2;
            }
            "--icon" => {
                icon = Some(next_value(args, i, "--icon", json)?.to_string());
                i += 2;
            }
            "--dry-run" => {
                dry_run = true;
                i += 1;
            }
            flag if flag.starts_with('-') => {
                return Err(usage_err(format!("app shortcut set 不支持参数「{flag}」"), json));
            }
            val => {
                if target.is_some() {
                    return Err(usage_err("app shortcut set 只接受一个目标应用", json));
                }
                target = Some(val.to_string());
                i += 1;
            }
        }
    }
    Ok(Command::AppShortcutSet {
        target: target.ok_or_else(|| usage_err("app shortcut set 需要目标应用", json))?,
        id: id.ok_or_else(|| usage_err("app shortcut set 需要 --id", json))?,
        title: title.ok_or_else(|| usage_err("app shortcut set 需要 --title", json))?,
        hotkey,
        icon,
        dry_run,
    })
}

fn parse_shortcut_remove(args: &[String], json: bool) -> Result<Command, ParseFailure> {
    let mut target: Option<String> = None;
    let mut shortcut_id: Option<String> = None;
    let mut dry_run = false;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--id" => {
                shortcut_id = Some(next_value(args, i, "--id", json)?.to_string());
                i += 2;
            }
            "--dry-run" => {
                dry_run = true;
                i += 1;
            }
            flag if flag.starts_with('-') => {
                return Err(usage_err(
                    format!("app shortcut remove 不支持参数「{flag}」"),
                    json,
                ));
            }
            val => {
                if target.is_some() {
                    return Err(usage_err("app shortcut remove 只接受一个目标应用", json));
                }
                target = Some(val.to_string());
                i += 1;
            }
        }
    }
    Ok(Command::AppShortcutRemove {
        target: target.ok_or_else(|| usage_err("app shortcut remove 需要目标应用", json))?,
        shortcut_id: shortcut_id.ok_or_else(|| usage_err("app shortcut remove 需要 --id", json))?,
        dry_run,
    })
}

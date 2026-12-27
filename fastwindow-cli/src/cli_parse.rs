//! FastWindow CLI (`fwin`) 命令行参数解析器。
//!
//! 职责单一：先提取全局选项（任意位置有效），再按命令组分发到专注子解析模块，
//! 保持低认知复杂度与清晰错误提示。

use std::path::PathBuf;

use crate::cli::{Command, GlobalOptions, Invocation, ParseFailure, TextInput};
use crate::config::MIN_PORT;
use crate::exit_code;

mod app;
mod domains;
mod help;

pub use help::help_text;

const LEGACY_ACTIONS: [&str; 7] = [
    "stop",
    "kill",
    "start",
    "restart",
    "status",
    "folder",
    "info",
];

struct ExtractedArgs {
    global: GlobalOptions,
    rest: Vec<String>,
    help_requested: bool,
    version_requested: bool,
}

pub fn parse(args: &[String]) -> Result<Invocation, ParseFailure> {
    let extracted = extract_global_options(args)?;
    let global = extracted.global;

    if extracted.version_requested {
        return Ok(Invocation {
            command: Command::Version,
            global,
        });
    }
    if extracted.help_requested {
        let topic = extracted.rest.first().cloned();
        return Ok(Invocation {
            command: Command::Help(topic),
            global,
        });
    }
    let Some(head) = extracted.rest.first().map(String::as_str) else {
        return Ok(Invocation {
            command: Command::Help(None),
            global,
        });
    };

    let command = dispatch_command(head, &extracted.rest[1..], global.json)?;
    Ok(Invocation { command, global })
}

fn extract_global_options(args: &[String]) -> Result<ExtractedArgs, ParseFailure> {
    let json_present = args.iter().any(|a| a == "--json");
    let mut global = GlobalOptions {
        json: json_present,
        ..GlobalOptions::default()
    };
    let mut rest = Vec::with_capacity(args.len());
    let mut help_requested = false;
    let mut version_requested = false;
    let mut i = 0;

    while i < args.len() {
        let arg = args[i].as_str();
        match arg {
            "--json" => {
                global.json = true;
                i += 1;
            }
            "-h" | "--help" => {
                help_requested = true;
                i += 1;
            }
            "-V" | "--version" => {
                version_requested = true;
                i += 1;
            }
            "--port" => {
                let raw = next_value(args, i, "--port", json_present)?;
                if is_subcommand_port(&rest) {
                    rest.push(args[i].clone());
                    rest.push(raw.to_string());
                } else {
                    global.endpoint.port = Some(parse_port(raw, json_present)?);
                }
                i += 2;
            }
            "--host" => {
                let raw = next_value(args, i, "--host", json_present)?;
                global.endpoint.host = Some(raw.to_string());
                i += 2;
            }
            "--token" => {
                let raw = next_value(args, i, "--token", json_present)?;
                global.endpoint.token = Some(raw.to_string());
                i += 2;
            }
            "--config" => {
                let raw = next_value(args, i, "--config", json_present)?;
                if raw.trim().is_empty() {
                    return Err(usage_err("--config 路径不能为空", json_present));
                }
                global.config_path = Some(PathBuf::from(raw));
                i += 2;
            }
            "--timeout-ms" => {
                let raw = next_value(args, i, "--timeout-ms", json_present)?;
                let ms: u64 = raw
                    .trim()
                    .parse()
                    .ok()
                    .filter(|v| *v > 0)
                    .ok_or_else(|| usage_err("--timeout-ms 必须是正整数毫秒", json_present))?;
                global.endpoint.timeout_ms = Some(ms);
                i += 2;
            }
            _ => {
                rest.push(args[i].clone());
                i += 1;
            }
        }
    }

    Ok(ExtractedArgs {
        global,
        rest,
        help_requested,
        version_requested,
    })
}

/// `fwin service set <app> --port <p>` 中的 `--port` 是子命令业务参数而非宿主连接端口。
fn is_subcommand_port(prior: &[String]) -> bool {
    prior.len() >= 2
        && prior[0] == "service"
        && prior[1] == "set"
        && !prior.iter().any(|item| item == "--port")
}

fn dispatch_command(head: &str, tail: &[String], json: bool) -> Result<Command, ParseFailure> {
    match head {
        "help" => Ok(Command::Help(tail.first().cloned())),
        "version" => {
            expect_empty(tail, "version", json)?;
            Ok(Command::Version)
        }
        "ping" | "health" => {
            expect_empty(tail, head, json)?;
            Ok(Command::Health)
        }
        "guide" => parse_guide(tail, json),
        "apps" | "list" => {
            expect_empty(tail, head, json)?;
            Ok(Command::Apps)
        }
        "env" => {
            expect_empty(tail, "env", json)?;
            Ok(Command::HostEnv)
        }
        "register" => app::parse_app_register(tail, json),
        "config" => parse_config(tail, json),
        "app" => app::parse_app(tail, json),
        "store" => domains::parse_store(tail, json),
        "service" => domains::parse_service(tail, json),
        "host" => domains::parse_host(tail, json),
        action if LEGACY_ACTIONS.contains(&action) => parse_legacy_action(action, tail, json),
        other if other.starts_with('-') => Err(usage_err(format!("不认识的参数「{other}」"), json)),
        other => Err(usage_err(
            format!("不认识的命令「{other}」，请运行 fwin --help 查看命令清单"),
            json,
        )),
    }
}

fn parse_guide(tail: &[String], json: bool) -> Result<Command, ParseFailure> {
    if tail.len() > 1 {
        return Err(usage_err("guide 最多接受一个主题名，例如 fwin guide ai", json));
    }
    if let Some(arg) = tail.first() {
        if arg.starts_with('-') {
            return Err(usage_err(format!("guide 不支持参数「{arg}」"), json));
        }
    }
    Ok(Command::Guide {
        topic: tail.first().cloned(),
    })
}

pub(super) fn parse_legacy_action(
    action: &str,
    tail: &[String],
    json: bool,
) -> Result<Command, ParseFailure> {
    if tail.len() > 1 {
        return Err(usage_err(format!("{action} 最多接受一个目标参数"), json));
    }
    let target = tail.first().cloned().unwrap_or_default();
    if target.starts_with('-') && target != "--all" {
        return Err(usage_err(format!("不认识的参数「{target}」"), json));
    }
    Ok(Command::Action {
        action: map_host_action(action).to_string(),
        target,
        label: action.to_string(),
    })
}

fn map_host_action(action: &str) -> &'static str {
    match action {
        "kill" => "forceStop",
        "stop" => "stop",
        "start" => "start",
        "restart" => "restart",
        "status" => "status",
        "folder" => "folder",
        "info" => "info",
        _ => "status",
    }
}

fn parse_config(tail: &[String], json: bool) -> Result<Command, ParseFailure> {
    let sub = tail.first().map(String::as_str).unwrap_or("show");
    match sub {
        "show" => {
            expect_empty(tail.get(1..).unwrap_or(&[]), "config show", json)?;
            Ok(Command::ConfigShow)
        }
        "set-port" => {
            let raw = tail
                .get(1)
                .ok_or_else(|| usage_err("config set-port 需要端口号", json))?;
            expect_empty(tail.get(2..).unwrap_or(&[]), "config set-port", json)?;
            Ok(Command::ConfigSetPort {
                port: parse_port(raw, json)?,
            })
        }
        "set-host" => {
            let host = tail
                .get(1)
                .ok_or_else(|| usage_err("config set-host 需要 IP 地址", json))?
                .clone();
            expect_empty(tail.get(2..).unwrap_or(&[]), "config set-host", json)?;
            Ok(Command::ConfigSetHost { host })
        }
        "set-token" => parse_config_set_token(tail.get(1..).unwrap_or(&[]), json),
        "clear-token" => {
            expect_empty(tail.get(1..).unwrap_or(&[]), "config clear-token", json)?;
            Ok(Command::ConfigClearToken)
        }
        "reset" => {
            expect_empty(tail.get(1..).unwrap_or(&[]), "config reset", json)?;
            Ok(Command::ConfigReset)
        }
        other => Err(usage_err(
            format!("不认识的 config 子命令「{other}」，可用：show / set-port / set-host / set-token / clear-token / reset"),
            json,
        )),
    }
}

fn parse_config_set_token(args: &[String], json: bool) -> Result<Command, ParseFailure> {
    let mut file: Option<String> = None;
    let mut inline: Option<String> = None;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--token-file" => {
                file = Some(next_value(args, i, "--token-file", json)?.to_string());
                i += 2;
            }
            flag if flag.starts_with('-') => {
                return Err(usage_err(
                    format!("config set-token 不支持参数「{flag}」"),
                    json,
                ));
            }
            val => {
                if inline.is_some() {
                    return Err(usage_err("config set-token 只能提供一个令牌值", json));
                }
                inline = Some(val.to_string());
                i += 1;
            }
        }
    }
    let input = resolve_text_input(
        inline,
        file,
        "config set-token 需要令牌或 --token-file <路径|->",
        json,
    )?;
    Ok(Command::ConfigSetToken { input })
}

pub(super) fn resolve_text_input(
    inline: Option<String>,
    file: Option<String>,
    missing_msg: &str,
    json: bool,
) -> Result<TextInput, ParseFailure> {
    match (inline, file) {
        (Some(_), Some(_)) => Err(usage_err("行内参数与文件参数不能同时使用", json)),
        (Some(val), None) => Ok(TextInput::Inline(val)),
        (None, Some(path)) => Ok(TextInput::File(path)),
        (None, None) => Err(usage_err(missing_msg, json)),
    }
}

pub(super) fn single_positional(
    args: &[String],
    missing_msg: &str,
    json: bool,
) -> Result<String, ParseFailure> {
    if args.is_empty() {
        return Err(usage_err(missing_msg, json));
    }
    if args.len() > 1 {
        return Err(usage_err(format!("多余的参数「{}」", args[1]), json));
    }
    if args[0].starts_with('-') {
        return Err(usage_err(format!("不认识的参数「{}」", args[0]), json));
    }
    Ok(args[0].clone())
}

pub(super) fn expect_empty(args: &[String], cmd: &str, json: bool) -> Result<(), ParseFailure> {
    if let Some(extra) = args.first() {
        return Err(usage_err(format!("{cmd} 不接受额外参数「{extra}」"), json));
    }
    Ok(())
}

pub(super) fn next_value<'a>(
    args: &'a [String],
    index: usize,
    flag: &str,
    json: bool,
) -> Result<&'a str, ParseFailure> {
    args.get(index + 1)
        .map(String::as_str)
        .ok_or_else(|| usage_err(format!("{flag} 后面需要参数值"), json))
}

pub(super) fn parse_port(raw: &str, json: bool) -> Result<u16, ParseFailure> {
    let port: u16 = raw
        .trim()
        .parse()
        .map_err(|_| usage_err(format!("「{raw}」不是合法端口号"), json))?;
    if port < MIN_PORT {
        return Err(usage_err(
            format!("端口 {port} 不可用：控制服务端口必须不小于 {MIN_PORT}"),
            json,
        ));
    }
    Ok(port)
}

pub(super) fn parse_bool(raw: &str, flag: &str, json: bool) -> Result<bool, ParseFailure> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "true" | "1" | "on" | "yes" => Ok(true),
        "false" | "0" | "off" | "no" => Ok(false),
        _ => Err(usage_err(
            format!("{flag} 需要布尔值（true/false），收到「{raw}」"),
            json,
        )),
    }
}

pub(super) fn parse_i64(raw: &str, flag: &str, json: bool) -> Result<i64, ParseFailure> {
    raw.trim()
        .parse::<i64>()
        .map_err(|_| usage_err(format!("{flag} 需要整数，收到「{raw}」"), json))
}

pub(super) fn parse_u64(raw: &str, flag: &str, json: bool) -> Result<u64, ParseFailure> {
    raw.trim()
        .parse::<u64>()
        .map_err(|_| usage_err(format!("{flag} 需要非负整数，收到「{raw}」"), json))
}

pub(super) fn usage_err(message: impl Into<String>, json: bool) -> ParseFailure {
    ParseFailure {
        message: message.into(),
        code: "INVALID_ARGUMENT",
        exit_code: exit_code::USAGE_ERROR,
        json,
    }
}

use serde_json::{json, Value};
use std::fmt;
use std::io::{ErrorKind, Read, Write};
use std::net::{Shutdown, TcpStream, ToSocketAddrs};
use std::time::{Duration, Instant};

use crate::service_platform::connect::{ProviderControlFailure, ProviderControlReply};

/// 建连超时：快速发现目标进程未启动或端口不可达。
const CONNECT_TIMEOUT: Duration = Duration::from_secs(2);
/// 写入请求超时：请求体只在本机回环上传输。
const WRITE_TIMEOUT: Duration = Duration::from_secs(5);
/// 控制面（窗口控制与宿主快捷命令声明）的短读取超时。
const CONTROL_READ_TIMEOUT: Duration = Duration::from_secs(5);
/// 等待下游响应时的轮询粒度：每个 tick 检查截止时间与进程存活。
const POLL_INTERVAL: Duration = Duration::from_millis(50);
/// HTTP 响应头（及 chunked trailer）大小上限。
const MAX_RESPONSE_HEADER_BYTES: usize = 64 * 1024;
/// HTTP 响应体大小上限。
const MAX_RESPONSE_BODY_BYTES: usize = 4 * 1024 * 1024;
/// 单个 chunk 大小行长度上限。
const MAX_CHUNK_LINE_BYTES: usize = 8 * 1024;

#[derive(Clone, Debug)]
pub(crate) struct AppControlEndpoint {
    pub(crate) url: String,
    pub(crate) token: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ControlChannelStage {
    Connect,
    Write,
    Read,
}

impl ControlChannelStage {
    pub(crate) fn label(self) -> &'static str {
        match self {
            Self::Connect => "建连",
            Self::Write => "写入请求",
            Self::Read => "等待目标应用响应",
        }
    }
}

#[derive(Debug)]
pub(crate) enum ControlChannelError {
    Connect {
        message: String,
    },
    Timeout {
        stage: ControlChannelStage,
        waited_ms: u64,
    },
    HttpStatus {
        status_line: String,
        detail: Option<String>,
    },
    Protocol(String),
}

impl fmt::Display for ControlChannelError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Connect { message } => write!(formatter, "连接应用控制通道失败: {message}"),
            Self::Timeout { stage, waited_ms } => write!(
                formatter,
                "应用控制通道{}超时（已等待 {} ms）",
                stage.label(),
                waited_ms
            ),
            Self::HttpStatus {
                status_line,
                detail: Some(detail),
            } => write!(formatter, "应用控制指令失败（{status_line}）: {detail}"),
            Self::HttpStatus {
                status_line,
                detail: None,
            } => write!(formatter, "应用控制指令失败: {status_line}"),
            Self::Protocol(message) => formatter.write_str(message),
        }
    }
}

/// 控制面短超时入口：服务窗口控制（show / hide / toggle / close）与宿主快捷命令读取。
pub(crate) fn send_control_json(
    endpoint: AppControlEndpoint,
    body_value: Value,
) -> Result<Value, String> {
    let started = Instant::now();
    let deadline = started + CONTROL_READ_TIMEOUT;
    let addr = extract_http_addr(&endpoint.url)
        .map_err(|msg| ControlChannelError::Protocol(msg).to_string())?;

    let mut stream = connect_with_timeout(addr, CONNECT_TIMEOUT)
        .map_err(|error| connect_error(error, started).to_string())?;
    configure_timeouts(&stream, WRITE_TIMEOUT, POLL_INTERVAL).map_err(|e| e.to_string())?;

    let request = build_control_request(addr, &endpoint.token, &body_value);
    if let Err(error) = stream.write_all(request.as_bytes()) {
        return Err(write_error(error, started).to_string());
    }

    let response = read_http_response_until(&mut stream, deadline, || true)
        .map_err(|error| match error {
            ReadOutcome::Timeout => ControlChannelError::Timeout {
                stage: ControlChannelStage::Read,
                waited_ms: elapsed_ms(started),
            }
            .to_string(),
            ReadOutcome::InstanceChanged => "目标应用进程已切换".to_string(),
            ReadOutcome::InvalidProtocol(reason) => {
                ControlChannelError::Protocol(format!("应用控制 HTTP 响应不合法: {reason}"))
                    .to_string()
            }
            ReadOutcome::Io(io_err) => {
                ControlChannelError::Protocol(format!("读取应用控制响应失败: {io_err}")).to_string()
            }
        })?;

    parse_control_response(&response).map_err(|error| error.to_string())
}

/// 向提供方控制通道发送单次 `getServiceConnection` 请求：
/// 严格执行总时长上限（默认 3 秒），零重试，进程退出或切换时立即中止并丢弃响应。
pub(crate) fn request_service_connection<F>(
    endpoint: &AppControlEndpoint,
    protocol: &str,
    version: &str,
    timeout: Duration,
    is_instance_still_current: F,
) -> Result<ProviderControlReply, ProviderControlFailure>
where
    F: Fn() -> bool,
{
    if !is_instance_still_current() {
        return Err(ProviderControlFailure::InstanceChanged);
    }

    let started = Instant::now();
    let deadline = started + timeout;
    let addr = extract_http_addr(&endpoint.url)
        .map_err(|_| ProviderControlFailure::InvalidProtocol)?;

    let connect_budget = remaining_duration(deadline).min(CONNECT_TIMEOUT);
    if connect_budget.is_zero() {
        return Err(ProviderControlFailure::Timeout);
    }
    let mut stream = connect_with_timeout(addr, connect_budget).map_err(|error| {
        if !is_instance_still_current() {
            ProviderControlFailure::InstanceChanged
        } else if is_poll_timeout(&error) || Instant::now() >= deadline {
            ProviderControlFailure::Timeout
        } else {
            ProviderControlFailure::ConnectFailed
        }
    })?;

    if !is_instance_still_current() {
        let _ = stream.shutdown(Shutdown::Both);
        return Err(ProviderControlFailure::InstanceChanged);
    }

    let write_budget = remaining_duration(deadline);
    if write_budget.is_zero() {
        let _ = stream.shutdown(Shutdown::Both);
        return Err(ProviderControlFailure::Timeout);
    }
    configure_timeouts(&stream, write_budget, POLL_INTERVAL)
        .map_err(|_| ProviderControlFailure::InvalidProtocol)?;

    let body = json!({
        "action": "getServiceConnection",
        "protocol": protocol,
        "version": version,
    });
    let request = build_control_request(addr, &endpoint.token, &body);
    if let Err(error) = stream.write_all(request.as_bytes()) {
        let _ = stream.shutdown(Shutdown::Both);
        if !is_instance_still_current() {
            return Err(ProviderControlFailure::InstanceChanged);
        }
        if is_poll_timeout(&error) || Instant::now() >= deadline {
            return Err(ProviderControlFailure::Timeout);
        }
        return Err(ProviderControlFailure::InvalidProtocol);
    }

    let response = read_http_response_until(&mut stream, deadline, &is_instance_still_current)
        .map_err(|outcome| match outcome {
            ReadOutcome::Timeout => ProviderControlFailure::Timeout,
            ReadOutcome::InstanceChanged => ProviderControlFailure::InstanceChanged,
            ReadOutcome::InvalidProtocol(_) | ReadOutcome::Io(_) => {
                ProviderControlFailure::InvalidProtocol
            }
        })?;

    if !is_instance_still_current() {
        return Err(ProviderControlFailure::InstanceChanged);
    }

    Ok(ProviderControlReply {
        status: response.status_code,
        body: response.body,
    })
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ParsedHttpResponse {
    status_line: String,
    status_code: u16,
    body: Vec<u8>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum BodyFraming {
    Empty,
    ContentLength(usize),
    Chunked,
    CloseDelimited,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum HttpParseProgress {
    NeedMore { framing: Option<BodyFraming> },
    Complete(ParsedHttpResponse),
    Invalid(&'static str),
}

enum ChunkParseProgress {
    NeedMore,
    Complete(Vec<u8>),
    Invalid(&'static str),
}

enum ReadOutcome {
    Timeout,
    InstanceChanged,
    InvalidProtocol(&'static str),
    Io(std::io::Error),
}

fn read_http_response_until<F>(
    stream: &mut TcpStream,
    deadline: Instant,
    is_instance_still_current: F,
) -> Result<ParsedHttpResponse, ReadOutcome>
where
    F: Fn() -> bool,
{
    let mut response = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        if !is_instance_still_current() {
            let _ = stream.shutdown(Shutdown::Both);
            return Err(ReadOutcome::InstanceChanged);
        }
        if Instant::now() >= deadline {
            let _ = stream.shutdown(Shutdown::Both);
            return Err(ReadOutcome::Timeout);
        }

        match stream.read(&mut chunk) {
            Ok(0) => {
                let _ = stream.shutdown(Shutdown::Both);
                return finalize_response_on_eof(&response).map_err(ReadOutcome::InvalidProtocol);
            }
            Ok(read) => {
                response.extend_from_slice(&chunk[..read]);
                match try_parse_http_response(&response) {
                    HttpParseProgress::Complete(parsed) => {
                        let _ = stream.shutdown(Shutdown::Both);
                        return Ok(parsed);
                    }
                    HttpParseProgress::Invalid(reason) => {
                        let _ = stream.shutdown(Shutdown::Both);
                        return Err(ReadOutcome::InvalidProtocol(reason));
                    }
                    HttpParseProgress::NeedMore { .. } => {}
                }
            }
            Err(error) if is_poll_timeout(&error) => continue,
            Err(error) => return Err(ReadOutcome::Io(error)),
        }
    }
}

fn configure_timeouts(
    stream: &TcpStream,
    write_timeout: Duration,
    read_poll: Duration,
) -> Result<(), ControlChannelError> {
    stream
        .set_write_timeout(Some(write_timeout))
        .map_err(|error| {
            ControlChannelError::Protocol(format!("设置应用控制写入超时失败: {error}"))
        })?;
    stream
        .set_read_timeout(Some(read_poll))
        .map_err(|error| {
            ControlChannelError::Protocol(format!("设置应用控制读取轮询超时失败: {error}"))
        })?;
    Ok(())
}

fn extract_http_addr(raw_url: &str) -> Result<&str, String> {
    raw_url
        .trim()
        .trim_end_matches('/')
        .strip_prefix("http://")
        .ok_or_else(|| "应用控制地址不支持".to_string())
}

fn remaining_duration(deadline: Instant) -> Duration {
    deadline.saturating_duration_since(Instant::now())
}

fn build_control_request(addr: &str, token: &str, body_value: &Value) -> String {
    let body = body_value.to_string();
    format!(
        "POST /control HTTP/1.1\r\nHost: {addr}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nX-FW-Control-Token: {token}\r\nConnection: close\r\n\r\n{body}",
        body.len(),
    )
}

fn connect_with_timeout(addr: &str, timeout: Duration) -> std::io::Result<TcpStream> {
    let mut last_error = None;
    let socket_addrs = addr.to_socket_addrs().map_err(|error| {
        std::io::Error::new(
            ErrorKind::InvalidInput,
            format!("解析应用控制地址失败: {error}"),
        )
    })?;
    for socket_addr in socket_addrs {
        match TcpStream::connect_timeout(&socket_addr, timeout) {
            Ok(stream) => return Ok(stream),
            Err(error) => last_error = Some(error),
        }
    }
    Err(last_error.unwrap_or_else(|| {
        std::io::Error::new(ErrorKind::NotFound, "目标地址无可用套接字")
    }))
}

fn connect_error(error: std::io::Error, started: Instant) -> ControlChannelError {
    if is_poll_timeout(&error) {
        return ControlChannelError::Timeout {
            stage: ControlChannelStage::Connect,
            waited_ms: elapsed_ms(started),
        };
    }
    ControlChannelError::Connect {
        message: error.to_string(),
    }
}

fn is_poll_timeout(error: &std::io::Error) -> bool {
    matches!(error.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut)
}

fn write_error(error: std::io::Error, started: Instant) -> ControlChannelError {
    if is_poll_timeout(&error) {
        return ControlChannelError::Timeout {
            stage: ControlChannelStage::Write,
            waited_ms: elapsed_ms(started),
        };
    }
    ControlChannelError::Protocol(format!("发送应用控制指令失败: {error}"))
}

fn elapsed_ms(started: Instant) -> u64 {
    started.elapsed().as_millis().min(u64::MAX as u128) as u64
}

fn try_parse_http_response(buf: &[u8]) -> HttpParseProgress {
    let Some(split_pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") else {
        return if buf.len() > MAX_RESPONSE_HEADER_BYTES {
            HttpParseProgress::Invalid("HTTP 响应头超过大小上限")
        } else {
            HttpParseProgress::NeedMore { framing: None }
        };
    };
    if split_pos > MAX_RESPONSE_HEADER_BYTES {
        return HttpParseProgress::Invalid("HTTP 响应头超过大小上限");
    }

    let (status_line, status_code, framing) = match parse_response_head(&buf[..split_pos]) {
        Ok(parsed) => parsed,
        Err(reason) => return HttpParseProgress::Invalid(reason),
    };
    let body_bytes = &buf[split_pos + 4..];

    match framing {
        BodyFraming::Empty => HttpParseProgress::Complete(ParsedHttpResponse {
            status_line,
            status_code,
            body: Vec::new(),
        }),
        BodyFraming::ContentLength(expected) => {
            if body_bytes.len() < expected {
                HttpParseProgress::NeedMore {
                    framing: Some(framing),
                }
            } else {
                HttpParseProgress::Complete(ParsedHttpResponse {
                    status_line,
                    status_code,
                    body: body_bytes[..expected].to_vec(),
                })
            }
        }
        BodyFraming::Chunked => {
            match parse_chunked_body_incremental(body_bytes, MAX_RESPONSE_BODY_BYTES) {
                ChunkParseProgress::NeedMore => HttpParseProgress::NeedMore {
                    framing: Some(framing),
                },
                ChunkParseProgress::Complete(body) => {
                    HttpParseProgress::Complete(ParsedHttpResponse {
                        status_line,
                        status_code,
                        body,
                    })
                }
                ChunkParseProgress::Invalid(reason) => HttpParseProgress::Invalid(reason),
            }
        }
        BodyFraming::CloseDelimited => {
            if body_bytes.len() > MAX_RESPONSE_BODY_BYTES {
                HttpParseProgress::Invalid("HTTP 响应体超过大小上限")
            } else {
                HttpParseProgress::NeedMore {
                    framing: Some(framing),
                }
            }
        }
    }
}

fn finalize_response_on_eof(buf: &[u8]) -> Result<ParsedHttpResponse, &'static str> {
    match try_parse_http_response(buf) {
        HttpParseProgress::Complete(parsed) => Ok(parsed),
        HttpParseProgress::Invalid(reason) => Err(reason),
        HttpParseProgress::NeedMore {
            framing: Some(BodyFraming::CloseDelimited),
        } => {
            let split_pos = buf
                .windows(4)
                .position(|w| w == b"\r\n\r\n")
                .ok_or("缺少 HTTP 响应头")?;
            let (status_line, status_code, _) = parse_response_head(&buf[..split_pos])?;
            Ok(ParsedHttpResponse {
                status_line,
                status_code,
                body: buf[split_pos + 4..].to_vec(),
            })
        }
        HttpParseProgress::NeedMore { .. } => Err("对端在 HTTP 响应完整结束前关闭了连接"),
    }
}

fn parse_response_head(head_bytes: &[u8]) -> Result<(String, u16, BodyFraming), &'static str> {
    let head = std::str::from_utf8(head_bytes).map_err(|_| "HTTP 响应头不是合法 UTF-8")?;
    let mut lines = head.split("\r\n");
    let status_line = lines.next().unwrap_or_default();
    if !status_line.starts_with("HTTP/") {
        return Err("缺少合法 HTTP 状态行");
    }
    let status_code = parse_status_code(status_line)
        .filter(|code| (100..=599).contains(code))
        .ok_or("HTTP 状态码不合法")?;

    let framing = parse_header_framing(status_code, lines)?;
    Ok((status_line.to_string(), status_code, framing))
}

fn parse_header_framing<'a, I>(status_code: u16, lines: I) -> Result<BodyFraming, &'static str>
where
    I: Iterator<Item = &'a str>,
{
    let mut transfer_codings: Vec<String> = Vec::new();
    let mut content_length: Option<usize> = None;

    for line in lines {
        let Some((name, value)) = line.split_once(':') else {
            return Err("HTTP 响应头格式不合法");
        };
        let name = name.trim();
        let value = value.trim();
        if name.is_empty() {
            return Err("HTTP 响应头名称为空");
        }
        if name.eq_ignore_ascii_case("transfer-encoding") {
            let before = transfer_codings.len();
            for token in value.split(',').map(str::trim).filter(|t| !t.is_empty()) {
                transfer_codings.push(token.to_ascii_lowercase());
            }
            if transfer_codings.len() == before {
                return Err("Transfer-Encoding 响应头为空");
            }
        } else if name.eq_ignore_ascii_case("content-length") {
            let parsed = parse_content_length_header(value)?;
            if parsed > MAX_RESPONSE_BODY_BYTES {
                return Err("Content-Length 超过响应体上限");
            }
            if let Some(prev) = content_length {
                if prev != parsed {
                    return Err("存在冲突的 Content-Length 响应头");
                }
            } else {
                content_length = Some(parsed);
            }
        }
    }

    if (100..200).contains(&status_code) || status_code == 204 || status_code == 304 {
        return Ok(BodyFraming::Empty);
    }
    if !transfer_codings.is_empty() {
        return if transfer_codings.len() == 1 && transfer_codings[0] == "chunked" {
            Ok(BodyFraming::Chunked)
        } else {
            Err("不支持的 Transfer-Encoding 编码")
        };
    }
    Ok(match content_length {
        Some(len) => BodyFraming::ContentLength(len),
        None => BodyFraming::CloseDelimited,
    })
}

fn parse_content_length_header(value: &str) -> Result<usize, &'static str> {
    let mut expected: Option<usize> = None;
    for part in value.split(',') {
        let digits = part.trim();
        if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
            return Err("Content-Length 格式不合法");
        }
        let parsed = digits
            .parse::<usize>()
            .map_err(|_| "Content-Length 数值溢出")?;
        if let Some(prev) = expected {
            if prev != parsed {
                return Err("存在冲突的 Content-Length 响应头");
            }
        } else {
            expected = Some(parsed);
        }
    }
    expected.ok_or("Content-Length 为空")
}

fn parse_chunked_body_incremental(
    mut remaining: &[u8],
    max_body_bytes: usize,
) -> ChunkParseProgress {
    let mut out = Vec::new();
    loop {
        let Some(line_end) = remaining.windows(2).position(|w| w == b"\r\n") else {
            return if remaining.len() > MAX_CHUNK_LINE_BYTES {
                ChunkParseProgress::Invalid("chunk 大小行过长")
            } else {
                ChunkParseProgress::NeedMore
            };
        };
        let chunk_size = match parse_chunk_size_line(&remaining[..line_end]) {
            Ok(size) => size,
            Err(reason) => return ChunkParseProgress::Invalid(reason),
        };
        remaining = &remaining[line_end + 2..];
        if chunk_size == 0 {
            return parse_chunked_trailers(remaining, out);
        }
        if out.len().saturating_add(chunk_size) > max_body_bytes {
            return ChunkParseProgress::Invalid("chunked 响应体超过大小上限");
        }
        let Some(needed) = chunk_size.checked_add(2) else {
            return ChunkParseProgress::Invalid("chunk 大小溢出");
        };
        if remaining.len() < needed {
            return ChunkParseProgress::NeedMore;
        }
        if &remaining[chunk_size..chunk_size + 2] != b"\r\n" {
            return ChunkParseProgress::Invalid("chunk 正文结尾缺少 CRLF");
        }
        out.extend_from_slice(&remaining[..chunk_size]);
        remaining = &remaining[chunk_size + 2..];
    }
}

fn parse_chunk_size_line(line_bytes: &[u8]) -> Result<usize, &'static str> {
    let size_line = std::str::from_utf8(line_bytes).map_err(|_| "chunk 大小行不是合法 UTF-8")?;
    let hex_part = size_line.split(';').next().unwrap_or_default().trim();
    if hex_part.is_empty() || !hex_part.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("chunk 大小不是合法十六进制数");
    }
    usize::from_str_radix(hex_part, 16).map_err(|_| "chunk 大小数值溢出")
}

fn parse_chunked_trailers(mut remaining: &[u8], out: Vec<u8>) -> ChunkParseProgress {
    let mut trailer_bytes = 0usize;
    loop {
        let Some(line_end) = remaining.windows(2).position(|w| w == b"\r\n") else {
            return if trailer_bytes.saturating_add(remaining.len()) > MAX_RESPONSE_HEADER_BYTES {
                ChunkParseProgress::Invalid("chunked trailer 超过大小上限")
            } else {
                ChunkParseProgress::NeedMore
            };
        };
        if line_end == 0 {
            return ChunkParseProgress::Complete(out);
        }
        trailer_bytes = trailer_bytes.saturating_add(line_end + 2);
        if trailer_bytes > MAX_RESPONSE_HEADER_BYTES {
            return ChunkParseProgress::Invalid("chunked trailer 超过大小上限");
        }
        let Ok(line) = std::str::from_utf8(&remaining[..line_end]) else {
            return ChunkParseProgress::Invalid("chunked trailer 不是合法 UTF-8");
        };
        let Some((name, _)) = line.split_once(':') else {
            return ChunkParseProgress::Invalid("chunked trailer 缺少冒号分隔符");
        };
        if name.trim().is_empty() {
            return ChunkParseProgress::Invalid("chunked trailer 名称为空");
        }
        remaining = &remaining[line_end + 2..];
    }
}

fn parse_control_response(response: &ParsedHttpResponse) -> Result<Value, ControlChannelError> {
    let body = String::from_utf8_lossy(&response.body);

    match response.status_code {
        200 => serde_json::from_str::<Value>(&body).map_err(|error| {
            ControlChannelError::Protocol(format!("应用控制响应不是有效 JSON: {error}"))
        }),
        _ => Err(ControlChannelError::HttpStatus {
            status_line: response.status_line.clone(),
            detail: response_error_detail(&body),
        }),
    }
}

fn parse_status_code(status_line: &str) -> Option<u16> {
    status_line.split_whitespace().nth(1)?.parse().ok()
}

fn response_error_detail(body: &str) -> Option<String> {
    if let Ok(Value::Object(object)) = serde_json::from_str::<Value>(body) {
        if let Some(error) = object.get("error").and_then(Value::as_str) {
            let error = error.trim();
            if !error.is_empty() {
                return Some(error.to_string());
            }
        }
    }
    let body = body.trim();
    if body.is_empty() {
        None
    } else {
        Some(body.to_string())
    }
}

#[cfg(test)]
#[path = "control_channel_tests.rs"]
mod tests;

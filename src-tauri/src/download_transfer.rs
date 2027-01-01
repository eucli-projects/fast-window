//! 统一的可中断流式下载原语：
//!
//! 职责边界：
//! - 维护可同时服务异步 I/O 竞态与同步循环检查的取消令牌（`TaskCancelToken`）；
//! - 按等待性质分尺管理建连超时、响应头超时与流式空闲读超时（活跃度看门狗），
//!   不再对大文件下载设置一刀切总时长硬超时；
//! - 在下载中止、超时、超体积或哈希校验失败时，严格先释放文件句柄与 HTTP 响应流，
//!   再清理临时文件，消除 Windows 下文件句柄占用导致的临时包残留。

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;
use tokio::sync::watch;

use crate::to_hex_lower;

pub(crate) const DOWNLOAD_CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
pub(crate) const DOWNLOAD_RESPONSE_HEADERS_TIMEOUT: Duration = Duration::from_secs(30);
pub(crate) const DOWNLOAD_IDLE_READ_TIMEOUT: Duration = Duration::from_secs(30);

/// 同步/异步双模取消令牌。
///
/// 底层基于 `tokio::sync::watch` 状态广播通道：
/// - `cancel()` 幂等触发并即时唤醒全部挂起的异步等待方；
/// - `cancelled()` 零唤醒丢失：先取消再等待会立刻返回；
/// - `is_canceled()` 无锁 O(1) 读取，供解压等同步计算循环检查。
#[derive(Clone)]
pub(crate) struct TaskCancelToken {
    tx: Arc<watch::Sender<bool>>,
}

impl TaskCancelToken {
    pub(crate) fn new() -> Self {
        let (tx, _rx) = watch::channel(false);
        Self { tx: Arc::new(tx) }
    }

    pub(crate) fn cancel(&self) {
        let _ = self.tx.send_if_modified(|canceled| {
            if *canceled {
                false
            } else {
                *canceled = true;
                true
            }
        });
    }

    pub(crate) fn is_canceled(&self) -> bool {
        *self.tx.borrow()
    }

    pub(crate) async fn cancelled(&self) {
        let mut rx = self.tx.subscribe();
        let _ = rx.wait_for(|&canceled| canceled).await;
    }
}

/// 流式下载分尺超时配置：按建连、响应头与单块空闲分别设限，不设总时长硬上限。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct DownloadTimeouts {
    pub(crate) connect: Duration,
    pub(crate) response_headers: Duration,
    pub(crate) idle_read: Duration,
}

impl DownloadTimeouts {
    pub(crate) const fn standard() -> Self {
        Self {
            connect: DOWNLOAD_CONNECT_TIMEOUT,
            response_headers: DOWNLOAD_RESPONSE_HEADERS_TIMEOUT,
            idle_read: DOWNLOAD_IDLE_READ_TIMEOUT,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum DownloadError {
    Canceled,
    Failed(String),
}

impl DownloadError {
    pub(crate) fn into_message(self, canceled_message: &str) -> String {
        match self {
            Self::Canceled => canceled_message.to_string(),
            Self::Failed(message) => message,
        }
    }
}

pub(crate) struct DownloadTransferSpec<'a> {
    pub(crate) url: &'a str,
    pub(crate) tmp_path: &'a Path,
    pub(crate) expected_sha256: &'a [u8; 32],
    pub(crate) max_bytes: u64,
    pub(crate) max_bytes_error: &'a str,
    pub(crate) timeouts: DownloadTimeouts,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct DownloadTransferOutcome {
    pub(crate) bytes_written: u64,
    pub(crate) total_bytes: Option<u64>,
}

/// 流式下载到临时文件并完成 SHA-256 校验；取消、超时或任何失败都会先关句柄再删除临时文件。
pub(crate) async fn download_verified_temp_file<F>(
    spec: &DownloadTransferSpec<'_>,
    cancel: &TaskCancelToken,
    on_progress: F,
) -> Result<DownloadTransferOutcome, DownloadError>
where
    F: Fn(u64, Option<u64>),
{
    if cancel.is_canceled() {
        return Err(DownloadError::Canceled);
    }

    let client = build_download_client(spec.timeouts.connect, spec.url)?;
    let resp = send_request_cancelable(&client, spec.url, spec.timeouts, cancel).await?;
    let total_bytes = resp.content_length();

    if spec.tmp_path.exists() {
        let _ = tokio::fs::remove_file(spec.tmp_path).await;
    }

    let stream_result = stream_response_to_file(
        resp,
        spec.tmp_path,
        total_bytes,
        spec.max_bytes,
        spec.max_bytes_error,
        spec.timeouts.idle_read,
        cancel,
        &on_progress,
    )
    .await;

    // 走到此处时 `stream_response_to_file` 内的文件句柄与 HTTP 响应流均已释放，
    // 在 Windows 上可以安全移除临时文件而不触发句柄占用残留。
    let (bytes_written, actual_sha256) = match stream_result {
        Ok(result) => result,
        Err(error) => {
            let _ = tokio::fs::remove_file(spec.tmp_path).await;
            return Err(error);
        }
    };

    if actual_sha256 != *spec.expected_sha256 {
        let _ = tokio::fs::remove_file(spec.tmp_path).await;
        return Err(DownloadError::Failed(format!(
            "sha256 校验失败：expected={}, got={}",
            to_hex_lower(spec.expected_sha256),
            to_hex_lower(&actual_sha256)
        )));
    }

    on_progress(bytes_written, total_bytes.or(Some(bytes_written)));
    Ok(DownloadTransferOutcome {
        bytes_written,
        total_bytes,
    })
}

fn build_download_client(connect_timeout: Duration, raw_url: &str) -> Result<reqwest::Client, DownloadError> {
    let mut builder = reqwest::Client::builder()
        .user_agent(format!("fast-window/{}", env!("CARGO_PKG_VERSION")))
        .connect_timeout(connect_timeout);
    if is_loopback_url(raw_url) {
        builder = builder.no_proxy();
    }
    builder
        .build()
        .map_err(|e| DownloadError::Failed(format!("创建 http client 失败: {e}")))
}

fn is_loopback_url(raw_url: &str) -> bool {
    let Ok(parsed) = url::Url::parse(raw_url) else {
        return false;
    };
    match parsed.host() {
        Some(url::Host::Domain(host)) => host.eq_ignore_ascii_case("localhost"),
        Some(url::Host::Ipv4(addr)) => addr.is_loopback(),
        Some(url::Host::Ipv6(addr)) => addr.is_loopback(),
        None => false,
    }
}

async fn send_request_cancelable(
    client: &reqwest::Client,
    url: &str,
    timeouts: DownloadTimeouts,
    cancel: &TaskCancelToken,
) -> Result<reqwest::Response, DownloadError> {
    let resp = tokio::select! {
        biased;
        _ = cancel.cancelled() => return Err(DownloadError::Canceled),
        timed = tokio::time::timeout(timeouts.response_headers, client.get(url).send()) => {
            match timed {
                Ok(Ok(resp)) => resp,
                Ok(Err(error)) => {
                    if error.is_timeout() {
                        return Err(DownloadError::Failed(format!(
                            "下载连接超时（{}）",
                            format_timeout_label(timeouts.connect)
                        )));
                    }
                    return Err(DownloadError::Failed(format!("下载失败: {error}")));
                }
                Err(_) => {
                    return Err(DownloadError::Failed(format!(
                        "等待下载响应超时（{}）",
                        format_timeout_label(timeouts.response_headers)
                    )));
                }
            }
        }
    };

    if !resp.status().is_success() {
        return Err(DownloadError::Failed(format!(
            "下载失败: HTTP {}",
            resp.status().as_u16()
        )));
    }
    Ok(resp)
}

#[allow(clippy::too_many_arguments)]
async fn stream_response_to_file<F>(
    mut resp: reqwest::Response,
    tmp_path: &Path,
    total_bytes: Option<u64>,
    max_bytes: u64,
    max_bytes_error: &str,
    idle_read_timeout: Duration,
    cancel: &TaskCancelToken,
    on_progress: &F,
) -> Result<(u64, [u8; 32]), DownloadError>
where
    F: Fn(u64, Option<u64>),
{
    let mut file = tokio::fs::File::create(tmp_path)
        .await
        .map_err(|e| DownloadError::Failed(format!("创建临时文件失败: {e}")))?;
    let mut downloaded = 0u64;
    let mut hasher = Sha256::new();

    while let Some(chunk) = next_chunk_cancelable(&mut resp, idle_read_timeout, cancel).await? {
        let bytes = chunk.as_ref();
        if bytes.is_empty() {
            continue;
        }
        downloaded = downloaded.saturating_add(bytes.len() as u64);
        if downloaded > max_bytes {
            return Err(DownloadError::Failed(max_bytes_error.to_string()));
        }
        hasher.update(bytes);
        write_all_cancelable(&mut file, bytes, cancel).await?;
        on_progress(downloaded, total_bytes);
    }

    flush_cancelable(&mut file, cancel).await?;
    let digest: [u8; 32] = hasher.finalize().into();
    Ok((downloaded, digest))
}

async fn next_chunk_cancelable(
    resp: &mut reqwest::Response,
    idle_read_timeout: Duration,
    cancel: &TaskCancelToken,
) -> Result<Option<impl AsRef<[u8]>>, DownloadError> {
    tokio::select! {
        biased;
        _ = cancel.cancelled() => Err(DownloadError::Canceled),
        timed = tokio::time::timeout(idle_read_timeout, resp.chunk()) => {
            match timed {
                Ok(Ok(chunk)) => Ok(chunk),
                Ok(Err(error)) => Err(DownloadError::Failed(format!("读取下载流失败: {error}"))),
                Err(_) => Err(DownloadError::Failed(format!(
                    "下载流空闲超时（{} 未收到新数据）",
                    format_timeout_label(idle_read_timeout)
                ))),
            }
        }
    }
}

async fn write_all_cancelable(
    file: &mut tokio::fs::File,
    chunk: &[u8],
    cancel: &TaskCancelToken,
) -> Result<(), DownloadError> {
    tokio::select! {
        biased;
        _ = cancel.cancelled() => Err(DownloadError::Canceled),
        written = file.write_all(chunk) => {
            written.map_err(|e| DownloadError::Failed(format!("写入临时文件失败: {e}")))
        }
    }
}

async fn flush_cancelable(
    file: &mut tokio::fs::File,
    cancel: &TaskCancelToken,
) -> Result<(), DownloadError> {
    tokio::select! {
        biased;
        _ = cancel.cancelled() => Err(DownloadError::Canceled),
        flushed = file.flush() => {
            flushed.map_err(|e| DownloadError::Failed(format!("写入临时文件失败: {e}")))
        }
    }
}

fn format_timeout_label(duration: Duration) -> String {
    if duration.as_secs() > 0 && duration.subsec_nanos() == 0 {
        format!("{}s", duration.as_secs())
    } else {
        format!("{}ms", duration.as_millis())
    }
}

#[cfg(test)]
#[path = "download_transfer_tests.rs"]
mod tests;

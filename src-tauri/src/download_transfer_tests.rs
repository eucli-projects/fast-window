use std::io::{Read as _, Write as _};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{mpsc, Arc};
use std::time::Duration;

use sha2::{Digest, Sha256};

use super::*;

struct TempTestDir {
    path: PathBuf,
}

impl TempTestDir {
    fn new(label: &str) -> Self {
        static COUNTER: AtomicUsize = AtomicUsize::new(1);
        let seq = COUNTER.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "fw-download-transfer-{label}-{}-{seq}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).expect("创建下载测试目录失败");
        Self { path }
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempTestDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

struct MockHttpServer {
    url: String,
    accepted_rx: mpsc::Receiver<()>,
    release_tx: Option<mpsc::Sender<()>>,
    join: Option<std::thread::JoinHandle<()>>,
}

impl MockHttpServer {
    fn spawn<F>(handler: F) -> Self
    where
        F: FnOnce(std::net::TcpStream, mpsc::Sender<()>, mpsc::Receiver<()>) + Send + 'static,
    {
        let listener = TcpListener::bind(("127.0.0.1", 0)).expect("绑定本地测试端口失败");
        let addr = listener.local_addr().expect("读取本地测试端口失败");
        let (accepted_tx, accepted_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();
        let join = std::thread::spawn(move || {
            if let Ok((stream, _)) = listener.accept() {
                handler(stream, accepted_tx, release_rx);
            }
        });
        Self {
            url: format!("http://{addr}/payload.bin"),
            accepted_rx,
            release_tx: Some(release_tx),
            join: Some(join),
        }
    }

    fn stalled_headers() -> Self {
        Self::spawn(|mut stream, accepted_tx, release_rx| {
            let mut buf = [0u8; 1024];
            let _ = stream.read(&mut buf);
            let _ = accepted_tx.send(());
            let _ = release_rx.recv();
        })
    }

    fn stalled_body(first_chunk: Vec<u8>, advertised_len: usize) -> Self {
        Self::spawn(move |mut stream, accepted_tx, release_rx| {
            let mut buf = [0u8; 1024];
            let _ = stream.read(&mut buf);
            let header = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {advertised_len}\r\nConnection: close\r\n\r\n"
            );
            let _ = stream.write_all(header.as_bytes());
            let _ = stream.write_all(&first_chunk);
            let _ = stream.flush();
            let _ = accepted_tx.send(());
            let _ = release_rx.recv();
        })
    }

    fn trickled_body(chunks: Vec<Vec<u8>>, gap: Duration) -> Self {
        Self::spawn(move |mut stream, accepted_tx, release_rx| {
            let mut buf = [0u8; 1024];
            let _ = stream.read(&mut buf);
            let total_len: usize = chunks.iter().map(Vec::len).sum();
            let header = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {total_len}\r\nConnection: close\r\n\r\n"
            );
            let _ = stream.write_all(header.as_bytes());
            let _ = stream.flush();
            let _ = accepted_tx.send(());
            for (idx, chunk) in chunks.iter().enumerate() {
                if idx > 0 {
                    // 使用可中断通道等待代替阻塞线程睡眠，既遵守 Clippy 规则，又可在测试结束时即时退出。
                    if release_rx.recv_timeout(gap).is_ok() {
                        return;
                    }
                }
                if stream.write_all(chunk).is_err() || stream.flush().is_err() {
                    return;
                }
            }
        })
    }

    fn status_only(status_line: &'static str) -> Self {
        Self::spawn(move |mut stream, accepted_tx, _| {
            let mut buf = [0u8; 1024];
            let _ = stream.read(&mut buf);
            let response = format!("HTTP/1.1 {status_line}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
            let _ = stream.write_all(response.as_bytes());
            let _ = stream.flush();
            let _ = accepted_tx.send(());
        })
    }
}

impl Drop for MockHttpServer {
    fn drop(&mut self) {
        self.release_tx.take();
        if let Some(join) = self.join.take() {
            let _ = join.join();
        }
    }
}

fn sha256_bytes(data: &[u8]) -> [u8; 32] {
    Sha256::digest(data).into()
}

fn test_runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .expect("创建测试 tokio 运行时失败")
}

fn assert_dir_empty(dir: &Path) {
    let entries: Vec<String> = std::fs::read_dir(dir)
        .expect("读取测试目录失败")
        .filter_map(Result::ok)
        .map(|entry| entry.file_name().to_string_lossy().to_string())
        .collect();
    assert!(entries.is_empty(), "目录不应残留临时文件：{entries:?}");
}

#[test]
fn standard_timeouts_separate_connect_headers_and_idle_watchdog() {
    let timeouts = DownloadTimeouts::standard();
    assert!(timeouts.connect > Duration::ZERO);
    assert!(timeouts.response_headers >= timeouts.connect);
    assert!(timeouts.idle_read > Duration::ZERO);
    assert!(timeouts.idle_read <= Duration::from_secs(60));
}

#[test]
fn pre_canceled_token_aborts_before_connecting_or_creating_temp_file() {
    let dir = TempTestDir::new("pre-canceled");
    let tmp = dir.path().join(".tmp-pre.bin");
    let cancel = TaskCancelToken::new();
    cancel.cancel();

    let spec = DownloadTransferSpec {
        url: "http://127.0.0.1:1/never-called",
        tmp_path: &tmp,
        expected_sha256: &[0u8; 32],
        max_bytes: 1024,
        max_bytes_error: "too large",
        timeouts: DownloadTimeouts::standard(),
    };

    let result = test_runtime().block_on(download_verified_temp_file(&spec, &cancel, |_, _| {}));
    assert_eq!(result, Err(DownloadError::Canceled));
    assert_dir_empty(dir.path());
}

#[test]
fn cancel_wakes_and_aborts_stalled_response_headers_immediately() {
    let dir = TempTestDir::new("cancel-headers");
    let tmp = dir.path().join(".tmp-headers.bin");
    let server = MockHttpServer::stalled_headers();
    let cancel = TaskCancelToken::new();
    let cancel_for_task = cancel.clone();
    let url = server.url.clone();
    let tmp_for_task = tmp.clone();

    let result = test_runtime().block_on(async move {
        let handle = tokio::spawn(async move {
            let spec = DownloadTransferSpec {
                url: &url,
                tmp_path: &tmp_for_task,
                expected_sha256: &[0u8; 32],
                max_bytes: 1024 * 1024,
                max_bytes_error: "too large",
                timeouts: DownloadTimeouts::standard(),
            };
            download_verified_temp_file(&spec, &cancel_for_task, |_, _| {}).await
        });

        server
            .accepted_rx
            .recv_timeout(Duration::from_secs(3))
            .expect("服务端应收到请求");
        cancel.cancel();

        tokio::time::timeout(Duration::from_millis(400), handle)
            .await
            .expect("取消信号必须在 400ms 内打断响应头等待")
            .expect("下载任务不应 panic")
    });

    assert_eq!(result, Err(DownloadError::Canceled));
    assert_dir_empty(dir.path());
}

#[test]
fn cancel_wakes_and_aborts_stalled_stream_body_and_releases_windows_file_handle() {
    let dir = TempTestDir::new("cancel-body");
    let tmp = dir.path().join(".tmp-body.bin");
    let first_chunk = vec![0x42u8; 512];
    let first_len = first_chunk.len() as u64;
    let server = MockHttpServer::stalled_body(first_chunk, 1024 * 1024);
    let cancel = TaskCancelToken::new();
    let cancel_for_task = cancel.clone();
    let (progress_tx, progress_rx) = mpsc::channel::<u64>();
    let url = server.url.clone();
    let tmp_for_task = tmp.clone();

    let result = test_runtime().block_on(async move {
        let handle = tokio::spawn(async move {
            let spec = DownloadTransferSpec {
                url: &url,
                tmp_path: &tmp_for_task,
                expected_sha256: &[0u8; 32],
                max_bytes: 2 * 1024 * 1024,
                max_bytes_error: "too large",
                timeouts: DownloadTimeouts::standard(),
            };
            download_verified_temp_file(&spec, &cancel_for_task, move |done, _| {
                if done >= first_len {
                    let _ = progress_tx.send(done);
                }
            })
            .await
        });

        progress_rx
            .recv_timeout(Duration::from_secs(3))
            .expect("应先收到首块进度");
        tokio::time::sleep(Duration::from_millis(40)).await;
        cancel.cancel();

        tokio::time::timeout(Duration::from_millis(400), handle)
            .await
            .expect("取消信号必须在 400ms 内打断断流等待")
            .expect("下载任务不应 panic")
    });

    assert_eq!(result, Err(DownloadError::Canceled));
    assert_dir_empty(dir.path());
}

#[test]
fn stalled_response_headers_fails_at_response_headers_timeout() {
    let dir = TempTestDir::new("headers-timeout");
    let tmp = dir.path().join(".tmp-headers-timeout.bin");
    let server = MockHttpServer::stalled_headers();
    let cancel = TaskCancelToken::new();
    let timeouts = DownloadTimeouts {
        connect: Duration::from_secs(2),
        response_headers: Duration::from_millis(120),
        idle_read: Duration::from_secs(2),
    };
    let spec = DownloadTransferSpec {
        url: &server.url,
        tmp_path: &tmp,
        expected_sha256: &[0u8; 32],
        max_bytes: 1024 * 1024,
        max_bytes_error: "too large",
        timeouts,
    };

    let result = test_runtime().block_on(async {
        tokio::time::timeout(
            Duration::from_secs(2),
            download_verified_temp_file(&spec, &cancel, |_, _| {}),
        )
        .await
        .expect("响应头超时应迅速触发")
    });

    match result {
        Err(DownloadError::Failed(msg)) => {
            assert!(msg.contains("等待下载响应超时"), "实际错误：{msg}");
            assert!(msg.contains("120ms"), "错误应标明超时阈值：{msg}");
        }
        other => panic!("预期等待响应超时错误，实际：{other:?}"),
    }
    assert_dir_empty(dir.path());
}

#[test]
fn stalled_body_fails_at_idle_read_watchdog_and_cleans_temp_file() {
    let dir = TempTestDir::new("idle-timeout");
    let tmp = dir.path().join(".tmp-idle-timeout.bin");
    let server = MockHttpServer::stalled_body(vec![0x11u8; 256], 65536);
    let cancel = TaskCancelToken::new();
    let timeouts = DownloadTimeouts {
        connect: Duration::from_secs(2),
        response_headers: Duration::from_secs(2),
        idle_read: Duration::from_millis(120),
    };
    let spec = DownloadTransferSpec {
        url: &server.url,
        tmp_path: &tmp,
        expected_sha256: &[0u8; 32],
        max_bytes: 1024 * 1024,
        max_bytes_error: "too large",
        timeouts,
    };

    let result = test_runtime().block_on(async {
        tokio::time::timeout(
            Duration::from_secs(2),
            download_verified_temp_file(&spec, &cancel, |_, _| {}),
        )
        .await
        .expect("流式空闲看门狗应迅速触发")
    });

    match result {
        Err(DownloadError::Failed(msg)) => {
            assert!(msg.contains("下载流空闲超时"), "实际错误：{msg}");
            assert!(msg.contains("120ms"), "错误应标明空闲阈值：{msg}");
        }
        other => panic!("预期流式空闲超时错误，实际：{other:?}"),
    }
    assert_dir_empty(dir.path());
}

#[test]
fn slow_healthy_stream_exceeding_single_idle_window_still_succeeds() {
    let dir = TempTestDir::new("slow-healthy");
    let tmp = dir.path().join(".tmp-slow-healthy.bin");
    let chunks = vec![
        b"chunk-1-".to_vec(),
        b"chunk-2-".to_vec(),
        b"chunk-3-".to_vec(),
        b"chunk-4-".to_vec(),
        b"chunk-5".to_vec(),
    ];
    let full_body: Vec<u8> = chunks.iter().flatten().copied().collect();
    let expected = sha256_bytes(&full_body);
    // 总耗时 ~4 * 70ms = 280ms > idle_read(160ms)，验证看门狗按进展喂狗，绝不误杀健康慢速下载。
    let server = MockHttpServer::trickled_body(chunks, Duration::from_millis(70));
    let cancel = TaskCancelToken::new();
    let timeouts = DownloadTimeouts {
        connect: Duration::from_secs(2),
        response_headers: Duration::from_secs(2),
        idle_read: Duration::from_millis(160),
    };
    let spec = DownloadTransferSpec {
        url: &server.url,
        tmp_path: &tmp,
        expected_sha256: &expected,
        max_bytes: 1024 * 1024,
        max_bytes_error: "too large",
        timeouts,
    };

    let progress_hits = Arc::new(AtomicUsize::new(0));
    let progress_hits_clone = progress_hits.clone();
    let outcome = test_runtime()
        .block_on(download_verified_temp_file(&spec, &cancel, move |_, _| {
            progress_hits_clone.fetch_add(1, Ordering::Relaxed);
        }))
        .expect("持续推进的慢速流必须正常完成");

    assert_eq!(outcome.bytes_written, full_body.len() as u64);
    assert_eq!(std::fs::read(&tmp).expect("读取下载成品失败"), full_body);
    assert!(progress_hits.load(Ordering::Relaxed) >= 2);
}

#[test]
fn sha256_mismatch_max_bytes_and_http_error_leave_zero_temp_files() {
    // 1) SHA-256 校验失败
    {
        let dir = TempTestDir::new("sha-mismatch");
        let tmp = dir.path().join(".tmp-sha.bin");
        let server = MockHttpServer::trickled_body(vec![b"hello world".to_vec()], Duration::ZERO);
        let cancel = TaskCancelToken::new();
        let spec = DownloadTransferSpec {
            url: &server.url,
            tmp_path: &tmp,
            expected_sha256: &[0xFFu8; 32],
            max_bytes: 1024,
            max_bytes_error: "too large",
            timeouts: DownloadTimeouts::standard(),
        };
        let err = test_runtime()
            .block_on(download_verified_temp_file(&spec, &cancel, |_, _| {}))
            .unwrap_err();
        assert!(matches!(err, DownloadError::Failed(msg) if msg.contains("sha256")));
        assert_dir_empty(dir.path());
    }

    // 2) 超最大体积上限
    {
        let dir = TempTestDir::new("max-bytes");
        let tmp = dir.path().join(".tmp-max.bin");
        let body = vec![0x77u8; 2048];
        let expected = sha256_bytes(&body);
        let server = MockHttpServer::trickled_body(vec![body], Duration::ZERO);
        let cancel = TaskCancelToken::new();
        let spec = DownloadTransferSpec {
            url: &server.url,
            tmp_path: &tmp,
            expected_sha256: &expected,
            max_bytes: 512,
            max_bytes_error: "压缩包过大",
            timeouts: DownloadTimeouts::standard(),
        };
        let err = test_runtime()
            .block_on(download_verified_temp_file(&spec, &cancel, |_, _| {}))
            .unwrap_err();
        assert_eq!(err, DownloadError::Failed("压缩包过大".to_string()));
        assert_dir_empty(dir.path());
    }

    // 3) 非 2xx HTTP 状态码
    {
        let dir = TempTestDir::new("http-503");
        let tmp = dir.path().join(".tmp-503.bin");
        let server = MockHttpServer::status_only("503 Service Unavailable");
        let cancel = TaskCancelToken::new();
        let spec = DownloadTransferSpec {
            url: &server.url,
            tmp_path: &tmp,
            expected_sha256: &[0u8; 32],
            max_bytes: 1024,
            max_bytes_error: "too large",
            timeouts: DownloadTimeouts::standard(),
        };
        let err = test_runtime()
            .block_on(download_verified_temp_file(&spec, &cancel, |_, _| {}))
            .unwrap_err();
        assert!(matches!(err, DownloadError::Failed(msg) if msg.contains("HTTP 503")));
        assert_dir_empty(dir.path());
    }
}

/// 剥离 Rust 源码中的 `#[cfg(test)]` 区块与 `//` 行注释，供治理契约扫描使用。
fn strip_test_module_and_line_comments(source: &str) -> String {
    let prod = source.split("#[cfg(test)]").next().unwrap_or(source);
    prod.lines()
        .map(|line| line.split("//").next().unwrap_or(""))
        .collect::<Vec<_>>()
        .join("\n")
}

fn find_download_governance_violations(rel_path: &str, source: &str) -> Vec<String> {
    let prod = strip_test_module_and_line_comments(source);
    let compact: String = prod.chars().filter(|ch| !ch.is_whitespace()).collect();
    let mut violations = Vec::new();

    if rel_path != "download_transfer.rs" && compact.contains(".chunk()") {
        violations.push(format!(
            "{rel_path}: 禁止绕过 download_transfer 直接手写 .chunk() 流式下载（必须统一复用 download_verified_temp_file 以保证可中断取消、空闲看门狗与句柄释放清理）"
        ));
    }

    if compact.contains(".timeout(Duration::from_")
        || compact.contains(".timeout(std::time::Duration::from_")
    {
        violations.push(format!(
            "{rel_path}: 禁止对 HTTP 客户端内联硬编码 .timeout(Duration::from_*)（请改用具名超时常量或 download_transfer::DownloadTimeouts 分尺配置）"
        ));
    }

    violations
}

fn collect_rust_production_files(dir: &Path, root: &Path, out: &mut Vec<(String, PathBuf)>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.filter_map(Result::ok) {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if path.is_dir() {
            if name != "tests" {
                collect_rust_production_files(&path, root, out);
            }
            continue;
        }
        if !name.ends_with(".rs")
            || name.ends_with("_tests.rs")
            || name.starts_with("tests_")
            || name == "tests.rs"
        {
            continue;
        }
        let rel = path
            .strip_prefix(root)
            .unwrap_or(&path)
            .to_string_lossy()
            .replace('\\', "/");
        out.push((rel, path));
    }
}

#[test]
fn governance_contract_forbids_bypassing_download_transfer_or_hardcoding_http_timeouts() {
    let src_root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut files = Vec::new();
    collect_rust_production_files(&src_root, &src_root, &mut files);
    assert!(
        !files.is_empty(),
        "治理契约必须扫描到真实 Rust 生产源码，防止路径失效静默通过"
    );

    let mut violations = Vec::new();
    for (rel, path) in files {
        let content = std::fs::read_to_string(&path).expect("读取生产源码失败");
        violations.extend(find_download_governance_violations(&rel, &content));
    }
    assert!(
        violations.is_empty(),
        "发现下载取消/超时治理违规：\n{}",
        violations.join("\n")
    );

    // 正负向反证：确保坏用法必被拦截，合法具名常量与受控模块必被放行。
    assert!(
        !find_download_governance_violations(
            "feature.rs",
            "async fn dl(mut r: Resp) { while let Some(_) = r.chunk().await? {} }",
        )
        .is_empty(),
        "业务模块私自手写 .chunk() 流式下载必须被拦截"
    );
    assert!(
        !find_download_governance_violations(
            "feature.rs",
            "let c = reqwest::Client::builder().timeout(Duration::from_secs(15 * 60)).build();",
        )
        .is_empty(),
        "内联硬编码 HTTP 超时字面量必须被拦截"
    );
    assert!(
        find_download_governance_violations(
            "feature.rs",
            "// 示例注释：.chunk() .timeout(Duration::from_secs(900))\nlet c = reqwest::Client::builder().connect_timeout(CONNECT).timeout(CATALOG_FETCH_TIMEOUT).build();",
        )
        .is_empty(),
        "具名超时常量与注释不应产生误报"
    );
    assert!(
        find_download_governance_violations(
            "download_transfer.rs",
            "async fn next(r: &mut reqwest::Response) { let _ = r.chunk().await; }",
        )
        .is_empty(),
        "唯一受控下载模块 download_transfer.rs 允许调用 .chunk()"
    );
}

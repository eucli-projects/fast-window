use std::io::{Read as _, Write as _};
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc};
use std::time::Duration;

use super::archive::copy_entry_cancelable;
use super::*;

fn unique_test_root(name: &str) -> PathBuf {
    let root = std::env::temp_dir().join(format!(
        "fw-app-installer-cancel-{name}-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).expect("创建测试根目录失败");
    root
}

fn assert_no_download_temp_files(apps_dir: &Path) {
    let leftovers: Vec<String> = std::fs::read_dir(apps_dir)
        .expect("读取安装根目录失败")
        .filter_map(Result::ok)
        .map(|entry| entry.file_name().to_string_lossy().to_string())
        .filter(|name| name.starts_with(".tmp-app-download-"))
        .collect();
    assert!(leftovers.is_empty(), "不应残留临时下载文件：{leftovers:?}");
}

fn assert_no_install_temp_dirs(apps_dir: &Path) {
    let leftovers: Vec<String> = std::fs::read_dir(apps_dir)
        .expect("读取安装根目录失败")
        .filter_map(Result::ok)
        .map(|entry| entry.file_name().to_string_lossy().to_string())
        .filter(|name| name.starts_with(".tmp-app-install-"))
        .collect();
    assert!(leftovers.is_empty(), "不应残留临时解压目录：{leftovers:?}");
}

fn write_zip(path: &Path, entries: &[(&str, &[u8])]) {
    let file = std::fs::File::create(path).expect("创建测试 zip 失败");
    let mut writer = zip::ZipWriter::new(file);
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated);
    for (name, bytes) in entries {
        writer.start_file(*name, options).expect("写入 zip 条目失败");
        writer.write_all(bytes).expect("写入 zip 内容失败");
    }
    writer.finish().expect("完成测试 zip 失败");
}

/// 极简可控本地 HTTP 服务端：真实复现「卡在响应头」与「传输中途断流」两种挂起场景。
struct MockStalledServer {
    url: String,
    accepted_rx: mpsc::Receiver<()>,
    release_tx: Option<mpsc::Sender<()>>,
    join: Option<std::thread::JoinHandle<()>>,
}

impl MockStalledServer {
    fn start_stalled_headers() -> Self {
        let listener = TcpListener::bind(("127.0.0.1", 0)).expect("绑定本地测试端口失败");
        let addr = listener.local_addr().expect("读取本地测试端口失败");
        let (accepted_tx, accepted_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();
        let join = std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut buf = [0u8; 1024];
                let _ = stream.read(&mut buf);
                let _ = accepted_tx.send(());
                let _ = release_rx.recv();
            }
        });
        Self {
            url: format!("http://{addr}/app.zip"),
            accepted_rx,
            release_tx: Some(release_tx),
            join: Some(join),
        }
    }

    fn start_stalled_body(first_chunk: Vec<u8>, advertised_len: usize) -> Self {
        let listener = TcpListener::bind(("127.0.0.1", 0)).expect("绑定本地测试端口失败");
        let addr = listener.local_addr().expect("读取本地测试端口失败");
        let (accepted_tx, accepted_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();
        let join = std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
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
            }
        });
        Self {
            url: format!("http://{addr}/app.zip"),
            accepted_rx,
            release_tx: Some(release_tx),
            join: Some(join),
        }
    }
}

impl Drop for MockStalledServer {
    fn drop(&mut self) {
        self.release_tx.take();
        if let Some(join) = self.join.take() {
            let _ = join.join();
        }
    }
}

#[test]
fn cancel_aborts_stalled_headers_download_immediately() {
    let root = unique_test_root("stalled-headers");
    let apps_dir = root.join("apps");
    std::fs::create_dir_all(&apps_dir).expect("创建测试目录失败");
    let server = MockStalledServer::start_stalled_headers();
    let cancel = TaskCancelToken::new();
    let observer = PackageTaskObserver::new(cancel.clone(), Arc::new(|_, _| {}));
    let req = AppStoreInstallRequest {
        url: server.url.clone(),
        expected_sha256: "a".repeat(64),
        expected_id: "demo-app".to_string(),
        expected_version: "0.1.0".to_string(),
        install_dir: apps_dir.to_string_lossy().to_string(),
    };

    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .expect("创建 tokio 运行时失败");

    let result = rt.block_on(async {
        let handle = tokio::spawn(async move { download_app_package(&req, &observer).await });
        server
            .accepted_rx
            .recv_timeout(Duration::from_secs(3))
            .expect("服务端应收到下载请求");
        cancel.cancel();
        tokio::time::timeout(Duration::from_millis(500), handle)
            .await
            .expect("等待响应头期间点击取消必须在 500ms 内立即中断，不能卡死在正在取消")
            .expect("后台下载任务不应 panic")
    });

    assert_eq!(result.unwrap_err(), TASK_CANCELED_MESSAGE);
    assert_no_download_temp_files(&apps_dir);
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn cancel_aborts_stalled_stream_body_immediately_and_cleans_temp_file() {
    let root = unique_test_root("stalled-body");
    let apps_dir = root.join("apps");
    std::fs::create_dir_all(&apps_dir).expect("创建测试目录失败");
    let first_chunk = vec![0x5Au8; 512];
    let first_chunk_len = first_chunk.len() as u64;
    let server = MockStalledServer::start_stalled_body(first_chunk, 1024 * 1024);
    let cancel = TaskCancelToken::new();
    let (progress_tx, progress_rx) = mpsc::channel::<u64>();
    let observer = PackageTaskObserver::new(
        cancel.clone(),
        Arc::new(move |done, _| {
            if done >= first_chunk_len {
                let _ = progress_tx.send(done);
            }
        }),
    );
    let req = AppStoreInstallRequest {
        url: server.url.clone(),
        expected_sha256: "a".repeat(64),
        expected_id: "demo-app".to_string(),
        expected_version: "0.1.0".to_string(),
        install_dir: apps_dir.to_string_lossy().to_string(),
    };

    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .expect("创建 tokio 运行时失败");

    let result = rt.block_on(async {
        let handle = tokio::spawn(async move { download_app_package(&req, &observer).await });
        progress_rx
            .recv_timeout(Duration::from_secs(3))
            .expect("应先读完首块数据并进入挂起等待");
        tokio::time::sleep(Duration::from_millis(50)).await;
        cancel.cancel();
        tokio::time::timeout(Duration::from_millis(500), handle)
            .await
            .expect("传输中途卡死时点击取消必须在 500ms 内立即中断，不能卡死在正在取消")
            .expect("后台下载任务不应 panic")
    });

    assert_eq!(result.unwrap_err(), TASK_CANCELED_MESSAGE);
    assert_no_download_temp_files(&apps_dir);
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn cancel_aborts_large_entry_extraction_mid_stream_and_cleans_temp_dir() {
    struct CancelAfterOneRead {
        remaining_chunks: usize,
        cancel: TaskCancelToken,
        reads: usize,
    }

    impl std::io::Read for CancelAfterOneRead {
        fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
            if self.remaining_chunks == 0 {
                return Ok(0);
            }
            self.remaining_chunks -= 1;
            self.reads += 1;
            let fill = buf.len().min(64 * 1024);
            buf[..fill].fill(0xAB);
            if self.reads == 1 {
                self.cancel.cancel();
            }
            Ok(fill)
        }
    }

    let cancel = TaskCancelToken::new();
    let observer = PackageTaskObserver::new(cancel.clone(), Arc::new(|_, _| {}));
    let mut src = CancelAfterOneRead {
        remaining_chunks: 100,
        cancel,
        reads: 0,
    };
    let mut dst = Vec::new();
    let err = copy_entry_cancelable(&mut src, &mut dst, &observer, 0)
        .expect_err("大文件分块解压中途取消必须立即终止");
    assert_eq!(err, TASK_CANCELED_MESSAGE);
    assert_eq!(src.reads, 1, "触发取消后绝不应继续读取后续数据块");

    let root = unique_test_root("extract-cleanup");
    let apps_dir = root.join("apps");
    std::fs::create_dir_all(&apps_dir).expect("创建测试目录失败");
    let zip_path = apps_dir.join("large-cancel.zip");
    write_zip(
        &zip_path,
        &[
            (
                FW_APP_MANIFEST,
                br#"{
                    "type": "desktop-app",
                    "id": "demo-app",
                    "name": "Demo App",
                    "version": "0.2.0",
                    "package": { "windowsExecutable": "demo-app.exe" }
                }"#,
            ),
            ("demo-app.exe", &vec![0u8; 256 * 1024]),
        ],
    );
    let cancel_extract = TaskCancelToken::new();
    let cancel_on_first = cancel_extract.clone();
    let extract_observer = PackageTaskObserver::new(
        cancel_extract,
        Arc::new(move |done, _| {
            if done >= 1 {
                cancel_on_first.cancel();
            }
        }),
    );
    let extract_err = match extract_app_package(
        &apps_dir,
        &zip_path,
        "demo-app",
        "0.2.0",
        &extract_observer,
    ) {
        Ok(_) => panic!("解压过程取消必须返回取消错误"),
        Err(error) => error,
    };
    assert_eq!(extract_err, TASK_CANCELED_MESSAGE);
    assert_no_install_temp_dirs(&apps_dir);
    let _ = std::fs::remove_dir_all(&root);
}

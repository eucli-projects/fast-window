use std::collections::HashMap;
use std::io::{ErrorKind, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use proptest::prelude::*;
use serde_json::{json, Value};

use crate::app_lifecycle::manager::same_executable_path;
use crate::app_lifecycle::AppControlEndpoint;
use crate::install_fs::begin_overlay_dir_from_tmp;
use crate::local_http;

use super::connect::{
    connect_service, parse_connect_request, parse_provider_control_reply, ConnectRequest,
    ConnectRuntimeBackend, ManagedRuntimeState, ProviderControlFailure, ProviderControlReply,
};
use super::declaration::{
    load_app_service_declaration, parse_service_declaration_bytes,
    resolve_declaration_path_from_exe,
};
use super::discovery::{
    discover_services, discover_services_with_resolvers, parse_discover_query, DiscoverQuery,
    RegisteredAppMeta, ServiceDiscoveryResponse,
};
use super::http_server::{handle_connection, HostServiceHandler};
use super::protocol::{
    error_codes, http_status_for_app_error, is_valid_app_error_code, is_valid_protocol_id,
    is_valid_semver, PlatformHttpError,
};
use super::SERVICE_CONNECTION_TIMEOUT;

const TEST_HOST_TOKEN: &str = "fw-host-service-test-token-0123456789";

static TEST_DIR_SEQ: AtomicU64 = AtomicU64::new(0);

struct TempTestDir {
    root: PathBuf,
}

impl TempTestDir {
    fn new(label: &str) -> Self {
        let seq = TEST_DIR_SEQ.fetch_add(1, Ordering::SeqCst);
        let root = std::env::temp_dir().join(format!(
            "fw-service-platform-{label}-{}-{seq}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).expect("create temp test dir");
        Self { root }
    }

    fn path(&self) -> &Path {
        &self.root
    }

    fn create_app(
        &self,
        app_id: &str,
        name: &str,
        exe_rel: &str,
        capabilities_json: Option<&str>,
    ) -> RegisteredAppMeta {
        self.create_app_in_dir(app_id, app_id, name, exe_rel, capabilities_json)
    }

    fn create_app_in_dir(
        &self,
        dir_name: &str,
        app_id: &str,
        name: &str,
        exe_rel: &str,
        capabilities_json: Option<&str>,
    ) -> RegisteredAppMeta {
        let package_dir = self.root.join(dir_name).join("package");
        std::fs::create_dir_all(&package_dir).expect("create package dir");
        let manifest = json!({
            "type": "desktop-app",
            "id": app_id,
            "name": name,
            "version": "1.0.0",
            "package": { "windowsExecutable": exe_rel }
        });
        std::fs::write(
            package_dir.join("fw-app.json"),
            serde_json::to_string_pretty(&manifest).expect("serialize manifest"),
        )
        .expect("write fw-app.json");

        let exe_path = package_dir.join(exe_rel);
        if let Some(parent) = exe_path.parent() {
            std::fs::create_dir_all(parent).expect("create exe parent");
        }
        std::fs::write(&exe_path, b"").expect("write dummy exe");

        if let Some(raw) = capabilities_json {
            std::fs::write(package_dir.join("fw-capabilities.json"), raw)
                .expect("write fw-capabilities.json");
        }

        RegisteredAppMeta {
            app_id: app_id.to_string(),
            name: Some(name.to_string()),
            exe_path,
            persisted_icon: None,
        }
    }
}

impl Drop for TempTestDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn wait_for(duration: Duration) {
    let (_tx, rx) = mpsc::channel::<()>();
    let _ = rx.recv_timeout(duration);
}

fn start_http_host(
    handler: Arc<dyn HostServiceHandler>,
    connections: usize,
) -> (SocketAddr, thread::JoinHandle<()>) {
    let listener = TcpListener::bind(("127.0.0.1", 0)).expect("bind test host");
    let addr = listener.local_addr().expect("local addr");
    let server = thread::spawn(move || {
        let mut workers = Vec::new();
        for stream in listener.incoming().take(connections) {
            let stream = stream.expect("accept client");
            let handler = Arc::clone(&handler);
            workers.push(thread::spawn(move || {
                handle_connection(stream, TEST_HOST_TOKEN, handler.as_ref());
            }));
        }
        for worker in workers {
            let _ = worker.join();
        }
    });
    (addr, server)
}

fn send_raw_http(addr: SocketAddr, raw: &str) -> (Duration, u16, Value) {
    let mut stream = TcpStream::connect(addr).expect("connect test host");
    stream
        .set_read_timeout(Some(Duration::from_secs(6)))
        .expect("set read timeout");
    let started = Instant::now();
    stream.write_all(raw.as_bytes()).expect("write request");
    let mut buf = Vec::new();
    stream.read_to_end(&mut buf).expect("read response");
    let elapsed = started.elapsed();
    let text = String::from_utf8_lossy(&buf);
    let (head, body) = text.split_once("\r\n\r\n").expect("valid http response");
    let status = head
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|code| code.parse::<u16>().ok())
        .expect("status code");
    let json = serde_json::from_str::<Value>(body).unwrap_or_else(|e| {
        panic!("expected JSON response body, err={e}, raw={text}");
    });
    (elapsed, status, json)
}

fn http_get(path: &str, token: Option<&str>) -> String {
    let auth = token
        .map(|t| format!("X-FW-Control-Token: {t}\r\n"))
        .unwrap_or_default();
    format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1\r\n{auth}Connection: close\r\n\r\n")
}

fn http_post(path: &str, token: Option<&str>, body: &str) -> String {
    let auth = token
        .map(|t| format!("X-FW-Control-Token: {t}\r\n"))
        .unwrap_or_default();
    format!(
        "POST {path} HTTP/1.1\r\nHost: 127.0.0.1\r\n{auth}Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
}

struct MockRuntimeEntry {
    exe_path: PathBuf,
    state: ManagedRuntimeState,
    current_seq: Option<u64>,
}

type ControlHandlerFn = Arc<
    dyn Fn(
            &str,
            u64,
            &Path,
            &AppControlEndpoint,
            &str,
            &str,
            Duration,
        ) -> Result<ProviderControlReply, ProviderControlFailure>
        + Send
        + Sync,
>;

struct MockBackend {
    apps: Mutex<HashMap<String, RegisteredAppMeta>>,
    runtimes: Mutex<HashMap<String, MockRuntimeEntry>>,
    control_calls: AtomicUsize,
    icon_reads: AtomicUsize,
    icons: Mutex<HashMap<String, Option<String>>>,
    registry_error: Mutex<Option<String>>,
    on_control: Mutex<Option<ControlHandlerFn>>,
}

impl MockBackend {
    fn new(apps: Vec<RegisteredAppMeta>) -> Self {
        let map = apps
            .into_iter()
            .map(|app| (app.app_id.clone(), app))
            .collect();
        Self {
            apps: Mutex::new(map),
            runtimes: Mutex::new(HashMap::new()),
            control_calls: AtomicUsize::new(0),
            icon_reads: AtomicUsize::new(0),
            icons: Mutex::new(HashMap::new()),
            registry_error: Mutex::new(None),
            on_control: Mutex::new(None),
        }
    }

    fn set_runtime(&self, app_id: &str, state: ManagedRuntimeState) {
        let exe_path = self
            .apps
            .lock()
            .expect("lock apps")
            .get(app_id)
            .map(|app| app.exe_path.clone())
            .unwrap_or_default();
        self.set_runtime_for_exe(app_id, exe_path, state);
    }

    fn set_runtime_for_exe(&self, app_id: &str, exe_path: PathBuf, state: ManagedRuntimeState) {
        let current_seq = match &state {
            ManagedRuntimeState::ControlReady { instance_seq, .. } => Some(*instance_seq),
            _ => None,
        };
        self.runtimes.lock().expect("lock runtimes").insert(
            app_id.to_string(),
            MockRuntimeEntry {
                exe_path,
                state,
                current_seq,
            },
        );
    }

    fn upsert_app(&self, app: RegisteredAppMeta) {
        self.apps
            .lock()
            .expect("lock apps")
            .insert(app.app_id.clone(), app);
    }

    fn remove_app(&self, app_id: &str) {
        self.apps.lock().expect("lock apps").remove(app_id);
    }

    fn set_current_seq(&self, app_id: &str, seq: Option<u64>) {
        if let Some(entry) = self.runtimes.lock().expect("lock runtimes").get_mut(app_id) {
            entry.current_seq = seq;
        }
    }

    fn set_icon(&self, app_id: &str, icon: Option<String>) {
        self.icons
            .lock()
            .expect("lock icons")
            .insert(app_id.to_string(), icon);
    }

    fn set_control_handler<F>(&self, handler: F)
    where
        F: Fn(
                &str,
                u64,
                &Path,
                &AppControlEndpoint,
                &str,
                &str,
                Duration,
            ) -> Result<ProviderControlReply, ProviderControlFailure>
            + Send
            + Sync
            + 'static,
    {
        *self.on_control.lock().expect("lock on_control") = Some(Arc::new(handler));
    }
}

impl ConnectRuntimeBackend for MockBackend {
    fn find_registered_app(&self, app_id: &str) -> Result<Option<RegisteredAppMeta>, String> {
        if let Some(err) = self.registry_error.lock().expect("lock").clone() {
            return Err(err);
        }
        Ok(self.apps.lock().expect("lock apps").get(app_id).cloned())
    }

    fn inspect_runtime(
        &self,
        app_id: &str,
        expected_exe_path: &Path,
    ) -> Result<ManagedRuntimeState, String> {
        let guard = self.runtimes.lock().expect("lock runtimes");
        let Some(entry) = guard.get(app_id) else {
            return Ok(ManagedRuntimeState::NotRunning);
        };
        if matches!(entry.state, ManagedRuntimeState::NotRunning) {
            return Ok(ManagedRuntimeState::NotRunning);
        }
        if !same_executable_path(&entry.exe_path, expected_exe_path) {
            return Ok(ManagedRuntimeState::PathMismatch);
        }
        Ok(entry.state.clone())
    }

    fn is_instance_current(
        &self,
        app_id: &str,
        instance_seq: u64,
        expected_exe_path: &Path,
    ) -> Result<bool, String> {
        Ok(self
            .runtimes
            .lock()
            .expect("lock runtimes")
            .get(app_id)
            .filter(|entry| same_executable_path(&entry.exe_path, expected_exe_path))
            .and_then(|entry| entry.current_seq)
            == Some(instance_seq))
    }

    fn request_connection(
        &self,
        app_id: &str,
        instance_seq: u64,
        expected_exe_path: &Path,
        endpoint: &AppControlEndpoint,
        protocol: &str,
        version: &str,
        timeout: Duration,
    ) -> Result<ProviderControlReply, ProviderControlFailure> {
        self.control_calls.fetch_add(1, Ordering::SeqCst);
        let handler = self.on_control.lock().expect("lock").clone();
        if let Some(handler) = handler {
            return handler(
                app_id,
                instance_seq,
                expected_exe_path,
                endpoint,
                protocol,
                version,
                timeout,
            );
        }
        Ok(ProviderControlReply {
            status: 200,
            body: br#"{"connection":{"baseUrl":"http://127.0.0.1:31245"}}"#.to_vec(),
        })
    }
}

struct MockHttpHandler {
    backend: Arc<MockBackend>,
    ordered_ids: Vec<String>,
    connect_timeout: Duration,
}

impl HostServiceHandler for MockHttpHandler {
    fn discover(&self, query: DiscoverQuery) -> Result<ServiceDiscoveryResponse, PlatformHttpError> {
        if let Some(err) = self.backend.registry_error.lock().expect("lock").clone() {
            return Err(PlatformHttpError::new(
                500,
                error_codes::INTERNAL_ERROR,
                err,
            ));
        }
        let map = self.backend.apps.lock().expect("lock apps");
        let apps: Vec<RegisteredAppMeta> = self
            .ordered_ids
            .iter()
            .filter_map(|id| map.get(id).cloned())
            .collect();
        drop(map);
        Ok(discover_services(&apps, &query, |app| {
            self.backend.icon_reads.fetch_add(1, Ordering::SeqCst);
            self.backend
                .icons
                .lock()
                .expect("lock icons")
                .get(&app.app_id)
                .cloned()
                .flatten()
        }))
    }

    fn connect(&self, request: ConnectRequest) -> Result<Value, PlatformHttpError> {
        connect_service(self.backend.as_ref(), &request, self.connect_timeout)
    }
}


mod connect_and_lifecycle;
mod protocol_and_discovery;
mod updates_and_isolation;

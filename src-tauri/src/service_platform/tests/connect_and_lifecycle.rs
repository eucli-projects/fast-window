use super::*;

// =========================================================================
// Group 4: POST /services/connect Precision, States, Timeout, Transparency, Spoofing (A03, A05, A06, A07)
// =========================================================================

#[test]
fn validates_connect_request_body_strictly() {
    let ok = parse_connect_request(
        br#"{"appId":"folders","protocol":"text-selection.actions","version":"1.0.0"}"#,
    )
    .expect("valid connect request");
    assert_eq!(ok.app_id, "folders");
    assert_eq!(ok.protocol, "text-selection.actions");
    assert_eq!(ok.version, "1.0.0");

    for bad in [
        b"{bad" as &[u8],
        b"{}",
        br#"{"appId":"","protocol":"text-selection.actions","version":"1.0.0"}"#,
        br#"{"appId":"bad/id","protocol":"text-selection.actions","version":"1.0.0"}"#,
        br#"{"appId":"folders","protocol":"BAD","version":"1.0.0"}"#,
        br#"{"appId":"folders","protocol":"text-selection.actions","version":"1.0"}"#,
        br#"{"appId":"folders","protocol":"text-selection.actions","version":" 1.0.0 "}"#,
    ] {
        let err = parse_connect_request(bad).expect_err("must reject invalid connect body");
        assert_eq!(err.status, 400);
        assert_eq!(err.error.code, error_codes::INVALID_REQUEST);
    }
}

#[test]
fn connect_verifies_registration_declaration_and_exact_version_without_fallback() {
    let dir = TempTestDir::new("connect-decl");
    let folders = dir.create_app(
        "folders",
        "收藏集",
        "folders.exe",
        Some(
            r#"{
              "schemaVersion": "1.0.0",
              "services": [
                { "protocol": "text-selection.actions", "version": "1.0.0" },
                { "protocol": "text-selection.actions", "version": "2.0.0" },
                { "protocol": "BROKEN_OTHER", "version": "bad" },
                { "protocol": "filesystem.search", "version": "1.0.0" },
                { "protocol": "filesystem.search", "version": "1.0.0" }
              ]
            }"#,
        ),
    );
    let broken_file = dir.create_app("broken", "Broken", "broken.exe", Some("{broken"));
    let unsupported = dir.create_app(
        "unsupported",
        "Unsupported",
        "u.exe",
        Some(r#"{"schemaVersion":"9.0.0","services":[]}"#),
    );
    let plain = dir.create_app("plain", "Plain", "plain.exe", None);

    let backend = Arc::new(MockBackend::new(vec![
        folders,
        broken_file,
        unsupported,
        plain,
    ]));
    backend.set_runtime(
        "folders",
        ManagedRuntimeState::ControlReady {
            instance_seq: 1,
            endpoint: AppControlEndpoint {
                url: "http://127.0.0.1:1".to_string(),
                token: "tok".to_string(),
            },
        },
    );

    // 1. 未注册 -> 404 FW_HOST_APP_NOT_REGISTERED
    let err = connect_service(
        backend.as_ref(),
        &ConnectRequest {
            app_id: "ghost".to_string(),
            protocol: "text-selection.actions".to_string(),
            version: "1.0.0".to_string(),
        },
        SERVICE_CONNECTION_TIMEOUT,
    )
    .unwrap_err();
    assert_eq!(err.status, 404);
    assert_eq!(err.error.code, error_codes::APP_NOT_REGISTERED);

    // 2. 无声明文件 -> 404 FW_HOST_SERVICE_NOT_DECLARED
    let err = connect_service(
        backend.as_ref(),
        &ConnectRequest {
            app_id: "plain".to_string(),
            protocol: "text-selection.actions".to_string(),
            version: "1.0.0".to_string(),
        },
        SERVICE_CONNECTION_TIMEOUT,
    )
    .unwrap_err();
    assert_eq!(err.status, 404);
    assert_eq!(err.error.code, error_codes::SERVICE_NOT_DECLARED);

    // 3. 声明损坏 -> 409 FW_HOST_INVALID_DECLARATION
    let err = connect_service(
        backend.as_ref(),
        &ConnectRequest {
            app_id: "broken".to_string(),
            protocol: "text-selection.actions".to_string(),
            version: "1.0.0".to_string(),
        },
        SERVICE_CONNECTION_TIMEOUT,
    )
    .unwrap_err();
    assert_eq!(err.status, 409);
    assert_eq!(err.error.code, error_codes::INVALID_DECLARATION);

    // 4. schema 不支持 -> 409 FW_HOST_UNSUPPORTED_SCHEMA
    let err = connect_service(
        backend.as_ref(),
        &ConnectRequest {
            app_id: "unsupported".to_string(),
            protocol: "text-selection.actions".to_string(),
            version: "1.0.0".to_string(),
        },
        SERVICE_CONNECTION_TIMEOUT,
    )
    .unwrap_err();
    assert_eq!(err.status, 409);
    assert_eq!(err.error.code, error_codes::UNSUPPORTED_SCHEMA);

    // 5. 缺失精确版本（不自动降级或升级）-> 404 FW_HOST_VERSION_NOT_DECLARED
    for missing_ver in ["1.0.1", "3.0.0", "1.0.0+build1"] {
        let err = connect_service(
            backend.as_ref(),
            &ConnectRequest {
                app_id: "folders".to_string(),
                protocol: "text-selection.actions".to_string(),
                version: missing_ver.to_string(),
            },
            SERVICE_CONNECTION_TIMEOUT,
        )
        .unwrap_err();
        assert_eq!(err.status, 404);
        assert_eq!(err.error.code, error_codes::VERSION_NOT_DECLARED);
    }

    // 6. 目标三元组重复冲突 -> 409 FW_HOST_DUPLICATE_SERVICE
    let err = connect_service(
        backend.as_ref(),
        &ConnectRequest {
            app_id: "folders".to_string(),
            protocol: "filesystem.search".to_string(),
            version: "1.0.0".to_string(),
        },
        SERVICE_CONNECTION_TIMEOUT,
    )
    .unwrap_err();
    assert_eq!(err.status, 409);
    assert_eq!(err.error.code, error_codes::DUPLICATE_SERVICE);

    // 7. 同一文件中有其他损坏项与重复项，但目标三元组本身合法 -> 放行连接！
    let ok = connect_service(
        backend.as_ref(),
        &ConnectRequest {
            app_id: "folders".to_string(),
            protocol: "text-selection.actions".to_string(),
            version: "2.0.0".to_string(),
        },
        SERVICE_CONNECTION_TIMEOUT,
    )
    .expect("valid target must succeed despite unrelated sibling errors");
    assert_eq!(ok["connection"]["baseUrl"], "http://127.0.0.1:31245");
}

#[test]
fn connect_reports_runtime_states_immediately_without_waking_or_polling() {
    let dir = TempTestDir::new("runtime-states");
    let app = dir.create_app(
        "folders",
        "收藏集",
        "folders.exe",
        Some(r#"{"schemaVersion":"1.0.0","services":[{"protocol":"text-selection.actions","version":"1.0.0"}]}"#),
    );
    let backend = Arc::new(MockBackend::new(vec![app]));
    let req = ConnectRequest {
        app_id: "folders".to_string(),
        protocol: "text-selection.actions".to_string(),
        version: "1.0.0".to_string(),
    };

    for (state, expected_code) in [
        (ManagedRuntimeState::NotRunning, error_codes::APP_NOT_RUNNING),
        (ManagedRuntimeState::Starting, error_codes::APP_STARTING),
        (
            ManagedRuntimeState::ControlNotReady,
            error_codes::SERVICE_NOT_READY,
        ),
    ] {
        backend.set_runtime("folders", state);
        let started = Instant::now();
        let err = connect_service(backend.as_ref(), &req, SERVICE_CONNECTION_TIMEOUT).unwrap_err();
        assert!(started.elapsed() < Duration::from_millis(100));
        assert_eq!(err.status, 503);
        assert_eq!(err.error.code, expected_code);
    }

    assert_eq!(
        backend.control_calls.load(Ordering::SeqCst),
        0,
        "未就绪状态不得发送任何控制通道请求"
    );
}

#[test]
fn forwards_arbitrary_nested_connection_objects_verbatim_and_validates_errors() {
    let complex_http = json!({
        "baseUrl": "http://127.0.0.1:31245",
        "nested": { "scheme": "bearer", "scopes": ["read", "write"], "enabled": true, "nullable": null },
        "versionTag": 2,
        "unknownCustomField": { "arr": [1, 2.5, false, {"k": "v"}] }
    });
    let r1 = parse_provider_control_reply(
        200,
        json!({ "connection": complex_http }).to_string().as_bytes(),
    )
    .expect("complex http connection");
    assert_eq!(r1, json!({ "connection": complex_http }));

    let complex_pipe = json!({
        "transport": "named-pipe",
        "pipeName": "\\\\.\\pipe\\fast-window-folders",
        "framing": { "codec": "length-prefixed", "maxFrameBytes": 1048576 }
    });
    let r2 = parse_provider_control_reply(
        200,
        json!({ "ok": true, "connection": complex_pipe })
            .to_string()
            .as_bytes(),
    )
    .expect("complex pipe connection");
    assert_eq!(r2, json!({ "connection": complex_pipe }));

    // FW_APP_ 显式错误原码保留且 HTTP 状态按规范映射
    let e_not_ready = parse_provider_control_reply(
        503,
        r#"{"error":{"code":"FW_APP_SERVICE_NOT_READY","message":"业务库正在初始化"}}"#.as_bytes(),
    )
    .unwrap_err();
    assert_eq!(e_not_ready.status, 503);
    assert_eq!(e_not_ready.error.code, "FW_APP_SERVICE_NOT_READY");
    assert_eq!(e_not_ready.error.message, "业务库正在初始化");

    let e_unavail = parse_provider_control_reply(
        503,
        r#"{"error":{"code":"FW_APP_SERVICE_UNAVAILABLE","message":"已禁用服务"}}"#.as_bytes(),
    )
    .unwrap_err();
    assert_eq!(e_unavail.status, 503);
    assert_eq!(e_unavail.error.code, "FW_APP_SERVICE_UNAVAILABLE");

    let e_conn_failed = parse_provider_control_reply(
        500,
        r#"{"error":{"code":"FW_APP_CONNECTION_INFO_FAILED","message":"业务端口未监听"}}"#
            .as_bytes(),
    )
    .unwrap_err();
    assert_eq!(e_conn_failed.status, 502);
    assert_eq!(e_conn_failed.error.code, "FW_APP_CONNECTION_INFO_FAILED");

    // 提供方冒充 FW_HOST_ 错误码必须被拦截为 502 FW_HOST_INVALID_RESPONSE
    let e_spoof = parse_provider_control_reply(
        503,
        r#"{"error":{"code":"FW_HOST_APP_NOT_RUNNING","message":"假冒宿主错误"}}"#.as_bytes(),
    )
    .unwrap_err();
    assert_eq!(e_spoof.status, 502);
    assert_eq!(e_spoof.error.code, error_codes::INVALID_RESPONSE);

    // 各类非法响应 -> 502 FW_HOST_INVALID_RESPONSE
    for (status, body) in [
        (200, b"not json" as &[u8]),
        (200, br#"{}"#),
        (200, br#"{"connection":null}"#),
        (200, br#"{"connection":"http://127.0.0.1:1"}"#),
        (200, br#"{"connection":[]}"#),
        (200, br#"{"ok":false,"connection":{"baseUrl":"x"}}"#),
        (
            200,
            br#"{"connection":{"a":1},"error":{"code":"FW_APP_INTERNAL_ERROR","message":"x"}}"#,
        ),
        (500, br#"{"ok":false,"error":"plain text error"}"#),
        (500, b""),
    ] {
        let err = parse_provider_control_reply(status, body).unwrap_err();
        assert_eq!(err.status, 502, "status={status}");
        assert_eq!(err.error.code, error_codes::INVALID_RESPONSE);
    }
}

#[test]
fn discards_late_response_when_provider_exits_or_replaces_during_connect() {
    let dir = TempTestDir::new("process-switch");
    let app = dir.create_app(
        "folders",
        "收藏集",
        "folders.exe",
        Some(r#"{"schemaVersion":"1.0.0","services":[{"protocol":"text-selection.actions","version":"1.0.0"}]}"#),
    );
    let backend = Arc::new(MockBackend::new(vec![app]));
    backend.set_runtime(
        "folders",
        ManagedRuntimeState::ControlReady {
            instance_seq: 10,
            endpoint: AppControlEndpoint {
                url: "http://127.0.0.1:1".to_string(),
                token: "tok-old".to_string(),
            },
        },
    );

    // 模拟在 getServiceConnection 返回前，目标进程已退出并换成了新进程（instance_seq=11）
    let backend_for_cb = Arc::clone(&backend);
    backend.set_control_handler(move |app_id, _seq, _exe, _ep, _proto, _ver, _timeout| {
        backend_for_cb.set_runtime(app_id, ManagedRuntimeState::Starting);
        backend_for_cb.set_current_seq(app_id, Some(11));
        Ok(ProviderControlReply {
            status: 200,
            body: br#"{"connection":{"baseUrl":"http://127.0.0.1:9999","stale":true}}"#.to_vec(),
        })
    });

    let err = connect_service(
        backend.as_ref(),
        &ConnectRequest {
            app_id: "folders".to_string(),
            protocol: "text-selection.actions".to_string(),
            version: "1.0.0".to_string(),
        },
        SERVICE_CONNECTION_TIMEOUT,
    )
    .unwrap_err();

    assert_eq!(err.status, 503);
    assert_eq!(err.error.code, error_codes::APP_STARTING);
}

#[test]
fn real_loopback_control_channel_enforces_3s_timeout_and_zero_retries() {
    let listener = TcpListener::bind(("127.0.0.1", 0)).expect("bind hanging provider");
    let provider_addr = listener.local_addr().expect("provider addr");
    let received_requests = Arc::new(AtomicUsize::new(0));
    let received_clone = Arc::clone(&received_requests);
    let (closed_tx, closed_rx) = mpsc::channel();

    let provider = thread::spawn(move || {
        let (mut stream, _) = listener.accept().expect("accept host");
        let req = local_http::read_request(&mut stream).expect("read control request");
        received_clone.fetch_add(1, Ordering::SeqCst);
        assert_eq!(req.method, "POST");
        assert_eq!(req.path, "/control");
        assert_eq!(req.header("x-fw-control-token"), Some("provider-secret"));
        let body: Value = serde_json::from_slice(&req.body).expect("control json");
        assert_eq!(body["action"], "getServiceConnection");
        assert_eq!(body["protocol"], "text-selection.actions");
        assert_eq!(body["version"], "1.0.0");

        // 刻意不回包，等待宿主按 3 秒上限断开
        stream
            .set_read_timeout(Some(Duration::from_millis(50)))
            .expect("set timeout");
        let wait_start = Instant::now();
        let mut buf = [0u8; 32];
        loop {
            match stream.read(&mut buf) {
                Ok(0) => break,
                Ok(_) => continue,
                Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {
                    assert!(
                        wait_start.elapsed() < Duration::from_secs(6),
                        "宿主未在合理时间内关闭超时的下游连接"
                    );
                }
                Err(_) => break,
            }
        }
        let _ = closed_tx.send(wait_start.elapsed());
    });

    let started = Instant::now();
    let result = crate::app_lifecycle::request_service_connection(
        &AppControlEndpoint {
            url: format!("http://{provider_addr}"),
            token: "provider-secret".to_string(),
        },
        "text-selection.actions",
        "1.0.0",
        SERVICE_CONNECTION_TIMEOUT,
        || true,
    );
    let elapsed = started.elapsed();

    assert!(
        matches!(result, Err(ProviderControlFailure::Timeout)),
        "expected Timeout, got {result:?}"
    );
    assert!(
        elapsed >= Duration::from_millis(2_850) && elapsed <= Duration::from_millis(3_800),
        "超时必须在 3 秒上限附近完成: {elapsed:?}"
    );
    assert_eq!(
        received_requests.load(Ordering::SeqCst),
        1,
        "不得自动重试，仅允许发出 1 次控制请求"
    );
    let downstream_closed = closed_rx
        .recv_timeout(Duration::from_secs(2))
        .expect("下游连接应被关闭");
    assert!(downstream_closed <= Duration::from_secs(4));
    provider.join().expect("join provider");
}

#[test]
fn hanging_connect_does_not_block_concurrent_discover_and_host_never_caches_connection() {
    let dir = TempTestDir::new("concurrent-nocache");
    let slow_app = dir.create_app(
        "slow-provider",
        "Slow Provider",
        "slow.exe",
        Some(r#"{"schemaVersion":"1.0.0","services":[{"protocol":"text-selection.actions","version":"1.0.0"}]}"#),
    );
    let fast_app = dir.create_app(
        "fast-provider",
        "Fast Provider",
        "fast.exe",
        Some(r#"{"schemaVersion":"1.0.0","services":[{"protocol":"text-selection.actions","version":"1.0.0"}]}"#),
    );
    let ordered_ids = vec![slow_app.app_id.clone(), fast_app.app_id.clone()];
    let backend = Arc::new(MockBackend::new(vec![slow_app, fast_app]));
    for id in ["slow-provider", "fast-provider"] {
        backend.set_runtime(
            id,
            ManagedRuntimeState::ControlReady {
                instance_seq: 1,
                endpoint: AppControlEndpoint {
                    url: "http://127.0.0.1:1".to_string(),
                    token: "tok".to_string(),
                },
            },
        );
    }
    let fast_seq = Arc::new(AtomicUsize::new(0));
    let fast_seq_cb = Arc::clone(&fast_seq);
    backend.set_control_handler(move |app_id, _seq, _exe, _ep, _proto, _ver, _timeout| {
        if app_id == "slow-provider" {
            wait_for(Duration::from_millis(900));
            return Err(ProviderControlFailure::Timeout);
        }
        let n = fast_seq_cb.fetch_add(1, Ordering::SeqCst) + 1;
        Ok(ProviderControlReply {
            status: 200,
            body: json!({ "connection": { "port": 40000 + n } })
                .to_string()
                .into_bytes(),
        })
    });

    let handler = Arc::new(MockHttpHandler {
        backend,
        ordered_ids,
        connect_timeout: Duration::from_secs(1),
    });
    let (addr, server) = start_http_host(handler, 4);

    let slow_client = thread::spawn(move || {
        send_raw_http(
            addr,
            &http_post(
                "/services/connect",
                Some(TEST_HOST_TOKEN),
                r#"{"appId":"slow-provider","protocol":"text-selection.actions","version":"1.0.0"}"#,
            ),
        )
    });
    wait_for(Duration::from_millis(120));

    let (discover_elapsed, s_disc, _) = send_raw_http(
        addr,
        &http_get("/services?protocol=text-selection.actions", Some(TEST_HOST_TOKEN)),
    );
    assert_eq!(s_disc, 200);
    assert!(
        discover_elapsed < Duration::from_millis(300),
        "慢连接不得阻塞并发发现: {discover_elapsed:?}"
    );

    let (_, s_c1, b_c1) = send_raw_http(
        addr,
        &http_post(
            "/services/connect",
            Some(TEST_HOST_TOKEN),
            r#"{"appId":"fast-provider","protocol":"text-selection.actions","version":"1.0.0"}"#,
        ),
    );
    let (_, s_c2, b_c2) = send_raw_http(
        addr,
        &http_post(
            "/services/connect",
            Some(TEST_HOST_TOKEN),
            r#"{"appId":"fast-provider","protocol":"text-selection.actions","version":"1.0.0"}"#,
        ),
    );
    assert_eq!(s_c1, 200);
    assert_eq!(s_c2, 200);
    assert_eq!(b_c1["connection"]["port"], 40001);
    assert_eq!(
        b_c2["connection"]["port"], 40002,
        "宿主绝不缓存连接对象，每次连接都向提供方现场索取"
    );

    let (_, s_slow, b_slow) = slow_client.join().expect("join slow client");
    assert_eq!(s_slow, 504);
    assert_eq!(b_slow["error"]["code"], error_codes::CONNECTION_TIMEOUT);
    server.join().expect("join server");
}

#[test]
fn real_loopback_control_channel_aborts_early_when_instance_changes() {
    let listener = TcpListener::bind(("127.0.0.1", 0)).expect("bind provider");
    let provider_addr = listener.local_addr().expect("provider addr");
    let (accepted_tx, accepted_rx) = mpsc::channel();
    let provider = thread::spawn(move || {
        let (mut stream, _) = listener.accept().expect("accept");
        let _ = local_http::read_request(&mut stream);
        let _ = accepted_tx.send(());
        wait_for(Duration::from_secs(2));
    });

    let alive = Arc::new(std::sync::atomic::AtomicBool::new(true));
    let alive_check = Arc::clone(&alive);
    let killer = thread::spawn(move || {
        let _ = accepted_rx.recv_timeout(Duration::from_secs(1));
        wait_for(Duration::from_millis(120));
        alive.store(false, Ordering::SeqCst);
    });

    let started = Instant::now();
    let result = crate::app_lifecycle::request_service_connection(
        &AppControlEndpoint {
            url: format!("http://{provider_addr}"),
            token: "tok".to_string(),
        },
        "text-selection.actions",
        "1.0.0",
        SERVICE_CONNECTION_TIMEOUT,
        move || alive_check.load(Ordering::SeqCst),
    );
    let elapsed = started.elapsed();

    assert!(
        matches!(result, Err(ProviderControlFailure::InstanceChanged)),
        "expected InstanceChanged, got {result:?}"
    );
    assert!(
        elapsed < Duration::from_secs(1),
        "实例切换应立即中止等待，而不是等满 3 秒: {elapsed:?}"
    );
    killer.join().expect("join killer");
    provider.join().expect("join provider");
}


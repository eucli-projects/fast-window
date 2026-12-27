use super::*;

// =========================================================================
// Group 1: Protocol ID, SemVer 2.0.0, & FW_APP_ Error Code Validation
// =========================================================================

#[test]
fn validates_protocol_ids_strictly() {
    for valid in [
        "text-selection.actions",
        "filesystem.search",
        "ai.chat",
        "notes.quick-capture",
        "a.b",
    ] {
        assert!(is_valid_protocol_id(valid), "expected valid: {valid}");
    }

    for invalid in [
        "",
        "text-selection",
        "text-selection.actions.extra",
        "Text-Selection.actions",
        "text_selection.actions",
        "text-selection.v1",
        "v2.actions",
        "-text.actions",
        "text-.actions",
        "text--selection.actions",
        "text.-actions",
        "text.actions-",
        " text-selection.actions",
        "text-selection.actions ",
        ".actions",
        "text.",
    ] {
        assert!(!is_valid_protocol_id(invalid), "expected invalid: {invalid}");
    }
}

#[test]
fn validates_semver_strictly() {
    for valid in [
        "0.0.1",
        "1.0.0",
        "2.10.30",
        "1.0.0-alpha",
        "1.0.0-alpha.1",
        "1.0.0-0.3.7",
        "1.0.0-x-y-z.--",
        "1.0.0+20130313144700",
        "1.0.0-beta+exp.sha.5114f85",
    ] {
        assert!(is_valid_semver(valid), "expected valid semver: {valid}");
    }

    for invalid in [
        "",
        "1",
        "1.0",
        "1.0.0.0",
        "v1.0.0",
        "01.0.0",
        "1.01.0",
        "1.0.01",
        "1.0.0-01",
        "1.0.0-",
        "1.0.0+",
        "1.0.0-alpha..1",
        "1.0.0+build..1",
        " 1.0.0",
        "1.0.0 ",
    ] {
        assert!(!is_valid_semver(invalid), "expected invalid semver: {invalid}");
    }
}

#[test]
fn validates_app_error_codes_and_maps_http_status() {
    assert!(is_valid_app_error_code("FW_APP_SERVICE_NOT_READY"));
    assert!(is_valid_app_error_code("FW_APP_SERVICE_UNAVAILABLE"));
    assert!(is_valid_app_error_code("FW_APP_CONNECTION_INFO_FAILED"));
    assert!(is_valid_app_error_code("FW_APP_INTERNAL_ERROR"));
    assert!(is_valid_app_error_code("FW_APP_CUSTOM_2"));

    assert!(!is_valid_app_error_code("FW_APP_"));
    assert!(!is_valid_app_error_code("FW_HOST_APP_NOT_RUNNING"));
    assert!(!is_valid_app_error_code("fw_app_lowercase"));
    assert!(!is_valid_app_error_code("FW_APP_BAD-CHAR"));
    assert!(!is_valid_app_error_code("UNKNOWN"));

    assert_eq!(http_status_for_app_error("FW_APP_SERVICE_NOT_READY"), 503);
    assert_eq!(http_status_for_app_error("FW_APP_SERVICE_UNAVAILABLE"), 503);
    assert_eq!(
        http_status_for_app_error("FW_APP_CONNECTION_INFO_FAILED"),
        502
    );
    assert_eq!(http_status_for_app_error("FW_APP_INTERNAL_ERROR"), 502);
    assert_eq!(http_status_for_app_error("FW_APP_CUSTOM_ERR"), 502);
}

// =========================================================================
// Group 2: Static Declaration Parsing, Path Resolution, & Error Isolation (A01, A02)
// =========================================================================

#[test]
fn resolves_declaration_sibling_to_fw_app_json_even_for_nested_executable() {
    let dir = TempTestDir::new("nested-exe");
    let app = dir.create_app(
        "nested",
        "Nested",
        "bin/nested.exe",
        Some(r#"{"schemaVersion":"1.0.0","services":[{"protocol":"text-selection.actions","version":"1.0.0"}]}"#),
    );
    // 放在 bin/ 下的伪造声明不应被误读，必须以 fw-app.json 同级为准
    std::fs::write(
        app.exe_path.parent().unwrap().join("fw-capabilities.json"),
        r#"{"schemaVersion":"1.0.0","services":[{"protocol":"fake.wrong","version":"9.9.9"}]}"#,
    )
    .expect("write fake nested declaration");

    let resolved = resolve_declaration_path_from_exe(&app.exe_path).expect("declaration path");
    assert_eq!(
        resolved,
        dir.path().join("nested").join("package").join("fw-capabilities.json")
    );
    let loaded = load_app_service_declaration(&app.app_id, &app.exe_path);
    assert!(loaded.diagnostics.is_empty());
    assert_eq!(loaded.valid.len(), 1);
    assert_eq!(loaded.valid[0].protocol, "text-selection.actions");
}

#[test]
fn missing_file_or_empty_services_means_no_services_without_error() {
    let dir = TempTestDir::new("empty-decl");
    let no_file = dir.create_app("plain", "Plain", "plain.exe", None);
    let empty_list = dir.create_app(
        "empty",
        "Empty",
        "empty.exe",
        Some(r#"{"schemaVersion":"1.0.0","services":[]}"#),
    );

    let r1 = load_app_service_declaration(&no_file.app_id, &no_file.exe_path);
    assert!(r1.valid.is_empty());
    assert!(r1.diagnostics.is_empty());
    assert!(r1.file_error.is_none());

    let r2 = load_app_service_declaration(&empty_list.app_id, &empty_list.exe_path);
    assert!(r2.valid.is_empty());
    assert!(r2.diagnostics.is_empty());
    assert!(r2.file_error.is_none());
}

#[test]
fn classifies_file_level_declaration_errors_without_index() {
    let dir = TempTestDir::new("file-errors");

    // 1. 不可读（用同名目录模拟）
    let unreadable = dir.create_app("dir-cap", "DirCap", "dir-cap.exe", None);
    std::fs::create_dir(
        unreadable
            .exe_path
            .parent()
            .unwrap()
            .join("fw-capabilities.json"),
    )
    .expect("create directory named fw-capabilities.json");
    let r_unreadable = load_app_service_declaration(&unreadable.app_id, &unreadable.exe_path);
    assert!(r_unreadable.valid.is_empty());
    assert_eq!(r_unreadable.diagnostics.len(), 1);
    assert_eq!(
        r_unreadable.diagnostics[0].code,
        error_codes::DECLARATION_UNREADABLE
    );
    assert_eq!(r_unreadable.diagnostics[0].index, None);

    // 2. 损坏 JSON
    let r_corrupt = parse_service_declaration_bytes("corrupt", b"{ not valid json");
    assert_eq!(r_corrupt.diagnostics.len(), 1);
    assert_eq!(
        r_corrupt.diagnostics[0].code,
        error_codes::INVALID_DECLARATION
    );
    assert_eq!(r_corrupt.diagnostics[0].index, None);

    // 3. 顶层非对象
    let r_array = parse_service_declaration_bytes("arr", b"[]");
    assert_eq!(r_array.diagnostics[0].code, error_codes::INVALID_DECLARATION);
    assert_eq!(r_array.diagnostics[0].index, None);

    // 4. 不支持的 schemaVersion（合法 SemVer 但 != 1.0.0）
    let r_unsupported = parse_service_declaration_bytes(
        "future",
        br#"{"schemaVersion":"2.0.0","services":[]}"#,
    );
    assert_eq!(r_unsupported.diagnostics.len(), 1);
    assert_eq!(
        r_unsupported.diagnostics[0].code,
        error_codes::UNSUPPORTED_SCHEMA
    );
    assert_eq!(r_unsupported.diagnostics[0].index, None);

    // 5. 非法 SemVer 的 schemaVersion -> INVALID_DECLARATION
    let r_bad_schema = parse_service_declaration_bytes(
        "bad-schema",
        br#"{"schemaVersion":"v1","services":[]}"#,
    );
    assert_eq!(
        r_bad_schema.diagnostics[0].code,
        error_codes::INVALID_DECLARATION
    );
    assert_eq!(r_bad_schema.diagnostics[0].index, None);

    // 6. 缺少 services 数组
    let r_no_services =
        parse_service_declaration_bytes("no-svc", br#"{"schemaVersion":"1.0.0"}"#);
    assert_eq!(
        r_no_services.diagnostics[0].code,
        error_codes::INVALID_DECLARATION
    );
    assert_eq!(r_no_services.diagnostics[0].index, None);
}

#[test]
fn isolates_invalid_items_and_all_duplicate_triples_while_keeping_valid_siblings() {
    let raw = br#"{
      "schemaVersion": "1.0.0",
      "services": [
        { "protocol": "text-selection.actions", "version": "1.0.0" },
        { "protocol": "BAD_PROTO", "version": "1.0.0" },
        { "protocol": "text-selection.actions", "version": "2.0.0" },
        { "protocol": "text-selection.actions", "version": "1.0.0" },
        "not-an-object",
        { "protocol": "filesystem.search", "version": "not-semver" },
        { "protocol": "filesystem.search", "version": "1.0.0" }
      ]
    }"#;

    let loaded = parse_service_declaration_bytes("folders", raw);

    // 冲突三元组 (folders, text-selection.actions, 1.0.0) 的第 0、3 项全部失效，不任取一条；
    // 合法兄弟项 text-selection.actions@2.0.0 和 filesystem.search@1.0.0 保持可用。
    assert_eq!(loaded.valid.len(), 2);
    assert_eq!(loaded.valid[0].protocol, "text-selection.actions");
    assert_eq!(loaded.valid[0].version, "2.0.0");
    assert_eq!(loaded.valid[1].protocol, "filesystem.search");
    assert_eq!(loaded.valid[1].version, "1.0.0");

    assert!(loaded.duplicate_targets.contains(&(
        "text-selection.actions".to_string(),
        "1.0.0".to_string()
    )));

    let dup_indices: Vec<usize> = loaded
        .diagnostics
        .iter()
        .filter(|d| d.code == error_codes::DUPLICATE_SERVICE)
        .filter_map(|d| d.index)
        .collect();
    assert_eq!(dup_indices, vec![0, 3], "重复三元组的全部冲突项都必须各自报错");

    let invalid_indices: Vec<usize> = loaded
        .diagnostics
        .iter()
        .filter(|d| d.code == error_codes::INVALID_DECLARATION)
        .filter_map(|d| d.index)
        .collect();
    assert_eq!(invalid_indices, vec![1, 4, 5]);
}

// =========================================================================
// Group 3: GET /services Discovery & HTTP Query / Auth / Retired Routes (A01, A02, A03)
// =========================================================================

#[test]
fn parses_discover_query_strictly_and_rejects_legacy_or_unknown_params() {
    let q = parse_discover_query("/services?protocol=text-selection.actions").expect("valid");
    assert_eq!(q.protocol, "text-selection.actions");
    assert!(!q.include_icon);

    let q_icon =
        parse_discover_query("/services?protocol=text-selection.actions&includeIcon=true")
            .expect("valid with icon");
    assert!(q_icon.include_icon);

    let q_no_icon =
        parse_discover_query("/services?protocol=text-selection.actions&includeIcon=false")
            .expect("valid explicit false");
    assert!(!q_no_icon.include_icon);

    for bad in [
        "/services",
        "/services?protocol=",
        "/services?protocol=INVALID",
        "/services?protocol=text-selection.actions&protocol=filesystem.search",
        "/services?protocol=text-selection.actions&appId=folders",
        "/services?protocol=text-selection.actions&launchPolicy=allowLaunch",
        "/services?protocol=text-selection.actions&includeIcon=1",
        "/services?protocol=text-selection.actions&includeIcon=true&includeIcon=false",
        "/services?protocol=text-selection.actions&extra=1",
    ] {
        let err = parse_discover_query(bad).expect_err(&format!("must reject {bad}"));
        assert_eq!(err.status, 400);
        assert_eq!(err.error.code, error_codes::INVALID_REQUEST);
    }
}

#[test]
fn discovery_merges_versions_isolates_errors_skips_icons_by_default_and_never_probes_runtime() {
    let dir = TempTestDir::new("discover-multi");
    let folders = dir.create_app(
        "folders",
        "收藏集",
        "folders.exe",
        Some(
            r#"{
              "schemaVersion": "1.0.0",
              "services": [
                { "protocol": "text-selection.actions", "version": "1.0.0" },
                { "protocol": "text-selection.actions", "version": "2.0.0" }
              ]
            }"#,
        ),
    );
    let everything = dir.create_app(
        "everything",
        "Everything",
        "everything.exe",
        Some(
            r#"{
              "schemaVersion": "1.0.0",
              "services": [
                { "protocol": "text-selection.actions", "version": "1.0.0" }
              ]
            }"#,
        ),
    );
    let empty = dir.create_app(
        "empty-app",
        "Empty",
        "empty.exe",
        Some(r#"{"schemaVersion":"1.0.0","services":[]}"#),
    );
    let no_decl = dir.create_app("shortcut-only", "Shortcut Only", "shortcut.exe", None);
    let broken = dir.create_app("broken-app", "Broken", "broken.exe", Some("{broken"));
    let dup_only = dir.create_app(
        "dup-only",
        "DupOnly",
        "dup.exe",
        Some(
            r#"{
              "schemaVersion": "1.0.0",
              "services": [
                { "protocol": "text-selection.actions", "version": "1.0.0" },
                { "protocol": "text-selection.actions", "version": "1.0.0" }
              ]
            }"#,
        ),
    );

    let ordered_ids = vec![
        folders.app_id.clone(),
        everything.app_id.clone(),
        empty.app_id.clone(),
        no_decl.app_id.clone(),
        broken.app_id.clone(),
        dup_only.app_id.clone(),
    ];
    let backend = Arc::new(MockBackend::new(vec![
        folders, everything, empty, no_decl, broken, dup_only,
    ]));
    // 只有 folders 在运行，everything 未运行：两者都必须被静态发现，且零运行时探测
    backend.set_runtime(
        "folders",
        ManagedRuntimeState::ControlReady {
            instance_seq: 1,
            endpoint: AppControlEndpoint {
                url: "http://127.0.0.1:1".to_string(),
                token: "secret-control-token".to_string(),
            },
        },
    );
    backend.set_icon(
        "folders",
        Some("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=".to_string()),
    );
    // everything 缺失图标：按需请求图标时应省略 icon 字段但保留提供方
    backend.set_icon("everything", None);

    let handler = Arc::new(MockHttpHandler {
        backend: Arc::clone(&backend),
        ordered_ids,
        connect_timeout: SERVICE_CONNECTION_TIMEOUT,
    });
    let (addr, server) = start_http_host(handler, 3);

    // 1. 默认发现：不读图标、不暴露 path / icon / token
    let (_, status, body) = send_raw_http(
        addr,
        &http_get("/services?protocol=text-selection.actions", Some(TEST_HOST_TOKEN)),
    );
    assert_eq!(status, 200);
    assert_eq!(body["protocol"], "text-selection.actions");
    assert_eq!(backend.control_calls.load(Ordering::SeqCst), 0);
    assert_eq!(backend.icon_reads.load(Ordering::SeqCst), 0);

    let providers = body["providers"].as_array().expect("providers array");
    assert_eq!(providers.len(), 2, "dup-only 与 broken 不得生成虚假提供方卡片");
    assert_eq!(providers[0]["appId"], "folders");
    assert_eq!(providers[0]["name"], "收藏集");
    assert_eq!(providers[0]["versions"], json!(["1.0.0", "2.0.0"]));
    assert!(providers[0].get("icon").is_none());
    assert!(providers[0].get("path").is_none());
    assert_eq!(providers[1]["appId"], "everything");
    assert_eq!(providers[1]["versions"], json!(["1.0.0"]));

    let errors = body["errors"].as_array().expect("errors array");
    assert!(errors
        .iter()
        .any(|e| e["appId"] == "broken-app" && e["code"] == error_codes::INVALID_DECLARATION && e.get("index").is_none()));
    assert!(errors
        .iter()
        .any(|e| e["appId"] == "dup-only" && e["code"] == error_codes::DUPLICATE_SERVICE && e["index"] == 0));
    assert!(errors
        .iter()
        .any(|e| e["appId"] == "dup-only" && e["code"] == error_codes::DUPLICATE_SERVICE && e["index"] == 1));

    // 2. includeIcon=true：按需读取图标，缺失图标省略字段但保留提供方
    let (_, status, body) = send_raw_http(
        addr,
        &http_get(
            "/services?protocol=text-selection.actions&includeIcon=true",
            Some(TEST_HOST_TOKEN),
        ),
    );
    assert_eq!(status, 200);
    assert_eq!(backend.icon_reads.load(Ordering::SeqCst), 2);
    assert_eq!(
        body["providers"][0]["icon"],
        "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="
    );
    assert!(body["providers"][1].get("icon").is_none());

    // 3. 无匹配协议返回成功空集
    let (_, status, body) = send_raw_http(
        addr,
        &http_get("/services?protocol=unmatched.service", Some(TEST_HOST_TOKEN)),
    );
    assert_eq!(status, 200);
    assert_eq!(body["protocol"], "unmatched.service");
    assert_eq!(body["providers"], json!([]));

    server.join().expect("join server");
}

#[test]
fn enforces_session_auth_and_retires_all_legacy_routes() {
    let backend = Arc::new(MockBackend::new(Vec::new()));
    let handler = Arc::new(MockHttpHandler {
        backend,
        ordered_ids: Vec::new(),
        connect_timeout: SERVICE_CONNECTION_TIMEOUT,
    });
    let (addr, server) = start_http_host(handler, 7);

    // 缺令牌 / 错令牌 -> 401 FW_HOST_INVALID_SESSION
    let (_, s1, b1) = send_raw_http(addr, &http_get("/services?protocol=a.b", None));
    assert_eq!(s1, 401);
    assert_eq!(b1["error"]["code"], error_codes::INVALID_SESSION);

    let (_, s2, b2) = send_raw_http(addr, &http_get("/services?protocol=a.b", Some("wrong-token")));
    assert_eq!(s2, 401);
    assert_eq!(b2["error"]["code"], error_codes::INVALID_SESSION);

    // 旧能力路由彻底返回 404 FW_HOST_INVALID_REQUEST
    let (_, s3, b3) = send_raw_http(addr, &http_get("/capabilities", Some(TEST_HOST_TOKEN)));
    assert_eq!(s3, 404);
    assert_eq!(b3["error"]["code"], error_codes::INVALID_REQUEST);

    let (_, s4, b4) = send_raw_http(
        addr,
        &http_post("/capability/invoke", Some(TEST_HOST_TOKEN), "{}"),
    );
    assert_eq!(s4, 404);
    assert_eq!(b4["error"]["code"], error_codes::INVALID_REQUEST);

    let (_, s5, b5) = send_raw_http(
        addr,
        &http_post("/capability/query-options", Some(TEST_HOST_TOKEN), "{}"),
    );
    assert_eq!(s5, 404);
    assert_eq!(b5["error"]["code"], error_codes::INVALID_REQUEST);

    // 方法错误 -> 405 FW_HOST_INVALID_REQUEST
    let (_, s6, b6) = send_raw_http(addr, &http_post("/services", Some(TEST_HOST_TOKEN), "{}"));
    assert_eq!(s6, 405);
    assert_eq!(b6["error"]["code"], error_codes::INVALID_REQUEST);

    let (_, s7, b7) = send_raw_http(addr, &http_get("/services/connect", Some(TEST_HOST_TOKEN)));
    assert_eq!(s7, 405);
    assert_eq!(b7["error"]["code"], error_codes::INVALID_REQUEST);

    server.join().expect("join server");
}


use super::*;

// =========================================================================
// Group 6: Declaration Lifecycle via Overlay Install / Update / Withdraw / Rollback (A04)
// =========================================================================

#[test]
fn declaration_updates_and_rollback_keep_discovery_and_connect_accurate_and_user_data_intact() {
    let dir = TempTestDir::new("overlay-a04");
    let app_container = dir.path().join("folders");
    let package_dir = app_container.join("package");
    let data_dir = app_container.join("data");
    std::fs::create_dir_all(&data_dir).expect("create data dir");
    let user_data_file = data_dir.join("collections.json");
    std::fs::write(&user_data_file, r#"{"userCollections":["work"]}"#).expect("write user data");

    let write_pkg = |tmp: &Path, version: &str, cap_json: Option<&str>| {
        let _ = std::fs::remove_dir_all(tmp);
        std::fs::create_dir_all(tmp).expect("create tmp");
        std::fs::write(
            tmp.join("fw-app.json"),
            json!({
                "type": "desktop-app",
                "id": "folders",
                "name": "收藏集",
                "version": version,
                "package": { "windowsExecutable": "folders.exe" },
                "commands": [{ "id": "open", "title": "打开收藏集" }]
            })
            .to_string(),
        )
        .expect("write manifest");
        std::fs::write(tmp.join("folders.exe"), version.as_bytes()).expect("write exe");
        if let Some(cap) = cap_json {
            std::fs::write(tmp.join("fw-capabilities.json"), cap).expect("write cap");
        }
    };

    let tmp = dir.path().join("staging");
    let exe_path = package_dir.join("folders.exe");
    let app_meta = || {
        vec![RegisteredAppMeta {
            app_id: "folders".to_string(),
            name: Some("收藏集".to_string()),
            exe_path: exe_path.clone(),
            persisted_icon: None,
        }]
    };
    let q_actions = DiscoverQuery {
        protocol: "text-selection.actions".to_string(),
        include_icon: false,
    };

    // 1. 首次安装 v1.0.0：声明 1.0.0
    write_pkg(
        &tmp,
        "1.0.0",
        Some(r#"{"schemaVersion":"1.0.0","services":[{"protocol":"text-selection.actions","version":"1.0.0"}]}"#),
    );
    begin_overlay_dir_from_tmp(&package_dir, &tmp, "v1")
        .expect("install v1")
        .commit()
        .expect("commit v1");
    let res = discover_services(&app_meta(), &q_actions, |_| None);
    assert_eq!(res.providers[0].versions, vec!["1.0.0"]);

    // 2. 升级 v1.1.0：增项 2.0.0
    write_pkg(
        &tmp,
        "1.1.0",
        Some(r#"{"schemaVersion":"1.0.0","services":[{"protocol":"text-selection.actions","version":"1.0.0"},{"protocol":"text-selection.actions","version":"2.0.0"}]}"#),
    );
    begin_overlay_dir_from_tmp(&package_dir, &tmp, "v2")
        .expect("update v2")
        .commit()
        .expect("commit v2");
    let res = discover_services(&app_meta(), &q_actions, |_| None);
    assert_eq!(res.providers[0].versions, vec!["1.0.0", "2.0.0"]);

    // 3. 升级 v2.0.0：撤下末项（显式空列表覆盖）-> 发现为空，无残留服务
    write_pkg(
        &tmp,
        "2.0.0",
        Some(r#"{"schemaVersion":"1.0.0","services":[]}"#),
    );
    begin_overlay_dir_from_tmp(&package_dir, &tmp, "v3")
        .expect("update v3")
        .commit()
        .expect("commit v3");
    let res = discover_services(&app_meta(), &q_actions, |_| None);
    assert!(res.providers.is_empty());
    assert!(res.errors.is_empty());

    // 4. 升级 v2.1.0（恢复 3.0.0）但在提交前失败回滚 -> 仍维持 v2.0.0 的空列表
    write_pkg(
        &tmp,
        "2.1.0",
        Some(r#"{"schemaVersion":"1.0.0","services":[{"protocol":"text-selection.actions","version":"3.0.0"}]}"#),
    );
    let pending = begin_overlay_dir_from_tmp(&package_dir, &tmp, "v4").expect("stage v4");
    pending.rollback().expect("rollback v4");
    let res = discover_services(&app_meta(), &q_actions, |_| None);
    assert!(res.providers.is_empty());
    assert_eq!(
        std::fs::read_to_string(&user_data_file).expect("read user data"),
        r#"{"userCollections":["work"]}"#,
        "升级与回滚全过程不得改动用户数据"
    );
}

// =========================================================================
// Group 7: Process Identity Consistency & Lazy Metadata/Icon Resolution Regressions
// =========================================================================

#[test]
fn connect_rejects_old_running_process_when_registered_path_switches_to_new_program() {
    let dir = TempTestDir::new("path-switch-before");
    let v1 = dir.create_app_in_dir(
        "folders-v1",
        "folders",
        "收藏集 V1",
        "folders.exe",
        Some(r#"{"schemaVersion":"1.0.0","services":[{"protocol":"text-selection.actions","version":"1.0.0"}]}"#),
    );
    let v2 = dir.create_app_in_dir(
        "folders-v2",
        "folders",
        "收藏集 V2",
        "folders.exe",
        Some(r#"{"schemaVersion":"1.0.0","services":[{"protocol":"text-selection.actions","version":"1.0.0"},{"protocol":"text-selection.actions","version":"2.0.0"}]}"#),
    );

    let backend = Arc::new(MockBackend::new(vec![v1.clone()]));
    backend.set_runtime_for_exe(
        "folders",
        v1.exe_path.clone(),
        ManagedRuntimeState::ControlReady {
            instance_seq: 1,
            endpoint: AppControlEndpoint {
                url: "http://127.0.0.1:43001".to_string(),
                token: "v1-ctrl".to_string(),
            },
        },
    );

    // 旧程序 V1 仍在运行期间，将同一 appId 的注册路径改为新程序 V2
    backend.upsert_app(v2);

    for ver in ["1.0.0", "2.0.0"] {
        let err = connect_service(
            backend.as_ref(),
            &ConnectRequest {
                app_id: "folders".to_string(),
                protocol: "text-selection.actions".to_string(),
                version: ver.to_string(),
            },
            SERVICE_CONNECTION_TIMEOUT,
        )
        .expect_err("注册路径切换后绝不能向旧进程索取连接");
        assert_eq!(err.status, 503);
        assert_eq!(err.error.code, error_codes::APP_NOT_RUNNING);
        assert!(
            err.error.message.contains("不一致") && err.error.message.contains("停止或重启"),
            "冲突说明应清晰提示路径不一致并交由用户停止或重启: {}",
            err.error.message
        );
    }

    assert_eq!(
        backend.control_calls.load(Ordering::SeqCst),
        0,
        "旧进程控制通道不得收到任何 getServiceConnection 请求"
    );
}

#[test]
fn connect_discards_late_reply_when_registered_path_switches_or_unregisters_mid_flight() {
    let dir = TempTestDir::new("path-switch-midflight");
    let v1 = dir.create_app_in_dir(
        "folders-v1",
        "folders",
        "收藏集 V1",
        "folders.exe",
        Some(r#"{"schemaVersion":"1.0.0","services":[{"protocol":"text-selection.actions","version":"1.0.0"}]}"#),
    );
    let v2 = dir.create_app_in_dir(
        "folders-v2",
        "folders",
        "收藏集 V2",
        "folders.exe",
        Some(r#"{"schemaVersion":"1.0.0","services":[{"protocol":"text-selection.actions","version":"1.0.0"}]}"#),
    );

    // 1. 请求在途时注册路径切换为 V2（V1 进程尚未退出，仍回 200）
    let backend = Arc::new(MockBackend::new(vec![v1.clone()]));
    backend.set_runtime_for_exe(
        "folders",
        v1.exe_path.clone(),
        ManagedRuntimeState::ControlReady {
            instance_seq: 7,
            endpoint: AppControlEndpoint {
                url: "http://127.0.0.1:43002".to_string(),
                token: "v1-ctrl".to_string(),
            },
        },
    );
    let backend_cb = Arc::clone(&backend);
    let v2_for_cb = v2.clone();
    backend.set_control_handler(move |_id, _seq, _exe, _ep, _proto, _ver, _timeout| {
        backend_cb.upsert_app(v2_for_cb.clone());
        Ok(ProviderControlReply {
            status: 200,
            body: br#"{"connection":{"baseUrl":"http://127.0.0.1:49999","from":"stale-v1"}}"#
                .to_vec(),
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
    .expect_err("在途改注册路径必须丢弃旧进程迟到应答");
    assert_eq!(err.status, 503);
    assert_eq!(err.error.code, error_codes::APP_NOT_RUNNING);

    // 2. 请求在途时目标应用取消注册 -> 丢弃旧进程迟到应答并返回 404 APP_NOT_REGISTERED
    let backend2 = Arc::new(MockBackend::new(vec![v1.clone()]));
    backend2.set_runtime_for_exe(
        "folders",
        v1.exe_path.clone(),
        ManagedRuntimeState::ControlReady {
            instance_seq: 8,
            endpoint: AppControlEndpoint {
                url: "http://127.0.0.1:43003".to_string(),
                token: "v1-ctrl".to_string(),
            },
        },
    );
    let backend2_cb = Arc::clone(&backend2);
    backend2.set_control_handler(move |id, _seq, _exe, _ep, _proto, _ver, _timeout| {
        backend2_cb.remove_app(id);
        Ok(ProviderControlReply {
            status: 200,
            body: br#"{"connection":{"baseUrl":"http://127.0.0.1:49998","from":"removed"}}"#
                .to_vec(),
        })
    });

    let err2 = connect_service(
        backend2.as_ref(),
        &ConnectRequest {
            app_id: "folders".to_string(),
            protocol: "text-selection.actions".to_string(),
            version: "1.0.0".to_string(),
        },
        SERVICE_CONNECTION_TIMEOUT,
    )
    .expect_err("在途取消注册必须丢弃迟到应答");
    assert_eq!(err2.status, 404);
    assert_eq!(err2.error.code, error_codes::APP_NOT_REGISTERED);
}

#[test]
fn discover_services_lazily_resolves_name_and_icon_only_for_matching_providers() {
    let dir = TempTestDir::new("lazy-discover");
    let mut matched = dir.create_app(
        "matched-app",
        "Matched",
        "matched.exe",
        Some(r#"{"schemaVersion":"1.0.0","services":[{"protocol":"text-selection.actions","version":"1.0.0"}]}"#),
    );
    // 清除持久化名称，验证名称回落只对命中应用触发
    matched.name = None;

    let mut unrelated_no_decl = dir.create_app("unrelated-plain", "Plain", "plain.exe", None);
    unrelated_no_decl.name = None;

    let mut unrelated_other_proto = dir.create_app(
        "unrelated-search",
        "Search",
        "search.exe",
        Some(r#"{"schemaVersion":"1.0.0","services":[{"protocol":"filesystem.search","version":"1.0.0"}]}"#),
    );
    unrelated_other_proto.name = None;

    let apps = vec![matched, unrelated_no_decl, unrelated_other_proto];
    let name_reads = Mutex::new(Vec::<String>::new());
    let icon_reads = Mutex::new(Vec::<String>::new());

    // includeIcon=false：名称回落仅读取 matched-app，图标零读取
    let res_no_icon = discover_services_with_resolvers(
        &apps,
        &DiscoverQuery {
            protocol: "text-selection.actions".to_string(),
            include_icon: false,
        },
        |meta| {
            name_reads.lock().unwrap().push(meta.app_id.clone());
            Some("来自清单的名称".to_string())
        },
        |meta| {
            icon_reads.lock().unwrap().push(meta.app_id.clone());
            Some("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=".to_string())
        },
    );
    assert_eq!(res_no_icon.providers.len(), 1);
    assert_eq!(res_no_icon.providers[0].name, "来自清单的名称");
    assert_eq!(*name_reads.lock().unwrap(), vec!["matched-app".to_string()]);
    assert!(icon_reads.lock().unwrap().is_empty());

    // includeIcon=true：名称回落与图标解析均仅触碰 matched-app，零触碰无关应用
    name_reads.lock().unwrap().clear();
    let res_with_icon = discover_services_with_resolvers(
        &apps,
        &DiscoverQuery {
            protocol: "text-selection.actions".to_string(),
            include_icon: true,
        },
        |meta| {
            name_reads.lock().unwrap().push(meta.app_id.clone());
            Some("来自清单的名称".to_string())
        },
        |meta| {
            icon_reads.lock().unwrap().push(meta.app_id.clone());
            Some("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=".to_string())
        },
    );
    assert_eq!(res_with_icon.providers.len(), 1);
    assert!(res_with_icon.providers[0].icon.is_some());
    assert_eq!(*name_reads.lock().unwrap(), vec!["matched-app".to_string()]);
    assert_eq!(*icon_reads.lock().unwrap(), vec!["matched-app".to_string()]);
}

// =========================================================================
// Property Tests (proptest! with failure_persistence: None)
// =========================================================================

proptest! {
    #![proptest_config(ProptestConfig {
        failure_persistence: None,
        cases: 256,
        ..ProptestConfig::default()
    })]

    #[test]
    fn arbitrary_bytes_declaration_parser_never_panics(bytes in prop::collection::vec(any::<u8>(), 0..512)) {
        let _ = parse_service_declaration_bytes("fuzz-app", &bytes);
    }

    #[test]
    fn arbitrary_connect_body_parser_never_panics(bytes in prop::collection::vec(any::<u8>(), 0..256)) {
        let _ = parse_connect_request(&bytes);
    }

    #[test]
    fn arbitrary_provider_reply_never_returns_forged_host_error_code(
        status in prop::sample::select(vec![200u16, 400, 404, 500, 502, 503]),
        code in "FW_HOST_[A-Z0-9_]{1,24}",
        msg in ".{1,32}",
    ) {
        let body = json!({ "error": { "code": code, "message": msg } }).to_string();
        let err = parse_provider_control_reply(status, body.as_bytes()).expect_err("must reject spoofed host code");
        prop_assert_eq!(err.status, 502);
        prop_assert_eq!(err.error.code, error_codes::INVALID_RESPONSE);
    }

    #[test]
    fn valid_generated_protocol_ids_always_pass(
        domain in "[a-z]{1,8}(-[a-z]{1,8}){0,2}",
        func in "[a-z]{1,8}(-[a-z]{1,8}){0,2}",
    ) {
        let proto = format!("{domain}.{func}");
        prop_assert!(is_valid_protocol_id(&proto));
    }

    #[test]
    fn valid_generated_semver_always_pass(
        major in 0u32..1000,
        minor in 0u32..1000,
        patch in 0u32..1000,
    ) {
        let ver = format!("{major}.{minor}.{patch}");
        prop_assert!(is_valid_semver(&ver));
    }
}


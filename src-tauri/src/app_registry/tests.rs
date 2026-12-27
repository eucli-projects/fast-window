use super::*;

#[cfg(test)]
mod unit_tests {
    use super::{
        compose_registered_app_view, extract_persisted_app_record, find_persisted_app_record_by_id,
        find_registered_app_meta_in_records, merge_app_view, registered_app_meta_from_persisted,
        resolve_registered_app_icon_data_url, validate_app_value,
    };
    use serde_json::{json, Value};

    fn manifest(name: &str) -> Value {
        json!({
            "id": "app-1",
            "name": name,
            "version": "2.0.0",
            "path": "C:/apps/app-1/app.exe",
            "icon": "data:image/svg+xml;base64,AAAA",
            "appKind": "desktop-app",
            "commands": [
                { "id": "open", "title": "Open Latest" },
                { "id": "extra", "title": "Extra" }
            ]
        })
    }

    #[test]
    fn accepts_valid_app_ids() {
        assert!(validate_app_value(&json!({ "id": "app-1" })).is_ok());
        assert!(validate_app_value(&json!({ "id": "app 1" })).is_err());
        assert!(validate_app_value(&json!({})).is_err());
    }

    #[test]
    fn compose_view_reads_app_content_from_record() {
        let record = json!({
            "id": "app-1",
            "path": "C:/apps/app-1/app.exe",
            "name": "My Name",
            "icon": "data:image/svg+xml;base64,MINE",
            "commands": [{ "id": "open", "title": "用户改名", "hotkey": "Alt+O" }]
        });

        let view = merge_app_view(&record, &manifest("App One"));

        assert_eq!(view["name"], "My Name");
        assert_eq!(view["icon"], "data:image/svg+xml;base64,MINE");
        let commands = view["commands"].as_array().unwrap();
        assert_eq!(commands.len(), 1);
        assert_eq!(commands[0]["title"], "用户改名");
        // 应用元数据实时读清单。
        assert_eq!(view["version"], "2.0.0");
        assert_eq!(view["appKind"], "desktop-app");
    }

    #[test]
    fn compose_view_falls_back_to_manifest_defaults_except_commands() {
        let record = json!({ "id": "app-1", "path": "C:/apps/app-1/app.exe" });

        let view = merge_app_view(&record, &manifest("App One"));

        assert_eq!(view["name"], "App One");
        assert_eq!(view["icon"], "data:image/svg+xml;base64,AAAA");
        let commands = view["commands"].as_array().unwrap();
        assert!(commands.is_empty(), "未显式登记快捷命令时不应回落清单默认快捷图标");
    }

    #[test]
    fn compose_view_keeps_empty_commands_and_ignores_non_array_commands() {
        let explicit_empty = json!({
            "id": "app-1",
            "path": "C:/apps/app-1/app.exe",
            "commands": []
        });
        let empty_view = merge_app_view(&explicit_empty, &manifest("App One"));
        assert_eq!(empty_view["commands"].as_array().map(Vec::len), Some(0));

        let malformed = json!({
            "id": "app-1",
            "path": "C:/apps/app-1/app.exe",
            "commands": "not-an-array"
        });
        let malformed_view = merge_app_view(&malformed, &manifest("App One"));
        assert_eq!(malformed_view["commands"].as_array().map(Vec::len), Some(0));
    }

    #[test]
    fn compose_view_keeps_record_content_regardless_of_manifest_version() {
        let record = json!({
            "id": "app-1",
            "path": "C:/apps/app-1/app.exe",
            "name": "My Name",
            "version": "1.0.0"
        });

        let view = merge_app_view(&record, &manifest("App One"));

        // 注册信息不携带版本快照，展示内容以注册信息为准。
        assert_eq!(view["name"], "My Name");
        assert_eq!(view["version"], "2.0.0");
    }

    #[test]
    fn compose_view_reads_host_config_from_record() {
        let record = json!({
            "id": "app-1",
            "path": "C:/apps/app-1/app.exe",
            "displayMode": "top",
            "hotkey": "Alt+A",
            "hotkeyLaunchBehavior": "runningOnly",
            "autoStart": true,
            "windowX": 10,
            "windowY": 20,
            "windowWidth": 800,
            "windowHeight": 600
        });

        let view = merge_app_view(&record, &manifest("App One"));

        assert_eq!(view["displayMode"], "top");
        assert_eq!(view["hotkey"], "Alt+A");
        assert_eq!(view["hotkeyLaunchBehavior"], "runningOnly");
        assert_eq!(view["autoStart"], true);
        assert_eq!(view["windowX"], 10);
        assert_eq!(view["windowWidth"], 800);
    }

    #[test]
    fn compose_view_defaults_display_mode_to_default() {
        let record = json!({ "id": "app-1", "path": "C:/apps/app-1/app.exe" });

        let view = merge_app_view(&record, &manifest("App One"));

        assert_eq!(view["displayMode"], "default");
        assert_eq!(view["autoStart"], false);
    }

    #[test]
    fn compose_view_without_manifest_keeps_record_content() {
        let record = json!({
            "id": "app-1",
            "path": "C:/missing/app.exe",
            "name": "My Name",
            "icon": "My Icon",
            "displayMode": "top",
            "hotkey": "Alt+A",
            "commands": [{ "id": "open", "title": "Old" }]
        });

        let view = compose_registered_app_view(&record);

        assert_eq!(view["name"], "My Name");
        assert_eq!(view["icon"], "My Icon");
        assert_eq!(view["displayMode"], "top");
        assert_eq!(view["hotkey"], "Alt+A");
        assert_eq!(view["commands"][0]["title"], "Old");
    }

    #[test]
    fn persisted_record_keeps_app_content_and_host_config() {
        let record = json!({
            "id": "app-1",
            "path": "C:/apps/app-1/app.exe",
            "name": "App One",
            "icon": "data:image/svg+xml;base64,AAAA",
            "displayMode": "window",
            "version": "2.0.0",
            "appKind": "desktop-app",
            "hotkey": "Alt+A",
            "hotkeyLaunchBehavior": "runningOnly",
            "autoStart": true,
            "windowX": 10,
            "windowY": 20,
            "windowWidth": 800,
            "windowHeight": 600,
            "commands": [{ "id": "open", "title": "Open Latest", "hotkey": "Alt+O" }],
            "availableCommands": []
        });

        let persisted = extract_persisted_app_record(&record).unwrap();
        let object = persisted.as_object().unwrap();

        assert_eq!(persisted["id"], "app-1");
        assert_eq!(persisted["path"], "C:/apps/app-1/app.exe");
        assert_eq!(persisted["name"], "App One");
        assert_eq!(persisted["icon"], "data:image/svg+xml;base64,AAAA");
        assert_eq!(persisted["displayMode"], "window");
        assert_eq!(persisted["hotkey"], "Alt+A");
        assert_eq!(persisted["hotkeyLaunchBehavior"], "runningOnly");
        assert_eq!(persisted["autoStart"], true);
        assert_eq!(persisted["windowX"], 10);
        assert_eq!(persisted["windowWidth"], 800);
        assert_eq!(persisted["commands"].as_array().unwrap().len(), 1);
        assert!(!object.contains_key("version"));
        assert!(!object.contains_key("appKind"));
        assert!(!object.contains_key("availableCommands"));
    }

    #[test]
    fn persisted_record_keeps_app_content_when_manifest_unavailable() {
        let record = json!({
            "id": "app-1",
            "path": "C:/missing/app.exe",
            "name": "My Name",
            "icon": "My Icon",
            "displayMode": "top",
            "version": "2.0.0",
            "appKind": "desktop-app"
        });

        let persisted = extract_persisted_app_record(&record).unwrap();

        assert_eq!(persisted["name"], "My Name");
        assert_eq!(persisted["icon"], "My Icon");
        assert_eq!(persisted["displayMode"], "top");
        assert!(persisted.get("version").is_none());
        assert!(persisted.get("appKind").is_none());
    }

    fn write_installed_test_app(root: &std::path::Path) -> std::path::PathBuf {
        let package_dir = root.join("app-1").join("package");
        std::fs::create_dir_all(&package_dir).expect("创建测试应用目录失败");
        std::fs::write(
            package_dir.join("fw-app.json"),
            r#"{
                "type": "desktop-app",
                "id": "app-1",
                "name": "Manifest Name",
                "version": "3.1.4",
                "package": { "windowsExecutable": "app-1.exe", "icon": "ICON" },
                "commands": [{ "id": "open", "title": "Manifest Open" }]
            }"#,
        )
        .expect("写入清单失败");
        let exe_path = package_dir.join("app-1.exe");
        std::fs::write(&exe_path, b"").expect("写入 exe 失败");
        exe_path
    }

    #[test]
    fn compose_view_reads_manifest_metadata_and_keeps_record_content() {
        let root = std::env::temp_dir().join(format!(
            "fw-app-registry-compose-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let exe_path = write_installed_test_app(&root);

        let record = json!({
            "id": "app-1",
            "path": exe_path.to_string_lossy(),
            "name": "记录名称",
            "icon": "记录图标",
            "displayMode": "top",
            "hotkey": "Alt+A",
            "commands": [{ "id": "open", "title": "记录命令", "hotkey": "Alt+O" }]
        });
        let view = compose_registered_app_view(&record);

        // 应用侧内容以注册信息为准。
        assert_eq!(view["name"], "记录名称");
        assert_eq!(view["icon"], "记录图标");
        assert_eq!(view["commands"][0]["title"], "记录命令");
        assert_eq!(view["commands"][0]["hotkey"], "Alt+O");
        // 应用元数据实时读清单。
        assert_eq!(view["version"], "3.1.4");
        assert_eq!(view["appKind"], "desktop-app");
        // 宿主配置以注册信息为准。
        assert_eq!(view["displayMode"], "top");
        assert_eq!(view["hotkey"], "Alt+A");

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn compose_view_reads_manifest_defaults_when_record_lacks_content() {
        let root = std::env::temp_dir().join(format!(
            "fw-app-registry-defaults-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let exe_path = write_installed_test_app(&root);

        let record = json!({
            "id": "app-1",
            "path": exe_path.to_string_lossy()
        });
        let view = compose_registered_app_view(&record);

        assert_eq!(view["name"], "Manifest Name");
        assert_eq!(view["commands"].as_array().map(Vec::len), Some(0));
        assert_eq!(view["version"], "3.1.4");

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn exact_meta_and_record_lookup_never_clone_icons_or_read_unrelated_manifests() {
        let root = std::env::temp_dir().join(format!(
            "fw-app-registry-exact-lookup-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let target_exe = write_installed_test_app(&root);

        // 无关应用路径指向不存在的远程/无效盘符或损坏目录，精确查 target 时绝不能触碰它
        let unrelated_dir = root.join("unrelated").join("package");
        std::fs::create_dir_all(unrelated_dir.join("fw-app.json")).expect("创建目录型损坏清单");
        let unrelated_exe = unrelated_dir.join("unrelated.exe");
        std::fs::write(&unrelated_exe, b"").expect("写入无关 exe");

        let records = vec![
            json!({
                "id": "unrelated",
                "path": unrelated_exe.to_string_lossy(),
                "icon": "data:image/png;base64,QUFBQUFBQUFB"
            }),
            json!({
                "id": "app-1",
                "path": target_exe.to_string_lossy(),
                "icon": "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="
            }),
        ];

        // 1. 精确元信息查询（供 /services/connect）：不读清单、不拷贝图标
        let meta = find_registered_app_meta_in_records(&records, "app-1").expect("应命中 app-1");
        assert_eq!(meta.app_id, "app-1");
        assert_eq!(meta.name, None, "精确投影不应提前读盘补全名称");
        assert_eq!(meta.persisted_icon, None, "精确连接查询不得拷贝图标");

        // 2. 发现投影 include_icon=false 时同样不拷贝任何图标
        let meta_no_icon =
            registered_app_meta_from_persisted(&records[1], false).expect("投影 app-1");
        assert_eq!(meta_no_icon.persisted_icon, None);
        let meta_with_icon =
            registered_app_meta_from_persisted(&records[1], true).expect("含图标投影 app-1");
        assert_eq!(
            meta_with_icon.persisted_icon.as_deref(),
            Some("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=")
        );

        // 3. 精确记录查询先过滤再合成视图，不会对 unrelated 触发 compose_registered_app_view
        let matched = find_persisted_app_record_by_id(&records, "app-1").expect("命中持久化记录");
        let composed = compose_registered_app_view(matched);
        assert_eq!(composed["id"], "app-1");
        assert_eq!(composed["name"], "Manifest Name");

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn resolve_icon_reads_package_icon_directly_without_validating_commands() {
        let root = std::env::temp_dir().join(format!(
            "fw-app-registry-icon-only-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let package_dir = root.join("icon-app").join("package");
        std::fs::create_dir_all(package_dir.join("assets")).expect("创建 assets 目录");
        std::fs::write(
            package_dir.join("assets").join("icon.svg"),
            "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>",
        )
        .expect("写入 svg");
        // 刻意在 commands 中写入不存在的命令图标，验证服务发现按需图标解析不会去读命令图标
        std::fs::write(
            package_dir.join("fw-app.json"),
            r#"{
                "type": "desktop-app",
                "id": "icon-app",
                "name": "Icon App",
                "version": "1.0.0",
                "package": { "windowsExecutable": "icon-app.exe", "icon": "assets/icon.svg" },
                "commands": [{ "id": "open", "title": "Open", "icon": "assets/missing-cmd.png" }]
            }"#,
        )
        .expect("写入清单");
        let exe_path = package_dir.join("icon-app.exe");
        std::fs::write(&exe_path, b"").expect("写入 exe");

        let meta = crate::service_platform::discovery::RegisteredAppMeta {
            app_id: "icon-app".to_string(),
            name: Some("Icon App".to_string()),
            exe_path,
            persisted_icon: None,
        };
        let resolved = resolve_registered_app_icon_data_url(&meta).expect("应直接解析 package.icon");
        assert!(resolved.starts_with("data:image/svg+xml;base64,"));

        let _ = std::fs::remove_dir_all(&root);
    }
}

#[cfg(test)]
mod property_tests {
    use super::{
        extract_persisted_app_record, validate_app_value, AppWindowBounds, HIDDEN_POSITION_THRESHOLD,
        MAX_ABS_POSITION, MAX_WINDOW_SIZE, MIN_WINDOW_HEIGHT, MIN_WINDOW_WIDTH,
    };
    use proptest::prelude::*;
    use serde_json::{json, Map, Value};

    fn bounds_value(x: i64, y: i64, width: u64, height: u64) -> Value {
        json!({ "x": x, "y": y, "width": width, "height": height })
    }

    proptest! {
        #![proptest_config(ProptestConfig {
            // 绝不在源码树生成 proptest-regressions/：失败案例只在本条验证会话里复现。
            failure_persistence: None,
            cases: 256,
            ..ProptestConfig::default()
        })]

        #[test]
        fn window_bounds_acceptance_matches_range_rules(
            x in any::<i64>(),
            y in any::<i64>(),
            width in any::<u64>(),
            height in any::<u64>(),
        ) {
            let expected = x > HIDDEN_POSITION_THRESHOLD as i64
                && x >= -(MAX_ABS_POSITION as i64)
                && x <= MAX_ABS_POSITION as i64
                && y > HIDDEN_POSITION_THRESHOLD as i64
                && y >= -(MAX_ABS_POSITION as i64)
                && y <= MAX_ABS_POSITION as i64
                && width >= MIN_WINDOW_WIDTH as u64
                && width <= MAX_WINDOW_SIZE as u64
                && height >= MIN_WINDOW_HEIGHT as u64
                && height <= MAX_WINDOW_SIZE as u64;

            let parsed = AppWindowBounds::from_value(&bounds_value(x, y, width, height));
            prop_assert_eq!(parsed.is_some(), expected);
            if let Some(bounds) = parsed {
                prop_assert_eq!(bounds.x as i64, x);
                prop_assert_eq!(bounds.y as i64, y);
                prop_assert_eq!(bounds.width as u64, width);
                prop_assert_eq!(bounds.height as u64, height);
            }
        }

        #[test]
        fn valid_window_bounds_round_trip_through_json(
            x in -MAX_ABS_POSITION..=MAX_ABS_POSITION,
            y in -MAX_ABS_POSITION..=MAX_ABS_POSITION,
            width in MIN_WINDOW_WIDTH..=MAX_WINDOW_SIZE,
            height in MIN_WINDOW_HEIGHT..=MAX_WINDOW_SIZE,
        ) {
            prop_assume!(x > HIDDEN_POSITION_THRESHOLD && y > HIDDEN_POSITION_THRESHOLD);
            let raw = bounds_value(x as i64, y as i64, width as u64, height as u64);
            let bounds = AppWindowBounds::from_value(&raw)
                .ok_or_else(|| TestCaseError::fail("合法窗口范围必须被接受"))?;
            prop_assert_eq!(bounds, AppWindowBounds { x, y, width, height });
            prop_assert_eq!(serde_json::to_value(bounds).unwrap(), raw);
        }

        #[test]
        fn missing_or_non_integer_bounds_are_rejected(
            x in any::<i64>(),
            y in any::<i64>(),
            width in any::<u64>(),
            height in any::<u64>(),
            present in any::<u8>(),
        ) {
            let mut record = Map::new();
            if present & 1 != 0 { record.insert("x".to_string(), json!(x)); }
            if present & 2 != 0 { record.insert("y".to_string(), json!(y)); }
            if present & 4 != 0 { record.insert("width".to_string(), json!(width)); }
            if present & 8 != 0 { record.insert("height".to_string(), json!(height)); }
            let incomplete = present & 15 != 15;
            let parsed = AppWindowBounds::from_value(&Value::Object(record));
            if incomplete {
                prop_assert!(parsed.is_none());
            }
        }

        #[test]
        fn app_id_validation_accepts_exactly_trimmed_safe_ids(id in ".{0,64}") {
            let trimmed = id.trim();
            let expected = !trimmed.is_empty()
                && trimmed
                    .chars()
                    .all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_');
            let record = json!({ "id": id });
            prop_assert_eq!(validate_app_value(&record).is_ok(), expected);
        }

        #[test]
        fn persisted_extraction_never_keeps_unknown_fields(
            id in "[A-Za-z0-9_-]{1,16}",
            extra in "[A-Za-z][A-Za-z0-9]{0,16}",
        ) {
            const ALLOWED: [&str; 13] = [
                "id", "path", "name", "icon", "displayMode", "hotkey",
                "hotkeyLaunchBehavior", "autoStart", "windowX", "windowY",
                "windowWidth", "windowHeight", "commands",
            ];
            prop_assume!(!ALLOWED.contains(&extra.as_str()));
            let mut record = Map::new();
            record.insert("id".to_string(), json!(id.clone()));
            record.insert(extra.clone(), json!("should-not-survive"));
            let extracted = extract_persisted_app_record(&Value::Object(record))
                .map_err(TestCaseError::fail)?;
            prop_assert!(!extracted.as_object().unwrap().contains_key(&extra));
            prop_assert_eq!(extracted["id"].as_str(), Some(id.as_str()));
        }
    }

    #[test]
    fn extreme_window_bounds_are_rejected_without_panicking() {
        for raw in [
            bounds_value(i64::MIN, 0, 800, 600),
            bounds_value(0, i64::MAX, 800, 600),
            bounds_value(-9_000, 0, 800, 600),
            bounds_value(-9_001, 0, 800, 600),
            bounds_value(100_001, 0, 800, 600),
            bounds_value(0, 0, 199, 600),
            bounds_value(0, 0, 800, 149),
            bounds_value(0, 0, 20_001, 600),
            bounds_value(0, 0, 800, 20_001),
            bounds_value(0, 0, u64::MAX, u64::MAX),
        ] {
            assert!(AppWindowBounds::from_value(&raw).is_none(), "raw={raw}");
        }
    }
}


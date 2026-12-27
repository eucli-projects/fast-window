use super::*;
use super::archive::*;
use super::install::*;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::install_fs::begin_overlay_dir_from_tmp;

    fn parse_manifest(text: &str) -> AppPackageManifest {
        serde_json::from_str(text).expect("清单应可解析")
    }

    fn service_manifest() -> AppPackageManifest {
        parse_manifest(
            r#"{
                "type": "service-app",
                "id": "eucli-box",
                "name": "eucli-box",
                "version": "0.1.2",
                "package": { "windowsExecutable": "eucli-box.exe" },
                "service": {
                    "ready": { "type": "log", "match": "is ready" },
                    "stop": { "type": "terminate" }
                }
            }"#,
        )
    }

    fn desktop_manifest() -> AppPackageManifest {
        parse_manifest(
            r#"{
                "type": "desktop-app",
                "id": "demo-app",
                "name": "demo-app",
                "version": "0.1.0",
                "package": { "windowsExecutable": "demo-app.exe" }
            }"#,
        )
    }

    #[test]
    fn parses_service_app_and_reports_kind() {
        let manifest = service_manifest();

        assert_eq!(manifest.app_type.as_str(), "service-app");
        assert!(manifest.service.is_some());
        assert!(validate_app_type_consistency(&manifest).is_ok());
    }

    #[test]
    fn desktop_manifest_is_desktop_app() {
        let manifest = desktop_manifest();

        assert_eq!(manifest.app_type.as_str(), "desktop-app");
        assert!(manifest.service.is_none());
        assert!(validate_app_type_consistency(&manifest).is_ok());
    }

    #[test]
    fn rejects_unknown_app_type() {
        let error = serde_json::from_str::<AppPackageManifest>(
            r#"{
                "type": "daemon-app",
                "id": "demo-app",
                "name": "demo-app",
                "version": "0.1.0",
                "package": { "windowsExecutable": "demo-app.exe" }
            }"#,
        )
        .err()
        .expect("未知类别应解析失败")
        .to_string();

        assert!(
            error.contains("fw-app.type 必须为 desktop-app 或 service-app"),
            "{error}"
        );
    }

    #[test]
    fn rejects_service_app_without_service_section() {
        let manifest = parse_manifest(
            r#"{
                "type": "service-app",
                "id": "eucli-box",
                "name": "eucli-box",
                "version": "0.1.2",
                "package": { "windowsExecutable": "eucli-box.exe" }
            }"#,
        );

        assert_eq!(
            validate_app_type_consistency(&manifest).unwrap_err(),
            "fw-app.type 为 service-app 时必须提供 service 段"
        );
    }

    #[test]
    fn rejects_desktop_app_with_service_section() {
        let manifest = parse_manifest(
            r#"{
                "type": "desktop-app",
                "id": "eucli-box",
                "name": "eucli-box",
                "version": "0.1.2",
                "package": { "windowsExecutable": "eucli-box.exe" },
                "service": {
                    "ready": { "type": "log", "match": "is ready" },
                    "stop": { "type": "terminate" }
                }
            }"#,
        );

        assert_eq!(
            validate_app_type_consistency(&manifest).unwrap_err(),
            "fw-app.type 为 desktop-app 时不允许提供 service 段"
        );
    }

    fn write_test_package(root: &Path, manifest: &str) -> (PathBuf, PathBuf) {
        let package_dir = root.join("eucli-box").join("package");
        std::fs::create_dir_all(&package_dir).expect("创建测试目录失败");
        std::fs::write(package_dir.join(FW_APP_MANIFEST), manifest).expect("写入清单失败");
        let exe_path = package_dir.join("eucli-box.exe");
        std::fs::write(&exe_path, b"").expect("写入可执行文件失败");
        (package_dir, exe_path)
    }

    #[test]
    fn resolves_service_app_with_inline_declaration() {
        let root = std::env::temp_dir().join(format!(
            "fw-app-installer-test-service-app-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let (package_dir, exe_path) = write_test_package(
            &root,
            r#"{
                "type": "service-app",
                "id": "eucli-box",
                "name": "eucli-box",
                "version": "0.1.2",
                "package": { "windowsExecutable": "eucli-box.exe" },
                "service": {
                    "ready": { "type": "log", "match": "is ready" },
                    "stop": { "type": "terminate" }
                }
            }"#,
        );

        let app = resolve_installed_service_app(&exe_path)
            .expect("解析服务应用失败")
            .expect("服务应用应解析出内联声明");

        assert_eq!(app.manifest_dir, package_dir);
        assert_eq!(app.executable_relative, PathBuf::from("eucli-box.exe"));
        assert_eq!(app.executable_path, package_dir.join("eucli-box.exe"));
        assert_eq!(app.declaration.ready_match, "is ready");

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn resolves_no_service_app_for_desktop_app() {
        let root = std::env::temp_dir().join(format!(
            "fw-app-installer-test-desktop-app-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let (_package_dir, exe_path) = write_test_package(
            &root,
            r#"{
                "type": "desktop-app",
                "id": "demo-app",
                "name": "demo-app",
                "version": "0.1.0",
                "package": { "windowsExecutable": "eucli-box.exe" }
            }"#,
        );

        let app = resolve_installed_service_app(&exe_path).expect("解析服务应用失败");

        assert!(app.is_none());

        let _ = std::fs::remove_dir_all(&root);
    }

    /// 旧形态（一次性迁移通道）单测夹具：扁平清单 + demo-app.exe。
    fn write_legacy_test_package(root: &Path, manifest: &str) -> (PathBuf, PathBuf) {
        let package_dir = root.join("demo-app").join("package");
        std::fs::create_dir_all(&package_dir).expect("创建测试目录失败");
        std::fs::write(package_dir.join(FW_APP_MANIFEST), manifest).expect("写入清单失败");
        let exe_path = package_dir.join("demo-app.exe");
        std::fs::write(&exe_path, b"").expect("写入可执行文件失败");
        (package_dir, exe_path)
    }

    #[test]
    fn legacy_flat_manifest_is_rejected_by_install_validation() {
        let error = serde_json::from_str::<AppPackageManifest>(
            r#"{
                "id": "demo-app",
                "name": "demo-app",
                "version": "0.1.0",
                "windowsExecutable": "demo-app.exe"
            }"#,
        )
        .err()
        .expect("旧形态不属于安装校验的新形态")
        .to_string();

        assert!(error.contains("type"), "{error}");
    }

    #[test]
    fn resolves_legacy_installed_app_info() {
        let root = std::env::temp_dir().join(format!(
            "fw-app-installer-test-legacy-info-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let (_package_dir, exe_path) = write_legacy_test_package(
            &root,
            r#"{
                "id": "demo-app",
                "name": "Demo App",
                "version": "0.1.0",
                "windowsExecutable": "demo-app.exe",
                "icon": "D",
                "commands": [{ "id": "open", "title": "Open" }]
            }"#,
        );

        let info = resolve_installed_app_info(&exe_path)
            .expect("解析旧形态应用失败")
            .expect("旧形态应用应被识别为已安装");

        assert_eq!(info.id, "demo-app");
        assert_eq!(info.name, "Demo App");
        assert_eq!(info.version, "0.1.0");
        assert_eq!(info.app_kind, "desktop-app");
        assert_eq!(info.icon, "D");
        assert_eq!(info.commands.len(), 1);
        assert_eq!(info.path, exe_path.to_string_lossy());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn reads_current_manifest_without_legacy_channel() {
        let root = std::env::temp_dir().join(format!(
            "fw-app-installer-test-current-reader-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let (package_dir, _exe_path) = write_legacy_test_package(
            &root,
            r#"{
                "type": "desktop-app",
                "id": "demo-app",
                "name": "Demo App",
                "version": "0.1.0",
                "package": { "windowsExecutable": "demo-app.exe" }
            }"#,
        );

        let installed =
            read_installed_manifest(&package_dir.join(FW_APP_MANIFEST)).expect("读取清单失败");

        assert!(!installed.legacy);
        assert_eq!(installed.manifest.id, "demo-app");

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn resolves_legacy_installed_service_app() {
        let root = std::env::temp_dir().join(format!(
            "fw-app-installer-test-legacy-service-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let (package_dir, exe_path) = write_legacy_test_package(
            &root,
            r#"{
                "id": "eucli-box",
                "name": "eucli-box",
                "version": "0.1.2",
                "windowsExecutable": "demo-app.exe",
                "service": "fw-app.service.json"
            }"#,
        );
        std::fs::write(
            package_dir.join("fw-app.service.json"),
            r#"{
                "start": { "executable": "demo-app.exe" },
                "ready": { "type": "log", "match": "is ready" },
                "stop": { "type": "terminate" }
            }"#,
        )
        .expect("写入服务声明失败");

        let app = resolve_installed_service_app(&exe_path)
            .expect("解析旧形态服务应用失败")
            .expect("旧形态服务应用应解析出声明");

        assert_eq!(app.declaration.ready_match, "is ready");
        assert_eq!(app.executable_path, exe_path);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn legacy_service_manifest_without_declaration_is_still_installed() {
        let root = std::env::temp_dir().join(format!(
            "fw-app-installer-test-legacy-service-missing-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let (_package_dir, exe_path) = write_legacy_test_package(
            &root,
            r#"{
                "id": "eucli-box",
                "name": "eucli-box",
                "version": "0.1.2",
                "windowsExecutable": "demo-app.exe",
                "service": "fw-app.service.json"
            }"#,
        );

        let info = resolve_installed_app_info(&exe_path)
            .expect("解析旧形态服务应用失败")
            .expect("声明缺失时仍应识别为已安装");

        assert_eq!(info.app_kind, "service-app");
        assert!(resolve_installed_service_app(&exe_path)
            .expect("定位服务应用失败")
            .is_none());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_legacy_installed_app_with_broken_identity() {
        let root = std::env::temp_dir().join(format!(
            "fw-app-installer-test-legacy-broken-identity-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let (_package_dir, exe_path) = write_legacy_test_package(
            &root,
            r#"{
                "id": "demo-app",
                "name": "Demo App",
                "version": "v1.0",
                "windowsExecutable": "demo-app.exe"
            }"#,
        );

        let error = resolve_installed_app_info(&exe_path)
            .err()
            .expect("应拒绝旧形态应用");

        assert!(error.contains("x.y.z"), "{error}");

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn rejects_legacy_installed_app_when_declared_entry_missing() {
        let root = std::env::temp_dir().join(format!(
            "fw-app-installer-test-legacy-entry-missing-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let (_package_dir, exe_path) = write_legacy_test_package(
            &root,
            r#"{
                "id": "demo-app",
                "name": "Demo App",
                "version": "0.1.0",
                "windowsExecutable": "other.exe"
            }"#,
        );

        let error = resolve_installed_app_info(&exe_path)
            .err()
            .expect("应拒绝旧形态应用");

        assert!(error.contains("应用入口文件不存在"), "{error}");

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn locates_legacy_installed_app_from_registered_record() {
        let root = std::env::temp_dir().join(format!(
            "fw-app-installer-test-legacy-record-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let (_package_dir, exe_path) = write_legacy_test_package(
            &root,
            r#"{
                "id": "demo-app",
                "name": "Demo App",
                "version": "0.1.0",
                "windowsExecutable": "demo-app.exe"
            }"#,
        );
        let record = serde_json::json!({
            "id": "demo-app",
            "path": exe_path.to_string_lossy(),
            "hotkey": "Alt+A"
        });

        let located =
            registered_record_as_installed_app(&record).expect("定位旧形态已注册应用失败");

        assert_eq!(located.registry_id, "demo-app");
        assert_eq!(located.installed.manifest.id, "demo-app");
        assert!(located.installed.legacy);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn broken_legacy_manifest_reports_legacy_parse_error() {
        let root = std::env::temp_dir().join(format!(
            "fw-app-installer-test-legacy-broken-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let (_package_dir, exe_path) = write_legacy_test_package(
            &root,
            r#"{ "windowsExecutable": "demo-app.exe", "id": "demo-app" }"#,
        );

        let error = resolve_installed_app_info(&exe_path)
            .err()
            .expect("应拒绝旧形态应用");

        assert!(
            error.starts_with("已安装 fw-app.json 解析失败（旧形态）"),
            "{error}"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn store_state_view_serializes_to_frontend_contract() {
        let view = StoreAppStateView {
            id: "demo-app".to_string(),
            state: StoreAppStateKind::Broken,
            version: None,
        };

        let value = serde_json::to_value(&view).expect("视图应可序列化");
        assert_eq!(value["id"], "demo-app");
        assert_eq!(value["state"], "broken");
        assert!(value.get("version").is_none());
    }

    #[test]
    fn store_state_is_not_installed_without_record() {
        let state = classify_store_app_state(&[], "demo-app").expect("判定失败");

        assert!(matches!(state, StoreAppState::NotInstalled));
    }

    #[test]
    fn store_state_is_broken_when_record_file_missing() {
        let record = serde_json::json!({
            "id": "demo-app",
            "path": "C:/definitely-missing/demo-app.exe"
        });

        let state = classify_store_app_state(&[record], "demo-app").expect("判定失败");

        assert!(matches!(state, StoreAppState::Broken(_)));
    }

    #[test]
    fn store_state_is_installed_for_usable_record() {
        let root = std::env::temp_dir().join(format!(
            "fw-app-installer-test-store-state-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let (_package_dir, exe_path) = write_test_package(
            &root,
            r#"{
                "type": "service-app",
                "id": "eucli-box",
                "name": "eucli-box",
                "version": "0.1.2",
                "package": { "windowsExecutable": "eucli-box.exe" },
                "service": {
                    "ready": { "type": "log", "match": "is ready" },
                    "stop": { "type": "terminate" }
                }
            }"#,
        );
        let record = serde_json::json!({
            "id": "eucli-box",
            "path": exe_path.to_string_lossy()
        });

        let state = classify_store_app_state(&[record], "eucli-box").expect("判定失败");

        match state {
            StoreAppState::Installed(app) => assert_eq!(app.registry_id, "eucli-box"),
            _ => panic!("应判定为已安装"),
        }

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn first_install_seeds_app_content_without_default_commands() {
        let root = std::env::temp_dir().join(format!(
            "fw-app-installer-test-seed-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).expect("创建测试目录失败");
        let manifest = parse_manifest(
            r#"{
                "type": "desktop-app",
                "id": "demo-app",
                "name": "Demo App",
                "version": "0.1.0",
                "package": { "windowsExecutable": "demo-app.exe", "icon": "D" },
                "commands": [{ "id": "open", "title": "Open" }]
            }"#,
        );
        let exe_path = root.join("demo-app.exe");

        let record = build_registered_app_record(&manifest, &exe_path, &root, None)
            .expect("首次安装应组装注册记录");

        assert_eq!(record["id"], "demo-app");
        assert_eq!(
            record["path"].as_str(),
            Some(exe_path.to_string_lossy().as_ref())
        );
        assert_eq!(record["name"], "Demo App");
        assert_eq!(record["icon"], "D");
        assert_eq!(
            record["commands"].as_array().map(Vec::len),
            Some(0),
            "首次安装默认不应自动添加快捷图标"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn build_registration_record_from_exe_defaults_commands_to_empty() {
        let root = std::env::temp_dir().join(format!(
            "fw-app-installer-test-register-empty-commands-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let (_package_dir, exe_path) = write_test_package(
            &root,
            r#"{
                "type": "desktop-app",
                "id": "demo-app",
                "name": "Demo App",
                "version": "0.1.0",
                "package": { "windowsExecutable": "eucli-box.exe", "icon": "D" },
                "commands": [
                    { "id": "open", "title": "Open" },
                    { "id": "search", "title": "Search" }
                ]
            }"#,
        );

        let registration =
            build_registration_record_from_exe(&exe_path).expect("构建注册记录失败");

        assert_eq!(registration.id, "demo-app");
        assert_eq!(registration.name, "Demo App");
        assert_eq!(
            registration.record["commands"].as_array().map(Vec::len),
            Some(0),
            "直接按可执行文件注册时默认不应自动添加快捷图标"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn update_preserves_registered_app_content() {
        let root = std::env::temp_dir().join(format!(
            "fw-app-installer-test-preserve-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).expect("创建测试目录失败");
        let manifest = parse_manifest(
            r#"{
                "type": "desktop-app",
                "id": "demo-app",
                "name": "New Name",
                "version": "0.2.0",
                "package": { "windowsExecutable": "demo-app.exe", "icon": "N" },
                "commands": [{ "id": "open", "title": "New Open" }]
            }"#,
        );
        let exe_path = root.join("demo-app.exe");
        let existing = serde_json::json!({
            "id": "demo-app",
            "path": "C:/old/demo-app.exe",
            "name": "用户改名",
            "icon": "用户图标",
            "displayMode": "top",
            "commands": [{ "id": "open", "title": "用户命令" }]
        });

        let record = build_registered_app_record(&manifest, &exe_path, &root, Some(&existing))
            .expect("更新应组装注册记录");

        assert_eq!(
            record["path"].as_str(),
            Some(exe_path.to_string_lossy().as_ref())
        );
        assert_eq!(record["name"], "用户改名");
        assert_eq!(record["icon"], "用户图标");
        assert_eq!(record["displayMode"], "top");
        assert_eq!(record["commands"][0]["title"], "用户命令");

        let _ = std::fs::remove_dir_all(&root);
    }

    // === 覆盖升级与破包拦截集成测试 ===
    //
    // 这些用例只驱动真实的文件系统与真实的 zip 解析路径：
    // 升级必须只覆盖 package/ 内的程序文件，容器级用户数据保持原样；
    // 破损包必须在写入既有版本之前被拒绝，且不留下临时目录。

    fn test_observer() -> PackageTaskObserver {
        PackageTaskObserver::new(Arc::new(AtomicBool::new(false)), Arc::new(|_, _| {}))
    }

    fn unique_test_root(name: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "fw-app-installer-{name}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).expect("创建测试根目录失败");
        root
    }

    /// `ExtractedAppPackage` 不实现 Debug，失败断言统一走这个入口。
    fn expect_extract_error(
        result: Result<ExtractedAppPackage, String>,
        message: &str,
    ) -> String {
        match result {
            Ok(_) => panic!("{message}"),
            Err(error) => error,
        }
    }

    fn write_zip(path: &Path, entries: &[(&str, &[u8])]) {
        use std::io::Write as _;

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

    struct InstalledFixture {
        root: PathBuf,
        apps_dir: PathBuf,
        container_dir: PathBuf,
        package_dir: PathBuf,
        exe_path: PathBuf,
    }

    // 临时现场跟着 fixture 生命周期回收：无论用例成功还是断言失败都不留垃圾。
    impl Drop for InstalledFixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    /// 造一份「已安装 v0.1.0 + 用户数据」的现场，供升级与破包用例共用。
    fn installed_app_fixture(name: &str) -> InstalledFixture {
        let root = unique_test_root(name);
        let apps_dir = root.join("apps");
        let container_dir = apps_dir.join("demo-app");
        let package_dir = container_dir.join("package");
        std::fs::create_dir_all(&package_dir).expect("创建应用包目录失败");
        std::fs::write(
            package_dir.join(FW_APP_MANIFEST),
            r#"{
                "type": "desktop-app",
                "id": "demo-app",
                "name": "Demo App",
                "version": "0.1.0",
                "package": { "windowsExecutable": "demo-app.exe", "icon": "D" }
            }"#,
        )
        .expect("写入旧版本清单失败");
        let exe_path = package_dir.join("demo-app.exe");
        std::fs::write(&exe_path, b"installed-v1").expect("写入旧版本可执行文件失败");
        std::fs::create_dir_all(container_dir.join("user-data")).expect("创建用户数据目录失败");
        std::fs::write(container_dir.join("user-data").join("settings.json"), b"{\"theme\":\"dark\"}")
            .expect("写入用户数据失败");
        std::fs::create_dir_all(container_dir.join("assets")).expect("创建资产目录失败");
        std::fs::write(container_dir.join("assets").join("user.bin"), b"user-asset")
            .expect("写入用户资产失败");
        InstalledFixture {
            root,
            apps_dir,
            container_dir,
            package_dir,
            exe_path,
        }
    }

    #[test]
    fn upgrade_overlay_replaces_program_files_and_preserves_user_data() {
        let fixture = installed_app_fixture("upgrade-overlay");
        let staged = fixture.container_dir.join(".staged-package");
        std::fs::create_dir_all(&staged).expect("创建升级包目录失败");
        std::fs::write(
            staged.join(FW_APP_MANIFEST),
            r#"{
                "type": "desktop-app",
                "id": "demo-app",
                "name": "Demo App",
                "version": "0.2.0",
                "package": { "windowsExecutable": "demo-app.exe", "icon": "D" }
            }"#,
        )
        .expect("写入新版本清单失败");
        std::fs::write(staged.join("demo-app.exe"), b"installed-v2").expect("写入新版本可执行文件失败");
        std::fs::write(staged.join("new-file.txt"), b"new-file").expect("写入新增文件失败");
        std::fs::write(fixture.package_dir.join("legacy-readme.txt"), b"keep-me")
            .expect("写入旧包内非覆盖文件失败");

        let overlay =
            begin_overlay_dir_from_tmp(&fixture.package_dir, &staged, "app-package-demo-app")
                .expect("覆盖升级应成功");
        overlay.commit().expect("提交覆盖升级失败");

        assert_eq!(
            std::fs::read_to_string(&fixture.exe_path).expect("读取升级后可执行文件失败"),
            "installed-v2",
            "程序文件必须被新版本覆盖"
        );
        assert_eq!(
            std::fs::read_to_string(fixture.container_dir.join("user-data").join("settings.json"))
                .expect("读取用户数据失败"),
            "{\"theme\":\"dark\"}",
            "升级绝不能清理用户数据"
        );
        assert_eq!(
            std::fs::read_to_string(fixture.container_dir.join("assets").join("user.bin"))
                .expect("读取用户资产失败"),
            "user-asset",
            "升级绝不能清理本地资产"
        );
        assert_eq!(
            std::fs::read_to_string(fixture.package_dir.join("legacy-readme.txt"))
                .expect("读取旧包文件失败"),
            "keep-me",
            "逐文件覆盖不应删除包内未被新包声明的旧文件"
        );
        assert_eq!(
            std::fs::read_to_string(fixture.package_dir.join("new-file.txt"))
                .expect("读取新增文件失败"),
            "new-file"
        );
    }

    #[test]
    fn rejects_path_traversal_package_without_touching_installed_version() {
        let fixture = installed_app_fixture("path-traversal");
        let zip_path = fixture.apps_dir.join("..").join("malicious.zip");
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
                        "package": { "windowsExecutable": "demo-app.exe", "icon": "D" }
                    }"#,
                ),
                ("demo-app.exe", b"installed-v2"),
                ("../escaped.txt", b"escaped"),
            ],
        );

        let error = expect_extract_error(
            extract_app_package(
                &fixture.apps_dir,
                &zip_path,
                "demo-app",
                "0.2.0",
                &test_observer(),
            ),
            "路径穿越包必须被拒绝",
        );

        assert!(error.contains("路径不合法"), "{error}");
        assert_eq!(
            std::fs::read_to_string(&fixture.exe_path).expect("读取既有版本失败"),
            "installed-v1",
            "拒装不得改动既有版本"
        );
        assert!(!fixture.apps_dir.join("escaped.txt").exists());
        assert!(!fixture.apps_dir.parent().unwrap().join("escaped.txt").exists());
        assert_no_install_temp_dirs(&fixture.apps_dir);
    }

    #[test]
    fn rejects_corrupt_zip_without_touching_installed_version() {
        let fixture = installed_app_fixture("corrupt-zip");
        let zip_path = fixture.apps_dir.join("corrupt.zip");
        std::fs::write(&zip_path, b"this-is-not-a-zip").expect("写入损坏包失败");

        let error = expect_extract_error(
            extract_app_package(
                &fixture.apps_dir,
                &zip_path,
                "demo-app",
                "0.2.0",
                &test_observer(),
            ),
            "损坏 zip 必须被拒绝",
        );

        assert!(error.contains("解析压缩包失败"), "{error}");
        assert_eq!(
            std::fs::read_to_string(&fixture.exe_path).expect("读取既有版本失败"),
            "installed-v1"
        );
        assert_no_install_temp_dirs(&fixture.apps_dir);
    }

    #[test]
    fn rejects_identity_mismatch_without_touching_installed_version() {
        let fixture = installed_app_fixture("identity-mismatch");
        let zip_path = fixture.apps_dir.join("mismatch.zip");
        write_zip(
            &zip_path,
            &[
                (
                    FW_APP_MANIFEST,
                    br#"{
                        "type": "desktop-app",
                        "id": "other-app",
                        "name": "Other App",
                        "version": "0.2.0",
                        "package": { "windowsExecutable": "other-app.exe" }
                    }"#,
                ),
                ("other-app.exe", b"other"),
            ],
        );

        let error = expect_extract_error(
            extract_app_package(
                &fixture.apps_dir,
                &zip_path,
                "demo-app",
                "0.2.0",
                &test_observer(),
            ),
            "身份不匹配包必须被拒绝",
        );

        assert!(error.contains("fw-app.id 不匹配"), "{error}");
        assert_eq!(
            std::fs::read_to_string(&fixture.exe_path).expect("读取既有版本失败"),
            "installed-v1"
        );
        assert_no_install_temp_dirs(&fixture.apps_dir);
    }

    #[test]
    fn rejects_version_mismatch_without_touching_installed_version() {
        let fixture = installed_app_fixture("version-mismatch");
        let zip_path = fixture.apps_dir.join("version-mismatch.zip");
        write_zip(
            &zip_path,
            &[
                (
                    FW_APP_MANIFEST,
                    br#"{
                        "type": "desktop-app",
                        "id": "demo-app",
                        "name": "Demo App",
                        "version": "9.9.9",
                        "package": { "windowsExecutable": "demo-app.exe" }
                    }"#,
                ),
                ("demo-app.exe", b"installed-v2"),
            ],
        );

        let error = expect_extract_error(
            extract_app_package(
                &fixture.apps_dir,
                &zip_path,
                "demo-app",
                "0.2.0",
                &test_observer(),
            ),
            "版本不匹配包必须被拒绝",
        );

        assert!(error.contains("fw-app.version 不匹配"), "{error}");
        assert_eq!(
            std::fs::read_to_string(&fixture.exe_path).expect("读取既有版本失败"),
            "installed-v1"
        );
        assert_no_install_temp_dirs(&fixture.apps_dir);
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
}


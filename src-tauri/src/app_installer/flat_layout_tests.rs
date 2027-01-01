use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::download_transfer::TaskCancelToken;

use super::*;

fn unique_test_root(name: &str) -> PathBuf {
    let root = std::env::temp_dir().join(format!(
        "fw-flat-layout-{name}-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&root).expect("创建测试根目录失败");
    root
}

fn test_observer() -> PackageTaskObserver {
    PackageTaskObserver::new(TaskCancelToken::new(), Arc::new(|_, _| {}))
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

fn assert_no_install_temp_dirs(apps_dir: &Path) {
    let leftovers: Vec<String> = std::fs::read_dir(apps_dir)
        .expect("读取安装根目录失败")
        .filter_map(Result::ok)
        .map(|entry| entry.file_name().to_string_lossy().to_string())
        .filter(|name| name.starts_with(".tmp-app-install-"))
        .collect();
    assert!(leftovers.is_empty(), "不应残留临时解压目录：{leftovers:?}");
}

#[test]
fn rejects_package_containing_unexempted_reserved_top_level_dirs() {
    let root = unique_test_root("reject-reserved");
    let apps_dir = root.join("apps");
    std::fs::create_dir_all(&apps_dir).expect("创建 apps 目录失败");

    let manifest = br#"{
        "type": "desktop-app",
        "id": "demo-app",
        "name": "Demo App",
        "version": "1.0.0",
        "package": { "windowsExecutable": "demo-app.exe" }
    }"#;

    for (label, bad_entry) in [
        ("data", "data/settings.json"),
        ("uppercase-data", "Data/settings.json"),
        ("webview2", "webview2/cache.bin"),
        ("uppercase-webview2", "WebView2/cache.bin"),
        ("package", "package/nested.txt"),
    ] {
        let zip_path = root.join(format!("bad-{label}.zip"));
        write_zip(
            &zip_path,
            &[
                (FW_APP_MANIFEST, manifest),
                ("demo-app.exe", b"exe-bytes"),
                (bad_entry, b"should-be-blocked"),
            ],
        );

        let err = match extract_app_package(
            &apps_dir,
            &zip_path,
            "demo-app",
            "1.0.0",
            &test_observer(),
        ) {
            Ok(_) => panic!("未豁免的保留顶层目录 {bad_entry} 必须被拒装"),
            Err(error) => error,
        };
        assert!(
            err.contains("保留顶层目录") && err.contains("reservedNameExemptions"),
            "case={label} 报错应明确指明保留顶层目录与豁免字段，实际：{err}"
        );
        assert_no_install_temp_dirs(&apps_dir);
    }

    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn accepts_package_when_reserved_top_level_dir_is_explicitly_exempted_in_manifest() {
    let root = unique_test_root("accept-exempted");
    let apps_dir = root.join("apps");
    std::fs::create_dir_all(&apps_dir).expect("创建 apps 目录失败");

    let manifest = r#"{
        "type": "desktop-app",
        "id": "engine-app",
        "name": "Engine App",
        "version": "1.0.0",
        "package": { "windowsExecutable": "engine-app.exe" },
        "reservedNameExemptions": [
            {
                "name": "data",
                "reason": "只读运行资源目录，随程序打包更新，非用户数据目录"
            }
        ]
    }"#
    .as_bytes();

    let zip_path = root.join("exempted.zip");
    write_zip(
        &zip_path,
        &[
            (FW_APP_MANIFEST, manifest),
            ("engine-app.exe", b"exe-bytes"),
            ("data/runtime_assets.dat", b"readonly-runtime-asset"),
        ],
    );

    let extracted = extract_app_package(
        &apps_dir,
        &zip_path,
        "engine-app",
        "1.0.0",
        &test_observer(),
    )
    .expect("清单显式豁免保留目录名后应允许解压");

    assert_eq!(
        std::fs::read(extracted.tmp_dir.join("data").join("runtime_assets.dat"))
            .expect("读取豁免资源文件失败"),
        b"readonly-runtime-asset"
    );

    drop(extracted);
    assert_no_install_temp_dirs(&apps_dir);
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn rejects_invalid_reserved_name_exemptions_in_manifest() {
    let root = unique_test_root("invalid-exemptions");
    let apps_dir = root.join("apps");
    std::fs::create_dir_all(&apps_dir).expect("创建 apps 目录失败");

    let bad_manifests = [
        (
            "empty-name",
            r#"{
                "type": "desktop-app",
                "id": "demo-app",
                "name": "Demo App",
                "version": "1.0.0",
                "package": { "windowsExecutable": "demo-app.exe" },
                "reservedNameExemptions": [{ "name": " ", "reason": "ok" }]
            }"#,
        ),
        (
            "empty-reason",
            r#"{
                "type": "desktop-app",
                "id": "demo-app",
                "name": "Demo App",
                "version": "1.0.0",
                "package": { "windowsExecutable": "demo-app.exe" },
                "reservedNameExemptions": [{ "name": "data", "reason": "   " }]
            }"#,
        ),
        (
            "nested-path-name",
            r#"{
                "type": "desktop-app",
                "id": "demo-app",
                "name": "Demo App",
                "version": "1.0.0",
                "package": { "windowsExecutable": "demo-app.exe" },
                "reservedNameExemptions": [{ "name": "data/sub", "reason": "bad" }]
            }"#,
        ),
        (
            "duplicate-case-insensitive",
            r#"{
                "type": "desktop-app",
                "id": "demo-app",
                "name": "Demo App",
                "version": "1.0.0",
                "package": { "windowsExecutable": "demo-app.exe" },
                "reservedNameExemptions": [
                    { "name": "data", "reason": "first" },
                    { "name": "DATA", "reason": "dup" }
                ]
            }"#,
        ),
    ];

    for (label, manifest_json) in bad_manifests {
        let zip_path = root.join(format!("bad-exemption-{label}.zip"));
        write_zip(
            &zip_path,
            &[
                (FW_APP_MANIFEST, manifest_json.as_bytes()),
                ("demo-app.exe", b"exe-bytes"),
            ],
        );
        let err = match extract_app_package(
            &apps_dir,
            &zip_path,
            "demo-app",
            "1.0.0",
            &test_observer(),
        ) {
            Ok(_) => panic!("非法 reservedNameExemptions ({label}) 必须被拒绝"),
            Err(error) => error,
        };
        assert!(
            err.contains("reservedNameExemptions"),
            "case={label} 报错应指向 reservedNameExemptions，实际：{err}"
        );
    }

    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn flat_overlay_upgrade_preserves_data_webview2_and_third_party_user_dirs() {
    use crate::install_fs::begin_overlay_dir_from_tmp;

    let root = unique_test_root("flat-overlay-preserve");
    let apps_dir = root.join("apps");
    let app_dir = crate::app_layout::app_install_dir(&apps_dir, "portable-app");
    std::fs::create_dir_all(app_dir.join("data")).expect("创建 data 失败");
    std::fs::create_dir_all(app_dir.join("webview2")).expect("创建 webview2 失败");
    std::fs::create_dir_all(app_dir.join("user-data")).expect("创建 user-data 失败");
    std::fs::create_dir_all(app_dir.join("config")).expect("创建 config 失败");
    std::fs::write(app_dir.join("portable-app.exe"), b"old-v1").expect("写入旧 exe 失败");
    std::fs::write(app_dir.join("data").join("db.json"), br#"{"notes":42}"#).expect("写入 data 失败");
    std::fs::write(app_dir.join("webview2").join("cookies"), b"cookie-bytes")
        .expect("写入 webview2 失败");
    std::fs::write(app_dir.join("user-data").join("prefs.ini"), b"theme=dark")
        .expect("写入 user-data 失败");
    std::fs::write(app_dir.join("config").join("custom.toml"), b"port=8080")
        .expect("写入 config 失败");

    let zip_path = root.join("v2.zip");
    write_zip(
        &zip_path,
        &[
            (
                FW_APP_MANIFEST,
                br#"{
                    "type": "desktop-app",
                    "id": "portable-app",
                    "name": "Portable App",
                    "version": "2.0.0",
                    "package": { "windowsExecutable": "portable-app.exe" }
                }"#,
            ),
            ("portable-app.exe", b"new-v2"),
            ("assets/logo.txt", b"v2-logo"),
        ],
    );

    let extracted = extract_app_package(
        &apps_dir,
        &zip_path,
        "portable-app",
        "2.0.0",
        &test_observer(),
    )
    .expect("合法扁平升级包应解压成功");

    let overlay = begin_overlay_dir_from_tmp(&app_dir, &extracted.tmp_dir, "flat-portable-app")
        .expect("扁平逐文件覆盖升级应成功");
    overlay.commit().expect("提交扁平覆盖失败");

    assert!(!app_dir.join("package").exists(), "扁平安装绝不应生成 package 子目录");
    assert_eq!(std::fs::read(app_dir.join("portable-app.exe")).unwrap(), b"new-v2");
    assert_eq!(std::fs::read(app_dir.join("assets").join("logo.txt")).unwrap(), b"v2-logo");
    assert_eq!(std::fs::read(app_dir.join("data").join("db.json")).unwrap(), br#"{"notes":42}"#);
    assert_eq!(std::fs::read(app_dir.join("webview2").join("cookies")).unwrap(), b"cookie-bytes");
    assert_eq!(
        std::fs::read(app_dir.join("user-data").join("prefs.ini")).unwrap(),
        b"theme=dark"
    );
    assert_eq!(
        std::fs::read(app_dir.join("config").join("custom.toml")).unwrap(),
        b"port=8080"
    );

    drop(extracted);
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn rejects_manifest_executable_or_icon_inside_unexempted_reserved_dir() {
    let root = unique_test_root("manifest-reserved-path");
    let apps_dir = root.join("apps");
    std::fs::create_dir_all(&apps_dir).expect("创建 apps 目录失败");

    let zip_path = root.join("bad-icon-in-data.zip");
    write_zip(
        &zip_path,
        &[
            (
                FW_APP_MANIFEST,
                br#"{
                    "type": "desktop-app",
                    "id": "demo-app",
                    "name": "Demo App",
                    "version": "1.0.0",
                    "package": {
                        "windowsExecutable": "demo-app.exe",
                        "icon": "data/icon.png"
                    }
                }"#,
            ),
            ("demo-app.exe", b"exe-bytes"),
            ("data/icon.png", b"png"),
        ],
    );

    let err = match extract_app_package(
        &apps_dir,
        &zip_path,
        "demo-app",
        "1.0.0",
        &test_observer(),
    ) {
        Ok(_) => panic!("未豁免时指向保留目录的图标路径必须被拒绝"),
        Err(error) => error,
    };
    assert!(
        err.contains("保留顶层目录") && err.contains("reservedNameExemptions"),
        "实际报错：{err}"
    );
    assert_no_install_temp_dirs(&apps_dir);
    let _ = std::fs::remove_dir_all(&root);
}

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

use serde_json::{json, Value};

use super::*;

struct TempRoot {
    path: PathBuf,
}

impl TempRoot {
    fn new(label: &str) -> Self {
        static SEQ: AtomicUsize = AtomicUsize::new(1);
        let n = SEQ.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "fw-m004-flatten-{label}-{}-{n}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).expect("创建迁移测试目录失败");
        Self { path }
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempRoot {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

fn write_file(path: &Path, content: &[u8]) {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).expect("创建父目录失败");
    }
    std::fs::write(path, content).expect("写入测试文件失败");
}

fn write_desktop_manifest(dir: &Path, id: &str, exe: &str) {
    let text = format!(
        r#"{{
            "type": "desktop-app",
            "id": "{id}",
            "name": "{id}",
            "version": "1.0.0",
            "package": {{ "windowsExecutable": "{exe}" }}
        }}"#
    );
    write_file(&dir.join("fw-app.json"), text.as_bytes());
    write_file(&dir.join(exe), b"desktop-exe");
}

fn write_service_manifest(dir: &Path, id: &str, exe: &str) {
    let text = format!(
        r#"{{
            "type": "service-app",
            "id": "{id}",
            "name": "{id}",
            "version": "1.0.0",
            "package": {{ "windowsExecutable": "{exe}" }},
            "service": {{
                "ready": {{ "type": "log", "match": "ready" }},
                "stop": {{ "type": "terminate" }}
            }}
        }}"#
    );
    write_file(&dir.join("fw-app.json"), text.as_bytes());
    write_file(&dir.join(exe), b"service-exe");
}

#[test]
fn flattens_legacy_desktop_apps_only_preserves_data_and_leaves_service_apps_untouched() {
    let root = TempRoot::new("mixed");
    let ledger = root.path().join("__app").join("migrations.json");
    let apps = root.path().join("apps");

    // 1) 历史双层桌面应用：外层 data/ + webview2/ + window-bounds.json，内层 package/
    let desktop_a = apps.join("desktop-a");
    let desktop_a_pkg = desktop_a.join("package");
    write_desktop_manifest(&desktop_a_pkg, "desktop-a", "desktop-a.exe");
    write_file(&desktop_a_pkg.join("desktop-a-backend.exe"), b"sidecar-exe");
    write_file(&desktop_a_pkg.join("assets").join("icon.png"), b"png-data");
    write_file(&desktop_a.join("data").join("user.json"), br#"{"ok":true}"#);
    write_file(&desktop_a.join("webview2").join("cache.dat"), b"wv-cache");
    write_file(&desktop_a.join("window-bounds.json"), br#"{"x":10}"#);

    // 2) 历史双层服务应用：必须原封不动留在 package/ 中，绝不改动其内部数据与绝对路径配置
    let service_s = apps.join("service-s");
    let service_s_pkg = service_s.join("package");
    write_service_manifest(&service_s_pkg, "service-s", "service-s.exe");
    write_file(
        &service_s_pkg.join("data").join("service-profile.json"),
        br#"{"port":9000,"key":"k"}"#,
    );
    write_file(
        &service_s_pkg.join("programs").join("tool").join("current.json"),
        br#"{"programDirectory":"E:\\pinned\\package\\programs\\tool"}"#,
    );

    // 3) 已经扁平的桌面应用
    let desktop_b = apps.join("desktop-b");
    write_desktop_manifest(&desktop_b, "desktop-b", "desktop-b.exe");
    write_file(&desktop_b.join("data").join("keep.json"), br#"{"b":1}"#);

    // 4) 扁平应用内部自带合法 package/ 子目录（绝不能被误拆）
    let desktop_c = apps.join("desktop-c");
    write_desktop_manifest(&desktop_c, "desktop-c", "desktop-c.exe");
    write_file(
        &desktop_c.join("package").join("internal.dat"),
        b"app-internal-package",
    );

    let mut records: Vec<Value> = vec![
        json!({ "id": "desktop-a", "path": desktop_a_pkg.join("desktop-a.exe").to_string_lossy() }),
        json!({ "id": "service-s", "path": service_s_pkg.join("service-s.exe").to_string_lossy() }),
        json!({ "id": "desktop-b", "path": desktop_b.join("desktop-b.exe").to_string_lossy() }),
        json!({ "id": "desktop-c", "path": desktop_c.join("desktop-c.exe").to_string_lossy() }),
    ];

    let report = run_with_records(&ledger, &mut records).expect("迁移执行失败");
    assert!(!report.skipped_already_completed);
    assert_eq!(report.flattened_count, 1);
    assert_eq!(report.conflict_count, 0);
    assert_eq!(report.deferred_busy_count, 0);
    assert!(report.registry_updated);
    assert!(report.marked_completed);

    // 桌面应用 A 已完整拍平，旧 package/ 空壳已删，用户数据与缓存丝毫未动
    assert!(!desktop_a_pkg.exists(), "空 package 目录应被移除");
    assert_eq!(
        std::fs::read(desktop_a.join("desktop-a.exe")).unwrap(),
        b"desktop-exe"
    );
    assert_eq!(
        std::fs::read(desktop_a.join("desktop-a-backend.exe")).unwrap(),
        b"sidecar-exe"
    );
    assert_eq!(
        std::fs::read(desktop_a.join("assets").join("icon.png")).unwrap(),
        b"png-data"
    );
    assert!(desktop_a.join("fw-app.json").is_file());
    assert_eq!(
        std::fs::read(desktop_a.join("data").join("user.json")).unwrap(),
        br#"{"ok":true}"#
    );
    assert_eq!(
        std::fs::read(desktop_a.join("webview2").join("cache.dat")).unwrap(),
        b"wv-cache"
    );
    assert_eq!(
        std::fs::read(desktop_a.join("window-bounds.json")).unwrap(),
        br#"{"x":10}"#
    );
    assert_eq!(
        records[0]["path"].as_str().unwrap(),
        desktop_a.join("desktop-a.exe").to_string_lossy()
    );

    // 服务应用 S 原封不动
    assert!(service_s_pkg.join("service-s.exe").is_file());
    assert!(service_s_pkg.join("data").join("service-profile.json").is_file());
    assert!(service_s_pkg
        .join("programs")
        .join("tool")
        .join("current.json")
        .is_file());
    assert_eq!(
        records[1]["path"].as_str().unwrap(),
        service_s_pkg.join("service-s.exe").to_string_lossy()
    );

    // 扁平应用 B 与自带内部 package/ 的应用 C 均毫发无损
    assert_eq!(
        std::fs::read(desktop_b.join("data").join("keep.json")).unwrap(),
        br#"{"b":1}"#
    );
    assert_eq!(
        std::fs::read(desktop_c.join("package").join("internal.dat")).unwrap(),
        b"app-internal-package"
    );
}

#[test]
fn completed_migration_never_touches_future_app_located_in_package_dir() {
    let root = TempRoot::new("one-shot-never-blacklist");
    let ledger = root.path().join("__app").join("migrations.json");

    // 首次全新宿主（空注册表）启动：立刻封存完成标记。
    let mut empty: Vec<Value> = Vec::new();
    let first = run_with_records(&ledger, &mut empty).expect("首次空注册表迁移失败");
    assert!(first.marked_completed);
    assert!(!first.registry_updated);

    // 未来用户注册了一个自己特意放在名为 package 的目录下的第三方桌面应用
    let future_pkg = root.path().join("vendor").join("package");
    write_desktop_manifest(&future_pkg, "future-app", "future.exe");
    let mut future_records = vec![json!({
        "id": "future-app",
        "path": future_pkg.join("future.exe").to_string_lossy()
    })];

    let second = run_with_records(&ledger, &mut future_records).expect("二次启动迁移失败");
    assert!(second.skipped_already_completed);
    assert_eq!(second.flattened_count, 0);
    assert!(!second.registry_updated);
    assert!(
        future_pkg.join("future.exe").is_file(),
        "已完成的一次性迁移绝不能再触碰未来任何名为 package 的目录"
    );
}

#[test]
fn conflict_in_container_dir_skips_without_overwriting_existing_files() {
    let root = TempRoot::new("conflict");
    let ledger = root.path().join("__app").join("migrations.json");
    let container = root.path().join("apps").join("conflict-app");
    let pkg = container.join("package");

    write_desktop_manifest(&pkg, "conflict-app", "conflict-app.exe");
    write_file(&pkg.join("assets").join("new.txt"), b"from-package");
    // 外层已有同名文件 assets，与 package/assets 冲突
    write_file(&container.join("assets"), b"existing-user-file");

    let old_path = pkg.join("conflict-app.exe").to_string_lossy().to_string();
    let mut records = vec![json!({ "id": "conflict-app", "path": old_path })];

    let report = run_with_records(&ledger, &mut records).expect("冲突场景不应崩溃");
    assert_eq!(report.flattened_count, 0);
    assert_eq!(report.conflict_count, 1);
    assert!(!report.registry_updated);
    assert_eq!(
        std::fs::read(container.join("assets")).unwrap(),
        b"existing-user-file",
        "发生同名冲突时绝不得覆盖外层已有文件"
    );
    assert!(pkg.join("conflict-app.exe").is_file());
    assert_eq!(records[0]["path"].as_str().unwrap(), old_path);
}

#[cfg(windows)]
#[test]
fn locked_executable_rolls_back_all_moved_entries_and_completes_on_next_startup() {
    use std::os::windows::fs::OpenOptionsExt;

    let root = TempRoot::new("locked-rollback");
    let ledger = root.path().join("__app").join("migrations.json");
    let container = root.path().join("apps").join("busy-app");
    let pkg = container.join("package");

    write_desktop_manifest(&pkg, "busy-app", "busy-app.exe");
    write_file(&pkg.join("aaa-sibling.dll"), b"sibling-bytes");
    write_file(&container.join("data").join("keep.json"), br#"{"safe":1}"#);

    let old_exe = pkg.join("busy-app.exe");
    let lock = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(0)
        .open(&old_exe)
        .expect("独占打开测试可执行文件失败");

    let mut records = vec![json!({
        "id": "busy-app",
        "path": old_exe.to_string_lossy()
    })];

    let first = run_with_records(&ledger, &mut records).expect("占用期间迁移应温和回滚");
    assert_eq!(first.flattened_count, 0);
    assert_eq!(first.deferred_busy_count, 1);
    assert!(!first.registry_updated);
    assert!(!first.marked_completed, "有应用被占用回滚时不得提前封存完成标记");
    assert!(
        pkg.join("aaa-sibling.dll").is_file(),
        "先移动的兄弟文件必须已完整回滚回 package/"
    );
    assert!(!container.join("aaa-sibling.dll").exists());
    assert_eq!(
        records[0]["path"].as_str().unwrap(),
        old_exe.to_string_lossy()
    );

    // 释放占用锁后模拟下次启动宿主：应自动补完拍平并封存账本。
    drop(lock);
    let second = run_with_records(&ledger, &mut records).expect("解锁后重试迁移应成功");
    assert_eq!(second.flattened_count, 1);
    assert_eq!(second.deferred_busy_count, 0);
    assert!(second.registry_updated);
    assert!(second.marked_completed);
    assert!(!pkg.exists());
    assert!(container.join("busy-app.exe").is_file());
    assert!(container.join("aaa-sibling.dll").is_file());
    assert_eq!(
        std::fs::read(container.join("data").join("keep.json")).unwrap(),
        br#"{"safe":1}"#
    );
    assert_eq!(
        records[0]["path"].as_str().unwrap(),
        container.join("busy-app.exe").to_string_lossy()
    );
}

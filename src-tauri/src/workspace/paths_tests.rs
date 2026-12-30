use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Barrier};

use super::{HostBaseDirKind, HostBaseDirStore};
use crate::data_dir_lock::{
    try_acquire_file, DataDirLockError, HeldDataDirLock, DATA_DIR_IN_USE_CODE, DATA_DIR_LOCK_FILE,
};

fn unique_test_dir(label: &str) -> PathBuf {
    static SEQ: AtomicUsize = AtomicUsize::new(0);
    let seq = SEQ.fetch_add(1, Ordering::Relaxed);
    std::env::temp_dir().join(format!(
        "fast-window-base-dir-{label}-{}-{}-{seq}",
        std::process::id(),
        crate::now_ms()
    ))
}

#[test]
fn explicit_override_freezes_without_touching_exe_dir_or_system_app_data() {
    let root = unique_test_dir("explicit");
    let override_dir = root.join("override");
    let exe_dir = root.join("exe");
    let sys_dir = root.join("system");
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&exe_dir).unwrap();
    fs::create_dir_all(&sys_dir).unwrap();

    let lock = HeldDataDirLock::new();
    let store = HostBaseDirStore::new();
    let early = store
        .resolve_early(Some(&override_dir), &exe_dir, |dir| lock.acquire(dir))
        .expect("explicit override should lock and freeze")
        .expect("explicit override must resolve during early startup");

    assert_eq!(early.path, override_dir);
    assert_eq!(early.kind, HostBaseDirKind::ExplicitOverride);
    assert!(override_dir.join(DATA_DIR_LOCK_FILE).is_file());
    assert!(
        !exe_dir.join(DATA_DIR_LOCK_FILE).exists(),
        "显式指定 dataDir 时不应在程序目录建锁"
    );

    let sys_calls = AtomicUsize::new(0);
    let finalized = store
        .finalize_on_setup(
            || {
                sys_calls.fetch_add(1, Ordering::SeqCst);
                Ok(sys_dir.clone())
            },
            |dir| lock.acquire(dir),
        )
        .expect("setup finalization should reuse frozen override");

    assert_eq!(finalized.path, override_dir);
    assert_eq!(finalized.kind, HostBaseDirKind::ExplicitOverride);
    assert_eq!(sys_calls.load(Ordering::SeqCst), 0);

    drop(lock);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn explicit_override_permission_denied_fails_fast_without_system_fallback() {
    let store = HostBaseDirStore::new();
    let override_dir = PathBuf::from("X:/readonly-override");
    let exe_dir = PathBuf::from("X:/exe-dir");

    let error = store
        .resolve_early(Some(&override_dir), &exe_dir, |dir| {
            Err(DataDirLockError::PermissionDenied {
                base_dir: dir.to_path_buf(),
                action: "打开数据目录锁文件",
                source: io::Error::from(ErrorKind::PermissionDenied),
            })
        })
        .expect_err("显式指定的目录无权限时必须立刻报错，绝不能静默回退到系统目录");

    assert!(error.is_permission_denied());
    assert!(store.frozen().is_none());
}

#[test]
fn portable_exe_dir_freezes_once_and_never_drifts_under_concurrency_or_poisoned_system_dir() {
    let root = unique_test_dir("portable-frozen");
    let exe_dir = root.join("portable-exe");
    let sys_dir = root.join("system-appdata");
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&exe_dir).unwrap();

    // 在系统目录预埋一份过期的“幽灵”注册表副本，复现跨目录回滚事故前提。
    let ghost_registry = sys_dir
        .join("data")
        .join("__app")
        .join("storage")
        .join("registeredApps.json");
    fs::create_dir_all(ghost_registry.parent().unwrap()).unwrap();
    fs::write(&ghost_registry, r#"[{"id":"ghost-from-dec19"}]"#).unwrap();

    let lock = HeldDataDirLock::new();
    let store = Arc::new(HostBaseDirStore::new());
    let lock_calls = AtomicUsize::new(0);

    let early = store
        .resolve_early(None, &exe_dir, |dir| {
            lock_calls.fetch_add(1, Ordering::SeqCst);
            lock.acquire(dir)
        })
        .expect("writable portable exe_dir should succeed")
        .expect("portable exe_dir must freeze in early phase");

    assert_eq!(early.path, exe_dir);
    assert_eq!(early.kind, HostBaseDirKind::PortableExeDir);
    assert_eq!(lock_calls.load(Ordering::SeqCst), 1);

    // setup 阶段绝不能重新解析系统目录。
    let sys_calls = AtomicUsize::new(0);
    let finalized = store
        .finalize_on_setup(
            || {
                sys_calls.fetch_add(1, Ordering::SeqCst);
                Ok(sys_dir.clone())
            },
            |dir| lock.acquire(dir),
        )
        .expect("setup finalization should keep frozen portable dir");
    assert_eq!(finalized.path, exe_dir);
    assert_eq!(sys_calls.load(Ordering::SeqCst), 0);

    // 高并发读取已冻结路径：全部返回 exe_dir，零磁盘探测，零探测临时文件。
    let thread_count = 16usize;
    let barrier = Arc::new(Barrier::new(thread_count));
    let handles: Vec<_> = (0..thread_count)
        .map(|_| {
            let store = Arc::clone(&store);
            let barrier = Arc::clone(&barrier);
            let expected = exe_dir.clone();
            std::thread::spawn(move || {
                barrier.wait();
                for _ in 0..300 {
                    let resolved = store.frozen().expect("base dir must remain frozen");
                    assert_eq!(resolved.path, expected);
                    assert_eq!(resolved.kind, HostBaseDirKind::PortableExeDir);
                }
            })
        })
        .collect();
    for handle in handles {
        handle.join().expect("reader thread panicked");
    }

    let exe_entries: Vec<String> = fs::read_dir(&exe_dir)
        .unwrap()
        .flatten()
        .map(|entry| entry.file_name().to_string_lossy().to_string())
        .collect();
    assert_eq!(
        exe_entries,
        vec![DATA_DIR_LOCK_FILE.to_string()],
        "便携目录只应存在唯一独占锁文件，绝不能产生任何 .fast-window.write-test 探测文件"
    );
    assert!(
        !sys_dir.join(DATA_DIR_LOCK_FILE).exists(),
        "便携模式下绝不应在系统目录建锁或落盘"
    );

    drop(lock);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn portable_exe_dir_in_use_fails_fast_and_never_falls_back_to_system_app_data() {
    let root = unique_test_dir("portable-in-use");
    let exe_dir = root.join("portable-exe");
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&exe_dir).unwrap();

    // 实例 1 已占住便携目录独占锁。
    let instance_one_lock = try_acquire_file(&exe_dir).expect("first instance lock must succeed");

    // 实例 2 启动：必须以 FAST_WINDOW_DATA_DIR_IN_USE 明确报错，绝不能误判成只读目录去回退系统目录。
    let instance_two_lock = HeldDataDirLock::new();
    let store = HostBaseDirStore::new();
    let error = store
        .resolve_early(None, &exe_dir, |dir| instance_two_lock.acquire(dir))
        .expect_err("second portable instance must fail fast with InUse");

    assert!(
        matches!(error, DataDirLockError::InUse { .. }),
        "expected InUse, got: {error:?}"
    );
    assert!(error.to_string().contains(DATA_DIR_IN_USE_CODE));
    assert!(store.frozen().is_none());

    drop(instance_one_lock);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn readonly_exe_dir_defers_to_setup_and_freezes_system_app_data_once() {
    let root = unique_test_dir("readonly-msi");
    let exe_dir = root.join("program-files");
    let sys_dir = root.join("system-appdata");
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&exe_dir).unwrap();

    let store = HostBaseDirStore::new();
    let early = store
        .resolve_early(None, &exe_dir, |dir| {
            Err(DataDirLockError::PermissionDenied {
                base_dir: dir.to_path_buf(),
                action: "打开数据目录锁文件",
                source: io::Error::from(ErrorKind::PermissionDenied),
            })
        })
        .expect("readonly Program Files should defer to setup");
    assert!(early.is_none());
    assert!(store.frozen().is_none());

    let lock = HeldDataDirLock::new();
    let sys_calls = AtomicUsize::new(0);
    let first = store
        .finalize_on_setup(
            || {
                sys_calls.fetch_add(1, Ordering::SeqCst);
                Ok(sys_dir.clone())
            },
            |dir| lock.acquire(dir),
        )
        .expect("setup should lock and freeze system app data dir");
    assert_eq!(first.path, sys_dir);
    assert_eq!(first.kind, HostBaseDirKind::SystemAppData);
    assert!(sys_dir.join(DATA_DIR_LOCK_FILE).is_file());
    assert_eq!(sys_calls.load(Ordering::SeqCst), 1);

    // 再次调用 finalize_on_setup 绝不重算，始终复用已冻结目录。
    let second = store
        .finalize_on_setup(
            || {
                sys_calls.fetch_add(1, Ordering::SeqCst);
                Ok(root.join("another-dir"))
            },
            |dir| lock.acquire(dir),
        )
        .expect("second finalize must reuse frozen system dir");
    assert_eq!(second.path, sys_dir);
    assert_eq!(sys_calls.load(Ordering::SeqCst), 1);

    drop(lock);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn setup_fails_fast_when_system_app_data_unavailable_never_uses_cwd() {
    let store = HostBaseDirStore::new();
    let error = store
        .finalize_on_setup(
            || Err("无法获取系统应用数据目录".to_string()),
            |_dir| Ok(()),
        )
        .expect_err("系统目录不可用时必须报错退出，绝不能污染当前工作目录");
    assert!(error.contains("无法获取系统应用数据目录"));
    assert!(store.frozen().is_none());
}

#[test]
fn unexpected_io_error_on_exe_dir_fails_fast_without_system_fallback() {
    let store = HostBaseDirStore::new();
    let exe_dir = PathBuf::from("E:/fast-window");
    let error = store
        .resolve_early(None, &exe_dir, |dir| {
            Err(DataDirLockError::Io {
                base_dir: dir.to_path_buf(),
                action: "打开数据目录锁文件",
                source: io::Error::from(ErrorKind::Interrupted),
            })
        })
        .expect_err("非权限类临时 I/O 异常必须立刻报错，绝不能静默切往系统目录");
    assert!(matches!(error, DataDirLockError::Io { .. }));
    assert!(store.frozen().is_none());
}

fn collect_rs_files(dir: &Path, out: &mut Vec<PathBuf>) {
    for entry in fs::read_dir(dir).unwrap() {
        let entry = entry.unwrap();
        let path = entry.path();
        if path.is_dir() {
            collect_rs_files(&path, out);
        } else if path.extension().and_then(|ext| ext.to_str()) == Some("rs") {
            out.push(path);
        }
    }
}

fn normalized_rel_path(src_root: &Path, file: &Path) -> String {
    file.strip_prefix(src_root)
        .unwrap_or(file)
        .to_string_lossy()
        .replace('\\', "/")
}

/// 提取单个 Rust 文件中的生产代码行（保留原始 1-based 行号，精确跳过 `#[cfg(test)]` 修饰的
/// 函数、模块或外部测试模块声明，避免因文件前半段存在 `#[cfg(test)] fn` 而漏扫后续生产代码）。
fn extract_production_lines(text: &str) -> Vec<(usize, String)> {
    let mut out = Vec::new();
    let mut pending_cfg_test = false;
    let mut skip_brace_depth: usize = 0;

    for (index, raw_line) in text.lines().enumerate() {
        let code = raw_line.split("//").next().unwrap_or("");
        let trimmed = code.trim();

        if skip_brace_depth > 0 {
            for ch in code.chars() {
                if ch == '{' {
                    skip_brace_depth += 1;
                } else if ch == '}' {
                    skip_brace_depth = skip_brace_depth.saturating_sub(1);
                }
            }
            continue;
        }

        if trimmed.starts_with("#[cfg(test)]") {
            pending_cfg_test = true;
            continue;
        }

        if pending_cfg_test {
            if trimmed.is_empty() || trimmed.starts_with("#[") {
                continue;
            }
            let opens = code.chars().filter(|&c| c == '{').count();
            let closes = code.chars().filter(|&c| c == '}').count();
            if opens > 0 {
                pending_cfg_test = false;
                skip_brace_depth = opens.saturating_sub(closes);
                continue;
            }
            if trimmed.ends_with(';') {
                pending_cfg_test = false;
                continue;
            }
            continue;
        }

        out.push((index + 1, code.to_string()));
    }
    out
}

fn is_test_only_file(rel: &str) -> bool {
    rel.ends_with("_tests.rs")
        || rel.ends_with("/tests.rs")
        || rel.contains("/tests/")
        || rel.ends_with("/tests_unit.rs")
        || rel.ends_with("/tests_property.rs")
}

#[test]
fn production_sources_only_resolve_system_app_data_dir_in_workspace_paths() {
    let src_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut files = Vec::new();
    collect_rs_files(&src_dir, &mut files);
    let mut violations = Vec::new();
    for file in files {
        let rel = normalized_rel_path(&src_dir, &file);
        if rel == "workspace/paths.rs" || is_test_only_file(&rel) {
            continue;
        }
        let text = fs::read_to_string(&file).unwrap();
        for (line_no, code) in extract_production_lines(&text) {
            if code.contains(".app_data_dir()") {
                violations.push(format!("{rel}:{line_no}"));
            }
        }
    }
    assert!(
        violations.is_empty(),
        "禁止在 workspace/paths.rs 之外的生产代码调用 .app_data_dir() 绕过统一冻结根目录，发现违规: {violations:?}"
    );
}

#[test]
fn production_host_base_dir_resolution_never_calls_is_dir_writable_or_current_dir() {
    let src_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut violations = Vec::new();
    for rel in ["workspace/paths.rs", "launch_config.rs"] {
        let file = src_dir.join(rel);
        let text = fs::read_to_string(&file).unwrap();
        for (line_no, code) in extract_production_lines(&text) {
            if code.contains("is_dir_writable") || code.contains("current_dir") {
                violations.push(format!("{rel}:{line_no}: {}", code.trim()));
            }
        }
    }
    assert!(
        violations.is_empty(),
        "宿主数据根目录裁定不得调用 is_dir_writable 做临时探测，也不得回退到 current_dir，发现违规: {violations:?}"
    );
}

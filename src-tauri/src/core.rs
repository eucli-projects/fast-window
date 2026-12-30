use std::io::ErrorKind;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

static WRITE_TEST_SEQ: AtomicU64 = AtomicU64::new(0);
const MAX_WRITE_TEST_ATTEMPTS: usize = 16;

pub(crate) fn is_http_url(url: &str) -> bool {
    let u = url.trim();
    let u = u.to_ascii_lowercase();
    u.starts_with("http://") || u.starts_with("https://")
}

pub(crate) fn is_https_url(url: &str) -> bool {
    let u = url.trim();
    let u = u.to_ascii_lowercase();
    u.starts_with("https://")
}

fn hex_val(c: u8) -> Option<u8> {
    match c {
        b'0'..=b'9' => Some(c - b'0'),
        b'a'..=b'f' => Some(c - b'a' + 10),
        b'A'..=b'F' => Some(c - b'A' + 10),
        _ => None,
    }
}

pub(crate) fn parse_sha256_hex_32(raw: &str) -> Result<[u8; 32], String> {
    let s = raw.trim();
    if s.len() != 64 {
        return Err("sha256 必须为 64 位十六进制字符串".to_string());
    }
    let bytes = s.as_bytes();
    let mut out = [0u8; 32];
    let mut i = 0usize;
    while i < 64 {
        let hi = hex_val(bytes[i]).ok_or_else(|| "sha256 存在非十六进制字符".to_string())?;
        let lo = hex_val(bytes[i + 1]).ok_or_else(|| "sha256 存在非十六进制字符".to_string())?;
        out[i / 2] = (hi << 4) | lo;
        i += 2;
    }
    Ok(out)
}

pub(crate) fn to_hex_lower(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = Vec::<u8>::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize]);
        out.push(HEX[(b & 0x0f) as usize]);
    }
    String::from_utf8(out).unwrap_or_default()
}

pub(crate) fn normalize_zip_name(name: &str) -> String {
    let mut s = name.replace('\\', "/");
    // 前缀可以交替出现（如 `.//a`）：只剥一轮会在结果里留下 `/a`，
    // 破坏「相对路径、无前导斜杠、无 `./`」这条归一化不变量。
    loop {
        let next = s
            .strip_prefix('/')
            .or_else(|| s.strip_prefix("./"))
            .map(str::to_string);
        match next {
            Some(rest) => s = rest,
            None => break,
        }
    }
    s
}

pub(crate) fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_else(|_| Duration::from_millis(0))
        .as_millis() as u64
}

pub(crate) fn rand_u32(seed: u64) -> u32 {
    let mut x = (seed as u32).wrapping_mul(1664525).wrapping_add(1013904223);
    x ^= x << 13;
    x ^= x >> 17;
    x ^ (x << 5)
}

pub(crate) fn is_dir_writable(dir: &Path) -> bool {
    let pid = std::process::id();
    for _ in 0..MAX_WRITE_TEST_ATTEMPTS {
        let seq = WRITE_TEST_SEQ.fetch_add(1, Ordering::Relaxed);
        let probe = dir.join(format!(".fast-window.write-test.{pid}.{seq}.tmp"));
        match std::fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&probe)
        {
            Ok(file) => {
                // Windows NTFS 下必须先显式关闭句柄再删文件，避免产生 STATUS_DELETE_PENDING 窗口。
                drop(file);
                let _ = std::fs::remove_file(&probe);
                return true;
            }
            Err(error) if error.kind() == ErrorKind::AlreadyExists => continue,
            Err(_) => return false,
        }
    }
    false
}

#[cfg(test)]
mod property_tests {
    use super::{is_http_url, is_https_url, normalize_zip_name, parse_sha256_hex_32, to_hex_lower};
    use proptest::prelude::*;

    proptest! {
        #![proptest_config(ProptestConfig {
            // 绝不在源码树生成 proptest-regressions/：失败案例只在本条验证会话里复现。
            failure_persistence: None,
            cases: 256,
            ..ProptestConfig::default()
        })]

        #[test]
        fn sha256_hex_round_trips(bytes in any::<[u8; 32]>()) {
            let hex = to_hex_lower(&bytes);
            prop_assert_eq!(hex.len(), 64);
            let parsed = parse_sha256_hex_32(&hex).map_err(TestCaseError::fail)?;
            prop_assert_eq!(parsed, bytes);
            // 大写形式必须解析出同一份字节。
            let parsed_upper = parse_sha256_hex_32(&hex.to_ascii_uppercase())
                .map_err(TestCaseError::fail)?;
            prop_assert_eq!(parsed_upper, bytes);
        }

        #[test]
        fn sha256_accepts_exactly_trimmed_64_hex(raw in ".{0,160}") {
            let expected = {
                let trimmed = raw.trim();
                trimmed.len() == 64 && trimmed.bytes().all(|byte| byte.is_ascii_hexdigit())
            };
            let parsed = parse_sha256_hex_32(&raw);
            prop_assert_eq!(parsed.is_ok(), expected);
            if let Ok(bytes) = parsed {
                prop_assert_eq!(to_hex_lower(&bytes), raw.trim().to_ascii_lowercase());
            }
        }

        #[test]
        fn normalize_zip_name_is_idempotent_and_relative(raw in ".*") {
            let once = normalize_zip_name(&raw);
            prop_assert_eq!(&once, &normalize_zip_name(&once));
            prop_assert!(!once.contains('\\'));
            prop_assert!(!once.starts_with('/'));
            prop_assert!(!once.starts_with("./"));
        }

        #[test]
        fn url_scheme_checks_are_case_and_whitespace_insensitive(path in ".*") {
            let http = format!("http://{path}");
            let https = format!("https://{path}");
            prop_assert!(is_http_url(&http));
            prop_assert!(!is_https_url(&http));
            prop_assert!(is_http_url(&https));
            prop_assert!(is_https_url(&https));

            for text in [http, https] {
                prop_assert!(is_http_url(&text.to_ascii_uppercase()));
                let padded = format!("  {text}\t");
                prop_assert!(is_http_url(&padded));
            }
            // https 是 http 的子集：任何被认成 https 的文本都必须先被认成 http。
            if is_https_url(&path) {
                prop_assert!(is_http_url(&path));
            }
        }
    }

    #[test]
    fn normalize_zip_name_collapses_interleaved_prefixes() {
        // 回归：`.//a` / `./\\a` 曾只剥一轮前缀，留下 `/a`。
        for raw in [".//a", "./\\a", "//a", "/./a", "././a", ".\\/a"] {
            let normalized = normalize_zip_name(raw);
            assert_eq!(normalized, "a", "raw={raw:?}");
            assert_eq!(normalize_zip_name(&normalized), normalized);
        }
    }

    #[test]
    fn is_dir_writable_survives_high_concurrency_without_false_negatives_or_leftovers() {
        use super::is_dir_writable;
        use std::sync::{Arc, Barrier};

        let root = std::env::temp_dir().join(format!(
            "fast-window-writable-concurrency-test-{}-{}",
            std::process::id(),
            super::now_ms()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();

        let thread_count = 16usize;
        let iterations = 150usize;
        let barrier = Arc::new(Barrier::new(thread_count));
        let dir = Arc::new(root.clone());

        let handles: Vec<_> = (0..thread_count)
            .map(|_| {
                let barrier = Arc::clone(&barrier);
                let dir = Arc::clone(&dir);
                std::thread::spawn(move || {
                    barrier.wait();
                    let mut failures = 0usize;
                    for _ in 0..iterations {
                        if !is_dir_writable(&dir) {
                            failures += 1;
                        }
                    }
                    failures
                })
            })
            .collect();

        let total_failures: usize = handles
            .into_iter()
            .map(|h| h.join().expect("worker thread panicked"))
            .sum();

        let leftovers: Vec<String> = std::fs::read_dir(&root)
            .unwrap()
            .flatten()
            .map(|entry| entry.file_name().to_string_lossy().to_string())
            .collect();

        let _ = std::fs::remove_dir_all(&root);

        assert_eq!(
            total_failures, 0,
            "并发检测可写目录出现 {total_failures} 次假阴性（Windows 共享探测文件 DELETE_PENDING 竞态）"
        );
        assert!(
            leftovers.is_empty(),
            "检测结束后不应在目标目录残留任何探测文件: {leftovers:?}"
        );
    }

    #[test]
    fn is_dir_writable_rejects_missing_dir_and_regular_file() {
        use super::is_dir_writable;

        let root = std::env::temp_dir().join(format!(
            "fast-window-writable-negative-test-{}-{}",
            std::process::id(),
            super::now_ms()
        ));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).unwrap();

        let missing = root.join("does-not-exist");
        assert!(!is_dir_writable(&missing));

        let regular_file = root.join("file.txt");
        std::fs::write(&regular_file, b"x").unwrap();
        assert!(!is_dir_writable(&regular_file));

        let _ = std::fs::remove_dir_all(&root);
    }
}

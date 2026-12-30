//! 数据目录独占进程锁：阻止两个宿主实例同时写入同一份 dataDir。
//!
//! 基于 Rust 标准库 `File::try_lock()`（底层 Windows LockFileEx / Unix flock），
//! 进程异常崩溃时由操作系统内核自动释放，绝不残留死锁文件。

use std::fmt;
use std::fs::{self, File, OpenOptions, TryLockError};
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub(crate) const DATA_DIR_LOCK_FILE: &str = ".fast-window.lock";
pub(crate) const DATA_DIR_IN_USE_CODE: &str = "FAST_WINDOW_DATA_DIR_IN_USE";

#[derive(Debug)]
pub(crate) enum DataDirLockError {
    InUse {
        base_dir: PathBuf,
    },
    PermissionDenied {
        base_dir: PathBuf,
        action: &'static str,
        source: io::Error,
    },
    Io {
        base_dir: PathBuf,
        action: &'static str,
        source: io::Error,
    },
    AlreadyLockedDifferentDir {
        locked_dir: PathBuf,
        requested_dir: PathBuf,
    },
}

impl DataDirLockError {
    pub(crate) fn is_permission_denied(&self) -> bool {
        matches!(self, Self::PermissionDenied { .. })
    }
}

impl fmt::Display for DataDirLockError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InUse { base_dir } => write!(
                f,
                "{DATA_DIR_IN_USE_CODE}: 数据目录 {} 已被另一个 Fast Window 实例占用",
                base_dir.display()
            ),
            Self::PermissionDenied {
                base_dir,
                action,
                source,
            } => write!(f, "{action} {} 失败: {source}", base_dir.display()),
            Self::Io {
                base_dir,
                action,
                source,
            } => write!(f, "{action} {} 失败: {source}", base_dir.display()),
            Self::AlreadyLockedDifferentDir {
                locked_dir,
                requested_dir,
            } => write!(
                f,
                "数据目录锁已绑定到 {}，拒绝在运行期切换到 {}",
                locked_dir.display(),
                requested_dir.display()
            ),
        }
    }
}

impl From<DataDirLockError> for String {
    fn from(error: DataDirLockError) -> Self {
        error.to_string()
    }
}

struct LockedEntry {
    base_dir: PathBuf,
    _file: File,
}

pub(crate) struct HeldDataDirLock {
    held: Mutex<Option<LockedEntry>>,
}

impl HeldDataDirLock {
    pub(crate) const fn new() -> Self {
        Self {
            held: Mutex::new(None),
        }
    }

    pub(crate) fn acquire(&self, base_dir: &Path) -> Result<(), DataDirLockError> {
        let mut guard = self.held.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(existing) = guard.as_ref() {
            if same_directory(&existing.base_dir, base_dir) {
                return Ok(());
            }
            return Err(DataDirLockError::AlreadyLockedDifferentDir {
                locked_dir: existing.base_dir.clone(),
                requested_dir: base_dir.to_path_buf(),
            });
        }
        let file = try_acquire_file(base_dir)?;
        let normalized = canonical_or_owned(base_dir);
        *guard = Some(LockedEntry {
            base_dir: normalized,
            _file: file,
        });
        Ok(())
    }
}

static HELD_LOCK: HeldDataDirLock = HeldDataDirLock::new();

/// 获取进程级数据目录独占锁；若本进程已锁定同一目录则幂等放行，
/// 若试图切换到不同目录则立即报错，绝不允许单进程跨目录漂移。
pub(crate) fn acquire(base_dir: &Path) -> Result<(), DataDirLockError> {
    HELD_LOCK.acquire(base_dir)
}

pub(crate) fn is_read_only_io_error(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        ErrorKind::PermissionDenied | ErrorKind::ReadOnlyFilesystem
    )
}

fn classify_io_error(base_dir: &Path, action: &'static str, source: io::Error) -> DataDirLockError {
    if is_read_only_io_error(&source) {
        DataDirLockError::PermissionDenied {
            base_dir: base_dir.to_path_buf(),
            action,
            source,
        }
    } else {
        DataDirLockError::Io {
            base_dir: base_dir.to_path_buf(),
            action,
            source,
        }
    }
}

fn canonical_or_owned(path: &Path) -> PathBuf {
    fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

fn same_directory(left: &Path, right: &Path) -> bool {
    let a = canonical_or_owned(left);
    let b = canonical_or_owned(right);
    #[cfg(windows)]
    {
        a.to_string_lossy().eq_ignore_ascii_case(&b.to_string_lossy())
    }
    #[cfg(not(windows))]
    {
        a == b
    }
}

pub(crate) fn try_acquire_file(base_dir: &Path) -> Result<File, DataDirLockError> {
    fs::create_dir_all(base_dir)
        .map_err(|error| classify_io_error(base_dir, "创建数据根目录", error))?;
    let lock_path = base_dir.join(DATA_DIR_LOCK_FILE);
    let file = OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .truncate(false)
        .open(&lock_path)
        .map_err(|error| classify_io_error(&lock_path, "打开数据目录锁文件", error))?;

    match file.try_lock() {
        Ok(()) => Ok(file),
        Err(TryLockError::WouldBlock) => Err(DataDirLockError::InUse {
            base_dir: base_dir.to_path_buf(),
        }),
        Err(TryLockError::Error(error)) => Err(DataDirLockError::Io {
            base_dir: base_dir.to_path_buf(),
            action: "锁定数据目录",
            source: error,
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unique_test_dir(label: &str) -> PathBuf {
        std::env::temp_dir().join(format!(
            "fast-window-data-dir-lock-{label}-{}-{}",
            std::process::id(),
            crate::now_ms()
        ))
    }

    #[test]
    fn exclusive_lock_rejects_concurrent_acquire_and_releases_on_drop() {
        let dir = unique_test_dir("exclusive");
        let _ = fs::remove_dir_all(&dir);

        let first = try_acquire_file(&dir).expect("first lock should succeed");
        let conflict = try_acquire_file(&dir).expect_err("second lock must fail");
        assert!(
            matches!(conflict, DataDirLockError::InUse { .. }),
            "expected InUse, got: {conflict:?}"
        );
        assert!(
            !conflict.is_permission_denied(),
            "InUse 绝不能被误判为只读目录 PermissionDenied"
        );
        assert!(
            conflict.to_string().contains(DATA_DIR_IN_USE_CODE),
            "expected {DATA_DIR_IN_USE_CODE}, got: {conflict}"
        );

        drop(first);
        let second = try_acquire_file(&dir).expect("lock should succeed after drop");
        drop(second);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn held_lock_is_idempotent_for_same_dir_and_rejects_different_dir() {
        let dir_a = unique_test_dir("same-a");
        let dir_b = unique_test_dir("diff-b");
        let _ = fs::remove_dir_all(&dir_a);
        let _ = fs::remove_dir_all(&dir_b);

        let slot = HeldDataDirLock::new();
        slot.acquire(&dir_a).expect("initial acquire must succeed");
        slot.acquire(&dir_a)
            .expect("re-acquiring the exact same directory must be idempotent");

        let mismatch = slot
            .acquire(&dir_b)
            .expect_err("switching to another directory must fail fast");
        assert!(
            matches!(mismatch, DataDirLockError::AlreadyLockedDifferentDir { .. }),
            "expected AlreadyLockedDifferentDir, got: {mismatch:?}"
        );
        assert!(
            !dir_b.exists(),
            "被拒绝切换的目标目录不应被创建"
        );

        drop(slot);
        let _ = fs::remove_dir_all(&dir_a);
        let _ = fs::remove_dir_all(&dir_b);
    }

    #[test]
    fn read_only_io_error_classification_is_precise() {
        assert!(is_read_only_io_error(&io::Error::from(
            ErrorKind::PermissionDenied
        )));
        assert!(is_read_only_io_error(&io::Error::from(
            ErrorKind::ReadOnlyFilesystem
        )));
        assert!(!is_read_only_io_error(&io::Error::from(
            ErrorKind::WouldBlock
        )));
        assert!(!is_read_only_io_error(&io::Error::from(
            ErrorKind::Interrupted
        )));
        assert!(!is_read_only_io_error(&io::Error::from(ErrorKind::NotFound)));
    }
}

//! Cross-process coordination for native scans and shared file operations.
//! Uses Rust's standard OS-backed file locks; the service locks byte zero of
//! the same file with Python's msvcrt / flock. No photo or catalog is truncated.
use std::fs::{File, OpenOptions};
use std::path::{Path, PathBuf};

#[derive(Clone, Copy)]
pub(crate) enum Access {
    Scan,
    Change,
}

pub(crate) fn lock_path(database: &Path) -> PathBuf {
    let mut name = database.as_os_str().to_os_string();
    name.push(".fileops.lock");
    PathBuf::from(name)
}

pub(crate) fn pending_path(database: &Path) -> PathBuf {
    let mut name = database.as_os_str().to_os_string();
    name.push(".fileops.pending");
    PathBuf::from(name)
}

/// Windows std::fs::rename replaces an existing file. MoveFileExW with zero
/// flags omits REPLACE_EXISTING and COPY_ALLOWED, including a late UI conflict.
/// conflict resolution. Originals and rollback destinations are never replaced.
pub(crate) fn rename_no_replace(source: &Path, destination: &Path) -> std::io::Result<()> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        #[link(name = "kernel32")]
        unsafe extern "system" { fn MoveFileExW(existing: *const u16, new: *const u16, flags: u32) -> i32; }
        let source: Vec<u16> = source.as_os_str().encode_wide().chain(Some(0)).collect();
        let destination: Vec<u16> = destination.as_os_str().encode_wide().chain(Some(0)).collect();
        if unsafe { MoveFileExW(source.as_ptr(), destination.as_ptr(), 0) } == 0 { return Err(std::io::Error::last_os_error()); }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        if source.is_file() {
            std::fs::hard_link(source, destination)?;
            if let Err(error) = std::fs::remove_file(source) { let _ = std::fs::remove_file(destination); return Err(error); }
            Ok(())
        } else {
            if destination.try_exists()? { return Err(std::io::Error::from(std::io::ErrorKind::AlreadyExists)); }
            std::fs::rename(source, destination)
        }
    }
}

/// The returned File owns the lock until drop, including on errors or panic.
pub(crate) fn acquire(database: &Path, access: Access) -> Result<File, String> {
    if !database.is_file() {
        return Err("图库数据库不可用，未执行文件操作".into());
    }
    let file = OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(lock_path(database))
        .map_err(|_| "无法锁定图库文件操作，请检查管理库目录权限")?;
    let result = match access {
        Access::Scan => file.try_lock_shared(),
        Access::Change => file.try_lock(),
    };
    result.map_err(|_| "图库正在扫描或整理文件，请稍后重试")?;
    if pending_path(database).exists() {
        return Err("上一项文件整理尚未恢复，未开始新的扫描或文件操作".into());
    }
    Ok(file)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn fixture() -> (PathBuf, PathBuf) {
        let root = PathBuf::from(std::env::var("PHOTO_FUSION_TEST_WORK").expect("set an isolated work directory"));
        assert!(root.is_absolute());
        std::fs::create_dir_all(&root).unwrap();
        let directory = root.join(format!("coord-{}-{}", std::process::id(), SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()));
        std::fs::create_dir(&directory).unwrap();
        let database = directory.join("catalog.sqlite3");
        std::fs::write(&database, b"test catalog remains intact").unwrap();
        (directory, database)
    }

    fn cleanup(directory: PathBuf, database: PathBuf) {
        assert_eq!(std::fs::read(&database).unwrap(), b"test catalog remains intact");
        std::fs::remove_file(lock_path(&database)).unwrap();
        std::fs::remove_file(database).unwrap();
        std::fs::remove_dir(directory).unwrap();
    }

    #[test]
    fn no_replace_preserves_a_late_destination_and_original() {
        let (directory, database) = fixture();
        let destination = directory.join("existing.jpg");
        std::fs::write(&destination, b"competing original").unwrap();
        assert!(rename_no_replace(&database, &destination).is_err());
        assert_eq!(std::fs::read(&destination).unwrap(), b"competing original");
        let moved = directory.join("moved.db");
        rename_no_replace(&database, &moved).unwrap();
        assert!(!database.exists());
        rename_no_replace(&moved, &database).unwrap();
        std::fs::remove_file(destination).unwrap();
        // No lock was needed for this standalone primitive test.
        std::fs::write(lock_path(&database), b"").unwrap();
        cleanup(directory, database);
    }

    #[test]
    fn simultaneous_scans_block_changes_and_drop_releases_them() {
        let (directory, database) = fixture();
        let first = acquire(&database, Access::Scan).unwrap();
        let second = acquire(&database, Access::Scan).unwrap();
        assert!(acquire(&database, Access::Change).is_err());
        drop(first);
        assert!(acquire(&database, Access::Change).is_err());
        drop(second);
        let writer = acquire(&database, Access::Change).unwrap();
        assert!(acquire(&database, Access::Scan).is_err());
        assert!(acquire(&database, Access::Change).is_err());
        drop(writer);
        assert!(acquire(&database, Access::Scan).is_ok());
        cleanup(directory, database);
    }

    #[test]
    fn a_missing_database_is_never_created() {
        let (directory, database) = fixture();
        let missing = directory.join("missing.sqlite3");
        assert!(acquire(&missing, Access::Change).is_err());
        assert!(!missing.exists());
        assert!(!lock_path(&missing).exists());
        // Create just the lock file of the real database for scoped cleanup.
        drop(acquire(&database, Access::Scan).unwrap());
        cleanup(directory, database);
    }

    #[test]
    fn an_unfinished_operation_blocks_scans_and_changes_until_recovered() {
        let (directory, database) = fixture();
        std::fs::write(pending_path(&database), b"pending recovery").unwrap();
        assert!(acquire(&database, Access::Scan).is_err());
        assert!(acquire(&database, Access::Change).is_err());
        std::fs::remove_file(pending_path(&database)).unwrap();
        drop(acquire(&database, Access::Change).unwrap());
        cleanup(directory, database);
    }
}

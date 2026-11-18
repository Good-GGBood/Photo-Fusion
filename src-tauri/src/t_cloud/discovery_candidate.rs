//! Add-only registration primitive for durable notification candidates.
//! It never removes files, replaces existing photo rows, or selects a library;
//! Live Photo pair fields remain derived state of the existing scanner.
use crate::{t_config::AppConfig, t_sqlite::{AFile, AFolder, Album}, t_storage, t_utils};
use rusqlite::{Connection, OpenFlags, OptionalExtension, Transaction, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{collections::HashSet, fs, io, path::{Component, Path, PathBuf}, time::Duration};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct StableIdentity { volume: u64, file_id: u128, full: bool }

// The existing Python file-operations layer uses the same documented
// GetFileInformationByHandleEx FileIdInfo API, with the same legacy fallback.
// This avoids the 64-bit-only same-file key on filesystems such as ReFS.
#[cfg(windows)]
fn stable_identity(file: &fs::File) -> Result<StableIdentity, String> {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::{Foundation::HANDLE, Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, FILE_ID_INFO, FileIdInfo,
        GetFileInformationByHandle, GetFileInformationByHandleEx,
    }};
    let handle=HANDLE(file.as_raw_handle());
    let mut info=FILE_ID_INFO::default();
    let result = if unsafe { GetFileInformationByHandleEx(handle, FileIdInfo,
        (&mut info as *mut FILE_ID_INFO).cast(), std::mem::size_of::<FILE_ID_INFO>() as u32) }.is_ok() {
        StableIdentity { volume: info.VolumeSerialNumber,
            file_id: u128::from_le_bytes(info.FileId.Identifier), full: true }
    } else {
        let error = io::Error::last_os_error();
        if !matches!(error.raw_os_error(), Some(1 | 50 | 87)) { return Err(error.to_string()); }
        let mut old=BY_HANDLE_FILE_INFORMATION::default();
        unsafe { GetFileInformationByHandle(handle,&mut old) }.map_err(|e|e.to_string())?;
        StableIdentity { volume: old.dwVolumeSerialNumber as u64,
            file_id: ((old.nFileIndexHigh as u128) << 32) | old.nFileIndexLow as u128, full: false }
    };
    if result.file_id == 0 { return Err("无法确认文件身份".into()); }
    Ok(result)
}

#[cfg(unix)]
fn stable_identity(file: &fs::File) -> Result<StableIdentity, String> {
    use std::os::unix::fs::MetadataExt;
    let meta=file.metadata().map_err(|e|e.to_string())?;
    if meta.ino()==0 { return Err("无法确认文件身份".into()); }
    Ok(StableIdentity { volume:meta.dev(),file_id:meta.ino() as u128,full:true })
}

#[cfg(not(any(windows, unix)))]
fn stable_identity(_: &fs::File) -> Result<StableIdentity, String> { Err("此平台暂不支持文件身份验证".into()) }

fn identity_key(identity: StableIdentity) -> Option<(String, String)> {
    identity.full.then(|| (identity.volume.to_string(), format!("{:032x}", identity.file_id)))
}

fn remember_identity(conn: &Connection, file_id: i64, identity: StableIdentity) -> Result<(), String> {
    remember_identity_with_hash(conn, file_id, identity, None)
}

fn remember_identity_with_hash(conn: &Connection, file_id: i64, identity: StableIdentity,
                               sha256: Option<&str>) -> Result<(), String> {
    let Some((volume, object)) = identity_key(identity) else { return Ok(()); };
    conn.execute("INSERT INTO fusion_file_identity(file_id,volume_id,object_id,sha256)
        VALUES (?1,?2,?3,?4) ON CONFLICT(file_id) DO UPDATE SET
        sha256=CASE WHEN fusion_file_identity.volume_id<>excluded.volume_id
                         OR fusion_file_identity.object_id<>excluded.object_id
                    THEN excluded.sha256 ELSE COALESCE(excluded.sha256,fusion_file_identity.sha256) END,
        volume_id=excluded.volume_id,object_id=excluded.object_id",
        params![file_id, volume, object, sha256]).map_err(|e| e.to_string())?;
    Ok(())
}

/// Backfill the full identity for an already indexed file during ordinary scans.
/// Report content changes without rebinding a record to a different object.
pub(crate) fn remember_catalog_identity(conn: &Connection, file_id: i64, path: &Path) -> Result<bool, String> {
    let handle = same_file::Handle::from_path(path).map_err(|e| e.to_string())?;
    let identity = stable_identity(handle.as_file())?;
    let stored: Option<(String, String, Option<String>)> = conn.query_row(
        "SELECT volume_id,object_id,sha256 FROM fusion_file_identity WHERE file_id=?1",
        [file_id], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?)))
        .optional().map_err(|e| e.to_string())?;
    let Some((volume, object, hash)) = stored else {
        remember_identity(conn, file_id, identity)?;
        return Ok(false);
    };
    if identity_key(identity).as_ref() != Some(&(volume, object)) {
        return Err("原路径已被其他文件占用，保留原照片身份".into());
    }
    let Some(hash) = hash else { return Ok(false); };
    let before = fingerprint(path)?;
    if same_file::Handle::from_path(path).map_err(|e| e.to_string())? != handle
        || before != fingerprint(path)? {
        return Err("原片在扫描校验期间发生变化".into());
    }
    Ok(!hash.eq_ignore_ascii_case(&before.3))
}

/// Persist a content digest when a new or modified catalog row was already read.
/// The caller publishes this only after a successful metadata refresh.
pub(crate) fn remember_catalog_identity_with_hash(
    conn: &Connection, file_id: i64, path: &Path,
) -> Result<(), String> {
    let handle = same_file::Handle::from_path(path).map_err(|e| e.to_string())?;
    let identity = stable_identity(handle.as_file())?;
    let before = handle.as_file().metadata().map_err(|e| e.to_string())?;
    let digest = fingerprint(path)?.3;
    let after = handle.as_file().metadata().map_err(|e| e.to_string())?;
    if same_file::Handle::from_path(path).map_err(|e| e.to_string())? != handle
        || before.len() != after.len() || before.modified().ok() != after.modified().ok()
        || stable_identity(handle.as_file())? != identity {
        return Err("原片在保存文件身份期间发生变化".into());
    }
    remember_identity_with_hash(conn, file_id, identity, Some(&digest))
}

/// Reject a same-folder rename when the persisted object identity or, when
/// available, the content digest no longer belongs to the catalog row.
pub(crate) fn verify_catalog_identity(conn: &Connection, file_id: i64, path: &Path,
                                      source: &same_file::Handle) -> Result<(), String> {
    let stored: Option<(String, String, Option<String>)> = conn.query_row(
        "SELECT volume_id,object_id,sha256 FROM fusion_file_identity WHERE file_id=?1",
        [file_id], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?)))
        .optional().map_err(|e| e.to_string())?;
    let Some((volume, object, expected_hash)) = stored else { return Ok(()); };
    if identity_key(stable_identity(source.as_file())?).as_ref() != Some(&(volume, object)) {
        return Err("重命名来源的持久文件身份不一致，保留原照片记录".into());
    }
    let Some(expected_hash) = expected_hash else { return Ok(()); };
    let before = source.as_file().metadata().map_err(|e| e.to_string())?;
    if same_file::Handle::from_path(path).map_err(|e| e.to_string())? != *source {
        return Err("重命名来源在验证期间发生变化".into());
    }
    let observed_hash = fingerprint(path)?.3;
    let after = source.as_file().metadata().map_err(|e| e.to_string())?;
    if same_file::Handle::from_path(path).map_err(|e| e.to_string())? != *source
        || before.len() != after.len() || before.modified().ok() != after.modified().ok() {
        return Err("重命名来源在内容校验期间发生变化".into());
    }
    if !observed_hash.eq_ignore_ascii_case(&expected_hash) {
        return Err("重命名来源内容已变化，保留原照片记录".into());
    }
    Ok(())
}

fn exact_directory_entry(folder: &Path, name: &str) -> Result<bool, String> {
    let entries = fs::read_dir(folder).map_err(|e| e.to_string())?;
    for entry in entries {
        let entry = entry.map_err(|e| e.to_string())?;
        if entry.file_name() == name { return Ok(true); }
    }
    Ok(false)
}

fn target_conflict(tx: &Transaction<'_>, album_id: i64, folder_id: i64, name: &str, file_id: i64) -> Result<(), String> {
    let folder_album: Option<i64> = tx.query_row("SELECT album_id FROM afolders WHERE id=?1", [folder_id],
        |row| row.get(0)).optional().map_err(|e| e.to_string())?;
    if folder_album != Some(album_id) { return Err("目标目录不属于当前相册".into()); }
    let sql = if cfg!(windows) {
        "SELECT id FROM afiles WHERE folder_id=?1 AND name=?2 COLLATE NOCASE AND id<>?3 LIMIT 1"
    } else {
        "SELECT id FROM afiles WHERE folder_id=?1 AND name=?2 AND id<>?3 LIMIT 1"
    };
    let conflict: Option<i64> = tx.query_row(sql, params![folder_id, name, file_id], |row| row.get(0))
        .optional().map_err(|e| e.to_string())?;
    if conflict.is_some() { return Err("目标路径已有其他照片记录，未迁移".into()); }
    Ok(())
}

fn move_catalog_path(tx: &Transaction<'_>, album_id: i64, file_id: i64,
                     old_folder_id: i64, old_name: &str, new_folder_id: i64,
                     new_name: &str, new_name_pinyin: Option<&str>, new_inode: Option<i64>,
                     identity: StableIdentity, sha256: &str) -> Result<i64, String> {
    target_conflict(tx, album_id, new_folder_id, new_name, file_id)?;
    let changed = tx.execute("UPDATE afiles SET folder_id=?1,name=?2,name_pinyin=?3,inode=?4
        WHERE id=?5 AND folder_id=?6 AND name=?7
        AND EXISTS (SELECT 1 FROM afolders WHERE id=?6 AND album_id=?8)",
        params![new_folder_id, new_name, new_name_pinyin, new_inode, file_id,
                old_folder_id, old_name, album_id]).map_err(|e| e.to_string())?;
    if changed != 1 { return Err("照片记录在路径协调期间发生变化".into()); }
    remember_identity_with_hash(tx, file_id, identity, Some(sha256))?;
    Ok(file_id)
}

/// Match stable volume/file IDs first. For catalogs from before this table was
/// introduced, allow the documented 64-bit file index only when the old parent
/// still exists on the same volume and size/mtime also agree.
fn reconcile_existing(tx: &Transaction<'_>, album_id: i64, new_folder_id: i64,
                      new_name: &str, new_name_pinyin: Option<&str>, new_inode: Option<i64>,
                      new_size: i64, new_created_at: Option<i64>, new_modified_at: Option<i64>,
                      sha256: &str, source_identity: &same_file::Handle,
                      stable_source: StableIdentity)
                      -> Result<Option<i64>, String> {
    if let Some((volume, object)) = identity_key(stable_source) {
        let mut stmt = tx.prepare("SELECT a.id,f.album_id,f.path,a.folder_id,a.name,
            a.size,a.created_at,a.modified_at,i.sha256
            FROM fusion_file_identity i JOIN afiles a ON a.id=i.file_id
            JOIN afolders f ON f.id=a.folder_id WHERE i.volume_id=?1 AND i.object_id=?2
            ORDER BY a.id LIMIT 2").map_err(|e| e.to_string())?;
        let rows = stmt.query_map(params![volume, object], |row| Ok((
            row.get::<_,i64>(0)?, row.get::<_,i64>(1)?, row.get::<_,String>(2)?,
            row.get::<_,i64>(3)?, row.get::<_,String>(4)?, row.get::<_,i64>(5)?,
            row.get::<_,Option<i64>>(6)?, row.get::<_,Option<i64>>(7)?,
            row.get::<_,Option<String>>(8)?)))
            .map_err(|e| e.to_string())?.collect::<Result<Vec<_>,_>>().map_err(|e| e.to_string())?;
        if rows.len() > 1 { return Err("文件身份对应多条照片记录，等待安全协调".into()); }
        if let Some((id, old_album, old_folder_path, old_folder_id, old_name,
                     old_size, old_created, old_modified, old_sha256)) = rows.into_iter().next() {
            if old_album != album_id { return Ok(Some(id)); }
            let old_path = Path::new(&old_folder_path).join(&old_name);
            if old_path.try_exists().map_err(|e| e.to_string())? {
                if let Ok(old_handle) = same_file::Handle::from_path(&old_path) {
                    if old_handle == *source_identity {
                        let old_name_is_present = exact_directory_entry(
                            Path::new(&old_folder_path), &old_name)?;
                        if old_name_is_present { return Ok(Some(id)); }
                        // On case-insensitive Windows, canonicalize(old) can
                        // still open the renamed spelling. Missing exact spelling
                        // distinguishes that from a second hard-link alias.
                    }
                }
            }
            if old_size!=new_size || old_created!=new_created_at || old_modified!=new_modified_at
                || old_sha256.as_deref().is_some_and(|known| !known.eq_ignore_ascii_case(sha256)) {
                return Err("文件身份相同但内容指纹已变化，保留原照片记录".into());
            }
            return move_catalog_path(tx, album_id, id, old_folder_id, &old_name,
                new_folder_id, new_name, new_name_pinyin, new_inode, stable_source, sha256).map(Some);
        }
    }

    let Some(inode) = new_inode.filter(|value| *value != 0) else { return Ok(None); };
    let mut stmt = tx.prepare("SELECT a.id,f.album_id,f.path,a.folder_id,a.name,a.size,
        a.created_at,a.modified_at, EXISTS(SELECT 1 FROM fusion_file_identity i WHERE i.file_id=a.id)
        FROM afiles a JOIN afolders f ON f.id=a.folder_id WHERE a.inode=?1
        ORDER BY a.id LIMIT 17").map_err(|e| e.to_string())?;
    let candidates = stmt.query_map([inode], |row| Ok((row.get::<_,i64>(0)?, row.get::<_,i64>(1)?,
        row.get::<_,String>(2)?, row.get::<_,i64>(3)?, row.get::<_,String>(4)?,
        row.get::<_,i64>(5)?, row.get::<_,Option<i64>>(6)?, row.get::<_,Option<i64>>(7)?,
        row.get::<_,bool>(8)?)))
        .map_err(|e| e.to_string())?.collect::<Result<Vec<_>,_>>().map_err(|e| e.to_string())?;
    if candidates.len() > 16 { return Err("文件身份候选过多，等待安全协调".into()); }

    let mut uncertain = false;
    for (id, old_album, folder, old_folder_id, old_name, old_size, old_created, old_modified, has_full_identity) in candidates {
        let old_path = Path::new(&folder).join(&old_name);
        match old_path.try_exists() {
            Ok(true) => match same_file::Handle::from_path(&old_path) {
                Ok(existing) if existing == *source_identity => {
                    if has_full_identity {
                        return Err("旧记录的完整文件身份不一致，等待安全协调".into());
                    }
                    remember_identity(tx, id, stable_source)?;
                    return Ok(Some(id));
                }
                Ok(_) => {}
                Err(_) if !has_full_identity => uncertain = true,
                Err(_) => {}
            },
            Ok(false) if !has_full_identity => {
                if old_album == album_id
                    && stable_source.full
                    && stable_source.file_id <= u64::MAX as u128
                    && stable_source.file_id as u64 as i64 == inode
                    && old_size == new_size
                    && old_created == new_created_at
                    && old_modified == new_modified_at
                {
                    let old_folder = match same_file::Handle::from_path(Path::new(&folder)) {
                        Ok(handle) => handle,
                        Err(_) => { uncertain = true; continue; }
                    };
                    if stable_identity(old_folder.as_file()).is_ok_and(|value| value.volume == stable_source.volume) {
                        return move_catalog_path(tx, album_id, id, old_folder_id, &old_name,
                            new_folder_id, new_name, new_name_pinyin, new_inode, stable_source, sha256).map(Some);
                    }
                    uncertain = true;
                } else {
                    uncertain = true;
                }
            }
            Ok(false) => {}
            Err(_) if !has_full_identity => uncertain = true,
            Err(_) => {}
        }
    }
    if uncertain { return Err("检测到可能的重命名或硬链接，等待安全协调".into()); }
    Ok(None)
}

#[cfg(test)]
pub(super) fn identity_report(path: &Path) -> Result<Value, String> {
    let handle=same_file::Handle::from_path(path).map_err(|e|e.to_string())?;
    let value=stable_identity(handle.as_file())?;
    Ok(json!({"device":value.volume.to_string(),"inode":value.file_id.to_string(),"full":value.full}))
}

fn relative_path(value: &str) -> Result<&Path, String> {
    let path = Path::new(value);
    if value.is_empty() || value.len() > 32760 || value.contains(['\0', ':'])
        || !path.components().all(|part| matches!(part, Component::Normal(_))) {
        return Err("相册相对路径无效".into());
    }
    Ok(path)
}

fn component_safe(path: &Path) -> Result<(), String> {
    let meta = fs::symlink_metadata(path).map_err(|_| "原片暂不可用")?;
    if meta.file_type().is_symlink() || t_utils::is_cloud_only(&meta) {
        return Err("暂不读取链接或仅在云端的文件".into());
    }
    if path.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.starts_with('.')) {
        return Err("隐藏文件不参与扫描".into());
    }
    #[cfg(windows)] {
        use std::os::windows::fs::MetadataExt;
        // Hidden and reparse points must not bypass the desktop scanner's
        // visibility policy or redirect this scan to another directory.
        if meta.file_attributes() & (0x2 | 0x400) != 0 {
            return Err("隐藏文件或链接不参与扫描".into());
        }
    }
    Ok(())
}

fn verify_tree(root: &Path, relative: &Path, expected_root: &Path, root_id: u64,
               identity: &same_file::Handle, stable_root: StableIdentity) -> Result<(), String> {
    let current_root = same_file::Handle::from_path(root).map_err(|_| "相册目录暂不可用")?;
    if fs::canonicalize(root).map_err(|_| "相册目录暂不可用")? != expected_root
        || t_utils::FileInfo::new(root.to_str().ok_or("相册路径无效")?)?.inode != root_id
        || &current_root != identity || stable_identity(current_root.as_file())? != stable_root {
        return Err("相册目录已变化".into());
    }
    let mut current = root.to_path_buf();
    for part in relative.components() {
        current.push(part.as_os_str());
        component_safe(&current)?;
    }
    if !fs::canonicalize(&current).map_err(|_| "原片暂不可用")?.starts_with(expected_root) {
        return Err("原片超出相册目录".into());
    }
    Ok(())
}

fn fingerprint(path: &Path) -> Result<(u64, std::time::SystemTime, u64, String), String> {
    component_safe(path)?;
    let metadata = fs::metadata(path).map_err(|_| "原片暂不可用")?;
    if !metadata.is_file() { return Err("原片不是普通文件".into()); }
    let modified = metadata.modified().map_err(|_| "原片时间不可用")?;
    let file_info = t_utils::FileInfo::new(path.to_str().ok_or("原片路径无效")?)?;
    if file_info.inode == 0 { return Err("无法确认原片身份".into()); }
    let mut file = fs::File::open(path).map_err(|_| "原片暂不可读取")?;
    let mut hash = Sha256::new();
    io::copy(&mut file, &mut hash).map_err(|_| "原片读取失败")?;
    Ok((metadata.len(), modified, file_info.inode, format!("{:x}", hash.finalize())))
}

fn existing_catalog_target(
    tx: &Transaction<'_>, folder_id: i64, name: &str,
) -> Result<Option<i64>, String> {
    // Hints about an occupied path cannot refresh its content digest.
    tx.query_row("SELECT id FROM afiles WHERE folder_id=?1 AND name=?2",
        params![folder_id, name], |row| row.get(0))
        .optional().map_err(|e| e.to_string())
}

/// Use the same identity coordinator before an ordinary scan inserts a new path.
pub(crate) fn register_catalog_source(conn: &mut Connection, photo: &AFile, path: &Path)
    -> Result<(i64, bool), String> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)] {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(1);
    }
    let guard = options.open(path).map_err(|e| e.to_string())?;
    let source = same_file::Handle::from_file(guard).map_err(|e| e.to_string())?;
    let identity = stable_identity(source.as_file())?;
    let before = fingerprint(path)?;
    let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let album: i64 = tx.query_row("SELECT album_id FROM afolders WHERE id=?1",
        [photo.folder_id], |row| row.get(0)).map_err(|e| e.to_string())?;
    let result = match existing_catalog_target(&tx, photo.folder_id, &photo.name)? {
        Some(id) => Some(id),
        None => reconcile_existing(&tx, album, photo.folder_id, &photo.name,
        photo.name_pinyin.as_deref(), photo.inode, photo.size, photo.created_at,
        photo.modified_at, &before.3, &source, identity)?,
    };
    let (id, inserted) = if let Some(id) = result {
        let original_album: i64 = tx.query_row(
            "SELECT f.album_id FROM afiles a JOIN afolders f ON f.id=a.folder_id WHERE a.id=?1",
            [id], |row| row.get(0)).map_err(|e| e.to_string())?;
        if original_album != album {
            return Err("同一文件已属于其他相册，保留原照片记录".into());
        }
        tx.execute("UPDATE afiles SET last_scan_time=?1 WHERE id=?2",
            params![photo.last_scan_time, id]).map_err(|e| e.to_string())?;
        (id, false)
    } else {
        if photo.insert_with_conn(&tx)? != 1 {
            return Err("扫描登记发生冲突，请重试".into());
        }
        let id = tx.last_insert_rowid();
        remember_identity_with_hash(&tx, id, identity, Some(&before.3))?;
        (id, true)
    };
    if source != same_file::Handle::from_path(path).map_err(|e| e.to_string())?
        || before != fingerprint(path)? {
        return Err("原片在扫描路径协调期间发生变化".into());
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok((id, inserted))
}

/// A caller must independently observe the file stable across multiple worker
/// passes before supplying its SHA-256. This method rechecks source identity
/// around the native metadata parser and before committing its add-only write.
pub(super) fn register(config: &AppConfig, manifest: &Value, data: &Value) -> Result<Value, String> {
    let _lease = t_storage::DbConnectionLease::acquire()?;
    let library = data["library"].as_str().filter(|s| !s.is_empty() && s.len() <= 128
        && s.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))).ok_or("图库编号无效")?;
    if !config.libraries.iter().any(|lib| lib.id == library) { return Err("图库不存在".into()); }
    let database = t_storage::get_library_db_path_from_config(config, library)?;
    let declared = manifest["libraries"].as_array().and_then(|libs| libs.iter().find(|l| l["id"] == library))
        .and_then(|l| l["database"].as_str()).ok_or("图库连接已变化")?;
    if fs::canonicalize(declared).map_err(|_| "图库不可用")? != fs::canonicalize(&database).map_err(|_| "图库不可用")? {
        return Err("图库连接已变化".into());
    }
    let _lock = crate::t_file_coord::acquire(Path::new(&database), crate::t_file_coord::Access::Scan)?;
    let mut conn = Connection::open_with_flags(database, OpenFlags::SQLITE_OPEN_READ_WRITE).map_err(|e| e.to_string())?;
    conn.busy_timeout(Duration::from_secs(5)).map_err(|e| e.to_string())?;
    let album = data["album_id"].as_i64().filter(|id| *id > 0).ok_or("相册编号无效")?;
    let relative = relative_path(data["relative_path"].as_str().ok_or("相册路径无效")?)?;
    let expected = data["sha256"].as_str().filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())).ok_or("原片校验值无效")?;
    let (root, mask, small, excluded): (String, i64, i64, String) = conn.query_row(
        "SELECT path,file_types,small_image_filter,excluded_folders FROM albums WHERE id=?1", [album],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
    ).map_err(|_| "相册不存在")?;
    let root = PathBuf::from(root);
    let root_canonical = fs::canonicalize(&root).map_err(|_| "相册目录暂不可用")?;
    let root_id = t_utils::FileInfo::new(root.to_str().ok_or("相册路径无效")?)?.inode;
    if root_id == 0 { return Err("无法确认相册目录身份".into()); }
    let root_identity = same_file::Handle::from_path(&root).map_err(|_| "无法确认相册目录身份")?;
    let stable_root = stable_identity(root_identity.as_file())?;
    verify_tree(&root, relative, &root_canonical, root_id, &root_identity, stable_root)?;
    let current = root.join(relative);
    let excluded: Vec<String> = serde_json::from_str(&excluded).map_err(|_| "相册排除设置无效")?;
    if Album::path_is_excluded(&root, &excluded, &current) { return Ok(json!({"state":"excluded"})); }
    let path = current.to_str().ok_or("原片路径无效")?;
    let kind = match t_utils::get_file_type(path) { Some(k) => k, None => return Ok(json!({"state":"unsupported"})) };
    let bit = match kind { 1 => 1, 2 => 2, 3 => 4, _ => return Ok(json!({"state":"unsupported"})) };
    if mask & bit == 0 { return Ok(json!({"state":"excluded"})); }
    // Match the existing face indexer's Windows sharing guard: an open writer
    // or a rename/delete prevents publication until the file is quiescent.
    // Hold the handle through parsing, pairing and the database commit.
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)] {
        use std::os::windows::fs::OpenOptionsExt;
        options.share_mode(1); // FILE_SHARE_READ only
    }
    let _guard = options.open(&current).map_err(|_| "原片正在写入或不可读取，请稍后重试")?;
    let source_identity = same_file::Handle::from_file(_guard.try_clone().map_err(|_| "无法确认原片身份")?)
        .map_err(|_| "无法确认原片身份")?;
    let stable_source=stable_identity(source_identity.as_file())?;
    let opened = same_file::Handle::from_path(&current).map_err(|_| "原片暂不可用")?;
    if source_identity != opened || stable_identity(opened.as_file())? != stable_source {
        return Err("原片身份已变化".into());
    }
    let first = fingerprint(&current)?;
    if !first.3.eq_ignore_ascii_case(expected) { return Err("原片尚未稳定".into()); }
    let mut photo = AFile::read_source_metadata(0, path, kind)?;
    if matches!(kind, 1 | 3) && (photo.width.unwrap_or(0) == 0 || photo.height.unwrap_or(0) == 0) {
        return Err("暂时无法读取图片尺寸".into());
    }
    if matches!(small, 160 | 320 | 640) && matches!(kind, 1 | 3)
        && photo.width.unwrap_or(0) < small as u32 && photo.height.unwrap_or(0) < small as u32 {
        return Ok(json!({"state":"excluded"}));
    }
    verify_tree(&root, relative, &root_canonical, root_id, &root_identity, stable_root)?;
    let opened=same_file::Handle::from_path(&current).map_err(|_| "原片暂不可用")?;
    if source_identity != opened || stable_identity(opened.as_file())? != stable_source { return Err("原片身份已变化".into()); }
    if first != fingerprint(&current)? { return Err("原片在读取期间发生变化".into()); }
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    // Re-read policy under the same transaction used to create catalog rows.
    let policy: (String, i64, i64, String) = tx.query_row(
        "SELECT path,file_types,small_image_filter,excluded_folders FROM albums WHERE id=?1", [album],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
    ).map_err(|_| "相册配置已变化")?;
    if policy != (root.to_string_lossy().into_owned(), mask, small, serde_json::to_string(&excluded).map_err(|e| e.to_string())?) {
        // JSON spelling can differ while meaning the same; compare parsed values below instead.
        let now_excluded: Vec<String> = serde_json::from_str(&policy.3).map_err(|_| "相册配置已变化")?;
        if policy.0 != root.to_string_lossy() || policy.1 != mask || policy.2 != small || now_excluded != excluded {
            return Err("相册配置已变化".into());
        }
    }
    let parent = relative.parent().ok_or("相册路径无效")?;
    let mut folder_path = root.clone();
    let root_text = folder_path.to_str().ok_or("相册路径无效")?;
    let mut folder = AFolder::add_to_db_with_conn(&tx, album, root_text)?;
    if folder.album_id != album { return Err("目录属于其他相册".into()); }
    for part in parent.components() {
        folder_path.push(part.as_os_str());
        folder = AFolder::add_to_db_with_conn(&tx, album, folder_path.to_str().ok_or("目录路径无效")?)?;
        if folder.album_id != album { return Err("目录属于其他相册".into()); }
    }
    photo.folder_id = folder.id.ok_or("目录编号无效")?;
    if let Some(id) = existing_catalog_target(&tx, photo.folder_id, &photo.name)? {
        tx.commit().map_err(|e| e.to_string())?;
        return Ok(json!({"state":"existing","id":id}));
    }
    if let Some(id) = reconcile_existing(&tx, album, photo.folder_id,
        &photo.name, photo.name_pinyin.as_deref(), photo.inode, photo.size,
        photo.created_at, photo.modified_at, &first.3, &source_identity, stable_source)? {
        tx.commit().map_err(|e| e.to_string())?;
        return Ok(json!({"state":"existing","id":id}));
    }
    verify_tree(&root, relative, &root_canonical, root_id, &root_identity, stable_root)?;
    let opened=same_file::Handle::from_path(&current).map_err(|_| "原片暂不可用")?;
    if source_identity != opened || stable_identity(opened.as_file())? != stable_source { return Err("原片身份已变化".into()); }
    if first != fingerprint(&current)? { return Err("原片在登记期间发生变化".into()); }
    if photo.insert_with_conn(&tx)? != 1 { return Err("原片登记发生冲突".into()); }
    let id = tx.last_insert_rowid();
    remember_identity_with_hash(&tx, id, stable_source, Some(&first.3))?;
    AFile::pair_live_photos_on_connection(&tx, photo.folder_id, &HashSet::from([photo.name]), false)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(json!({"state":"inserted","id":id}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stable_identity_lookup_is_scoped_to_the_volume() {
        assert_ne!(identity_key(StableIdentity{volume:1,file_id:42,full:true}),
                   identity_key(StableIdentity{volume:2,file_id:42,full:true}));
    }

    #[test]
    fn discovery_candidate_rejects_non_relative_paths() {
        assert!(relative_path("folder/photo.jpg").is_ok());
        for value in ["","../photo.jpg","folder/../photo.jpg","/photo.jpg",
                      "C:\\photo.jpg","folder\0photo.jpg"] {
            assert!(relative_path(value).is_err(),"accepted {value:?}");
        }
    }

    #[test]
    fn discovery_candidate_identity_survives_a_hard_link() {
        let dir=PathBuf::from(env!("CARGO_MANIFEST_DIR")).parent().unwrap()
            .join("work/phase3/identity-fixtures").join(uuid::Uuid::new_v4().to_string());
        fs::create_dir_all(&dir).unwrap();
        let source=dir.join("source.jpg");let linked=dir.join("linked.jpg");
        fs::write(&source,b"generated identity fixture").unwrap();
        fs::hard_link(&source,&linked).unwrap();
        let source=same_file::Handle::from_path(source).unwrap();
        let linked=same_file::Handle::from_path(linked).unwrap();
        assert_eq!(source,linked);
        assert_eq!(stable_identity(source.as_file()).unwrap(),stable_identity(linked.as_file()).unwrap());
        drop((source,linked));fs::remove_dir_all(dir).unwrap();
    }

    struct Fixture { conn: Connection, root: PathBuf, old_dir: PathBuf, old_path: PathBuf, new_path: PathBuf }

    fn fixture(old_album: i64) -> Fixture {
        let root=PathBuf::from(env!("CARGO_MANIFEST_DIR")).parent().unwrap()
            .join("work/phase3/identity-fixtures").join(uuid::Uuid::new_v4().to_string());
        let old_dir=root.join(if old_album==2 { "album-two" } else { "album-one/old" });
        let new_dir=root.join("album-one/new");
        let other_dir=root.join("album-two");
        fs::create_dir_all(&old_dir).unwrap(); fs::create_dir_all(&new_dir).unwrap();
        fs::create_dir_all(&other_dir).unwrap();
        let old_path=old_dir.join("before.jpg"); let new_path=new_dir.join("after.jpg");
        fs::write(&old_path,b"generated Photo Fusion identity fixture bytes").unwrap();
        let conn=Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE albums(id INTEGER PRIMARY KEY);
            CREATE TABLE afolders(id INTEGER PRIMARY KEY,album_id INTEGER,path TEXT);
            CREATE TABLE afiles(id INTEGER PRIMARY KEY,folder_id INTEGER,name TEXT,name_pinyin TEXT,
                size INTEGER,created_at INTEGER,modified_at INTEGER,inode INTEGER,is_favorite INTEGER,embeds BLOB);
            CREATE TABLE fusion_file_identity(file_id INTEGER PRIMARY KEY,volume_id TEXT NOT NULL,object_id TEXT NOT NULL,sha256 TEXT);
            CREATE TABLE fusion_file_incarnations(file_id INTEGER PRIMARY KEY,token TEXT NOT NULL);
            CREATE TABLE fusion_catalog_revision(id INTEGER PRIMARY KEY,value INTEGER NOT NULL);
            CREATE TABLE fusion_photo_versions(file_id INTEGER PRIMARY KEY,value INTEGER NOT NULL);
            CREATE TABLE afile_tags(file_id INTEGER,tag_id INTEGER,PRIMARY KEY(file_id,tag_id));
            INSERT INTO albums VALUES(1),(2);
            INSERT INTO afolders VALUES(10,1,''),(11,1,''),(20,2,'');
            INSERT INTO fusion_catalog_revision VALUES(1,100);
            CREATE TRIGGER test_file_revision AFTER UPDATE ON afiles BEGIN
                UPDATE fusion_catalog_revision SET value=value+1 WHERE id=1;
                INSERT INTO fusion_photo_versions(file_id,value)
                  VALUES(NEW.id,(SELECT value FROM fusion_catalog_revision WHERE id=1))
                  ON CONFLICT(file_id) DO UPDATE SET value=excluded.value;
            END;").unwrap();
        conn.execute("UPDATE afolders SET path=?1 WHERE id=10",[old_dir.to_string_lossy().as_ref()]).unwrap();
        conn.execute("UPDATE afolders SET path=?1 WHERE id=11",[new_dir.to_string_lossy().as_ref()]).unwrap();
        conn.execute("UPDATE afolders SET path=?1 WHERE id=20",[other_dir.to_string_lossy().as_ref()]).unwrap();
        let (size,created,modified,inode)=file_fields(&old_path);
        conn.execute("INSERT INTO afiles(id,folder_id,name,name_pinyin,size,created_at,modified_at,inode,is_favorite,embeds)
            VALUES(77,?1,'before.jpg','before',?2,?3,?4,?5,1,?6)",
            params![if old_album==1 {10} else {20},size,created,modified,inode,b"saved-vector".as_slice()]).unwrap();
        conn.execute("INSERT INTO fusion_file_incarnations VALUES(77,'stable-incarnation-token')",[]).unwrap();
        conn.execute("INSERT INTO fusion_photo_versions VALUES(77,7)",[]).unwrap();
        conn.execute("INSERT INTO afile_tags VALUES(77,9)",[]).unwrap();
        Fixture{conn,root,old_dir,old_path,new_path}
    }

    fn file_fields(path: &Path) -> (i64,Option<i64>,Option<i64>,i64) {
        let info=t_utils::FileInfo::new(path.to_str().unwrap()).unwrap();
        (info.file_size,info.created,info.modified,info.inode as i64)
    }

    fn digest(path: &Path) -> String {
        format!("{:x}",Sha256::digest(fs::read(path).unwrap()))
    }

    fn apply(f: &mut Fixture, album: i64, target_folder: i64, target: &Path,
             identity: StableIdentity) -> Result<Option<i64>,String> {
        let (size,created,modified,inode)=file_fields(target);
        let source=same_file::Handle::from_path(target).unwrap();
        let hash=digest(target);
        let tx=f.conn.transaction().unwrap();
        let result=reconcile_existing(&tx,album,target_folder,
            target.file_name().unwrap().to_str().unwrap(),Some("after"),Some(inode),
            size,created,modified,&hash,&source,identity);
        if result.is_ok() { tx.commit().unwrap(); }
        result
    }

    fn apply_new(f: &mut Fixture, album: i64, target_folder: i64, identity: StableIdentity) -> Result<Option<i64>,String> {
        let target = f.new_path.clone();
        apply(f, album, target_folder, &target, identity)
    }

    fn seed_identity(f: &Fixture) -> StableIdentity {
        let handle=same_file::Handle::from_path(&f.old_path).unwrap();
        let identity=stable_identity(handle.as_file()).unwrap();
        let hash=digest(&f.old_path);
        remember_identity_with_hash(&f.conn,77,identity,Some(&hash)).unwrap();
        identity
    }

    #[test]
    fn existing_target_does_not_rebind_another_records_file_identity() {
        let mut f=fixture(1);
        seed_identity(&f);
        fs::rename(&f.old_path,&f.new_path).unwrap();
        let other=f.root.join("other/conflict.jpg");
        fs::create_dir_all(other.parent().unwrap()).unwrap();
        fs::write(&other,b"different generated target object").unwrap();
        let other_handle=same_file::Handle::from_path(&other).unwrap();
        let target_identity=stable_identity(other_handle.as_file()).unwrap();
        let target_hash=digest(&other);
        let (size,created,modified,inode)=file_fields(&other);
        f.conn.execute("INSERT INTO afiles(id,folder_id,name,size,created_at,modified_at,inode)
            VALUES(88,11,'after.jpg',?1,?2,?3,?4)",params![size,created,modified,inode]).unwrap();
        remember_identity_with_hash(&f.conn,88,target_identity,Some(&target_hash)).unwrap();

        let tx=f.conn.transaction().unwrap();
        let result=existing_catalog_target(&tx,11,"after.jpg").unwrap();
        assert_eq!(result,Some(88));
        tx.commit().unwrap();
        let stored:(String,String)=f.conn.query_row(
            "SELECT volume_id,object_id FROM fusion_file_identity WHERE file_id=88",[],
            |row|Ok((row.get(0)?,row.get(1)?))).unwrap();
        assert_eq!(stored,identity_key(target_identity).unwrap(),
            "an occupied target must not acquire the incoming file's identity");
        let _=fs::remove_dir_all(f.root);
    }

    #[test]
    fn same_album_move_preserves_photo_state_and_incarnation() {
        let mut f=fixture(1); let identity=seed_identity(&f);
        fs::rename(&f.old_path,&f.new_path).unwrap();
        assert_eq!(apply_new(&mut f,1,11,identity).unwrap(),Some(77));
        let row:(i64,String,i64,Vec<u8>)=f.conn.query_row("SELECT folder_id,name,is_favorite,embeds FROM afiles WHERE id=77",[],
            |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).unwrap();
        assert_eq!(row,(11,"after.jpg".into(),1,b"saved-vector".to_vec()));
        assert_eq!(f.conn.query_row("SELECT token FROM fusion_file_incarnations WHERE file_id=77",[],|r|r.get::<_,String>(0)).unwrap(),"stable-incarnation-token");
        assert_eq!(f.conn.query_row("SELECT tag_id FROM afile_tags WHERE file_id=77",[],|r|r.get::<_,i64>(0)).unwrap(),9);
        assert_eq!(f.conn.query_row("SELECT value FROM fusion_photo_versions WHERE file_id=77",[],|r|r.get::<_,i64>(0)).unwrap(),101);
        assert_eq!(f.conn.query_row("SELECT COUNT(*) FROM afiles",[],|r|r.get::<_,i64>(0)).unwrap(),1);
        let _=fs::remove_dir_all(f.root);
    }

    #[test]
    fn hard_link_alias_is_not_a_second_record_and_surviving_alias_can_replace_a_missing_path() {
        let mut f=fixture(1); let identity=seed_identity(&f);
        fs::hard_link(&f.old_path,&f.new_path).unwrap();
        assert_eq!(apply_new(&mut f,1,11,identity).unwrap(),Some(77));
        assert_eq!(f.conn.query_row("SELECT folder_id||':'||name FROM afiles WHERE id=77",[],|r|r.get::<_,String>(0)).unwrap(),"10:before.jpg");
        fs::remove_file(&f.old_path).unwrap();
        assert_eq!(apply_new(&mut f,1,11,identity).unwrap(),Some(77));
        assert_eq!(f.conn.query_row("SELECT folder_id||':'||name FROM afiles WHERE id=77",[],|r|r.get::<_,String>(0)).unwrap(),"11:after.jpg");
        assert_eq!(f.conn.query_row("SELECT COUNT(*) FROM afiles",[],|r|r.get::<_,i64>(0)).unwrap(),1);
        let _=fs::remove_dir_all(f.root);
    }

    #[test]
    fn another_album_never_receives_a_moved_photo_id() {
        let mut f=fixture(2); let identity=seed_identity(&f);
        fs::rename(&f.old_path,&f.new_path).unwrap();
        assert_eq!(apply_new(&mut f,1,11,identity).unwrap(),Some(77));
        assert_eq!(f.conn.query_row("SELECT folder_id||':'||name FROM afiles WHERE id=77",[],|r|r.get::<_,String>(0)).unwrap(),"20:before.jpg");
        let _=fs::remove_dir_all(f.root);
    }

    #[test]
    fn target_collision_and_replaced_content_do_not_overwrite_or_reuse_the_old_row() {
        let mut f=fixture(1); let identity=seed_identity(&f);
        fs::rename(&f.old_path,&f.new_path).unwrap();
        f.conn.execute("INSERT INTO afiles(id,folder_id,name,size,created_at,modified_at,inode,is_favorite) VALUES(88,11,'after.jpg',1,1,1,1,1)",[]).unwrap();
        assert!(apply_new(&mut f,1,11,identity).is_err());
        assert_eq!(f.conn.query_row("SELECT folder_id FROM afiles WHERE id=77",[],|r|r.get::<_,i64>(0)).unwrap(),10);
        assert_eq!(f.conn.query_row("SELECT is_favorite FROM afiles WHERE id=88",[],|r|r.get::<_,i64>(0)).unwrap(),1);
        let _=fs::remove_dir_all(&f.root);

        let mut f=fixture(1); let identity=seed_identity(&f);
        let replacement=f.old_dir.join("replacement.jpg");
        fs::write(&replacement,b"different generated bytes and file identity").unwrap();
        fs::remove_file(&f.old_path).unwrap(); fs::rename(&replacement,&f.new_path).unwrap();
        let new_identity=stable_identity(same_file::Handle::from_path(&f.new_path).unwrap().as_file()).unwrap();
        assert_ne!(new_identity,identity);
        assert_eq!(apply_new(&mut f,1,11,new_identity).unwrap(),None);
        assert_eq!(f.conn.query_row("SELECT folder_id||':'||name FROM afiles WHERE id=77",[],|r|r.get::<_,String>(0)).unwrap(),"10:before.jpg");
        let _=fs::remove_dir_all(f.root);
    }

    #[test]
    fn legacy_inode_migration_requires_matching_same_volume_stat_identity() {
        let mut f=fixture(1);
        let identity=stable_identity(same_file::Handle::from_path(&f.old_path).unwrap().as_file()).unwrap();
        fs::rename(&f.old_path,&f.new_path).unwrap();
        assert_eq!(apply_new(&mut f,1,11,identity).unwrap(),Some(77));
        assert_eq!(f.conn.query_row("SELECT volume_id FROM fusion_file_identity WHERE file_id=77",[],|r|r.get::<_,String>(0)).unwrap(),identity.volume.to_string());
        let _=fs::remove_dir_all(f.root);
    }

    #[test]
    fn persisted_identity_and_digest_reject_replaced_content_during_rename() {
        let mut f=fixture(1);
        let identity=seed_identity(&f);
        let source=same_file::Handle::from_path(&f.old_path).unwrap();
        fs::write(&f.old_path,b"replacement bytes on the same generated file object").unwrap();
        assert_eq!(stable_identity(source.as_file()).unwrap(),identity);
        let result=verify_catalog_identity(&f.conn,77,&f.old_path,&source);
        assert!(result.is_err());
        assert_eq!(f.conn.query_row("SELECT folder_id||':'||name FROM afiles WHERE id=77",[],|r|r.get::<_,String>(0)).unwrap(),"10:before.jpg");
        let _=fs::remove_dir_all(f.root);
    }

    #[test]
    fn legacy_inode_migration_rejects_creation_time_mismatch() {
        let mut f=fixture(1);
        let identity=stable_identity(same_file::Handle::from_path(&f.old_path).unwrap().as_file()).unwrap();
        f.conn.execute("UPDATE afiles SET created_at=created_at+1 WHERE id=77",[]).unwrap();
        fs::rename(&f.old_path,&f.new_path).unwrap();
        assert!(apply_new(&mut f,1,11,identity).is_err());
        assert_eq!(f.conn.query_row("SELECT folder_id||':'||name FROM afiles WHERE id=77",[],|r|r.get::<_,String>(0)).unwrap(),"10:before.jpg");
        let _=fs::remove_dir_all(f.root);
    }

    #[test]
    fn old_catalog_schema_adds_identity_table_without_rewriting_existing_rows() {
        let conn=Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE albums(id INTEGER PRIMARY KEY,path TEXT,file_types INTEGER,small_image_filter INTEGER,excluded_folders TEXT);
            CREATE TABLE afolders(id INTEGER PRIMARY KEY,album_id INTEGER,path TEXT,is_excluded_from_search INTEGER);
            CREATE TABLE afiles(id INTEGER PRIMARY KEY,folder_id INTEGER,name TEXT,inode INTEGER);
            CREATE TABLE fusion_photo_versions(file_id INTEGER,value INTEGER);
            INSERT INTO albums VALUES(1,'/generated',7,0,'[]'); INSERT INTO afolders VALUES(10,1,'/generated',0);
            INSERT INTO afiles VALUES(77,10,'already-indexed.jpg',123); INSERT INTO fusion_photo_versions VALUES(77,9);").unwrap();
        conn.execute_batch(include_str!("../../../deployment/librephotos/fusion_discovery.sql")).unwrap();
        assert_eq!(conn.query_row("SELECT id||':'||name||':'||inode FROM afiles WHERE id=77",[],|r|r.get::<_,String>(0)).unwrap(),"77:already-indexed.jpg:123");
        assert_eq!(conn.query_row("SELECT value FROM fusion_photo_versions WHERE file_id=77",[],|r|r.get::<_,i64>(0)).unwrap(),9);
        assert_eq!(conn.query_row("SELECT COUNT(*) FROM fusion_file_identity",[],|r|r.get::<_,i64>(0)).unwrap(),0);
    }

}

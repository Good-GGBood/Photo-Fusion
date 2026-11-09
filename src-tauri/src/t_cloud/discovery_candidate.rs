//! Add-only registration primitive for durable notification candidates.
//! It never removes files, replaces existing photo rows, or selects a library;
//! Live Photo pair fields remain derived state of the existing scanner.
use crate::{t_config::AppConfig, t_sqlite::{AFile, AFolder, Album}, t_storage, t_utils};
use rusqlite::{Connection, OpenFlags, OptionalExtension, params};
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
    let before: Option<i64> = tx.query_row("SELECT id FROM afiles WHERE folder_id=?1 AND name=?2", params![photo.folder_id, photo.name], |r| r.get(0)).optional().map_err(|e| e.to_string())?;
    if before.is_some() { return Ok(json!({"state":"existing"})); }
    // An external move can retain the identity across folders. Until volume-
    // aware rename/hard-link reconciliation is implemented, conservatively
    // defer any matching legacy inode instead of stranding organization on an
    // old record. fusion_discovery.sql provides the bounded lookup index.
    if let Some(inode) = photo.inode.filter(|id| *id != 0) {
        let mut query=tx.prepare("SELECT a.id,f.path,a.name FROM afiles a
            JOIN afolders f ON f.id=a.folder_id WHERE a.inode=?1
            ORDER BY a.id LIMIT 17").map_err(|e|e.to_string())?;
        let candidates=query.query_map([inode],|row|Ok((row.get::<_,i64>(0)?,
            row.get::<_,String>(1)?,row.get::<_,String>(2)?)))
            .map_err(|e|e.to_string())?.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())?;
        if candidates.len()>16 { return Err("文件身份候选过多，等待安全协调".into()); }
        let mut uncertain=false;
        for (id,folder,name) in candidates {
            match same_file::Handle::from_path(Path::new(&folder).join(name)) {
                Ok(existing) if existing==source_identity => return Ok(json!({"state":"existing","id":id})),
                Ok(_) => {},
                Err(_) => uncertain=true,
            }
        }
        if uncertain { return Err("检测到可能的重命名或硬链接，等待安全协调".into()); }
    }
    verify_tree(&root, relative, &root_canonical, root_id, &root_identity, stable_root)?;
    let opened=same_file::Handle::from_path(&current).map_err(|_| "原片暂不可用")?;
    if source_identity != opened || stable_identity(opened.as_file())? != stable_source { return Err("原片身份已变化".into()); }
    if first != fingerprint(&current)? { return Err("原片在登记期间发生变化".into()); }
    if photo.insert_with_conn(&tx)? != 1 { return Err("原片登记发生冲突".into()); }
    let id = tx.last_insert_rowid();
    AFile::pair_live_photos_on_connection(&tx, photo.folder_id, &HashSet::from([photo.name]), false)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(json!({"state":"inserted","id":id}))
}

#[cfg(test)]
mod tests {
    use super::*;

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
        let dir=std::env::temp_dir().join(format!("photo-fusion-discovery-{}",uuid::Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let source=dir.join("source.jpg");let linked=dir.join("linked.jpg");
        fs::write(&source,b"generated identity fixture").unwrap();
        fs::hard_link(&source,&linked).unwrap();
        let source=same_file::Handle::from_path(source).unwrap();
        let linked=same_file::Handle::from_path(linked).unwrap();
        assert_eq!(source,linked);
        assert_eq!(stable_identity(source.as_file()).unwrap(),stable_identity(linked.as_file()).unwrap());
        drop((source,linked));fs::remove_dir_all(dir).unwrap();
    }
}

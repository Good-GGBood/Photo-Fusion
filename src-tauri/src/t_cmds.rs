/**
 * Tauri commands for frontend-backend communication.
 * project: Lap
 * author:  julyx10
 * date:    2024-08-08
 */
use crate::t_config::{self, AppConfig, Library, LibraryInfo, LibraryState};
use crate::t_face;
use crate::t_image;
use crate::t_montage;
use crate::t_similar;
use crate::t_sqlite::{
    ACamera, ACollection, ACollectionOrder, ACollectionSelectionCount, AFile, AFileCollection, AFolder, ALens, ALocation, ATag, ATagFileState,
    ATagSelectionCount, AThumb, ATimeLine, Album, AlbumDisplayOrder, GroupedQueryResult, ImageSearchParams, Person,
    PersonPage, PersonPageRequest, QueryParams, SmartQueryParams,
};
use crate::t_storage;
use crate::t_utils;
use crate::{t_ai, t_common, t_sqlite};
use crate::t_raw_display::RawDisplayOptions;

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Cursor;
use std::path::Path;
use std::process::Command;
use std::sync::{Arc, Mutex, RwLock};
use tauri::{AppHandle, Emitter, Manager, State};

// Scoped refreshes and RAW thumbnail requests can open several connections.
// Keep their library stable until all reads and writes have completed.
static FILE_REFRESH_LIBRARY_LOCK: RwLock<()> = RwLock::new(());

fn with_library_context<T>(
    lock: &RwLock<()>,
    library_id: &str,
    current_library: impl FnOnce() -> Result<String, String>,
    operation: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    let _guard = lock.read().map_err(|e| e.to_string())?;
    if current_library()? != library_id {
        return Err("Library changed".to_string());
    }
    operation()
}

pub(crate) fn with_current_library<T>(
    library_id: &str,
    operation: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    with_library_context(&FILE_REFRESH_LIBRARY_LOCK, library_id,
        t_config::current_library_id, operation)
}

fn file_change_guard() -> Result<std::fs::File, String> {
    crate::t_file_coord::acquire(Path::new(&t_storage::get_current_db_path()?), crate::t_file_coord::Access::Change)
}

// cancellation token for indexing
pub struct IndexCancellation(pub Arc<Mutex<HashMap<i64, bool>>>);
pub struct ImportCancellation(pub Arc<Mutex<ImportState>>);

pub struct ImportState {
    cancelled: bool,
    running: bool,
    batch_id: Option<String>,
    library_id: Option<String>,
}

impl Default for ImportState {
    fn default() -> Self {
        Self { cancelled: false, running: false, batch_id:None,library_id:None }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportOrganizeFinished {
    batch_id: String,
    library_id: String,
    result: Option<serde_json::Value>,
    error: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThumbRequest {
    pub file_id: i64,
    pub file_path: Option<String>,
    pub file_type: Option<i64>,
    pub orientation: Option<i32>,
    pub album_id: Option<i64>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionOption {
    pub value: String,
    pub label: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SupportedFormatExtensions {
    pub image: Vec<String>,
    pub raw: Vec<String>,
    pub video: Vec<String>,
    pub options: Vec<ExtensionOption>,
}

// build info
include!(concat!(env!("OUT_DIR"), "/build_info.rs"));

// library

/// get app config (libraries list and current library)
#[tauri::command]
pub fn get_app_config() -> Result<AppConfig, String> {
    t_config::load_app_config()
}

fn extension_description(ext: &str) -> &'static str {
    match ext {
        "3fr" => "Hasselblad RAW",
        "3gp" => "3GPP Multimedia",
        "arw" => "Sony Alpha RAW",
        "asf" => "Advanced Systems Format",
        "avi" => "Audio Video Interleave",
        "avif" => "AV1 Image File Format",
        "bmp" => "Bitmap Image File",
        "cr2" => "Canon RAW 2",
        "cr3" => "Canon RAW 3",
        "crw" => "Canon RAW",
        "dcr" => "Kodak RAW",
        "dds" => "DirectDraw Surface",
        "dng" => "Digital Negative",
        "dpx" => "Digital Picture Exchange",
        "erf" => "Epson RAW",
        "exr" => "OpenEXR High Dynamic Range Image",
        "flv" => "Flash Video",
        "gif" => "Graphics Interchange Format",
        "hdr" => "Radiance High Dynamic Range Image",
        "heic" => "High Efficiency Image Container",
        "heif" => "High Efficiency Image File",
        "hevc" => "High Efficiency Video Coding",
        "hif" => "HEIF Image File",
        "j2c" => "JPEG 2000 Codestream",
        "j2k" => "JPEG 2000 Codestream",
        "jp2" => "JPEG 2000 Image",
        "jpc" => "JPEG 2000 Codestream",
        "jpeg" => "Joint Photographic Experts Group",
        "jfif" => "JPEG File Interchange Format",
        "jpf" => "JPEG 2000 Image",
        "jpg" => "Joint Photographic Experts Group",
        "jpx" => "JPEG 2000 Extended Image",
        "jxl" => "JPEG XL",
        "kdc" => "Kodak Digital Camera RAW",
        "m2ts" => "Blu-ray BDAV Video",
        "m4v" => "MPEG-4 Video",
        "mdc" => "Minolta RAW",
        "mef" => "Mamiya RAW",
        "mkv" => "Matroska Video",
        "mod" => "Camcorder Video",
        "mos" => "Leaf RAW",
        "mov" => "QuickTime Movie",
        "mp4" => "MPEG-4 Video",
        "mpeg" => "Moving Picture Experts Group Video",
        "mpg" => "MPEG Video",
        "mrw" => "Minolta RAW",
        "mts" => "AVCHD Video",
        "nef" => "Nikon Electronic Format",
        "nrw" => "Nikon RAW",
        "orf" => "Olympus RAW Format",
        "pef" => "Pentax Electronic File",
        "png" => "Portable Network Graphics",
        "psd" => "Photoshop Document",
        "qoi" => "Quite OK Image",
        "raf" => "Fujifilm RAW",
        "raw" => "Generic Camera RAW",
        "rgbe" => "Radiance RGBE Image",
        "rw2" => "Panasonic RAW 2",
        "rwl" => "Leica RAW",
        "sr2" => "Sony RAW 2",
        "srf" => "Sony RAW Format",
        "srw" => "Samsung RAW",
        "tga" => "Truevision Targa Image",
        "tif" => "Tagged Image File",
        "tiff" => "Tagged Image File Format",
        "tod" => "JVC HD Camcorder Video",
        "ts" => "MPEG Transport Stream",
        "webm" => "WebM Video",
        "webp" => "Web Picture Format",
        "wmv" => "Windows Media Video",
        _ => "File Format",
    }
}

fn extension_option(ext: &str) -> ExtensionOption {
    ExtensionOption {
        value: ext.to_string(),
        label: format!(
            "{} ({})",
            ext.to_ascii_uppercase(),
            extension_description(ext)
        ),
    }
}

/// get supported file format extensions for smart album filters
#[tauri::command]
pub fn get_supported_format_extensions() -> SupportedFormatExtensions {
    let image: Vec<String> = t_common::NORMAL_IMGS
        .iter()
        .chain(t_common::FFMPEG_BACKED_IMGS.iter())
        .map(|ext| ext.to_string())
        .collect();
    let raw: Vec<String> = t_common::RAW_IMGS
        .iter()
        .map(|ext| ext.to_string())
        .collect();
    let video: Vec<String> = t_common::VIDEOS.iter().map(|ext| ext.to_string()).collect();
    let mut options: Vec<ExtensionOption> = image
        .iter()
        .chain(raw.iter())
        .chain(video.iter())
        .map(|ext| extension_option(ext))
        .collect();
    options.sort_by(|a, b| a.value.cmp(&b.value));

    SupportedFormatExtensions {
        image,
        raw,
        video,
        options,
    }
}

/// Return formats whose preview pixels are generated through the bundled
/// FFmpeg sidecar, so the frontend can avoid racing the preview with a
/// thumbnail placeholder.
#[tauri::command]
pub fn get_ffmpeg_backed_image_extensions() -> Vec<String> {
    t_common::FFMPEG_BACKED_IMGS
        .iter()
        .map(|ext| (*ext).to_string())
        .collect()
}

/// Whether the host GStreamer stack can create `autoaudiosink`, which WebKitGTK
/// needs for in-webview video playback (#313). The Linux AppImage ships no
/// GStreamer of its own, so when the host lacks the element WebKitGTK crashes
/// its WebProcess on a NULL element instead of degrading gracefully. Report
/// "unavailable" only when the probe positively confirms the element is
/// missing; if the probe tool itself is absent, keep current behavior.
#[tauri::command]
pub fn check_gstreamer_available() -> bool {
    use std::sync::OnceLock;
    static AVAILABLE: OnceLock<bool> = OnceLock::new();
    *AVAILABLE.get_or_init(probe_gstreamer_available)
}

fn probe_gstreamer_available() -> bool {
    if !cfg!(target_os = "linux") {
        return true;
    }
    match Command::new("gst-inspect-1.0")
        .args(["autoaudiosink"])
        .env("LC_ALL", "C")
        .stdout(std::process::Stdio::null())
        .output()
    {
        Ok(output) => !gstreamer_element_missing(output.status.code(), &output.stderr),
        Err(_) => true,
    }
}

fn gstreamer_element_missing(exit_code: Option<i32>, stderr: &[u8]) -> bool {
    exit_code.is_some_and(|code| code != 0)
        && String::from_utf8_lossy(stderr).lines().any(|line|
            line.trim() == "No such element or plugin 'autoaudiosink'")
}

#[cfg(test)]
mod gstreamer_probe_tests {
    use super::gstreamer_element_missing;

    #[test]
    fn only_explicit_missing_element_disables_preview() {
        let missing = b"No such element or plugin 'autoaudiosink'\n";
        assert!(gstreamer_element_missing(Some(255), missing));
        assert!(!gstreamer_element_missing(Some(0), missing));
        assert!(!gstreamer_element_missing(None, missing));
        assert!(!gstreamer_element_missing(Some(127), b"error while loading shared libraries"));
        assert!(!gstreamer_element_missing(Some(1), b"unknown failure"));
    }
}

/// set last selected item index
#[tauri::command]
pub fn set_last_selected_item_index(index: i64) -> Result<(), String> {
    let mut config = t_config::load_app_config()?;
    config.last_selected_item_index = index;
    t_config::save_app_config(&config)
}

#[tauri::command]
pub fn get_db_storage_dir() -> Result<String, String> {
    t_storage::get_db_storage_dir()
}

#[tauri::command]
pub fn is_using_custom_db_storage() -> Result<bool, String> {
    t_storage::is_using_custom_db_storage()
}

fn ensure_db_storage_change_allowed(
    status_state: &State<t_face::FaceIndexingStatus>,
) -> Result<(), String> {
    if t_storage::is_db_migration_in_progress() {
        return Err("Database storage migration is already in progress.".to_string());
    }

    let is_library_indexing = t_config::get_current_library_state()
        .map(|state| state.index.status == 1)
        .unwrap_or(false);
    if is_library_indexing {
        return Err(
            "Cannot change database storage while library indexing is running.".to_string(),
        );
    }

    if *status_state.0.lock().unwrap() {
        return Err("Cannot change database storage while face indexing is running.".to_string());
    }

    if t_sqlite::has_active_thumb_background_tasks() {
        return Err(
            "Cannot change database storage while thumbnails are still being generated."
                .to_string(),
        );
    }

    Ok(())
}

#[tauri::command]
pub async fn change_db_storage_dir(
    new_dir: String,
    status_state: State<'_, t_face::FaceIndexingStatus>,
) -> Result<t_storage::DbStorageChangeResult, String> {
    ensure_db_storage_change_allowed(&status_state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = FILE_REFRESH_LIBRARY_LOCK.write().map_err(|e| e.to_string())?;
        let result = t_storage::change_db_storage_dir(&new_dir);
        if result.is_ok() {
            revalidate_db_after_path_change();
        }
        result
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn reset_db_storage_dir(
    status_state: State<'_, t_face::FaceIndexingStatus>,
) -> Result<t_storage::DbStorageChangeResult, String> {
    ensure_db_storage_change_allowed(&status_state)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = FILE_REFRESH_LIBRARY_LOCK.write().map_err(|e| e.to_string())?;
        let result = t_storage::reset_db_storage_dir();
        if result.is_ok() {
            revalidate_db_after_path_change();
        }
        result
    }).await.map_err(|e| e.to_string())?
}

/// The db file moved to a new path without going through switch_library, so drop stale pooled
/// connections and re-evaluate the corruption mark for the new current path (create_db clears or
/// re-sets it and re-runs migrations). Errors are logged, not propagated: the move already
/// succeeded and the command's contract returns the new directory.
fn revalidate_db_after_path_change() {
    t_sqlite::clear_conn_pool();
    if let Err(e) = t_sqlite::create_db() {
        eprintln!("db storage dir changed: post-move create_db failed: {}", e);
    }
}

#[tauri::command]
pub fn add_library(name: &str) -> Result<Library, String> {
    t_config::add_library(name)
}

/// hide a library
#[tauri::command]
pub fn hide_library(id: &str, hidden: bool) -> Result<(), String> {
    t_config::hide_library(id, hidden)
}

/// reorder libraries
#[tauri::command]
pub fn reorder_libraries(ids: Vec<String>) -> Result<(), String> {
    t_config::reorder_libraries(ids)
}

/// edit library name
#[tauri::command]
pub fn edit_library(id: &str, name: &str) -> Result<(), String> {
    t_config::edit_library(id, name)
}

/// remove a library (also deletes the database file)
#[tauri::command]
pub async fn remove_library(id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = FILE_REFRESH_LIBRARY_LOCK.write().map_err(|e| e.to_string())?;
        let database = crate::t_storage::get_library_db_path(&id)?;
        let _file_operation = crate::t_file_coord::acquire(std::path::Path::new(&database), crate::t_file_coord::Access::Change)?;
        t_config::remove_library(&id)
    }).await.map_err(|e| e.to_string())?
}

/// Startup integrity check result for the selected library.
#[tauri::command]
pub fn is_database_corrupted() -> bool {
    t_sqlite::is_database_corrupted()
}

/// switch to a different library
#[tauri::command]
pub async fn switch_library(app_handle: tauri::AppHandle, id: String) -> Result<(), String> {
    // The blocking task reports whether the target library turned out to be corrupt, deciding from
    // create_db's returned error itself rather than re-reading the process-global flag afterwards
    // (which a concurrent switch could resolve against a different library).
    let corrupted = tauri::async_runtime::spawn_blocking(move || -> Result<bool, String> {
        let _guard = FILE_REFRESH_LIBRARY_LOCK.write().map_err(|e| e.to_string())?;
        t_config::switch_library(&id)?;
        t_utils::clear_album_accessibility();
        t_sqlite::clear_conn_pool();
        match t_sqlite::create_db() {
            Ok(()) => Ok(false),
            Err(e) if e == t_sqlite::DB_CORRUPTED_MSG => Ok(true),
            Err(e) => Err(e),
        }
    })
    .await
    .map_err(|e| format!("Failed to join switch library task: {}", e))??;

    if corrupted {
        return Ok(());
    }
    t_utils::restore_album_scopes(&app_handle)?;
    tauri::async_runtime::spawn_blocking(|| -> Result<(), String> {
        let mut albums = Album::get_all_albums()
            .map_err(|e| format!("Error while checking albums after switching library: {}", e))?;
        t_utils::refresh_all_album_accessibility(&mut albums);
        Ok(())
    })
    .await
    .map_err(|e| format!("Failed to join album accessibility check: {}", e))??;
    t_utils::start_folder_mtime_sync(app_handle);
    Ok(())
}

/// get library statistics
#[tauri::command]
pub async fn get_library_info(id: String) -> Result<LibraryInfo, String> {
    tauri::async_runtime::spawn_blocking(move || t_config::get_library_info(&id))
        .await
        .map_err(|e| format!("Failed to join library info task: {}", e))?
}

/// save library state
#[tauri::command]
pub fn save_library_state(id: &str, state: LibraryState) -> Result<(), String> {
    t_config::save_library_state(id, state)
}

/// get library state
#[tauri::command]
pub fn get_library_state(id: &str) -> Result<LibraryState, String> {
    t_config::get_library_state(id)
}

/// get current library state
#[tauri::command]
pub fn get_current_library_state() -> Result<LibraryState, String> {
    t_config::get_current_library_state()
}

// album

/// get all albums
#[tauri::command]
pub fn get_all_albums(refresh_accessibility: bool) -> Result<Vec<Album>, String> {
    // Best-effort: repair stale covers so the album list never renders a
    // broken thumbnail.
    let albums = Album::get_all_albums()
        .map_err(|e| format!("Error while getting all albums: {}", e))?;
    for album in &albums {
        if let Some(album_id) = album.id {
            let _ = Album::auto_set_cover(album_id);
        }
    }

    // Reload to reflect any repaired covers.
    let mut albums = Album::get_all_albums()
        .map_err(|e| format!("Error while getting all albums: {}", e))?;
    if refresh_accessibility {
        t_utils::refresh_all_album_accessibility(&mut albums);
    } else {
        for album in &mut albums {
            t_utils::apply_album_accessibility(album);
        }
    }
    Ok(albums)
}

/// Get the indexed folder records used by the album sidebar search.
#[tauri::command]
pub fn get_all_album_folders() -> Result<Vec<AFolder>, String> {
    let albums = Album::get_all_albums()?;
    Ok(AFolder::get_all()?.into_iter().filter(|folder| albums.iter()
        .find(|album| album.id == Some(folder.album_id))
        .is_some_and(|album| !album.excludes_path(std::path::Path::new(&folder.path)))).collect())
}

/// batch-generate thumbnails for a directory into an output folder
#[tauri::command]
pub fn generate_directory_thumbnails(
    dir_path: &str,
    output_dir: &str,
    thumbnail_size: u32,
) -> Result<t_image::BatchThumbnailStats, String> {
    t_image::generate_directory_thumbnails(dir_path, output_dir, thumbnail_size)
}

/// get one album
#[tauri::command]
pub fn get_album(album_id: i64) -> Result<Album, String> {
    let mut album = Album::get_album_by_id(album_id)
        .map_err(|e| format!("Error while getting one album: {}", e))?;
    t_utils::apply_album_accessibility(&mut album);
    Ok(album)
}

/// Recheck one album root when the user selects that album or one of its folders.
#[tauri::command]
pub fn check_album_accessibility(album_id: i64) -> Result<bool, String> {
    let mut album = Album::get_album_by_id(album_id)
        .map_err(|e| format!("Error while checking album accessibility: {}", e))?;
    t_utils::refresh_album_accessibility(&mut album);
    Ok(album.is_accessible)
}

/// recount files for an album and return updated album
#[tauri::command]
pub fn recount_album(album_id: i64) -> Result<Album, String> {
    Album::recount_album(album_id).map_err(|e| format!("Error while recounting album: {}", e))
}

#[tauri::command]
pub fn get_album_visible_counts() -> Result<HashMap<i64, i64>, String> {
    Album::get_visible_counts()
        .map_err(|e| format!("Error while getting album visible counts: {}", e))
}

/// add an album
#[tauri::command]
pub fn add_album(app_handle: tauri::AppHandle, folder_path: &str, name: String, description: String,
    file_types: i64, small_image_filter: i64, excluded_folders: Vec<String>) -> Result<Album, String> {
    t_utils::authorize_directory_scope(&app_handle, folder_path).map_err(|e| {
        format!(
            "Error while authorizing album folder '{}': {}",
            folder_path, e
        )
    })?;

    let album = Album::add_album_to_db(folder_path)?;
    let id = album.id.ok_or("New album has no id")?;
    if let Err(error) = Album::edit(id, &name, &description, file_types, small_image_filter, &excluded_folders) {
        let _ = Album::delete_from_db(id);
        return Err(error);
    }
    Album::get_album_by_id(id)
}

/// edit an album
#[tauri::command]
pub async fn edit_album(state: State<'_, IndexCancellation>, id: i64, name: String, description: String,
    file_types: i64, small_image_filter: i64, excluded_folders: Vec<String>) -> Result<usize, String> {
    // Block new scans/syncs, then finish cancellation before changing the scope
    // used by the running scan's sweep.
    let old = Album::get_album_by_id(id)?;
    let scope_changed = old.file_types != file_types || old.excluded_folders != excluded_folders
        || old.small_image_filter != small_image_filter;
    let _scope_guard = scope_changed.then(|| t_utils::AlbumRemovalGuard::acquire(id));
    if scope_changed {
        state.0.lock().unwrap().insert(id, true);
        t_utils::wait_for_album_scan_end(id).await?;
    }
    let _file_operation = if scope_changed { Some(file_change_guard()?) } else { None };
    let lock = t_utils::album_sync_lock(id);
    let _guard = lock.lock().map_err(|_| "Album sync lock poisoned".to_string())?;
    Album::edit(id, &name, &description, file_types, small_image_filter, &excluded_folders)
}

#[tauri::command]
pub async fn list_album_subfolders(path: String) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut names = Vec::new();
        for entry in std::fs::read_dir(path).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            if entry.file_type().map_err(|e| e.to_string())?.is_dir() {
                names.push(entry.file_name().to_string_lossy().to_string());
            }
        }
        names.sort_by_key(|name| name.to_lowercase());
        Ok(names)
    }).await.map_err(|e| e.to_string())?
}

/// remove an album
#[tauri::command]
pub async fn remove_album(state: State<'_, IndexCancellation>, id: i64) -> Result<usize, String> {
    let _removal_guard = t_utils::AlbumRemovalGuard::acquire(id);
    state.0.lock().unwrap().insert(id, true);
    t_utils::wait_for_album_scan_end(id).await?;
    let _file_operation = file_change_guard()?;

    let result = {
        let album_sync_lock = t_utils::album_sync_lock(id);
        let _album_sync_guard = album_sync_lock
            .lock()
            .map_err(|_| format!("Album sync lock poisoned: {}", id))?;
        Album::delete_from_db(id)
            .map_err(|e| format!("Error while removing album with id {}: {}", id, e))?
    };
    t_utils::release_album_sync_lock(id);

    let library_id = crate::t_config::load_app_config()
        .map(|c| c.current_library_id)
        .unwrap_or_else(|_| "default".to_string());
    let album_cache_dir = crate::t_config::get_app_cache_dir()
        .map(|dir| dir.join(library_id).join(id.to_string()))
        .map_err(|e| format!("Error while resolving album thumbnail cache path: {}", e))?;
    if album_cache_dir.exists() {
        std::fs::remove_dir_all(&album_cache_dir)
            .map_err(|e| format!("Error while removing album thumbnail cache: {}", e))?;
    }

    Ok(result)
}

#[tauri::command]
pub fn reorder_albums(items: Vec<AlbumDisplayOrder>) -> Result<usize, String> {
    Album::reorder_display_order(items).map_err(|e| format!("Error while reordering albums: {}", e))
}

/// set album cover
#[tauri::command]
pub fn set_album_cover(id: i64, file_id: i64) -> Result<usize, String> {
    Album::update_column(id, "cover_file_id", &file_id)
        .map_err(|e| format!("Error while setting album cover: {}", e))
}

/// index album
#[tauri::command]
pub fn index_album(
    app_handle: tauri::AppHandle,
    state: State<IndexCancellation>,
    album_id: i64,
    thumbnail_size: u32,
    raw_display_options: RawDisplayOptions,
    skip_file_path: Option<String>,
    group_raw_jpeg_pairs: bool,
) -> Result<(), String> {
    // Reject a busy library synchronously so the caller can stop its spinner.
    // Carry the shared lock into the worker: no writer can slip in before its
    // own scan guard is installed.
    let file_scan = crate::t_file_coord::acquire(
        Path::new(&t_storage::get_current_db_path()?), crate::t_file_coord::Access::Scan,
    )?;
    // Reset cancellation flag
    state.0.lock().unwrap().insert(album_id, false);
    let cancellation_token = state.0.clone();

    tauri::async_runtime::spawn(async move {
        let _file_scan = file_scan;
        if let Err(e) = t_utils::index_album_worker(
            &app_handle,
            cancellation_token,
            album_id,
            thumbnail_size,
            raw_display_options,
            skip_file_path,
            group_raw_jpeg_pairs,
        )
        .await
        {
            eprintln!("Error indexing album {}: {}", album_id, e);
        }
    });
    Ok(())
}

/// cancel indexing
#[tauri::command]
pub fn cancel_indexing(state: State<IndexCancellation>, album_id: i64) -> Result<(), String> {
    state.0.lock().unwrap().insert(album_id, true);
    Ok(())
}

#[tauri::command]
pub fn get_index_recovery_info() -> Option<crate::t_utils::IndexRecoveryInfo> {
    crate::t_utils::read_index_trace()
}

#[tauri::command]
pub fn clear_index_recovery_info() -> Result<(), String> {
    t_utils::clear_index_trace();
    Ok(())
}

// folder

fn find_renamed_sibling_folder(
    album_id: i64,
    folder_path: &str,
) -> Result<Option<String>, String> {
    let Some(inode) = AFolder::get_inode(album_id, folder_path)? else {
        return Ok(None);
    };
    if inode == 0 {
        return Ok(None);
    }
    let Some(parent) = Path::new(folder_path).parent() else {
        return Ok(None);
    };
    let entries = match fs::read_dir(parent) {
        Ok(entries) => entries,
        Err(_) => return Ok(None),
    };

    for entry in entries.flatten() {
        if t_utils::is_fs_entry_hidden(&entry) || !entry.file_type().is_ok_and(|file_type| file_type.is_dir()) {
            continue;
        }
        let path = entry.path().to_string_lossy().to_string();
        if t_utils::FileInfo::new(&path)
            .ok()
            .is_some_and(|info| info.inode as i64 == inode)
        {
            return Ok(Some(path));
        }
    }

    Ok(None)
}

// click to select a sub-folder under an album
#[tauri::command]
pub fn select_folder(
    app_handle: tauri::AppHandle,
    album_id: i64,
    folder_path: &str,
) -> Result<AFolder, String> {
    if !t_utils::directory_accessible(folder_path) {
        if let Some(renamed_path) = find_renamed_sibling_folder(album_id, folder_path)? {
            t_utils::authorize_directory_scope(&app_handle, &renamed_path).map_err(|e| {
                format!("Error while authorizing folder '{}': {}", renamed_path, e)
            })?;
            let inode = t_utils::FileInfo::new(&renamed_path)
                .ok()
                .map(|info| info.inode as i64)
                .filter(|inode| *inode != 0);
            AFolder::migrate_path_by_inode(album_id, &renamed_path, inode)?;
            return AFolder::fetch(&renamed_path)?.ok_or_else(|| {
                format!("Renamed folder missing from DB: {}", renamed_path)
            });
        }

        if let Some(folder) = AFolder::fetch(folder_path)? {
            if folder.album_id == album_id {
                return Ok(folder);
            }
        }
    }

    t_utils::authorize_directory_scope(&app_handle, folder_path)
        .map_err(|e| format!("Error while authorizing folder '{}': {}", folder_path, e))?;

    AFolder::add_to_db(album_id, folder_path)
        .map_err(|e| format!("Error while adding folder to DB: {}", e))
}

/// fetch folder and build a FileNode
#[tauri::command]
pub fn fetch_folder(
    path: &str,
    is_recursive: bool,
    sort: i64,
) -> Result<t_utils::FileNode, String> {
    t_utils::FileNode::build_nodes(path, is_recursive, sort)
}

/// count all files in a folder (include all sub-folders)
#[tauri::command]
pub async fn count_folder(path: String, file_types: Option<i64>, excluded_folders: Option<Vec<String>>, small_image_filter: Option<i64>) -> Result<(u64, u64, u64, u64, u64, u64, u64), String> {
    tauri::async_runtime::spawn_blocking(move || {
        if !t_utils::directory_accessible(&path) {
            return Err("Folder is unavailable".to_string());
        }
        Ok(if file_types.is_none() && excluded_folders.is_none() && small_image_filter.is_none() {
            t_utils::count_folder_files(&path)
        } else {
            t_utils::count_folder_files_filtered(&path, file_types.unwrap_or(7), &excluded_folders.unwrap_or_default(), small_image_filter.unwrap_or(0))
        })
    })
        .await
        .map_err(|e| format!("Failed to count folder: {}", e))?
}

/// create a new folder
#[tauri::command]
pub fn create_folder(path: &str, folder_name: &str) -> Option<String> {
    let _library_scope = FILE_REFRESH_LIBRARY_LOCK.read().ok()?;
    let _file_operation = file_change_guard().ok()?;
    let folder_path = t_utils::get_file_path(path, folder_name);
    t_utils::create_new_folder(&folder_path)
}

/// Resolve the native folder in the current library before the shared worker.
fn durable_folder(mut spec: serde_json::Value, folder_path: &str) -> Result<serde_json::Value, String> {
    let folder=AFolder::fetch(folder_path)?.ok_or("目录尚未入库或已变化，请刷新后重试")?;
    spec["scope"]=serde_json::json!("folder");
    spec["folder_path"]=serde_json::json!(folder_path);
    spec["folder_id"]=serde_json::json!(folder.id.ok_or("目录编号不可用")?);
    crate::t_local_files::perform(spec)
}

/// Rename a complete folder through the same durable journal as mobile files.
#[tauri::command]
pub async fn rename_folder(folder_path: String, new_folder_name: String, library_id: Option<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let library=library_id.unwrap_or(t_config::current_library_id()?);
        with_current_library(&library,|| crate::t_local_files::path(durable_folder(
            serde_json::json!({"action":"rename","name":new_folder_name}),&folder_path)?))
    }).await.map_err(|e|format!("本地目录任务中断: {e}"))?
}

#[tauri::command]
pub async fn move_folder(folder_path: String, new_album_id: i64, new_folder_path: String,
    conflict_policy: String, library_id: Option<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let library=library_id.unwrap_or(t_config::current_library_id()?);
        with_current_library(&library,|| {
            let target=AFolder::fetch(&new_folder_path)?.ok_or("目标文件夹已变化，请刷新后重试")?;
            crate::t_local_files::path(durable_folder(serde_json::json!({"action":"move",
                "target_album_id":new_album_id,"target_folder_id":target.id.ok_or("目标目录编号不可用")?,
                "target_path":new_folder_path,"policy":conflict_policy}),&folder_path)?)
        })
    }).await.map_err(|e|format!("本地目录任务中断: {e}"))?
}

#[tauri::command]
pub async fn move_folder_outside_library(folder_path: String, new_folder_path: String,
    conflict_policy: String, library_id: Option<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let library=library_id.unwrap_or(t_config::current_library_id()?);
        with_current_library(&library,|| crate::t_local_files::path(durable_folder(
            serde_json::json!({"action":"move_out","target_path":new_folder_path,"policy":conflict_policy}),&folder_path)?))
    }).await.map_err(|e|format!("本地目录任务中断: {e}"))?
}

/// copy a folder
#[tauri::command]
pub async fn copy_folder(folder_path:String,new_folder_path:String,new_album_id:i64,conflict_policy:String,
    library_id:Option<String>,group_raw_jpeg_pairs:Option<bool>)->Result<String,String>{
    tauri::async_runtime::spawn_blocking(move || {
        let library=library_id.unwrap_or(t_config::current_library_id()?);
        with_current_library(&library,|| crate::t_local_files::path(crate::t_local_files::perform(
            crate::t_import_tree::copy_prepare(&folder_path,&new_folder_path,new_album_id,&conflict_policy,
                group_raw_jpeg_pairs.unwrap_or(false))?)?))
    }).await.map_err(|e|format!("本地目录复制任务中断: {e}"))?
}

/// delete a folder (move to trash)
#[tauri::command]
pub async fn delete_folder(folder_path: String, library_id: Option<String>) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let library=library_id.unwrap_or(t_config::current_library_id()?);
        with_current_library(&library,|| {
            let folder=AFolder::fetch(&folder_path)?.ok_or("目录已变化，请刷新")?;
            let result=crate::t_local_files::perform(serde_json::json!({"scope":"folder_recycle","action":"trash",
                "folder_path":folder_path,"folder_id":folder.id}))?;
            Ok(result["folders"].as_u64().unwrap_or(1).max(1) as usize)
        })
    }).await.map_err(|e|format!("目录回收任务中断: {e}"))?
}

#[tauri::command]
pub async fn list_folder_trash(app: AppHandle, library_id: String) -> Result<serde_json::Value,String> {
    tauri::async_runtime::spawn_blocking(move || with_current_library(&library_id,|| {
        crate::t_local_files::call(&app,serde_json::json!({"list_recycle":true,"library":library_id}))
    })).await.map_err(|e|e.to_string())?
}

#[tauri::command]
pub async fn restore_folder_trash(group_id: String, library_id: String) -> Result<serde_json::Value,String> {
    tauri::async_runtime::spawn_blocking(move || with_current_library(&library_id,|| {
        crate::t_local_files::perform(serde_json::json!({"scope":"folder_recycle","action":"restore","group_id":group_id}))
    })).await.map_err(|e|e.to_string())?
}

/// Permanently delete only after the durable folder transaction is committed.
#[tauri::command]
pub async fn delete_folder_permanently(folder_path: String, library_id: Option<String>, expected_recycle_group_id: Option<String>) -> Result<usize, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let library=library_id.unwrap_or(t_config::current_library_id()?);
        with_current_library(&library,|| {
            let result=durable_folder(serde_json::json!({"action":"delete","expected_recycle_group_id":expected_recycle_group_id}),&folder_path)?;
            Ok(result["folders"].as_u64().unwrap_or(0) as usize)
        })
    }).await.map_err(|e|format!("本地目录任务中断: {e}"))?
}

/// reveal a file or folder in the file explorer (or finder)
#[tauri::command]
pub fn reveal_path(path: &str) -> Result<(), String> {
    t_utils::reveal_path(path)
}

/// open an external URL or app-specific deep link
#[tauri::command]
pub fn open_external_url(url: &str) -> Result<(), String> {
    opener::open(url).map_err(|e| e.to_string())
}

/// Set a displayable photo as the desktop wallpaper using the operating
/// system's default layout. A RAW+JPEG pair supplies its JPEG/HEIC companion.
#[tauri::command]
pub async fn set_desktop_wallpaper(
    app_handle: AppHandle,
    file_path: &str,
    companion_path: Option<String>,
) -> Result<(), String> {
    let source_path = companion_path
        .filter(|path| !path.trim().is_empty() && Path::new(path).is_file())
        .unwrap_or_else(|| file_path.to_string());
    if !Path::new(&source_path).is_file() {
        return Err("Wallpaper source file does not exist".to_string());
    }

    #[cfg(target_os = "macos")]
    {
        let (sender, receiver) = tokio::sync::oneshot::channel();
        app_handle
            .run_on_main_thread(move || {
                use objc2::MainThreadMarker;
                use objc2::runtime::AnyObject;
                use objc2_app_kit::{NSScreen, NSWorkspace, NSWorkspaceDesktopImageOptionKey};
                use objc2_foundation::{NSDictionary, NSString, NSURL};

                let result = (|| {
                    let main_thread = MainThreadMarker::new().ok_or_else(|| {
                        "macOS wallpaper updates must run on the main thread".to_string()
                    })?;
                    let screen = NSScreen::mainScreen(main_thread)
                        .ok_or_else(|| "macOS could not find the primary display".to_string())?;
                    let path = NSString::from_str(&source_path);
                    let url = NSURL::fileURLWithPath(&path);
                    let options: objc2::rc::Retained<
                        NSDictionary<NSWorkspaceDesktopImageOptionKey, AnyObject>,
                    > = NSDictionary::new();
                    unsafe {
                        NSWorkspace::sharedWorkspace()
                            .setDesktopImageURL_forScreen_options_error(&url, &screen, &options)
                    }
                    .map_err(|error| {
                        format!(
                            "macOS could not set the desktop wallpaper: {}",
                            error.localizedDescription()
                        )
                    })
                })();
                let _ = sender.send(result);
            })
            .map_err(|error| format!("Failed to schedule macOS wallpaper update: {error}"))?;
        receiver
            .await
            .map_err(|_| "macOS wallpaper update was cancelled".to_string())??;
    }

    #[cfg(target_os = "windows")]
    {
        use windows::core::HSTRING;
        use windows::Win32::System::Com::{
            CLSCTX_ALL, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx,
            CoTaskMemFree, CoUninitialize,
        };
        use windows::Win32::UI::Shell::{DesktopWallpaper, IDesktopWallpaper};

        let (sender, receiver) = tokio::sync::oneshot::channel();
        std::thread::spawn(move || {
            let result = (|| unsafe {
                // `CoInitializeEx` returns an HRESULT (rather than a Result) in
                // windows 0.61, so convert it before attaching application context.
                CoInitializeEx(None, COINIT_APARTMENTTHREADED)
                    .ok()
                    .map_err(|error| format!("Failed to initialize Windows COM: {error}"))?;
                let update = (|| {
                    let wallpaper: IDesktopWallpaper = CoCreateInstance(&DesktopWallpaper, None, CLSCTX_ALL)
                        .map_err(|error| format!("Windows desktop wallpaper service is unavailable: {error}"))?;
                    let monitor_count = wallpaper.GetMonitorDevicePathCount()
                        .map_err(|error| format!("Failed to enumerate Windows displays: {error}"))?;
                    let primary_monitor = (0..monitor_count)
                        .find_map(|index| {
                            let monitor = wallpaper.GetMonitorDevicePathAt(index).ok()?;
                            let monitor_id = monitor.to_hstring();
                            CoTaskMemFree(Some(monitor.0 as *const std::ffi::c_void));
                            let rect = wallpaper.GetMonitorRECT(&monitor_id).ok()?;
                            (rect.left <= 0 && rect.right > 0 && rect.top <= 0 && rect.bottom > 0)
                                .then_some(monitor_id)
                        })
                        .ok_or_else(|| "Windows could not find the primary display".to_string())?;
                    let path = HSTRING::from(source_path);
                    wallpaper.SetWallpaper(&primary_monitor, &path)
                        .map_err(|error| format!("Windows could not set the desktop wallpaper: {error}"))
                })();
                CoUninitialize();
                update
            })();
            let _ = sender.send(result);
        });
        receiver.await.map_err(|_| "Windows wallpaper update was cancelled".to_string())??;
    }

    #[cfg(target_os = "linux")]
    {
        use percent_encoding::{AsciiSet, CONTROLS, utf8_percent_encode};

        const URI_PATH_ENCODE_SET: &AsciiSet = &CONTROLS
            .add(b' ')
            .add(b'"')
            .add(b'#')
            .add(b'%')
            .add(b'<')
            .add(b'>')
            .add(b'?')
            .add(b'[')
            .add(b'\\')
            .add(b']')
            .add(b'^')
            .add(b'`')
            .add(b'{')
            .add(b'|')
            .add(b'}');

        let file_uri = format!("file://{}", utf8_percent_encode(&source_path, URI_PATH_ENCODE_SET));
        let set_key = |key: &str| Command::new("gsettings")
            .args(["set", "org.gnome.desktop.background", key, &file_uri])
            .output();
        let output = set_key("picture-uri")
            .map_err(|error| format!("Failed to start GNOME wallpaper service: {error}"))?;
        if !output.status.success() {
            return Err(
                "This Linux desktop environment does not support setting wallpapers from Lap"
                    .to_string(),
            );
        }
        // GNOME 42+ can use a separate dark wallpaper. Older schemas simply
        // reject this key, which is safe to ignore after picture-uri succeeds.
        let _ = set_key("picture-uri-dark");
    }

    Ok(())
}

#[tauri::command]
pub fn get_external_app_display_name(app_path: &str) -> Result<String, String> {
    t_utils::get_external_app_display_name(app_path)
}

/// open a file with a specific external application
#[tauri::command]
pub fn open_file_with_app(file_path: &str, app_path: &str) -> Result<(), String> {
    open_files_with_app(vec![file_path.to_string()], app_path)
}

/// open one or more files with a specific external application
#[tauri::command]
pub fn open_files_with_app(file_paths: Vec<String>, app_path: &str) -> Result<(), String> {
    let file_paths: Vec<String> = file_paths.into_iter().filter(|p| !p.is_empty()).collect();

    if file_paths.is_empty() || app_path.is_empty() {
        return Err("Missing file path or app path".to_string());
    }

    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg("-a")
            .arg(app_path)
            .args(&file_paths)
            .spawn()
            .map_err(|e| e.to_string())?;
    }

    #[cfg(not(target_os = "macos"))]
    {
        Command::new(app_path)
            .args(&file_paths)
            .spawn()
            .map_err(|e| e.to_string())?;
    }

    Ok(())
}

// file

/// get query count and sum
#[tauri::command]
pub async fn get_query_count_and_sum(params: QueryParams) -> Result<(i64, i64), String> {
    AFile::get_query_count_and_sum(&params)
        .map_err(|e| format!("Error while getting query files count: {}", e))
}

/// get query time line
#[tauri::command]
pub async fn get_query_time_line(params: QueryParams) -> Result<Vec<ATimeLine>, String> {
    AFile::get_query_time_line(&params)
        .map_err(|e| format!("Error while getting query timeline: {}", e))
}

/// get query file
#[tauri::command]
pub async fn get_query_files(
    params: QueryParams,
    offset: i64,
    limit: i64,
) -> Result<Vec<AFile>, String> {
    AFile::get_query_files(&params, offset, limit)
        .map_err(|e| format!("Error while getting query files: {}", e))
}

/// Get file metadata for a bounded set of IDs without traversing a virtualized query.
#[tauri::command]
pub async fn get_files_by_ids(file_ids: Vec<i64>) -> Result<Vec<AFile>, String> {
    AFile::get_files_by_ids(&file_ids)
        .map_err(|e| format!("Error while getting files by IDs: {}", e))
}

/// Get grouped render rows for a normal query.
/// The result includes group header rows, file item rows, group metadata, and row counts for virtual scrolling.
#[tauri::command]
pub async fn get_grouped_query_rows(
    params: QueryParams,
    offset: i64,
    limit: i64,
) -> Result<GroupedQueryResult, String> {
    AFile::get_grouped_query_rows(&params, offset, limit)
        .map_err(|e| format!("Error while getting grouped query rows: {}", e))
}

/// Get all file ids in one group for a normal query.
/// Used by the group header checkbox so selecting a group is not limited to loaded rows.
#[tauri::command]
pub async fn get_group_file_ids(params: QueryParams, group_id: String) -> Result<Vec<i64>, String> {
    AFile::get_group_file_ids(&params, &group_id)
        .map_err(|e| format!("Error while getting group file ids: {}", e))
}

/// Get a file's index in the flattened grouped query result.
#[tauri::command]
pub async fn get_grouped_file_position(
    params: QueryParams,
    file_id: i64,
) -> Result<Option<i64>, String> {
    AFile::get_grouped_file_position(&params, file_id)
        .map_err(|e| format!("Error while getting grouped file position: {}", e))
}

/// Get all file ids in the current normal query.
/// Used by Select All to support large virtualized result sets without loading every file object.
#[tauri::command]
pub async fn get_query_file_ids(params: QueryParams) -> Result<Vec<i64>, String> {
    AFile::get_query_file_ids(&params)
        .map_err(|e| format!("Error while getting query file ids: {}", e))
}

#[tauri::command]
pub fn get_library_visible_counts() -> Result<t_sqlite::LibraryVisibleCounts, String> {
    AFile::get_library_visible_counts()
        .map_err(|e| format!("Error while getting library visible counts: {}", e))
}

#[tauri::command]
pub async fn get_query_file_position(
    params: QueryParams,
    file_id: i64,
) -> Result<Option<i64>, String> {
    AFile::get_query_file_position(&params, file_id)
        .map_err(|e| format!("Error while getting query file position: {}", e))
}

// collection

#[tauri::command]
pub fn list_collections() -> Result<Vec<ACollection>, String> {
    ACollection::list().map_err(|e| format!("Error while listing collections: {}", e))
}

#[tauri::command]
pub fn get_collection_counts() -> Result<HashMap<i64, i64>, String> {
    ACollection::get_counts()
        .map_err(|e| format!("Error while getting collection counts: {}", e))
}

#[tauri::command]
pub fn create_collection(name: &str) -> Result<ACollection, String> {
    ACollection::create(name).map_err(|e| format!("Error while creating collection: {}", e))
}

#[tauri::command]
pub fn rename_collection(id: i64, name: &str) -> Result<usize, String> {
    ACollection::rename(id, name).map_err(|e| format!("Error while renaming collection: {}", e))
}

#[tauri::command]
pub fn delete_collection(id: i64) -> Result<usize, String> {
    ACollection::delete(id).map_err(|e| format!("Error while deleting collection: {}", e))
}

#[tauri::command]
pub fn reorder_collections(items: Vec<ACollectionOrder>) -> Result<usize, String> {
    ACollection::reorder(items).map_err(|e| format!("Error while reordering collections: {}", e))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionAddResult {
    pub added: usize,
    pub skipped: usize,
    pub added_file_ids: Vec<i64>,
    pub skipped_file_ids: Vec<i64>,
}

#[tauri::command]
pub fn add_files_to_collection(
    collection_id: i64,
    file_ids: Vec<i64>,
) -> Result<CollectionAddResult, String> {
    ACollection::add_files(collection_id, file_ids)
        .map(|(added_file_ids, skipped_file_ids)| CollectionAddResult {
            added: added_file_ids.len(),
            skipped: skipped_file_ids.len(),
            added_file_ids,
            skipped_file_ids,
        })
        .map_err(|e| format!("Error while adding files to collection: {}", e))
}

#[tauri::command]
pub fn remove_files_from_collection(
    collection_id: i64,
    file_ids: Vec<i64>,
) -> Result<usize, String> {
    ACollection::remove_files(collection_id, file_ids)
        .map_err(|e| format!("Error while removing files from collection: {}", e))
}

#[tauri::command]
pub fn get_collection_selection_counts(
    file_ids: Vec<i64>,
) -> Result<Vec<ACollectionSelectionCount>, String> {
    ACollection::get_selection_counts(&file_ids)
        .map_err(|e| format!("Error while getting collection selection counts: {}", e))
}

#[tauri::command]
pub fn clear_collection(collection_id: i64) -> Result<usize, String> {
    ACollection::clear(collection_id).map_err(|e| format!("Error while clearing collection: {}", e))
}

#[tauri::command]
pub fn get_collection_file_ids(collection_id: i64) -> Result<Vec<i64>, String> {
    ACollection::file_ids(collection_id)
        .map_err(|e| format!("Error while getting collection file ids: {}", e))
}

#[tauri::command]
pub fn get_file_collections(file_id: i64) -> Result<Vec<AFileCollection>, String> {
    ACollection::for_file(file_id)
        .map_err(|e| format!("Error while getting file collections: {}", e))
}

#[tauri::command]
pub fn get_collection_count_and_sum(
    collection_id: i64,
    params: QueryParams,
) -> Result<(i64, i64), String> {
    AFile::get_collection_count_and_sum(collection_id, &params)
        .map_err(|e| format!("Error while getting collection count: {}", e))
}

#[tauri::command]
pub fn get_collection_files(
    collection_id: i64,
    params: QueryParams,
    offset: i64,
    limit: i64,
) -> Result<Vec<AFile>, String> {
    AFile::get_collection_files(collection_id, &params, offset, limit)
        .map_err(|e| format!("Error while getting collection files: {}", e))
}

#[tauri::command]
pub fn get_collection_grouped_query_rows(
    collection_id: i64,
    params: QueryParams,
    offset: i64,
    limit: i64,
) -> Result<GroupedQueryResult, String> {
    AFile::get_collection_grouped_query_rows(collection_id, &params, offset, limit)
        .map_err(|e| format!("Error while getting grouped collection rows: {}", e))
}

#[tauri::command]
pub fn get_collection_group_file_ids(
    collection_id: i64,
    params: QueryParams,
    group_id: String,
) -> Result<Vec<i64>, String> {
    AFile::get_collection_group_file_ids(collection_id, &params, &group_id)
        .map_err(|e| format!("Error while getting collection group file ids: {}", e))
}

#[tauri::command]
pub fn get_collection_query_file_ids(
    collection_id: i64,
    params: QueryParams,
) -> Result<Vec<i64>, String> {
    AFile::get_collection_query_file_ids(collection_id, &params)
        .map_err(|e| format!("Error while getting collection query file ids: {}", e))
}

#[tauri::command]
pub async fn get_smart_query_count_and_sum(params: SmartQueryParams) -> Result<(i64, i64), String> {
    AFile::get_smart_query_count_and_sum(&params)
        .map_err(|e| format!("Error while getting smart query files count: {}", e))
}

#[tauri::command]
pub async fn get_smart_query_time_line(params: SmartQueryParams) -> Result<Vec<ATimeLine>, String> {
    AFile::get_smart_query_time_line(&params)
        .map_err(|e| format!("Error while getting smart query timeline: {}", e))
}

#[tauri::command]
pub async fn get_smart_query_files(
    params: SmartQueryParams,
    offset: i64,
    limit: i64,
) -> Result<Vec<AFile>, String> {
    AFile::get_smart_query_files(&params, offset, limit)
        .map_err(|e| format!("Error while getting smart query files: {}", e))
}

/// Get grouped render rows for a smart query.
/// The result includes group header rows, file item rows, group metadata, and row counts for virtual scrolling.
#[tauri::command]
pub async fn get_smart_grouped_query_rows(
    params: SmartQueryParams,
    offset: i64,
    limit: i64,
) -> Result<GroupedQueryResult, String> {
    AFile::get_smart_grouped_query_rows(&params, offset, limit)
        .map_err(|e| format!("Error while getting smart grouped query rows: {}", e))
}

/// Get all file ids in one group for a smart query.
/// Used by the group header checkbox so selecting a group is not limited to loaded rows.
#[tauri::command]
pub async fn get_smart_group_file_ids(
    params: SmartQueryParams,
    group_id: String,
) -> Result<Vec<i64>, String> {
    AFile::get_smart_group_file_ids(&params, &group_id)
        .map_err(|e| format!("Error while getting smart group file ids: {}", e))
}

/// Get all file ids in the current smart query.
/// Used by Select All to support large virtualized result sets without loading every file object.
#[tauri::command]
pub async fn get_smart_query_file_ids(params: SmartQueryParams) -> Result<Vec<i64>, String> {
    AFile::get_smart_query_file_ids(&params)
        .map_err(|e| format!("Error while getting smart query file ids: {}", e))
}

#[tauri::command]
pub async fn get_smart_query_file_position(
    params: SmartQueryParams,
    file_id: i64,
) -> Result<Option<i64>, String> {
    AFile::get_smart_query_file_position(&params, file_id)
        .map_err(|e| format!("Error while getting smart query file position: {}", e))
}

/// get all files from the folder
#[tauri::command]
pub fn get_folder_files(
    file_type: i64,
    sort_type: i64,
    sort_order: i64,
    folder_id: i64,
    folder_path: &str,
    from_db_only: Option<bool>,
) -> (Vec<AFile>, u32, u32) {
    t_utils::get_folder_files(
        file_type,
        sort_type,
        sort_order,
        folder_id,
        folder_path,
        from_db_only.unwrap_or(false),
    )
}

/// sync a single folder's mtime and DB records with the filesystem
#[tauri::command]
pub async fn sync_album_folder_mtimes(
    app_handle: tauri::AppHandle,
    album_id: i64,
    folder_id: i64,
    folder_path: String,
    group_raw_jpeg_pairs: bool,
) -> Result<crate::t_utils::FolderMtimeSyncResult, String> {
    let sync_app_handle = app_handle.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        crate::t_utils::sync_single_folder(
            &sync_app_handle,
            album_id,
            folder_id,
            &folder_path,
            group_raw_jpeg_pairs,
        )
    })
    .await
    .map_err(|e| format!("folder sync task failed: {}", e))??;
    if !result.folder_path_migrations.is_empty() {
        let _ = app_handle.emit(
            "album-folder-paths-migrated",
            &result.folder_path_migrations,
        );
    }
    Ok(result)
}

/// Refresh the subfolder tree below a folder without scanning its files.
#[tauri::command]
pub async fn refresh_album_subfolders(
    app_handle: tauri::AppHandle,
    album_id: i64,
    folder_path: String,
) -> Result<(), String> {
    let migrations = tauri::async_runtime::spawn_blocking(move || {
        t_utils::refresh_album_subfolders(album_id, &folder_path)
    })
    .await
    .map_err(|error| format!("Subfolder refresh task failed: {error}"))??;
    if !migrations.is_empty() {
        let _ = app_handle.emit("album-folder-paths-migrated", &migrations);
    }
    Ok(())
}

#[tauri::command]
pub fn is_directory_accessible(path: &str) -> bool {
    t_utils::directory_accessible(path)
}

/// get the thumbnail count of the folder
#[tauri::command]
pub fn get_folder_thumb_count(file_type: i64, folder_id: i64) -> i64 {
    AThumb::get_folder_thumb_count(file_type, folder_id).unwrap_or_default()
}

/// edit an image
#[tauri::command]
pub async fn edit_image(params: t_image::EditParams) -> Result<bool, String> {
    Ok(t_image::edit_image(params).await)
}

/// render a photo montage and save it
#[tauri::command]
pub async fn render_montage(params: t_montage::MontageParams) -> Result<Option<String>, String> {
    t_montage::render_montage(params).await
}

/// copy an edited image to clipboard
#[tauri::command]
pub async fn copy_edited_image(params: t_image::EditParams) -> Result<bool, String> {
    Ok(t_image::copy_edited_image_to_clipboard(params).await)
}

/// Copy up to 10 content items to the clipboard (a paired item has two files).
#[tauri::command]
pub async fn copy_images(
    app_handle: tauri::AppHandle,
    file_paths: Vec<String>,
) -> Result<usize, String> {
    t_image::copy_files_to_clipboard(&app_handle, file_paths).await
}

/// rename a file
#[tauri::command]
pub async fn rename_file(file_id: i64, file_path: String, new_name: String, library_id: Option<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
    let library=library_id.unwrap_or(t_config::current_library_id()?);
    with_current_library(&library,|| {
    crate::t_local_files::path(crate::t_local_files::perform(serde_json::json!({
        "action":"rename","file_id":file_id,"file_path":file_path,"name":new_name
    }))?)
    })
    }).await.map_err(|e|format!("本地文件任务中断: {e}"))?
}

/// move a file to dest folder
#[tauri::command]
pub async fn move_file(
    file_id: i64,
    file_path: String,
    new_folder_id: i64,
    new_folder_path: String,
    conflict_policy: String,
    library_id: Option<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
    let library=library_id.unwrap_or(t_config::current_library_id()?);
    with_current_library(&library,|| {
    crate::t_local_files::path(crate::t_local_files::perform(serde_json::json!({
        "action":"move","file_id":file_id,"file_path":file_path,
        "target_folder_id":new_folder_id,"target_path":new_folder_path,"policy":conflict_policy
    }))?)
    })
    }).await.map_err(|e|format!("本地文件任务中断: {e}"))?
}

/// move a file outside the library and remove its database record
#[tauri::command]
pub async fn move_file_outside_library(
    file_id: i64,
    file_path: String,
    new_folder_path: String,
    conflict_policy: String,
    library_id: Option<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
    let library=library_id.unwrap_or(t_config::current_library_id()?);
    with_current_library(&library,|| {
    crate::t_local_files::path(crate::t_local_files::perform(serde_json::json!({
        "action":"move_out","file_id":file_id,"file_path":file_path,
        "target_path":new_folder_path,"policy":conflict_policy
    }))?)
    })
    }).await.map_err(|e|format!("本地文件任务中断: {e}"))?
}

/// Copy/export using the same durable IO/catalog transaction as phone file tasks.
#[tauri::command]
pub async fn copy_file(file_path:String,new_folder_path:String,conflict_policy:String,
    library_id:Option<String>,group_raw_jpeg_pairs:Option<bool>)->Result<String,String>{
    tauri::async_runtime::spawn_blocking(move || {
        let library=library_id.unwrap_or(t_config::current_library_id()?);
        with_current_library(&library,|| crate::t_local_files::path(crate::t_copy_files::perform(
            &file_path,&new_folder_path,None,"copy",&conflict_policy,group_raw_jpeg_pairs.unwrap_or(false),None)?))
    }).await.map_err(|e|format!("本地复制任务中断: {e}"))?
}

/// Import a file and its confirmed media/sidecars into one native transaction.
#[tauri::command]
pub async fn import_file(file_path:String,folder_id:i64,folder_path:String,
    library_id:Option<String>,group_raw_jpeg_pairs:Option<bool>,import_batch_id:Option<String>)->Result<Option<AFile>,String>{
    tauri::async_runtime::spawn_blocking(move || {
        let library=library_id.unwrap_or(t_config::current_library_id()?);
        with_current_library(&library,|| crate::t_copy_files::import(&file_path,&folder_path,folder_id,
            group_raw_jpeg_pairs.unwrap_or(false),import_batch_id.as_deref()).map(Some))
    }).await.map_err(|e|format!("本地导入任务中断: {e}"))?
}

/// Import media from a folder and organize it below the album root by date.
#[tauri::command]
pub fn import_and_organize(
    app_handle: AppHandle,
    state: State<ImportCancellation>,
    album_id: i64,
    source_path: String,
    destination_path: String,
    layout: String,
    completed_paths: Vec<String>,
    library_id: Option<String>,
    group_raw_jpeg_pairs: Option<bool>,
    import_batch_id: Option<String>,
) -> Result<(), String> {
    let library_id = library_id.unwrap_or(t_config::current_library_id()?);
    let batch_id=import_batch_id.unwrap_or_else(||uuid::Uuid::new_v4().to_string());
    uuid::Uuid::parse_str(&batch_id).map_err(|_|"日期整理批次无效")?;
    {
        let mut import = state.0.lock().map_err(|_| "Import cancellation state is unavailable")?;
        if import.running {
            return Err("An import is already in progress".to_string());
        }
        import.cancelled = false;
        import.running = true;
        import.batch_id=Some(batch_id.clone());import.library_id=Some(library_id.clone());
    }
    let cancellation = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let completed=completed_paths.into_iter().collect::<HashSet<_>>();
        let cancelled=||cancellation.lock().map(|import|import.cancelled).unwrap_or(true);
        let mut report=|progress|{let _=app_handle.emit("import-organize-progress",progress);};
        let prepared=with_current_library(&library_id,||crate::t_organize_sources::prepare(&source_path,&destination_path,album_id,&layout,
            group_raw_jpeg_pairs.unwrap_or(false),&batch_id,&completed,&cancelled,&mut report));
        let result=match prepared{
            Ok(prepared)=>crate::t_organize_sources::execute(&app_handle,prepared,completed,&cancelled,&mut report),
            Err(error) if error=="organize_cancelled"||cancelled()=>Ok(serde_json::json!({"batchId":batch_id,"libraryId":library_id,"completedPaths":completed,"total":0,"imported":0,"skipped":0,"failed":0,"cancelled":true})),
            Err(error)=>Err(error),
        };
        if let Ok(mut import) = cancellation.lock() {
            import.running = false;
        }
        let payload = match result {
            Ok(result) => ImportOrganizeFinished { batch_id:batch_id.clone(),library_id:library_id.clone(),result: Some(result), error: None },
            Err(error) => ImportOrganizeFinished { batch_id:batch_id.clone(),library_id:library_id.clone(),result: None, error: Some(error) },
        };
        let _ = app_handle.emit("import-organize-finished", payload);
    });
    Ok(())
}

#[tauri::command]
pub async fn cancel_import_and_organize(app_handle:AppHandle,state: State<'_,ImportCancellation>,batch_id:String,library_id:String) -> Result<(), String> {
    {
        let mut state=state.0.lock().map_err(|_|"日期整理状态不可用")?;
        if state.running&&(state.batch_id.as_deref()!=Some(batch_id.as_str())||state.library_id.as_deref()!=Some(library_id.as_str())){return Err("日期整理已经切换，未取消其他任务".into());}
        state.cancelled=true;
    }
    tauri::async_runtime::spawn_blocking(move||crate::t_organize_sources::cancel(&app_handle,&batch_id,&library_id)).await.map_err(|e|e.to_string())?
}

/// import an image from a URL into a folder preserving the original file name when possible
#[tauri::command]
pub async fn import_url(
    url: &str,
    folder_id: i64,
    folder_path: String,
    library_id: Option<String>,
    group_raw_jpeg_pairs: Option<bool>,
) -> Result<Option<AFile>, String> {
    let library=library_id.unwrap_or(t_config::current_library_id()?);
    import_url_inner(url,folder_id,folder_path,library,group_raw_jpeg_pairs.unwrap_or(false)).await
}

/// Import an image from the macOS drag pasteboard (for browser-sourced drags
/// where Tauri cannot provide file paths).
#[tauri::command]
pub async fn import_from_drag(
    folder_id: i64,
    folder_path: String,
    library_id: Option<String>,
    group_raw_jpeg_pairs: Option<bool>,
) -> Result<Option<AFile>, String> {
    let library=library_id.unwrap_or(t_config::current_library_id()?);
    let url = crate::t_pasteboard::get_drag_image_url()
        .ok_or_else(|| "No image URL found in drag pasteboard".to_string())?;
    import_url_inner(&url,folder_id,folder_path,library,group_raw_jpeg_pairs.unwrap_or(false)).await
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DragPayload {
    pub file_paths: Vec<String>,
    pub url: Option<String>,
}

#[tauri::command]
pub fn get_drag_payload() -> DragPayload {
    DragPayload {
        file_paths: crate::t_pasteboard::get_drag_file_paths(),
        url: crate::t_pasteboard::get_drag_image_url(),
    }
}

async fn import_url_inner(
    url: &str,
    folder_id: i64,
    folder_path: String,
    library: String,
    group_raw: bool,
) -> Result<Option<AFile>, String> {
    let id=prepare_url_import(url,folder_id,folder_path,library.clone(),group_raw).await?;
    tauri::async_runtime::spawn_blocking(move ||with_current_library(&library,||
        crate::t_import_sources::finish(&id)?.into_iter().next().map(Some).ok_or("下载导入结果不可用".into())))
        .await.map_err(|e|format!("下载导入任务中断: {e}"))?
}

pub(crate) async fn prepare_url_import(
    url:&str,folder_id:i64,folder_path:String,library:String,group_raw:bool,
)->Result<String,String>{
    let response = reqwest::get(url)
        .await
        .map_err(|e| format!("Failed to download image: {}", e))?;

    // Reject HTTP error statuses
    let status = response.status();
    if !status.is_success() {
        return Err(format!(
            "Server returned {} {}",
            status.as_u16(),
            status.canonical_reason().unwrap_or("")
        ));
    }

    // Require a supported image content type — validate via the shared
    // MIME→extension table so the response form the importer can name.
    let mime = {
        let ct = response
            .headers()
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .ok_or_else(|| "Response missing Content-Type header".to_string())?;
        let m = ct.split(';').next().unwrap_or(ct).trim().to_string();
        t_utils::image_mime_to_ext(&m).ok_or_else(|| format!("Unsupported image format: {}", m))?;
        m
    };
    let original_name = response
        .headers()
        .get("content-disposition")
        .and_then(|value| value.to_str().ok())
        .and_then(filename_from_content_disposition)
        .or_else(|| filename_from_url(response.url().as_str()))
        .or_else(|| filename_from_url(url));

    let bytes = response
        .bytes()
        .await
        .map_err(|e| format!("Failed to read response: {}", e))?;

    tauri::async_runtime::spawn_blocking(move || {
        with_current_library(&library,||crate::t_import_sources::prepare_download(
            &bytes,&mime,original_name.as_deref(),folder_id,&folder_path,group_raw))
    }).await.map_err(|e|format!("下载导入任务中断: {e}"))?
}

fn filename_from_content_disposition(value: &str) -> Option<String> {
    for part in value.split(';') {
        if let Some((key, raw_value)) = part.trim().split_once('=') {
            if key.trim().eq_ignore_ascii_case("filename*") {
                let raw_value = raw_value.trim().trim_matches('"');
                let encoded = raw_value
                    .split_once("''")
                    .map_or(raw_value, |(_, value)| value);
                return clean_import_filename(&percent_decode_utf8(encoded));
            }
        }
    }

    for part in value.split(';') {
        if let Some((key, raw_value)) = part.trim().split_once('=') {
            if key.trim().eq_ignore_ascii_case("filename") {
                return clean_import_filename(raw_value.trim().trim_matches('"'));
            }
        }
    }

    None
}

fn filename_from_url(url: &str) -> Option<String> {
    let without_query = url.split('?').next().unwrap_or(url);
    let without_fragment = without_query.split('#').next().unwrap_or(without_query);
    let last_segment = without_fragment.trim_end_matches('/').rsplit('/').next()?;
    clean_import_filename(&percent_decode_utf8(last_segment))
}

fn clean_import_filename(name: &str) -> Option<String> {
    let normalized = name.replace('\\', "/");
    let filename = Path::new(&normalized)
        .file_name()
        .and_then(|item| item.to_str())?
        .trim();
    if filename.is_empty() || filename.contains('\0') {
        None
    } else {
        Some(filename.to_string())
    }
}

fn percent_decode_utf8(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut decoded = Vec::with_capacity(bytes.len());
    let mut index = 0;

    while index < bytes.len() {
        if bytes[index] == b'%' && index + 2 < bytes.len() {
            if let Ok(hex) = u8::from_str_radix(&value[index + 1..index + 3], 16) {
                decoded.push(hex);
                index += 3;
                continue;
            }
        }

        decoded.push(bytes[index]);
        index += 1;
    }

    String::from_utf8(decoded).unwrap_or_else(|_| value.to_string())
}

/// Import a file from raw bytes (used by DOM-based drag-drop on Windows
/// where Tauri native file paths are unavailable).
#[tauri::command]
pub async fn import_file_bytes(bytes:Vec<u8>,name:String,folder_id:i64,folder_path:String,
    library_id:Option<String>,group_raw_jpeg_pairs:Option<bool>)->Result<Option<AFile>,String>{
    let library=library_id.unwrap_or(t_config::current_library_id()?);
    tauri::async_runtime::spawn_blocking(move ||with_current_library(&library,||
        crate::t_import_sources::bytes(&bytes,&name,folder_id,&folder_path,group_raw_jpeg_pairs.unwrap_or(false)).map(Some)))
        .await.map_err(|e|format!("文件导入任务中断: {e}"))?
}

#[tauri::command]
pub async fn begin_import_sources(folder_id:i64,folder_path:String,library_id:Option<String>,group_raw_jpeg_pairs:Option<bool>)->Result<String,String>{
    let library=library_id.unwrap_or(t_config::current_library_id()?);
    tauri::async_runtime::spawn_blocking(move ||with_current_library(&library,||
        crate::t_import_sources::begin(folder_id,&folder_path,group_raw_jpeg_pairs.unwrap_or(false))))
        .await.map_err(|e|format!("导入暂存创建中断: {e}"))?
}
#[tauri::command]
pub async fn stage_import_source(batch_id:String,name:String,bytes:Vec<u8>,library_id:Option<String>,modified_at:Option<i64>)->Result<(),String>{
    let library=library_id.unwrap_or(t_config::current_library_id()?);
    tauri::async_runtime::spawn_blocking(move ||with_current_library(&library,||crate::t_import_sources::put_modified(&batch_id,&name,&bytes,modified_at)))
        .await.map_err(|e|format!("导入暂存写入中断: {e}"))?
}
#[tauri::command]
pub async fn finish_import_sources(batch_id:String,library_id:Option<String>)->Result<Vec<AFile>,String>{
    let library=library_id.unwrap_or(t_config::current_library_id()?);
    tauri::async_runtime::spawn_blocking(move ||with_current_library(&library,||crate::t_import_sources::finish(&batch_id)))
        .await.map_err(|e|format!("导入批次中断: {e}"))?
}

#[tauri::command]
pub async fn has_importable_clipboard(_app_handle: tauri::AppHandle) -> bool {
    #[cfg(target_os = "linux")]
    {
        let Ok(clipboard_data) = crate::t_pasteboard::get_clipboard_import_data(&_app_handle).await
        else {
            return false;
        };

        if clipboard_data.file_paths.iter().any(|path| {
            std::path::Path::new(path).is_file() && t_utils::get_file_type(path).is_some()
        }) {
            return true;
        }

        if clipboard_data.png.is_some() {
            return true;
        }
    }

    let Ok(mut clipboard) = arboard::Clipboard::new() else {
        return false;
    };

    if let Ok(file_paths) = clipboard.get().file_list() {
        if file_paths
            .iter()
            .any(|path| path.is_file() && path.to_str().and_then(t_utils::get_file_type).is_some())
        {
            return true;
        }
    }

    clipboard.get_image().is_ok()
}

/// Import copied image files while preserving their original format and
/// metadata. Fall back to a PNG only when the clipboard contains pixels
/// without a backing file, such as a screenshot.
#[tauri::command]
pub async fn import_clipboard(_app_handle:tauri::AppHandle,folder_id:i64,folder_path:String,
    library_id:Option<String>,group_raw_jpeg_pairs:Option<bool>)->Result<Vec<AFile>,String>{
    let library=library_id.unwrap_or(t_config::current_library_id()?);
    let input=clipboard_import_input(&_app_handle).await?;
    tauri::async_runtime::spawn_blocking(move ||with_current_library(&library,||match input {
        ClipboardImportInput::Files(paths)=>crate::t_import_sources::import_paths(&paths,folder_id,&folder_path,group_raw_jpeg_pairs.unwrap_or(false)),
        ClipboardImportInput::Png(bytes)=>crate::t_import_sources::bytes(&bytes,&format!("IMG_{}.png",chrono::Local::now().format("%Y%m%d_%H%M%S")),folder_id,&folder_path,false).map(|f|vec![f]),
    })).await.map_err(|e|format!("剪贴板导入任务中断: {e}"))?
}

enum ClipboardImportInput {Files(Vec<std::path::PathBuf>),Png(Vec<u8>)}
async fn clipboard_import_input(_app:&tauri::AppHandle)->Result<ClipboardImportInput,String>{
    #[cfg(target_os="linux")]
    {
        let data=crate::t_pasteboard::get_clipboard_import_data(_app).await?;
        if data.file_paths.iter().any(|p|Path::new(p).is_file()&&t_utils::get_file_type(p).is_some()){
            return Ok(ClipboardImportInput::Files(data.file_paths.into_iter().map(std::path::PathBuf::from).filter(|p|p.is_file()).collect()));
        }
        if let Some(png)=data.png{return Ok(ClipboardImportInput::Png(png));}
        if !data.file_paths.is_empty(){return Err("剪贴板中没有支持的照片或视频".into());}
    }
    let mut clipboard=arboard::Clipboard::new().map_err(|e|format!("无法打开剪贴板: {e}"))?;
    if let Ok(paths)=clipboard.get().file_list(){if !paths.is_empty(){
        return Ok(ClipboardImportInput::Files(paths.into_iter().filter(|p|p.is_file()).collect()));
    }}
    let pixels=clipboard.get_image().map_err(|e|format!("剪贴板中没有图片: {e}"))?;
    let width=u32::try_from(pixels.width).map_err(|_|"剪贴板图片过大")?;
    let height=u32::try_from(pixels.height).map_err(|_|"剪贴板图片过大")?;
    let rgba=image::RgbaImage::from_raw(width,height,pixels.bytes.into_owned()).ok_or("剪贴板像素无效")?;
    let mut bytes=Cursor::new(Vec::new());image::DynamicImage::ImageRgba8(rgba).write_to(&mut bytes,image::ImageFormat::Png).map_err(|e|e.to_string())?;
    Ok(ClipboardImportInput::Png(bytes.into_inner()))
}

/// delete a file
#[tauri::command]
pub fn delete_file(file_id: i64, file_path: &str, library_id: Option<String>) -> Result<BatchDeleteResult, String> {
    let library=library_id.unwrap_or(t_config::current_library_id()?);
    with_current_library(&library,||delete_file_group(file_id, file_path, false))
}

/// delete a file permanently
#[tauri::command]
pub async fn delete_file_permanently(
    file_id: i64,
    file_path: String,
    library_id: Option<String>,
) -> Result<BatchDeleteResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
    let library=library_id.unwrap_or(t_config::current_library_id()?);
    with_current_library(&library,||delete_file_group(file_id, &file_path, true))
    }).await.map_err(|e|format!("本地文件任务中断: {e}"))?
}

fn validate_catalog_file_target(file_id:i64,path:&str)->Result<(),String>{
    let files=AFile::get_files_by_ids(&[file_id])?;
    let expected=files.first().and_then(|file|file.file_path.as_deref()).ok_or("照片已不在当前图库，请刷新后重试")?;
    if !t_utils::paths_refer_to_same_item(Path::new(expected),Path::new(path)){return Err("照片路径或图库已变化，操作已取消".into());}
    Ok(())
}

fn delete_file_group(
    file_id: i64,
    file_path: &str,
    permanently: bool,
) -> Result<BatchDeleteResult, String> {
    validate_catalog_file_target(file_id,file_path)?;
    if permanently {
        let value=crate::t_local_files::perform(serde_json::json!({
            "action":"delete","file_id":file_id,"file_path":file_path
        }))?;
        let ids=serde_json::from_value::<Vec<i64>>(value["deleted_file_ids"].clone())
            .map_err(|_|"文件任务未返回有效的删除结果")?;
        return Ok(BatchDeleteResult{failed_count:0,deleted_file_ids:ids,trash_failed_file_ids:Vec::new()});
    }
    let mut ids=vec![file_id];
    ids.extend(AFile::live_photo_component_files(file_id)?.iter().filter_map(|component|component.id));
    AFile::set_trash_state(&ids,true)?;
    Ok(BatchDeleteResult{failed_count:0,deleted_file_ids:ids,trash_failed_file_ids:Vec::new()})
}

/// Remove a catalog record while retaining its original file.
#[tauri::command]
pub fn delete_db_file(file_id: i64, library_id: Option<String>) -> Result<usize, String> {
    let library=library_id.unwrap_or(t_config::current_library_id()?);
    with_current_library(&library,|| {
        let _file_operation=file_change_guard()?;
        AFile::delete(file_id).map_err(|e|format!("Error while deleting file from DB: {e}"))
    })
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchDeleteFile {
    pub file_id: i64,
    pub file_path: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchDeleteResult {
    pub deleted_file_ids: Vec<i64>,
    pub failed_count: usize,
    pub trash_failed_file_ids: Vec<i64>,
}

#[tauri::command]
pub async fn batch_delete_files(
    files: Vec<BatchDeleteFile>,
    permanently: bool,
    library_id: Option<String>,
) -> Result<BatchDeleteResult, String> {
    let library=library_id.unwrap_or(t_config::current_library_id()?);
    tauri::async_runtime::spawn_blocking(move || with_current_library(&library,||delete_files_grouped_inner(files, permanently)))
        .await
        .map_err(|e| format!("Failed to run batch delete: {}", e))?
}

/// Delete files together with their Live Photo and Apple sidecar components.
/// Kept synchronous so other backend workflows can share the same semantics.
pub(crate) fn delete_files_grouped(
    files: Vec<BatchDeleteFile>,
    permanently: bool,
) -> Result<BatchDeleteResult, String> {
    let library=t_config::current_library_id()?;
    with_current_library(&library,||delete_files_grouped_inner(files,permanently))
}

fn delete_files_grouped_inner(files:Vec<BatchDeleteFile>,permanently:bool)->Result<BatchDeleteResult,String>{
    if permanently {
        for file in &files {validate_catalog_file_target(file.file_id,&file.file_path)?;}
        let selected:HashSet<i64>=files.iter().map(|file|file.file_id).collect();
        let mut companions=HashSet::new();
        for file in &files {
            companions.extend(AFile::live_photo_component_files(file.file_id)?.into_iter()
                .filter_map(|component|component.id).filter(|id|selected.contains(id)));
        }
        let mut completed=HashSet::new();let mut failed_count=0;
        for file in &files {
            if companions.contains(&file.file_id) || completed.contains(&file.file_id) {continue;}
            match delete_file_group(file.file_id,&file.file_path,true) {
                Ok(result)=>completed.extend(result.deleted_file_ids),
                Err(error)=>{eprintln!("Durable delete did not finish: {error}");failed_count+=1;}
            }
        }
        let mut deleted_file_ids:Vec<i64>=completed.into_iter().collect();deleted_file_ids.sort_unstable();
        return Ok(BatchDeleteResult{deleted_file_ids,failed_count,trash_failed_file_ids:Vec::new()});
    }

    let mut ids=HashSet::new();
    for file in &files {
        validate_catalog_file_target(file.file_id,&file.file_path)?;
        ids.insert(file.file_id);
        ids.extend(AFile::live_photo_component_files(file.file_id)?.into_iter().filter_map(|component|component.id));
    }
    let ids=ids.into_iter().collect::<Vec<_>>();
    AFile::set_trash_state(&ids,true)?;
    Ok(BatchDeleteResult{failed_count:0,deleted_file_ids:ids,trash_failed_file_ids:Vec::new()})
}

#[tauri::command]
pub fn edit_file_comment(file_id: i64, comment: &str) -> Result<usize, String> {
    AFile::update_column(file_id, "comments", &comment)
        .map_err(|e| format!("Error while editing file comment: {}", e))
}

/// Remove unreferenced thumbnail cache files. When `library_id` is provided,
/// cleans that library's cache; otherwise falls back to the current library.
/// Runs on a blocking thread because it walks the cache directory and issues
/// many small `remove_file` calls — heavy IO must not block the main thread
/// (see project convention: async + spawn_blocking for heavy IO commands).
#[tauri::command]
pub async fn clean_unused_thumbnail_cache(library_id: Option<String>) -> Result<t_sqlite::ThumbnailCacheCleanupResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        AThumb::clean_unused_cache(library_id.as_deref())
    })
    .await
    .map_err(|e| format!("Failed to join clean thumbnail cache task: {}", e))?
}

/// get a file's thumb image, if not exist, create a new one
#[tauri::command]
pub async fn get_file_thumb(
    app_handle: tauri::AppHandle,
    file_id: i64,
    file_path: &str,
    file_type: i64,
    orientation: i32,
    thumbnail_size: u32,
    raw_display_options: RawDisplayOptions,
    force_regenerate: bool,
    thumbnail_seek_percent: Option<u8>,
    album_id: Option<i64>,
) -> Result<Option<AThumb>, String> {
    let album_id = match album_id.filter(|id| *id > 0) {
        Some(id) => id,
        None => AFile::get_file_info(file_id)
            .map_err(|e| format!("Error while getting file info for thumbnail: {}", e))?
            .and_then(|file| file.album_id)
            .unwrap_or(0),
    };
    if let Some(thumb) = AThumb::get_thumb_if_available(
        file_id,
        file_path,
        thumbnail_size,
        orientation,
        raw_display_options,
        force_regenerate,
        t_utils::album_accessible(album_id),
    )
    .map_err(|e| format!("Error while getting thumbnail: {}", e))?
    {
        return Ok(Some(thumb));
    }

    AThumb::schedule_background_generation_for_library(
        app_handle,
        file_id,
        file_path.to_string(),
        file_type,
        orientation,
        thumbnail_size,
        raw_display_options,
        album_id,
        force_regenerate,
        thumbnail_seek_percent,
    );

    Ok(None)
}

/// get a file's thumb image by id, if not exist, create a new one in background
#[tauri::command]
pub async fn get_file_thumb_by_id(
    app_handle: tauri::AppHandle,
    file_id: i64,
    thumbnail_size: u32,
    raw_display_options: RawDisplayOptions,
    force_regenerate: bool,
) -> Result<Option<AThumb>, String> {
    let Some(file) = AFile::get_file_info(file_id)
        .map_err(|e| format!("Error while getting file info for thumbnail: {}", e))?
    else {
        return Ok(None);
    };

    let Some(file_path) = file.file_path.clone() else {
        return Ok(None);
    };

    let file_type = file.file_type.unwrap_or(0);
    let orientation = file.e_orientation.unwrap_or(1) as i32;

    if let Some(thumb) = AThumb::get_thumb_if_available(
        file_id,
        &file_path,
        thumbnail_size,
        orientation,
        raw_display_options,
        force_regenerate,
        file.album_accessible,
    )
    .map_err(|e| format!("Error while getting thumbnail: {}", e))?
    {
        return Ok(Some(thumb));
    }

    AThumb::schedule_background_generation_for_library(
        app_handle,
        file_id,
        file_path,
        file_type,
        orientation,
        thumbnail_size,
        raw_display_options,
        file.album_id.unwrap_or(0),
        force_regenerate,
        None,
    );

    Ok(None)
}

/// get multiple thumbnails in one IPC call; missing thumbnails are generated in background
#[tauri::command]
pub async fn get_file_thumbs(
    app_handle: tauri::AppHandle,
    files: Vec<ThumbRequest>,
    thumbnail_size: u32,
    raw_display_options: RawDisplayOptions,
    force_regenerate: bool,
    trust_cached: bool,
) -> Result<Vec<Option<AThumb>>, String> {
    let mut thumbs = Vec::with_capacity(files.len());
    let file_ids: Vec<i64> = files
        .iter()
        .map(|request| request.file_id)
        .filter(|file_id| *file_id > 0)
        .collect();
    let mut fetched_thumbs = if force_regenerate {
        HashMap::new()
    } else {
        AThumb::fetch_many(&file_ids)
            .map_err(|e| format!("Error while fetching thumbnails: {}", e))?
    };

    for request in files {
        if request.file_id <= 0 {
            thumbs.push(None);
            continue;
        }

        let mut file_path = request.file_path;
        let mut file_type = request.file_type.unwrap_or(0);
        let mut orientation = request.orientation.unwrap_or(1);
        let mut album_id = request.album_id.unwrap_or(0);

        if file_path.is_none()
            || request.file_type.is_none()
            || request.orientation.is_none()
            || album_id <= 0
        {
            if let Some(file) = AFile::get_file_info(request.file_id)
                .map_err(|e| format!("Error while getting file info for thumbnail: {}", e))?
            {
                if file_path.is_none() {
                    file_path = file.file_path;
                }
                if request.file_type.is_none() {
                    file_type = file.file_type.unwrap_or(0);
                }
                if request.orientation.is_none() {
                    orientation = file.e_orientation.unwrap_or(1) as i32;
                }
                if album_id <= 0 {
                    album_id = file.album_id.unwrap_or(0);
                }
            }
        }

        let Some(file_path) = file_path else {
            thumbs.push(None);
            continue;
        };

        // Offline browsing, including a forced refresh, only reads local cache.
        if !t_utils::album_accessible(album_id) {
            let thumb = match fetched_thumbs.remove(&request.file_id) {
                Some(thumb) => Some(thumb),
                None => AThumb::fetch(request.file_id)
                    .map_err(|e| format!("Error while fetching offline thumbnail: {}", e))?,
            };
            thumbs.push(thumb);
            continue;
        }

        if let Some(fetched_thumb) = fetched_thumbs.remove(&request.file_id) {
            if let Some(thumb) = AThumb::resolve_fetched_thumb_if_available(
                fetched_thumb,
                &file_path,
                thumbnail_size,
                orientation,
                raw_display_options,
                force_regenerate,
                trust_cached,
                t_utils::album_accessible(album_id),
            )
            .map_err(|e| format!("Error while getting thumbnail: {}", e))?
            {
                thumbs.push(Some(thumb));
                continue;
            }
        }

        AThumb::schedule_background_generation_for_library(
            app_handle.clone(),
            request.file_id,
            file_path,
            file_type,
            orientation,
            thumbnail_size,
            raw_display_options,
            album_id,
            force_regenerate,
            None,
        );

        thumbs.push(None);
    }

    Ok(thumbs)
}

/// get a file's info
#[tauri::command]
pub fn get_file_info(file_id: i64) -> Result<Option<AFile>, String> {
    AFile::get_file_info(file_id).map_err(|e| format!("Error while getting file info: {}", e))
}

/// Extract the embedded MP4 from an Android Motion Photo into the cache and
/// return its path so the frontend can play it through the normal video
/// pipeline (`prepare_video`). Cached by file size + mtime so an edited file
/// invalidates its extracted copy.
#[tauri::command]
pub fn prepare_motion_photo_video(file_id: i64) -> Result<String, String> {
    let mut file = AFile::get_file_info(file_id)
        .map_err(|e| format!("Error while looking up file: {}", e))?
        .ok_or_else(|| "File not found in catalog".to_string())?;
    let file_path = file
        .file_path
        .clone()
        .filter(|p| !p.is_empty())
        .ok_or_else(|| "File has no cataloged path".to_string())?;
    if (crate::t_image::is_jpeg_path(&file_path) || crate::t_image::is_heic_path(&file_path))
        && (file.motion_photo_detector_version!=Some(2)
            || (file.motion_photo_offset.unwrap_or(0)>0 && (file.motion_photo_length.is_none() || file.motion_photo_source_sha256.is_none())))
    {
        let last_seen=file.last_scan_time.unwrap_or(0);
        AFile::refresh_motion_photo_detection(&mut file,&file_path,last_seen)
            .map_err(|e|format!("实况照片重检失败：{e}"))?;
    }
    if file.motion_photo_detector_version!=Some(2) {
        return Err("实况视频暂时无法确认，请刷新图库后重试".to_string());
    }
    let offset = file
        .motion_photo_offset
        .filter(|o| *o > 0)
        .and_then(|o|u64::try_from(o).ok())
        .ok_or_else(|| "此照片没有可确认的实况视频，请刷新图库后重试".to_string())?;
    let length=file.motion_photo_length.and_then(|n|u64::try_from(n).ok()).filter(|n|*n>0)
        .ok_or_else(||"实况视频边界尚未确认，请刷新图库后重试".to_string())?;
    let expected=file.motion_photo_source_sha256.as_deref()
        .filter(|s|s.len()==64 && s.bytes().all(|b|b.is_ascii_digit()||(b'a'..=b'f').contains(&b)))
        .ok_or_else(||"实况照片版本尚未确认，请刷新图库后重试".to_string())?;

    let mut source=fs::File::open(&file_path).map_err(|e|format!("原片不可用：{e}"))?;
    let identity=same_file::Handle::from_file(source.try_clone().map_err(|e|e.to_string())?).map_err(|e|e.to_string())?;
    let digest=crate::t_motion_detect::digest_open(&mut source).map_err(|e|format!("原片校验失败：{e}"))?;
    if digest!=expected || identity!=same_file::Handle::from_path(&file_path).map_err(|e|e.to_string())? {
        return Err("原片已变化，请刷新图库后重试".to_string());
    }
    let metadata = source.metadata().map_err(|e| format!("Failed to stat file: {}", e))?;
    let mtime_secs = metadata
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let library_id = t_config::load_app_config()?.current_library_id;
    let cache_dir = t_config::get_app_cache_dir()?
        .join(library_id)
        .join("motion");
    fs::create_dir_all(&cache_dir).map_err(|e| format!("Failed to create cache dir: {}", e))?;

    let version_prefix = format!("{}-{}-{}-", file_id, metadata.len(), mtime_secs);
    let cache_path = cache_dir.join(format!("{}v2-{}-{}-{}.mp4", version_prefix, offset,length,expected));
    if cache_path.exists() {
        return Ok(cache_path.to_string_lossy().into_owned());
    }
    extract_embedded_mp4(&mut source,Path::new(&file_path),offset,length,expected,&cache_path)?;
    evict_stale_motion_videos(&cache_dir, file_id, &cache_path);
    Ok(cache_path.to_string_lossy().into_owned())
}

/// Drop cache entries superseded by `keep` (an updated offset or an earlier
/// version of the same file) so the cache does not grow unbounded.
fn evict_stale_motion_videos(cache_dir: &Path, file_id: i64, keep: &Path) {
    let file_prefix = format!("{}-", file_id);
    let Ok(entries) = fs::read_dir(cache_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let stale = path != keep
            && path.file_name().is_some_and(|n| {
                let n = n.to_string_lossy();
                // Never touch in-progress `.part` temp files of concurrent
                // extractions.
                n.starts_with(&file_prefix) && n.ends_with(".mp4")
            });
        if stale {
            let _ = fs::remove_file(path);
        }
    }
}

fn extract_embedded_mp4(source: &mut fs::File, source_path:&Path, offset: u64, length:u64, expected:&str, dest: &Path) -> Result<(), String> {
    let temp_path = dest.with_extension(format!("mp4-{}.part", uuid::Uuid::new_v4()));
    let result = (|| {
        let mut dst = fs::File::create(&temp_path)
            .map_err(|e| format!("Failed to create cache file: {}", e))?;
        let identity=same_file::Handle::from_file(source.try_clone().map_err(|e|e.to_string())?).map_err(|e|e.to_string())?;
        use sha2::{Digest,Sha256};
        let mut digest=Sha256::new();
        crate::t_motion_extract::copy_segment_observed(source, &mut dst, offset, length,|chunk|digest.update(chunk))
            .map_err(|e| format!("Failed to extract embedded video: {}", e))?;
        if format!("{:x}",digest.finalize())!=expected {
            return Err("原片在准备实况视频时发生变化，请刷新图库".into());
        }
        if identity!=same_file::Handle::from_path(source_path).map_err(|e|e.to_string())? {
            return Err("原片在准备实况视频时发生变化，请刷新图库".into());
        }
        dst.sync_all()
            .map_err(|e| format!("Failed to finalize cache file: {}", e))?;
        match fs::rename(&temp_path, dest) {
            Ok(()) => Ok(()),
            // Another request may have completed the same cache entry first.
            Err(_) if dest.exists() => {
                let _ = fs::remove_file(&temp_path);
                Ok(())
            }
            Err(e) => Err(format!("Failed to publish cache file: {}", e)),
        }
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp_path);
    }
    result
}

/// update a file's info
#[tauri::command]
pub fn update_file_info(file_id: i64, file_path: &str) -> Result<Option<AFile>, String> {
    let now = chrono::Utc::now().timestamp_millis();
    AFile::update_file_info(file_id, file_path, now)
        .map_err(|e| format!("Error while updating file info: {}", e))
}

#[derive(serde::Serialize)]
pub struct FileRefreshResult {
    file: AFile,
    size_delta: i64,
    /// True when the file was left unread because it is an unchanged cloud-only file.
    skipped: bool,
}

/// Force a selected file refresh without accepting a stale frontend file path.
#[tauri::command]
pub async fn refresh_selected_file_info(library_id: String, file_id: i64) -> Result<Option<FileRefreshResult>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = FILE_REFRESH_LIBRARY_LOCK.read().map_err(|e| e.to_string())?;
        if t_config::current_library_id()? != library_id {
            return Err("Library changed".to_string());
        }
        let old = AFile::get_file_info(file_id)?.ok_or("File not found")?;
        let path = old.file_path.as_deref().ok_or("File path missing")?;
        // Reading a cloud-only file downloads it; if its size and date still
        // match the stored info, there is nothing new to read.
        if fs::metadata(path).is_ok_and(|m| {
            t_utils::is_cloud_only(&m)
                && m.len() as i64 == old.size
                && t_utils::systemtime_to_timestamp(m.modified().ok()) == old.modified_at
        }) {
            return Ok(Some(FileRefreshResult { file: old, size_delta: 0, skipped: true }));
        }
        let updated = AFile::update_file_info(file_id, path, chrono::Utc::now().timestamp_millis())?;
        if let Some(ref file) = updated {
            let content_changed = old.modified_at != file.modified_at || old.size != file.size;
            if content_changed || old.width != file.width || old.height != file.height
                || old.e_orientation != file.e_orientation {
                AThumb::delete(file_id)?;
            }
            if content_changed {
                AFile::update_column(file_id, "embeds", &Option::<Vec<u8>>::None)?;
            }
        }
        Ok(AFile::get_file_info(file_id)?.map(|file| FileRefreshResult {
            size_delta: file.size - old.size,
            file,
            skipped: false,
        }))
    }).await.map_err(|e| format!("File refresh task failed: {e}"))?
}

/// add or refresh a file in db and return the indexed file info
#[tauri::command]
pub fn add_file_to_db(folder_id: i64, file_path: &str) -> Result<Option<AFile>, String> {
    let file_type = t_utils::get_file_type(file_path)
        .ok_or_else(|| format!("Unsupported file type: {}", file_path))?;
    let now = chrono::Utc::now().timestamp_millis();
    let (file, _) = AFile::add_to_db(folder_id, file_path, file_type, now)?;
    Ok(Some(file))
}

/// check if file exists
#[tauri::command]
pub fn check_file_exists(file_path: &str) -> bool {
    Path::new(file_path).exists()
}

/// Check readability without decoding or modifying the original.
#[tauri::command]
pub async fn check_file_accessibility(file_path: String) -> bool {
    tauri::async_runtime::spawn_blocking(move || t_utils::file_accessible(&file_path))
        .await
        .unwrap_or(false)
}

/// set a file's rotate status
#[tauri::command]
pub fn set_file_rotate(file_id: i64, rotate: i32) -> Result<usize, String> {
    AFile::update_column(file_id, "rotate", &rotate)
        .map_err(|e| format!("Error while setting file rotate: {}", e))
}

/// get a file's has_tags status (true or false)
#[tauri::command]
pub fn get_file_has_tags(file_id: i64) -> Result<bool, String> {
    AFile::get_has_tags(file_id)
        .map_err(|e| format!("Error while getting file has_tags status: {}", e))
}

// favorite

/// get all favorite folders
#[tauri::command]
pub fn get_favorite_folders() -> Result<Vec<AFolder>, String> {
    AFolder::get_favorite_folders()
        .map_err(|e| format!("Error while getting favorite folders: {}", e))
}

/// get a folder's favorite status (true or false)
#[tauri::command]
pub fn get_folder_favorite(folder_path: &str) -> Result<bool, String> {
    let is_favorite_opt = AFolder::get_is_favorite(folder_path)
        .map_err(|e| format!("Error while getting folder favorite: {}", e))?;

    match is_favorite_opt {
        Some(val) => Ok(val),
        None => Ok(false), // Default to false if not found
    }
}

/// set a folder's favorite status (true or false)
#[tauri::command]
pub fn set_folder_favorite(folder_id: i64, is_favorite: bool) -> Result<usize, String> {
    AFolder::update_column(folder_id, "is_favorite", &is_favorite)
        .map_err(|e| format!("Error while setting folder favorite: {}", e))
}

/// get a folder's search exclusion status (true or false)
#[tauri::command]
pub fn get_folder_search_excluded(folder_path: &str) -> Result<bool, String> {
    let is_excluded_opt = AFolder::get_is_excluded_from_search(folder_path)
        .map_err(|e| format!("Error while getting folder search exclusion: {}", e))?;

    match is_excluded_opt {
        Some(is_excluded) => Ok(is_excluded),
        None => Ok(false),
    }
}

/// set a folder's search exclusion status (true or false)
#[tauri::command]
pub fn set_folder_search_excluded(
    album_id: i64,
    folder_path: &str,
    is_excluded: bool,
) -> Result<usize, String> {
    let folder = AFolder::add_to_db(album_id, folder_path)
        .map_err(|e| format!("Error while ensuring folder in DB: {}", e))?;
    let folder_id = folder
        .id
        .ok_or_else(|| "Folder was saved without an id".to_string())?;
    AFolder::update_column(folder_id, "is_excluded_from_search", &is_excluded)
        .map_err(|e| format!("Error while setting folder search exclusion: {}", e))
}

/// set a file's favorite status (true or false)
#[tauri::command]
pub fn set_file_favorite(file_id: i64, is_favorite: bool) -> Result<usize, String> {
    AFile::update_column(file_id, "is_favorite", &is_favorite)
        .map_err(|e| format!("Error while setting file favorite: {}", e))
}

/// Set a file's culling status (0: unreviewed, 1: pick, 2: reject).
#[tauri::command]
pub fn set_file_culling_flag(file_id: i64, culling_flag: i32) -> Result<usize, String> {
    let clamped = culling_flag.clamp(0, 2);
    AFile::update_column(file_id, "culling_flag", &clamped)
        .map_err(|e| format!("Error while setting file culling flag: {}", e))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchFileMetadataUpdate {
    pub file_ids: Vec<i64>,
    pub is_favorite: Option<bool>,
    pub rating: Option<i32>,
    pub culling_flag: Option<i32>,
    pub rotate_delta: Option<i32>,
    pub comment: Option<String>,
}

#[tauri::command]
pub fn batch_update_file_metadata(params: BatchFileMetadataUpdate) -> Result<usize, String> {
    AFile::batch_update_metadata(
        &params.file_ids,
        params.is_favorite,
        params.rating,
        params.culling_flag,
        params.rotate_delta,
        params.comment.as_deref(),
    )
    .map_err(|e| format!("Error while updating file metadata: {}", e))
}

// tag

#[tauri::command]
pub fn get_tag_group_name(id: i64) -> Result<String, String> {
    crate::t_tag_groups::get_name(id)
}

#[tauri::command]
pub fn get_tag_groups() -> Result<Vec<crate::t_tag_groups::TagGroup>, String> {
    crate::t_tag_groups::get_all()
}

#[tauri::command]
pub fn save_tag_group(id: Option<i64>, name: &str) -> Result<i64, String> {
    crate::t_tag_groups::save(id, name)
}

#[tauri::command]
pub fn reorder_tag_groups(ids: Vec<i64>) -> Result<(), String> {
    crate::t_tag_groups::reorder(&ids)
}

#[tauri::command]
pub fn delete_tag_group(id: i64) -> Result<(), String> {
    crate::t_tag_groups::delete(id)
}

#[tauri::command]
pub fn move_tags_to_group(tag_ids: Vec<i64>, group_id: i64) -> Result<(), String> {
    crate::t_tag_groups::move_tags(&tag_ids, group_id)
}

/// get all tags
#[tauri::command]
pub fn get_all_tags(sort: i64) -> Result<Vec<ATag>, String> {
    ATag::get_all(sort)
        .map_err(|e| format!("Error while getting all tags: {}", e))
}

#[tauri::command]
pub fn get_tag_counts() -> Result<HashMap<i64, i64>, String> {
    ATag::get_counts()
        .map_err(|e| format!("Error while getting tag counts: {}", e))
}

/// get tag name by id
#[tauri::command]
pub fn get_tag_name(tag_id: i64, include_group: Option<bool>) -> Result<String, String> {
    ATag::get_name(tag_id, include_group.unwrap_or(false)).map_err(|e| format!("Error while getting tag name: {}", e))
}

/// create a new tag
#[tauri::command]
pub fn create_tag(name: &str, group_id: Option<i64>) -> Result<ATag, String> {
    ATag::add(name, group_id).map_err(|e| format!("Error while creating tag: {}", e))
}

/// rename a tag
#[tauri::command]
pub fn rename_tag(tag_id: i64, new_name: &str) -> Result<usize, String> {
    ATag::rename(tag_id, new_name).map_err(|e| format!("Error while renaming tag: {}", e))
}

/// delete a tag
#[tauri::command]
pub fn delete_tag(tag_id: i64) -> Result<usize, String> {
    ATag::delete(tag_id).map_err(|e| format!("Error while deleting tag: {}", e))
}

/// get all tags for a specific file
#[tauri::command]
pub fn get_tags_for_file(file_id: i64) -> Result<Vec<ATag>, String> {
    ATag::get_tags_for_file(file_id)
        .map_err(|e| format!("Error while getting tags for file: {}", e))
}

/// add a tag to a file
#[tauri::command]
pub fn add_tag_to_file(file_id: i64, tag_id: i64) -> Result<(), String> {
    ATag::add_tag_to_file(file_id, tag_id)
        .map_err(|e| format!("Error while adding tag to file: {}", e))
}

/// remove a tag from a file
#[tauri::command]
pub fn remove_tag_from_file(file_id: i64, tag_id: i64) -> Result<usize, String> {
    ATag::remove_tag_from_file(file_id, tag_id)
        .map_err(|e| format!("Error while removing tag from file: {}", e))
}

#[tauri::command]
pub fn get_tag_selection_counts(file_ids: Vec<i64>) -> Result<Vec<ATagSelectionCount>, String> {
    ATag::get_selection_counts(&file_ids)
        .map_err(|e| format!("Error while getting tag selection counts: {}", e))
}

#[tauri::command]
pub fn apply_tags_to_files(
    file_ids: Vec<i64>,
    add_tag_ids: Vec<i64>,
    remove_tag_ids: Vec<i64>,
) -> Result<Vec<ATagFileState>, String> {
    ATag::apply_to_files(&file_ids, &add_tag_ids, &remove_tag_ids)
        .map_err(|e| format!("Error while applying tags to files: {}", e))
}

// calendar

/// get camera's taken dates
#[tauri::command]
pub fn get_taken_dates(sort: i64) -> Result<Vec<(String, i64)>, String> {
    AFile::get_taken_dates(sort)
        .map_err(|e| format!("Error while getting taken dates: {}", e))
}

// camera

/// get a file's camera make and model info
#[tauri::command]
pub fn get_camera_info(sort: i64) -> Result<Vec<ACamera>, String> {
    ACamera::get_from_db(sort).map_err(|e| format!("Error while getting camera info: {}", e))
}

/// get a file's lens make and model info
#[tauri::command]
pub fn get_lens_info(sort: i64) -> Result<Vec<ALens>, String> {
    ALens::get_from_db(sort).map_err(|e| format!("Error while getting lens info: {}", e))
}

// location

/// get a file's location info
#[tauri::command]
pub fn get_location_info(sort: i64) -> Result<Vec<ALocation>, String> {
    ALocation::get_from_db(sort).map_err(|e| format!("Error while getting location info: {}", e))
}

#[tauri::command]
pub fn get_gps_map_points(
    params: t_sqlite::QueryParams,
) -> Result<Vec<t_sqlite::AGpsMapPoint>, String> {
    t_sqlite::AGpsMapPoint::get_map_points_from_db(&params)
        .map_err(|e| format!("Error while getting GPS map points: {}", e))
}

// settings

/// get package info
#[tauri::command]
pub fn get_package_info() -> t_utils::PackageInfo {
    t_utils::PackageInfo::new(GIT_COMMIT_HASH)
}

/// get the build time
#[tauri::command]
pub fn get_build_time() -> u64 {
    BUILD_UNIX_TIME
}

/// get db file info
#[tauri::command]
pub fn get_storage_file_info() -> Result<t_utils::FileInfo, String> {
    // Get the database file path
    let db_file_path = t_storage::get_current_db_path()
        .map_err(|e| format!("Failed to get the database file path: {}", e))?;

    match t_utils::FileInfo::new(&db_file_path) {
        Ok(info) => Ok(info),
        Err(e) => Err(format!("Failed to get the database file size: {}", e)),
    }
}

// image search

/// check ai status
#[tauri::command]
pub fn check_ai_status(state: State<t_ai::AiState>) -> String {
    AFile::check_ai_status(&state)
}

#[tauri::command]
pub async fn get_image_search_model_status(
    app_handle: AppHandle,
) -> Result<t_ai::ImageSearchModelStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app_handle.state::<t_ai::AiState>();
        let ai_engine = state.0.lock().map_err(|e| e.to_string())?;
        Ok(ai_engine.model_status(&app_handle))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn set_image_search_model(
    app_handle: AppHandle,
    model: i64,
) -> Result<t_ai::ImageSearchModelStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::t_startup::ensure_ai(&app_handle, Some(model))?;
        let state = app_handle.state::<t_ai::AiState>();
        let ai_engine = state.0.lock().map_err(|e| e.to_string())?;
        Ok(ai_engine.model_status(&app_handle))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn download_multilingual_image_search_model(app_handle: AppHandle) -> Result<(), String> {
    t_ai::download_multilingual_text_model(app_handle).await
}

#[tauri::command]
pub async fn cancel_multilingual_image_search_model_download(
    app_handle: AppHandle,
) -> Result<(), String> {
    t_ai::cancel_multilingual_text_model_download(app_handle).await
}

/// generate embedding for a file
#[tauri::command]
pub async fn generate_embedding(
    app_handle: AppHandle,
    file_id: i64,
    library_id: Option<String>,
) -> Result<String, String> {
    let library_id = library_id.unwrap_or(t_config::current_library_id()?);
    tauri::async_runtime::spawn_blocking(move || {
        crate::t_startup::ensure_ai(&app_handle, None)?;
        with_current_library(&library_id, || {
            AFile::generate_embedding(&app_handle.state::<t_ai::AiState>(), file_id)
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

// search similar images
#[tauri::command]
pub async fn search_similar_images(
    app_handle: AppHandle,
    params: ImageSearchParams,
    library_id: Option<String>,
) -> Result<Vec<AFile>, String> {
    let library_id = library_id.unwrap_or(t_config::current_library_id()?);
    tauri::async_runtime::spawn_blocking(move || {
        crate::t_startup::ensure_ai(&app_handle, None)?;
        with_current_library(&library_id, || {
            AFile::search_similar_images(&app_handle.state::<t_ai::AiState>(), params)
                .map_err(|e| format!("Error while searching similar images: {}", e))
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn similar_start_scan(
    app_handle: tauri::AppHandle,
    state: State<t_similar::SimilarState>,
    scope_key: String,
    source_version: i64,
    similarity_threshold: f32,
    params: Option<QueryParams>,
    collection_id: Option<i64>,
    file_ids: Option<Vec<i64>>,
) -> Result<(), String> {
    t_similar::start_scan(
        app_handle,
        state,
        scope_key,
        source_version,
        similarity_threshold,
        params,
        collection_id,
        file_ids,
    )
}

#[tauri::command]
pub fn similar_get_scan_status(
    state: State<t_similar::SimilarState>,
) -> t_similar::SimilarScanStatus {
    t_similar::get_status(state)
}

#[tauri::command]
pub fn similar_cancel_scan(state: State<t_similar::SimilarState>) {
    t_similar::cancel_scan(state)
}

#[tauri::command]
pub fn similar_get_eligible_count(
    params: Option<QueryParams>,
    collection_id: Option<i64>,
    file_ids: Option<Vec<i64>>,
) -> Result<u64, String> {
    t_similar::eligible_count(params, collection_id, file_ids)
}

#[tauri::command]
pub fn similar_list_groups(scope_key: String, limit: i64, offset: i64) -> Result<serde_json::Value, String> {
    t_similar::list_groups(&scope_key, limit, offset)
}

#[tauri::command]
pub fn similar_get_overview(scope_key: String) -> Result<serde_json::Value, String> {
    t_similar::get_overview(&scope_key)
}

#[tauri::command]
pub fn similar_get_group(group_id: i64, scope_key: String) -> Result<serde_json::Value, String> {
    t_similar::get_group(group_id, &scope_key)
}

#[tauri::command]
pub fn similar_set_keep(group_id: i64, file_id: i64, scope_key: String) -> Result<(), String> {
    t_similar::set_keep(group_id, file_id, &scope_key)
}

#[tauri::command]
pub fn similar_has_scan(scope_key: String) -> Result<bool, String> {
    t_similar::has_scan(&scope_key)
}

// face recognition

/// index faces for all images in the current library
#[tauri::command]
pub fn index_faces(
    app_handle: tauri::AppHandle,
    state: State<t_face::FaceState>,
    cancel_state: State<t_face::FaceIndexCancellation>,
    status_state: State<t_face::FaceIndexingStatus>,
    progress_state: State<t_face::FaceIndexProgressState>,
    cluster_epsilon: Option<f32>,
) -> Result<(), String> {
    t_face::run_face_indexing(
        app_handle,
        (*state).clone(),
        (*cancel_state).clone(),
        (*status_state).clone(),
        (*progress_state).clone(),
        cluster_epsilon,
    )
}

/// get face indexing stats
#[tauri::command]
pub fn get_face_stats() -> Result<t_face::FaceStats, String> {
    let (total, processed, unprocessed, faces) = t_sqlite::Face::get_stats_full()
        .map_err(|e| format!("Error while getting face stats: {}", e))?;

    Ok(t_face::FaceStats {
        total,
        processed,
        unprocessed,
        faces,
    })
}

/// cancel face indexing
#[tauri::command]
pub fn cancel_face_index(state: State<t_face::FaceIndexCancellation>) -> Result<(), String> {
    *state.0.lock().unwrap() = true;

    Ok(())
}

/// reset all faces (delete all faces and persons)
#[tauri::command]
pub fn reset_faces() -> Result<(), String> {
    t_sqlite::Face::reset_all().map_err(|e| format!("Error while resetting faces: {}", e))
}

/// check if face indexing is running, return (is_running, progress)
#[tauri::command]
pub fn is_face_indexing(
    status_state: State<t_face::FaceIndexingStatus>,
    progress_state: State<t_face::FaceIndexProgressState>,
) -> Result<(bool, Option<t_face::FaceIndexProgress>), String> {
    let is_running = *status_state.0.lock().unwrap();
    let progress = if is_running {
        Some(progress_state.0.lock().unwrap().clone())
    } else {
        None
    };
    Ok((is_running, progress))
}

/// get all persons with face counts
#[tauri::command]
pub fn get_persons(sort: i64) -> Result<Vec<Person>, String> {
    Person::get_all(sort).map_err(|e| format!("Error while getting persons: {}", e))
}

/// Get a page of persons with face counts.
#[tauri::command]
pub fn get_persons_page(request: PersonPageRequest) -> Result<PersonPage, String> {
    Person::get_page(&request)
        .map_err(|e| format!("Error while getting persons page: {}", e))
}

/// rename a person
#[tauri::command]
pub fn rename_person(person_id: i64, name: String) -> Result<usize, String> {
    Person::rename(person_id, &name).map_err(|e| format!("Error while renaming person: {}", e))
}

/// delete a person
#[tauri::command]
pub fn delete_person(person_id: i64) -> Result<usize, String> {
    Person::delete(person_id).map_err(|e| format!("Error while deleting person: {}", e))
}

/// get faces for a file
#[tauri::command]
pub fn get_faces_for_file(file_id: i64) -> Result<Vec<t_sqlite::Face>, String> {
    t_sqlite::Face::get_for_file(file_id)
        .map_err(|e| format!("Error while getting faces for file: {}", e))
}

/// Get a single person's face thumbnail (Base64 encoded).
#[tauri::command]
pub fn get_person_thumbnail(person_id: i64) -> Result<Option<String>, String> {
    t_sqlite::Person::get_thumbnail(person_id)
        .map_err(|e| format!("Error while getting person thumbnail: {}", e))
}

// ----------------------------------------------------------------------------
// Deduplication Commands
// ----------------------------------------------------------------------------

#[tauri::command]
pub fn dedup_start_scan(
    app_handle: tauri::AppHandle,
    state: tauri::State<'_, crate::t_dedup::DedupState>,
    params: Option<crate::t_sqlite::QueryParams>,
    collection_id: Option<i64>,
    file_ids: Option<Vec<i64>>,
) -> Result<(), String> {
    crate::t_dedup::start_scan(app_handle, state, params, collection_id, file_ids)
}

#[tauri::command]
pub fn dedup_get_scan_status(
    state: tauri::State<'_, crate::t_dedup::DedupState>,
) -> Result<crate::t_dedup::DedupScanStatus, String> {
    let mut status = state.status.lock().unwrap().clone();
    status.is_scanning = state.is_scanning.load(std::sync::atomic::Ordering::SeqCst);
    Ok(status.clone())
}

#[tauri::command]
pub fn dedup_cancel_scan(
    state: tauri::State<'_, crate::t_dedup::DedupState>,
) -> Result<(), String> {
    state
        .cancel_flag
        .store(true, std::sync::atomic::Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
pub fn dedup_list_groups(
    page: u32,
    page_size: u32,
    sort_by: String, // E.g., "size_desc", "count_desc"
    filter: String,  // E.g., "all", "unreviewed"
) -> Result<Vec<crate::t_dedup::DedupGroup>, String> {
    crate::t_dedup::list_groups(page, page_size, &sort_by, &filter)
}

#[tauri::command]
pub fn dedup_get_overview() -> Result<crate::t_dedup::DedupOverview, String> {
    crate::t_dedup::get_overview()
}

#[tauri::command]
pub fn dedup_set_keep(group_id: i64, file_id: i64) -> Result<(), String> {
    crate::t_dedup::set_keep(group_id, file_id)
}

#[tauri::command]
pub async fn dedup_delete(
    request: crate::t_dedup::DedupDeleteRequest,
) -> Result<crate::t_dedup::DedupDeleteResult, String> {
    tauri::async_runtime::spawn_blocking(move || crate::t_dedup::delete(request))
        .await
        .map_err(|e| format!("Failed to run dedup delete: {}", e))?
}

// ----------------------------------------------------------------------------
// Backup / Restore Commands
// ----------------------------------------------------------------------------

#[tauri::command]
pub fn get_db_storage_info() -> Result<Vec<t_storage::DbStorageInfo>, String> {
    t_storage::get_db_storage_info()
}

#[tauri::command]
pub fn backup_databases(
    library_ids: Vec<String>,
    dest_path: String,
) -> Result<t_storage::BackupResult, String> {
    t_storage::backup_databases(&library_ids, &dest_path)
}

#[tauri::command]
pub fn parse_backup_file(path: String) -> Result<t_storage::BackupMetaData, String> {
    t_storage::parse_backup_file(&path)
}

#[tauri::command]
pub fn restore_databases(
    backup_path: String,
    selections: Vec<t_storage::RestoreSelection>,
) -> Result<t_storage::RestoreResult, String> {
    t_storage::restore_databases(&backup_path, &selections)
}

#[cfg(test)]
mod raw_display_library_tests {
    use super::with_library_context;
    use std::sync::{Arc, Mutex, RwLock, TryLockError, mpsc};

    #[test]
    fn raw_display_rejects_queued_work_after_library_switch() {
        let lock = RwLock::new(());
        let mut ran = false;
        let result = with_library_context(&lock, "library-a", || Ok("library-b".into()), || {
            ran = true;
            Ok(())
        });
        assert_eq!(result.unwrap_err(), "Library changed");
        assert!(!ran, "stale requests must not read or write the new database");
    }

    #[test]
    fn raw_display_allows_concurrent_readers_while_blocking_switches() {
        let lock = Arc::new(RwLock::new(()));
        let (started_tx, started_rx) = mpsc::channel();
        let mut releases = Vec::new();
        let mut workers = Vec::new();
        for _ in 0..4 {
            let lock = lock.clone();
            let started = started_tx.clone();
            let (release_tx, release_rx) = mpsc::channel();
            releases.push(release_tx);
            workers.push(std::thread::spawn(move || {
                with_library_context(&lock, "library-a", || Ok("library-a".into()), || {
                    started.send(()).unwrap();
                    release_rx.recv().unwrap();
                    Ok(())
                })
            }));
        }
        let concurrent = (0..4).all(|_| started_rx.recv_timeout(std::time::Duration::from_secs(2)).is_ok());
        let switch_blocked = matches!(lock.try_write(), Err(TryLockError::WouldBlock));
        for release in releases { release.send(()).unwrap(); }
        for worker in workers { worker.join().unwrap().unwrap(); }
        assert!(concurrent, "all four readers must enter before decoding completes");
        assert!(switch_blocked, "switches must wait until cache writes complete");
        assert!(lock.try_write().is_ok());
    }

    #[test]
    fn raw_display_keeps_library_locked_through_cache_write() {
        let lock = Arc::new(RwLock::new(()));
        let current = Arc::new(Mutex::new("library-a".to_string()));
        let (started_tx, started_rx) = mpsc::channel();
        let (release_tx, release_rx) = mpsc::channel();
        let worker_lock = lock.clone();
        let worker_current = current.clone();
        let worker = std::thread::spawn(move || {
            with_library_context(&worker_lock, "library-a", || Ok(worker_current.lock().unwrap().clone()), || {
                started_tx.send(()).unwrap();
                release_rx.recv().unwrap();
                assert_eq!(*worker_current.lock().unwrap(), "library-a");
                Ok(())
            })
        });
        started_rx.recv().unwrap();
        assert!(matches!(lock.try_write(), Err(TryLockError::WouldBlock)));
        release_tx.send(()).unwrap();
        worker.join().unwrap().unwrap();
        let guard = lock.write().unwrap();
        *current.lock().unwrap() = "library-b".into();
        drop(guard);
        assert!(with_library_context(&lock, "library-a", || Ok(current.lock().unwrap().clone()), || Ok(())).is_err());
    }
}

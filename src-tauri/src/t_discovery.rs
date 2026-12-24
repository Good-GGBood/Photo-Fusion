// SPDX-License-Identifier: GPL-3.0-or-later
//! Read-only disk discovery followed by an explicit, library-scoped import.
use crate::{t_cmds, t_sqlite::Album, t_utils};
use serde::{Deserialize, Serialize};
use std::{collections::{HashMap, HashSet}, path::{Path, PathBuf}, sync::{Arc, Mutex, atomic::{AtomicBool, Ordering}}, time::{Duration, Instant}};
use tauri::State;
mod walker;
mod roots;
mod chat;
use walker::scan;

const MAX_FOLDERS: usize = 100_000;
const MAX_MEDIA: usize = 1_000_000;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchRoot { path: String, label: String, kind: String }

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchOptions {
    roots: Vec<String>,
    include_videos: bool,
    skip_hidden: bool,
    skip_system: bool,
    min_bytes: u64,
    #[serde(default)]
    chat: Option<chat::Options>,
    #[serde(skip)]
    chat_locations: chat::Locations,
}
impl Default for SearchOptions {
    fn default() -> Self { Self { roots: Vec::new(), include_videos: true, skip_hidden: false, skip_system: true, min_bytes: 0, chat: None, chat_locations: Default::default() } }
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FoundFolder {
    path: String, images: u64, raw: u64, videos: u64, bytes: u64,
    source: Option<chat::Source>,
    samples: Vec<String>, preview_ids: Vec<usize>, coverage: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FoundMedia {
    id: usize, path: String, folder: String, name: String, file_type: u8, bytes: u64,
    coverage: Option<String>,
    source: Option<chat::Source>,
    #[serde(skip_serializing)]
    modified: u128,
}
#[derive(Serialize)]
pub struct MediaPage { media: Vec<FoundMedia>, total: usize }

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchProgress {
    job_id: String, phase: String, visited: u64, matched: u64, folder_count: usize,
    skipped: u64, current_path: String, errors: Vec<String>, limited: bool,
    chat: Option<chat::Options>, chat_counts: chat::Counts,
    filtered: u64, unreadable: u64, elapsed_ms: u64,
    roots: Vec<String>,
}
struct SearchJob {
    library_id: String, progress: SearchProgress, folders: Vec<FoundFolder>, media: Vec<FoundMedia>,
    cancel: Arc<AtomicBool>, importing: bool,
}
#[derive(Clone, Default)]
pub struct DiscoveryState(Arc<Mutex<Option<SearchJob>>>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchPage { progress: SearchProgress, folders: Vec<FoundFolder>, total: usize }

fn path_key(path: &Path) -> String {
    let value = path.to_string_lossy().replace('\\', "/");
    let value = if let Some(unc) = value.strip_prefix("//?/UNC/") { format!("//{unc}") }
        else { value.strip_prefix("//?/").unwrap_or(&value).to_string() };
    let value = value.trim_end_matches('/');
    if cfg!(windows) { value.to_lowercase() } else { value.to_string() }
}
fn display_path(path: &Path) -> String {
    let value = path.to_string_lossy();
    if let Some(unc) = value.strip_prefix(r"\\?\UNC\") { return format!(r"\\{}", unc); }
    value.strip_prefix(r"\\?\").unwrap_or(&value).to_string()
}
fn contains_path(parent: &str, child: &str) -> bool {
    child == parent || child.strip_prefix(parent).is_some_and(|tail| tail.starts_with('/'))
}
fn minimal_paths(paths: Vec<PathBuf>) -> Vec<PathBuf> {
    let mut keyed: Vec<_> = paths.into_iter().map(|path| (path_key(&path), path)).collect();
    keyed.sort_by(|a, b| a.0.len().cmp(&b.0.len()).then(a.0.cmp(&b.0)));
    let mut result: Vec<(String, PathBuf)> = Vec::new();
    for (key, path) in keyed {
        if !result.iter().any(|(parent, _)| contains_path(parent, &key)) { result.push((key, path)); }
    }
    result.into_iter().map(|(_, path)| path).collect()
}

#[tauri::command]
pub async fn discovery_roots() -> Result<Vec<SearchRoot>, String> {
    tauri::async_runtime::spawn_blocking(roots::collect).await.map_err(|error| error.to_string())
}

fn modified_time(metadata: &std::fs::Metadata) -> u128 {
    metadata.modified().ok().and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok()).map(|time| time.as_nanos()).unwrap_or(0)
}

fn prepare_roots(paths: &[String]) -> (Vec<PathBuf>, Vec<String>) {
    let mut roots = Vec::new(); let mut errors = Vec::new(); let mut seen = HashSet::new();
    for path in paths {
        match std::fs::canonicalize(path) {
            Ok(resolved) if resolved.is_dir() => {
                // Keep explicitly selected nested roots: they may be mount points or junction targets.
                if seen.insert(path_key(&resolved)) { roots.push(resolved); }
            }
            Ok(_) => errors.push(format!("{path}：不是文件夹或磁盘")),
            Err(error) => errors.push(format!("{path}：无法读取（{error}）")),
        }
    }
    (roots, errors)
}

#[tauri::command]
pub async fn discovery_start(state: State<'_, DiscoveryState>, library_id: String, options: SearchOptions) -> Result<String, String> {
    if options.chat.is_some() && !options.roots.is_empty() {
        return Err("聊天图片和磁盘搜索请选择一种范围。".into());
    }
    if options.chat.is_none() && (options.roots.is_empty() || options.roots.len() > 32) { return Err("请选择 1–32 个搜索位置。".into()); }
    let store = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        // A disconnected drive must not abort the remaining selected drives.
        let mut options = options;
        let (roots, root_errors) = if let Some(chat) = &options.chat {
            options.chat_locations = chat::locate(chat)?;
            let mut roots: Vec<_> = options.chat_locations.keys().cloned().collect();
            roots.sort();
            (roots, Vec::new())
        } else {
            prepare_roots(&options.roots)
        };
        if roots.is_empty() { return Err(format!("没有可读取的搜索位置：{}", root_errors.join("；"))); }
        let id = uuid::Uuid::new_v4().to_string();
        let cancel = Arc::new(AtomicBool::new(false));
        t_cmds::with_current_library(&library_id, || {
            let mut guard = store.0.lock().map_err(|e| e.to_string())?;
            if guard.as_ref().is_some_and(|job| job.progress.phase == "searching" || job.importing) {
                return Err("请先停止当前搜索或等待加入图库完成。".into());
            }
            *guard = Some(SearchJob { library_id: library_id.clone(), progress: SearchProgress {
                job_id: id.clone(), phase: "searching".into(), chat: options.chat.clone(), ..Default::default()
            }, folders: Vec::new(), media: Vec::new(), cancel: cancel.clone(), importing: false });
            Ok(())
        })?;
        let worker_id = id.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let mut folder_positions = HashMap::new();
            let mut publish = |progress: &SearchProgress, folders: &[FoundFolder], media: &[FoundMedia]| {
                if let Ok(mut guard) = store.0.lock() {
                    if let Some(job) = guard.as_mut().filter(|job| job.progress.job_id == worker_id) {
                        job.progress = progress.clone(); job.progress.job_id = worker_id.clone();
                        job.progress.skipped += root_errors.len() as u64;
                        job.progress.unreadable += root_errors.len() as u64;
                        job.progress.errors.extend(root_errors.iter().take(10).cloned());
                        job.progress.errors.truncate(10);
                        for folder in folders {
                            let index = *folder_positions.entry(folder.path.clone()).or_insert_with(|| {
                                let index = job.folders.len(); job.folders.push(folder.clone()); index
                            });
                            job.folders[index] = folder.clone();
                        }
                        job.media.extend_from_slice(media);
                    }
                }
            };
            scan(&options, &roots, &cancel, &mut publish);
        });
        Ok(id)
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn discovery_status(state: State<'_, DiscoveryState>, library_id: String, query: String, offset: usize, limit: usize) -> Result<Option<SearchPage>, String> {
    if limit == 0 || limit > 200 || query.len() > 4000 { return Err("搜索分页参数无效。".into()); }
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || t_cmds::with_current_library(&library_id, || {
        let albums = Album::get_all_albums()?;
        let existing: Vec<_> = albums.iter().map(|album| path_key(Path::new(&album.path))).collect();
        let guard = state.0.lock().map_err(|e| e.to_string())?;
        let Some(job) = guard.as_ref().filter(|job| job.library_id == library_id) else { return Ok(None); };
        let query = query.trim().to_lowercase();
        let matches: Vec<_> = job.folders.iter().filter(|folder| query.is_empty() || folder.path.to_lowercase().contains(&query)).collect();
        let folders = matches.iter().skip(offset).take(limit).map(|folder| {
            let mut folder = (**folder).clone();
            let key = path_key(Path::new(&folder.path));
            folder.coverage = if existing.iter().any(|parent| contains_path(parent, &key)) { Some("managed".into()) }
                else if existing.iter().any(|child| contains_path(&key, child)) { Some("overlap".into()) } else { None };
            folder
        }).collect();
        Ok(Some(SearchPage { progress: job.progress.clone(), folders, total: matches.len() }))
    })).await.map_err(|error| error.to_string())?
}

fn media_page(job: &SearchJob, query: &str, offset: usize, limit: usize, existing: &[String]) -> MediaPage {
    let query = query.trim().to_lowercase();
    let mut media = Vec::new(); let mut total = 0;
    for item in &job.media {
        if !query.is_empty() && !item.path.to_lowercase().contains(&query) { continue; }
        total += 1;
        if total <= offset || media.len() >= limit { continue; }
        let mut item = item.clone();
        let key = path_key(Path::new(&item.folder));
        item.coverage = if existing.iter().any(|parent| contains_path(parent, &key)) { Some("managed".into()) }
            else if existing.iter().any(|child| contains_path(&key, child)) { Some("overlap".into()) } else { None };
        media.push(item);
    }
    MediaPage { media, total }
}

#[tauri::command]
pub async fn discovery_media(state: State<'_, DiscoveryState>, library_id: String, job_id: String, query: String, offset: usize, limit: usize) -> Result<MediaPage, String> {
    if limit == 0 || limit > 200 || query.len() > 4000 { return Err("照片分页参数无效。".into()); }
    let state = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || t_cmds::with_current_library(&library_id, || {
        let existing: Vec<_> = Album::get_all_albums()?.iter().map(|album| path_key(Path::new(&album.path))).collect();
        let guard = state.0.lock().map_err(|e| e.to_string())?;
        let job = guard.as_ref().filter(|job| job.library_id == library_id && job.progress.job_id == job_id)
            .ok_or("搜索结果已过期，请重新搜索。")?;
        Ok(media_page(job, &query, offset, limit, &existing))
    })).await.map_err(|error| error.to_string())?
}

fn resolve_media(store: &DiscoveryState, library_id: &str, job_id: &str, id: usize) -> Result<FoundMedia, String> {
    let item = {
        let guard = store.0.lock().map_err(|e| e.to_string())?;
        let job = guard.as_ref().filter(|job| job.library_id == library_id && job.progress.job_id == job_id)
            .ok_or("搜索结果已过期，请重新搜索。")?;
        job.media.get(id.checked_sub(1).ok_or("无效照片编号")?).cloned().ok_or("照片不在搜索结果中")?
    };
    // No arbitrary path input or directory-wide asset permission is needed to view a search result.
    let resolved = std::fs::canonicalize(&item.path).map_err(|_| "照片已移动或磁盘已断开")?;
    let metadata = std::fs::metadata(&resolved).map_err(|e| e.to_string())?;
    if path_key(&resolved) != path_key(Path::new(&item.path)) || !metadata.is_file() || metadata.len() != item.bytes || modified_time(&metadata) != item.modified {
        return Err("照片位置或内容已改变，请重新搜索。".into());
    }
    Ok(item)
}

async fn render_media(item: FoundMedia, preview: bool) -> Result<Vec<u8>, String> {
    let size = if preview { 4096 } else { 320 };
    tauri::async_runtime::spawn_blocking(move || {
        let path = &item.path;
        let data = match item.file_type {
            2 => crate::t_video::get_video_thumbnail_sync(path, size, None, None)?,
            3 => crate::t_libraw::get_raw_thumbnail(path, size, crate::t_raw_display::RawDisplayOptions::default())?,
            _ => crate::t_image::get_image_thumbnail(path, crate::t_image::get_image_orientation(path), size)?,
        };
        data.ok_or_else(|| "此文件暂时无法生成预览".into())
    }).await.map_err(|e| e.to_string())?
}

/// Bounded decode concurrency keeps a page of large originals from exhausting memory.
pub async fn media_bytes(store: DiscoveryState, library_id: String, job_id: String, id: usize, preview: bool) -> Result<Vec<u8>, String> {
    static DECODERS: once_cell::sync::Lazy<tokio::sync::Semaphore> = once_cell::sync::Lazy::new(|| tokio::sync::Semaphore::new(2));
    let _permit = DECODERS.acquire().await.map_err(|e| e.to_string())?;
    let item = tauri::async_runtime::spawn_blocking(move || {
        t_cmds::with_current_library(&library_id, || resolve_media(&store, &library_id, &job_id, id))
    }).await.map_err(|e| e.to_string())??;
    render_media(item, preview).await
}

#[tauri::command]
pub fn discovery_cancel(state: State<DiscoveryState>, job_id: String) -> Result<(), String> {
    let guard = state.0.lock().map_err(|e| e.to_string())?;
    if let Some(job) = guard.as_ref().filter(|job| job.progress.job_id == job_id) { job.cancel.store(true, Ordering::Relaxed); }
    Ok(())
}

#[derive(Serialize)]
pub struct ImportResult { albums: Vec<Album>, skipped: Vec<String> }

pub(crate) fn import_paths(library_id: &str, paths: Vec<PathBuf>, mut authorize: impl FnMut(&str) -> Result<(), String>) -> Result<ImportResult, String> {
    t_cmds::with_current_library(library_id, || {
        let mut existing: Vec<_> = Album::get_all_albums()?.iter().map(|album| path_key(Path::new(&album.path))).collect();
        let mut result = ImportResult { albums: Vec::new(), skipped: Vec::new() };
        for path in minimal_paths(paths) {
            let key = path_key(&path);
            if existing.iter().any(|other| contains_path(other, &key) || contains_path(&key, other)) {
                result.skipped.push(format!("{}：已在图库中，或与已有相册范围重叠", path.display())); continue;
            }
            let path_string = display_path(&path);
            match authorize(&path_string).and_then(|()| Album::add_album_to_db(&path_string)) {
                Ok(album) => { existing.push(key); result.albums.push(album); }
                Err(error) => result.skipped.push(format!("{}：{}", path.display(), error)),
            }
        }
        Ok(result)
    })
}

#[tauri::command]
pub async fn discovery_import(app: tauri::AppHandle, state: State<'_, DiscoveryState>, library_id: String, job_id: String, paths: Vec<String>) -> Result<ImportResult, String> {
    if paths.is_empty() || paths.len() > 200 { return Err("每次请选择 1–200 个文件夹。".into()); }
    let store = state.inner().clone();
    {
        let mut guard = store.0.lock().map_err(|e| e.to_string())?;
        let job = guard.as_mut().filter(|job| job.progress.job_id == job_id && job.library_id == library_id).ok_or("搜索结果已过期，请重新搜索。")?;
        if job.progress.phase == "searching" || job.importing { return Err("请先等待搜索结束。".into()); }
        let allowed: HashSet<_> = job.folders.iter().map(|folder| folder.path.as_str()).collect();
        if paths.iter().any(|path| !allowed.contains(path.as_str())) { return Err("只能加入当前搜索发现的文件夹。".into()); }
        job.importing = true;
    }
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        let paths = paths.into_iter().map(|path| {
            let resolved = std::fs::canonicalize(&path).map_err(|e| format!("文件夹已不可访问：{path}（{e}）"))?;
            if path_key(&resolved) != path_key(Path::new(&path)) { return Err(format!("文件夹位置已改变，请重新搜索：{path}")); }
            Ok(resolved)
        }).collect::<Result<Vec<_>, String>>()?;
        import_paths(&library_id, paths, |path| t_utils::authorize_directory_scope(&app, path))
    }).await.map_err(|e| e.to_string()).and_then(|result| result);
    if let Ok(mut guard) = store.0.lock() {
        if let Some(job) = guard.as_mut().filter(|job| job.progress.job_id == job_id) { job.importing = false; }
    }
    outcome
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    #[test]
    fn discovery_filters_counts_and_cancellation() {
        let root = std::env::temp_dir().join(format!("fusion-discovery-{}", uuid::Uuid::new_v4()));
        for folder in ["旅行/子文件夹", "旅行-old", "node_modules", ".hidden"] { std::fs::create_dir_all(root.join(folder)).unwrap(); }
        for file in ["旅行/照片.JPG", "旅行/原片.CR3", "旅行/视频.MP4", "旅行/子文件夹/图片.webp", "旅行-old/空图.png", "node_modules/icon.jpg", ".hidden/secret.jpg", "readme.txt"] {
            std::fs::write(root.join(file), if file.contains("空图") { vec![] } else { vec![0; 100] }).unwrap();
        }
        let options = SearchOptions { roots: vec![], include_videos: true, skip_hidden: true, skip_system: true, min_bytes: 0, chat: None, chat_locations: Default::default() };
        let cancel = AtomicBool::new(false);
        let (progress, folders, media) = scan(&options, std::slice::from_ref(&root), &cancel, |_, _, _| {});
        assert_eq!((progress.matched, folders.len()), (5, 3));
        let main_folder = folders.iter().find(|folder| folder.raw == 1).unwrap();
        assert_eq!((main_folder.images, main_folder.raw, main_folder.videos), (1, 1, 1));
        assert_eq!(main_folder.samples.len(), 3);
        assert_eq!(media.len(), 5);
        assert_eq!(main_folder.preview_ids.len(), 3);
        assert!(media.iter().enumerate().all(|(index, item)| item.id == index + 1));
        assert_eq!(progress.phase, "complete");
        let filtered = SearchOptions { include_videos: false, min_bytes: 1, ..options.clone() };
        assert_eq!(scan(&filtered, std::slice::from_ref(&root), &cancel, |_, _, _| {}).0.matched, 3);
        let inclusive = SearchOptions { skip_hidden: false, skip_system: false, ..options };
        assert_eq!(scan(&inclusive, std::slice::from_ref(&root), &cancel, |_, _, _| {}).0.matched, 7);
        cancel.store(true, Ordering::Relaxed);
        let (stopped, _, _) = scan(&inclusive, std::slice::from_ref(&root), &cancel, |_, _, _| {});
        assert_eq!((stopped.phase.as_str(), stopped.matched), ("cancelled", 0));
        cancel.store(false, Ordering::Relaxed);
        let (missing, _, _) = scan(&inclusive, &[root.join("not-present")], &cancel, |_, _, _| {});
        assert_eq!((missing.skipped, missing.errors.len()), (1, 1));
        // This temp tree was created above; never use user-selected roots for cleanup.
        assert!(root.is_absolute() && root.starts_with(std::env::temp_dir()));
        assert!(root.file_name().unwrap().to_string_lossy().starts_with("fusion-discovery-"));
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn nested_roots_are_collapsed_at_path_boundaries() {
        let base = std::env::temp_dir().join("fusion-boundaries");
        assert_eq!(minimal_paths(vec![base.join("旅行/子"), base.join("旅行-old"), base.join("旅行"), base.join("旅行")]).len(), 2);
        assert!(contains_path("c:", "c:/photos"));
        assert!(!contains_path("c:/photo", "c:/photos"));
        if cfg!(windows) {
            assert_eq!(path_key(Path::new(r"\\?\C:\旅行")), path_key(Path::new(r"C:\旅行")));
            assert_eq!(path_key(Path::new(r"\\?\UNC\server\photos")), path_key(Path::new(r"\\server\photos")));
        }
    }

    #[test]
    fn previously_excluded_photo_locations_stream_and_do_not_get_lost() {
        let root = std::env::temp_dir().join(format!("fusion-completeness-{}", uuid::Uuid::new_v4()));
        let expected = ["AppData/聊天照片/IMG001.JPG", ".hidden/照片.png", "target/相机/原片.NEF", "dist/导出/照片.JPE",
            "Windows/旧照片/照片.jpeg", "旅行/子目录/照片.HEIC", "旅行/屏幕截图.webp", "node_modules/test/缓存.png"];
        for relative in expected {
            let path = root.join(relative); std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, vec![1; 100]).unwrap();
        }
        std::fs::write(root.join(".gitignore"), "*.JPG\n旅行/\n").unwrap();
        std::fs::write(root.join(".ignore"), "AppData/\n").unwrap();
        let options = SearchOptions::default();
        assert!(!options.skip_hidden);
        let paths = vec![root.to_string_lossy().into_owned(), root.join("not-present").to_string_lossy().into_owned(), root.join("旅行").to_string_lossy().into_owned()];
        let (scan_roots, warnings) = prepare_roots(&paths);
        assert_eq!((scan_roots.len(), warnings.len()), (2, 1), "a missing drive must not abort readable positions");
        let cancel = AtomicBool::new(false);
        let mut streamed = Vec::new(); let mut partial = false;
        let (progress, folders, media) = scan(&options, &scan_roots, &cancel, |progress, _, batch| {
            if progress.phase == "searching" && !batch.is_empty() { partial = true; }
            streamed.extend(batch.iter().map(|item| item.id));
        });
        assert!(partial, "the first photos must be published before the scan completes");
        assert_eq!(progress.matched, 7, "AppData, hidden, target/dist, user Windows folders and ignored files are discoverable");
        assert_eq!(progress.filtered, 1);
        assert_eq!(media.len(), 7, "nested roots must not duplicate results");
        assert_eq!(streamed, media.iter().map(|item| item.id).collect::<Vec<_>>(), "stream must neither drop nor duplicate batches");
        assert_eq!(folders.iter().map(|folder| folder.images + folder.raw + folder.videos).sum::<u64>(), progress.matched);
        for relative in expected.iter().filter(|path| !path.starts_with("node_modules")) {
            let expected_path = std::fs::canonicalize(root.join(relative)).unwrap();
            assert!(media.iter().any(|item| path_key(Path::new(&item.path)) == path_key(&expected_path)), "missing {relative}");
        }
        let complete = SearchOptions { skip_system: false, ..options.clone() };
        assert_eq!(scan(&complete, &scan_roots, &cancel, |_, _, _| {}).0.matched, 8);
        let hide = SearchOptions { skip_hidden: true, ..options.clone() };
        assert_eq!(scan(&hide, &scan_roots, &cancel, |_, _, _| {}).0.matched, 6);
        // Cancellation from a published partial batch must release bounded-channel workers.
        let (stopped, _, stopped_media) = scan(&options, &scan_roots, &cancel, |progress, _, batch| {
            if progress.phase == "searching" && !batch.is_empty() { cancel.store(true, Ordering::Relaxed); }
        });
        assert_eq!(stopped.phase, "cancelled"); assert!(!stopped_media.is_empty());
        assert!(root.is_absolute() && root.starts_with(std::env::temp_dir()));
        assert!(root.file_name().unwrap().to_string_lossy().starts_with("fusion-completeness-"));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn roots_cover_remote_optical_and_mounted_disks() {
        let mut roots = Vec::new();
        for (path, kind) in [("C:\\", 3), ("D:\\", 2), ("Z:\\", 4), ("E:\\", 5), ("R:\\", 6), ("X:\\", 1)] {
            roots::add_drive(&mut roots, path.into(), kind);
        }
        roots::add_drive(&mut roots, "C:\\".into(), 3);
        assert_eq!(roots.len(), 6);
        assert!(roots.iter().any(|root| root.path == "Z:\\" && root.kind == "network"));
        assert!(roots.iter().any(|root| root.path == "E:\\" && root.kind == "optical"));
        let actual = roots::collect();
        assert!(!actual.is_empty());
        #[cfg(windows)]
        assert!(actual.iter().any(|root| root.path.eq_ignore_ascii_case("C:\\")));
    }

    #[test]
    fn discovered_media_can_be_paged_and_viewed_without_import() {
        let root = std::env::temp_dir().join(format!("fusion-viewer-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        for index in 0..5 {
            image::RgbImage::from_pixel(800, 400, image::Rgb([30, index * 40, 100]))
                .save(root.join(format!("照片{index}.png"))).unwrap();
        }
        std::fs::write(root.join("损坏.jpg"), b"not a jpeg").unwrap();
        let options = SearchOptions { roots: vec![], include_videos: true, skip_hidden: true, skip_system: true, min_bytes: 0, chat: None, chat_locations: Default::default() };
        let cancel = Arc::new(AtomicBool::new(false));
        // discovery_start canonicalizes roots before invoking the walker (including Windows 8.3 aliases).
        let scan_root = std::fs::canonicalize(&root).unwrap();
        let (progress, folders, media) = scan(&options, std::slice::from_ref(&scan_root), &cancel, |_, _, _| {});
        let job = SearchJob { library_id: "test".into(), progress: SearchProgress { job_id: "job".into(), ..progress }, folders, media, cancel, importing: false };
        let page = media_page(&job, "照片", 3, 2, &[path_key(&scan_root)]);
        assert_eq!((page.total, page.media.len()), (5, 2), "all photos, not just the three folder samples, are pageable");
        assert!(page.media.iter().all(|item| item.coverage.as_deref() == Some("managed")));
        assert_eq!(media_page(&job, "not found", 0, 100, &[]).total, 0);
        let valid_id = page.media[0].id;
        let damaged_id = job.media.iter().find(|item| item.name == "损坏.jpg").unwrap().id;
        let state = DiscoveryState(Arc::new(Mutex::new(Some(job))));
        assert!(resolve_media(&state, "other", "job", valid_id).is_err());
        assert!(resolve_media(&state, "test", "old-job", valid_id).is_err());
        assert!(resolve_media(&state, "test", "job", 0).is_err());
        assert!(resolve_media(&state, "test", "job", 999).is_err());
        let item = resolve_media(&state, "test", "job", valid_id).unwrap();
        let thumbnail = tauri::async_runtime::block_on(render_media(item.clone(), false)).unwrap();
        assert_eq!(image::load_from_memory(&thumbnail).unwrap().width(), 320);
        let preview = tauri::async_runtime::block_on(render_media(item.clone(), true)).unwrap();
        assert_eq!(image::load_from_memory(&preview).unwrap().width(), 800);
        let damaged = resolve_media(&state, "test", "job", damaged_id).unwrap();
        assert!(tauri::async_runtime::block_on(render_media(damaged, false)).is_err());
        std::fs::write(&item.path, b"changed").unwrap();
        assert!(resolve_media(&state, "test", "job", valid_id).is_err());
        let other = resolve_media(&state, "test", "job", page.media[1].id).unwrap();
        std::fs::remove_file(&other.path).unwrap();
        assert!(resolve_media(&state, "test", "job", other.id).is_err());
        assert!(root.is_absolute() && root.starts_with(std::env::temp_dir()));
        assert!(root.file_name().unwrap().to_string_lossy().starts_with("fusion-viewer-"));
        std::fs::remove_dir_all(root).unwrap();
    }

    pub(crate) fn verify_import(library_id: &str, root: &Path) {
        let child = root.join("子文件夹"); std::fs::create_dir_all(&child).unwrap();
        let first = import_paths(library_id, vec![child, root.to_path_buf()], |_| Ok(())).unwrap();
        assert_eq!(first.albums.len(), 1);
        assert!(first.skipped.is_empty());
        let second = import_paths(library_id, vec![root.to_path_buf()], |_| Ok(())).unwrap();
        assert_eq!((second.albums.len(), second.skipped.len()), (0, 1));
    }
}

// SPDX-License-Identifier: GPL-3.0-or-later
//! Uses ripgrep's MIT-licensed `ignore` parallel walker, also used by sharkdp/fd.
//! Scan policy deliberately disables VCS ignores: photo collections are not source trees.
use super::*;
use ignore::{WalkBuilder, WalkState};
use std::{fs::Metadata, sync::mpsc::{self, RecvTimeoutError}, thread};

enum Item {
    Directory(PathBuf), File(Option<(PathBuf, u8, Metadata, Option<chat::Source>)>), Dat, Filtered, Error(String),
}

fn excluded_directory(path: &Path) -> bool {
    let name = path.file_name().unwrap_or_default().to_string_lossy().to_ascii_lowercase();
    if matches!(name.as_str(), "$recycle.bin" | "system volume information" | "$windows.~bt" |
        "node_modules" | ".git" | ".cache" | ".venv" | "__pycache__") { return true; }
    // Match actual installed system directories, not arbitrary photo folders named Windows/dist/target.
    ["WINDIR", "ProgramFiles", "ProgramFiles(x86)"].iter().filter_map(std::env::var_os)
        .any(|system| path_key(path) == path_key(Path::new(&system)))
}

fn hidden(entry: &ignore::DirEntry, metadata: Option<&Metadata>) -> bool {
    if entry.file_name().to_string_lossy().starts_with('.') { return true; }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if let Some(metadata) = metadata { return metadata.file_attributes() & (2 | 4) != 0; }
    }
    let _ = metadata;
    false
}

pub(super) fn scan(options: &SearchOptions, roots: &[PathBuf], cancel: &AtomicBool,
    mut publish: impl FnMut(&SearchProgress, &[FoundFolder], &[FoundMedia])) -> (SearchProgress, Vec<FoundFolder>, Vec<FoundMedia>) {
    let started = Instant::now();
    let mut progress = SearchProgress { phase: "searching".into(), chat: options.chat.clone(), roots: roots.iter().map(|path| display_path(path)).collect(), ..Default::default() };
    let mut folders: Vec<FoundFolder> = Vec::new();
    let mut positions: HashMap<PathBuf, usize> = HashMap::new();
    let mut seen = HashSet::new();
    let mut media = Vec::new();
    let mut touched = HashSet::new();
    let mut published = 0;
    let mut last_publish = Instant::now();
    let quit = AtomicBool::new(false);
    thread::scope(|scope| {
        let (tx, rx) = mpsc::sync_channel(512);
        let quit_ref = &quit;
        scope.spawn(move || {
            if roots.is_empty() { return; }
            let mut builder = WalkBuilder::new(&roots[0]);
            for root in &roots[1..] { builder.add(root); }
            builder.standard_filters(false).follow_links(false).threads(
                thread::available_parallelism().map(|count| count.get().clamp(2, 4)).unwrap_or(2)
            );
            builder.build_parallel().run(|| {
                let tx = tx.clone();
                Box::new(move |result| {
                    if cancel.load(Ordering::Relaxed) || quit_ref.load(Ordering::Relaxed) { return WalkState::Quit; }
                    let entry = match result {
                        Ok(entry) => entry,
                        Err(error) => { return if tx.send(Item::Error(error.to_string())).is_err() { WalkState::Quit } else { WalkState::Continue }; }
                    };
                    let Some(kind) = entry.file_type() else { return WalkState::Continue; };
                    if entry.depth() > 0 && (entry.path_is_symlink() || kind.is_symlink()) { return WalkState::Skip; }
                    let file_type = kind.is_file().then(|| t_utils::get_file_type(&entry.path().to_string_lossy())).flatten();
                    let source = if let Some(chat) = &options.chat {
                        let Some(root) = entry.path().ancestors().nth(entry.depth()) else { return WalkState::Skip; };
                        let Some(&app) = options.chat_locations.get(root) else { return WalkState::Skip; };
                        if kind.is_dir() && entry.depth() > 0 && chat::excluded(entry.path(), chat, app) {
                            let _ = tx.send(Item::Filtered);
                            return WalkState::Skip;
                        }
                        if kind.is_file() && file_type != Some(1) {
                            let dat = app == chat::Source::Wechat && entry.path().extension().is_some_and(|e| e.eq_ignore_ascii_case("dat"));
                            let _ = tx.send(if dat { Item::Dat } else { Item::File(None) });
                            return WalkState::Continue;
                        }
                        if kind.is_file() {
                            let Some(source) = chat::classify(entry.path(), root, app, chat) else {
                                let _ = tx.send(Item::Filtered);
                                return WalkState::Continue;
                            };
                            Some(source)
                        } else { None }
                    } else { None };
                    let metadata = if file_type.is_some() || options.skip_hidden || options.chat.is_some() {
                        match entry.metadata() {
                            Ok(metadata) => Some(metadata),
                            Err(error) => { let _ = tx.send(Item::Error(error.to_string())); return if kind.is_dir() { WalkState::Skip } else { WalkState::Continue }; }
                        }
                    } else { None };
                    if options.chat.is_some() && metadata.as_ref().is_some_and(chat::linked) {
                        let _ = tx.send(Item::Filtered);
                        return WalkState::Skip;
                    }
                    if entry.depth() > 0 && ((options.skip_hidden && hidden(&entry, metadata.as_ref())) ||
                        (options.skip_system && kind.is_dir() && excluded_directory(entry.path()))) {
                        let _ = tx.send(Item::Filtered);
                        return if kind.is_dir() { WalkState::Skip } else { WalkState::Continue };
                    }
                    let item = if kind.is_dir() { Item::Directory(entry.into_path()) }
                    else if kind.is_file() {
                        let media = file_type
                            .filter(|kind| *kind != 2 || options.include_videos)
                            .and_then(|kind| metadata.filter(|metadata| metadata.len() >= options.min_bytes).map(|metadata| (entry.into_path(), kind as u8, metadata, source)));
                        Item::File(media)
                    } else { return WalkState::Continue; };
                    if tx.send(item).is_err() { WalkState::Quit } else { WalkState::Continue }
                })
            });
        });
        loop {
            match rx.recv_timeout(Duration::from_millis(100)) {
                Ok(Item::Directory(path)) => progress.current_path = display_path(&path),
                Ok(Item::Dat) => { progress.visited += 1; progress.chat_counts.dat += 1; }
                Ok(Item::Filtered) => { progress.filtered += 1; progress.skipped += 1; }
                Ok(Item::Error(error)) => {
                    progress.unreadable += 1; progress.skipped += 1;
                    if progress.errors.len() < 10 { progress.errors.push(error); }
                }
                Ok(Item::File(candidate)) => {
                    progress.visited += 1;
                    if let Some((path, file_type, metadata, source)) = candidate {
                        let parent = path.parent().unwrap_or(&path).to_path_buf();
                        if media.len() >= MAX_MEDIA || folders.len() >= MAX_FOLDERS && !positions.contains_key(&parent) {
                            progress.limited = true; quit.store(true, Ordering::Relaxed); break;
                        }
                        if !seen.insert(path_key(&path)) { continue; }
                        let position = *positions.entry(parent.clone()).or_insert_with(|| {
                            let position = folders.len();
                            folders.push(FoundFolder { source, path: display_path(&parent), ..Default::default() }); position
                        });
                        let folder = &mut folders[position];
                        match file_type { 1 => folder.images += 1, 2 => folder.videos += 1, _ => folder.raw += 1 }
                        folder.bytes = folder.bytes.saturating_add(metadata.len());
                        let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
                        let id = media.len() + 1;
                        if folder.samples.len() < 3 { folder.samples.push(name.clone()); folder.preview_ids.push(id); }
                        if let Some(app) = source { progress.chat_counts.record(app); }
                        media.push(FoundMedia { source, id, path: display_path(&path), folder: folder.path.clone(), name, file_type,
                            bytes: metadata.len(), coverage: None, modified: modified_time(&metadata) });
                        touched.insert(position);
                        progress.matched += 1;
                    }
                }
                Err(RecvTimeoutError::Disconnected) => break,
                Err(RecvTimeoutError::Timeout) => {}
            }
            if last_publish.elapsed() >= Duration::from_millis(250) || published == 0 && !media.is_empty() {
                progress.folder_count = folders.len(); progress.elapsed_ms = started.elapsed().as_millis() as u64;
                let updates: Vec<_> = touched.drain().map(|index| folders[index].clone()).collect();
                publish(&progress, &updates, &media[published..]);
                published = media.len(); last_publish = Instant::now();
            }
            if cancel.load(Ordering::Relaxed) { quit.store(true, Ordering::Relaxed); break; }
        }
        // Drop the bounded receiver before joining workers, including cancellation/limit paths.
        drop(rx);
    });
    progress.phase = if cancel.load(Ordering::Relaxed) { "cancelled" } else { "complete" }.into();
    progress.folder_count = folders.len(); progress.elapsed_ms = started.elapsed().as_millis() as u64;
    let updates: Vec<_> = touched.into_iter().map(|index| folders[index].clone()).collect();
    publish(&progress, &updates, &media[published..]);
    (progress, folders, media)
}

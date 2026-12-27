//! Only read XYZ tiles from this build's local OpenStreetMap files.
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use std::{path::PathBuf, sync::{Mutex, OnceLock}};
use tauri::Manager;

const BASE: &[u8] = include_bytes!("../../mobile-client/apps/mobile/assets/atlas/base.mbtiles");
const NATIONAL: &str = "Photo-Fusion-China-20261227.mbtiles";

fn database(path: &std::path::Path) -> Result<Connection, String> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)
        .map_err(|_| "Map file unavailable")?;
    conn.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA cache_size=-4096;")
        .map_err(|_| "Map database unavailable")?;
    let name: String = conn.query_row("SELECT value FROM metadata WHERE name='name' LIMIT 1", [], |row| row.get(0))
        .map_err(|_| "Invalid map")?;
    if name != "Photo Fusion OSM" { return Err("Unknown map profile".into()); }
    Ok(conn)
}

fn open_atlas(dir: PathBuf) -> Result<Connection, String> {
    // A portable installation can carry the China file next to the executable.
    if let Ok(exe) = std::env::current_exe() {
        if let Ok(conn) = database(&exe.with_file_name(NATIONAL)) { return Ok(conn); }
    }
    std::fs::create_dir_all(&dir).map_err(|_| "Map cache unavailable")?;
    let path = dir.join("osm-20261227-674.mbtiles");
    if !std::fs::metadata(&path).is_ok_and(|m| m.len() == BASE.len() as u64) {
        let temp = path.with_extension(format!("{}.tmp",std::process::id()));
        std::fs::write(&temp, BASE).map_err(|_| "Cannot prepare map")?;
        std::fs::rename(temp, &path).map_err(|_| "Cannot install map")?;
    }
    database(&path)
}

#[tauri::command]
pub async fn atlas_read(
    app: tauri::AppHandle, z: u8, x: u32, y: u32,
) -> Result<tauri::ipc::Response, String> {
    if z > 14 || x >= (1 << z) || y >= (1 << z) { return Err("Invalid tile".into()); }
    let dir = app.path().app_cache_dir().map_err(|_| "Map cache unavailable")?;
    tauri::async_runtime::spawn_blocking(move || {
        static MAP: OnceLock<Mutex<Option<Connection>>> = OnceLock::new();
        let mut state = MAP.get_or_init(|| Mutex::new(None)).lock().map_err(|_| "Map unavailable")?;
        if state.is_none() { *state = Some(open_atlas(dir)?); }
        let db = state.as_ref().ok_or("Map unavailable")?;
        let bytes: Option<Vec<u8>> = db.query_row(
            "SELECT tile_data FROM tiles WHERE zoom_level=?1 AND tile_column=?2 AND tile_row=?3 AND length(tile_data) BETWEEN 1 AND 2097152 LIMIT 1",
            rusqlite::params![z,x,(1u32<<z)-1-y], |row| row.get(0))
            .optional().map_err(|_| "Map tile unavailable")?;
        Ok(tauri::ipc::Response::new(bytes.unwrap_or_default()))
    }).await.map_err(|_| "Map read interrupted")?
}

#[tauri::command]
pub async fn atlas_save(
    window: tauri::WebviewWindow,
    request: tauri::ipc::Request<'_>,
) -> Result<i32, String> {
    use std::io::Write;
    use tauri_plugin_dialog::DialogExt;
    let tauri::ipc::InvokeBody::Raw(raw) = request.body() else {
        return Err("Expected a Photo Fusion OSM package".into());
    };
    if !(127..=96 * 1_048_576).contains(&raw.len()) || !raw.starts_with(b"PFOSM1\r\n") {
        return Err("Invalid offline package".into());
    }
    let bytes = raw.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let Some(file) = window
            .dialog()
            .file()
            .set_parent(&window)
            .set_file_name("Photo-Fusion.pfosm")
            .add_filter("Photo Fusion OSM", &["pfosm"])
            .blocking_save_file()
        else {
            return Ok(-1);
        };
        let path = file.into_path().map_err(|_| "Invalid destination")?;
        if path.extension().and_then(|s| s.to_str()) != Some("pfosm") {
            return Err("Use a .pfosm file name".to_string());
        }
        let mut out = std::fs::File::create_new(&path).map_err(|_| "Choose a new file name")?;
        if out.write_all(&bytes).and_then(|_| out.sync_all()).is_err() {
            drop(out);
            let _ = std::fs::remove_file(&path);
            return Err("Could not save the map".to_string());
        }
        Ok(0)
    })
    .await
    .map_err(|_| "Map export interrupted".to_string())?
}

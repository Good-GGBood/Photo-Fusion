//! Range-only access for the offline photo map. The client cannot choose a URL or file.
use reqwest::{Client, StatusCode, header};
use std::{sync::OnceLock, time::Duration};

const BASE: &[u8] = include_bytes!("../../mobile-client/apps/mobile/assets/atlas/base.pmtiles");

#[tauri::command]
pub async fn atlas_read(
    edition: String,
    offset: u64,
    length: u32,
) -> Result<tauri::ipc::Response, String> {
    if length == 0 || length > 2_097_152 || offset > 1_000_000_000_000 {
        return Err("Invalid map block".into());
    }
    let end = offset + u64::from(length);
    if edition.is_empty() {
        let bytes = BASE
            .get(offset as usize..end as usize)
            .ok_or("Outside map")?;
        return Ok(tauri::ipc::Response::new(bytes.to_vec()));
    }
    if edition.len() != 8 || !edition.bytes().all(|c| c.is_ascii_digit()) {
        return Err("Invalid map edition".into());
    }
    static CLIENT: OnceLock<Result<Client, String>> = OnceLock::new();
    let client = CLIENT
        .get_or_init(|| {
            Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(18))
                .build()
                .map_err(|_| "Map client unavailable".to_string())
        })
        .as_ref()
        .map_err(Clone::clone)?;
    let span = format!("{}-{}", offset, end - 1);
    let mut response = client
        .get(format!("https://build.protomaps.com/{edition}.pmtiles"))
        .header(header::RANGE, format!("bytes={span}"))
        .header(header::ACCEPT_ENCODING, "identity")
        .send()
        .await
        .map_err(|_| "Direct map connection failed")?;
    if response.status() != StatusCode::PARTIAL_CONTENT
        || !response
            .headers()
            .get(header::CONTENT_RANGE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.starts_with(&format!("bytes {span}/")))
    {
        return Err("Map range unavailable".into());
    }
    let mut data = Vec::with_capacity(length as usize);
    while let Some(chunk) = response.chunk().await.map_err(|_| "Interrupted download")? {
        if data.len() + chunk.len() > length as usize {
            return Err("Oversize map block".into());
        }
        data.extend_from_slice(&chunk);
    }
    if data.len() != length as usize {
        return Err("Short map block".into());
    }
    Ok(tauri::ipc::Response::new(data))
}

#[tauri::command]
pub async fn atlas_save(
    window: tauri::WebviewWindow,
    request: tauri::ipc::Request<'_>,
) -> Result<i32, String> {
    use std::io::Write;
    use tauri_plugin_dialog::DialogExt;
    let tauri::ipc::InvokeBody::Raw(raw) = request.body() else {
        return Err("Expected a PMTiles package".into());
    };
    if !(127..=96 * 1_048_576).contains(&raw.len()) || !raw.starts_with(b"PMTiles\x03") {
        return Err("Invalid offline package".into());
    }
    let bytes = raw.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let Some(file) = window
            .dialog()
            .file()
            .set_parent(&window)
            .set_file_name("Photo-Fusion.pmtiles")
            .add_filter("PMTiles", &["pmtiles"])
            .blocking_save_file()
        else {
            return Ok(-1);
        };
        let path = file.into_path().map_err(|_| "Invalid destination")?;
        if path.extension().and_then(|s| s.to_str()) != Some("pmtiles") {
            return Err("Use a .pmtiles file name".to_string());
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

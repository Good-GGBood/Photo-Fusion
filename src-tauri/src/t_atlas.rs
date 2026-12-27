//! Range-only access for the offline photo map. The client cannot choose a URL or file.
use reqwest::{header, Client, StatusCode};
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

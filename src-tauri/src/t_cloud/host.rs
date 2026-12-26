//! Desktop owns the catalog. Mobile credentials are configured locally.
use super::{api, CloudState, Session};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{Emitter, Manager};
static CONFIG_LOCK: Mutex<()> = Mutex::new(());

pub(crate) fn path() -> Result<PathBuf, String> {
    Ok(crate::t_mobile::directory()?.join("host-private.json"))
}
pub(crate) fn secret() -> Option<String> {
    serde_json::from_slice::<Value>(&fs::read(path().ok()?).ok()?).ok()?["secret"]
        .as_str()
        .map(str::to_owned)
}
fn write(value: &Value) -> Result<(), String> {
    let target = path()?;
    let temp = target.with_extension("tmp");
    let bytes = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
    if fs::read(&target).is_ok_and(|current| current == bytes) {
        return Ok(());
    }
    fs::write(&temp, bytes).map_err(|e| e.to_string())?;
    fs::rename(temp, target).map_err(|e| e.to_string())
}
fn supports_view_link(source: &Path) -> bool {
    #[cfg(windows)]
    {
        use std::path::{Component, Prefix};
        // Windows junctions cannot target remote shares. Network photos are
        // served directly from the native catalog, not through this legacy
        // scan-directory view. Do not create an invalid reparse point here.
        !matches!(source.components().next(), Some(Component::Prefix(prefix))
            if matches!(prefix.kind(), Prefix::UNC(..) | Prefix::VerbatimUNC(..)))
    }
    #[cfg(not(windows))]
    {
        let _ = source;
        true
    }
}

fn view(root: &Path, sources: &[PathBuf]) -> Result<PathBuf, String> {
    fs::create_dir_all(root).map_err(|e| e.to_string())?;
    let absolute_root = fs::canonicalize(root).map_err(|e| e.to_string())?;
    let mut canonical: Vec<_> = sources
        .iter()
        .filter(|p| p.is_dir())
        .map(|p| fs::canonicalize(p).map_err(|e| e.to_string()))
        .collect::<Result<_, _>>()?;
    canonical.retain(|source| supports_view_link(source));
    canonical.sort();
    canonical.dedup();
    let fingerprint = blake3::hash(
        serde_json::to_string(&canonical)
            .map_err(|e| e.to_string())?
            .as_bytes(),
    )
    .to_hex()
    .to_string();
    let home = root.join(&fingerprint[..20]);
    fs::create_dir_all(&home).map_err(|e| e.to_string())?;
    let absolute_home = fs::canonicalize(&home).map_err(|e| e.to_string())?;
    for (i, source) in canonical.iter().enumerate() {
        if absolute_home.starts_with(source) || source.starts_with(&absolute_root) {
            return Err("不能将服务管理目录加入照片源".into());
        }
        let link = home.join(format!("source-{}", i + 1));
        if link.exists() {
            if fs::canonicalize(&link).map_err(|e| e.to_string())? != *source {
                return Err("目录入口冲突，未覆盖文件".into());
            }
        } else {
            #[cfg(windows)]
            junction::create(source, &link).map_err(|e| e.to_string())?;
            #[cfg(unix)]
            std::os::unix::fs::symlink(source, &link).map_err(|e| e.to_string())?;
        }
    }
    Ok(home)
}

#[cfg(all(test, windows))]
mod view_link_tests {
    use super::*;

    #[test]
    fn legacy_scan_view_accepts_local_paths_and_excludes_remote_junction_targets() {
        for path in [r"C:\Photos", r"D:\Photos", r"\\?\C:\Photos"] {
            assert!(supports_view_link(Path::new(path)), "{path}");
        }
        for path in [r"\\server\share\Photos", r"\\?\UNC\server\share\Photos"] {
            assert!(!supports_view_link(Path::new(path)), "{path}");
        }
    }
}
pub(crate) fn manifest(app: &tauri::AppHandle) -> Result<Value, String> {
    let _lock = CONFIG_LOCK.lock().map_err(|_| "手机连接设置正忙")?;
    let mut value:Value=fs::read(path()?).ok().and_then(|b|serde_json::from_slice(&b).ok()).unwrap_or_else(||json!({"version":1,"enabled":false,"secret":format!("{}{}",uuid::Uuid::new_v4().simple(),uuid::Uuid::new_v4().simple())}));
    let config = crate::t_config::load_app_config()?;
    let mobile = crate::t_mobile::config()?;
    let upload_base = PathBuf::from(mobile["target"].as_str().ok_or("手机原片目录不可用")?);
    let base = crate::t_mobile::service_library()?.join("desktop-host");
    let mut libraries = Vec::new();
    let mut owner_scan = PathBuf::new();
    let mut owner_upload = PathBuf::new();
    for library in &config.libraries {
        if library.id.is_empty()
            || !library
                .id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
        {
            continue;
        }
        let upload_path = upload_base.join(&library.id);
        fs::create_dir_all(&upload_path).map_err(|e| e.to_string())?;
        let upload_fingerprint = blake3::hash(upload_path.to_string_lossy().as_bytes())
            .to_hex()
            .to_string();
        let upload_view = base
            .join(&library.id)
            .join("phone")
            .join(&upload_fingerprint[..20]);
        fs::create_dir_all(&upload_view).map_err(|e| e.to_string())?;
        let link = upload_view.join("originals");
        if !link.exists() {
            #[cfg(windows)]
            junction::create(&upload_path, &link).map_err(|e| e.to_string())?;
            #[cfg(unix)]
            std::os::unix::fs::symlink(&upload_path, &link).map_err(|e| e.to_string())?;
        } else if fs::canonicalize(&link).map_err(|e| e.to_string())?
            != fs::canonicalize(&upload_path).map_err(|e| e.to_string())?
        {
            return Err("手机原片目录入口不匹配，请停止服务后更换独立保存目录".into());
        }
        let db = crate::t_storage::get_library_db_path(&library.id)?;
        if library.id == config.current_library_id {
            let mut roots = crate::t_sqlite::Album::get_all_albums()?
                .into_iter()
                .map(|a| PathBuf::from(a.path))
                .collect::<Vec<_>>();
            roots.push(upload_path.clone());
            owner_scan = view(&base.join(&library.id).join("analysis"), &roots)?;
            owner_upload = link.clone();
        }
        libraries.push(json!({"id":library.id,"name":library.name,"database":db,"uploadPath":upload_path,"uploadView":upload_view}));
    }
    value["currentLibrary"] = json!(config.current_library_id);
    value["libraries"] = json!(libraries);
    value["ownerScan"] = json!(owner_scan);
    value["ownerUpload"] = json!(owner_upload);
    value["host"] = mobile["host"].clone();
    value["cachePath"] = json!(crate::t_config::get_app_cache_dir()?);
    value["statePath"] = json!(crate::t_mobile::directory()?.join("desktop-host.sqlite3"));
    value["ffmpeg"] = json!(app
        .path()
        .resolve(
            "ffmpeg/ffmpeg-x86_64-pc-windows-msvc.exe",
            tauri::path::BaseDirectory::Resource
        )
        .map_err(|e| e.to_string())?);
    value["nativeBridge"] = super::native::ensure(app,&app.state::<CloudState>())?;
    write(&value)?;
    Ok(value)
}

pub(crate) async fn ensure(app: &tauri::AppHandle, state: &CloudState) -> Result<(), String> {
    let _guard = state.desktop_lock.lock().await;
    app.state::<crate::t_mobile::MobileState>().librephotos_requested.store(true, std::sync::atomic::Ordering::SeqCst);
    ensure_inner(app, state).await
}
pub(crate) async fn ensure_requested(app: &tauri::AppHandle, state: &CloudState) -> Result<(), String> {
    let _guard = state.desktop_lock.lock().await;
    if !app.state::<crate::t_mobile::MobileState>().librephotos_requested.load(std::sync::atomic::Ordering::SeqCst) { return Ok(()); }
    ensure_inner(app, state).await
}
async fn ensure_inner(app: &tauri::AppHandle, state: &CloudState) -> Result<(), String> {
    crate::t_mobile::prepare_network(app)?;
    let cfg = manifest(app)?;
    crate::t_mobile::start_librephotos(app, app.state::<crate::t_mobile::MobileState>().inner())?;
    let base = api::origin()?;
    let stamp = format!("{base}:{}:{}", cfg["currentLibrary"], cfg["ownerScan"]);
    if state
        .desktop_ready
        .lock()
        .map_err(|_| "桌面连接状态不可用")?
        .as_ref()
        == Some(&stamp)
        && api::read_session(app, state).is_ok()
    {
        return Ok(());
    }
    let mut ready = false;
    for _ in 0..60 {
        if tokio::time::timeout(
            std::time::Duration::from_secs(2),
            api::http(&base, reqwest::Method::GET, "healthz/ready/", None, ""),
        )
        .await
        .is_ok_and(|r| r.is_ok())
        {
            ready = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    }
    if !ready {
        return Err("图库服务尚未就绪，请稍后刷新；本地相册仍可使用".into());
    }
    let result = api::http(&base, reqwest::Method::GET, "fusion/desktop/", None, "")
        .await
        .map_err(|(_, e)| format!("无法建立本机图库连接，请重启本版本的图库服务：{e}"))?;
    let user = result["user"]["id"].as_i64().ok_or("本机身份初始化失败")?;
    api::save_session(
        app,
        state,
        Session {
            origin: base.clone(),
            user_id: user,
            access: result["access"]
                .as_str()
                .ok_or("本机连接未返回凭据")?
                .into(),
            refresh: result["refresh"].as_str().unwrap_or("").into(),
        },
    )?;
    *state
        .desktop_ready
        .lock()
        .map_err(|_| "桌面连接状态不可用")? = Some(stamp);
    Ok(())
}

#[tauri::command]
pub async fn cloud_host_status(
    app: tauri::AppHandle,
    state: tauri::State<'_, CloudState>,
) -> Result<Value, String> {
    ensure(&app, &state).await?;
    let mut result = api::http(
        &api::origin()?,
        reqwest::Method::GET,
        "fusion/status/",
        None,
        "",
    )
    .await
    .map_err(|(_, e)| e)?;
    let current = result["currentLibrary"].as_str().unwrap_or("");
    if result["enabled"] == true
        || result["accounts"].as_array().is_some_and(|accounts| {
            accounts
                .iter()
                .any(|account| account["uploadLibrary"] == current)
        })
    {
        let cfg = manifest(&app)?;
        if let Some(upload) = cfg["libraries"]
            .as_array()
            .and_then(|libs| libs.iter().find(|lib| lib["id"] == current))
            .and_then(|lib| lib["uploadPath"].as_str())
        {
            crate::t_usb::add_folder(&app, current, upload)?;
        }
    }
    let mobile = crate::t_mobile::config()?;
    result["host"] = mobile["host"].clone();
    result["target"] = mobile["target"].clone();
    result["autoStart"] = mobile["autoStart"].clone();
    result["network"] = crate::t_mobile::mobile_network_status()?;
    result["url"] = json!(crate::t_mobile::origin(&mobile,8000));
    result["tlsCode"] = json!(crate::t_mobile::transport_code(&app));
    Ok(result)
}

#[tauri::command]
pub async fn cloud_host_account(
    app: tauri::AppHandle,
    state: tauri::State<'_, CloudState>,
    library_id: String,
    enabled: bool,
    account: Value,
) -> Result<Value, String> {
    crate::t_cmds::with_current_library(&library_id, || Ok(()))?;
    if account["uploadLibrary"].as_str() != Some(library_id.as_str()) {
        return Err("请先在电脑切换到上传目标图库，再设置账号".into());
    }
    // Register the upload root in the real PF catalog before accepting bytes.
    let cfg = manifest(&app)?;
    let upload = cfg["libraries"]
        .as_array()
        .and_then(|libs| libs.iter().find(|x| x["id"] == library_id))
        .and_then(|x| x["uploadPath"].as_str())
        .ok_or("上传图库不可用")?;
    crate::t_usb::add_folder(&app, &library_id, upload)?;
    {
        let _lock = CONFIG_LOCK.lock().map_err(|_| "设置正忙")?;
        let mut config: Value =
            serde_json::from_slice(&fs::read(path()?).map_err(|e| e.to_string())?)
                .map_err(|e| e.to_string())?;
        config["enabled"] = json!(enabled);
        write(&config)?;
    }
    ensure(&app, &state).await?;
    api::http(
        &api::origin()?,
        reqwest::Method::POST,
        "fusion/accounts/",
        Some(&account),
        "",
    )
    .await
    .map_err(|(_, e)| e)?;
    cloud_host_status(app, state).await
}

#[tauri::command]
pub async fn cloud_host_toggle(
    app: tauri::AppHandle,
    state: tauri::State<'_, CloudState>,
    enabled: bool,
) -> Result<Value, String> {
    let mut cfg = manifest(&app)?;
    cfg["enabled"] = json!(enabled);
    {
        let _lock = CONFIG_LOCK.lock().map_err(|_| "设置正忙")?;
        write(&cfg)?;
    }
    cloud_host_status(app, state).await
}

pub(crate) async fn poll(
    app: &tauri::AppHandle,
    state: &CloudState,
    library: &str,
) -> Result<Value, String> {
    manifest(app)?;
    if state
        .desktop_ready
        .lock()
        .map_err(|_| "桌面连接状态不可用")?
        .is_none()
        && crate::t_mobile::config()?["autoStart"] != true
    {
        return Ok(Value::Null);
    }
    let result = api::http(
        &api::origin()?,
        reqwest::Method::GET,
        "fusion/changes/",
        None,
        "",
    )
    .await
    .map_err(|(_, e)| e)?;
    let stamp = result["changed"].to_string();
    let changed = {
        let mut stamps = state.catalog_stamp.lock().map_err(|_| "同步状态不可用")?;
        let key = format!("host:{library}");
        if stamps.get(&key) == Some(&stamp) {
            false
        } else {
            stamps.insert(key, stamp);
            true
        }
    };
    if changed {
        for event in ["refresh-content", "tags-changed", "collections-changed"] {
            app.emit(event, ()).map_err(|e| e.to_string())?;
        }
    }
    Ok(result)
}

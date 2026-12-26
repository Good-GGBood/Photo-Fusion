//! Native LibrePhotos companion and selected-resource receiver. No Docker dependency.
mod runtime;
mod tls;

use crate::t_usb::process_group::ProcessGroup;
use serde_json::{Value, json};
use std::{
    fs,
    net::Ipv4Addr,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{Arc, Mutex, atomic::{AtomicBool, Ordering}},
};
use tauri::{Manager, State};

struct Owned {
    tunnel: tls::Listener,
    child: Child,
    group: Arc<ProcessGroup>,
    host: String,
}
impl Drop for Owned {
    fn drop(&mut self) {
        self.group.stop();
        let _ = self.child.wait();
    }
}
#[derive(Default)]
pub struct MobileState {
    processes: Mutex<(Option<Owned>, Option<Owned>)>,
    receiver_requested: AtomicBool,
    pub(crate) librephotos_requested: AtomicBool,
}
pub(crate) fn directory() -> Result<PathBuf, String> {
    let p = crate::t_config::get_app_data_dir()?.join("mobile-connect");
    fs::create_dir_all(p.join("jobs")).map_err(|e| e.to_string())?;
    Ok(p)
}
pub(crate) fn service_library() -> Result<PathBuf,String> {
    let root=directory()?.join("service-library");
    fs::create_dir_all(&root).map_err(|e|e.to_string())?;
    Ok(root)
}
fn write(path: &Path, value: &Value) -> Result<(), String> {
    let temp = path.with_extension("tmp");
    fs::write(
        &temp,
        serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    fs::rename(temp, path).map_err(|e| e.to_string())
}
pub(crate) fn config() -> Result<Value, String> {
    let path = directory()?.join("receiver.json");
    if path.is_file() {
        return serde_json::from_slice(&fs::read(path).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string());
    }
    let target = dirs::picture_dir()
        .or_else(dirs::home_dir)
        .ok_or("找不到用户图片目录")?
        .join("PhotoFusion-Mobile");
    Ok(
        json!({"host":"127.0.0.1","port":8765,"target":target,"work":directory()?.join("jobs"),"token":format!("{}{}",uuid::Uuid::new_v4().simple(),uuid::Uuid::new_v4().simple()),"libraryId":null,"autoStart":false}),
    )
}
fn resource(app: &tauri::AppHandle, path: &str) -> Result<PathBuf, String> {
    app.path()
        .resolve(path, tauri::path::BaseDirectory::Resource)
        .map_err(|e| e.to_string())
}
fn librephotos_exe(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    runtime::bundled(&resource(app, "librephotos")?)
}
fn spawn(mut command: Command, log: &str, host: &str, tunnel: tls::Listener) -> Result<Owned, String> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let logs = directory()?;
    let output = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(logs.join(format!("{log}.log")))
        .map_err(|e| e.to_string())?;
    command
        .stdout(Stdio::from(output.try_clone().map_err(|e| e.to_string())?))
        .stderr(Stdio::from(output))
        .stdin(Stdio::null());
    let mut child = command.spawn().map_err(|e| e.to_string())?;
    match ProcessGroup::new(&child) {
        Ok(group) => Ok(Owned {
            tunnel,
            child,
            host: host.into(),
            group: Arc::new(group),
        }),
        Err(e) => {
            let _ = child.kill();
            let _ = child.wait();
            Err(e)
        }
    }
}
pub(crate) fn origin(c: &Value, port: u16) -> String {
    format!(
        "https://{}:{port}",
        c["host"].as_str().unwrap_or("127.0.0.1")
    )
}
pub(crate) fn transport_code(app:&tauri::AppHandle)->Option<String>{
    let state=app.state::<MobileState>();
    let mut pair=state.processes.lock().ok()?;
    let service=pair.1.as_mut()?;
    service.child.try_wait().ok()?.is_none().then(||service.tunnel.code.clone())
}
fn phone_listener(app:&tauri::AppHandle,c:&Value,port:u16,backend:u16)->Result<tls::Listener,String>{
    std::net::TcpListener::bind((Ipv4Addr::LOCALHOST,backend)).map_err(|_|format!("本机内部端口 {backend} 已被占用，请退出重复运行的程序。"))?;
    let host=c["host"].as_str().ok_or("连接地址无效")?.parse().map_err(|_| "连接地址无效")?;
    tls::start(&resource(app,"mobile/python/python.exe")?,&directory()?,host,port,backend)
}
fn display_path(path: &Path) -> String {
    let value = path.to_string_lossy();
    if let Some(unc) = value.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{unc}")
    } else {
        value.trim_start_matches(r"\\?\").to_string()
    }
}

/// Both companion processes share this binding; keep the same lifecycle lock as saves/stops.
pub(crate) fn prepare_network(app: &tauri::AppHandle) -> Result<(), String> {
    let state = app.state::<MobileState>();
    let mut processes = state.processes.lock().map_err(|e| e.to_string())?;
    let old_config = config()?;
    let addresses = crate::t_network::inventory()?;
    let c = crate::t_network::update_binding(&old_config, &addresses)?;
    let host = c["host"].as_str().unwrap_or("127.0.0.1");
    // Write only the effective address/notice. All grants, secrets, folders and jobs stay intact.
    if c != old_config {
        write(&directory()?.join("receiver.json"), &c)?;
    }
    let stale_receiver = processes.0.as_ref().is_some_and(|p| p.host != host);
    let stale_librephotos = processes.1.as_ref().is_some_and(|p| p.host != host);
    if stale_receiver { processes.0.take(); }
    if stale_librephotos {
        processes.1.take();
        *app.state::<crate::t_cloud::CloudState>().desktop_ready.lock().map_err(|_| "图库状态不可用")? = None;
    }
    Ok(())
}
fn check_bind(c: &Value, port: u16) -> Result<(), String> {
    let host: Ipv4Addr = c["host"].as_str().ok_or("连接地址无效")?.parse().map_err(|_| "连接地址无效")?;
    std::net::TcpListener::bind((host, port)).map_err(|error| {
        match error.kind() {
            std::io::ErrorKind::AddrNotAvailable => format!("电脑地址 {host} 已变化，请刷新连接地址后重试。"),
            std::io::ErrorKind::AddrInUse => format!("{host}:{port} 已被其他服务占用，请关闭重复运行的服务后重试。"),
            _ => format!("无法启动 {host}:{port}：{error}"),
        }
    })?;
    Ok(())
}
#[tauri::command]
pub fn mobile_network_status() -> Result<Value, String> {
    let c = config()?;
    let addresses = crate::t_network::inventory()?;
    let selected_mode = crate::t_network::mode(c["hostMode"].as_str())?;
    let resolution = crate::t_network::resolve(c["host"].as_str().unwrap_or("127.0.0.1"), selected_mode, &addresses);
    Ok(json!({"host":c["host"],"hostMode":selected_mode,"target":c["target"],"autoStart":c["autoStart"],
        "addresses":addresses,"resolvedHost":resolution.as_ref().ok(),"error":resolution.err(),"addressChange":c["addressChange"]}))
}

#[tauri::command]
pub fn mobile_status(app: tauri::AppHandle) -> Result<Value, String> {
    let c = config()?;
    let state = app.state::<MobileState>();
    let mut processes = state.processes.lock().map_err(|e| e.to_string())?;
    let receiver_running = processes
        .0
        .as_mut()
        .is_some_and(|p| p.child.try_wait().ok().flatten().is_none());
    let librephotos_running = processes
        .1
        .as_mut()
        .is_some_and(|p| p.child.try_wait().ok().flatten().is_none());
    let mut jobs = Vec::new();
    for item in fs::read_dir(directory()?.join("jobs"))
        .map_err(|e| e.to_string())?
        .filter_map(Result::ok)
    {
        if let Ok(bytes) = fs::read(item.path().join("job.json")) {
            if let Ok(mut job) = serde_json::from_slice::<Value>(&bytes) {
                if let Some(object) = job.as_object_mut() {
                    object.remove("files");
                    object.remove("deviceId");
                }
                jobs.push(job);
            }
        }
    }
    jobs.sort_by_key(|j| std::cmp::Reverse(j["createdAt"].as_i64().unwrap_or(0)));
    jobs.truncate(20);
    Ok(
        json!({"host":c["host"],"target":c["target"],"libraryId":c["libraryId"],"autoStart":c["autoStart"],"receiverUrl":origin(&c,8765),"librephotosUrl":origin(&c,8000),"tlsCode":processes.0.as_ref().or(processes.1.as_ref()).map(|p|p.tunnel.code.clone()),"receiverRunning":receiver_running,"librephotosRunning":librephotos_running,"librephotosInstalled":librephotos_exe(&app).is_ok(),"jobs":jobs}),
    )
}
#[tauri::command]
pub fn mobile_configure(
    app: tauri::AppHandle,
    library_id: String,
    host: String,
    target: String,
    auto_start: bool,
    host_mode: Option<String>,
) -> Result<Value, String> {
    crate::t_cmds::with_current_library(&library_id, || Ok(()))?;
    let state = app.state::<MobileState>();
    let mut lock = state.processes.lock().map_err(|e| e.to_string())?;
    {
        if lock
            .0
            .as_mut()
            .is_some_and(|p| p.child.try_wait().ok().flatten().is_none())
            || lock
                .1
                .as_mut()
                .is_some_and(|p| p.child.try_wait().ok().flatten().is_none())
        {
            return Err("请先停止接收器和 LibrePhotos，再修改连接配置。".into());
        }
    }
    let selected_mode = crate::t_network::mode(host_mode.as_deref())?;
    let inventory = crate::t_network::inventory()?;
    let resolved = crate::t_network::resolve(&host, selected_mode, &inventory)?;
    let path = PathBuf::from(target);
    if !path.is_absolute() {
        return Err("请选择独立原片目录".into());
    }
    fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    let path = fs::canonicalize(path).map_err(|e| e.to_string())?;
    if path.starts_with(fs::canonicalize(directory()?).map_err(|e| e.to_string())?) {
        return Err("原片请保存在独立目录，不要使用服务数据库/暂存目录。".into());
    }
    fs::create_dir_all(path.join("LibrePhotos-Uploads")).map_err(|e| e.to_string())?;
    let mut c = config()?;
    c["host"] = json!(resolved);
    c["hostMode"] = json!(selected_mode);
    c["target"] = json!(display_path(&path));
    c["libraryId"] = json!(library_id);
    c["autoStart"] = json!(auto_start);
    c["helper"] = json!(resource(&app, "mobile/fusion-usb.exe")?);
    write(&directory()?.join("receiver.json"), &c)?;
    drop(lock);
    mobile_status(app)
}
#[tauri::command]
pub fn mobile_pairing(app: tauri::AppHandle) -> Result<Value, String> {
    prepare_network(&app)?;
    let c = config()?;
    if !directory()?.join("receiver.json").is_file() {
        return Err("请先保存投递目录与绑定图库".into());
    }
    Ok(json!({"url":origin(&c,8765),"tlsCode":mobile_status(app)?["tlsCode"],"token":c["token"]}))
}

fn start_receiver(app: &tauri::AppHandle, state: &MobileState) -> Result<(), String> {
    prepare_network(app)?;
    let mut lock = state.processes.lock().map_err(|e| e.to_string())?;
    if lock
        .0
        .as_mut()
        .is_some_and(|p| p.child.try_wait().ok().flatten().is_none())
    {
        return Ok(());
    }
    let c = config()?;
    if c["libraryId"].is_null() {
        return Err("请先保存投递配置并绑定当前图库".into());
    }
    lock.0.take();
    check_bind(&c, 8765)?;
    let mut local=c.clone();
    local["host"]=json!("127.0.0.1");
    local["port"]=json!(18765);
    let private=directory()?.join("receiver-loopback.json");
    write(&private,&local)?;
    let tunnel=phone_listener(app,&c,8765,18765)?;
    let mut command = Command::new(resource(app, "mobile/python/python.exe")?);
    command
        .arg("-B")
        .arg(resource(app, "mobile/photo_fusion_receiver.py")?)
        .arg("--config")
        .arg(private)
        .env("PYTHONIOENCODING", "utf-8");
    lock.0 = Some(spawn(command, "receiver", c["host"].as_str().ok_or("连接地址无效")?,tunnel)?);
    Ok(())
}
pub(crate) fn start_librephotos(app: &tauri::AppHandle, state: &MobileState) -> Result<(), String> {
    // Retrying cannot repair missing package files. A manual start rechecks them.
    let executable = librephotos_exe(app).inspect_err(|_| {
        state.librephotos_requested.store(false, Ordering::SeqCst);
    })?;
    prepare_network(app)?;
    crate::t_cloud::host::manifest(app)?;
    let mut lock = state.processes.lock().map_err(|e| e.to_string())?;
    if lock
        .1
        .as_mut()
        .is_some_and(|p| p.child.try_wait().ok().flatten().is_none())
    {
        return Ok(());
    }
    let c = config()?;
    lock.1.take();
    check_bind(&c, 8000)?;
    let tunnel=phone_listener(app,&c,8000,18000)?;
    let mut command = Command::new(&executable);
    command
        .current_dir(executable.parent().ok_or("运行目录不可用")?)
        .arg("--data-dir")
        .arg(directory()?.join("librephotos-data"))
        .arg("--photos")
        .arg(service_library()?)
        .args([
            "run",
            "--host",
            "127.0.0.1",
            "--port",
            "18000",
            "--no-browser",
            "--no-tray",
        ])
        .env("WORKER_CONCURRENCY", "1")
        .env("ALLOW_UPLOAD", "true");
    command.env("DJANGO_SETTINGS_MODULE", "fusion_settings");
    if crate::t_cloud::host::path()?.is_file() { command.env("PHOTO_FUSION_HOST_CONFIG",crate::t_cloud::host::path()?); }
    lock.1 = Some(spawn(command, "librephotos", c["host"].as_str().ok_or("连接地址无效")?,tunnel)?);
    Ok(())
}
#[tauri::command]
pub async fn mobile_service(
    app: tauri::AppHandle,
    state: State<'_, MobileState>,
    service: String,
    run: bool,
) -> Result<Value, String> {
    let cloud = app.state::<crate::t_cloud::CloudState>();
    let _guard = cloud.desktop_lock.lock().await;
    if run {
        match service.as_str() {
            "receiver" => { state.receiver_requested.store(true, Ordering::SeqCst); start_receiver(&app, state.inner())?; }
            "librephotos" => { state.librephotos_requested.store(true, Ordering::SeqCst); start_librephotos(&app, state.inner())?; }
            _ => return Err("未知服务".into()),
        }
    } else {
        let mut lock = state.processes.lock().map_err(|e| e.to_string())?;
        match service.as_str() {
            "receiver" => {
                state.receiver_requested.store(false, Ordering::SeqCst);
                lock.0.take();
            }
            "librephotos" => {
                state.librephotos_requested.store(false, Ordering::SeqCst);
                lock.1.take();
                *app.state::<crate::t_cloud::CloudState>().desktop_ready.lock().map_err(|_|"图库状态不可用")?=None;
            }
            _ => return Err("未知服务".into()),
        }
    }
    mobile_status(app.clone())
}
pub fn start_saved(app: tauri::AppHandle) {
    if config().is_ok_and(|c| c["autoStart"] == true) {
        let state = app.state::<MobileState>();
        state.receiver_requested.store(true, Ordering::SeqCst);
        state.librephotos_requested.store(true, Ordering::SeqCst);
        if let Err(e) = start_receiver(&app, state.inner()) {
            eprintln!("接收服务未启动：{e}");
        }
        if let Err(e) = start_librephotos(&app, state.inner()) {
            eprintln!("LibrePhotos 未启动：{e}");
        }
    }
    tauri::async_runtime::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(10)).await;
            let state = app.state::<MobileState>();
            {
                let cloud = app.state::<crate::t_cloud::CloudState>();
                let _guard = cloud.desktop_lock.lock().await;
                if state.receiver_requested.load(Ordering::SeqCst) {
                    let _ = start_receiver(&app, state.inner());
                }
            }
            if state.librephotos_requested.load(Ordering::SeqCst) {
                // ensure obtains the existing async desktop lock and refreshes the desktop session.
                let cloud = app.state::<crate::t_cloud::CloudState>();
                let _ = crate::t_cloud::host::ensure_requested(&app, cloud.inner()).await;
            }
        }
    });
}

#[tauri::command]
pub fn mobile_pending(app: tauri::AppHandle, library_id: String) -> Result<Vec<Value>, String> {
    let c = config()?;
    let mut result = Vec::new();
    if c["libraryId"] != library_id {
        return Ok(result);
    }
    for item in fs::read_dir(directory()?.join("jobs"))
        .map_err(|e| e.to_string())?
        .filter_map(Result::ok)
    {
        if result.len() >= 10 {
            break;
        }
        let path = item.path().join("job.json");
        let Ok(bytes) = fs::read(&path) else { continue };
        let Ok(job) = serde_json::from_slice::<Value>(&bytes) else {
            continue;
        };
        if job["desktopImported"] == true
            || job["libraryId"] != library_id
            || !matches!(job["state"].as_str(), Some("done" | "issues"))
        {
            continue;
        }
        let Some(folder) = job["result"]["target"].as_str() else {
            continue;
        };
        let root = fs::canonicalize(
            job["inboxTarget"]
                .as_str()
                .or(c["target"].as_str())
                .ok_or("投递目录不可用")?,
        )
        .map_err(|e| e.to_string())?;
        let canonical = fs::canonicalize(folder).map_err(|e| e.to_string())?;
        if !canonical.starts_with(root) {
            return Err("发布目录超出已配置范围".into());
        }
        let ids = match crate::t_usb::add_folder(&app, &library_id, folder) {
            Ok(ids) => ids,
            Err(error) => {
                let mut failed = job.clone();
                failed["desktopError"] = json!(error);
                write(&path, &failed)?;
                continue;
            }
        };
        result.push(json!({"libraryId":library_id,"albumIds":ids,"jobId":job["id"]}));
    }
    Ok(result)
}
#[tauri::command]
pub fn mobile_ack(library_id: String, job_id: String) -> Result<(), String> {
    crate::t_cmds::with_current_library(&library_id, || Ok(()))?;
    let id = uuid::Uuid::parse_str(&job_id).map_err(|_| "任务编号无效")?;
    let path = directory()?
        .join("jobs")
        .join(id.to_string())
        .join("job.json");
    let mut job: Value = serde_json::from_slice(&fs::read(&path).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    if job["libraryId"] != library_id {
        return Err("图库与任务不匹配".into());
    }
    job["desktopImported"] = json!(true);
    write(&path, &job)
}

#[tauri::command]
pub fn mobile_add_root(app: tauri::AppHandle, library_id: String) -> Result<Value, String> {
    let c = config()?;
    let path = c["target"].as_str().ok_or("投递目录不可用")?;
    let ids = crate::t_usb::add_folder(&app, &library_id, path)?;
    Ok(json!({"libraryId":library_id,"albumIds":ids}))
}

#[tauri::command]
pub async fn fusion_librephotos_request(
    base_url: String,
    access_token: String,
    action: String,
    payload: Option<Value>,
) -> Result<Value, String> {
    let mut url = reqwest::Url::parse(base_url.trim()).map_err(|_| "服务地址无效")?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("服务地址无效".into());
    }
    let payload = payload.unwrap_or(json!({}));
    let (method, path, public) = match action.as_str() {
        "receiver-health" => ("GET", "health".into(), true),
        "health" => ("GET", "healthz/ready/".into(), true),
        "version" => ("GET", "imagetag/".into(), false),
        "setup" => ("GET", "firsttimesetup/".into(), true),
        "login" => ("POST", "auth/token/obtain/".into(), true),
        "scan" => ("POST", "scanphotos/".into(), false),
        "user" | "configure" => {
            let id = payload["id"].as_u64().ok_or("账号编号无效")?;
            (
                if action == "configure" {
                    "PATCH"
                } else {
                    "GET"
                },
                format!("manage/user/{id}/"),
                false,
            )
        }
        _ => return Err("不支持的 LibrePhotos 操作".into()),
    };
    let prefix = url
        .path()
        .trim_end_matches('/')
        .strip_suffix("/api")
        .unwrap_or(url.path().trim_end_matches('/'))
        .to_string();
    url.set_path(&if action == "receiver-health" {
        format!("{prefix}/{path}")
    } else {
        format!("{prefix}/api/{path}")
    });
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(25))
        .build()
        .map_err(|e| e.to_string())?;
    let mut request = client.request(method.parse().map_err(|_| "请求无效")?, url);
    if !public {
        request = request.bearer_auth(access_token)
    }
    if method != "GET" {
        let body = if action == "configure" {
            json!({"scan_directory":payload["scanDirectory"],"upload_directory":payload["uploadDirectory"]})
        } else {
            payload
        };
        request = request
            .header("Content-Type", "application/json")
            .body(serde_json::to_vec(&body).map_err(|e| e.to_string())?);
    }
    let response = request
        .send()
        .await
        .map_err(|_| "无法连接 LibrePhotos，请先启动本机服务并检查地址。")?;
    let status = response.status();
    let body = response.text().await.map_err(|_| "读取响应失败")?;
    if !status.is_success() {
        return Err(format!(
            "LibrePhotos 返回 HTTP {}，请检查账号、权限和配置。",
            status.as_u16()
        ));
    }
    if body.trim().is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_str(&body).map_err(|_| "LibrePhotos 返回无效 JSON".into())
}

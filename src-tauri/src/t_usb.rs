// SPDX-License-Identifier: GPL-3.0-or-later
//! USB operations run outside the gallery process. The Windows Job Object owns
//! the helper and its AFC child, so cancel, timeout and app exit close both.
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    io::{BufRead, BufReader, Read, Write},
    path::PathBuf,
    process::{Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tauri::{Emitter, Manager, State};

#[derive(Clone, Default)]
pub struct UsbState(Arc<Mutex<Runtime>>);
#[derive(Default)]
struct Runtime {
    jobs: BTreeMap<String, Value>,
    active: Option<Active>,
}
struct Active {
    id: String,
    cancel: PathBuf,
    flag: Arc<AtomicBool>,
    group: Option<Arc<ProcessGroup>>,
}
fn directory() -> Result<PathBuf, String> {
    let path = crate::t_config::get_app_data_dir()?.join("usb-import");
    fs::create_dir_all(path.join("jobs")).map_err(|e| e.to_string())?;
    Ok(path)
}
fn id_check(id: &str) -> Result<(), String> {
    uuid::Uuid::parse_str(id)
        .map(|_| ())
        .map_err(|_| "导入任务编号无效".into())
}
fn job_path(id: &str) -> Result<PathBuf, String> {
    id_check(id)?;
    Ok(directory()?.join("jobs").join(format!("{id}.json")))
}
fn persist(id: &str, value: &Value) -> Result<(), String> {
    let path = job_path(id)?;
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, serde_json::to_vec(value).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    fs::rename(tmp, path).map_err(|e| e.to_string())
}
fn load_job(state: &UsbState, id: &str) -> Result<Value, String> {
    id_check(id)?;
    if let Some(job) = state.0.lock().map_err(|e| e.to_string())?.jobs.get(id) {
        return Ok(job.clone());
    }
    let mut job: Value =
        serde_json::from_slice(&fs::read(job_path(id)?).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
    if job["state"] == "running" {
        job["state"] = json!("interrupted");
        job["error"] = json!("上次导入被中断，已发布文件保留；重新连接后可整文件重试。");
        if let Some(path) = job["progress"]["reportPath"].as_str() {
            if let Ok(bytes) = fs::read(path) {
                if let Ok(mut report) = serde_json::from_slice::<Value>(&bytes) {
                    if report["jobId"] == id {
                        report["phase"] = json!("interrupted");
                        job["result"] = report;
                    }
                }
            }
        }
    }
    Ok(job)
}
fn view(mut job: Value) -> Value {
    if let Some(result) = job.get_mut("result").and_then(Value::as_object_mut) {
        for key in ["items", "entries"] {
            if let Some(rows) = result.remove(key) {
                result.insert(
                    format!("{key}Count"),
                    json!(rows.as_array().map_or(0, Vec::len)),
                );
            }
        }
    }
    job
}
fn profiles() -> Result<Value, String> {
    let path = directory()?.join("profiles.json");
    if !path.exists() {
        return Ok(json!([]));
    }
    let value: Value = serde_json::from_slice(&fs::read(path).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    if !value.is_array() {
        return Err("自动导入设置格式无效".into());
    }
    Ok(value)
}

pub(crate) mod process_group;
use process_group::ProcessGroup;

fn helper(
    app: &tauri::AppHandle,
    request: &Value,
    timeout: Option<Duration>,
    mut attach: impl FnMut(Arc<ProcessGroup>),
    mut progress: impl FnMut(Value),
) -> Result<Value, String> {
    let path = app
        .path()
        .resolve(
            "mobile/fusion-usb.exe",
            tauri::path::BaseDirectory::Resource,
        )
        .map_err(|e| e.to_string())?;
    if !path.is_file() {
        return Err("USB 导入组件缺失，请完整解压包含 mobile 文件夹的便携包。".into());
    }
    let mut command = Command::new(path);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| e.to_string())?;
    let group = match ProcessGroup::new(&child) {
        Ok(g) => Arc::new(g),
        Err(e) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err(e);
        }
    };
    attach(group.clone());
    let done = Arc::new(AtomicBool::new(false));
    if let Some(timeout) = timeout {
        let group = group.clone();
        let done = done.clone();
        std::thread::spawn(move || {
            let start = Instant::now();
            while !done.load(Ordering::Relaxed) {
                if start.elapsed() > timeout {
                    group.stop();
                    break;
                }
                std::thread::sleep(Duration::from_millis(100));
            }
        });
    }
    let mut error_stream = child.stderr.take().ok_or("无法读取 USB 诊断信息")?;
    let errors = std::thread::spawn(move || {
        let mut text = Vec::new();
        let _ = error_stream.read_to_end(&mut text);
        String::from_utf8_lossy(&text)
            .chars()
            .take(3000)
            .collect::<String>()
    });
    let outcome = (|| -> Result<Value, String> {
        child
            .stdin
            .take()
            .ok_or("USB 请求通道不可用")?
            .write_all(
                serde_json::to_string(request)
                    .map_err(|e| e.to_string())?
                    .as_bytes(),
            )
            .map_err(|e| e.to_string())?;
        let mut reader = BufReader::new(child.stdout.take().ok_or("USB 结果通道不可用")?);
        let mut result = None;
        let mut failure = None;
        loop {
            let mut line = String::new();
            if reader.read_line(&mut line).map_err(|e| e.to_string())? == 0 {
                break;
            }
            if line.len() > 256 * 1024 * 1024 {
                return Err("设备清单过大，请按文件夹分批导入".into());
            }
            let message: Value =
                serde_json::from_str(&line).map_err(|e| format!("USB 组件结果无效：{e}"))?;
            match message["type"].as_str() {
                Some("progress") => progress(message["data"].clone()),
                Some("result") => result = Some(message["data"].clone()),
                Some("error") => {
                    failure = Some(
                        message["data"]["message"]
                            .as_str()
                            .unwrap_or("USB 导入失败")
                            .to_string(),
                    )
                }
                _ => {}
            }
        }
        let status = child.wait().map_err(|e| e.to_string())?;
        if let Some(e) = failure {
            return Err(e);
        }
        if !status.success() {
            return Err("USB 通道中断、超时或已取消；请确认手机连接后重试。".into());
        }
        result.ok_or("USB 组件未返回完成结果".into())
    })();
    done.store(true, Ordering::Relaxed);
    if outcome.is_err() {
        group.stop();
        let _ = child.wait();
    }
    let diagnostic = errors.join().unwrap_or_default();
    outcome.map_err(|e| {
        if diagnostic.is_empty() {
            e
        } else {
            format!("{e}\n{diagnostic}")
        }
    })
}

#[tauri::command]
pub async fn usb_request(app: tauri::AppHandle, request: Value) -> Result<Value, String> {
    if !matches!(request["op"].as_str(), Some("devices" | "browse" | "pair")) {
        return Err("请通过任务入口扫描或导入。".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        helper(
            &app,
            &request,
            Some(Duration::from_secs(if request["op"] == "pair" {
                90
            } else {
                30
            })),
            |_| {},
            |_| {},
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

fn start(app: tauri::AppHandle, state: UsbState, mut request: Value) -> Result<String, String> {
    if !matches!(request["op"].as_str(), Some("scan" | "import")) {
        return Err("任务类型无效".into());
    }
    let roots = request["roots"].as_array().ok_or("请选择设备文件夹")?;
    if roots.is_empty() || roots.len() > 200 {
        return Err("请选择 1–200 个设备文件夹".into());
    }
    if request["device"]["id"].as_str().unwrap_or("").is_empty() {
        return Err("请选择手机".into());
    }
    let id = uuid::Uuid::new_v4().to_string();
    let cancel = directory()?.join(format!("{id}.cancel"));
    let flag = Arc::new(AtomicBool::new(false));
    request["jobId"] = json!(id);
    request["cancelFile"] = json!(cancel);
    let job = json!({"id":id,"state":"running","request":request,"progress":{"phase":"scanning"},"started":chrono::Utc::now().timestamp(),"result":null,"error":null});
    {
        let mut runtime = state.0.lock().map_err(|e| e.to_string())?;
        if runtime.active.is_some() {
            return Err("已有 USB 任务正在运行，请等待或取消后再试。".into());
        }
        runtime.jobs.clear();
        runtime.active = Some(Active {
            id: id.clone(),
            cancel,
            flag: flag.clone(),
            group: None,
        });
        runtime.jobs.insert(id.clone(), job.clone());
    }
    if let Err(error) = persist(&id, &job) {
        if let Ok(mut runtime) = state.0.lock() {
            runtime.active = None;
            runtime.jobs.remove(&id);
        }
        return Err(error);
    }
    let job_id = id.clone();
    std::thread::spawn(move || {
        let result = helper(
            &app,
            &request,
            None,
            |group| {
                if let Ok(mut runtime) = state.0.lock() {
                    if let Some(active) = runtime.active.as_mut().filter(|a| a.id == job_id) {
                        if active.flag.load(Ordering::Relaxed) {
                            group.stop();
                        }
                        active.group = Some(group);
                    }
                }
            },
            |update| {
                if let Ok(mut runtime) = state.0.lock() {
                    if let Some(job) = runtime.jobs.get_mut(&job_id) {
                        if let (Some(before), Some(after)) =
                            (job["progress"].as_object_mut(), update.as_object())
                        {
                            before.extend(after.clone());
                        }
                        let _ = persist(&job_id, job);
                    }
                }
            },
        );
        let mut imported = None;
        let complete = {
            let mut runtime = match state.0.lock() {
                Ok(s) => s,
                Err(_) => return,
            };
            let job = runtime.jobs.get_mut(&job_id).unwrap();
            match result {
                Ok(value) => {
                    job["result"] = value;
                    job["state"] = json!(if flag.load(Ordering::Relaxed) {
                        "cancelled"
                    } else {
                        "finished"
                    });
                }
                Err(e) => {
                    job["state"] = json!(if flag.load(Ordering::Relaxed) {
                        "cancelled"
                    } else {
                        "failed"
                    });
                    job["error"] = json!(e);
                }
            }
            if job["result"].is_null() {
                if let Some(path) = job["progress"]["reportPath"].as_str() {
                    if let Ok(bytes) = fs::read(path) {
                        if let Ok(value) = serde_json::from_slice::<Value>(&bytes) {
                            if value["jobId"] == job_id {
                                job["result"] = value;
                            }
                        }
                    }
                }
            }
            job["finished"] = json!(chrono::Utc::now().timestamp());
            if request["op"] == "import"
                && request["addToLibrary"] == true
                && job["result"]["copied"].as_u64().unwrap_or(0)
                    + job["result"]["duplicate"].as_u64().unwrap_or(0)
                    > 0
            {
                if let (Some(library), Some(path)) = (
                    request["libraryId"].as_str(),
                    job["result"]["target"].as_str(),
                ) {
                    match add_folder(&app, library, path) {
                        Ok(ids) => {
                            imported =
                                Some(json!({"libraryId":library,"albumIds":ids,"jobId":job_id}));
                            job["albumIds"] = json!(ids);
                        }
                        Err(e) => job["libraryError"] = json!(e),
                    }
                }
            }
            let completed = view(job.clone());
            let _ = persist(&job_id, job);
            runtime.active = None;
            completed
        };
        if let Some(payload) = imported {
            let _ = app.emit("usb-imported", payload);
        }
        let _ = app.emit("usb-job-finished", complete);
    });
    Ok(id)
}

#[tauri::command]
pub fn usb_start(
    app: tauri::AppHandle,
    state: State<'_, UsbState>,
    request: Value,
) -> Result<String, String> {
    start(app, state.inner().clone(), request)
}
#[tauri::command]
pub fn usb_cancel(state: State<'_, UsbState>, job_id: String) -> Result<(), String> {
    let runtime = state.0.lock().map_err(|e| e.to_string())?;
    let active = runtime
        .active
        .as_ref()
        .filter(|a| a.id == job_id)
        .ok_or("任务已结束")?;
    active.flag.store(true, Ordering::Relaxed);
    fs::write(&active.cancel, b"cancel").map_err(|e| e.to_string())?;
    if let Some(group) = &active.group {
        group.stop();
    }
    Ok(())
}
#[tauri::command]
pub fn usb_status(state: State<'_, UsbState>, job_id: String) -> Result<Value, String> {
    Ok(view(load_job(state.inner(), &job_id)?))
}
#[tauri::command]
pub fn usb_items(
    state: State<'_, UsbState>,
    job_id: String,
    offset: usize,
    limit: usize,
    query: String,
    failures: bool,
) -> Result<Value, String> {
    let job = load_job(state.inner(), &job_id)?;
    let rows = job["result"]["items"]
        .as_array()
        .or_else(|| job["result"]["entries"].as_array())
        .cloned()
        .unwrap_or_default();
    let query = query.to_lowercase();
    let filtered: Vec<_> = rows
        .into_iter()
        .filter(|r| {
            (!failures || r["status"] == "failed" || r["error"].is_string())
                && (query.is_empty() || r.to_string().to_lowercase().contains(&query))
        })
        .collect();
    let total = filtered.len();
    Ok(
        json!({"total":total,"items":filtered.into_iter().skip(offset).take(limit.clamp(1,200)).collect::<Vec<_>>()}),
    )
}
#[tauri::command]
pub fn usb_state(state: State<'_, UsbState>) -> Result<Value, String> {
    let dir = directory()?.join("jobs");
    let mut paths: Vec<_> = fs::read_dir(dir)
        .map_err(|e| e.to_string())?
        .filter_map(Result::ok)
        .filter(|f| f.path().extension().is_some_and(|e| e == "json"))
        .collect();
    paths.sort_by_key(|f| std::cmp::Reverse(f.metadata().and_then(|m| m.modified()).ok()));
    let jobs: Vec<_> = paths
        .iter()
        .take(20)
        .filter_map(|p| {
            p.path()
                .file_stem()
                .and_then(|s| s.to_str())
                .and_then(|id| load_job(state.inner(), id).ok())
                .map(view)
        })
        .collect();
    Ok(
        json!({"jobs":jobs,"profiles":profiles()?,"activeId":state.0.lock().map_err(|e|e.to_string())?.active.as_ref().map(|a|a.id.clone())}),
    )
}
#[tauri::command]
pub fn usb_save_profile(profile: Value) -> Result<Value, String> {
    if profile["device"]["id"].as_str().unwrap_or("").is_empty()
        || profile["roots"].as_array().is_none_or(Vec::is_empty)
        || !PathBuf::from(profile["target"].as_str().unwrap_or("")).is_absolute()
    {
        return Err("请选择指定手机、源目录和电脑目标目录，再保存自动导入设置。".into());
    }
    let mut all = profiles()?;
    let items = all.as_array_mut().unwrap();
    let key = profile["device"]["id"].clone();
    items.retain(|p| p["device"]["id"] != key);
    items.push(profile);
    if items.len() > 50 {
        return Err("最多保存 50 台设备的自动导入设置".into());
    }
    let path = directory()?.join("profiles.json");
    let tmp = path.with_extension("tmp");
    fs::write(
        &tmp,
        serde_json::to_vec_pretty(&all).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    fs::rename(tmp, path).map_err(|e| e.to_string())?;
    Ok(all)
}
pub(crate) fn add_folder(app: &tauri::AppHandle, library: &str, path: &str) -> Result<Vec<i64>, String> {
    let folder = fs::canonicalize(path).map_err(|e| e.to_string())?;
    let covering = crate::t_cmds::with_current_library(library, || {
        for album in crate::t_sqlite::Album::get_all_albums()? {
            if fs::canonicalize(&album.path).is_ok_and(|p| folder.starts_with(p)) {
                return Ok(album.id);
            }
        }
        Ok(None)
    })?;
    if let Some(id) = covering {
        crate::t_utils::authorize_directory_scope(app, path)?;
        return Ok(vec![id]);
    }
    let imported = crate::t_discovery::import_paths(library, vec![folder], |p| {
        crate::t_utils::authorize_directory_scope(app, p)
    })?;
    let value = serde_json::to_value(imported).map_err(|e| e.to_string())?;
    let ids: Vec<_> = value["albums"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|a| a["id"].as_i64())
        .collect();
    if ids.is_empty() {
        return Err(format!("目标尚未加入图库：{}", value["skipped"]));
    }
    Ok(ids)
}
#[tauri::command]
pub fn usb_add_to_library(
    app: tauri::AppHandle,
    state: State<'_, UsbState>,
    job_id: String,
    library_id: String,
) -> Result<Value, String> {
    let job = load_job(state.inner(), &job_id)?;
    let path = job["result"]["target"]
        .as_str()
        .ok_or("该任务还没有已发布的目标目录")?;
    let ids = add_folder(&app, &library_id, path)?;
    let payload = json!({"libraryId":library_id,"albumIds":ids,"jobId":job_id});
    let _ = app.emit("usb-imported", &payload);
    Ok(payload)
}

pub fn start_monitor(app: tauri::AppHandle) {
    let state = app.state::<UsbState>().inner().clone();
    std::thread::spawn(move || {
        let mut seen = HashSet::new();
        let mut last = HashMap::<String, Instant>::new();
        loop {
            std::thread::sleep(Duration::from_secs(8));
            let all = match profiles() {
                Ok(v) => v,
                Err(_) => continue,
            };
            let enabled: Vec<_> = all
                .as_array()
                .into_iter()
                .flatten()
                .filter(|p| p["enabled"] == true)
                .cloned()
                .collect();
            if enabled.is_empty() {
                seen.clear();
                continue;
            }
            if state.0.lock().map(|s| s.active.is_some()).unwrap_or(true) {
                continue;
            }
            let found = match helper(
                &app,
                &json!({"op":"devices"}),
                Some(Duration::from_secs(25)),
                |_| {},
                |_| {},
            ) {
                Ok(v) => v,
                Err(_) => continue,
            };
            let devices = found["devices"].as_array().cloned().unwrap_or_default();
            let present: HashSet<_> = devices
                .iter()
                .filter_map(|d| d["id"].as_str().map(str::to_string))
                .collect();
            seen.retain(|id| present.contains(id));
            for profile in enabled {
                let Some(id) = profile["device"]["id"].as_str().map(str::to_string) else {
                    continue;
                };
                if seen.contains(&id)
                    || !present.contains(&id)
                    || last
                        .get(&id)
                        .is_some_and(|t| t.elapsed() < Duration::from_secs(30))
                {
                    continue;
                }
                let mut request = profile.clone();
                request["op"] = json!("import");
                if let Some(device) = devices.iter().find(|d| d["id"] == id) {
                    request["device"] = device.clone();
                }
                if start(app.clone(), state.clone(), request).is_ok() {
                    seen.insert(id.clone());
                    last.insert(id, Instant::now());
                    break;
                }
            }
        }
    });
}

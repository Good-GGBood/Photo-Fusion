//! One persistent model download shared by all desktop windows and AI clients.
use crate::{t_ai::AiEngine, t_model_download::{self, Artifact, Cancellation}, t_model_pack::{Pack, write_json}};
use serde::{Deserialize, Serialize};
use std::{path::Path, sync::{Arc, LazyLock, Mutex}, time::{Duration, Instant, SystemTime, UNIX_EPOCH}};
use tauri::{AppHandle, Emitter};
use tokio::sync::watch;

// Same Lap multilingual pack as the existing downloader, pinned to the
// publisher's SHA256 manifest/release319296355 (verified 2026-10-25).
pub fn artifacts() -> Vec<Artifact> {
    vec![
        Artifact { name:"text_model.onnx".into(), url:"https://github.com/julyx10/lap-binaries/releases/download/models/text_model.onnx".into(), sha256:"5bd22dbfc18be10318d51db3512a700fbbe54a2954eb1385e4a58cbe1bb6f48e".into(), size:Some(540652152) },
        Artifact { name:"tokenizer.json".into(), url:"https://github.com/julyx10/lap-binaries/releases/download/models/tokenizer.json".into(), sha256:"2559494e39f3b9db569650f75dd5cee79571a63950be9f4d52bafb453fe6e793".into(), size:Some(2919615) },
    ]
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadStatus {
    pub state: String,
    pub download_id: u64,
    pub progress: u64,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub file: String,
    pub error: Option<String>,
}

impl Default for DownloadStatus {
    fn default() -> Self {
        Self { state:"idle".into(), download_id:0, progress:0, downloaded_bytes:0,
            total_bytes:artifacts().iter().filter_map(|a| a.size).sum(), file:String::new(), error:None }
    }
}

struct Published { status:DownloadStatus, saved:Instant, emitted:Instant }
struct Run { id:u64, sender:watch::Sender<bool>, publisher:Arc<Mutex<Published>> }
static RUN: LazyLock<Mutex<Option<Run>>> = LazyLock::new(|| Mutex::new(None));

struct RunGuard(u64);
impl Drop for RunGuard {
    fn drop(&mut self) {
        if let Ok(mut run) = RUN.lock() {
            if run.as_ref().is_some_and(|run| run.id == self.0) { *run = None; }
        }
    }
}

pub fn pack() -> Result<Pack, String> {
    Ok(Pack::new(crate::t_config::get_app_data_dir()?.join("models")))
}

fn active_publisher() -> Result<Option<Arc<Mutex<Published>>>, String> {
    Ok(RUN.lock().map_err(|_| "模型下载状态不可用")?.as_ref().map(|run| run.publisher.clone()))
}

fn cached_artifact_bytes(pack:&Pack, artifact:&Artifact) -> u64 {
    artifact.paths(&pack.cache()).ok().map(|(partial,complete)| {
        [complete,partial].iter().find_map(|p| std::fs::metadata(p).ok().map(|m| m.len()))
            .unwrap_or(0).min(artifact.size.unwrap_or(u64::MAX))
    }).unwrap_or(0)
}

fn cached_bytes(pack:&Pack) -> u64 {
    artifacts().iter().map(|artifact|cached_artifact_bytes(pack,artifact)).sum()
}

pub fn status() -> Result<DownloadStatus, String> {
    if let Some(publisher) = active_publisher()? {
        return Ok(publisher.lock().map_err(|_| "模型下载状态不可用")?.status.clone());
    }
    let pack = pack()?;
    let mut status = std::fs::read(pack.status_path()).ok().filter(|b| b.len() <= 16384)
        .and_then(|b| serde_json::from_slice::<DownloadStatus>(&b).ok()).unwrap_or_default();
    // Reading status never resumes a download or changes the selected model.
    // An OS lock distinguishes a live second process from a crashed old run.
    if matches!(status.state.as_str(), "checking"|"downloading"|"retrying"|"verifying"|"installing"|"pausing") {
        match pack.busy() {
            Ok(false)=>{status.state="paused".into();status.error=Some("上次下载已中断，已保留文件，点击继续下载".into());}
            Ok(true)=>{}
            Err(error)=>{status.state="failed".into();status.error=Some(error);}
        }
    }
    if status.state != "complete" {
        status.downloaded_bytes = cached_bytes(&pack);
        status.progress = (status.downloaded_bytes.saturating_mul(100) / status.total_bytes.max(1)).min(99);
    }
    Ok(status)
}

fn publish(app:&AppHandle, pack:&Pack, publisher:&Arc<Mutex<Published>>, force:bool, update:impl FnOnce(&mut DownloadStatus)) -> Result<(), String> {
    let mut published = publisher.lock().map_err(|_| "模型下载状态不可用")?;
    update(&mut published.status);
    published.status.progress = if published.status.state == "complete" { 100 }
        else { (published.status.downloaded_bytes.saturating_mul(100) / published.status.total_bytes.max(1)).min(99) };
    if force || published.saved.elapsed() >= Duration::from_secs(1) {
        write_json(&pack.status_path(), &published.status)?;
        published.saved = Instant::now();
    }
    if force || published.emitted.elapsed() >= Duration::from_millis(100) {
        let _ = app.emit("image_search_model_download_progress", &published.status);
        published.emitted = Instant::now();
    }
    Ok(())
}

pub async fn download(app:AppHandle) -> Result<(), String> {
    let pack = pack()?;
    let lock = Arc::new(pack.lock()?);
    let id = SystemTime::now().duration_since(UNIX_EPOCH).map_err(|e| e.to_string())?.as_millis() as u64;
    let (sender, cancel) = Cancellation::new();
    let stop_on_publication_failure=sender.clone();
    let publisher = Arc::new(Mutex::new(Published { status:DownloadStatus {
        state:"checking".into(), download_id:id, downloaded_bytes:cached_bytes(&pack), ..DownloadStatus::default()
    }, saved:Instant::now(), emitted:Instant::now() }));
    {
        let mut run = RUN.lock().map_err(|_| "模型下载状态不可用")?;
        if run.is_some() { return Err("模型下载正在进行，请查看当前进度".into()); }
        *run = Some(Run { id, sender, publisher:publisher.clone() });
    }
    let _guard = RunGuard(id);
    let result = async {
        publish(&app,&pack,&publisher,true, |_| {})?;
        pack.recover(&lock,&cancel)?;
        let client = reqwest::Client::builder().connect_timeout(Duration::from_secs(15))
            .user_agent("Photo-Fusion").build().map_err(|e| e.to_string())?;
        let artifacts = artifacts();
        let mut paths = Vec::new();
        let mut completed = 0_u64;
        for (index,artifact) in artifacts.iter().enumerate() {
            cancel.check()?;
            let later_cached=artifacts[index+1..].iter().map(|a|cached_artifact_bytes(&pack,a)).sum::<u64>();
            let other_total=artifacts.iter().filter(|a|a.name != artifact.name).filter_map(|a|a.size).sum::<u64>();
            publish(&app,&pack,&publisher,true, |status| {
                if status.state != "pausing" { status.state = "downloading".into(); }
                status.file = artifact.name.clone();
            })?;
            let mut publication_error = None;
            let result = t_model_download::download_with_retry(&client, artifact, &pack.cache(), &cancel, Duration::from_secs(30), 3, Duration::from_secs(2), |event| {
                if publication_error.is_some() { return; }
                let force=matches!(event,t_model_download::TransferEvent::Retrying {..});
                if let Err(error) = publish(&app,&pack,&publisher,force, |status| {
                    match event {
                        t_model_download::TransferEvent::Progress {bytes,total}=>{
                            status.downloaded_bytes = completed + bytes + later_cached;
                            status.total_bytes=other_total.saturating_add(total);
                            if status.state != "pausing" { status.state="downloading".into();status.error=None; }
                        }
                        t_model_download::TransferEvent::Retrying {attempt,error}=>{
                            if status.state != "pausing" {status.state="retrying".into();}
                            status.error=Some(format!("{error}（自动重试 {attempt}/2）"));
                        }
                    }
                }) { publication_error = Some(error);let _=stop_on_publication_failure.send(true); }
            }).await;
            if let Some(error) = publication_error { return Err(error); }
            let path=result.map_err(String::from)?;
            completed += std::fs::metadata(&path).map_err(|e| e.to_string())?.len();
            paths.push(path);
        }
        publish(&app,&pack,&publisher,true, |status| { status.state="verifying".into(); status.downloaded_bytes=completed; })?;
        let (install_app,install_pack,install_publisher,install_cancel) = (app.clone(),pack.clone(),publisher.clone(),cancel.clone());
        let install_lock = lock.clone();
        tokio::task::spawn_blocking(move || {
            install_pack.install(&install_lock, &artifacts, &paths, &install_cancel,
                |path| AiEngine::validate_text_pack(&install_app,path),
                || {
                    // Serialized with cancel's status lock: no cancellation
                    // can race a half-committed directory replacement.
                    publish(&install_app,&install_pack,&install_publisher,true, |status| {
                        if install_cancel.check().is_ok() { status.state="installing".into(); }
                    })?;
                    install_cancel.check()
                })
        }).await.map_err(|e| e.to_string())??;
        publish(&app,&pack,&publisher,true, |status| { status.state="complete".into(); status.file="complete".into(); status.error=None; })?;
        Ok::<(),String>(())
    }.await;
    if let Err(error) = &result {
        let _ = publish(&app,&pack,&publisher,true, |status| {
            status.state = if error == t_model_download::PAUSED { "paused" } else { "failed" }.into();
            status.downloaded_bytes=cached_bytes(&pack);
            status.error=if error == t_model_download::PAUSED { None } else { Some(error.clone()) };
        });
    }
    result
}

pub async fn pause(app:AppHandle) -> Result<(), String> {
    let pack = pack()?;
    let value = RUN.lock().map_err(|_| "模型下载状态不可用")?.as_ref().map(|run| (run.sender.clone(),run.publisher.clone()));
    let Some((sender,publisher)) = value else {
        if matches!(status()?.state.as_str(), "checking"|"downloading"|"retrying"|"verifying"|"installing"|"pausing") {
            return Err("下载由另一个相册进程运行，请在该窗口暂停".into());
        }
        return Ok(());
    };
    {
        let mut published = publisher.lock().map_err(|_| "模型下载状态不可用")?;
        if published.status.state == "installing" { return Err("模型正在完成安装，请稍候".into()); }
        sender.send(true).map_err(|_| "模型下载已结束")?;
        published.status.state="pausing".into();
        write_json(&pack.status_path(), &published.status)?;
        let _ = app.emit("image_search_model_download_progress", &published.status);
    }
    Ok(())
}

pub fn verify_receipt(directory:&Path) -> Result<(),String> {
    let pack = Pack::new(directory.parent().ok_or("模型目录无效")?.to_owned());
    if !directory.join("installed.json").exists() { return Ok(()); } // Legacy pack: ONNX validation still applies.
    let (_sender,cancel) = Cancellation::new();
    pack.receipt()?.verify(directory,&cancel)
}


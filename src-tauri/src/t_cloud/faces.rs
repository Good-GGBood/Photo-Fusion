//! Native face crops share the desktop renderer and a pinned library connection.
use base64::Engine;
use rusqlite::{Connection,OpenFlags};
use serde_json::{Value,json};
use std::{collections::HashMap,sync::{Arc,Mutex,OnceLock,atomic::{AtomicBool,Ordering}},time::Duration};
use tauri::Manager;

fn library<'a>(data:&'a Value,config:&crate::t_config::AppConfig)->Result<&'a str,String>{
    let id=data["library"].as_str().filter(|s|!s.is_empty()&&s.len()<=128&&s.bytes().all(|c|c.is_ascii_alphanumeric()||matches!(c,b'-'|b'_'))).ok_or("图库编号无效")?;
    if !config.libraries.iter().any(|lib|lib.id==id){return Err("图库不存在".into());}Ok(id)
}

pub(super) fn index(app:&tauri::AppHandle,data:&Value)->Result<Value,String>{
    let config=crate::t_config::load_app_config()?;library(data,&config)?;
    let state=app.state::<crate::t_face::FaceState>();let mut engine=state.0.lock().map_err(|_|"人脸模型状态不可用")?;
    engine.load_models(app)?;
    index_with_engine(&config,&mut engine,data)
}

pub(super) fn index_with_engine(config:&crate::t_config::AppConfig,engine:&mut crate::t_face::FaceEngine,data:&Value)->Result<Value,String>{
    let _lease=crate::t_storage::DbConnectionLease::acquire()?;let lib=library(data,config)?;
    let file=data["file_id"].as_i64().filter(|id|*id>0).ok_or("照片编号无效")?;
    let size=data["size"].as_i64().filter(|n|*n>0).ok_or("照片大小无效")?;let mtime=data["mtime"].as_i64().filter(|n|*n>0).ok_or("照片日期无效")?;
    let path=crate::t_storage::get_library_db_path_from_config(config,lib)?;
    let _files=crate::t_file_coord::acquire(std::path::Path::new(&path),crate::t_file_coord::Access::Scan)?;
    let conn=Connection::open_with_flags(path,OpenFlags::SQLITE_OPEN_READ_WRITE).map_err(|e|e.to_string())?;
    conn.busy_timeout(Duration::from_secs(5)).map_err(|e|e.to_string())?;
    conn.execute_batch(include_str!("../../../deployment/librephotos/fusion_faces.sql")).map_err(|e|e.to_string())?;
    // A source/decode failure is local to this photo. A missing model/bridge is
    // retryable above this boundary and must not advance the durable job.
    match crate::t_face::index::one(&conn,lib,engine,file,Some((size,mtime))) {
        Ok(value)=>Ok(value),Err(error)=>Ok(json!({"error":error,"faces":0,"skipped":false}))
    }
}

struct ClusterRun {library:String,cancel:AtomicBool,value:Mutex<Value>}
static CLUSTERS:OnceLock<Mutex<HashMap<String,Arc<ClusterRun>>>>=OnceLock::new();
fn jobs()->&'static Mutex<HashMap<String,Arc<ClusterRun>>>{CLUSTERS.get_or_init(||Mutex::new(HashMap::new()))}

/// Start once and poll a cluster run, so a large graph never blocks an HTTP
/// request or gets started again because a socket timed out.
pub(super) fn cluster(app:&tauri::AppHandle,data:&Value,cancel:bool)->Result<Value,String>{
    let config=crate::t_config::load_app_config()?;
    let status=app.state::<crate::t_face::FaceIndexingStatus>().0.clone();
    cluster_with_status(config,data,cancel,status)
}

pub(super) fn cluster_with_status(config:crate::t_config::AppConfig,data:&Value,cancel:bool,status:Arc<Mutex<bool>>)->Result<Value,String>{
    let lib=library(data,&config)?.to_string();
    let token=data["job_id"].as_str().filter(|s|s.len()<=128&&s.len()>=20&&s.bytes().all(|c|c.is_ascii_alphanumeric()||matches!(c,b'-'|b'_'|b':'|b'.'))).ok_or("人脸任务编号无效")?.to_string();
    let mut registry=jobs().lock().map_err(|_|"人物任务状态不可用")?;
    if let Some(run)=registry.get(&token){
        if run.library!=lib{return Err("任务不属于此图库".into());}
        if cancel{run.cancel.store(true,Ordering::SeqCst);}
        return Ok(run.value.lock().map_err(|_|"任务状态不可用")?.clone());
    }
    if cancel{return Ok(json!({"state":"missing"}));}
    {let mut active=status.lock().map_err(|_|"人物分析状态不可用")?;if *active{return Ok(json!({"state":"waiting","phase":"等待电脑当前人物任务"}));}*active=true;}
    if registry.len()>=64 {registry.retain(|_,run|run.value.lock().is_ok_and(|v|v["state"]=="running"));}
    let run=Arc::new(ClusterRun{library:lib.clone(),cancel:AtomicBool::new(false),value:Mutex::new(json!({"state":"running","phase":"graph","current":0,"total":0}))});
    registry.insert(token,run.clone());drop(registry);
    let initial=run.value.lock().map_err(|_|"任务状态不可用")?.clone();
    std::thread::spawn(move || {
        let result=std::panic::catch_unwind(std::panic::AssertUnwindSafe(||->Result<usize,String>{
            let _lease=crate::t_storage::DbConnectionLease::acquire()?;
            let path=crate::t_storage::get_library_db_path_from_config(&config,&lib)?;
            let _files=crate::t_file_coord::acquire(std::path::Path::new(&path),crate::t_file_coord::Access::Scan)?;
            let conn=Connection::open_with_flags(path,OpenFlags::SQLITE_OPEN_READ_WRITE).map_err(|e|e.to_string())?;conn.busy_timeout(Duration::from_secs(5)).map_err(|e|e.to_string())?;
            crate::t_cluster::cluster_faces_with_connection(&conn,Some(&lib),0.42,|progress|{if let Ok(mut value)=run.value.lock(){*value=json!({"state":"running","phase":progress.phase,"current":progress.current,"total":progress.total});}},||run.cancel.load(Ordering::SeqCst))
        }));
        let value=match result{Ok(Ok(persons))=>json!({"state":if run.cancel.load(Ordering::SeqCst){"cancelled"}else{"done"},"persons":persons}),Ok(Err(error))=>json!({"state":"failed","error":error}),Err(_)=>json!({"state":"failed","error":"人物分组中断，请重试；已确认的归属保持不变"})};
        *run.value.lock().unwrap_or_else(|e|e.into_inner())=value;
        *status.lock().unwrap_or_else(|e|e.into_inner())=false;
    });
    Ok(initial)
}

pub(super) fn crop(data:&Value)->Result<Value,String> {
    let _lease=crate::t_storage::DbConnectionLease::acquire()?;
    let library=data["library"].as_str().filter(|s|!s.is_empty()&&s.len()<=128&&s.bytes().all(|c|c.is_ascii_alphanumeric()||matches!(c,b'-'|b'_'))).ok_or("图库编号无效")?;
    let face=data["face_id"].as_i64().filter(|id|*id>0).ok_or("人脸编号无效")?;
    let config=crate::t_config::load_app_config()?;
    if !config.libraries.iter().any(|lib|lib.id==library) {return Err("图库不存在".into());}
    let path=crate::t_storage::get_library_db_path_from_config(&config,library)?;
    let conn=Connection::open_with_flags(path,OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e|e.to_string())?;
    conn.busy_timeout(std::time::Duration::from_secs(5)).map_err(|e|e.to_string())?;
    conn.execute_batch("BEGIN DEFERRED").map_err(|e|e.to_string())?;
    let (file,incarnation,revision,deleted):(i64,String,i64,bool)=conn.query_row(
        "SELECT f.file_id,s.incarnation,s.revision,s.deleted FROM faces f JOIN fusion_face_state s ON s.face_id=f.id WHERE f.id=?1",
        [face],|row|Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?)),
    ).map_err(|_|"此人脸已移除，请刷新")?;
    if deleted || data["file_id"].as_i64()!=Some(file) || data["incarnation"].as_str()!=Some(incarnation.as_str()) || data["revision"].as_i64()!=Some(revision) {
        return Err("此人脸已更新，请刷新".into());
    }
    let bytes=crate::t_sqlite::Person::generate_face_thumbnail_for_library(&conn,face,Some(library))?.ok_or("此人脸没有可用预览")?;
    if bytes.len()>150_000 {return Err("人脸预览超出大小限制".into());}
    Ok(json!({"image":base64::engine::general_purpose::STANDARD.encode(bytes),"content_type":"image/jpeg"}))
}

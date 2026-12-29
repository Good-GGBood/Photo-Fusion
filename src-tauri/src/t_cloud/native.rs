//! Private loopback bridge to the desktop's existing ONNX engine.
//! Framing follows Tokio's big-endian u32 length-prefix convention. This is
//! not a public HTTP API; only the owned service receives its random token.
use base64::Engine;
use serde_json::{json, Value};
use std::{net::TcpListener, sync::Arc, time::Duration};
use tauri::Manager;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const MAX_REQUEST: usize = 2 * 1024 * 1024;
const MAX_REPLY: usize = 256 * 1024;

pub(crate) struct Bridge {
    port: u16,
    token: String,
    task: tauri::async_runtime::JoinHandle<()>,
}
impl Drop for Bridge {
    fn drop(&mut self) { self.task.abort(); }
}

pub(super) fn file_name_keys(data:&Value)->Result<Value,String> {
        let names=data["names"].as_array().filter(|names|!names.is_empty()&&names.len()<=32).ok_or("文件名列表无效")?;
        let keys=names.iter().map(|name| {
            let name=name.as_str().filter(|name|!name.is_empty()&&name.chars().count()<=512).ok_or("文件名无效")?;
            Ok(crate::t_utils::natural_sort_key(&name.to_lowercase()))
        }).collect::<Result<Vec<_>,String>>()?;
        Ok(json!({"keys":keys}))
}

pub(super) fn authorized(expected: &str, supplied: &str) -> bool {
    expected.len() == supplied.len()
        && expected.bytes().zip(supplied.bytes()).fold(0u8, |n, (a,b)| n | (a ^ b)) == 0
}

pub(crate) fn ensure(app: &tauri::AppHandle, cloud: &super::CloudState) -> Result<Value,String> {
    let mut saved=cloud.native_bridge.lock().map_err(|_|"本机 AI 连接状态不可用")?;
    if saved.is_none() {
        let listener=TcpListener::bind((std::net::Ipv4Addr::LOCALHOST,0)).map_err(|_|"无法建立本机 AI 连接")?;
        let port=listener.local_addr().map_err(|e|e.to_string())?.port();
        listener.set_nonblocking(true).map_err(|e|e.to_string())?;
        let token=format!("{}{}",uuid::Uuid::new_v4().simple(),uuid::Uuid::new_v4().simple());
        let secret=token.clone();let app=app.clone();
        let task=tauri::async_runtime::spawn(async move {
            let Ok(listener)=tokio::net::TcpListener::from_std(listener) else {return;};
            let slots=Arc::new(tokio::sync::Semaphore::new(2));
            loop {
                let (stream,address)=match listener.accept().await {
                    Ok(value)=>value,
                    Err(_)=>{tokio::time::sleep(Duration::from_millis(100)).await;continue;}
                };
                if !address.ip().is_loopback() {continue;}
                let Ok(permit)=slots.clone().try_acquire_owned() else {continue;};
                let app=app.clone();let secret=secret.clone();
                tauri::async_runtime::spawn(async move {
                    let _permit=permit;
                    let _=tokio::time::timeout(Duration::from_secs(120),serve(app,stream,secret)).await;
                });
            }
        });
        *saved=Some(Bridge{port,token,task});
    }
    let bridge=saved.as_ref().ok_or("本机 AI 连接不可用")?;
    Ok(json!({"protocol":1,"port":bridge.port,"token":bridge.token}))
}

async fn serve(app:tauri::AppHandle,mut stream:tokio::net::TcpStream,secret:String)->Result<(),String>{
    let request=tokio::time::timeout(Duration::from_secs(8),async {
        let length=stream.read_u32().await.map_err(|e|e.to_string())? as usize;
        if length==0 || length>MAX_REQUEST {return Err("请求大小无效".to_string());}
        let mut bytes=vec![0u8;length];stream.read_exact(&mut bytes).await.map_err(|e|e.to_string())?;
        serde_json::from_slice::<Value>(&bytes).map_err(|_|"请求格式无效".to_string())
    }).await.map_err(|_|"本机请求超时".to_string())??;
    let reply=if !authorized(&secret,request["token"].as_str().unwrap_or("")) {
        json!({"ok":false,"error":"本机 AI 凭据无效"})
    } else {
        match tauri::async_runtime::spawn_blocking(move || execute(&app,&request)).await {
            Ok(Ok(value))=>json!({"ok":true,"value":value}),
            Ok(Err(error))=>json!({"ok":false,"error":error}),
            Err(_)=>json!({"ok":false,"error":"本机 AI 任务未能完成"}),
        }
    };
    let bytes=serde_json::to_vec(&reply).map_err(|e|e.to_string())?;
    if bytes.len()>MAX_REPLY {return Err("本机 AI 响应过大".into());}
    stream.write_u32(bytes.len() as u32).await.map_err(|e|e.to_string())?;
    stream.write_all(&bytes).await.map_err(|e|e.to_string())?;
    stream.shutdown().await.map_err(|e|e.to_string())
}

fn execute(app:&tauri::AppHandle,request:&Value)->Result<Value,String>{
    let action=request["action"].as_str().unwrap_or("");let data=&request["payload"];
    if matches!(action,"scene_manifest"|"scene_page") {return super::scenes::execute(app,action,data);}
    if matches!(action,"search_rank"|"search_topk"|"search_revision") {return super::search::execute(&crate::t_config::load_app_config()?,action,data);}
    if action=="search_text" {
        crate::t_startup::ensure_ai(app,None)?;
        let state=app.state::<crate::t_ai::AiState>();
        let mut engine=state.0.lock().map_err(|_|"本机 AI 正忙")?;
        let text=data["text"].as_str().ok_or("搜索文字无效")?;
        // Older hosts do not propagate model identity. Only send a different
        // vector space to hosts that understand the full round trip.
        if data["spaces"]==1 && (crate::t_offline_ai::is_chinese(text)||crate::t_offline_ai::printed_query(text)) {
            let config=crate::t_config::load_app_config()?;
            let ready=||->Result<bool,String>{
                let libs=data["libraries"].as_array().ok_or("搜索图库无效")?;
                if libs.is_empty(){return Ok(false)}
                let _lease=crate::t_storage::DbConnectionLease::acquire()?;
                for lib in libs{
                    let conn=super::scenes::open(&config,lib.as_str().ok_or("搜索图库无效")?)?;
                    if !crate::t_offline_ai::has_chinese(&conn)?{return Ok(false)}
                }
                Ok(true)
            };
            let active=engine.active_model();
            drop(engine);
            if let Some((space,embedding))=crate::t_offline_ai::special(text,ready)? {
                return Ok(json!({"supported":true,"active_model":active,"embedding":embedding,"space":space.wire()}));
            }
            return state.0.lock().map_err(|_|"本机 AI 正忙")?.shared_search_text(text);
        }
        return engine.shared_search_text(text);
    }
    if matches!(action,"media_index_photo"|"media_preview"|"semantic_preview") {
        let config=crate::t_config::load_app_config()?;
        let manifest:Value=serde_json::from_slice(&std::fs::read(super::host::path()?).map_err(|e|e.to_string())?).map_err(|e|e.to_string())?;
        return super::media::execute(&config,&manifest,action,data);
    }
    if action=="discovery_register" {
        let config=crate::t_config::load_app_config()?;
        let manifest:Value=serde_json::from_slice(&std::fs::read(super::host::path()?).map_err(|e|e.to_string())?).map_err(|e|e.to_string())?;
        return super::discovery_candidate::register(&config,&manifest,data);
    }
    if action=="face_crop" {return super::faces::crop(data);}
    if action=="face_index_photo" {return super::faces::index(app,data);}
    if matches!(action,"face_cluster"|"face_cluster_cancel") {return super::faces::cluster(app,data,action=="face_cluster_cancel");}
    if matches!(action,"smart_album_list"|"smart_album_page"|"smart_album_manifest") {
        return super::smart::execute(action,data);
    }
    if action=="file_name_keys" {return file_name_keys(data);}
    if action=="status" {
        let state=app.state::<crate::t_ai::AiState>();let engine=state.0.lock().map_err(|_|"本机 AI 正忙")?;
        return Ok(json!({"engine":"photo-fusion-native","loaded":engine.is_loaded(),"model":engine.model_status(app),"vision_key":engine.vision_model_key(),"version":app.package_info().version.to_string()}));
    }
    let image=if action=="image" {
        let encoded=data["image"].as_str().filter(|s|s.len()<=1500000).ok_or("图片预览数据无效")?;
        let bytes=base64::engine::general_purpose::STANDARD.decode(encoded).map_err(|_|"图片预览数据无效")?;
        let reader=image::ImageReader::new(std::io::Cursor::new(&bytes)).with_guessed_format().map_err(|_|"图片预览格式无效")?;
        let (w,h)=reader.into_dimensions().map_err(|_|"图片预览格式无效")?;
        if w==0 || h==0 || w>4096 || h>4096 {return Err("图片预览尺寸无效".into());}
        Some(bytes)
    }else if action=="text" {
        let text=data["text"].as_str().filter(|s|!s.trim().is_empty()&&s.chars().count()<=500).ok_or("请填写 1 至 500 字的搜索内容")?;
        let _=text;None
    }else{return Err("不支持的本机 AI 操作".into());};
    crate::t_startup::ensure_ai(app,None)?;
    let state=app.state::<crate::t_ai::AiState>();let mut engine=state.0.lock().map_err(|_|"本机 AI 正忙")?;
    let vector=std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        if let Some(bytes)=image {engine.encode_image_from_bytes(&bytes)}
        else {engine.encode_text(data["text"].as_str().unwrap_or(""))}
    })).map_err(|_|"本机模型处理失败，请重试")??;
    if vector.is_empty() || vector.len()>4096 || vector.iter().any(|v|!v.is_finite()) {return Err("本机模型返回了无效向量".into());}
    Ok(json!({"engine":"photo-fusion-native","embedding":vector,"vision_key":engine.vision_model_key(),"model":engine.model_status(app)}))
}

//! Desktop file commands use the same durable journal as granted phones.
//! The bundled Python is a one-shot local worker; no HTTP service or login.
use serde_json::{json, Value};
use std::{io::Write, path::Path, process::{Command, Stdio}, sync::OnceLock};
use tauri::{Emitter, Manager};

static APP: OnceLock<tauri::AppHandle> = OnceLock::new();

pub(crate) fn initialize(app: tauri::AppHandle) {
    let _ = APP.set(app.clone());
    tauri::async_runtime::spawn(async move {
        let mut first=true;
        loop {
            let current=app.clone(); let startup=first;
            let _=tauri::async_runtime::spawn_blocking(move || {
                if let Err(error)=crate::t_import_sources::recover(&current){eprintln!("Import input recovery: {error}");}
                if let Err(error)=crate::t_organize_sources::recover(&current){eprintln!("Date input recovery: {error}");}
                if !has_pending(startup) {return;}
                let result = crate::t_config::current_library_id().and_then(|library| {
                    crate::t_cmds::with_current_library(&library, || call(&current, json!({"recover":true})))
                });
                if let Err(error) = result { eprintln!("Local file recovery: {error}"); }
                if let Err(error)=crate::t_cloud::host::manifest(&current) { eprintln!("Refresh recovered catalog roots: {error}"); }
                let _ = current.emit("library-total-refreshed", ());
                notify_catalog(&current);
            }).await;
            first=false;
            tokio::time::sleep(std::time::Duration::from_secs(5)).await;
        }
    });
}

fn has_pending(startup:bool)->bool {
    let Ok(config)=crate::t_config::load_app_config() else {return false;};
    config.libraries.iter().any(|library| {
        let Ok(path)=crate::t_storage::get_library_db_path(&library.id) else {return false;};
        let marker=std::fs::read(crate::t_file_coord::pending_path(Path::new(&path))).ok()
            .and_then(|bytes|serde_json::from_slice::<Value>(&bytes).ok());
        let operation=marker.as_ref().filter(|v|v["user_id"]==0)
            .and_then(|v|v["operation_id"].as_str()).unwrap_or("");
        let Ok(connection)=rusqlite::Connection::open_with_flags(path,rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY) else {return false;};
        connection.query_row("SELECT EXISTS(SELECT 1 FROM fusion_file_operations WHERE user_id=0 AND desktop=1
            AND json_valid(request) AND json_extract(request,'$.native.origin')='photo-fusion-desktop-file-v1'
            AND (phase IN ('queued','prepared','moving','committed','recovering')
                 OR (?1 AND phase='needs_attention') OR (phase='done' AND operation_id=?2)))",
            rusqlite::params![startup,operation],|row|row.get::<_,bool>(0)).unwrap_or(false)
    })
}

fn invoke(python: &Path, script: &Path, input: &Value) -> Result<Value,String> {
    let mut command = Command::new(python);
    command.arg("-B").arg(script).env("PYTHONIOENCODING","utf-8")
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    #[cfg(windows)] {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    let mut child = command.spawn().map_err(|_|"无法启动本地文件整理组件")?;
    let bytes = serde_json::to_vec(input).map_err(|_|"本地文件请求无效")?;
    if child.stdin.take().ok_or("本地文件组件输入不可用")?.write_all(&bytes).is_err() {
        let _ = child.kill(); let _ = child.wait();
        return Err("本地文件任务未能提交，已保留原片与恢复记录".into());
    }
    let output = child.wait_with_output().map_err(|_|"本地文件任务响应中断，请查看文件任务")?;
    if !output.status.success() || output.stdout.len()>2*1024*1024 {
        return Err("本地文件任务响应中断，恢复记录保留，请重新打开相册后检查文件任务".into());
    }
    let reply:Value = serde_json::from_slice(&output.stdout).map_err(|_|"本地文件任务返回无效内容")?;
    if reply["ok"] != true {
        return Err(reply["error"].as_str().unwrap_or("本地文件任务未完成").to_string());
    }
    Ok(reply["value"].clone())
}

pub(crate) fn call(app: &tauri::AppHandle, mut input: Value) -> Result<Value,String> {
    input["config"] = crate::t_cloud::host::manifest(app)?;
    let python = app.path().resolve("mobile/python/python.exe",tauri::path::BaseDirectory::Resource).map_err(|e|e.to_string())?;
    let script = app.path().resolve("librephotos/fusion_local_files.py",tauri::path::BaseDirectory::Resource).map_err(|e|e.to_string())?;
    invoke(&python,&script,&input)
}

pub(crate) fn request(mut spec:Value)->Result<Value,String> {
    spec["origin"] = json!("photo-fusion-desktop-file-v1");
    spec["library"] = json!(crate::t_config::current_library_id()?);
    if spec.get("operation_id").is_none() {spec["operation_id"] = json!(uuid::Uuid::new_v4().to_string());}
    Ok(spec)
}

pub(crate) fn perform(spec: Value) -> Result<Value,String> {
    let app = APP.get().ok_or("本地文件整理组件尚未就绪")?;
    let spec=request(spec)?;
    let folder=spec["scope"]=="folder";
    let result=call(app,json!({"request":spec}));
    if folder && result.is_ok() {
        if let Err(error)=crate::t_cloud::host::manifest(app) { eprintln!("Refresh moved catalog roots: {error}"); }
    }
    let _=app.emit("library-total-refreshed", ());
    if result.is_ok() { notify_catalog(app); }
    result
}

pub(crate) fn perform_batch(specs:Vec<Value>)->Result<Vec<Value>,String>{
    let app=APP.get().ok_or("本地文件整理组件尚未就绪")?;
    let result=run_batches(app,specs,false);
    let _=app.emit("library-total-refreshed",());notify_catalog(app);
    result
}
pub(crate) fn enqueue_batch(app:&tauri::AppHandle,specs:Vec<Value>)->Result<(),String>{run_batches(app,specs,true).map(|_|())}
fn run_batches(app:&tauri::AppHandle,specs:Vec<Value>,enqueue_only:bool)->Result<Vec<Value>,String>{
    let mut results=Vec::new();
    for batch in import_request_batches(specs)?{
        let value=call(app,json!({"batch_requests":batch,"enqueue_only":enqueue_only}))?;
        results.extend(value.as_array().ok_or("导入任务未返回有效批次结果")?.iter().cloned());
    }Ok(results)
}
pub(crate) fn import_request_batches(specs:Vec<Value>)->Result<Vec<Vec<Value>>,String>{
    let mut batches=Vec::new();let mut batch=Vec::new();let mut bytes=2;
    for spec in specs{
        let size=serde_json::to_vec(&spec).map_err(|e|e.to_string())?.len()+1;
        if size>1024*1024{return Err("单张照片的导入信息超过1MB，已保留输入供检查".into());}
        if !batch.is_empty()&&(batch.len()==128||bytes+size>1024*1024){batches.push(batch);batch=Vec::new();bytes=2;}
        bytes+=size;batch.push(spec);
    }
    if !batch.is_empty(){batches.push(batch);}Ok(batches)
}

fn notify_catalog(app: &tauri::AppHandle) {
    if let Ok(library)=crate::t_config::current_library_id() {
        let _=app.emit("albums-refreshed",json!({"libraryId":library,"reloadCatalog":true,"refreshCounts":true}));
        let _=app.emit("refresh-content",());
    }
}

pub(crate) fn path(value: Value) -> Result<String,String> {
    value["path"].as_str().map(str::to_owned).ok_or("文件任务未返回有效位置".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn large_imports_partition_worker_messages_without_splitting_or_renumbering_families(){
        let specs=(0..1500).map(|id|json!({"operation_id":id,"resources":[{"source":format!("{id}.JPG")},{"source":format!("{id}.MOV")}]})).collect::<Vec<_>>();
        let batches=import_request_batches(specs.clone()).unwrap();assert!(batches.iter().all(|b|b.len()<=128));assert_eq!(batches.concat(),specs);
        let heavy=(0..3).map(|id|json!({"operation_id":id,"metadata":"字".repeat(170000)})).collect::<Vec<_>>();
        let batches=import_request_batches(heavy.clone()).unwrap();assert!(batches.len()>1);assert_eq!(batches.concat(),heavy);
        for batch in batches{assert!(serde_json::to_vec(&batch).unwrap().len()<1024*1024);}
    }

    #[test]
    #[ignore = "uses generated-only explicit fixture and real bundled Python"]
    fn native_runtime_executes_shared_journal_without_http() {
        let fixture=std::env::var("FUSION_LOCAL_FILE_FIXTURE").expect("set isolated fixture");
        let fixture=std::path::PathBuf::from(fixture);
        let root=std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).parent().unwrap().join("work/integration-phase21").canonicalize().unwrap();
        assert!(fixture.canonicalize().unwrap().starts_with(&root));
        let data:Value=serde_json::from_slice(&std::fs::read(&fixture).unwrap()).unwrap();
        let resources=std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources");
        let value=invoke(&resources.join("mobile/python/python.exe"),&resources.join("librephotos/fusion_local_files.py"),&data).unwrap();
        assert!(value["path"].as_str().is_some());
        std::fs::write(fixture.with_extension("result.json"),serde_json::to_vec_pretty(&value).unwrap()).unwrap();
    }
}

//! Owned, versioned directory views associate existing folders without moving media.
use serde::{Deserialize,Serialize};
use serde_json::{Value,json};
use std::{fs,path::{Path,PathBuf},collections::BTreeSet};
use tauri::Emitter;
use super::{CloudState,api};

#[derive(Clone,Serialize,Deserialize)]
#[serde(rename_all="camelCase")]
struct Source { name:String,path:String,album_id:Option<i64> }
#[derive(Clone,Serialize,Deserialize)]
#[serde(rename_all="camelCase")]
struct Binding { version:u32,library_id:String,user_id:i64,scan_directory:String,upload_directory:String,sources:Vec<Source> }

fn home(library:&str,user:i64)->Result<PathBuf,String>{
    if library.is_empty() || !library.chars().all(|c|c.is_ascii_alphanumeric()||c=='-'||c=='_') || user<=0 {
        return Err("图库或账号标识无效".into());
    }
    Ok(crate::t_mobile::service_library()?.join("views").join(library).join(format!("user-{user}")))
}
fn load(library:&str,user:i64)->Result<Option<Binding>,String>{
    let p=home(library,user)?.join("binding.json");
    match fs::read(p) {
        Ok(bytes)=>serde_json::from_slice(&bytes).map(Some).map_err(|_|"目录关联记录损坏，请重新关联".into()),
        Err(e) if e.kind()==std::io::ErrorKind::NotFound=>Ok(None),
        Err(e)=>Err(e.to_string()),
    }
}
fn display(path:&Path)->String{
    let value=path.to_string_lossy();
    if let Some(unc)=value.strip_prefix(r"\\?\UNC\") {format!(r"\\{unc}")}
    else {value.trim_start_matches(r"\\?\").to_owned()}
}
fn catalog_roots(library:&str)->Result<Vec<Value>,String>{
    crate::t_cmds::with_current_library(library,||{
        Ok(crate::t_sqlite::Album::get_all_albums()?.into_iter().map(|album|{
            let available=Path::new(&album.path).is_dir();
            json!({"id":album.id,"name":album.name,"path":album.path,"available":available,
                "excludedFolders":album.excluded_folders,"fileTypes":album.file_types})
        }).collect())
    })
}

#[tauri::command]
pub async fn cloud_library_status(app:tauri::AppHandle,state:tauri::State<'_,CloudState>,library_id:String)->Result<Value,String>{
    let roots=catalog_roots(&library_id)?;
    let binding=api::read_session(&app,&state).ok().and_then(|session|load(&library_id,session.user_id).ok().flatten());
    let config=crate::t_mobile::config()?;
    Ok(json!({"roots":roots,"binding":binding,"phoneDirectory":config["target"],"boundLibrary":config["libraryId"]}))
}

fn normalized_sources(mut sources:Vec<Source>,view_home:&Path)->Result<Vec<Source>,String>{
    let mut unique=BTreeSet::new();
    for source in &mut sources {
        let path=fs::canonicalize(&source.path).map_err(|e|format!("无法读取目录 {}：{e}",source.name))?;
        if !path.is_dir(){return Err(format!("{} 不是文件夹",source.name));}
        let owned=fs::canonicalize(view_home).unwrap_or_else(|_|view_home.to_path_buf());
        if owned.starts_with(&path) || path.starts_with(&owned) {
            return Err(format!("目录 {} 包含图库管理目录，会形成循环，请选择具体照片文件夹。",source.name));
        }
        source.path=display(&path);
    }
    sources.sort_by_key(|source|source.path.len());
    let mut result=Vec::<Source>::new();
    for source in sources {
        let canonical=fs::canonicalize(&source.path).map_err(|e|e.to_string())?;
        if unique.insert(canonical.clone()) && !result.iter().any(|s|fs::canonicalize(&s.path).is_ok_and(|parent|canonical.starts_with(parent))) {
            result.push(source);
        }
    }
    Ok(result)
}

fn make_view(library:&str,user:i64,sources:Vec<Source>,upload:&str)->Result<Binding,String>{
    let directory=home(library,user)?;
    fs::create_dir_all(&directory).map_err(|e|e.to_string())?;
    let sources=normalized_sources(sources,&directory)?;
    if sources.is_empty(){return Err("请选择至少一个照片目录".into());}
    let fingerprint=blake3::hash(&serde_json::to_vec(&sources).map_err(|e|e.to_string())?).to_hex().to_string();
    let view=directory.join(&fingerprint[..20]);
    fs::create_dir_all(&view).map_err(|e|e.to_string())?;
    for (index,source) in sources.iter().enumerate(){
        let link=view.join(format!("folder-{}",index+1));
        if link.exists(){
            if fs::canonicalize(&link).map_err(|e|e.to_string())? != fs::canonicalize(&source.path).map_err(|e|e.to_string())? {
                return Err("关联目录被其他文件占用，未覆盖任何内容".into());
            }
            continue;
        }
        #[cfg(target_os="windows")]
        junction::create(&source.path,&link).map_err(|e|format!("无法关联目录 {}：{e}",source.name))?;
        #[cfg(unix)]
        std::os::unix::fs::symlink(&source.path,&link).map_err(|e|e.to_string())?;
    }
    // LibrePhotos bounds directory settings to --photos. The owned view lies
    // inside it; its junctions expose only the selected original directories.
    let upload_target=fs::canonicalize(upload).map_err(|e|e.to_string())?;
    let upload_view=sources.iter().enumerate().find_map(|(index,source)| {
        let parent=fs::canonicalize(&source.path).ok()?;
        let relative=upload_target.strip_prefix(&parent).ok()?;
        Some(view.join(format!("folder-{}",index+1)).join(relative))
    }).ok_or("手机保存目录未包含在关联目录中")?;
    Ok(Binding{version:1,library_id:library.into(),user_id:user,scan_directory:display(&view),upload_directory:display(&upload_view),sources})
}

#[tauri::command]
pub async fn cloud_bind_library(app:tauri::AppHandle,state:tauri::State<'_,CloudState>,library_id:String,album_ids:Vec<i64>,include_previous:bool)->Result<Value,String>{
    let roots=catalog_roots(&library_id)?;
    let session=api::read_session(&app,&state)?;
    let profile=api::self_profile(&app,&state).await?;
    if profile["isAdmin"]!=true {return Err("关联扫描目录需要管理员账号，请在桌面图库的用户管理中联系管理员设置。".into());}
    let jobs=api::authenticated(&app,&state,reqwest::Method::GET,"jobs/?page=1&page_size=100&mine=true",None).await?;
    if jobs["results"].as_array().into_iter().flatten().any(|job|job["finished"]==false && job["failed"]!=true && job["cancelled"]!=true) {
        return Err("图库有正在处理的任务，请等任务结束后再更改目录关联。".into());
    }
    let config=crate::t_mobile::config()?;
    if config["libraryId"]!=library_id {return Err("请先在手机连接设置中保存并绑定当前图库。".into());}
    let target=config["target"].as_str().ok_or("请先选择手机原片目录")?;
    let mut sources=Vec::new();
    for id in &album_ids {
        let root=roots.iter().find(|root|root["id"].as_i64()==Some(*id)).ok_or("所选文件夹已不在当前图库中")?;
        if root["available"]!=true {return Err(format!("文件夹不可用：{}",root["name"].as_str().unwrap_or("")));}
        sources.push(Source{name:root["name"].as_str().unwrap_or("照片").into(),path:root["path"].as_str().unwrap_or("").into(),album_id:Some(*id)});
    }
    sources.push(Source{name:"手机原片".into(),path:target.into(),album_id:None});
    if include_previous {
        if let Some(previous)=load(&library_id,session.user_id)? {
            sources.extend(previous.sources);
        } else if let Some(path)=profile["scanDirectory"].as_str().filter(|path|!path.is_empty()) {
            if Path::new(path).is_dir() {sources.push(Source{name:"已有服务图库".into(),path:path.into(),album_id:None});}
        }
    }
    let binding=make_view(&library_id,session.user_id,sources,target)?;
    let patch=json!({"scan_directory":binding.scan_directory,"upload_directory":binding.upload_directory});
    api::authenticated(&app,&state,reqwest::Method::PATCH,&format!("manage/user/{}/",session.user_id),Some(&patch)).await?;
    // Native/global library could change while the authenticated PATCH is pending.
    crate::t_cmds::with_current_library(&library_id,||Ok(()))?;
    let directory=home(&library_id,session.user_id)?;
    let temp=directory.join("binding.tmp");
    fs::write(&temp,serde_json::to_vec_pretty(&binding).map_err(|e|e.to_string())?).map_err(|e|e.to_string())?;
    fs::rename(temp,directory.join("binding.json")).map_err(|e|e.to_string())?;
    let imported=reconcile(&app,&library_id,&binding)?;
    Ok(json!({"binding":binding,"imported":imported,"user":api::self_profile(&app,&state).await?}))
}

fn reconcile(app:&tauri::AppHandle,library:&str,binding:&Binding)->Result<Value,String>{
    let mut ids=BTreeSet::new();
    for source in &binding.sources {
        if Path::new(&source.path).is_dir() {
            ids.extend(crate::t_usb::add_folder(app,library,&source.path)?);
        }
    }
    let result=json!({"libraryId":library,"albumIds":ids.into_iter().collect::<Vec<_>>()});
    app.emit("cloud-library-imported",&result).map_err(|e|e.to_string())?;
    Ok(result)
}

#[tauri::command]
pub async fn cloud_reconcile(app:tauri::AppHandle,state:tauri::State<'_,CloudState>,library_id:String)->Result<Value,String>{
    let session=api::read_session(&app,&state)?;
    let binding=load(&library_id,session.user_id)?.ok_or("请先关联当前桌面图库")?;
    reconcile(&app,&library_id,&binding)
}

#[tauri::command]
pub async fn cloud_catalog_poll(app:tauri::AppHandle,state:tauri::State<'_,CloudState>,library_id:String)->Result<Value,String>{
    if super::host::path()?.is_file(){return super::host::poll(&app,&state,&library_id).await;}
    crate::t_cmds::with_current_library(&library_id,||Ok(()))?;
    let Ok(session)=api::read_session(&app,&state) else{return Ok(Value::Null)};
    let Some(binding)=load(&library_id,session.user_id)? else{return Ok(Value::Null)};
    let profile=api::self_profile(&app,&state).await?;
    let jobs=api::authenticated(&app,&state,reqwest::Method::GET,"jobs/?page=1&page_size=30&mine=true",None).await?;
    let completed:Vec<_>=jobs["results"].as_array().into_iter().flatten().filter(|job|job["finished"]==true)
        .map(|job|json!([job["id"],job["finished_at"]])).collect();
    let stamp=json!([profile["photoCount"],completed]).to_string();
    let key=format!("{library_id}:{}",session.user_id);
    let changed={
        let mut stamps=state.catalog_stamp.lock().map_err(|_|"图库同步状态不可用")?;
        if stamps.get(&key)==Some(&stamp) {false}else{stamps.insert(key,stamp);true}
    };
    if changed {reconcile(&app,&library_id,&binding)}else{Ok(Value::Null)}
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn invalid_library_identifiers_cannot_escape_owned_directory(){
        assert!(home("../private",1).is_err());
        assert!(home("normal",0).is_err());
    }
    #[test]
    fn roots_are_deduplicated_and_owned_ancestors_rejected(){
        let base=Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().join("work/desktop-integration/unit").join(uuid::Uuid::new_v4().to_string());
        let source=base.join("originals");let child=source.join("child");let owned=base.join("views");
        fs::create_dir_all(&child).unwrap();fs::create_dir_all(&owned).unwrap();
        let item=|p:&Path|Source{name:"test".into(),path:display(p),album_id:None};
        let roots=normalized_sources(vec![item(&child),item(&source),item(&source)],&owned).unwrap();
        assert_eq!(roots.len(),1);
        assert_eq!(fs::canonicalize(&roots[0].path).unwrap(),fs::canonicalize(&source).unwrap());
        assert!(normalized_sources(vec![item(&base)],&owned).is_err());
    }
}

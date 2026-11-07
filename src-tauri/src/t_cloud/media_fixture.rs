//! Explicit generated media fixture; real parser/codecs/SQL, no GUI/physical-device claim.
use super::{media,native};
use crate::{t_config,t_sqlite};
use serde_json::{Value,json};
use std::{fs,io::{Read,Write},net::{TcpListener,TcpStream},path::PathBuf,time::{Duration,Instant}};

fn serve(mut stream:TcpStream,token:&str,manifest:&Value)->Result<(),String>{
    // Accepted Windows sockets inherit the listener's nonblocking mode.
    stream.set_nonblocking(false).map_err(|e|e.to_string())?;
    stream.set_read_timeout(Some(Duration::from_secs(10))).map_err(|e|e.to_string())?;
    stream.set_write_timeout(Some(Duration::from_secs(10))).map_err(|e|e.to_string())?;
    let mut size=[0;4];stream.read_exact(&mut size).map_err(|e|e.to_string())?;
    let size=u32::from_be_bytes(size) as usize;if !(1..=2*1024*1024).contains(&size){return Err("size".into());}
    let mut bytes=vec![0;size];stream.read_exact(&mut bytes).map_err(|e|e.to_string())?;
    let request:Value=serde_json::from_slice(&bytes).map_err(|e|e.to_string())?;
    let result=if !native::authorized(token,request["token"].as_str().unwrap_or("")){Err("本机凭据无效".into())}
        else if matches!(request["action"].as_str(),Some("media_index_photo"|"media_preview")){
            media::execute(&t_config::load_app_config()?,manifest,request["action"].as_str().unwrap(),&request["payload"])
        }else if matches!(request["action"].as_str(),Some("capture_time_scan"|"capture_time_snapshot")){
            super::capture_time_fixture::execute(manifest,request["action"].as_str().unwrap(),&request["payload"])
        }else if request["action"]=="copy_prepare" {
            let data=&request["payload"];
            let source=std::fs::canonicalize(data["source"].as_str().ok_or("fixture source")?).map_err(|e|e.to_string())?;
            let target=std::fs::canonicalize(data["target"].as_str().ok_or("fixture target")?).map_err(|e|e.to_string())?;
            let root=std::fs::canonicalize(manifest["work"].as_str().ok_or("fixture root")?).map_err(|e|e.to_string())?;
            if !source.starts_with(&root)||!target.starts_with(&root){return Err("Copy QA only accepts its generated directory".into());}
            crate::t_local_files::request(crate::t_copy_files::prepare(
                data["source"].as_str().ok_or("fixture source")?,data["target"].as_str().ok_or("fixture target")?,
                data["folder"].as_i64(),data["operation"].as_str().unwrap_or("import"),data["policy"].as_str().unwrap_or("keep_both"),
                data["raw"].as_bool().unwrap_or(false),data["batch"].as_str())?)
        }else if matches!(request["action"].as_str(),Some("motion_scan_fixture"|"motion_prepare_fixture")) {
            let data=&request["payload"];
            let root=fs::canonicalize(manifest["work"].as_str().ok_or("fixture root")?).map_err(|e|e.to_string())?;
            let file=fs::canonicalize(data["path"].as_str().ok_or("fixture path")?).map_err(|e|e.to_string())?;
            if !file.starts_with(&root){return Err("Motion QA only accepts generated fixture paths".into())}
            let id=data["file_id"].as_i64().ok_or("fixture file")?;
            let saved=t_sqlite::AFile::get_file_info(id)?.ok_or("fixture file missing")?;
            if fs::canonicalize(saved.file_path.as_deref().ok_or("fixture catalog path")?).map_err(|e|e.to_string())?!=file {
                return Err("Motion QA path does not match fixture catalog".into());
            }
            if request["action"]=="motion_scan_fixture" {
                let folder=saved.folder_id;
                let (_,status)=t_sqlite::AFile::add_to_db(folder,file.to_str().ok_or("fixture path invalid")?,1,chrono::Utc::now().timestamp())?;
                Ok(json!({"status":status}))
            } else {
                crate::t_cmds::prepare_motion_photo_video(id).map(|path|json!({"path":path}))
            }
        }else if request["action"]=="folder_operation_prepare" {
            let data=&request["payload"];let root=fs::canonicalize(manifest["work"].as_str().ok_or("fixture root")?).map_err(|e|e.to_string())?;
            let source=fs::canonicalize(data["folder_path"].as_str().ok_or("fixture source")?).map_err(|e|e.to_string())?;
            if !source.starts_with(&root)||data["scope"]!="folder" {return Err("Folder QA only accepts its generated tree".into());}
            if let Some(target)=data["target_path"].as_str(){
                if !fs::canonicalize(target).map_err(|e|e.to_string())?.starts_with(&root){return Err("Folder QA target is outside generated work".into());}
            }
            crate::t_local_files::request(data.clone())
        }else if request["action"]=="folder_copy_prepare" {
            let data=&request["payload"];
            let source=fs::canonicalize(data["source"].as_str().ok_or("fixture source")?).map_err(|e|e.to_string())?;
            let target=fs::canonicalize(data["target"].as_str().ok_or("fixture target")?).map_err(|e|e.to_string())?;
            let root=fs::canonicalize(manifest["work"].as_str().ok_or("fixture root")?).map_err(|e|e.to_string())?;
            if !source.starts_with(&root)||!target.starts_with(root){return Err("Folder copy QA only accepts generated directories".into());}
            crate::t_local_files::request(crate::t_import_tree::copy_prepare(data["source"].as_str().unwrap(),data["target"].as_str().unwrap(),
                data["album"].as_i64().ok_or("fixture album")?,data["policy"].as_str().unwrap_or("keep_both"),data["raw"].as_bool().unwrap_or(false))?)
        }else if request["action"]=="organize_prepare" {
            let data=&request["payload"];
            let source=fs::canonicalize(data["source"].as_str().ok_or("fixture source")?).map_err(|e|e.to_string())?;
            let target=fs::canonicalize(data["target"].as_str().ok_or("fixture target")?).map_err(|e|e.to_string())?;
            let root=fs::canonicalize(manifest["work"].as_str().ok_or("fixture root")?).map_err(|e|e.to_string())?;
            if !source.starts_with(&root)||!target.starts_with(root){return Err("Date QA only accepts generated directories".into());}
            let completed=data["completed"].as_array().map(|a|a.iter().filter_map(|v|v.as_str().map(str::to_string)).collect()).unwrap_or_default();
            crate::t_organize_sources::prepare(data["source"].as_str().unwrap(),data["target"].as_str().unwrap(),data["album"].as_i64().ok_or("fixture album")?,data["layout"].as_str().unwrap_or("day"),data["raw"].as_bool().unwrap_or(false),data["batch"].as_str().ok_or("fixture batch")?,&completed,&||false,&mut |_|{})
        }else if request["action"]=="organize_pending" {
            crate::t_organize_sources::pending().map(|v|json!({"batches":v}))
        }else if request["action"]=="source_url_prepare" {
            let data=&request["payload"];let url=reqwest::Url::parse(data["url"].as_str().ok_or("fixture URL")?).map_err(|e|e.to_string())?;
            if url.scheme()!="http"||url.host_str()!=Some("127.0.0.1"){return Err("URL QA only accepts an explicit loopback fixture".into());}
            let target=fs::canonicalize(data["target"].as_str().ok_or("fixture target")?).map_err(|e|e.to_string())?;
            let root=fs::canonicalize(manifest["work"].as_str().ok_or("fixture root")?).map_err(|e|e.to_string())?;
            if !target.starts_with(root){return Err("URL QA target must be generated".into());}
            let id=tokio::runtime::Handle::current().block_on(crate::t_cmds::prepare_url_import(
                url.as_str(),data["folder"].as_i64().ok_or("fixture folder")?,data["target"].as_str().unwrap().into(),"one".into(),false))?;
            crate::t_import_sources::prepare(&id).map(|v|json!({"id":id,"requests":v}))
        }else if request["action"]=="source_stage_begin" {
            let data=&request["payload"];let target=fs::canonicalize(data["target"].as_str().ok_or("fixture target")?).map_err(|e|e.to_string())?;
            let root=fs::canonicalize(manifest["work"].as_str().ok_or("fixture root")?).map_err(|e|e.to_string())?;
            if !target.starts_with(root){return Err("Staged QA target must be generated".into());}
            crate::t_import_sources::begin(data["folder"].as_i64().ok_or("fixture folder")?,data["target"].as_str().unwrap(),data["raw"].as_bool().unwrap_or(false)).map(|id|json!({"id":id}))
        }else if request["action"]=="source_stage_put" {
            let data=&request["payload"];let source=fs::canonicalize(data["source"].as_str().ok_or("fixture source")?).map_err(|e|e.to_string())?;
            let root=fs::canonicalize(manifest["work"].as_str().ok_or("fixture root")?).map_err(|e|e.to_string())?;
            if !source.starts_with(root){return Err("Staged QA only reads its generated inputs".into());}
            let bytes=fs::read(source).map_err(|e|e.to_string())?;
            crate::t_import_sources::put_modified(data["id"].as_str().ok_or("fixture batch")?,data["name"].as_str().ok_or("fixture name")?,&bytes,data["modifiedAt"].as_i64()).map(|_|json!({"saved":true}))
        }else if request["action"]=="source_stage_prepare" {
            crate::t_import_sources::prepare(request["payload"]["id"].as_str().ok_or("fixture batch")?).map(|v|json!({"requests":v}))
        }else if request["action"]=="source_stage_pending" {
            crate::t_import_sources::pending().map(|v|json!({"batches":v}))
        }else if request["action"]=="source_paths_prepare" {
            let data=&request["payload"];let root=fs::canonicalize(manifest["work"].as_str().ok_or("fixture root")?).map_err(|e|e.to_string())?;
            let paths=data["paths"].as_array().ok_or("fixture paths")?.iter().map(|v|{let p=fs::canonicalize(v.as_str().ok_or("fixture path")?).map_err(|e|e.to_string())?;if !p.starts_with(&root){return Err("Clipboard QA only accepts generated paths".to_string());}Ok(p)}).collect::<Result<Vec<_>,String>>()?;
            let target=fs::canonicalize(data["target"].as_str().ok_or("fixture target")?).map_err(|e|e.to_string())?;if !target.starts_with(root){return Err("Clipboard QA target must be generated".into());}
            crate::t_import_sources::seal_paths(&paths,data["folder"].as_i64().ok_or("fixture folder")?,data["target"].as_str().unwrap(),data["raw"].as_bool().unwrap_or(false)).map(|v|json!({"requests":v}))
        }else if request["action"]=="file_name_keys" {
            native::file_name_keys(&request["payload"])
        }else{Err("Explicit QA fixture serves real native media/time/copy only; AI/model inference is not simulated".into())};
    let response=match result{Ok(value)=>json!({"ok":true,"value":value}),Err(error)=>json!({"ok":false,"error":error})};
    let bytes=serde_json::to_vec(&response).map_err(|e|e.to_string())?;if bytes.len()>256*1024{return Err("reply size".into());}
    stream.write_all(&(bytes.len()as u32).to_be_bytes()).map_err(|e|e.to_string())?;
    stream.write_all(&bytes).map_err(|e|e.to_string())?;stream.shutdown(std::net::Shutdown::Write).map_err(|e|e.to_string())
}

#[test]
#[ignore="explicit generated media fixture with bounded lifetime"]
fn shared_media_native_fixture_service(){
    let spec:Value=serde_json::from_slice(&fs::read(std::env::var("FUSION_MEDIA_FIXTURE").expect("explicit fixture manifest")).unwrap()).unwrap();
    let work=PathBuf::from(spec["work"].as_str().unwrap());
    let allowed=PathBuf::from(env!("CARGO_MANIFEST_DIR")).parent().unwrap().join("work/integration-phase17").canonicalize().unwrap();
    fs::create_dir_all(&work).unwrap();assert!(work.canonicalize().unwrap().starts_with(allowed));
    crate::t_import_sources::set_fixture_cache(work.join("cache"));
    crate::t_import_tree::set_fixture_cache(work.join("cache"));
    t_config::set_fixture_cache_dir(work.join("cache"));
    let runtime=tokio::runtime::Runtime::new().unwrap();let _entered=runtime.enter();crate::t_video::init_test_ffmpeg_path();
    t_config::set_app_identifier(&format!("local.photofusion.media.qa.{}",uuid::Uuid::new_v4()));
    let mut config=t_config::AppConfig::default();config.db_storage_dir=Some(work.join("catalogs").to_string_lossy().into_owned());config.libraries.clear();
    for id in ["one","two"]{config.libraries.push(t_config::Library{id:id.into(),name:format!("Media fixture {id}"),created_at:chrono::Utc::now().timestamp(),state:t_config::LibraryState::default(),hidden:false});}
    let mut libraries=Vec::new();
    for id in ["one","two"]{
        config.current_library_id=id.into();t_config::save_app_config(&config).unwrap();t_sqlite::clear_conn_pool();t_sqlite::create_db().unwrap();
        let upload=work.join(id).join("upload");fs::create_dir_all(&upload).unwrap();
        let path=upload.to_str().unwrap();let album=t_sqlite::Album::get_all_albums().unwrap().into_iter().find(|a|a.path==path).unwrap_or_else(||t_sqlite::Album::add_album_to_db(path).unwrap());
        t_sqlite::AFolder::add_to_db(album.id.unwrap(),path).unwrap();
        libraries.push(json!({"id":id,"name":format!("Generated {id}"),"database":crate::t_storage::get_library_db_path(id).unwrap(),"uploadPath":upload,"uploadView":upload.parent().unwrap()}));
    }
    config.current_library_id="one".into();t_config::save_app_config(&config).unwrap();t_sqlite::clear_conn_pool();
    let listener=TcpListener::bind((std::net::Ipv4Addr::LOCALHOST,0)).unwrap();listener.set_nonblocking(true).unwrap();
    let token=format!("{}{}",uuid::Uuid::new_v4().simple(),uuid::Uuid::new_v4().simple());
    let manifest=json!({"nativeBridge":{"protocol":1,"port":listener.local_addr().unwrap().port(),"token":token},"libraries":libraries,"cachePath":work.join("cache"),"work":work,"appConfig":t_config::get_app_data_dir().unwrap().join("app-config.json")});
    fs::write(work.join("native-ready-private.json"),serde_json::to_vec_pretty(&manifest).unwrap()).unwrap();
    let deadline=Instant::now()+Duration::from_secs(10800);
    while Instant::now()<deadline&&!work.join("native.stop").exists(){match listener.accept(){Ok((stream,addr))=>{if addr.ip().is_loopback(){if let Err(error)=serve(stream,&token,&manifest){eprintln!("Native media QA connection: {error}");}}},Err(e)if e.kind()==std::io::ErrorKind::WouldBlock=>std::thread::sleep(Duration::from_millis(20)),Err(e)=>panic!("media fixture:{e}")}}
}

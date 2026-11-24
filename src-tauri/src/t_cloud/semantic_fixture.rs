//! Real loaded image encoder + native source renderer, generated profile only.
//! This fixture is not a Tauri-window/physical-phone acceptance test.
use crate::{t_ai::AiEngine,t_config,t_sqlite,t_storage,t_utils};
use super::{media,native};
use base64::Engine;
use serde_json::{json,Value};
use std::{fs,io::{Read,Write},net::{TcpListener,TcpStream},path::PathBuf,time::{Duration,Instant}};

fn serve(mut stream:TcpStream,token:&str,manifest:&Value,engine:&mut AiEngine)->Result<(),String>{
    stream.set_nonblocking(false).map_err(|e|e.to_string())?;stream.set_read_timeout(Some(Duration::from_secs(30))).map_err(|e|e.to_string())?;
    let mut size=[0;4];stream.read_exact(&mut size).map_err(|e|e.to_string())?;let size=u32::from_be_bytes(size) as usize;
    if !(1..=2*1024*1024).contains(&size){return Err("frame".into());}
    let mut bytes=vec![0;size];stream.read_exact(&mut bytes).map_err(|e|e.to_string())?;let request:Value=serde_json::from_slice(&bytes).map_err(|e|e.to_string())?;
    let data=&request["payload"];let action=request["action"].as_str().unwrap_or("");
    let result=if !native::authorized(token,request["token"].as_str().unwrap_or("")){Err("本机凭据无效".into())}
        else if matches!(action,"discovery_register"|"discovery_fixture_candidate"){super::discovery_candidate::register(&t_config::load_app_config()?,manifest,data)}
        else if action=="discovery_fixture_identity"{
            let path=fs::canonicalize(data["path"].as_str().ok_or("fixture path")?).map_err(|e|e.to_string())?;
            let work=fs::canonicalize(manifest["work"].as_str().ok_or("fixture root")?).map_err(|e|e.to_string())?;
            if !path.starts_with(work){Err("fixture path outside generated root".into())}
            else{super::discovery_candidate::identity_report(&path)}
        }
        else if action=="file_name_keys"{native::file_name_keys(data)}
        else if action=="copy_prepare"{
            let source=fs::canonicalize(data["source"].as_str().ok_or("fixture source")?).map_err(|e|e.to_string())?;
            let target=fs::canonicalize(data["target"].as_str().ok_or("fixture target")?).map_err(|e|e.to_string())?;
            let work=fs::canonicalize(manifest["work"].as_str().ok_or("fixture root")?).map_err(|e|e.to_string())?;
            if !source.starts_with(&work)||!target.starts_with(&work){Err("Copy QA only accepts its generated directory".into())}
            else{crate::t_local_files::request(crate::t_copy_files::prepare(
                data["source"].as_str().ok_or("fixture source")?,data["target"].as_str().ok_or("fixture target")?,
                data["folder"].as_i64(),data["operation"].as_str().unwrap_or("import"),data["policy"].as_str().unwrap_or("keep_both"),
                data["raw"].as_bool().unwrap_or(false),data["batch"].as_str())?)}
        }
        else if action=="semantic_preview"{media::execute(&t_config::load_app_config()?,manifest,action,data)}
        else if action=="status"{Ok(json!({"engine":"photo-fusion-native","loaded":engine.is_loaded(),"vision_key":engine.vision_model_key(),"version":env!("CARGO_PKG_VERSION")}))}
        else if action=="search_text"{engine.shared_search_text(data["text"].as_str().ok_or("text")?)}
        else if matches!(action,"search_rank"|"search_topk"|"search_revision"){super::search::execute(&t_config::load_app_config()?,action,data)}
        else if action=="search_fixture_metrics"{Ok(json!({"scoreVisits":t_sqlite::shared_score_visits(data["reset"].as_bool().unwrap_or(false))}))}
        else if action=="search_fixture_reference"{
            let config=t_config::load_app_config()?;let library=data["library"].as_str().ok_or("library")?;
            let conn=super::scenes::open(&config,library)?;
            let text=data["text"].as_str().ok_or("text")?;let vector=engine.encode_search_text(text)?;
            let threshold=data.get("threshold").and_then(Value::as_f64).map(|v|v as f32);
            let ranks=t_sqlite::AFile::shared_image_rank_ids(&conn,&vector,threshold,0)?;
            Ok(json!({"ranks":ranks,"current_library":config.current_library_id}))
        }
        else if action=="image" {
            let bytes=base64::engine::general_purpose::STANDARD.decode(data["image"].as_str().ok_or("image")?).map_err(|e|e.to_string())?;
            engine.encode_image_from_bytes(&bytes).map(|embedding|json!({"embedding":embedding,"vision_key":engine.vision_model_key()}))
        }else if action=="text"{engine.encode_text(data["text"].as_str().ok_or("text")?).map(|embedding|json!({"embedding":embedding}))}
        else if action=="semantic_fixture_scan"{
            let library=data["library"].as_str().filter(|id|matches!(*id,"one"|"two")).ok_or("fixture library")?;
            let mut config=t_config::load_app_config()?;config.current_library_id=library.into();t_config::save_app_config(&config)?;t_sqlite::clear_conn_pool();
            let upload=manifest["libraries"].as_array().unwrap().iter().find(|l|l["id"]==library).unwrap()["uploadPath"].as_str().unwrap();
            let album=t_sqlite::Album::get_all_albums()?.into_iter().find(|a|a.path==upload).ok_or("fixture album")?;
            let folder=t_sqlite::AFolder::add_to_db(album.id.unwrap(),upload)?;
            let (files,_,_)=t_utils::get_folder_files(0,0,0,folder.id.unwrap(),upload,false);
            Ok(json!({"files":files.len()}))
        }else{Err("Explicit generated semantic fixture only".into())};
    let reply=match result{Ok(value)=>json!({"ok":true,"value":value}),Err(error)=>json!({"ok":false,"error":error})};
    let bytes=serde_json::to_vec(&reply).map_err(|e|e.to_string())?;if bytes.len()>256*1024{return Err("reply".into());}
    stream.write_all(&(bytes.len() as u32).to_be_bytes()).map_err(|e|e.to_string())?;stream.write_all(&bytes).map_err(|e|e.to_string())?;Ok(())
}

#[test]
#[ignore="Explicit generated catalogs, pinned real weights and bounded service"]
fn shared_semantic_real_native_fixture_service(){
    let spec:Value=serde_json::from_slice(&fs::read(std::env::var("FUSION_SEMANTIC_FIXTURE").expect("explicit generated manifest")).unwrap()).unwrap();
    let work=PathBuf::from(spec["work"].as_str().unwrap()).canonicalize().unwrap();
    let root=PathBuf::from(env!("CARGO_MANIFEST_DIR")).parent().unwrap().join("work").canonicalize().unwrap();
    assert!(["integration-phase35","integration-phase37","integration-phase38","integration-phase39","integration-phase41","phase5"].iter().any(|name|work.starts_with(root.join(name))) || work.starts_with(root.join("phase7")));
    let resources=PathBuf::from(spec["resources"].as_str().unwrap());let mut engine=AiEngine::new();engine.load_models_from_directory(&resources).unwrap();
    let runtime=tokio::runtime::Runtime::new().unwrap();let _entered=runtime.enter();crate::t_video::init_test_ffmpeg_path();
    t_config::set_app_identifier(&format!("local.photofusion.semantic.qa.{}",uuid::Uuid::new_v4()));
    let mut config=t_config::AppConfig::default();config.db_storage_dir=Some(work.join("catalogs").to_string_lossy().into_owned());config.libraries.clear();
    let mut libraries=Vec::new();
    for id in ["one","two"]{
        config.libraries.push(t_config::Library{id:id.into(),name:format!("Generated semantic {id}"),created_at:chrono::Utc::now().timestamp(),state:t_config::LibraryState::default(),hidden:false});
        config.current_library_id=id.into();t_config::save_app_config(&config).unwrap();t_sqlite::clear_conn_pool();t_sqlite::create_db().unwrap();
        let upload=work.join(id).join("upload");fs::create_dir_all(&upload).unwrap();let path=upload.to_str().unwrap();
        let album=t_sqlite::Album::get_all_albums().unwrap().into_iter().find(|a|a.path==path).unwrap_or_else(||t_sqlite::Album::add_album_to_db(path).unwrap());
        let folder=t_sqlite::AFolder::add_to_db(album.id.unwrap(),path).unwrap();let _=t_utils::get_folder_files(0,0,0,folder.id.unwrap(),path,false);
        libraries.push(json!({"id":id,"name":format!("Generated semantic {id}"),"database":t_storage::get_library_db_path(id).unwrap(),"uploadPath":upload,"uploadView":upload.parent().unwrap()}));
    }
    config.current_library_id="one".into();t_config::save_app_config(&config).unwrap();t_sqlite::clear_conn_pool();
    let listener=TcpListener::bind((std::net::Ipv4Addr::LOCALHOST,0)).unwrap();listener.set_nonblocking(true).unwrap();let token=format!("{}{}",uuid::Uuid::new_v4().simple(),uuid::Uuid::new_v4().simple());
    let manifest=json!({"nativeBridge":{"protocol":1,"port":listener.local_addr().unwrap().port(),"token":token},"libraries":libraries,"cachePath":work.join("cache"),"work":work});
    fs::write(work.join("native-ready-private.json"),serde_json::to_vec_pretty(&manifest).unwrap()).unwrap();
    let until=Instant::now()+Duration::from_secs(10800);
    while Instant::now()<until&&!work.join("native.stop").exists(){match listener.accept(){Ok((stream,addr))=>{if addr.ip().is_loopback(){if let Err(error)=serve(stream,&token,&manifest,&mut engine){eprintln!("semantic fixture:{error}");}}},Err(e)if e.kind()==std::io::ErrorKind::WouldBlock=>std::thread::sleep(Duration::from_millis(20)),Err(e)=>panic!("semantic fixture:{e}")}}
}

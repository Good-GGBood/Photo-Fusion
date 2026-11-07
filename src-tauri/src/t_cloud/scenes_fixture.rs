//! Explicit real-model fixture. It never borrows the user's app/config/catalog.
use crate::{t_ai::AiEngine,t_common,t_config,t_sqlite,t_storage,t_utils};
use super::{native,scenes};
use serde_json::{json,Value};
use std::{fs,io::{Read,Write},net::{TcpListener,TcpStream},path::PathBuf,time::{Duration,Instant}};

fn serve(mut stream:TcpStream,token:&str,config:&t_config::AppConfig,engine:&mut AiEngine,key:&str)->Result<(),String>{
    stream.set_nonblocking(false).map_err(|e|e.to_string())?;
    stream.set_read_timeout(Some(Duration::from_secs(15))).map_err(|e|e.to_string())?;
    stream.set_write_timeout(Some(Duration::from_secs(15))).map_err(|e|e.to_string())?;
    let mut size=[0;4];stream.read_exact(&mut size).map_err(|e|e.to_string())?;let size=u32::from_be_bytes(size) as usize;
    if !(1..=2*1024*1024).contains(&size){return Err("size".into());}
    let mut bytes=vec![0;size];stream.read_exact(&mut bytes).map_err(|e|e.to_string())?;let request:Value=serde_json::from_slice(&bytes).map_err(|e|e.to_string())?;
    let action=request["action"].as_str().unwrap_or("");
    let result=if !native::authorized(token,request["token"].as_str().unwrap_or("")){Err("本机凭据无效".into())}
        else if matches!(action,"scene_manifest"|"scene_page"){scenes::execute_with_engine(config,engine,key,action,&request["payload"])}
        else if action=="scene_fixture_text"{
            let text=request["payload"]["text"].as_str().filter(|v|v.len()<=500).ok_or("text")?;
            engine.encode_text(text).map(|embedding|json!({"embedding":embedding}))
        }else{Err("Explicit fixture serves real native scenes/text only, never simulated AI".into())};
    let reply=match result{Ok(value)=>json!({"ok":true,"value":value}),Err(error)=>json!({"ok":false,"error":error})};
    let bytes=serde_json::to_vec(&reply).map_err(|e|e.to_string())?;if bytes.len()>256*1024{return Err("reply size".into());}
    stream.write_all(&(bytes.len() as u32).to_be_bytes()).map_err(|e|e.to_string())?;stream.write_all(&bytes).map_err(|e|e.to_string())?;stream.shutdown(std::net::Shutdown::Write).map_err(|e|e.to_string())
}

#[test]
#[ignore="Explicit generated work and pinned real ONNX assets; bounded lifetime"]
fn shared_scenes_real_native_fixture_service(){
    let spec:Value=serde_json::from_slice(&fs::read(std::env::var("FUSION_SCENE_FIXTURE").expect("explicit work manifest")).unwrap()).unwrap();
    let work=PathBuf::from(spec["work"].as_str().unwrap());fs::create_dir_all(&work).unwrap();
    let allowed=PathBuf::from(env!("CARGO_MANIFEST_DIR")).parent().unwrap().join("work/integration-phase30").canonicalize().unwrap();assert!(work.canonicalize().unwrap().starts_with(allowed));
    let resources=PathBuf::from(spec["resources"].as_str().unwrap());let mut engine=AiEngine::new();engine.load_models_from_directory(&resources).unwrap();
    let key=engine.scene_model_key_from_paths(&resources.join(t_common::AI_TEXT_MODEL),&resources.join(t_common::AI_TOKENIZER)).unwrap();
    let runtime=tokio::runtime::Runtime::new().unwrap();let _entered=runtime.enter();crate::t_video::init_test_ffmpeg_path();
    t_config::set_app_identifier(&format!("local.photofusion.scenes.qa.{}",uuid::Uuid::new_v4()));
    let mut config=t_config::AppConfig::default();config.db_storage_dir=Some(work.join("catalogs").to_string_lossy().into_owned());config.libraries.clear();
    for id in ["one","two"]{config.libraries.push(t_config::Library{id:id.into(),name:format!("Generated scenes {id}"),created_at:chrono::Utc::now().timestamp(),state:t_config::LibraryState::default(),hidden:false});}
    let mut libraries=Vec::new();
    for id in ["one","two"]{
        config.current_library_id=id.into();t_config::save_app_config(&config).unwrap();t_sqlite::clear_conn_pool();t_sqlite::create_db().unwrap();
        let upload=work.join(id).join("upload");fs::create_dir_all(&upload).unwrap();let path=upload.to_str().unwrap();
        let album=t_sqlite::Album::get_all_albums().unwrap().into_iter().find(|a|a.path==path).unwrap_or_else(||t_sqlite::Album::add_album_to_db(path).unwrap());
        let folder=t_sqlite::AFolder::add_to_db(album.id.unwrap(),path).unwrap();let (files,_,_)=t_utils::get_folder_files(0,0,0,folder.id.unwrap(),path,false);
        for file in files{
            if t_sqlite::AFile::get_embedding_by_id(file.id.unwrap()).is_err(){
                let vector=engine.encode_image_from_bytes(&fs::read(upload.join(&file.name)).unwrap()).unwrap();
                t_sqlite::AFile::update_embedding(file.id.unwrap(),vector).unwrap();
            }
        }
        libraries.push(json!({"id":id,"name":format!("Generated scenes {id}"),"database":t_storage::get_library_db_path(id).unwrap(),"uploadPath":upload,"uploadView":upload.parent().unwrap()}));
    }
    config.current_library_id="one".into();t_config::save_app_config(&config).unwrap();t_sqlite::clear_conn_pool();
    let listener=TcpListener::bind((std::net::Ipv4Addr::LOCALHOST,0)).unwrap();listener.set_nonblocking(true).unwrap();let token=format!("{}{}",uuid::Uuid::new_v4().simple(),uuid::Uuid::new_v4().simple());
    fs::write(work.join("native-ready-private.json"),serde_json::to_vec_pretty(&json!({"nativeBridge":{"protocol":1,"port":listener.local_addr().unwrap().port(),"token":token},"libraries":libraries,"cachePath":work.join("cache"),"work":work})).unwrap()).unwrap();
    let until=Instant::now()+Duration::from_secs(10800);
    while Instant::now()<until&&!work.join("native.stop").exists(){match listener.accept(){Ok((stream,addr))=>{if addr.ip().is_loopback(){if let Err(error)=serve(stream,&token,&config,&mut engine,&key){eprintln!("scene fixture: {error}");}}},Err(e)if e.kind()==std::io::ErrorKind::WouldBlock=>std::thread::sleep(Duration::from_millis(20)),Err(e)=>panic!("scene fixture: {e}")}}
}

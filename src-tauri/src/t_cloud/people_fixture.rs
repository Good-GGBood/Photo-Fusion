//! Explicit real-model integration server for generated/public QA sources only.
//! No window/UI or complete native-app E2E claim; excluded from shipped builds.
use super::{faces,native};
use crate::{t_config,t_sqlite,t_utils,t_face};
use serde_json::{Value,json};
use std::{fs,io::{Read,Write},net::{TcpListener,TcpStream},path::PathBuf,sync::{Arc,Mutex},time::{Duration,Instant}};

fn serve(mut stream:TcpStream,token:&str,engine:&mut t_face::FaceEngine,status:Arc<Mutex<bool>>)->Result<(),String>{
    stream.set_nonblocking(false).map_err(|e|e.to_string())?;
    stream.set_read_timeout(Some(Duration::from_secs(8))).map_err(|e|e.to_string())?;stream.set_write_timeout(Some(Duration::from_secs(8))).map_err(|e|e.to_string())?;
    let mut size=[0;4];stream.read_exact(&mut size).map_err(|e|e.to_string())?;
    let size=u32::from_be_bytes(size) as usize;if !(1..=2*1024*1024).contains(&size){return Err("size".into());}
    let mut bytes=vec![0;size];stream.read_exact(&mut bytes).map_err(|e|e.to_string())?;let request:Value=serde_json::from_slice(&bytes).map_err(|e|e.to_string())?;
    let data=&request["payload"];let action=request["action"].as_str().unwrap_or("");
    let config=t_config::load_app_config()?;
    let result=if !native::authorized(token,request["token"].as_str().unwrap_or("")){Err("本机凭据无效".into())}else{match action{
        "face_crop"=>faces::crop(data),
        "face_index_photo"=>faces::index_with_engine(&config,engine,data),
        "face_cluster"|"face_cluster_cancel"=>faces::cluster_with_status(config,data,action=="face_cluster_cancel",status),
        _=>Err("This explicit QA harness serves real native face operations only".into())
    }};
    let reply=match result{Ok(value)=>json!({"ok":true,"value":value}),Err(error)=>json!({"ok":false,"error":error})};
    let bytes=serde_json::to_vec(&reply).map_err(|e|e.to_string())?;if bytes.len()>256*1024{return Err("reply size".into());}
    stream.write_all(&(bytes.len()as u32).to_be_bytes()).map_err(|e|e.to_string())?;stream.write_all(&bytes).map_err(|e|e.to_string())?;stream.shutdown(std::net::Shutdown::Write).map_err(|e|e.to_string())
}

#[test]
#[ignore = "explicit isolated real-model integration service with bounded lifetime"]
fn shared_face_native_fixture_service(){
    let manifest=PathBuf::from(std::env::var("FUSION_PEOPLE_FIXTURE").expect("explicit work fixture manifest required"));
    let spec:Value=serde_json::from_slice(&fs::read(&manifest).unwrap()).unwrap();let work=PathBuf::from(spec["work"].as_str().unwrap());
    assert!(work.is_absolute()&&work.components().any(|p|p.as_os_str()=="work"));fs::create_dir_all(&work).unwrap();
    let runtime=tokio::runtime::Runtime::new().unwrap();let _entered=runtime.enter();crate::t_video::init_test_ffmpeg_path();
    t_config::set_app_identifier(&format!("local.photofusion.people.qa.{}",uuid::Uuid::new_v4()));
    let mut config=t_config::AppConfig::default();config.db_storage_dir=Some(work.join("catalogs").to_string_lossy().into_owned());config.libraries.clear();
    for lib in ["one","two"] {config.libraries.push(t_config::Library{id:lib.into(),name:if lib=="one"{"人物测试图库".into()}else{"私有人物测试图库".into()},created_at:chrono::Utc::now().timestamp(),state:t_config::LibraryState::default(),hidden:false});}
    let mut libraries=Vec::new();
    for lib in ["one","two"] {
        config.current_library_id=lib.into();t_config::save_app_config(&config).unwrap();t_sqlite::clear_conn_pool();t_sqlite::create_db().unwrap();
        let root=work.join(lib).join("originals");fs::create_dir_all(&root).unwrap();
        let inputs=PathBuf::from(spec["inputs"].as_str().unwrap()).join(lib);
        for entry in fs::read_dir(inputs).unwrap(){let entry=entry.unwrap();assert!(entry.file_type().unwrap().is_file());let target=root.join(entry.file_name());if target.exists(){assert_eq!(fs::read(entry.path()).unwrap(),fs::read(target).unwrap());}else{fs::copy(entry.path(),target).unwrap();}}
        let path=root.to_str().unwrap();let existing=t_sqlite::open_conn().unwrap().query_row("SELECT COUNT(*) FROM afiles",[],|r|r.get::<_,i64>(0)).unwrap();let album=t_sqlite::Album::get_all_albums().unwrap().into_iter().find(|album|album.path==path).unwrap_or_else(||t_sqlite::Album::add_album_to_db(path).unwrap());let folder=t_sqlite::AFolder::add_to_db(album.id.unwrap(),path).unwrap();
        let (files,added,_)=t_utils::get_folder_files(0,0,0,folder.id.unwrap(),path,false);assert_eq!(files.len(),existing as usize+added as usize);
        let upload=work.join(lib).join("upload");fs::create_dir_all(&upload).unwrap();
        libraries.push(json!({"id":lib,"name":if lib=="one"{"人物测试图库"}else{"私有人物测试图库"},"database":crate::t_storage::get_library_db_path(lib).unwrap(),"uploadPath":upload,"uploadView":upload.parent().unwrap()}));
    }
    config.current_library_id="one".into();t_config::save_app_config(&config).unwrap();t_sqlite::clear_conn_pool();
    let mut engine=t_face::FaceEngine::new();engine.load_models_from_directory(&PathBuf::from(spec["models"].as_str().unwrap())).unwrap();assert!(engine.is_loaded());
    let listener=TcpListener::bind((std::net::Ipv4Addr::LOCALHOST,0)).unwrap();listener.set_nonblocking(true).unwrap();let token=format!("{}{}",uuid::Uuid::new_v4().simple(),uuid::Uuid::new_v4().simple());
    fs::write(work.join("native-ready-private.json"),serde_json::to_vec_pretty(&json!({"nativeBridge":{"protocol":1,"port":listener.local_addr().unwrap().port(),"token":token},"libraries":libraries,"appConfig":t_config::get_app_data_dir().unwrap().join("app-config.json"),"work":work})).unwrap()).unwrap();
    println!("NATIVE PEOPLE FIXTURE READY: real bundled models, scanner and isolated native catalogs");
    let status=Arc::new(Mutex::new(false));let deadline=Instant::now()+Duration::from_secs(10800);
    while Instant::now()<deadline&&!work.join("native.stop").exists(){match listener.accept(){Ok((stream,address))=>{if address.ip().is_loopback(){let _=serve(stream,&token,&mut engine,status.clone());}},Err(e)if e.kind()==std::io::ErrorKind::WouldBlock=>std::thread::sleep(Duration::from_millis(20)),Err(e)=>panic!("face fixture: {e}")}}
}

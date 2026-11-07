//! Explicit integration harness, excluded from the shipped executable. The
//! service calls the same native rule dispatcher against fresh native catalogs.
use super::{native,smart};
use crate::{t_config,t_sqlite,t_utils};
use serde_json::{json,Value};
use std::{fs,io::{Read,Write},net::{TcpListener,TcpStream},path::PathBuf,time::{Duration,Instant}};

fn respond(mut stream:TcpStream,token:&str)->Result<(),String>{
    // Windows accepted sockets inherit the listener's nonblocking mode. The
    // listener polls a stop sentinel, but a framed request must read in full.
    stream.set_nonblocking(false).map_err(|e|e.to_string())?;
    stream.set_read_timeout(Some(Duration::from_secs(8))).map_err(|e|e.to_string())?;
    stream.set_write_timeout(Some(Duration::from_secs(8))).map_err(|e|e.to_string())?;
    let mut size=[0u8;4];stream.read_exact(&mut size).map_err(|e|e.to_string())?;
    let size=u32::from_be_bytes(size) as usize;if !(1..=2*1024*1024).contains(&size){return Err("size".into());}
    let mut bytes=vec![0u8;size];stream.read_exact(&mut bytes).map_err(|e|e.to_string())?;
    let request:Value=serde_json::from_slice(&bytes).map_err(|e|e.to_string())?;
    let action=request["action"].as_str().unwrap_or("");
    let result=if !native::authorized(token,request["token"].as_str().unwrap_or("")){Err("本机凭据无效".into())}
        else if matches!(action,"smart_album_manifest"|"smart_album_list"|"smart_album_page"){smart::execute(action,&request["payload"])}
        else{Err("Integration harness only serves native saved rules".into())};
    let reply=match result{Ok(value)=>json!({"ok":true,"value":value}),Err(error)=>json!({"ok":false,"error":error})};
    let bytes=serde_json::to_vec(&reply).map_err(|e|e.to_string())?;if bytes.len()>256*1024{return Err("reply too large".into());}
    stream.write_all(&(bytes.len() as u32).to_be_bytes()).map_err(|e|e.to_string())?;stream.write_all(&bytes).map_err(|e|e.to_string())?;
    stream.shutdown(std::net::Shutdown::Write).map_err(|e|e.to_string())
}

#[test]
#[ignore = "explicit generated native integration server; bounded lifetime, no production debug entry"]
fn smart_native_fixture_service(){
    let manifest=PathBuf::from(std::env::var("FUSION_SMART_FIXTURE").expect("explicit work fixture path required"));
    let spec:Value=serde_json::from_slice(&fs::read(&manifest).unwrap()).unwrap();let work=PathBuf::from(spec["work"].as_str().unwrap());
    assert!(work.is_absolute()&&work.components().any(|p|p.as_os_str()=="work"));fs::create_dir_all(&work).unwrap();
    let runtime=tokio::runtime::Runtime::new().unwrap();let _entered=runtime.enter();crate::t_video::init_test_ffmpeg_path();
    let identifier=format!("local.photofusion.rules.qa.{}",uuid::Uuid::new_v4());t_config::set_app_identifier(&identifier);
    let mut config=t_config::AppConfig::default();config.db_storage_dir=Some(work.join("catalogs").to_string_lossy().into_owned());config.libraries.clear();
    for id in ["one","two"]{
        let mut state=t_config::LibraryState::default();
        let mut rules=Vec::new();
        let total=if id=="one"{12}else{1};
        for i in 0..total{
            rules.push(json!({"id":format!("{id}-rule-{i}"),"name":if id=="two"{"未授权图库规则".to_string()}else if i==0{"收藏的照片".to_string()}else if i==1{"旅行标签".to_string()}else if i==2{"失效规则示例".to_string()}else{format!("测试规则 {:02}",i+1)},"description":"Generated integration fixture",
                "query":{"version":1,"match":"all","rules":[{"id":"condition","field":if i==1{"tag"}else if i==2{"unsupported_fixture_field"}else{"favorite"},"operator":if i==1{"has"}else{"is"},"value":if i==1{json!(1)}else{json!(true)}}]},"sort":{"type":3,"order":0}}));
        }
        state.smart_albums=serde_json::from_value(json!(rules)).unwrap();
        config.libraries.push(t_config::Library{id:id.into(),name:if id=="one"{"规则测试图库".into()}else{"私有测试图库".into()},created_at:chrono::Utc::now().timestamp(),state,hidden:false});
    }
    let mut libraries=Vec::new();
    for id in ["one","two"]{
        config.current_library_id=id.into();t_config::save_app_config(&config).unwrap();t_sqlite::clear_conn_pool();t_sqlite::create_db().unwrap();
        let root=work.join(id).join("originals");fs::create_dir_all(&root).unwrap();let total=if id=="one"{135}else{3};
        for i in 0..total{
            image::RgbImage::from_pixel(320,240,image::Rgb([((i*19)%250) as u8,((i*37)%250) as u8,110])).save(root.join(format!("native-rule-{i:03}.jpg"))).unwrap();
        }
        let path=root.to_str().unwrap();let album=t_sqlite::Album::add_album_to_db(path).unwrap();let folder=t_sqlite::AFolder::add_to_db(album.id.unwrap(),path).unwrap();
        let (files,added,_)=t_utils::get_folder_files(0,0,0,folder.id.unwrap(),path,false);assert_eq!(added,total);
        let ids=files.iter().map(|file|file.id.unwrap()).collect::<Vec<_>>();let tag=t_sqlite::ATag::add("旅行",None).unwrap();assert_eq!(tag.id,1);
        t_sqlite::ATag::apply_to_files(&ids[..3],&[tag.id],&[]).unwrap();
        {
            let c=t_sqlite::open_conn().unwrap();c.execute_batch(include_str!("../../../deployment/librephotos/fusion_revisions.sql")).unwrap();
            c.execute("UPDATE afiles SET is_favorite=(id%2=0),taken_date=1700000000+id*3600",[]).unwrap();
        }
        crate::t_fusion::fusion_save_event(id.into(),"gap:36:first:1".into(),"测试照片事件".into(),ids[..3].to_vec()).unwrap();
        let upload=work.join(id).join("upload");fs::create_dir_all(&upload).unwrap();
        libraries.push(json!({"id":id,"name":if id=="one"{"规则测试图库"}else{"私有测试图库"},"database":crate::t_storage::get_library_db_path(id).unwrap(),"uploadPath":upload,"uploadView":upload.parent().unwrap()}));
    }
    config.current_library_id="one".into();t_config::save_app_config(&config).unwrap();t_sqlite::clear_conn_pool();
    let listener=TcpListener::bind((std::net::Ipv4Addr::LOCALHOST,0)).unwrap();listener.set_nonblocking(true).unwrap();
    let token=format!("{}{}",uuid::Uuid::new_v4().simple(),uuid::Uuid::new_v4().simple());
    let ready=work.join("native-ready-private.json");fs::write(&ready,serde_json::to_vec_pretty(&json!({"nativeBridge":{"protocol":1,"port":listener.local_addr().unwrap().port(),"token":token},"libraries":libraries,"appConfig":t_config::get_app_data_dir().unwrap().join("app-config.json"),"work":work})).unwrap()).unwrap();
    println!("NATIVE RULE FIXTURE READY: generated native databases/scanner; private connection manifest saved under work");
    let deadline=Instant::now()+Duration::from_secs(10800);
    while Instant::now()<deadline && !work.join("native.stop").exists(){
        match listener.accept(){Ok((stream,address))=>{if address.ip().is_loopback(){let _=respond(stream,&token);}},Err(e) if e.kind()==std::io::ErrorKind::WouldBlock=>std::thread::sleep(Duration::from_millis(20)),Err(e)=>panic!("fixture listener: {e}")}
    }
}

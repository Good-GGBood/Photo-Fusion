//! Derived scene membership uses the original themes, active text model and afiles.embeds.
//! Read-only, explicitly scoped connections; no alternate image index or model.
use crate::{t_ai::AiEngine,t_config,t_sqlite::AFile,t_storage};
use rusqlite::{Connection,OpenFlags};
use serde::Deserialize;
use serde_json::{json,Value};
use sha2::{Digest,Sha256};
use std::{path::Path,sync::{LazyLock,Mutex},time::Duration};
use tauri::Manager;

const SPEC:&str=include_str!("../../../deployment/librephotos/fusion_scenes.json");
#[derive(Deserialize)]
struct Definition {version:u32,threshold:f32,categories:Vec<Category>}
#[derive(Deserialize)]
struct Category {number:i64,id:String,prompt:String}
type TextCache = Option<(String,Vec<(i64,Vec<f32>)>)>;
static TEXTS:LazyLock<Mutex<TextCache>>=LazyLock::new(||Mutex::new(None));

fn definition()->Result<Definition,String>{
    let value:Definition=serde_json::from_str(SPEC).map_err(|e|e.to_string())?;
    if value.version!=1 || !value.threshold.is_finite() || !(0.0..=1.0).contains(&value.threshold) || value.categories.len()!=8 {
        return Err("场景定义无效".into());
    }
    let mut ids=std::collections::HashSet::new();
    for (i,c) in value.categories.iter().enumerate(){
        if c.number!=i as i64+1 || c.id.is_empty() || !ids.insert(&c.id) || c.prompt.is_empty() {return Err("场景编号无效".into());}
    }
    Ok(value)
}
pub(super) fn open(config:&t_config::AppConfig,id:&str)->Result<Connection,String>{
    if !config.libraries.iter().any(|l|l.id==id){return Err("场景图库不存在".into());}
    let path=t_storage::get_library_db_path_from_config(config,id)?;
    if !Path::new(&path).is_file(){return Err("场景图库尚未建立".into());}
    let conn=Connection::open_with_flags(path,OpenFlags::SQLITE_OPEN_READ_ONLY|OpenFlags::SQLITE_OPEN_NO_MUTEX).map_err(|e|e.to_string())?;
    conn.busy_timeout(Duration::from_secs(5)).map_err(|e|e.to_string())?;
    conn.execute_batch("BEGIN DEFERRED").map_err(|e|e.to_string())?;
    Ok(conn)
}
fn stamp(conn:&Connection,library:&str,model_key:&str)->Result<(String,String),String>{
    let revision=conn.query_row("SELECT value FROM fusion_catalog_revision WHERE id=1",[],|r|r.get::<_,i64>(0)).map_err(|e|e.to_string())?.to_string();
    let migrated=conn.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='fusion_scene_revision')",[],|r|r.get::<_,bool>(0)).map_err(|e|e.to_string())?;
    let source=if migrated {
        let (generation,value)=conn.query_row("SELECT generation,value FROM fusion_scene_revision WHERE id=1",[],|r|Ok((r.get::<_,String>(0)?,r.get::<_,i64>(1)?))).map_err(|e|e.to_string())?;
        json!([3,library,generation,value,model_key,SPEC])
    }else{
        // An older non-current catalog can still be read before its normal
        // writable migration. Keep its old conservative invalidation policy.
        json!([2,library,revision,model_key,SPEC])
    };
    let bytes=serde_json::to_vec(&source).map_err(|e|e.to_string())?;
    Ok((blake3::hash(&bytes).to_hex().to_string(),revision))
}
fn integer(data:&Value,key:&str,default:i64,min:i64,max:i64)->Result<i64,String>{
    let v=match data.get(key){Some(v)=>v.as_i64().ok_or("场景分页参数无效")?,None=>default};
    if !(min..=max).contains(&v){return Err("场景分页参数超出范围".into());}Ok(v)
}
pub(super) fn execute(app:&tauri::AppHandle,action:&str,data:&Value)->Result<Value,String>{
    if action=="scene_page" {crate::t_startup::ensure_ai(app,None)?;}
    let state=app.state::<crate::t_ai::AiState>();let mut engine=state.0.lock().map_err(|_|"本机 AI 正忙")?;
    let key=engine.scene_model_key(app)?;
    execute_with_engine(&t_config::load_app_config()?,&mut engine,&key,action,data)
}
pub(super) fn execute_with_engine(config:&t_config::AppConfig,engine:&mut AiEngine,model_key:&str,action:&str,data:&Value)->Result<Value,String>{
    let _lease=t_storage::DbConnectionLease::acquire()?;let def=definition()?;
    if action=="scene_manifest" {
        let libs=data["libraries"].as_array().filter(|v|v.len()<=128).ok_or("场景图库列表无效")?;let mut results=Vec::new();
        for lib in libs {
            let id=lib.as_str().ok_or("场景图库编号无效")?;let c=open(config,id)?;let (key,revision)=stamp(&c,id,model_key)?;
            results.push(json!({"library":id,"stamp":key,"photo_revision":revision}));
        }
        return Ok(json!({"results":results}));
    }
    if action!="scene_page" {return Err("场景操作无效".into());}
    let id=data["library"].as_str().ok_or("场景图库编号无效")?;let conn=open(config,id)?;let (key,revision)=stamp(&conn,id,model_key)?;
    if data["stamp"].as_str()!=Some(&key){return Err("场景来源已变化，等待重新分类".into());}
    let number=integer(data,"number",0,1,8)?;let offset=integer(data,"offset",0,0,i64::MAX)? as usize;let limit=integer(data,"limit",1000,1,1000)? as usize;
    let cache_key=blake3::hash(format!("{model_key}|{SPEC}").as_bytes()).to_hex().to_string();
    let vector={
        let mut cache=TEXTS.lock().map_err(|_|"场景模型正忙")?;
        if cache.as_ref().is_none_or(|(k,_)|k!=&cache_key){
            let vectors=def.categories.iter().map(|c|Ok((c.number,engine.encode_text(&c.prompt)?))).collect::<Result<Vec<_>,String>>()?;
            *cache=Some((cache_key,vectors));
        }
        cache.as_ref().and_then(|(_,vs)|vs.iter().find(|(n,_)|*n==number)).ok_or("场景模型未就绪")?.1.clone()
    };
    let matches=AFile::shared_image_search_ids(&conn,&vector,def.threshold,0)?;
    let mut query=conn.prepare("SELECT COALESCE(v.value,0),i.token,a.embeds,a.size,a.modified_at FROM afiles a JOIN fusion_file_incarnations i ON i.file_id=a.id LEFT JOIN fusion_photo_versions v ON v.file_id=a.id WHERE a.id=?1").map_err(|e|e.to_string())?;
    let mut items=Vec::new();
    for (id,_) in matches.iter().skip(offset).take(limit){
        let (version,incarnation,blob,size,mtime)=query.query_row([id],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?,r.get::<_,Vec<u8>>(2)?,r.get::<_,i64>(3)?,r.get::<_,Option<i64>>(4)?))).map_err(|e|e.to_string())?;
        let mut digest=Sha256::new();digest.update(&blob);digest.update(size.to_le_bytes());digest.update(mtime.unwrap_or(i64::MIN).to_le_bytes());
        items.push(json!({"id":id,"version":version.to_string(),"incarnation":incarnation,"vision_key":format!("{:x}",digest.finalize())}));
    }
    Ok(json!({"library":id,"number":number,"stamp":key,"photo_revision":revision,"count":matches.len(),"items":items}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn scene_definition_is_the_same_eight_desktop_themes(){
        let def=definition().unwrap();assert_eq!(def.threshold,0.25);assert_eq!(def.categories[4].id,"food");assert_eq!(def.categories[7].id,"night");
    }
    fn catalog()->Connection{
        let c=Connection::open_in_memory().unwrap();c.execute_batch("CREATE TABLE fusion_catalog_revision(id INTEGER PRIMARY KEY,value INTEGER);INSERT INTO fusion_catalog_revision VALUES(1,10);
        CREATE TABLE albums(id INTEGER PRIMARY KEY,path TEXT,file_types INTEGER,small_image_filter INTEGER,excluded_folders TEXT,indexed INTEGER,last_scan_time INTEGER);
        CREATE TABLE afolders(id INTEGER PRIMARY KEY,path TEXT,album_id INTEGER,is_excluded_from_search INTEGER,last_scan_time INTEGER);
        CREATE TABLE afiles(id INTEGER PRIMARY KEY,embeds BLOB,size INTEGER,modified_at INTEGER,file_type INTEGER,folder_id INTEGER,width INTEGER,height INTEGER,e_orientation INTEGER,rotate INTEGER,live_photo_video_id INTEGER,comments TEXT,is_favorite INTEGER,last_scan_time INTEGER);
        CREATE TABLE fusion_file_incarnations(file_id INTEGER PRIMARY KEY,token TEXT);
        INSERT INTO albums VALUES(1,'source',7,0,'[]',2,10);INSERT INTO afolders VALUES(1,'source',1,0,10);
        INSERT INTO afiles VALUES(1,x'0000',10,10,1,1,320,240,1,0,NULL,'caption',0,10);
        INSERT INTO fusion_file_incarnations VALUES(1,'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');").unwrap();c
    }
    fn migrate(c:&Connection){c.execute_batch(include_str!("../../../deployment/librephotos/fusion_scene_revision.sql")).unwrap();}
    #[test]
    fn scene_stamp_ignores_bookkeeping_and_nonvisual_updates(){
        let c=catalog();migrate(&c);let before=stamp(&c,"one","model").unwrap();
        c.execute_batch("UPDATE albums SET indexed=99,last_scan_time=20;UPDATE afolders SET last_scan_time=20;UPDATE afiles SET comments='edited',is_favorite=1,last_scan_time=20;UPDATE fusion_catalog_revision SET value=value+99;").unwrap();
        let after=stamp(&c,"one","model").unwrap();assert_eq!(before.0,after.0);assert_ne!(before.1,after.1);
        assert_ne!(after.0,stamp(&c,"one","other-model").unwrap().0);
    }
    #[test]
    fn scene_stamp_tracks_visual_inputs_and_scope_but_not_noop_writes(){
        let c=catalog();migrate(&c);let initial=stamp(&c,"one","model").unwrap().0;
        c.execute_batch("UPDATE afiles SET embeds=embeds,size=size,modified_at=modified_at,file_type=file_type,folder_id=folder_id,width=width,height=height,e_orientation=e_orientation,rotate=rotate,live_photo_video_id=live_photo_video_id;UPDATE albums SET path=path,file_types=file_types,small_image_filter=small_image_filter,excluded_folders=excluded_folders;UPDATE afolders SET path=path,album_id=album_id,is_excluded_from_search=is_excluded_from_search;UPDATE fusion_file_incarnations SET token=token;").unwrap();
        assert_eq!(initial,stamp(&c,"one","model").unwrap().0);
        for sql in ["UPDATE afiles SET embeds=x'1234'","UPDATE afiles SET size=11","UPDATE afiles SET modified_at=11","UPDATE afiles SET file_type=2","UPDATE afiles SET folder_id=2","UPDATE afiles SET width=640","UPDATE afiles SET height=480","UPDATE afiles SET e_orientation=6","UPDATE afiles SET rotate=90","UPDATE afiles SET live_photo_video_id=2","UPDATE afolders SET path='moved'","UPDATE afolders SET album_id=2","UPDATE afolders SET is_excluded_from_search=1","UPDATE albums SET path='moved'","UPDATE albums SET file_types=1","UPDATE albums SET small_image_filter=10","UPDATE albums SET excluded_folders='[2]'","UPDATE fusion_file_incarnations SET token='bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'"]{
            let before=stamp(&c,"one","model").unwrap().0;c.execute_batch(sql).unwrap();assert_ne!(before,stamp(&c,"one","model").unwrap().0,"{sql}");
        }
    }
    #[test]
    fn scene_source_migration_preserves_originals_and_separates_catalog_generations(){
        let c=catalog();let old=stamp(&c,"one","model").unwrap().0;migrate(&c);let new=stamp(&c,"one","model").unwrap().0;assert_ne!(old,new);
        let snapshot=c.query_row("SELECT size,modified_at,quote(embeds),comments FROM afiles WHERE id=1",[],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,i64>(1)?,r.get::<_,String>(2)?,r.get::<_,String>(3)?))).unwrap();
        assert_eq!(snapshot,(10,10,"X'0000'".into(),"caption".into()));migrate(&c);assert_eq!(new,stamp(&c,"one","model").unwrap().0);
        let other=catalog();migrate(&other);assert_ne!(new,stamp(&other,"one","model").unwrap().0);
    }
}

//! Shared saved rules use the original desktop definitions and SQL builder.
//! Read-only explicit connections never switch the desktop's active library.
use crate::{t_config::{self, CustomSmartAlbumState},t_sqlite::{AFile,SmartQueryParams},t_storage};
use rusqlite::{Connection,OpenFlags,OptionalExtension};
use serde_json::{json,Value};
use std::{collections::HashSet,path::Path,time::Duration};

fn canonical(album:&CustomSmartAlbumState)->Result<Value,String>{
    let mut value=serde_json::to_value(album).map_err(|e|e.to_string())?;
    if let Some(map)=value.as_object_mut() { map.remove("count");map.remove("coverFileId"); }
    Ok(value)
}
fn revision(value:&Value)->Result<String,String>{
    Ok(blake3::hash(&serde_json::to_vec(value).map_err(|e|e.to_string())?).to_hex().to_string())
}
fn query(album:&CustomSmartAlbumState,as_of:i64)->Result<SmartQueryParams,String>{
    if album.source!="rules" || album.query.version!=1 || !matches!(album.query.r#match.as_str(),"all"|"any") || !(1..=20).contains(&album.query.rules.len()) {
        return Err("请在电脑检查规则相册的版本和条件".into());
    }
    let digest=blake3::hash(album.id.as_bytes());let bytes=digest.as_bytes();
    let seed=i64::from_be_bytes(bytes[..8].try_into().map_err(|_|"规则顺序无效")?).rem_euclid(2_147_483_647);
    serde_json::from_value(json!({"version":album.query.version,"match":album.query.r#match,"rules":album.query.rules,
        "sortType":album.sort.r#type,"sortOrder":album.sort.order,"groupBy":album.group.r#type,"randomSeed":seed,"asOf":as_of}))
        .map_err(|_|"电脑规则格式无效".into())
}
fn definition(album:&CustomSmartAlbumState,conn:&Connection)->Result<Value,String>{
    let mut rules=Vec::new();
    for rule in &album.query.rules {
        let label=if matches!(rule.field.as_str(),"tag"|"person"|"album"|"collection") && !matches!(rule.operator.as_str(),"empty"|"not_empty") {
            let id=rule.value.as_i64().or_else(||rule.value.as_str().and_then(|v|v.parse().ok()));
            if let Some(id)=id {
                let table=match rule.field.as_str() {"tag"=>"atags","person"=>"persons","album"=>"albums",_=>"acollections"};
                conn.query_row(&format!("SELECT name FROM {table} WHERE id=?1"),[id],|r|r.get::<_,Option<String>>(0)).optional().map_err(|e|e.to_string())?.flatten()
            } else {None}
        } else {None};
        rules.push(json!({"field":rule.field,"operator":rule.operator,"value":rule.value,"value_label":label}));
    }
    Ok(json!({"source_id":album.id,"title":album.name,"description":album.description,"match":album.query.r#match,"rules":rules,
        "rule_count":album.query.rules.len(),"definition_revision":revision(&canonical(album)?)?}))
}
fn open(config:&t_config::AppConfig,library:&str)->Result<Connection,String>{
    if !config.libraries.iter().any(|lib|lib.id==library) {return Err("图库不存在".into());}
    let path=t_storage::get_library_db_path_from_config(config,library)?;
    if !Path::new(&path).is_file() {return Err("图库尚未建立".into());}
    let conn=Connection::open_with_flags(path,OpenFlags::SQLITE_OPEN_READ_ONLY|OpenFlags::SQLITE_OPEN_NO_MUTEX).map_err(|e|e.to_string())?;
    conn.busy_timeout(Duration::from_secs(5)).map_err(|e|e.to_string())?;
    conn.execute_batch("BEGIN DEFERRED").map_err(|e|e.to_string())?;
    Ok(conn)
}
fn number(data:&Value,name:&str,default:i64,min:i64,max:i64)->Result<i64,String>{
    let value=match data.get(name) {Some(v)=>v.as_i64().ok_or("规则分页参数无效")?,None=>default};
    if !(min..=max).contains(&value) {return Err("规则分页参数超出范围".into());} Ok(value)
}
pub(super) fn execute(action:&str,data:&Value)->Result<Value,String>{
    let _lease=t_storage::DbConnectionLease::acquire()?;
    let config=t_config::load_app_config()?;
    if action=="smart_album_manifest" {
        let libraries=data["libraries"].as_array().filter(|v|v.len()<=1000).ok_or("图库列表无效")?;let mut result=Vec::new();
        for value in libraries {
            let id=value.as_str().ok_or("图库编号无效")?;let library=config.libraries.iter().find(|lib|lib.id==id).ok_or("图库不存在")?;
            let values=library.state.smart_albums.iter().map(canonical).collect::<Result<Vec<_>,_>>()?;
            result.push(json!({"library":id,"count":values.len(),"catalog_revision":revision(&Value::Array(values))?}));
        }
        return Ok(json!({"results":result}));
    }
    let library=data["library"].as_str().filter(|s|!s.is_empty()&&s.len()<=128&&s.bytes().all(|c|c.is_ascii_alphanumeric()||matches!(c,b'-'|b'_'))).ok_or("图库编号无效")?;
    let state=config.libraries.iter().find(|lib|lib.id==library).ok_or("图库不存在")?.state.clone();
    let mut ids=HashSet::new();
    if state.smart_albums.iter().any(|album|album.id.is_empty()||!ids.insert(album.id.clone())) {return Err("电脑存在重复的规则相册编号，请检查后重试".into());}
    let now=chrono::Utc::now().timestamp();let as_of=number(data,"as_of",now,1,now.saturating_add(60))?;
    let conn=open(&config,library)?;
    let photo_revision=conn.query_row("SELECT value FROM fusion_catalog_revision WHERE id=1",[],|r|r.get::<_,i64>(0)).map_err(|e|e.to_string())?.to_string();
    if action=="smart_album_list" {
        let offset=number(data,"offset",0,0,1_000_000)? as usize;let limit=number(data,"limit",10,1,10)? as usize;
        let values=state.smart_albums.iter().map(canonical).collect::<Result<Vec<_>,_>>()?;
        let catalog_revision=revision(&Value::Array(values))?;let mut results=Vec::new();
        for album in state.smart_albums.iter().skip(offset).take(limit) {
            let mut entry=definition(album,&conn)?;
            let page=query(album,as_of).and_then(|params|AFile::shared_smart_query_page(&conn,&params,0,4));
            let map=entry.as_object_mut().ok_or("规则相册格式无效")?;
            match page {
                Ok(page)=>{map.insert("photo_count".into(),json!(page.count));map.insert("cover_ids".into(),json!(page.ids));map.insert("error".into(),Value::Null);},
                Err(_)=>{map.insert("photo_count".into(),Value::Null);map.insert("cover_ids".into(),json!([]));map.insert("error".into(),json!("规则暂不可用，请在电脑检查条件或图库版本"));},
            }
            results.push(entry);
        }
        return Ok(json!({"results":results,"count":state.smart_albums.len(),"catalog_revision":catalog_revision,"photo_revision":photo_revision,"evaluated_at":as_of}));
    }
    let id=data["source_id"].as_str().ok_or("规则相册编号无效")?;
    let Some(album)=state.smart_albums.iter().find(|album|album.id==id) else { return Ok(json!({"missing":true})); };
    let offset=number(data,"offset",0,0,i64::MAX)?;let limit=number(data,"limit",100,1,1000)?;
    let params=query(album,as_of)?;let page=AFile::shared_smart_query_page(&conn,&params,offset,limit)?;
    Ok(json!({"definition":definition(album,&conn)?,"photo_count":page.count,"bytes":page.bytes,"ids":page.ids,"photo_revision":page.revision,"evaluated_at":as_of}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn canonical_smart_rules_ignore_display_cache_but_bind_query_and_order(){
        let mut album:CustomSmartAlbumState=serde_json::from_value(json!({"id":"rule-one","name":"规则","query":{"version":1,"match":"all","rules":[{"id":"a","field":"favorite","operator":"is","value":true}]}})).unwrap();
        let first=revision(&canonical(&album).unwrap()).unwrap();album.count=Some(20);album.cover_file_id=Some(9);assert_eq!(revision(&canonical(&album).unwrap()).unwrap(),first);
        album.name="新名称".into();assert_ne!(revision(&canonical(&album).unwrap()).unwrap(),first);
        let params=query(&album,1_800_000_000).unwrap();assert_eq!(params.as_of,Some(1_800_000_000));assert_eq!(params.rules[0].field,"favorite");
        album.query.version=2;assert!(query(&album,1_800_000_000).is_err());
    }
}

//! Stateless, read-only pages from the desktop ranker, bound to one embedding space.
use crate::{t_config,t_sqlite::AFile,t_storage};
use serde_json::{json,Value};

pub(super) fn execute(config:&t_config::AppConfig, action:&str, data:&Value)->Result<Value,String>{
    let _lease=t_storage::DbConnectionLease::acquire()?;
    let library=data["library"].as_str().ok_or("搜索图库无效")?;
    let embedding:Vec<f32>=serde_json::from_value(data["embedding"].clone()).map_err(|_|"搜索向量无效")?;
    let space=crate::t_offline_ai::Space::parse(&data["space"])?;
    if (embedding.is_empty() && !matches!(space,crate::t_offline_ai::Space::Printed(_))) || embedding.len()>4096 || embedding.iter().any(|v|!v.is_finite()) {return Err("搜索向量无效".into());}
    let threshold=match data.get("threshold") {None|Some(Value::Null)=>None,Some(v)=>Some(v.as_f64().filter(|v|v.is_finite()&&(0.0..=1.0).contains(v)).ok_or("搜索阈值无效")? as f32)};
    let file_type=data.get("file_type").map_or(Some(0),Value::as_i64).filter(|v|(0..=7).contains(v)).ok_or("搜索类型无效")?;
    let conn=super::scenes::open(config,library)?;
    let revision=conn.query_row("SELECT value FROM fusion_catalog_revision WHERE id=1",[],|r|r.get::<_,i64>(0)).map_err(|e|e.to_string())?;
    let local_rev=if space==crate::t_offline_ai::Space::Base{None}else{crate::t_offline_ai::revision(&conn)?};
    let stamp=blake3::hash(&serde_json::to_vec(&json!([2,library,revision,embedding,threshold,file_type,space.wire(),local_rev])).map_err(|e|e.to_string())?).to_hex().to_string();
    if data.get("stamp").is_some_and(|v|v.as_str()!=Some(&stamp)){return Err("搜索来源已变化，请重试".into());}
    if action=="search_revision" {return Ok(json!({"library":library,"stamp":stamp}));}
    if action=="search_topk" {
        let scope=data["scope"].as_array().filter(|v|!v.is_empty()&&v.len()<=1000).ok_or("搜索范围无效")?;
        let limit=data["limit"].as_u64().filter(|v|(1..=1000).contains(v)).ok_or("搜索数量无效")? as usize;
        let mut ids=Vec::new();let mut seen=std::collections::HashSet::new();
        let mut verify=conn.prepare("SELECT COALESCE(v.value,0),i.token FROM afiles a JOIN fusion_file_incarnations i ON i.file_id=a.id LEFT JOIN fusion_photo_versions v ON v.file_id=a.id WHERE a.id=?1").map_err(|e|e.to_string())?;
        for item in scope {
            let id=item["id"].as_i64().filter(|id|*id>0&&seen.insert(*id)).ok_or("搜索照片编号无效")?;
            let version=item["version"].as_str().filter(|s|s.len()<=19&&s.parse::<i64>().is_ok_and(|v|v>=0&&v.to_string()==*s)).ok_or("搜索照片版本无效")?;
            let incarnation=item["incarnation"].as_str().filter(|s|s.len()==32&&s.bytes().all(|c|c.is_ascii_digit()||(b'a'..=b'f').contains(&c))).ok_or("搜索照片身份无效")?;
            let current=verify.query_row([id],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?))).map_err(|_|"搜索照片已变化，请重试")?;
            if current.0.to_string()!=version || current.1!=incarnation {return Err("搜索照片已变化，请重试".into());}
            ids.push(id);
        }
        let scores=AFile::rank_space(&conn,&embedding,threshold,file_type,Some(&ids),&space)?;
        let mut items=Vec::new();
        for (id,score) in scores.iter().take(limit) {
            let (version,incarnation)=verify.query_row([id],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?))).map_err(|e|e.to_string())?;
            items.push(json!({"id":id,"score":score,"version":version.to_string(),"incarnation":incarnation}));
        }
        return Ok(json!({"library":library,"stamp":stamp,"count":scores.len(),"items":items}));
    }
    if action!="search_rank" {return Err("搜索操作无效".into());}
    let offset=data.get("offset").map_or(Some(0),Value::as_u64).filter(|v|*v<=usize::MAX as u64).ok_or("搜索分页无效")? as usize;
    let limit=data.get("limit").map_or(Some(1000),Value::as_u64).filter(|v|(1..=1000).contains(v)).ok_or("搜索页大小无效")? as usize;
    let scores=AFile::rank_space(&conn,&embedding,threshold,file_type,None,&space)?;
    let mut query=conn.prepare("SELECT COALESCE(v.value,0),i.token FROM afiles a JOIN fusion_file_incarnations i ON i.file_id=a.id LEFT JOIN fusion_photo_versions v ON v.file_id=a.id WHERE a.id=?1").map_err(|e|e.to_string())?;
    let mut items=Vec::new();
    for (id,score) in scores.iter().skip(offset).take(limit){
        let (version,incarnation)=query.query_row([id],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?))).map_err(|e|e.to_string())?;
        items.push(json!({"id":id,"score":score,"version":version.to_string(),"incarnation":incarnation}));
    }
    Ok(json!({"library":library,"stamp":stamp,"count":scores.len(),"items":items}))
}

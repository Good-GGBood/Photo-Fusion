//! Endpoint contracts adapted from LibrePhotos' MIT packages/api-client, pinned
//! at 3735817d309579eb17cd2051f8c353197f62857c. No caller-controlled URL is used.
use serde_json::{Value, json};

fn id(data: &Value, key: &str) -> Result<u64, String> {
    data[key].as_u64().filter(|n| *n > 0 && *n<=9_007_199_254_740_991).ok_or_else(|| format!("{key} 无效"))
}
pub fn media_key(value: &str) -> bool {
    !value.is_empty() && value.len() <= 180 && value != "." && value != ".."
        && value.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-'|b'_'|b'.'))
        && !value.contains("..")
}
fn text(data: &Value, key: &str, max: usize) -> Result<String, String> {
    let value = data[key].as_str().unwrap_or("").trim();
    if value.is_empty() || value.chars().count() > max { return Err(format!("请填写有效的 {key}")); }
    Ok(value.into())
}
fn key(data: &Value) -> Result<String, String> {
    let value = text(data, "hash", 180)?;
    if !media_key(&value) { return Err("照片编号无效".into()); }
    Ok(value)
}
fn encode(value: &str) -> String {
    let mut out = String::new();
    for b in value.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b,b'-'|b'_'|b'.'|b'~') {out.push(b as char);}
        else {out.push_str(&format!("%{b:02X}"));}
    }
    out
}
fn query(data: &Value) -> Result<String, String> {
    let page = data["page"].as_u64().unwrap_or(1);
    if page == 0 || page > 100_000 {return Err("分页编号无效".into());}
    let mut q = format!("?page={page}&page_size=100");
    for name in ["favorite","video","photo","hidden","in_trashcan"] {
        if let Some(v) = data[name].as_bool() {q.push_str(&format!("&{name}={v}"));}
    }
    if !data["person"].is_null() {q.push_str(&format!("&person={}",id(data,"person")?));}
    Ok(q)
}
fn smart_query(data: &Value, size:u64) -> Result<String,String> {
    let mut query=format!("?page_size={size}");
    if let Some(cursor)=data.get("cursor").filter(|v|!v.is_null()) {
        let cursor=cursor.as_str().filter(|s|!s.is_empty()&&s.len()<=4096).ok_or("规则分页凭据无效")?;
        query.push_str(&format!("&cursor={}",encode(cursor)));
    }
    Ok(query)
}

fn people_review(data:&Value)->Result<serde_json::Map<String,Value>,String>{
    let proof=data["fusion_preconditions"].as_object().ok_or("请先刷新人物或人脸")?;
    if proof.keys().any(|key|!matches!(key.as_str(),"faces"|"persons")){return Err("人物原版本无效".into());}
    for values in proof.values(){
        let values=values.as_object().filter(|v|v.len()<=500).ok_or("人物原版本无效")?;
        for (id,revision) in values{
            if !id.parse::<u64>().is_ok_and(|v|v>0&&v<=9_007_199_254_740_991)||!revision.as_str().is_some_and(|s|s.len()==64&&s.bytes().all(|c|c.is_ascii_hexdigit()&&!c.is_ascii_uppercase())){return Err("人物原版本无效".into());}
        }
    }
    let operation=text(data,"fusion_operation_id",128)?;
    if operation.len()<20||!operation.bytes().all(|c|c.is_ascii_alphanumeric()||matches!(c,b'-'|b'_'|b'.'|b':')){return Err("人物操作编号无效".into());}
    let mut result=serde_json::Map::new();result.insert("fusion_preconditions".into(),Value::Object(proof.clone()));result.insert("fusion_operation_id".into(),json!(operation));Ok(result)
}

pub fn request(action: &str, data: &Value, user: i64) -> Result<(String,String,Option<Value>),String> {
    if user <= 0 {return Err("请先登录图库账号".into());}
    if action.starts_with("sharing-"){return super::sharing_contract::request(action,data);}
    let (method,path,body) = match action {
        "dates" => ("GET",format!("albums/date/list/{}",query(data)?),None),
        "date" => ("GET",format!("albums/date/{}/{}",id(data,"id")?,query(data)?),None),
        "search" => ("GET",format!("photos/searchlist/{}&search={}",query(data)?,encode(&text(data,"query",500)?)),None),
        "scenes" => ("GET",format!("albums/thing/list/{}",query(data)?),None),
        "scene" => ("GET",format!("albums/thing/{}/",id(data,"id")?),None),
        "scene-status" => ("GET","scenes/status/".into(),None),
        "scene-refresh" => ("POST","scenes/refresh/".into(),Some(json!({}))),
        "people" => ("GET",format!("persons/{}",query(data)?),None),
        "person" => ("GET",format!("persons/{}/",id(data,"id")?),None),
        "faces" => ("GET",format!("faces/{}&inferred={}&person=0",query(data)?,data["inferred"].as_bool().unwrap_or(true)),None),
        "face-label"=>{
            let mut body=people_review(data)?;let ids=data["face_ids"].as_array().filter(|v|!v.is_empty()&&v.len()<=500).ok_or("请选择人脸")?;
            if ids.iter().any(|v|!v.as_u64().is_some_and(|id|id>0&&id<=9_007_199_254_740_991)){return Err("人脸编号无效".into());}
            body.insert("face_ids".into(),json!(ids));body.insert("person_name".into(),json!(text(data,"person_name",150)?));
            if !data["person_id"].is_null(){body.insert("person_id".into(),json!(id(data,"person_id")?));}
            ("POST","labelfaces".into(),Some(Value::Object(body)))
        },
        "person-merge"=>{
            let mut body=people_review(data)?;body.insert("person".into(),json!(id(data,"source")?));
            ("POST",format!("persons/{}/merge/",id(data,"target")?),Some(Value::Object(body)))
        },
        "albums" => ("GET",format!("albums/user/list/{}",query(data)?),None),
        "smart-albums" => ("GET",format!("smart-albums/{}",smart_query(data,10)?),None),
        "smart-album" => ("GET",format!("smart-albums/{}/{}",id(data,"id")?,smart_query(data,100)?),None),
        "events" => ("GET","albums/auto/list/".into(),None),
        "event" => ("GET",format!("albums/auto/{}/",id(data,"id")?),None),
        "album" => ("GET",format!("albums/user/{}/",id(data,"id")?),None),
        "tags" => ("GET",format!("tags/{}",query(data)?),None),
        "places" => ("GET",format!("albums/place/list/{}",query(data)?),None),
        "map-photos" => ("GET","photos/map/".into(),None),
        "place" => ("GET",format!("albums/place/{}/{}",id(data,"id")?,query(data)?),None),
        "tag" => ("GET",format!("tags/{}/",id(data,"id")?),None),
        "photo" => ("GET",format!("photos/{}/",key(data)?),None),
        "preferences" => ("GET",format!("user/{user}/"),None),
        "analysis-status" => ("GET","analysis/status/".into(),None),
        "file-source"|"file-folders" => {
            let photo=text(data,"photo_id",36)?;
            let mut path=format!("file-operations/{}/?photo_id={}",if action=="file-source" {"source"} else {"folders"},encode(&photo));
            if let Some(folder)=data["folder"].as_str() {path.push_str(&format!("&folder={}",encode(folder)));}
            ("GET",path,None)
        },
        "file-preview"|"file-apply" => {
            let fields=["operation_id","photo_id","operation","base","name","target_folder","on_conflict","permanent"];
            let body=Value::Object(fields.into_iter().filter_map(|key|data.get(key).map(|v|(key.into(),v.clone()))).collect());
            ("POST",if action=="file-preview" {"file-operations/preview/"} else {"file-operations/"}.into(),Some(body))
        },
        "file-jobs" => ("GET","file-operations/".into(),None),
        "file-job"|"file-cancel"|"file-retry" => {
            let path=format!("file-operations/{}/{}",id(data,"id")?,match action {"file-cancel"=>"cancel/","file-retry"=>"retry/",_=>""});
            (if action=="file-job" {"GET"} else {"POST"},path,None)
        },
        "search-settings" => {
            let topk=data["topk"].as_u64().filter(|n|matches!(n,0|100|300)).ok_or("搜索数量无效")?;
            ("PATCH",format!("user/{user}/"),Some(json!({"semantic_search_topk":topk})))
        },
        "search-similarity" => {
            let threshold=data.get("threshold").ok_or("搜索相似度无效")?;
            if !threshold.is_null() && !threshold.as_f64().is_some_and(|n|[0.255_f64,0.26,0.29,0.32].contains(&n)) {return Err("搜索相似度无效".into());}
            ("PATCH",format!("user/{user}/"),Some(json!({"fusion_search_min_similarity":threshold})))
        },
        "person-rename" => ("PATCH",format!("persons/{}/",id(data,"id")?),Some(json!({"newPersonName":text(data,"name",150)?,"fusion_base_name":text(data,"base_name",150)?}))),
        "album-create" => ("POST","albums/user/edit/".into(),Some(json!({"title":text(data,"title",150)?,"photos":[]}))),
        "album-rename" => ("PATCH",format!("albums/user/{}/",id(data,"id")?),Some(json!({"title":text(data,"title",150)?}))),
        "album-add" => {
            let photos=data["photos"].as_array().filter(|p|!p.is_empty()&&p.len()<=500).ok_or("请选择 1 至 500 张照片")?;
            if !photos.iter().all(|p|p.as_str().is_some_and(media_key)) {return Err("照片编号无效".into());}
            ("PATCH",format!("albums/user/edit/{}/",id(data,"id")?),Some(json!({"photos":photos})))
        },
        "favorite" => ("POST","photosedit/favorite/".into(),Some(json!({"image_hashes":[key(data)?],"favorite":data["favorite"].as_bool().ok_or("收藏状态无效")?}))),
        "photo-tags" => ("GET",format!("tags/?photo={}",key(data)?),None),
        "tag-create" => ("POST","tags/".into(),Some(json!({"name":text(data,"name",150)?}))),
        "tag-add"|"tag-remove" => ("POST",format!("tags/{}/{}/",id(data,"id")?,if action=="tag-add" {"add"} else {"remove"}),Some(json!({"photos":[key(data)?]}))),
        "trash"|"hide" => {
            let flag=if action=="trash" {"deleted"} else {"hidden"};
            let value=data[flag].as_bool().ok_or("状态无效")?;
            let mut body=json!({"image_hashes":[key(data)?]});body[flag]=json!(value);
            ("POST",format!("photosedit/{}/",if action=="trash" {"setdeleted"} else {"hide"}),Some(body))
        },
        "caption" => {
            let caption=data["caption"].as_str().filter(|s|s.chars().count()<=4000).ok_or("照片说明过长")?;
            ("POST","photosedit/savecaption/".into(),Some(json!({"image_hash":key(data)?,"caption":caption})))
        },
        _ => return Err("不支持的图库操作".into()),
    };
    Ok((method.into(),path,body))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn query_cannot_inject_other_filters_or_paths() {
        let (_,p,_) = request("search",&json!({"query":"火锅&person=2/../","person":1}),1).unwrap();
        assert!(p.contains("person=1&search=%E7%81%AB%E9%94%85%26person%3D2%2F..%2F"));
        assert!(request("photo",&json!({"hash":"../../secret"}),1).is_err());
        assert!(request("http://elsewhere",&json!({}),1).is_err());
    }
    #[test] fn mutations_only_accept_supported_fields_and_self_settings() {
        let (_,p,b) = request("search-settings",&json!({"topk":100,"user":4,"is_superuser":true}),2).unwrap();
        assert_eq!(p,"user/2/");assert_eq!(b.unwrap(),json!({"semantic_search_topk":100}));
        let (_,p,b) = request("search-similarity",&json!({"threshold":0.26,"user":4}),2).unwrap();
        assert_eq!(p,"user/2/");assert_eq!(b.unwrap(),json!({"fusion_search_min_similarity":0.26}));
        assert!(request("search-similarity",&json!({"threshold":null}),2).is_ok());
        assert!(request("search-similarity",&json!({"threshold":true}),2).is_err());
        assert!(request("search-similarity",&json!({"threshold":0.5}),2).is_err());
        assert!(request("album-add",&json!({"id":1,"photos":[]}),1).is_err());
        assert!(request("favorite",&json!({"hash":"abc","favorite":"yes"}),1).is_err());
        assert!(request("dates",&json!({"page":0}),1).is_err());
        assert!(request("dates",&json!({}),0).is_err());
    }
    #[test] fn smart_and_event_paths_are_fixed_and_cursors_are_bounded() {
        let (_,path,body)=request("smart-album",&json!({"id":7,"cursor":"a&b=2/"}),1).unwrap();
        assert_eq!(path,"smart-albums/7/?page_size=100&cursor=a%26b%3D2%2F");assert!(body.is_none());
        assert!(request("smart-albums",&json!({"cursor":"x".repeat(4097)}),1).is_err());
        assert!(request("smart-album",&json!({"id":0}),1).is_err());
        assert_eq!(request("events",&json!({}),1).unwrap().1,"albums/auto/list/");
    }
}

//! Native sharing uses fixed adapter routes and opaque share media identifiers.
use serde_json::{Value,json};

fn token(value:&str,len:usize,hex:bool)->bool{
    value.len()==len&&value.bytes().all(|c|if hex {c.is_ascii_hexdigit()&&!c.is_ascii_uppercase()}else{c.is_ascii_alphanumeric()||matches!(c,b'-'|b'_')})
}
fn id(data:&Value)->Result<&str,String>{data["id"].as_str().filter(|v|token(v,32,true)).ok_or("分享编号无效".into())}
pub fn link_path(data:&Value)->Result<&str,String>{
    data["path"].as_str().filter(|v|v.strip_prefix("/s/").is_some_and(|s|token(s,32,false))).ok_or("分享地址无效".into())
}
pub fn media_path(key:&str)->Result<(String,bool),String>{
    let parts:Vec<_>=key.split('.').collect();
    if parts.len()!=3||!token(parts[0],32,false)||!token(parts[1],64,true)||!matches!(parts[2],"thumbnail"|"preview"|"video"|"motion"){return Err("分享媒体编号无效".into());}
    Ok((format!("/api/public/fusion-shares/{}/media/{}/{}/",parts[0],parts[1],parts[2]),matches!(parts[2],"video"|"motion")))
}
fn query(data:&Value,size:usize)->Result<String,String>{
    let mut path=format!("?page_size={size}");
    if let Some(cursor)=data.get("cursor").filter(|v|!v.is_null()){
        let value=cursor.as_str().filter(|v|!v.is_empty()&&v.len()<=4096).ok_or("分享分页凭据无效")?;
        path.push_str("&cursor=");
        for b in value.bytes(){if b.is_ascii_alphanumeric()||matches!(b,b'-'|b'_'|b'.'|b'~'){path.push(b as char)}else{path.push_str(&format!("%{b:02X}"));}}
    }
    Ok(path)
}
pub fn request(action:&str,data:&Value)->Result<(String,String,Option<Value>),String>{
    let result=match action{
        "sharing-capabilities"=>("GET","fusion-shares/capabilities/".into(),None),
        "sharing-users"=>{
            let page=data["page"].as_u64().unwrap_or(1);if page==0||page>100_000{return Err("账号分页无效".into());}
            ("GET",format!("fusion-shares/users/?page={page}"),None)
        },
        "sharing-list"=>{
            let tab=data["tab"].as_str().unwrap_or("by_me");if !matches!(tab,"by_me"|"with_me"){return Err("分享分类无效".into());}
            ("GET",format!("fusion-shares/{}&tab={tab}",query(data,30)?),None)
        },
        "sharing-photos"=>("GET",format!("fusion-shares/{}/photos/{}",id(data)?,query(data,100)?),None),
        "sharing-get"=>("GET",format!("fusion-shares/{}/",id(data)?),None),
        "sharing-retry-media"=>("POST",format!("fusion-shares/{}/retry-media/",id(data)?),Some(json!({}))),
        "sharing-preview"|"sharing-create"|"sharing-change"=>{
            let mut body=data.as_object().filter(|v|v.len()<=20).ok_or("分享内容无效")?.clone();
            let path=if action=="sharing-change" {let value=format!("fusion-shares/{}/",id(data)?);body.remove("id");value}else if action=="sharing-preview"{"fusion-shares/preview/".into()}else{"fusion-shares/".into()};
            if serde_json::to_vec(&body).map_err(|_|"分享内容无效")?.len()>100_000{return Err("分享内容过大".into());}
            (if action=="sharing-change"{"PATCH"}else{"POST"},path,Some(Value::Object(body)))
        },
        "sharing-media-status"=>{
            let key=data["media"].as_str().ok_or("分享媒体编号无效")?;let (path,video)=media_path(key)?;
            if !video{return Err("此照片没有可播放的视频".into());}
            let kind=key.rsplit('.').next().unwrap_or("");
            let prefix=path.rsplit_once(&format!("/{kind}/")).ok_or("分享媒体类型无效")?.0;
            ("GET",format!("{}/status/?kind={kind}",prefix.trim_start_matches("/api/")),None)
        },
        _=>return Err("不支持的分享操作".into()),
    };
    Ok((result.0.into(),result.1,result.2))
}

#[cfg(test)]
mod tests{
    use super::*;
    #[test]fn sharing_routes_keep_id_cursor_and_destination_scoped(){
        let id="a".repeat(32);let (_,path,_)=request("sharing-photos",&json!({"id":id,"cursor":"a&b=/"})).unwrap();
        assert_eq!(path,format!("fusion-shares/{id}/photos/?page_size=100&cursor=a%26b%3D%2F"));
        for bad in ["../private","https://other","A0000000000000000000000000000000"]{assert!(request("sharing-get",&json!({"id":bad})).is_err());}
        assert!(request("sharing-list",&json!({"cursor":"x".repeat(4097)})).is_err());
        assert!(link_path(&json!({"path":"https://other/s/key"})).is_err());
        assert!(link_path(&json!({"path":format!("/s/{}","a".repeat(32))})).is_ok());
    }
    #[test]fn sharing_media_only_accepts_opaque_scoped_previews(){
        let key=format!("{}.{}.motion","b".repeat(32),"c".repeat(64));
        let (path,video)=media_path(&key).unwrap();assert!(video);assert!(path.ends_with("/motion/"));
        let (_,status,_)=request("sharing-media-status",&json!({"media":key})).unwrap();assert!(status.ends_with("/status/?kind=motion"));assert!(status.starts_with("public/fusion-shares/"));
        for bad in [format!("{}.{}.download","b".repeat(32),"c".repeat(64)),"../../private".into(),"a.b.preview/../".into()]{assert!(media_path(&bad).is_err());}
    }
}

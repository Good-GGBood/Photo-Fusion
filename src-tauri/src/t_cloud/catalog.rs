//! Native Photo Fusion screens use the same authenticated catalog as the phone.
use serde_json::Value;
use tauri::Manager;
use super::{api,CloudState,catalog_contract};

#[tauri::command]
pub async fn cloud_catalog(app:tauri::AppHandle,state:tauri::State<'_,CloudState>,action:String,payload:Option<Value>)->Result<Value,String>{
    super::host::ensure(&app,&state).await?;
    let session=api::read_session(&app,&state)?;
    let payload=payload.unwrap_or(Value::Null);
    if action=="sharing-link" {return Ok(serde_json::json!({"url":format!("{}{}",crate::t_mobile::origin(&crate::t_mobile::config()?,8000),super::sharing_contract::link_path(&payload)?)}));}
    let (method,path,body)=catalog_contract::request(&action,&payload,session.user_id)?;
    let value=api::authenticated(&app,&state,method.parse().map_err(|_|"请求方法无效")?,&path,body.as_ref()).await?;
    if matches!(action.as_str(),"preferences"|"search-settings"|"search-similarity") {
        let fields=["id","username","is_superuser","photo_count","scan_directory","semantic_search_topk","fusion_search_min_similarity","favorite_min_rating"];
        return Ok(Value::Object(fields.into_iter().filter_map(|key|value.get(key).map(|v|(key.into(),v.clone()))).collect()));
    }
    Ok(value)
}

fn media_path(path:&str)->Result<(i64,String,String),String>{
    // Tauri convertFileSrc encodes the complete logical path, including '/'.
    // Decode once before validating its three components. Remaining escapes,
    // traversal and extra components cannot pass the media-key whitelist.
    let path=percent_encoding::percent_decode_str(path).decode_utf8().map_err(|_|"媒体请求无效")?;
    let segments:Vec<_>=path.strip_prefix('/').unwrap_or(&path).split('/').collect();
    if segments.len()!=3 {return Err("媒体请求无效".into());}
    let user=segments[0].parse::<i64>().ok().filter(|user|*user>0).ok_or("账号无效")?;
    let kind=segments[1];let key=segments[2];
    if !catalog_contract::media_key(key) || !matches!(kind,"square_thumbnails_small"|"square_thumbnails"|"thumbnails_big"|"photos"|"embedded_media"|"faces"|"sharing") {return Err("媒体编号无效".into());}
    Ok((user,kind.into(),key.into()))
}

/// A bounded authenticated media proxy. Tokens never enter image URLs or Vue.
/// Video byte ranges are capped, including browsers' open-ended range requests.
pub async fn media(app:tauri::AppHandle,request:http::Request<Vec<u8>>)->Result<http::Response<Vec<u8>>,String>{
    if request.method()!=http::Method::GET {return Err("媒体请求无效".into());}
    let (user,kind,key)=media_path(request.uri().path())?;
    let (path,video)=if kind=="sharing" {super::sharing_contract::media_path(&key)?}else{(format!("/media/{kind}/{key}"),kind=="embedded_media"||key.ends_with(".mp4"))};
    let state=app.state::<CloudState>();
    let mut session=api::read_session(&app,&state)?;
    if session.user_id!=user {return Err("图库账号已切换".into());}
    let limit=if video {4*1024*1024} else if kind=="photos" {40*1024*1024} else {8*1024*1024};
    let range=if video {
        let input=request.headers().get("Range").and_then(|v|v.to_str().ok()).unwrap_or("bytes=0-");
        let (start,end)=input.strip_prefix("bytes=").and_then(|v|v.split_once('-')).ok_or("视频范围无效")?;
        let start=start.parse::<u64>().map_err(|_|"视频范围无效")?;
        let max=start.checked_add(limit as u64-1).ok_or("视频范围无效")?;
        let end=if end.is_empty(){max}else{end.parse::<u64>().map_err(|_|"视频范围无效")?.min(max)};
        if end<start {return Err("视频范围无效".into());}
        Some(format!("bytes={start}-{end}"))
    }else{None};
    let client=reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).timeout(std::time::Duration::from_secs(60)).build().map_err(|_|"媒体连接失败")?;
    for attempt in 0..2 {
        let mut req=client.get(format!("{}{path}",session.origin)).bearer_auth(&session.access);
        if let Some(secret)=super::host::secret(){req=req.header("X-Photo-Fusion-Desktop",secret);}
        if let Some(range)=&range {req=req.header("Range",range);}
        let mut response=req.send().await.map_err(|_|"无法读取图库媒体")?;
        if response.status()==reqwest::StatusCode::UNAUTHORIZED && attempt==0 {
            api::authenticated(&app,&state,reqwest::Method::GET,&format!("user/{user}/"),None).await?;
            session=api::read_session(&app,&state)?;
            if session.user_id!=user {return Err("图库账号已切换".into());}
            continue;
        }
        let status=response.status().as_u16();
        if !(200..300).contains(&status) {return Err(format!("媒体暂不可用（HTTP {status}）"));}
        if response.content_length().is_some_and(|n|n>limit as u64) {return Err("媒体超过预览上限，请在原片查看器中打开".into());}
        let mime=response.headers().get("Content-Type").and_then(|h|h.to_str().ok()).unwrap_or("application/octet-stream").to_owned();
        if !(mime.starts_with("image/") && !mime.contains("svg") || mime.starts_with("video/") || mime=="application/octet-stream") {return Err("媒体类型无效".into());}
        let mut builder=http::Response::builder().status(status).header("Content-Type",mime)
            .header("Access-Control-Allow-Origin","*").header("Cache-Control","no-store").header("X-Content-Type-Options","nosniff");
        for name in ["Content-Range","Accept-Ranges"] {
            if let Some(value)=response.headers().get(name) {builder=builder.header(name,value);}
        }
        let mut bytes=Vec::new();
        while let Some(chunk)=response.chunk().await.map_err(|_|"媒体读取中断")? {
            if bytes.len()+chunk.len()>limit {return Err("媒体超过预览上限".into());}
            bytes.extend_from_slice(&chunk);
        }
        // Do not deliver bytes queued by a previous signed-in account.
        let current=api::read_session(&app,&state)?;
        if current.user_id!=user || current.origin!=session.origin {return Err("图库账号或服务已切换".into());}
        return builder.body(bytes).map_err(|_|"媒体响应失败".into());
    }
    Err("媒体登录会话已失效".into())
}

#[cfg(test)]
mod media_path_tests {
    use super::*;
    #[test]
    fn tauri_encoded_and_raw_media_paths_use_the_same_account_and_resource(){
        for kind in ["square_thumbnails_small","square_thumbnails","thumbnails_big","photos","embedded_media","faces","sharing"] {
            let raw=format!("/12/{kind}/photo-1.mp4");
            let encoded=format!("/12%2F{kind}%2Fphoto-1.mp4");
            assert_eq!(media_path(&raw).unwrap(),(12,kind.into(),"photo-1.mp4".into()));
            assert_eq!(media_path(&encoded).unwrap(),media_path(&raw).unwrap());
            assert_eq!(media_path(&encoded.replace("%2F","%2f")).unwrap(),media_path(&raw).unwrap());
        }
    }
    #[test]
    fn invalid_or_double_encoded_media_paths_cannot_become_resources(){
        for path in ["/1%252Fphotos%252Fphoto-1","/1/photos/%2E%2E","/1/photos/%252e%252e","/1%2Fphotos%2F..%2Fphoto-1","/1/photos/photo%00","/1/photos/%ff","/1/photos/%zz","/1/photos/photo%3Ftoken","/0/photos/photo-1","/-1/photos/photo-1","//1/photos/photo-1","/1/other/photo-1","/1/photos/photo-1/extra"] {
            assert!(media_path(path).is_err(),"{path}");
        }
    }
}

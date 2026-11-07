//! Shared scanner metadata and native image codecs, scoped to a pinned catalog.
use rusqlite::{Connection, OpenFlags, params};
use serde_json::{Value, json};
use sha2::{Digest,Sha256};
use std::{collections::HashSet, fs, path::{Path, PathBuf}, time::{Duration, SystemTime}};

struct Source {
    id:i64, folder:i64, name:String, path:PathBuf, size:i64, mtime:i64,
    kind:i64, orientation:i32, modified:SystemTime,
}
fn source(conn:&Connection, manifest:&Value, library:&str, data:&Value, upload_only:bool)->Result<Source,String> {
    let id=data["file_id"].as_i64().filter(|n|*n>0).ok_or("照片编号无效")?;
    let (folder,name,dir,size,mtime,orientation,root,mask,excluded):(i64,String,String,i64,i64,i32,String,i64,String)=conn.query_row(
        "SELECT a.folder_id,a.name,f.path,a.size,a.modified_at,COALESCE(a.e_orientation,1),b.path,b.file_types,b.excluded_folders FROM afiles a JOIN afolders f ON f.id=a.folder_id JOIN albums b ON b.id=f.album_id WHERE a.id=?1", [id],
        |r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?,r.get(4)?,r.get(5)?,r.get(6)?,r.get(7)?,r.get(8)?)),
    ).map_err(|_|"媒体已移出图库")?;
    if data["size"].as_i64()!=Some(size)||data["mtime"].as_i64()!=Some(mtime){return Err("媒体版本已变化，未处理旧任务".into());}
    let candidate=Path::new(&dir).join(&name);
    let path=fs::canonicalize(&candidate).map_err(|_|"原片不可用")?;
    let root=fs::canonicalize(root).map_err(|_|"原片目录不可用")?;
    if !path.starts_with(&root) {return Err("媒体超出图库原片范围".into());}
    let excluded:Vec<String>=serde_json::from_str(&excluded).map_err(|_|"目录排除设置无效")?;
    if crate::t_sqlite::Album::path_is_excluded(&root,&excluded,&path){return Err("媒体目录已被排除".into());}
    let kind=crate::t_utils::get_file_type(path.to_str().ok_or("原片路径无效")?).ok_or("不支持的媒体格式")?;
    let bit=match kind {1=>1,2=>2,3=>4,_=>return Err("不支持的媒体类型".into())};
    if mask&bit==0{return Err("媒体类型已从此相册排除".into());}
    if upload_only {
        let upload=manifest["libraries"].as_array().and_then(|libs|libs.iter().find(|l|l["id"]==library))
            .and_then(|l|l["uploadPath"].as_str()).ok_or("上传目录不可用")?;
        let upload=fs::canonicalize(upload).map_err(|_|"上传目录不可用")?;
        if !path.starts_with(upload){return Err("媒体修复只处理此图库的手机上传目录".into());}
    }
    let stat=fs::metadata(&path).map_err(|_|"原片不可用")?;
    let modified=stat.modified().map_err(|_|"原片日期不可用")?;
    if stat.len()!=size as u64||modified.duration_since(SystemTime::UNIX_EPOCH).map_err(|_|"原片日期无效")?.as_secs()!=mtime as u64 {
        return Err("磁盘原片已变化，请先刷新电脑图库".into());
    }
    Ok(Source{id,folder,name,path,size,mtime,kind,orientation,modified})
}
fn unchanged(source:&Source)->Result<(),String>{
    let stat=fs::metadata(&source.path).map_err(|_|"原片已移除，未保存旧媒体信息")?;
    if stat.len()!=source.size as u64||stat.modified().ok()!=Some(source.modified){return Err("原片在处理期间变化，未保存旧媒体信息".into());}Ok(())
}
pub(super) fn execute(config:&crate::t_config::AppConfig,manifest:&Value,action:&str,data:&Value)->Result<Value,String>{
    let _lease=crate::t_storage::DbConnectionLease::acquire()?;
    let library=data["library"].as_str().filter(|s|!s.is_empty()&&s.len()<=128&&s.bytes().all(|b|b.is_ascii_alphanumeric()||matches!(b,b'-'|b'_'))).ok_or("图库编号无效")?;
    if !config.libraries.iter().any(|lib|lib.id==library){return Err("图库不存在".into());}
    let database=crate::t_storage::get_library_db_path_from_config(config,library)?;
    let declared=manifest["libraries"].as_array().and_then(|libs|libs.iter().find(|l|l["id"]==library)).and_then(|l|l["database"].as_str()).ok_or("图库连接已变化")?;
    if fs::canonicalize(declared).map_err(|_|"图库不可用")?!=fs::canonicalize(&database).map_err(|_|"图库不可用")? {return Err("图库连接已变化".into());}
    let _files=crate::t_file_coord::acquire(Path::new(&database),crate::t_file_coord::Access::Scan)?;
    let flags=if action=="media_index_photo"{OpenFlags::SQLITE_OPEN_READ_WRITE}else{OpenFlags::SQLITE_OPEN_READ_ONLY};
    let conn=Connection::open_with_flags(database,flags).map_err(|e|e.to_string())?;
    conn.busy_timeout(Duration::from_secs(5)).map_err(|e|e.to_string())?;
    let input=match source(&conn,manifest,library,data,action=="media_index_photo") {
        Ok(value)=>value,Err(error)=>return Ok(json!({"error":error})),
    };
    if action=="semantic_preview" {
        // A semantic task names the actual incarnation and original bytes,
        // rather than trusting a thumbnail cached for a reused numeric ID.
        let expected=data["content_sha256"].as_str().filter(|s|s.len()==64&&s.bytes().all(|b|b.is_ascii_hexdigit())).ok_or("分析原片校验值无效")?;
        let incarnation:String=conn.query_row("SELECT token FROM fusion_file_incarnations WHERE file_id=?1",[input.id],|r|r.get(0)).map_err(|_|"照片身份不可用")?;
        if data["incarnation"].as_str()!=Some(&incarnation){return Ok(json!({"error":"照片身份已变化，未处理旧分析任务"}));}
        let hash=||->Result<String,String>{
            let mut file=fs::File::open(&input.path).map_err(|e|e.to_string())?;
            let mut digest=Sha256::new();std::io::copy(&mut file,&mut digest).map_err(|e|e.to_string())?;
            Ok(format!("{:x}",digest.finalize()))
        };
        if hash()?!=expected{return Ok(json!({"error":"原片内容已变化，未处理旧分析任务"}));}
        let result=preview(manifest,library,&input,Some(expected));
        if hash()?!=expected{return Ok(json!({"error":"原片在解码期间变化，未使用旧预览"}));}
        return Ok(result.unwrap_or_else(|error|json!({"error":error})));
    }
    let result=match action {
        "media_index_photo"=>index(&conn,&input),
        "media_preview"=>preview(manifest,library,&input,None),
        _=>return Err("未知媒体操作".into()),
    };
    // Decode/source errors belong to this item, not the engine/network retry boundary.
    Ok(result.unwrap_or_else(|error|json!({"error":error})))
}
fn index(conn:&Connection,input:&Source)->Result<Value,String>{
    let parsed=crate::t_sqlite::AFile::read_source_metadata(input.folder,input.path.to_str().ok_or("原片路径无效")?,input.kind)?;
    if parsed.width.unwrap_or(0)==0||parsed.height.unwrap_or(0)==0{return Err("暂时无法读取此媒体的尺寸，原片已保留".into());}
    unchanged(input)?;
    let tx=conn.unchecked_transaction().map_err(|e|e.to_string())?;
    let changed=tx.execute("UPDATE afiles SET file_type=?1,format_label=COALESCE(?2,format_label),width=CASE WHEN ?3>0 THEN ?3 ELSE width END,height=CASE WHEN ?4>0 THEN ?4 ELSE height END,duration=CASE WHEN ?5>0 THEN ?5 ELSE duration END,taken_date=COALESCE(taken_date,?6),e_date_time=COALESCE(e_date_time,?7),e_orientation=COALESCE(?8,e_orientation),content_identifier=?9,
        motion_photo_offset=CASE WHEN ?25 IS NULL THEN motion_photo_offset ELSE ?10 END,
        motion_photo_length=CASE WHEN ?25 IS NULL THEN motion_photo_length ELSE ?26 END,
        motion_photo_detector_version=CASE WHEN ?25 IS NULL THEN motion_photo_detector_version ELSE ?25 END,
        motion_photo_source_sha256=CASE WHEN ?25 IS NULL THEN motion_photo_source_sha256 ELSE ?27 END,
        media_subtype=CASE WHEN ?25 IS NULL OR live_photo_video_id IS NOT NULL OR media_subtype IN ('live_photo','raw_jpeg_pair') THEN media_subtype WHEN ?11='motion_photo' THEN ?11 WHEN media_subtype='motion_photo' THEN NULL ELSE media_subtype END,
        gps_latitude=COALESCE(gps_latitude,?12),gps_longitude=COALESCE(gps_longitude,?13),gps_altitude=COALESCE(gps_altitude,?14),geo_name=COALESCE(geo_name,?15),geo_admin1=COALESCE(geo_admin1,?16),geo_admin2=COALESCE(geo_admin2,?17),geo_cc=COALESCE(geo_cc,?18),e_make=COALESCE(e_make,?19),e_model=COALESCE(e_model,?20),e_lens_model=COALESCE(e_lens_model,?21)
        WHERE id=?22 AND size=?23 AND modified_at=?24 AND folder_id=?28 AND name=?29",
        params![input.kind,parsed.format_label,parsed.width,parsed.height,parsed.duration,parsed.taken_date,parsed.e_date_time,parsed.e_orientation,parsed.content_identifier,parsed.motion_photo_offset,parsed.media_subtype,parsed.gps_latitude,parsed.gps_longitude,parsed.gps_altitude,parsed.geo_name,parsed.geo_admin1,parsed.geo_admin2,parsed.geo_cc,parsed.e_make,parsed.e_model,parsed.e_lens_model,input.id,input.size,input.mtime,parsed.motion_photo_detector_version,parsed.motion_photo_length,parsed.motion_photo_source_sha256,input.folder,input.name]).map_err(|e|e.to_string())?;
    if changed!=1{return Err("图库记录已变化，未保存旧媒体信息".into());}
    // This fill-only metadata path retains the effective manual time above.
    // Publish the parser's source separately in the same transaction so a
    // newly populated raw EXIF date cannot turn the manual value into source.
    tx.execute("UPDATE fusion_capture_time SET source_seconds=?1 WHERE file_id=?2 AND source_seconds IS NOT ?1",
        params![parsed.taken_date,input.id]).map_err(|e|e.to_string())?;
    unchanged(input)?;
    tx.commit().map_err(|e|e.to_string())?;
    let names=HashSet::from([input.name.clone()]);
    let pairs=crate::t_sqlite::AFile::pair_live_photos_on_connection(conn,input.folder,&names,true)?;
    Ok(json!({"updated":true,"paired":pairs,"file_type":input.kind}))
}
fn preview(manifest:&Value,library:&str,input:&Source,content:Option<&str>)->Result<Value,String>{
    let cache=PathBuf::from(manifest["cachePath"].as_str().ok_or("预览目录不可用")?).join("native-media");
    fs::create_dir_all(&cache).map_err(|e|e.to_string())?;
    let key=blake3::hash(format!("v2:{library}:{}:{}:{}:{:?}:{}:{}",input.id,input.path.display(),input.size,input.modified,input.orientation,content.unwrap_or("")).as_bytes()).to_hex().to_string();
    let output=cache.join(format!("{key}.preview"));
    if !output.is_file(){
        let path=input.path.to_str().ok_or("原片路径无效")?;
        let bytes=if input.kind==3 {crate::t_image::get_raw_thumbnail(path,input.orientation,1600,crate::t_raw_display::RawDisplayOptions::rendered_bright())?}
            else if input.kind==2 {crate::t_video::get_video_thumbnail_sync(path,1600,None,None)?}
            else {crate::t_image::get_image_thumbnail(path,input.orientation,1600)?}.ok_or("此媒体暂时没有可用预览")?;
        if bytes.is_empty()||bytes.len()>16*1024*1024{return Err("媒体预览超出大小限制".into());}
        unchanged(input)?;
        let temp=cache.join(format!("{key}-{}.tmp",uuid::Uuid::new_v4()));
        fs::write(&temp,&bytes).map_err(|e|e.to_string())?;
        if let Err(error)=fs::rename(&temp,&output){let _=fs::remove_file(&temp);return Err(error.to_string());}
    }
    unchanged(input)?;
    Ok(json!({"path":output,"key":key,"bytes":fs::metadata(&output).map_err(|e|e.to_string())?.len()}))
}


//! Prepared metadata for the existing durable copy/import journal.
//! Uses the scanner's codecs and pair resolvers; never writes personal rows.
use crate::{t_sqlite::AFile,t_utils};
use rusqlite::{Connection,params};
use serde_json::{Value,json};
use sha2::{Digest,Sha256};
use std::{collections::{HashSet,BTreeMap},fs,io::Read,path::{Path,PathBuf},time::UNIX_EPOCH};

/// Read each selected directory as a whole before partitioning resource
/// families. Preserve the native filename, content-ID and visibility rules;
/// copied content IDs alone never join unrelated filenames.
pub(crate) fn snapshot_many(paths:&[PathBuf],raw:bool,cancelled:&impl Fn()->bool)->Result<(Vec<Vec<Value>>,Vec<String>),String>{
    let mut resources=BTreeMap::<PathBuf,Value>::new();let mut failed=Vec::new();
    for path in paths{
        if cancelled(){return Err("organize_cancelled".into());}
        if resources.contains_key(path){continue;}
        match snapshot(path.to_str().ok_or("原片名称无效")?,raw){
            Ok(group)=>for item in group{let source=PathBuf::from(item["source"].as_str().ok_or("原片名称无效")?);resources.entry(source).or_insert(item);},
            Err(_)=>failed.push(path.to_string_lossy().into_owned()),
        }
    }
    let media=resources.iter().filter(|(_,v)|!v["metadata"].is_null()).map(|(p,v)|(p.clone(),v.clone())).collect::<Vec<_>>();
    let scratch=Connection::open_in_memory().map_err(|e|e.to_string())?;
    scratch.execute_batch("CREATE TABLE albums(id INTEGER PRIMARY KEY,path TEXT,file_types INTEGER,small_image_filter INTEGER,excluded_folders TEXT);
      CREATE TABLE afolders(id INTEGER PRIMARY KEY,album_id INTEGER,path TEXT);
      CREATE TABLE afiles(id INTEGER PRIMARY KEY,folder_id INTEGER,name TEXT,file_type INTEGER,width INTEGER,height INTEGER,content_identifier TEXT,media_subtype TEXT,live_photo_video_id INTEGER);
      CREATE TABLE fusion_photo_state(file_id INTEGER PRIMARY KEY,hidden INTEGER,trashed INTEGER);").map_err(|e|e.to_string())?;
    let mut folders=BTreeMap::<PathBuf,i64>::new();let mut metadata=Vec::new();
    for (index,(path,row)) in media.iter().enumerate(){
        let parent=path.parent().ok_or("原片文件夹无效")?.to_path_buf();
        let folder=if let Some(id)=folders.get(&parent){*id}else{
            let id=folders.len() as i64+1;
            scratch.execute("INSERT INTO albums VALUES(?1,?2,7,0,'[]')",params![id,parent.to_string_lossy().as_ref()]).map_err(|e|e.to_string())?;
            scratch.execute("INSERT INTO afolders VALUES(?1,?1,?2)",params![id,parent.to_string_lossy().as_ref()]).map_err(|e|e.to_string())?;
            folders.insert(parent,id);id
        };
        let mut item:AFile=serde_json::from_value(row["metadata"].clone()).map_err(|e|e.to_string())?;
        item.id=Some(index as i64+1);item.folder_id=folder;item.album_visible=true;item.live_photo_video_id=None;
        scratch.execute("INSERT INTO afiles VALUES(?1,?2,?3,?4,?5,?6,?7,?8,NULL)",params![item.id,folder,item.name,item.file_type,item.width,item.height,item.content_identifier,item.media_subtype]).map_err(|e|e.to_string())?;
        metadata.push(item);
    }
    for folder in folders.values(){
        let names=metadata.iter().filter(|m|m.folder_id==*folder).map(|m|m.name.clone()).collect::<HashSet<_>>();
        AFile::pair_live_photos_on_connection(&scratch,*folder,&names,true)?;
    }
    for item in &mut metadata{
        let (identifier,subtype,pair):(Option<String>,Option<String>,Option<i64>)=scratch.query_row("SELECT content_identifier,media_subtype,live_photo_video_id FROM afiles WHERE id=?1",[item.id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).map_err(|e|e.to_string())?;
        item.content_identifier=identifier;item.media_subtype=subtype;item.live_photo_video_id=pair;
    }
    if raw{
        for folder in folders.values(){
            let own=metadata.iter().filter(|m|m.folder_id==*folder).map(|m|serde_json::to_value(m).and_then(serde_json::from_value)).collect::<Result<Vec<AFile>,_>>().map_err(|e|e.to_string())?;
            for (id,pair) in AFile::raw_jpeg_pair_updates(&own){let m=&mut metadata[id as usize-1];m.live_photo_video_id=pair;m.media_subtype=pair.map(|_|"raw_jpeg_pair".into());}
        }
    }
    let mut used=HashSet::new();let mut groups=Vec::new();
    for initial in 0..metadata.len(){
        if used.contains(&initial){continue;}
        let mut primary=initial;let mut ancestors=HashSet::new();
        while let Some(owner)=metadata.iter().position(|m|m.live_photo_video_id==metadata[primary].id){if !ancestors.insert(primary){return Err("配套媒体关系形成循环".into());}primary=owner;}
        let mut selected=vec![primary];let mut cursor=primary;
        while let Some(pair)=metadata[cursor].live_photo_video_id{
            let index=(pair-1) as usize;if index>=metadata.len()||selected.contains(&index){return Err("配套媒体关系无效".into());}selected.push(index);cursor=index;
        }
        let base=media[primary].0.file_stem().and_then(|s|s.to_str()).ok_or("原片名称无效")?;
        let mut group=Vec::new();let mut sidecars=BTreeMap::new();
        for index in &selected{
            used.insert(*index);let path=&media[*index].0;let name=path.file_name().and_then(|s|s.to_str()).ok_or("原片名称无效")?;
            let suffix=if name.to_ascii_lowercase().starts_with(&base.to_ascii_lowercase()){name[base.len()..].to_string()}else{format!(".{}",path.extension().and_then(|s|s.to_str()).ok_or("配套扩展名无效")?)};
            let mut value=serde_json::to_value(&metadata[*index]).map_err(|e|e.to_string())?;value["id"]=Value::Null;value["live_photo_video_id"]=Value::Null;
            let pair=metadata[*index].live_photo_video_id.and_then(|id|selected.iter().position(|n|*n==id as usize-1));
            group.push(json!({"source":path,"suffix":suffix,"metadata":value,"expected":media[*index].1["expected"],"pair":pair}));
            let stem=path.file_stem().and_then(|s|s.to_str()).ok_or("原片名称无效")?;
            for (side,resource) in resources.iter().filter(|(p,v)|v["metadata"].is_null()&&p.parent()==path.parent()){
                let side_name=side.file_name().and_then(|s|s.to_str()).ok_or("侧车名称无效")?;
                let wanted=[format!("{stem}.aae"),format!("{name}.aae"),format!("{stem}.xmp"),format!("{name}.xmp")];
                if !wanted.iter().any(|n|n.eq_ignore_ascii_case(side_name)){continue;}
                let tail=if stem.eq_ignore_ascii_case(base){side_name[stem.len()..].to_string()}else{
                    let extension=path.extension().and_then(|s|s.to_str()).ok_or("配套扩展名无效")?;
                    if side_name.to_ascii_lowercase().starts_with(&name.to_ascii_lowercase()){format!(".{extension}{}",&side_name[name.len()..])}else{format!(".{extension}{}",&side_name[stem.len()..])}
                };
                let mut row=resource.clone();row["suffix"]=json!(tail);sidecars.insert(side.clone(),row);
            }
        }
        group.extend(sidecars.into_values());
        let mut suffixes=HashSet::new();if group.len()>64||group.iter().any(|v|!suffixes.insert(v["suffix"].as_str().unwrap_or("").to_ascii_lowercase())){return Err("配套资源命名冲突或数量过多，请先整理来源".into());}
        groups.push(group);
    }
    Ok((groups,failed))
}

fn hash(path:&Path)->Result<Value,String>{
    let original=fs::symlink_metadata(path).map_err(|e|e.to_string())?;
    if !original.is_file()||original.file_type().is_symlink(){return Err("原片不是普通文件".into());}
    #[cfg(windows)] {use std::os::windows::fs::MetadataExt;if original.file_attributes()&0x400!=0{return Err("不直接导入文件链接，请选择原片".into());}}
    let mut file=fs::File::open(path).map_err(|e|e.to_string())?;let before=file.metadata().map_err(|e|e.to_string())?;
    let mut digest=Sha256::new();let mut buffer=[0u8;1024*128];
    loop{let n=file.read(&mut buffer).map_err(|e|e.to_string())?;if n==0{break;}digest.update(&buffer[..n]);}
    let after=fs::metadata(path).map_err(|e|e.to_string())?;
    if before.len()!=original.len()||before.modified().ok()!=original.modified().ok()||after.len()!=before.len()||after.modified().ok()!=before.modified().ok(){return Err("原片在读取时变化，请重试".into());}
    let modified=before.modified().map_err(|e|e.to_string())?;
    let nanos=match modified.duration_since(UNIX_EPOCH){Ok(d)=>d.as_nanos() as i128,Err(e)=>-(e.duration().as_nanos() as i128)};
    let nanos=i64::try_from(nanos).map_err(|_|"原片日期超出范围")?;
    Ok(json!({"size":before.len(),"mtime_ns":nanos,"sha256":format!("{:x}",digest.finalize())}))
}
fn stem(path:&Path)->Result<String,String>{Ok(path.file_stem().and_then(|s|s.to_str()).ok_or("原片文件名无效")?.to_ascii_lowercase())}

pub(crate) fn snapshot(source:&str,group_raw:bool)->Result<Vec<Value>,String>{
    let path=Path::new(source);let parent=path.parent().ok_or("原片目录无效")?;
    let primary_kind=t_utils::get_file_type(source).ok_or("不支持的媒体格式")?;
    let main_stem=stem(path)?;let simple=main_stem.strip_suffix("_hevc").unwrap_or(&main_stem);
    let mut paths=vec![path.to_path_buf()];
    for entry in fs::read_dir(parent).map_err(|e|e.to_string())? {
        let candidate=entry.map_err(|e|e.to_string())?.path();
        if candidate==path||!candidate.is_file(){continue;}
        let Some(kind)=t_utils::get_file_type(&candidate.to_string_lossy()) else {continue;};
        if !group_raw && (kind==3 || primary_kind==3){continue;}
        let name=stem(&candidate)?;
        if name==simple||name==format!("{simple}_hevc"){paths.push(candidate);}
    }
    paths[1..].sort();
    if paths.len()>32{return Err("同名媒体候选过多，请先整理原片目录".into());}
    let mut metadata=Vec::new();let mut versions=Vec::new();
    for (index,path) in paths.iter().enumerate(){
        let version=hash(path)?;let name=path.to_str().ok_or("原片路径无效")?;
        let kind=t_utils::get_file_type(name).ok_or("不支持的媒体格式")?;
        let mut item=AFile::read_source_metadata(1,name,kind)?;
        if hash(path)?!=version{return Err("原片在解析期间变化，未复制旧信息".into());}
        item.id=Some(index as i64+1);item.album_visible=true;metadata.push(item);versions.push(version);
    }
    // Temporary relation assembly only, using the exact existing pairer. This
    // database is in memory and has no image vectors, user data or persistence.
    let scratch=Connection::open_in_memory().map_err(|e|e.to_string())?;
    scratch.execute_batch("CREATE TABLE albums(id INTEGER PRIMARY KEY,path TEXT,file_types INTEGER,small_image_filter INTEGER,excluded_folders TEXT);
      CREATE TABLE afolders(id INTEGER PRIMARY KEY,album_id INTEGER,path TEXT);
      CREATE TABLE afiles(id INTEGER PRIMARY KEY,folder_id INTEGER,name TEXT,file_type INTEGER,width INTEGER,height INTEGER,content_identifier TEXT,media_subtype TEXT,live_photo_video_id INTEGER);
      CREATE TABLE fusion_photo_state(file_id INTEGER PRIMARY KEY,hidden INTEGER,trashed INTEGER);").map_err(|e|e.to_string())?;
    scratch.execute("INSERT INTO albums VALUES(1,?1,7,0,'[]')",[parent.to_string_lossy().as_ref()]).map_err(|e|e.to_string())?;
    scratch.execute("INSERT INTO afolders VALUES(1,1,?1)",[parent.to_string_lossy().as_ref()]).map_err(|e|e.to_string())?;
    for item in &metadata{scratch.execute("INSERT INTO afiles VALUES(?1,1,?2,?3,?4,?5,?6,?7,NULL)",params![item.id,item.name,item.file_type,item.width,item.height,item.content_identifier,item.media_subtype]).map_err(|e|e.to_string())?;}
    let names=metadata.iter().map(|f|f.name.clone()).collect::<HashSet<_>>();
    AFile::pair_live_photos_on_connection(&scratch,1,&names,true)?;
    for item in &mut metadata {
        let (identifier,subtype,pair):(Option<String>,Option<String>,Option<i64>)=scratch.query_row("SELECT content_identifier,media_subtype,live_photo_video_id FROM afiles WHERE id=?1",[item.id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).map_err(|e|e.to_string())?;
        item.content_identifier=identifier;item.media_subtype=subtype;item.live_photo_video_id=pair;
    }
    if group_raw {
        for (id,pair) in AFile::raw_jpeg_pair_updates(&metadata){
            let item=&mut metadata[id as usize-1];item.live_photo_video_id=pair;item.media_subtype=pair.map(|_|"raw_jpeg_pair".to_string());
        }
    }
    let mut primary=0;let mut ancestors=HashSet::new();
    while let Some(owner)=metadata.iter().position(|f|f.live_photo_video_id==metadata[primary].id){
        if !ancestors.insert(primary){return Err("配套文件关系形成循环".into());}primary=owner;
    }
    let mut selected=vec![primary];let mut cursor=primary;
    while let Some(id)=metadata[cursor].live_photo_video_id {
        let next=usize::try_from(id-1).map_err(|_|"配套文件关系无效")?;
        if next>=metadata.len()||selected.contains(&next){return Err("配套文件关系重复或无效".into());}
        selected.push(next);cursor=next;
    }
    let base_stem=paths[primary].file_stem().and_then(|s|s.to_str()).ok_or("主文件名无效")?;
    let mut result=Vec::new();let mut seen=HashSet::new();
    for index in &selected {
        let item=&metadata[*index];let name=paths[*index].file_name().and_then(|s|s.to_str()).ok_or("配套文件名无效")?;
        let suffix=if name.to_ascii_lowercase().starts_with(&base_stem.to_ascii_lowercase()){name[base_stem.len()..].to_string()}else{format!(".{}",paths[*index].extension().and_then(|s|s.to_str()).ok_or("配套文件扩展名无效")?)};
        let pair=item.live_photo_video_id.and_then(|id|selected.iter().position(|n|*n==id as usize-1));
        let mut value=serde_json::to_value(item).map_err(|e|e.to_string())?;
        // Temporary pair IDs must never become catalog IDs, or make the same
        // selected JPG/MOV family different when submitted in reverse order.
        value["id"]=Value::Null;value["live_photo_video_id"]=Value::Null;
        result.push(json!({"source":paths[*index],"suffix":suffix,"metadata":value,"expected":versions[*index],"pair":pair}));seen.insert(paths[*index].clone());
    }
    let mut sidecars=Vec::new();
    for index in &selected {
        let original=&paths[*index];let original_stem=original.file_stem().and_then(|s|s.to_str()).ok_or("原片名无效")?;
        let ext=original.extension().and_then(|s|s.to_str()).unwrap_or("");
        let wanted=[format!("{original_stem}.aae"),format!("{original_stem}.{ext}.aae"),format!("{original_stem}.xmp"),format!("{original_stem}.{ext}.xmp")].map(|s|s.to_ascii_lowercase());
        for entry in fs::read_dir(parent).map_err(|e|e.to_string())?{
            let candidate=entry.map_err(|e|e.to_string())?.path();
            if wanted.iter().any(|w|candidate.file_name().is_some_and(|s|s.to_string_lossy().eq_ignore_ascii_case(w))) && seen.insert(candidate.clone()){sidecars.push(candidate);}
        }
    }
    sidecars.sort();
    for path in sidecars {
        let name=path.file_name().and_then(|s|s.to_str()).ok_or("侧车文件名无效")?;
        if !name.to_ascii_lowercase().starts_with(&base_stem.to_ascii_lowercase()){return Err("侧车名称与主照片不一致，请先整理配套文件".into());}
        result.push(json!({"source":path,"suffix":name[base_stem.len()..].to_string(),"metadata":null,"expected":hash(&path)?,"pair":null}));
    }
    Ok(result)
}

pub(crate) fn prepare(source:&str,target:&str,folder:Option<i64>,action:&str,policy:&str,group_raw:bool,batch:Option<&str>)->Result<Value,String>{
    let resources=snapshot(source,group_raw)?;
    let mut spec=json!({"scope":"copy","action":action,"file_path":resources[0]["source"],
        "target_path":target,"target_folder_id":folder,"policy":policy,"resources":resources});
    if let Some(batch)=batch {
        uuid::Uuid::parse_str(batch).map_err(|_|"导入批次编号无效")?;
        let identity=serde_json::to_vec(&json!(["copy-import-family-v1",crate::t_config::current_library_id()?,batch,&spec])).map_err(|e|e.to_string())?;
        let digest=blake3::hash(&identity);
        spec["operation_id"]=json!(uuid::Uuid::from_slice(&digest.as_bytes()[..16]).map_err(|e|e.to_string())?.to_string());
    }
    Ok(spec)
}
pub(crate) fn perform(source:&str,target:&str,folder:Option<i64>,action:&str,policy:&str,group_raw:bool,batch:Option<&str>)->Result<Value,String>{
    crate::t_local_files::perform(prepare(source,target,folder,action,policy,group_raw,batch)?)
}
pub(crate) fn import(source:&str,target:&str,folder:i64,group_raw:bool,batch:Option<&str>)->Result<AFile,String>{
    let result=perform(source,target,Some(folder),"import","keep_both",group_raw,batch)?;
    AFile::get_file_info(result["file_id"].as_i64().ok_or("导入任务未返回新照片编号")?)?.ok_or("导入结果不可用".into())
}

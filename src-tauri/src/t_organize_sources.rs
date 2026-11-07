//! Sealed date-organized input intent over the existing copy/file journal.
use crate::{t_config,t_copy_files,t_import_tree,t_local_files,t_sqlite::{self,AFolder,Album}};
use chrono::{Local,TimeZone};
use rusqlite::{OptionalExtension,params};
use serde_json::{Value,json};
use std::{collections::HashSet,fs::{self,OpenOptions},io::{Read,Write},path::{Path,PathBuf}};
const LIMIT:usize=64*1024*1024;
fn root(batch:&str)->Result<PathBuf,String>{
 let id=uuid::Uuid::parse_str(batch).map_err(|_|"日期整理批次无效")?;
 Ok(t_import_tree::cache()?.join("native-organize-inputs").join(id.to_string()))
}
fn read(path:&Path)->Result<Value,String>{
 let mut bytes=Vec::new();fs::File::open(path).map_err(|e|e.to_string())?.take((LIMIT+1)as u64).read_to_end(&mut bytes).map_err(|e|e.to_string())?;
 if bytes.len()>LIMIT{return Err("日期整理输入超过64MB".into());}serde_json::from_slice(&bytes).map_err(|e|e.to_string())
}
fn write_new(path:&Path,value:&Value)->Result<(),String>{
 let bytes=serde_json::to_vec(value).map_err(|e|e.to_string())?;if bytes.len()>LIMIT{return Err("日期整理输入超过64MB，请按子目录分批整理".into());}
 let mut file=OpenOptions::new().write(true).create_new(true).open(path).map_err(|e|e.to_string())?;
 file.write_all(&bytes).and_then(|_|file.sync_all()).map_err(|e|e.to_string())
}
pub(crate) fn prepare(source:&str,target:&str,album:i64,layout:&str,raw:bool,batch:&str,completed:&HashSet<String>,cancelled:&impl Fn()->bool,progress:&mut impl FnMut(Value))->Result<Value,String>{
 if !["day","month","year","none"].contains(&layout){return Err("Invalid import folder layout".into());}
 t_import_tree::ordinary_directory(Path::new(source))?;t_import_tree::ordinary_directory(Path::new(target))?;
 let source_root=fs::canonicalize(source).map_err(|e|e.to_string())?;let destination=fs::canonicalize(target).map_err(|e|e.to_string())?;
 let selected=AFolder::fetch(target)?.ok_or("目标文件夹尚未入库，请先刷新")?;
 let album_row=Album::get_album_by_id(album)?;let album_root=fs::canonicalize(&album_row.path).map_err(|e|e.to_string())?;
 if selected.album_id!=album||!destination.starts_with(&album_root){return Err("The destination folder must be inside the album".into());}
 if source_root.starts_with(&destination)||destination.starts_with(&source_root){return Err("The import source and destination folders cannot contain one another".into());}
 let library=t_config::current_library_id()?;let base=selected.path;let folder=selected.id.ok_or("目标编号不可用")?;
 let context=json!({"origin":"photo-fusion-organize-input-v1","library":library,"batch":batch,"source_root":source,"base_path":base,"base_folder_id":folder,"album_id":album,"layout":layout,"raw":raw});
 let path=root(batch)?;fs::create_dir_all(&path).map_err(|e|e.to_string())?;t_import_tree::ordinary_directory(&path)?;
 let lock=OpenOptions::new().create(true).truncate(false).read(true).write(true).open(path.join("input.lock")).map_err(|e|e.to_string())?;lock.lock().map_err(|e|e.to_string())?;
 if path.join("context.json").exists(){if read(&path.join("context.json"))?!=context{return Err("日期整理批次已属于其他目标".into());}}
 else{write_new(&path.join("context.json"),&context)?;}
 if path.join("prepared.json").exists(){return checked(&path,&context);}
 if cancelled()||path.join("cancelled").exists(){return Err("organize_cancelled".into());}
 let mut paths=Vec::new();
 for entry in walkdir::WalkDir::new(source).follow_links(false).into_iter().filter_entry(crate::t_utils::is_visible_or_root){
  if cancelled(){return Err("organize_cancelled".into());}
  let entry=entry.map_err(|e|e.to_string())?;
  if entry.file_type().is_symlink(){return Err("日期整理不跟随文件链接".into());}
  if entry.file_type().is_dir(){t_import_tree::ordinary_directory(entry.path())?;}
  if entry.file_type().is_file()&&crate::t_utils::get_file_type(&entry.path().to_string_lossy()).is_some(){paths.push(entry.into_path());}
 }
 paths.sort();progress(json!({"phase":"preparing","processed":0,"total":paths.len(),"totalSize":0,"imported":0,"skipped":0,"failed":0,"cancelled":false,"batchId":batch,"libraryId":library}));
 let(groups,failed)=t_copy_files::snapshot_many(&paths,raw,cancelled)?;
 let mut requests=Vec::new();let mut failed_paths=failed;
 for resources in groups{
  if cancelled(){return Err("organize_cancelled".into());}
  let names=resources.iter().filter(|r|!r["metadata"].is_null()).map(|r|r["source"].as_str().unwrap().to_string()).collect::<Vec<_>>();
  if names.iter().all(|p|completed.contains(p)){continue;}
  let mut timestamp=resources[0]["metadata"]["taken_date"].as_i64();let mut bindings=Vec::new();let mut overrides=Vec::new();
  let connection=t_sqlite::open_conn()?;
  for (index,item) in resources.iter().enumerate().filter(|(_,r)|!r["metadata"].is_null()){
   let path=Path::new(item["source"].as_str().ok_or("原片路径无效")?);let parent=path.parent().ok_or("原片路径无效")?;
   let known=connection.query_row("SELECT a.id,a.folder_id,a.name,a.size,a.modified_at,a.inode,a.taken_date,i.token,v.value,t.manual_seconds FROM afiles a JOIN afolders f ON f.id=a.folder_id JOIN fusion_file_incarnations i ON i.file_id=a.id LEFT JOIN fusion_photo_versions v ON v.file_id=a.id LEFT JOIN fusion_capture_time t ON t.file_id=a.id WHERE f.path=?1 AND a.name=?2",params![parent.to_string_lossy().as_ref(),path.file_name().and_then(|p|p.to_str()).ok_or("原片名无效")?],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,i64>(1)?,r.get::<_,String>(2)?,r.get::<_,i64>(3)?,r.get::<_,Option<i64>>(4)?,r.get::<_,Option<i64>>(5)?,r.get::<_,Option<i64>>(6)?,r.get::<_,String>(7)?,r.get::<_,Option<i64>>(8)?,r.get::<_,Option<i64>>(9)?))).optional().map_err(|e|e.to_string())?;
   if let Some((id,folder,name,size,modified,inode,effective,token,revision,manual))=known{
    if Some(size)==item["metadata"]["size"].as_i64()&&modified==item["metadata"]["modified_at"].as_i64()&&(inode.is_none()||inode==item["metadata"]["inode"].as_i64()){
     bindings.push(json!({"id":id,"folder_id":folder,"name":name,"token":token,"revision":revision}));
     if index==0{timestamp=effective;}
     if let Some(seconds)=manual{overrides.push(json!({"resource":index,"seconds":seconds}));}
    }
   }
  }
  drop(connection);
  let relative=if layout=="none"{String::new()}else if let Some(time)=timestamp{
   match Local.timestamp_opt(time,0).single(){Some(date)=>date.format(match layout{"day"=>"%Y/%Y-%m-%d","month"=>"%Y/%Y-%m",_=>"%Y"}).to_string(),None=>{failed_paths.extend(names);continue;}}
  }else{failed_paths.extend(names);continue;};
  let target=relative.split('/').filter(|s|!s.is_empty()).fold(PathBuf::from(&base),|p,s|p.join(s));
  let mut spec=json!({"scope":"copy","action":"import","policy":"keep_both","file_path":resources[0]["source"],"resources":resources,"target_path":target,"target_folder_id":null,
    "organize":{"batch":batch,"base_path":base,"base_folder_id":folder,"album_id":album,"source_root":source,"relative":relative,"source_refs":bindings,"capture_overrides":overrides}});
  let identity=serde_json::to_vec(&json!(["organize-family-v1",library,batch,spec])).map_err(|e|e.to_string())?;let digest=blake3::hash(&identity);
  spec["operation_id"]=json!(uuid::Uuid::from_slice(&digest.as_bytes()[..16]).map_err(|e|e.to_string())?.to_string());requests.push(t_local_files::request(spec)?);
 }
 let mut prepared=context.clone();prepared["requests"]=json!(requests);prepared["failedPaths"]=json!(failed_paths);
 write_new(&path.join("preparing.json"),&prepared)?;crate::t_file_coord::rename_no_replace(&path.join("preparing.json"),&path.join("prepared.json")).map_err(|e|e.to_string())?;
 Ok(prepared)
}
fn checked(path:&Path,context:&Value)->Result<Value,String>{
 t_import_tree::ordinary_directory(path)?;let value=read(&path.join("prepared.json"))?;
 for key in ["origin","library","batch","base_path","base_folder_id","album_id","source_root","layout","raw"]{if value[key]!=context[key]{return Err("日期整理封存批次已变化".into());}}
 let requests=value["requests"].as_array().ok_or("日期整理请求无效")?;
 for spec in requests{
  let relative=spec["organize"]["relative"].as_str().ok_or("日期目录无效")?;
  if relative.split('/').any(|s|s==".."||s.contains('\\')||s.contains(':'))||Path::new(relative).is_absolute(){return Err("日期目录无效".into());}
  if spec["library"]!=value["library"]||spec["origin"]!="photo-fusion-desktop-file-v1"||spec["action"]!="import"||spec["scope"]!="copy"||spec["organize"]["batch"]!=value["batch"]||spec["organize"]["base_path"]!=value["base_path"]||spec["organize"]["base_folder_id"]!=value["base_folder_id"]||spec["organize"]["album_id"]!=value["album_id"]||spec["organize"]["source_root"]!=value["source_root"]{return Err("日期整理请求不属于原目标".into());}
  let target=relative.split('/').filter(|s|!s.is_empty()).fold(PathBuf::from(value["base_path"].as_str().ok_or("日期目标无效")?),|p,s|p.join(s));
  if spec["target_path"].as_str()!=target.to_str(){return Err("日期整理请求的位置已变化".into());}
 }Ok(value)
}
pub(crate) fn pending()->Result<Vec<Vec<Value>>,String>{
 let base=t_import_tree::cache()?.join("native-organize-inputs");if !base.exists(){return Ok(Vec::new());}t_import_tree::ordinary_directory(&base)?;
 let mut all=Vec::new();for entry in fs::read_dir(base).map_err(|e|e.to_string())?{
  let path=entry.map_err(|e|e.to_string())?.path();if !path.join("prepared.json").is_file()||path.join("cancelled").exists(){continue;}
  let result=(||{let context=read(&path.join("context.json"))?;if root(context["batch"].as_str().ok_or("批次无效")?)?!=path{return Err("日期批次位置无效".to_string());}let v=checked(&path,&context)?;Ok(v["requests"].as_array().ok_or("批次无效")?.clone())})();
  match result{Ok(requests)=>{if !requests.is_empty(){all.push(requests);}},Err(e)=>eprintln!("保留待检查的日期整理输入: {e}")}
 }Ok(all)
}
pub(crate) fn recover(app:&tauri::AppHandle)->Result<(),String>{for requests in pending()?{if let Err(e)=t_local_files::enqueue_batch(app,requests){eprintln!("恢复日期整理: {e}");}}Ok(())}
pub(crate) fn cancelled(batch:&str)->bool{root(batch).map(|p|p.join("cancelled").exists()).unwrap_or(true)}
pub(crate) fn cancel(app:&tauri::AppHandle,batch:&str,library:&str)->Result<(),String>{
 let path=root(batch)?;fs::create_dir_all(&path).map_err(|e|e.to_string())?;t_import_tree::ordinary_directory(&path)?;
 if path.join("context.json").exists()&&read(&path.join("context.json"))?["library"]!=library{return Err("日期整理属于其他图库".into());}
 let file=OpenOptions::new().create(true).append(true).open(path.join("cancelled")).map_err(|e|e.to_string())?;file.sync_all().map_err(|e|e.to_string())?;
 t_local_files::call(app,json!({"organize_cancel":batch,"library":library})).map(|_|())
}

/// Observe receipts from the existing recovery executor. This is a progress
/// projection, not another executor or persistent task table.
pub(crate) fn execute(app:&tauri::AppHandle,prepared:Value,initial:HashSet<String>,cancelled:&impl Fn()->bool,report:&mut impl FnMut(Value))->Result<Value,String>{
 let requests=prepared["requests"].as_array().ok_or("日期整理请求无效")?.clone();let library=prepared["library"].as_str().ok_or("日期图库无效")?;let batch=prepared["batch"].as_str().ok_or("日期批次无效")?;
 if !requests.is_empty(){if let Err(error)=t_local_files::enqueue_batch(app,requests.clone()){if !cancelled()&&!self::cancelled(batch){return Err(error);}}}
 let database=crate::t_storage::get_library_db_path(library)?;
 let connection=rusqlite::Connection::open_with_flags(database,rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e|e.to_string())?;
 connection.busy_timeout(std::time::Duration::from_secs(5)).map_err(|e|e.to_string())?;
 let failed_preparation=prepared["failedPaths"].as_array().map(Vec::len).unwrap_or(0);
 let total=failed_preparation+requests.iter().map(|r|r["resources"].as_array().map(|rows|rows.iter().filter(|v|!v["metadata"].is_null()).count()).unwrap_or(0)).sum::<usize>();
 let size=requests.iter().flat_map(|r|r["resources"].as_array().into_iter().flatten()).filter_map(|r|r["expected"]["size"].as_u64()).sum::<u64>();
 let mut last=Value::Null;let mut cancel_sent=false;
 loop{
  let is_cancelled=cancelled()||self::cancelled(batch);
  if is_cancelled&&!cancel_sent{self::cancel(app,batch,library)?;cancel_sent=true;}
  let mut completed=initial.clone();let(mut imported,mut skipped,mut failed,mut terminal)=(0,0,failed_preparation,0);
  for request in &requests{
   let operation=format!("desktop-file-{}",request["operation_id"].as_str().ok_or("任务编号无效")?);
   let row=connection.query_row("SELECT phase,result FROM fusion_file_operations WHERE user_id=0 AND operation_id=?1",[operation],|r|Ok((r.get::<_,String>(0)?,r.get::<_,Option<String>>(1)?))).optional().map_err(|e|e.to_string())?;
   let paths=request["resources"].as_array().ok_or("配套资源无效")?.iter().filter(|v|!v["metadata"].is_null()).map(|r|r["source"].as_str().unwrap_or("").to_string()).collect::<Vec<_>>();
   match row{
    Some((phase,result)) if phase=="done"=>{terminal+=1;let value:Value=result.as_deref().map(serde_json::from_str).transpose().map_err(|e|e.to_string())?.unwrap_or(Value::Null);if value["skipped"]==true{skipped+=paths.len();}else{imported+=paths.len();}completed.extend(paths);},
    Some((phase,_)) if ["failed","needs_attention"].contains(&phase.as_str())=>{terminal+=1;failed+=paths.len();},
    Some((phase,_)) if phase=="cancelled"=>{terminal+=1;},
    None if is_cancelled=>{terminal+=1;},
    _=>{}
   }
  }
  let mut completed=completed.into_iter().collect::<Vec<_>>();completed.sort();
  let progress=json!({"phase":"importing","processed":imported+skipped+failed,"total":total,"totalSize":size,"imported":imported,"skipped":skipped,"failed":failed,"cancelled":is_cancelled,"batchId":batch,"libraryId":library});
  if progress!=last{report(progress.clone());last=progress.clone();}
  if terminal==requests.len(){let mut result=progress;result["completedPaths"]=json!(completed);return Ok(result);}
  std::thread::sleep(std::time::Duration::from_millis(200));
 }
}

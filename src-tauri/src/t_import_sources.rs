//! Durable inputs for the existing copy/import journal, not a second catalog.
//! Pixels/downloads/DOM files stay here until their native journal commits.
use crate::{t_config,t_copy_files,t_local_files,t_sqlite::AFile};
use serde::{Deserialize,Serialize};
use serde_json::{Value,json};
use std::{collections::HashSet,fs::{self,File,OpenOptions},io::{Read,Write},path::{Path,PathBuf}};

pub(crate) const DIRECTORY:&str="native-import-sources";
pub(crate) const MARKER:&str=".photo-fusion-source.json";
const PREPARED:&str=".prepared.json";
const LOCK:&str=".source.lock";
const LIMIT:usize=64*1024*1024;
#[cfg(test)]
static FIXTURE_CACHE:std::sync::OnceLock<PathBuf>=std::sync::OnceLock::new();
#[cfg(test)]
pub(crate) fn set_fixture_cache(cache:PathBuf){
 let manifest=PathBuf::from(env!("CARGO_MANIFEST_DIR"));let root=manifest.parent().unwrap();
 let allowed=[root.join("work/integration-phase17"),root.join("work/phase7")];
 fs::create_dir_all(&cache).unwrap();let cache=cache.canonicalize().unwrap();assert!(allowed.into_iter().any(|path|cache.starts_with(path.canonicalize().unwrap())));FIXTURE_CACHE.set(cache).unwrap();
}
#[derive(Serialize,Deserialize)]
struct Context{origin:String,id:String,library:String,folder:i64,target:String,raw:bool,#[serde(default="owned_default")]owned_sources:bool}
fn owned_default()->bool{true}

fn root()->Result<PathBuf,String>{
 #[cfg(test)]if let Some(cache)=FIXTURE_CACHE.get(){return Ok(cache.join(DIRECTORY));}
 Ok(t_config::get_app_cache_dir()?.join(DIRECTORY))
}
fn regular(path:&Path,directory:bool)->Result<(),String>{
 let meta=fs::symlink_metadata(path).map_err(|e|e.to_string())?;
 if meta.file_type().is_symlink()||meta.is_dir()!=directory{return Err("导入暂存位置已变化".into());}
 #[cfg(windows)]{use std::os::windows::fs::MetadataExt;if meta.file_attributes()&0x400!=0{return Err("导入暂存位置不能是文件链接".into());}}
 Ok(())
}
fn location(id:&str)->Result<PathBuf,String>{
 let parsed=uuid::Uuid::parse_str(id).map_err(|_|"导入暂存编号无效")?;
 if parsed.to_string()!=id{return Err("导入暂存编号无效".into());}
 let base=root()?;regular(&base,true)?;let path=base.join(id);regular(&path,true)?;Ok(path)
}
fn locked(id:&str)->Result<(PathBuf,Context,File),String>{
 let path=location(id)?;regular(&path.join(LOCK),false)?;
 let lock=OpenOptions::new().read(true).write(true).open(path.join(LOCK)).map_err(|e|e.to_string())?;
 lock.lock().map_err(|e|e.to_string())?;regular(&path.join(MARKER),false)?;
 let bytes=fs::read(path.join(MARKER)).map_err(|e|e.to_string())?;if bytes.len()>16384{return Err("导入暂存记录无效".into());}
 let context:Context=serde_json::from_slice(&bytes).map_err(|_|"导入暂存记录无效")?;
 if context.origin!="photo-fusion-native-import-source-v1"||context.id!=id{return Err("导入暂存记录来源无效".into());}
 Ok((path,context,lock))
}
fn write_new(path:&Path,bytes:&[u8])->Result<(),String>{
 let mut file=OpenOptions::new().write(true).create_new(true).open(path).map_err(|e|e.to_string())?;
 file.write_all(bytes).and_then(|_|file.sync_all()).map_err(|e|e.to_string())
}
pub(crate) fn begin(folder:i64,target:&str,raw:bool)->Result<String,String>{
 begin_mode(folder,target,raw,true)
}
fn begin_mode(folder:i64,target:&str,raw:bool,owned_sources:bool)->Result<String,String>{
 let base=root()?;fs::create_dir_all(&base).map_err(|e|e.to_string())?;regular(&base,true)?;
 let id=uuid::Uuid::new_v4().to_string();let path=base.join(&id);fs::create_dir(&path).map_err(|e|e.to_string())?;
 let context=Context{origin:"photo-fusion-native-import-source-v1".into(),id:id.clone(),library:t_config::current_library_id()?,folder,target:target.into(),raw,owned_sources};
 write_new(&path.join(LOCK),b"")?;
 write_new(&path.join(MARKER),&serde_json::to_vec(&context).map_err(|e|e.to_string())?)?;Ok(id)
}
fn filename(name:&str)->Result<(),String>{
 let stem=name.split('.').next().unwrap_or("").to_ascii_uppercase();
 let device=matches!(stem.as_str(),"CON"|"PRN"|"AUX"|"NUL")||["COM","LPT"].iter().any(|p|stem.strip_prefix(p).is_some_and(|n|n.len()==1&&matches!(n.as_bytes()[0],b'1'..=b'9')));
 if name.is_empty()||name.encode_utf16().count()>240||name.starts_with('.')||name.ends_with('.')||name.ends_with(' ')||name.chars().any(|c|c.is_control()||"<>:\"/\\|?*".contains(c))||device{return Err("导入文件名无效".into());}Ok(())
}
pub(crate) fn put(id:&str,name:&str,bytes:&[u8])->Result<(),String>{
 put_modified(id,name,bytes,None)
}
pub(crate) fn put_modified(id:&str,name:&str,bytes:&[u8],modified_at:Option<i64>)->Result<(),String>{
 filename(name)?;if bytes.is_empty()||bytes.len()>200*1024*1024{return Err("导入文件为空或超过200MB".into());}
 let(path,context,_lock)=locked(id)?;
 if context.library!=t_config::current_library_id()?{return Err("图库已切换，请返回原图库完成导入".into());}
 if path.join(PREPARED).exists()||!context.owned_sources{return Err("导入批次已经提交，不能再加入文件".into());}
 let files=fs::read_dir(&path).map_err(|e|e.to_string())?.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())?;
 if files.len()>=130{return Err("一次拖入最多128个文件，请分批导入".into());}
 if files.iter().any(|e|e.file_name().to_string_lossy().eq_ignore_ascii_case(name)){return Err("同一导入批次中存在同名文件".into());}
 let ext=Path::new(name).extension().and_then(|e|e.to_str()).unwrap_or("");
 if crate::t_utils::get_file_type(name).is_none()&&!ext.eq_ignore_ascii_case("xmp")&&!ext.eq_ignore_ascii_case("aae"){return Err("不支持的导入文件类型".into());}
 let destination=path.join(name);write_new(&destination,bytes)?;
 if let Some(milliseconds)=modified_at{
  let duration=std::time::Duration::from_millis(milliseconds.unsigned_abs());
  let time=if milliseconds>=0{std::time::UNIX_EPOCH.checked_add(duration)}else{std::time::UNIX_EPOCH.checked_sub(duration)}.ok_or("文件日期超出范围")?;
  OpenOptions::new().write(true).open(destination).and_then(|f|f.set_modified(time)).map_err(|e|e.to_string())?;
 }Ok(())
}

/// Freeze all families before any staged source can be consumed by the worker.
pub(crate) fn prepare(id:&str)->Result<Vec<Value>,String>{
 let(path,context,_lock)=locked(id)?;
 if context.library!=t_config::current_library_id()?{return Err("图库已切换，请返回原图库完成导入".into());}
 if path.join(PREPARED).exists(){return read_prepared(&path,&context);}
 let mut files=fs::read_dir(&path).map_err(|e|e.to_string())?.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())?;files.sort_by_key(|e|e.file_name());
 let mut requests=Vec::new();let mut seen=HashSet::new();
 for file in files {
  let source=file.path();let Some(source_text)=source.to_str()else{return Err("导入文件路径无效".into());};
  if crate::t_utils::get_file_type(source_text).is_none(){continue;}
  let mut spec=t_copy_files::prepare(source_text,&context.target,Some(context.folder),"import","keep_both",context.raw,Some(id))?;
  spec["owned_staging"]=json!({"directory":path});
  spec["input_intent"]=json!({"directory":path});
  let spec=t_local_files::request(spec)?;
  if seen.insert(spec["operation_id"].as_str().ok_or("导入任务编号无效")?.to_string()){requests.push(spec);}
 }
 if requests.is_empty(){return Err("未找到可导入的照片或视频".into());}
 let bytes=serde_json::to_vec(&requests).map_err(|e|e.to_string())?;if bytes.len()>LIMIT{return Err("导入信息过多，请分批导入".into());}
 // A private prepared intent only hands the same stable IDs to the existing
 // journal after a process restart. File execution and receipts stay there.
 let temp=path.join(".prepared-writing.json");write_new(&temp,&bytes)?;
 crate::t_file_coord::rename_no_replace(&temp,&path.join(PREPARED)).map_err(|e|e.to_string())?;
 Ok(requests)
}
fn read_prepared(path:&Path,context:&Context)->Result<Vec<Value>,String>{
 regular(&path.join(PREPARED),false)?;
 let mut bytes=Vec::new();File::open(path.join(PREPARED)).map_err(|e|e.to_string())?.take((LIMIT+1)as u64).read_to_end(&mut bytes).map_err(|e|e.to_string())?;
 if bytes.len()>LIMIT{return Err("导入暂存任务过大".into());}
 let requests:Vec<Value>=serde_json::from_slice(&bytes).map_err(|_|"导入暂存任务无效")?;
 if requests.is_empty()||requests.iter().any(|v|v["origin"]!="photo-fusion-desktop-file-v1"||v["scope"]!="copy"||v["action"]!="import"||v["library"]!=context.library||v["target_folder_id"]!=context.folder||v["target_path"]!=context.target||v.get("input_intent").or_else(||v.get("owned_staging")).and_then(|v|v["directory"].as_str())!=Some(path.to_string_lossy().as_ref())||v.get("owned_staging").is_some()!=context.owned_sources){
  return Err("导入暂存任务与原目标不一致".into());
 }Ok(requests)
}
pub(crate) fn finish(id:&str)->Result<Vec<AFile>,String>{
 let requests=prepare(id)?;let values=t_local_files::perform_batch(requests)?;
 let mut files=Vec::new();for value in values {
  let file=AFile::get_file_info(value["file_id"].as_i64().ok_or("导入结果缺少照片编号")?)?.ok_or("导入结果不可用")?;files.push(file);
 }Ok(files)
}
pub(crate) fn bytes(bytes:&[u8],name:&str,folder:i64,target:&str,raw:bool)->Result<AFile,String>{
 let id=begin(folder,target,raw)?;put(&id,name,bytes)?;finish(&id)?.into_iter().next().ok_or("导入没有返回照片".into())
}
pub(crate) fn prepare_download(bytes:&[u8],mime:&str,name:Option<&str>,folder:i64,target:&str,raw:bool)->Result<String,String>{
 let ext=crate::t_utils::image_mime_to_ext(mime).ok_or("不支持的下载图片类型")?;
 if !crate::t_utils::validate_image_bytes(ext,bytes){return Err("下载内容与图片格式不匹配，未导入目标图库".into());}
 let id=begin(folder,target,raw)?;
 {
  let(path,_context,_lock)=locked(&id)?;let folder=path.to_str().ok_or("暂存路径无效")?;
  let saved=name.and_then(|n|crate::t_utils::save_downloaded_bytes_with_name(bytes,mime,n,folder))
   .or_else(||crate::t_utils::save_bytes_to_folder(bytes,mime,folder)).ok_or("下载内容与图片格式不匹配，未导入目标图库")?;
  OpenOptions::new().write(true).open(saved).and_then(|f|f.sync_all()).map_err(|e|e.to_string())?;
 }
 prepare(&id)?;Ok(id)
}
pub(crate) fn prepare_paths(paths:&[PathBuf],folder:i64,target:&str,raw:bool,batch:&str)->Result<Vec<Value>,String>{
 let mut requests=Vec::new();let mut seen=HashSet::new();
 for path in paths {
  let Some(path)=path.to_str()else{continue;};if crate::t_utils::get_file_type(path).is_none(){continue;}
  let spec=t_local_files::request(t_copy_files::prepare(path,target,Some(folder),"import","keep_both",raw,Some(batch))?)?;
  if seen.insert(spec["operation_id"].as_str().ok_or("导入任务编号无效")?.to_string()){requests.push(spec);}
 }
 if requests.is_empty(){return Err("剪贴板中没有支持的照片或视频".into());}Ok(requests)
}
pub(crate) fn import_paths(paths:&[PathBuf],folder:i64,target:&str,raw:bool)->Result<Vec<AFile>,String>{
 let requests=seal_paths(paths,folder,target,raw)?;
 let values=t_local_files::perform_batch(requests)?;
 values.into_iter().map(|value|AFile::get_file_info(value["file_id"].as_i64().ok_or("导入结果缺少照片编号")?)?.ok_or("导入结果不可用".into())).collect()
}
pub(crate) fn seal_paths(paths:&[PathBuf],folder:i64,target:&str,raw:bool)->Result<Vec<Value>,String>{
 let id=begin_mode(folder,target,raw,false)?;let(path,_context,_lock)=locked(&id)?;
 let mut requests=prepare_paths(paths,folder,target,raw,&id)?;
 for request in &mut requests{request["input_intent"]=json!({"directory":path});}
 let bytes=serde_json::to_vec(&requests).map_err(|e|e.to_string())?;if bytes.len()>LIMIT{return Err("导入信息超过64MB，请分批导入".into());}
 let temp=path.join(".prepared-writing.json");write_new(&temp,&bytes)?;crate::t_file_coord::rename_no_replace(&temp,&path.join(PREPARED)).map_err(|e|e.to_string())?;Ok(requests)
}
pub(crate) fn pending()->Result<Vec<Vec<Value>>,String>{
 let base=root()?;if !base.exists(){return Ok(Vec::new());}regular(&base,true)?;let mut batches=Vec::new();
 for entry in fs::read_dir(&base).map_err(|e|e.to_string())? {
  let entry=entry.map_err(|e|e.to_string())?;let id=entry.file_name().to_string_lossy().into_owned();
  if uuid::Uuid::parse_str(&id).is_err()||!entry.path().join(PREPARED).is_file(){continue;}
  let result=(||{let(path,context,_lock)=locked(&id)?;read_prepared(&path,&context)})();
  match result{Ok(requests)=>batches.push(requests),Err(error)=>eprintln!("保留待检查的导入暂存任务: {error}")}
 }Ok(batches)
}
pub(crate) fn recover(app:&tauri::AppHandle)->Result<(),String>{
 for requests in pending()?{if let Err(error)=t_local_files::enqueue_batch(app,requests){eprintln!("待恢复导入任务: {error}");}}Ok(())
}

#[cfg(test)]
mod tests {
 use super::*;
 #[test]
 fn imported_input_names_reject_traversal_streams_device_aliases_and_private_records(){
  for name in ["../a.jpg","C:\\a.jpg","a.jpg:secret","CON.jpg","LPT1.JPG","nul.png","x/1.png",".prepared.json","a.jpg.","a.jpg ","a\n.jpg","a?.png"]{assert!(filename(name).is_err(),"{name}");}
  for name in ["中文实况.JPG","Live_HEVC.MOV","photo.JPG.XMP","IMG_0090.AAE","手机截图 1.png"]{assert!(filename(name).is_ok(),"{name}");}
 }
}

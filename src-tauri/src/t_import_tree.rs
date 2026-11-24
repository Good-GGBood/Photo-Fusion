//! Native metadata inputs for the existing directory/file task journal.
use crate::{t_config,t_copy_files,t_sqlite::AFolder,t_utils};
use serde_json::{Value,json};
use sha2::{Digest,Sha256};
use std::{fs,io::Write,path::Path};
#[cfg(test)]
static FIXTURE_CACHE:std::sync::OnceLock<std::path::PathBuf>=std::sync::OnceLock::new();
#[cfg(test)]
pub(crate) fn set_fixture_cache(cache:std::path::PathBuf){
 let manifest=std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));let root=manifest.parent().unwrap();
 let allowed=[root.join("work/integration-phase17"),root.join("work/phase7")];
 fs::create_dir_all(&cache).unwrap();let cache=cache.canonicalize().unwrap();assert!(allowed.into_iter().any(|path|cache.starts_with(path.canonicalize().unwrap())));FIXTURE_CACHE.set(cache).unwrap();
}
pub(crate) fn cache()->Result<std::path::PathBuf,String>{
 #[cfg(test)]if let Some(cache)=FIXTURE_CACHE.get(){return Ok(cache.clone());}
 t_config::get_app_cache_dir()
}

pub(crate) fn ordinary_directory(path:&Path)->Result<(),String>{
 let meta=fs::symlink_metadata(path).map_err(|e|e.to_string())?;
 if !meta.is_dir()||meta.file_type().is_symlink(){return Err("请选择普通文件夹".into());}
 #[cfg(windows)]{use std::os::windows::fs::MetadataExt;if meta.file_attributes()&0x400!=0{return Err("目录包含链接或占位资源，请先选择实际文件夹".into());}}
 Ok(())
}
pub(crate) fn snapshot(source:&str,raw:bool)->Result<Value,String>{
 let source=Path::new(source);ordinary_directory(source)?;
 let mut paths=Vec::new();let mut folders=Vec::new();
 for entry in walkdir::WalkDir::new(source).follow_links(false).into_iter().filter_entry(t_utils::is_visible_or_root){
  let entry=entry.map_err(|e|e.to_string())?;
  if entry.file_type().is_symlink(){return Err("目录中存在文件链接，未导入不确定的资源".into());}
  if entry.file_type().is_dir(){ordinary_directory(entry.path())?;let relative=entry.path().strip_prefix(source).map_err(|e|e.to_string())?.to_string_lossy().replace('\\',"/");folders.push(if relative.is_empty(){".".into()}else{relative});}
  else if entry.file_type().is_file()&&t_utils::get_file_type(&entry.path().to_string_lossy()).is_some(){paths.push(entry.path().to_path_buf());}
 }
 paths.sort();let mut items=Vec::new();
 let(groups,failed)=t_copy_files::snapshot_many(&paths,raw,&||false)?;
 if !failed.is_empty(){return Err(format!("{} 个媒体文件解析失败，原目录保留，请检查后重试",failed.len()));}
 for group in groups{
  for item in &group{
   if item["metadata"].is_null(){continue;}
   let original=Path::new(item["source"].as_str().ok_or("原片路径无效")?);
   let relative=original.strip_prefix(source).map_err(|_|"配套文件超出来源目录")?.to_string_lossy().replace('\\',"/");
   let pair=item["pair"].as_u64().map(|id|Path::new(group[id as usize]["source"].as_str().unwrap()).strip_prefix(source).map(|p|p.to_string_lossy().replace('\\',"/")).map_err(|_|"配套文件超出来源目录")).transpose()?;
   items.push(json!({"relative":relative,"metadata":item["metadata"],"expected":item["expected"],"pair_relative":pair}));
  }
 }
 Ok(json!({"folders":folders,"items":items}))
}
pub(crate) fn copy_prepare(source:&str,target:&str,album:i64,policy:&str,raw:bool)->Result<Value,String>{
 let folder=AFolder::fetch(source)?.ok_or("来源目录尚未入库，请先刷新")?;
 let mut spec=json!({"scope":"folder","action":"copy","catalog_version":2,"folder_path":folder.path,"folder_id":folder.id,
   "target_path":target,"target_album_id":album,"policy":policy});
 if album>0{
  let target_folder=AFolder::fetch(target)?.ok_or("目标目录尚未入库，请先刷新")?;
  spec["target_folder_id"]=json!(target_folder.id.ok_or("目标目录编号不可用")?);
  let mut data=snapshot(&folder.path,raw)?;
  data["origin"]=json!("photo-fusion-folder-copy-input-v1");data["library"]=json!(t_config::current_library_id()?);
  data["source"]=json!(&folder.path);data["target_path"]=json!(target);data["target_album_id"]=json!(album);
  let bytes=serde_json::to_vec(&data).map_err(|e|e.to_string())?;if bytes.len()>64*1024*1024{return Err("目录媒体信息超过64MB，请按子目录分批复制".into());}
  let root=cache()?.join("native-tree-inputs");fs::create_dir_all(&root).map_err(|e|e.to_string())?;ordinary_directory(&root)?;
  let path=root.join(format!("{}.json",uuid::Uuid::new_v4()));let mut file=fs::OpenOptions::new().create_new(true).write(true).open(&path).map_err(|e|e.to_string())?;
  file.write_all(&bytes).and_then(|_|file.sync_all()).map_err(|e|e.to_string())?;
  spec["metadata_manifest"]=json!({"path":path,"sha256":format!("{:x}",Sha256::digest(&bytes))});
 }
 Ok(spec)
}

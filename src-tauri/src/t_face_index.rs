//! One native face pass, pinned to a library and source version. Both the
//! original desktop command and the phone service use this implementation.
use super::{FaceEngine, FaceData};
use crate::{t_sqlite::{AFile,AThumb,Face},t_image};
use rusqlite::{Connection,OptionalExtension,params};
use serde_json::{Value,json};
use std::{fs,path::{Path,PathBuf},time::UNIX_EPOCH};

/// Transform explicit encoded-pixel rectangles. New detections are stored as
/// normalized upright coordinates, independent of catalog/thumbnail dimensions.
#[cfg(test)]
pub(crate) fn orient_box(b:[f32;4],width:f32,height:f32,orientation:i32,inverse:bool)->[f32;4] {
    let swapped=matches!(orientation,5..=8);
    let (w,h,o)=if inverse {(if swapped{height}else{width},if swapped{width}else{height},match orientation{6=>8,8=>6,x=>x})}else{(width,height,orientation)};
    let point=|x:f32,y:f32|match o{2=>(w-x,y),3=>(w-x,h-y),4=>(x,h-y),5=>(y,x),6=>(h-y,x),7=>(h-y,w-x),8=>(y,w-x),_=>(x,y)};
    let points=[point(b[0],b[1]),point(b[0]+b[2],b[1]),point(b[0],b[1]+b[3]),point(b[0]+b[2],b[1]+b[3])];
    let x=points.iter().map(|p|p.0).fold(f32::INFINITY,f32::min);let y=points.iter().map(|p|p.1).fold(f32::INFINITY,f32::min);
    let right=points.iter().map(|p|p.0).fold(f32::NEG_INFINITY,f32::max);let bottom=points.iter().map(|p|p.1).fold(f32::NEG_INFINITY,f32::max);
    [x,y,right-x,bottom-y]
}

#[derive(Clone,PartialEq)]
struct Source { path:PathBuf,size:i64,mtime:i64,width:u32,height:u32,orientation:i32,processed:i32,file_type:i64 }
fn catalog_dimensions(path:&Path,file_type:i64,w:u32,h:u32,orientation:i32)->(u32,u32){
    // Same convention as AFile::read_info: normal raster metadata is upright;
    // RAW, HEIC and TIFF decoders already supply their own dimensions.
    if matches!(orientation,5..=8) && file_type!=3 && !t_image::is_heic_path(&path.to_string_lossy()) && !crate::t_libraw::is_tiff_path(&path.to_string_lossy()) {(h,w)}else{(w,h)}
}
fn source(conn:&Connection,id:i64)->Result<Source,String>{
    conn.query_row(&format!("SELECT b.path,a.name,a.size,a.modified_at,a.width,a.height,COALESCE(a.e_orientation,1),COALESCE(a.has_faces,0),a.file_type FROM afiles a JOIN afolders b ON b.id=a.folder_id WHERE a.id=?1 AND a.file_type IN (1,3) AND {}",AFile::face_scope_sql()),[id],|row|{
        Ok(Source{path:Path::new(&row.get::<_,String>(0)?).join(row.get::<_,String>(1)?),size:row.get(2)?,mtime:row.get(3)?,width:row.get(4)?,height:row.get(5)?,orientation:row.get(6)?,processed:row.get(7)?,file_type:row.get(8)?})
    }).map_err(|_|"照片不可分析、已隐藏或目录已排除，请刷新图库".into())
}
fn stamp(metadata:&fs::Metadata)->Result<(i64,i64),String>{
    Ok((i64::try_from(metadata.len()).map_err(|_|"照片过大")?,metadata.modified().map_err(|_|"无法读取原片日期")?.duration_since(UNIX_EPOCH).map_err(|_|"原片日期无效")?.as_secs() as i64))
}
pub(crate) fn pending(conn:&Connection)->Result<Vec<i64>,String>{
    let mut statement=conn.prepare(&format!("SELECT a.id FROM afiles a JOIN afolders b ON b.id=a.folder_id WHERE a.file_type IN (1,3) AND COALESCE(a.has_faces,0)=0 AND a.width>0 AND a.height>0 AND {} ORDER BY a.id",AFile::face_scope_sql())).map_err(|e|e.to_string())?;
    statement.query_map([],|row|row.get(0)).map_err(|e|e.to_string())?.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())
}

pub(crate) fn one(conn:&Connection,library:&str,engine:&mut FaceEngine,id:i64,expected:Option<(i64,i64)>)->Result<Value,String>{
    let before=source(conn,id)?;
    if before.width==0||before.height==0{return Err("照片尺寸不可用，请先刷新图库".into());}
    if expected.is_some_and(|value|value!=(before.size,before.mtime)){return Err("照片版本已变化，未写入旧的人脸结果".into());}
    let mut options=fs::OpenOptions::new();options.read(true);
    // Hold a read handle that denies external writes/renames on Windows. Native
    // file jobs also hold the existing cross-process scan/change lock.
    #[cfg(windows)] {use std::os::windows::fs::OpenOptionsExt;options.share_mode(1);}
    let guard=options.open(&before.path).map_err(|_|"无法读取原片，等待文件恢复后重试")?;
    if stamp(&guard.metadata().map_err(|e|e.to_string())?)?!=(before.size,before.mtime){return Err("原片已变化，请先刷新图库".into());}
    let saved=conn.query_row("SELECT size,modified_at,width,height,orientation FROM fusion_face_scans WHERE file_id=?1",[id],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,i64>(1)?,r.get::<_,u32>(2)?,r.get::<_,u32>(3)?,r.get::<_,i32>(4)?))).optional().map_err(|e|e.to_string())?;
    let fingerprint=(before.size,before.mtime,before.width,before.height,before.orientation);
    let faces:i64=conn.query_row("SELECT COUNT(*) FROM faces WHERE file_id=?1",[id],|r|r.get(0)).map_err(|e|e.to_string())?;
    if before.processed>0 && saved.as_ref().is_none_or(|value|*value==fingerprint) {return Ok(json!({"faces":faces,"skipped":true}));}
    if faces>0 {return Err("原片变化后仍有人物归属，请在电脑核对已有的人脸后再重新分析".into());}
    engine.select_space(conn)?;
    let thumb=AThumb::fetch_with_conn_for_library(conn,id,library)?.and_then(|thumb|thumb.thumb_data);
    let preview=thumb.as_deref().and_then(|bytes|engine.process_image_from_bytes(bytes).ok());
    let (mut found,(w,h))=match preview {
        Some(value) if !value.0.is_empty()=>value,
        _=>{
            let image=image::open(&before.path).map_err(|e|format!("原片暂时无法解码，可在恢复或更新格式支持后重试：{e}"))?;
            if catalog_dimensions(&before.path,before.file_type,image.width(),image.height(),before.orientation)!=(before.width,before.height){return Err("原片尺寸已变化，请先刷新图库".into());}
            let image=t_image::apply_orientation(image,before.orientation);engine.process_dynamic_image(&image)?
        }
    };
    if w==0||h==0{return Err("人脸预览尺寸无效".into());}
    for face in &mut found {
        if face.embedding.len()!=if engine.use_sface{128}else{512}||face.embedding.iter().any(|v|!v.is_finite())||face.embedding.iter().map(|v|v*v).sum::<f32>()<=0.0{return Err("模型返回了无效的人脸向量".into());}
        let normalized=[face.bbox.x/w as f32,face.bbox.y/h as f32,face.bbox.width/w as f32,face.bbox.height/h as f32];
        if normalized.iter().any(|v|!v.is_finite())||normalized[0]<0.0||normalized[1]<0.0||normalized[2]<=0.0||normalized[3]<=0.0||normalized[0]+normalized[2]>1.00001||normalized[1]+normalized[3]>1.00001{return Err("模型返回了无效的人脸位置".into());}
        face.bbox.x=normalized[0];face.bbox.y=normalized[1];face.bbox.width=normalized[2].min(1.0-face.bbox.x);face.bbox.height=normalized[3].min(1.0-face.bbox.y);
    }
    persist(conn,id,&before,&found,||stamp(&guard.metadata().map_err(|e|e.to_string())?))?;
    Ok(json!({"faces":found.len(),"skipped":false}))
}

fn persist<F>(conn:&Connection,id:i64,before:&Source,faces:&[FaceData],stat:F)->Result<(),String> where F:FnOnce()->Result<(i64,i64),String>{
    let tx=conn.unchecked_transaction().map_err(|e|e.to_string())?;
    // Acquire the writer before the compare, including concurrent native scans.
    tx.execute("UPDATE afiles SET has_faces=has_faces WHERE id=?1",[id]).map_err(|e|e.to_string())?;
    if source(&tx,id)?!=*before||stat()? != (before.size,before.mtime){return Err("照片在分析期间变化，未写入旧的人脸结果".into());}
    let count:i64=tx.query_row("SELECT COUNT(*) FROM faces WHERE file_id=?1",[id],|r|r.get(0)).map_err(|e|e.to_string())?;
    if count>0{return Err("其他分析已写入此照片，请刷新后继续".into());}
    if let Some(first)=faces.first(){
        let dim=(first.embedding.len()*4) as i64;
        let conflict:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM faces WHERE length(embedding) IN (512,2048) AND length(embedding)<>?1)",[dim],|r|r.get(0)).map_err(|e|e.to_string())?;
        if conflict{return Err("人脸索引格式不同，已保留原有分组".into())}
    }
    for face in faces {
        let box_json=json!({"coordinate_space":"normalized-upright","x":face.bbox.x,"y":face.bbox.y,"width":face.bbox.width,"height":face.bbox.height,"confidence":face.bbox.confidence}).to_string();
        Face::add_with_conn(&tx,id,&box_json,&face.embedding)?;
    }
    Face::mark_scanned_with_conn(&tx,id,if faces.is_empty(){2}else{1})?;
    tx.execute("INSERT OR REPLACE INTO fusion_face_scans VALUES (?1,?2,?3,?4,?5,?6,?7)",params![id,before.size,before.mtime,before.width,before.height,before.orientation,chrono::Utc::now().timestamp()]).map_err(|e|e.to_string())?;
    tx.commit().map_err(|e|e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shared_face_rotated_catalog_uses_upright_raster_dimensions(){
        for orientation in 1..=8 {
            let expected=if orientation>=5{(512,600)}else{(600,512)};
            assert_eq!(catalog_dimensions(Path::new("portrait.jpg"),1,600,512,orientation),expected);
            for (path,file_type) in [("portrait.dng",3),("portrait.heic",1),("portrait.tiff",1)] {
                assert_eq!(catalog_dimensions(Path::new(path),file_type,600,512,orientation),(600,512));
            }
        }
    }
    #[test]
    fn shared_face_all_exif_boxes_round_trip_and_match_pixels(){
        let bbox=[10.0,20.0,30.0,40.0];
        let expected=[[10.,20.,30.,40.],[60.,20.,30.,40.],[60.,140.,30.,40.],[10.,140.,30.,40.],[20.,10.,40.,30.],[140.,10.,40.,30.],[140.,60.,40.,30.],[20.,60.,40.,30.]];
        for orientation in 1..=8 {
            let forward=orient_box(bbox,100.,200.,orientation,false);assert_eq!(forward,expected[(orientation-1)as usize]);
            assert_eq!(orient_box(forward,100.,200.,orientation,true),bbox);
            let mut image=image::RgbImage::from_pixel(100,200,image::Rgb([0,0,0]));
            for y in 20..60 {for x in 10..40 {image.put_pixel(x,y,image::Rgb([255,0,0]));}}
            let oriented=t_image::apply_orientation(image.into(),orientation).to_rgb8();let found=oriented.enumerate_pixels().filter(|(_,_,p)|p.0==[255,0,0]).map(|(x,y,_)|(x,y)).collect::<Vec<_>>();
            assert_eq!(found.iter().map(|p|p.0).min().unwrap(),forward[0] as u32);assert_eq!(found.iter().map(|p|p.1).min().unwrap(),forward[1] as u32);
        }
    }
    #[test]
    fn shared_face_photo_checkpoint_is_atomic_and_rejects_a_changed_source(){
        let c=Connection::open_in_memory().unwrap();
        c.execute_batch("PRAGMA foreign_keys=ON;CREATE TABLE albums(id INTEGER PRIMARY KEY,path TEXT,file_types INTEGER,small_image_filter INTEGER,excluded_folders TEXT);INSERT INTO albums VALUES(1,'/qa',7,0,'[]');CREATE TABLE afolders(id INTEGER PRIMARY KEY,album_id INTEGER,path TEXT,is_excluded_from_search INTEGER);INSERT INTO afolders VALUES(1,1,'/qa',0);CREATE TABLE afiles(id INTEGER PRIMARY KEY,folder_id INTEGER,name TEXT,size INTEGER,modified_at INTEGER,width INTEGER,height INTEGER,e_orientation INTEGER,has_faces INTEGER,file_type INTEGER,live_photo_video_id INTEGER);INSERT INTO afiles VALUES(1,1,'test.jpg',100,1700000000,100,200,6,0,1,NULL);CREATE TABLE persons(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT,cover_face_id INTEGER,thumbnail BLOB,created_at INTEGER);CREATE TABLE faces(id INTEGER PRIMARY KEY AUTOINCREMENT,file_id INTEGER,bbox TEXT,embedding BLOB,person_id INTEGER,created_at INTEGER,FOREIGN KEY(file_id) REFERENCES afiles(id),FOREIGN KEY(person_id) REFERENCES persons(id) ON DELETE SET NULL);").unwrap();
        c.execute_batch(include_str!("../../deployment/librephotos/fusion_state.sql")).unwrap();c.execute_batch(include_str!("../../deployment/librephotos/fusion_faces.sql")).unwrap();
        let before=source(&c,1).unwrap();
        let face=FaceData{bbox:super::super::FaceBox{x:10.,y:20.,width:30.,height:40.,confidence:0.99,landmarks:None},embedding:vec![1.;512]};
        assert!(persist(&c,1,&before,&[face.clone()],||Ok((101,1700000000))).is_err());
        assert_eq!(c.query_row("SELECT COUNT(*) FROM faces",[],|r|r.get::<_,i64>(0)).unwrap(),0);assert_eq!(source(&c,1).unwrap().processed,0);
        assert_eq!(c.query_row("SELECT COUNT(*) FROM fusion_face_scans",[],|r|r.get::<_,i64>(0)).unwrap(),0);
        persist(&c,1,&before,&[face.clone()],||Ok((100,1700000000))).unwrap();
        assert_eq!(c.query_row("SELECT COUNT(*) FROM faces",[],|r|r.get::<_,i64>(0)).unwrap(),1);assert_eq!(source(&c,1).unwrap().processed,1);
        assert_eq!(c.query_row("SELECT COUNT(*) FROM fusion_face_scans",[],|r|r.get::<_,i64>(0)).unwrap(),1);
        assert!(persist(&c,1,&before,&[face],||Ok((100,1700000000))).is_err());assert_eq!(c.query_row("SELECT COUNT(*) FROM faces",[],|r|r.get::<_,i64>(0)).unwrap(),1);
    }
}

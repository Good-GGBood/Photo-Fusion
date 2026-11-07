//! Conditional persistence of Motion Photo inspection results.
use rusqlite::{params,Connection};
use crate::t_motion_detect::{Decision,Inspection};

#[derive(Clone,Debug)]
pub(crate) struct Snapshot {
    pub id:i64, pub folder_id:i64, pub name:String, pub size:i64,
    pub modified_at:Option<i64>, pub inode:Option<i64>,
    pub offset:Option<i64>, pub length:Option<i64>, pub version:Option<i64>,
    pub sha256:Option<String>, pub subtype:Option<String>, pub live_video_id:Option<i64>,
}

#[derive(Debug,PartialEq,Eq)]
pub(crate) enum Outcome { Applied, Stale, Uncertain }

pub(crate) fn mark_seen(conn:&Connection,id:i64,time:i64)->rusqlite::Result<()> {
    // A photo that was encountered must not be removed by mark-and-sweep just
    // because its metadata changed while it was being inspected. This only
    // updates scan bookkeeping, never the user's classification or metadata.
    conn.execute("UPDATE afiles SET last_scan_time=MAX(COALESCE(last_scan_time,0),?1) WHERE id=?2",params![time,id])?;
    Ok(())
}

pub(crate) fn commit(conn:&Connection, old:&Snapshot, inspection:Option<Inspection>, time:i64)->rusqlite::Result<Outcome> {
    let Some(inspection)=inspection else {mark_seen(conn,old.id,time)?;return Ok(Outcome::Uncertain)};
    let (offset,length,hash,subtype)=match inspection.decision {
        Decision::Found{offset,length} => {
            let hash=inspection.source_sha256;
            let valid_hash=hash.as_ref().is_some_and(|s|s.len()==64 && s.bytes().all(|b|b.is_ascii_digit() || (b'a'..=b'f').contains(&b)));
            let bounds=offset>0 && length>0 && offset.checked_add(length).is_some_and(|end|i64::try_from(end).is_ok_and(|end|end<=old.size));
            if !valid_hash || !bounds {mark_seen(conn,old.id,time)?;return Ok(Outcome::Uncertain)}
            let subtype=if old.live_video_id.is_some() || matches!(old.subtype.as_deref(),Some("live_photo"|"raw_jpeg_pair")) {
                old.subtype.clone()
            } else {Some("motion_photo".to_string())};
            (Some(offset as i64),Some(length as i64),hash,subtype)
        }
        Decision::Disabled | Decision::Absent => {
            let subtype=if old.live_video_id.is_none() && old.subtype.as_deref()==Some("motion_photo") {None} else {old.subtype.clone()};
            (Some(0),None,None,subtype)
        }
        Decision::Uncertain(_) => {mark_seen(conn,old.id,time)?;return Ok(Outcome::Uncertain)}
    };
    let changed=conn.execute("UPDATE afiles SET motion_photo_offset=?1,motion_photo_length=?2,
        motion_photo_detector_version=2,motion_photo_source_sha256=?3,media_subtype=?4,
        last_scan_time=MAX(COALESCE(last_scan_time,0),?5)
        WHERE id=?6 AND folder_id=?7 AND name=?8 AND size=?9 AND modified_at IS ?10 AND inode IS ?11
          AND motion_photo_offset IS ?12 AND motion_photo_length IS ?13 AND motion_photo_detector_version IS ?14
          AND motion_photo_source_sha256 IS ?15 AND media_subtype IS ?16 AND live_photo_video_id IS ?17",
        params![offset,length,hash,subtype,time,old.id,old.folder_id,old.name,old.size,old.modified_at,old.inode,
                old.offset,old.length,old.version,old.sha256,old.subtype,old.live_video_id])?;
    if changed==1 {Ok(Outcome::Applied)} else {mark_seen(conn,old.id,time)?;Ok(Outcome::Stale)}
}

//! Samsung HEIF Motion Photo inspection. Unknown layouts remain uncertain.
//! Existing JPEG detection and Apple photo/video pairing remain independent.
use std::{fs::File,io::{self,Read,Seek,SeekFrom},path::Path};
use crate::t_motion_detect::{self,Decision,Inspection};

const MAX_BOXES:usize=16384;
const MAX_SEF_SCAN:u64=8*1024*1024;
const MAX_MPV2_TAIL:u64=65536;
const MAX_TOTAL_SCAN:u64=16*1024*1024;
const MAX_MARKERS:usize=128;
const MARKER:&[u8]=b"MotionPhoto_Data";

fn read_at(file:&File,at:u64,n:usize,end:u64)->io::Result<Vec<u8>> {
    if at.checked_add(n as u64).is_none_or(|v|v>end) {return Err(io::ErrorKind::UnexpectedEof.into())}
    let mut f=file.try_clone()?;f.seek(SeekFrom::Start(at))?;
    let mut bytes=vec![0;n];f.read_exact(&mut bytes)?;Ok(bytes)
}
fn video(file:&File,start:u64,len:u64,end:u64)->io::Result<bool> {
    let Some(stop)=start.checked_add(len) else{return Ok(false)};
    if len<8 || stop>end {return Ok(false)}
    if t_motion_detect::mp4_length(file,start,stop)?!=Some(len) {return Ok(false)}
    t_motion_detect::validated_video(file,start,len)
}
fn boxes(file:&File,size:u64,flag:Option<bool>)->io::Result<Decision> {
    if flag==Some(false) {return Ok(Decision::Disabled)}
    let mut pos=0u64;let mut saw_container=false;let mut candidates:Vec<(u64,u64)>=Vec::new();
    let mut scanned=0u64;let mut markers=0usize;
    for index in 0..MAX_BOXES {
        if pos==size {break}
        if size.saturating_sub(pos)<8 {return Ok(Decision::Uncertain("truncated HEIF box"))}
        let head=read_at(file,pos,8,size)?;
        let mut len=u32::from_be_bytes(head[..4].try_into().unwrap()) as u64;
        let kind=&head[4..8];let mut header=8u64;
        if index==0 && kind!=b"ftyp" {return Ok(Decision::Uncertain("HEIF file type missing"))}
        if len==1 {
            let large=read_at(file,pos+8,8,size)?;len=u64::from_be_bytes(large.try_into().unwrap());header=16;
        } else if len==0 {len=size-pos;}
        let Some(end)=pos.checked_add(len) else {return Ok(Decision::Uncertain("HEIF box overflow"))};
        if len<header || end>size {return Ok(Decision::Uncertain("invalid HEIF box length"))}
        if kind==b"mpvd" {
            saw_container=true;
            let count=(len-header).min(MAX_MPV2_TAIL) as usize;
            scanned=scanned.saturating_add(count as u64);
            if scanned>MAX_TOTAL_SCAN {return Ok(Decision::Uncertain("HEIF motion scan limit"))}
            let tail=read_at(file,end-count as u64,count,end)?;
            for (i,window) in tail.windows(MARKER.len()).enumerate() {
                if window!=MARKER {continue}
                markers+=1;if markers>MAX_MARKERS {return Ok(Decision::Uncertain("HEIF motion marker limit"))}
                let off=i+MARKER.len();
                let Some(pointer)=tail.get(off..off+12) else {continue};
                if &pointer[..4]!=b"mpv2" {continue}
                let start=u32::from_be_bytes(pointer[4..8].try_into().unwrap()) as u64;
                let n=u32::from_be_bytes(pointer[8..12].try_into().unwrap()) as u64;
                if start<pos+header || !video(file,start,n,end)? {continue}
                if !candidates.contains(&(start,n)) {candidates.push((start,n));}
            }
        } else if kind==b"sefd" {
            saw_container=true;
            let count=(len-header).min(MAX_SEF_SCAN) as usize;
            scanned=scanned.saturating_add(count as u64);
            if scanned>MAX_TOTAL_SCAN {return Ok(Decision::Uncertain("HEIF motion scan limit"))}
            let head=read_at(file,pos+header,count,end)?;
            for (i,window) in head.windows(MARKER.len()).enumerate() {
                if window!=MARKER {continue}
                markers+=1;if markers>MAX_MARKERS {return Ok(Decision::Uncertain("HEIF motion marker limit"))}
                let start=pos+header+i as u64+MARKER.len() as u64;
                let Some(n)=t_motion_detect::mp4_length(file,start,end)? else {continue};
                let Some(stop)=start.checked_add(n) else {continue};
                if stop.checked_add(4).is_none_or(|v|v>end) || read_at(file,stop,4,end)?!=b"SEFH" {continue}
                if video(file,start,n,end)? && !candidates.contains(&(start,n)) {candidates.push((start,n));}
            }
        }
        pos=end;
    }
    if pos!=size {return Ok(Decision::Uncertain("HEIF box count exceeded"))}
    match candidates.as_slice() {
        [(offset,length)]=>Ok(Decision::Found{offset:*offset,length:*length}),
        [] if saw_container || flag==Some(true)=>Ok(Decision::Uncertain("unsupported HEIF motion layout")),
        []=>Ok(Decision::Absent),
        _=>Ok(Decision::Uncertain("multiple HEIF motion videos")),
    }
}
fn inspect_open(file:&File,size:u64)->io::Result<Decision> {
    let packets=match crate::t_heif_xmp::primary_xmp(file,size) {Ok(v)=>v,Err(_)=>return Ok(Decision::Uncertain("HEIF primary metadata unavailable"))};
    let flag=match t_motion_detect::heif_motion_flag(&packets) {Ok(v)=>v,Err(_)=>return Ok(Decision::Uncertain("invalid HEIF motion XMP"))};
    boxes(file,size,flag)
}
fn inspect_inner(path:&Path,after_open:impl FnOnce()->io::Result<()>)->io::Result<Inspection> {
    let file=File::open(path)?;let before=file.metadata()?;
    let identity=same_file::Handle::from_file(file.try_clone()?)?;
    after_open()?;
    let decision=inspect_open(&file,before.len())?;
    let source_sha256=if matches!(decision,Decision::Found{..}) {Some(t_motion_detect::digest_open(&mut file.try_clone()?)?)} else {None};
    let after=file.metadata()?;
    if identity!=same_file::Handle::from_path(path)? || before.len()!=after.len() || before.modified()?!=after.modified()? {
        return Ok(Inspection{decision:Decision::Uncertain("file changed while scanning"),source_sha256:None});
    }
    Ok(Inspection{decision,source_sha256})
}
pub(crate) fn inspect_verified(path:&Path)->io::Result<Inspection> {inspect_inner(path,||Ok(()))}
#[cfg(test)]
pub(crate) fn inspect_after_open(path:&Path,f:impl FnOnce()->io::Result<()>)->io::Result<Decision> {Ok(inspect_inner(path,f)?.decision)}

//! Bounded JPEG Motion Photo inspection.
//!
//! Uses `quick-xml` for namespace-aware XMP, `nom-exif` to parse a bounded
//! video track, and `same-file` to check opened-file identity. See
//! FUSION-SOURCES.md and THIRD_PARTY_NOTICES.txt for versions and licenses.
//! A structurally valid track may still contain undecodable frames. Unknown,
//! unsupported and changed-file results must not erase existing metadata.
use nom_exif::{MediaParser, MediaSource, TrackInfoTag};
use quick_xml::{events::Event, name::ResolveResult, reader::NsReader};
use sha2::{Digest,Sha256};
use std::{fs::File, io::{self, BufReader, Read, Seek, SeekFrom}, path::Path};

const XMP: &[u8] = b"http://ns.adobe.com/xap/1.0/\0";
const CAMERA: &[u8] = b"http://ns.google.com/photos/1.0/camera/";
const CONTAINER: &[u8] = b"http://ns.google.com/photos/1.0/container/";
const ITEM: &[u8] = b"http://ns.google.com/photos/1.0/container/item/";
const MAX_HEADER: u64 = 16 * 1024 * 1024;
const MAX_TRAILER_SCAN: u64 = 8 * 1024 * 1024;
// The parser may otherwise allocate for a giant declared metadata box.
const MAX_MOOV: u64 = 32 * 1024 * 1024;
const MAX_FTYP: u64 = 1024 * 1024;

#[derive(Default, Debug)]
struct Meta { flag: Option<bool>, legacy_flag: Option<bool>, legacy_offset: Option<u64>, foreign_flag:bool, items: Vec<(String, String, u64)> }
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Decision { Found { offset: u64, length: u64 }, Disabled, Absent, Uncertain(&'static str) }

#[derive(Debug)]
pub(crate) struct Inspection {
    pub decision: Decision,
    /// SHA-256 of the same opened source from which a video was detected.
    pub source_sha256: Option<String>,
}

fn add_flag(meta: &mut Meta, value: &str) -> Result<(), String> {
    let enabled = value.trim() == "1";
    if meta.flag.is_some_and(|v| v != enabled) { return Err("conflicting motion flags".into()); }
    meta.flag = Some(enabled);
    Ok(())
}
fn add_legacy_flag(meta: &mut Meta, value: &str) -> Result<(), String> {
    let enabled = value.trim() == "1";
    if meta.legacy_flag.is_some_and(|v| v != enabled) { return Err("conflicting legacy flags".into()); }
    meta.legacy_flag = Some(enabled);
    Ok(())
}
fn add_legacy_offset(meta: &mut Meta, value: &str) -> Result<(), String> {
    let offset = value.trim().parse::<u64>().map_err(|_| "invalid legacy offset")?;
    if meta.legacy_offset.is_some_and(|v|v!=offset) { return Err("conflicting legacy offsets".into()); }
    meta.legacy_offset = Some(offset);
    Ok(())
}

fn packet(meta: &mut Meta, xml: &[u8]) -> Result<(), String> {
    let mut reader = NsReader::from_reader(xml);
    let mut depth = 0usize;
    loop {
        match reader.read_event().map_err(|e| e.to_string())? {
            event @ (Event::Start(_) | Event::Empty(_)) => {
                let opened = matches!(&event, Event::Start(_));
                let tag = match event { Event::Start(tag) | Event::Empty(tag) => tag, _ => unreachable!() };
                let (element_ns, element_local) = reader.resolve_element(tag.name());
                let camera_element = matches!(element_ns, ResolveResult::Bound(uri) if uri.as_ref() == CAMERA);
                if element_local.as_ref()==b"MotionPhoto" && !camera_element {meta.foreign_flag=true;}
                let camera_property = if camera_element { Some(element_local.as_ref().to_vec()) } else { None };
                let valued_property = camera_property.as_deref().is_some_and(|v|matches!(v,b"MotionPhoto"|b"MicroVideo"|b"MicroVideoOffset"));
                let mut semantic = None;
                let mut mime = None;
                let mut length = None;
                for attr in tag.attributes() {
                    let attr = attr.map_err(|e| e.to_string())?;
                    let (ns, local) = reader.resolve_attribute(attr.key);
                    if local.as_ref()==b"MotionPhoto" && !matches!(ns,ResolveResult::Bound(uri) if uri.as_ref()==CAMERA) {meta.foreign_flag=true;continue;}
                    let ns = match ns { ResolveResult::Bound(uri) => uri.as_ref().to_vec(), _ => continue };
                    let name = local.as_ref();
                    let value = attr.decode_and_unescape_value(reader.decoder()).map_err(|e|e.to_string())?.to_string();
                    if ns == CAMERA && name == b"MotionPhoto" {
                        add_flag(meta, &value)?;
                    }
                    if ns == CAMERA && name == b"MicroVideo" { add_legacy_flag(meta, &value)?; }
                    if ns == CAMERA && name == b"MicroVideoOffset" { add_legacy_offset(meta, &value)?; }
                    if (ns == ITEM && name == b"Semantic") || (ns == CONTAINER && name == b"ItemSemantic") { semantic = Some(value.clone()); }
                    if (ns == ITEM && name == b"Mime") || (ns == CONTAINER && name == b"ItemMime") { mime = Some(value.clone()); }
                    if (ns == ITEM && name == b"Length") || (ns == CONTAINER && name == b"ItemLength") {
                        length = Some(value.parse::<u64>().map_err(|_| "invalid item length")?);
                    }
                }
                if let Some(semantic) = semantic { meta.items.push((semantic, mime.unwrap_or_default(), length.unwrap_or(0))); }
                if valued_property && opened {
                    let value = reader.read_text(tag.name()).map_err(|e|e.to_string())?;
                    let value = quick_xml::escape::unescape(&value).map_err(|e|e.to_string())?;
                    match camera_property.as_deref() {
                        Some(b"MotionPhoto")=>add_flag(meta, &value)?,
                        Some(b"MicroVideo")=>add_legacy_flag(meta, &value)?,
                        Some(b"MicroVideoOffset")=>add_legacy_offset(meta, &value)?,
                        _=>unreachable!(),
                    }
                } else if valued_property { return Err("empty camera property".into()); }
                else if opened { depth = depth.checked_add(1).ok_or("xml depth overflow")?; }
            }
            Event::End(_) => { depth = depth.checked_sub(1).ok_or("unexpected closing tag")?; }
            Event::Eof if depth == 0 => return Ok(()),
            Event::Eof => return Err("unclosed XML".into()),
            _ => {}
        }
    }
}

/// HEIF XMP belongs to the primary image, not the whole container. Multiple
/// packets must agree; an unknown namespace or malformed packet is uncertain.
pub(crate) fn heif_motion_flag(packets:&[Vec<u8>])->Result<Option<bool>,String> {
    let mut meta=Meta::default();
    for bytes in packets {packet(&mut meta,bytes)?;}
    if meta.flag.is_none() && meta.foreign_flag {return Err("unrecognized motion namespace".into())}
    Ok(meta.flag.or(meta.legacy_flag))
}

fn metadata(file: &mut File) -> io::Result<Result<Meta, String>> {
    let mut magic = [0;2]; file.read_exact(&mut magic)?;
    if magic != [0xff,0xd8] { return Ok(Err("not jpeg".into())); }
    let mut meta = Meta::default();
    loop {
        if file.stream_position()? > MAX_HEADER { return Ok(Err("header limit".into())); }
        let mut byte = [0;1]; file.read_exact(&mut byte)?;
        if byte[0] != 0xff { return Ok(Err("bad marker".into())); }
        loop { file.read_exact(&mut byte)?; if byte[0] != 0xff { break; } }
        let marker = byte[0];
        if marker == 0xda || marker == 0xd9 { return Ok(Ok(meta)); }
        if marker == 0x01 || (0xd0..=0xd7).contains(&marker) { continue; }
        let mut raw = [0;2]; file.read_exact(&mut raw)?;
        let size = u16::from_be_bytes(raw) as usize;
        if size < 2 { return Ok(Err("bad segment size".into())); }
        if marker == 0xe1 {
            let mut data = vec![0;size-2]; file.read_exact(&mut data)?;
            if data.starts_with(XMP) {
                if let Err(e) = packet(&mut meta, &data[XMP.len()..]) { return Ok(Err(e)); }
            }
        } else { file.seek(SeekFrom::Current((size-2) as i64))?; }
    }
}

struct Segment { file: File, start: u64, len: u64, pos: u64 }
impl Read for Segment {
    fn read(&mut self, b: &mut [u8]) -> io::Result<usize> {
        let count = (b.len() as u64).min(self.len.saturating_sub(self.pos)) as usize;
        self.file.seek(SeekFrom::Start(self.start + self.pos))?;
        let n = self.file.read(&mut b[..count])?; self.pos += n as u64; Ok(n)
    }
}
impl Seek for Segment {
    fn seek(&mut self, v: SeekFrom) -> io::Result<u64> {
        let n = match v { SeekFrom::Start(v)=>i128::from(v), SeekFrom::Current(v)=>i128::from(self.pos)+i128::from(v), SeekFrom::End(v)=>i128::from(self.len)+i128::from(v) };
        if !(0..=i128::from(self.len)).contains(&n) { return Err(io::ErrorKind::InvalidInput.into()); }
        self.pos=n as u64; Ok(self.pos)
    }
}

// Find the actual JPEG EOI while skipping metadata segments and honoring
// stuffed entropy bytes and restart markers, including progressive scans.
fn jpeg_end(file: &File) -> io::Result<Option<u64>> {
    let mut r=BufReader::new(file.try_clone()?);
    r.seek(SeekFrom::Start(0))?;
    let mut pair=[0;2]; r.read_exact(&mut pair)?;
    if pair!=[0xff,0xd8] {return Ok(None);}
    let mut entropy=false;
    loop {
        let mut one=[0];
        if r.read_exact(&mut one).is_err() { return Ok(None); }
        if one[0]!=0xff { if entropy {continue} else {return Ok(None)} }
        loop { if r.read_exact(&mut one).is_err() {return Ok(None)}; if one[0]!=0xff {break} }
        let marker=one[0];
        if marker==0xd9 {return Ok(Some(r.stream_position()?));}
        if entropy && (marker==0x00 || (0xd0..=0xd7).contains(&marker) || marker==0x01) {continue;}
        if marker==0x00 || marker==0xd8 {return Ok(None);}
        if marker==0x01 || (0xd0..=0xd7).contains(&marker) {continue;}
        if r.read_exact(&mut pair).is_err() {return Ok(None)}
        let size=u16::from_be_bytes(pair);
        if size<2 {return Ok(None)}
        r.seek(SeekFrom::Current(i64::from(size)-2))?;
        entropy=marker==0xda || (entropy && marker==0xdc);
    }
}

// Derive the MP4 box boundary before the Samsung SEF footer. Unknown or
// truncated trailing layouts are not silently treated as valid.
pub(crate) fn mp4_length(file:&File,start:u64,filesize:u64)->io::Result<Option<u64>> {
    let mut f=file.try_clone()?; let mut pos=start;
    let (mut ftyp,mut moov,mut mdat)=(false,false,false);
    for _ in 0..16384 {
        if pos==filesize { return Ok((ftyp&&moov&&mdat).then_some(pos-start)); }
        if filesize.saturating_sub(pos)<8 { return Ok(None); }
        f.seek(SeekFrom::Start(pos))?; let mut header=[0u8;8];f.read_exact(&mut header)?;
        if &header[..4]==b"SEFH" {return Ok((ftyp&&moov&&mdat).then_some(pos-start));}
        let kind=&header[4..8]; let mut size=u32::from_be_bytes(header[..4].try_into().unwrap()) as u64;
        let header_size=if size==1 {let mut large=[0;8];f.read_exact(&mut large)?;size=u64::from_be_bytes(large);16} else {8};
        if size<header_size || pos.checked_add(size).is_none_or(|end|end>filesize) {return Ok(None);}
        if pos==start && kind!=b"ftyp" {return Ok(None);}
        if (kind==b"ftyp" && size>MAX_FTYP) || (kind==b"moov" && size>MAX_MOOV) {return Ok(None);}
        if kind==b"ftyp" {ftyp=true;} else if kind==b"moov" {moov=true;} else if kind==b"mdat" || kind==b"moof" {mdat=true;}
        pos+=size;
    }
    Ok(None)
}

pub(crate) fn validated_video(file:&File,offset:u64,length:u64)->io::Result<bool> {
    let file=file.try_clone()?;
    let source=MediaSource::seekable(Segment {file,start:offset,len:length,pos:0});
    Ok(source.and_then(|source|MediaParser::new().parse_track(source))
        .as_ref().is_ok_and(|v|v.get(TrackInfoTag::Width).and_then(|x|x.as_u32()).is_some_and(|x|x>0)
            && v.get(TrackInfoTag::Height).and_then(|x|x.as_u32()).is_some_and(|x|x>0)))
}

fn samsung(file:&File,size:u64)->io::Result<Decision> {
    let Some(end)=jpeg_end(file)? else {return Ok(Decision::Uncertain("JPEG end unavailable"))};
    if end>=size {return Ok(Decision::Absent)}
    let n=(size-end).min(MAX_TRAILER_SCAN) as usize;
    let mut f=file.try_clone()?;f.seek(SeekFrom::Start(end))?;
    let mut bytes=vec![0;n];f.read_exact(&mut bytes)?;
    let marker=b"MotionPhoto_Data";
    let mut saw_marker=false;
    for (i,window) in bytes.windows(marker.len()).enumerate() {
        if window!=marker {continue} saw_marker=true;
        let begin=i+marker.len();let stop=(begin+65536).min(bytes.len());
        if begin>=stop {continue}
        for (rel,kind) in bytes[begin..stop].windows(4).enumerate() {
            if kind!=b"ftyp" || rel<4 {continue}
            let offset=end+(begin+rel-4) as u64;
            if let Some(length)=mp4_length(file,offset,size)? {
                if validated_video(file,offset,length)? {return Ok(Decision::Found{offset,length})}
            }
        }
    }
    if saw_marker {return Ok(Decision::Uncertain("unusable Samsung marker"))}
    // Older cameras sometimes append a bare MP4 with no marker or XMP. Keep
    // this legacy heuristic only when the video starts at the actual JPEG end
    // (allowing zero padding) and its boxes and video track are both valid.
    // A deliberately concatenated JPEG+MP4 is inherently indistinguishable.
    let max_padding=bytes.len().saturating_sub(8).min(65536);
    for pad in 0..=max_padding {
        if pad>0 && bytes[pad-1]!=0 {break}
        if bytes.get(pad+4..pad+8)!=Some(&b"ftyp"[..]) {continue}
        let offset=end+pad as u64;
        if let Some(length)=mp4_length(file,offset,size)? {
            if validated_video(file,offset,length)? {return Ok(Decision::Found{offset,length})}
        }
    }
    if size-end>MAX_TRAILER_SCAN {Ok(Decision::Uncertain("trailer scan limit"))}
    else {Ok(Decision::Uncertain("unrecognized JPEG trailer"))}
}

pub(crate) fn inspect(path: &Path) -> io::Result<Decision> {
    Ok(inspect_inner(path,||Ok(()))?.decision)
}

pub(crate) fn inspect_verified(path:&Path)->io::Result<Inspection> {
    inspect_inner(path,||Ok(()))
}

/// Hash the opened object, not a separately reopened path. Any observed
/// in-place change invalidates the result; callers still check path identity.
pub(crate) fn digest_open(source:&mut File)->io::Result<String> {
    let before=source.metadata()?;
    source.seek(SeekFrom::Start(0))?;
    let mut digest=Sha256::new();let mut buf=vec![0u8;1024*1024];
    loop {let n=source.read(&mut buf)?;if n==0 {break}digest.update(&buf[..n]);}
    let after=source.metadata()?;
    if before.len()!=after.len() || before.modified()?!=after.modified()? {
        return Err(io::Error::new(io::ErrorKind::InvalidData,"source changed during digest"));
    }
    Ok(format!("{:x}",digest.finalize()))
}

fn inspect_inner(path: &Path, after_open: impl FnOnce()->io::Result<()>) -> io::Result<Inspection> {
    let file = File::open(path)?;
    let before=file.metadata()?;
    let opened=same_file::Handle::from_file(file.try_clone()?)?;
    after_open()?;
    let result=detect_open(&file,before.len())?;
    let source_sha256=if matches!(result,Decision::Found{..}) {
        Some(digest_open(&mut file.try_clone()?)?)
    } else {None};
    let after=file.metadata()?;
    let now=same_file::Handle::from_path(path)?;
    if opened!=now || before.len()!=after.len() || before.modified()?!=after.modified()? {
        return Ok(Inspection{decision:Decision::Uncertain("file changed while scanning"),source_sha256:None});
    }
    Ok(Inspection{decision:result,source_sha256})
}

#[cfg(test)]
pub(crate) fn inspect_after_open(path:&Path, after_open:impl FnOnce()->io::Result<()>)->io::Result<Decision> {
    Ok(inspect_inner(path,after_open)?.decision)
}

fn detect_open(file: &File,size:u64) -> io::Result<Decision> {
    let mut file = file.try_clone()?;
    file.seek(SeekFrom::Start(0))?;
    let meta = match metadata(&mut file)? { Ok(m)=>m, Err(_)=>return Ok(Decision::Uncertain("invalid xmp or jpeg")) };
    if meta.flag == Some(false) { return Ok(Decision::Disabled); }
    if meta.flag.is_none() && meta.legacy_flag == Some(false) {return Ok(Decision::Disabled)}
    if meta.flag.is_none() && meta.foreign_flag {return Ok(Decision::Uncertain("unrecognized motion namespace"))}
    if meta.flag.is_none() && meta.legacy_flag.is_none() && meta.legacy_offset.is_none()
        && meta.items.iter().any(|(semantic,_,_)|semantic=="MotionPhoto")
    {return Ok(Decision::Uncertain("motion flag missing"))}
    let length = if meta.flag == Some(true) {
        let videos: Vec<_> = meta.items.iter().filter(|(s,_,_)| s=="MotionPhoto").collect();
        if videos.len()!=1 { return Ok(Decision::Uncertain("missing or duplicate video item")); }
        let video = videos[0];
        if !(video.1=="video/mp4" || video.1=="video/quicktime") { return Ok(Decision::Uncertain("invalid video MIME")); }
        if meta.items.last().map(|v|v.0.as_str()) != Some("MotionPhoto") { return Ok(Decision::Uncertain("video item is not last")); }
        video.2
    } else if meta.legacy_flag == Some(true) || (meta.legacy_flag.is_none() && meta.legacy_offset.is_some()) {
        match meta.legacy_offset { Some(n)=>n, None=>return Ok(Decision::Uncertain("legacy offset unavailable")) }
    } else { return samsung(&file,size); };
    if length==0 || length>=size { return Ok(Decision::Uncertain("invalid video bounds")); }
    let offset=size-length;
    match jpeg_end(&file)? {
        Some(end) if end <= offset => {},
        Some(_) => return Ok(Decision::Uncertain("video overlaps JPEG")),
        None => return Ok(Decision::Uncertain("JPEG end unavailable")),
    }
    let length=match mp4_length(&file,offset,offset+length)? {
        Some(n)=>n,
        None=>return Ok(Decision::Uncertain("video structure unavailable")),
    };
    if !validated_video(&file,offset,length)? { return Ok(Decision::Uncertain("video metadata unavailable")); }
    Ok(Decision::Found {offset,length})
}


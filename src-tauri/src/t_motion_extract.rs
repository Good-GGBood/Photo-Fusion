//! Bounded extraction of an embedded video from an original photo.
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom, Write};

/// Read the whole original once while passing those exact bytes to `observe`;
/// write only the requested video range. The caller must compare the observed
/// digest before publishing the private output file.
pub(crate) fn copy_segment_observed(
    source:&mut File,
    destination:&mut impl Write,
    offset:u64,
    length:u64,
    mut observe:impl FnMut(&[u8]),
)->io::Result<u64> {
    let before=source.metadata()?;
    let end=offset.checked_add(length).filter(|end|offset>0 && length>0 && *end<=before.len())
        .ok_or_else(||io::Error::new(io::ErrorKind::InvalidInput,"video range is outside the source"))?;
    source.seek(SeekFrom::Start(0))?;
    let mut buffer=vec![0u8;1024*1024];let mut position=0u64;let mut written=0u64;
    loop {
        let n=source.read(&mut buffer)?;if n==0 {break}
        let data=&buffer[..n];observe(data);
        let first=offset.saturating_sub(position).min(n as u64) as usize;
        let last=end.saturating_sub(position).min(n as u64) as usize;
        if first<last {destination.write_all(&data[first..last])?;written+=(last-first) as u64;}
        position=position.checked_add(n as u64).ok_or_else(||io::Error::new(io::ErrorKind::InvalidData,"source length overflow"))?;
    }
    let after=source.metadata()?;
    if position!=before.len() || written!=length || before.len()!=after.len() || before.modified().ok()!=after.modified().ok() {
        return Err(io::Error::new(io::ErrorKind::InvalidData,"source changed while extracting video"));
    }
    Ok(written)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::OpenOptions;
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);

    struct Fixture { path: std::path::PathBuf, file: File }
    impl Fixture {
        fn new(data: &[u8]) -> Self {
            let root=std::env::var_os("PHOTO_FUSION_TEST_WORK").map(std::path::PathBuf::from).unwrap_or_else(std::env::temp_dir);
            let path = root.join(format!("photo-fusion-motion-{}-{}", std::process::id(), NEXT.fetch_add(1, Ordering::Relaxed)));
            let mut file = OpenOptions::new().read(true).write(true).create_new(true).open(&path).unwrap();
            file.write_all(data).unwrap();
            Self { path, file }
        }
    }
    impl Drop for Fixture { fn drop(&mut self) { let _ = std::fs::remove_file(&self.path); } }

    fn copy_segment(source:&mut File,destination:&mut impl Write,offset:u64,length:Option<u64>)->io::Result<u64> {
        let length=match length {Some(n)=>n,None=>source.metadata()?.len().checked_sub(offset).unwrap_or(0)};
        copy_segment_observed(source,destination,offset,length,|_|{})
    }

    #[test]
    fn exact_video_segment_excludes_prefix_and_trailer() {
        let mut source=Fixture::new(b"imageVIDEOfooter");let mut out=Vec::new();
        assert_eq!(copy_segment(&mut source.file,&mut out,5,Some(5)).unwrap(),5);
        assert_eq!(out,b"VIDEO");
    }
    #[test]
    fn missing_length_preserves_legacy_to_end_behavior() {
        let mut source=Fixture::new(b"imageVIDEO");let mut out=Vec::new();
        assert_eq!(copy_segment(&mut source.file,&mut out,5,None).unwrap(),5);
        assert_eq!(out,b"VIDEO");
    }
    #[test]
    fn invalid_or_overflowing_bounds_write_nothing() {
        let mut source=Fixture::new(b"123456789");
        for (offset,length) in [(9,None),(10,None),(u64::MAX,None),(1,Some(0)),(1,Some(9)),(1,Some(u64::MAX))] {
            let mut out=Vec::new();assert!(copy_segment(&mut source.file,&mut out,offset,length).is_err());assert!(out.is_empty());
        }
    }
    struct TruncateOnWrite { source: File, bytes: usize }
    impl Write for TruncateOnWrite {
        fn write(&mut self, data:&[u8])->io::Result<usize> { self.bytes+=data.len();self.source.set_len(0)?;Ok(data.len()) }
        fn flush(&mut self)->io::Result<()> {Ok(())}
    }
    #[test]
    fn source_truncated_during_copy_is_an_error() {
        let mut source=Fixture::new(&vec![7u8;128*1024]);
        let mut out=TruncateOnWrite {source:source.file.try_clone().unwrap(),bytes:0};
        assert!(copy_segment(&mut source.file,&mut out,1,Some(120*1024)).is_err());
        assert!(out.bytes>0);
    }
    struct ModifyOnWrite { source: File, changed: bool }
    impl Write for ModifyOnWrite {
        fn write(&mut self, data:&[u8])->io::Result<usize> {
            if !self.changed {
                let position=self.source.stream_position()?;
                self.source.seek(SeekFrom::Start(0))?;
                self.source.write_all(&[8])?;
                self.source.seek(SeekFrom::Start(position))?;
                self.source.set_times(std::fs::FileTimes::new().set_modified(std::time::SystemTime::now()+std::time::Duration::from_secs(5)))?;
                self.changed=true;
            }
            Ok(data.len())
        }
        fn flush(&mut self)->io::Result<()> {Ok(())}
    }
    #[test]
    fn same_size_source_edit_during_copy_is_an_error() {
        let mut source=Fixture::new(&vec![7u8;128*1024]);
        let mut out=ModifyOnWrite {source:source.file.try_clone().unwrap(),changed:false};
        assert!(copy_segment(&mut source.file,&mut out,1,Some(120*1024)).is_err());
        assert!(out.changed);
        assert_eq!(source.file.metadata().unwrap().len(),128*1024);
    }
    #[test]
    fn observed_bytes_cover_entire_original_while_output_is_bounded() {
        let mut source=Fixture::new(b"imageVIDEOfooter");let mut out=Vec::new();let mut observed=Vec::new();
        assert_eq!(copy_segment_observed(&mut source.file,&mut out,5,5,|chunk|observed.extend_from_slice(chunk)).unwrap(),5);
        assert_eq!(out,b"VIDEO");assert_eq!(observed,b"imageVIDEOfooter");
    }
    struct MutateUnread {source:File,original_time:std::time::SystemTime,output:Vec<u8>,changed:bool}
    impl Write for MutateUnread {
        fn write(&mut self,data:&[u8])->io::Result<usize> {
            if !self.changed {
                let position=self.source.stream_position()?;
                self.source.seek(SeekFrom::Start(1024*1024+100))?;self.source.write_all(&[9])?;
                self.source.set_times(std::fs::FileTimes::new().set_modified(self.original_time))?;
                self.source.seek(SeekFrom::Start(position))?;self.changed=true;
            }
            self.output.extend_from_slice(data);Ok(data.len())
        }
        fn flush(&mut self)->io::Result<()> {Ok(())}
    }
    #[test]
    fn observed_digest_input_catches_unread_edit_even_with_restored_mtime() {
        let original=vec![7u8;2*1024*1024];let mut source=Fixture::new(&original);
        let mut out=MutateUnread{source:source.file.try_clone().unwrap(),original_time:source.file.metadata().unwrap().modified().unwrap(),output:Vec::new(),changed:false};
        let mut observed=Vec::new();
        assert!(copy_segment_observed(&mut source.file,&mut out,1,(original.len()-2) as u64,|chunk|observed.extend_from_slice(chunk)).is_ok());
        assert!(out.changed);assert_ne!(observed,original,"caller must reject the mismatched full-source digest");
    }
}

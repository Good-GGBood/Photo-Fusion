//! Read primary-image XMP using libheif and the already-opened file handle.
//! Never let Rust panics cross the C callback boundary. The file and reader
//! outlive the context and its image handles; libheif uses them synchronously.
use std::{ffi::{c_char,c_int,c_void,CStr},fs::File,io::{Read,Seek,SeekFrom},panic::{catch_unwind,AssertUnwindSafe},ptr,slice};

#[repr(C)] struct Error { code:c_int, subcode:c_int, message:*const c_char }
#[repr(C)] struct Context(c_void);
#[repr(C)] struct Handle(c_void);
#[repr(C)] struct Reader {
    version:c_int,
    position:Option<unsafe extern "C" fn(*mut c_void)->i64>,
    read:Option<unsafe extern "C" fn(*mut c_void,usize,*mut c_void)->c_int>,
    seek:Option<unsafe extern "C" fn(i64,*mut c_void)->c_int>,
    wait_size:Option<unsafe extern "C" fn(i64,*mut c_void)->c_int>,
    request_range:*const c_void,preload:*const c_void,release_range:*const c_void,release_message:*const c_void,
}
unsafe extern "C" {
    fn heif_context_alloc()->*mut Context;
    fn heif_context_free(ctx:*mut Context);
    fn heif_context_read_from_reader(ctx:*mut Context,reader:*const Reader,userdata:*mut c_void,options:*const c_void)->Error;
    fn heif_context_get_primary_image_handle(ctx:*mut Context,handle:*mut *mut Handle)->Error;
    fn heif_image_handle_release(handle:*mut Handle);
    fn heif_image_handle_get_number_of_metadata_blocks(handle:*const Handle,filter:*const c_char)->c_int;
    fn heif_image_handle_get_list_of_metadata_block_IDs(handle:*const Handle,filter:*const c_char,ids:*mut u32,count:c_int)->c_int;
    fn heif_image_handle_get_metadata_content_type(handle:*const Handle,id:u32)->*const c_char;
    fn heif_image_handle_get_metadata_size(handle:*const Handle,id:u32)->usize;
    fn heif_image_handle_get_metadata(handle:*const Handle,id:u32,out:*mut c_void)->Error;
}
struct ContextGuard(*mut Context);
impl Drop for ContextGuard { fn drop(&mut self) { unsafe { heif_context_free(self.0) } } }
struct HandleGuard(*mut Handle);
impl Drop for HandleGuard { fn drop(&mut self) { unsafe { heif_image_handle_release(self.0) } } }
struct Input {file:File,size:u64,failed:bool}

unsafe extern "C" fn position(p:*mut c_void)->i64 {
    if p.is_null() {return -1}
    catch_unwind(AssertUnwindSafe(|| {
        let input=unsafe { &mut *p.cast::<Input>() };
        match input.file.stream_position().ok().and_then(|x|i64::try_from(x).ok()) {
            Some(n)=>n,None=>{input.failed=true;-1}
        }
    })).unwrap_or(-1)
}
unsafe extern "C" fn read_data(out:*mut c_void,n:usize,p:*mut c_void)->c_int {
    if p.is_null() || (out.is_null() && n!=0) || n>isize::MAX as usize {return 1}
    if n==0 {return 0}
    catch_unwind(AssertUnwindSafe(|| {
        let input=unsafe { &mut *p.cast::<Input>() };
        let pos=input.file.stream_position().ok();
        if pos.and_then(|x|x.checked_add(n as u64)).is_none_or(|end|end>input.size) {input.failed=true;return 1}
        let buf=unsafe {slice::from_raw_parts_mut(out.cast::<u8>(),n)};
        if input.file.read_exact(buf).is_ok(){0}else{input.failed=true;1}
    })).unwrap_or(1)
}
unsafe extern "C" fn seek_to(n:i64,p:*mut c_void)->c_int {
    if p.is_null(){return 1}
    catch_unwind(AssertUnwindSafe(|| {
        let input=unsafe { &mut *p.cast::<Input>() };
        if n<0 || n as u64>input.size {input.failed=true;return 1}
        if input.file.seek(SeekFrom::Start(n as u64)).is_ok(){0}else{input.failed=true;1}
    })).unwrap_or(1)
}
unsafe extern "C" fn wait_size(n:i64,p:*mut c_void)->c_int {
    if p.is_null(){return 3}
    catch_unwind(AssertUnwindSafe(|| {
        let input=unsafe { &*p.cast::<Input>() };
        if n>=0 && n as u64<=input.size {0} else {2}
    })).unwrap_or(3)
}

/// Returns only XMP attached to the primary image. File bytes are not loaded
/// wholesale; the metadata count and aggregate size have explicit ceilings.
pub(crate) fn primary_xmp(file:&File,size:u64)->Result<Vec<Vec<u8>>,String> {
    crate::t_heif::ensure_heif_init();
    let mut input=Input{file:file.try_clone().map_err(|e|e.to_string())?,size,failed:false};
    input.file.seek(SeekFrom::Start(0)).map_err(|e|e.to_string())?;
    let reader=Reader{version:1,position:Some(position),read:Some(read_data),seek:Some(seek_to),wait_size:Some(wait_size),request_range:ptr::null(),preload:ptr::null(),release_range:ptr::null(),release_message:ptr::null()};
    unsafe {
        let raw=heif_context_alloc();if raw.is_null(){return Err("HEIF context allocation failed".into())}
        let ctx=ContextGuard(raw);
        let err=heif_context_read_from_reader(ctx.0,&reader,(&mut input as *mut Input).cast(),ptr::null());
        if err.code!=0 || input.failed {return Err("HEIF metadata read failed".into())}
        let mut raw_handle=ptr::null_mut();
        let err=heif_context_get_primary_image_handle(ctx.0,&mut raw_handle);
        if raw_handle.is_null() {return Err("HEIF primary image unavailable".into())}
        let handle=HandleGuard(raw_handle);
        if err.code!=0 {return Err("HEIF primary image unavailable".into())}
        let count=heif_image_handle_get_number_of_metadata_blocks(handle.0,ptr::null());
        if !(0..=128).contains(&count){return Err("HEIF metadata count exceeded".into())}
        let mut ids=vec![0u32;count as usize];
        if count>0 && heif_image_handle_get_list_of_metadata_block_IDs(handle.0,ptr::null(),ids.as_mut_ptr(),count)!=count {return Err("HEIF metadata list failed".into())}
        let mut packets=Vec::new();let mut total=0usize;
        for id in ids {
            let kind=heif_image_handle_get_metadata_content_type(handle.0,id);
            if kind.is_null() || CStr::from_ptr(kind).to_bytes()!=b"application/rdf+xml" {continue}
            let n=heif_image_handle_get_metadata_size(handle.0,id);
            total=total.checked_add(n).ok_or("HEIF metadata size overflow")?;
            if n==0 || n>2*1024*1024 || total>4*1024*1024 {return Err("HEIF XMP size exceeded".into())}
            let mut buf=vec![0u8;n];
            let err=heif_image_handle_get_metadata(handle.0,id,buf.as_mut_ptr().cast());
            if err.code!=0 || input.failed {return Err("HEIF XMP read failed".into())}
            packets.push(buf);
        }
        Ok(packets)
    }
}

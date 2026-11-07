// SPDX-License-Identifier: GPL-3.0-or-later
use super::*;

pub(super) fn add_drive(roots: &mut Vec<SearchRoot>, path: String, kind: u32) {
    let (label, category) = match kind {
        2 => ("可移动磁盘", "disk"), 3 => ("本地磁盘", "disk"),
        4 => ("网络磁盘", "network"), 5 => ("光驱", "optical"), 6 => ("内存盘", "disk"),
        _ => ("磁盘（检查连接）", "disk"),
    };
    if !roots.iter().any(|root| path_key(Path::new(&root.path)) == path_key(Path::new(&path))) {
        roots.push(SearchRoot { label: format!("{path} {label}"), path, kind: category.into() });
    }
}

pub(super) fn collect() -> Vec<SearchRoot> {
    let mut roots = Vec::new();
    for (path, label) in [(dirs::picture_dir(), "图片"), (dirs::video_dir(), "视频"),
        (dirs::desktop_dir(), "桌面"), (dirs::download_dir(), "下载")] {
        if let Some(path) = path {
            roots.push(SearchRoot { path: display_path(&path), label: label.into(), kind: "folder".into() });
        }
    }
    // Include redirected personal-photo roots even if they are outside a drive being traversed.
    for key in ["OneDrive", "OneDriveConsumer", "OneDriveCommercial"] {
        if let Some(path) = std::env::var_os(key).map(PathBuf::from).filter(|path| path.is_dir()) {
            if !roots.iter().any(|root| path_key(Path::new(&root.path)) == path_key(&path)) {
                roots.push(SearchRoot { path: display_path(&path), label: "OneDrive 本地文件".into(), kind: "folder".into() });
            }
        }
    }
    #[cfg(windows)]
    windows_roots(&mut roots);
    #[cfg(not(windows))]
    if let Some(path) = dirs::home_dir() { add_drive(&mut roots, display_path(&path), 3); }
    roots
}

#[cfg(windows)]
fn windows_roots(roots: &mut Vec<SearchRoot>) {
    use std::ffi::c_void;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetLogicalDrives() -> u32;
        fn GetDriveTypeW(path: *const u16) -> u32;
        fn FindFirstVolumeW(name: *mut u16, length: u32) -> *mut c_void;
        fn FindNextVolumeW(handle: *mut c_void, name: *mut u16, length: u32) -> i32;
        fn FindVolumeClose(handle: *mut c_void) -> i32;
        fn GetVolumePathNamesForVolumeNameW(name: *const u16, paths: *mut u16, length: u32, required: *mut u32) -> i32;
    }
    let mask = unsafe { GetLogicalDrives() };
    for index in 0..26 {
        if mask & (1 << index) == 0 { continue; }
        let path = format!("{}:\\", (b'A' + index) as char);
        let wide: Vec<u16> = path.encode_utf16().chain(Some(0)).collect();
        add_drive(roots, path, unsafe { GetDriveTypeW(wide.as_ptr()) });
    }
    let mut name = [0u16; 1024];
    let handle = unsafe { FindFirstVolumeW(name.as_mut_ptr(), name.len() as u32) };
    if handle as isize == -1 { return; }
    loop {
        let mut paths = vec![0u16; 1024];
        let mut required = 0;
        let mut okay = unsafe { GetVolumePathNamesForVolumeNameW(name.as_ptr(), paths.as_mut_ptr(), paths.len() as u32, &mut required) };
        if okay == 0 && required > paths.len() as u32 && required <= 32768 {
            paths.resize(required as usize, 0);
            okay = unsafe { GetVolumePathNamesForVolumeNameW(name.as_ptr(), paths.as_mut_ptr(), paths.len() as u32, &mut required) };
        }
        if okay != 0 {
            for path in paths.split(|character| *character == 0).take_while(|path| !path.is_empty()) {
                let path = String::from_utf16_lossy(path);
                if path.len() > 3 && !roots.iter().any(|root| path_key(Path::new(&root.path)) == path_key(Path::new(&path))) {
                    roots.push(SearchRoot { label: format!("{path} 挂载磁盘"), path, kind: "mount".into() });
                }
            }
        }
        if unsafe { FindNextVolumeW(handle, name.as_mut_ptr(), name.len() as u32) } == 0 { break; }
    }
    unsafe { FindVolumeClose(handle); }
}

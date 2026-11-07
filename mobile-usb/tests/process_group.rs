#![cfg(windows)]
#[path = "../../src-tauri/src/t_usb/process_group.rs"]
mod process_group;
use process_group::ProcessGroup;
use std::{
    io::{BufRead, BufReader, Write},
    process::Stdio,
    time::{Duration, Instant},
};
use windows::Win32::{
    Foundation::CloseHandle,
    System::Threading::{OpenProcess, PROCESS_SYNCHRONIZE, WaitForSingleObject},
};

#[test]
fn cancel_terminates_the_real_windows_job_and_descendant_process() {
    let python = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../src-tauri/resources/mobile/python/python.exe");
    let script = "import subprocess,sys,time;sys.stdin.read();p=subprocess.Popen([sys.executable,'-c','import time;time.sleep(60)']);print(p.pid,flush=True);time.sleep(60)";
    let mut child = fusion_usb::providers::command(python)
        .args(["-c", script])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let group = ProcessGroup::new(&child).unwrap();
    child.stdin.take().unwrap().write_all(b"start").unwrap();
    let mut line = String::new();
    BufReader::new(child.stdout.take().unwrap())
        .read_line(&mut line)
        .unwrap();
    let descendant: u32 = line.trim().parse().unwrap();
    let handle = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, false, descendant) }.unwrap();
    group.stop();
    let start = Instant::now();
    while child.try_wait().unwrap().is_none() {
        assert!(start.elapsed() < Duration::from_secs(3));
        std::thread::sleep(Duration::from_millis(20));
    }
    assert_eq!(unsafe { WaitForSingleObject(handle, 3000) }.0, 0);
    unsafe { CloseHandle(handle) }.unwrap();
}

#[cfg(windows)]
pub(crate) struct ProcessGroup(windows::Win32::Foundation::HANDLE);
#[cfg(windows)]
unsafe impl Send for ProcessGroup {}
#[cfg(windows)]
unsafe impl Sync for ProcessGroup {}
#[cfg(windows)]
impl ProcessGroup {
    pub(crate) fn new(child: &std::process::Child) -> Result<Self, String> {
        use std::os::windows::io::AsRawHandle;
        use windows::Win32::{
            Foundation::{CloseHandle, HANDLE},
            System::JobObjects::*,
        };
        unsafe {
            let handle = CreateJobObjectW(None, None).map_err(|e| e.to_string())?;
            let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let result = SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const _,
                std::mem::size_of_val(&info) as u32,
            )
            .and_then(|_| AssignProcessToJobObject(handle, HANDLE(child.as_raw_handle())));
            if let Err(e) = result {
                let _ = CloseHandle(handle);
                return Err(format!("无法隔离 USB 进程：{e}"));
            }
            Ok(Self(handle))
        }
    }
    pub(crate) fn stop(&self) {
        unsafe {
            let _ = windows::Win32::System::JobObjects::TerminateJobObject(self.0, 1);
        }
    }
}
#[cfg(windows)]
impl Drop for ProcessGroup {
    fn drop(&mut self) {
        unsafe {
            let _ = windows::Win32::Foundation::CloseHandle(self.0);
        }
    }
}
#[cfg(not(windows))]
pub(crate) struct ProcessGroup;
#[cfg(not(windows))]
impl ProcessGroup {
    pub(crate) fn new(_: &std::process::Child) -> Result<Self, String> {
        Err("USB 导入仅支持 Windows".into())
    }
    pub(crate) fn stop(&self) {}
}

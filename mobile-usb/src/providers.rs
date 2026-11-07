use crate::{Device, Entry, Source, digest};
use std::{
    io::{self, BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
};

pub fn command(program: impl AsRef<std::ffi::OsStr>) -> Command {
    let mut command = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    command
}

fn mobile_dir() -> Result<PathBuf, String> {
    std::env::current_exe()
        .map_err(|e| e.to_string())
        .and_then(|p| {
            p.parent()
                .map(Path::to_path_buf)
                .ok_or("找不到 USB 组件目录".into())
        })
}

fn python(request: &serde_json::Value) -> Result<Child, String> {
    let base = mobile_dir()?;
    let mut child = command(base.join("python/python.exe"))
        .arg("-B")
        .arg(base.join("afc_bridge.py"))
        .env("PYTHONIOENCODING", "utf-8")
        .env("PYTHONDONTWRITEBYTECODE", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("iPhone 运行组件不可用：{e}"))?;
    use std::io::Write;
    let result = child
        .stdin
        .take()
        .ok_or("无法启动 AFC 通道")?
        .write_all(serde_json::to_string(request).unwrap().as_bytes());
    if let Err(e) = result {
        let _ = child.kill();
        let _ = child.wait();
        return Err(e.to_string());
    }
    Ok(child)
}

fn rpc(request: serde_json::Value) -> Result<serde_json::Value, String> {
    let out = python(&request)?
        .wait_with_output()
        .map_err(|e| e.to_string())?;
    let parsed: serde_json::Value = serde_json::from_slice(&out.stdout).map_err(|_| {
        format!(
            "iPhone 通道未返回有效结果：{}",
            String::from_utf8_lossy(&out.stderr)
                .chars()
                .take(1000)
                .collect::<String>()
        )
    })?;
    if !out.status.success() || parsed.get("error").is_some() {
        return Err(parsed["error"].as_str().unwrap_or("AFC 连接失败").into());
    }
    Ok(parsed)
}

pub fn devices() -> serde_json::Value {
    let mut result = Vec::new();
    let mut issues = Vec::new();
    match rpc(serde_json::json!({"op":"devices"})) {
        Ok(value) => {
            if let Ok(mut found) = serde_json::from_value::<Vec<Device>>(value["devices"].clone()) {
                result.append(&mut found);
            }
            if let Some(errors) = value["issues"].as_array() {
                issues.extend(errors.iter().cloned());
            }
        }
        Err(e) => issues.push(serde_json::json!(format!("iPhone：{e}"))),
    }
    #[cfg(windows)]
    match wpd::devices() {
        Ok((mut found, errors)) => {
            result.append(&mut found);
            issues.extend(errors.into_iter().map(|e| serde_json::json!(e)));
        }
        Err(e) => issues.push(serde_json::json!(format!("安卓 MTP：{e}"))),
    }
    serde_json::json!({"devices":result,"issues":issues,"iphoneVersion":"11.40.1","androidVersion":"winmtp 0.3.2 (Photo Fusion patches)"})
}

pub fn pair(device: &Device) -> Result<serde_json::Value, String> {
    if device.channel != "iphone" {
        return Err("安卓请在手机上选择文件传输 / MTP。".into());
    }
    rpc(serde_json::json!({"op":"pair","device":device}))
}

pub fn connect(device: &Device) -> Result<Box<dyn Source>, String> {
    if device.channel == "iphone" {
        let current = rpc(serde_json::json!({"op":"devices"}))?;
        if !current["devices"]
            .as_array()
            .is_some_and(|items| items.iter().any(|d| d["id"] == device.id))
        {
            return Err("这台 iPhone 已断开；请重新刷新设备。".into());
        }
        Ok(Box::new(Iphone::new(device)?))
    } else {
        #[cfg(windows)]
        {
            return wpd::connect(device);
        }
        #[cfg(not(windows))]
        {
            Err("安卓 WPD 通道仅支持 Windows。".into())
        }
    }
}

struct Iphone {
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    failed: bool,
    errors: Option<std::thread::JoinHandle<String>>,
}
impl Iphone {
    fn new(device: &Device) -> Result<Self, String> {
        let base = mobile_dir()?;
        let child = command(base.join("python/python.exe"))
            .arg("-B")
            .arg(base.join("afc_bridge.py"))
            .env("PYTHONIOENCODING", "utf-8")
            .env("PYTHONDONTWRITEBYTECODE", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
        Self::from_child(child, device)
    }
    fn from_child(mut child: Child, device: &Device) -> Result<Self, String> {
        let input = child.stdin.take().ok_or("AFC request pipe missing")?;
        let output = BufReader::new(child.stdout.take().ok_or("AFC response pipe missing")?);
        let mut error = child.stderr.take().ok_or("AFC diagnostic pipe missing")?;
        let errors = std::thread::spawn(move || {
            let mut kept = Vec::new();
            let mut buffer = [0u8; 4096];
            while let Ok(count) = error.read(&mut buffer) {
                if count == 0 {
                    break;
                }
                let available = (4096usize - kept.len()).min(count);
                kept.extend_from_slice(&buffer[..available]);
            }
            String::from_utf8_lossy(&kept).to_string()
        });
        let mut session = Self {
            child,
            input,
            output,
            failed: false,
            errors: Some(errors),
        };
        session.send(&serde_json::json!({"op":"session","device":device}))?;
        if session.message()?["ready"] != true {
            return Err("AFC 会话尚未就绪，请解锁设备并确认信任".into());
        }
        Ok(session)
    }
    fn send(&mut self, value: &serde_json::Value) -> Result<(), String> {
        if self.failed {
            return Err("AFC 会话已中断，请重新连接并重试任务".into());
        }
        writeln!(self.input, "{value}")
            .and_then(|_| self.input.flush())
            .map_err(|e| e.to_string())
    }
    fn message(&mut self) -> Result<serde_json::Value, String> {
        if self.failed {
            return Err("AFC 会话已中断，请重新连接并重试任务".into());
        }
        let mut line = String::new();
        let count = self
            .output
            .read_line(&mut line)
            .map_err(|e| e.to_string())?;
        if count == 0 {
            self.failed = true;
            let _ = self.child.wait();
            let detail = self
                .errors
                .take()
                .and_then(|t| t.join().ok())
                .unwrap_or_default();
            return Err(format!(
                "AFC 数据连接已关闭；请确认信任、USB 连接和原片可用性，再重试。{detail}"
            ));
        }
        if line.len() > 256 * 1024 * 1024 {
            self.failed = true;
            return Err("AFC 清单过大，请分文件夹导入".into());
        }
        let value: serde_json::Value = match serde_json::from_str(&line) {
            Ok(value) => value,
            Err(e) => {
                self.failed = true;
                let _ = self.child.kill();
                return Err(e.to_string());
            }
        };
        if let Some(error) = value["error"].as_str() {
            return Err(error.into());
        }
        Ok(value)
    }
    fn rpc(&mut self, op: &str, path: &str) -> Result<serde_json::Value, String> {
        self.send(&serde_json::json!({"op":op,"path":path}))?;
        self.message()
    }
}
impl Source for Iphone {
    fn list(&mut self, path: &str) -> Result<Vec<Entry>, String> {
        serde_json::from_value(self.rpc("list", path)?["entries"].clone())
            .map_err(|e| e.to_string())
    }
    fn stat(&mut self, entry: &Entry) -> Result<Entry, String> {
        serde_json::from_value(self.rpc("stat", &entry.path)?["entry"].clone())
            .map_err(|e| e.to_string())
    }
    fn open(&mut self, entry: &Entry) -> Result<Box<dyn Read + '_>, String> {
        let value = self.rpc("read", &entry.path)?;
        let remaining = value["length"].as_u64().ok_or("AFC 数据长度无效")?;
        if entry.size != Some(remaining) {
            self.failed = true;
            return Err("源文件长度在打开时变化，请重新扫描".into());
        }
        Ok(Box::new(AfcReader {
            session: self,
            remaining,
            finished: false,
        }))
    }
}
struct AfcReader<'a> {
    session: &'a mut Iphone,
    remaining: u64,
    finished: bool,
}
impl Read for AfcReader<'_> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        if buffer.is_empty() {
            return Ok(0);
        }
        if self.remaining == 0 {
            if !self.finished {
                let done = self.session.message().map_err(io::Error::other)?;
                if done["done"] != true {
                    return Err(io::Error::other("AFC 文件完成标记缺失"));
                }
                self.finished = true;
            }
            return Ok(0);
        }
        let length = buffer
            .len()
            .min(self.remaining.min(usize::MAX as u64) as usize);
        let count = self.session.output.read(&mut buffer[..length])?;
        if count == 0 {
            self.session.failed = true;
            return Err(io::Error::other("AFC 数据提前结束，文件不完整"));
        }
        self.remaining -= count as u64;
        Ok(count)
    }
}
impl Drop for AfcReader<'_> {
    fn drop(&mut self) {
        if !self.finished {
            self.session.failed = true;
            let _ = self.session.child.kill();
        }
    }
}
impl Drop for Iphone {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        if let Some(errors) = self.errors.take() {
            let _ = errors.join();
        }
    }
}

#[cfg(test)]
mod frame_tests {
    use super::*;
    fn fixture(truncate: bool) -> Iphone {
        let python = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../src-tauri/resources/mobile/python/python.exe");
        let script = r#"import sys,json
json.loads(sys.stdin.buffer.readline());print(json.dumps({'ready':True}),flush=True)
for line in sys.stdin.buffer:
 request=json.loads(line)
 if request['op']=='read':
  data=bytes(range(256))*32+b'\n{"done":true}\n\x00'
  print(json.dumps({'length':len(data)}),flush=True)
  sys.stdout.buffer.write(data[:512] if sys.argv[1]=='yes' else data);sys.stdout.buffer.flush()
  if sys.argv[1]=='yes':sys.exit(2)
  print(json.dumps({'done':True,'bytes':len(data)}),flush=True)
 else:print(json.dumps({'entry':{'id':'one','path':'DCIM/one.jpg','name':'one.jpg','folder':False,'size':8208,'modified':100}}),flush=True)
"#;
        let child = command(python)
            .args(["-c", script, if truncate { "yes" } else { "no" }])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        Iphone::from_child(child, &Device::default()).unwrap()
    }
    fn data() -> Vec<u8> {
        let mut data: Vec<_> = (0..32).flat_map(|_| 0u8..=255).collect();
        data.extend_from_slice(b"\n{\"done\":true}\n\0");
        data
    }
    #[test]
    fn binary_frames_do_not_confuse_payload_with_json_and_session_stays_usable() {
        let expected = data();
        let mut phone = fixture(false);
        let entry = Entry {
            path: "DCIM/one.jpg".into(),
            size: Some(expected.len() as u64),
            ..Default::default()
        };
        for _ in 0..2 {
            let mut bytes = Vec::new();
            phone.open(&entry).unwrap().read_to_end(&mut bytes).unwrap();
            assert_eq!(bytes, expected);
            assert_eq!(phone.stat(&entry).unwrap().path, entry.path);
        }
    }
    #[test]
    fn truncated_binary_frame_fails_and_closes_the_session() {
        let expected = data();
        let mut phone = fixture(true);
        let entry = Entry {
            path: "DCIM/one.jpg".into(),
            size: Some(expected.len() as u64),
            ..Default::default()
        };
        let mut bytes = Vec::new();
        assert!(phone.open(&entry).unwrap().read_to_end(&mut bytes).is_err());
        assert!(phone.stat(&entry).is_err());
    }
}

#[cfg(windows)]
mod wpd {
    use super::*;
    use winmtp::{
        PortableDevices::{
            WPD_DEVICE_MANUFACTURER, WPD_DEVICE_SERIAL_NUMBER, WPD_OBJECT_DATE_MODIFIED,
            WPD_OBJECT_SIZE,
        },
        Provider,
        device::Content,
        object::{Object, ObjectType},
    };

    fn info(basic: &winmtp::device::BasicDevice, content: &Content) -> Device {
        let root = content.root().ok();
        let props = root.as_ref().and_then(|o| {
            o.properties(&[WPD_DEVICE_SERIAL_NUMBER, WPD_DEVICE_MANUFACTURER])
                .ok()
        });
        let serial = props
            .as_ref()
            .and_then(|p| p.get_string(&WPD_DEVICE_SERIAL_NUMBER).ok())
            .map(|v| v.to_string_lossy())
            .unwrap_or_default();
        let make = props
            .as_ref()
            .and_then(|p| p.get_string(&WPD_DEVICE_MANUFACTURER).ok())
            .map(|v| v.to_string_lossy())
            .unwrap_or_default();
        let identity = if serial.trim().is_empty() {
            basic.device_id()
        } else {
            // WPD's unique device interface also separates devices which expose
            // the same placeholder serial; never bind auto-import by name alone.
            format!("{make}:{serial}:{}", basic.device_id())
        };
        Device {
            id: format!("android:{}", digest(identity.as_bytes())),
            name: basic.friendly_name().into(),
            channel: "android".into(),
            transport_id: basic.device_id(),
        }
    }
    pub fn devices() -> Result<(Vec<Device>, Vec<String>), String> {
        let provider = Provider::new().map_err(|e| e.to_string())?;
        let mut found = Vec::new();
        let mut issues = Vec::new();
        for basic in provider.enumerate_devices().map_err(|e| e.to_string())? {
            let lower = format!("{} {}", basic.device_id(), basic.friendly_name()).to_lowercase();
            if lower.contains("vid_05ac") || lower.contains("iphone") || lower.contains("ipad") {
                continue;
            }
            // Do not enumerate raw USB network adapters as phones: use only WPD devices
            // exposing storage/folder objects. An inaccessible device is an explicit error.
            let opened = match basic.open(&winmtp::make_current_app_identifiers!(), false) {
                Ok(v) => v,
                Err(e) => {
                    issues.push(format!(
                        "{}：{e}；请解锁并选择文件传输",
                        basic.friendly_name()
                    ));
                    continue;
                }
            };
            let content = match opened.content() {
                Ok(v) => v,
                Err(e) => {
                    issues.push(format!("{}：{e}", basic.friendly_name()));
                    continue;
                }
            };
            let children = match content.root().and_then(|r| r.children_checked()) {
                Ok(v) => v,
                Err(e) => {
                    issues.push(format!("{}：{e}", basic.friendly_name()));
                    continue;
                }
            };
            if children.iter().any(|r| {
                r.as_ref().is_ok_and(|o| {
                    matches!(
                        o.object_type(),
                        ObjectType::Folder | ObjectType::FunctionalObject
                    )
                })
            }) {
                found.push(info(&basic, &content));
            }
        }
        Ok((found, issues))
    }
    pub fn connect(device: &Device) -> Result<Box<dyn Source>, String> {
        let provider = Provider::new().map_err(|e| e.to_string())?;
        for basic in provider.enumerate_devices().map_err(|e| e.to_string())? {
            let opened = match basic.open(&winmtp::make_current_app_identifiers!(), false) {
                Ok(d) => d,
                Err(_) => continue,
            };
            let content = opened.content().map_err(|e| e.to_string())?;
            if info(&basic, &content).id == device.id {
                return Ok(Box::new(Wpd {
                    _provider: provider,
                    _device: opened,
                    content,
                }));
            }
        }
        Err("设备已断开或标识已改变；请刷新设备后重试。".into())
    }
    struct Wpd {
        _provider: Provider,
        _device: winmtp::device::Device,
        content: Content,
    }
    impl Wpd {
        fn entry_object(&self, entry:&Entry)->Result<Object,String>{
            if entry.id.is_empty(){return self.object(&entry.path);}
            // Object IDs come from this task's fresh enumeration and are only
            // used within this opened connection; reconnect creates a new task.
            let id=widestring::U16CString::from_str(&entry.id).map_err(|e|e.to_string())?;
            let object=self.content.object_by_id(id).map_err(|e|e.to_string())?;
            let name=object.original_file_name().unwrap_or(object.name()).to_string_lossy();
            if !entry.name.is_empty() && name!=entry.name {return Err("设备对象已改变，请重新枚举".into());}
            Ok(object)
        }
        fn object(&self, path: &str) -> Result<Object, String> {
            let root = self.content.root().map_err(|e| e.to_string())?;
            if path.is_empty() || path == "/" {
                return Ok(root);
            }
            let mut current=root;
            for part in path.trim_matches('/').split('/') {
                let mut exact=Vec::new();let mut fallback=Vec::new();let mut errors=Vec::new();
                for child in current.children_checked().map_err(|e|e.to_string())? {
                    match child {
                        Ok(object)=> {
                            let name=object.original_file_name().unwrap_or(object.name()).to_string_lossy();
                            if name==part {exact.push(object);} else if name.to_lowercase()==part.to_lowercase(){fallback.push(object);}
                        },
                        Err(error)=>errors.push(error.to_string()),
                    }
                }
                let mut matches=if exact.is_empty(){fallback}else{exact};
                if matches.len()!=1 {return Err(format!("无法唯一定位设备路径 {path}；候选 {}，不可读取节点 {}。请重新枚举。",matches.len(),errors.len()));}
                current=matches.remove(0);
            }
            Ok(current)
        }
        fn entry(object: &Object, path: String) -> Entry {
            let props = object
                .properties(&[WPD_OBJECT_SIZE, WPD_OBJECT_DATE_MODIFIED])
                .ok();
            Entry {
                id: object.id().to_string_lossy(),
                name: object
                    .original_file_name()
                    .unwrap_or(object.name())
                    .to_string_lossy(),
                path,
                folder: matches!(
                    object.object_type(),
                    ObjectType::Folder | ObjectType::FunctionalObject
                ),
                size: props
                    .as_ref()
                    .and_then(|p| p.get_u64(&WPD_OBJECT_SIZE).ok()),
                modified: props
                    .and_then(|p| p.get_date(&WPD_OBJECT_DATE_MODIFIED).ok())
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_secs() as i64),
                error: None,
            }
        }
    }
    impl Source for Wpd {
        fn list(&mut self, path: &str) -> Result<Vec<Entry>, String> {
            self.object(path)?
                .children_checked()
                .map_err(|e| e.to_string())
                .map(|items| {
                    items
                        .into_iter()
                        .enumerate()
                        .map(|(index, item)| match item {
                            Ok(object) => {
                                let name = object
                                    .original_file_name()
                                    .unwrap_or(object.name())
                                    .to_string_lossy();
                                Self::entry(
                                    &object,
                                    format!("{}/{}", path.trim_matches('/'), name)
                                        .trim_start_matches('/')
                                        .into(),
                                )
                            }
                            Err(e) => Entry {
                                path: format!("{path}/[无法读取项目 {index}]"),
                                name: format!("无法读取项目 {index}"),
                                error: Some(e.to_string()),
                                ..Default::default()
                            },
                        })
                        .collect()
                })
        }
        fn stat(&mut self, entry: &Entry) -> Result<Entry, String> {
            Ok(Self::entry(&self.entry_object(entry)?, entry.path.clone()))
        }
        fn open(&mut self, entry: &Entry) -> Result<Box<dyn Read + '_>, String> {
            Ok(Box::new(
                self.entry_object(entry)?
                    .open_read_stream()
                    .map_err(|e| e.to_string())?,
            ))
        }
    }
}

use fusion_usb::{
    Device, Entry, Request, Source,
    engine::{self, Report},
};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    io::{self, Cursor, Read},
    path::PathBuf,
};

#[derive(Default)]
struct Phone {
    files: BTreeMap<String, Vec<u8>>,
    dates: BTreeMap<String, Option<i64>>,
    fault: HashSet<String>,
    denied: HashSet<String>,
    cancel: Option<PathBuf>,
    mutate: bool,
}
impl Phone {
    fn with(mut self, path: &str, bytes: &[u8]) -> Self {
        self.files.insert(path.into(), bytes.to_vec());
        self
    }
    fn entry(&self, path: &str) -> Entry {
        Entry {
            id: format!("device-object:{path}"),
            path: path.into(),
            name: path.rsplit('/').next().unwrap().into(),
            folder: !self.files.contains_key(path),
            size: self.files.get(path).map(|b| b.len() as u64),
            modified: self.dates.get(path).cloned().unwrap_or(Some(100)),
            error: None,
        }
    }
}
impl Source for Phone {
    fn list(&mut self, path: &str) -> Result<Vec<Entry>, String> {
        if self.denied.contains(path) {
            return Err("fixture: folder is locked / cloud-only".into());
        }
        let prefix = if path.is_empty() {
            String::new()
        } else {
            format!("{path}/")
        };
        let paths: HashSet<_> = self
            .files
            .keys()
            .filter_map(|p| p.strip_prefix(&prefix))
            .map(|p| format!("{prefix}{}", p.split('/').next().unwrap()))
            .collect();
        Ok(paths.iter().map(|p| self.entry(p)).collect())
    }
    fn stat(&mut self, entry: &Entry) -> Result<Entry, String> {
        if self.files.contains_key(&entry.path)
            || self
                .files
                .keys()
                .any(|p| p.starts_with(&format!("{}/", entry.path)))
        {
            Ok(self.entry(&entry.path))
        } else {
            Err("fixture: object disappeared".into())
        }
    }
    fn open(&mut self, entry: &Entry) -> Result<Box<dyn Read + '_>, String> {
        let bytes = self.files.get(&entry.path).ok_or("missing")?.clone();
        if self.mutate {
            self.files.insert(
                "DCIM/added.jpg".into(),
                b"arrived while transferring".to_vec(),
            );
            self.mutate = false;
        }
        Ok(Box::new(FaultReader {
            data: Cursor::new(bytes),
            fault: self.fault.contains(&entry.path),
            cancel: self.cancel.clone(),
            triggered: false,
        }))
    }
}
struct FaultReader {
    data: Cursor<Vec<u8>>,
    fault: bool,
    cancel: Option<PathBuf>,
    triggered: bool,
}
impl Read for FaultReader {
    fn read(&mut self, b: &mut [u8]) -> io::Result<usize> {
        if self.triggered && self.fault {
            return Err(io::Error::other("fixture: cable disconnected"));
        }
        let max = b.len().min(1024);
        let n = self.data.read(&mut b[..max])?;
        if !self.triggered && n > 0 {
            self.triggered = true;
            if let Some(path) = &self.cancel {
                fs::write(path, b"cancel")?;
            }
        }
        Ok(n)
    }
}
fn request(channel: &str) -> Request {
    let target = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../work/usb-tests")
        .join(uuid::Uuid::new_v4().to_string());
    fs::create_dir_all(&target).unwrap();
    Request {
        op: "import".into(),
        device: Device {
            id: "stable-phone-serial".into(),
            name: "Test phone".into(),
            channel: channel.into(),
            ..Default::default()
        },
        roots: vec!["DCIM".into()],
        target: fs::canonicalize(target).unwrap(),
        job_id: uuid::Uuid::new_v4().to_string(),
        ..Default::default()
    }
}
fn run(phone: &mut Phone, request: &Request) -> Report {
    engine::import(phone, request, |_| {}).unwrap()
}
fn next(request: &Request) -> Request {
    Request {
        job_id: uuid::Uuid::new_v4().to_string(),
        ..request.clone()
    }
}

#[test]
fn byte_exact_full_file_components_and_readback_manifest() {
    let jpg = b"jpeg with appended motion photo bytes: \0\xff\xd9ftypmp42abcdef";
    let mut phone = Phone::default()
        .with("DCIM/旅行/IMG_0001.JPG", jpg)
        .with("DCIM/旅行/IMG_0001.MOV", b"original movie")
        .with("DCIM/旅行/IMG_0001.AAE", b"original adjustment")
        .with("DCIM/other.jpg", b"unselected");
    let mut req = request("android");
    req.selected = vec!["DCIM/旅行/IMG_0001.JPG".into()];
    let report = run(&mut phone, &req);
    assert_eq!(report.copied, 3);
    assert_eq!(report.expected, 3);
    assert_eq!(report.phase, "verified");
    for item in &report.items {
        let bytes = fs::read(item.destination.as_ref().unwrap()).unwrap();
        assert_eq!(&bytes, &phone.files[&item.source.path]);
        assert_eq!(
            engine::hash_file(PathBuf::from(item.destination.as_ref().unwrap()).as_path())
                .unwrap()
                .0,
            *item.sha256.as_ref().unwrap()
        );
    }
    let stored: serde_json::Value =
        serde_json::from_slice(&fs::read(&report.report_path).unwrap()).unwrap();
    assert_eq!(stored["device"]["id"], "stable-phone-serial");
    assert_eq!(stored["expected"], 3);
    assert_eq!(stored["pending"], 0);
}

#[test]
fn same_name_and_size_do_not_define_duplicate_and_pairs_keep_names() {
    let mut phone = Phone::default()
        .with("DCIM/IMG_0001.JPG", b"AAAA")
        .with("DCIM/IMG_0001.MOV", b"movie")
        .with("DCIM/IMG_0001.AAE", b"edit");
    let req = request("android");
    let first = run(&mut phone, &req);
    let second = run(&mut phone, &next(&req));
    assert_eq!(second.duplicate, 3);
    assert_eq!(second.copied, 0);
    phone
        .files
        .insert("DCIM/IMG_0001.JPG".into(), b"BBBB".to_vec());
    let third = run(&mut phone, &next(&req));
    assert_eq!(third.copied, 3);
    assert_eq!(third.duplicate, 0);
    assert_eq!(
        fs::read(
            first
                .items
                .iter()
                .find(|i| i.source.path.ends_with(".JPG"))
                .unwrap()
                .destination
                .as_ref()
                .unwrap()
        )
        .unwrap(),
        b"AAAA"
    );
    for item in third.items {
        let dest = PathBuf::from(item.destination.unwrap());
        assert!(dest.to_string_lossy().contains("PhotoFusion-Versions"));
        assert_eq!(
            dest.file_name().unwrap().to_string_lossy(),
            item.source.name
        );
    }
}

#[test]
fn interrupted_component_keeps_whole_group_unpublished_then_full_retry_succeeds() {
    let mut phone = Phone::default()
        .with("DCIM/IMG_0001.JPG", &vec![9; 4096])
        .with("DCIM/IMG_0001.MOV", &vec![8; 4096]);
    phone.fault.insert("DCIM/IMG_0001.MOV".into());
    let req = request("android");
    let first = run(&mut phone, &req);
    assert_eq!(first.phase, "issues");
    assert_eq!(first.copied, 0);
    assert_eq!(first.failed, 2);
    assert!(first.items.iter().all(|i| i.destination.is_none()));
    phone.fault.clear();
    let retry = run(&mut phone, &next(&req));
    assert_eq!(retry.phase, "verified");
    assert_eq!(retry.copied, 2);
}

#[test]
fn cancel_does_not_publish_a_partial_and_can_retry_with_fresh_enumeration() {
    let mut phone = Phone::default().with("DCIM/long.mp4", &vec![5; 65536]);
    let mut req = request("android");
    req.cancel_file = req.target.join("cancel.flag");
    phone.cancel = Some(req.cancel_file.clone());
    let first = run(&mut phone, &req);
    assert_eq!(first.phase, "cancelled");
    assert_eq!(first.copied, 0);
    assert!(first.items[0].destination.is_none());
    phone.cancel = None;
    let mut retry_req = next(&req);
    retry_req.cancel_file = req.target.join("new-cancel.flag");
    let retry = run(&mut phone, &retry_req);
    assert_eq!(retry.copied, 1);
    assert_eq!(retry.phase, "verified");
}

#[test]
fn individual_photo_also_enumerates_and_includes_its_existing_sidecars() {
    let mut phone = Phone::default()
        .with("DCIM/IMG_0001.JPG", b"image")
        .with("DCIM/IMG_0001.MOV", b"movie")
        .with("DCIM/IMG_0001.AAE", b"edit")
        .with("DCIM/unrelated.jpg", b"other");
    let mut req = request("android");
    req.roots = vec!["DCIM/IMG_0001.JPG".into()];
    let report = run(&mut phone, &req);
    assert_eq!(report.copied, 3);
    assert!(
        report
            .items
            .iter()
            .all(|i| i.source.path.contains("IMG_0001"))
    );
}

#[test]
fn dates_keep_components_and_unknown_dates_and_scan_failures_are_explicit() {
    let mut phone = Phone::default()
        .with("DCIM/IMG_0001.JPG", b"image")
        .with("DCIM/IMG_0001.AAE", b"edit")
        .with("DCIM/unknown.jpg", b"unknown")
        .with("DCIM/locked/cloud.jpg", b"placeholder");
    phone.dates.insert("DCIM/IMG_0001.AAE".into(), Some(900));
    phone.dates.insert("DCIM/unknown.jpg".into(), None);
    phone.denied.insert("DCIM/locked".into());
    let mut req = request("android");
    req.from_date = Some(90);
    req.to_date = Some(110);
    let report = run(&mut phone, &req);
    assert_eq!(report.copied, 3);
    assert_eq!(report.phase, "issues");
    assert!(report.issues.iter().any(|v| v.contains("locked")));
}

#[test]
fn reconciliation_detects_content_arriving_during_transfer() {
    let mut phone = Phone::default().with("DCIM/old.jpg", b"old");
    phone.mutate = true;
    let report = run(&mut phone, &request("android"));
    assert_eq!(report.copied, 1);
    assert_eq!(report.phase, "issues");
    assert!(report.issues.iter().any(|i| i.contains("清单改变")));
}

fn live_jpeg() -> Vec<u8> {
    let id = b"12345678-1234-1234-1234-123456789ABC\0";
    let mut data = b"Apple iOS\0\0\x01MM".to_vec();
    data.extend_from_slice(&1u16.to_be_bytes());
    data.extend_from_slice(&17u16.to_be_bytes());
    data.extend_from_slice(&2u16.to_be_bytes());
    data.extend_from_slice(&(id.len() as u32).to_be_bytes());
    data.extend_from_slice(&28u32.to_be_bytes());
    data.extend_from_slice(id);
    data
}
#[test]
fn missing_apple_live_component_is_not_reported_as_complete() {
    let data = live_jpeg();
    assert_eq!(
        engine::apple_live_id(&data).as_deref(),
        Some("12345678-1234-1234-1234-123456789ABC")
    );
    let mut phone = Phone::default().with("DCIM/live.JPG", &data);
    let report = run(&mut phone, &request("iphone"));
    assert_eq!(report.copied, 1);
    assert_eq!(report.phase, "issues");
    assert!(report.live_photo_issues[0].contains("缺少"));
}

#[test]
fn live_photo_content_identifier_is_checked_against_real_mov_metadata() {
    let req=request("iphone");
    let ffmpeg=PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../src-tauri/resources/ffmpeg/ffmpeg-x86_64-pc-windows-msvc.exe");
    let make_movie=|id:&str,name:&str|{
        let file=req.target.join(name);
        let result=fusion_usb::providers::command(&ffmpeg).args(["-hide_banner","-loglevel","error","-f","lavfi","-i","color=c=blue:s=32x32:r=2:d=1","-an","-c:v","libx264","-movflags","use_metadata_tags","-metadata",&format!("com.apple.quicktime.content.identifier={id}"),"-y"]).arg(&file).status().unwrap();
        assert!(result.success());fs::read(file).unwrap()
    };
    let movie=make_movie("12345678-1234-1234-1234-123456789ABC","match.mov");
    let mut phone=Phone::default().with("DCIM/live.JPG",&live_jpeg()).with("DCIM/live.MOV",&movie);
    let first=run(&mut phone,&req);assert_eq!(first.copied,2);assert!(first.live_photo_issues.is_empty(),"{:?}",first.live_photo_issues);assert_eq!(first.phase,"verified");
    let mismatch=make_movie("FFFFFFFF-1234-1234-1234-123456789ABC","mismatch.mov");phone.files.insert("DCIM/live.MOV".into(),mismatch);
    let second=run(&mut phone,&next(&req));assert_eq!(second.copied,2);assert_eq!(second.phase,"issues");assert!(second.live_photo_issues.iter().any(|message|message.contains("未匹配")));
}

#[test]
fn zero_byte_media_is_explicit_unavailable_and_windows_paths_are_safe() {
    let mut phone = Phone::default().with("DCIM/cloud.jpg", b"");
    let report = run(&mut phone, &request("android"));
    assert_eq!(report.failed, 1);
    assert_eq!(report.phase, "issues");
    assert!(report.items[0].error.as_ref().unwrap().contains("大小为 0"));
    assert!(engine::validate_remote("DCIM/../outside").is_err());
    assert!(engine::validate_remote("DCIM\\outside").is_err());
    assert_eq!(engine::encode_component("CON.jpg"), "%43ON.jpg");
    assert_eq!(engine::encode_component("旅行:2026.jpg"), "旅行%3A2026.jpg");
    assert_ne!(
        engine::encode_component("旅行%3A2026.jpg"),
        engine::encode_component("旅行:2026.jpg")
    );
}

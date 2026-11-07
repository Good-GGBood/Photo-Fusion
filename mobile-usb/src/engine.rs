use crate::{Device, Entry, Request, Source, digest};
use fs2::FileExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    time::{Instant, SystemTime, UNIX_EPOCH},
};

pub const MAX_FILES: usize = 200_000;
#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Catalog {
    pub entries: Vec<Entry>,
    pub issues: Vec<String>,
    pub folders: usize,
}
#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub source: Entry,
    pub status: String,
    pub destination: Option<String>,
    pub sha256: Option<String>,
    pub bytes: u64,
    pub error: Option<String>,
}
#[derive(Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub version: u32,
    pub job_id: String,
    pub device: Device,
    pub phase: String,
    pub started: u64,
    pub finished: Option<u64>,
    pub target: String,
    pub scope: Vec<String>,
    pub expected: usize,
    pub copied: usize,
    pub duplicate: usize,
    pub failed: usize,
    pub pending: usize,
    pub transferred: u64,
    pub total_bytes: u64,
    pub current: String,
    pub items: Vec<Item>,
    pub issues: Vec<String>,
    pub live_photo_issues: Vec<String>,
    pub report_path: String,
    pub cloud_coverage: String,
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
fn cancelled(request: &Request) -> bool {
    !request.cancel_file.as_os_str().is_empty() && request.cancel_file.exists()
}
pub fn validate_remote(path: &str) -> Result<(), String> {
    if path.len() > 8192
        || path.contains('\\')
        || path.contains('\0')
        || path.split('/').any(|p| p == ".." || p == ".")
    {
        return Err("设备路径不合法".into());
    }
    Ok(())
}
fn joins(path: &str, name: &str) -> String {
    format!("{}/{}", path.trim_matches('/'), name)
        .trim_start_matches('/')
        .into()
}

pub fn scan(source: &mut dyn Source, request: &Request) -> Result<Catalog, String> {
    if request.roots.is_empty() || request.roots.len() > 200 {
        return Err("请选择 1–200 个设备文件夹或文件。".into());
    }
    let mut catalog = Catalog::default();
    let mut stack = Vec::new();
    let mut seen = HashSet::new();
    let mut tick = Instant::now();
    for root in &request.roots {
        validate_remote(root)?;
        let path = root.trim_matches('/').to_string();
        if path.is_empty() {
            stack.push(path);
            continue;
        }
        match source.stat(&Entry {
            path: path.clone(),
            ..Default::default()
        }) {
            Ok(e) if e.error.is_some() => {
                catalog
                    .issues
                    .push(format!("{}：{}", e.path, e.error.unwrap()))
            }
            Ok(e) if e.folder => stack.push(path),
            Ok(e) => {
                let parent = e.path.rsplit_once('/').map(|v| v.0).unwrap_or("");
                match source.list(parent) {
                    Ok(siblings) => {
                        for sibling in siblings {
                            if let Some(error) = &sibling.error {
                                catalog
                                    .issues
                                    .push(format!("{}：无法核对配套资源：{error}", sibling.path));
                            } else if !sibling.folder
                                && group_key(&sibling.path) == group_key(&e.path)
                            {
                                catalog.entries.push(sibling);
                            }
                        }
                    }
                    Err(error) => catalog
                        .issues
                        .push(format!("{}：无法枚举配套资源：{error}", e.path)),
                }
                catalog.entries.push(e);
            }
            Err(e) => catalog.issues.push(format!("{root}：{e}")),
        }
    }
    while let Some(path) = stack.pop() {
        if cancelled(request) {
            catalog.issues.push("扫描已取消，清单不完整。".into());
            break;
        }
        if !seen.insert(path.clone()) {
            continue;
        }
        catalog.folders += 1;
        match source.list(&path) {
            Err(e) => catalog
                .issues
                .push(format!("{path}：目录不可访问 / 设备断开：{e}")),
            Ok(children) => {
                for e in children {
                    if let Some(error) = &e.error {
                        catalog.issues.push(format!("{}：{}", e.path, error));
                        continue;
                    }
                    if validate_remote(&e.path).is_err()
                        || e.path != joins(&path, &e.name)
                        || e.name.contains('/')
                    {
                        catalog
                            .issues
                            .push(format!("{}：设备返回异常路径，未导入", e.path));
                        continue;
                    }
                    if e.folder {
                        stack.push(e.path);
                    } else {
                        catalog.entries.push(e);
                    }
                    if catalog.entries.len() + stack.len() >= MAX_FILES {
                        catalog
                            .issues
                            .push("达到 200000 项上限，请分文件夹导入；本次清单不完整。".into());
                        stack.clear();
                        break;
                    }
                }
            }
        }
        if tick.elapsed().as_millis() > 300 {
            crate::emit(
                "progress",
                serde_json::json!({"phase":"scanning","current":path,"expected":catalog.entries.len(),"folders":catalog.folders}),
            );
            tick = Instant::now();
        }
    }
    let mut names = HashSet::new();
    catalog.entries.retain(|e| names.insert(e.path.clone()));
    catalog.entries.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(catalog)
}

fn extension(path: &str) -> String {
    path.rsplit('.').next().unwrap_or("").to_lowercase()
}
fn is_media(path: &str) -> bool {
    matches!(
        extension(path).as_str(),
        "jpg"
            | "jpeg"
            | "jpe"
            | "heic"
            | "heif"
            | "hif"
            | "png"
            | "webp"
            | "avif"
            | "dng"
            | "cr2"
            | "cr3"
            | "nef"
            | "arw"
            | "raf"
            | "rw2"
            | "orf"
            | "mov"
            | "mp4"
            | "m4v"
            | "avi"
            | "3gp"
            | "gif"
    )
}
fn group_key(path: &str) -> String {
    let (parent, name) = path.rsplit_once('/').unwrap_or(("", path));
    let mut stem = name
        .rsplit_once('.')
        .map(|v| v.0)
        .unwrap_or(name)
        .to_lowercase();
    if matches!(extension(path).as_str(), "json" | "xmp" | "xml") && is_media(&stem) {
        stem = stem.rsplit_once('.').map(|v| v.0).unwrap_or(&stem).into();
    }
    if stem.starts_with("img_e") {
        stem = stem.replacen("img_e", "img_", 1);
    }
    format!("{}/{}", parent.to_lowercase(), stem)
}
fn selected(e: &Entry, request: &Request) -> bool {
    let chosen = request.selected.is_empty()
        || request
            .selected
            .iter()
            .any(|p| e.path == *p || e.path.starts_with(&format!("{}/", p.trim_matches('/'))));
    chosen
        && e.modified.is_none_or(|t| {
            request.from_date.is_none_or(|f| t >= f) && request.to_date.is_none_or(|end| t <= end)
        })
}
pub fn selected_entries(catalog: &Catalog, request: &Request) -> Vec<Entry> {
    let groups: HashSet<_> = catalog
        .entries
        .iter()
        .filter(|e| selected(e, request))
        .map(|e| group_key(&e.path))
        .collect();
    catalog
        .entries
        .iter()
        .filter(|e| groups.contains(&group_key(&e.path)))
        .cloned()
        .collect()
}

pub fn encode_component(name: &str) -> String {
    let mut out = String::new();
    for c in name.chars() {
        if c.is_control() || "<>:\"/\\|?*%".contains(c) {
            for b in c.to_string().as_bytes() {
                out.push_str(&format!("%{b:02X}"));
            }
        } else {
            out.push(c);
        }
    }
    while out.ends_with(' ') || out.ends_with('.') {
        let c = out.pop().unwrap();
        out.push_str(if c == ' ' { "%20" } else { "%2E" });
    }
    let base = out.split('.').next().unwrap_or("").to_ascii_uppercase();
    if matches!(
        base.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    ) {
        out = format!("%{:02X}{}", out.as_bytes()[0], &out[1..]);
    }
    if out.encode_utf16().count() > 120 {
        let ext = Path::new(&out)
            .extension()
            .and_then(|e| e.to_str())
            .filter(|e| e.len() < 12)
            .unwrap_or("");
        out = format!(
            "{}-{}.{}",
            out.chars().take(70).collect::<String>(),
            &digest(name.as_bytes())[..16],
            ext
        );
    }
    if out.is_empty() { "%00".into() } else { out }
}
fn relative(path: &str) -> Result<PathBuf, String> {
    validate_remote(path)?;
    let mut result = PathBuf::new();
    for component in path.trim_matches('/').split('/') {
        if component.is_empty() {
            continue;
        }
        result.push(encode_component(component));
    }
    if result.as_os_str().is_empty() {
        return Err("不能将设备根目录作为文件".into());
    }
    Ok(result)
}
fn safe_parent(root: &Path, file: &Path) -> Result<(), String> {
    let parent = file.parent().ok_or("目标目录无效")?;
    let suffix = parent
        .strip_prefix(root)
        .map_err(|_| "目标路径越出导入目录")?;
    let mut current = root.to_path_buf();
    for p in suffix.components() {
        current.push(p);
        fs::create_dir_all(&current).map_err(|e| e.to_string())?;
        let canonical = fs::canonicalize(&current).map_err(|e| e.to_string())?;
        if !canonical.starts_with(root) {
            return Err("目标中存在指向导入目录以外的链接，请更换目录".into());
        }
    }
    Ok(())
}
pub fn hash_file(path: &Path) -> Result<(String, u64), String> {
    let mut f = File::open(path).map_err(|e| e.to_string())?;
    hash_reader(&mut f)
}
pub fn hash_reader(reader: &mut dyn Read) -> Result<(String, u64), String> {
    let mut hash = Sha256::new();
    let mut size = 0;
    let mut b = vec![0u8; 256 * 1024];
    loop {
        let n = reader.read(&mut b).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        hash.update(&b[..n]);
        size += n as u64;
    }
    Ok((format!("{:x}", hash.finalize()), size))
}
fn save(report: &Report) -> Result<(), String> {
    let path = Path::new(&report.report_path);
    let temp = path.with_extension("tmp");
    let mut f = File::create(&temp).map_err(|e| e.to_string())?;
    serde_json::to_writer_pretty(&mut f, report).map_err(|e| e.to_string())?;
    f.sync_all().map_err(|e| e.to_string())?;
    fs::rename(temp, path).map_err(|e| e.to_string())
}
fn recount(report: &mut Report) {
    report.copied = report.items.iter().filter(|i| i.status == "copied").count();
    report.duplicate = report
        .items
        .iter()
        .filter(|i| i.status == "duplicate")
        .count();
    report.failed = report.items.iter().filter(|i| i.status == "failed").count();
    report.pending = report.expected - report.copied - report.duplicate - report.failed;
}

pub fn import(
    source: &mut dyn Source,
    request: &Request,
    mut progress: impl FnMut(serde_json::Value),
) -> Result<Report, String> {
    uuid::Uuid::parse_str(&request.job_id).map_err(|_| "导入任务编号无效")?;
    if !request.target.is_absolute() {
        return Err("请选择电脑上的完整目标目录".into());
    }
    fs::create_dir_all(&request.target).map_err(|e| e.to_string())?;
    let target = fs::canonicalize(&request.target).map_err(|e| e.to_string())?;
    let root = target.join(format!(
        "PhotoFusion-{}-{}",
        encode_component(&request.device.channel),
        &digest(request.device.id.as_bytes())[..12]
    ));
    fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    let root = fs::canonicalize(root).map_err(|e| e.to_string())?;
    if !root.starts_with(&target) {
        return Err("设备导入目录指向目标以外的位置".into());
    }
    let metadata = root.join(".photofusion-import");
    safe_parent(&root, &metadata.join("lock"))?;
    let lock = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(metadata.join("active.lock"))
        .map_err(|e| e.to_string())?;
    lock.try_lock_exclusive()
        .map_err(|_| "此目录已有导入任务，请稍后重试")?;
    let stage = metadata.join("staging").join(&request.job_id);
    let report_path = metadata.join(format!("{}.json", request.job_id));
    let catalog = scan(source, request)?;
    let entries = selected_entries(&catalog, request);
    let mut report=Report {version:1,job_id:request.job_id.clone(),device:request.device.clone(),phase:"copying".into(),started:now(),target:root.to_string_lossy().into(),scope:request.roots.clone(),expected:entries.len(),total_bytes:entries.iter().filter_map(|e|e.size).sum(),issues:catalog.issues.clone(),report_path:report_path.to_string_lossy().into(),cloud_coverage:if request.op=="local-import" {"网络投递仅校验明确选择并发送的文件，不代表整部手机、隐藏资源或云端原片完整。".into()} else {"USB 仅核对接口公开且手机本地可读的文件；iCloud 未落地原片、隐藏/锁定资源和手机相册成员不能通过此通道完整枚举。".into()},..Default::default()};
    report.items = entries
        .iter()
        .map(|e| Item {
            source: e.clone(),
            status: "pending".into(),
            ..Default::default()
        })
        .collect();
    let unknown_dates = entries.iter().filter(|e| e.modified.is_none()).count();
    if unknown_dates > 0 {
        report.issues.push(format!("{unknown_dates} 项未提供设备修改时间：会保留并校验实际读取字节，但无法确认它们在传输期间是否被手机修改。"));
    }
    report.pending = report.expected;
    save(&report)?;
    progress(
        serde_json::json!({"phase":"copying","expected":report.expected,"reportPath":report.report_path,"totalBytes":report.total_bytes,"target":report.target}),
    );
    let ledger_path = metadata.join(format!("{}.jsonl", request.job_id));
    let mut ledger = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(ledger_path)
        .map_err(|e| e.to_string())?;
    let mut grouped: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    for (index, item) in report.items.iter().enumerate() {
        grouped
            .entry(group_key(&item.source.path))
            .or_default()
            .push(index);
    }
    let mut tick = Instant::now();
    for indices in grouped.values() {
        if cancelled(request) {
            break;
        }
        let mut failed = false;
        for &index in indices {
            let entry = report.items[index].source.clone();
            report.current = entry.path.clone();
            let temp = stage
                .join(relative(&entry.path)?)
                .with_extension(format!("{}.partial", extension(&entry.path)));
            let copied = (|| -> Result<(String, u64), String> {
                if cancelled(request) {
                    return Err("已取消，临时文件未发布".into());
                }
                if entry.size.is_none() {
                    return Err(
                        "设备未提供资源字节长度，无法确认传输完整性；请重新连接后重试".into(),
                    );
                }
                if entry.size == Some(0) && is_media(&entry.path) {
                    return Err(
                        "媒体大小为 0：可能是未下载原片或不可读取资源，请在手机取回后重试".into(),
                    );
                }
                let before = source.stat(&entry)?;
                if let Some(error) = &before.error {
                    return Err(format!("源资源不可用：{error}"));
                }
                if before.folder || before.size != entry.size || before.modified != entry.modified {
                    return Err("源文件在扫描后发生变化，请重新扫描".into());
                }
                safe_parent(&root, &temp)?;
                let mut out = OpenOptions::new()
                    .create_new(true)
                    .write(true)
                    .open(&temp)
                    .map_err(|e| e.to_string())?;
                let mut hash = Sha256::new();
                let mut bytes = 0u64;
                let mut buffer = vec![0u8; 256 * 1024];
                {
                    let mut input = source.open(&entry)?;
                    loop {
                        if cancelled(request) {
                            return Err("已取消，临时文件未发布".into());
                        }
                        let count = input.read(&mut buffer).map_err(|e| e.to_string())?;
                        if count == 0 {
                            break;
                        }
                        out.write_all(&buffer[..count]).map_err(|e| e.to_string())?;
                        hash.update(&buffer[..count]);
                        bytes += count as u64;
                        report.transferred += count as u64;
                        if tick.elapsed().as_millis() > 250 {
                            progress(
                                serde_json::json!({"phase":"copying","current":entry.path,"transferred":report.transferred,"totalBytes":report.total_bytes,"expected":report.expected,"copied":report.copied,"duplicate":report.duplicate,"failed":report.failed}),
                            );
                            tick = Instant::now();
                        }
                    }
                }
                out.sync_all().map_err(|e| e.to_string())?;
                if let Some(seconds)=entry.modified {
                    let duration=std::time::Duration::from_secs(seconds.unsigned_abs());
                    let time=if seconds>=0 {UNIX_EPOCH.checked_add(duration)}else{UNIX_EPOCH.checked_sub(duration)};
                    if let Some(time)=time {
                        if let Err(error)=out.set_times(std::fs::FileTimes::new().set_modified(time)) {
                            report.issues.push(format!("{}：文件内容已读取，但无法保留设备修改时间：{error}",entry.path));
                        }
                    }
                }
                drop(out);
                if bytes == 0 && is_media(&entry.path) {
                    return Err("媒体返回空数据：可能是未落地原片或不可读取资源，未发布".into());
                }
                if entry.size.is_some_and(|size| size != bytes) {
                    return Err(format!("字节数不符：应有 {:?}，实际 {bytes}", entry.size));
                }
                let after = source.stat(&entry)?;
                if before.size != after.size || before.modified != after.modified {
                    return Err("传输期间源文件改变，未发布".into());
                }
                let source_hash = format!("{:x}", hash.finalize());
                report.phase = "verifying".into();
                progress(
                    serde_json::json!({"phase":"verifying","current":entry.path,"transferred":report.transferred,"totalBytes":report.total_bytes}),
                );
                let (local_hash, length) = hash_file(&temp)?;
                if source_hash != local_hash || length != bytes {
                    return Err("回读 SHA-256 校验不符，未发布".into());
                }
                Ok((source_hash, bytes))
            })();
            match copied {
                Ok((hash, bytes)) => {
                    report.items[index].status = "staged".into();
                    report.items[index].sha256 = Some(hash);
                    report.items[index].bytes = bytes;
                }
                Err(error) => {
                    failed = true;
                    report.items[index].status = "failed".into();
                    report.items[index].error = Some(error);
                }
            }
            recount(&mut report);
            save(&report)?;
            if cancelled(request) {
                failed = true;
                break;
            }
        }
        if failed {
            for &index in indices {
                if report.items[index].status == "staged" {
                    report.items[index].status = "failed".into();
                    report.items[index].error =
                        Some("同组资源未传齐，本组暂不发布；可整组重试".into());
                }
            }
        } else {
            // Preserve filenames and Live Photo components together when any member conflicts.
            let conflict = indices.iter().any(|&index| {
                let item = &report.items[index];
                let dest = root.join(relative(&item.source.path).unwrap());
                dest.exists() && hash_file(&dest).ok().map(|v| v.0) != item.sha256
            });
            let base = if conflict {
                root.join("PhotoFusion-Versions").join(&request.job_id)
            } else {
                root.clone()
            };
            for &index in indices {
                let item = &mut report.items[index];
                let relative = relative(&item.source.path)?;
                let dest = base.join(&relative);
                let temp = stage
                    .join(&relative)
                    .with_extension(format!("{}.partial", extension(&item.source.path)));
                let result = (|| -> Result<(), String> {
                    safe_parent(&root, &dest)?;
                    if dest.exists() {
                        if hash_file(&dest)?.0 != *item.sha256.as_ref().unwrap() {
                            return Err("目标被其他程序修改，已保留临时文件；请重试".into());
                        }
                        item.status = "duplicate".into();
                        fs::remove_file(&temp).map_err(|e| e.to_string())?;
                    } else {
                        publish(&temp, &dest)?;
                        item.status = "copied".into();
                    }
                    item.destination = Some(dest.to_string_lossy().into());
                    Ok(())
                })();
                if let Err(e) = result {
                    item.status = "failed".into();
                    item.error = Some(e);
                }
                serde_json::to_writer(&mut ledger, &item).map_err(|e| e.to_string())?;
                writeln!(ledger).map_err(|e| e.to_string())?;
                ledger.sync_all().map_err(|e| e.to_string())?;
            }
        }
        recount(&mut report);
        save(&report)?;
        progress(
            serde_json::json!({"phase":"copying","current":report.current,"expected":report.expected,"copied":report.copied,"duplicate":report.duplicate,"failed":report.failed,"transferred":report.transferred,"totalBytes":report.total_bytes}),
        );
    }
    recount(&mut report);
    if !cancelled(request) {
        progress(serde_json::json!({"phase":"reconciling","current":"重新枚举所选范围，核对清单"}));
        let final_catalog = scan(source, request)?;
        report.issues.extend(final_catalog.issues);
        let initial: BTreeMap<_, _> = catalog
            .entries
            .iter()
            .map(|e| (&e.path, (e.size, e.modified)))
            .collect();
        let final_map: BTreeMap<_, _> = final_catalog
            .entries
            .iter()
            .map(|e| (&e.path, (e.size, e.modified)))
            .collect();
        if initial != final_map {
            report.issues.push(
                "传输期间设备文件清单改变，新增/删除/修改的资源尚未全部对账，请重新扫描导入。"
                    .into(),
            );
        }
    }
    report.live_photo_issues = live_photo_audit(&report.items, &report.device.channel);
    report.phase = if cancelled(request) {
        "cancelled"
    } else if report.failed > 0
        || report.pending > 0
        || !report.issues.is_empty()
        || !report.live_photo_issues.is_empty()
    {
        "issues"
    } else {
        "verified"
    }
    .into();
    report.finished = Some(now());
    save(&report)?;
    Ok(report)
}

fn publish(from: &Path, to: &Path) -> Result<(), String> {
    match fs::hard_link(from, to) {
        Ok(()) => {
            fs::remove_file(from).map_err(|e| e.to_string())?;
            Ok(())
        }
        Err(link_error) => {
            #[cfg(windows)]
            {
                use std::os::windows::ffi::OsStrExt;
                #[link(name = "kernel32")]
                unsafe extern "system" {
                    fn MoveFileExW(from: *const u16, to: *const u16, flags: u32) -> i32;
                }
                let a: Vec<_> = from.as_os_str().encode_wide().chain(Some(0)).collect();
                let b: Vec<_> = to.as_os_str().encode_wide().chain(Some(0)).collect();
                // flags=0 atomically moves within this volume without replacing an existing file.
                if unsafe { MoveFileExW(a.as_ptr(), b.as_ptr(), 0) } != 0 {
                    return Ok(());
                }
            }
            Err(format!(
                "无法安全发布目标文件（未覆盖现有文件）：{link_error}"
            ))
        }
    }
}

fn live_photo_audit(items: &[Item], channel: &str) -> Vec<String> {
    if channel != "iphone" {
        return Vec::new();
    }
    let mut issues = Vec::new();
    let mut groups: BTreeMap<String, Vec<&Item>> = BTreeMap::new();
    for item in items {
        groups
            .entry(group_key(&item.source.path))
            .or_default()
            .push(item);
    }
    for group in groups.values() {
        let photos: Vec<_> = group
            .iter()
            .filter(|i| {
                matches!(
                    extension(&i.source.path).as_str(),
                    "jpg" | "jpeg" | "heic" | "heif"
                )
            })
            .collect();
        let videos: Vec<_> = group
            .iter()
            .filter(|i| extension(&i.source.path) == "mov")
            .collect();
        let mut photo_ids = Vec::new();
        for photo in &photos {
            let Some(path) = photo.destination.as_ref() else {
                continue;
            };
            let mut prefix = Vec::new();
            let _ = File::open(path).and_then(|f| f.take(2 * 1024 * 1024).read_to_end(&mut prefix));
            if let Some(id) = apple_live_id(&prefix) {
                photo_ids.push(id.to_ascii_lowercase());
                if !videos.iter().any(|i| i.destination.is_some()) {
                    issues.push(format!(
                        "{}：照片含苹果实况标识，但缺少可用配套 MOV。",
                        photo.source.path
                    ));
                }
            }
        }
        for video in &videos {
            let Some(path) = video.destination.as_ref() else {
                continue;
            };
            match movie_identifier(path) {
                Ok(Some(id))
                    if photo_ids
                        .iter()
                        .any(|photo| photo.eq_ignore_ascii_case(&id)) => {}
                Ok(Some(_)) if photos.is_empty() => issues.push(format!(
                    "{}：MOV 带苹果实况标识，但缺少配套照片。",
                    video.source.path
                )),
                Ok(Some(_)) => issues.push(format!(
                    "{}：同名照片与 MOV 的实况标识未匹配，已保留原文件，需核对组件。",
                    video.source.path
                )),
                Ok(None) if !photo_ids.is_empty() => issues.push(format!(
                    "{}：照片有实况标识，但 MOV 未提供可匹配标识。",
                    video.source.path
                )),
                Err(e) => issues.push(format!("{}：无法确认实况视频关联：{e}", video.source.path)),
                _ => {}
            }
        }
        if group.iter().any(|i| extension(&i.source.path) == "aae") && photos.is_empty() {
            issues.push(format!(
                "{}：调整文件没有对应照片，已原样保留。",
                group[0].source.path
            ));
        }
        if !photos.is_empty()
            && !videos.is_empty()
            && (photos.iter().any(|i| i.destination.is_none())
                || videos.iter().any(|i| i.destination.is_none()))
        {
            issues.push(format!(
                "{}：实况候选组传输不完整，至少一个组件不可用。",
                group[0].source.path
            ));
        }
    }
    issues
}

fn movie_identifier(path: &str) -> Result<Option<String>, String> {
    let executable = std::env::current_exe().map_err(|e| e.to_string())?;
    let probe = executable
        .parent()
        .and_then(|p| p.parent())
        .ok_or("缺少视频元数据组件")?
        .join("ffmpeg/ffprobe-x86_64-pc-windows-msvc.exe");
    #[cfg(debug_assertions)]
    let probe = if probe.is_file() { probe } else {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../src-tauri/resources/ffmpeg/ffprobe-x86_64-pc-windows-msvc.exe")
    };
    let output = crate::providers::command(probe)
        .args([
            "-v",
            "error",
            "-show_entries",
            "format_tags=com.apple.quicktime.content.identifier",
            "-of",
            "json",
            "-i",
            path,
        ])
        .output()
        .map_err(|e| e.to_string())?;
    if !output.status.success() {
        return Err("ffprobe 未能读取 MOV 元数据".into());
    }
    let data: serde_json::Value =
        serde_json::from_slice(&output.stdout).map_err(|e| e.to_string())?;
    Ok(
        data["format"]["tags"]["com.apple.quicktime.content.identifier"]
            .as_str()
            .map(str::to_string),
    )
}

// Apple MakerNote tag 0x0011 is the Live Photo content identifier. Do not treat
// arbitrary UUIDs (burst IDs, adjustment IDs) as proof that a photo is Live.
pub fn apple_live_id(bytes: &[u8]) -> Option<String> {
    let start = bytes.windows(10).position(|p| p == b"Apple iOS\0")?;
    let data = &bytes[start..];
    let little = data.get(12..14)? == b"II";
    if !little && data.get(12..14)? != b"MM" {
        return None;
    }
    let u16at = |offset: usize| -> Option<u16> {
        let v: [u8; 2] = data.get(offset..offset + 2)?.try_into().ok()?;
        Some(if little {
            u16::from_le_bytes(v)
        } else {
            u16::from_be_bytes(v)
        })
    };
    let u32at = |offset: usize| -> Option<u32> {
        let v: [u8; 4] = data.get(offset..offset + 4)?.try_into().ok()?;
        Some(if little {
            u32::from_le_bytes(v)
        } else {
            u32::from_be_bytes(v)
        })
    };
    let count = u16at(14)?.min(1024) as usize;
    for index in 0..count {
        let pos = 16 + index * 12;
        if u16at(pos)? == 17 {
            let length = u32at(pos + 4)? as usize;
            if length < 16 || length > 128 {
                return None;
            }
            let offset = u32at(pos + 8)? as usize;
            let value = data.get(offset..offset + length)?;
            let text = String::from_utf8_lossy(value)
                .trim_matches('\0')
                .trim()
                .to_string();
            if !text.is_empty() {
                return Some(text);
            }
        }
    }
    None
}

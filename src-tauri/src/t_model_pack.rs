//! Transactional installation of the two existing multilingual text artifacts.
//! Caller holds an OS file lock across download/validation/install/recovery.
use crate::t_model_download::{Artifact, Cancellation, verify};
use serde::{Deserialize, Serialize};
use std::{fs::{self, File, OpenOptions}, io::Write, path::{Path, PathBuf}};

const FILES: [&str; 4] = ["text_model.onnx", "tokenizer.json", "installed.json", "installed.json.tmp"];

#[derive(Clone)]
pub struct Pack { parent: PathBuf }
pub struct PackLock { _file: File, parent: PathBuf }

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Receipt { pub schema: u8, pub artifacts: Vec<Artifact> }

#[derive(Serialize, Deserialize)]
struct Transaction { had_existing: bool }

pub fn write_json(path: &Path, value: &impl Serialize) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?;
    let temporary = path.with_extension("json.tmp");
    let mut file = File::create(&temporary).map_err(|e| e.to_string())?;
    file.write_all(&bytes).map_err(|e| e.to_string())?;
    file.sync_all().map_err(|e| e.to_string())?;
    drop(file);
    fs::rename(&temporary, path).map_err(|e| e.to_string())
}

fn remove_managed_directory(path: &Path) -> Result<(), String> {
    if !path.exists() { return Ok(()); }
    if fs::symlink_metadata(path).map_err(|e| e.to_string())?.file_type().is_symlink() {
        return Err("模型安装目录不能是符号链接".into());
    }
    // Never recursively remove a computed directory or unknown content.
    // Validate the complete inventory before deleting any known files.
    let entries = fs::read_dir(path).map_err(|e| e.to_string())?.collect::<Result<Vec<_>,_>>().map_err(|e| e.to_string())?;
    for entry in &entries {
        let name = entry.file_name();
        if !FILES.iter().any(|file| name == *file)
            || !entry.file_type().map_err(|e| e.to_string())?.is_file()
        { return Err("模型目录含未知文件，已保留目录，请检查后重试".into()); }
    }
    for entry in entries { fs::remove_file(entry.path()).map_err(|e| e.to_string())?; }
    fs::remove_dir(path).map_err(|e| e.to_string())
}

impl Receipt {
    fn validate(&self) -> Result<(), String> {
        if self.schema != 1 || self.artifacts.len() != 2
            || !self.artifacts.iter().any(|a| a.name == FILES[0])
            || !self.artifacts.iter().any(|a| a.name == FILES[1])
        { return Err("模型安装记录无效".into()); }
        for artifact in &self.artifacts { artifact.validate()?; }
        Ok(())
    }
    pub fn verify(&self, directory: &Path, cancel: &Cancellation) -> Result<(), String> {
        self.validate()?;
        for artifact in &self.artifacts { verify(&directory.join(&artifact.name), artifact, cancel)?; }
        Ok(())
    }
}

impl Pack {
    pub fn new(parent: PathBuf) -> Self { Self { parent } }
    pub fn directory(&self) -> PathBuf { self.parent.join("multilingual") }
    pub fn cache(&self) -> PathBuf { self.parent.join("multilingual.cache") }
    pub fn status_path(&self) -> PathBuf { self.parent.join("multilingual.status.json") }
    fn stage(&self) -> PathBuf { self.parent.join("multilingual.install") }
    fn backup(&self) -> PathBuf { self.parent.join("multilingual.backup") }
    fn journal(&self) -> PathBuf { self.parent.join("multilingual.transaction.json") }
    fn lock_io(&self) -> std::io::Result<PackLock> {
        fs::create_dir_all(&self.parent)?;
        let file = OpenOptions::new().create(true).truncate(false).read(true).write(true)
            .open(self.parent.join("multilingual.lock"))?;
        file.try_lock().map_err(std::io::Error::from)?;
        Ok(PackLock { _file:file, parent:self.parent.clone() })
    }
    pub fn lock(&self) -> Result<PackLock, String> {
        self.lock_io().map_err(|e| if e.kind() == std::io::ErrorKind::WouldBlock {
            "模型下载或安装正在进行，请稍后重试".into()
        } else { format!("无法锁定模型下载目录：{e}") })
    }
    pub fn busy(&self) -> Result<bool,String> {
        match self.lock_io() {
            Ok(_lock)=>Ok(false),
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock=>Ok(true),
            Err(e)=>Err(format!("无法读取模型任务锁：{e}")),
        }
    }
    fn require_lock(&self, lock: &PackLock) -> Result<(), String> {
        if lock.parent == self.parent { Ok(()) } else { Err("模型安装锁不匹配".into()) }
    }
    pub fn receipt(&self) -> Result<Receipt, String> {
        let bytes = fs::read(self.directory().join("installed.json")).map_err(|e| e.to_string())?;
        if bytes.len() > 16384 { return Err("模型安装记录过大".into()); }
        let receipt: Receipt = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
        receipt.validate()?;
        Ok(receipt)
    }
    pub fn recover(&self, lock: &PackLock, cancel: &Cancellation) -> Result<(), String> {
        self.require_lock(lock)?;
        let (directory, backup, journal) = (self.directory(), self.backup(), self.journal());
        if !journal.exists() {
            if backup.exists() && !directory.exists() {
                fs::rename(&backup, &directory).map_err(|e| e.to_string())?;
            }
            return Ok(());
        }
        let transaction: Transaction = serde_json::from_slice(&fs::read(&journal).map_err(|e| e.to_string())?)
            .map_err(|_| "模型安装恢复记录损坏，已保留原文件")?;
        if directory.exists() && self.receipt().and_then(|r| r.verify(&directory, cancel)).is_ok() {
            remove_managed_directory(&backup)?;
        } else {
            cancel.check()?;
            if backup.exists() {
                remove_managed_directory(&directory)?;
                fs::rename(&backup, &directory).map_err(|e| format!("恢复原模型失败，备份仍保留：{e}"))?;
            } else if !transaction.had_existing {
                remove_managed_directory(&directory)?;
            } else if !directory.exists() {
                return Err("原模型和备份均不可用，已保留安装记录，请重新下载".into());
            }
            // Existing directory with no backup means the transaction stopped
            // before the first rename. Preserve that original directory.
        }
        fs::remove_file(journal).map_err(|e| e.to_string())
    }

    pub fn install(
        &self, lock: &PackLock, artifacts: &[Artifact], downloaded: &[PathBuf], cancel: &Cancellation,
        validate_engine: impl FnOnce(&Path) -> Result<(), String>,
        before_commit: impl FnOnce() -> Result<(), String>,
    ) -> Result<(), String> {
        self.require_lock(lock)?;
        self.recover(lock, cancel)?;
        let mut receipt = Receipt { schema:1, artifacts:artifacts.to_vec() };
        receipt.validate()?;
        if downloaded.len() != artifacts.len() { return Err("模型文件清单不完整".into()); }
        let stage = self.stage();
        remove_managed_directory(&stage)?;
        fs::create_dir(&stage).map_err(|e| e.to_string())?;
        for (artifact, source) in receipt.artifacts.iter_mut().zip(downloaded) {
            cancel.check()?;
            if source != &artifact.paths(&self.cache())?.1 { return Err("模型缓存身份不匹配".into()); }
            let destination = stage.join(&artifact.name);
            fs::copy(source, &destination).map_err(|e| e.to_string())?;
            // Complete length is recorded even if HTTP did not advertise it.
            let length=fs::metadata(destination).map_err(|e| e.to_string())?.len();
            if artifact.size.is_some_and(|size|size != length) { return Err("模型缓存长度与清单不一致".into()); }
            artifact.size = Some(length);
        }
        receipt.verify(&stage, cancel)?;
        validate_engine(&stage)?;
        cancel.check()?;
        write_json(&stage.join("installed.json"), &receipt)?;
        let directory = self.directory();
        let backup = self.backup();
        if backup.exists() { return Err("先前模型备份尚未恢复，已停止安装".into()); }
        let had_existing = directory.exists();
        write_json(&self.journal(), &Transaction { had_existing })?;
        // The coordinator makes this the short non-cancellable commit section.
        if let Err(error) = before_commit() {
            let _ = fs::remove_file(self.journal());
            return Err(error);
        }
        if had_existing {
            if let Err(error) = fs::rename(&directory, &backup) {
                let _ = fs::remove_file(self.journal());
                return Err(format!("原模型正在使用或无法替换，请切换到默认模型后重试：{error}"));
            }
        }
        if let Err(error) = fs::rename(&stage, &directory) {
            if had_existing { fs::rename(&backup, &directory).map_err(|restore| format!("安装失败且恢复待重试，备份仍保留：{error}; {restore}"))?; }
            let _ = fs::remove_file(self.journal());
            return Err(format!("安装失败，原模型已保留：{error}"));
        }
        // The new directory contains a verified receipt and is the commit.
        // Failure to remove a backup leaves recovery work, not a failed model.
        if remove_managed_directory(&backup).is_ok() { let _ = fs::remove_file(self.journal()); }
        Ok(())
    }
}

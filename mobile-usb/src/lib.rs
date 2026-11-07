pub mod engine;
pub mod providers;
pub mod local;

use serde::{Deserialize, Serialize};
use std::{io::Read, path::PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    pub id: String,
    pub name: String,
    pub channel: String,
    #[serde(default)]
    pub transport_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub id: String,
    pub path: String,
    pub name: String,
    pub folder: bool,
    pub size: Option<u64>,
    pub modified: Option<i64>,
    #[serde(default)]
    pub error: Option<String>,
}

pub trait Source {
    fn list(&mut self, path: &str) -> Result<Vec<Entry>, String>;
    fn open(&mut self, entry: &Entry) -> Result<Box<dyn Read + '_>, String>;
    fn stat(&mut self, entry: &Entry) -> Result<Entry, String>;
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    pub op: String,
    #[serde(default)]
    pub device: Device,
    #[serde(default)]
    pub path: String,
    #[serde(default)]
    pub roots: Vec<String>,
    #[serde(default)]
    pub selected: Vec<String>,
    #[serde(default)]
    pub target: PathBuf,
    #[serde(default)]
    pub job_id: String,
    #[serde(default)]
    pub cancel_file: PathBuf,
    #[serde(default)]
    pub from_date: Option<i64>,
    #[serde(default)]
    pub to_date: Option<i64>,
}

pub fn emit(kind: &str, data: impl Serialize) {
    use std::io::Write;
    let output = serde_json::json!({"type":kind,"data":data});
    let mut out = std::io::stdout().lock();
    let _ = writeln!(out, "{output}");
    let _ = out.flush();
}

pub fn digest(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    format!("{:x}", Sha256::digest(bytes))
}

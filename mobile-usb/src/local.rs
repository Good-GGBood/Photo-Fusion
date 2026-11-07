//! Local staged network resources; never reachable through USB browse commands.
use crate::{Entry, Source, engine};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

pub struct LocalSource {
    root: PathBuf,
}
impl LocalSource {
    pub fn new(root: &Path) -> Result<Self, String> {
        let root = fs::canonicalize(root).map_err(|e| e.to_string())?;
        if !root.is_dir() {
            return Err("暂存目录不可用".into());
        }
        Ok(Self { root })
    }
    fn resolve(&self, relative: &str) -> Result<PathBuf, String> {
        engine::validate_remote(relative)?;
        let joined = self
            .root
            .join(relative.replace('/', std::path::MAIN_SEPARATOR_STR));
        let path = fs::canonicalize(&joined).map_err(|e| e.to_string())?;
        if !path.starts_with(&self.root)
            || fs::symlink_metadata(&joined)
                .map_err(|e| e.to_string())?
                .file_type()
                .is_symlink()
        {
            return Err("暂存资源不能指向目录以外或符号链接".into());
        }
        Ok(path)
    }
    fn entry(&self, relative: &str) -> Result<Entry, String> {
        let path = self.resolve(relative)?;
        let meta = fs::metadata(&path).map_err(|e| e.to_string())?;
        Ok(Entry {
            id: relative.into(),
            path: relative.into(),
            name: path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into(),
            folder: meta.is_dir(),
            size: Some(meta.len()),
            modified: meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|t| t.as_secs() as i64),
            error: None,
        })
    }
}
impl Source for LocalSource {
    fn list(&mut self, path: &str) -> Result<Vec<Entry>, String> {
        let folder = self.resolve(path)?;
        let mut entries = Vec::new();
        for item in fs::read_dir(folder).map_err(|e| e.to_string())? {
            let item = item.map_err(|e| e.to_string())?;
            let relative = if path.is_empty() {
                item.file_name().to_string_lossy().into_owned()
            } else {
                format!("{path}/{}", item.file_name().to_string_lossy())
            };
            match self.entry(&relative) {
                Ok(entry) => entries.push(entry),
                Err(error) => entries.push(Entry {
                    path: relative.clone(),
                    id: relative,
                    name: item.file_name().to_string_lossy().into(),
                    error: Some(error),
                    ..Default::default()
                }),
            }
        }
        Ok(entries)
    }
    fn open(&mut self, entry: &Entry) -> Result<Box<dyn Read + '_>, String> {
        Ok(Box::new(
            fs::File::open(self.resolve(&entry.path)?).map_err(|e| e.to_string())?,
        ))
    }
    fn stat(&mut self, entry: &Entry) -> Result<Entry, String> {
        self.entry(&entry.path)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn staged_source_rejects_escape_and_reads_without_mutation() {
        let root = std::env::temp_dir().join(format!("fusion-local-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(root.join("resources")).unwrap();
        let bytes = b"original-resource\0\xff";
        fs::write(root.join("resources/photo.jpg"), bytes).unwrap();
        let mut source = LocalSource::new(&root).unwrap();
        assert!(source.list("../").is_err());
        assert!(source.list("C:/Windows").is_err());
        let entries = source.list("resources").unwrap();
        assert_eq!(entries.len(), 1);
        let mut read = Vec::new();
        source
            .open(&entries[0])
            .unwrap()
            .read_to_end(&mut read)
            .unwrap();
        assert_eq!(read, bytes);
        assert_eq!(fs::read(root.join("resources/photo.jpg")).unwrap(), bytes);
        // Delete only the uniquely created test directory, never caller data.
        fs::remove_dir_all(root).unwrap();
    }
}

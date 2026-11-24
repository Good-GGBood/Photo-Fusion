//! Directory boundaries shared only by generated native test fixtures.
use std::{fs, path::{Component, Path, PathBuf}};

fn resolved_destination(path: &Path) -> Result<PathBuf, String> {
    if !path.is_absolute() || path.components().any(|c| matches!(c, Component::ParentDir)) {
        return Err("Fixture paths must be absolute and contain no parent traversal".into());
    }
    let mut ancestor = path.to_path_buf();
    let mut missing = Vec::new();
    while !ancestor.exists() {
        missing.push(ancestor.file_name().ok_or("No existing fixture ancestor")?.to_os_string());
        ancestor = ancestor.parent().ok_or("No existing fixture ancestor")?.to_path_buf();
    }
    let mut resolved = ancestor.canonicalize().map_err(|e| e.to_string())?;
    for name in missing.into_iter().rev() { resolved.push(name); }
    Ok(resolved)
}

fn directory_in(root: &Path, requested: &Path, allowed: &[&str]) -> Result<PathBuf, String> {
    let root = root.canonicalize().map_err(|e| e.to_string())?;
    let resolved = resolved_destination(requested)?;
    let permitted = allowed.iter().filter_map(|name| resolved_destination(&root.join(name)).ok())
        .any(|base| base.starts_with(&root) && resolved.starts_with(base));
    if !resolved.starts_with(&root) || !permitted {
        return Err("Fixture directory is outside the approved generated roots".into());
    }
    // Validate before creating anything, including when an old allowed root is absent.
    fs::create_dir_all(&resolved).map_err(|e| e.to_string())?;
    let actual = resolved.canonicalize().map_err(|e| e.to_string())?;
    if actual != resolved { return Err("Fixture path changed while creating it".into()); }
    Ok(actual)
}

pub(crate) fn directory(requested: &Path, allowed: &[&str]) -> Result<PathBuf, String> {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().join("work");
    directory_in(&root, requested, allowed)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn home() -> PathBuf {
        let base = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().join("work/phase7/fixture-root-tests");
        let home = base.join(uuid::Uuid::new_v4().to_string());
        fs::create_dir_all(home.join("root")).unwrap();
        home
    }
    fn cleanup(home: &Path) {
        let approved = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().join("work/phase7/fixture-root-tests").canonicalize().unwrap();
        assert!(home.canonicalize().unwrap().starts_with(approved));
        fs::remove_dir_all(home).unwrap();
    }
    #[test]
    fn accepts_new_root_without_creating_or_requiring_the_old_root() {
        let h = home(); let root = h.join("root");
        let actual = directory_in(&root, &root.join("phase7/cache"), &["integration-phase17", "phase7"]).unwrap();
        assert!(actual.is_dir()); assert!(!root.join("integration-phase17").exists()); cleanup(&h);
    }
    #[test]
    fn keeps_the_existing_media_driver_root() {
        let h = home(); let root = h.join("root");
        assert!(directory_in(&root, &root.join("integration-phase17/native/cache"), &["integration-phase17", "phase7"]).unwrap().is_dir()); cleanup(&h);
    }
    #[test]
    fn rejects_outside_and_parent_traversal_before_creating_directories() {
        let h = home(); let root = h.join("root"); let outside = h.join("outside/new");
        assert!(directory_in(&root, &outside, &["phase7"]).is_err()); assert!(!outside.exists());
        assert!(directory_in(&root, &root.join("phase7/../wrong/new"), &["phase7"]).is_err());
        assert!(!root.join("wrong").exists()); cleanup(&h);
    }
    #[test]
    fn rejects_an_existing_link_that_escapes_the_root() {
        let h = home(); let root = h.join("root"); let outside = h.join("outside");
        fs::create_dir_all(&outside).unwrap(); fs::create_dir_all(root.join("phase7")).unwrap();
        #[cfg(windows)] std::os::windows::fs::symlink_dir(&outside, root.join("phase7/escape")).unwrap();
        #[cfg(unix)] std::os::unix::fs::symlink(&outside, root.join("phase7/escape")).unwrap();
        assert!(directory_in(&root, &root.join("phase7/escape/new"), &["phase7"]).is_err());
        assert!(!outside.join("new").exists()); cleanup(&h);
    }
}

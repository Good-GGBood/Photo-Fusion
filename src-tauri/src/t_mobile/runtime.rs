use std::path::{Path, PathBuf};

// A stock installation cannot load Photo Fusion's Django settings. In particular,
// LibrePhotos runs backup_database with those settings before starting its server.
const REQUIRED: &[&str] = &[
    "librephotos.exe",
    "fusion_settings.py",
    "fusion_compat.py",
    "fusion_host.py",
    "fusion_catalog.py",
    "fusion_native.py",
    "PHOTO-FUSION-COMPAT.json",
];

pub(super) fn bundled(root: &Path) -> Result<PathBuf, String> {
    for name in REQUIRED {
        let file = root.join(name);
        if !file.metadata().is_ok_and(|m| m.is_file() && m.len() > 0) {
            return Err(format!(
                "手机图库服务组件缺失或不完整（librephotos/{name}）。请从完整的 Photo Fusion 目录启动，或重新解压完整安装包。数据库未执行更新。"
            ));
        }
    }
    Ok(root.join("librephotos.exe"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn only_use_a_complete_companion_in_the_selected_bundle() {
        let root = std::env::temp_dir().join(format!("Photo Fusion 服务-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let bundle = root.join("librephotos");
        fs::create_dir(&bundle).unwrap();
        assert!(bundled(&bundle).unwrap_err().contains("librephotos.exe"));
        fs::write(bundle.join("librephotos.exe"), b"fixture").unwrap();
        fs::write(root.join("fusion_settings.py"), b"outside").unwrap();
        assert!(bundled(&bundle).unwrap_err().contains("fusion_settings.py"));
        for name in REQUIRED {
            fs::write(bundle.join(name), b"fixture").unwrap();
        }
        assert_eq!(bundled(&bundle).unwrap(), bundle.join("librephotos.exe"));
        for name in REQUIRED {
            let file = bundle.join(name);
            fs::write(&file, []).unwrap();
            assert!(bundled(&bundle).unwrap_err().contains(name));
            fs::remove_file(&file).unwrap();
            assert!(bundled(&bundle).unwrap_err().contains(name));
            fs::write(&file, b"restored").unwrap();
        }
        fs::remove_dir_all(root).unwrap();
    }
}

// SPDX-License-Identifier: GPL-3.0-or-later
//! Resolve known media subtrees. An account, a drive or a documents directory is
//! never passed wholesale to the media walker, even when autodetection fails.
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Source {
    Wechat,
    WechatPreview,
    Qq,
    QqPreview,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Options {
    pub wechat: bool,
    pub qq: bool,
    pub wechat_previews: bool,
    pub qq_previews: bool,
    pub extra: Option<String>,
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Counts {
    wechat: usize,
    qq: usize,
    previews: usize,
    pub dat: usize,
}
impl Counts {
    pub fn record(&mut self, source: Source) {
        match source {
            Source::Wechat | Source::WechatPreview => self.wechat += 1,
            Source::Qq | Source::QqPreview => self.qq += 1,
        }
        if matches!(source, Source::WechatPreview | Source::QqPreview) {
            self.previews += 1;
        }
    }
}

pub(super) type Locations = HashMap<PathBuf, Source>;

pub(super) fn linked(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    meta.file_type().is_symlink()
}

fn directory(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.is_dir() && !linked(&m))
}

// Descend component by component so that an intermediate junction cannot
// redirect an otherwise valid media path to an unrelated folder.
fn child(base: &Path, relative: &str) -> Option<PathBuf> {
    let mut path = base.to_path_buf();
    for part in relative.split('/') {
        path.push(part);
        if !directory(&path) {
            return None;
        }
    }
    Some(path)
}

fn children(path: &Path) -> impl Iterator<Item = PathBuf> {
    fs::read_dir(path)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| directory(p))
}

fn name(path: &Path) -> String {
    path.file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase()
}

fn month(path: &Path) -> bool {
    let s = name(path);
    s.len() == 7
        && s.bytes().enumerate().all(|(i, b)| {
            if i == 4 {
                b == b'-'
            } else {
                b.is_ascii_digit()
            }
        })
}

const LIMIT: usize = 512;
struct Finder<'a> {
    options: &'a Options,
    found: Locations,
}

impl Finder<'_> {
    fn add(&mut self, path: &Path, source: Source) {
        if self.found.len() <= LIMIT && directory(path) {
            if let Ok(canonical) = path.canonicalize() {
                self.found.entry(canonical).or_insert(source);
            }
        }
    }

    fn account(&mut self, base: &Path, app: Source) {
        let folders: &[&str] = match app {
            Source::Wechat => &[
                "msg/attach",
                "msg/file",
                "msg/image",
                "FileStorage/Image",
                "FileStorage/File",
                "FileStorage/MsgAttach",
                "Image",
                "FileRecv",
            ],
            Source::Qq => &[
                "nt_qq/nt_data/Pic",
                "nt_qq/nt_data/File",
                "Image",
                "FileRecv",
            ],
            _ => return,
        };
        for rel in folders {
            if let Some(path) = child(base, rel) {
                self.add(&path, app);
            }
        }
        if app == Source::Wechat && self.options.wechat_previews {
            if let Some(cache) = child(base, "cache") {
                for period in children(&cache).filter(|p| month(p)) {
                    self.add(&period.join("Message"), Source::WechatPreview);
                }
            }
        }
    }

    fn container(&mut self, base: &Path, app: Source) {
        if !directory(base) {
            return;
        }
        self.account(base, app);
        for account in children(base) {
            if self.found.len() > LIMIT {
                break;
            }
            if !matches!(
                name(&account).as_str(),
                "all_users" | "all users" | "applet" | "public" | "common" | "config"
            ) {
                self.account(&account, app);
            }
        }
    }

    fn defaults(&mut self, base: &Path) {
        if !directory(base) {
            return;
        }
        if self.options.wechat {
            for dir in ["WeChat Files", "xwechat_files"] {
                self.container(&base.join(dir), Source::Wechat);
            }
        }
        if self.options.qq {
            self.container(&base.join("Tencent Files"), Source::Qq);
        }
    }

    fn extra(&mut self, base: &Path) -> Result<(), String> {
        if !base.is_absolute() || !directory(base) {
            return Err("指定的聊天目录不可用，请重新选择本地文件夹。".into());
        }
        match name(base).as_str() {
            "wechat files" | "xwechat_files" if self.options.wechat => {
                self.container(base, Source::Wechat)
            }
            "tencent files" if self.options.qq => self.container(base, Source::Qq),
            _ => {
                self.defaults(base);
                // A relocated account directory may lack the original container name.
                if self.options.wechat
                    && (directory(&base.join("msg")) || directory(&base.join("FileStorage")))
                {
                    self.account(base, Source::Wechat);
                }
                if self.options.qq
                    && (directory(&base.join("nt_qq"))
                        || directory(&base.join("FileRecv"))
                        || name(base).bytes().all(|b| b.is_ascii_digit()))
                {
                    self.account(base, Source::Qq);
                }
                if self.options.qq && matches!(name(base).as_str(), "pic" | "filerecv") {
                    self.add(base, Source::Qq);
                }
                if self.options.wechat && matches!(name(base).as_str(), "msg" | "filestorage") {
                    for dir in ["Image", "File", "MsgAttach", "attach"] {
                        self.add(&base.join(dir), Source::Wechat);
                    }
                }
            }
        }
        if self.found.is_empty() {
            return Err("此位置没有所选应用的图片目录。请选择 xwechat_files、WeChat Files、Tencent Files 或账号目录。普通文件夹可用磁盘搜索。".into());
        }
        Ok(())
    }
}

pub(super) fn locate(options: &Options) -> Result<Locations, String> {
    if !options.wechat && !options.qq {
        return Err("请至少选择微信或 QQ。".into());
    }
    let mut finder = Finder {
        options,
        found: Locations::new(),
    };
    if let Some(extra) = &options.extra {
        finder.extra(Path::new(extra))?;
    } else {
        let mut paths = vec![
            dirs::document_dir(),
            dirs::home_dir().map(|p| p.join("Documents")),
        ];
        if let Some(drive) = std::env::var_os("OneDrive") {
            paths.push(Some(PathBuf::from(drive).join("Documents")));
        }
        let mut seen = std::collections::HashSet::new();
        for base in paths.into_iter().flatten() {
            if base.is_absolute() && seen.insert(base.clone()) {
                finder.defaults(&base);
            }
        }
        for base in [dirs::picture_dir(), dirs::download_dir()]
            .into_iter()
            .flatten()
        {
            if !directory(&base) {
                continue;
            }
            if options.wechat {
                for folder in ["WeChat", "微信", "微信图片"] {
                    finder.add(&base.join(folder), Source::Wechat);
                }
            }
            if options.qq {
                for folder in ["QQ", "QQ图片", "QQfile_recv"] {
                    finder.add(&base.join(folder), Source::Qq);
                }
            }
        }
    }
    if finder.found.len() > LIMIT {
        return Err("聊天图片目录超过 512 个，请指定单个账号目录再搜索。".into());
    }
    if finder.found.is_empty() {
        return Err("常用位置没有找到所选应用的图片目录。可指定聊天文件夹后重新搜索。".into());
    }
    Ok(finder.found)
}

pub(super) fn excluded(path: &Path, options: &Options, source: Source) -> bool {
    match name(path).as_str() {
        "avatar" | "avatars" | "headimage" | "headpic" | "emoji" | "emoticon" | "db_storage"
        | "video" | "videos" => true,
        "thumb" | "thumbs" | "thumbnail" | "thumbnails" => match source {
            Source::Qq => !options.qq_previews,
            _ => !options.wechat_previews,
        },
        _ => false,
    }
}

pub(super) fn classify(
    path: &Path,
    root: &Path,
    source: Source,
    options: &Options,
) -> Option<Source> {
    let is_preview = source == Source::WechatPreview
        || path
            .parent()?
            .ancestors()
            .take_while(|p| *p != root)
            .any(|p| {
                matches!(
                    name(p).as_str(),
                    "thumb" | "thumbs" | "thumbnail" | "thumbnails"
                )
            })
        || path
            .file_stem()?
            .to_string_lossy()
            .to_ascii_lowercase()
            .ends_with("_thumb");
    if !is_preview {
        return Some(source);
    }
    match source {
        Source::Qq if options.qq_previews => Some(Source::QqPreview),
        Source::Wechat | Source::WechatPreview if options.wechat_previews => {
            Some(Source::WechatPreview)
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::t_discovery::{SearchOptions, scan};
    use std::sync::atomic::AtomicBool;

    fn run(options: Options, min: u64) -> (super::super::SearchProgress, Vec<Source>) {
        let sites = locate(&options).unwrap();
        let roots: Vec<_> = sites.keys().cloned().collect();
        let opts = SearchOptions {
            chat: Some(options),
            chat_locations: sites,
            min_bytes: min,
            ..Default::default()
        };
        let (progress, folders, photos) =
            scan(&opts, &roots, &AtomicBool::new(false), |_, _, _| {});
        assert!(folders.iter().all(|folder| folder.source.is_some()));
        assert!(photos.iter().all(|photo| photo.file_type == 1));
        (progress, photos.iter().map(|p| p.source.unwrap()).collect())
    }

    #[test]
    fn chat_images_are_scoped_labeled_and_optional() {
        let tmp = std::env::temp_dir().canonicalize().unwrap();
        let base = tmp.join(format!("photo-fusion-chat-{}", std::process::id()));
        fs::create_dir(&base).unwrap();
        for name in [
            "xwechat_files/me/msg/file/2026-01/photo.JPG",
            "xwechat_files/me/msg/attach/id/2026-01/Img/private.dat",
            "xwechat_files/me/msg/attach/id/2026-01/Img/extra.webp",
            "xwechat_files/me/cache/2026-01/Message/id/Thumb/s.jpg",
            "xwechat_files/me/cache/2026-01/Other/avatar.png",
            "xwechat_files/me/db_storage/no.jpg",
            "WeChat Files/two/FileStorage/Image/2020-12/legacy.png",
            "WeChat Files/two/FileStorage/MsgAttach/user/Image/a.dat",
            "Tencent Files/123/nt_qq/nt_data/Pic/2026-01/Ori/one.png",
            "Tencent Files/123/nt_qq/nt_data/Pic/2026-01/Thumb/duplicate.png",
            "Tencent Files/123/nt_qq/nt_data/Pic/2026-01/Ori/ignore.mp4",
            "Tencent Files/123/nt_qq/nt_data/File/doc.txt",
            "Tencent Files/123/nt_qq/nt_data/File/raw.dng",
            "Tencent Files/456/Image/Group/older.gif",
            "Tencent Files/456/Image/Avatar/reject.jpg",
            "Tencent Files/456/FileRecv/保存.jpeg",
            "private/not-a-chat.png",
        ] {
            let p = base.join(name);
            fs::create_dir_all(p.parent().unwrap()).unwrap();
            fs::write(p, b"test").unwrap();
        }
        let mut opt = Options {
            wechat: true,
            qq: true,
            wechat_previews: true,
            qq_previews: false,
            extra: Some(base.to_string_lossy().into_owned()),
        };
        let (p, labels) = run(opt.clone(), 0);
        assert_eq!(
            (
                p.matched,
                p.chat_counts.wechat,
                p.chat_counts.qq,
                p.chat_counts.previews,
                p.chat_counts.dat
            ),
            (7, 4, 3, 1, 2)
        );
        assert!(labels.contains(&Source::WechatPreview));
        assert!(!labels.contains(&Source::QqPreview));
        assert_eq!(run(opt.clone(), 5).0.matched, 0);
        opt.wechat = false;
        opt.qq_previews = true;
        let (p, labels) = run(opt.clone(), 0);
        assert_eq!(
            (
                p.matched,
                p.chat_counts.wechat,
                p.chat_counts.previews,
                p.chat_counts.dat
            ),
            (4, 0, 1, 0)
        );
        assert!(labels.contains(&Source::QqPreview));
        opt.qq = false;
        assert!(locate(&opt).is_err());
        opt.wechat = true;
        opt.wechat_previews = false;
        opt.extra = Some(base.join("xwechat_files").to_string_lossy().into_owned());
        assert_eq!(run(opt.clone(), 0).0.matched, 2);
        opt.extra = Some(base.join("private").to_string_lossy().into_owned());
        assert!(locate(&opt).is_err());
        assert_eq!(base.canonicalize().unwrap().parent(), Some(tmp.as_path()));
        assert_eq!(
            fs::read(base.join("private/not-a-chat.png")).unwrap(),
            b"test"
        );
        fs::remove_dir_all(base).unwrap();
    }
}

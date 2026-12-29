//! Optional local models. The CLIP B/32 index belongs to English, similar
//! images and Taiyi. Never compare a B/16 query against those embeddings.
use crate::{
    t_config,
    t_sqlite::{self, AFile},
};
use image::DynamicImage;
use ort::{session::Session, value::Value};
use rusqlite::{Connection, params};
use serde_json::{Value as Json, json};
use std::{
    path::{Path, PathBuf},
    sync::{
        LazyLock, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use tokenizers::Tokenizer;

#[path = "t_offline_ocr.rs"]
mod ocr;
type Result<T> = std::result::Result<T, String>;
const CN: &str = "cnclip";
const LIGHT: &str = "taiyi";
const OCR: &str = "ocr";
const SCHEMA: &str = include_str!("offline_ai.sql");
pub(crate) fn root() -> Result<PathBuf> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    Ok(exe
        .parent()
        .ok_or("应用目录不可用")?
        .join("models/offline-v1"))
}
fn installed(name: &str) -> bool {
    root().is_ok_and(|p| p.join(name).join("ready.json").is_file())
}
pub(crate) fn checked(dir: &Path, name: &str) -> Result<PathBuf> {
    use sha2::{Digest, Sha256};
    let data = std::fs::read(dir.join("ready.json")).map_err(|_| "找不到本地模型清单")?;
    let record: Json = serde_json::from_slice(&data).map_err(|_| "模型清单无效")?;
    let path = dir.join(name);
    let mut src = std::fs::File::open(&path).map_err(|_| format!("缺少模型文件 {name}"))?;
    let mut sha = Sha256::new();
    std::io::copy(&mut src, &mut sha).map_err(|e| e.to_string())?;
    if record[name].as_str() != Some(format!("{:x}", sha.finalize()).as_str()) {
        return Err(format!("模型文件校验失败 {name}"));
    }
    Ok(path)
}
const GPU_BUILD: bool = cfg!(all(windows, feature = "offline-directml"));
fn gpu_path() -> Result<PathBuf> {
    Ok(t_config::get_app_data_dir()?.join("offline-directml-v1"))
}
fn gpu_requested() -> bool {
    GPU_BUILD && gpu_path().is_ok_and(|p| p.is_file())
}
// A successful call alone is insufficient. Some drivers report success but
// return the first embedding again for every subsequent image.
#[cfg(any(test, all(windows, feature = "offline-directml")))]
fn agrees(reference: &[f32], actual: &[f32]) -> bool {
    if reference.len() != 512 || reference.len() != actual.len() {
        return false;
    }
    let norm = reference.iter().map(|x| x * x).sum::<f32>();
    let error = reference
        .iter()
        .zip(actual)
        .map(|(a, b)| (a - b).powi(2))
        .sum::<f32>();
    norm.is_finite() && norm > 1e-10 && error.is_finite() && error <= norm * 0.0001
}
#[cfg(all(windows, feature = "offline-directml"))]
fn check_device(cpu: &mut Session, device: &mut Session) -> Result<()> {
    let black = DynamicImage::new_rgb8(224, 224);
    let pattern = DynamicImage::ImageRgb8(image::RgbImage::from_fn(224, 224, |x, y| {
        image::Rgb([
            x as u8,
            y as u8,
            if (x / 32 + y / 32) % 2 == 0 { 255 } else { 0 },
        ])
    }));
    let a = visual(cpu, &black)?;
    let b = visual(cpu, &pattern)?;
    if agrees(&a, &b) {
        return Err("测试图特征异常".into());
    }
    for (image, expected) in [(&black, &a), (&pattern, &b), (&black, &a)] {
        if !agrees(expected, &visual(device, image)?) {
            return Err("显卡与 CPU 检索结果不一致".into());
        }
    }
    Ok(())
}
fn session(dir: &Path, name: &str) -> Result<Session> {
    let path = checked(dir, name)?;
    #[cfg(all(windows, feature = "offline-directml"))]
    if name == "vision.onnx" && gpu_requested() {
        use ort::execution_providers::directml::DirectMLExecutionProvider;
        let session = (|| -> ort::Result<Session> {
            Session::builder()?
                .with_optimization_level(ort::session::builder::GraphOptimizationLevel::Level1)?
                .with_memory_pattern(false)?
                .with_parallel_execution(false)?
                .with_execution_providers([DirectMLExecutionProvider::default()
                    .build()
                    .error_on_failure()])?
                .commit_from_file(&path)
        })();
        if let Ok(mut s) = session {
            let mut cpu = crate::t_ai::AiEngine::load_session(&path, name)?;
            if check_device(&mut cpu, &mut s).is_ok() {
                update(|p| p.gpu = true);
                return Ok(s);
            }
            update(|p| p.gpu_fallback = true);
            return Ok(cpu);
        }
        update(|p| p.gpu_fallback = true);
    }
    crate::t_ai::AiEngine::load_session(&path, name)
}
fn extract(x: &[f32]) -> Result<Vec<f32>> {
    if x.len() != 512
        || x.iter().any(|v| !v.is_finite())
        || x.iter().map(|v| v * v).sum::<f32>() < 1e-10
    {
        return Err("模型向量无效".into());
    }
    Ok(x.to_vec())
}
struct Chinese {
    kind: String,
    enc: Session,
    tok: Tokenizer,
}
impl Chinese {
    fn new(dir: &Path, kind: &str) -> Result<Self> {
        Ok(Self {
            kind: kind.into(),
            enc: session(dir, "text.onnx")?,
            tok: Tokenizer::from_file(checked(dir, "tokenizer.json")?)
                .map_err(|e| e.to_string())?,
        })
    }
    fn run(&mut self, text: &str) -> Result<Vec<f32>> {
        let encoding = self.tok.encode(text, true).map_err(|e| e.to_string())?;
        let ids: Vec<i64> = encoding.get_ids().iter().map(|&n| n as i64).collect();
        let value = Value::from_array(([1, ids.len()], ids)).map_err(|e| e.to_string())?;
        let output = self
            .enc
            .run(ort::inputs![value])
            .map_err(|e| e.to_string())?;
        extract(
            output[0]
                .try_extract_tensor::<f32>()
                .map_err(|e| e.to_string())?
                .1,
        )
    }
}
static TEXT: Mutex<Option<Chinese>> = Mutex::new(None);
fn preference_path() -> Result<PathBuf> {
    Ok(t_config::get_app_data_dir()?.join("offline-search-v1.txt"))
}
fn preference() -> String {
    preference_path()
        .ok()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .filter(|v| matches!(v.as_str(), "auto" | LIGHT | "legacy" | CN))
        .unwrap_or_else(|| "auto".into())
}
pub(crate) fn is_chinese(text: &str) -> bool {
    static HAN: LazyLock<regex::Regex> = LazyLock::new(|| regex::Regex::new(r"\p{Han}").unwrap());
    HAN.is_match(text)
}
fn ocr_term(text: &str) -> Option<&str> {
    ["文字:", "文字：", "ocr:", "OCR:"]
        .iter()
        .find_map(|prefix| text.trim().strip_prefix(prefix))
        .map(str::trim)
}
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Space {
    Base,
    Chinese,
    Printed(String),
}
impl Space {
    pub fn wire(&self) -> Json {
        match self {
            Self::Base => json!("clip32"),
            Self::Chinese => json!("cnclip16"),
            Self::Printed(s) => json!({"ocr":s}),
        }
    }
    pub fn parse(value: &Json) -> Result<Self> {
        if value.is_null() || value == "clip32" {
            return Ok(Self::Base);
        }
        if value == "cnclip16" {
            return Ok(Self::Chinese);
        }
        if let Some(term) = value["ocr"]
            .as_str()
            .filter(|s| !s.trim().is_empty() && s.chars().count() <= 500)
        {
            return Ok(Self::Printed(term.into()));
        }
        Err("无效的检索模型".into())
    }
}
pub(crate) fn printed_query(text: &str) -> bool {
    ocr_term(text).is_some()
}
pub(crate) fn has_chinese(db: &Connection) -> Result<bool> {
    if revision(db)?.is_none() {
        return Ok(false);
    }
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM fusion_local_ai_v1 WHERE vector IS NOT NULL)",
        [],
        |r| r.get(0),
    )
    .map_err(|e| e.to_string())
}
pub(crate) fn special(
    text: &str,
    ready: impl FnOnce() -> Result<bool>,
) -> Result<Option<(Space, Vec<f32>)>> {
    if text.trim().is_empty() || text.chars().count() > 500 {
        return Err("请填写 1 到 500 字的搜索内容".into());
    }
    if let Some(term) = ocr_term(text) {
        if term.is_empty() {
            return Err("请输入图片中的文字".into());
        }
        return Ok(Some((Space::Printed(term.into()), vec![])));
    }
    if !is_chinese(text) {
        return Ok(None);
    }
    let pref = preference();
    let prefer_cn = installed(CN) && (pref == CN || (pref == "auto" && ready()?));
    let kind = match pref.as_str() {
        "legacy" => return Ok(None),
        LIGHT if installed(LIGHT) => LIGHT,
        "auto" | CN if prefer_cn => CN,
        "auto" if installed(LIGHT) => LIGHT,
        _ => return Ok(None),
    };
    let mut slot = TEXT.lock().map_err(|_| "中文模型不可用")?;
    if slot.as_ref().is_none_or(|m| m.kind != kind) {
        *slot = Some(Chinese::new(&root()?.join(kind), kind)?);
    }
    let vector = slot.as_mut().ok_or("缺少文字模型")?.run(text)?;
    Ok(Some((
        if kind == CN {
            Space::Chinese
        } else {
            Space::Base
        },
        vector,
    )))
}

fn visual(model: &mut Session, img: &DynamicImage) -> Result<Vec<f32>> {
    let rgb = img
        .resize_exact(224, 224, image::imageops::FilterType::CatmullRom)
        .to_rgb8();
    let mut x = ndarray::Array4::<f32>::zeros((1, 3, 224, 224));
    for (u, v, p) in rgb.enumerate_pixels() {
        for c in 0..3 {
            x[[0, c, v as usize, u as usize]] = (p[c] as f32 / 255.
                - [0.48145466, 0.4578275, 0.40821073][c])
                / [0.26862954, 0.26130258, 0.27577711][c];
        }
    }
    let value = Value::from_array(x).map_err(|e| e.to_string())?;
    let output = model.run(ort::inputs![value]).map_err(|e| e.to_string())?;
    extract(
        output[0]
            .try_extract_tensor::<f32>()
            .map_err(|e| e.to_string())?
            .1,
    )
}

pub(crate) fn revision(db: &Connection) -> Result<Option<i64>> {
    if !db.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='fusion_local_ai_revision')",[],|r|r.get::<_,bool>(0)).map_err(|e|e.to_string())?{return Ok(None)}
    db.query_row(
        "SELECT revision FROM fusion_local_ai_revision WHERE id=1",
        [],
        |r| r.get(0),
    )
    .map(Some)
    .map_err(|e| e.to_string())
}

#[derive(Default, Clone, serde::Serialize)]
struct Progress {
    gpu: bool,
    gpu_fallback: bool,
    running: bool,
    paused: bool,
    library: String,
    kind: String,
    total: usize,
    finished: usize,
    failed: usize,
    error: String,
}
static JOB: LazyLock<Mutex<Progress>> = LazyLock::new(Default::default);
static STOP: AtomicBool = AtomicBool::new(false);
fn update(f: impl FnOnce(&mut Progress)) {
    if let Ok(mut s) = JOB.lock() {
        f(&mut s)
    }
}
fn pending(db: &Connection, kind: &str, after: i64, limit: i64) -> Result<Vec<i64>> {
    let column = if kind == CN { "c.vector" } else { "c.printed" };
    let mut q=db.prepare(&format!("SELECT a.id FROM afiles a JOIN afolders b ON a.folder_id=b.id
        LEFT JOIN fusion_local_ai_v1 c ON c.file_id=a.id WHERE a.file_type IN (1,3) AND a.id>?1 AND {column} IS NULL
        AND {} ORDER BY a.id LIMIT ?2",AFile::face_scope_sql())).map_err(|e|e.to_string())?;
    let rows = q
        .query_map(params![after, limit], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    rows.collect::<std::result::Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}
#[derive(PartialEq)]
struct Source {
    path: PathBuf,
    size: i64,
    modified: i64,
    orientation: i32,
}
fn source(db: &Connection, id: i64) -> Result<Source> {
    db.query_row(&format!("SELECT b.path,a.name,a.size,a.modified_at,COALESCE(a.e_orientation,1) FROM afiles a JOIN afolders b ON a.folder_id=b.id WHERE a.id=?1 AND a.file_type IN (1,3) AND {}",AFile::face_scope_sql()),[id],|r|{
        Ok(Source{path:Path::new(&r.get::<_,String>(0)?).join(r.get::<_,String>(1)?),size:r.get(2)?,modified:r.get(3)?,orientation:r.get(4)?})
    }).map_err(|_|"照片信息已更新".into())
}
enum Encoder {
    Vision(Session),
    Text(ocr::Reader),
}
fn one(db: &Connection, id: i64, model: &mut Encoder) -> Result<()> {
    let before = source(db, id)?;
    let mut opts = std::fs::OpenOptions::new();
    opts.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        opts.share_mode(1);
    }
    let file = opts.open(&before.path).map_err(|_| "原片无法读取")?;
    let unchanged = || -> Result<bool> {
        let meta = file.metadata().map_err(|_| "读取文件信息失败")?;
        let modified = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|v| v.as_secs() as i64);
        Ok(meta.len() as i64 == before.size && modified == Some(before.modified))
    };
    if !unchanged()? {
        return Err("原片已改变，请刷新图库".into());
    }
    let image = image::ImageReader::new(std::io::BufReader::new(&file))
        .with_guessed_format()
        .map_err(|e| e.to_string())?
        .decode();
    let img = match image {
        Ok(img) => crate::t_image::apply_orientation(img, before.orientation),
        Err(_) if crate::t_image::is_heic_path(&before.path.to_string_lossy()) => {
            let bytes = crate::t_heif::get_heif_preview(
                &before.path.to_string_lossy(),
                before.orientation,
                1600,
            )?
            .ok_or("HEIC 预览不可用")?;
            image::load_from_memory(&bytes).map_err(|_| "无法解码 HEIC 预览")?
        }
        Err(_) => return Err("无法解码原片".into()),
    };
    let (vec, text) = match model {
        Encoder::Vision(s) => (
            Some(
                visual(s, &img)?
                    .iter()
                    .flat_map(|x| x.to_le_bytes())
                    .collect::<Vec<u8>>(),
            ),
            None,
        ),
        Encoder::Text(s) => (None, Some(s.run(&img)?)),
    };
    let tx = db.unchecked_transaction().map_err(|e| e.to_string())?;
    if !unchanged()? || source(&tx, id)? != before {
        return Err("文件变化，请重试".into());
    }
    tx.execute("INSERT INTO fusion_local_ai_v1(file_id,vector,printed) VALUES(?1,?2,?3)
       ON CONFLICT(file_id) DO UPDATE SET vector=coalesce(excluded.vector,vector),printed=coalesce(excluded.printed,printed)",
       params![id,vec,text]).map_err(|e|e.to_string())?;
    tx.commit().map_err(|e| e.to_string())
}

fn run(library: &str, kind: &str) -> Result<()> {
    let db = t_sqlite::open_conn()?;
    let path = crate::t_storage::get_library_db_path(library)?;
    if std::fs::canonicalize(db.path().ok_or("图库已变化")?).map_err(|e| e.to_string())?
        != std::fs::canonicalize(&path).map_err(|e| e.to_string())?
    {
        return Err("图库已变化".into());
    }

    db.execute_batch(SCHEMA).map_err(|e| e.to_string())?;
    let total = pending(&db, kind, 0, -1)?.len();
    update(|s| s.total = total);
    if total == 0 {
        return Ok(());
    }
    let dir = root()?.join(kind);
    let mut model = if kind == CN {
        Encoder::Vision(session(&dir, "vision.onnx")?)
    } else {
        Encoder::Text(ocr::Reader::new(&dir)?)
    };
    let mut cursor = 0;
    loop {
        let page = pending(&db, kind, cursor, 32)?;
        if page.is_empty() {
            break;
        }
        for id in page {
            if STOP.load(Ordering::Acquire) || t_config::current_library_id()? != library {
                update(|s| s.paused = true);
                return Ok(());
            }
            let guard =
                crate::t_file_coord::acquire(Path::new(&path), crate::t_file_coord::Access::Scan)?;
            let result = one(&db, id, &mut model);
            drop(guard);
            update(|s| {
                s.finished += 1;
                if let Err(e) = result {
                    s.failed += 1;
                    s.error = e;
                }
            });
            cursor = id;
            std::thread::sleep(Duration::from_millis(12));
        }
    }
    Ok(())
}
fn start(library: String, kind: String) -> Result<()> {
    if !matches!(kind.as_str(), CN | OCR) || !installed(&kind) {
        return Err("请先准备对应离线模型".into());
    }
    let mut job = JOB.lock().map_err(|_| "索引任务不可用")?;
    if job.running {
        return Err("已有后台索引任务".into());
    }
    STOP.store(false, Ordering::Release);
    *job = Progress {
        running: true,
        kind: kind.clone(),
        library: library.clone(),
        ..Default::default()
    };
    tauri::async_runtime::spawn_blocking(move || {
        let result = std::panic::catch_unwind(|| run(&library, &kind))
            .unwrap_or_else(|_| Err("索引任务异常结束".into()));
        update(|s| {
            s.running = false;
            if let Err(e) = result {
                s.error = e;
            }
        });
    });
    Ok(())
}
#[tauri::command]
pub(crate) async fn offline_ai(action: String, choice: String) -> Result<Json> {
    let library = t_config::current_library_id()?;
    match action.as_str() {
        "start" => start(library.clone(), choice)?,
        "pause" => STOP.store(true, Ordering::Release),
        "select" if matches!(choice.as_str(), "auto" | "legacy" | CN | LIGHT) => {
            if matches!(choice.as_str(), CN | LIGHT) && !installed(&choice) {
                return Err("未安装对应的文字模型".into());
            }
            std::fs::write(preference_path()?, choice).map_err(|e| e.to_string())?;
        }
        "gpu" if GPU_BUILD => {
            let path = gpu_path()?;
            match choice.as_str() {
                "on" => std::fs::write(&path, b"1").map_err(|e| e.to_string())?,
                "off" => {
                    if path.exists() {
                        std::fs::remove_file(&path).map_err(|e| e.to_string())?;
                    }
                }
                _ => return Err("无效的加速选项".into()),
            }
        }
        "status" => {}
        _ => return Err("不支持的模型操作".into()),
    }
    let progress = JOB.lock().map_err(|_| "索引状态不可用")?.clone();
    Ok(
        json!({"library":library,"progress":progress,"preference":preference(),"cnclip":installed(CN),"taiyi":installed(LIGHT),"ocr":installed(OCR),"faces":installed("faces"),"gpuBuild":GPU_BUILD,"gpuRequested":gpu_requested()}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn repeated_or_invalid_device_output_is_rejected() {
        let first = [1.0; 512];
        let second = [-1.0; 512];
        assert!(agrees(&first, &[1.0001; 512]));
        assert!(!agrees(&second, &first));
        assert!(!agrees(&first, &[f32::NAN; 512]));
        assert!(!agrees(&first, &[1.0; 128]));
        assert!(!agrees(&[0.0; 512], &[0.0; 512]));
    }

    #[test]
    fn scope_and_model_routing() {
        for term in ["下雨天", "上海 2026", "火车 at sunset"] {
            assert!(is_chinese(term));
        }
        for term in ["café", "train at sunset", "2026"] {
            assert!(!is_chinese(term));
        }
        assert!(
            special("photo", || panic!("English must not open Chinese index"))
                .unwrap()
                .is_none()
        );
        let (space, vector) = special("文字： 杭州", || panic!("OCR must not load CLIP"))
            .unwrap()
            .unwrap();
        assert!(vector.is_empty());
        assert_eq!(space, Space::Printed("杭州".into()));
        assert_eq!(Space::parse(&space.wire()).unwrap(), space);
        assert!(Space::parse(&json!("bad")).is_err());
        assert!(Space::parse(&json!({"ocr":""})).is_err());
    }

    #[test]
    fn independent_vectors_and_visibility() {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch("CREATE TABLE albums(id INTEGER PRIMARY KEY,path TEXT,file_types INTEGER,small_image_filter INTEGER,excluded_folders TEXT);
            INSERT INTO albums VALUES(1,'.',7,0,'[]');
            CREATE TABLE afolders(id INTEGER PRIMARY KEY,album_id INTEGER,path TEXT,is_excluded_from_search INTEGER);
            INSERT INTO afolders VALUES(1,1,'.',0);
            CREATE TABLE afiles(id INTEGER PRIMARY KEY,folder_id INTEGER,name TEXT,size INTEGER,modified_at INTEGER,width INTEGER,height INTEGER,e_orientation INTEGER,file_type INTEGER,live_photo_video_id INTEGER,embeds BLOB);
            CREATE TABLE fusion_photo_state(file_id INTEGER PRIMARY KEY,hidden INTEGER,trashed INTEGER);
            INSERT INTO afiles VALUES(1,1,'photo.jpg',10,1,200,200,1,1,NULL,zeroblob(2048));").unwrap();
        assert!(!has_chinese(&conn).unwrap());
        conn.execute_batch(SCHEMA).unwrap();
        let bytes = vec![1f32; 512]
            .into_iter()
            .flat_map(|v| v.to_le_bytes())
            .collect::<Vec<u8>>();
        conn.execute(
            "INSERT INTO fusion_local_ai_v1 VALUES(1,?1,'火车过桥')",
            [bytes],
        )
        .unwrap();
        assert!(has_chinese(&conn).unwrap());
        let query = vec![1.; 512];
        let hits = |space: &Space, ids: &[i64]| {
            AFile::rank_space(&conn, &query, None, 0, Some(ids), space)
                .unwrap()
                .len()
        };
        assert_eq!(hits(&Space::Base, &[1]), 0);
        assert_eq!(hits(&Space::Chinese, &[1]), 1);
        assert_eq!(hits(&Space::Printed("过桥".into()), &[1]), 1);
        assert_eq!(hits(&Space::Chinese, &[2]), 0);
        conn.execute_batch("INSERT INTO fusion_photo_state VALUES(1,0,1)")
            .unwrap();
        assert_eq!(hits(&Space::Chinese, &[1]), 0);
        assert_eq!(hits(&Space::Printed("过桥".into()), &[1]), 0);
        conn.execute_batch("DELETE FROM fusion_photo_state;UPDATE afiles SET size=11")
            .unwrap();
        assert_eq!(pending(&conn, CN, 0, 10).unwrap(), vec![1]);
        assert_eq!(pending(&conn, OCR, 0, 10).unwrap(), vec![1]);
    }
}

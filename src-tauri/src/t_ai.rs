/**
 * AI Engine module
 * Handles ONNX Runtime sessions and model inference.
 */
use crate::t_common;
use image::DynamicImage;
use ndarray::{Array, Array4};
use ort::{
    inputs,
    session::{Session, builder::GraphOptimizationLevel},
    value::Value,
};
use serde::Serialize;
use std::{path::{Path, PathBuf}, sync::Mutex};
use tauri::{AppHandle, Manager};
use tokenizers::Tokenizer;

pub struct AiEngine {
    text_model: Option<Session>,
    vision_model: Option<Session>,
    vision_key: Option<String>,
    tokenizer: Option<Tokenizer>,
    text_model_kind: ImageSearchTextModel,
}

pub(crate) const SEARCH_LANGUAGE_UNSUPPORTED: &str = "PF_SEARCH_LANGUAGE_UNSUPPORTED";

impl ImageSearchTextModel {
    /// Keep the existing desktop language policy, using Unicode properties
    /// rather than ASCII ranges (accented Latin and punctuation remain valid).
    pub(crate) fn supports_search_text(self, text: &str) -> bool {
        static NON_LATIN_LETTER: std::sync::LazyLock<regex::Regex> =
            std::sync::LazyLock::new(|| regex::Regex::new(r"[\p{L}&&\P{Script=Latin}]").expect("constant Unicode expression"));
        self == Self::Multilingual || !NON_LATIN_LETTER.is_match(text)
    }
}

const AI_INTRA_THREADS: usize = 2;
type PackFingerprint = (PathBuf, Vec<Option<(u64, u128)>>, bool);
static VALIDATED_PACK: std::sync::LazyLock<Mutex<Option<PackFingerprint>>> = std::sync::LazyLock::new(|| Mutex::new(None));
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ImageSearchTextModel {
    Default,
    Multilingual,
}

impl ImageSearchTextModel {
    pub fn from_i64(value: i64) -> Self {
        match value {
            1 => Self::Multilingual,
            _ => Self::Default,
        }
    }

    pub fn as_i64(self) -> i64 {
        match self {
            Self::Default => 0,
            Self::Multilingual => 1,
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageSearchModelStatus {
    pub active_model: i64,
    pub multilingual_available: bool,
    pub download: crate::t_ai_download::DownloadStatus,
}

#[derive(Debug, Clone)]
struct TextModelPaths {
    model: PathBuf,
    tokenizer: PathBuf,
}

fn restore_interrupted_multilingual_model(model_dir: &Path) {
    let Ok(pack) = crate::t_ai_download::pack() else { return; };
    let Ok(lock) = pack.lock() else { return; };
    let (_sender, cancel) = crate::t_model_download::Cancellation::new();
    if pack.recover(&lock, &cancel).is_err() || model_dir.exists() {
        return;
    }
    let Some(parent) = model_dir.parent() else {
        return;
    };
    let Some(model_name) = model_dir.file_name().and_then(|name| name.to_str()) else {
        return;
    };
    let backup_prefix = format!("{}.backup.", model_name);
    let Ok(entries) = std::fs::read_dir(parent) else {
        return;
    };
    let Some(backup_dir) = entries
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .find(|path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.starts_with(&backup_prefix))
        })
    else {
        return;
    };
    let _ = std::fs::rename(backup_dir, model_dir);
}

impl AiEngine {
    pub fn new() -> Self {
        Self {
            text_model: None,
            vision_model: None,
            vision_key: None,
            tokenizer: None,
            text_model_kind: ImageSearchTextModel::Default,
        }
    }

    pub fn load_models(&mut self, app: &AppHandle) -> Result<(), String> {
        self.load_models_from_directory(&Self::resource_model_dir(app)?)
    }

    pub(crate) fn load_models_from_directory(&mut self, resource_dir: &Path) -> Result<(), String> {
        if self.text_model.is_some() && self.vision_model.is_some() {
            return Ok(());
        }

        println!("Loading AI Models...");

        let vision_model_path = resource_dir.join(t_common::AI_VISION_MODEL);
        // Load Vision Model
        if self.vision_model.is_none() {
            // Bind image vectors to the weights actually loaded, independently
            // of the selectable text encoder. Hash once, never once per photo.
            let mut weights=std::fs::File::open(&vision_model_path).map_err(|e|e.to_string())?;
            let mut digest=blake3::Hasher::new();
            digest.update(b"photo-fusion-clip-image-preprocessing-v1\0");
            std::io::copy(&mut weights,&mut digest).map_err(|e|e.to_string())?;
            let vision_model = Self::load_session(&vision_model_path, "vision")?;
            self.vision_model = Some(vision_model);
            self.vision_key = Some(digest.finalize().to_hex().to_string());
        }

        if self.text_model.is_none() {
            self.replace_text_model(ImageSearchTextModel::Default, &TextModelPaths {
                model:resource_dir.join(t_common::AI_TEXT_MODEL), tokenizer:resource_dir.join(t_common::AI_TOKENIZER),
            })?;
        }

        println!("AI Models Loaded Successfully!");
        Ok(())
    }

    pub(crate) fn active_model(&self)->i64{self.text_model_kind.as_i64()}

    pub(crate) fn vision_model_key(&self)->Option<&str>{self.vision_key.as_deref()}

    pub(crate) fn load_session(path: &Path, model_name: &str) -> Result<Session, String> {
        Session::builder()
            .map_err(|e| e.to_string())?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .map_err(|e| e.to_string())?
            .with_intra_threads(AI_INTRA_THREADS)
            .map_err(|e| e.to_string())?
            .commit_from_file(path)
            .map_err(|e| format!("Failed to load {} model from {:?}: {}", model_name, path, e))
    }

    fn resource_model_dir(app: &AppHandle) -> Result<PathBuf, String> {
        #[cfg(debug_assertions)]
        {
            let manifest_dir = env!("CARGO_MANIFEST_DIR");
            let dev_path = std::path::PathBuf::from(manifest_dir).join("resources/models");
            if dev_path.exists() {
                return Ok(dev_path);
            }
        }

        app.path()
            .resolve("models", tauri::path::BaseDirectory::Resource)
            .map_err(|e| format!("Failed to resolve resource path: {}", e))
    }

    pub(crate) fn scene_model_key(&self, app: &AppHandle) -> Result<String, String> {
        let paths = Self::text_model_paths(app, self.text_model_kind)?;
        self.scene_model_key_from_paths(&paths.model, &paths.tokenizer)
    }

    pub(crate) fn scene_model_key_from_paths(&self, model: &Path, tokenizer: &Path) -> Result<String, String> {
        let mut key = self.text_model_kind.as_i64().to_string();
        for path in [model, tokenizer] {
            let meta = std::fs::metadata(path).map_err(|_| "场景分类使用的本地模型尚未就绪")?;
            let changed = meta.modified().map_err(|e| e.to_string())?.duration_since(std::time::UNIX_EPOCH).map_err(|e| e.to_string())?.as_nanos();
            key.push_str(&format!("|{}:{}:{changed}",path.display(),meta.len()));
        }
        Ok(blake3::hash(key.as_bytes()).to_hex().to_string())
    }

    fn multilingual_model_dir(_app: &AppHandle) -> Result<PathBuf, String> {
        crate::t_config::get_app_data_dir().map(|dir| dir.join("models").join("multilingual"))
    }

    fn text_model_paths(
        app: &AppHandle,
        model: ImageSearchTextModel,
    ) -> Result<TextModelPaths, String> {
        let model_dir = match model {
            ImageSearchTextModel::Default => Self::resource_model_dir(app)?,
            ImageSearchTextModel::Multilingual => Self::multilingual_model_dir(app)?,
        };

        Ok(TextModelPaths {
            model: model_dir.join(t_common::AI_TEXT_MODEL),
            tokenizer: model_dir.join(t_common::AI_TOKENIZER),
        })
    }

    pub fn is_multilingual_model_available(app: &AppHandle) -> bool {
        Self::text_model_paths(app, ImageSearchTextModel::Multilingual)
            .map(|paths| {
                let Some(model_dir) = paths.model.parent() else { return false; };
                restore_interrupted_multilingual_model(model_dir);
                let fingerprint = [paths.model.clone(), paths.tokenizer.clone(), model_dir.join("installed.json")].iter().map(|path| {
                    std::fs::metadata(path).ok().and_then(|m| m.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok().map(|time| (m.len(),time.as_nanos()))))
                }).collect::<Vec<_>>();
                if fingerprint[..2].iter().any(|value| value.is_none_or(|(size,_)| size == 0)) { return false; }
                let Ok(mut memo) = VALIDATED_PACK.lock() else { return false; };
                if let Some((directory, previous, valid)) = memo.as_ref() {
                    if directory == model_dir && previous == &fingerprint { return *valid; }
                }
                let valid = crate::t_ai_download::verify_receipt(model_dir).and_then(|_| Self::validate_text_pack(app,model_dir)).is_ok();
                *memo = Some((model_dir.to_owned(),fingerprint,valid));
                valid
            })
            .unwrap_or(false)
    }

    pub fn model_status(&self, app: &AppHandle) -> ImageSearchModelStatus {
        let available = Self::is_multilingual_model_available(app);
        let mut download = crate::t_ai_download::status().unwrap_or_default();
        if !available && download.state == "complete" {
            download.state = "failed".into();
            download.error = Some("已安装的多语言模型校验未通过，请重新安装；当前可用模型仍保留".into());
        }
        ImageSearchModelStatus {
            active_model: self.text_model_kind.as_i64(),
            multilingual_available: available,
            download,
        }
    }

    pub(crate) fn validate_text_pack(app:&AppHandle, directory:&Path) -> Result<(),String> {
        Self::validate_text_pack_with_vision(&Self::resource_model_dir(app)?.join(t_common::AI_VISION_MODEL), directory)
    }

    fn validate_text_pack_with_vision(vision:&Path, directory:&Path) -> Result<(),String> {
        // Validate in a separate temporary engine. A bad new text pack must
        // neither unload the working engine nor alter the vision embeddings.
        let mut probe = Self::new();
        probe.vision_model = Some(Self::load_session(vision, "vision")?);
        probe.replace_text_model(ImageSearchTextModel::Multilingual, &TextModelPaths {
            model:directory.join(t_common::AI_TEXT_MODEL), tokenizer:directory.join(t_common::AI_TOKENIZER),
        })
    }

    pub fn set_text_model(
        &mut self,
        app: &AppHandle,
        model: ImageSearchTextModel,
    ) -> Result<(), String> {
        if self.text_model.is_some() && self.text_model_kind == model {
            return Ok(());
        }

        let paths = Self::text_model_paths(app, model)?;
        let _pack_lock = if model == ImageSearchTextModel::Multilingual {
            if let Some(model_dir) = paths.model.parent() {
                restore_interrupted_multilingual_model(model_dir);
            }
            let pack = crate::t_ai_download::pack()?;
            let lock = pack.lock()?;
            let (_sender,cancel) = crate::t_model_download::Cancellation::new();
            pack.recover(&lock,&cancel)?;
            crate::t_ai_download::verify_receipt(paths.model.parent().ok_or("模型目录无效")?)?;
            Some(lock)
        } else { None };
        self.replace_text_model(model,&paths)
    }

    fn replace_text_model(&mut self, model:ImageSearchTextModel, paths:&TextModelPaths) -> Result<(),String> {
        if !paths.model.exists() || !paths.tokenizer.exists() {
            return Err(format!(
                "Image search model files are missing for {:?}",
                model
            ));
        }

        let tokenizer = Tokenizer::from_file(&paths.tokenizer)
            .map_err(|e| format!("Failed to load tokenizer from {:?}: {}", paths.tokenizer, e))?;
        let text_model = Self::load_session(&paths.model, "text")?;

        let previous_text_model = self.text_model.take();
        let previous_tokenizer = self.tokenizer.take();
        let previous_model_kind = self.text_model_kind;
        self.tokenizer = Some(tokenizer);
        self.text_model = Some(text_model);
        self.text_model_kind = model;
        if let Err(error) = self.ensure_embedding_dimensions_match() {
            self.text_model = previous_text_model;
            self.tokenizer = previous_tokenizer;
            self.text_model_kind = previous_model_kind;
            return Err(error);
        }
        Ok(())
    }

    fn ensure_embedding_dimensions_match(&mut self) -> Result<(), String> {
        if self.vision_model.is_none() {
            return Ok(());
        }
        let text_dim = self.encode_text("__lap_embedding_probe__")?.len();
        let vision_dim = self.run_vision_model(Array::zeros((1, 3, 224, 224)))?.len();
        if text_dim != vision_dim {
            return Err(format!(
                "Image search model is incompatible with the bundled vision model (text dimension {}, vision dimension {}). Please select or download a compatible model.",
                text_dim, vision_dim
            ));
        }
        Ok(())
    }

    pub fn is_loaded(&self) -> bool {
        self.text_model.is_some() && self.vision_model.is_some() && self.tokenizer.is_some()
    }

    pub(crate) fn supports_search_text(&self, text: &str) -> Result<bool, String> {
        if !self.is_loaded() { return Err("AI models not loaded".into()); }
        Ok(self.text_model_kind.supports_search_text(text))
    }

    pub(crate) fn encode_search_text(&mut self, text: &str) -> Result<Vec<f32>, String> {
        if !self.supports_search_text(text)? { return Err(SEARCH_LANGUAGE_UNSUPPORTED.into()); }
        self.encode_text(text)
    }

    pub(crate) fn shared_search_text(&mut self, text: &str) -> Result<serde_json::Value, String> {
        if text.trim().is_empty() || text.chars().count() > 500 { return Err("请填写 1 至 500 字的搜索内容".into()); }
        if !self.supports_search_text(text)? {
            return Ok(serde_json::json!({"supported":false,"reason":"unsupported_language","active_model":self.text_model_kind.as_i64()}));
        }
        let embedding = self.encode_search_text(text)?;
        if embedding.is_empty() || embedding.len()>4096 || embedding.iter().any(|v|!v.is_finite()) { return Err("本机模型返回了无效向量".into()); }
        Ok(serde_json::json!({"supported":true,"active_model":self.text_model_kind.as_i64(),"embedding":embedding}))
    }

    pub fn encode_text(&mut self, text: &str) -> Result<Vec<f32>, String> {
        if !self.is_loaded() {
            return Err("AI models not loaded".to_string());
        }

        let tokenizer = self.tokenizer.as_ref().unwrap();
        let encoding = tokenizer
            .encode(text, true)
            .map_err(|e| format!("Tokenization error: {}", e))?;

        let input_ids = encoding.get_ids();
        let attention_mask = encoding.get_attention_mask();

        let input_ids_array = Array::from_shape_vec(
            (1, input_ids.len()),
            input_ids.iter().map(|&x| x as i64).collect(),
        )
        .map_err(|e| e.to_string())?;

        let input_ids_value = Value::from_array(input_ids_array).map_err(|e| e.to_string())?;
        let attention_mask_array = Array::from_shape_vec(
            (1, attention_mask.len()),
            attention_mask.iter().map(|&x| x as i64).collect(),
        )
        .map_err(|e| e.to_string())?;
        let attention_mask_value =
            Value::from_array(attention_mask_array).map_err(|e| e.to_string())?;

        let uses_attention_mask = self
            .text_model
            .as_ref()
            .unwrap()
            .inputs
            .iter()
            .any(|input| input.name == "attention_mask");

        let outputs = if uses_attention_mask {
            self.text_model.as_mut().unwrap().run(inputs![
                "input_ids" => input_ids_value,
                "attention_mask" => attention_mask_value,
            ])
        } else {
            self.text_model.as_mut().unwrap().run(inputs![
                "input_ids" => input_ids_value,
            ])
        }
        .map_err(|e| format!("Inference error: {}", e))?;

        let (embedding, first_token_only) = if let Some(vals) = outputs.get("pooler_output") {
            (vals, false)
        } else if let Some(vals) = outputs.get("text_embeds") {
            (vals, false)
        } else if let Some(vals) = outputs.get("last_hidden_state") {
            (vals, true)
        } else {
            (&outputs[0], true)
        };

        Self::extract_text_embedding(embedding, first_token_only)
    }

    fn extract_text_embedding(
        embedding: &ort::value::DynValue,
        first_token_only: bool,
    ) -> Result<Vec<f32>, String> {
        let (shape, embedding_data) = embedding
            .try_extract_tensor::<f32>()
            .map_err(|e| format!("Failed to extract tensor: {}", e))?;

        if first_token_only && shape.len() >= 3 {
            let hidden_size = shape
                .last()
                .copied()
                .filter(|dim| *dim > 0)
                .ok_or_else(|| format!("Invalid text embedding shape: {}", shape))?
                as usize;
            if embedding_data.len() < hidden_size {
                return Err(format!(
                    "Text embedding data is shorter than shape {}",
                    shape
                ));
            }
            return Ok(embedding_data[..hidden_size].to_vec());
        }

        Ok(embedding_data.to_vec())
    }

    pub fn encode_image(&mut self, image_path: &str) -> Result<Vec<f32>, String> {
        if !self.is_loaded() {
            return Err("AI models not loaded".to_string());
        }

        let image_input = self.preprocess_image(image_path)?;
        self.run_vision_model(image_input)
    }

    pub fn encode_image_from_bytes(&mut self, image_bytes: &[u8]) -> Result<Vec<f32>, String> {
        if !self.is_loaded() {
            return Err("AI models not loaded".to_string());
        }

        let img = image::load_from_memory(image_bytes)
            .map_err(|e| format!("Failed to load image from memory: {}", e))?;
        let image_input = self.preprocess_dynamic_image(img)?;

        self.run_vision_model(image_input)
    }

    fn run_vision_model(&mut self, image_input: Array4<f32>) -> Result<Vec<f32>, String> {
        let image_input_value = Value::from_array(image_input).map_err(|e| e.to_string())?;

        let outputs = self
            .vision_model
            .as_mut()
            .unwrap()
            .run(inputs![
                "pixel_values" => image_input_value,
            ])
            .map_err(|e| format!("Inference error: {}", e))?;

        let embedding = if let Some(vals) = outputs.get("pooler_output") {
            vals
        } else if let Some(vals) = outputs.get("image_embeds") {
            vals
        } else {
            &outputs[0]
        };

        let (_, embedding_data) = embedding
            .try_extract_tensor::<f32>()
            .map_err(|e| format!("Failed to extract tensor: {}", e))?;

        Ok(embedding_data.to_vec())
    }

    fn preprocess_image(&self, path: &str) -> Result<Array4<f32>, String> {
        let img = image::open(path).map_err(|e| format!("Failed to open image: {}", e))?;
        self.preprocess_dynamic_image(img)
    }

    fn preprocess_dynamic_image(&self, img: DynamicImage) -> Result<Array4<f32>, String> {
        // resize to 224x224
        let img = img.resize_exact(224, 224, image::imageops::FilterType::Triangle);
        let rgb_img = img.to_rgb8();

        // Normalize
        let mean = [0.48145466, 0.4578275, 0.40821073];
        let std = [0.26862954, 0.26130258, 0.27577711];

        let mut array = Array::zeros((1, 3, 224, 224));

        for (x, y, pixel) in rgb_img.enumerate_pixels() {
            let r = (pixel[0] as f32 / 255.0 - mean[0]) / std[0];
            let g = (pixel[1] as f32 / 255.0 - mean[1]) / std[1];
            let b = (pixel[2] as f32 / 255.0 - mean[2]) / std[2];

            array[[0, 0, y as usize, x as usize]] = r;
            array[[0, 1, y as usize, x as usize]] = g;
            array[[0, 2, y as usize, x as usize]] = b;
        }

        Ok(array)
    }
}

pub struct AiState(pub Mutex<AiEngine>);

pub async fn download_multilingual_text_model(app: AppHandle) -> Result<(), String> {
    crate::t_ai_download::download(app).await
}

pub async fn cancel_multilingual_text_model_download(app: AppHandle) -> Result<(), String> {
    crate::t_ai_download::pause(app).await
}

#[cfg(test)]
mod model_recovery_tests {
    use super::*;
    use sha2::{Digest,Sha256};
    use serde_json::json;

    fn hash(path:&Path) -> String {
        let mut file=std::fs::File::open(path).unwrap();let mut digest=Sha256::new();
        std::io::copy(&mut file,&mut digest).unwrap();format!("{:x}",digest.finalize())
    }
    fn vector_hash(vector:&[f32]) -> String {
        let mut digest=Sha256::new();for value in vector {digest.update(value.to_le_bytes());}format!("{:x}",digest.finalize())
    }
    fn paths(directory:&Path) -> TextModelPaths {
        TextModelPaths {model:directory.join(t_common::AI_TEXT_MODEL),tokenizer:directory.join(t_common::AI_TOKENIZER)}
    }

    #[test]
    fn search_language_policy_matches_loaded_model_and_unicode_letters() {
        for text in ["a red boat", "café à vélo", "Straße", "é e\u{301}", "123-✨/2026"] {
            assert!(ImageSearchTextModel::Default.supports_search_text(text),"{text}");
        }
        for text in ["中国", "cat 中", "日本語", "한국어", "кошка", "Αθήνα", "العربية", "\u{10400}"] {
            assert!(!ImageSearchTextModel::Default.supports_search_text(text),"{text}");
            assert!(ImageSearchTextModel::Multilingual.supports_search_text(text),"{text}");
        }
        assert!(AiEngine::new().shared_search_text("中国").is_err(),"Missing engine is distinct from unsupported language");
    }

    #[test]
    #[ignore = "Requires explicit generated work manifest and the unchanged official multilingual pack"]
    fn shared_model_real_pack_and_rollback() {
        let started=std::time::Instant::now();
        let manifest=std::env::var("FUSION_MODEL_FIXTURE").expect("explicit work manifest required");
        let spec:serde_json::Value=serde_json::from_slice(&std::fs::read(manifest).unwrap()).unwrap();
        let work=PathBuf::from(spec["work"].as_str().unwrap()).canonicalize().unwrap();
        assert_eq!(std::fs::read_to_string(work.join(".model-fixture")).unwrap(),"generated-photo-fusion-model-qa");
        let resources=PathBuf::from(spec["resources"].as_str().unwrap());
        let original_hashes=[t_common::AI_TEXT_MODEL,t_common::AI_TOKENIZER,t_common::AI_VISION_MODEL].map(|name|hash(&resources.join(name)));
        let source=PathBuf::from(spec["cache"].as_str().unwrap());
        let pack=crate::t_model_pack::Pack::new(work.join("models"));
        std::fs::create_dir_all(pack.cache()).unwrap();
        let artifacts=crate::t_ai_download::artifacts();
        let mut downloaded=Vec::new();
        for artifact in &artifacts {
            let from=artifact.paths(&source).unwrap().1;let to=artifact.paths(&pack.cache()).unwrap().1;
            if !to.exists() {std::fs::hard_link(&from,&to).or_else(|_|std::fs::copy(&from,&to).map(|_|())).unwrap();}
            downloaded.push(to);
        }
        let (_sender,cancel)=crate::t_model_download::Cancellation::new();let lock=pack.lock().unwrap();
        let vision=resources.join(t_common::AI_VISION_MODEL);
        pack.install(&lock,&artifacts,&downloaded,&cancel,|path|AiEngine::validate_text_pack_with_vision(&vision,path),||Ok(())).unwrap();
        pack.receipt().unwrap().verify(&pack.directory(),&cancel).unwrap();
        let mut engine=AiEngine::new();engine.load_models_from_directory(&resources).unwrap();
        assert_eq!(engine.shared_search_text("一张红色的照片").unwrap()["reason"],"unsupported_language");
        assert_eq!(engine.encode_search_text("一张红色的照片").unwrap_err(),SEARCH_LANGUAGE_UNSUPPORTED);
        let english=engine.encode_text("a red photograph").unwrap();
        let mut encoded=std::io::Cursor::new(Vec::new());
        image::DynamicImage::ImageRgb8(image::RgbImage::from_pixel(256,256,image::Rgb([220,40,15])))
            .write_to(&mut encoded,image::ImageFormat::Png).unwrap();
        let before=engine.encode_image_from_bytes(encoded.get_ref()).unwrap();
        engine.replace_text_model(ImageSearchTextModel::Multilingual,&paths(&pack.directory())).unwrap();
        let chinese=engine.encode_text("一张红色的照片").unwrap();
        let supported=engine.shared_search_text("一张红色的照片").unwrap();
        assert_eq!(supported["supported"],true);assert_eq!(supported["active_model"],1);
        assert_eq!(serde_json::from_value::<Vec<f32>>(supported["embedding"].clone()).unwrap(),chinese);
        assert_eq!(chinese.len(),before.len());assert!(chinese.iter().all(|x|x.is_finite()));
        assert_eq!(engine.encode_image_from_bytes(encoded.get_ref()).unwrap(),before);
        let installed_hashes=[t_common::AI_TEXT_MODEL,t_common::AI_TOKENIZER,"installed.json"].map(|name|hash(&pack.directory().join(name)));

        // A valid ONNX vision file in a text slot is a semantically invalid
        // pack even though its byte hash matches its own manifest.
        let bad=work.join("wrong-role");std::fs::create_dir_all(&bad).unwrap();
        std::fs::copy(&vision,bad.join(t_common::AI_TEXT_MODEL)).unwrap();
        std::fs::copy(pack.directory().join(t_common::AI_TOKENIZER),bad.join(t_common::AI_TOKENIZER)).unwrap();
        let bad_artifacts=artifacts.iter().map(|a|crate::t_model_download::Artifact {
            sha256:hash(&bad.join(&a.name)),size:Some(std::fs::metadata(bad.join(&a.name)).unwrap().len()),..a.clone()
        }).collect::<Vec<_>>();
        let bad_paths=bad_artifacts.iter().map(|a| {let to=a.paths(&pack.cache()).unwrap().1;if !to.exists(){std::fs::copy(bad.join(&a.name),&to).unwrap();}to}).collect::<Vec<_>>();
        assert!(pack.install(&lock,&bad_artifacts,&bad_paths,&cancel,|path|AiEngine::validate_text_pack_with_vision(&vision,path),||Ok(())).is_err());
        assert_eq!([t_common::AI_TEXT_MODEL,t_common::AI_TOKENIZER,"installed.json"].map(|name|hash(&pack.directory().join(name))),installed_hashes);
        assert!(engine.replace_text_model(ImageSearchTextModel::Multilingual,&paths(&bad)).is_err());
        assert_eq!(engine.text_model_kind,ImageSearchTextModel::Multilingual);
        assert_eq!(engine.encode_text("一张红色的照片").unwrap(),chinese);
        assert_eq!(engine.encode_image_from_bytes(encoded.get_ref()).unwrap(),before);
        engine.replace_text_model(ImageSearchTextModel::Default,&paths(&resources)).unwrap();
        assert_eq!(engine.shared_search_text("一张红色的照片").unwrap()["reason"],"unsupported_language");
        assert_eq!(engine.encode_text("a red photograph").unwrap(),english);
        assert_eq!(engine.encode_image_from_bytes(encoded.get_ref()).unwrap(),before);
        assert_eq!([t_common::AI_TEXT_MODEL,t_common::AI_TOKENIZER,t_common::AI_VISION_MODEL].map(|name|hash(&resources.join(name))),original_hashes);
        let report=json!({"passed":true,"actualOfficialOnnxCompatibility":true,"defaultMultilingualDefaultSwitch":true,"wrongRoleOnnxRejectedBeforeInstall":true,"failedSwitchRestoresTokenizerSessionAndKind":true,"installedFilesUnchangedAfterRejection":true,"sourceResourceHashesUnchanged":true,"visionVectorBytesUnchanged":true,"dimensions":before.len(),"visionVectorSha256":vector_hash(&before),"englishTextSha256":vector_hash(&english),"chineseTextSha256":vector_hash(&chinese),"elapsedSeconds":started.elapsed().as_secs_f64(),"scope":"Actual production AiEngine replacement/load/compatibility and Pack transaction with real official ONNX artifacts and generated raster; explicit paths under work. No AppHandle IPC, native GUI, main personal model settings, catalog, or semantic relevance/scale claim."});
        std::fs::write(work.join("native-model-report.json"),serde_json::to_vec_pretty(&report).unwrap()).unwrap();
        println!("PASS actual default/multilingual/default ONNX switch, bad-role rejection, rollback and unchanged vision vectors");
    }
}

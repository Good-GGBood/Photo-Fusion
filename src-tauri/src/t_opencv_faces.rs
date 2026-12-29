//! YuNet 2023mar detection and SFace 2021dec recognition via ONNX Runtime.
//! See OpenCV FaceDetectorYN and FaceRecognizerSF for the tensor conventions.
use super::{FaceBox, FaceData, FaceEngine};
use image::{DynamicImage, imageops::FilterType};
use ort::{session::Session, value::Value};
use std::path::Path;

type Result<T> = std::result::Result<T, String>;
pub(super) struct Models {
    det: Session,
    rec: Session,
}
impl Models {
    pub(super) fn open(dir: &Path) -> Result<Self> {
        let load = |name| {
            crate::t_ai::AiEngine::load_session(&crate::t_offline_ai::checked(dir, name)?, name)
        };
        Ok(Self {
            det: load("yunet.onnx")?,
            rec: load("sface.onnx")?,
        })
    }
    fn detect(&mut self, img: &DynamicImage) -> Result<Vec<FaceBox>> {
        let (width, height) = (img.width() as f32, img.height() as f32);
        let scale = 640. / width.max(height);
        let rgb = img.resize(640, 640, FilterType::Triangle).to_rgb8();
        let mut x = ndarray::Array4::<f32>::zeros((1, 3, 640, 640));
        for (u, v, p) in rgb.enumerate_pixels() {
            for c in 0..3 {
                x[[0, c, v as usize, u as usize]] = p[2 - c] as f32;
            }
        }
        let value = Value::from_array(x).map_err(|e| e.to_string())?;
        let out = self
            .det
            .run(ort::inputs![value])
            .map_err(|e| e.to_string())?;
        let mut boxes = vec![];
        for stride in [8usize, 16, 32] {
            let side = 640 / stride;
            let get = |name: &str, cols: usize| -> Result<&[f32]> {
                let key = format!("{name}_{stride}");
                let tensor = out.get(key.as_str()).ok_or("YuNet 输出缺失")?;
                let data = tensor
                    .try_extract_tensor::<f32>()
                    .map_err(|e| e.to_string())?
                    .1;
                if data.len() != side * side * cols {
                    return Err("YuNet 输出尺寸异常".into());
                }
                Ok(data)
            };
            let (cls, obj, rect, kps) = (
                get("cls", 1)?,
                get("obj", 1)?,
                get("bbox", 4)?,
                get("kps", 10)?,
            );
            let unit = stride as f32 / scale;
            for i in 0..side * side {
                let score = (cls[i].clamp(0., 1.) * obj[i].clamp(0., 1.)).sqrt();
                if !score.is_finite() || score < 0.8 {
                    continue;
                }
                let (col, row) = ((i % side) as f32, (i / side) as f32);
                let (cx, cy) = ((col + rect[i * 4]) * unit, (row + rect[i * 4 + 1]) * unit);
                let (rx, ry) = (
                    rect[i * 4 + 2].exp() * unit * 0.5,
                    rect[i * 4 + 3].exp() * unit * 0.5,
                );
                let (x, y) = ((cx - rx).max(0.), (cy - ry).max(0.));
                let (w, h) = ((cx + rx).min(width) - x, (cy + ry).min(height) - y);
                if w < 16. || h < 16. {
                    continue;
                }
                let points = (0..5)
                    .map(|j| {
                        (
                            (col + kps[i * 10 + j * 2]) * unit,
                            (row + kps[i * 10 + j * 2 + 1]) * unit,
                        )
                    })
                    .collect();
                boxes.push(FaceBox {
                    x,
                    y,
                    width: w,
                    height: h,
                    confidence: score,
                    landmarks: Some(points),
                });
            }
        }
        Ok(boxes)
    }
    fn encode(&mut self, img: &image::RgbImage, pts: &[(f32, f32)]) -> Result<Vec<f32>> {
        // Least-squares inverse similarity transform from aligned 112px
        // coordinates to original pixels, without a reflection.
        let target = [
            (38.2946f32, 51.6963f32),
            (73.5318, 51.5014),
            (56.0252, 71.7366),
            (41.5493, 92.3655),
            (70.7299, 92.2041),
        ];
        if pts.len() != 5 || pts.iter().any(|(x, y)| !x.is_finite() || !y.is_finite()) {
            return Err("人脸关键点无效".into());
        }
        let mean = |p: &[(f32, f32)]| {
            (
                p.iter().map(|v| v.0).sum::<f32>() / 5.,
                p.iter().map(|v| v.1).sum::<f32>() / 5.,
            )
        };
        let (mx, my) = mean(&target);
        let (ox, oy) = mean(pts);
        let (mut a, mut b, mut norm) = (0., 0., 0.);
        for (&(u, v), &(x, y)) in target.iter().zip(pts) {
            let (u, v, x, y) = (u - mx, v - my, x - ox, y - oy);
            a += u * x + v * y;
            b += u * y - v * x;
            norm += u * u + v * v;
        }
        a /= norm;
        b /= norm;
        if a * a + b * b < 1e-6 {
            return Err("人脸对齐失败".into());
        }
        let mut crop = ndarray::Array4::<f32>::zeros((1, 3, 112, 112));
        for y in 0..112 {
            for x in 0..112 {
                let (u, v) = (x as f32 - mx, y as f32 - my);
                if let Some(p) = image::imageops::interpolate_bilinear(
                    img,
                    ox + a * u - b * v,
                    oy + b * u + a * v,
                ) {
                    for c in 0..3 {
                        crop[[0, c, y, x]] = p[c] as f32;
                    }
                }
            }
        }
        let value = Value::from_array(crop).map_err(|e| e.to_string())?;
        let output = self
            .rec
            .run(ort::inputs!["data"=>value])
            .map_err(|e| e.to_string())?;
        let raw = output[0]
            .try_extract_tensor::<f32>()
            .map_err(|e| e.to_string())?
            .1;
        let norm = raw.iter().map(|n| n * n).sum::<f32>().sqrt();
        if raw.len() != 128 || !norm.is_finite() || norm < 1e-6 {
            return Err("SFace 输出异常".into());
        }
        Ok(raw.iter().map(|n| n / norm).collect())
    }
}

impl FaceEngine {
    pub(super) fn process_opencv(
        &mut self,
        img: &DynamicImage,
    ) -> Result<(Vec<FaceData>, (u32, u32))> {
        let boxes = self.opencv.as_mut().ok_or("人脸模型未就绪")?.detect(img)?;
        let boxes = self.nms(boxes, 0.3);
        let mut faces = vec![];
        if !boxes.is_empty() {
            let rgb = img.to_rgb8();
            for bbox in boxes {
                if self.calculate_blur_score(img, &bbox) < crate::t_common::MIN_BLUR_SCORE {
                    continue;
                }
                let embedding = self
                    .opencv
                    .as_mut()
                    .ok_or("人脸模型未就绪")?
                    .encode(&rgb, bbox.landmarks.as_deref().ok_or("缺少关键点")?)?;
                faces.push(FaceData { bbox, embedding });
            }
        }
        Ok((faces, (img.width(), img.height())))
    }
    pub(super) fn select_space(&mut self, db: &rusqlite::Connection) -> Result<()> {
        let shape:Option<i64>=db.query_row("SELECT (SELECT length(embedding) FROM faces WHERE length(embedding) IN (512,2048) LIMIT 1)",[],|r|r.get(0)).map_err(|e|e.to_string())?;
        let dir = self
            .resource_root
            .as_ref()
            .ok_or("未定位人脸模型")?
            .join("offline-v1/faces");
        if shape == Some(512) || (shape.is_none() && dir.join("ready.json").exists()) {
            if self.opencv.is_none() {
                self.opencv = Some(Models::open(&dir)?);
            }
            self.use_sface = true;
        } else {
            self.use_sface = false;
            if self.detection_model.is_none() {
                let root = self.resource_root.clone().ok_or("缺少旧人脸模型")?;
                self.load_legacy(&root)?;
            }
        }
        Ok(())
    }
}

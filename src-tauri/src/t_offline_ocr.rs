//! PP-OCRv5 mobile. Local detection, horizontal line crops and greedy CTC.
use super::{Result, checked, session};
use image::{DynamicImage, imageops::FilterType};
use ort::{session::Session, value::Value};
use std::path::Path;
pub(super) struct Reader {
    det: Session,
    rec: Session,
    dict: Vec<String>,
}

fn input(img: &DynamicImage, w: u32, h: u32, det: bool) -> Result<ort::value::Tensor<f32>> {
    let rgb = img.resize_exact(w, h, FilterType::Triangle).to_rgb8();
    let mut x = ndarray::Array4::<f32>::zeros((1, 3, h as usize, w as usize));
    for (u, v, p) in rgb.enumerate_pixels() {
        for c in 0..3 {
            let n = p[2 - c] as f32 / 255.;
            x[[0, c, v as usize, u as usize]] = if det {
                (n - [0.485, 0.456, 0.406][c]) / [0.229, 0.224, 0.225][c]
            } else {
                n * 2. - 1.
            };
        }
    }
    Value::from_array(x).map_err(|e| e.to_string())
}

fn boxes(scores: &[f32], w: usize, h: usize) -> Vec<(usize, usize, usize, usize)> {
    let mut hit: Vec<bool> = scores.iter().map(|v| *v > 0.30).collect();
    let mut result = vec![];
    let mut work = vec![];
    for start in 0..hit.len() {
        if !hit[start] {
            continue;
        }
        hit[start] = false;
        let (mut l, mut t, mut r, mut b) = (w, h, 0, 0);
        let (mut area, mut score) = (0, 0.);
        work.push(start);
        while let Some(i) = work.pop() {
            let (x, y) = (i % w, i / w);
            l = l.min(x);
            r = r.max(x);
            t = t.min(y);
            b = b.max(y);
            area += 1;
            score += scores[i];
            for yy in y.saturating_sub(1)..=(y + 1).min(h - 1) {
                for xx in x.saturating_sub(1)..=(x + 1).min(w - 1) {
                    let j = yy * w + xx;
                    if hit[j] {
                        hit[j] = false;
                        work.push(j);
                    }
                }
            }
        }
        if area < 15 || r - l < 3 || b - t < 2 || score / (area as f32) < 0.5 {
            continue;
        }
        let margin = ((r - l + 1).min(b - t + 1) * 3 / 4).max(2);
        result.push((
            l.saturating_sub(margin),
            t.saturating_sub(margin),
            (r + margin + 1).min(w),
            (b + margin + 1).min(h),
        ));
    }
    result.sort_by_key(|(l, t, _, _)| (*t, *l));
    result.truncate(96);
    result
}
fn ctc(data: &[f32], dict: &[String]) -> Result<String> {
    if dict.len() < 2 || data.len() % dict.len() != 0 {
        return Err("OCR 字典尺寸不符".into());
    }
    let (mut text, mut prev, mut score, mut count) = (String::new(), 0, 0., 0);
    for row in data.chunks_exact(dict.len()) {
        let (id, &conf) = row
            .iter()
            .enumerate()
            .max_by(|a, b| a.1.total_cmp(b.1))
            .ok_or("OCR 输出无效")?;
        if id != 0 && id != prev {
            text.push_str(&dict[id]);
            score += conf;
            count += 1;
        }
        prev = id;
    }
    Ok(if count > 0 && score / (count as f32) >= 0.55 {
        text.trim().into()
    } else {
        String::new()
    })
}
impl Reader {
    pub(super) fn new(dir: &Path) -> Result<Self> {
        let dict: Vec<String> = serde_json::from_slice(
            &std::fs::read(checked(dir, "chars.json")?).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        if dict.len() != 18385 {
            return Err("OCR 字典不完整".into());
        }
        Ok(Self {
            det: session(dir, "det.onnx")?,
            rec: session(dir, "rec.onnx")?,
            dict,
        })
    }
    pub(super) fn run(&mut self, img: &DynamicImage) -> Result<String> {
        let (width, height) = (img.width(), img.height());
        let scale = (960. / width.max(height) as f32).min(1.);
        let side = |v: u32| ((v as f32 * scale / 32.).round() as u32).clamp(1, 30) * 32;
        let (w, h) = (side(width), side(height));
        let input_det = input(img, w, h, true)?;
        let outputs = self
            .det
            .run(ort::inputs![input_det])
            .map_err(|e| e.to_string())?;
        let (_, scores) = outputs[0]
            .try_extract_tensor::<f32>()
            .map_err(|e| e.to_string())?;
        if scores.len() != (w * h) as usize {
            return Err("OCR 检测尺寸不符".into());
        }
        let mut lines = vec![];
        for (l, t, r, b) in boxes(scores, w as usize, h as usize) {
            let (x, y, right, bottom) = (
                l as u32 * width / w,
                t as u32 * height / h,
                r as u32 * width / w,
                b as u32 * height / h,
            );
            if right <= x || bottom <= y {
                continue;
            }
            let crop = img.crop_imm(x, y, right - x, bottom - y);
            let target = ((right - x) * 48 / (bottom - y)).clamp(32, 1024);
            let x = input(&crop, target, 48, false)?;
            let outputs = self.rec.run(ort::inputs![x]).map_err(|e| e.to_string())?;
            let (_, raw) = outputs[0]
                .try_extract_tensor::<f32>()
                .map_err(|e| e.to_string())?;
            let s = ctc(raw, &self.dict)?;
            if !s.is_empty() {
                lines.push(s)
            }
        }
        Ok(lines.join("\n"))
    }
}
#[cfg(test)]
mod tests {
    #[test]
    fn repeated_characters_require_blank() {
        let dict = vec![String::new(), "图".into()];
        assert_eq!(
            super::ctc(&[0., 1., 0., 1., 1., 0., 0., 1.], &dict).unwrap(),
            "图图"
        );
    }
}

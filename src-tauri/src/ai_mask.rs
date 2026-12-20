use crate::logger::{log_info, log_warn, set_last_op};
use crate::media::{decode_image_full, dynamic_to_rgb_f32};
use crate::models::{is_model_installed, model_dir};
use crate::recipe::SamPoint;
use crate::sidecar::save_mask_png;
use image::imageops::FilterType;
use image::{DynamicImage, GrayImage};
use std::path::Path;
use std::time::Instant;

/// Morphological expand/contract + separable box blur feathering for refining any grayscale mask.
pub fn refine_mask(width: u32, height: u32, data: &[u8], expand_px: f32, feather_px: f32) -> Vec<u8> {
    let w = width as usize;
    let h = height as usize;
    let mut cur: Vec<f32> = data.iter().map(|&v| v as f32 / 255.0).collect();

    // Expand (dilate) or Contract (erode)
    let rad = expand_px.abs().round() as isize;
    if rad > 0 {
        let dilate = expand_px > 0.0;
        let mut tmp = vec![0.0f32; w * h];
        for y in 0..h {
            for x in 0..w {
                let mut acc = if dilate { 0.0f32 } else { 1.0f32 };
                for dx in -rad..=rad {
                    let nx = (x as isize + dx).clamp(0, (w - 1) as isize) as usize;
                    let v = cur[y * w + nx];
                    acc = if dilate { acc.max(v) } else { acc.min(v) };
                }
                tmp[y * w + x] = acc;
            }
        }
        let mut out = vec![0.0f32; w * h];
        for y in 0..h {
            for x in 0..w {
                let mut acc = if dilate { 0.0f32 } else { 1.0f32 };
                for dy in -rad..=rad {
                    let ny = (y as isize + dy).clamp(0, (h - 1) as isize) as usize;
                    let v = tmp[ny * w + x];
                    acc = if dilate { acc.max(v) } else { acc.min(v) };
                }
                out[y * w + x] = acc;
            }
        }
        cur = out;
    }

    // Separable Gaussian-like box blur (2 passes)
    let fr = feather_px.round() as isize;
    if fr > 0 {
        for _ in 0..2 {
            let mut tmp = vec![0.0f32; w * h];
            let norm = 1.0 / (2 * fr + 1) as f32;
            for y in 0..h {
                for x in 0..w {
                    let mut sum = 0.0f32;
                    for dx in -fr..=fr {
                        let nx = (x as isize + dx).clamp(0, (w - 1) as isize) as usize;
                        sum += cur[y * w + nx];
                    }
                    tmp[y * w + x] = sum * norm;
                }
            }
            for y in 0..h {
                for x in 0..w {
                    let mut sum = 0.0f32;
                    for dy in -fr..=fr {
                        let ny = (y as isize + dy).clamp(0, (h - 1) as isize) as usize;
                        sum += tmp[ny * w + x];
                    }
                    cur[y * w + x] = sum * norm;
                }
            }
        }
    }

    cur.into_iter()
        .map(|v| (v.clamp(0.0, 1.0) * 255.0 + 0.5) as u8)
        .collect()
}

/// Fast heuristic sky/subject fallback when user triggers AI Mask before downloading ONNX weights.
fn heuristic_mask(img: &DynamicImage, kind: &str) -> GrayImage {
    let small = img.resize(512, 512, FilterType::Triangle);
    let (w, h, rgb) = dynamic_to_rgb_f32(&small);
    let mut alpha = vec![0u8; (w * h) as usize];

    match kind {
        "sky" => {
            // Sky heuristic: upper portion, bright/cool/blue or smooth low-gradient high-luminance region
            for y in 0..h as usize {
                let yf = y as f32 / h as f32;
                let y_prior = (1.0 - (yf * 1.45).powi(2)).clamp(0.0, 1.0);
                for x in 0..w as usize {
                    let idx = (y * w as usize + x) * 3;
                    let r = rgb[idx];
                    let g = rgb[idx + 1];
                    let b = rgb[idx + 2];
                    let luma = 0.299 * r + 0.587 * g + 0.114 * b;
                    let blueness = ((b - r) * 1.6 + (b - g) * 0.8 + 0.35).clamp(0.0, 1.0);
                    let bright = ((luma - 0.32) * 2.2).clamp(0.0, 1.0);
                    let score = (y_prior * (0.45 * bright + 0.55 * blueness)).clamp(0.0, 1.0);
                    alpha[y * w as usize + x] = (score * 255.0) as u8;
                }
            }
        }
        "subject" | "background" => {
            // Center-weighted saliency contrast from border mean color
            let mut br = 0.0f32;
            let mut bg = 0.0f32;
            let mut bb = 0.0f32;
            let mut cnt = 0.0f32;
            for x in 0..w as usize {
                for &y in &[0usize, (h as usize) - 1] {
                    let idx = (y * w as usize + x) * 3;
                    br += rgb[idx];
                    bg += rgb[idx + 1];
                    bb += rgb[idx + 2];
                    cnt += 1.0;
                }
            }
            br /= cnt.max(1.0);
            bg /= cnt.max(1.0);
            bb /= cnt.max(1.0);

            for y in 0..h as usize {
                let dy = (y as f32 / h as f32 - 0.5) * 2.0;
                for x in 0..w as usize {
                    let dx = (x as f32 / w as f32 - 0.5) * 2.0;
                    let center = (1.0 - (dx * dx + dy * dy).sqrt() * 0.72).clamp(0.0, 1.0);
                    let idx = (y * w as usize + x) * 3;
                    let dist = ((rgb[idx] - br).powi(2)
                        + (rgb[idx + 1] - bg).powi(2)
                        + (rgb[idx + 2] - bb).powi(2))
                    .sqrt();
                    let mut val = ((dist * 1.8 + center * 0.65 - 0.45) * 2.4).clamp(0.0, 1.0);
                    if kind == "background" {
                        val = 1.0 - val;
                    }
                    alpha[y * w as usize + x] = (val * 255.0) as u8;
                }
            }
        }
        _ => {
            for v in &mut alpha {
                *v = 128;
            }
        }
    }

    let refined = refine_mask(w, h, &alpha, 0.0, 4.0);
    GrayImage::from_raw(w, h, refined).unwrap()
}

/// Real ONNX BiRefNet Lite inference (1024x1024 ImageNet-normalized -> sigmoid high-res matte).
#[cfg(feature = "ai-onnx")]
pub fn run_birefnet_subject(img: &DynamicImage, invert_bg: bool) -> Result<GrayImage, String> {
    use ndarray::Array4;
    use ort::value::TensorRef;

    let _onnx_guard = crate::models::lock_onnx_inference();
    let t0 = Instant::now();
    let model_path = model_dir("birefnet_lite").join("model.onnx");

    let sz = 1024usize;
    let resized = img.resize_exact(sz as u32, sz as u32, FilterType::Triangle).to_rgb8();
    let mean = [0.485f32, 0.456, 0.406];
    let std = [0.229f32, 0.224, 0.225];
    let mut input = Array4::<f32>::zeros((1, 3, sz, sz));

    for y in 0..sz {
        for x in 0..sz {
            let p = resized.get_pixel(x as u32, y as u32);
            input[[0, 0, y, x]] = (p[0] as f32 / 255.0 - mean[0]) / std[0];
            input[[0, 1, y, x]] = (p[1] as f32 / 255.0 - mean[1]) / std[1];
            input[[0, 2, y, x]] = (p[2] as f32 / 255.0 - mean[2]) / std[2];
        }
    }

    let (out, backend) = match crate::models::with_cached_ort_session(
        &model_path,
        &[],
        true,
        |session, b| {
            set_last_op(&format!("BiRefNet Lite inference ({})", b));
            let tensor = TensorRef::from_array_view(input.view()).map_err(|e| e.to_string())?;
            let outputs = session.run(ort::inputs![tensor]).map_err(|e| e.to_string())?;
            let out_idx = outputs.len().saturating_sub(1);
            outputs[out_idx]
                .try_extract_array::<f32>()
                .map(|a| a.to_owned())
                .map_err(|e| e.to_string())
        },
    ) {
        Ok(res) => res,
        Err(gpu_err) => {
            log_warn(&format!(
                "BiRefNet cached session failed ({}); retrying on CPU.",
                gpu_err
            ));
            let mut session = crate::models::build_ort_cpu_session(&model_path)?;
            set_last_op("BiRefNet Lite inference (CPU Fallback)");
            let tensor = TensorRef::from_array_view(input.view()).map_err(|e| e.to_string())?;
            let outputs = session.run(ort::inputs![tensor]).map_err(|e| e.to_string())?;
            let out_idx = outputs.len().saturating_sub(1);
            let arr = outputs[out_idx]
                .try_extract_array::<f32>()
                .map_err(|e| e.to_string())?
                .to_owned();
            (arr, "CPU (Fallback)")
        }
    };

    let mut mask = vec![0u8; sz * sz];
    for y in 0..sz {
        for x in 0..sz {
            let logit = out[[0, 0, y, x]];
            let mut prob = 1.0 / (1.0 + (-logit).exp());
            if invert_bg {
                prob = 1.0 - prob;
            }
            mask[y * sz + x] = (prob.clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
        }
    }

    set_last_op("Idle");
    log_info(&format!(
        "BiRefNet completed (backend={}, elapsed={:.2}s)",
        backend,
        t0.elapsed().as_secs_f32()
    ));

    let g = GrayImage::from_raw(sz as u32, sz as u32, mask).unwrap();
    let (ow, oh) = (img.width().min(1024), img.height().min(1024));
    Ok(image::imageops::resize(&g, ow, oh, FilterType::Triangle))
}

/// Real ONNX SegFormer-B2 ADE20K inference (512x512 -> 150-class semantic sky/water/flora/architecture/person masks).
#[cfg(feature = "ai-onnx")]
pub fn run_segformer_semantic(img: &DynamicImage, kind: &str) -> Result<GrayImage, String> {
    use ndarray::Array4;
    use ort::value::TensorRef;

    let _onnx_guard = crate::models::lock_onnx_inference();
    let t0 = Instant::now();
    let model_path = model_dir("segformer_ade").join("model.onnx");
    let sz = 512usize;
    let resized = img.resize_exact(sz as u32, sz as u32, FilterType::Triangle).to_rgb8();
    let mean = [0.485f32, 0.456, 0.406];
    let std = [0.229f32, 0.224, 0.225];
    let mut input = Array4::<f32>::zeros((1, 3, sz, sz));

    for y in 0..sz {
        for x in 0..sz {
            let p = resized.get_pixel(x as u32, y as u32);
            input[[0, 0, y, x]] = (p[0] as f32 / 255.0 - mean[0]) / std[0];
            input[[0, 1, y, x]] = (p[1] as f32 / 255.0 - mean[1]) / std[1];
            input[[0, 2, y, x]] = (p[2] as f32 / 255.0 - mean[2]) / std[2];
        }
    }

    let (logits, backend) = match crate::models::with_cached_ort_session(
        &model_path,
        &[("batch_size", 1), ("height", 512), ("width", 512)],
        true,
        |session, b| {
            set_last_op(&format!("SegFormer-B2 '{}' inference ({})", kind, b));
            let tensor = TensorRef::from_array_view(input.view()).map_err(|e| e.to_string())?;
            let outputs = session.run(ort::inputs![tensor]).map_err(|e| e.to_string())?;
            outputs[0]
                .try_extract_array::<f32>()
                .map(|a| a.to_owned())
                .map_err(|e| e.to_string())
        },
    ) {
        Ok(res) => res,
        Err(gpu_err) => {
            log_warn(&format!(
                "SegFormer cached session failed ({}); retrying on CPU.",
                gpu_err
            ));
            let mut session = crate::models::build_ort_cpu_session(&model_path)?;
            set_last_op(&format!("SegFormer-B2 '{}' inference (CPU Fallback)", kind));
            let tensor = TensorRef::from_array_view(input.view()).map_err(|e| e.to_string())?;
            let outputs = session.run(ort::inputs![tensor]).map_err(|e| e.to_string())?;
            let arr = outputs[0]
                .try_extract_array::<f32>()
                .map_err(|e| e.to_string())?
                .to_owned();
            (arr, "CPU (Fallback)")
        }
    };

    let shape = logits.shape(); // [1, 150, H_out, W_out]
    let num_classes = shape[1];
    let oh = shape[2];
    let ow = shape[3];

    // ADE20K 0-indexed class IDs
    let target_classes: &[usize] = match kind {
        "sky" => &[2],
        "water" => &[21, 26, 60, 109, 128],
        "vegetation" => &[4, 9, 17, 66, 72],
        "architecture" => &[1, 25, 48, 84],
        "person" => &[12],
        _ => &[2],
    };

    let mut mask = vec![0u8; oh * ow];
    for y in 0..oh {
        for x in 0..ow {
            let mut max_logit = f32::NEG_INFINITY;
            let mut best_c = 0usize;
            for c in 0..num_classes {
                let v = logits[[0, c, y, x]];
                if v > max_logit {
                    max_logit = v;
                    best_c = c;
                }
            }
            // Softmax probability sum over target classes for smooth feathered edges
            let mut denom = 0.0f32;
            let mut target_sum = 0.0f32;
            for c in 0..num_classes {
                let e = (logits[[0, c, y, x]] - max_logit).exp();
                denom += e;
                if target_classes.contains(&c) {
                    target_sum += e;
                }
            }
            let prob = if denom > 0.0 {
                target_sum / denom
            } else if target_classes.contains(&best_c) {
                1.0
            } else {
                0.0
            };
            mask[y * ow + x] = (prob.clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
        }
    }

    set_last_op("Idle");
    log_info(&format!(
        "SegFormer '{}' completed (backend={}, elapsed={:.2}s)",
        kind,
        backend,
        t0.elapsed().as_secs_f32()
    ));

    let g = GrayImage::from_raw(ow as u32, oh as u32, mask).unwrap();
    let (tw, th) = (img.width().min(1024), img.height().min(1024));
    Ok(image::imageops::resize(&g, tw, th, FilterType::Triangle))
}

/// Real ONNX MobileSAM interactive point-prompt object selection ("Super Select AI").
/// Uses Acly/MobileSAM ONNX schema:
/// - Encoder input: `input_image` shape `[H, W, 3]` (Float32, 0..255 raw RGB; internal graph normalizes & pads to 1024)
/// - Decoder inputs: `image_embeddings [1,256,64,64]`, `point_coords [1,N,2]` in 1024-scaled space,
///   `point_labels [1,N]`, `mask_input [1,1,256,256]`, `has_mask_input [1]`, `orig_im_size [2]` (`[H, W]`).
#[cfg(feature = "ai-onnx")]
static SAM_EMBEDDING_CACHE: once_cell::sync::Lazy<
    std::sync::Mutex<Option<(String, ndarray::ArrayD<f32>, u32, u32)>>,
> = once_cell::sync::Lazy::new(|| std::sync::Mutex::new(None));

#[cfg(feature = "ai-onnx")]
pub fn run_mobilesam_points(img: &DynamicImage, points: &[SamPoint]) -> Result<GrayImage, String> {
    run_mobilesam_points_cached(img, points, None)
}

#[cfg(feature = "ai-onnx")]
pub fn run_mobilesam_points_cached(
    img: &DynamicImage,
    points: &[SamPoint],
    cache_key: Option<&str>,
) -> Result<GrayImage, String> {
    use ndarray::{Array1, Array2, Array3, Array4};
    use ort::value::TensorRef;

    let _onnx_guard = crate::models::lock_onnx_inference();
    let t0 = Instant::now();
    let enc_path = model_dir("mobilesam").join("mobile_sam_image_encoder.onnx");
    let dec_path = model_dir("mobilesam").join("sam_mask_decoder_single.onnx");

    let ow = img.width();
    let oh = img.height();
    let scale = 1024.0 / (ow.max(oh) as f32);
    let rw = ((ow as f32 * scale).round() as u32).clamp(1, 1024);
    let rh = ((oh as f32 * scale).round() as u32).clamp(1, 1024);

    // Check cached MobileSAM image embeddings for instant ~25ms repeat clicks on the same photo!
    let cached_emb = cache_key.and_then(|k| {
        SAM_EMBEDDING_CACHE.lock().ok().and_then(|g| {
            g.as_ref().and_then(|(ck, emb, crw, crh)| {
                if ck == k && *crw == rw && *crh == rh {
                    Some(emb.clone())
                } else {
                    None
                }
            })
        })
    });

    let (embeddings, enc_backend) = if let Some(emb) = cached_emb {
        (emb, "Embedding Cache")
    } else {
        let resized = img.resize_exact(rw, rh, FilterType::Triangle).to_rgb8();
        // HWC [rh, rw, 3] raw 0..255 f32 expected by Acly/MobileSAM encoder
        let mut input = Array3::<f32>::zeros((rh as usize, rw as usize, 3));
        for y in 0..rh as usize {
            for x in 0..rw as usize {
                let p = resized.get_pixel(x as u32, y as u32);
                input[[y, x, 0]] = p[0] as f32;
                input[[y, x, 1]] = p[1] as f32;
                input[[y, x, 2]] = p[2] as f32;
            }
        }

        let (emb, b) = match crate::models::with_cached_ort_session(
            &enc_path,
            &[("image_height", rh as i64), ("image_width", rw as i64)],
            true,
            |enc_session, eb| {
                set_last_op(&format!("MobileSAM encoder ({})", eb));
                let enc_tensor =
                    TensorRef::from_array_view(input.view()).map_err(|e| e.to_string())?;
                let out = enc_session
                    .run(ort::inputs![enc_tensor])
                    .map_err(|e| e.to_string())?;
                out[0]
                    .try_extract_array::<f32>()
                    .map(|a| a.to_owned())
                    .map_err(|e| e.to_string())
            },
        ) {
            Ok(res) => res,
            Err(gpu_err) => {
                log_warn(&format!(
                    "MobileSAM encoder cached session failed ({}); retrying on CPU.",
                    gpu_err
                ));
                let mut enc_session = crate::models::build_ort_cpu_session(&enc_path)?;
                set_last_op("MobileSAM encoder (CPU Fallback)");
                let enc_tensor =
                    TensorRef::from_array_view(input.view()).map_err(|e| e.to_string())?;
                let enc_out = enc_session
                    .run(ort::inputs![enc_tensor])
                    .map_err(|e| format!("MobileSAM encoder CPU fallback failed: {}", e))?;
                let arr = enc_out[0]
                    .try_extract_array::<f32>()
                    .map_err(|e| e.to_string())?
                    .to_owned();
                (arr, "CPU (Fallback)")
            }
        };

        if let Some(k) = cache_key {
            if let Ok(mut g) = SAM_EMBEDDING_CACHE.lock() {
                *g = Some((k.to_string(), emb.clone(), rw, rh));
            }
        }
        (emb, b)
    };

    // Build point prompt arrays (+ 1 padding point required by SAM ONNX export)
    let n_pts = points.len() + 1;
    let mut coords = Array3::<f32>::zeros((1, n_pts, 2));
    let mut labels = Array2::<f32>::zeros((1, n_pts));
    for (i, pt) in points.iter().enumerate() {
        coords[[0, i, 0]] = pt.x * rw as f32;
        coords[[0, i, 1]] = pt.y * rh as f32;
        labels[[0, i]] = if pt.positive { 1.0 } else { 0.0 };
    }
    labels[[0, points.len()]] = -1.0;

    let mask_input = Array4::<f32>::zeros((1, 1, 256, 256));
    let has_mask_input = Array1::<f32>::zeros(1);
    let orig_im_size = Array1::<f32>::from_vec(vec![rh as f32, rw as f32]);

    // Decoder is tiny (~16MB, dynamic output resize) — cached on CPU for instant (<25ms) repeat clicks
    let (out_mask, _) = crate::models::with_cached_ort_session(
        &dec_path,
        &[],
        false,
        |dec_session, _| {
            set_last_op("MobileSAM decoder (CPU)");
            let dec_out = dec_session
                .run(ort::inputs![
                    "image_embeddings" => TensorRef::from_array_view(embeddings.view()).map_err(|e| e.to_string())?,
                    "point_coords" => TensorRef::from_array_view(coords.view()).map_err(|e| e.to_string())?,
                    "point_labels" => TensorRef::from_array_view(labels.view()).map_err(|e| e.to_string())?,
                    "mask_input" => TensorRef::from_array_view(mask_input.view()).map_err(|e| e.to_string())?,
                    "has_mask_input" => TensorRef::from_array_view(has_mask_input.view()).map_err(|e| e.to_string())?,
                    "orig_im_size" => TensorRef::from_array_view(orig_im_size.view()).map_err(|e| e.to_string())?
                ])
                .map_err(|e| format!("MobileSAM decoder failed: {}", e))?;

            let masks = dec_out[0]
                .try_extract_array::<f32>()
                .map_err(|e| e.to_string())?;
            let mshape = masks.shape();
            let mh = mshape[2];
            let mw = mshape[3];

            let mut out = vec![0u8; mh * mw];
            for y in 0..mh {
                for x in 0..mw {
                    let v = masks[[0, 0, y, x]];
                    let prob = 1.0 / (1.0 + (-v).exp());
                    out[y * mw + x] = (prob.clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
                }
            }
            Ok((mw, mh, out))
        },
    )?;

    let (mw, mh, out) = out_mask;

    set_last_op("Idle");
    log_info(&format!(
        "MobileSAM completed ({} pts, enc_backend={}, elapsed={:.2}s)",
        points.len(),
        enc_backend,
        t0.elapsed().as_secs_f32()
    ));

    let g = GrayImage::from_raw(mw as u32, mh as u32, out).unwrap();
    let (tw, th) = (ow.min(1024), oh.min(1024));
    Ok(image::imageops::resize(&g, tw, th, FilterType::Triangle))
}

/// Fallback region-growing click selection when MobileSAM weights aren't downloaded yet.
fn heuristic_click_mask(img: &DynamicImage, points: &[SamPoint]) -> GrayImage {
    let small = img.resize(512, 512, FilterType::Triangle);
    let (w, h, rgb) = dynamic_to_rgb_f32(&small);
    let mut alpha = vec![0u8; (w * h) as usize];

    if let Some(first) = points.iter().find(|p| p.positive) {
        let sx = ((first.x * w as f32) as usize).min(w as usize - 1);
        let sy = ((first.y * h as f32) as usize).min(h as usize - 1);
        let idx = (sy * w as usize + sx) * 3;
        let tr = rgb[idx];
        let tg = rgb[idx + 1];
        let tb = rgb[idx + 2];

        for y in 0..h as usize {
            for x in 0..w as usize {
                let i = (y * w as usize + x) * 3;
                let cdist = ((rgb[i] - tr).powi(2) + (rgb[i + 1] - tg).powi(2) + (rgb[i + 2] - tb).powi(2)).sqrt();
                let sdist = (((x as f32 - sx as f32) / w as f32).powi(2)
                    + ((y as f32 - sy as f32) / h as f32).powi(2))
                .sqrt();
                let score = (1.0 - cdist * 3.2 - sdist * 1.1).clamp(0.0, 1.0);
                alpha[y * w as usize + x] = (score * 255.0) as u8;
            }
        }
    }
    let refined = refine_mask(w, h, &alpha, 0.0, 3.0);
    GrayImage::from_raw(w, h, refined).unwrap()
}

/// Compute an AI mask and persist it as a non-destructive PNG inside `.kehys-masks/` alongside the photo.
pub fn generate_ai_mask(
    photo_path: &Path,
    mask_id: &str,
    ai_kind: &str,
    points: Option<&[SamPoint]>,
    expand: f32,
    feather: f32,
) -> Result<(u32, u32, String), String> {
    let img = decode_image_full(photo_path)?;
    let (mask_img, engine_used): (GrayImage, String) = match ai_kind {
        "subject" | "background" => {
            #[cfg(feature = "ai-onnx")]
            if is_model_installed("birefnet_lite") {
                (
                    run_birefnet_subject(&img, ai_kind == "background")?,
                    "BiRefNet Lite (ONNX)".to_string(),
                )
            } else {
                (
                    heuristic_mask(&img, ai_kind),
                    "Fast Heuristic (Download BiRefNet for AI quality)".to_string(),
                )
            }
            #[cfg(not(feature = "ai-onnx"))]
            (heuristic_mask(&img, ai_kind), "Fast Heuristic".to_string())
        }
        "sky" | "water" | "vegetation" | "architecture" | "person" => {
            #[cfg(feature = "ai-onnx")]
            if is_model_installed("segformer_ade") {
                (
                    run_segformer_semantic(&img, ai_kind)?,
                    "SegFormer-B2 ADE20K (ONNX)".to_string(),
                )
            } else {
                (
                    heuristic_mask(&img, ai_kind),
                    "Fast Heuristic (Download SegFormer for AI quality)".to_string(),
                )
            }
            #[cfg(not(feature = "ai-onnx"))]
            (heuristic_mask(&img, ai_kind), "Fast Heuristic".to_string())
        }
        "object" => {
            let pts = points.unwrap_or(&[]);
            #[cfg(feature = "ai-onnx")]
            if is_model_installed("mobilesam") && !pts.is_empty() {
                let (real_path, _) = crate::sidecar::split_virtual_path(photo_path);
                let meta = std::fs::metadata(&real_path).ok();
                let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
                let mtime = meta
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                    .map(|d| d.as_secs())
                    .unwrap_or(0);
                let cache_key = format!("{}|{}|{}", real_path.to_string_lossy(), size, mtime);
                (
                    run_mobilesam_points_cached(&img, pts, Some(&cache_key))?,
                    "MobileSAM Super Select (ONNX)".to_string(),
                )
            } else {
                (
                    heuristic_click_mask(&img, pts),
                    "Fast Color-Proximity Fallback (Download MobileSAM for AI)".to_string(),
                )
            }
            #[cfg(not(feature = "ai-onnx"))]
            (heuristic_click_mask(&img, pts), "Fast Fallback".to_string())
        }
        _ => return Err(format!("Unsupported AI mask kind: {}", ai_kind)),
    };

    let (w, h) = mask_img.dimensions();
    let final_bytes = if expand.abs() > 0.1 || feather > 0.1 {
        refine_mask(w, h, mask_img.as_raw(), expand, feather)
    } else {
        mask_img.into_raw()
    };

    save_mask_png(photo_path, mask_id, w, h, &final_bytes)?;
    Ok((w, h, engine_used))
}

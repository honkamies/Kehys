use crate::logger::{log_info, log_warn, set_last_op};
use crate::media::{cache_root_dir, decode_image_full, dynamic_to_rgb_f32, rgb_f32_to_rgb8};
use crate::models::{is_model_installed, model_dir};
use image::imageops::FilterType;
use image::GenericImageView;
use rayon::prelude::*;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::time::{Instant, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiDenoiseProgressEvent {
    pub model_id: String,
    pub stage: String, // "decoding" | "loading" | "processing" | "done" | "error"
    pub tile: usize,
    pub total_tiles: usize,
    pub percent: f32,
    pub backend: String,
}

fn emit_denoise_progress(
    app: Option<&AppHandle>,
    model_id: &str,
    stage: &str,
    tile: usize,
    total_tiles: usize,
    percent: f32,
    backend: &str,
) {
    if let Some(handle) = app {
        let _ = handle.emit(
            "ai-denoise-progress",
            AiDenoiseProgressEvent {
                model_id: model_id.to_string(),
                stage: stage.to_string(),
                tile,
                total_tiles,
                percent,
                backend: backend.to_string(),
            },
        );
    }
}

/// Classical fast edge-aware YCbCr luminance & chroma noise reduction (runs offline with zero models).
pub fn classical_denoise_rgb(
    w: usize,
    h: usize,
    src: &[f32],
    luma_strength: f32,  // 0..100
    color_strength: f32, // 0..100
    detail_preserve: f32, // 0..100
) -> Vec<f32> {
    if luma_strength <= 0.01 && color_strength <= 0.01 {
        return src.to_vec();
    }

    let n = w * h;
    let mut y_ch = vec![0.0f32; n];
    let mut cb_ch = vec![0.0f32; n];
    let mut cr_ch = vec![0.0f32; n];

    for i in 0..n {
        let r = src[i * 3];
        let g = src[i * 3 + 1];
        let b = src[i * 3 + 2];
        y_ch[i] = 0.299 * r + 0.587 * g + 0.114 * b;
        cb_ch[i] = -0.168736 * r - 0.331264 * g + 0.5 * b;
        cr_ch[i] = 0.5 * r - 0.418688 * g - 0.081312 * b;
    }

    // Edge-preserving bilateral filter on Y
    let y_out = if luma_strength > 0.01 {
        let ls = (luma_strength / 100.0).clamp(0.0, 1.0);
        let sigma_r = 0.018 + ls * 0.14 * (1.15 - 0.65 * (detail_preserve / 100.0));
        let inv_2sr2 = 1.0 / (2.0 * sigma_r * sigma_r);
        let radius: isize = if ls > 0.5 { 3 } else { 2 };

        let mut dst = vec![0.0f32; n];
        dst.par_chunks_mut(w).enumerate().for_each(|(yy, row)| {
            let yi = yy as isize;
            for xx in 0..w {
                let xi = xx as isize;
                let center = y_ch[yy * w + xx];
                let mut sum = 0.0f32;
                let mut wsum = 0.0f32;
                for dy in -radius..=radius {
                    let ny = (yi + dy).clamp(0, (h - 1) as isize) as usize;
                    for dx in -radius..=radius {
                        let nx = (xi + dx).clamp(0, (w - 1) as isize) as usize;
                        let val = y_ch[ny * w + nx];
                        let diff = val - center;
                        let spatial = (-((dx * dx + dy * dy) as f32) / (2.0 * (radius as f32).powi(2))).exp();
                        let range = (-(diff * diff) * inv_2sr2).exp();
                        let wt = spatial * range;
                        sum += val * wt;
                        wsum += wt;
                    }
                }
                let filtered = if wsum > 0.0 { sum / wsum } else { center };
                row[xx] = center * (1.0 - ls) + filtered * ls;
            }
        });
        dst
    } else {
        y_ch
    };

    // Stronger bilateral smoothing on chroma channels Cb/Cr (kills color blotches without softening edges!)
    let (cb_out, cr_out) = if color_strength > 0.01 {
        let cs = (color_strength / 100.0).clamp(0.0, 1.0);
        let sigma_y = 0.06 + cs * 0.16;
        let inv_2sy2 = 1.0 / (2.0 * sigma_y * sigma_y);
        let radius: isize = if cs > 0.5 { 4 } else { 3 };

        let mut dst_cb = vec![0.0f32; n];
        let mut dst_cr = vec![0.0f32; n];

        dst_cb
            .par_chunks_mut(w)
            .zip(dst_cr.par_chunks_mut(w))
            .enumerate()
            .for_each(|(yy, (row_cb, row_cr))| {
                let yi = yy as isize;
                for xx in 0..w {
                    let xi = xx as isize;
                    let cy = y_out[yy * w + xx];
                    let mut scb = 0.0f32;
                    let mut scr = 0.0f32;
                    let mut wsum = 0.0f32;
                    for dy in -radius..=radius {
                        let ny = (yi + dy).clamp(0, (h - 1) as isize) as usize;
                        for dx in -radius..=radius {
                            let nx = (xi + dx).clamp(0, (w - 1) as isize) as usize;
                            let idx = ny * w + nx;
                            let dy_luma = y_out[idx] - cy;
                            let wt = (-(dy_luma * dy_luma) * inv_2sy2).exp();
                            scb += cb_ch[idx] * wt;
                            scr += cr_ch[idx] * wt;
                            wsum += wt;
                        }
                    }
                    let idx = yy * w + xx;
                    let fcb = if wsum > 0.0 { scb / wsum } else { cb_ch[idx] };
                    let fcr = if wsum > 0.0 { scr / wsum } else { cr_ch[idx] };
                    row_cb[xx] = cb_ch[idx] * (1.0 - cs) + fcb * cs;
                    row_cr[xx] = cr_ch[idx] * (1.0 - cs) + fcr * cs;
                }
            });
        (dst_cb, dst_cr)
    } else {
        (cb_ch, cr_ch)
    };

    let mut out = vec![0.0f32; n * 3];
    for i in 0..n {
        let y = y_out[i];
        let cb = cb_out[i];
        let cr = cr_out[i];
        out[i * 3] = (y + 1.402 * cr).clamp(0.0, 1.0);
        out[i * 3 + 1] = (y - 0.344136 * cb - 0.714136 * cr).clamp(0.0, 1.0);
        out[i * 3 + 2] = (y + 1.772 * cb).clamp(0.0, 1.0);
    }
    out
}

fn ai_denoise_cache_path(photo_path: &Path, model_id: &str, max_dim: u32) -> PathBuf {
    let (real_path, _) = crate::sidecar::split_virtual_path(photo_path);
    let photo_path = real_path.as_path();
    let meta = fs::metadata(photo_path).ok();
    let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
    let mtime = meta
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let mut hasher = Sha256::new();
    hasher.update(photo_path.to_string_lossy().as_bytes());
    hasher.update(size.to_le_bytes());
    hasher.update(mtime.to_le_bytes());
    hasher.update(model_id.as_bytes());
    hasher.update(max_dim.to_le_bytes());
    let key = hex::encode(&hasher.finalize()[..16]);
    cache_root_dir().join("ai_denoise").join(format!("{}.png", key))
}

/// Run tiled SCUNet ONNX denoising with cosine-feathered overlap blending so any resolution
/// (from 2048px preview to 60MP full RAW export) denoises smoothly without seams or VRAM OOM.
#[cfg(feature = "ai-onnx")]
pub fn run_scunet_tiled(
    w: usize,
    h: usize,
    src: &[f32],
    model_id: &str,
) -> Result<Vec<f32>, String> {
    run_scunet_tiled_with_progress(w, h, src, model_id, None)
}

#[cfg(feature = "ai-onnx")]
pub fn run_scunet_tiled_with_progress(
    w: usize,
    h: usize,
    src: &[f32],
    model_id: &str,
    app: Option<&AppHandle>,
) -> Result<Vec<f32>, String> {
    use ndarray::Array4;
    use ort::value::TensorRef;

    if !is_model_installed(model_id) {
        return Err(format!(
            "AI Denoise model '{}' is not downloaded yet. Open AI Models to download it.",
            model_id
        ));
    }

    let onnx_name = if model_id == "scunet_gan" {
        "scunet_color_real_gan.onnx"
    } else {
        "scunet_color_real_psnr.onnx"
    };
    let model_path = model_dir(model_id).join(onnx_name);

    // Serialize ONNX sessions so DirectML/GPU never races across concurrent requests.
    let _onnx_guard = crate::models::lock_onnx_inference();
    let t_total = Instant::now();

    // SCUNet has dynamic symbolic dims ("batch", "height", "width") which crash DirectML.dll
    // unless fixed to a constant tile size before EP registration. Every tile is padded to 512x512.
    const TILE_SIZE: usize = 512;
    const OVERLAP: usize = 64;
    const STRIDE: usize = TILE_SIZE - OVERLAP;

    emit_denoise_progress(app, model_id, "loading", 0, 0, 8.0, "");

    // Collect tile origins up front so we know the exact tile count for logging
    let mut tiles: Vec<(usize, usize, usize, usize)> = Vec::new();
    let mut y0 = 0usize;
    loop {
        let ty = if y0 + TILE_SIZE > h {
            h.saturating_sub(TILE_SIZE)
        } else {
            y0
        };
        let th = (h - ty).min(TILE_SIZE);
        let mut x0 = 0usize;
        loop {
            let tx = if x0 + TILE_SIZE > w {
                w.saturating_sub(TILE_SIZE)
            } else {
                x0
            };
            let tw = (w - tx).min(TILE_SIZE);
            tiles.push((tx, ty, tw, th));
            if tx + tw >= w {
                break;
            }
            x0 += STRIDE;
        }
        if ty + th >= h {
            break;
        }
        y0 += STRIDE;
    }

    let total_tiles = tiles.len();
    let mut input = Array4::<f32>::zeros((1, 3, TILE_SIZE, TILE_SIZE));
    let mut accum = vec![0.0f32; w * h * 3];
    let mut weight = vec![0.0f32; w * h];

    // Precompute 1D raised-cosine feather window for seamless tile blending
    let mut win1d = vec![1.0f32; TILE_SIZE];
    for i in 0..OVERLAP {
        let t = (i as f32 + 0.5) / OVERLAP as f32;
        let wv = 0.5 - 0.5 * (std::f32::consts::PI * t).cos();
        win1d[i] = wv;
        win1d[TILE_SIZE - 1 - i] = wv;
    }

    let dim_overrides = [
        ("batch", 1i64),
        ("height", TILE_SIZE as i64),
        ("width", TILE_SIZE as i64),
    ];

    let run_all_tiles = |session: &mut ort::session::Session,
                         backend_name: &'static str,
                         accum_buf: &mut [f32],
                         weight_buf: &mut [f32],
                         input_buf: &mut Array4<f32>|
     -> Result<(), String> {
        log_info(&format!(
            "SCUNet start: model={} image={}x{} tiles={} backend={}",
            model_id, w, h, total_tiles, backend_name
        ));
        accum_buf.fill(0.0);
        weight_buf.fill(0.0);

        for (tile_idx, &(tx, ty, tw, th)) in tiles.iter().enumerate() {
            let start_pct = 12.0 + (tile_idx as f32 / total_tiles.max(1) as f32) * 84.0;
            emit_denoise_progress(
                app,
                model_id,
                "processing",
                tile_idx + 1,
                total_tiles,
                start_pct,
                backend_name,
            );
            set_last_op(&format!(
                "SCUNet {} tile {}/{} ({})",
                model_id,
                tile_idx + 1,
                total_tiles,
                backend_name
            ));

            for py in 0..TILE_SIZE {
                let sy = (ty + py.min(th.saturating_sub(1))).min(h.saturating_sub(1));
                for px in 0..TILE_SIZE {
                    let sx = (tx + px.min(tw.saturating_sub(1))).min(w.saturating_sub(1));
                    let idx = (sy * w + sx) * 3;
                    input_buf[[0, 0, py, px]] = src[idx];
                    input_buf[[0, 1, py, px]] = src[idx + 1];
                    input_buf[[0, 2, py, px]] = src[idx + 2];
                }
            }

            let out_arr = {
                let tensor = TensorRef::from_array_view(input_buf.view())
                    .map_err(|e| format!("Tensor view error: {}", e))?;
                let outputs = session
                    .run(ort::inputs![tensor])
                    .map_err(|e| format!("SCUNet inference failed: {}", e))?;
                outputs[0]
                    .try_extract_array::<f32>()
                    .map_err(|e| format!("Output extract failed: {}", e))?
                    .to_owned()
            };

            for py in 0..th {
                let wy = if ty == 0 && py < OVERLAP {
                    1.0
                } else if ty + th == h && py >= th.saturating_sub(OVERLAP) {
                    1.0
                } else {
                    win1d[py.min(TILE_SIZE - 1)]
                };
                for px in 0..tw {
                    let wx = if tx == 0 && px < OVERLAP {
                        1.0
                    } else if tx + tw == w && px >= tw.saturating_sub(OVERLAP) {
                        1.0
                    } else {
                        win1d[px.min(TILE_SIZE - 1)]
                    };
                    let ww = (wx * wy).max(1e-4);
                    let oy = ty + py;
                    let ox = tx + px;
                    let p_idx = oy * w + ox;
                    accum_buf[p_idx * 3] += out_arr[[0, 0, py, px]].clamp(0.0, 1.0) * ww;
                    accum_buf[p_idx * 3 + 1] += out_arr[[0, 1, py, px]].clamp(0.0, 1.0) * ww;
                    accum_buf[p_idx * 3 + 2] += out_arr[[0, 2, py, px]].clamp(0.0, 1.0) * ww;
                    weight_buf[p_idx] += ww;
                }
            }
        }
        Ok(())
    };

    let backend: &'static str = match crate::models::with_cached_ort_session(
        &model_path,
        &dim_overrides,
        true,
        |session, b| {
            run_all_tiles(session, b, &mut accum, &mut weight, &mut input)?;
            Ok(b)
        },
    ) {
        Ok((b, _)) => b,
        Err(gpu_err) => {
            log_warn(&format!(
                "SCUNet cached session failed ({}); retrying on CPU fallback.",
                gpu_err
            ));
            let mut cpu_sess = crate::models::build_ort_cpu_session(&model_path)?;
            run_all_tiles(
                &mut cpu_sess,
                "CPU (Fallback)",
                &mut accum,
                &mut weight,
                &mut input,
            )?;
            "CPU (Fallback)"
        }
    };

    for i in 0..(w * h) {
        let inv = if weight[i] > 0.0 { 1.0 / weight[i] } else { 1.0 };
        accum[i * 3] = (accum[i * 3] * inv).clamp(0.0, 1.0);
        accum[i * 3 + 1] = (accum[i * 3 + 1] * inv).clamp(0.0, 1.0);
        accum[i * 3 + 2] = (accum[i * 3 + 2] * inv).clamp(0.0, 1.0);
    }

    set_last_op("Idle");
    emit_denoise_progress(app, model_id, "done", total_tiles, total_tiles, 100.0, backend);
    log_info(&format!(
        "SCUNet completed: model={} image={}x{} tiles={} backend={} elapsed={:.2}s",
        model_id,
        w,
        h,
        total_tiles,
        backend,
        t_total.elapsed().as_secs_f32()
    ));

    Ok(accum)
}

#[cfg(not(feature = "ai-onnx"))]
pub fn run_scunet_tiled(
    w: usize,
    h: usize,
    src: &[f32],
    _model_id: &str,
) -> Result<Vec<f32>, String> {
    Ok(classical_denoise_rgb(w, h, src, 75.0, 85.0, 40.0))
}

#[cfg(not(feature = "ai-onnx"))]
pub fn run_scunet_tiled_with_progress(
    w: usize,
    h: usize,
    src: &[f32],
    model_id: &str,
    app: Option<&AppHandle>,
) -> Result<Vec<f32>, String> {
    emit_denoise_progress(app, model_id, "processing", 1, 1, 50.0, "Classical");
    let out = classical_denoise_rgb(w, h, src, 75.0, 85.0, 40.0);
    emit_denoise_progress(app, model_id, "done", 1, 1, 100.0, "Classical");
    Ok(out)
}

static DENOISE_COMPUTE_LOCK: once_cell::sync::Lazy<std::sync::Mutex<()>> =
    once_cell::sync::Lazy::new(|| std::sync::Mutex::new(()));

/// Generates or retrieves a cached AI-denoised preview JPEG for Develop viewport blending.
pub fn get_or_compute_ai_denoise_preview(
    photo_path: &Path,
    model_id: &str,
    max_dim: u32,
) -> Result<Vec<u8>, String> {
    get_or_compute_ai_denoise_preview_with_progress(photo_path, model_id, max_dim, None)
}

pub fn get_or_compute_ai_denoise_preview_with_progress(
    photo_path: &Path,
    model_id: &str,
    max_dim: u32,
    app: Option<&AppHandle>,
) -> Result<Vec<u8>, String> {
    let cache_path = ai_denoise_cache_path(photo_path, model_id, max_dim);
    if cache_path.is_file() {
        if let Ok(opened) = image::open(&cache_path) {
            emit_denoise_progress(app, model_id, "done", 1, 1, 100.0, "Cached");
            let img = opened.to_rgb8();
            let mut buf = Cursor::new(Vec::new());
            let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, 96);
            enc.encode_image(&img).map_err(|e| e.to_string())?;
            return Ok(buf.into_inner());
        }
    }

    // Serialize preview computation so `prepareAiDenoise` and `kehys://denoise` share the cache
    let _compute_guard = DENOISE_COMPUTE_LOCK
        .lock()
        .unwrap_or_else(|p| p.into_inner());

    // Re-check cache after acquiring lock
    if cache_path.is_file() {
        if let Ok(opened) = image::open(&cache_path) {
            emit_denoise_progress(app, model_id, "done", 1, 1, 100.0, "Cached");
            let img = opened.to_rgb8();
            let mut buf = Cursor::new(Vec::new());
            let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, 96);
            enc.encode_image(&img).map_err(|e| e.to_string())?;
            return Ok(buf.into_inner());
        }
    }

    emit_denoise_progress(app, model_id, "decoding", 0, 0, 4.0, "");
    log_info(&format!(
        "Computing AI denoise preview: photo={:?} model={} max_dim={}",
        photo_path.file_name().unwrap_or_default(),
        model_id,
        max_dim
    ));

    let img = decode_image_full(photo_path)?;
    let (ow, oh) = img.dimensions();
    let resized = if ow > max_dim || oh > max_dim {
        img.resize(max_dim, max_dim, FilterType::CatmullRom)
    } else {
        img
    };

    let (w, h, src) = dynamic_to_rgb_f32(&resized);
    let denoised = if is_model_installed(model_id) {
        run_scunet_tiled_with_progress(w as usize, h as usize, &src, model_id, app)?
    } else {
        emit_denoise_progress(app, model_id, "processing", 1, 1, 55.0, "Edge-Aware CPU");
        let res = classical_denoise_rgb(w as usize, h as usize, &src, 70.0, 85.0, 45.0);
        emit_denoise_progress(app, model_id, "done", 1, 1, 100.0, "Edge-Aware CPU");
        res
    };

    let rgb8 = rgb_f32_to_rgb8(w, h, &denoised);
    if let Some(parent) = cache_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let tmp_path = cache_path.with_extension("tmp.png");
    if rgb8.save(&tmp_path).is_ok() {
        let _ = fs::rename(&tmp_path, &cache_path);
    }

    let mut buf = Cursor::new(Vec::new());
    let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, 96);
    enc.encode_image(&rgb8).map_err(|e| e.to_string())?;
    Ok(buf.into_inner())
}

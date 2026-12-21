use crate::media::{
    extract_jpeg_exif_app1_normalized, inject_jpeg_app1_segment, read_exif_summary,
    rgb_f32_to_rgb16, rgb_f32_to_rgb8,
};
use crate::pipeline::render_full_pipeline;
use crate::sidecar::load_recipe;
use image::imageops::FilterType;
use image::{DynamicImage, ImageFormat, Rgb, RgbImage};
use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::{AppHandle, Emitter};

static EXPORT_CANCEL: Lazy<Arc<AtomicBool>> = Lazy::new(|| Arc::new(AtomicBool::new(false)));

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportConfig {
    pub output_dir: String,
    pub subfolder: String,
    pub naming_template: String,
    pub conflict_mode: String, // "rename" | "overwrite" | "skip"
    pub format: String,        // "jpeg" | "png" | "tiff8" | "tiff16" | "webp"
    pub quality: u8,
    pub resize_mode: String, // "original" | "long_edge" | "width" | "height" | "percent"
    pub resize_value: u32,
    pub output_sharpen: String, // "none" | "screen" | "print_low" | "print_high"
    pub color_space: String,
    pub keep_metadata: bool,
    pub watermark_text: String,
    pub watermark_position: String,
    pub watermark_opacity: f32,
    pub watermark_size: u32,
    #[serde(default)]
    pub watermark_logo_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportProgressEvent {
    pub job_id: String,
    pub current: usize,
    pub total: usize,
    pub current_file: String,
    pub status: String,
    pub error: Option<String>,
}

pub fn cancel_export() {
    EXPORT_CANCEL.store(true, Ordering::SeqCst);
}

fn format_extension(fmt: &str) -> &'static str {
    match fmt {
        "png" => "png",
        "tiff8" | "tiff16" => "tif",
        "webp" => "webp",
        _ => "jpg",
    }
}

fn resolve_output_path(
    src_path: &Path,
    cfg: &ExportConfig,
    seq: usize,
    camera: &str,
    copy_suffix: Option<&str>,
) -> Result<Option<PathBuf>, String> {
    let (real_path, _) = crate::sidecar::split_virtual_path(src_path);
    let src_path = real_path.as_path();
    let base_dir = if cfg.output_dir.trim().is_empty() {
        src_path.parent().unwrap_or_else(|| Path::new(".")).to_path_buf()
    } else {
        PathBuf::from(&cfg.output_dir)
    };
    let target_dir = if cfg.subfolder.trim().is_empty() {
        base_dir
    } else {
        base_dir.join(cfg.subfolder.trim())
    };
    fs::create_dir_all(&target_dir).map_err(|e| format!("Cannot create export dir: {}", e))?;

    let orig = src_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("photo");
    let date = chrono::Local::now().format("%Y-%m-%d").to_string();
    let cam_clean: String = camera
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();

    let template = if cfg.naming_template.trim().is_empty() {
        "{orig}_edited"
    } else {
        cfg.naming_template.trim()
    };

    let mut stem = template
        .replace("{orig}", orig)
        .replace("{date}", &date)
        .replace("{seq}", &format!("{:04}", seq))
        .replace("{camera}", if cam_clean.is_empty() { "camera" } else { &cam_clean });

    if let Some(suffix) = copy_suffix {
        let clean_sfx: String = suffix
            .trim()
            .chars()
            .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
            .collect();
        let clean_sfx = clean_sfx.trim_matches('_');
        if !clean_sfx.is_empty() {
            stem.push('_');
            stem.push_str(clean_sfx);
        }
    }

    let ext = format_extension(&cfg.format);
    let mut candidate = target_dir.join(format!("{}.{}", stem, ext));

    if candidate.exists() {
        match cfg.conflict_mode.as_str() {
            "skip" => return Ok(None),
            "overwrite" => {}
            _ => {
                let mut n = 2usize;
                while candidate.exists() {
                    candidate = target_dir.join(format!("{}_{}.{}", stem, n, ext));
                    n += 1;
                }
            }
        }
    }
    Ok(Some(candidate))
}

fn compute_target_size(w: u32, h: u32, mode: &str, val: u32) -> (u32, u32) {
    if val == 0 {
        return (w, h);
    }
    match mode {
        "long_edge" => {
            let long = w.max(h);
            if long <= val {
                return (w, h);
            }
            let scale = val as f32 / long as f32;
            (
                ((w as f32 * scale).round() as u32).max(1),
                ((h as f32 * scale).round() as u32).max(1),
            )
        }
        "width" => {
            if w <= val {
                return (w, h);
            }
            let scale = val as f32 / w as f32;
            (val, ((h as f32 * scale).round() as u32).max(1))
        }
        "height" => {
            if h <= val {
                return (w, h);
            }
            let scale = val as f32 / h as f32;
            (((w as f32 * scale).round() as u32).max(1), val)
        }
        "percent" => {
            let scale = (val.clamp(5, 400) as f32) / 100.0;
            (
                ((w as f32 * scale).round() as u32).max(1),
                ((h as f32 * scale).round() as u32).max(1),
            )
        }
        _ => (w, h),
    }
}

/// Crisp 5x7 built-in bitmap font renderer for text watermarks (zero external font file dependencies).
fn glyph_5x7(ch: char) -> [u8; 7] {
    match ch.to_ascii_uppercase() {
        'A' => [0x0E, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'B' => [0x1E, 0x11, 0x11, 0x1E, 0x11, 0x11, 0x1E],
        'C' => [0x0E, 0x11, 0x10, 0x10, 0x10, 0x11, 0x0E],
        'D' => [0x1C, 0x12, 0x11, 0x11, 0x11, 0x12, 0x1C],
        'E' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x1F],
        'F' => [0x1F, 0x10, 0x10, 0x1E, 0x10, 0x10, 0x10],
        'G' => [0x0E, 0x11, 0x10, 0x17, 0x11, 0x11, 0x0F],
        'H' => [0x11, 0x11, 0x11, 0x1F, 0x11, 0x11, 0x11],
        'I' => [0x0E, 0x04, 0x04, 0x04, 0x04, 0x04, 0x0E],
        'J' => [0x07, 0x02, 0x02, 0x02, 0x12, 0x12, 0x0C],
        'K' => [0x11, 0x12, 0x14, 0x18, 0x14, 0x12, 0x11],
        'L' => [0x10, 0x10, 0x10, 0x10, 0x10, 0x10, 0x1F],
        'M' => [0x11, 0x1B, 0x15, 0x15, 0x11, 0x11, 0x11],
        'N' => [0x11, 0x19, 0x15, 0x13, 0x11, 0x11, 0x11],
        'O' => [0x0E, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        'P' => [0x1E, 0x11, 0x11, 0x1E, 0x10, 0x10, 0x10],
        'Q' => [0x0E, 0x11, 0x11, 0x11, 0x15, 0x12, 0x0D],
        'R' => [0x1E, 0x11, 0x11, 0x1E, 0x14, 0x12, 0x11],
        'S' => [0x0F, 0x10, 0x10, 0x0E, 0x01, 0x01, 0x1E],
        'T' => [0x1F, 0x04, 0x04, 0x04, 0x04, 0x04, 0x04],
        'U' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x0E],
        'V' => [0x11, 0x11, 0x11, 0x11, 0x11, 0x0A, 0x04],
        'W' => [0x11, 0x11, 0x11, 0x15, 0x15, 0x1B, 0x11],
        'X' => [0x11, 0x11, 0x0A, 0x04, 0x0A, 0x11, 0x11],
        'Y' => [0x11, 0x11, 0x0A, 0x04, 0x04, 0x04, 0x04],
        'Z' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x10, 0x1F],
        '0' => [0x0E, 0x11, 0x13, 0x15, 0x19, 0x11, 0x0E],
        '1' => [0x04, 0x0C, 0x04, 0x04, 0x04, 0x04, 0x0E],
        '2' => [0x0E, 0x11, 0x01, 0x02, 0x04, 0x08, 0x1F],
        '3' => [0x1E, 0x01, 0x01, 0x0E, 0x01, 0x01, 0x1E],
        '4' => [0x02, 0x06, 0x0A, 0x12, 0x1F, 0x02, 0x02],
        '5' => [0x1F, 0x10, 0x1E, 0x01, 0x01, 0x11, 0x0E],
        '6' => [0x0E, 0x10, 0x1E, 0x11, 0x11, 0x11, 0x0E],
        '7' => [0x1F, 0x01, 0x02, 0x04, 0x08, 0x08, 0x08],
        '8' => [0x0E, 0x11, 0x11, 0x0E, 0x11, 0x11, 0x0E],
        '9' => [0x0E, 0x11, 0x11, 0x0F, 0x01, 0x02, 0x0C],
        '.' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x0C, 0x0C],
        ',' => [0x00, 0x00, 0x00, 0x00, 0x04, 0x04, 0x08],
        ':' => [0x00, 0x0C, 0x0C, 0x00, 0x0C, 0x0C, 0x00],
        '!' => [0x04, 0x04, 0x04, 0x04, 0x04, 0x00, 0x04],
        '?' => [0x0E, 0x11, 0x01, 0x02, 0x04, 0x00, 0x04],
        '_' => [0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x1F],
        '(' => [0x02, 0x04, 0x08, 0x08, 0x08, 0x04, 0x02],
        ')' => [0x08, 0x04, 0x02, 0x02, 0x02, 0x04, 0x08],
        '&' => [0x0C, 0x12, 0x14, 0x08, 0x15, 0x12, 0x0D],
        '+' => [0x00, 0x04, 0x04, 0x1F, 0x04, 0x04, 0x00],
        '=' => [0x00, 0x00, 0x1F, 0x00, 0x1F, 0x00, 0x00],
        '\'' => [0x04, 0x04, 0x08, 0x00, 0x00, 0x00, 0x00],
        '"' => [0x0A, 0x0A, 0x14, 0x00, 0x00, 0x00, 0x00],
        'Ä' => [0x0A, 0x00, 0x0E, 0x11, 0x1F, 0x11, 0x11],
        'Ö' => [0x0A, 0x00, 0x0E, 0x11, 0x11, 0x11, 0x0E],
        'Å' => [0x04, 0x0A, 0x0E, 0x11, 0x1F, 0x11, 0x11],
        '-' => [0x00, 0x00, 0x00, 0x1F, 0x00, 0x00, 0x00],
        '/' => [0x01, 0x02, 0x02, 0x04, 0x08, 0x08, 0x10],
        '@' => [0x0E, 0x11, 0x17, 0x15, 0x17, 0x10, 0x0E],
        '©' => [0x0E, 0x11, 0x15, 0x14, 0x15, 0x11, 0x0E],
        _ => match ch {
            'ä' => [0x0A, 0x00, 0x0E, 0x11, 0x1F, 0x11, 0x11],
            'ö' => [0x0A, 0x00, 0x0E, 0x11, 0x11, 0x11, 0x0E],
            'å' => [0x04, 0x0A, 0x0E, 0x11, 0x1F, 0x11, 0x11],
            _ => [0x00; 7],
        },
    }
}

fn draw_watermark_logo_rgb8(img: &mut RgbImage, cfg: &ExportConfig) {
    let lp = cfg.watermark_logo_path.trim();
    if lp.is_empty() {
        return;
    }
    let Ok(logo_dyn) = image::open(lp) else {
        return;
    };
    let (w, h) = img.dimensions();
    let target_w = ((w.min(h) as f32) * (cfg.watermark_size.clamp(8, 200) as f32 / 140.0))
        .round()
        .clamp(24.0, (w / 2).max(24) as f32) as u32;
    let logo_rgba = logo_dyn
        .resize(target_w, target_w, FilterType::Lanczos3)
        .to_rgba8();
    let (lw, lh) = logo_rgba.dimensions();
    let margin = (w.min(h) / 36).max(16);
    let (x0, y0) = match cfg.watermark_position.as_str() {
        "top_left" => (margin, margin),
        "top_right" => (w.saturating_sub(lw + margin), margin),
        "bottom_left" => (margin, h.saturating_sub(lh + margin)),
        "center" => (w.saturating_sub(lw) / 2, h.saturating_sub(lh) / 2),
        _ => (w.saturating_sub(lw + margin), h.saturating_sub(lh + margin)),
    };
    let opacity = (cfg.watermark_opacity / 100.0).clamp(0.05, 1.0);
    for ly in 0..lh {
        let dy = y0 + ly;
        if dy >= h {
            continue;
        }
        for lx in 0..lw {
            let dx = x0 + lx;
            if dx >= w {
                continue;
            }
            let sp = logo_rgba.get_pixel(lx, ly);
            let a = (sp[3] as f32 / 255.0) * opacity;
            if a <= 0.005 {
                continue;
            }
            let dp = img.get_pixel_mut(dx, dy);
            *dp = Rgb([
                (dp[0] as f32 * (1.0 - a) + sp[0] as f32 * a) as u8,
                (dp[1] as f32 * (1.0 - a) + sp[1] as f32 * a) as u8,
                (dp[2] as f32 * (1.0 - a) + sp[2] as f32 * a) as u8,
            ]);
        }
    }
}

fn draw_watermark_rgb8(img: &mut RgbImage, cfg: &ExportConfig) {
    if !cfg.watermark_logo_path.trim().is_empty() {
        draw_watermark_logo_rgb8(img, cfg);
    }
    let text = cfg.watermark_text.trim();
    if text.is_empty() {
        return;
    }
    let (w, h) = img.dimensions();
    let scale = ((cfg.watermark_size as f32 / 7.0) * (w.min(h) as f32 / 1200.0).max(0.6))
        .round()
        .clamp(1.0, 14.0) as u32;
    let char_w = 6 * scale;
    let text_w = (text.chars().count() as u32) * char_w;
    let text_h = 7 * scale;
    let margin = (w.min(h) / 36).max(16);

    let (x0, y0) = match cfg.watermark_position.as_str() {
        "top_left" => (margin, margin),
        "top_right" => (w.saturating_sub(text_w + margin), margin),
        "bottom_left" => (margin, h.saturating_sub(text_h + margin)),
        "center" => (
            w.saturating_sub(text_w) / 2,
            h.saturating_sub(text_h) / 2,
        ),
        _ => (
            w.saturating_sub(text_w + margin),
            h.saturating_sub(text_h + margin),
        ),
    };

    let alpha = (cfg.watermark_opacity / 100.0).clamp(0.05, 1.0);

    for (ci, ch) in text.chars().enumerate() {
        let rows = glyph_5x7(ch);
        let gx = x0 + (ci as u32) * char_w;
        for (ry, bits) in rows.iter().enumerate() {
            for rx in 0..5u32 {
                if (bits >> (4 - rx)) & 1 == 1 {
                    for sy in 0..scale {
                        for sx in 0..scale {
                            // Subtle dark drop shadow
                            let shx = gx + rx * scale + sx + scale / 2 + 1;
                            let shy = y0 + (ry as u32) * scale + sy + scale / 2 + 1;
                            if shx < w && shy < h {
                                let p = img.get_pixel_mut(shx, shy);
                                let sa = alpha * 0.45;
                                *p = Rgb([
                                    (p[0] as f32 * (1.0 - sa)) as u8,
                                    (p[1] as f32 * (1.0 - sa)) as u8,
                                    (p[2] as f32 * (1.0 - sa)) as u8,
                                ]);
                            }
                            // White glyph foreground
                            let px = gx + rx * scale + sx;
                            let py = y0 + (ry as u32) * scale + sy;
                            if px < w && py < h {
                                let p = img.get_pixel_mut(px, py);
                                *p = Rgb([
                                    (p[0] as f32 * (1.0 - alpha) + 255.0 * alpha) as u8,
                                    (p[1] as f32 * (1.0 - alpha) + 255.0 * alpha) as u8,
                                    (p[2] as f32 * (1.0 - alpha) + 255.0 * alpha) as u8,
                                ]);
                            }
                        }
                    }
                }
            }
        }
    }
}

fn draw_watermark_logo_rgb16(
    img: &mut image::ImageBuffer<Rgb<u16>, Vec<u16>>,
    cfg: &ExportConfig,
) {
    let lp = cfg.watermark_logo_path.trim();
    if lp.is_empty() {
        return;
    }
    let Ok(logo_dyn) = image::open(lp) else {
        return;
    };
    let (w, h) = img.dimensions();
    let target_w = ((w.min(h) as f32) * (cfg.watermark_size.clamp(8, 200) as f32 / 140.0))
        .round()
        .clamp(24.0, (w / 2).max(24) as f32) as u32;
    let logo_rgba = logo_dyn
        .resize(target_w, target_w, FilterType::Lanczos3)
        .to_rgba8();
    let (lw, lh) = logo_rgba.dimensions();
    let margin = (w.min(h) / 36).max(16);
    let (x0, y0) = match cfg.watermark_position.as_str() {
        "top_left" => (margin, margin),
        "top_right" => (w.saturating_sub(lw + margin), margin),
        "bottom_left" => (margin, h.saturating_sub(lh + margin)),
        "center" => (w.saturating_sub(lw) / 2, h.saturating_sub(lh) / 2),
        _ => (w.saturating_sub(lw + margin), h.saturating_sub(lh + margin)),
    };
    let opacity = (cfg.watermark_opacity / 100.0).clamp(0.05, 1.0);
    for ly in 0..lh {
        let dy = y0 + ly;
        if dy >= h {
            continue;
        }
        for lx in 0..lw {
            let dx = x0 + lx;
            if dx >= w {
                continue;
            }
            let sp = logo_rgba.get_pixel(lx, ly);
            let a = (sp[3] as f32 / 255.0) * opacity;
            if a <= 0.005 {
                continue;
            }
            let dp = img.get_pixel_mut(dx, dy);
            *dp = Rgb([
                (dp[0] as f32 * (1.0 - a) + (sp[0] as f32 * 257.0) * a) as u16,
                (dp[1] as f32 * (1.0 - a) + (sp[1] as f32 * 257.0) * a) as u16,
                (dp[2] as f32 * (1.0 - a) + (sp[2] as f32 * 257.0) * a) as u16,
            ]);
        }
    }
}

fn draw_watermark_rgb16(
    img: &mut image::ImageBuffer<Rgb<u16>, Vec<u16>>,
    cfg: &ExportConfig,
) {
    if !cfg.watermark_logo_path.trim().is_empty() {
        draw_watermark_logo_rgb16(img, cfg);
    }
    let text = cfg.watermark_text.trim();
    if text.is_empty() {
        return;
    }
    let (w, h) = img.dimensions();
    let scale = ((cfg.watermark_size as f32 / 7.0) * (w.min(h) as f32 / 1200.0).max(0.6))
        .round()
        .clamp(1.0, 14.0) as u32;
    let char_w = 6 * scale;
    let text_w = (text.chars().count() as u32) * char_w;
    let text_h = 7 * scale;
    let margin = (w.min(h) / 36).max(16);

    let (x0, y0) = match cfg.watermark_position.as_str() {
        "top_left" => (margin, margin),
        "top_right" => (w.saturating_sub(text_w + margin), margin),
        "bottom_left" => (margin, h.saturating_sub(text_h + margin)),
        "center" => (
            w.saturating_sub(text_w) / 2,
            h.saturating_sub(text_h) / 2,
        ),
        _ => (
            w.saturating_sub(text_w + margin),
            h.saturating_sub(text_h + margin),
        ),
    };

    let alpha = (cfg.watermark_opacity / 100.0).clamp(0.05, 1.0);
    for (ci, ch) in text.chars().enumerate() {
        let rows = glyph_5x7(ch);
        let gx = x0 + (ci as u32) * char_w;
        for (ry, bits) in rows.iter().enumerate() {
            for rx in 0..5u32 {
                if (bits >> (4 - rx)) & 1 == 1 {
                    for sy in 0..scale {
                        for sx in 0..scale {
                            let shx = gx + rx * scale + sx + scale / 2 + 1;
                            let shy = y0 + (ry as u32) * scale + sy + scale / 2 + 1;
                            if shx < w && shy < h {
                                let p = img.get_pixel_mut(shx, shy);
                                let sa = alpha * 0.45;
                                *p = Rgb([
                                    (p[0] as f32 * (1.0 - sa)) as u16,
                                    (p[1] as f32 * (1.0 - sa)) as u16,
                                    (p[2] as f32 * (1.0 - sa)) as u16,
                                ]);
                            }
                            let px = gx + rx * scale + sx;
                            let py = y0 + (ry as u32) * scale + sy;
                            if px < w && py < h {
                                let p = img.get_pixel_mut(px, py);
                                *p = Rgb([
                                    (p[0] as f32 * (1.0 - alpha) + 65535.0 * alpha) as u16,
                                    (p[1] as f32 * (1.0 - alpha) + 65535.0 * alpha) as u16,
                                    (p[2] as f32 * (1.0 - alpha) + 65535.0 * alpha) as u16,
                                ]);
                            }
                        }
                    }
                }
            }
        }
    }
}

fn unsharpen_rgb16(
    src: &image::ImageBuffer<Rgb<u16>, Vec<u16>>,
    amount: f32,
) -> image::ImageBuffer<Rgb<u16>, Vec<u16>> {
    let (w, h) = src.dimensions();
    if w < 3 || h < 3 || amount <= 0.01 {
        return src.clone();
    }
    let mut out = src.clone();
    let k = (amount * 0.35).clamp(0.05, 0.9);
    for y in 1..(h - 1) {
        for x in 1..(w - 1) {
            let c = src.get_pixel(x, y);
            let mut dst = [0u16; 3];
            for ch in 0..3 {
                let avg = (src.get_pixel(x - 1, y)[ch] as f32
                    + src.get_pixel(x + 1, y)[ch] as f32
                    + src.get_pixel(x, y - 1)[ch] as f32
                    + src.get_pixel(x, y + 1)[ch] as f32)
                    * 0.25;
                let v = c[ch] as f32 + (c[ch] as f32 - avg) * k;
                dst[ch] = v.round().clamp(0.0, 65535.0) as u16;
            }
            out.put_pixel(x, y, Rgb(dst));
        }
    }
    out
}

pub fn export_single_photo(
    photo_path: &Path,
    cfg: &ExportConfig,
    seq: usize,
) -> Result<Option<PathBuf>, String> {
    let (exif, _) = read_exif_summary(photo_path);
    let recipe = load_recipe(photo_path);
    let (_, vc_id) = crate::sidecar::split_virtual_path(photo_path);
    let copy_suffix = vc_id.as_ref().map(|id| {
        recipe
            .copy_name
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .map(|s| s.to_string())
            .unwrap_or_else(|| format!("Copy_{}", id))
    });
    let Some(out_path) =
        resolve_output_path(photo_path, cfg, seq, &exif.camera, copy_suffix.as_deref())?
    else {
        return Ok(None);
    };

    let (w, h, rgb) = render_full_pipeline(photo_path, &recipe)?;
    let (tw, th) = compute_target_size(w, h, &cfg.resize_mode, cfg.resize_value);

    // Output sharpening strength
    let sharpen_sigma = match cfg.output_sharpen.as_str() {
        "screen" => 0.7f32,
        "print_low" => 1.0f32,
        "print_high" => 1.4f32,
        _ => 0.0f32,
    };

    if cfg.format == "tiff16" {
        let mut img16 = rgb_f32_to_rgb16(w, h, &rgb);
        if tw != w || th != h {
            img16 = image::imageops::resize(&img16, tw, th, FilterType::Lanczos3);
        }
        if sharpen_sigma > 0.0 {
            img16 = unsharpen_rgb16(&img16, sharpen_sigma);
        }
        draw_watermark_rgb16(&mut img16, cfg);
        DynamicImage::ImageRgb16(img16)
            .save_with_format(&out_path, ImageFormat::Tiff)
            .map_err(|e| format!("Failed saving 16-bit TIFF: {}", e))?;
        return Ok(Some(out_path));
    }

    let mut img8 = rgb_f32_to_rgb8(w, h, &rgb);
    if tw != w || th != h {
        img8 = image::imageops::resize(&img8, tw, th, FilterType::Lanczos3);
    }
    if sharpen_sigma > 0.0 {
        let dyn_img = DynamicImage::ImageRgb8(img8).unsharpen(sharpen_sigma, 2);
        img8 = dyn_img.to_rgb8();
    }
    draw_watermark_rgb8(&mut img8, cfg);

fn crc32_ieee(data: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &b in data {
        crc ^= b as u32;
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg() & 0xEDB8_8320;
            crc = (crc >> 1) ^ mask;
        }
    }
    !crc
}

/// Inserts a valid PNG `tEXt` chunk right before `IEND` so camera/software metadata travels into PNG exports.
fn inject_png_text_chunk(png: &[u8], keyword: &str, value: &str) -> Vec<u8> {
    if png.len() < 12 || &png[0..8] != b"\x89PNG\r\n\x1a\n" || value.is_empty() {
        return png.to_vec();
    }
    // Locate IEND chunk (always the final 12 bytes in valid PNGs)
    let iend_pos = png.len().saturating_sub(12);
    if &png[iend_pos + 4..iend_pos + 8] != b"IEND" {
        return png.to_vec();
    }
    let mut payload = Vec::with_capacity(keyword.len() + 1 + value.len());
    payload.extend_from_slice(keyword.as_bytes());
    payload.push(0);
    payload.extend_from_slice(value.as_bytes());

    let mut chunk_body = Vec::with_capacity(4 + payload.len());
    chunk_body.extend_from_slice(b"tEXt");
    chunk_body.extend_from_slice(&payload);
    let crc = crc32_ieee(&chunk_body);

    let mut out = Vec::with_capacity(png.len() + 12 + payload.len());
    out.extend_from_slice(&png[..iend_pos]);
    out.extend_from_slice(&(payload.len() as u32).to_be_bytes());
    out.extend_from_slice(&chunk_body);
    out.extend_from_slice(&crc.to_be_bytes());
    out.extend_from_slice(&png[iend_pos..]);
    out
}

/// Builds a minimal valid ICC v2 matrix+TRC RGB profile for `srgb`, `display_p3`, or `adobe_rgb`
/// and wraps it as a JPEG APP2 `ICC_PROFILE\0\x01\x01` segment.
fn build_jpeg_icc_app2_segment(color_space: &str) -> Vec<u8> {
    let (desc, r_xyz, g_xyz, b_xyz, gamma_fixed) = match color_space {
        "display_p3" => (
            "Display P3",
            (0.5151f32, 0.2412f32, -0.0011f32),
            (0.2920f32, 0.6922f32, 0.0419f32),
            (0.1571f32, 0.0666f32, 0.7841f32),
            563u16, // ~2.2
        ),
        "adobe_rgb" => (
            "Adobe RGB (1998)",
            (0.6097f32, 0.3111f32, 0.0195f32),
            (0.2053f32, 0.6257f32, 0.0609f32),
            (0.1492f32, 0.0632f32, 0.7446f32),
            563u16, // 2.1992
        ),
        _ => (
            "sRGB IEC61966-2.1",
            (0.4360f32, 0.2225f32, 0.0139f32),
            (0.3851f32, 0.7169f32, 0.0971f32),
            (0.1431f32, 0.0606f32, 0.7141f32),
            563u16, // ~2.2
        ),
    };
    let s15f16 = |v: f32| -> [u8; 4] { ((v * 65536.0).round() as i32).to_be_bytes() };
    let write_xyz = |xyz: (f32, f32, f32)| -> Vec<u8> {
        let mut v = Vec::with_capacity(20);
        v.extend_from_slice(b"XYZ \0\0\0\0");
        v.extend_from_slice(&s15f16(xyz.0));
        v.extend_from_slice(&s15f16(xyz.1));
        v.extend_from_slice(&s15f16(xyz.2));
        v
    };
    let desc_bytes = desc.as_bytes();
    let mut desc_tag = Vec::new();
    desc_tag.extend_from_slice(b"desc\0\0\0\0");
    desc_tag.extend_from_slice(&((desc_bytes.len() + 1) as u32).to_be_bytes());
    desc_tag.extend_from_slice(desc_bytes);
    desc_tag.push(0);
    desc_tag.extend_from_slice(&[0u8; 11]); // minimal trailer
    while desc_tag.len() % 4 != 0 {
        desc_tag.push(0);
    }
    let mut wtpt = write_xyz((0.9505, 1.0, 1.0890));
    wtpt.truncate(20);
    let r_tag = write_xyz(r_xyz);
    let g_tag = write_xyz(g_xyz);
    let b_tag = write_xyz(b_xyz);
    let mut trc_tag = Vec::with_capacity(16);
    trc_tag.extend_from_slice(b"curv\0\0\0\0");
    trc_tag.extend_from_slice(&1u32.to_be_bytes());
    trc_tag.extend_from_slice(&gamma_fixed.to_be_bytes());
    trc_tag.extend_from_slice(&[0u8, 0u8]);

    // Header (128) + tag count (4) + 6 tags * 12 (72) = 204
    let mut icc = vec![0u8; 204];
    let mut offsets = Vec::new();
    let tags: [(&[u8; 4], &[u8]); 8] = [
        (b"desc", &desc_tag),
        (b"wtpt", &wtpt),
        (b"rXYZ", &r_tag),
        (b"gXYZ", &g_tag),
        (b"bXYZ", &b_tag),
        (b"rTRC", &trc_tag),
        (b"gTRC", &trc_tag),
        (b"bTRC", &trc_tag),
    ];
    icc.resize(128 + 4 + tags.len() * 12, 0);
    let mut data_off = icc.len();
    for (sig, data) in &tags {
        if *sig == b"gTRC" || *sig == b"bTRC" {
            // Reuse rTRC bytes
            let prev: (u32, u32) = offsets[5];
            offsets.push(prev);
        } else {
            offsets.push((data_off as u32, data.len() as u32));
            icc.extend_from_slice(data);
            data_off += data.len();
        }
    }
    let total_len = icc.len() as u32;
    icc[0..4].copy_from_slice(&total_len.to_be_bytes());
    icc[8..12].copy_from_slice(&[2, 0x10, 0, 0]); // ICC v2.1
    icc[12..16].copy_from_slice(b"mntr");
    icc[16..20].copy_from_slice(b"RGB ");
    icc[20..24].copy_from_slice(b"XYZ ");
    icc[36..40].copy_from_slice(b"acsp");
    icc[68..72].copy_from_slice(&s15f16(0.9642));
    icc[72..76].copy_from_slice(&s15f16(1.0));
    icc[76..80].copy_from_slice(&s15f16(0.8249));
    icc[128..132].copy_from_slice(&(tags.len() as u32).to_be_bytes());
    for (i, (sig, _)) in tags.iter().enumerate() {
        let base = 132 + i * 12;
        icc[base..base + 4].copy_from_slice(*sig);
        icc[base + 4..base + 8].copy_from_slice(&offsets[i].0.to_be_bytes());
        icc[base + 8..base + 12].copy_from_slice(&offsets[i].1.to_be_bytes());
    }

    let payload_len = 14 + icc.len();
    let mut app2 = Vec::with_capacity(4 + payload_len);
    app2.extend_from_slice(&[0xFF, 0xE2]);
    app2.extend_from_slice(&((payload_len + 2) as u16).to_be_bytes());
    app2.extend_from_slice(b"ICC_PROFILE\0\x01\x01");
    app2.extend_from_slice(&icc);
    app2
}

    match cfg.format.as_str() {
        "png" => {
            let mut png_buf = std::io::Cursor::new(Vec::new());
            DynamicImage::ImageRgb8(img8)
                .write_to(&mut png_buf, ImageFormat::Png)
                .map_err(|e| format!("PNG encode failed: {}", e))?;
            let mut bytes = png_buf.into_inner();
            if cfg.keep_metadata {
                let summary = format!(
                    "Kehys RAW | {} | {} | {} | {}",
                    exif.camera, exif.lens, exif.shutter_speed, exif.iso
                );
                bytes = inject_png_text_chunk(&bytes, "Description", &summary);
            }
            fs::write(&out_path, &bytes).map_err(|e| format!("PNG save failed: {}", e))?;
        }
        "tiff8" => {
            DynamicImage::ImageRgb8(img8)
                .save_with_format(&out_path, ImageFormat::Tiff)
                .map_err(|e| format!("TIFF save failed: {}", e))?;
        }
        "webp" => {
            DynamicImage::ImageRgb8(img8)
                .save_with_format(&out_path, ImageFormat::WebP)
                .map_err(|e| format!("WebP save failed: {}", e))?;
        }
        _ => {
            let mut jpeg_buf = std::io::Cursor::new(Vec::new());
            let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(
                &mut jpeg_buf,
                cfg.quality.clamp(10, 100),
            );
            enc.encode_image(&img8)
                .map_err(|e| format!("JPEG encode failed: {}", e))?;
            let mut bytes = jpeg_buf.into_inner();
            // Always embed selected ICC profile (sRGB, Display P3, or Adobe RGB)
            let app2_icc = build_jpeg_icc_app2_segment(&cfg.color_space);
            bytes = inject_jpeg_app1_segment(&bytes, &app2_icc);
            if cfg.keep_metadata {
                if let Some(app1) = extract_jpeg_exif_app1_normalized(photo_path) {
                    bytes = inject_jpeg_app1_segment(&bytes, &app1);
                }
            }
            fs::write(&out_path, &bytes).map_err(|e| format!("JPEG write failed: {}", e))?;
        }
    }

    Ok(Some(out_path))
}

pub async fn run_batch_export(
    app: AppHandle,
    job_id: String,
    paths: Vec<String>,
    config: ExportConfig,
) -> Result<Vec<String>, String> {
    EXPORT_CANCEL.store(false, Ordering::SeqCst);
    let total = paths.len();
    let mut exported = Vec::new();

    for (idx, p_str) in paths.into_iter().enumerate() {
        if EXPORT_CANCEL.load(Ordering::SeqCst) {
            let _ = app.emit(
                "export-progress",
                ExportProgressEvent {
                    job_id,
                    current: idx,
                    total,
                    current_file: p_str,
                    status: "cancelled".to_string(),
                    error: None,
                },
            );
            return Ok(exported);
        }

        let name = Path::new(&p_str)
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or(&p_str)
            .to_string();

        let _ = app.emit(
            "export-progress",
            ExportProgressEvent {
                job_id: job_id.clone(),
                current: idx + 1,
                total,
                current_file: name.clone(),
                status: "running".to_string(),
                error: None,
            },
        );

        let cfg_clone = config.clone();
        let path_clone = p_str.clone();
        let res = tokio::task::spawn_blocking(move || {
            export_single_photo(Path::new(&path_clone), &cfg_clone, idx + 1)
        })
        .await
        .map_err(|e| e.to_string())?;

        match res {
            Ok(Some(out_p)) => exported.push(out_p.to_string_lossy().to_string()),
            Ok(None) => {}
            Err(err) => {
                let _ = app.emit(
                    "export-progress",
                    ExportProgressEvent {
                        job_id: job_id.clone(),
                        current: idx + 1,
                        total,
                        current_file: name,
                        status: "error".to_string(),
                        error: Some(err.clone()),
                    },
                );
                return Err(err);
            }
        }
    }

    let _ = app.emit(
        "export-progress",
        ExportProgressEvent {
            job_id,
            current: total,
            total,
            current_file: "Complete".to_string(),
            status: "done".to_string(),
            error: None,
        },
    );

    Ok(exported)
}

use crate::denoise::{classical_denoise_rgb, run_scunet_tiled};
use crate::media::{decode_image_full, dynamic_to_rgb_f32};
use crate::models::is_model_installed;
use crate::recipe::{
    ColorWheel, EditRecipe, HslChannel, LocalAdjustments, MaskBlendOp, MaskLayer, MaskShape,
};
use crate::sidecar::load_mask_png;
use image::imageops::FilterType;
use rayon::prelude::*;
use std::path::Path;

/// Evaluate monotone Fritsch-Carlson cubic Hermite spline for tone curve LUT (256 entries).
pub fn build_curve_lut(points: &[[f32; 2]]) -> [f32; 256] {
    let mut pts = points.to_vec();
    pts.sort_by(|a, b| a[0].partial_cmp(&b[0]).unwrap_or(std::cmp::Ordering::Equal));
    if pts.len() < 2 {
        let mut lut = [0.0f32; 256];
        for i in 0..256 {
            lut[i] = i as f32 / 255.0;
        }
        return lut;
    }

    let n = pts.len();
    let mut dx = vec![0.0f32; n - 1];
    let mut dy = vec![0.0f32; n - 1];
    let mut slope = vec![0.0f32; n - 1];
    for i in 0..(n - 1) {
        dx[i] = (pts[i + 1][0] - pts[i][0]).max(1e-5);
        dy[i] = pts[i + 1][1] - pts[i][1];
        slope[i] = dy[i] / dx[i];
    }

    let mut m = vec![0.0f32; n];
    m[0] = slope[0];
    m[n - 1] = slope[n - 2];
    for i in 1..(n - 1) {
        if slope[i - 1] * slope[i] <= 0.0 {
            m[i] = 0.0;
        } else {
            m[i] = 0.5 * (slope[i - 1] + slope[i]);
        }
    }
    for i in 0..(n - 1) {
        if slope[i].abs() < 1e-6 {
            m[i] = 0.0;
            m[i + 1] = 0.0;
        } else {
            let a = m[i] / slope[i];
            let b = m[i + 1] / slope[i];
            let s = a * a + b * b;
            if s > 9.0 {
                let t = 3.0 / s.sqrt();
                m[i] = t * a * slope[i];
                m[i + 1] = t * b * slope[i];
            }
        }
    }

    let mut lut = [0.0f32; 256];
    for i in 0..256 {
        let x = i as f32 / 255.0;
        if x <= pts[0][0] {
            lut[i] = pts[0][1].clamp(0.0, 1.0);
            continue;
        }
        if x >= pts[n - 1][0] {
            lut[i] = pts[n - 1][1].clamp(0.0, 1.0);
            continue;
        }
        let mut seg = 0;
        for j in 0..(n - 1) {
            if x >= pts[j][0] && x <= pts[j + 1][0] {
                seg = j;
                break;
            }
        }
        let h = dx[seg];
        let t = (x - pts[seg][0]) / h;
        let t2 = t * t;
        let t3 = t2 * t;
        let h00 = 2.0 * t3 - 3.0 * t2 + 1.0;
        let h10 = t3 - 2.0 * t2 + t;
        let h01 = -2.0 * t3 + 3.0 * t2;
        let h11 = t3 - t2;
        let y = h00 * pts[seg][1] + h10 * h * m[seg] + h01 * pts[seg + 1][1] + h11 * h * m[seg + 1];
        lut[i] = y.clamp(0.0, 1.0);
    }
    lut
}

#[inline]
fn sample_lut(lut: &[f32; 256], v: f32) -> f32 {
    let f = v.clamp(0.0, 1.0) * 255.0;
    let i0 = (f.floor() as usize).min(255);
    let i1 = (i0 + 1).min(255);
    let frac = f - i0 as f32;
    lut[i0] * (1.0 - frac) + lut[i1] * frac
}

#[inline]
fn rgb_to_hsl(r: f32, g: f32, b: f32) -> (f32, f32, f32) {
    let max = r.max(g).max(b);
    let min = r.min(g).min(b);
    let l = 0.5 * (max + min);
    let d = max - min;
    if d < 1e-6 {
        return (0.0, 0.0, l);
    }
    let s = if l > 0.5 {
        d / (2.0 - max - min).max(1e-6)
    } else {
        d / (max + min).max(1e-6)
    };
    let mut h = if (max - r).abs() < 1e-6 {
        (g - b) / d + if g < b { 6.0 } else { 0.0 }
    } else if (max - g).abs() < 1e-6 {
        (b - r) / d + 2.0
    } else {
        (r - g) / d + 4.0
    };
    h /= 6.0;
    (h.rem_euclid(1.0), s.clamp(0.0, 1.0), l.clamp(0.0, 1.0))
}

#[inline]
fn hue_to_rgb(p: f32, q: f32, mut t: f32) -> f32 {
    if t < 0.0 {
        t += 1.0;
    }
    if t > 1.0 {
        t -= 1.0;
    }
    if t < 1.0 / 6.0 {
        return p + (q - p) * 6.0 * t;
    }
    if t < 0.5 {
        return q;
    }
    if t < 2.0 / 3.0 {
        return p + (q - p) * (2.0 / 3.0 - t) * 6.0;
    }
    p
}

#[inline]
fn hsl_to_rgb(h: f32, s: f32, l: f32) -> (f32, f32, f32) {
    if s < 1e-6 {
        return (l, l, l);
    }
    let q = if l < 0.5 {
        l * (1.0 + s)
    } else {
        l + s - l * s
    };
    let p = 2.0 * l - q;
    (
        hue_to_rgb(p, q, h + 1.0 / 3.0),
        hue_to_rgb(p, q, h),
        hue_to_rgb(p, q, h - 1.0 / 3.0),
    )
}

#[inline]
fn wheel_tint(wheel: &ColorWheel) -> (f32, f32, f32) {
    let s = (wheel.sat / 100.0).clamp(0.0, 1.0) * 0.35;
    let rad = wheel.hue.to_radians();
    let (r, g, b) = hsl_to_rgb((wheel.hue / 360.0).rem_euclid(1.0), 1.0, 0.5);
    let _ = rad;
    ((r - 0.5) * s, (g - 0.5) * s, (b - 0.5) * s)
}

#[inline]
fn smoothstep(edge0: f32, edge1: f32, x: f32) -> f32 {
    let t = ((x - edge0) / (edge1 - edge0).max(1e-6)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// Fast separable box blur on a 3-channel f32 image (used for Clarity, Dynamic Contrast, Glow, Unsharp Mask).
fn separable_blur_rgb(w: usize, h: usize, src: &[f32], radius: usize) -> Vec<f32> {
    if radius == 0 {
        return src.to_vec();
    }
    let r = radius as isize;
    let inv = 1.0 / (2 * radius + 1) as f32;

    let mut horiz = vec![0.0f32; w * h * 3];
    horiz.par_chunks_mut(w * 3).enumerate().for_each(|(y, row)| {
        let base = y * w * 3;
        for x in 0..w {
            let mut sr = 0.0f32;
            let mut sg = 0.0f32;
            let mut sb = 0.0f32;
            for dx in -r..=r {
                let nx = (x as isize + dx).clamp(0, (w - 1) as isize) as usize;
                let idx = base + nx * 3;
                sr += src[idx];
                sg += src[idx + 1];
                sb += src[idx + 2];
            }
            row[x * 3] = sr * inv;
            row[x * 3 + 1] = sg * inv;
            row[x * 3 + 2] = sb * inv;
        }
    });

    let mut out = vec![0.0f32; w * h * 3];
    out.par_chunks_mut(w * 3).enumerate().for_each(|(y, row)| {
        for x in 0..w {
            let mut sr = 0.0f32;
            let mut sg = 0.0f32;
            let mut sb = 0.0f32;
            for dy in -r..=r {
                let ny = (y as isize + dy).clamp(0, (h - 1) as isize) as usize;
                let idx = (ny * w + x) * 3;
                sr += horiz[idx];
                sg += horiz[idx + 1];
                sb += horiz[idx + 2];
            }
            row[x * 3] = sr * inv;
            row[x * 3 + 1] = sg * inv;
            row[x * 3 + 2] = sb * inv;
        }
    });
    out
}

/// Apply geometric transform (rotate90, flip, straighten, perspective keystone, and crop) to RGB f32 image.
fn apply_geometry(w: usize, h: usize, src: &[f32], recipe: &EditRecipe) -> (usize, usize, Vec<f32>) {
    let crop = &recipe.crop;
    let is_identity = crop.x.abs() < 1e-4
        && crop.y.abs() < 1e-4
        && (crop.w - 1.0).abs() < 1e-4
        && (crop.h - 1.0).abs() < 1e-4
        && crop.straighten.abs() < 1e-3
        && crop.rotate90 % 360 == 0
        && !crop.flip_h
        && !crop.flip_v
        && crop.perspective_v.abs() < 1e-2
        && crop.perspective_h.abs() < 1e-2;

    if is_identity {
        return (w, h, src.to_vec());
    }

    // First handle 90-degree rotations & flips cleanly
    let rot = crop.rotate90.rem_euclid(360);
    let (rw, rh) = if rot == 90 || rot == 270 {
        (h, w)
    } else {
        (w, h)
    };

    let out_w = ((rw as f32 * crop.w.clamp(0.05, 1.0)).round() as usize).max(16);
    let out_h = ((rh as f32 * crop.h.clamp(0.05, 1.0)).round() as usize).max(16);

    let angle = (-crop.straighten).to_radians();
    let cos_a = angle.cos();
    let sin_a = angle.sin();
    let aspect = rw as f32 / rh.max(1) as f32;
    let persp_v = crop.perspective_v / 100.0 * 0.25;
    let persp_h = crop.perspective_h / 100.0 * 0.25;

    let mut out = vec![0.0f32; out_w * out_h * 3];
    out.par_chunks_mut(out_w * 3).enumerate().for_each(|(oy, row)| {
        let ny = crop.y + (oy as f32 + 0.5) / out_h as f32 * crop.h;
        for ox in 0..out_w {
            let nx = crop.x + (ox as f32 + 0.5) / out_w as f32 * crop.w;

            // Perspective warp around center
            let mut u = nx - 0.5;
            let mut v = ny - 0.5;
            let denom = (1.0 + v * persp_v + u * persp_h).max(0.2);
            u /= denom;
            v /= denom;

            // Straighten rotation preserving aspect
            let ua = u * aspect;
            let ru = (ua * cos_a - v * sin_a) / aspect;
            let rv = ua * sin_a + v * cos_a;

            let mut su = ru + 0.5;
            let mut sv = rv + 0.5;

            if crop.flip_h {
                su = 1.0 - su;
            }
            if crop.flip_v {
                sv = 1.0 - sv;
            }

            // Map back through 90-degree rotation
            let (fu, fv) = match rot {
                90 => (sv, 1.0 - su),
                180 => (1.0 - su, 1.0 - sv),
                270 => (1.0 - sv, su),
                _ => (su, sv),
            };

            // Bilinear sample from src
            let fx = (fu * (w as f32 - 1.0)).clamp(0.0, (w - 1) as f32);
            let fy = (fv * (h as f32 - 1.0)).clamp(0.0, (h - 1) as f32);
            let x0 = fx.floor() as usize;
            let y0 = fy.floor() as usize;
            let x1 = (x0 + 1).min(w - 1);
            let y1 = (y0 + 1).min(h - 1);
            let tx = fx - x0 as f32;
            let ty = fy - y0 as f32;

            for c in 0..3 {
                let c00 = src[(y0 * w + x0) * 3 + c];
                let c10 = src[(y0 * w + x1) * 3 + c];
                let c01 = src[(y1 * w + x0) * 3 + c];
                let c11 = src[(y1 * w + x1) * 3 + c];
                let top = c00 * (1.0 - tx) + c10 * tx;
                let bot = c01 * (1.0 - tx) + c11 * tx;
                row[ox * 3 + c] = top * (1.0 - ty) + bot * ty;
            }
        }
    });

    (out_w, out_h, out)
}

/// Evaluate a single MaskLayer alpha map (0.0..1.0) at image resolution (w, h).
fn evaluate_mask_layer(
    photo_path: &Path,
    w: usize,
    h: usize,
    rgb: &[f32],
    layer: &MaskLayer,
) -> Vec<f32> {
    let mut alpha = vec![0.0f32; w * h];
    let aspect = w as f32 / h.max(1) as f32;

    for (comp_idx, comp) in layer.components.iter().enumerate() {
        let mut comp_alpha = vec![0.0f32; w * h];

        match &comp.shape {
            MaskShape::Linear { x0, y0, x1, y1 } => {
                let dx = x1 - x0;
                let dy = y1 - y0;
                let len2 = (dx * dx + dy * dy).max(1e-5);
                comp_alpha.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
                    let ny = (y as f32 + 0.5) / h as f32;
                    for x in 0..w {
                        let nx = (x as f32 + 0.5) / w as f32;
                        let t = ((nx - x0) * dx + (ny - y0) * dy) / len2;
                        row[x] = 1.0 - smoothstep(0.0, 1.0, t);
                    }
                });
            }
            MaskShape::Radial {
                cx,
                cy,
                rx,
                ry,
                rotation,
                feather,
                invert,
            } => {
                let rad = (-rotation).to_radians();
                let ca = rad.cos();
                let sa = rad.sin();
                let irx = 1.0 / rx.max(1e-4);
                let iry = 1.0 / ry.max(1e-4);
                let inner = (1.0 - feather.clamp(0.02, 1.0)).max(0.0);
                comp_alpha.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
                    let ny = (y as f32 + 0.5) / h as f32;
                    for x in 0..w {
                        let nx = (x as f32 + 0.5) / w as f32;
                        let dx = nx - cx;
                        let dy = ny - cy;
                        let rxp = (dx * ca - dy * sa) * irx;
                        let ryp = (dx * sa + dy * ca) * iry;
                        let dist = (rxp * rxp + ryp * ryp).sqrt();
                        let mut a = 1.0 - smoothstep(inner, 1.0, dist);
                        if *invert {
                            a = 1.0 - a;
                        }
                        row[x] = a;
                    }
                });
            }
            MaskShape::Brush { strokes } => {
                for stroke in strokes {
                    let r = stroke.radius.max(0.002);
                    let inner = r * (1.0 - stroke.feather.clamp(0.0, 0.98));
                    let flow = stroke.flow.clamp(0.05, 1.0);
                    let r_px = (r * (w.min(h) as f32)).ceil() as isize;

                    for pt in &stroke.points {
                        let cx = (pt.x * w as f32) as isize;
                        let cy = (pt.y * h as f32) as isize;
                        let y_min = (cy - r_px).max(0) as usize;
                        let y_max = (cy + r_px).min(h as isize - 1) as usize;
                        let x_min = (cx - r_px).max(0) as usize;
                        let x_max = (cx + r_px).min(w as isize - 1) as usize;

                        for y in y_min..=y_max {
                            let ny = (y as f32 + 0.5) / h as f32;
                            for x in x_min..=x_max {
                                let nx = (x as f32 + 0.5) / w as f32;
                                let dx = (nx - pt.x) * aspect.min(1.0);
                                let dy = (ny - pt.y) / aspect.max(1.0);
                                let d = (dx * dx + dy * dy).sqrt();
                                if d < r {
                                    let fall = 1.0 - smoothstep(inner, r, d);
                                    let idx = y * w + x;
                                    if stroke.erase {
                                        comp_alpha[idx] = (comp_alpha[idx] - fall * flow).max(0.0);
                                    } else {
                                        comp_alpha[idx] =
                                            (comp_alpha[idx] + fall * flow * (1.0 - comp_alpha[idx]))
                                                .min(1.0);
                                    }
                                }
                            }
                        }
                    }
                }
            }
            MaskShape::Luminosity { min, max, feather } => {
                let f = feather.max(0.01);
                comp_alpha.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
                    for x in 0..w {
                        let idx = (y * w + x) * 3;
                        let lum = 0.2126 * rgb[idx] + 0.7152 * rgb[idx + 1] + 0.0722 * rgb[idx + 2];
                        let lo = smoothstep(min - f, *min, lum);
                        let hi = 1.0 - smoothstep(*max, max + f, lum);
                        row[x] = (lo * hi).clamp(0.0, 1.0);
                    }
                });
            }
            MaskShape::ColorRange {
                target_hue,
                hue_range,
                sat_min,
                feather,
                ..
            } => {
                let th = target_hue / 360.0;
                let hr = (hue_range / 360.0).max(0.01);
                let ft = feather.max(0.05) * hr;
                comp_alpha.par_chunks_mut(w).enumerate().for_each(|(y, row)| {
                    for x in 0..w {
                        let idx = (y * w + x) * 3;
                        let (hue, sat, _) = rgb_to_hsl(rgb[idx], rgb[idx + 1], rgb[idx + 2]);
                        let mut dh = (hue - th).abs();
                        if dh > 0.5 {
                            dh = 1.0 - dh;
                        }
                        let hw = 1.0 - smoothstep(hr - ft, hr + ft, dh);
                        let sw = smoothstep(sat_min - 0.08, sat_min + 0.08, sat);
                        row[x] = (hw * sw).clamp(0.0, 1.0);
                    }
                });
            }
            MaskShape::AiMask { mask_id, .. } => {
                if let Some(mask_img) = load_mask_png(photo_path, mask_id) {
                    let resized =
                        image::imageops::resize(&mask_img, w as u32, h as u32, FilterType::Triangle);
                    let raw = resized.as_raw();
                    for i in 0..(w * h) {
                        comp_alpha[i] = raw[i] as f32 / 255.0;
                    }
                }
            }
        }

        if comp_idx == 0 {
            alpha = comp_alpha;
        } else {
            match comp.op {
                MaskBlendOp::Add => {
                    for i in 0..(w * h) {
                        alpha[i] = (alpha[i] + comp_alpha[i]).clamp(0.0, 1.0);
                    }
                }
                MaskBlendOp::Subtract => {
                    for i in 0..(w * h) {
                        alpha[i] = (alpha[i] - comp_alpha[i]).clamp(0.0, 1.0);
                    }
                }
                MaskBlendOp::Intersect => {
                    for i in 0..(w * h) {
                        alpha[i] = (alpha[i] * comp_alpha[i]).clamp(0.0, 1.0);
                    }
                }
            }
        }
    }

    let op = (layer.opacity / 100.0).clamp(0.0, 1.0);
    for a in &mut alpha {
        let v = if layer.invert { 1.0 - *a } else { *a };
        *a = (v * op).clamp(0.0, 1.0);
    }
    alpha
}

#[inline]
fn apply_local_pixel(r: f32, g: f32, b: f32, adj: &LocalAdjustments, alpha: f32) -> (f32, f32, f32) {
    if alpha < 1e-4 {
        return (r, g, b);
    }
    let mut nr = r;
    let mut ng = g;
    let mut nb = b;

    // Temperature & Tint
    let temp = adj.temperature / 100.0 * 0.25;
    let tint = adj.tint / 100.0 * 0.20;
    nr *= 1.0 + temp + tint * 0.4;
    ng *= 1.0 - tint * 0.6;
    nb *= 1.0 - temp + tint * 0.4;

    // Exposure
    if adj.exposure.abs() > 1e-4 {
        let ev = 2.0f32.powf(adj.exposure);
        nr *= ev;
        ng *= ev;
        nb *= ev;
    }

    // Highlights / Shadows
    let lum = (0.2126 * nr + 0.7152 * ng + 0.0722 * nb).clamp(0.0, 1.0);
    if adj.shadows.abs() > 1e-3 {
        let sw = (1.0 - lum).powi(2);
        let boost = (adj.shadows / 100.0) * 0.55 * sw;
        nr += boost;
        ng += boost;
        nb += boost;
    }
    if adj.highlights.abs() > 1e-3 {
        let hw = lum * lum;
        let shift = (adj.highlights / 100.0) * 0.45 * hw;
        nr += shift;
        ng += shift;
        nb += shift;
    }

    // Contrast
    if adj.contrast.abs() > 1e-3 {
        let c = 1.0 + adj.contrast / 100.0 * 0.85;
        nr = (nr - 0.5) * c + 0.5;
        ng = (ng - 0.5) * c + 0.5;
        nb = (nb - 0.5) * c + 0.5;
    }

    // Dehaze
    if adj.dehaze.abs() > 1e-3 {
        let dh = adj.dehaze / 100.0 * 0.35;
        nr = (nr - dh * 0.25) * (1.0 + dh * 0.45);
        ng = (ng - dh * 0.25) * (1.0 + dh * 0.45);
        nb = (nb - dh * 0.25) * (1.0 + dh * 0.45);
    }

    // Saturation
    if adj.saturation.abs() > 1e-3 {
        let l2 = 0.2126 * nr + 0.7152 * ng + 0.0722 * nb;
        let sat = 1.0 + adj.saturation / 100.0;
        nr = l2 + (nr - l2) * sat;
        ng = l2 + (ng - l2) * sat;
        nb = l2 + (nb - l2) * sat;
    }

    nr = nr.clamp(0.0, 1.0);
    ng = ng.clamp(0.0, 1.0);
    nb = nb.clamp(0.0, 1.0);

    (
        r * (1.0 - alpha) + nr * alpha,
        g * (1.0 - alpha) + ng * alpha,
        b * (1.0 - alpha) + nb * alpha,
    )
}

/// Returns true if the EditRecipe contains any visual adjustment (tone, color, curve, HSL,
/// grading, effects, crop/rotate, or enabled masks) — false if only rating/flag/label changed.
pub fn recipe_has_visual_edits(r: &EditRecipe) -> bool {
    let f = |v: f32| v.abs() > 0.01;
    if f(r.temperature)
        || f(r.tint)
        || f(r.exposure)
        || f(r.contrast)
        || f(r.highlights)
        || f(r.shadows)
        || f(r.whites)
        || f(r.blacks)
        || f(r.brilliance)
        || f(r.texture)
        || f(r.clarity)
        || f(r.dehaze)
        || f(r.vibrance)
        || f(r.saturation)
        || r.sharpen_amount > 0.5
        || r.denoise_luma > 0.5
        || r.denoise_color > 0.5
        || r.bw_enabled
        || f(r.dynamic_contrast)
        || r.glow_amount > 0.5
        || f(r.vignette_amount)
        || r.grain_amount > 0.5
        || f(r.grading_shadows.sat)
        || f(r.grading_shadows.lum)
        || f(r.grading_midtones.sat)
        || f(r.grading_midtones.lum)
        || f(r.grading_highlights.sat)
        || f(r.grading_highlights.lum)
        || f(r.crop.x)
        || f(r.crop.y)
        || (r.crop.w - 1.0).abs() > 0.002
        || (r.crop.h - 1.0).abs() > 0.002
        || f(r.crop.straighten)
        || (r.crop.rotate90 % 360) != 0
        || r.crop.flip_h
        || r.crop.flip_v
        || f(r.crop.perspective_v)
        || f(r.crop.perspective_h)
    {
        return true;
    }

    if r.hsl
        .values()
        .any(|c| f(c.h) || f(c.s) || f(c.l))
    {
        return true;
    }

    let is_id_curve = |pts: &[[f32; 2]]| {
        pts.len() == 2
            && pts[0][0].abs() < 0.005
            && pts[0][1].abs() < 0.005
            && (pts[1][0] - 1.0).abs() < 0.005
            && (pts[1][1] - 1.0).abs() < 0.005
    };
    if !is_id_curve(&r.curves.rgb)
        || !is_id_curve(&r.curves.red)
        || !is_id_curve(&r.curves.green)
        || !is_id_curve(&r.curves.blue)
    {
        return true;
    }

    if r.masks
        .iter()
        .any(|m| m.enabled && !m.components.is_empty() && m.opacity > 0.1)
    {
        return true;
    }

    false
}

/// Render a photo at full native resolution through the complete non-destructive EditRecipe.
pub fn render_full_pipeline(photo_path: &Path, recipe: &EditRecipe) -> Result<(u32, u32, Vec<f32>), String> {
    let img = decode_image_full(photo_path)?;
    render_recipe_on_image(photo_path, &img, recipe, true)
}

/// Render any `DynamicImage` (full-res or thumbnail) through an `EditRecipe`.
pub fn render_recipe_on_image(
    photo_path: &Path,
    img: &image::DynamicImage,
    recipe: &EditRecipe,
    allow_ai_denoise: bool,
) -> Result<(u32, u32, Vec<f32>), String> {
    let (w0, h0, mut rgb) = dynamic_to_rgb_f32(img);
    let mut w = w0 as usize;
    let mut h = h0 as usize;

    // 1. AI Denoise (SCUNet ONNX) if enabled and allowed (skipped for small browse thumbnails)
    if allow_ai_denoise && recipe.ai_denoise_enabled && recipe.ai_denoise_strength > 0.5 {
        let strength = (recipe.ai_denoise_strength / 100.0).clamp(0.0, 1.0);
        let denoised = if is_model_installed(&recipe.ai_denoise_model) {
            run_scunet_tiled(w, h, &rgb, &recipe.ai_denoise_model)?
        } else {
            classical_denoise_rgb(w, h, &rgb, 75.0, 85.0, recipe.ai_denoise_detail)
        };
        for i in 0..rgb.len() {
            rgb[i] = rgb[i] * (1.0 - strength) + denoised[i] * strength;
        }
    }

    // 2. Classical Luminance & Color Denoise (skipped on tiny thumbnails for speed)
    if allow_ai_denoise && (recipe.denoise_luma > 0.5 || recipe.denoise_color > 0.5) {
        rgb = classical_denoise_rgb(
            w,
            h,
            &rgb,
            recipe.denoise_luma,
            recipe.denoise_color,
            recipe.denoise_detail,
        );
    }

    // 3. Geometric Transform (Crop, Straighten, Rotate90, Flip, Perspective)
    let (gw, gh, grgb) = apply_geometry(w, h, &rgb, recipe);
    w = gw;
    h = gh;
    rgb = grgb;

    // Precompute Tone Curve LUTs
    let lut_rgb = build_curve_lut(&recipe.curves.rgb);
    let lut_r = build_curve_lut(&recipe.curves.red);
    let lut_g = build_curve_lut(&recipe.curves.green);
    let lut_b = build_curve_lut(&recipe.curves.blue);

    // Precompute HSL band table
    let band_centers: [(&str, f32); 8] = [
        ("red", 0.0 / 360.0),
        ("orange", 30.0 / 360.0),
        ("yellow", 60.0 / 360.0),
        ("green", 120.0 / 360.0),
        ("aqua", 180.0 / 360.0),
        ("blue", 240.0 / 360.0),
        ("purple", 285.0 / 360.0),
        ("magenta", 325.0 / 360.0),
    ];
    let hsl_arr: [(f32, HslChannel); 8] = band_centers.map(|(k, c)| {
        (
            c,
            recipe.hsl.get(k).copied().unwrap_or_default(),
        )
    });
    let has_hsl = hsl_arr
        .iter()
        .any(|(_, ch)| ch.h.abs() > 0.1 || ch.s.abs() > 0.1 || ch.l.abs() > 0.1);

    let g_sh = wheel_tint(&recipe.grading_shadows);
    let g_mid = wheel_tint(&recipe.grading_midtones);
    let g_hi = wheel_tint(&recipe.grading_highlights);
    let g_bal = recipe.grading_balance / 100.0 * 0.35;

    let temp = recipe.temperature / 100.0 * 0.28;
    let tint = recipe.tint / 100.0 * 0.22;
    let ev = 2.0f32.powf(recipe.exposure);
    let contrast = 1.0 + recipe.contrast / 100.0 * 0.85;
    let highlights = recipe.highlights / 100.0;
    let shadows = recipe.shadows / 100.0;
    let whites = recipe.whites / 100.0;
    let blacks = recipe.blacks / 100.0;
    let brilliance = recipe.brilliance / 100.0;
    let dehaze = recipe.dehaze / 100.0;
    let vibrance = recipe.vibrance / 100.0;
    let saturation = recipe.saturation / 100.0;

    // 4. Global Per-Pixel Tone, Color, Curve, HSL & Color Grading
    rgb.par_chunks_mut(3).for_each(|px| {
        let mut r = px[0];
        let mut g = px[1];
        let mut b = px[2];

        // White Balance
        r *= 1.0 + temp + tint * 0.35;
        g *= 1.0 - tint * 0.55;
        b *= 1.0 - temp + tint * 0.35;

        // Exposure
        r *= ev;
        g *= ev;
        b *= ev;

        // Brilliance AI (ON1-style smart shadow lift + midtone micro-pop + subtle vibrance)
        if brilliance > 0.001 {
            let l0 = (0.2126 * r + 0.7152 * g + 0.0722 * b).clamp(0.0, 1.0);
            let lift = brilliance * 0.28 * (1.0 - l0).powi(2);
            let hi_guard = brilliance * 0.12 * l0.powi(3);
            r = (r + lift - hi_guard) * (1.0 + brilliance * 0.08);
            g = (g + lift - hi_guard) * (1.0 + brilliance * 0.08);
            b = (b + lift - hi_guard) * (1.0 + brilliance * 0.08);
        }

        // Highlights / Shadows / Whites / Blacks
        let lum = (0.2126 * r + 0.7152 * g + 0.0722 * b).clamp(0.0, 1.0);
        let sw = (1.0 - lum).powi(2);
        let hw = lum * lum;
        let bw = (1.0 - lum).powi(4);
        let ww = lum.powi(3);
        let tone_delta = shadows * 0.52 * sw + highlights * 0.48 * hw + blacks * 0.28 * bw + whites * 0.30 * ww;
        r += tone_delta;
        g += tone_delta;
        b += tone_delta;

        // Dehaze
        if dehaze.abs() > 0.001 {
            let dh = dehaze * 0.38;
            r = (r - dh * 0.22) * (1.0 + dh * 0.45);
            g = (g - dh * 0.22) * (1.0 + dh * 0.45);
            b = (b - dh * 0.22) * (1.0 + dh * 0.45);
        }

        // Contrast
        r = (r - 0.5) * contrast + 0.5;
        g = (g - 0.5) * contrast + 0.5;
        b = (b - 0.5) * contrast + 0.5;

        // Tone Curves
        r = sample_lut(&lut_r, sample_lut(&lut_rgb, r));
        g = sample_lut(&lut_g, sample_lut(&lut_rgb, g));
        b = sample_lut(&lut_b, sample_lut(&lut_rgb, b));

        // Vibrance & Saturation
        let l2 = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        let maxc = r.max(g).max(b);
        let minc = r.min(g).min(b);
        let cur_sat = maxc - minc;
        let vib_boost = (vibrance + brilliance * 0.22) * (1.0 - cur_sat).max(0.0);
        let total_sat = (1.0 + saturation + vib_boost).max(0.0);
        r = l2 + (r - l2) * total_sat;
        g = l2 + (g - l2) * total_sat;
        b = l2 + (b - l2) * total_sat;

        // 8-band HSL selective color
        if has_hsl {
            let (mut hh, mut ss, mut ll) = rgb_to_hsl(r.clamp(0.0, 1.0), g.clamp(0.0, 1.0), b.clamp(0.0, 1.0));
            let mut dh_acc = 0.0f32;
            let mut ds_acc = 0.0f32;
            let mut dl_acc = 0.0f32;
            for (center, ch) in &hsl_arr {
                let mut d = (hh - center).abs();
                if d > 0.5 {
                    d = 1.0 - d;
                }
                let wt = (1.0 - d / 0.11).max(0.0);
                if wt > 0.0 {
                    let wt2 = wt * wt * (3.0 - 2.0 * wt);
                    dh_acc += (ch.h / 100.0) * 0.08 * wt2;
                    ds_acc += (ch.s / 100.0) * wt2;
                    dl_acc += (ch.l / 100.0) * 0.35 * wt2;
                }
            }
            hh = (hh + dh_acc).rem_euclid(1.0);
            ss = (ss * (1.0 + ds_acc)).clamp(0.0, 1.0);
            ll = (ll + dl_acc * ss.sqrt()).clamp(0.0, 1.0);
            let (nr, ng, nb) = hsl_to_rgb(hh, ss, ll);
            r = nr;
            g = ng;
            b = nb;
        }

        // 3-Way Color Grading
        let lg = (0.2126 * r + 0.7152 * g + 0.0722 * b + g_bal).clamp(0.0, 1.0);
        let w_sh = (1.0 - lg).powi(2);
        let w_hi = lg * lg;
        let w_mid = (1.0 - (lg - 0.5).abs() * 2.0).max(0.0);
        let l_shift = (recipe.grading_shadows.lum / 100.0 * 0.2 * w_sh)
            + (recipe.grading_midtones.lum / 100.0 * 0.2 * w_mid)
            + (recipe.grading_highlights.lum / 100.0 * 0.2 * w_hi);
        r += g_sh.0 * w_sh + g_mid.0 * w_mid + g_hi.0 * w_hi + l_shift;
        g += g_sh.1 * w_sh + g_mid.1 * w_mid + g_hi.1 * w_hi + l_shift;
        b += g_sh.2 * w_sh + g_mid.2 * w_mid + g_hi.2 * w_hi + l_shift;

        px[0] = r.clamp(0.0, 1.0);
        px[1] = g.clamp(0.0, 1.0);
        px[2] = b.clamp(0.0, 1.0);
    });

    // 5. Local Adjustment Mask Layers
    for layer in &recipe.masks {
        if !layer.enabled || layer.components.is_empty() || layer.opacity <= 0.1 {
            continue;
        }
        let alpha = evaluate_mask_layer(photo_path, w, h, &rgb, layer);
        rgb.par_chunks_mut(3).enumerate().for_each(|(i, px)| {
            let (nr, ng, nb) = apply_local_pixel(px[0], px[1], px[2], &layer.adjustments, alpha[i]);
            px[0] = nr;
            px[1] = ng;
            px[2] = nb;
        });
    }

    // 6. Spatial Effects: Clarity / Texture / Dynamic Contrast / Glow (Orton)
    let local_contrast = (recipe.clarity + recipe.dynamic_contrast * 0.8 + recipe.texture * 0.5) / 100.0;
    if local_contrast.abs() > 0.01 {
        let blur_rad = ((w.min(h) as f32 * 0.008).round() as usize).clamp(2, 18);
        let blurred = separable_blur_rgb(w, h, &rgb, blur_rad);
        let amt = local_contrast * 0.55;
        rgb.par_iter_mut().enumerate().for_each(|(i, v)| {
            let detail = *v - blurred[i];
            *v = (*v + detail * amt).clamp(0.0, 1.0);
        });
    }

    if recipe.glow_amount > 0.5 {
        let glow_rad = ((recipe.glow_radius / 100.0) * (w.min(h) as f32 * 0.025))
            .round()
            .clamp(3.0, 28.0) as usize;
        let blurred = separable_blur_rgb(w, h, &rgb, glow_rad);
        let amt = (recipe.glow_amount / 100.0) * 0.65;
        rgb.par_iter_mut().enumerate().for_each(|(i, v)| {
            // Soft screen/Orton glow blend
            let gval = blurred[i];
            let screen = 1.0 - (1.0 - *v) * (1.0 - gval);
            *v = (*v * (1.0 - amt) + screen * amt).clamp(0.0, 1.0);
        });
    }

    // 7. B&W Conversion, Vignette & Film Grain
    let vig_amt = recipe.vignette_amount / 100.0;
    let vig_mid = recipe.vignette_midpoint / 100.0;
    let vig_feather = (recipe.vignette_feather / 100.0).max(0.08);
    let grain_amt = (recipe.grain_amount / 100.0) * 0.14;
    let bw = recipe.bw_enabled;

    if bw || vig_amt.abs() > 0.005 || grain_amt > 0.001 {
        rgb.par_chunks_mut(w * 3).enumerate().for_each(|(y, row)| {
            let ny = (y as f32 + 0.5) / h as f32 - 0.5;
            for x in 0..w {
                let mut r = row[x * 3];
                let mut g = row[x * 3 + 1];
                let mut b = row[x * 3 + 2];

                if bw {
                    let l = 0.25 * r + 0.62 * g + 0.13 * b;
                    r = l;
                    g = l;
                    b = l;
                }

                if vig_amt.abs() > 0.005 {
                    let nx = (x as f32 + 0.5) / w as f32 - 0.5;
                    let dist = (nx * nx + ny * ny).sqrt() * 2.0;
                    let edge0 = vig_mid * 0.9;
                    let edge1 = edge0 + vig_feather * 0.95;
                    let v = smoothstep(edge0, edge1, dist);
                    let factor = 1.0 + vig_amt * v * 0.85;
                    r *= factor;
                    g *= factor;
                    b *= factor;
                }

                if grain_amt > 0.001 {
                    let seed = ((x as u32).wrapping_mul(374761393))
                        .wrapping_add((y as u32).wrapping_mul(668265263));
                    let h1 = (seed ^ (seed >> 13)).wrapping_mul(1274126177);
                    let n = ((h1 ^ (h1 >> 16)) & 0xffff) as f32 / 32768.0 - 1.0;
                    r += n * grain_amt;
                    g += n * grain_amt;
                    b += n * grain_amt;
                }

                row[x * 3] = r.clamp(0.0, 1.0);
                row[x * 3 + 1] = g.clamp(0.0, 1.0);
                row[x * 3 + 2] = b.clamp(0.0, 1.0);
            }
        });
    }

    // 8. Edge-Masked Unsharp Mask Sharpening
    if recipe.sharpen_amount > 0.5 {
        let rad = (recipe.sharpen_radius.round() as usize).clamp(1, 5);
        let blurred = separable_blur_rgb(w, h, &rgb, rad);
        let amount = (recipe.sharpen_amount / 100.0) * 1.1;
        let mask_thresh = (recipe.sharpen_masking / 100.0) * 0.08;
        rgb.par_chunks_mut(3).enumerate().for_each(|(i, px)| {
            let dr = px[0] - blurred[i * 3];
            let dg = px[1] - blurred[i * 3 + 1];
            let db = px[2] - blurred[i * 3 + 2];
            let edge = (dr.abs() + dg.abs() + db.abs()) * 0.3333;
            let m = if mask_thresh > 1e-4 {
                smoothstep(mask_thresh * 0.5, mask_thresh * 2.0, edge)
            } else {
                1.0
            };
            px[0] = (px[0] + dr * amount * m).clamp(0.0, 1.0);
            px[1] = (px[1] + dg * amount * m).clamp(0.0, 1.0);
            px[2] = (px[2] + db * amount * m).clamp(0.0, 1.0);
        });
    }

    Ok((w as u32, h as u32, rgb))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::export::{export_single_photo, ExportConfig};
    use crate::sidecar::{load_recipe, save_recipe};
    use image::{Rgb, RgbImage};

    #[test]
    fn test_curve_lut_monotonic_and_identity() {
        let id = build_curve_lut(&[[0.0, 0.0], [1.0, 1.0]]);
        assert!((id[0] - 0.0).abs() < 1e-4);
        assert!((id[128] - 128.0 / 255.0).abs() < 1e-3);
        assert!((id[255] - 1.0).abs() < 1e-4);

        let s_curve = build_curve_lut(&[[0.0, 0.0], [0.25, 0.18], [0.75, 0.84], [1.0, 1.0]]);
        for i in 1..256 {
            assert!(s_curve[i] >= s_curve[i - 1] - 1e-5, "Curve must remain monotone");
        }
        assert!(s_curve[64] < 0.22);
        assert!(s_curve[192] > 0.80);
    }

    #[test]
    fn test_sidecar_pipeline_and_multi_format_export() {
        let tmp = std::env::temp_dir().join(format!("kehys_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();

        // Create synthetic 96x64 gradient test photo
        let mut img = RgbImage::new(96, 64);
        for y in 0..64 {
            for x in 0..96 {
                img.put_pixel(
                    x,
                    y,
                    Rgb([(x * 255 / 95) as u8, (y * 255 / 63) as u8, 120]),
                );
            }
        }
        let photo_path = tmp.join("test_shot.png");
        img.save(&photo_path).unwrap();

        // Save non-destructive sidecar with exposure, brilliance, linear mask & vignette
        let mut rec = EditRecipe::default();
        rec.rating = 4;
        rec.exposure = 0.5;
        rec.brilliance = 35.0;
        rec.clarity = 20.0;
        rec.vignette_amount = -25.0;
        rec.denoise_color = 30.0;
        rec.masks.push(MaskLayer {
            id: "m1".to_string(),
            name: "Sky Grad".to_string(),
            enabled: true,
            invert: false,
            opacity: 100.0,
            components: vec![crate::recipe::MaskComponent {
                id: "c1".to_string(),
                op: MaskBlendOp::Add,
                shape: MaskShape::Linear {
                    x0: 0.5,
                    y0: 0.0,
                    x1: 0.5,
                    y1: 0.5,
                },
            }],
            adjustments: LocalAdjustments {
                exposure: -0.6,
                saturation: 15.0,
                ..Default::default()
            },
        });
        save_recipe(&photo_path, &rec).unwrap();

        let loaded = load_recipe(&photo_path);
        assert_eq!(loaded.rating, 4);
        assert_eq!(loaded.masks.len(), 1);

        // Render full pipeline
        let (w, h, buf) = render_full_pipeline(&photo_path, &loaded).unwrap();
        assert_eq!((w, h), (96, 64));
        assert_eq!(buf.len(), 96 * 64 * 3);

        // Export JPEG + 16-bit TIFF with watermark & resize
        let out_dir = tmp.join("exports");
        for fmt in ["jpeg", "png", "tiff16", "webp"] {
            let cfg = ExportConfig {
                output_dir: out_dir.to_string_lossy().to_string(),
                subfolder: "".to_string(),
                naming_template: format!("{{orig}}_{}", fmt),
                conflict_mode: "overwrite".to_string(),
                format: fmt.to_string(),
                quality: 90,
                resize_mode: "long_edge".to_string(),
                resize_value: 64,
                output_sharpen: "screen".to_string(),
                color_space: "srgb".to_string(),
                keep_metadata: true,
                watermark_text: "KEHYS".to_string(),
                watermark_position: "bottom_right".to_string(),
                watermark_opacity: 70.0,
                watermark_size: 14,
            };
            let exported = export_single_photo(&photo_path, &cfg, 1).unwrap().unwrap();
            assert!(exported.is_file(), "Exported file missing for {}", fmt);
            let (ew, eh) = image::image_dimensions(&exported).unwrap();
            assert_eq!(ew.max(eh), 64);
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }
}


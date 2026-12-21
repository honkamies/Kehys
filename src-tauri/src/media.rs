use crate::fs_browser::ExifSummary;
use image::imageops::FilterType;
use image::{DynamicImage, GenericImageView, ImageFormat, RgbImage};
use lru::LruCache;
use once_cell::sync::Lazy;
use rawler::imgop::develop::RawDevelop;
use rawler::rawsource::RawSource;
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{BufReader, Cursor, Read};
use std::num::NonZeroUsize;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

pub const RAW_EXTENSIONS: &[&str] = &[
    "cr2", "cr3", "nef", "nrw", "arw", "srf", "sr2", "dng", "raf", "orf", "rw2", "pef", "srw",
    "3fr", "iiq", "rwl", "x3f", "mrw", "erf", "kdc", "dcr",
];

pub const STD_EXTENSIONS: &[&str] = &["jpg", "jpeg", "png", "tif", "tiff", "webp", "bmp"];

static PREVIEW_MEM_CACHE: Lazy<Mutex<LruCache<String, Vec<u8>>>> =
    Lazy::new(|| Mutex::new(LruCache::new(NonZeroUsize::new(18).unwrap())));

pub fn is_raw_extension(ext: &str) -> bool {
    RAW_EXTENSIONS.contains(&ext.to_lowercase().as_str())
}

pub fn is_supported_image(path: &Path) -> bool {
    let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
        return false;
    };
    let lower = ext.to_lowercase();
    RAW_EXTENSIONS.contains(&lower.as_str()) || STD_EXTENSIONS.contains(&lower.as_str())
}

pub fn cache_root_dir() -> PathBuf {
    let base = dirs::cache_dir().unwrap_or_else(|| PathBuf::from("."));
    base.join("KehysRAW")
}

fn file_cache_key_parts(path: &Path, size: u64, mtime_secs: u64, tag: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(path.to_string_lossy().as_bytes());
    hasher.update(size.to_le_bytes());
    hasher.update(mtime_secs.to_le_bytes());
    hasher.update(tag.as_bytes());
    hex::encode(&hasher.finalize()[..16])
}

fn file_cache_key(path: &Path, tag: &str) -> String {
    let meta = fs::metadata(path).ok();
    let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
    let mtime = meta
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    file_cache_key_parts(path, size, mtime, tag)
}

pub fn thumb_cache_path(path: &Path, max_dim: u32, size: u64, mtime_secs: u64) -> PathBuf {
    let clamped = max_dim.clamp(128, 1024);
    let key = file_cache_key_parts(path, size, mtime_secs, &format!("thumb_v3_{}", clamped));
    cache_root_dir().join("thumbs").join(format!("{}.jpg", key))
}

pub fn thumb_cache_exists(path: &Path, max_dim: u32, size: u64, mtime_secs: u64) -> bool {
    thumb_cache_path(path, max_dim, size, mtime_secs).is_file()
}

/// Parses a raw TIFF IFD inside Canon CR3 ISOBMFF `CMT1` box (where `kamadak-exif` cannot
/// read ISOBMFF containers directly) to extract `Orientation` (tag `0x0112`) and dimensions.
fn parse_cr3_cmt1_meta(buf: &[u8]) -> Option<(u32, (u32, u32))> {
    if buf.len() < 16 || &buf[4..8] != b"ftyp" {
        return None;
    }
    let pos = buf.windows(4).position(|w| w == b"CMT1")?;
    let tiff_start = pos + 4;
    if tiff_start + 8 > buf.len() {
        return None;
    }
    let tiff = &buf[tiff_start..];
    let little = match (tiff[0], tiff[1]) {
        (b'I', b'I') => true,
        (b'M', b'M') => false,
        _ => return None,
    };
    let r_u16 = |off: usize| -> Option<u16> {
        let s = tiff.get(off..off + 2)?;
        Some(if little { u16::from_le_bytes([s[0], s[1]]) } else { u16::from_be_bytes([s[0], s[1]]) })
    };
    let r_u32 = |off: usize| -> Option<u32> {
        let s = tiff.get(off..off + 4)?;
        Some(if little {
            u32::from_le_bytes([s[0], s[1], s[2], s[3]])
        } else {
            u32::from_be_bytes([s[0], s[1], s[2], s[3]])
        })
    };
    if r_u16(2)? != 42 {
        return None;
    }
    let ifd0 = r_u32(4)? as usize;
    let count = r_u16(ifd0)? as usize;
    let mut orient = 1u32;
    let mut w = 0u32;
    let mut h = 0u32;
    for i in 0..count.min(200) {
        let e = ifd0 + 2 + i * 12;
        let Some(tag) = r_u16(e) else { break };
        let Some(typ) = r_u16(e + 2) else { break };
        let val = if typ == 3 {
            r_u16(e + 8).unwrap_or(0) as u32
        } else {
            r_u32(e + 8).unwrap_or(0)
        };
        match tag {
            0x0112 => orient = val.clamp(1, 8),
            0x0100 => w = val,
            0x0101 => h = val,
            _ => {}
        }
    }
    Some((orient, (w, h)))
}

fn read_cr3_cmt1_orientation(path: &Path) -> Option<u32> {
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    if ext != "cr3" {
        return None;
    }
    let file = fs::File::open(path).ok()?;
    let mut buf = Vec::with_capacity(64 * 1024);
    file.take(128 * 1024).read_to_end(&mut buf).ok()?;
    parse_cr3_cmt1_meta(&buf).map(|(o, _)| o)
}

pub fn parse_exif_from_bytes(buf: &[u8]) -> (ExifSummary, (u32, u32), u32) {
    let mut summary = ExifSummary::default();
    let mut dims = (0u32, 0u32);
    let mut orient = 1u32;

    let mut cursor = Cursor::new(buf);
    if let Ok(exif) = exif::Reader::new().read_from_container(&mut cursor) {
        if let Some(f) = exif.get_field(exif::Tag::Model, exif::In::PRIMARY) {
            summary.camera = f.display_value().to_string().trim_matches('"').to_string();
        }
        if let Some(f) = exif.get_field(exif::Tag::LensModel, exif::In::PRIMARY) {
            summary.lens = f.display_value().to_string().trim_matches('"').to_string();
        }
        if let Some(f) = exif.get_field(exif::Tag::FocalLength, exif::In::PRIMARY) {
            summary.focal_length = format!("{}mm", f.display_value());
        }
        if let Some(f) = exif.get_field(exif::Tag::FNumber, exif::In::PRIMARY) {
            summary.aperture = format!("f/{}", f.display_value());
        }
        if let Some(f) = exif.get_field(exif::Tag::ExposureTime, exif::In::PRIMARY) {
            summary.shutter_speed = format!("{}s", f.display_value());
        }
        if let Some(f) = exif.get_field(exif::Tag::PhotographicSensitivity, exif::In::PRIMARY) {
            summary.iso = format!("ISO {}", f.display_value());
        }
        if let Some(f) = exif.get_field(exif::Tag::DateTimeOriginal, exif::In::PRIMARY) {
            summary.date_taken = f.display_value().to_string().trim_matches('"').to_string();
        }
        if let Some(f) = exif
            .get_field(exif::Tag::Orientation, exif::In::PRIMARY)
            .or_else(|| exif.get_field(exif::Tag::Orientation, exif::In::THUMBNAIL))
            .or_else(|| exif.fields().find(|fl| fl.tag == exif::Tag::Orientation))
        {
            orient = f.value.get_uint(0).unwrap_or(1);
        }
        if let (Some(w), Some(h)) = (
            exif.get_field(exif::Tag::PixelXDimension, exif::In::PRIMARY),
            exif.get_field(exif::Tag::PixelYDimension, exif::In::PRIMARY),
        ) {
            if let (Some(wv), Some(hv)) = (w.value.get_uint(0), h.value.get_uint(0)) {
                dims = (wv, hv);
            }
        }
    }

    // Canon CR3 ISOBMFF fallback: read Orientation & dims directly from `CMT1` TIFF box
    if orient == 1 {
        if let Some((co, cdims)) = parse_cr3_cmt1_meta(buf) {
            if co > 1 {
                orient = co;
            }
            if dims.0 == 0 && cdims.0 > 0 {
                dims = cdims;
            }
        }
    }

    (summary, dims, orient)
}

pub fn read_exif_summary(path: &Path) -> (ExifSummary, (u32, u32)) {
    let (real_path, _) = crate::sidecar::split_virtual_path(path);
    let path = real_path.as_path();
    let mut summary = ExifSummary::default();
    let mut dims = (0u32, 0u32);

    if let Ok(file) = fs::File::open(path) {
        let mut reader = BufReader::new(file);
        if let Ok(exif) = exif::Reader::new().read_from_container(&mut reader) {
            if let Some(f) = exif.get_field(exif::Tag::Model, exif::In::PRIMARY) {
                summary.camera = f.display_value().to_string().trim_matches('"').to_string();
            }
            if let Some(f) = exif.get_field(exif::Tag::LensModel, exif::In::PRIMARY) {
                summary.lens = f.display_value().to_string().trim_matches('"').to_string();
            }
            if let Some(f) = exif.get_field(exif::Tag::FocalLength, exif::In::PRIMARY) {
                summary.focal_length = format!("{}mm", f.display_value());
            }
            if let Some(f) = exif.get_field(exif::Tag::FNumber, exif::In::PRIMARY) {
                summary.aperture = format!("f/{}", f.display_value());
            }
            if let Some(f) = exif.get_field(exif::Tag::ExposureTime, exif::In::PRIMARY) {
                summary.shutter_speed = format!("{}s", f.display_value());
            }
            if let Some(f) = exif.get_field(exif::Tag::PhotographicSensitivity, exif::In::PRIMARY) {
                summary.iso = format!("ISO {}", f.display_value());
            }
            if let Some(f) = exif.get_field(exif::Tag::DateTimeOriginal, exif::In::PRIMARY) {
                summary.date_taken = f.display_value().to_string().trim_matches('"').to_string();
            }
            if let (Some(w), Some(h)) = (
                exif.get_field(exif::Tag::PixelXDimension, exif::In::PRIMARY),
                exif.get_field(exif::Tag::PixelYDimension, exif::In::PRIMARY),
            ) {
                if let (Some(wv), Some(hv)) = (w.value.get_uint(0), h.value.get_uint(0)) {
                    dims = (wv, hv);
                }
            }
        }
    }

    if (dims.0 == 0 || dims.1 == 0)
        && !path
            .extension()
            .and_then(|e| e.to_str())
            .map(is_raw_extension)
            .unwrap_or(false)
    {
        if let Ok((w, h)) = image::image_dimensions(path) {
            dims = (w, h);
        }
    }

    (summary, dims)
}

fn read_exif_orientation(path: &Path) -> u32 {
    if let Ok(file) = fs::File::open(path) {
        let mut reader = BufReader::new(file);
        if let Ok(exif) = exif::Reader::new().read_from_container(&mut reader) {
            if let Some(f) = exif
                .get_field(exif::Tag::Orientation, exif::In::PRIMARY)
                .or_else(|| exif.get_field(exif::Tag::Orientation, exif::In::THUMBNAIL))
                .or_else(|| exif.fields().find(|fl| fl.tag == exif::Tag::Orientation))
            {
                let o = f.value.get_uint(0).unwrap_or(1);
                if o > 1 {
                    return o;
                }
            }
        }
    }
    if let Some(co) = read_cr3_cmt1_orientation(path) {
        return co;
    }
    1
}

fn apply_orientation(img: DynamicImage, orientation: u32) -> DynamicImage {
    match orientation {
        2 => img.fliph(),
        3 => img.rotate180(),
        4 => img.flipv(),
        5 => img.rotate90().fliph(),
        6 => img.rotate90(),
        7 => img.rotate270().fliph(),
        8 => img.rotate270(),
        _ => img,
    }
}

/// Walks a candidate JPEG stream starting at `start` using JPEG marker lengths to find its exact end (`FF D9`).
fn find_jpeg_end(buf: &[u8], start: usize) -> Option<usize> {
    if start + 4 >= buf.len() || buf[start] != 0xFF || buf[start + 1] != 0xD8 || buf[start + 2] != 0xFF {
        return None;
    }
    // Third byte after SOI must be a valid JPEG marker (APP0..APP15, DQT, DHT, SOF0..2, COM)
    let m0 = buf[start + 3];
    if !matches!(m0, 0xC0..=0xC4 | 0xDB | 0xDD | 0xE0..=0xEF | 0xFE) {
        return None;
    }

    let mut i = start + 2;
    let len = buf.len();
    while i + 3 < len {
        if buf[i] != 0xFF {
            return None;
        }
        while i < len && buf[i] == 0xFF {
            i += 1;
        }
        if i >= len {
            return None;
        }
        let marker = buf[i];
        i += 1;
        if marker == 0xD9 {
            return Some(i);
        }
        if marker == 0xD8 || marker == 0x01 || (0xD0..=0xD7).contains(&marker) {
            continue;
        }
        if i + 2 > len {
            return None;
        }
        let seg_len = u16::from_be_bytes([buf[i], buf[i + 1]]) as usize;
        if seg_len < 2 || i + seg_len > len {
            return None;
        }
        i += seg_len;

        // Start Of Scan (0xDA): entropy-coded data follows until unstuffed 0xFF 0xD9
        if marker == 0xDA {
            while i + 1 < len {
                if buf[i] == 0xFF {
                    let next = buf[i + 1];
                    if next == 0xD9 {
                        return Some(i + 2);
                    } else if next == 0x00 || next == 0xFF || (0xD0..=0xD7).contains(&next) {
                        i += 2;
                        continue;
                    }
                }
                i += 1;
            }
            return None;
        }
    }
    None
}

/// Ultra-fast embedded JPEG extractor: reads ONLY the first 3.5 MB of a RAW file (never the full 50MB RAW!)
/// and extracts the crisp camera preview JPEG in ~1-3ms, PLUS parses EXIF from the same buffer (zero extra disk I/O).
fn extract_fast_raw_header_preview(path: &Path) -> (Option<DynamicImage>, ExifSummary, (u32, u32), u32) {
    let Ok(file) = fs::File::open(path) else {
        return (None, ExifSummary::default(), (0, 0), 1);
    };

    // Read only up to 3.5 MB from header — captures EXIF + embedded JPEG preview on CR2/CR3/NEF/ARW/DNG/RAF/ORF/RW2
    let mut header = Vec::with_capacity(512 * 1024);
    if file.take(3_500_000).read_to_end(&mut header).is_err() || header.len() < 64 {
        return (None, ExifSummary::default(), (0, 0), 1);
    }

    let (exif, dims, orient) = parse_exif_from_bytes(&header);

    // Find all embedded JPEGs in header chunk; pick the LARGEST valid preview JPEG
    // (some Sony/Canon/Nikon RAWs store a small 640px thumb before the larger 1616px+ preview).
    let mut best_slice: Option<&[u8]> = None;
    let mut pos = 0usize;
    while pos + 4 < header.len() {
        if header[pos] == 0xFF && header[pos + 1] == 0xD8 && header[pos + 2] == 0xFF {
            if let Some(end) = find_jpeg_end(&header, pos) {
                let slice = &header[pos..end];
                if slice.len() >= 8 * 1024
                    && best_slice.map(|b| slice.len() > b.len()).unwrap_or(true)
                {
                    best_slice = Some(slice);
                }
                pos = end;
                continue;
            }
        }
        pos += 1;
    }

    if let Some(jpeg_bytes) = best_slice {
        if let Ok(img) = image::load_from_memory_with_format(jpeg_bytes, ImageFormat::Jpeg) {
            if img.width() >= 160 && img.height() >= 120 {
                // If outer RAW container didn't yield Orientation (common on CR3, RAF, ORF),
                // check EXIF embedded inside the carved JPEG preview itself!
                let mut final_orient = orient;
                let mut final_exif = exif;
                let mut final_dims = dims;
                if final_orient == 1 || final_exif.camera.is_empty() {
                    let (jexif, jdims, jorient) = parse_exif_from_bytes(jpeg_bytes);
                    if final_orient == 1 && jorient != 1 {
                        final_orient = jorient;
                    }
                    if final_exif.camera.is_empty() && !jexif.camera.is_empty() {
                        final_exif = jexif;
                    }
                    if final_dims.0 == 0 && jdims.0 > 0 {
                        final_dims = jdims;
                    }
                }
                return (Some(img), final_exif, final_dims, final_orient);
            }
        }
    }

    (None, exif, dims, orient)
}

/// Fallback embedded preview via rawler (preferring fast `preview_image` / `thumbnail_image` before `full_image`).
fn extract_raw_embedded_preview_rawler(path: &Path) -> Option<DynamicImage> {
    let rawfile = RawSource::new(path).ok()?;
    let decoder = rawler::get_decoder(&rawfile).ok()?;
    let params = rawler::decoders::RawDecodeParams::default();

    if let Ok(Some(img)) = decoder.preview_image(&rawfile, &params) {
        return Some(img);
    }
    if let Ok(Some(img)) = decoder.thumbnail_image(&rawfile, &params) {
        return Some(img);
    }
    if let Ok(Some(img)) = decoder.full_image(&rawfile, &params) {
        return Some(img);
    }
    None
}

/// Full RAW demosaic & develop using `rawler::imgop::develop::RawDevelop` -> RGB8/16 DynamicImage.
/// Applies `raw_image.orientation` explicitly because `RawDevelop::develop_intermediate()` returns
/// pixels in raw sensor orientation (so portrait RAW shots would otherwise appear sideways!).
pub fn decode_raw_developed(path: &Path) -> Result<DynamicImage, String> {
    let raw_image = rawler::decode_file(path)
        .map_err(|e| format!("RAW decode failed for {:?}: {}", path, e))?;
    let mut orient = raw_image.orientation.to_u16() as u32;
    if orient <= 1 {
        let exif_o = read_exif_orientation(path);
        if exif_o > 1 {
            orient = exif_o;
        }
    }

    let developer = RawDevelop::default();
    let developed = developer
        .develop_intermediate(&raw_image)
        .map_err(|e| format!("RAW develop failed: {}", e))?;

    let img = developed
        .to_dynamic_image()
        .ok_or_else(|| "Failed to convert developed RAW to DynamicImage".to_string())?;
    Ok(apply_orientation(img, orient))
}

/// Decode any supported image (RAW or standard) at full native resolution.
pub fn decode_image_full(path: &Path) -> Result<DynamicImage, String> {
    let (real_path, _) = crate::sidecar::split_virtual_path(path);
    let path = real_path.as_path();
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();

    if is_raw_extension(&ext) {
        match decode_raw_developed(path) {
            Ok(img) => Ok(img),
            Err(raw_err) => {
                if let Some(emb) = extract_raw_embedded_preview_rawler(path) {
                    let orient = read_exif_orientation(path);
                    Ok(apply_orientation(emb, orient))
                } else {
                    Err(raw_err)
                }
            }
        }
    } else {
        let orient = read_exif_orientation(path);
        let img = image::open(path).map_err(|e| format!("Image open failed: {}", e))?;
        Ok(apply_orientation(img, orient))
    }
}

/// Generates & disk-caches a thumbnail JPEG AND returns parsed EXIF summary + dimensions in one pass.
pub fn ensure_thumbnail_and_exif(
    path: &Path,
    max_dim: u32,
) -> Result<(ExifSummary, (u32, u32)), String> {
    let (real_path, _) = crate::sidecar::split_virtual_path(path);
    let path = real_path.as_path();
    let clamped = max_dim.clamp(128, 1024);
    let key = file_cache_key(path, &format!("thumb_v3_{}", clamped));
    let thumb_dir = cache_root_dir().join("thumbs");
    let thumb_path = thumb_dir.join(format!("{}.jpg", key));

    if thumb_path.is_file() {
        let (exif, dims) = read_exif_summary(path);
        return Ok((exif, dims));
    }

    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();

    let (img, exif, mut dims) = if is_raw_extension(&ext) {
        // Tier 1: Ultra-fast header scan (~1-3ms, reads only 3.5MB max!)
        let (fast_img, exif, dims, orient) = extract_fast_raw_header_preview(path);
        if let Some(emb) = fast_img {
            (apply_orientation(emb, orient), exif, dims)
        } else if let Some(emb) = extract_raw_embedded_preview_rawler(path) {
            // Tier 2: rawler embedded preview
            (apply_orientation(emb, orient), exif, dims)
        } else {
            // Tier 3: full RAW demosaic fallback
            (decode_raw_developed(path)?, exif, dims)
        }
    } else {
        let (exif, dims) = read_exif_summary(path);
        let orient = read_exif_orientation(path);
        let opened = image::open(path).map_err(|e| format!("Failed opening {:?}: {}", path, e))?;
        (apply_orientation(opened, orient), exif, dims)
    };

    let (w, h) = img.dimensions();
    if dims.0 == 0 || dims.1 == 0 {
        dims = (w, h);
    }

    let resized = if w > clamped || h > clamped {
        img.resize(clamped, clamped, FilterType::Triangle)
    } else {
        img
    };

    let rgb = resized.to_rgb8();
    let mut buf = Cursor::new(Vec::new());
    let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, 85);
    enc.encode_image(&rgb).map_err(|e| e.to_string())?;
    let bytes = buf.into_inner();

    let _ = fs::create_dir_all(&thumb_dir);
    let _ = fs::write(&thumb_path, &bytes);
    Ok((exif, dims))
}

fn edited_thumb_cache_path(photo_path: &Path, max_dim: u32) -> Option<PathBuf> {
    let sp = crate::sidecar::sidecar_path_for(photo_path);
    let meta = fs::metadata(&sp).ok()?;
    let mtime_ns = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let mut hasher = Sha256::new();
    hasher.update(photo_path.to_string_lossy().as_bytes());
    hasher.update(meta.len().to_le_bytes());
    hasher.update(mtime_ns.to_le_bytes());
    hasher.update(max_dim.to_le_bytes());
    let key = hex::encode(&hasher.finalize()[..16]);
    Some(cache_root_dir().join("edited_thumbs").join(format!("{}.jpg", key)))
}

/// Persists a WebGL2-rendered edited thumbnail JPEG into the sidecar-keyed disk cache
/// so reopening the folder later serves the exact edited thumbnail instantly.
pub fn save_edited_thumb_jpeg(photo_path: &Path, max_dim: u32, jpeg_bytes: &[u8]) -> Result<(), String> {
    let clamped = max_dim.clamp(128, 1024);
    let Some(cache_path) = edited_thumb_cache_path(photo_path, clamped) else {
        return Ok(());
    };
    if let Some(parent) = cache_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let tmp = cache_path.with_extension("tmp.jpg");
    fs::write(&tmp, jpeg_bytes).map_err(|e| format!("Failed writing edited thumb temp: {}", e))?;
    let _ = fs::rename(&tmp, &cache_path).or_else(|_| {
        fs::copy(&tmp, &cache_path).map(|_| ())?;
        let _ = fs::remove_file(&tmp);
        Ok::<(), std::io::Error>(())
    });
    Ok(())
}

/// Returns JPEG bytes for a Browse/Filmstrip thumbnail.
/// If the photo (or Virtual Copy) has visual edits in its `.kehys.json` sidecar,
/// serves or renders the edited thumbnail automatically (~10ms on 420px, cached by sidecar mtime).
pub fn get_thumbnail_jpeg(path: &Path, max_dim: u32) -> Result<Vec<u8>, String> {
    let clamped = max_dim.clamp(128, 1024);
    let (real_path, _) = crate::sidecar::split_virtual_path(path);

    // Ensure base unedited thumbnail exists on disk first
    let key = file_cache_key(&real_path, &format!("thumb_v3_{}", clamped));
    let thumb_dir = cache_root_dir().join("thumbs");
    let thumb_path = thumb_dir.join(format!("{}.jpg", key));

    let base_bytes = if thumb_path.is_file() {
        fs::read(&thumb_path).map_err(|e| format!("Thumbnail read failed: {}", e))?
    } else {
        let _ = ensure_thumbnail_and_exif(&real_path, clamped)?;
        fs::read(&thumb_path).map_err(|e| format!("Thumbnail read failed: {}", e))?
    };

    // If this photo (or Virtual Copy) has visual edits, serve/render the edited thumbnail
    if crate::sidecar::has_sidecar(path) {
        let recipe = crate::sidecar::load_recipe(path);
        if crate::pipeline::recipe_has_visual_edits(&recipe) {
            if let Some(ed_path) = edited_thumb_cache_path(path, clamped) {
                if ed_path.is_file() {
                    if let Ok(bytes) = fs::read(&ed_path) {
                        return Ok(bytes);
                    }
                }

                if let Ok(base_img) = image::load_from_memory(&base_bytes) {
                    if let Ok((ew, eh, rgb)) =
                        crate::pipeline::render_recipe_on_image(path, &base_img, &recipe, false)
                    {
                        let rgb8 = rgb_f32_to_rgb8(ew, eh, &rgb);
                        let mut buf = Cursor::new(Vec::new());
                        let mut enc =
                            image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, 88);
                        if enc.encode_image(&rgb8).is_ok() {
                            let ed_bytes = buf.into_inner();
                            if let Some(parent) = ed_path.parent() {
                                let _ = fs::create_dir_all(parent);
                            }
                            let _ = fs::write(&ed_path, &ed_bytes);
                            return Ok(ed_bytes);
                        }
                    }
                }
            }
        }
    }

    Ok(base_bytes)
}

/// Computes a smooth, monotonic 11-point luminance tone curve mapping a flat linear `rawler`
/// RAW decode toward the camera's own embedded JPEG preview (inspired by RawTherapee's
/// Auto-Matched Tone Curve). Zero external databases or license issues — works on every camera!
pub fn compute_auto_match_curve_from_images(
    raw_img: &DynamicImage,
    emb_img: &DynamicImage,
) -> Option<Vec<[f32; 2]>> {
    let (rw, rh) = raw_img.dimensions();
    let (ew, eh) = emb_img.dimensions();
    if rw < 64 || rh < 64 || ew < 64 || eh < 64 {
        return None;
    }
    let r_asp = rw as f32 / rh as f32;
    let e_asp = ew as f32 / eh as f32;
    // Skip if camera embedded JPEG uses a different aspect ratio crop than the full RAW frame.
    if (r_asp - e_asp).abs() > 0.08 {
        return None;
    }

    let build_cdf = |img: &DynamicImage| -> [f32; 256] {
        let small = img.resize(256, 256, FilterType::Triangle).to_rgb8();
        let mut hist = [0u32; 256];
        let mut total = 0u64;
        for p in small.pixels() {
            let luma = (0.2126 * p[0] as f32 + 0.7152 * p[1] as f32 + 0.0722 * p[2] as f32)
                .clamp(0.0, 255.0)
                .round() as usize;
            hist[luma.min(255)] += 1;
            total += 1;
        }
        let mut cdf = [0.0f32; 256];
        if total == 0 {
            for i in 0..256 {
                cdf[i] = i as f32 / 255.0;
            }
            return cdf;
        }
        let mut acc = 0u64;
        let inv = 1.0 / total as f32;
        for i in 0..256 {
            acc += hist[i] as u64;
            cdf[i] = acc as f32 * inv;
        }
        cdf
    };

    let raw_cdf = build_cdf(raw_img);
    let emb_cdf = build_cdf(emb_img);

    let invert_cdf = |cdf: &[f32; 256], q: f32| -> f32 {
        let target = q.clamp(0.0, 1.0);
        for i in 0..256 {
            if cdf[i] >= target {
                if i == 0 {
                    return 0.0;
                }
                let prev = cdf[i - 1];
                let span = (cdf[i] - prev).max(1e-6);
                let frac = ((target - prev) / span).clamp(0.0, 1.0);
                return ((i - 1) as f32 + frac) / 255.0;
            }
        }
        1.0
    };

    const ANCHORS: [f32; 11] = [0.0, 0.05, 0.12, 0.22, 0.35, 0.50, 0.65, 0.78, 0.88, 0.95, 1.0];
    let mut ys = [0.0f32; 11];
    for (i, &x) in ANCHORS.iter().enumerate() {
        let bin = (x * 255.0).round().clamp(0.0, 255.0) as usize;
        let q = raw_cdf[bin];
        let mut y = invert_cdf(&emb_cdf, q);
        // Clamp wild deviations (e.g. heavy Active D-Lighting / exposure-biased JPEG)
        y = y.clamp((x - 0.26).max(0.0), (x + 0.26).min(1.0));
        // Softly anchor endpoints so deep shadows/highlights never hard-clip
        if i == 0 {
            y *= 0.35;
        } else if i == ANCHORS.len() - 1 {
            y = 1.0 - (1.0 - y) * 0.35;
        }
        ys[i] = y;
    }

    // One gentle smoothing pass to keep tone gradients silky smooth
    let mut smooth = ys;
    for i in 1..(ANCHORS.len() - 1) {
        smooth[i] = 0.2 * ys[i - 1] + 0.6 * ys[i] + 0.2 * ys[i + 1];
    }

    // Enforce strict monotonicity
    smooth[0] = smooth[0].clamp(0.0, 0.25);
    for i in 1..ANCHORS.len() {
        let max_here = 1.0 - (ANCHORS.len() - 1 - i) as f32 * 0.005;
        smooth[i] = smooth[i].max(smooth[i - 1] + 0.008).min(max_here.max(smooth[i - 1]));
    }
    smooth[ANCHORS.len() - 1] = smooth[ANCHORS.len() - 1].clamp(0.75, 1.0);

    let pts: Vec<[f32; 2]> = ANCHORS
        .iter()
        .zip(smooth.iter())
        .map(|(&x, &y)| [(x * 10000.0).round() / 10000.0, (y * 10000.0).round() / 10000.0])
        .collect();
    Some(pts)
}

fn auto_match_cache_path(photo_path: &Path) -> PathBuf {
    let key = file_cache_key(photo_path, "automatch_v1");
    cache_root_dir().join("automatch").join(format!("{}.json", key))
}

fn compute_and_cache_auto_match_from_raw(
    photo_path: &Path,
    raw_img: &DynamicImage,
) -> Option<Vec<[f32; 2]>> {
    let (fast_emb, _, _, orient) = extract_fast_raw_header_preview(photo_path);
    let emb_img = if let Some(e) = fast_emb {
        apply_orientation(e, orient)
    } else if let Some(e) = extract_raw_embedded_preview_rawler(photo_path) {
        apply_orientation(e, orient)
    } else {
        return None;
    };

    let pts = compute_auto_match_curve_from_images(raw_img, &emb_img)?;
    let cp = auto_match_cache_path(photo_path);
    if let Some(parent) = cp.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(json) = serde_json::to_string(&pts) {
        let _ = fs::write(&cp, json);
    }
    Some(pts)
}

/// Returns the cached (or freshly computed) Auto-Matched Tone Curve for a RAW file.
/// Returns `None` for non-RAW images or if the RAW has no compatible embedded JPEG preview.
pub fn get_or_compute_auto_match_curve(photo_path: &Path) -> Option<Vec<[f32; 2]>> {
    let (real_path, _) = crate::sidecar::split_virtual_path(photo_path);
    let path = real_path.as_path();
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    if !is_raw_extension(&ext) {
        return None;
    }

    let cp = auto_match_cache_path(path);
    if cp.is_file() {
        if let Ok(txt) = fs::read_to_string(&cp) {
            if let Ok(pts) = serde_json::from_str::<Vec<[f32; 2]>>(&txt) {
                if pts.len() >= 2 {
                    return Some(pts);
                }
            }
        }
    }

    // Reuse cached develop preview JPEG if already built (avoids decoding 50MB RAW twice!)
    let prev_key = file_cache_key(path, "dev_v3_2048");
    let prev_path = cache_root_dir().join("previews").join(format!("{}.jpg", prev_key));
    let raw_img = if prev_path.is_file() {
        image::open(&prev_path).ok().or_else(|| decode_raw_developed(path).ok())?
    } else {
        decode_raw_developed(path).ok()?
    };
    compute_and_cache_auto_match_from_raw(path, &raw_img)
}

/// Returns high-quality JPEG (quality 96) up to `max_dim` (default 2048px) for the Develop WebGL2 viewport.
pub fn get_develop_preview_jpeg(path: &Path, max_dim: u32) -> Result<Vec<u8>, String> {
    let (real_path, _) = crate::sidecar::split_virtual_path(path);
    let path = real_path.as_path();
    let clamped = max_dim.clamp(512, 3200);
    let key = file_cache_key(path, &format!("dev_v3_{}", clamped));

    if let Ok(mut cache) = PREVIEW_MEM_CACHE.lock() {
        if let Some(hit) = cache.get(&key) {
            return Ok(hit.clone());
        }
    }

    let prev_dir = cache_root_dir().join("previews");
    let prev_path = prev_dir.join(format!("{}.jpg", key));
    if prev_path.is_file() {
        if let Ok(bytes) = fs::read(&prev_path) {
            if let Ok(mut cache) = PREVIEW_MEM_CACHE.lock() {
                cache.put(key, bytes.clone());
            }
            return Ok(bytes);
        }
    }

    let img = decode_image_full(path)?;
    let (w, h) = img.dimensions();
    let resized = if w > clamped || h > clamped {
        img.resize(clamped, clamped, FilterType::CatmullRom)
    } else {
        img
    };

    let rgb = resized.to_rgb8();
    let mut buf = Cursor::new(Vec::new());
    let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, 96);
    enc.encode_image(&rgb).map_err(|e| e.to_string())?;
    let bytes = buf.into_inner();

    let _ = fs::create_dir_all(&prev_dir);
    let _ = fs::write(&prev_path, &bytes);
    if let Ok(mut cache) = PREVIEW_MEM_CACHE.lock() {
        cache.put(key, bytes.clone());
    }
    // Precompute Auto-Matched RAW tone curve using the already-decoded image (zero extra RAW decode)
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    if is_raw_extension(&ext) && !auto_match_cache_path(path).is_file() {
        let _ = compute_and_cache_auto_match_from_raw(path, &resized);
    }
    Ok(bytes)
}

/// Convert DynamicImage to normalized f32 RGB buffer (0.0..1.0).
pub fn dynamic_to_rgb_f32(img: &DynamicImage) -> (u32, u32, Vec<f32>) {
    match img {
        DynamicImage::ImageRgb16(rgb16) => {
            let (w, h) = rgb16.dimensions();
            let raw = rgb16.as_raw();
            let mut out = Vec::with_capacity(raw.len());
            for &v in raw {
                out.push(v as f32 / 65535.0);
            }
            (w, h, out)
        }
        DynamicImage::ImageRgb32F(rgb32) => {
            let (w, h) = rgb32.dimensions();
            (w, h, rgb32.as_raw().clone())
        }
        _ => {
            let rgb8 = img.to_rgb8();
            let (w, h) = rgb8.dimensions();
            let raw = rgb8.as_raw();
            let mut out = Vec::with_capacity(raw.len());
            for &v in raw {
                out.push(v as f32 / 255.0);
            }
            (w, h, out)
        }
    }
}

pub fn rgb_f32_to_rgb8(w: u32, h: u32, buf: &[f32]) -> RgbImage {
    let mut bytes = Vec::with_capacity(buf.len());
    for &v in buf {
        bytes.push((v.clamp(0.0, 1.0) * 255.0 + 0.5) as u8);
    }
    RgbImage::from_raw(w, h, bytes).expect("RGB8 buffer size mismatch")
}

pub fn rgb_f32_to_rgb16(
    w: u32,
    h: u32,
    buf: &[f32],
) -> image::ImageBuffer<image::Rgb<u16>, Vec<u16>> {
    let mut vals = Vec::with_capacity(buf.len());
    for &v in buf {
        vals.push((v.clamp(0.0, 1.0) * 65535.0 + 0.5) as u16);
    }
    image::ImageBuffer::from_raw(w, h, vals).expect("RGB16 buffer size mismatch")
}

pub fn encode_png_bytes(img: &DynamicImage) -> Result<Vec<u8>, String> {
    let mut cursor = Cursor::new(Vec::new());
    img.write_to(&mut cursor, ImageFormat::Png)
        .map_err(|e| e.to_string())?;
    Ok(cursor.into_inner())
}

/// Extracts the APP1 `Exif\0\0` segment from a JPEG source file (patching Orientation tag to 1
/// because Kehys RAW already applies orientation during decode) so camera EXIF travels into exports.
pub fn extract_jpeg_exif_app1_normalized(src_path: &Path) -> Option<Vec<u8>> {
    let (real_path, _) = crate::sidecar::split_virtual_path(src_path);
    let ext = real_path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if ext != "jpg" && ext != "jpeg" {
        return None;
    }
    let mut file = fs::File::open(&real_path).ok()?;
    let mut buf = Vec::with_capacity(128 * 1024);
    file.by_ref().take(512 * 1024).read_to_end(&mut buf).ok()?;
    if buf.len() < 4 || buf[0] != 0xFF || buf[1] != 0xD8 {
        return None;
    }
    let mut pos = 2usize;
    while pos + 4 <= buf.len() {
        if buf[pos] != 0xFF {
            return None;
        }
        let marker = buf[pos + 1];
        if marker == 0xDA || marker == 0xD9 {
            return None;
        }
        if pos + 4 > buf.len() {
            return None;
        }
        let seg_len = u16::from_be_bytes([buf[pos + 2], buf[pos + 3]]) as usize;
        if seg_len < 2 || pos + 2 + seg_len > buf.len() {
            return None;
        }
        let payload = &buf[pos + 4..pos + 2 + seg_len];
        if marker == 0xE1 && payload.starts_with(b"Exif\0\0") {
            let mut seg = buf[pos..pos + 2 + seg_len].to_vec();
            patch_exif_orientation_to_1(&mut seg[10..]);
            return Some(seg);
        }
        pos += 2 + seg_len;
    }
    None
}

fn patch_exif_orientation_to_1(tiff: &mut [u8]) {
    if tiff.len() < 8 {
        return;
    }
    let little = match (tiff[0], tiff[1]) {
        (b'I', b'I') => true,
        (b'M', b'M') => false,
        _ => return,
    };
    let read_u16 = |b: &[u8], off: usize| -> Option<u16> {
        let s = b.get(off..off + 2)?;
        Some(if little {
            u16::from_le_bytes([s[0], s[1]])
        } else {
            u16::from_be_bytes([s[0], s[1]])
        })
    };
    let read_u32 = |b: &[u8], off: usize| -> Option<u32> {
        let s = b.get(off..off + 4)?;
        Some(if little {
            u32::from_le_bytes([s[0], s[1], s[2], s[3]])
        } else {
            u32::from_be_bytes([s[0], s[1], s[2], s[3]])
        })
    };
    let Some(ifd0) = read_u32(tiff, 4).map(|v| v as usize) else {
        return;
    };
    let Some(count) = read_u16(tiff, ifd0).map(|v| v as usize) else {
        return;
    };
    for i in 0..count {
        let entry = ifd0 + 2 + i * 12;
        let Some(tag) = read_u16(tiff, entry) else {
            return;
        };
        if tag == 0x0112 {
            // Orientation tag (SHORT = 1)
            let val_bytes = if little { 1u16.to_le_bytes() } else { 1u16.to_be_bytes() };
            if entry + 10 <= tiff.len() {
                tiff[entry + 8] = val_bytes[0];
                tiff[entry + 9] = val_bytes[1];
            }
            return;
        }
    }
}

/// Inserts a JPEG APP1 EXIF segment immediately after the SOI (`FF D8`) marker.
pub fn inject_jpeg_app1_segment(jpeg: &[u8], app1_seg: &[u8]) -> Vec<u8> {
    if jpeg.len() < 2 || jpeg[0] != 0xFF || jpeg[1] != 0xD8 {
        return jpeg.to_vec();
    }
    let mut out = Vec::with_capacity(jpeg.len() + app1_seg.len());
    out.extend_from_slice(&jpeg[..2]);
    out.extend_from_slice(app1_seg);
    out.extend_from_slice(&jpeg[2..]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::recipe::EditRecipe;
    use crate::sidecar::{create_virtual_copy, save_recipe};
    use image::Rgb;

    #[test]
    fn test_edited_and_virtual_copy_thumbnails_reflect_edits() {
        let tmp = std::env::temp_dir().join(format!("kehys_ethumb_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();

        // Bright red test image
        let photo = tmp.join("red_shot.png");
        let img = RgbImage::from_pixel(160, 120, Rgb([230, 30, 30]));
        img.save(&photo).unwrap();

        // Unedited master thumbnail should stay red (R >> G)
        let orig_bytes = get_thumbnail_jpeg(&photo, 200).unwrap();
        let orig_rgb = image::load_from_memory(&orig_bytes).unwrap().to_rgb8();
        let p0 = orig_rgb.get_pixel(80, 60);
        assert!(p0[0] > 180 && p0[1] < 80, "Master thumb should be red: {:?}", p0);

        // Create a B&W Virtual Copy -> its thumbnail must render monochrome while master stays red!
        let (vpath, _, _, mut vc_rec) = create_virtual_copy(&photo, Some("B&W")).unwrap();
        vc_rec.bw_enabled = true;
        save_recipe(Path::new(&vpath), &vc_rec).unwrap();

        let vc_bytes = get_thumbnail_jpeg(Path::new(&vpath), 200).unwrap();
        let vc_rgb = image::load_from_memory(&vc_bytes).unwrap().to_rgb8();
        let pvc = vc_rgb.get_pixel(80, 60);
        assert!(
            (pvc[0] as i32 - pvc[1] as i32).abs() <= 4 && (pvc[1] as i32 - pvc[2] as i32).abs() <= 4,
            "B&W Virtual Copy thumb should be monochrome: {:?}",
            pvc
        );

        // Verify master is still red
        let master_again = get_thumbnail_jpeg(&photo, 200).unwrap();
        let master_rgb = image::load_from_memory(&master_again).unwrap().to_rgb8();
        assert!(master_rgb.get_pixel(80, 60)[0] > 180);

        // Also test crop edit on master changes thumbnail dimensions
        let mut cropped = EditRecipe::default();
        cropped.crop.x = 0.0;
        cropped.crop.y = 0.0;
        cropped.crop.w = 0.5;
        cropped.crop.h = 1.0;
        save_recipe(&photo, &cropped).unwrap();
        let cropped_bytes = get_thumbnail_jpeg(&photo, 200).unwrap();
        let cropped_img = image::load_from_memory(&cropped_bytes).unwrap();
        assert!(
            cropped_img.width() < cropped_img.height(),
            "Cropped 50% width thumb should be portrait ({}x{})",
            cropped_img.width(),
            cropped_img.height()
        );

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_cr3_cmt1_orientation_upright() {
        let sample = Path::new(r"H:\2026\2026-04-30\I29A0197.CR3");
        if !sample.is_file() {
            return;
        }
        let o = read_exif_orientation(sample);
        assert_eq!(o, 8, "Expected Canon CR3 CMT1 Orientation=8, got {}", o);
        let bytes = get_thumbnail_jpeg(sample, 420).unwrap();
        let img = image::load_from_memory(&bytes).unwrap();
        assert!(
            img.height() > img.width(),
            "Portrait CR3 thumbnail should be upright (H>W), got {}x{}",
            img.width(),
            img.height()
        );
    }

    #[test]
    fn test_auto_match_curve_cr3() {
        let sample = Path::new(r"H:\2026\2026-04-30\I29A0197.CR3");
        if !sample.is_file() {
            return;
        }
        let pts = get_or_compute_auto_match_curve(sample)
            .expect("Expected Auto-Match curve for Canon CR3");
        assert_eq!(pts.len(), 11, "Expected 11 curve control points");
        for i in 1..pts.len() {
            assert!(
                pts[i][0] > pts[i - 1][0],
                "Curve X must be strictly increasing: {:?}",
                pts
            );
            assert!(
                pts[i][1] >= pts[i - 1][1],
                "Curve Y must be monotonic: {:?}",
                pts
            );
            assert!((0.0..=1.0).contains(&pts[i][1]));
        }
        let max_dev = pts
            .iter()
            .map(|p| (p[1] - p[0]).abs())
            .fold(0.0f32, f32::max);
        println!("I29A0197.CR3 Auto-Match curve (max_dev={:.4}): {:?}", max_dev, pts);
    }
}

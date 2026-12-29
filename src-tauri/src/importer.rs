use crate::logger::{log_info, log_warn};
use crate::media::{is_raw_extension, is_supported_image, read_exif_summary};
use chrono::{DateTime, Local};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter};

static IMPORT_CANCEL: AtomicBool = AtomicBool::new(false);

pub fn cancel_import() {
    IMPORT_CANCEL.store(true, Ordering::SeqCst);
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportDevice {
    pub path: String,
    pub label: String,
    pub photo_count: usize,
    pub is_removable: bool,
    pub has_dcim: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportPhotoItem {
    pub path: String,
    pub name: String,
    pub ext: String,
    pub is_raw: bool,
    pub size_bytes: u64,
    pub modified_ms: u64,
    pub date_taken: String,
    pub date_folder: String, // YYYY-MM-DD
    pub already_imported: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportConfig {
    pub dest_dir: String,
    pub backup_enabled: bool,
    pub backup_dir: String,
    /// "yyyy_ymd" | "ymd" | "none"
    pub date_folder_mode: String,
    /// Optional label appended to date folder (or used as folder when mode == "none")
    pub subfolder_suffix: String,
    /// "keep" | "suffix" | "prefix"
    pub rename_mode: String,
    pub rename_text: String,
    pub skip_duplicates: bool,
    pub auto_prompt_devices: bool,
}

impl Default for ImportConfig {
    fn default() -> Self {
        let default_dest = dirs::picture_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .to_string_lossy()
            .to_string();
        Self {
            dest_dir: default_dest,
            backup_enabled: false,
            backup_dir: String::new(),
            date_folder_mode: "yyyy_ymd".to_string(),
            subfolder_suffix: String::new(),
            rename_mode: "keep".to_string(),
            rename_text: String::new(),
            skip_duplicates: true,
            auto_prompt_devices: true,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportProgressEvent {
    pub job_id: String,
    pub current: usize,
    pub total: usize,
    pub file_name: String,
    pub copied_bytes: u64,
    pub dest_folder: String,
    pub skipped: usize,
    pub done: bool,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    pub imported: usize,
    pub backed_up: usize,
    pub skipped: usize,
    pub errors: Vec<String>,
    pub last_dest_folder: String,
}

fn settings_path() -> PathBuf {
    let base = dirs::data_local_dir().unwrap_or_else(|| PathBuf::from("."));
    base.join("KehysRAW").join("import_settings.json")
}

pub fn load_import_config() -> ImportConfig {
    let p = settings_path();
    fs::read_to_string(&p)
        .ok()
        .and_then(|s| serde_json::from_str::<ImportConfig>(&s).ok())
        .unwrap_or_default()
}

pub fn save_import_config(cfg: &ImportConfig) -> Result<(), String> {
    let p = settings_path();
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
    fs::write(&p, json).map_err(|e| format!("Failed saving import settings: {}", e))
}

#[cfg(target_os = "windows")]
fn enumerate_volumes_with_type() -> Vec<(String, String, bool)> {
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt;

    const DRIVE_REMOVABLE: u32 = 2;
    const DRIVE_FIXED: u32 = 3;

    #[link(name = "kernel32")]
    extern "system" {
        fn GetLogicalDrives() -> u32;
        fn GetDriveTypeW(lp_root_path_name: *const u16) -> u32;
        fn GetVolumeInformationW(
            lp_root_path_name: *const u16,
            lp_volume_name_buffer: *mut u16,
            n_volume_name_size: u32,
            lp_volume_serial_number: *mut u32,
            lp_maximum_component_length: *mut u32,
            lp_file_system_flags: *mut u32,
            lp_file_system_name_buffer: *mut u16,
            n_file_system_name_size: u32,
        ) -> i32;
    }

    let mut out = Vec::new();
    let mask = unsafe { GetLogicalDrives() };
    for i in 0..26u32 {
        if (mask & (1 << i)) == 0 {
            continue;
        }
        let letter = (b'A' + i as u8) as char;
        let drive = format!("{}:\\", letter);
        let mut wide: Vec<u16> = drive.encode_utf16().collect();
        wide.push(0);

        let dtype = unsafe { GetDriveTypeW(wide.as_ptr()) };
        if dtype != DRIVE_REMOVABLE && dtype != DRIVE_FIXED {
            continue;
        }

        let mut vol_buf = [0u16; 261];
        let ok = unsafe {
            GetVolumeInformationW(
                wide.as_ptr(),
                vol_buf.as_mut_ptr(),
                vol_buf.len() as u32,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                0,
            )
        };
        let label = if ok != 0 {
            let len = vol_buf.iter().position(|&c| c == 0).unwrap_or(0);
            OsString::from_wide(&vol_buf[..len])
                .to_string_lossy()
                .trim()
                .to_string()
        } else {
            String::new()
        };

        let is_removable = dtype == DRIVE_REMOVABLE;
        let display = if !label.is_empty() {
            format!("{} ({}:)", label, letter)
        } else if is_removable {
            format!("Removable Card ({}:)", letter)
        } else {
            format!("Local Disk ({}:)", letter)
        };
        out.push((display, drive, is_removable));
    }
    out
}

#[cfg(target_os = "macos")]
fn enumerate_volumes_with_type() -> Vec<(String, String, bool)> {
    let mut out = Vec::new();
    if let Ok(entries) = fs::read_dir("/Volumes") {
        for ent in entries.flatten() {
            let p = ent.path();
            // Skip symlink to root disk "/"
            if fs::read_link(&p).map(|t| t == Path::new("/")).unwrap_or(false) {
                continue;
            }
            if !p.is_dir() {
                continue;
            }
            let name = p
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("Volume")
                .to_string();
            let has_dcim = p.join("DCIM").is_dir();
            out.push((name, p.to_string_lossy().to_string(), has_dcim));
        }
    }
    out
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
fn enumerate_volumes_with_type() -> Vec<(String, String, bool)> {
    Vec::new()
}

fn is_skip_dir(name: &str) -> bool {
    name.starts_with('.')
        || name.starts_with('$')
        || name.eq_ignore_ascii_case("System Volume Information")
        || name.eq_ignore_ascii_case("MISC")
        || name.eq_ignore_ascii_case("PRIVATE")
        || name.eq_ignore_ascii_case("FOUND.000")
}

fn collect_images_recursive(root: &Path, max_depth: usize, max_files: usize, out: &mut Vec<PathBuf>) {
    if out.len() >= max_files {
        return;
    }
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    let mut subdirs = Vec::new();
    for ent in entries.flatten() {
        if out.len() >= max_files {
            break;
        }
        let Ok(ft) = ent.file_type() else {
            continue;
        };
        let p = ent.path();
        if ft.is_dir() {
            if max_depth > 0 {
                let name = ent.file_name().to_string_lossy().to_string();
                if !is_skip_dir(&name) {
                    subdirs.push(p);
                }
            }
        } else if ft.is_file() && is_supported_image(&p) {
            out.push(p);
        }
    }
    for d in subdirs {
        if out.len() >= max_files {
            break;
        }
        collect_images_recursive(&d, max_depth - 1, max_files, out);
    }
}

fn count_media_on_device(root: &Path, is_removable: bool) -> (usize, bool) {
    let dcim = root.join("DCIM");
    let has_dcim = dcim.is_dir();
    let mut found = Vec::new();
    if has_dcim {
        collect_images_recursive(&dcim, 4, 5000, &mut found);
    } else if is_removable {
        collect_images_recursive(root, 3, 5000, &mut found);
    }
    (found.len(), has_dcim)
}

/// Lists all currently connected camera cards, removable drives, or drives with a `DCIM/` folder.
pub fn list_import_devices() -> Vec<ImportDevice> {
    let vols = enumerate_volumes_with_type();
    let mut devices = Vec::new();
    for (label, path_str, is_removable) in vols {
        let p = Path::new(&path_str);
        if !p.is_dir() {
            continue;
        }
        let dcim_dir = p.join("DCIM");
        let has_dcim = dcim_dir.is_dir();
        if !is_removable && !has_dcim {
            continue;
        }
        let (photo_count, _) = count_media_on_device(p, is_removable);
        devices.push(ImportDevice {
            path: path_str,
            label,
            photo_count,
            is_removable,
            has_dcim,
        });
    }
    devices
}

/// Starts a lightweight background thread that polls for newly plugged-in camera cards / USB drives
/// and emits `import-device-detected` when a new device containing photos is mounted.
pub fn start_device_watcher(app: AppHandle) {
    std::thread::Builder::new()
        .name("kehys-device-watcher".to_string())
        .spawn(move || {
            let mut seen: HashSet<String> = enumerate_volumes_with_type()
                .into_iter()
                .map(|(_, path, _)| path)
                .collect();

            loop {
                std::thread::sleep(Duration::from_millis(2500));
                let current_vols = enumerate_volumes_with_type();
                let current_set: HashSet<String> =
                    current_vols.iter().map(|(_, p, _)| p.clone()).collect();

                // Drop unplugged drives so re-inserting the same SD card triggers a prompt again
                seen.retain(|p| current_set.contains(p));

                for (label, path_str, is_removable) in current_vols {
                    if seen.contains(&path_str) {
                        continue;
                    }
                    seen.insert(path_str.clone());

                    if !load_import_config().auto_prompt_devices {
                        continue;
                    }

                    // Give the OS a moment to finish mounting exFAT/FAT32 SD cards
                    std::thread::sleep(Duration::from_millis(800));
                    let p = Path::new(&path_str);
                    if !p.is_dir() {
                        continue;
                    }
                    let (photo_count, has_dcim) = count_media_on_device(p, is_removable);
                    if photo_count > 0 && (is_removable || has_dcim) {
                        log_info(&format!(
                            "Import device detected: {} ({}) — {} photos (dcim={})",
                            label, path_str, photo_count, has_dcim
                        ));
                        let _ = app.emit(
                            "import-device-detected",
                            ImportDevice {
                                path: path_str,
                                label,
                                photo_count,
                                is_removable,
                                has_dcim,
                            },
                        );
                    }
                }
            }
        })
        .ok();
}

fn parse_exif_date_folder(date_taken: &str) -> Option<String> {
    // Common EXIF format: "2026:12:29 14:23:05" or "2026-12-29 14:23:05"
    let s = date_taken.trim();
    if s.len() < 10 {
        return None;
    }
    let bytes = s.as_bytes();
    if bytes[4] != b':' && bytes[4] != b'-' {
        return None;
    }
    if bytes[7] != b':' && bytes[7] != b'-' {
        return None;
    }
    let y = &s[0..4];
    let m = &s[5..7];
    let d = &s[8..10];
    if y.bytes().all(|c| c.is_ascii_digit())
        && m.bytes().all(|c| c.is_ascii_digit())
        && d.bytes().all(|c| c.is_ascii_digit())
    {
        return Some(format!("{}-{}-{}", y, m, d));
    }
    None
}

fn modified_date_folder(modified: Option<SystemTime>) -> String {
    let dt: DateTime<Local> = modified.unwrap_or_else(SystemTime::now).into();
    dt.format("%Y-%m-%d").to_string()
}

fn build_dest_existing_index(dest_dir: &str) -> HashMap<String, HashSet<u64>> {
    let mut index: HashMap<String, HashSet<u64>> = HashMap::new();
    let root = Path::new(dest_dir);
    if !root.is_dir() {
        return index;
    }
    let mut files = Vec::new();
    collect_images_recursive(root, 3, 25000, &mut files);
    for p in files {
        if let (Some(name), Ok(meta)) = (p.file_name().and_then(|s| s.to_str()), fs::metadata(&p)) {
            index
                .entry(name.to_lowercase())
                .or_default()
                .insert(meta.len());
        }
    }
    index
}

/// Scans an SD card or folder for importable photos with fast EXIF date extraction and duplicate detection.
pub fn scan_import_source(source_path: &str, dest_dir: &str) -> Result<Vec<ImportPhotoItem>, String> {
    let root = Path::new(source_path);
    if !root.is_dir() {
        return Err(format!("Source folder not found: {}", source_path));
    }

    let dcim = root.join("DCIM");
    let scan_root = if dcim.is_dir() { dcim.as_path() } else { root };

    let mut files = Vec::new();
    collect_images_recursive(scan_root, 4, 5000, &mut files);

    let dest_index = if !dest_dir.trim().is_empty() {
        build_dest_existing_index(dest_dir.trim())
    } else {
        HashMap::new()
    };

    let mut items: Vec<ImportPhotoItem> = files
        .par_iter()
        .filter_map(|p| {
            let meta = fs::metadata(p).ok()?;
            let name = p.file_name()?.to_string_lossy().to_string();
            let ext = p
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("")
                .to_lowercase();
            let is_raw = is_raw_extension(&ext);
            let modified = meta.modified().ok();
            let modified_ms = modified
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);

            let (exif, _) = read_exif_summary(p);
            let date_folder = parse_exif_date_folder(&exif.date_taken)
                .unwrap_or_else(|| modified_date_folder(modified));

            let already_imported = dest_index
                .get(&name.to_lowercase())
                .map(|sizes| sizes.contains(&meta.len()))
                .unwrap_or(false);

            Some(ImportPhotoItem {
                path: p.to_string_lossy().to_string(),
                name,
                ext: ext.to_uppercase(),
                is_raw,
                size_bytes: meta.len(),
                modified_ms,
                date_taken: exif.date_taken,
                date_folder,
                already_imported,
            })
        })
        .collect();

    items.sort_by(|a, b| {
        b.date_folder
            .cmp(&a.date_folder)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });

    Ok(items)
}

fn sanitize_path_segment(raw: &str) -> String {
    raw.trim()
        .chars()
        .filter(|c| !matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
        .collect::<String>()
        .trim()
        .replace("..", "")
}

pub fn compute_relative_dest_folder(date_folder: &str, cfg: &ImportConfig) -> PathBuf {
    let suffix = sanitize_path_segment(&cfg.subfolder_suffix);
    let year = date_folder.get(0..4).unwrap_or("0000");

    match cfg.date_folder_mode.as_str() {
        "ymd" => {
            let folder_name = if suffix.is_empty() {
                date_folder.to_string()
            } else {
                format!("{}_{}", date_folder, suffix)
            };
            PathBuf::from(folder_name)
        }
        "none" => {
            if suffix.is_empty() {
                PathBuf::new()
            } else {
                PathBuf::from(suffix)
            }
        }
        _ => {
            // Default: "yyyy_ymd" -> 2026/2026-12-29[_Suffix]
            let day_name = if suffix.is_empty() {
                date_folder.to_string()
            } else {
                format!("{}_{}", date_folder, suffix)
            };
            PathBuf::from(year).join(day_name)
        }
    }
}

pub fn compute_target_filename(orig_name: &str, cfg: &ImportConfig) -> String {
    let p = Path::new(orig_name);
    let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or(orig_name);
    let ext = p.extension().and_then(|s| s.to_str()).unwrap_or("");
    let tag = sanitize_path_segment(&cfg.rename_text);

    let new_stem = match cfg.rename_mode.as_str() {
        "suffix" if !tag.is_empty() => format!("{}{}", stem, tag),
        "prefix" if !tag.is_empty() => format!("{}{}", tag, stem),
        _ => stem.to_string(),
    };

    if ext.is_empty() {
        new_stem
    } else {
        format!("{}.{}", new_stem, ext)
    }
}

fn atomic_copy_file(src: &Path, dst: &Path) -> Result<u64, String> {
    if let Some(parent) = dst.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Cannot create folder {:?}: {}", parent, e))?;
    }
    let tmp = dst.with_extension(format!(
        "{}.kehys_part",
        dst.extension().and_then(|e| e.to_str()).unwrap_or("tmp")
    ));
    let bytes = fs::copy(src, &tmp).map_err(|e| format!("Copy failed for {:?}: {}", src, e))?;
    if dst.exists() {
        let _ = fs::remove_file(&tmp);
        return Err(format!("Target already exists: {:?}", dst));
    }
    fs::rename(&tmp, dst).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Failed finalizing {:?}: {}", dst, e)
    })?;
    Ok(bytes)
}

fn resolve_non_conflicting_path(dir: &Path, filename: &str) -> PathBuf {
    let candidate = dir.join(filename);
    if !candidate.exists() {
        return candidate;
    }
    let p = Path::new(filename);
    let stem = p.file_stem().and_then(|s| s.to_str()).unwrap_or("photo");
    let ext = p.extension().and_then(|s| s.to_str()).unwrap_or("");
    for i in 1..10000 {
        let alt = if ext.is_empty() {
            format!("{}_{}", stem, i)
        } else {
            format!("{}_{}.{}", stem, i, ext)
        };
        let cp = dir.join(alt);
        if !cp.exists() {
            return cp;
        }
    }
    candidate
}

pub fn run_import_job(
    app: Option<&AppHandle>,
    job_id: &str,
    paths: &[String],
    config: &ImportConfig,
) -> Result<ImportResult, String> {
    IMPORT_CANCEL.store(false, Ordering::SeqCst);

    let dest_root = Path::new(config.dest_dir.trim());
    if config.dest_dir.trim().is_empty() {
        return Err("Please choose a destination folder.".to_string());
    }
    fs::create_dir_all(dest_root)
        .map_err(|e| format!("Cannot create destination folder: {}", e))?;

    let backup_root = if config.backup_enabled && !config.backup_dir.trim().is_empty() {
        let bp = PathBuf::from(config.backup_dir.trim());
        fs::create_dir_all(&bp).map_err(|e| format!("Cannot create backup folder: {}", e))?;
        Some(bp)
    } else {
        None
    };

    let _ = save_import_config(config);

    let total = paths.len();
    let mut imported = 0usize;
    let mut backed_up = 0usize;
    let mut skipped = 0usize;
    let mut copied_bytes = 0u64;
    let mut errors: Vec<String> = Vec::new();
    let mut last_dest_folder = dest_root.to_string_lossy().to_string();

    for (idx, p_str) in paths.iter().enumerate() {
        if IMPORT_CANCEL.load(Ordering::SeqCst) {
            break;
        }

        let src = Path::new(p_str);
        if !src.is_file() {
            errors.push(format!("Missing source file: {}", p_str));
            continue;
        }

        let orig_name = src
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("photo");
        let src_meta = fs::metadata(src).ok();
        let src_size = src_meta.as_ref().map(|m| m.len()).unwrap_or(0);
        let (exif, _) = read_exif_summary(src);
        let date_folder = parse_exif_date_folder(&exif.date_taken)
            .unwrap_or_else(|| modified_date_folder(src_meta.and_then(|m| m.modified().ok())));

        let rel_dir = compute_relative_dest_folder(&date_folder, config);
        let target_dir = if rel_dir.as_os_str().is_empty() {
            dest_root.to_path_buf()
        } else {
            dest_root.join(&rel_dir)
        };
        let target_name = compute_target_filename(orig_name, config);
        let candidate_dst = target_dir.join(&target_name);
        last_dest_folder = target_dir.to_string_lossy().to_string();

        // Duplicate skip check (exact size match at target location)
        if config.skip_duplicates && candidate_dst.is_file() {
            let dst_size = fs::metadata(&candidate_dst).map(|m| m.len()).unwrap_or(u64::MAX);
            if dst_size == src_size {
                skipped += 1;
                if let Some(h) = app {
                    let _ = h.emit(
                        "import-progress",
                        ImportProgressEvent {
                            job_id: job_id.to_string(),
                            current: idx + 1,
                            total,
                            file_name: target_name,
                            copied_bytes,
                            dest_folder: last_dest_folder.clone(),
                            skipped,
                            done: false,
                            errors: errors.clone(),
                        },
                    );
                }
                continue;
            }
        }

        let final_dst = resolve_non_conflicting_path(&target_dir, &target_name);
        let final_name = final_dst
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or(&target_name)
            .to_string();

        match atomic_copy_file(src, &final_dst) {
            Ok(bytes) => {
                imported += 1;
                copied_bytes += bytes;

                // Simultaneous mirror copy to backup destination (if enabled)
                if let Some(ref b_root) = backup_root {
                    let b_dir = if rel_dir.as_os_str().is_empty() {
                        b_root.to_path_buf()
                    } else {
                        b_root.join(&rel_dir)
                    };
                    let b_dst = b_dir.join(&final_name);
                    if b_dst.is_file() {
                        let b_sz = fs::metadata(&b_dst).map(|m| m.len()).unwrap_or(u64::MAX);
                        if b_sz == src_size {
                            backed_up += 1;
                        } else {
                            let alt = resolve_non_conflicting_path(&b_dir, &final_name);
                            match atomic_copy_file(src, &alt) {
                                Ok(_) => backed_up += 1,
                                Err(e) => {
                                    log_warn(&format!("Backup copy error: {}", e));
                                    errors.push(format!("Backup failed for {}: {}", final_name, e));
                                }
                            }
                        }
                    } else {
                        match atomic_copy_file(src, &b_dst) {
                            Ok(_) => backed_up += 1,
                            Err(e) => {
                                log_warn(&format!("Backup copy error: {}", e));
                                errors.push(format!("Backup failed for {}: {}", final_name, e));
                            }
                        }
                    }
                }
            }
            Err(e) => {
                log_warn(&format!("Import copy error: {}", e));
                errors.push(format!("{}: {}", orig_name, e));
            }
        }

        if let Some(h) = app {
            let _ = h.emit(
                "import-progress",
                ImportProgressEvent {
                    job_id: job_id.to_string(),
                    current: idx + 1,
                    total,
                    file_name: final_name,
                    copied_bytes,
                    dest_folder: last_dest_folder.clone(),
                    skipped,
                    done: false,
                    errors: errors.clone(),
                },
            );
        }
    }

    log_info(&format!(
        "Import completed: imported={} backed_up={} skipped={} errors={}",
        imported,
        backed_up,
        skipped,
        errors.len()
    ));

    if let Some(h) = app {
        let _ = h.emit(
            "import-progress",
            ImportProgressEvent {
                job_id: job_id.to_string(),
                current: total,
                total,
                file_name: "Complete".to_string(),
                copied_bytes,
                dest_folder: last_dest_folder.clone(),
                skipped,
                done: true,
                errors: errors.clone(),
            },
        );
    }

    Ok(ImportResult {
        imported,
        backed_up,
        skipped,
        errors,
        last_dest_folder,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_import_naming_and_backup_copy() {
        let tmp = std::env::temp_dir().join(format!("kehys_import_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let src_dir = tmp.join("card").join("DCIM").join("100CANON");
        let dest_dir = tmp.join("photos");
        let backup_dir = tmp.join("backup");
        fs::create_dir_all(&src_dir).unwrap();

        let f1 = src_dir.join("I29A0001.CR3");
        fs::write(&f1, b"fake raw image bytes 12345").unwrap();

        let cfg = ImportConfig {
            dest_dir: dest_dir.to_string_lossy().to_string(),
            backup_enabled: true,
            backup_dir: backup_dir.to_string_lossy().to_string(),
            date_folder_mode: "yyyy_ymd".to_string(),
            subfolder_suffix: "Lapland".to_string(),
            rename_mode: "suffix".to_string(),
            rename_text: "_trip".to_string(),
            skip_duplicates: true,
            auto_prompt_devices: true,
        };

        assert_eq!(
            compute_relative_dest_folder("2026-12-29", &cfg),
            PathBuf::from("2026").join("2026-12-29_Lapland")
        );
        assert_eq!(
            compute_target_filename("I29A0001.CR3", &cfg),
            "I29A0001_trip.CR3"
        );

        let res1 = run_import_job(None, "job1", &[f1.to_string_lossy().to_string()], &cfg).unwrap();
        assert_eq!(res1.imported, 1);
        assert_eq!(res1.backed_up, 1);
        assert_eq!(res1.skipped, 0);
        assert!(res1.errors.is_empty());

        // Second run should skip exact duplicate
        let res2 = run_import_job(None, "job2", &[f1.to_string_lossy().to_string()], &cfg).unwrap();
        assert_eq!(res2.imported, 0);
        assert_eq!(res2.skipped, 1);

        // Verify backup mirror exists
        let backup_files = {
            let mut v = Vec::new();
            collect_images_recursive(&backup_dir, 4, 100, &mut v);
            v
        };
        assert_eq!(backup_files.len(), 1);
        assert!(backup_files[0].to_string_lossy().ends_with("I29A0001_trip.CR3"));

        let _ = fs::remove_dir_all(&tmp);
    }
}

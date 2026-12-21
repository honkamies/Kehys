use crate::media::{is_raw_extension, is_supported_image, thumb_cache_exists};
use crate::recipe::{ColorLabel, FlagState};
use crate::sidecar::{
    has_sidecar, load_recipe, make_virtual_path, parse_virtual_sidecar_filename, split_virtual_path,
};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderNode {
    pub name: String,
    pub path: String,
    pub has_children: bool,
    pub is_drive: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ExifSummary {
    pub camera: String,
    pub lens: String,
    pub focal_length: String,
    pub aperture: String,
    pub shutter_speed: String,
    pub iso: String,
    pub date_taken: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaItem {
    pub path: String,
    pub source_path: String,
    pub name: String,
    pub ext: String,
    pub is_raw: bool,
    pub is_virtual_copy: bool,
    pub virtual_copy_id: Option<String>,
    pub copy_name: Option<String>,
    pub size_bytes: u64,
    pub modified_ms: u64,
    pub width: u32,
    pub height: u32,
    pub has_sidecar: bool,
    pub thumb_ready: bool,
    pub rating: u8,
    pub flag: FlagState,
    pub color_label: ColorLabel,
    pub exif: ExifSummary,
}

#[cfg(target_os = "windows")]
mod win_drives {
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt;

    const DRIVE_REMOVABLE: u32 = 2;
    const DRIVE_REMOTE: u32 = 4;
    const DRIVE_CDROM: u32 = 5;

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

    pub fn enumerate_drives() -> Vec<(String, String)> {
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

            let display = if !label.is_empty() {
                format!("{} ({}:)", label, letter)
            } else {
                let fallback = match dtype {
                    DRIVE_REMOVABLE => "Removable Disk",
                    DRIVE_REMOTE => "Network Drive",
                    DRIVE_CDROM => "Optical Drive",
                    _ => "Local Disk",
                };
                format!("{} ({}:)", fallback, letter)
            };

            out.push((display, drive));
        }
        out
    }
}

fn is_visible_dir_name(name: &str) -> bool {
    !name.starts_with('.') && !name.starts_with('$') && name != "System Volume Information"
}

/// Fast non-recursive check: returns true as soon as the first visible child directory is found.
/// Uses `file_type()` directly from directory enumeration (no extra `stat` syscalls on Windows/macOS).
fn dir_has_visible_subfolders(path: &Path) -> bool {
    let Ok(entries) = fs::read_dir(path) else {
        return false;
    };
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if !ft.is_dir() {
            continue;
        }
        let name = entry.file_name();
        if is_visible_dir_name(&name.to_string_lossy()) {
            return true;
        }
    }
    false
}

pub fn get_quick_roots() -> Vec<FolderNode> {
    let mut roots = Vec::new();

    let user_dirs: Vec<(&str, Option<PathBuf>)> = vec![
        ("Pictures", dirs::picture_dir()),
        ("Desktop", dirs::desktop_dir()),
        ("Documents", dirs::document_dir()),
        ("Downloads", dirs::download_dir()),
    ];

    for (label, maybe_path) in user_dirs {
        if let Some(p) = maybe_path {
            if p.is_dir() {
                roots.push(FolderNode {
                    name: label.to_string(),
                    path: p.to_string_lossy().to_string(),
                    has_children: dir_has_visible_subfolders(&p),
                    is_drive: false,
                });
            }
        }
    }

    #[cfg(target_os = "windows")]
    {
        for (display_name, drive_path) in win_drives::enumerate_drives() {
            roots.push(FolderNode {
                name: display_name,
                path: drive_path,
                has_children: true,
                is_drive: true,
            });
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        if let Some(home) = dirs::home_dir() {
            roots.push(FolderNode {
                name: "Home".to_string(),
                path: home.to_string_lossy().to_string(),
                has_children: true,
                is_drive: true,
            });
        }
        roots.push(FolderNode {
            name: "/".to_string(),
            path: "/".to_string(),
            has_children: true,
            is_drive: true,
        });
    }

    roots
}

/// Lists ONLY immediate visible child directories and checks in parallel whether each has
/// at least one visible subfolder (short-circuiting on the first match) so the UI only shows
/// the `>` chevron when expandable subfolders actually exist.
pub fn list_subfolders(folder: &str) -> Result<Vec<FolderNode>, String> {
    let path = Path::new(folder);
    if !path.is_dir() {
        return Err(format!("Not a directory: {}", folder));
    }

    let mut raw_dirs: Vec<(String, PathBuf)> = Vec::new();
    let entries = fs::read_dir(path).map_err(|e| format!("Cannot read {}: {}", folder, e))?;

    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if !ft.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if !is_visible_dir_name(&name) {
            continue;
        }
        raw_dirs.push((name, entry.path()));
    }

    let mut children: Vec<FolderNode> = raw_dirs
        .into_par_iter()
        .map(|(name, full)| {
            let has_children = dir_has_visible_subfolders(&full);
            FolderNode {
                name,
                path: full.to_string_lossy().to_string(),
                has_children,
                is_drive: false,
            }
        })
        .collect();

    children.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    Ok(children)
}

/// Counts direct supported photo files in each folder (strictly non-recursive, extension-only check).
pub fn count_folder_media_batch(folders: &[String]) -> HashMap<String, usize> {
    folders
        .par_iter()
        .map(|folder| {
            let p = Path::new(folder);
            let mut count = 0usize;
            if let Ok(entries) = fs::read_dir(p) {
                for entry in entries.flatten() {
                    if let Ok(ft) = entry.file_type() {
                        if ft.is_file() && is_supported_image(&entry.path()) {
                            count += 1;
                        }
                    }
                }
            }
            (folder.clone(), count)
        })
        .collect()
}

/// Builds a `MediaItem` for a newly created virtual copy so the UI can insert it immediately without rescanning.
pub fn build_media_item_for_virtual_copy(
    virtual_path: &str,
    thumb_size: u32,
) -> Result<MediaItem, String> {
    let (real_path, vc_id) = split_virtual_path(Path::new(virtual_path));
    let copy_id = vc_id.ok_or_else(|| "Expected a virtual copy path".to_string())?;
    let meta = fs::metadata(&real_path).map_err(|e| format!("Cannot read photo metadata: {}", e))?;
    let name = real_path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "photo".to_string());
    let ext = real_path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    let is_raw = is_raw_extension(&ext);
    let modified_ms = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let recipe = load_recipe(Path::new(virtual_path));
    let copy_name = recipe
        .copy_name
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| format!("Copy {}", copy_id));
    let thumb_ready = thumb_cache_exists(&real_path, thumb_size, meta.len(), modified_ms / 1000);

    Ok(MediaItem {
        path: virtual_path.to_string(),
        source_path: real_path.to_string_lossy().to_string(),
        name,
        ext: ext.to_uppercase(),
        is_raw,
        is_virtual_copy: true,
        virtual_copy_id: Some(copy_id),
        copy_name: Some(copy_name),
        size_bytes: meta.len(),
        modified_ms,
        width: 0,
        height: 0,
        has_sidecar: true,
        thumb_ready,
        rating: recipe.rating,
        flag: recipe.flag,
        color_label: recipe.color_label,
        exif: ExifSummary::default(),
    })
}

/// Ultra-fast non-recursive folder scan:
/// ONLY lists direct files in `folder` (never dives into subfolders, never opens RAW pixel data).
/// Automatically discovers zero-duplication Virtual Copies (`*.vc_<id>.kehys.json`) right alongside each photo.
pub fn scan_folder_media(folder: &str, thumb_size: u32) -> Result<Vec<MediaItem>, String> {
    let path = Path::new(folder);
    if !path.is_dir() {
        return Err(format!("Not a directory: {}", folder));
    }

    // Automatically tuck any legacy root-folder *.kehys.json sidecars into hidden .kehys/
    crate::sidecar::migrate_folder_legacy_sidecars(path);

    let mut image_entries: Vec<PathBuf> = Vec::new();
    let mut vc_map: HashMap<String, Vec<String>> = HashMap::new();

    for e in fs::read_dir(path)
        .map_err(|e| format!("Cannot read {}: {}", folder, e))?
        .flatten()
    {
        let Ok(ft) = e.file_type() else {
            continue;
        };
        if !ft.is_file() {
            continue;
        }
        let p = e.path();
        if is_supported_image(&p) {
            image_entries.push(p);
        } else if let Some(fname) = p.file_name().and_then(|s| s.to_str()) {
            if let Some((base_name, copy_id)) = parse_virtual_sidecar_filename(fname) {
                let list = vc_map.entry(base_name.to_lowercase()).or_default();
                if !list.contains(&copy_id) {
                    list.push(copy_id);
                }
            }
        }
    }

    // Discover virtual copies inside the hidden .kehys/ sidecar folder
    let sc_dir = path.join(crate::sidecar::SIDECAR_DIR_NAME);
    if sc_dir.is_dir() {
        if let Ok(entries) = fs::read_dir(&sc_dir) {
            for e in entries.flatten() {
                let Ok(ft) = e.file_type() else {
                    continue;
                };
                if !ft.is_file() {
                    continue;
                }
                if let Some(fname) = e.path().file_name().and_then(|s| s.to_str()) {
                    if let Some((base_name, copy_id)) = parse_virtual_sidecar_filename(fname) {
                        let list = vc_map.entry(base_name.to_lowercase()).or_default();
                        if !list.contains(&copy_id) {
                            list.push(copy_id);
                        }
                    }
                }
            }
        }
    }

    let mut groups: Vec<(String, Vec<MediaItem>)> = image_entries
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
            let modified_ms = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as u64)
                .unwrap_or(0);

            let sidecar_exists = has_sidecar(p);
            let recipe = if sidecar_exists {
                load_recipe(p)
            } else {
                Default::default()
            };

            let thumb_ready = thumb_cache_exists(p, thumb_size, meta.len(), modified_ms / 1000);
            let real_str = p.to_string_lossy().to_string();

            let mut bucket = vec![MediaItem {
                path: real_str.clone(),
                source_path: real_str.clone(),
                name: name.clone(),
                ext: ext.to_uppercase(),
                is_raw,
                is_virtual_copy: false,
                virtual_copy_id: None,
                copy_name: None,
                size_bytes: meta.len(),
                modified_ms,
                width: 0,
                height: 0,
                has_sidecar: sidecar_exists,
                thumb_ready,
                rating: recipe.rating,
                flag: recipe.flag,
                color_label: recipe.color_label,
                exif: ExifSummary::default(),
            }];

            if let Some(copy_ids) = vc_map.get(&name.to_lowercase()) {
                let mut sorted_ids = copy_ids.clone();
                sorted_ids.sort_by(|a, b| {
                    let an = a.parse::<u32>().ok();
                    let bn = b.parse::<u32>().ok();
                    match (an, bn) {
                        (Some(x), Some(y)) => x.cmp(&y),
                        _ => a.cmp(b),
                    }
                });
                for cid in sorted_ids {
                    let vpath = make_virtual_path(p, &cid);
                    let vc_recipe = load_recipe(Path::new(&vpath));
                    let cname = vc_recipe
                        .copy_name
                        .clone()
                        .filter(|s| !s.trim().is_empty())
                        .unwrap_or_else(|| format!("Copy {}", cid));
                    bucket.push(MediaItem {
                        path: vpath,
                        source_path: real_str.clone(),
                        name: name.clone(),
                        ext: ext.to_uppercase(),
                        is_raw,
                        is_virtual_copy: true,
                        virtual_copy_id: Some(cid),
                        copy_name: Some(cname),
                        size_bytes: meta.len(),
                        modified_ms,
                        width: 0,
                        height: 0,
                        has_sidecar: true,
                        thumb_ready,
                        rating: vc_recipe.rating,
                        flag: vc_recipe.flag,
                        color_label: vc_recipe.color_label,
                        exif: ExifSummary::default(),
                    });
                }
            }

            Some((name.to_lowercase(), bucket))
        })
        .collect();

    groups.sort_by(|a, b| a.0.cmp(&b.0));
    let items: Vec<MediaItem> = groups.into_iter().flat_map(|(_, b)| b).collect();
    Ok(items)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_windows_drive_labels() {
        let roots = get_quick_roots();
        let drives: Vec<_> = roots.iter().filter(|r| r.is_drive).collect();
        assert!(!drives.is_empty(), "Expected at least one drive");
        for d in &drives {
            println!("Detected drive: {} -> {}", d.name, d.path);
        }
    }

    #[test]
    fn test_list_subfolders_accurate_has_children() {
        let tmp = std::env::temp_dir().join(format!("kehys_subfolders_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let with_sub = tmp.join("ParentWithSub");
        let leaf_only = tmp.join("LeafWithHiddenOnly");
        fs::create_dir_all(with_sub.join("ChildFolder")).unwrap();
        fs::create_dir_all(leaf_only.join(".kehys-masks")).unwrap();
        fs::write(leaf_only.join("shot.jpg"), b"fake").unwrap();

        let subs = list_subfolders(tmp.to_str().unwrap()).unwrap();
        let parent_node = subs.iter().find(|n| n.name == "ParentWithSub").unwrap();
        let leaf_node = subs.iter().find(|n| n.name == "LeafWithHiddenOnly").unwrap();
        assert!(parent_node.has_children, "Folder with visible child must show chevron");
        assert!(!leaf_node.has_children, "Leaf folder (even with .kehys-masks) must NOT show chevron");

        let _ = fs::remove_dir_all(&tmp);
    }
}

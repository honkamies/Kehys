use crate::recipe::EditRecipe;
use std::fs;
use std::path::{Path, PathBuf};

/// Returns the non-destructive sidecar path right next to the photo:
/// e.g. `C:\Photos\IMG_1234.CR2` -> `C:\Photos\IMG_1234.CR2.kehys.json`
pub fn sidecar_path_for(photo_path: &Path) -> PathBuf {
    let mut os = photo_path.as_os_str().to_os_string();
    os.push(".kehys.json");
    PathBuf::from(os)
}

fn legacy_sidecar_path_for(photo_path: &Path) -> PathBuf {
    let mut os = photo_path.as_os_str().to_os_string();
    os.push(".luminary.json");
    PathBuf::from(os)
}

/// Hidden sibling directory storing rasterized/AI grayscale mask PNGs so they travel with the folder.
pub fn mask_dir_for(photo_path: &Path) -> PathBuf {
    let parent = photo_path.parent().unwrap_or_else(|| Path::new("."));
    parent.join(".kehys-masks")
}

pub fn mask_file_path(photo_path: &Path, mask_id: &str) -> PathBuf {
    let stem = photo_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("photo");
    let safe_id: String = mask_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .collect();
    mask_dir_for(photo_path).join(format!("{}.{}.png", stem, safe_id))
}

pub fn has_sidecar(photo_path: &Path) -> bool {
    sidecar_path_for(photo_path).is_file() || legacy_sidecar_path_for(photo_path).is_file()
}

pub fn load_recipe(photo_path: &Path) -> EditRecipe {
    let sp = sidecar_path_for(photo_path);
    let target = if sp.is_file() {
        sp
    } else {
        let legacy = legacy_sidecar_path_for(photo_path);
        if legacy.is_file() {
            legacy
        } else {
            return EditRecipe::default();
        }
    };
    match fs::read_to_string(&target) {
        Ok(text) => serde_json::from_str::<EditRecipe>(&text).unwrap_or_default(),
        Err(_) => EditRecipe::default(),
    }
}

pub fn save_recipe(photo_path: &Path, recipe: &EditRecipe) -> Result<(), String> {
    let sp = sidecar_path_for(photo_path);
    let json = serde_json::to_string_pretty(recipe).map_err(|e| e.to_string())?;
    let tmp = sp.with_extension("json.tmp");
    fs::write(&tmp, json).map_err(|e| format!("Failed writing sidecar temp: {}", e))?;
    fs::rename(&tmp, &sp).or_else(|_| {
        fs::copy(&tmp, &sp).map(|_| ())?;
        let _ = fs::remove_file(&tmp);
        Ok::<(), std::io::Error>(())
    }).map_err(|e| format!("Failed committing sidecar: {}", e))
}

pub fn delete_sidecar(photo_path: &Path) -> Result<(), String> {
    let sp = sidecar_path_for(photo_path);
    if sp.is_file() {
        fs::remove_file(&sp).map_err(|e| e.to_string())?;
    }
    Ok(())
}

pub fn save_mask_png(photo_path: &Path, mask_id: &str, width: u32, height: u32, alpha: &[u8]) -> Result<PathBuf, String> {
    let dir = mask_dir_for(photo_path);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = mask_file_path(photo_path, mask_id);
    let img = image::GrayImage::from_raw(width, height, alpha.to_vec())
        .ok_or_else(|| "Invalid mask dimensions".to_string())?;
    img.save(&path).map_err(|e| format!("Failed saving mask PNG: {}", e))?;
    Ok(path)
}

pub fn load_mask_png(photo_path: &Path, mask_id: &str) -> Option<image::GrayImage> {
    let path = mask_file_path(photo_path, mask_id);
    if !path.is_file() {
        return None;
    }
    image::open(&path).ok().map(|i| i.to_luma8())
}

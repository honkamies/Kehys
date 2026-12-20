use crate::recipe::EditRecipe;
use std::fs;
use std::path::{Path, PathBuf};

/// Separator between a real photo path on disk and its virtual copy ID:
/// e.g. `D:\Photos\IMG_1234.CR3::vc:1`
pub const VIRTUAL_COPY_SEP: &str = "::vc:";

/// Splits a photo path into `(real_file_path_on_disk, Option<copy_id>)`.
/// For regular master photos, returns `(path, None)`.
/// For virtual copies (`foo.ARW::vc:1`), returns `(foo.ARW, Some("1"))`.
pub fn split_virtual_path(path: &Path) -> (PathBuf, Option<String>) {
    let raw = path.to_string_lossy();
    if let Some((real, vc)) = raw.rsplit_once(VIRTUAL_COPY_SEP) {
        let clean: String = vc
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
            .collect();
        if !clean.is_empty() && !real.is_empty() {
            return (PathBuf::from(real), Some(clean));
        }
    }
    (path.to_path_buf(), None)
}

/// Constructs a virtual copy item path from a real photo path and copy ID.
pub fn make_virtual_path(real_path: &Path, copy_id: &str) -> String {
    format!("{}{}{}", real_path.to_string_lossy(), VIRTUAL_COPY_SEP, copy_id)
}

/// Parses a virtual copy sidecar filename like `IMG_1234.CR3.vc_2.kehys.json`
/// into `Some(("IMG_1234.CR3", "2"))`. Returns `None` for master sidecars or unrelated files.
pub fn parse_virtual_sidecar_filename(fname: &str) -> Option<(String, String)> {
    let without_suffix = fname.strip_suffix(".kehys.json")?;
    let (base_name, copy_id) = without_suffix.rsplit_once(".vc_")?;
    if base_name.is_empty()
        || copy_id.is_empty()
        || !copy_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return None;
    }
    Some((base_name.to_string(), copy_id.to_string()))
}

/// Returns the non-destructive sidecar path right next to the photo:
/// - Master: `C:\Photos\IMG_1234.CR2` -> `C:\Photos\IMG_1234.CR2.kehys.json`
/// - Virtual Copy: `C:\Photos\IMG_1234.CR2::vc:1` -> `C:\Photos\IMG_1234.CR2.vc_1.kehys.json`
pub fn sidecar_path_for(photo_path: &Path) -> PathBuf {
    let (real_path, vc_id) = split_virtual_path(photo_path);
    let mut os = real_path.as_os_str().to_os_string();
    if let Some(id) = vc_id {
        os.push(format!(".vc_{}.kehys.json", id));
    } else {
        os.push(".kehys.json");
    }
    PathBuf::from(os)
}

/// Hidden sibling directory storing rasterized/AI grayscale mask PNGs so they travel with the folder.
pub fn mask_dir_for(photo_path: &Path) -> PathBuf {
    let (real_path, _) = split_virtual_path(photo_path);
    let parent = real_path.parent().unwrap_or_else(|| Path::new("."));
    parent.join(".kehys-masks")
}

pub fn mask_file_path(photo_path: &Path, mask_id: &str) -> PathBuf {
    let (real_path, _) = split_virtual_path(photo_path);
    let stem = real_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("photo");
    let safe_id: String = mask_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .collect();
    mask_dir_for(&real_path).join(format!("{}.{}.png", stem, safe_id))
}

pub fn has_sidecar(photo_path: &Path) -> bool {
    sidecar_path_for(photo_path).is_file()
}

pub fn load_recipe(photo_path: &Path) -> EditRecipe {
    let sp = sidecar_path_for(photo_path);
    if !sp.is_file() {
        return EditRecipe::default();
    }
    match fs::read_to_string(&sp) {
        Ok(text) => serde_json::from_str::<EditRecipe>(&text).unwrap_or_default(),
        Err(_) => EditRecipe::default(),
    }
}

pub fn save_recipe(photo_path: &Path, recipe: &EditRecipe) -> Result<(), String> {
    let sp = sidecar_path_for(photo_path);
    let json = serde_json::to_string_pretty(recipe).map_err(|e| e.to_string())?;
    let tmp = sp.with_extension("json.tmp");
    fs::write(&tmp, json).map_err(|e| format!("Failed writing sidecar temp: {}", e))?;
    fs::rename(&tmp, &sp)
        .or_else(|_| {
            fs::copy(&tmp, &sp).map(|_| ())?;
            let _ = fs::remove_file(&tmp);
            Ok::<(), std::io::Error>(())
        })
        .map_err(|e| format!("Failed committing sidecar: {}", e))
}

pub fn delete_sidecar(photo_path: &Path) -> Result<(), String> {
    let sp = sidecar_path_for(photo_path);
    if sp.is_file() {
        fs::remove_file(&sp).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Creates a zero-disk-overhead Virtual Copy by cloning `source_path`'s recipe into
/// `<real_photo>.vc_<N>.kehys.json`. Never duplicates the underlying photo file!
pub fn create_virtual_copy(
    source_path: &Path,
    custom_name: Option<&str>,
) -> Result<(String, String, String, EditRecipe), String> {
    let (real_path, _) = split_virtual_path(source_path);
    if !real_path.is_file() {
        return Err(format!("Source photo not found: {:?}", real_path));
    }

    // Find next unused numeric copy ID (1, 2, 3, ...)
    let mut n: u32 = 1;
    let copy_id = loop {
        let candidate_id = n.to_string();
        let candidate_vpath = make_virtual_path(&real_path, &candidate_id);
        if !sidecar_path_for(Path::new(&candidate_vpath)).is_file() {
            break candidate_id;
        }
        n += 1;
        if n > 9999 {
            return Err("Too many virtual copies for a single photo.".to_string());
        }
    };

    let copy_name = custom_name
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("Copy {}", copy_id));

    let mut recipe = load_recipe(source_path);
    recipe.copy_name = Some(copy_name.clone());

    let vpath = make_virtual_path(&real_path, &copy_id);
    save_recipe(Path::new(&vpath), &recipe)?;

    Ok((vpath, copy_id, copy_name, recipe))
}

/// Renames an existing Virtual Copy's display label inside its `.vc_<id>.kehys.json` sidecar.
pub fn rename_virtual_copy(virtual_path: &Path, new_name: &str) -> Result<EditRecipe, String> {
    let (_, vc_id) = split_virtual_path(virtual_path);
    let Some(id) = vc_id else {
        return Err("Only virtual copies can be renamed.".to_string());
    };
    let clean = new_name.trim();
    let label = if clean.is_empty() {
        format!("Copy {}", id)
    } else {
        clean.to_string()
    };
    let mut recipe = load_recipe(virtual_path);
    recipe.copy_name = Some(label);
    save_recipe(virtual_path, &recipe)?;
    Ok(recipe)
}

/// Safely deletes ONLY the Virtual Copy's `.vc_<id>.kehys.json` sidecar file.
/// Strictly refuses to touch master photos or master sidecars.
pub fn delete_virtual_copy(virtual_path: &Path) -> Result<(), String> {
    let (_, vc_id) = split_virtual_path(virtual_path);
    if vc_id.is_none() {
        return Err("Refusing to delete: path is not a virtual copy.".to_string());
    }
    delete_sidecar(virtual_path)
}

pub fn save_mask_png(
    photo_path: &Path,
    mask_id: &str,
    width: u32,
    height: u32,
    alpha: &[u8],
) -> Result<PathBuf, String> {
    let dir = mask_dir_for(photo_path);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = mask_file_path(photo_path, mask_id);
    let img = image::GrayImage::from_raw(width, height, alpha.to_vec())
        .ok_or_else(|| "Invalid mask dimensions".to_string())?;
    img.save(&path)
        .map_err(|e| format!("Failed saving mask PNG: {}", e))?;
    Ok(path)
}

pub fn load_mask_png(photo_path: &Path, mask_id: &str) -> Option<image::GrayImage> {
    let path = mask_file_path(photo_path, mask_id);
    if !path.is_file() {
        return None;
    }
    image::open(&path).ok().map(|i| i.to_luma8())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_virtual_copy_lifecycle_zero_duplication() {
        let tmp = std::env::temp_dir().join(format!("kehys_vc_test_{}", std::process::id()));
        let _ = fs::create_dir_all(&tmp);
        let master = tmp.join("DSC00123.ARW");
        fs::write(&master, b"fake raw bytes").unwrap();

        let mut master_rec = EditRecipe::default();
        master_rec.exposure = 0.5;
        master_rec.rating = 4;
        save_recipe(&master, &master_rec).unwrap();

        // Create Virtual Copy 1 from master
        let (vpath1, id1, name1, rec1) = create_virtual_copy(&master, None).unwrap();
        assert_eq!(id1, "1");
        assert_eq!(name1, "Copy 1");
        assert_eq!(rec1.exposure, 0.5);
        assert_eq!(
            parse_virtual_sidecar_filename("DSC00123.ARW.vc_1.kehys.json"),
            Some(("DSC00123.ARW".to_string(), "1".to_string()))
        );

        // Edit Virtual Copy 1 independently (B&W) without affecting master
        let mut vc1_edit = rec1;
        vc1_edit.bw_enabled = true;
        vc1_edit.contrast = 35.0;
        save_recipe(Path::new(&vpath1), &vc1_edit).unwrap();

        let reloaded_master = load_recipe(&master);
        assert!(!reloaded_master.bw_enabled);
        assert_eq!(reloaded_master.contrast, 0.0);

        let reloaded_vc1 = load_recipe(Path::new(&vpath1));
        assert!(reloaded_vc1.bw_enabled);
        assert_eq!(reloaded_vc1.contrast, 35.0);

        // Rename Virtual Copy 1
        let renamed = rename_virtual_copy(Path::new(&vpath1), "B&W Print").unwrap();
        assert_eq!(renamed.copy_name.as_deref(), Some("B&W Print"));

        // Refuse to delete master via delete_virtual_copy
        assert!(delete_virtual_copy(&master).is_err());

        // Delete Virtual Copy 1 -> master photo & sidecar remain intact!
        delete_virtual_copy(Path::new(&vpath1)).unwrap();
        assert!(!sidecar_path_for(Path::new(&vpath1)).is_file());
        assert!(master.is_file());
        assert!(sidecar_path_for(&master).is_file());

        let _ = fs::remove_dir_all(&tmp);
    }
}

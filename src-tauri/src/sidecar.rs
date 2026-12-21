use crate::recipe::EditRecipe;
use std::fs;
use std::path::{Path, PathBuf};

/// Separator between a real photo path on disk and its virtual copy ID:
/// e.g. `D:\Photos\IMG_1234.CR3::vc:1`
pub const VIRTUAL_COPY_SEP: &str = "::vc:";

/// Hidden subfolder inside each photo folder that stores all `.kehys.json` sidecars & virtual copies
/// so Windows Explorer / Finder stays completely clean and uncluttered.
pub const SIDECAR_DIR_NAME: &str = ".kehys";

/// Marks a directory as hidden on Windows (`FILE_ATTRIBUTE_HIDDEN`).
/// No-op on macOS/Linux where the leading `.` dot-prefix already hides it.
#[cfg(target_os = "windows")]
pub fn set_dir_hidden(dir: &Path) {
    use std::os::windows::ffi::OsStrExt;
    extern "system" {
        fn GetFileAttributesW(lp_file_name: *const u16) -> u32;
        fn SetFileAttributesW(lp_file_name: *const u16, dw_file_attributes: u32) -> i32;
    }
    const INVALID_FILE_ATTRIBUTES: u32 = u32::MAX;
    const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;

    let mut wide: Vec<u16> = dir.as_os_str().encode_wide().collect();
    wide.push(0);
    unsafe {
        let attrs = GetFileAttributesW(wide.as_ptr());
        if attrs != INVALID_FILE_ATTRIBUTES && (attrs & FILE_ATTRIBUTE_HIDDEN) == 0 {
            let _ = SetFileAttributesW(wide.as_ptr(), attrs | FILE_ATTRIBUTE_HIDDEN);
        }
    }
}

#[cfg(not(target_os = "windows"))]
pub fn set_dir_hidden(_dir: &Path) {}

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

/// Hidden sibling directory storing non-destructive `.kehys.json` sidecars & virtual copies.
pub fn sidecar_dir_for(photo_path: &Path) -> PathBuf {
    let (real_path, _) = split_virtual_path(photo_path);
    let parent = real_path.parent().unwrap_or_else(|| Path::new("."));
    parent.join(SIDECAR_DIR_NAME)
}

/// Legacy sidecar location right beside the photo (used only for automatic migration/fallback).
pub fn legacy_sidecar_path_for(photo_path: &Path) -> PathBuf {
    let (real_path, vc_id) = split_virtual_path(photo_path);
    let mut os = real_path.as_os_str().to_os_string();
    if let Some(id) = vc_id {
        os.push(format!(".vc_{}.kehys.json", id));
    } else {
        os.push(".kehys.json");
    }
    PathBuf::from(os)
}

/// Returns the non-destructive sidecar path inside the hidden `.kehys/` folder:
/// - Master: `C:\Photos\IMG_1234.CR2` -> `C:\Photos\.kehys\IMG_1234.CR2.kehys.json`
/// - Virtual Copy: `C:\Photos\IMG_1234.CR2::vc:1` -> `C:\Photos\.kehys\IMG_1234.CR2.vc_1.kehys.json`
pub fn sidecar_path_for(photo_path: &Path) -> PathBuf {
    let (real_path, vc_id) = split_virtual_path(photo_path);
    let fname = real_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("photo");
    let sc_name = if let Some(id) = vc_id {
        format!("{}.vc_{}.kehys.json", fname, id)
    } else {
        format!("{}.kehys.json", fname)
    };
    sidecar_dir_for(&real_path).join(sc_name)
}

/// Automatically migrates any legacy `*.kehys.json` sidecar files directly in `folder`
/// into the hidden `folder/.kehys/` subfolder and marks `.kehys/` & `.kehys-masks/` hidden on Windows.
pub fn migrate_folder_legacy_sidecars(folder: &Path) {
    let sc_dir = folder.join(SIDECAR_DIR_NAME);
    if sc_dir.is_dir() {
        set_dir_hidden(&sc_dir);
    }
    let mask_dir = folder.join(".kehys-masks");
    if mask_dir.is_dir() {
        set_dir_hidden(&mask_dir);
    }

    let Ok(entries) = fs::read_dir(folder) else {
        return;
    };
    let mut legacy_files: Vec<PathBuf> = Vec::new();
    for ent in entries.flatten() {
        let Ok(ft) = ent.file_type() else {
            continue;
        };
        if !ft.is_file() {
            continue;
        }
        let p = ent.path();
        if let Some(fname) = p.file_name().and_then(|s| s.to_str()) {
            if fname.ends_with(".kehys.json") {
                legacy_files.push(p);
            }
        }
    }
    if legacy_files.is_empty() {
        return;
    }

    if fs::create_dir_all(&sc_dir).is_err() {
        return;
    }
    set_dir_hidden(&sc_dir);

    for src in legacy_files {
        let Some(fname) = src.file_name() else {
            continue;
        };
        let dst = sc_dir.join(fname);
        if !dst.exists() {
            if fs::rename(&src, &dst).is_err() {
                if fs::copy(&src, &dst).is_ok() {
                    let _ = fs::remove_file(&src);
                }
            }
        }
    }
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
    if let Some(dir) = sp.parent() {
        fs::create_dir_all(dir).map_err(|e| format!("Failed creating .kehys folder: {}", e))?;
        set_dir_hidden(dir);
    }
    let json = serde_json::to_string_pretty(recipe).map_err(|e| e.to_string())?;
    let tmp = sp.with_extension("json.tmp");
    fs::write(&tmp, json).map_err(|e| format!("Failed writing sidecar temp: {}", e))?;
    fs::rename(&tmp, &sp)
        .or_else(|_| {
            fs::copy(&tmp, &sp).map(|_| ())?;
            let _ = fs::remove_file(&tmp);
            Ok::<(), std::io::Error>(())
        })
        .map_err(|e| format!("Failed committing sidecar: {}", e))?;

    // Clean up legacy root-folder sidecar if one existed
    let legacy = legacy_sidecar_path_for(photo_path);
    if legacy.is_file() && legacy != sp {
        let _ = fs::remove_file(&legacy);
    }
    Ok(())
}

pub fn delete_sidecar(photo_path: &Path) -> Result<(), String> {
    let sp = sidecar_path_for(photo_path);
    if sp.is_file() {
        fs::remove_file(&sp).map_err(|e| e.to_string())?;
    }
    let legacy = legacy_sidecar_path_for(photo_path);
    if legacy.is_file() && legacy != sp {
        let _ = fs::remove_file(&legacy);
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
    set_dir_hidden(&dir);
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

/// Exports Lightroom / Adobe Camera Raw compatible XMP sidecar (`<photo>.xmp`).
pub fn export_xmp_sidecar(photo_path: &Path) -> Result<String, String> {
    let (real_path, _) = split_virtual_path(photo_path);
    let rec = load_recipe(photo_path);
    let xmp_path = real_path.with_extension("xmp");
    let label = match rec.color_label {
        crate::recipe::ColorLabel::Red => "Red",
        crate::recipe::ColorLabel::Yellow => "Yellow",
        crate::recipe::ColorLabel::Green => "Green",
        crate::recipe::ColorLabel::Blue => "Blue",
        crate::recipe::ColorLabel::Purple => "Purple",
        crate::recipe::ColorLabel::None => "",
    };
    let subjects_xml = if rec.tags.is_empty() {
        String::new()
    } else {
        let items: String = rec
            .tags
            .iter()
            .map(|t| format!("     <rdf:li>{}</rdf:li>\n", t.replace('&', "&amp;").replace('<', "&lt;")))
            .collect();
        format!("   <dc:subject>\n    <rdf:Bag>\n{}    </rdf:Bag>\n   </dc:subject>\n", items)
    };
    let xml = format!(
        r#"<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/"
    xmlns:xmp="http://ns.adobe.com/xap/1.0/"
    xmlns:dc="http://purl.org/dc/elements/1.1/"
    xmp:Rating="{rating}"
    xmp:Label="{label}"
    crs:Exposure2012="{exp:+.2}"
    crs:Contrast2012="{con:.0}"
    crs:Highlights2012="{hi:.0}"
    crs:Shadows2012="{sh:.0}"
    crs:Whites2012="{wh:.0}"
    crs:Blacks2012="{bl:.0}"
    crs:Texture="{tex:.0}"
    crs:Clarity2012="{cl:.0}"
    crs:Dehaze="{dh:.0}"
    crs:Vibrance="{vib:.0}"
    crs:Saturation="{sat:.0}"
    crs:Temperature="{temp:.0}"
    crs:Tint="{tint:+.0}"
    crs:ConvertToGrayscale="{bw}">
{subjects}  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>
"#,
        rating = rec.rating,
        label = label,
        exp = rec.exposure,
        con = rec.contrast,
        hi = rec.highlights,
        sh = rec.shadows,
        wh = rec.whites,
        bl = rec.blacks,
        tex = rec.texture,
        cl = rec.clarity,
        dh = rec.dehaze,
        vib = rec.vibrance,
        sat = rec.saturation,
        temp = 5500.0 + rec.temperature * 35.0,
        tint = rec.tint,
        bw = if rec.bw_enabled { "True" } else { "False" },
        subjects = subjects_xml,
    );
    fs::write(&xmp_path, xml).map_err(|e| format!("Failed writing XMP sidecar: {}", e))?;
    Ok(xmp_path.to_string_lossy().to_string())
}

fn parse_xmp_attr(xml: &str, key: &str) -> Option<String> {
    let needle = format!("{}=\"", key);
    let start = xml.find(&needle)? + needle.len();
    let end = xml[start..].find('"')?;
    Some(xml[start..start + end].to_string())
}

/// Imports basic Lightroom / ACR `crs:*` adjustments and rating/label from `<photo>.xmp` into `.kehys.json`.
pub fn import_xmp_sidecar(photo_path: &Path) -> Result<EditRecipe, String> {
    let (real_path, _) = split_virtual_path(photo_path);
    let xmp_path = real_path.with_extension("xmp");
    if !xmp_path.is_file() {
        return Err("No matching .xmp sidecar found next to this photo.".to_string());
    }
    let xml = fs::read_to_string(&xmp_path).map_err(|e| format!("Cannot read XMP: {}", e))?;
    let mut rec = load_recipe(photo_path);
    if let Some(v) = parse_xmp_attr(&xml, "xmp:Rating").and_then(|s| s.parse::<u8>().ok()) {
        rec.rating = v.min(5);
    }
    if let Some(lbl) = parse_xmp_attr(&xml, "xmp:Label") {
        rec.color_label = match lbl.to_ascii_lowercase().as_str() {
            "red" => crate::recipe::ColorLabel::Red,
            "yellow" => crate::recipe::ColorLabel::Yellow,
            "green" => crate::recipe::ColorLabel::Green,
            "blue" => crate::recipe::ColorLabel::Blue,
            "purple" => crate::recipe::ColorLabel::Purple,
            _ => crate::recipe::ColorLabel::None,
        };
    }
    let parse_f = |k: &str| parse_xmp_attr(&xml, k).and_then(|s| s.parse::<f32>().ok());
    if let Some(v) = parse_f("crs:Exposure2012") { rec.exposure = v.clamp(-5.0, 5.0); }
    if let Some(v) = parse_f("crs:Contrast2012") { rec.contrast = v.clamp(-100.0, 100.0); }
    if let Some(v) = parse_f("crs:Highlights2012") { rec.highlights = v.clamp(-100.0, 100.0); }
    if let Some(v) = parse_f("crs:Shadows2012") { rec.shadows = v.clamp(-100.0, 100.0); }
    if let Some(v) = parse_f("crs:Whites2012") { rec.whites = v.clamp(-100.0, 100.0); }
    if let Some(v) = parse_f("crs:Blacks2012") { rec.blacks = v.clamp(-100.0, 100.0); }
    if let Some(v) = parse_f("crs:Texture") { rec.texture = v.clamp(-100.0, 100.0); }
    if let Some(v) = parse_f("crs:Clarity2012") { rec.clarity = v.clamp(-100.0, 100.0); }
    if let Some(v) = parse_f("crs:Dehaze") { rec.dehaze = v.clamp(-100.0, 100.0); }
    if let Some(v) = parse_f("crs:Vibrance") { rec.vibrance = v.clamp(-100.0, 100.0); }
    if let Some(v) = parse_f("crs:Saturation") { rec.saturation = v.clamp(-100.0, 100.0); }
    if let Some(v) = parse_f("crs:Temperature") {
        rec.temperature = ((v - 5500.0) / 35.0).clamp(-100.0, 100.0);
    }
    if let Some(v) = parse_f("crs:Tint") { rec.tint = v.clamp(-100.0, 100.0); }
    if let Some(v) = parse_xmp_attr(&xml, "crs:ConvertToGrayscale") {
        rec.bw_enabled = v.eq_ignore_ascii_case("true");
    }
    save_recipe(photo_path, &rec)?;
    Ok(rec)
}

/// Safely batch-renames photos along with their `.kehys.json` master sidecars,
/// virtual copy sidecars (`.vc_<N>.kehys.json`), and `.kehys-masks/` PNGs.
pub fn batch_rename_photos(
    paths: &[String],
    template: &str,
    start_seq: usize,
) -> Result<Vec<(String, String)>, String> {
    let tmpl = if template.trim().is_empty() {
        "{orig}_{seq}"
    } else {
        template.trim()
    };
    let date = chrono::Local::now().format("%Y-%m-%d").to_string();
    let mut results = Vec::new();

    for (idx, p_str) in paths.iter().enumerate() {
        let src = PathBuf::from(p_str);
        if split_virtual_path(&src).1.is_some() || !src.is_file() {
            continue;
        }
        let parent = src.parent().unwrap_or_else(|| Path::new("."));
        let orig_stem = src.file_stem().and_then(|s| s.to_str()).unwrap_or("photo");
        let orig_name = src.file_name().and_then(|s| s.to_str()).unwrap_or("photo");
        let ext = src.extension().and_then(|s| s.to_str()).unwrap_or("");
        let seq = format!("{:04}", start_seq + idx);

        let raw_stem = tmpl
            .replace("{orig}", orig_stem)
            .replace("{seq}", &seq)
            .replace("{date}", &date);
        let safe_stem: String = raw_stem
            .chars()
            .filter(|c| !matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
            .collect();
        let safe_stem = safe_stem.trim().to_string();
        if safe_stem.is_empty() || safe_stem.contains("..") {
            return Err("Invalid rename template output.".to_string());
        }
        let new_file_name = if ext.is_empty() {
            safe_stem.clone()
        } else {
            format!("{}.{}", safe_stem, ext)
        };
        let dst = parent.join(&new_file_name);
        if dst == src {
            results.push((p_str.clone(), dst.to_string_lossy().to_string()));
            continue;
        }
        if dst.exists() {
            return Err(format!("Target already exists: {}", new_file_name));
        }

        fs::rename(&src, &dst).map_err(|e| format!("Failed renaming {:?}: {}", src, e))?;

        // Rename master sidecar if present (checks hidden .kehys/ first, then legacy root)
        let old_sc = sidecar_path_for(&src);
        let old_legacy = legacy_sidecar_path_for(&src);
        let new_sc = sidecar_path_for(&dst);
        if old_sc.is_file() {
            if let Some(dir) = new_sc.parent() {
                let _ = fs::create_dir_all(dir);
                set_dir_hidden(dir);
            }
            let _ = fs::rename(&old_sc, &new_sc);
        } else if old_legacy.is_file() {
            if let Some(dir) = new_sc.parent() {
                let _ = fs::create_dir_all(dir);
                set_dir_hidden(dir);
            }
            let _ = fs::rename(&old_legacy, &new_sc);
        }

        // Rename any virtual copy sidecars (inside .kehys/ and legacy root) & matching .kehys-masks/ PNGs
        let sc_dir = parent.join(SIDECAR_DIR_NAME);
        for search_dir in [sc_dir.as_path(), parent] {
            if !search_dir.is_dir() {
                continue;
            }
            if let Ok(entries) = fs::read_dir(search_dir) {
                for ent in entries.flatten() {
                    let fn_str = ent.file_name().to_string_lossy().to_string();
                    if let Some((base, vc_id)) = parse_virtual_sidecar_filename(&fn_str) {
                        if base == orig_name {
                            let _ = fs::create_dir_all(&sc_dir);
                            set_dir_hidden(&sc_dir);
                            let new_vc = sc_dir.join(format!("{}.vc_{}.kehys.json", new_file_name, vc_id));
                            let _ = fs::rename(ent.path(), new_vc);
                        }
                    }
                }
            }
        }
        let mask_dir = parent.join(".kehys-masks");
        if mask_dir.is_dir() {
            let prefix = format!("{}.", orig_name);
            if let Ok(entries) = fs::read_dir(&mask_dir) {
                for ent in entries.flatten() {
                    let fn_str = ent.file_name().to_string_lossy().to_string();
                    if let Some(rest) = fn_str.strip_prefix(&prefix) {
                        let _ = fs::rename(ent.path(), mask_dir.join(format!("{}.{}", new_file_name, rest)));
                    }
                }
            }
        }

        results.push((p_str.clone(), dst.to_string_lossy().to_string()));
    }

    Ok(results)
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
        // Verify sidecar lives inside hidden .kehys/ subfolder, NOT cluttering the photo root!
        assert!(sidecar_path_for(&master).starts_with(tmp.join(SIDECAR_DIR_NAME)));
        assert!(!legacy_sidecar_path_for(&master).is_file());

        // Test legacy root sidecar auto-migration into .kehys/
        let legacy_photo = tmp.join("LEGACY_001.CR3");
        fs::write(&legacy_photo, b"fake raw").unwrap();
        let legacy_sc = legacy_sidecar_path_for(&legacy_photo);
        let mut legacy_rec = EditRecipe::default();
        legacy_rec.rating = 5;
        fs::write(&legacy_sc, serde_json::to_string(&legacy_rec).unwrap()).unwrap();
        assert!(has_sidecar(&legacy_photo));
        migrate_folder_legacy_sidecars(&tmp);
        assert!(!legacy_sc.is_file(), "Legacy root sidecar should be moved");
        assert!(sidecar_path_for(&legacy_photo).is_file(), "Migrated sidecar must exist in .kehys/");
        assert_eq!(load_recipe(&legacy_photo).rating, 5);

        let _ = fs::remove_dir_all(&tmp);
    }
}

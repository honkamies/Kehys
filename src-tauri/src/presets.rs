use crate::export::ExportConfig;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserPreset {
    pub id: String,
    pub name: String,
    pub group: String,
    pub created_at: String,
    /// Partial EditRecipe JSON object containing only the included adjustment fields.
    pub patch: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct FoldersManifest {
    folders: Vec<String>,
}

#[cfg(test)]
thread_local! {
    static TEST_ROOT_OVERRIDE: std::cell::RefCell<Option<PathBuf>> = const { std::cell::RefCell::new(None) };
}

fn kehys_data_root() -> PathBuf {
    #[cfg(test)]
    if let Some(p) = TEST_ROOT_OVERRIDE.with(|c| c.borrow().clone()) {
        return p;
    }
    let base = dirs::data_local_dir().unwrap_or_else(|| PathBuf::from("."));
    base.join("KehysRAW")
}

pub fn presets_root_dir() -> PathBuf {
    kehys_data_root().join("presets")
}

fn folders_manifest_path() -> PathBuf {
    presets_root_dir().join("folders.json")
}

fn load_folders_manifest() -> Vec<String> {
    let p = folders_manifest_path();
    fs::read_to_string(&p)
        .ok()
        .and_then(|s| serde_json::from_str::<FoldersManifest>(&s).ok())
        .map(|m| m.folders)
        .unwrap_or_default()
}

fn save_folders_manifest(folders: &[String]) -> Result<(), String> {
    let dir = presets_root_dir();
    fs::create_dir_all(&dir).map_err(|e| format!("Cannot create presets dir: {}", e))?;
    let mut set = BTreeSet::new();
    for f in folders {
        let trimmed = f.trim();
        if !trimmed.is_empty() {
            set.insert(trimmed.to_string());
        }
    }
    let manifest = FoldersManifest {
        folders: set.into_iter().collect(),
    };
    let json = serde_json::to_string_pretty(&manifest).map_err(|e| e.to_string())?;
    fs::write(folders_manifest_path(), json).map_err(|e| format!("Failed saving folders.json: {}", e))
}

pub fn list_preset_folders() -> Vec<String> {
    let mut set = BTreeSet::new();
    set.insert("My Presets".to_string());
    for f in load_folders_manifest() {
        let t = f.trim();
        if !t.is_empty() {
            set.insert(t.to_string());
        }
    }
    for p in list_user_presets() {
        let t = p.group.trim();
        if !t.is_empty() {
            set.insert(t.to_string());
        }
    }
    let mut out: Vec<String> = set.into_iter().collect();
    out.sort_by(|a, b| {
        if a == "My Presets" {
            std::cmp::Ordering::Less
        } else if b == "My Presets" {
            std::cmp::Ordering::Greater
        } else {
            a.to_lowercase().cmp(&b.to_lowercase())
        }
    });
    out
}

pub fn create_preset_folder(name: &str) -> Result<Vec<String>, String> {
    let clean = name.trim();
    if clean.is_empty() {
        return Err("Folder name cannot be empty.".to_string());
    }
    let mut folders = load_folders_manifest();
    if !folders.iter().any(|f| f.eq_ignore_ascii_case(clean)) {
        folders.push(clean.to_string());
        save_folders_manifest(&folders)?;
    }
    Ok(list_preset_folders())
}

pub fn rename_preset_folder(old_name: &str, new_name: &str) -> Result<Vec<String>, String> {
    let old_clean = old_name.trim();
    let new_clean = new_name.trim();
    if old_clean.is_empty() || new_clean.is_empty() {
        return Err("Folder name cannot be empty.".to_string());
    }
    if old_clean == "My Presets" {
        return Err("Default folder 'My Presets' cannot be renamed.".to_string());
    }

    let mut folders: Vec<String> = load_folders_manifest()
        .into_iter()
        .filter(|f| !f.eq_ignore_ascii_case(old_clean))
        .collect();
    if !folders.iter().any(|f| f.eq_ignore_ascii_case(new_clean)) {
        folders.push(new_clean.to_string());
    }
    save_folders_manifest(&folders)?;

    // Move all presets currently in old_clean -> new_clean
    for mut preset in list_user_presets() {
        if preset.group.eq_ignore_ascii_case(old_clean) {
            preset.group = new_clean.to_string();
            let _ = save_user_preset(preset);
        }
    }
    Ok(list_preset_folders())
}

pub fn delete_preset_folder(name: &str) -> Result<Vec<String>, String> {
    let clean = name.trim();
    if clean.is_empty() || clean == "My Presets" {
        return Err("Default folder 'My Presets' cannot be deleted.".to_string());
    }
    let folders: Vec<String> = load_folders_manifest()
        .into_iter()
        .filter(|f| !f.eq_ignore_ascii_case(clean))
        .collect();
    save_folders_manifest(&folders)?;

    // Re-home any presets from the deleted folder safely into "My Presets"
    for mut preset in list_user_presets() {
        if preset.group.eq_ignore_ascii_case(clean) {
            preset.group = "My Presets".to_string();
            let _ = save_user_preset(preset);
        }
    }
    Ok(list_preset_folders())
}

pub fn move_preset_to_folder(preset_id: &str, target_folder: &str) -> Result<UserPreset, String> {
    let clean_folder = target_folder.trim();
    if clean_folder.is_empty() {
        return Err("Target folder cannot be empty.".to_string());
    }
    let path = preset_file_path(preset_id);
    let text = fs::read_to_string(&path).map_err(|e| format!("Preset '{}' not found: {}", preset_id, e))?;
    let mut preset: UserPreset = serde_json::from_str(&text).map_err(|e| format!("Invalid preset: {}", e))?;
    preset.group = clean_folder.to_string();
    let _ = create_preset_folder(clean_folder);
    save_user_preset(preset)
}

fn sanitize_id(id: &str) -> String {
    let clean: String = id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .collect();
    if clean.is_empty() {
        format!("preset_{}", chrono::Local::now().timestamp_millis())
    } else {
        clean
    }
}

fn preset_file_path(id: &str) -> PathBuf {
    presets_root_dir().join(format!("{}.kehys-preset.json", sanitize_id(id)))
}

pub fn list_user_presets() -> Vec<UserPreset> {
    let dir = presets_root_dir();
    if !dir.is_dir() {
        return Vec::new();
    }
    let mut out = Vec::new();
    if let Ok(entries) = fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            let fname = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
            if p.is_file()
                && fname != "folders.json"
                && (fname.ends_with(".kehys-preset.json") || fname.ends_with(".json"))
            {
                if let Ok(text) = fs::read_to_string(&p) {
                    if let Ok(preset) = serde_json::from_str::<UserPreset>(&text) {
                        out.push(preset);
                    }
                }
            }
        }
    }
    out.sort_by(|a, b| {
        a.group
            .to_lowercase()
            .cmp(&b.group.to_lowercase())
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    out
}

pub fn save_user_preset(mut preset: UserPreset) -> Result<UserPreset, String> {
    let dir = presets_root_dir();
    fs::create_dir_all(&dir).map_err(|e| format!("Cannot create presets dir: {}", e))?;
    preset.id = sanitize_id(&preset.id);
    if preset.group.trim().is_empty() {
        preset.group = "My Presets".to_string();
    }
    if preset.created_at.trim().is_empty() {
        preset.created_at = chrono::Local::now().format("%Y-%m-%d %H:%M").to_string();
    }
    let path = preset_file_path(&preset.id);
    let json = serde_json::to_string_pretty(&preset).map_err(|e| e.to_string())?;
    fs::write(&path, json).map_err(|e| format!("Failed saving preset: {}", e))?;
    // Ensure its folder is registered in folders.json
    let _ = create_preset_folder(&preset.group);
    Ok(preset)
}

pub fn delete_user_preset(id: &str) -> Result<(), String> {
    let path = preset_file_path(id);
    if path.is_file() {
        fs::remove_file(&path).map_err(|e| format!("Failed deleting preset: {}", e))?;
    }
    Ok(())
}

pub fn export_user_preset(id: &str, dest_path: &Path) -> Result<(), String> {
    let src = preset_file_path(id);
    if !src.is_file() {
        return Err(format!("Preset '{}' not found", id));
    }
    fs::copy(&src, dest_path).map_err(|e| format!("Failed exporting preset: {}", e))?;
    Ok(())
}

fn map_xmp_attr(xml: &str, key: &str) -> Option<String> {
    let needle = format!("crs:{}=\"", key);
    let start = xml.find(&needle)? + needle.len();
    let end = xml[start..].find('"')?;
    Some(xml[start..start + end].trim().to_string())
}

fn parse_xmp_curve(xml: &str, tag: &str) -> Option<Vec<[f32; 2]>> {
    let open = format!("<crs:{}>", tag);
    let close = format!("</crs:{}>", tag);
    let s = xml.find(&open)? + open.len();
    let e = xml[s..].find(&close)? + s;
    let body = &xml[s..e];
    let mut pts = Vec::new();
    let mut pos = 0;
    while let Some(li_s) = body[pos..].find("<rdf:li>") {
        let content_s = pos + li_s + 8;
        let Some(li_e) = body[content_s..].find("</rdf:li>") else {
            break;
        };
        let item = body[content_s..content_s + li_e].trim();
        if let Some((xs, ys)) = item.split_once(',') {
            if let (Ok(x), Ok(y)) = (xs.trim().parse::<f32>(), ys.trim().parse::<f32>()) {
                pts.push([(x / 255.0).clamp(0.0, 1.0), (y / 255.0).clamp(0.0, 1.0)]);
            }
        }
        pos = content_s + li_e + 9;
    }
    if pts.len() >= 2 { Some(pts) } else { None }
}

fn parse_lr_value_map(text: &str) -> std::collections::HashMap<String, String> {
    let mut map = std::collections::HashMap::new();
    for raw_line in text.lines() {
        let line = raw_line.trim().trim_end_matches(',');
        if let Some((k, v)) = line.split_once('=') {
            let key = k.trim().to_string();
            let val = v.trim().trim_matches('"').to_string();
            if !key.is_empty() && !val.starts_with('{') && !key.contains(' ') {
                map.insert(key, val);
            }
        }
    }
    map
}

fn parse_lr_curve(text: &str, key: &str) -> Option<Vec<[f32; 2]>> {
    let needle = format!("{} = {{", key);
    let s = text.find(&needle).or_else(|| {
        let alt = format!("{}={{", key);
        text.find(&alt)
    })?;
    let brace_s = text[s..].find('{')? + s + 1;
    let brace_e = text[brace_s..].find('}')? + brace_s;
    let nums: Vec<f32> = text[brace_s..brace_e]
        .split(|c: char| c == ',' || c.is_whitespace())
        .filter(|tok| !tok.is_empty())
        .filter_map(|tok| tok.parse::<f32>().ok())
        .collect();
    if nums.len() >= 4 && nums.len() % 2 == 0 {
        let pts: Vec<[f32; 2]> = nums
            .chunks_exact(2)
            .map(|c| [(c[0] / 255.0).clamp(0.0, 1.0), (c[1] / 255.0).clamp(0.0, 1.0)])
            .collect();
        Some(pts)
    } else {
        None
    }
}

fn build_patch_from_lr_kv(
    get_f: &dyn Fn(&str) -> Option<f32>,
    get_b: &dyn Fn(&str) -> Option<bool>,
    get_curve: &dyn Fn(&str) -> Option<Vec<[f32; 2]>>,
) -> Value {
    let mut patch = serde_json::Map::new();
    let put_num = |map: &mut serde_json::Map<String, Value>, k: &str, v: f32| {
        if v.is_finite() {
            map.insert(k.to_string(), serde_json::json!((v * 100.0).round() / 100.0));
        }
    };

    // Exposure (PV2012 or legacy PV2010)
    if let Some(v) = get_f("Exposure2012").or_else(|| get_f("Exposure")) {
        put_num(&mut patch, "exposure", v.clamp(-5.0, 5.0));
    }
    if let Some(v) = get_f("Contrast2012").or_else(|| get_f("Contrast")) {
        put_num(&mut patch, "contrast", (v * 0.72).clamp(-100.0, 100.0));
    }
    if let Some(v) = get_f("Highlights2012") {
        put_num(&mut patch, "highlights", (v * 0.72).clamp(-100.0, 100.0));
    } else if let Some(v) = get_f("HighlightRecovery") {
        put_num(&mut patch, "highlights", (-v * 0.65).clamp(-100.0, 100.0));
    }
    if let Some(v) = get_f("Shadows2012") {
        put_num(&mut patch, "shadows", (v * 0.72).clamp(-100.0, 100.0));
    } else if let Some(v) = get_f("FillLight") {
        put_num(&mut patch, "shadows", (v * 0.65).clamp(-100.0, 100.0));
    }
    if let Some(v) = get_f("Whites2012") {
        put_num(&mut patch, "whites", (v * 0.72).clamp(-100.0, 100.0));
    }
    if let Some(v) = get_f("Blacks2012") {
        put_num(&mut patch, "blacks", (v * 0.72).clamp(-100.0, 100.0));
    } else if let Some(v) = get_f("Shadows") {
        // Legacy PV2010 "Shadows" means black point clip (0..100)
        put_num(&mut patch, "blacks", (-v * 0.45).clamp(-100.0, 100.0));
    }

    // Temperature / Tint (relative Incremental or Kelvin delta around 5500K)
    if let Some(v) = get_f("IncrementalTemperature") {
        put_num(&mut patch, "temperature", (v * 0.72).clamp(-100.0, 100.0));
    } else if let Some(v) = get_f("Temperature") {
        if v > 500.0 {
            put_num(&mut patch, "temperature", (((v - 5500.0) / 35.0) * 0.65).clamp(-100.0, 100.0));
        } else {
            put_num(&mut patch, "temperature", (v * 0.72).clamp(-100.0, 100.0));
        }
    }
    if let Some(v) = get_f("IncrementalTint").or_else(|| get_f("Tint")) {
        put_num(&mut patch, "tint", (v * 0.72).clamp(-100.0, 100.0));
    }

    // Presence
    if let Some(v) = get_f("Texture") {
        put_num(&mut patch, "texture", (v * 0.72).clamp(-100.0, 100.0));
    }
    if let Some(v) = get_f("Clarity2012").or_else(|| get_f("Clarity")) {
        put_num(&mut patch, "clarity", (v * 0.72).clamp(-100.0, 100.0));
    }
    if let Some(v) = get_f("Dehaze") {
        put_num(&mut patch, "dehaze", (v * 0.72).clamp(-100.0, 100.0));
    }
    if let Some(v) = get_f("Vibrance") {
        put_num(&mut patch, "vibrance", (v * 0.72).clamp(-100.0, 100.0));
    }
    if let Some(v) = get_f("Saturation") {
        put_num(&mut patch, "saturation", (v * 0.72).clamp(-100.0, 100.0));
    }

    // B&W
    if let Some(bw) = get_b("ConvertToGrayscale") {
        patch.insert("bwEnabled".to_string(), serde_json::json!(bw));
    }

    // Detail & Denoise
    if let Some(v) = get_f("Sharpness") {
        put_num(&mut patch, "sharpenAmount", (v * 0.72).clamp(0.0, 150.0));
    }
    if let Some(v) = get_f("SharpenRadius") {
        put_num(&mut patch, "sharpenRadius", v.clamp(0.5, 3.0));
    }
    if let Some(v) = get_f("SharpenEdgeMasking") {
        put_num(&mut patch, "sharpenMasking", v.clamp(0.0, 100.0));
    }
    if let Some(v) = get_f("LuminanceSmoothing") {
        put_num(&mut patch, "denoiseLuma", v.clamp(0.0, 100.0));
    }
    if let Some(v) = get_f("ColorNoiseReduction") {
        put_num(&mut patch, "denoiseColor", v.clamp(0.0, 100.0));
    }

    // Vignette & Grain
    if let Some(v) = get_f("PostCropVignetteAmount") {
        put_num(&mut patch, "vignetteAmount", (v * 0.72).clamp(-100.0, 100.0));
    }
    if let Some(v) = get_f("PostCropVignetteMidpoint") {
        put_num(&mut patch, "vignetteMidpoint", v.clamp(0.0, 100.0));
    }
    if let Some(v) = get_f("PostCropVignetteRoundness") {
        put_num(&mut patch, "vignetteRoundness", v.clamp(-100.0, 100.0));
    }
    if let Some(v) = get_f("PostCropVignetteFeather") {
        put_num(&mut patch, "vignetteFeather", v.clamp(0.0, 100.0));
    }
    if let Some(v) = get_f("GrainAmount") {
        put_num(&mut patch, "grainAmount", (v * 0.72).clamp(0.0, 100.0));
    }
    if let Some(v) = get_f("GrainSize") {
        put_num(&mut patch, "grainSize", v.clamp(0.0, 100.0));
    }
    if let Some(v) = get_f("GrainRoughness") {
        put_num(&mut patch, "grainRoughness", v.clamp(0.0, 100.0));
    }

    // 8-band HSL
    let bands = [
        ("red", "Red"),
        ("orange", "Orange"),
        ("yellow", "Yellow"),
        ("green", "Green"),
        ("aqua", "Aqua"),
        ("blue", "Blue"),
        ("purple", "Purple"),
        ("magenta", "Magenta"),
    ];
    let mut hsl = serde_json::Map::new();
    let mut any_hsl = false;
    for (k, lr) in bands {
        let h = get_f(&format!("HueAdjustment{}", lr)).unwrap_or(0.0).clamp(-100.0, 100.0);
        let s = get_f(&format!("SaturationAdjustment{}", lr)).unwrap_or(0.0).clamp(-100.0, 100.0);
        let l = get_f(&format!("LuminanceAdjustment{}", lr)).unwrap_or(0.0).clamp(-100.0, 100.0);
        if h.abs() > 0.1 || s.abs() > 0.1 || l.abs() > 0.1 {
            any_hsl = true;
        }
        hsl.insert(k.to_string(), serde_json::json!({ "h": h, "s": s, "l": l }));
    }
    if any_hsl {
        patch.insert("hsl".to_string(), Value::Object(hsl));
    }

    // 3-Way Color Grading (PV2020) or Split Toning (PV2010/2012)
    let sh_h = get_f("ColorGradeShadowHue").or_else(|| get_f("SplitToningShadowHue")).unwrap_or(0.0);
    let sh_s = get_f("ColorGradeShadowSat").or_else(|| get_f("SplitToningShadowSaturation")).unwrap_or(0.0);
    let sh_l = get_f("ColorGradeShadowLum").unwrap_or(0.0);
    let mid_h = get_f("ColorGradeMidtoneHue").unwrap_or(0.0);
    let mid_s = get_f("ColorGradeMidtoneSat").unwrap_or(0.0);
    let mid_l = get_f("ColorGradeMidtoneLum").unwrap_or(0.0);
    let hi_h = get_f("ColorGradeHighlightHue").or_else(|| get_f("SplitToningHighlightHue")).unwrap_or(0.0);
    let hi_s = get_f("ColorGradeHighlightSat").or_else(|| get_f("SplitToningHighlightSaturation")).unwrap_or(0.0);
    let hi_l = get_f("ColorGradeHighlightLum").unwrap_or(0.0);
    if sh_s > 0.1 || mid_s > 0.1 || hi_s > 0.1 || sh_l.abs() > 0.1 || mid_l.abs() > 0.1 || hi_l.abs() > 0.1 {
        patch.insert("gradingShadows".to_string(), serde_json::json!({ "hue": sh_h, "sat": sh_s * 0.72, "lum": sh_l * 0.72 }));
        patch.insert("gradingMidtones".to_string(), serde_json::json!({ "hue": mid_h, "sat": mid_s * 0.72, "lum": mid_l * 0.72 }));
        patch.insert("gradingHighlights".to_string(), serde_json::json!({ "hue": hi_h, "sat": hi_s * 0.72, "lum": hi_l * 0.72 }));
        if let Some(b) = get_f("ColorGradeBlending") {
            patch.insert("gradingBlending".to_string(), serde_json::json!(b.clamp(0.0, 100.0)));
        }
        if let Some(bal) = get_f("ColorGradeBalance").or_else(|| get_f("SplitToningBalance")) {
            patch.insert("gradingBalance".to_string(), serde_json::json!(bal.clamp(-100.0, 100.0)));
        }
    }

    // Tone Curves (PV2012 or legacy ToneCurve)
    let id_curve = vec![[0.0f32, 0.0], [1.0, 1.0]];
    let rgb_c = get_curve("ToneCurvePV2012").or_else(|| get_curve("ToneCurve"));
    let r_c = get_curve("ToneCurvePV2012Red");
    let g_c = get_curve("ToneCurvePV2012Green");
    let b_c = get_curve("ToneCurvePV2012Blue");
    if rgb_c.is_some() || r_c.is_some() || g_c.is_some() || b_c.is_some() {
        patch.insert(
            "curves".to_string(),
            serde_json::json!({
                "rgb": rgb_c.unwrap_or_else(|| id_curve.clone()),
                "red": r_c.unwrap_or_else(|| id_curve.clone()),
                "green": g_c.unwrap_or_else(|| id_curve.clone()),
                "blue": b_c.unwrap_or(id_curve),
            }),
        );
    }

    Value::Object(patch)
}

fn friendly_group_name(raw: &str) -> String {
    let trimmed = raw.trim();
    match trimmed {
        "10个国外lightroom预设" => "EH Studios".to_string(),
        "8款婚纱照调色Lightroom预设" => "Wedding".to_string(),
        "LAB人像磨皮" => "Portrait Skin".to_string(),
        "人像预设" => "Portrait Pack".to_string(),
        "日式風格檔11種預設集" => "Japanese Film".to_string(),
        "电影" => "Cinema".to_string(),
        "薇薇安的时尚人像" => "Vivian Fashion".to_string(),
        "西部牛仔风" => "Western".to_string(),
        "黑面" => "Dark Mood".to_string(),
        "" => "Imported LR".to_string(),
        other => other.to_string(),
    }
}

pub fn parse_lightroom_preset_file(src_path: &Path, group_override: Option<&str>) -> Result<UserPreset, String> {
    let ext = src_path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let text = fs::read_to_string(src_path)
        .map_err(|e| format!("Cannot read Lightroom preset {:?}: {}", src_path, e))?;
    let stem = src_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("LR Preset")
        .to_string();
    let default_group = src_path
        .parent()
        .and_then(|p| p.file_name())
        .and_then(|n| n.to_str())
        .map(friendly_group_name)
        .unwrap_or_else(|| "Imported LR".to_string());
    let group = group_override
        .map(|g| friendly_group_name(g))
        .unwrap_or(default_group);

    let (name, patch) = if ext == "xmp" {
        let p = build_patch_from_lr_kv(
            &|k| map_xmp_attr(&text, k).and_then(|s| s.parse::<f32>().ok()),
            &|k| map_xmp_attr(&text, k).map(|s| s.eq_ignore_ascii_case("true")),
            &|k| parse_xmp_curve(&text, k),
        );
        (stem.clone(), p)
    } else if ext == "lrtemplate" {
        let kv = parse_lr_value_map(&text);
        if let Some(t) = kv.get("type") {
            if !t.eq_ignore_ascii_case("Develop") {
                return Err(format!("Skipping non-Develop Lightroom template (type={})", t));
            }
        }
        let title = kv
            .get("title")
            .or_else(|| kv.get("internalName"))
            .filter(|s| !s.trim().is_empty())
            .cloned()
            .unwrap_or_else(|| stem.clone());
        let p = build_patch_from_lr_kv(
            &|k| kv.get(k).and_then(|s| s.parse::<f32>().ok()),
            &|k| kv.get(k).map(|s| s.eq_ignore_ascii_case("true")),
            &|k| parse_lr_curve(&text, k),
        );
        (title, p)
    } else {
        return Err(format!("Unsupported preset format: .{}", ext));
    };

    let raw_id = format!("lr_{}_{}", group, name);
    let id: String = raw_id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_lowercase() } else { '_' })
        .collect();

    Ok(UserPreset {
        id,
        name,
        group,
        created_at: chrono::Local::now().format("%Y-%m-%d %H:%M").to_string(),
        patch,
    })
}

pub fn import_lightroom_preset_folder(folder: &Path) -> Result<(usize, usize), String> {
    if !folder.is_dir() {
        return Err("Selected path is not a folder.".to_string());
    }
    let mut imported = 0usize;
    let mut skipped = 0usize;
    let mut stack = vec![folder.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else { continue };
        for ent in entries.flatten() {
            let p = ent.path();
            if p.is_dir() {
                if !p.file_name().and_then(|n| n.to_str()).unwrap_or("").starts_with('.') {
                    stack.push(p);
                }
            } else {
                let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
                if ext == "xmp" || ext == "lrtemplate" {
                    match parse_lightroom_preset_file(&p, None) {
                        Ok(preset) => {
                            if save_user_preset(preset).is_ok() {
                                imported += 1;
                            } else {
                                skipped += 1;
                            }
                        }
                        Err(_) => skipped += 1,
                    }
                }
            }
        }
    }
    Ok((imported, skipped))
}

pub fn import_user_preset(src_path: &Path) -> Result<UserPreset, String> {
    let ext = src_path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if ext == "xmp" || ext == "lrtemplate" {
        let preset = parse_lightroom_preset_file(src_path, None)?;
        return save_user_preset(preset);
    }
    let text = fs::read_to_string(src_path).map_err(|e| format!("Cannot read preset file: {}", e))?;
    let mut preset: UserPreset =
        serde_json::from_str(&text).map_err(|e| format!("Invalid preset JSON: {}", e))?;
    if preset.id.trim().is_empty() {
        preset.id = format!("imp_{}", chrono::Local::now().timestamp_millis());
    }
    save_user_preset(preset)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportPreset {
    pub id: String,
    pub name: String,
    pub group: String,
    pub created_at: String,
    pub config: ExportConfig,
}

pub fn export_presets_root_dir() -> PathBuf {
    kehys_data_root().join("export-presets")
}

fn export_preset_file_path(id: &str) -> PathBuf {
    export_presets_root_dir().join(format!("{}.kehys-export-preset.json", sanitize_id(id)))
}

pub fn list_export_presets() -> Vec<ExportPreset> {
    let dir = export_presets_root_dir();
    if !dir.is_dir() {
        return Vec::new();
    }
    let mut out = Vec::new();
    if let Ok(entries) = fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            let fname = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
            if p.is_file() && fname.ends_with(".json") {
                if let Ok(text) = fs::read_to_string(&p) {
                    if let Ok(preset) = serde_json::from_str::<ExportPreset>(&text) {
                        out.push(preset);
                    }
                }
            }
        }
    }
    out.sort_by(|a, b| {
        a.group
            .to_lowercase()
            .cmp(&b.group.to_lowercase())
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    out
}

pub fn save_export_preset(mut preset: ExportPreset) -> Result<ExportPreset, String> {
    let dir = export_presets_root_dir();
    fs::create_dir_all(&dir).map_err(|e| format!("Cannot create export presets dir: {}", e))?;
    preset.id = sanitize_id(&preset.id);
    if preset.group.trim().is_empty() {
        preset.group = "My Export Presets".to_string();
    }
    if preset.created_at.trim().is_empty() {
        preset.created_at = chrono::Local::now().format("%Y-%m-%d %H:%M").to_string();
    }
    let path = export_preset_file_path(&preset.id);
    let json = serde_json::to_string_pretty(&preset).map_err(|e| e.to_string())?;
    fs::write(&path, json).map_err(|e| format!("Failed saving export preset: {}", e))?;
    Ok(preset)
}

pub fn delete_export_preset(id: &str) -> Result<(), String> {
    let path = export_preset_file_path(id);
    if path.is_file() {
        fs::remove_file(&path).map_err(|e| format!("Failed deleting export preset: {}", e))?;
    }
    Ok(())
}

pub fn export_export_preset(id: &str, dest_path: &Path) -> Result<(), String> {
    let src = export_preset_file_path(id);
    if !src.is_file() {
        return Err(format!("Export preset '{}' not found", id));
    }
    fs::copy(&src, dest_path).map_err(|e| format!("Failed exporting preset: {}", e))?;
    Ok(())
}

pub fn import_export_preset(src_path: &Path) -> Result<ExportPreset, String> {
    let text =
        fs::read_to_string(src_path).map_err(|e| format!("Cannot read export preset: {}", e))?;
    let mut preset: ExportPreset =
        serde_json::from_str(&text).map_err(|e| format!("Invalid export preset JSON: {}", e))?;
    if preset.id.trim().is_empty() {
        preset.id = format!("exp_{}", chrono::Local::now().timestamp_millis());
    }
    save_export_preset(preset)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn with_isolated_root<F: FnOnce(&Path)>(label: &str, f: F) {
        let tmp = std::env::temp_dir().join(format!(
            "kehys_presets_iso_{}_{}",
            label,
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();
        TEST_ROOT_OVERRIDE.with(|c| *c.borrow_mut() = Some(tmp.clone()));
        f(&tmp);
        TEST_ROOT_OVERRIDE.with(|c| *c.borrow_mut() = None);
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_preset_roundtrip_export_import() {
        with_isolated_root("roundtrip", |tmp| {
            let id = format!("test_preset_{}", std::process::id());
            let p = UserPreset {
                id: id.clone(),
                name: "Nordic Crisp".to_string(),
                group: "Landscape".to_string(),
                created_at: "2026-12-19 18:00".to_string(),
                patch: serde_json::json!({ "exposure": 0.35, "clarity": 22.0, "vignetteAmount": -15.0 }),
            };
            let saved = save_user_preset(p).unwrap();
            assert_eq!(saved.name, "Nordic Crisp");

            let exported = tmp.join("nordic_crisp.kehys-preset.json");
            export_user_preset(&saved.id, &exported).unwrap();
            assert!(exported.is_file());

            let imported = import_user_preset(&exported).unwrap();
            assert_eq!(imported.name, "Nordic Crisp");
            assert_eq!(imported.patch["clarity"], 22.0);

            delete_user_preset(&saved.id).unwrap();
        });
    }

    #[test]
    fn test_preset_folder_lifecycle() {
        with_isolated_root("folders", |_tmp| {
            let folder_a = "TestFolderA".to_string();
            let folder_b = "TestFolderB".to_string();
            let id = "folder_preset_1".to_string();

            let folders = create_preset_folder(&folder_a).unwrap();
            assert!(folders.contains(&folder_a));

            let p = UserPreset {
                id: id.clone(),
                name: "Folder Test Look".to_string(),
                group: "My Presets".to_string(),
                created_at: "".to_string(),
                patch: serde_json::json!({ "contrast": 15.0 }),
            };
            save_user_preset(p).unwrap();

            let moved = move_preset_to_folder(&id, &folder_a).unwrap();
            assert_eq!(moved.group, folder_a);

            let renamed = rename_preset_folder(&folder_a, &folder_b).unwrap();
            assert!(renamed.contains(&folder_b));
            assert!(!renamed.contains(&folder_a));
            let all = list_user_presets();
            assert_eq!(
                all.iter().find(|x| x.id == id).map(|x| x.group.as_str()),
                Some(folder_b.as_str())
            );

            let after_del = delete_preset_folder(&folder_b).unwrap();
            assert!(!after_del.contains(&folder_b));
            let all2 = list_user_presets();
            assert_eq!(
                all2.iter().find(|x| x.id == id).map(|x| x.group.as_str()),
                Some("My Presets")
            );

            delete_user_preset(&id).unwrap();
        });
    }

    #[test]
    fn test_export_preset_roundtrip() {
        with_isolated_root("export_roundtrip", |tmp| {
            let id = "test_exp_1".to_string();
            let ep = ExportPreset {
                id: id.clone(),
                name: "Web 2048px".to_string(),
                group: "My Export Presets".to_string(),
                created_at: "".to_string(),
                config: ExportConfig {
                    output_dir: "".to_string(),
                    subfolder: "Web".to_string(),
                    naming_template: "{orig}_web".to_string(),
                    conflict_mode: "rename".to_string(),
                    format: "jpeg".to_string(),
                    quality: 86,
                    resize_mode: "long_edge".to_string(),
                    resize_value: 2048,
                    output_sharpen: "screen".to_string(),
                    color_space: "srgb".to_string(),
                    keep_metadata: true,
                    watermark_text: "© Studio".to_string(),
                    watermark_position: "bottom_right".to_string(),
                    watermark_opacity: 60.0,
                    watermark_size: 28,
                    watermark_logo_path: String::new(),
                },
            };
            let saved = save_export_preset(ep).unwrap();
            assert!(list_export_presets().iter().any(|x| x.id == saved.id));

            let dest = tmp.join("web.kehys-export-preset.json");
            export_export_preset(&saved.id, &dest).unwrap();
            let imported = import_export_preset(&dest).unwrap();
            assert_eq!(imported.config.resize_value, 2048);
            assert_eq!(imported.config.quality, 86);

            delete_export_preset(&saved.id).unwrap();
        });
    }

    #[test]
    fn test_lightroom_xmp_and_lrtemplate_parsing() {
        with_isolated_root("lr_import", |tmp| {
            let xmp = tmp.join("Nordic Moody.xmp");
            fs::write(
                &xmp,
                r#"<x:xmpmeta><rdf:RDF><rdf:Description
                    crs:Exposure2012="+0.50"
                    crs:Contrast2012="25"
                    crs:Highlights2012="-40"
                    crs:Shadows2012="35"
                    crs:Clarity2012="20"
                    crs:SaturationAdjustmentBlue="-30"
                    crs:SplitToningShadowHue="210"
                    crs:SplitToningShadowSaturation="20"
                    crs:ConvertToGrayscale="False">
                    <crs:ToneCurvePV2012><rdf:Seq><rdf:li>0, 10</rdf:li><rdf:li>255, 245</rdf:li></rdf:Seq></crs:ToneCurvePV2012>
                </rdf:Description></rdf:RDF></x:xmpmeta>"#,
            )
            .unwrap();
            let p_xmp = parse_lightroom_preset_file(&xmp, Some("Film")).unwrap();
            assert_eq!(p_xmp.name, "Nordic Moody");
            assert_eq!(p_xmp.group, "Film");
            assert_eq!(p_xmp.patch["exposure"], 0.5);
            assert!(p_xmp.patch["curves"]["rgb"].is_array());
            assert_eq!(p_xmp.patch["hsl"]["blue"]["s"], -30.0);

            let lr = tmp.join("ClassicBW.lrtemplate");
            fs::write(
                &lr,
                r#"s = {
                    title = "Classic B&W",
                    type = "Develop",
                    value = {
                        settings = {
                            Exposure = 0.25,
                            Contrast = 40,
                            Clarity = 15,
                            ConvertToGrayscale = true,
                            ToneCurve = { 0, 0, 128, 140, 255, 255, },
                        }
                    }
                }"#,
            )
            .unwrap();
            let p_lr = parse_lightroom_preset_file(&lr, Some("Monochrome")).unwrap();
            assert_eq!(p_lr.name, "Classic B&W");
            assert_eq!(p_lr.group, "Monochrome");
            assert_eq!(p_lr.patch["bwEnabled"], true);
            assert_eq!(p_lr.patch["exposure"], 0.25);
        });
    }

    #[test]
    #[ignore]
    fn import_downloaded_xguox_pack() {
        let src = Path::new(
            r"C:\Users\Murder\.gemini\antigravity\brain\feb1bcfd-ef41-4fd1-bdb6-e121b530d534\scratch\lr_presets_src",
        );
        if src.is_dir() {
            let (imp, skip) = import_lightroom_preset_folder(src).unwrap();
            println!("Converted {} Lightroom presets ({} skipped) into {:?}", imp, skip, presets_root_dir());
            assert!(imp > 500, "Expected >500 converted presets, got {}", imp);
        }
    }
}

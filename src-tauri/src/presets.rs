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

pub fn import_user_preset(src_path: &Path) -> Result<UserPreset, String> {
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
}

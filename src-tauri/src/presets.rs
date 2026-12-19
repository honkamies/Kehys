use serde::{Deserialize, Serialize};
use serde_json::Value;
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

pub fn presets_root_dir() -> PathBuf {
    let base = dirs::data_local_dir().unwrap_or_else(|| PathBuf::from("."));
    base.join("KehysRAW").join("presets")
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
            if p.is_file()
                && p.file_name()
                    .and_then(|n| n.to_str())
                    .map(|n| n.ends_with(".kehys-preset.json") || n.ends_with(".json"))
                    .unwrap_or(false)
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_preset_roundtrip_export_import() {
        let tmp = std::env::temp_dir().join(format!("kehys_preset_test_{}", std::process::id()));
        let _ = fs::create_dir_all(&tmp);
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
        let _ = fs::remove_dir_all(&tmp);
    }
}

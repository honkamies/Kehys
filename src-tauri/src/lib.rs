pub mod ai_mask;
pub mod denoise;
pub mod export;
pub mod fs_browser;
pub mod importer;
pub mod logger;
pub mod media;
pub mod models;
pub mod pipeline;
pub mod presets;
pub mod recipe;
pub mod sidecar;
pub mod thumb_worker;
pub mod updater;

use crate::ai_mask::generate_ai_mask;
use crate::denoise::{
    get_or_compute_ai_denoise_preview, get_or_compute_ai_denoise_preview_with_progress,
};
use crate::export::{cancel_export, run_batch_export, ExportConfig};
use crate::fs_browser::{
    build_media_item_for_virtual_copy, count_folder_media_batch, get_quick_roots, list_subfolders,
    scan_folder_media, ExifSummary, FolderNode, MediaItem,
};
use crate::importer::{
    cancel_import, list_import_devices, load_import_config, run_import_job, save_import_config,
    scan_import_source, start_device_watcher, ImportConfig, ImportDevice, ImportPhotoItem,
    ImportResult,
};
use crate::logger::{init_logging, log_error, log_file_path, logs_dir, read_recent_logs};
use crate::media::{
    get_develop_preview_jpeg, get_thumbnail_jpeg, read_exif_summary, save_edited_thumb_jpeg,
};
use crate::models::{
    cancel_model_download, check_model_updates, delete_model, download_model, get_ai_backend,
    model_registry, models_root_dir, set_ai_backend, AiModelInfo,
};
use crate::presets::{
    create_preset_folder, delete_export_preset, delete_preset_folder, delete_user_preset,
    export_export_preset, export_user_preset, import_export_preset, import_user_preset,
    list_export_presets, list_preset_folders, list_user_presets, move_preset_to_folder,
    presets_root_dir, rename_preset_folder, save_export_preset, save_user_preset, ExportPreset,
    UserPreset,
};
use crate::recipe::{EditRecipe, SamPoint};
use crate::sidecar::{
    create_virtual_copy, delete_sidecar, delete_virtual_copy, load_mask_png, load_recipe,
    rename_virtual_copy, save_recipe,
};
use crate::thumb_worker::{cancel_active_thumb_job, start_folder_thumb_job};
use crate::updater::{
    check_app_update, download_and_launch_installer, open_external_url, AppUpdateInfo,
};
use serde::{Deserialize, Serialize};
use once_cell::sync::Lazy;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::http::{Response, StatusCode};
use tauri::AppHandle;

/// Canonicalized folder roots that the user has opened in Browse — scopes `kehys://` protocol access
/// so untrusted scripts can never read arbitrary image files outside user-selected folders.
static ALLOWED_MEDIA_ROOTS: Lazy<Mutex<HashSet<PathBuf>>> = Lazy::new(|| Mutex::new(HashSet::new()));

fn register_allowed_media_root(folder: &Path) {
    if let Ok(canon) = std::fs::canonicalize(folder) {
        if let Ok(mut set) = ALLOWED_MEDIA_ROOTS.lock() {
            set.insert(canon);
        }
    }
}

fn is_path_allowed_for_protocol(requested: &str) -> bool {
    let (real_path, _) = crate::sidecar::split_virtual_path(Path::new(requested));
    if !crate::media::is_supported_image(&real_path) {
        return false;
    }
    let Ok(canon) = std::fs::canonicalize(&real_path) else {
        return false;
    };
    let Ok(roots) = ALLOWED_MEDIA_ROOTS.lock() else {
        return false;
    };
    roots.iter().any(|root| canon.starts_with(root))
}

fn cors_origin_for(request_origin: Option<&str>) -> &'static str {
    match request_origin {
        Some("http://localhost:1420") => "http://localhost:1420",
        Some("http://tauri.localhost") => "http://tauri.localhost",
        Some("https://tauri.localhost") => "https://tauri.localhost",
        _ => "tauri://localhost",
    }
}

#[tauri::command]
fn cmd_get_quick_roots() -> Vec<FolderNode> {
    get_quick_roots()
}

#[tauri::command]
async fn cmd_list_subfolders(path: String) -> Result<Vec<FolderNode>, String> {
    tokio::task::spawn_blocking(move || list_subfolders(&path))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn cmd_count_folder_items(folders: Vec<String>) -> Result<HashMap<String, usize>, String> {
    tokio::task::spawn_blocking(move || count_folder_media_batch(&folders))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn cmd_scan_folder(path: String, thumb_size: Option<u32>) -> Result<Vec<MediaItem>, String> {
    register_allowed_media_root(Path::new(&path));
    let sz = thumb_size.unwrap_or(420);
    tokio::task::spawn_blocking(move || scan_folder_media(&path, sz))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn cmd_start_folder_thumbs(
    app: AppHandle,
    job_id: u64,
    folder: String,
    paths: Vec<String>,
    thumb_size: Option<u32>,
) -> u64 {
    start_folder_thumb_job(app, job_id, folder, paths, thumb_size.unwrap_or(420))
}

#[tauri::command]
fn cmd_cancel_folder_thumbs() {
    cancel_active_thumb_job();
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExifAndDims {
    exif: ExifSummary,
    width: u32,
    height: u32,
}

#[tauri::command]
async fn cmd_read_photo_exif(path: String) -> Result<ExifAndDims, String> {
    tokio::task::spawn_blocking(move || {
        let (exif, (width, height)) = read_exif_summary(Path::new(&path));
        ExifAndDims {
            exif,
            width,
            height,
        }
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
fn cmd_save_edited_thumb(path: String, max_dim: Option<u32>, jpeg_base64: String) -> Result<(), String> {
    use base64::Engine as _;
    const MAX_THUMB_B64_BYTES: usize = 2 * 1024 * 1024;
    if jpeg_base64.len() > MAX_THUMB_B64_BYTES {
        return Err("Edited thumbnail payload exceeds 2 MB limit.".to_string());
    }
    let raw = jpeg_base64
        .strip_prefix("data:image/jpeg;base64,")
        .unwrap_or(&jpeg_base64);
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(raw)
        .map_err(|e| format!("Invalid thumb base64: {}", e))?;
    save_edited_thumb_jpeg(Path::new(&path), max_dim.unwrap_or(420), &bytes)
}

#[tauri::command]
fn cmd_load_recipe(path: String) -> EditRecipe {
    load_recipe(Path::new(&path))
}

#[tauri::command]
fn cmd_save_recipe(path: String, recipe: EditRecipe) -> Result<(), String> {
    save_recipe(Path::new(&path), &recipe)
}

#[tauri::command]
fn cmd_list_user_presets() -> Vec<UserPreset> {
    list_user_presets()
}

#[tauri::command]
fn cmd_save_user_preset(preset: UserPreset) -> Result<UserPreset, String> {
    save_user_preset(preset)
}

#[tauri::command]
fn cmd_delete_user_preset(id: String) -> Result<(), String> {
    delete_user_preset(&id)
}

#[tauri::command]
fn cmd_export_user_preset(id: String, dest_path: String) -> Result<(), String> {
    export_user_preset(&id, Path::new(&dest_path))
}

#[tauri::command]
fn cmd_import_user_preset(src_path: String) -> Result<UserPreset, String> {
    import_user_preset(Path::new(&src_path))
}

#[tauri::command]
fn cmd_get_presets_dir() -> String {
    presets_root_dir().to_string_lossy().to_string()
}

#[tauri::command]
fn cmd_list_preset_folders() -> Vec<String> {
    list_preset_folders()
}

#[tauri::command]
fn cmd_create_preset_folder(name: String) -> Result<Vec<String>, String> {
    create_preset_folder(&name)
}

#[tauri::command]
fn cmd_rename_preset_folder(old_name: String, new_name: String) -> Result<Vec<String>, String> {
    rename_preset_folder(&old_name, &new_name)
}

#[tauri::command]
fn cmd_delete_preset_folder(name: String) -> Result<Vec<String>, String> {
    delete_preset_folder(&name)
}

#[tauri::command]
fn cmd_move_preset_to_folder(
    preset_id: String,
    target_folder: String,
) -> Result<UserPreset, String> {
    move_preset_to_folder(&preset_id, &target_folder)
}

#[tauri::command]
fn cmd_list_export_presets() -> Vec<ExportPreset> {
    list_export_presets()
}

#[tauri::command]
fn cmd_save_export_preset(preset: ExportPreset) -> Result<ExportPreset, String> {
    save_export_preset(preset)
}

#[tauri::command]
fn cmd_delete_export_preset(id: String) -> Result<(), String> {
    delete_export_preset(&id)
}

#[tauri::command]
fn cmd_export_export_preset(id: String, dest_path: String) -> Result<(), String> {
    export_export_preset(&id, Path::new(&dest_path))
}

#[tauri::command]
fn cmd_import_export_preset(src_path: String) -> Result<ExportPreset, String> {
    import_export_preset(Path::new(&src_path))
}

#[tauri::command]
fn cmd_reset_recipe(path: String) -> Result<EditRecipe, String> {
    let (_, vc_id) = crate::sidecar::split_virtual_path(Path::new(&path));
    if let Some(id) = vc_id {
        // Keep the virtual copy sidecar alive with its copyName, just reset all edit sliders to default!
        let existing = load_recipe(Path::new(&path));
        let mut fresh = EditRecipe::default();
        fresh.copy_name = existing.copy_name.or_else(|| Some(format!("Copy {}", id)));
        save_recipe(Path::new(&path), &fresh)?;
        return Ok(fresh);
    }
    delete_sidecar(Path::new(&path))?;
    Ok(EditRecipe::default())
}

#[tauri::command]
fn cmd_create_virtual_copy(
    source_path: String,
    copy_name: Option<String>,
    thumb_size: Option<u32>,
) -> Result<MediaItem, String> {
    let (vpath, _, _, _) = create_virtual_copy(Path::new(&source_path), copy_name.as_deref())?;
    build_media_item_for_virtual_copy(&vpath, thumb_size.unwrap_or(420))
}

#[tauri::command]
fn cmd_rename_virtual_copy(virtual_path: String, new_name: String) -> Result<EditRecipe, String> {
    rename_virtual_copy(Path::new(&virtual_path), &new_name)
}

#[tauri::command]
fn cmd_delete_virtual_copy(virtual_path: String) -> Result<(), String> {
    delete_virtual_copy(Path::new(&virtual_path))
}

#[tauri::command]
fn cmd_list_ai_models() -> Vec<AiModelInfo> {
    model_registry()
}

#[tauri::command]
async fn cmd_download_ai_model(app: AppHandle, model_id: String) -> Result<(), String> {
    download_model(app, model_id).await
}

#[tauri::command]
fn cmd_cancel_ai_model_download() {
    cancel_model_download();
}

#[tauri::command]
async fn cmd_check_ai_model_updates() -> Result<HashMap<String, bool>, String> {
    check_model_updates().await
}

#[tauri::command]
fn cmd_get_models_dir() -> String {
    models_root_dir().to_string_lossy().to_string()
}

#[tauri::command]
fn cmd_delete_ai_model(model_id: String) -> Result<(), String> {
    delete_model(&model_id)
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AiMaskResult {
    width: u32,
    height: u32,
    engine: String,
    mask_id: String,
}

#[tauri::command]
async fn cmd_generate_ai_mask(
    photo_path: String,
    mask_id: String,
    ai_kind: String,
    points: Option<Vec<SamPoint>>,
    expand: f32,
    feather: f32,
) -> Result<AiMaskResult, String> {
    let mid = mask_id.clone();
    let (w, h, engine) = tokio::task::spawn_blocking(move || {
        generate_ai_mask(
            Path::new(&photo_path),
            &mid,
            &ai_kind,
            points.as_deref(),
            expand,
            feather,
        )
    })
    .await
    .map_err(|e| e.to_string())??;

    Ok(AiMaskResult {
        width: w,
        height: h,
        engine,
        mask_id,
    })
}

#[tauri::command]
async fn cmd_prepare_ai_denoise(
    app: AppHandle,
    photo_path: String,
    model_id: String,
    max_dim: u32,
) -> Result<bool, String> {
    tokio::task::spawn_blocking(move || {
        get_or_compute_ai_denoise_preview_with_progress(
            Path::new(&photo_path),
            &model_id,
            max_dim,
            Some(&app),
        )
        .map(|_| true)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn cmd_export_batch(
    app: AppHandle,
    job_id: String,
    paths: Vec<String>,
    config: ExportConfig,
) -> Result<Vec<String>, String> {
    run_batch_export(app, job_id, paths, config).await
}

#[tauri::command]
fn cmd_cancel_export() {
    cancel_export();
}

#[tauri::command]
async fn cmd_list_import_devices() -> Vec<ImportDevice> {
    tauri::async_runtime::spawn_blocking(list_import_devices)
        .await
        .unwrap_or_default()
}

#[tauri::command]
async fn cmd_scan_import_source(
    source_path: String,
    dest_dir: String,
) -> Result<Vec<ImportPhotoItem>, String> {
    register_allowed_media_root(Path::new(&source_path));
    tauri::async_runtime::spawn_blocking(move || scan_import_source(&source_path, &dest_dir))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn cmd_get_import_config() -> ImportConfig {
    load_import_config()
}

#[tauri::command]
fn cmd_save_import_config(config: ImportConfig) -> Result<(), String> {
    save_import_config(&config)
}

#[tauri::command]
async fn cmd_start_import(
    app: AppHandle,
    job_id: String,
    paths: Vec<String>,
    config: ImportConfig,
) -> Result<ImportResult, String> {
    tauri::async_runtime::spawn_blocking(move || run_import_job(Some(&app), &job_id, &paths, &config))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
fn cmd_cancel_import() {
    cancel_import();
}

#[tauri::command]
fn cmd_get_app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[tauri::command]
async fn cmd_check_app_update() -> Result<AppUpdateInfo, String> {
    check_app_update().await
}

#[tauri::command]
async fn cmd_download_and_launch_installer(
    app: AppHandle,
    url: String,
    file_name: String,
) -> Result<String, String> {
    download_and_launch_installer(app, url, file_name).await
}

#[tauri::command]
fn cmd_open_external_url(url: String) -> Result<(), String> {
    open_external_url(&url)
}

#[tauri::command]
fn cmd_get_ai_backend() -> String {
    get_ai_backend()
}

#[tauri::command]
fn cmd_set_ai_backend(mode: String) -> Result<String, String> {
    set_ai_backend(&mode)
}

#[tauri::command]
fn cmd_get_log_path() -> String {
    log_file_path().to_string_lossy().to_string()
}

#[tauri::command]
fn cmd_read_recent_logs(max_lines: Option<usize>) -> String {
    read_recent_logs(max_lines.unwrap_or(120))
}

#[tauri::command]
async fn cmd_get_auto_match_curve(path: String) -> Option<Vec<[f32; 2]>> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::media::get_or_compute_auto_match_curve(Path::new(&path))
    })
    .await
    .ok()
    .flatten()
}

#[tauri::command]
fn cmd_open_logs_folder() -> Result<(), String> {
    let dir = logs_dir();
    let _ = std::fs::create_dir_all(&dir);
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("Failed opening logs folder: {}", e))?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("Failed opening logs folder: {}", e))?;
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("Failed opening logs folder: {}", e))?;
    }
    Ok(())
}

#[tauri::command]
fn cmd_reveal_in_explorer(path: String) -> Result<(), String> {
    let (real_path, _) = crate::sidecar::split_virtual_path(Path::new(&path));
    if !real_path.exists() {
        return Err(format!("File not found: {}", real_path.display()));
    }
    let clean = std::fs::canonicalize(&real_path).unwrap_or(real_path);

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let s = clean.to_string_lossy();
        let stripped = s.strip_prefix(r"\\?\").unwrap_or(&s);
        let safe_path = stripped.replace('"', "");
        std::process::Command::new("explorer")
            .raw_arg(format!("/select,\"{}\"", safe_path))
            .spawn()
            .map_err(|e| format!("Failed opening Explorer: {}", e))?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg("-R")
            .arg(&clean)
            .spawn()
            .map_err(|e| format!("Failed opening Finder: {}", e))?;
    }
    #[cfg(target_os = "linux")]
    {
        let target = clean.parent().unwrap_or(&clean);
        std::process::Command::new("xdg-open")
            .arg(target)
            .spawn()
            .map_err(|e| format!("Failed opening file manager: {}", e))?;
    }
    Ok(())
}

#[tauri::command]
fn cmd_export_xmp(path: String) -> Result<String, String> {
    crate::sidecar::export_xmp_sidecar(Path::new(&path))
}

#[tauri::command]
fn cmd_import_xmp(path: String) -> Result<EditRecipe, String> {
    crate::sidecar::import_xmp_sidecar(Path::new(&path))
}

#[tauri::command]
fn cmd_batch_rename(paths: Vec<String>, template: String, start_seq: usize) -> Result<Vec<(String, String)>, String> {
    crate::sidecar::batch_rename_photos(&paths, &template, start_seq)
}

#[tauri::command]
fn cmd_import_lightroom_preset_folder(folder: String) -> Result<(usize, usize), String> {
    crate::presets::import_lightroom_preset_folder(Path::new(&folder))
}

#[tauri::command]
fn cmd_get_system_capabilities() -> HashMap<String, String> {
    let mut map = HashMap::new();
    let backend = get_ai_backend();
    map.insert("platform".to_string(), std::env::consts::OS.to_string());
    map.insert(
        "cpuThreads".to_string(),
        rayon::current_num_threads().to_string(),
    );
    map.insert(
        "onnxEnabled".to_string(),
        cfg!(feature = "ai-onnx").to_string(),
    );
    map.insert("aiBackend".to_string(), backend.clone());
    map.insert(
        "logPath".to_string(),
        log_file_path().to_string_lossy().to_string(),
    );
    map.insert(
        "gpuProvider".to_string(),
        if backend == "cpu" {
            "CPU Safe Mode (Multi-threaded)".to_string()
        } else if cfg!(target_os = "windows") && cfg!(feature = "ai-onnx") {
            "DirectML (DX12 GPU) + Auto CPU Fallback".to_string()
        } else if cfg!(target_os = "macos") && cfg!(feature = "ai-onnx") {
            "CoreML (Apple Neural Engine / GPU) + Auto CPU Fallback".to_string()
        } else {
            "CPU".to_string()
        },
    );
    map
}

fn parse_query_params(query: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if let Ok(dec) = urlencoding::decode(v) {
                map.insert(k.to_string(), dec.into_owned());
            }
        }
    }
    map
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    init_logging();
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            start_device_watcher(app.handle().clone());
            Ok(())
        })
        .register_asynchronous_uri_scheme_protocol("kehys", |_ctx, request, responder| {
            let uri = request.uri().clone();
            let req_origin = request
                .headers()
                .get("origin")
                .and_then(|v| v.to_str().ok())
                .map(|s| s.to_string());
            rayon::spawn(move || {
                let allow_origin = cors_origin_for(req_origin.as_deref());
                let path_route = uri.path().trim_matches('/');
                let route = if !path_route.is_empty() {
                    path_route
                } else {
                    uri.host().unwrap_or("")
                };
                let query = uri.query().unwrap_or("");
                let params = parse_query_params(query);

                let make_resp = |status: StatusCode, ctype: &str, cc: Option<&str>, body: Vec<u8>| {
                    let mut b = Response::builder()
                        .status(status)
                        .header("Content-Type", ctype)
                        .header("Access-Control-Allow-Origin", allow_origin);
                    if let Some(val) = cc {
                        b = b.header("Cache-Control", val);
                    }
                    b.body(body).unwrap_or_else(|_| {
                        Response::builder()
                            .status(StatusCode::INTERNAL_SERVER_ERROR)
                            .body(Vec::new())
                            .unwrap()
                    })
                };

                let response = match route {
                    "thumb" | "preview" | "denoise" | "mask" => {
                        let path = params.get("path").cloned().unwrap_or_default();
                        if !is_path_allowed_for_protocol(&path) {
                            responder.respond(make_resp(
                                StatusCode::FORBIDDEN,
                                "text/plain",
                                None,
                                b"Access denied: path outside opened folders".to_vec(),
                            ));
                            return;
                        }
                        match route {
                            "thumb" => {
                                let size = params
                                    .get("size")
                                    .and_then(|s| s.parse::<u32>().ok())
                                    .unwrap_or(420);
                                match get_thumbnail_jpeg(Path::new(&path), size) {
                                    Ok(bytes) => make_resp(
                                        StatusCode::OK,
                                        "image/jpeg",
                                        Some("no-cache"),
                                        bytes,
                                    ),
                                    Err(err) => make_resp(
                                        StatusCode::NOT_FOUND,
                                        "text/plain",
                                        None,
                                        err.into_bytes(),
                                    ),
                                }
                            }
                            "preview" => {
                                let size = params
                                    .get("size")
                                    .and_then(|s| s.parse::<u32>().ok())
                                    .unwrap_or(2048);
                                match get_develop_preview_jpeg(Path::new(&path), size) {
                                    Ok(bytes) => {
                                        make_resp(StatusCode::OK, "image/jpeg", None, bytes)
                                    }
                                    Err(err) => make_resp(
                                        StatusCode::NOT_FOUND,
                                        "text/plain",
                                        None,
                                        err.into_bytes(),
                                    ),
                                }
                            }
                            "denoise" => {
                                let model = params
                                    .get("model")
                                    .cloned()
                                    .unwrap_or_else(|| "scunet_psnr".to_string());
                                let size = params
                                    .get("size")
                                    .and_then(|s| s.parse::<u32>().ok())
                                    .unwrap_or(2048);
                                match get_or_compute_ai_denoise_preview(
                                    Path::new(&path),
                                    &model,
                                    size,
                                ) {
                                    Ok(bytes) => {
                                        make_resp(StatusCode::OK, "image/jpeg", None, bytes)
                                    }
                                    Err(err) => {
                                        log_error(&format!("kehys://denoise failed: {}", err));
                                        make_resp(
                                            StatusCode::INTERNAL_SERVER_ERROR,
                                            "text/plain",
                                            None,
                                            err.into_bytes(),
                                        )
                                    }
                                }
                            }
                            "mask" => {
                                let id = params.get("id").cloned().unwrap_or_default();
                                if let Some(mask_img) = load_mask_png(Path::new(&path), &id) {
                                    let dyn_img = image::DynamicImage::ImageLuma8(mask_img);
                                    if let Ok(bytes) = crate::media::encode_png_bytes(&dyn_img) {
                                        responder.respond(make_resp(
                                            StatusCode::OK,
                                            "image/png",
                                            None,
                                            bytes,
                                        ));
                                        return;
                                    }
                                }
                                make_resp(
                                    StatusCode::NOT_FOUND,
                                    "text/plain",
                                    None,
                                    b"Mask not found".to_vec(),
                                )
                            }
                            _ => unreachable!(),
                        }
                    }
                    _ => make_resp(
                        StatusCode::BAD_REQUEST,
                        "text/plain",
                        None,
                        b"Unknown kehys route".to_vec(),
                    ),
                };
                responder.respond(response);
            });
        })
        .invoke_handler(tauri::generate_handler![
            cmd_get_quick_roots,
            cmd_list_subfolders,
            cmd_count_folder_items,
            cmd_scan_folder,
            cmd_start_folder_thumbs,
            cmd_cancel_folder_thumbs,
            cmd_read_photo_exif,
            cmd_save_edited_thumb,
            cmd_load_recipe,
            cmd_save_recipe,
            cmd_reset_recipe,
            cmd_create_virtual_copy,
            cmd_rename_virtual_copy,
            cmd_delete_virtual_copy,
            cmd_list_user_presets,
            cmd_save_user_preset,
            cmd_delete_user_preset,
            cmd_export_user_preset,
            cmd_import_user_preset,
            cmd_get_presets_dir,
            cmd_list_preset_folders,
            cmd_create_preset_folder,
            cmd_rename_preset_folder,
            cmd_delete_preset_folder,
            cmd_move_preset_to_folder,
            cmd_list_export_presets,
            cmd_save_export_preset,
            cmd_delete_export_preset,
            cmd_export_export_preset,
            cmd_import_export_preset,
            cmd_list_ai_models,
            cmd_download_ai_model,
            cmd_cancel_ai_model_download,
            cmd_check_ai_model_updates,
            cmd_get_models_dir,
            cmd_delete_ai_model,
            cmd_get_ai_backend,
            cmd_set_ai_backend,
            cmd_get_log_path,
            cmd_read_recent_logs,
            cmd_open_logs_folder,
            cmd_get_auto_match_curve,
            cmd_reveal_in_explorer,
            cmd_generate_ai_mask,
            cmd_prepare_ai_denoise,
            cmd_export_batch,
            cmd_cancel_export,
            cmd_list_import_devices,
            cmd_scan_import_source,
            cmd_get_import_config,
            cmd_save_import_config,
            cmd_start_import,
            cmd_cancel_import,
            cmd_get_app_version,
            cmd_check_app_update,
            cmd_download_and_launch_installer,
            cmd_open_external_url,
            cmd_export_xmp,
            cmd_import_xmp,
            cmd_import_lightroom_preset_folder,
            cmd_batch_rename,
            cmd_get_system_capabilities,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Kehys RAW");
}

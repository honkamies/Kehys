use crate::logger::{log_info, log_warn, set_last_op};
use futures_util::StreamExt;
use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

static DOWNLOAD_CANCEL: Lazy<Arc<AtomicBool>> = Lazy::new(|| Arc::new(AtomicBool::new(false)));
/// Serializes ONNX Runtime session creation & inference to prevent concurrent DirectML/GPU races.
static ONNX_INFERENCE_LOCK: Lazy<Mutex<()>> = Lazy::new(|| Mutex::new(()));

#[cfg(feature = "ai-onnx")]
static ONNX_SESSION_CACHE: Lazy<Mutex<HashMap<String, (ort::session::Session, &'static str)>>> =
    Lazy::new(|| Mutex::new(HashMap::new()));

pub fn clear_onnx_session_cache() {
    #[cfg(feature = "ai-onnx")]
    if let Ok(mut cache) = ONNX_SESSION_CACHE.lock() {
        cache.clear();
    }
}

/// Runs a closure with a cached ONNX Runtime `Session`, creating & caching it only once per
/// `(model_path, dim_overrides, backend)` key. Eliminates 1–2s reload/shader-compile lag per click!
#[cfg(feature = "ai-onnx")]
pub fn with_cached_ort_session<T, F>(
    model_path: &std::path::Path,
    dim_overrides: &[(&str, i64)],
    allow_gpu: bool,
    f: F,
) -> Result<(T, &'static str), String>
where
    F: FnOnce(&mut ort::session::Session, &'static str) -> Result<T, String>,
{
    let mode = if allow_gpu { get_ai_backend() } else { "cpu".to_string() };
    let key = format!("{}|{}|{:?}", model_path.to_string_lossy(), mode, dim_overrides);

    let mut cache = ONNX_SESSION_CACHE
        .lock()
        .unwrap_or_else(|p| p.into_inner());

    if !cache.contains_key(&key) {
        let (sess, backend) = build_ort_session_with_dims(model_path, dim_overrides, allow_gpu)?;
        // Keep cache bounded to 2 sessions (e.g. MobileSAM encoder + decoder) so GPU VRAM stays low.
        if cache.len() >= 2 {
            cache.clear();
        }
        cache.insert(key.clone(), (sess, backend));
    }

    let (sess, backend) = cache.get_mut(&key).unwrap();
    let res = f(sess, *backend);
    match res {
        Ok(val) => Ok((val, *backend)),
        Err(err) => {
            // If GPU inference failed at runtime, evict the cached GPU session before returning error
            if *backend != "CPU" && *backend != "CPU (Fallback)" {
                cache.remove(&key);
            }
            Err(err)
        }
    }
}

/// Runs a heavy one-shot ONNX model (SCUNet, BiRefNet, SegFormer) in an ephemeral session that is
/// dropped immediately when done. Keeps idle VRAM near zero instead of pinning multi-GB DirectML
/// execution arenas (e.g. ~7.7 GB dedicated + ~2.2 GB shared for SCUNet 512x512) and prevents
/// VRAM exhaustion / PCIe thrashing / Windows GPU driver timeouts (TDR).
#[cfg(feature = "ai-onnx")]
pub fn with_ephemeral_ort_session<T, F>(
    model_path: &std::path::Path,
    dim_overrides: &[(&str, i64)],
    allow_gpu: bool,
    f: F,
) -> Result<(T, &'static str), String>
where
    F: FnOnce(&mut ort::session::Session, &'static str) -> Result<T, String>,
{
    // Release any previously cached GPU sessions first so heavy models get full free VRAM.
    clear_onnx_session_cache();
    let (mut sess, backend) = build_ort_session_with_dims(model_path, dim_overrides, allow_gpu)?;
    let res = f(&mut sess, backend);
    drop(sess);
    res.map(|val| (val, backend))
}

pub fn lock_onnx_inference() -> MutexGuard<'static, ()> {
    ONNX_INFERENCE_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiSettings {
    /// "auto" (GPU DirectML/CoreML with CPU fallback) or "cpu" (Safe CPU-only mode)
    pub ai_backend: String,
}

impl Default for AiSettings {
    fn default() -> Self {
        Self {
            ai_backend: "auto".to_string(),
        }
    }
}

fn settings_path() -> PathBuf {
    let base = dirs::data_local_dir().unwrap_or_else(|| PathBuf::from("."));
    base.join("KehysRAW").join("settings.json")
}

pub fn load_ai_settings() -> AiSettings {
    let p = settings_path();
    fs::read_to_string(&p)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

pub fn save_ai_settings(settings: &AiSettings) -> Result<(), String> {
    let p = settings_path();
    if let Some(parent) = p.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    fs::write(&p, json).map_err(|e| e.to_string())?;
    log_info(&format!("AI settings saved: backend={}", settings.ai_backend));
    Ok(())
}

pub fn get_ai_backend() -> String {
    let b = load_ai_settings().ai_backend;
    if b == "cpu" {
        "cpu".to_string()
    } else {
        "auto".to_string()
    }
}

pub fn set_ai_backend(mode: &str) -> Result<String, String> {
    let normalized = if mode.eq_ignore_ascii_case("cpu") {
        "cpu".to_string()
    } else {
        "auto".to_string()
    };
    save_ai_settings(&AiSettings {
        ai_backend: normalized.clone(),
    })?;
    clear_onnx_session_cache();
    Ok(normalized)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelFileSpec {
    pub name: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiModelInfo {
    pub id: String,
    pub name: String,
    pub category: String,
    pub description: String,
    pub license: String,
    pub size_mb: u32,
    pub installed: bool,
    pub installed_at: Option<String>,
    pub update_available: bool,
    pub files: Vec<ModelFileSpec>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct InstalledFileMeta {
    pub etag: String,
    pub size_bytes: u64,
    #[serde(default)]
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ModelManifest {
    pub model_id: String,
    pub installed_at: String,
    pub files: HashMap<String, InstalledFileMeta>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelDownloadProgress {
    pub model_id: String,
    pub file_name: String,
    pub file_index: usize,
    pub file_count: usize,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub speed_mbps: f32,
    pub percent: f32,
    pub status: String, // "downloading" | "done" | "error" | "cancelled"
    pub error: Option<String>,
}

pub fn cancel_model_download() {
    DOWNLOAD_CANCEL.store(true, Ordering::SeqCst);
}

pub fn models_root_dir() -> PathBuf {
    let base = dirs::data_local_dir().unwrap_or_else(|| PathBuf::from("."));
    base.join("KehysRAW").join("models")
}

pub fn model_dir(model_id: &str) -> PathBuf {
    models_root_dir().join(model_id)
}

fn manifest_path(model_id: &str) -> PathBuf {
    model_dir(model_id).join("manifest.json")
}

fn load_manifest(model_id: &str) -> Option<ModelManifest> {
    let text = fs::read_to_string(manifest_path(model_id)).ok()?;
    serde_json::from_str(&text).ok()
}

fn save_manifest(manifest: &ModelManifest) {
    if let Ok(json) = serde_json::to_string_pretty(manifest) {
        let _ = fs::write(manifest_path(&manifest.model_id), json);
    }
}

fn build_http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent("KehysRAW/0.1 (Windows; Tauri)")
        .connect_timeout(Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::limited(10))
        .http1_only()
        .build()
        .map_err(|e| format!("HTTP client init failed: {}", e))
}

fn extract_etag(headers: &reqwest::header::HeaderMap) -> String {
    headers
        .get("x-linked-etag")
        .or_else(|| headers.get(reqwest::header::ETAG))
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .trim_matches('"')
        .to_string()
}

pub fn model_registry() -> Vec<AiModelInfo> {
    let specs = vec![
        AiModelInfo {
            id: "scunet_psnr".to_string(),
            name: "SCUNet Real Denoise (Detail-Faithful)".to_string(),
            category: "denoise".to_string(),
            description: "Swin-Conv-UNet blind real-world photo denoiser (PSNR). Removes high-ISO luminance & chroma noise while preserving natural texture.".to_string(),
            license: "Apache-2.0".to_string(),
            size_mb: 72,
            installed: false,
            installed_at: None,
            update_available: false,
            files: vec![
                ModelFileSpec {
                    name: "scunet_color_real_psnr.onnx".to_string(),
                    url: "https://huggingface.co/Heliosoph/scunet-onnx/resolve/main/scunet_color_real_psnr.onnx".to_string(),
                },
                ModelFileSpec {
                    name: "scunet_color_real_psnr.onnx.data".to_string(),
                    url: "https://huggingface.co/Heliosoph/scunet-onnx/resolve/main/scunet_color_real_psnr.onnx.data".to_string(),
                },
            ],
        },
        AiModelInfo {
            id: "scunet_gan".to_string(),
            name: "SCUNet Real Denoise (Crisp / GAN)".to_string(),
            category: "denoise".to_string(),
            description: "Perceptual GAN-trained SCUNet denoiser for sharper micro-contrast on extreme high-ISO shots.".to_string(),
            license: "Apache-2.0".to_string(),
            size_mb: 72,
            installed: false,
            installed_at: None,
            update_available: false,
            files: vec![
                ModelFileSpec {
                    name: "scunet_color_real_gan.onnx".to_string(),
                    url: "https://huggingface.co/Heliosoph/scunet-onnx/resolve/main/scunet_color_real_gan.onnx".to_string(),
                },
                ModelFileSpec {
                    name: "scunet_color_real_gan.onnx.data".to_string(),
                    url: "https://huggingface.co/Heliosoph/scunet-onnx/resolve/main/scunet_color_real_gan.onnx.data".to_string(),
                },
            ],
        },
        AiModelInfo {
            id: "birefnet_lite".to_string(),
            name: "BiRefNet Lite (AI Subject & Background Mask)".to_string(),
            category: "mask_subject".to_string(),
            description: "High-resolution salient subject matting with fine hair, fur, and edge accuracy for one-click Subject & Background masks.".to_string(),
            license: "MIT".to_string(),
            size_mb: 224,
            installed: false,
            installed_at: None,
            update_available: false,
            files: vec![ModelFileSpec {
                name: "model.onnx".to_string(),
                url: "https://huggingface.co/onnx-community/BiRefNet_lite-ONNX/resolve/main/onnx/model.onnx".to_string(),
            }],
        },
        AiModelInfo {
            id: "segformer_ade".to_string(),
            name: "SegFormer-B2 (AI Sky, Water, Flora & Architecture)".to_string(),
            category: "mask_sky".to_string(),
            description: "ADE20K 150-class semantic scene segmentation powering one-click Sky, Water, Vegetation, Architecture, and Person masks.".to_string(),
            license: "NVIDIA Open / Apache-2.0".to_string(),
            size_mb: 105,
            installed: false,
            installed_at: None,
            update_available: false,
            files: vec![ModelFileSpec {
                name: "model.onnx".to_string(),
                url: "https://huggingface.co/Xenova/segformer-b2-finetuned-ade-512-512/resolve/main/onnx/model.onnx".to_string(),
            }],
        },
        AiModelInfo {
            id: "mobilesam".to_string(),
            name: "MobileSAM (AI Super Select Click-to-Mask)".to_string(),
            category: "mask_sam".to_string(),
            description: "Promptable TinyViT Segment Anything model. Click anywhere on the photo with +/- points to mask any object interactively.".to_string(),
            license: "MIT / Apache-2.0".to_string(),
            size_mb: 45,
            installed: false,
            installed_at: None,
            update_available: false,
            files: vec![
                ModelFileSpec {
                    name: "mobile_sam_image_encoder.onnx".to_string(),
                    url: "https://huggingface.co/Acly/MobileSAM/resolve/main/mobile_sam_image_encoder.onnx".to_string(),
                },
                ModelFileSpec {
                    name: "sam_mask_decoder_single.onnx".to_string(),
                    url: "https://huggingface.co/Acly/MobileSAM/resolve/main/sam_mask_decoder_single.onnx".to_string(),
                },
            ],
        },
    ];

    specs
        .into_iter()
        .map(|mut m| {
            let dir = model_dir(&m.id);
            m.installed = m.files.iter().all(|f| {
                let p = dir.join(&f.name);
                p.is_file() && fs::metadata(&p).map(|md| md.len() > 1024).unwrap_or(false)
            });
            if m.installed {
                if let Some(man) = load_manifest(&m.id) {
                    m.installed_at = Some(man.installed_at);
                }
            }
            m
        })
        .collect()
}

pub fn is_model_installed(model_id: &str) -> bool {
    model_registry()
        .into_iter()
        .find(|m| m.id == model_id)
        .map(|m| m.installed)
        .unwrap_or(false)
}

fn is_allowed_model_id(model_id: &str) -> bool {
    matches!(
        model_id,
        "scunet_psnr" | "scunet_gan" | "birefnet_lite" | "segformer_ade" | "mobilesam"
    )
}

pub fn delete_model(model_id: &str) -> Result<(), String> {
    if !is_allowed_model_id(model_id) {
        return Err(format!("Invalid model id: {}", model_id));
    }
    clear_onnx_session_cache();
    let dir = model_dir(model_id);
    if dir.exists() {
        fs::remove_dir_all(&dir).map_err(|e| format!("Failed to remove model: {}", e))?;
    }
    Ok(())
}

#[cfg(feature = "ai-onnx")]
pub fn build_ort_cpu_session(model_path: &std::path::Path) -> Result<ort::session::Session, String> {
    let t0 = Instant::now();
    let threads = std::thread::available_parallelism()
        .map(|n| (n.get() / 2).clamp(2, 16))
        .unwrap_or(4);
    set_last_op(&format!(
        "ONNX load (CPU {}t): {}",
        threads,
        model_path.file_name().and_then(|s| s.to_str()).unwrap_or("model")
    ));
    let session = ort::session::Session::builder()
        .map_err(|e| format!("ONNX CPU session builder error: {}", e))?
        .with_intra_threads(threads)
        .map_err(|e| format!("ONNX CPU thread config error: {}", e))?
        .commit_from_file(model_path)
        .map_err(|e| format!("Failed loading ONNX model {:?} on CPU: {}", model_path, e))?;
    log_info(&format!(
        "Loaded ONNX model {:?} on CPU ({} threads) in {:.2}s",
        model_path.file_name().unwrap_or_default(),
        threads,
        t0.elapsed().as_secs_f32()
    ));
    Ok(session)
}

/// Cross-platform ONNX Runtime session builder with mandatory GPU stability settings:
/// - Applies fixed `dim_overrides` before GPU EP registration (required by DirectML to avoid
///   0xc0000005 crashes on dynamic symbolic shapes such as SCUNet's batch/height/width).
/// - Disables memory pattern & parallel execution for DirectML per Microsoft ONNX Runtime docs.
/// - Respects the user's `aiBackend` preference ("auto" vs "cpu") and automatically falls back
///   to multi-threaded CPU if GPU initialization fails.
#[cfg(feature = "ai-onnx")]
pub fn build_ort_session_with_dims(
    model_path: &std::path::Path,
    dim_overrides: &[(&str, i64)],
    allow_gpu: bool,
) -> Result<(ort::session::Session, &'static str), String> {
    let mode = get_ai_backend();
    if mode == "cpu" || !allow_gpu {
        let sess = build_ort_cpu_session(model_path)?;
        return Ok((sess, "CPU"));
    }

    let t0 = Instant::now();
    let model_name = model_path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("model");

    #[cfg(target_os = "windows")]
    {
        set_last_op(&format!("ONNX load (DirectML): {}", model_name));
        let try_dml = (|| -> Result<ort::session::Session, String> {
            let mut builder = ort::session::Session::builder()
                .map_err(|e| format!("ONNX session builder error: {}", e))?
                .with_memory_pattern(false)
                .map_err(|e| format!("DirectML memory_pattern(false) error: {}", e))?
                .with_parallel_execution(false)
                .map_err(|e| format!("DirectML parallel_execution(false) error: {}", e))?;

            for &(sym, val) in dim_overrides {
                builder = builder
                    .with_dimension_override(sym, val)
                    .map_err(|e| format!("Dimension override {}={} error: {}", sym, val, e))?;
            }

            builder = builder
                .with_execution_providers([
                    ort::execution_providers::DirectMLExecutionProvider::default()
                        .with_device_id(0)
                        .build(),
                ])
                .map_err(|e| format!("DirectML EP config error: {}", e))?;

            builder
                .commit_from_file(model_path)
                .map_err(|e| format!("DirectML model load failed: {}", e))
        })();

        match try_dml {
            Ok(sess) => {
                log_info(&format!(
                    "Loaded ONNX model {} on DirectML GPU (dims={:?}) in {:.2}s",
                    model_name,
                    dim_overrides,
                    t0.elapsed().as_secs_f32()
                ));
                return Ok((sess, "DirectML GPU"));
            }
            Err(err) => {
                log_warn(&format!(
                    "DirectML load failed for {} ({}); falling back to CPU.",
                    model_name, err
                ));
                let sess = build_ort_cpu_session(model_path)?;
                return Ok((sess, "CPU (Fallback)"));
            }
        }
    }

    #[cfg(target_os = "macos")]
    {
        set_last_op(&format!("ONNX load (CoreML): {}", model_name));
        let try_coreml = (|| -> Result<ort::session::Session, String> {
            let mut builder = ort::session::Session::builder()
                .map_err(|e| format!("ONNX session builder error: {}", e))?;
            for &(sym, val) in dim_overrides {
                builder = builder
                    .with_dimension_override(sym, val)
                    .map_err(|e| format!("Dimension override {}={} error: {}", sym, val, e))?;
            }
            builder = builder
                .with_execution_providers([
                    ort::execution_providers::CoreMLExecutionProvider::default().build(),
                ])
                .map_err(|e| format!("CoreML EP config error: {}", e))?;
            builder
                .commit_from_file(model_path)
                .map_err(|e| format!("CoreML model load failed: {}", e))
        })();

        match try_coreml {
            Ok(sess) => {
                log_info(&format!(
                    "Loaded ONNX model {} on CoreML in {:.2}s",
                    model_name,
                    t0.elapsed().as_secs_f32()
                ));
                return Ok((sess, "CoreML"));
            }
            Err(err) => {
                log_warn(&format!(
                    "CoreML load failed for {} ({}); falling back to CPU.",
                    model_name, err
                ));
                let sess = build_ort_cpu_session(model_path)?;
                return Ok((sess, "CPU (Fallback)"));
            }
        }
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let sess = build_ort_cpu_session(model_path)?;
        Ok((sess, "CPU"))
    }
}

#[cfg(feature = "ai-onnx")]
pub fn build_ort_session(model_path: &std::path::Path) -> Result<ort::session::Session, String> {
    build_ort_session_with_dims(model_path, &[], true).map(|(s, _)| s)
}

/// Checks Hugging Face ETags (0-byte HEAD requests) for all installed models to detect upstream updates.
pub async fn check_model_updates() -> Result<HashMap<String, bool>, String> {
    let client = build_http_client()?;
    let registry = model_registry();
    let mut updates = HashMap::new();

    for m in registry {
        if !m.installed {
            updates.insert(m.id, false);
            continue;
        }
        let manifest = load_manifest(&m.id);
        let mut has_update = false;

        for f in &m.files {
            if let Ok(resp) = client.head(&f.url).send().await {
                if resp.status().is_success() {
                    let remote_etag = extract_etag(resp.headers());
                    if !remote_etag.is_empty() {
                        let local_etag = manifest
                            .as_ref()
                            .and_then(|man| man.files.get(&f.name))
                            .map(|fm| fm.etag.as_str())
                            .unwrap_or("");
                        if !local_etag.is_empty() && local_etag != remote_etag {
                            has_update = true;
                        }
                    }
                }
            }
        }
        updates.insert(m.id, has_update);
    }

    Ok(updates)
}

pub async fn download_model(app: AppHandle, model_id: String) -> Result<(), String> {
    DOWNLOAD_CANCEL.store(false, Ordering::SeqCst);

    let model = model_registry()
        .into_iter()
        .find(|m| m.id == model_id)
        .ok_or_else(|| format!("Unknown model id: {}", model_id))?;

    let dir = model_dir(&model.id);
    fs::create_dir_all(&dir).map_err(|e| format!("Cannot create model folder {:?}: {}", dir, e))?;

    let client = build_http_client()?;
    let file_count = model.files.len();
    let mut manifest = ModelManifest {
        model_id: model.id.clone(),
        installed_at: chrono::Local::now().format("%Y-%m-%d %H:%M").to_string(),
        files: HashMap::new(),
    };

    for (idx, file_spec) in model.files.iter().enumerate() {
        let dest = dir.join(&file_spec.name);
        let tmp = dir.join(format!("{}.part", file_spec.name));

        let _ = app.emit(
            "ai-model-download",
            ModelDownloadProgress {
                model_id: model.id.clone(),
                file_name: file_spec.name.clone(),
                file_index: idx + 1,
                file_count,
                downloaded_bytes: 0,
                total_bytes: 0,
                speed_mbps: 0.0,
                percent: 0.0,
                status: "downloading".to_string(),
                error: None,
            },
        );

        let resp = client.get(&file_spec.url).send().await.map_err(|e| {
            let err = format!("Network error connecting to Hugging Face: {}", e);
            let _ = app.emit(
                "ai-model-download",
                ModelDownloadProgress {
                    model_id: model.id.clone(),
                    file_name: file_spec.name.clone(),
                    file_index: idx + 1,
                    file_count,
                    downloaded_bytes: 0,
                    total_bytes: 0,
                    speed_mbps: 0.0,
                    percent: 0.0,
                    status: "error".to_string(),
                    error: Some(err.clone()),
                },
            );
            err
        })?;

        if !resp.status().is_success() {
            let err = format!(
                "Hugging Face returned HTTP {} for {}",
                resp.status(),
                file_spec.name
            );
            let _ = app.emit(
                "ai-model-download",
                ModelDownloadProgress {
                    model_id: model.id.clone(),
                    file_name: file_spec.name.clone(),
                    file_index: idx + 1,
                    file_count,
                    downloaded_bytes: 0,
                    total_bytes: 0,
                    speed_mbps: 0.0,
                    percent: 0.0,
                    status: "error".to_string(),
                    error: Some(err.clone()),
                },
            );
            return Err(err);
        }

        let etag = extract_etag(resp.headers());
        let total = resp.content_length().unwrap_or(0);
        let mut out = fs::File::create(&tmp)
            .map_err(|e| format!("Cannot create temp file {:?}: {}", tmp, e))?;
        let mut stream = resp.bytes_stream();
        let mut downloaded: u64 = 0;
        let mut hasher = <sha2::Sha256 as sha2::Digest>::new();
        let started = Instant::now();
        let mut last_emit = Instant::now() - Duration::from_secs(1);

        while let Some(chunk) = stream.next().await {
            if DOWNLOAD_CANCEL.load(Ordering::SeqCst) {
                drop(out);
                let _ = fs::remove_file(&tmp);
                let _ = app.emit(
                    "ai-model-download",
                    ModelDownloadProgress {
                        model_id: model.id.clone(),
                        file_name: file_spec.name.clone(),
                        file_index: idx + 1,
                        file_count,
                        downloaded_bytes: downloaded,
                        total_bytes: total,
                        speed_mbps: 0.0,
                        percent: 0.0,
                        status: "cancelled".to_string(),
                        error: None,
                    },
                );
                return Err("Download cancelled.".to_string());
            }

            let bytes = chunk.map_err(|e| {
                let err = format!("Download stream interrupted: {}", e);
                let _ = app.emit(
                    "ai-model-download",
                    ModelDownloadProgress {
                        model_id: model.id.clone(),
                        file_name: file_spec.name.clone(),
                        file_index: idx + 1,
                        file_count,
                        downloaded_bytes: downloaded,
                        total_bytes: total,
                        speed_mbps: 0.0,
                        percent: 0.0,
                        status: "error".to_string(),
                        error: Some(err.clone()),
                    },
                );
                err
            })?;

            sha2::Digest::update(&mut hasher, &bytes);
            out.write_all(&bytes)
                .map_err(|e| format!("Disk write failed: {}", e))?;
            downloaded += bytes.len() as u64;

            if last_emit.elapsed() >= Duration::from_millis(120) || downloaded == total {
                last_emit = Instant::now();
                let elapsed_s = started.elapsed().as_secs_f32().max(0.05);
                let speed_mbps = (downloaded as f32 / (1024.0 * 1024.0)) / elapsed_s;
                let pct = if total > 0 {
                    (downloaded as f32 / total as f32) * 100.0
                } else {
                    0.0
                };
                let _ = app.emit(
                    "ai-model-download",
                    ModelDownloadProgress {
                        model_id: model.id.clone(),
                        file_name: file_spec.name.clone(),
                        file_index: idx + 1,
                        file_count,
                        downloaded_bytes: downloaded,
                        total_bytes: total,
                        speed_mbps,
                        percent: pct,
                        status: "downloading".to_string(),
                        error: None,
                    },
                );
            }
        }

        out.flush().map_err(|e| e.to_string())?;
        drop(out);
        if dest.exists() {
            let _ = fs::remove_file(&dest);
        }
        fs::rename(&tmp, &dest).map_err(|e| format!("Failed finalizing model file: {}", e))?;

        let sha256 = hex::encode(sha2::Digest::finalize(hasher));
        manifest.files.insert(
            file_spec.name.clone(),
            InstalledFileMeta {
                etag,
                size_bytes: downloaded,
                sha256,
            },
        );
    }

    save_manifest(&manifest);
    clear_onnx_session_cache();

    let _ = app.emit(
        "ai-model-download",
        ModelDownloadProgress {
            model_id: model.id.clone(),
            file_name: "Complete".to_string(),
            file_index: file_count,
            file_count,
            downloaded_bytes: 0,
            total_bytes: 0,
            speed_mbps: 0.0,
            percent: 100.0,
            status: "done".to_string(),
            error: None,
        },
    );

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn test_hf_reqwest_public_access() {
        let client = build_http_client().expect("client build");
        for url in [
            "https://huggingface.co/Heliosoph/scunet-onnx/resolve/main/scunet_color_real_psnr.onnx",
            "https://huggingface.co/Acly/MobileSAM/resolve/main/mobile_sam_image_encoder.onnx",
        ] {
            let resp = client.get(url).send().await.expect("GET failed");
            assert!(resp.status().is_success(), "Expected 200 OK for {}", url);
            let etag = extract_etag(resp.headers());
            assert!(!etag.is_empty(), "Expected ETag header for {}", url);
        }
    }
}

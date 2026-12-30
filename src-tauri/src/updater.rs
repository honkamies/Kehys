use crate::logger::{log_info, log_warn};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::PathBuf;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

const REPO_LATEST_RELEASE_API: &str = "https://api.github.com/repos/honkamies/Kehys/releases/latest";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateInfo {
    pub current_version: String,
    pub latest_version: String,
    pub update_available: bool,
    pub release_name: String,
    pub release_notes: String,
    pub release_url: String,
    pub published_at: String,
    pub installer_name: Option<String>,
    pub installer_url: Option<String>,
    pub installer_size: u64,
    pub installer_sha256: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateDownloadProgress {
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub speed_mbps: f32,
    pub percent: f32,
    pub status: String, // "downloading" | "launching" | "done" | "error"
    pub error: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GhAsset {
    name: String,
    browser_download_url: String,
    size: u64,
    #[serde(default)]
    digest: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GhRelease {
    tag_name: String,
    name: Option<String>,
    body: Option<String>,
    html_url: String,
    published_at: Option<String>,
    #[serde(default)]
    assets: Vec<GhAsset>,
}

fn parse_semver(v: &str) -> (u64, u64, u64) {
    let trimmed = v.trim().trim_start_matches(['v', 'V']);
    let core = trimmed.split(['-', '+']).next().unwrap_or(trimmed);
    let mut parts = core.split('.');
    let major = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    let minor = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    let patch = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    (major, minor, patch)
}

pub fn is_newer_version(current: &str, latest: &str) -> bool {
    parse_semver(latest) > parse_semver(current)
}

fn pick_platform_asset(assets: &[GhAsset]) -> Option<&GhAsset> {
    #[cfg(target_os = "windows")]
    {
        assets
            .iter()
            .find(|a| a.name.to_lowercase().ends_with("-setup.exe"))
            .or_else(|| assets.iter().find(|a| a.name.to_lowercase().ends_with(".msi")))
    }

    #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
    {
        assets
            .iter()
            .find(|a| a.name.to_lowercase().contains("aarch64") && a.name.to_lowercase().ends_with(".dmg"))
            .or_else(|| assets.iter().find(|a| a.name.to_lowercase().ends_with(".dmg")))
    }

    #[cfg(all(target_os = "macos", target_arch = "x86_64"))]
    {
        assets
            .iter()
            .find(|a| a.name.to_lowercase().contains("x64") && a.name.to_lowercase().ends_with(".dmg"))
            .or_else(|| assets.iter().find(|a| a.name.to_lowercase().ends_with(".dmg")))
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        assets
            .iter()
            .find(|a| a.name.to_lowercase().ends_with(".appimage") || a.name.to_lowercase().ends_with(".deb"))
    }
}

fn build_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(format!("KehysRAW/{}", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(15))
        .redirect(reqwest::redirect::Policy::limited(10))
        .http1_only()
        .build()
        .map_err(|e| format!("HTTP client error: {}", e))
}

pub async fn check_app_update() -> Result<AppUpdateInfo, String> {
    let current = env!("CARGO_PKG_VERSION").to_string();
    let client = build_client()?;
    let resp = client
        .get(REPO_LATEST_RELEASE_API)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("Cannot reach GitHub Releases: {}", e))?;

    if !resp.status().is_success() {
        return Err(format!("GitHub API returned HTTP {}", resp.status()));
    }

    let body_text = resp
        .text()
        .await
        .map_err(|e| format!("Failed reading GitHub Release response: {}", e))?;
    let rel: GhRelease = serde_json::from_str(&body_text)
        .map_err(|e| format!("Invalid GitHub Release response: {}", e))?;

    let latest_clean = rel.tag_name.trim_start_matches(['v', 'V']).to_string();
    let update_available = is_newer_version(&current, &latest_clean);
    let chosen = pick_platform_asset(&rel.assets);

    log_info(&format!(
        "App update check: current=v{} latest=v{} update_available={}",
        current, latest_clean, update_available
    ));

    Ok(AppUpdateInfo {
        current_version: current,
        latest_version: latest_clean,
        update_available,
        release_name: rel.name.unwrap_or_else(|| rel.tag_name.clone()),
        release_notes: rel.body.unwrap_or_default(),
        release_url: rel.html_url,
        published_at: rel.published_at.unwrap_or_default(),
        installer_name: chosen.map(|a| a.name.clone()),
        installer_url: chosen.map(|a| a.browser_download_url.clone()),
        installer_size: chosen.map(|a| a.size).unwrap_or(0),
        installer_sha256: chosen
            .and_then(|a| a.digest.as_deref())
            .and_then(|d| d.strip_prefix("sha256:"))
            .map(|h| h.to_ascii_lowercase()),
    })
}

fn updates_cache_dir() -> PathBuf {
    let base = dirs::data_local_dir().unwrap_or_else(|| PathBuf::from("."));
    base.join("KehysRAW").join("updates")
}

fn is_allowed_installer_url(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    lower.starts_with("https://github.com/honkamies/kehys/releases/download/")
        || lower.starts_with("https://objects.githubusercontent.com/")
}

fn verify_installer_magic(path: &std::path::Path) -> Result<(), String> {
    use std::io::Read;
    let mut f = fs::File::open(path).map_err(|e| format!("Cannot verify installer: {}", e))?;
    let mut head = [0u8; 4];
    let n = f.read(&mut head).map_err(|e| format!("Cannot read installer header: {}", e))?;
    if n < 2 {
        return Err("Downloaded installer file is empty or truncated.".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        if head[0] != b'M' || head[1] != b'Z' {
            let _ = fs::remove_file(path);
            return Err("Downloaded file is not a valid Windows executable/installer.".to_string());
        }
    }
    let len = fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    if len < 512 * 1024 {
        let _ = fs::remove_file(path);
        return Err("Downloaded installer is unexpectedly small and was rejected.".to_string());
    }
    Ok(())
}

pub async fn download_and_launch_installer(
    app: AppHandle,
    _untrusted_url: String,
    _untrusted_file_name: String,
) -> Result<String, String> {
    // Never trust arbitrary URL/filename from WebView IPC — always re-resolve from official GitHub API
    let info = check_app_update().await?;
    let url = info
        .installer_url
        .ok_or_else(|| "No compatible installer found in the latest GitHub release.".to_string())?;
    let file_name = info
        .installer_name
        .ok_or_else(|| "Missing installer filename in release metadata.".to_string())?;

    if !is_allowed_installer_url(&url) {
        return Err("Refusing to download installer from an untrusted host.".to_string());
    }

    let safe_name: String = file_name
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '.' || *c == '_' || *c == '-' || *c == ' ')
        .collect();
    if safe_name.is_empty() || safe_name.contains("..") {
        return Err("Invalid installer filename.".to_string());
    }

    let dir = updates_cache_dir();
    fs::create_dir_all(&dir).map_err(|e| format!("Cannot create updates folder: {}", e))?;
    let dest = dir.join(&safe_name);
    let tmp = dir.join(format!("{}.part", safe_name));

    let _ = app.emit(
        "app-update-download",
        AppUpdateDownloadProgress {
            downloaded_bytes: 0,
            total_bytes: 0,
            speed_mbps: 0.0,
            percent: 0.0,
            status: "downloading".to_string(),
            error: None,
        },
    );

    let client = build_client()?;
    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("Download failed: {}", e))?;

    if !resp.status().is_success() {
        let err = format!("Download failed with HTTP {}", resp.status());
        let _ = app.emit(
            "app-update-download",
            AppUpdateDownloadProgress {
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

    let expected_sha256 = info.installer_sha256.clone();

    let total = resp.content_length().unwrap_or(0);
    let mut out = fs::File::create(&tmp).map_err(|e| format!("Cannot create file: {}", e))?;
    let mut stream = resp.bytes_stream();
    let mut downloaded: u64 = 0;
    let mut hasher = <sha2::Sha256 as sha2::Digest>::new();
    let started = Instant::now();
    let mut last_emit = Instant::now() - Duration::from_secs(1);

    while let Some(chunk) = stream.next().await {
        let bytes = chunk.map_err(|e| format!("Download interrupted: {}", e))?;
        sha2::Digest::update(&mut hasher, &bytes);
        out.write_all(&bytes)
            .map_err(|e| format!("Disk write failed: {}", e))?;
        downloaded += bytes.len() as u64;

        if last_emit.elapsed() >= Duration::from_millis(120) || downloaded == total {
            last_emit = Instant::now();
            let elapsed = started.elapsed().as_secs_f32().max(0.05);
            let speed_mbps = (downloaded as f32 / (1024.0 * 1024.0)) / elapsed;
            let percent = if total > 0 {
                (downloaded as f32 / total as f32) * 100.0
            } else {
                0.0
            };
            let _ = app.emit(
                "app-update-download",
                AppUpdateDownloadProgress {
                    downloaded_bytes: downloaded,
                    total_bytes: total,
                    speed_mbps,
                    percent,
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
    fs::rename(&tmp, &dest).map_err(|e| format!("Failed finalizing installer: {}", e))?;
    verify_installer_magic(&dest)?;
    let actual_sha256 = hex::encode(sha2::Digest::finalize(hasher));
    if let Some(expected) = expected_sha256 {
        if !expected.is_empty() && actual_sha256 != expected {
            let _ = fs::remove_file(&dest);
            return Err(format!(
                "Installer SHA-256 mismatch (expected {}, got {}). Download rejected for safety.",
                expected, actual_sha256
            ));
        }
        log_info(&format!("Installer SHA-256 verified: {}", actual_sha256));
    }

    let _ = app.emit(
        "app-update-download",
        AppUpdateDownloadProgress {
            downloaded_bytes: downloaded,
            total_bytes: total,
            speed_mbps: 0.0,
            percent: 100.0,
            status: "launching".to_string(),
            error: None,
        },
    );

    log_info(&format!("Launching downloaded installer: {:?}", dest));

    #[cfg(target_os = "windows")]
    {
        std::process::Command::new(&dest)
            .spawn()
            .map_err(|e| format!("Failed launching Windows installer: {}", e))?;
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&dest)
            .spawn()
            .map_err(|e| format!("Failed opening macOS DMG: {}", e))?;
    }

    #[cfg(target_os = "linux")]
    {
        let _ = std::process::Command::new("xdg-open").arg(&dir).spawn();
    }

    let _ = app.emit(
        "app-update-download",
        AppUpdateDownloadProgress {
            downloaded_bytes: downloaded,
            total_bytes: total,
            speed_mbps: 0.0,
            percent: 100.0,
            status: "done".to_string(),
            error: None,
        },
    );

    Ok(dest.to_string_lossy().to_string())
}

pub fn open_external_url(url: &str) -> Result<(), String> {
    if (!url.starts_with("https://") && !url.starts_with("http://") && !url.starts_with("mailto:"))
        || url.chars().any(|c| c.is_control() || matches!(c, '"' | '&' | '|' | ';' | '^' | '<' | '>' | '`'))
    {
        log_warn(&format!("Refusing to open unsafe URL: {}", url));
        return Err("Invalid or unsafe URL.".to_string());
    }
    #[cfg(target_os = "windows")]
    {
        // rundll32 avoids cmd.exe shell parsing completely (zero command-injection risk)
        std::process::Command::new("rundll32")
            .args(["url.dll,FileProtocolHandler", url])
            .spawn()
            .map_err(|e| format!("Failed opening browser: {}", e))?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(url)
            .spawn()
            .map_err(|e| format!("Failed opening browser: {}", e))?;
    }
    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(url)
            .spawn()
            .map_err(|e| format!("Failed opening browser: {}", e))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_semver_compare_handles_multidigit() {
        assert!(is_newer_version("0.2.9", "0.2.10"));
        assert!(is_newer_version("v0.2.9", "v0.2.10"));
        assert!(is_newer_version("0.2.10", "0.3.0"));
        assert!(is_newer_version("0.9.9", "1.0.0"));
        assert!(!is_newer_version("0.2.10", "0.2.9"));
        assert!(!is_newer_version("0.2.10", "0.2.10"));
    }

    #[test]
    fn test_installer_url_allowlist() {
        assert!(is_allowed_installer_url(
            "https://github.com/honkamies/Kehys/releases/download/v0.2.12/Kehys.RAW_0.2.12_x64-setup.exe"
        ));
        assert!(is_allowed_installer_url(
            "https://objects.githubusercontent.com/github-production-release-asset/abc"
        ));
        assert!(!is_allowed_installer_url("https://evil.example.com/payload.exe"));
        assert!(!is_allowed_installer_url("http://github.com/honkamies/Kehys/releases/download/v1/a.exe"));
    }
}

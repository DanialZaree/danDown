use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use dashmap::DashMap;
use futures_util::StreamExt;
use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::Manager;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio_util::sync::CancellationToken;

use crate::{
    aria2,
    client::sanitize_file_name,
    emitter::Emitter,
    file::File,
    manager::DownloadsManager,
    models::{NewDownload, UpdateChunk, UpdateDownload},
    registry::Registry,
    repository::{chunk::ChunkRepository, download::DownloadRepository, engine::EngineRepository},
};

const PROGRESS_TEMPLATE: &str = "download:DANDOWN_PROG|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s";
const PP_PROGRESS_TEMPLATE: &str = "postprocess:DANDOWN_PP|%(progress)j";
const FILE_PRINT_PREFIX: &str = "DANDOWN_FILE|";
const INFO_CACHE_MAX_AGE: Duration = Duration::from_secs(5 * 60);

#[derive(Debug, Clone, Serialize)]
pub struct YtdlpStatusInfo {
    pub available: bool,
    pub binary_path: Option<String>,
    pub version: Option<String>,
    pub ffmpeg_available: bool,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VideoFormatOption {
    pub format_id: String,
    pub label: String,
    pub ext: String,
    pub filesize: Option<u64>,
    pub is_audio_only: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VideoProbeInfo {
    pub title: String,
    pub uploader: Option<String>,
    pub duration: Option<f64>,
    pub thumbnail: Option<String>,
    pub webpage_url: String,
    pub resolved_cookies_source: Option<String>,
    pub resolved_extractor_args: Option<String>,
    pub ffmpeg_available: bool,
    pub formats: Vec<VideoFormatOption>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlaylistEntry {
    pub id: String,
    pub title: String,
    pub url: String,
    pub duration: Option<f64>,
    pub uploader: Option<String>,
    pub thumbnail: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlaylistProbeInfo {
    pub title: String,
    pub uploader: Option<String>,
    pub webpage_url: String,
    pub entries: Vec<PlaylistEntry>,
    pub resolved_cookies_source: Option<String>,
    pub ffmpeg_available: bool,
}

#[derive(Clone, Serialize)]
struct SpeedAndRemaining {
    speed: u64,
    remaining_time: u64,
}

static YTDLP_ACTIVE: Lazy<DashMap<i64, CancellationToken>> = Lazy::new(DashMap::new);
static YTDLP_PROGRESS: Lazy<DashMap<i64, (u64, u64)>> = Lazy::new(DashMap::new);
static YTDLP_SEMAPHORE: Lazy<Arc<tokio::sync::Semaphore>> =
    Lazy::new(|| Arc::new(tokio::sync::Semaphore::new(3)));

/// Returns `(downloaded_bytes, total_bytes)` pairs for all active `yt-dlp` downloads.
pub fn snapshot_active_progress() -> Vec<(u64, u64)> {
    YTDLP_PROGRESS.iter().map(|entry| *entry.value()).collect()
}

pub fn get_live_progress(download_id: i64) -> Option<(u64, u64)> {
    YTDLP_PROGRESS.get(&download_id).map(|entry| *entry.value())
}
static FFMPEG_INSTALL_LOCK: Lazy<tokio::sync::Mutex<()>> =
    Lazy::new(|| tokio::sync::Mutex::new(()));
static YTDLP_UPDATE_LOCK: Lazy<tokio::sync::Mutex<()>> = Lazy::new(|| tokio::sync::Mutex::new(()));
static LAST_YT_STRATEGY: Lazy<std::sync::RwLock<Option<(CookieArg, Option<String>)>>> =
    Lazy::new(|| std::sync::RwLock::new(None));

fn is_youtube_url(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    lower.contains("youtube.com") || lower.contains("youtu.be")
}

/// Returns `true` when `raw_url` points to a video/media page (YouTube, Instagram Reels/Posts,
/// TikTok, X/Twitter, Twitch, Vimeo, Reddit, Facebook, SoundCloud, Dailymotion, etc.) that
/// must be resolved through `yt-dlp` rather than downloaded as raw HTML via HTTP/aria2.
pub fn is_supported_video_site_url(raw_url: &str) -> bool {
    let Ok(parsed) = tauri_plugin_http::reqwest::Url::parse(raw_url.trim()) else {
        return false;
    };
    if !matches!(parsed.scheme(), "http" | "https") {
        return false;
    }
    let Some(host_raw) = parsed.host_str() else {
        return false;
    };
    let host = host_raw.to_ascii_lowercase();
    let path = parsed.path().to_ascii_lowercase();

    // Never treat direct downloadable file URLs on CDNs as webpage media links
    if let Some(ext) = Path::new(&path).extension().and_then(|e| e.to_str()) {
        if matches!(
            ext,
            "mp4"
                | "mkv"
                | "webm"
                | "mov"
                | "avi"
                | "mp3"
                | "m4a"
                | "flac"
                | "wav"
                | "ogg"
                | "m3u8"
                | "mpd"
                | "zip"
                | "rar"
                | "7z"
                | "tar"
                | "gz"
                | "iso"
                | "exe"
                | "msi"
                | "dmg"
                | "deb"
                | "rpm"
                | "pdf"
                | "png"
                | "jpg"
                | "jpeg"
                | "webp"
                | "gif"
        ) {
            return false;
        }
    }

    if host == "youtu.be" {
        return path.len() > 1;
    }
    if host == "youtube.com" || host.ends_with(".youtube.com") {
        return path.starts_with("/watch")
            || path.starts_with("/shorts/")
            || path.starts_with("/live/")
            || path.starts_with("/playlist")
            || path.starts_with("/embed/");
    }
    if host == "instagram.com" || host.ends_with(".instagram.com") {
        return path.starts_with("/reel/")
            || path.starts_with("/reels/")
            || path.starts_with("/p/")
            || path.starts_with("/tv/")
            || path.starts_with("/stories/");
    }
    if host == "tiktok.com" || host.ends_with(".tiktok.com") {
        return path.contains("/video/")
            || path.contains("/photo/")
            || host.starts_with("vm.")
            || host.starts_with("vt.");
    }
    if host == "x.com"
        || host.ends_with(".x.com")
        || host == "twitter.com"
        || host.ends_with(".twitter.com")
    {
        return path.contains("/status/") || path.contains("/i/broadcasts/");
    }
    if host == "vimeo.com" || host.ends_with(".vimeo.com") {
        return path
            .trim_start_matches('/')
            .split('/')
            .next()
            .is_some_and(|seg| !seg.is_empty() && seg.chars().all(|c| c.is_ascii_digit()));
    }
    if host == "twitch.tv" || host.ends_with(".twitch.tv") {
        return path.contains("/videos/") || path.contains("/clip/") || host.starts_with("clips.");
    }
    if host == "reddit.com" || host.ends_with(".reddit.com") || host == "v.redd.it" {
        return host == "v.redd.it" || path.contains("/comments/");
    }
    if host == "facebook.com" || host.ends_with(".facebook.com") || host == "fb.watch" {
        return host == "fb.watch"
            || path.starts_with("/watch")
            || path.contains("/reel/")
            || path.contains("/videos/")
            || path.starts_with("/share/v/")
            || path.starts_with("/share/r/");
    }
    if host == "dailymotion.com" || host.ends_with(".dailymotion.com") || host == "dai.ly" {
        return host == "dai.ly" || path.starts_with("/video/");
    }
    if host == "soundcloud.com" || host.ends_with(".soundcloud.com") {
        return path.split('/').filter(|s| !s.is_empty()).count() >= 2;
    }
    if host == "rumble.com" || host.ends_with(".rumble.com") {
        return path.starts_with("/v");
    }
    if host == "bilibili.com" || host.ends_with(".bilibili.com") {
        return path.starts_with("/video/");
    }
    false
}

pub fn is_playlist_url(raw_url: &str) -> bool {
    let Ok(parsed) = tauri_plugin_http::reqwest::Url::parse(raw_url.trim()) else {
        return false;
    };
    let Some(host_raw) = parsed.host_str() else {
        return false;
    };
    let host = host_raw.to_ascii_lowercase();
    let path = parsed.path().to_ascii_lowercase();
    if host == "youtube.com" || host.ends_with(".youtube.com") || host == "youtu.be" {
        if path.starts_with("/playlist") {
            return true;
        }
        return parsed
            .query_pairs()
            .any(|(k, v)| k == "list" && !v.trim().is_empty());
    }
    if host == "soundcloud.com" || host.ends_with(".soundcloud.com") {
        return path.contains("/sets/");
    }
    false
}

fn kill_process_tree(pid: Option<u32>) {
    let Some(pid) = pid else {
        return;
    };
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let _ = std::process::Command::new("taskkill")
            .args(["/F", "/T", "/PID", &pid.to_string()])
            .creation_flags(CREATE_NO_WINDOW)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = std::process::Command::new("kill")
            .args(["-TERM", &pid.to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
}

fn cleanup_zero_byte_partials(parent: &Path, safe_stem: &str) {
    let Ok(entries) = std::fs::read_dir(parent) else {
        return;
    };
    let mut has_non_empty_part = false;
    let mut paths = Vec::new();
    for entry in entries.flatten() {
        let p = entry.path();
        let Some(name) = p.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if !name.starts_with(safe_stem) {
            continue;
        }
        if name.ends_with(".part") || name.contains(".part-Frag") {
            let len = entry.metadata().map(|m| m.len()).unwrap_or(0);
            if len > 0 {
                has_non_empty_part = true;
            }
            paths.push((p, true, len));
        } else if name.ends_with(".ytdl") {
            paths.push((p, false, 0));
        }
    }
    for (p, is_part, len) in paths {
        if (is_part && len == 0) || (!is_part && !has_non_empty_part) {
            let _ = std::fs::remove_file(p);
        }
    }
}

pub fn find_ytdlp_binary(custom_path: Option<&str>) -> Option<PathBuf> {
    if let Some(custom) = custom_path.map(str::trim).filter(|s| !s.is_empty()) {
        let p = PathBuf::from(custom);
        let valid_name = p
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.to_ascii_lowercase().starts_with("yt-dlp"));
        if valid_name && p.is_file() {
            return Some(p);
        }
    }

    let bin_name = if cfg!(windows) {
        "yt-dlp.exe"
    } else {
        "yt-dlp"
    };

    if let Some(dir) = app_bin_dir() {
        let managed = dir.join(bin_name);
        if managed.is_file() {
            return Some(managed);
        }
    }

    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let adjacent = dir.join(bin_name);
            if adjacent.is_file() {
                return Some(adjacent);
            }
            if cfg!(windows) {
                let sidecar = dir.join("yt-dlp-x86_64-pc-windows-msvc.exe");
                if sidecar.is_file() {
                    return Some(sidecar);
                }
            } else if let Ok(entries) = std::fs::read_dir(dir) {
                for entry in entries.flatten() {
                    let p = entry.path();
                    if p.is_file()
                        && p.file_name()
                            .and_then(|n| n.to_str())
                            .is_some_and(|n| n.starts_with("yt-dlp"))
                    {
                        return Some(p);
                    }
                }
            }
        }
    }

    if let Ok(cwd) = std::env::current_dir() {
        for base in [cwd.join("binaries"), cwd.join("src-tauri").join("binaries")] {
            if cfg!(windows) {
                let dev_win = base.join("yt-dlp-x86_64-pc-windows-msvc.exe");
                if dev_win.is_file() {
                    return Some(dev_win);
                }
            }
            if let Ok(entries) = std::fs::read_dir(&base) {
                for entry in entries.flatten() {
                    let p = entry.path();
                    if p.is_file()
                        && p.file_name()
                            .and_then(|n| n.to_str())
                            .is_some_and(|n| n.starts_with("yt-dlp"))
                    {
                        return Some(p);
                    }
                }
            }
        }
    }

    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let candidate = dir.join(bin_name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let mut fallback_dirs = vec![
            PathBuf::from("/opt/homebrew/bin"),
            PathBuf::from("/usr/local/bin"),
            PathBuf::from("/usr/bin"),
        ];
        if let Some(home) = std::env::var_os("HOME") {
            fallback_dirs.push(PathBuf::from(home).join(".local").join("bin"));
        }
        for dir in fallback_dirs {
            let candidate = dir.join(bin_name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    None
}

fn configure_no_window(cmd: &mut Command) {
    cmd.env("PYTHONUTF8", "1");
    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
}

/// Discovers a usable JavaScript runtime (`node`, `bun`, `deno`) and clears yt-dlp's
/// default runtime list so an older unsupported binary (such as Deno 2.1) cannot shadow Node.
fn collect_js_runtime_args() -> Vec<String> {
    let defs: &[(&str, &str)] = if cfg!(windows) {
        &[
            ("node", "node.exe"),
            ("bun", "bun.exe"),
            ("deno", "deno.exe"),
        ]
    } else {
        &[("node", "node"), ("bun", "bun"), ("deno", "deno")]
    };

    let mut search_dirs: Vec<PathBuf> = Vec::new();
    if let Some(path_var) = std::env::var_os("PATH") {
        search_dirs.extend(std::env::split_paths(&path_var));
    }

    #[cfg(target_os = "windows")]
    {
        search_dirs.push(PathBuf::from(r"C:\Program Files\nodejs"));
        search_dirs.push(PathBuf::from(r"C:\Program Files (x86)\nodejs"));
        if let Ok(profile) = std::env::var("USERPROFILE") {
            let prof = PathBuf::from(profile);
            search_dirs.push(prof.join(".bun").join("bin"));
            search_dirs.push(prof.join(".deno").join("bin"));
        }
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            let loc = PathBuf::from(local);
            search_dirs.push(loc.join("Programs").join("nodejs"));
            search_dirs.push(loc.join("fnm_multishells"));
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        search_dirs.push(PathBuf::from("/opt/homebrew/bin"));
        search_dirs.push(PathBuf::from("/usr/local/bin"));
        search_dirs.push(PathBuf::from("/usr/bin"));
        if let Ok(home) = std::env::var("HOME") {
            let h = PathBuf::from(home);
            search_dirs.push(h.join(".bun").join("bin"));
            search_dirs.push(h.join(".deno").join("bin"));
        }
    }

    for &(runtime, bin) in defs {
        for dir in &search_dirs {
            let candidate = dir.join(bin);
            if candidate.is_file() {
                let clean = candidate
                    .to_string_lossy()
                    .trim_start_matches(r"\\?\")
                    .to_string();
                return vec![
                    "--no-js-runtimes".to_string(),
                    "--js-runtimes".to_string(),
                    format!("{runtime}:{clean}"),
                ];
            }
        }
    }

    Vec::new()
}

fn has_firefox_profile() -> bool {
    #[cfg(target_os = "windows")]
    {
        return std::env::var("APPDATA")
            .ok()
            .map(|p| {
                PathBuf::from(p)
                    .join("Mozilla")
                    .join("Firefox")
                    .join("Profiles")
                    .is_dir()
            })
            .unwrap_or(false);
    }
    #[cfg(target_os = "macos")]
    {
        return std::env::var("HOME")
            .ok()
            .map(|p| {
                PathBuf::from(p)
                    .join("Library")
                    .join("Application Support")
                    .join("Firefox")
                    .join("Profiles")
                    .is_dir()
            })
            .unwrap_or(false);
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::env::var("HOME")
            .ok()
            .map(|p| PathBuf::from(p).join(".mozilla").join("firefox").is_dir())
            .unwrap_or(false)
    }
}

fn app_bin_dir() -> Option<PathBuf> {
    Registry::get_state()
        .app_handle
        .path()
        .app_local_data_dir()
        .ok()
        .map(|d| d.join("bin"))
}

fn find_ffmpeg_dir() -> Option<PathBuf> {
    let bin_name = if cfg!(windows) {
        "ffmpeg.exe"
    } else {
        "ffmpeg"
    };

    if let Some(dir) = app_bin_dir() {
        if dir.join(bin_name).is_file() {
            return Some(dir);
        }
    }

    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            if dir.join(bin_name).is_file() {
                return Some(dir.to_path_buf());
            }
        }
    }

    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            if dir.join(bin_name).is_file() {
                return Some(dir);
            }
        }
    }

    let mut extras = Vec::new();
    #[cfg(target_os = "windows")]
    {
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            let loc = PathBuf::from(local);
            extras.push(loc.join("Microsoft").join("WinGet").join("Links"));
            extras.push(loc.join("Programs").join("ffmpeg").join("bin"));
        }
        if let Ok(profile) = std::env::var("USERPROFILE") {
            extras.push(PathBuf::from(profile).join("scoop").join("shims"));
        }
        extras.push(PathBuf::from(r"C:\ProgramData\chocolatey\bin"));
        extras.push(PathBuf::from(r"C:\ffmpeg\bin"));
    }
    #[cfg(not(target_os = "windows"))]
    {
        extras.push(PathBuf::from("/opt/homebrew/bin"));
        extras.push(PathBuf::from("/usr/local/bin"));
        extras.push(PathBuf::from("/usr/bin"));
    }

    extras.into_iter().find(|dir| dir.join(bin_name).is_file())
}

fn has_ffmpeg() -> bool {
    find_ffmpeg_dir().is_some()
}

pub async fn install_ffmpeg() -> Result<String, String> {
    let _guard = FFMPEG_INSTALL_LOCK.lock().await;
    if let Some(dir) = find_ffmpeg_dir() {
        return Ok(dir.to_string_lossy().into_owned());
    }

    let bin_dir = app_bin_dir().ok_or_else(|| "Could not resolve app data folder".to_string())?;
    tokio::fs::create_dir_all(&bin_dir)
        .await
        .map_err(|e| format!("Failed to create bin folder: {e}"))?;

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;

        let url = "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip";
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(300))
            .user_agent("danDown/0.1")
            .build()
            .map_err(|e| e.to_string())?;

        let resp = client
            .get(url)
            .send()
            .await
            .map_err(|e| format!("Failed to download FFmpeg: {e}"))?;
        if !resp.status().is_success() {
            return Err(format!("FFmpeg download returned HTTP {}", resp.status()));
        }

        let tmp_root = std::env::temp_dir().join("dandown_ffmpeg_install");
        let _ = tokio::fs::remove_dir_all(&tmp_root).await;
        tokio::fs::create_dir_all(&tmp_root)
            .await
            .map_err(|e| e.to_string())?;

        let zip_path = tmp_root.join("ffmpeg.zip");
        let extract_dir = tmp_root.join("extracted");
        let target_exe = bin_dir.join("ffmpeg.exe");
        let target_probe = bin_dir.join("ffprobe.exe");

        let mut file = tokio::fs::File::create(&zip_path)
            .await
            .map_err(|e| format!("Failed to create temp zip: {e}"))?;
        let mut stream = resp.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let bytes = chunk.map_err(|e| format!("Failed while downloading FFmpeg: {e}"))?;
            file.write_all(&bytes)
                .await
                .map_err(|e| format!("Failed writing FFmpeg archive: {e}"))?;
        }
        file.flush().await.map_err(|e| e.to_string())?;
        drop(file);

        let zip_str = zip_path
            .to_string_lossy()
            .trim_start_matches(r"\\?\")
            .to_string();
        let ext_str = extract_dir
            .to_string_lossy()
            .trim_start_matches(r"\\?\")
            .to_string();
        let dst_str = target_exe
            .to_string_lossy()
            .trim_start_matches(r"\\?\")
            .to_string();
        let probe_str = target_probe
            .to_string_lossy()
            .trim_start_matches(r"\\?\")
            .to_string();

        let status = tokio::task::spawn_blocking(move || {
            std::process::Command::new("powershell")
                .args([
                    "-NoProfile",
                    "-NonInteractive",
                    "-WindowStyle",
                    "Hidden",
                    "-Command",
                    "Expand-Archive -Path $env:DD_ZIP -DestinationPath $env:DD_EXT -Force; $exe = Get-ChildItem -Recurse -File -Path $env:DD_EXT -Filter 'ffmpeg.exe' | Select-Object -First 1; if (-not $exe) { exit 2 }; Copy-Item -Path $exe.FullName -Destination $env:DD_DST -Force; $probe = Get-ChildItem -Recurse -File -Path $env:DD_EXT -Filter 'ffprobe.exe' | Select-Object -First 1; if ($probe) { Copy-Item -Path $probe.FullName -Destination $env:DD_PROBE -Force }",
                ])
                .env("DD_ZIP", &zip_str)
                .env("DD_EXT", &ext_str)
                .env("DD_DST", &dst_str)
                .env("DD_PROBE", &probe_str)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .creation_flags(CREATE_NO_WINDOW)
                .status()
        })
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("Failed to extract FFmpeg: {e}"))?;

        let _ = tokio::fs::remove_dir_all(&tmp_root).await;

        if !status.success() || !target_exe.is_file() {
            return Err("Could not extract ffmpeg.exe from archive".to_string());
        }

        return Ok(target_exe.to_string_lossy().into_owned());
    }

    #[cfg(target_os = "macos")]
    {
        let brew_bins = ["/opt/homebrew/bin/brew", "/usr/local/bin/brew", "brew"];
        for brew_cmd in brew_bins {
            let Ok(status) = Command::new(brew_cmd)
                .args(["install", "ffmpeg"])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .await
            else {
                continue;
            };
            if status.success() {
                if let Some(dir) = find_ffmpeg_dir() {
                    return Ok(dir.to_string_lossy().into_owned());
                }
            }
        }
        return Err("Install FFmpeg via Homebrew (`brew install ffmpeg`)".to_string());
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Err(
            "Install ffmpeg using your Linux package manager (e.g. `sudo apt install ffmpeg`)."
                .to_string(),
        )
    }
}

fn info_cache_dir() -> PathBuf {
    std::env::temp_dir().join("dandown_info_cache")
}

fn info_cache_path(url: &str) -> PathBuf {
    let hex = blake3::hash(url.trim().as_bytes()).to_hex().to_string();
    info_cache_dir().join(format!("{}.info.json", &hex[..32]))
}

fn save_info_cache(url: &str, webpage_url: &str, raw: &[u8]) {
    if raw.is_empty() {
        return;
    }
    let dir = info_cache_dir();
    if std::fs::create_dir_all(&dir).is_err() {
        return;
    }
    let mut keys = vec![url.trim()];
    let clean_page = webpage_url.trim();
    if !clean_page.is_empty() && clean_page != url.trim() {
        keys.push(clean_page);
    }
    for key in keys {
        let path = info_cache_path(key);
        let _ = std::fs::write(path, raw);
    }
}

fn fresh_info_cache(url: &str) -> Option<PathBuf> {
    let path = info_cache_path(url);
    let meta = std::fs::metadata(&path).ok()?;
    let modified = meta.modified().ok()?;
    let age = SystemTime::now().duration_since(modified).ok()?;
    if age <= INFO_CACHE_MAX_AGE {
        Some(path)
    } else {
        let _ = std::fs::remove_file(&path);
        None
    }
}

fn clear_info_cache(url: &str) {
    let _ = std::fs::remove_file(info_cache_path(url));
}

pub async fn check_status(custom_path: Option<String>) -> YtdlpStatusInfo {
    let ffmpeg_available = has_ffmpeg();
    let Some(binary) = find_ytdlp_binary(custom_path.as_deref()) else {
        return YtdlpStatusInfo {
            available: false,
            binary_path: None,
            version: None,
            ffmpeg_available,
            message: "Bundled yt-dlp binary missing".to_string(),
        };
    };

    let mut cmd = Command::new(&binary);
    cmd.arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    configure_no_window(&mut cmd);

    let version = cmd
        .output()
        .await
        .ok()
        .and_then(|out| String::from_utf8(out.stdout).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    YtdlpStatusInfo {
        available: true,
        binary_path: Some(binary.to_string_lossy().into_owned()),
        version,
        ffmpeg_available,
        message: "Built-in yt-dlp ready".to_string(),
    }
}

pub async fn update_ytdlp() -> Result<YtdlpStatusInfo, String> {
    let _guard = YTDLP_UPDATE_LOCK.lock().await;

    let asset_name = if cfg!(target_os = "windows") {
        "yt-dlp.exe"
    } else if cfg!(target_os = "macos") {
        "yt-dlp_macos"
    } else {
        "yt-dlp"
    };
    let target_name = if cfg!(windows) {
        "yt-dlp.exe"
    } else {
        "yt-dlp"
    };

    let bin_dir =
        app_bin_dir().ok_or_else(|| "Could not determine app data bin directory".to_string())?;
    tokio::fs::create_dir_all(&bin_dir)
        .await
        .map_err(|e| format!("Failed creating bin directory: {e}"))?;

    let client = tauri_plugin_http::reqwest::Client::builder()
        .timeout(Duration::from_secs(180))
        .user_agent("danDown/1.0")
        .build()
        .map_err(|e| e.to_string())?;

    let sums_url = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/SHA2-256SUMS";
    let sums_text = client
        .get(sums_url)
        .send()
        .await
        .map_err(|e| format!("Failed fetching yt-dlp checksums: {e}"))?
        .error_for_status()
        .map_err(|e| format!("yt-dlp checksums HTTP error: {e}"))?
        .text()
        .await
        .map_err(|e| format!("Failed reading yt-dlp checksums: {e}"))?;

    let expected_sha = sums_text
        .lines()
        .find_map(|line| {
            let mut parts = line.split_whitespace();
            let hash = parts.next()?;
            let name = parts.next()?.trim_start_matches('*');
            (name == asset_name && hash.len() == 64).then(|| hash.to_ascii_lowercase())
        })
        .ok_or_else(|| format!("SHA-256 entry for {asset_name} not found in SHA2-256SUMS"))?;

    let bin_url = format!("https://github.com/yt-dlp/yt-dlp/releases/latest/download/{asset_name}");
    let resp = client
        .get(&bin_url)
        .send()
        .await
        .map_err(|e| format!("Failed downloading yt-dlp: {e}"))?
        .error_for_status()
        .map_err(|e| format!("yt-dlp download HTTP error: {e}"))?;

    let mut bytes = Vec::new();
    let mut stream = resp.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let data = chunk.map_err(|e| format!("Stream read failed during yt-dlp update: {e}"))?;
        bytes.extend_from_slice(&data);
    }

    if bytes.is_empty() {
        return Err("Downloaded yt-dlp binary was empty".to_string());
    }

    let actual_sha = crate::checksum::sha256_bytes_hex(&bytes);
    if actual_sha != expected_sha {
        return Err(format!(
            "yt-dlp SHA-256 mismatch (expected {expected_sha}, got {actual_sha})"
        ));
    }

    let target_path = bin_dir.join(target_name);
    let tmp_path = bin_dir.join(format!("{target_name}.tmp"));
    tokio::fs::write(&tmp_path, &bytes)
        .await
        .map_err(|e| format!("Failed writing updated yt-dlp binary: {e}"))?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp_path, std::fs::Permissions::from_mode(0o755));
    }

    if target_path.exists() {
        let _ = tokio::fs::remove_file(&target_path).await;
    }
    tokio::fs::rename(&tmp_path, &target_path)
        .await
        .map_err(|e| format!("Failed replacing yt-dlp binary: {e}"))?;

    Ok(check_status(None).await)
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum CookieArg {
    None,
    File(String),
    Browser(String),
}

impl CookieArg {
    fn apply(&self, cmd: &mut Command) {
        match self {
            CookieArg::None => {}
            CookieArg::File(path) => {
                cmd.args(["--cookies", path]);
            }
            CookieArg::Browser(browser) => {
                cmd.args(["--cookies-from-browser", browser]);
            }
        }
    }

    fn is_none(&self) -> bool {
        matches!(self, CookieArg::None)
    }

    fn to_spec(&self) -> String {
        match self {
            CookieArg::None => "none".to_string(),
            CookieArg::File(p) => format!("file:{p}"),
            CookieArg::Browser(b) => format!("browser:{b}"),
        }
    }

    fn from_spec(spec: &str) -> Self {
        if let Some(p) = spec.strip_prefix("file:") {
            if Path::new(p).is_file() {
                return CookieArg::File(p.to_string());
            }
        } else if let Some(b) = spec.strip_prefix("browser:") {
            if !b.is_empty() {
                return CookieArg::Browser(b.to_string());
            }
        }
        CookieArg::None
    }
}

fn write_extension_cookies_temp_file() -> Option<String> {
    let raw = crate::bridge::get_extension_netscape_cookies();
    if raw.trim().is_empty() {
        return None;
    }
    let temp_path = std::env::temp_dir().join("dandown_ext_cookies.txt");
    std::fs::write(&temp_path, raw.as_bytes()).ok()?;
    Some(temp_path.to_string_lossy().into_owned())
}

fn resolve_explicit_cookie_arg(
    cookies_browser: Option<&str>,
    cookies_file: Option<&str>,
) -> CookieArg {
    if let Some(f) = cookies_file.map(str::trim).filter(|s| !s.is_empty()) {
        if Path::new(f).is_file() {
            return CookieArg::File(f.to_string());
        }
    }
    let browser = cookies_browser.map(str::trim).unwrap_or("auto");
    match browser.to_ascii_lowercase().as_str() {
        "" | "auto" => write_extension_cookies_temp_file()
            .map(CookieArg::File)
            .unwrap_or(CookieArg::None),
        "none" | "file" => CookieArg::None,
        other => CookieArg::Browser(other.to_string()),
    }
}

fn is_terminal_error(stderr_lower: &str) -> bool {
    const TERMINAL: &[&str] = &[
        "video unavailable",
        "this video is not available",
        "video has been removed",
        "has been removed by the uploader",
        "this video is private",
        "video is private",
        "unsupported url",
        "is not a valid url",
        "http error 404",
        "http error 410",
    ];
    TERMINAL.iter().any(|p| stderr_lower.contains(p))
}

fn is_rejected_youtube_session(stderr_lower: &str) -> bool {
    stderr_lower.contains("the page needs to be reloaded")
        || stderr_lower.contains("cookies are no longer valid")
        || stderr_lower.contains("requested format is not available")
}

fn last_error_line(raw: &str) -> String {
    if let Some(line) = raw.lines().rev().map(str::trim).find(|l| {
        let lower = l.to_ascii_lowercase();
        lower.starts_with("error:") || lower.starts_with("error ")
    }) {
        return line
            .strip_prefix("ERROR: ")
            .or_else(|| line.strip_prefix("ERROR:"))
            .unwrap_or(line)
            .trim()
            .to_string();
    }
    raw.trim().to_string()
}

fn format_probe_error(raw: &str) -> String {
    let lower = raw.to_ascii_lowercase();
    if lower.contains("dpapi")
        || lower.contains("could not copy chrome cookie database")
        || lower.contains("permissionerror")
    {
        return "Chrome/Edge locks cookies while open on Windows. Switch cookies to Auto (or None / Firefox), or use the danDown browser extension."
            .to_string();
    }
    if lower.contains("sign in to confirm")
        || lower.contains("not a bot")
        || lower.contains("login_required")
    {
        return "YouTube blocked unauthenticated access on this VPN/IP. Load the danDown extension in Chrome (Settings → Open Extension Folder) while signed into YouTube, sign into YouTube in Firefox, or select a cookies.txt file."
            .to_string();
    }
    if lower.contains("http error 429") {
        return "Too many requests (HTTP 429). Wait a moment or add browser cookies and retry."
            .to_string();
    }
    if lower.contains("http error 403") || lower.contains("forbidden") {
        return "Access denied (HTTP 403). Add signed-in browser cookies or retry.".to_string();
    }
    if lower.contains("video unavailable")
        || lower.contains("video is private")
        || lower.contains("has been removed")
    {
        return "This video is private or unavailable.".to_string();
    }
    let clean = last_error_line(raw);
    if clean.is_empty() {
        "yt-dlp failed to inspect video URL".to_string()
    } else {
        clean
    }
}

pub async fn probe_formats(
    url: String,
    custom_path: Option<String>,
    cookies_browser: Option<String>,
    cookies_file: Option<String>,
) -> Result<VideoProbeInfo, String> {
    let binary = find_ytdlp_binary(custom_path.as_deref())
        .ok_or_else(|| "Bundled yt-dlp binary not found.".to_string())?;

    let js_args = collect_js_runtime_args();
    let ffmpeg_dir = find_ffmpeg_dir();
    let is_yt = is_youtube_url(&url);
    let is_auto_mode = cookies_file
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .is_none()
        && matches!(
            cookies_browser
                .as_deref()
                .map(str::trim)
                .unwrap_or("auto")
                .to_ascii_lowercase()
                .as_str(),
            "" | "auto"
        );

    let candidates: Vec<CookieArg> = if let Some(f) = cookies_file
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && Path::new(s).is_file())
    {
        vec![CookieArg::File(f.to_string())]
    } else {
        let mode = cookies_browser
            .as_deref()
            .map(str::trim)
            .unwrap_or("auto")
            .to_ascii_lowercase();
        match mode.as_str() {
            "" | "auto" => {
                let mut list = Vec::new();
                if let Some(ext_path) = write_extension_cookies_temp_file() {
                    list.push(CookieArg::File(ext_path));
                }
                list.push(CookieArg::None);
                if has_firefox_profile() {
                    list.push(CookieArg::Browser("firefox".to_string()));
                }
                list
            }
            "none" | "file" => vec![CookieArg::None],
            specific => vec![CookieArg::Browser(specific.to_string())],
        }
    };

    let mut attempts: Vec<(CookieArg, Option<String>)> = Vec::new();
    let mut push_attempt = |c: CookieArg, ea: Option<String>| {
        if !attempts.iter().any(|(ec, eea)| ec == &c && eea == &ea) {
            attempts.push((c, ea));
        }
    };

    if is_yt && is_auto_mode {
        if let Ok(guard) = LAST_YT_STRATEGY.read() {
            if let Some((ref cached_c, ref cached_ea)) = *guard {
                let still_valid = match cached_c {
                    CookieArg::File(p) => Path::new(p).is_file(),
                    _ => true,
                };
                if still_valid {
                    push_attempt(cached_c.clone(), cached_ea.clone());
                }
            }
        }
    }

    for candidate in &candidates {
        let profiles: &[Option<&str>] = if is_yt && candidate.is_none() {
            &[
                Some("youtube:player_client=web_safari"),
                Some("youtube:player_client=web_safari,mweb"),
                Some("youtube:player_client=android_vr"),
                Some("youtube:player_client=tv_embedded,web_embedded"),
                None,
            ]
        } else if is_yt {
            &[
                Some("youtube:player_client=web_safari,mweb"),
                Some("youtube:player_client=web_safari"),
                Some("youtube:player_client=tv,mweb"),
                None,
            ]
        } else {
            &[None]
        };
        for ea in profiles {
            push_attempt(candidate.clone(), ea.map(str::to_string));
        }
    }

    let has_cookie_backup = candidates.iter().any(|c| !c.is_none());
    let mut chosen_cookie = CookieArg::None;
    let mut chosen_extractor_args: Option<String> = None;
    let mut parsed_stdout: Option<Vec<u8>> = None;
    let mut parsed_json: Option<Value> = None;
    let mut last_err = String::new();
    let mut unauth_bot_blocks: usize = 0;
    let mut cookies_rejected = false;

    for (candidate, extractor_args) in attempts {
        if cookies_rejected && !candidate.is_none() {
            continue;
        }
        if candidate.is_none() && has_cookie_backup && !cookies_rejected && unauth_bot_blocks >= 3 {
            continue;
        }

        let mut cmd = Command::new(&binary);
        cmd.args([
            "--ignore-config",
            "--encoding",
            "utf-8",
            "--dump-single-json",
            "--no-playlist",
            "--no-warnings",
            "--socket-timeout",
            "8",
            "--retries",
            "1",
            "--extractor-retries",
            "1",
            "--retry-sleep",
            "1",
            "--skip-download",
        ]);
        cmd.args(&js_args);
        if let Some(ref ea) = extractor_args {
            cmd.args(["--extractor-args", ea]);
        }
        candidate.apply(&mut cmd);
        cmd.arg(url.trim())
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        configure_no_window(&mut cmd);

        let output = match tokio::time::timeout(Duration::from_secs(20), cmd.output()).await {
            Ok(Ok(out)) => out,
            Ok(Err(e)) => return Err(format!("Failed to run yt-dlp: {e}")),
            Err(_) => {
                last_err = "Timed out while inspecting video formats".to_string();
                continue;
            }
        };

        if output.status.success() {
            let json: Value = serde_json::from_slice(&output.stdout)
                .map_err(|e| format!("Failed to parse yt-dlp metadata: {e}"))?;
            let has_playable = json
                .get("formats")
                .and_then(Value::as_array)
                .is_some_and(|a| !a.is_empty())
                || json.get("url").is_some();
            if !has_playable {
                last_err = "No downloadable streams returned by client profile".to_string();
                continue;
            }
            parsed_stdout = Some(output.stdout);
            parsed_json = Some(json);
            chosen_cookie = candidate;
            chosen_extractor_args = extractor_args;
            break;
        }

        let err_txt = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let lower = err_txt.to_ascii_lowercase();
        last_err = err_txt;

        if is_terminal_error(&lower) {
            break;
        }
        if !candidate.is_none() && is_yt && is_rejected_youtube_session(&lower) {
            cookies_rejected = true;
        }
        if candidate.is_none()
            && (lower.contains("sign in to confirm")
                || lower.contains("not a bot")
                || lower.contains("login_required"))
        {
            unauth_bot_blocks += 1;
        }
    }

    let Some(json) = parsed_json else {
        return Err(format_probe_error(&last_err));
    };

    if is_yt && is_auto_mode {
        if let Ok(mut guard) = LAST_YT_STRATEGY.write() {
            *guard = Some((chosen_cookie.clone(), chosen_extractor_args.clone()));
        }
    }

    let title = json
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("video")
        .to_string();

    let uploader = json
        .get("uploader")
        .or_else(|| json.get("channel"))
        .and_then(Value::as_str)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let duration = json.get("duration").and_then(Value::as_f64);
    let thumbnail = json
        .get("thumbnail")
        .and_then(Value::as_str)
        .map(str::to_string);
    let webpage_url = json
        .get("webpage_url")
        .and_then(Value::as_str)
        .unwrap_or(url.trim())
        .to_string();

    if let Some(raw_bytes) = parsed_stdout {
        save_info_cache(&url, &webpage_url, &raw_bytes);
    }

    let ffmpeg_ok = ffmpeg_dir.is_some();
    // Track (priority, size_bytes) per resolution tier so we match the exact H.264/MP4 stream
    // yt-dlp actually selects instead of blindly taking the largest VP9/AV1/bitrate-overestimated format.
    let mut video_only_heights: BTreeMap<u64, (u8, u64)> = BTreeMap::new();
    let mut muxed_heights: BTreeMap<u64, (u8, u64)> = BTreeMap::new();
    let mut best_audio_size: Option<(u8, u64)> = None;
    let mut has_video_stream = false;
    let mut best_audio_ext: Option<String> = None;

    if let Some(arr) = json.get("formats").and_then(Value::as_array) {
        let dur_secs = duration.unwrap_or(0.0);
        for fmt in arr {
            let vcodec = fmt.get("vcodec").and_then(Value::as_str).unwrap_or("none");
            let acodec = fmt.get("acodec").and_then(Value::as_str).unwrap_or("none");
            let ext_str = fmt.get("ext").and_then(Value::as_str).unwrap_or("");
            let exact_size = fmt
                .get("filesize")
                .and_then(Value::as_u64)
                .filter(|&s| s > 0);
            let approx_size = fmt
                .get("filesize_approx")
                .and_then(Value::as_u64)
                .filter(|&s| s > 0);
            let bitrate_size = if exact_size.is_none() && approx_size.is_none() && dur_secs > 0.0 {
                let kbps = fmt
                    .get("tbr")
                    .and_then(Value::as_f64)
                    .filter(|&b| b > 0.0)
                    .or_else(|| {
                        let vbr = fmt.get("vbr").and_then(Value::as_f64).unwrap_or(0.0);
                        let abr = fmt.get("abr").and_then(Value::as_f64).unwrap_or(0.0);
                        let sum = vbr + abr;
                        (sum > 0.0).then_some(sum)
                    });
                kbps.and_then(|r| {
                    let approx = ((r * 1000.0 / 8.0) * dur_secs).round() as u64;
                    (approx > 0).then_some(approx)
                })
            } else {
                None
            };

            let (size_opt, is_exact) = match (exact_size, approx_size, bitrate_size) {
                (Some(s), _, _) => (Some(s), true),
                (None, Some(s), _) => (Some(s), false),
                (None, None, Some(s)) => (Some(s), false),
                _ => (None, false),
            };

            if vcodec == "none" && acodec != "none" {
                let lower_ext = ext_str.to_ascii_lowercase();
                if matches!(
                    lower_ext.as_str(),
                    "m4a" | "mp3" | "opus" | "ogg" | "flac" | "wav" | "aac"
                ) {
                    best_audio_ext = Some(lower_ext.clone());
                }
                if let Some(sz) = size_opt {
                    let is_aac_m4a = lower_ext == "m4a" || acodec.starts_with("mp4a");
                    let prio: u8 = match (is_exact, is_aac_m4a) {
                        (true, true) => 4,
                        (true, false) => 3,
                        (false, true) => 2,
                        (false, false) => 1,
                    };
                    best_audio_size = match best_audio_size {
                        Some((cur_p, cur_s)) if cur_p > prio => Some((cur_p, cur_s)),
                        Some((cur_p, cur_s)) if cur_p == prio => Some((prio, cur_s.max(sz))),
                        _ => Some((prio, sz)),
                    };
                }
            }

            if vcodec != "none" {
                has_video_stream = true;
                if let Some(h) = fmt.get("height").and_then(Value::as_u64) {
                    let tier = match h {
                        2000.. => 2160,
                        1300.. => 1440,
                        1000.. => 1080,
                        700.. => 720,
                        460.. => 480,
                        340.. => 360,
                        _ => 0,
                    };
                    if tier > 0 {
                        let target_map = if acodec != "none" {
                            &mut muxed_heights
                        } else {
                            &mut video_only_heights
                        };
                        let is_h264_mp4 = vcodec.starts_with("avc1")
                            || vcodec.starts_with("h264")
                            || ext_str.eq_ignore_ascii_case("mp4");
                        let cur = target_map.entry(tier).or_insert((0, 0));
                        if let Some(sz) = size_opt {
                            let prio: u8 = match (is_exact, is_h264_mp4) {
                                (true, true) => 4,
                                (true, false) => 3,
                                (false, true) => 2,
                                (false, false) => 1,
                            };
                            if prio > cur.0 || (prio == cur.0 && cur.1 == 0) {
                                *cur = (prio, sz);
                            } else if prio == cur.0 && sz < cur.1 {
                                // Among same-priority estimates, avoid inflated bitrate outliers
                                *cur = (prio, sz);
                            }
                        }
                    }
                }
            }
        }
    }

    let best_audio_bytes = best_audio_size.map(|(_, sz)| sz);

    let is_audio_only_media = !has_video_stream
        || (muxed_heights.is_empty()
            && video_only_heights.is_empty()
            && is_audio_only_site_url(&webpage_url));

    let mut formats = Vec::new();

    if is_audio_only_media {
        let primary_ext = if ffmpeg_ok {
            "m4a".to_string()
        } else {
            best_audio_ext.unwrap_or_else(|| "m4a".to_string())
        };
        formats.push(VideoFormatOption {
            format_id: "ba/b".to_string(),
            label: format!("Best Audio ({})", primary_ext.to_ascii_uppercase()),
            ext: primary_ext,
            filesize: best_audio_bytes,
            is_audio_only: true,
        });
        if ffmpeg_ok {
            formats.push(VideoFormatOption {
                format_id: "ba/b#mp3".to_string(),
                label: "High Quality Audio (MP3 320 kbps)".to_string(),
                ext: "mp3".to_string(),
                filesize: best_audio_bytes,
                is_audio_only: true,
            });
        }
    } else {
        let audio_pad = best_audio_bytes.unwrap_or(0);
        let heights_to_emit: BTreeMap<u64, u64> = if ffmpeg_ok {
            let mut combined: BTreeMap<u64, (u8, u64)> = muxed_heights.clone();
            for (h, (p, sz)) in video_only_heights {
                let cur = combined.entry(h).or_insert((0, 0));
                if p > cur.0 || (p == cur.0 && sz > 0 && (cur.1 == 0 || sz < cur.1)) {
                    *cur = (p, sz);
                }
            }
            combined.into_iter().map(|(h, (_, sz))| (h, sz)).collect()
        } else if !muxed_heights.is_empty() {
            muxed_heights
                .into_iter()
                .map(|(h, (_, sz))| (h, sz))
                .collect()
        } else {
            video_only_heights
                .into_iter()
                .map(|(h, (_, sz))| (h, sz))
                .collect()
        };

        let best_tier_size = heights_to_emit
            .values()
            .next_back()
            .copied()
            .filter(|&sz| sz > 0)
            .map(|sz| {
                if ffmpeg_ok {
                    sz.saturating_add(audio_pad)
                } else {
                    sz
                }
            });

        if ffmpeg_ok {
            formats.push(VideoFormatOption {
                format_id: "bv*+ba[ext=m4a]/bv*+ba/b".to_string(),
                label: "Best Available (Auto)".to_string(),
                ext: "mp4".to_string(),
                filesize: best_tier_size,
                is_audio_only: false,
            });
        } else {
            formats.push(VideoFormatOption {
                format_id: "b[ext=mp4]/b".to_string(),
                label: "Best Available (MP4)".to_string(),
                ext: "mp4".to_string(),
                filesize: best_tier_size,
                is_audio_only: false,
            });
        }

        for (height, video_sz) in heights_to_emit.into_iter().rev() {
            let label = match height {
                2160 => "2160p (4K UHD)".to_string(),
                1440 => "1440p (2K QHD)".to_string(),
                1080 => "1080p (Full HD)".to_string(),
                720 => "720p (HD)".to_string(),
                480 => "480p (SD)".to_string(),
                360 => "360p (Low)".to_string(),
                other => format!("{other}p"),
            };
            let (format_id, estimated) = if ffmpeg_ok {
                (
                    format!(
                        "bv*[height<={height}]+ba[ext=m4a]/bv*[height<={height}]+ba/b[height<={height}]/b"
                    ),
                    (video_sz > 0).then_some(video_sz.saturating_add(audio_pad)),
                )
            } else {
                (
                    format!("b[height<={height}][ext=mp4]/b[height<={height}]/b"),
                    (video_sz > 0).then_some(video_sz),
                )
            };
            formats.push(VideoFormatOption {
                format_id,
                label,
                ext: "mp4".to_string(),
                filesize: estimated,
                is_audio_only: false,
            });
        }

        formats.push(VideoFormatOption {
            format_id: "ba/b".to_string(),
            label: "Audio Only (Best)".to_string(),
            ext: "m4a".to_string(),
            filesize: best_audio_bytes,
            is_audio_only: true,
        });
    }

    Ok(VideoProbeInfo {
        title,
        uploader,
        duration,
        thumbnail,
        webpage_url,
        resolved_cookies_source: match chosen_cookie {
            CookieArg::None => None,
            other => Some(other.to_spec()),
        },
        resolved_extractor_args: chosen_extractor_args,
        ffmpeg_available: ffmpeg_ok,
        formats,
    })
}

/// Fast playlist inspection using `yt-dlp --flat-playlist --dump-single-json`.
/// Works for YouTube playlists (`youtube.com/playlist?list=...`, `watch?v=...&list=...`)
/// and SoundCloud sets without probing each individual video upfront.
pub async fn probe_playlist(
    url: String,
    custom_path: Option<String>,
    cookies_browser: Option<String>,
    cookies_file: Option<String>,
) -> Result<PlaylistProbeInfo, String> {
    let binary = find_ytdlp_binary(custom_path.as_deref())
        .ok_or_else(|| "Bundled yt-dlp binary not found.".to_string())?;

    let js_args = collect_js_runtime_args();
    let ffmpeg_ok = find_ffmpeg_dir().is_some();

    let candidates: Vec<CookieArg> = if let Some(f) = cookies_file
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && Path::new(s).is_file())
    {
        vec![CookieArg::File(f.to_string())]
    } else {
        let mode = cookies_browser
            .as_deref()
            .map(str::trim)
            .unwrap_or("auto")
            .to_ascii_lowercase();
        match mode.as_str() {
            "" | "auto" => {
                let mut list = Vec::new();
                if let Some(ext_path) = write_extension_cookies_temp_file() {
                    list.push(CookieArg::File(ext_path));
                }
                list.push(CookieArg::None);
                if has_firefox_profile() {
                    list.push(CookieArg::Browser("firefox".to_string()));
                }
                list
            }
            "none" | "file" => vec![CookieArg::None],
            specific => vec![CookieArg::Browser(specific.to_string())],
        }
    };

    // Normalize YouTube watch+list URLs to canonical playlist URL when probing the full list
    let probe_target = if is_youtube_url(&url) {
        if let Ok(parsed) = tauri_plugin_http::reqwest::Url::parse(url.trim()) {
            if let Some((_, list_id)) = parsed
                .query_pairs()
                .find(|(k, v)| k == "list" && !v.trim().is_empty())
            {
                format!("https://www.youtube.com/playlist?list={list_id}")
            } else {
                url.trim().to_string()
            }
        } else {
            url.trim().to_string()
        }
    } else {
        url.trim().to_string()
    };

    let mut chosen_cookie = CookieArg::None;
    let mut parsed_json: Option<Value> = None;
    let mut last_err = String::new();

    for candidate in candidates {
        let mut cmd = Command::new(&binary);
        cmd.args([
            "--ignore-config",
            "--encoding",
            "utf-8",
            "--flat-playlist",
            "--yes-playlist",
            "--dump-single-json",
            "--no-warnings",
            "--socket-timeout",
            "15",
            "--playlist-end",
            "200",
        ]);
        cmd.args(&js_args);
        candidate.apply(&mut cmd);
        cmd.arg(&probe_target)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        configure_no_window(&mut cmd);

        let output = match tokio::time::timeout(Duration::from_secs(40), cmd.output()).await {
            Ok(Ok(out)) => out,
            Ok(Err(e)) => return Err(format!("Failed to run yt-dlp: {e}")),
            Err(_) => {
                last_err = "Timed out while loading playlist entries".to_string();
                continue;
            }
        };

        if output.status.success() {
            if let Ok(json) = serde_json::from_slice::<Value>(&output.stdout) {
                parsed_json = Some(json);
                chosen_cookie = candidate;
                break;
            }
        }
        last_err = String::from_utf8_lossy(&output.stderr).trim().to_string();
    }

    let Some(json) = parsed_json else {
        return Err(format_probe_error(&last_err));
    };

    let title = json
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Playlist")
        .to_string();

    let uploader = json
        .get("uploader")
        .or_else(|| json.get("channel"))
        .and_then(Value::as_str)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let webpage_url = json
        .get("webpage_url")
        .and_then(Value::as_str)
        .unwrap_or(&probe_target)
        .to_string();

    let is_yt = is_youtube_url(&webpage_url) || is_youtube_url(&url);
    let mut entries: Vec<PlaylistEntry> = Vec::new();

    if let Some(raw_entries) = json.get("entries").and_then(Value::as_array) {
        for (idx, item) in raw_entries.iter().enumerate() {
            let entry_title = item
                .get("title")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if entry_title.eq_ignore_ascii_case("[deleted video]")
                || entry_title.eq_ignore_ascii_case("[private video]")
            {
                continue;
            }
            let id = item
                .get("id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| format!("item_{}", idx + 1));

            let raw_entry_url = item
                .get("webpage_url")
                .or_else(|| item.get("url"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");

            let entry_url =
                if raw_entry_url.starts_with("http://") || raw_entry_url.starts_with("https://") {
                    raw_entry_url.to_string()
                } else if is_yt && !id.starts_with("item_") {
                    format!("https://www.youtube.com/watch?v={id}")
                } else {
                    continue;
                };

            let thumb = item
                .get("thumbnail")
                .and_then(Value::as_str)
                .map(str::to_string)
                .or_else(|| {
                    item.get("thumbnails")
                        .and_then(Value::as_array)
                        .and_then(|arr| arr.first())
                        .and_then(|t| t.get("url"))
                        .and_then(Value::as_str)
                        .map(str::to_string)
                });

            entries.push(PlaylistEntry {
                id,
                title: if entry_title.is_empty() {
                    format!("Video {}", idx + 1)
                } else {
                    entry_title.to_string()
                },
                url: entry_url,
                duration: item.get("duration").and_then(Value::as_f64),
                uploader: item
                    .get("uploader")
                    .or_else(|| item.get("channel"))
                    .and_then(Value::as_str)
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty()),
                thumbnail: thumb,
            });
        }
    }

    if entries.is_empty() {
        return Err("No playable videos found in this playlist.".to_string());
    }

    Ok(PlaylistProbeInfo {
        title,
        uploader,
        webpage_url,
        entries,
        resolved_cookies_source: match chosen_cookie {
            CookieArg::None => None,
            other => Some(other.to_spec()),
        },
        ffmpeg_available: ffmpeg_ok,
    })
}

fn parse_human_bytes(num_str: &str, unit: &str) -> Option<u64> {
    let val: f64 = num_str.trim().parse().ok()?;
    if !val.is_finite() || val < 0.0 {
        return None;
    }
    let mult: f64 = match unit.trim().to_ascii_lowercase().as_str() {
        "b" => 1.0,
        "kib" => 1024.0,
        "mib" => 1024.0 * 1024.0,
        "gib" => 1024.0 * 1024.0 * 1024.0,
        "kb" => 1000.0,
        "mb" => 1000.0 * 1000.0,
        "gb" => 1000.0 * 1000.0 * 1000.0,
        _ => return None,
    };
    Some((val * mult) as u64)
}

fn split_num_and_unit(token: &str) -> Option<(&str, &str)> {
    let clean = token.trim().trim_start_matches('~');
    let idx = clean.find(|c: char| c.is_ascii_alphabetic())?;
    Some((&clean[..idx], &clean[idx..]))
}

fn parse_eta_secs(token: &str) -> u64 {
    let parts: Vec<u64> = token
        .trim()
        .split(':')
        .filter_map(|p| p.parse::<u64>().ok())
        .collect();
    match parts.len() {
        2 => parts[0] * 60 + parts[1],
        3 => parts[0] * 3600 + parts[1] * 60 + parts[2],
        _ => 0,
    }
}

fn parse_num_field(raw: &str) -> Option<u64> {
    let clean = raw.trim();
    if clean.is_empty() || clean == "NA" || clean == "None" {
        return None;
    }
    clean
        .parse::<f64>()
        .ok()
        .filter(|v| v.is_finite() && *v >= 0.0)
        .map(|v| v as u64)
}

fn parse_structured_progress(line: &str) -> Option<(u64, u64, bool, u64, u64)> {
    let rest = line.trim().strip_prefix("DANDOWN_PROG|")?;
    let parts: Vec<&str> = rest.split('|').collect();
    if parts.len() < 5 {
        return None;
    }
    let dl_bytes = parse_num_field(parts[0]).unwrap_or(0);
    let exact_total = parse_num_field(parts[1]).filter(|&v| v > 0);
    let est_total = parse_num_field(parts[2]).filter(|&v| v > 0);
    let (total_bytes, is_exact_total) = match (exact_total, est_total) {
        (Some(t), _) => (t, true),
        (None, Some(e)) => (e, false),
        _ => (0, false),
    };
    let speed_kbps = parse_num_field(parts[3]).map(|bps| bps / 1024).unwrap_or(0);
    let eta_secs = parse_num_field(parts[4]).unwrap_or(0);
    Some((dl_bytes, total_bytes, is_exact_total, speed_kbps, eta_secs))
}

async fn handle_ytdlp_progress_line(
    download_id: i64,
    progress_state: &Arc<tokio::sync::Mutex<(u64, u64, u64)>>,
    line: &str,
) -> bool {
    let Some((dl_bytes, total_bytes, is_exact_total, speed_kbps, eta_secs)) =
        parse_structured_progress(line)
            .or_else(|| parse_ytdlp_progress_line(line).map(|(d, t, s, e)| (d, t, false, s, e)))
    else {
        return false;
    };

    let (agg_dl, known_total, total_changed_significantly) = {
        let mut st = progress_state.lock().await;
        if dl_bytes + 4096 < st.0 {
            st.1 = st.1.saturating_add(st.0);
        }
        st.0 = dl_bytes;
        let agg = st.1.saturating_add(dl_bytes);
        let mut notify_total = false;
        if total_bytes > 0 {
            let candidate_total = st.1.saturating_add(total_bytes).max(agg);
            if is_exact_total {
                // Exact HTTP Content-Length total: lock in immediately
                let diff = candidate_total.abs_diff(st.2);
                if st.2 == 0 || diff >= 64 * 1024 {
                    notify_total = true;
                }
                st.2 = candidate_total;
            } else if st.2 == 0 {
                // First estimate when no prior total exists
                st.2 = candidate_total;
                notify_total = true;
            } else if agg > st.2 {
                // Downloaded bytes exceeded previous estimate: bump smoothly
                st.2 = candidate_total.max(agg);
                notify_total = true;
            }
            // Otherwise keep the displayed total steady instead of jittering on every HLS fragment
        }
        (agg, st.2, notify_total)
    };

    if total_changed_significantly && known_total > 0 {
        let _ = DownloadRepository::update(
            download_id,
            UpdateDownload {
                total_bytes: Some(known_total as i64),
                ..Default::default()
            },
        )
        .await;
        if let Ok(dl) = DownloadRepository::find(download_id).await {
            Emitter::emit_event("download_item", dl);
        }
    }

    YTDLP_PROGRESS.insert(download_id, (agg_dl, known_total));
    if agg_dl > 0 {
        Emitter::emit_event(&format!("downloaded_bytes_{download_id}"), agg_dl);
        Emitter::emit_event(&format!("wrote_bytes_{download_id}"), agg_dl);
    }
    Emitter::emit_event(&format!("disk_speed_{download_id}"), speed_kbps);
    Emitter::emit_event(
        &format!("speed_and_remaining_{download_id}"),
        SpeedAndRemaining {
            speed: speed_kbps,
            remaining_time: eta_secs,
        },
    );
    true
}

fn parse_final_filepath(line: &str) -> Option<String> {
    let raw = line.trim().strip_prefix(FILE_PRINT_PREFIX)?.trim();
    if raw.is_empty() || raw == "NA" {
        return None;
    }
    if let Ok(decoded) = serde_json::from_str::<String>(raw) {
        let trimmed = decoded.trim();
        if trimmed.is_empty() || trimmed == "NA" {
            None
        } else {
            Some(trimmed.to_string())
        }
    } else {
        Some(raw.to_string())
    }
}

fn parse_ytdlp_progress_line(line: &str) -> Option<(u64, u64, u64, u64)> {
    if !line.contains("[download]") || !line.contains('%') {
        return None;
    }
    let tokens: Vec<&str> = line.split_whitespace().collect();
    let pct_tok = tokens.iter().find(|t| t.ends_with('%'))?;
    let pct: f64 = pct_tok.trim_end_matches('%').parse().ok()?;

    let mut total_bytes: u64 = 0;
    if let Some(of_idx) = tokens.iter().position(|t| *t == "of") {
        let next = tokens.get(of_idx + 1).copied().unwrap_or("");
        let size_tok = if next == "~" {
            tokens.get(of_idx + 2).copied().unwrap_or("")
        } else {
            next
        };
        if let Some((num, unit)) = split_num_and_unit(size_tok) {
            total_bytes = parse_human_bytes(num, unit).unwrap_or(0);
        }
    }

    let downloaded_bytes = if total_bytes > 0 {
        ((total_bytes as f64) * (pct.clamp(0.0, 100.0) / 100.0)) as u64
    } else {
        0
    };

    let mut speed_kbps: u64 = 0;
    if let Some(at_idx) = tokens.iter().position(|t| *t == "at") {
        if let Some(speed_tok) = tokens.get(at_idx + 1) {
            let trimmed = speed_tok.trim_end_matches("/s");
            if let Some((num, unit)) = split_num_and_unit(trimmed) {
                if let Some(bps) = parse_human_bytes(num, unit) {
                    speed_kbps = bps / 1024;
                }
            }
        }
    }

    let mut eta_secs: u64 = 0;
    if let Some(eta_idx) = tokens.iter().position(|t| *t == "ETA") {
        if let Some(eta_tok) = tokens.get(eta_idx + 1) {
            eta_secs = parse_eta_secs(eta_tok);
        }
    }

    Some((downloaded_bytes, total_bytes, speed_kbps, eta_secs))
}

pub fn cancel_ytdlp_download(download_id: i64) -> bool {
    YTDLP_PROGRESS.remove(&download_id);
    if let Some((_, token)) = YTDLP_ACTIVE.remove(&download_id) {
        token.cancel();
        true
    } else {
        false
    }
}

pub async fn is_ytdlp_download(download_id: i64) -> bool {
    if YTDLP_ACTIVE.contains_key(&download_id) {
        return true;
    }
    matches!(EngineRepository::get(download_id).await.ok().flatten(), Some((e, _)) if e == "ytdlp")
}

pub async fn resume_ytdlp_download(download_id: i64) -> Result<(), String> {
    if YTDLP_ACTIVE.contains_key(&download_id) {
        return Ok(());
    }
    let download = DownloadRepository::find(download_id)
        .await
        .map_err(|e| e.to_string())?;
    let binary =
        find_ytdlp_binary(None).ok_or_else(|| "Bundled yt-dlp binary not found.".to_string())?;
    let saved_meta = EngineRepository::get(download_id)
        .await
        .ok()
        .flatten()
        .and_then(|(_, meta)| meta);
    let default_fmt = if has_ffmpeg() {
        "bv*+ba[ext=m4a]/bv*+ba/b"
    } else {
        "b[ext=mp4]/b"
    };
    let (format_id, cookie_arg, extractor_args, auto_title) = match saved_meta {
        Some(raw) => {
            let mut lines = raw.lines();
            let first = lines.next().unwrap_or("").trim();
            let second = lines.next().unwrap_or("").trim();
            let third = lines.next().unwrap_or("").trim();
            let fourth = lines.next().unwrap_or("").trim();
            let fmt = if first.is_empty() || first == "auto" {
                default_fmt.to_string()
            } else {
                let mut normalized = first.replace("bestvideo", "bv*").replace("bestaudio", "ba");
                if !has_ffmpeg() && normalized.starts_with("best[height<=") {
                    if let Some(h) = normalized
                        .strip_prefix("best[height<=")
                        .and_then(|s| s.split(']').next())
                    {
                        normalized = format!("b[height<={h}][ext=mp4]/b[height<={h}]/b");
                    }
                }
                normalized
            };
            let cookie = if second.is_empty() {
                resolve_explicit_cookie_arg(Some("auto"), None)
            } else {
                CookieArg::from_spec(second)
            };
            let ea = (!third.is_empty()).then(|| third.to_string());
            (fmt, cookie, ea, fourth == "auto_title")
        }
        None => (
            default_fmt.to_string(),
            resolve_explicit_cookie_arg(Some("auto"), None),
            None,
            false,
        ),
    };
    spawn_ytdlp_worker(
        download_id,
        binary,
        download.url,
        format_id,
        download.file_path,
        cookie_arg,
        extractor_args,
        auto_title,
    )
    .await
}

fn is_audio_only_site_url(raw_url: &str) -> bool {
    let lower = raw_url.trim().to_ascii_lowercase();
    lower.contains("soundcloud.com/")
        || lower.contains("on.soundcloud.com/")
        || lower.contains("bandcamp.com/")
        || lower.contains("mixcloud.com/")
        || lower.contains("audiomack.com/")
}

fn has_known_media_extension(name: &str) -> bool {
    let Some(ext) = Path::new(name).extension().and_then(|s| s.to_str()) else {
        return false;
    };
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "mp4" | "mkv" | "webm" | "mov" | "m4a" | "mp3" | "opus" | "ogg" | "flac" | "wav" | "aac"
    )
}

#[allow(clippy::too_many_arguments)]
pub async fn start_ytdlp_download_with_pause(
    url: String,
    format_id: String,
    title: Option<String>,
    save_dir: Option<String>,
    custom_path: Option<String>,
    cookies_browser: Option<String>,
    cookies_file: Option<String>,
    extractor_args: Option<String>,
    estimated_size: Option<u64>,
    start_paused: bool,
) -> Result<i64, String> {
    let binary = find_ytdlp_binary(custom_path.as_deref())
        .ok_or_else(|| "Bundled yt-dlp binary not found.".to_string())?;
    let cookie_arg =
        resolve_explicit_cookie_arg(cookies_browser.as_deref(), cookies_file.as_deref());
    let clean_extractor_args = extractor_args
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let effective_format =
        if format_id.trim().is_empty() || format_id.trim().eq_ignore_ascii_case("auto") {
            if is_audio_only_site_url(&url) {
                "ba/b".to_string()
            } else if has_ffmpeg() {
                "bv*+ba[ext=m4a]/bv*+ba/b".to_string()
            } else {
                "b[ext=mp4]/b".to_string()
            }
        } else {
            format_id.trim().to_string()
        };

    let is_mp3 = effective_format.ends_with("#mp3");
    let is_audio = is_mp3
        || effective_format.starts_with("bestaudio")
        || effective_format.starts_with("ba")
        || is_audio_only_site_url(&url);
    let ext = if is_mp3 {
        "mp3"
    } else if is_audio {
        "m4a"
    } else {
        "mp4"
    };

    // Ignore generic URL path segments like "watch" / "reel" / "reels" so yt-dlp resolves the true video title.
    let explicit_title = title.as_deref().map(sanitize_file_name).filter(|s| {
        let l = s.to_ascii_lowercase();
        !l.is_empty()
            && !matches!(
                l.as_str(),
                "watch"
                    | "video"
                    | "reel"
                    | "reels"
                    | "shorts"
                    | "playlist"
                    | "p"
                    | "tv"
                    | "status"
            )
    });
    let auto_title = explicit_title.is_none();

    let stem = explicit_title.unwrap_or_else(|| {
        // Use a readable placeholder in the UI until yt-dlp prints the resolved title
        url.trim()
            .rsplit('/')
            .find(|s| !s.is_empty())
            .map(|s| s.split('?').next().unwrap_or(s))
            .map(sanitize_file_name)
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "video".to_string())
    });
    let desired_name = if has_known_media_extension(&stem) {
        stem
    } else {
        format!("{stem}.{ext}")
    };

    let (file_path, file_name) =
        DownloadsManager::resolve_target_path_public(&save_dir, &desired_name).await?;

    let initial_u64 = estimated_size.unwrap_or(0);
    let new_download = NewDownload {
        url: url.trim().to_string(),
        total_bytes: initial_u64 as i64,
        status: if start_paused {
            "paused".to_string()
        } else {
            "queued".to_string()
        },
        chunk_count: 1,
        file_path: file_path.clone(),
        file_name,
        content_type: if is_mp3 {
            "audio/mpeg".to_string()
        } else if is_audio {
            "audio/mp4".to_string()
        } else {
            "video/mp4".to_string()
        },
        extension: ext.to_string(),
        auth: None,
        proxy: None,
        headers: None,
        cookies: None,
        speed_limit: None,
        max_retries: Some(3),
        delay_secs: None,
        backoff_factor: Some(2.0),
        timeout_secs: Some(30.0),
        supports_range: 1,
    };

    let download_id = DownloadRepository::add(new_download)
        .await
        .map_err(|e| e.to_string())?;
    ChunkRepository::create_all(download_id, vec![(0, initial_u64)])
        .await
        .map_err(|e| {
            e.iter()
                .map(|f| f.to_string())
                .collect::<Vec<_>>()
                .join(", ")
        })?;
    let persisted_meta = format!(
        "{effective_format}\n{}\n{}\n{}",
        cookie_arg.to_spec(),
        clean_extractor_args.as_deref().unwrap_or(""),
        if auto_title { "auto_title" } else { "" }
    );
    EngineRepository::set(download_id, "ytdlp", Some(&persisted_meta))
        .await
        .map_err(|e| e.to_string())?;

    if start_paused {
        if let Ok(dl) = DownloadRepository::find(download_id).await {
            Emitter::emit_event("download_item", dl);
        }
        return Ok(download_id);
    }

    spawn_ytdlp_worker(
        download_id,
        binary,
        url.trim().to_string(),
        effective_format,
        file_path,
        cookie_arg,
        clean_extractor_args,
        auto_title,
    )
    .await?;
    Ok(download_id)
}

#[allow(clippy::too_many_arguments)]
async fn spawn_ytdlp_worker(
    download_id: i64,
    binary: PathBuf,
    url: String,
    format_id: String,
    file_path: String,
    cookie_arg: CookieArg,
    initial_extractor_args: Option<String>,
    auto_title: bool,
) -> Result<(), String> {
    let token = CancellationToken::new();
    YTDLP_ACTIVE.insert(download_id, token.clone());

    let _ = DownloadRepository::update(
        download_id,
        UpdateDownload {
            status: Some("queued".to_string()),
            error_message: Some(String::new()),
            ..Default::default()
        },
    )
    .await;
    if let Ok(dl) = DownloadRepository::find(download_id).await {
        Emitter::emit_event("download_item", dl);
    }

    let existing_total = DownloadRepository::find(download_id)
        .await
        .ok()
        .map(|d| d.total_bytes.max(0) as u64)
        .unwrap_or(0);
    YTDLP_PROGRESS.insert(download_id, (0, existing_total));

    tokio::spawn(async move {
        // Limit concurrent yt-dlp downloads to 3 so large playlists queue smoothly without 429s.
        let _permit = tokio::select! {
            _ = token.cancelled() => {
                YTDLP_ACTIVE.remove(&download_id);
                YTDLP_PROGRESS.remove(&download_id);
                let _ = DownloadRepository::update(
                    download_id,
                    UpdateDownload {
                        status: Some("paused".to_string()),
                        ..Default::default()
                    },
                )
                .await;
                if let Ok(dl) = DownloadRepository::find(download_id).await {
                    Emitter::emit_event("download_item", dl);
                }
                return;
            }
            permit = Arc::clone(&YTDLP_SEMAPHORE).acquire_owned() => {
                match permit {
                    Ok(p) => p,
                    Err(_) => return,
                }
            }
        };

        let _ = DownloadRepository::update(
            download_id,
            UpdateDownload {
                status: Some("downloading".to_string()),
                error_message: Some(String::new()),
                ..Default::default()
            },
        )
        .await;
        if let Ok(dl) = DownloadRepository::find(download_id).await {
            Emitter::emit_event("download_item", dl);
        }

        let js_args = collect_js_runtime_args();
        let ffmpeg_dir = find_ffmpeg_dir();
        let is_yt = is_youtube_url(&url);
        let aria2_bin = if !is_yt && cookie_arg.is_none() {
            aria2::find_aria2_binary(None)
        } else {
            None
        };

        let initial_cookie = cookie_arg.clone();
        let mut active_format = if ffmpeg_dir.is_none() && format_id.contains('+') {
            // Never request separate video+audio streams when ffmpeg is unavailable; use single muxed MP4.
            "b[ext=mp4]/b".to_string()
        } else {
            format_id
        };
        let mut active_cookie = cookie_arg;
        let mut active_client: Option<String> = initial_extractor_args;
        let mut use_aria2 = aria2_bin.is_some();
        let mut use_ffmpeg_hls = false;
        let mut use_impersonate: Option<&'static str> = None;
        let mut use_info_cache = true;
        let mut final_output_path: Option<String> = None;
        let mut known_total: u64 = existing_total;
        let mut primary_err: Option<String> = None;
        let mut cookies_rejected = false;

        let (parent_dir, safe_stem, output_template) = {
            let p = Path::new(&file_path);
            let parent = p
                .parent()
                .filter(|d| !d.as_os_str().is_empty())
                .map(Path::to_path_buf)
                .unwrap_or_else(std::env::temp_dir);
            let stem = p
                .file_stem()
                .and_then(|s| s.to_str())
                .filter(|s| !s.is_empty())
                .unwrap_or("video");
            let safe_stem: String = stem.chars().take(120).collect();
            let tpl = if auto_title {
                parent
                    .join("%(title).100B [%(id)s].%(ext)s")
                    .to_string_lossy()
                    .into_owned()
            } else {
                parent
                    .join(format!("{safe_stem}.%(ext)s"))
                    .to_string_lossy()
                    .into_owned()
            };
            (parent, safe_stem, tpl)
        };

        let mut final_outcome: Result<(), String> = Err("yt-dlp failed".to_string());

        for attempt in 0..4u8 {
            if token.is_cancelled() {
                final_outcome = Err("paused".to_string());
                break;
            }
            if attempt > 0 {
                cleanup_zero_byte_partials(&parent_dir, &safe_stem);
            }
            let progress_state = Arc::new(tokio::sync::Mutex::new((0u64, 0u64, known_total)));

            let is_web_safari = active_client
                .as_deref()
                .is_some_and(|s| s.contains("web_safari"));
            let is_hls_client =
                is_web_safari || active_client.as_deref().is_some_and(|s| s.contains("ios"));
            let is_mp3_req = active_format.ends_with("#mp3");
            let ytdlp_format_expr = active_format.strip_suffix("#mp3").unwrap_or(&active_format);
            let is_audio_req = is_mp3_req
                || ytdlp_format_expr.starts_with("bestaudio")
                || ytdlp_format_expr.starts_with("ba")
                || is_audio_only_site_url(&url);
            let concurrent_frags = if is_yt { "4" } else { "8" };

            let mut cmd = Command::new(&binary);
            cmd.args([
                "--ignore-config",
                "--encoding",
                "utf-8",
                "--newline",
                "--progress",
                "--no-playlist",
                "--continue",
                "--no-warnings",
                "--no-mtime",
                "--socket-timeout",
                "12",
                "--retries",
                "2",
                "--fragment-retries",
                "2",
                "--extractor-retries",
                "2",
                "--file-access-retries",
                "2",
                "--retry-sleep",
                "1",
                "--abort-on-unavailable-fragments",
                "--buffer-size",
                "1M",
                "--progress-delta",
                "0.5",
                "--progress-template",
                PROGRESS_TEMPLATE,
                "--progress-template",
                PP_PROGRESS_TEMPLATE,
                "--print",
                "after_move:DANDOWN_FILE|%(filepath)j",
                "-N",
                concurrent_frags,
                "-f",
                ytdlp_format_expr,
            ]);

            if is_yt {
                cmd.args(["--throttled-rate", "100K"]);
                if is_web_safari {
                    cmd.args([
                        "-S",
                        if is_audio_req {
                            "acodec:aac,proto:m3u8_native"
                        } else {
                            "res,ext:mp4:m4a,vcodec:h264,acodec:aac,proto:m3u8_native"
                        },
                    ]);
                } else if !is_audio_req && !is_hls_client {
                    cmd.args([
                        "-S",
                        "res,ext:mp4:m4a,vcodec:h264,acodec:aac,fps,hdr:12,proto:http_dash_segments",
                    ]);
                } else if !is_audio_req {
                    cmd.args(["-S", "res,ext:mp4:m4a,vcodec:h264,acodec:aac"]);
                }
            } else if !is_audio_req {
                cmd.args(["-S", "res,ext:mp4:m4a,vcodec:h264,acodec:aac"]);
            }
            if attempt > 0 {
                cmd.arg("--force-ipv4");
            }
            if let Some(ref ea) = active_client {
                cmd.args(["--extractor-args", ea]);
            }
            if let Some(imp) = use_impersonate {
                cmd.args(["--impersonate", imp]);
            }
            cmd.args(&js_args);
            if let Some(ff_dir) = &ffmpeg_dir {
                cmd.arg("--ffmpeg-location").arg(ff_dir);
            }
            if is_mp3_req && ffmpeg_dir.is_some() {
                cmd.args(["-x", "--audio-format", "mp3", "--audio-quality", "0"]);
            } else if is_audio_req && ffmpeg_dir.is_some() {
                cmd.args(["-x", "--audio-format", "m4a"]);
            } else if !is_audio_req && ffmpeg_dir.is_some() {
                cmd.args([
                    "--merge-output-format",
                    "mp4",
                    "--remux-video",
                    "mp4",
                    "--postprocessor-args",
                    "Merger+ffmpeg:-movflags +faststart",
                ]);
            }
            active_cookie.apply(&mut cmd);

            if use_ffmpeg_hls && ffmpeg_dir.is_some() {
                cmd.args(["--downloader", "m3u8:ffmpeg"]);
            } else if use_aria2 {
                if let Some(ref a2) = aria2_bin {
                    cmd.arg("--downloader").arg(a2);
                    cmd.args([
                        "--downloader-args",
                        "aria2c:-x 8 -s 8 -k 1M --file-allocation=none",
                    ]);
                }
            }

            #[cfg(target_os = "windows")]
            cmd.arg("--windows-filenames");
            cmd.args(["-o", &output_template]);

            let used_info_cache = attempt == 0 && use_info_cache;
            if used_info_cache {
                if let Some(cache_file) = fresh_info_cache(&url) {
                    cmd.arg("--load-info-json").arg(cache_file);
                } else {
                    cmd.arg(&url);
                }
            } else {
                cmd.arg(&url);
            }

            cmd.stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .kill_on_drop(true);
            configure_no_window(&mut cmd);

            let Ok(mut child) = cmd.spawn() else {
                final_outcome = Err("Failed to start yt-dlp process".to_string());
                break;
            };
            let child_pid = child.id();

            let now_ms = || {
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map(|d| d.as_millis() as u64)
                    .unwrap_or(0)
            };
            let last_activity_ms = Arc::new(AtomicU64::new(now_ms()));
            let merging = Arc::new(AtomicBool::new(false));

            let stdout = child.stdout.take();
            let stderr = child.stderr.take();
            let out_activity = Arc::clone(&last_activity_ms);
            let out_merging = Arc::clone(&merging);

            let out_progress = Arc::clone(&progress_state);
            let stdout_fut = async {
                if let Some(out) = stdout {
                    let mut lines = BufReader::new(out).lines();
                    while let Ok(Some(line)) = lines.next_line().await {
                        out_activity.store(now_ms(), Ordering::Relaxed);
                        if line.trim_start().starts_with("DANDOWN_PP|")
                            || line.contains("[Merger]")
                            || line.contains("[Fixup")
                            || line.contains("[VideoRemuxer]")
                        {
                            out_merging.store(true, Ordering::Relaxed);
                        }
                        if let Some(fp) = parse_final_filepath(&line) {
                            final_output_path = Some(fp);
                            continue;
                        }
                        handle_ytdlp_progress_line(download_id, &out_progress, &line).await;
                    }
                }
            };

            let err_activity = Arc::clone(&last_activity_ms);
            let err_merging = Arc::clone(&merging);
            let err_progress = Arc::clone(&progress_state);
            let stderr_fut = async {
                let mut err_buf = String::new();
                if let Some(err) = stderr {
                    let mut lines = BufReader::new(err).lines();
                    while let Ok(Some(line)) = lines.next_line().await {
                        err_activity.store(now_ms(), Ordering::Relaxed);
                        let trimmed = line.trim_start();
                        if trimmed.starts_with("DANDOWN_PP|")
                            || line.contains("[Merger]")
                            || line.contains("[Fixup")
                            || line.contains("[VideoRemuxer]")
                        {
                            err_merging.store(true, Ordering::Relaxed);
                            if trimmed.starts_with("DANDOWN_PP|") {
                                continue;
                            }
                        }
                        if handle_ytdlp_progress_line(download_id, &err_progress, &line).await {
                            continue;
                        }
                        if !err_buf.is_empty() {
                            err_buf.push('\n');
                        }
                        if err_buf.len() < 8192 {
                            err_buf.push_str(&line);
                        }
                    }
                }
                err_buf
            };

            let wait_fut = async {
                let (_, stderr_txt) = tokio::join!(stdout_fut, stderr_fut);
                let status = child.wait().await;
                known_total = progress_state.lock().await.2;
                (status, stderr_txt)
            };

            let watch_activity = Arc::clone(&last_activity_ms);
            let watch_merging = Arc::clone(&merging);
            let stall_fut = async move {
                let mut tick = tokio::time::interval(Duration::from_secs(5));
                tick.tick().await;
                loop {
                    tick.tick().await;
                    let limit_ms = if watch_merging.load(Ordering::Relaxed) {
                        180_000
                    } else {
                        60_000
                    };
                    if now_ms().saturating_sub(watch_activity.load(Ordering::Relaxed)) >= limit_ms {
                        break;
                    }
                }
            };

            let attempt_res = tokio::select! {
                _ = token.cancelled() => {
                    kill_process_tree(child_pid);
                    let _ = child.kill().await;
                    Err(("paused".to_string(), true))
                }
                _ = stall_fut => {
                    kill_process_tree(child_pid);
                    let _ = child.kill().await;
                    Err(("Download connection stalled on current stream profile".to_string(), false))
                }
                (wait_res, stderr_txt) = wait_fut => {
                    match wait_res {
                        Ok(status) if status.success() => Ok(()),
                        Ok(status) => {
                            let lower = stderr_txt.to_ascii_lowercase();
                            let terminal = is_terminal_error(&lower);
                            let msg = if stderr_txt.trim().is_empty() {
                                format!("yt-dlp exited with code {}", status.code().unwrap_or(-1))
                            } else {
                                stderr_txt
                            };
                            Err((msg, terminal))
                        }
                        Err(e) => Err((e.to_string(), false)),
                    }
                }
            };

            match attempt_res {
                Ok(()) => {
                    final_outcome = Ok(());
                    break;
                }
                Err((reason, true)) => {
                    final_outcome = Err(reason);
                    break;
                }
                Err((reason, false)) => {
                    final_outcome = Err(reason.clone());
                    if attempt >= 3 {
                        break;
                    }
                    use_info_cache = false;
                    clear_info_cache(&url);
                    use_aria2 = false;

                    if used_info_cache {
                        continue;
                    }

                    if primary_err.is_none() {
                        primary_err = Some(reason.clone());
                    }

                    if is_yt {
                        let lower_reason = reason.to_ascii_lowercase();
                        if !active_cookie.is_none() && is_rejected_youtube_session(&lower_reason) {
                            cookies_rejected = true;
                        }
                        let relaxed_fmt = if is_audio_req {
                            "ba/b"
                        } else if ffmpeg_dir.is_some() {
                            "bv*[vcodec^=avc1]+ba[ext=m4a]/bv*+ba[ext=m4a]/bv*+ba/b[ext=mp4]/b"
                        } else {
                            "b[ext=mp4]/b"
                        };
                        match attempt {
                            0 => {
                                active_cookie = CookieArg::None;
                                active_format = relaxed_fmt.to_string();
                                active_client =
                                    Some("youtube:player_client=android_vr".to_string());
                                use_ffmpeg_hls = false;
                                use_impersonate = None;
                            }
                            1 => {
                                active_cookie = if cookies_rejected {
                                    CookieArg::None
                                } else {
                                    initial_cookie.clone()
                                };
                                active_format = relaxed_fmt.to_string();
                                active_client =
                                    Some("youtube:player_client=web_safari".to_string());
                                use_ffmpeg_hls = false;
                                use_impersonate = None;
                            }
                            _ => {
                                active_cookie = CookieArg::None;
                                active_format = relaxed_fmt.to_string();
                                active_client = None;
                                use_ffmpeg_hls = false;
                                use_impersonate = None;
                            }
                        }
                    } else {
                        let lower = reason.to_ascii_lowercase();
                        if lower.contains("requested format")
                            || lower.contains("not available")
                            || lower.contains("ffmpeg")
                            || lower.contains("merge")
                            || lower.contains("postprocess")
                        {
                            if !is_audio_req {
                                active_format = if ffmpeg_dir.is_some() {
                                    "bv*[vcodec^=avc1]+ba[ext=m4a]/bv*+ba[ext=m4a]/bv*+ba/b[ext=mp4]/b"
                                        .to_string()
                                } else {
                                    "b[ext=mp4]/b".to_string()
                                };
                            }
                        }
                    }
                }
            }
        }

        YTDLP_ACTIVE.remove(&download_id);
        YTDLP_PROGRESS.remove(&download_id);

        match final_outcome {
            Ok(()) => {
                let resolved_path = final_output_path
                    .filter(|p| Path::new(p).is_file())
                    .unwrap_or_else(|| file_path.clone());

                if resolved_path != file_path {
                    let path_obj = Path::new(&resolved_path);
                    let new_name = path_obj
                        .file_name()
                        .and_then(|s| s.to_str())
                        .unwrap_or("video.mp4")
                        .to_string();
                    let new_ext = path_obj
                        .extension()
                        .and_then(|s| s.to_str())
                        .unwrap_or("mp4")
                        .to_ascii_lowercase();
                    let _ = DownloadRepository::update_file_location(
                        download_id,
                        &resolved_path,
                        &new_name,
                        &new_ext,
                    )
                    .await;
                }

                let final_size = tokio::fs::metadata(&resolved_path)
                    .await
                    .map(|m| m.len())
                    .unwrap_or(known_total);

                File::touch_download_ancestors(&resolved_path).await;

                let _ = DownloadRepository::update(
                    download_id,
                    UpdateDownload {
                        status: Some("completed".to_string()),
                        total_bytes: (final_size > 0).then_some(final_size as i64),
                        error_message: Some(String::new()),
                        ..Default::default()
                    },
                )
                .await;
                let _ = ChunkRepository::update_all(
                    download_id,
                    vec![UpdateChunk {
                        chunk_index: 0,
                        downloaded_bytes: Some(final_size as i64),
                        expected_hash: None,
                    }],
                )
                .await;
                Emitter::emit_event(&format!("downloaded_bytes_{download_id}"), final_size);
                Emitter::emit_event(&format!("wrote_bytes_{download_id}"), final_size);
            }
            Err(reason) if reason == "paused" => {
                let _ = DownloadRepository::update(
                    download_id,
                    UpdateDownload {
                        status: Some("paused".to_string()),
                        ..Default::default()
                    },
                )
                .await;
            }
            Err(err_msg) => {
                let clean_err = format_probe_error(primary_err.as_deref().unwrap_or(&err_msg));
                let _ = DownloadRepository::update(
                    download_id,
                    UpdateDownload {
                        status: Some("failed".to_string()),
                        error_message: Some(clean_err),
                        ..Default::default()
                    },
                )
                .await;
            }
        }

        if let Ok(dl) = DownloadRepository::find(download_id).await {
            Emitter::emit_event("download_item", dl);
        }
    });

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_video_and_playlist_urls_without_catching_direct_files() {
        assert!(is_supported_video_site_url(
            "https://www.instagram.com/reels/DhlaIH5uGiI/"
        ));
        assert!(is_supported_video_site_url(
            "https://www.instagram.com/reel/abc123/"
        ));
        assert!(is_supported_video_site_url(
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
        ));
        assert!(is_supported_video_site_url(
            "https://www.youtube.com/playlist?list=PL12345"
        ));
        assert!(is_supported_video_site_url("https://youtu.be/dQw4w9WgXcQ"));
        assert!(is_supported_video_site_url(
            "https://www.tiktok.com/@user/video/7123456789"
        ));
        assert!(is_supported_video_site_url(
            "https://x.com/user/status/1234567890"
        ));
        assert!(!is_supported_video_site_url(
            "https://cdn.example.com/archive.rar"
        ));
        assert!(!is_supported_video_site_url(
            "https://cdn.example.com/movie.mp4"
        ));

        assert!(is_playlist_url(
            "https://www.youtube.com/playlist?list=PL12345"
        ));
        assert!(is_playlist_url(
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL12345"
        ));
        assert!(!is_playlist_url(
            "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
        ));
        assert!(!is_playlist_url(
            "https://www.instagram.com/reels/DhlaIH5uGiI/"
        ));
    }
}

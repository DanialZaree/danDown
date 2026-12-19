use std::{path::Path, sync::Arc};

use serde::Serialize;
use tauri::Manager;

use crate::{
    aria2::{self, Aria2StatusInfo},
    checksum::{self, FileChecksumDto},
    dispatch,
    engine::EngineState,
    manager::{BatchResult, DownloadOptions, DownloadsManager},
    models::{Download, DownloadChunk},
    repository::{chunk::ChunkRepository, download::DownloadRepository, engine::EngineRepository},
    ytdlp::{self, PlaylistProbeInfo, VideoProbeInfo, YtdlpStatusInfo},
};

#[derive(Debug, Serialize)]
pub struct DownloadDetailsDto {
    pub download: Download,
    pub engine: String,
    pub chunks: Vec<DownloadChunk>,
}

const DISABLED_STARTUP_MARKER: &str = "autostart_user_disabled";

#[cfg(target_os = "macos")]
fn launch_agent_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    app.path()
        .home_dir()
        .ok()
        .map(|h| h.join("Library/LaunchAgents/com.dandown.app.plist"))
}

#[cfg(all(unix, not(target_os = "macos")))]
fn autostart_desktop_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    app.path()
        .home_dir()
        .ok()
        .map(|h| h.join(".config/autostart/dandown.desktop"))
}

pub fn is_startup_registered(app: &tauri::AppHandle) -> bool {
    #[cfg(target_os = "windows")]
    {
        let _ = app;
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        std::process::Command::new("reg.exe")
            .args([
                "query",
                r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
                "/v",
                "danDown",
            ])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    }
    #[cfg(target_os = "macos")]
    {
        launch_agent_path(app).map(|p| p.is_file()).unwrap_or(false)
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        autostart_desktop_path(app)
            .map(|p| p.is_file())
            .unwrap_or(false)
    }
}

pub fn apply_startup_registration(app: &tauri::AppHandle, enabled: bool) -> Result<bool, String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let exe_str = exe.to_string_lossy().trim_start_matches(r"\\?\").to_string();

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        if enabled {
            let cmd_val = format!("\"{exe_str}\" --background");
            let out = std::process::Command::new("reg.exe")
                .args([
                    "add",
                    r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
                    "/v",
                    "danDown",
                    "/t",
                    "REG_SZ",
                    "/d",
                    &cmd_val,
                    "/f",
                ])
                .creation_flags(CREATE_NO_WINDOW)
                .output()
                .map_err(|e| e.to_string())?;
            if !out.status.success() {
                return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
            }
        } else {
            let _ = std::process::Command::new("reg.exe")
                .args([
                    "delete",
                    r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run",
                    "/v",
                    "danDown",
                    "/f",
                ])
                .creation_flags(CREATE_NO_WINDOW)
                .output();
        }
    }

    #[cfg(target_os = "macos")]
    {
        if let Some(plist_path) = launch_agent_path(app) {
            if enabled {
                if let Some(parent) = plist_path.parent() {
                    let _ = std::fs::create_dir_all(parent);
                }
                let plist = format!(
                    r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>com.dandown.app</string>
<key>ProgramArguments</key><array><string>{exe_str}</string><string>--background</string></array>
<key>RunAtLoad</key><true/>
</dict></plist>
"#
                );
                std::fs::write(&plist_path, plist).map_err(|e| e.to_string())?;
            } else {
                let _ = std::fs::remove_file(&plist_path);
            }
        }
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if let Some(desktop_path) = autostart_desktop_path(app) {
            if enabled {
                if let Some(parent) = desktop_path.parent() {
                    let _ = std::fs::create_dir_all(parent);
                }
                let entry = format!(
                    "[Desktop Entry]\nType=Application\nName=danDown\nExec=\"{exe_str}\" --background\nX-GNOME-Autostart-enabled=true\n"
                );
                std::fs::write(&desktop_path, entry).map_err(|e| e.to_string())?;
            } else {
                let _ = std::fs::remove_file(&desktop_path);
            }
        }
    }

    if let Ok(data_dir) = app.path().app_data_dir() {
        let _ = std::fs::create_dir_all(&data_dir);
        let marker = data_dir.join(DISABLED_STARTUP_MARKER);
        if enabled {
            let _ = std::fs::remove_file(marker);
        } else {
            let _ = std::fs::write(marker, b"1");
        }
    }

    Ok(enabled)
}

pub fn ensure_default_startup(app: &tauri::AppHandle) {
    let disabled = app
        .path()
        .app_data_dir()
        .map(|d| d.join(DISABLED_STARTUP_MARKER).exists())
        .unwrap_or(false);
    if !disabled {
        let _ = apply_startup_registration(app, true);
    }
}

#[tauri::command]
pub fn get_startup_enabled(app: tauri::AppHandle) -> bool {
    is_startup_registered(&app)
}

#[tauri::command]
pub fn set_startup_enabled(app: tauri::AppHandle, enabled: bool) -> Result<bool, String> {
    apply_startup_registration(&app, enabled)
}

#[tauri::command]
pub async fn check_aria2_status(custom_path: Option<String>) -> Aria2StatusInfo {
    aria2::check_status(custom_path).await
}

#[tauri::command]
pub async fn open_extension_folder(app: tauri::AppHandle) -> Result<String, String> {
    let mut candidates = Vec::new();
    if let Ok(res_dir) = app.path().resource_dir() {
        candidates.push(res_dir.join("browser-extension"));
    }
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("browser-extension"));
        if let Some(parent) = cwd.parent() {
            candidates.push(parent.join("browser-extension"));
        }
    }

    let found = candidates
        .into_iter()
        .find(|p| p.is_dir())
        .ok_or_else(|| "browser-extension folder not found".to_string())?;

    let cleaned = found
        .to_string_lossy()
        .trim_start_matches(r"\\?\")
        .to_string();

    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer")
            .arg(&cleaned)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&cleaned)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&cleaned)
            .spawn()
            .map_err(|e| e.to_string())?;
    }

    Ok(cleaned)
}

fn spawn_os_open(path: &str) -> Result<(), String> {
    let cleaned = path.trim_start_matches(r"\\?\");
    let target = Path::new(cleaned);
    if !target.is_file() {
        return Err(format!("File not found: {cleaned}"));
    }
    #[cfg(target_os = "windows")]
    {
        let win_path = cleaned.replace('/', r"\");
        std::process::Command::new("explorer.exe")
            .arg(&win_path)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(cleaned)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(cleaned)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn reveal_download_file(path: String) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let cleaned = path.trim_start_matches(r"\\?\").replace('/', r"\");
        let target = Path::new(&cleaned);
        if target.exists() {
            std::process::Command::new("explorer.exe")
                .raw_arg(format!("/select,\"{cleaned}\""))
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .map_err(|e| e.to_string())?;
        } else if let Some(parent) = target.parent().filter(|p| p.is_dir()) {
            std::process::Command::new("explorer.exe")
                .arg(parent)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .map_err(|e| e.to_string())?;
        } else {
            return Err(format!("Folder not found for: {cleaned}"));
        }
        return Ok(());
    }
    #[cfg(target_os = "macos")]
    {
        let cleaned = path.trim_start_matches(r"\\?\");
        std::process::Command::new("open")
            .args(["-R", cleaned])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let cleaned = path.trim_start_matches(r"\\?\");
        let target = Path::new(cleaned);
        let dir = if target.is_dir() {
            target.to_path_buf()
        } else {
            target
                .parent()
                .map(Path::to_path_buf)
                .unwrap_or_else(|| Path::new(".").to_path_buf())
        };
        std::process::Command::new("xdg-open")
            .arg(dir)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(());
    }
}

fn is_self_installer_path(path: &str) -> bool {
    Path::new(path.trim_start_matches(r"\\?\"))
        .file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|name| {
            let lower = name.to_ascii_lowercase();
            lower.contains("dandown")
                && (lower.contains("setup")
                    || lower.contains("install")
                    || lower.ends_with(".msi")
                    || lower.ends_with(".dmg")
                    || lower.ends_with(".appimage")
                    || lower.ends_with(".deb")
                    || lower.ends_with(".rpm"))
        })
}

#[tauri::command]
pub async fn launch_installer(app: tauri::AppHandle, path: String) -> Result<(), String> {
    let cleaned = path.trim_start_matches(r"\\?\").to_string();
    if !Path::new(&cleaned).is_file() {
        return Err(format!("File not found: {path}"));
    }

    let ext_lower = Path::new(&cleaned)
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();

    #[cfg(target_os = "windows")]
    if matches!(ext_lower.as_str(), "exe" | "msi") {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;

        let win_path = cleaned.replace('/', r"\");

        if let Some(window) = app.get_webview_window("main") {
            let _ = window.hide();
        }

        let _ = tokio::time::timeout(std::time::Duration::from_millis(300), async {
            if let Some(engine_state) = app.try_state::<Arc<EngineState>>() {
                engine_state.shutdown_gracefully().await;
            }
            aria2::shutdown().await;
        })
        .await;

        for img in [
            "aria2c.exe",
            "aria2c-x86_64-pc-windows-msvc.exe",
            "yt-dlp.exe",
        ] {
            let _ = std::process::Command::new("taskkill")
                .args(["/F", "/IM", img, "/T"])
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .creation_flags(CREATE_NO_WINDOW)
                .status();
        }

        // Wait ~2s in a detached cmd process so danDown.exe exits and releases file locks
        // before ShellExecute (`start ""`) launches the installer with normal UI/UAC elevation.
        // Use raw_arg so Rust does not backslash-escape quotes for cmd.exe, and do NOT combine
        // CREATE_NO_WINDOW with DETACHED_PROCESS (invalid in CreateProcessW).
        let raw_cmd = if ext_lower == "msi" {
            r#"/C ping -n 3 127.0.0.1 >nul & start "" msiexec.exe /i "%DANDOWN_INSTALLER_PATH%""#
        } else {
            r#"/C ping -n 3 127.0.0.1 >nul & start "" "%DANDOWN_INSTALLER_PATH%""#
        };

        let launched = std::process::Command::new("cmd.exe")
            .raw_arg(raw_cmd)
            .env("DANDOWN_INSTALLER_PATH", &win_path)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP)
            .spawn();

        if let Err(err) = launched {
            spawn_os_open(&win_path).map_err(|open_err| format!("{err}; {open_err}"))?;
        }

        std::thread::spawn(|| {
            std::thread::sleep(std::time::Duration::from_millis(80));
            std::process::exit(0);
        });

        return Ok(());
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    if ext_lower == "appimage" {
        use std::os::unix::fs::PermissionsExt;
        if let Ok(meta) = std::fs::metadata(&cleaned) {
            let mut perms = meta.permissions();
            perms.set_mode(perms.mode() | 0o755);
            let _ = std::fs::set_permissions(&cleaned, perms);
        }
    }

    let _ = ext_lower;
    spawn_os_open(&cleaned)
}

#[tauri::command]
pub async fn add_new_download(url: String, options: DownloadOptions) -> Result<(), String> {
    DownloadsManager::add_new_download(url, options).await
}

#[tauri::command]
pub async fn add_batch_downloads(
    urls: Vec<String>,
    options: DownloadOptions,
) -> Result<BatchResult, String> {
    DownloadsManager::add_batch_downloads(urls, options).await
}

/// Imports `.torrent` files (via aria2 `addTorrent`) or `.txt` / `.lst` URL lists dropped
/// directly onto the danDown window.
#[tauri::command]
pub async fn import_dropped_files(
    app: tauri::AppHandle,
    paths: Vec<String>,
) -> Result<usize, String> {
    let mut queued = 0usize;

    for raw_path in paths {
        let path = Path::new(&raw_path);
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();

        if ext == "torrent" {
            let bytes = tokio::fs::read(path)
                .await
                .map_err(|e| format!("Failed to read torrent file: {e}"))?;
            let b64 = encode_base64(&bytes);
            if let Some(engine) = app.try_state::<Arc<EngineState>>() {
                engine.ensure_ready().map_err(|e| e.to_string())?;
                engine
                    .client
                    .add_torrent(b64, None)
                    .await
                    .map_err(|e| e.to_string())?;
                queued += 1;
            } else {
                return Err("aria2c sidecar is not running to import .torrent files".to_string());
            }
        } else if matches!(ext.as_str(), "txt" | "lst" | "urls") {
            let text = tokio::fs::read_to_string(path)
                .await
                .map_err(|e| format!("Failed to read URL list: {e}"))?;
            let urls: Vec<String> = text
                .lines()
                .map(str::trim)
                .filter(|line| {
                    let lower = line.to_ascii_lowercase();
                    lower.starts_with("http://")
                        || lower.starts_with("https://")
                        || lower.starts_with("ftp://")
                        || lower.starts_with("sftp://")
                        || lower.starts_with("magnet:?")
                })
                .map(str::to_string)
                .collect();

            if !urls.is_empty() {
                let opts = DownloadOptions {
                    file_path: None,
                    file_name: None,
                    chunk_count: 8,
                    proxy: None,
                    auth: None,
                    headers: None,
                    cookies: None,
                    speed_limit: None,
                    max_retries: Some(3),
                    delay_secs: None,
                    backoff_factor: Some(2.0),
                    timeout_secs: Some(30.0),
                    start_at_unix_ms: None,
                    engine: None,
                    aria2_path: None,
                };
                let res = DownloadsManager::add_batch_downloads(urls, opts).await?;
                queued += res.added;
            }
        }
    }

    Ok(queued)
}

fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3f) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((triple >> 6) & 0x3f) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(triple & 0x3f) as usize] as char
        } else {
            '='
        });
    }
    out
}

#[tauri::command]
pub async fn update_download_url(id: i64, url: String, resume: bool) -> Result<(), String> {
    DownloadsManager::refresh_download_url(id, url, resume).await
}

#[tauri::command]
pub async fn get_download_list() -> Result<Vec<Download>, String> {
    DownloadRepository::find_all(None)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn pause_download(id: i64) {
    let _ = dispatch!(registry, PauseDownload, (id));
}

#[tauri::command]
pub fn resume_download(id: i64) {
    let _ = dispatch!(registry, ResumeDownload, (id));
}

#[tauri::command]
pub fn remove_download(id: i64, remove_file: bool) {
    let _ = dispatch!(registry, RemoveDownload, (id, remove_file));
}

#[tauri::command]
pub async fn open_download_file(app: tauri::AppHandle, path: String) -> Result<(), String> {
    if is_self_installer_path(&path) {
        return launch_installer(app, path).await;
    }
    spawn_os_open(&path)
}

#[tauri::command]
pub async fn get_download_details(id: i64) -> Result<DownloadDetailsDto, String> {
    let download = DownloadRepository::find(id)
        .await
        .map_err(|e| e.to_string())?;
    let engine = EngineRepository::get(id)
        .await
        .ok()
        .flatten()
        .map(|(e, _)| e)
        .unwrap_or_else(|| "native".to_string());
    let chunks = ChunkRepository::find_all(id).await.unwrap_or_default();
    Ok(DownloadDetailsDto {
        download,
        engine,
        chunks,
    })
}

#[tauri::command]
pub async fn compute_file_checksum(path: String) -> Result<FileChecksumDto, String> {
    let clean = path.trim_start_matches(r"\\?\");
    checksum::compute_checksums(Path::new(clean)).await
}

#[tauri::command]
pub async fn set_global_speed_limit(limit_kbps: u64) -> Result<(), String> {
    crate::manager::bandwidth::set_user_global_limit_bps(limit_kbps.saturating_mul(1024));
    aria2::set_global_speed_limit(limit_kbps).await;
    Ok(())
}

#[tauri::command]
pub async fn execute_post_download_action(
    app: tauri::AppHandle,
    action: String,
) -> Result<(), String> {
    match action.trim().to_ascii_lowercase().as_str() {
        "quit" => {
            app.exit(0);
            Ok(())
        }
        "sleep" => {
            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                const CREATE_NO_WINDOW: u32 = 0x0800_0000;
                std::process::Command::new("rundll32.exe")
                    .args(["powrprof.dll,SetSuspendState", "0,1,0"])
                    .creation_flags(CREATE_NO_WINDOW)
                    .spawn()
                    .map_err(|e| e.to_string())?;
            }
            #[cfg(target_os = "macos")]
            {
                std::process::Command::new("pmset")
                    .args(["sleepnow"])
                    .spawn()
                    .map_err(|e| e.to_string())?;
            }
            #[cfg(all(unix, not(target_os = "macos")))]
            {
                std::process::Command::new("systemctl")
                    .args(["suspend"])
                    .spawn()
                    .map_err(|e| e.to_string())?;
            }
            Ok(())
        }
        "shutdown" => {
            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                const CREATE_NO_WINDOW: u32 = 0x0800_0000;
                std::process::Command::new("shutdown")
                    .args(["/s", "/t", "0"])
                    .creation_flags(CREATE_NO_WINDOW)
                    .spawn()
                    .map_err(|e| e.to_string())?;
            }
            #[cfg(target_os = "macos")]
            {
                std::process::Command::new("osascript")
                    .args(["-e", "tell app \"System Events\" to shut down"])
                    .spawn()
                    .map_err(|e| e.to_string())?;
            }
            #[cfg(all(unix, not(target_os = "macos")))]
            {
                std::process::Command::new("systemctl")
                    .args(["poweroff"])
                    .spawn()
                    .map_err(|e| e.to_string())?;
            }
            Ok(())
        }
        _ => Ok(()),
    }
}

#[tauri::command]
pub async fn check_ytdlp_status(custom_path: Option<String>) -> YtdlpStatusInfo {
    ytdlp::check_status(custom_path).await
}

#[tauri::command]
pub async fn update_ytdlp() -> Result<YtdlpStatusInfo, String> {
    ytdlp::update_ytdlp().await
}

#[tauri::command]
pub async fn install_ffmpeg() -> Result<String, String> {
    ytdlp::install_ffmpeg().await
}

#[tauri::command]
pub async fn probe_video_formats(
    url: String,
    custom_path: Option<String>,
    cookies_browser: Option<String>,
    cookies_file: Option<String>,
) -> Result<VideoProbeInfo, String> {
    ytdlp::probe_formats(url, custom_path, cookies_browser, cookies_file).await
}

#[tauri::command]
pub async fn probe_video_playlist(
    url: String,
    custom_path: Option<String>,
    cookies_browser: Option<String>,
    cookies_file: Option<String>,
) -> Result<PlaylistProbeInfo, String> {
    ytdlp::probe_playlist(url, custom_path, cookies_browser, cookies_file).await
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn download_video_with_ytdlp(
    url: String,
    format_id: String,
    title: Option<String>,
    save_dir: Option<String>,
    custom_path: Option<String>,
    cookies_browser: Option<String>,
    cookies_file: Option<String>,
    extractor_args: Option<String>,
    estimated_size: Option<u64>,
    start_paused: Option<bool>,
) -> Result<i64, String> {
    ytdlp::start_ytdlp_download_with_pause(
        url,
        format_id,
        title,
        save_dir,
        custom_path,
        cookies_browser,
        cookies_file,
        extractor_args,
        estimated_size,
        start_paused.unwrap_or(false),
    )
    .await
}

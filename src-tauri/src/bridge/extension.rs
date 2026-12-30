use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        RwLock,
    },
};

use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use tauri::Manager;
use tokio::{io::AsyncWriteExt, net::TcpStream};

use super::{handlers::BridgeResponse, persisted_cookies_path};
use crate::registry::Registry;
const CHROME_EXTENSION_ID: &str = "jhknfnjnndeaiccohmnkoffkgffbhoab";
const FIREFOX_EXTENSION_ID: &str = "dandown@danialzaree.dev";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub(super) struct ExtBannerState {
    pub(super) dismissed: bool,
    pub(super) seen_connected: bool,
}

#[derive(Debug, Serialize)]
pub(super) struct ExtensionStatusResponse {
    pub(super) connected: bool,
    pub(super) installed: bool,
    pub(super) dismissed: bool,
}

pub(super) static EXT_CONNECTED_SESSION: AtomicBool = AtomicBool::new(false);
static EXT_BANNER_STATE: Lazy<RwLock<Option<ExtBannerState>>> = Lazy::new(|| RwLock::new(None));

tokio::task_local! {
    pub(super) static REQUEST_ORIGIN: Option<String>;
}

fn ext_banner_state_path() -> Option<PathBuf> {
    Registry::get_state()
        .app_handle
        .path()
        .app_local_data_dir()
        .ok()
        .map(|d| d.join("ext_banner_state.json"))
}

pub(super) fn load_ext_banner_state() -> ExtBannerState {
    if let Ok(guard) = EXT_BANNER_STATE.read() {
        if let Some(state) = guard.as_ref() {
            return state.clone();
        }
    }
    let loaded = ext_banner_state_path()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|raw| serde_json::from_str::<ExtBannerState>(&raw).ok())
        .unwrap_or_default();
    if let Ok(mut guard) = EXT_BANNER_STATE.write() {
        *guard = Some(loaded.clone());
    }
    loaded
}

fn save_ext_banner_state(state: &ExtBannerState) {
    if let Ok(mut guard) = EXT_BANNER_STATE.write() {
        *guard = Some(state.clone());
    }
    if let Some(path) = ext_banner_state_path() {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if let Ok(json) = serde_json::to_vec_pretty(state) {
            let _ = std::fs::write(path, json);
        }
    }
}

pub(super) fn is_allowed_bridge_origin(origin: &str) -> bool {
    let clean = origin.trim();
    if clean.is_empty() || clean.contains('\r') || clean.contains('\n') {
        return false;
    }
    let lower = clean.to_ascii_lowercase();
    lower.starts_with("chrome-extension://")
        || lower.starts_with("moz-extension://")
        || lower.starts_with("safari-web-extension://")
        || lower.starts_with("extension://")
        || lower.starts_with("tauri://")
        || lower == "http://tauri.localhost"
        || lower == "https://tauri.localhost"
        || lower.starts_with("http://tauri.localhost:")
        || lower.starts_with("https://tauri.localhost:")
        || lower == "http://localhost"
        || lower.starts_with("http://localhost:")
        || lower == "http://127.0.0.1"
        || lower.starts_with("http://127.0.0.1:")
}

pub(super) fn mark_extension_connected() {
    let was_connected = EXT_CONNECTED_SESSION.swap(true, Ordering::Relaxed);
    if !was_connected {
        let mut state = load_ext_banner_state();
        if !state.seen_connected {
            state.seen_connected = true;
            save_ext_banner_state(&state);
        }
    }
}

pub(super) fn mark_extension_banner_dismissed() {
    let mut state = load_ext_banner_state();
    if !state.dismissed {
        state.dismissed = true;
        save_ext_banner_state(&state);
    }
}

fn has_chromium_extension_in_user_data(user_data_dir: &PathBuf) -> bool {
    let Ok(entries) = std::fs::read_dir(user_data_dir) else {
        return false;
    };
    for entry in entries.flatten() {
        let profile_dir = entry.path();
        if !profile_dir.is_dir() {
            continue;
        }
        if profile_dir
            .join("Extensions")
            .join(CHROME_EXTENSION_ID)
            .is_dir()
        {
            return true;
        }
    }
    false
}

fn has_firefox_extension_in_profiles(profiles_root: &PathBuf) -> bool {
    let Ok(entries) = std::fs::read_dir(profiles_root) else {
        return false;
    };
    let xpi_name = format!("{FIREFOX_EXTENSION_ID}.xpi");
    for entry in entries.flatten() {
        let profile_dir = entry.path();
        if !profile_dir.is_dir() {
            continue;
        }
        let ext_dir = profile_dir.join("extensions");
        if ext_dir.join(&xpi_name).is_file() || ext_dir.join(FIREFOX_EXTENSION_ID).is_dir() {
            return true;
        }
    }
    false
}

pub(super) fn detect_installed_browser_extension() -> bool {
    if persisted_cookies_path().is_some_and(|p| p.is_file()) {
        return true;
    }

    let mut chromium_dirs: Vec<PathBuf> = Vec::new();
    let mut firefox_dirs: Vec<PathBuf> = Vec::new();

    #[cfg(target_os = "windows")]
    {
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            let base = PathBuf::from(local);
            chromium_dirs.push(base.join("Google").join("Chrome").join("User Data"));
            chromium_dirs.push(base.join("Microsoft").join("Edge").join("User Data"));
            chromium_dirs.push(
                base.join("BraveSoftware")
                    .join("Brave-Browser")
                    .join("User Data"),
            );
            chromium_dirs.push(base.join("Vivaldi").join("User Data"));
            chromium_dirs.push(base.join("Chromium").join("User Data"));
        }
        if let Ok(roaming) = std::env::var("APPDATA") {
            let base = PathBuf::from(roaming);
            chromium_dirs.push(base.join("Opera Software").join("Opera Stable"));
            chromium_dirs.push(base.join("Opera Software").join("Opera GX Stable"));
            firefox_dirs.push(base.join("Mozilla").join("Firefox").join("Profiles"));
        }
    }

    #[cfg(target_os = "macos")]
    {
        if let Ok(home) = std::env::var("HOME") {
            let app_support = PathBuf::from(home)
                .join("Library")
                .join("Application Support");
            chromium_dirs.push(app_support.join("Google").join("Chrome"));
            chromium_dirs.push(app_support.join("Microsoft Edge"));
            chromium_dirs.push(app_support.join("BraveSoftware").join("Brave-Browser"));
            chromium_dirs.push(app_support.join("Vivaldi"));
            chromium_dirs.push(app_support.join("Chromium"));
            firefox_dirs.push(app_support.join("Firefox").join("Profiles"));
        }
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if let Ok(home) = std::env::var("HOME") {
            let home_dir = PathBuf::from(home);
            let config = home_dir.join(".config");
            chromium_dirs.push(config.join("google-chrome"));
            chromium_dirs.push(config.join("microsoft-edge"));
            chromium_dirs.push(config.join("BraveSoftware").join("Brave-Browser"));
            chromium_dirs.push(config.join("vivaldi"));
            chromium_dirs.push(config.join("chromium"));
            firefox_dirs.push(home_dir.join(".mozilla").join("firefox"));
        }
    }

    for dir in &chromium_dirs {
        if dir.is_dir()
            && (dir.join("Extensions").join(CHROME_EXTENSION_ID).is_dir()
                || has_chromium_extension_in_user_data(dir))
        {
            return true;
        }
    }

    for dir in &firefox_dirs {
        if dir.is_dir() && has_firefox_extension_in_profiles(dir) {
            return true;
        }
    }

    false
}

pub(super) async fn write_forbidden(stream: &mut TcpStream) -> std::io::Result<()> {
    let body = br#"{"ok":false,"message":"Forbidden origin"}"#;
    let head = format!(
        "HTTP/1.1 403 Forbidden\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes()).await?;
    stream.write_all(body).await
}

pub(super) async fn write_cors_preflight(stream: &mut TcpStream, origin: Option<&str>) -> std::io::Result<()> {
    let allow_origin = origin
        .filter(|o| is_allowed_bridge_origin(o))
        .unwrap_or("http://tauri.localhost");
    let resp = format!(
        "HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: {allow_origin}\r\nVary: Origin\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(resp.as_bytes()).await
}

pub(super) async fn write_json(
    stream: &mut TcpStream,
    status: u16,
    ok: bool,
    message: &str,
    download_id: Option<i64>,
) -> std::io::Result<()> {
    write_raw_json(
        stream,
        status,
        &BridgeResponse {
            ok,
            message: message.to_string(),
            download_id,
        },
    )
    .await
}

pub(super) async fn write_raw_json<T: Serialize>(
    stream: &mut TcpStream,
    status: u16,
    value: &T,
) -> std::io::Result<()> {
    let status_text = match status {
        200 => "OK",
        400 => "Bad Request",
        404 => "Not Found",
        413 => "Payload Too Large",
        _ => "Error",
    };
    let body = serde_json::to_vec(value).unwrap_or_default();

    let cors_header = REQUEST_ORIGIN
        .try_with(|opt| opt.clone())
        .ok()
        .flatten()
        .filter(|o| is_allowed_bridge_origin(o))
        .map(|o| format!("Access-Control-Allow-Origin: {o}\r\nVary: Origin\r\n"))
        .unwrap_or_default();

    let head = format!(
        "HTTP/1.1 {status} {status_text}\r\nContent-Type: application/json\r\n{cors_header}Content-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes()).await?;
    stream.write_all(&body).await
}

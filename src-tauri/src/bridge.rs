//! Local-only HTTP bridge (`127.0.0.1:17890`) used by the danDown Browser Extension
//! to probe URLs, hand off intercepted downloads, query live download & chunk progress,
//! and control pause/resume/cancel/open actions directly from the capture popup.

use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        RwLock,
    },
    time::Duration,
};

use log::{debug, warn};
use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use tauri::Manager;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
};

use crate::{
    aria2, dispatch,
    manager::{DownloadOptions, DownloadsManager},
    registry::Registry,
    repository::{chunk::ChunkRepository, download::DownloadRepository},
};

pub const BRIDGE_ADDR: &str = "127.0.0.1:17890";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AppDefaultsPayload {
    pub default_download_dir: Option<String>,
    pub chunk_count: i64,
    pub auto_categorize_folders: bool,
    pub duplicate_policy: String,
    pub global_speed_limit_kbps: u64,
    pub ext_auto_intercept: bool,
    pub ext_show_popup: bool,
    pub ext_floating_button: bool,
    pub ext_selection_pill: bool,
    pub ext_min_capture_mb: f64,
    pub ext_ignored_domains: Vec<String>,
    pub ext_ignored_exts: Vec<String>,
}

impl Default for AppDefaultsPayload {
    fn default() -> Self {
        Self {
            default_download_dir: None,
            chunk_count: 8,
            auto_categorize_folders: true,
            duplicate_policy: "rename".to_string(),
            global_speed_limit_kbps: 0,
            ext_auto_intercept: true,
            ext_show_popup: true,
            ext_floating_button: false,
            ext_selection_pill: true,
            ext_min_capture_mb: 0.0,
            ext_ignored_domains: Vec::new(),
            ext_ignored_exts: Vec::new(),
        }
    }
}

static APP_DEFAULTS: Lazy<RwLock<AppDefaultsPayload>> =
    Lazy::new(|| RwLock::new(AppDefaultsPayload::default()));

static EXTENSION_COOKIES: Lazy<RwLock<String>> = Lazy::new(|| RwLock::new(String::new()));

const CHROME_EXTENSION_ID: &str = "jhknfnjnndeaiccohmnkoffkgffbhoab";
const FIREFOX_EXTENSION_ID: &str = "dandown@danialzaree.dev";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct ExtBannerState {
    dismissed: bool,
    seen_connected: bool,
}

#[derive(Debug, Serialize)]
struct ExtensionStatusResponse {
    connected: bool,
    installed: bool,
    dismissed: bool,
}

static EXT_CONNECTED_SESSION: AtomicBool = AtomicBool::new(false);
static EXT_BANNER_STATE: Lazy<RwLock<Option<ExtBannerState>>> = Lazy::new(|| RwLock::new(None));

tokio::task_local! {
    static REQUEST_ORIGIN: Option<String>;
}

fn ext_banner_state_path() -> Option<PathBuf> {
    Registry::get_state()
        .app_handle
        .path()
        .app_local_data_dir()
        .ok()
        .map(|d| d.join("ext_banner_state.json"))
}

fn load_ext_banner_state() -> ExtBannerState {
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

fn is_allowed_bridge_origin(origin: &str) -> bool {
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

fn mark_extension_connected() {
    let was_connected = EXT_CONNECTED_SESSION.swap(true, Ordering::Relaxed);
    if !was_connected {
        let mut state = load_ext_banner_state();
        if !state.seen_connected {
            state.seen_connected = true;
            save_ext_banner_state(&state);
        }
    }
}

fn mark_extension_banner_dismissed() {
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

fn detect_installed_browser_extension() -> bool {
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

fn persisted_cookies_path() -> Option<std::path::PathBuf> {
    Registry::get_state()
        .app_handle
        .path()
        .app_local_data_dir()
        .ok()
        .map(|d| d.join("ext_cookies.txt"))
}

pub fn get_extension_netscape_cookies() -> String {
    if let Ok(guard) = EXTENSION_COOKIES.read() {
        if !guard.trim().is_empty() {
            return guard.clone();
        }
    }
    if let Some(path) = persisted_cookies_path() {
        if let Ok(meta) = std::fs::metadata(&path) {
            let fresh = meta
                .modified()
                .ok()
                .and_then(|m| m.elapsed().ok())
                .is_some_and(|age| age < Duration::from_secs(30 * 24 * 3600));
            if fresh {
                if let Ok(content) = std::fs::read_to_string(&path) {
                    if !content.trim().is_empty() {
                        if let Ok(mut guard) = EXTENSION_COOKIES.write() {
                            *guard = content.clone();
                        }
                        return content;
                    }
                }
            }
        }
    }
    String::new()
}

pub fn save_session_cookies(netscape_cookies: String) {
    if let Some(path) = persisted_cookies_path() {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let _ = std::fs::write(&path, netscape_cookies.as_bytes());
    }
    if let Ok(mut guard) = EXTENSION_COOKIES.write() {
        *guard = netscape_cookies;
    }
}

pub fn current_app_defaults() -> AppDefaultsPayload {
    APP_DEFAULTS.read().map(|g| g.clone()).unwrap_or_default()
}

#[derive(Debug, Deserialize)]
struct CookiesSyncPayload {
    netscape_cookies: String,
}

#[derive(Debug, Deserialize)]
struct ExtensionCapturePayload {
    url: String,
    title: Option<String>,
    file_path: Option<String>,
    referrer: Option<String>,
    user_agent: Option<String>,
    cookie_header: Option<String>,
    headers: Option<HashMap<String, String>>,
    chunk_count: Option<i64>,
    start_paused: Option<bool>,
    format_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct OpenVideoDialogPayload {
    url: String,
}

#[derive(Debug, Serialize)]
struct BridgeResponse {
    ok: bool,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    download_id: Option<i64>,
}

#[derive(Debug, Serialize)]
struct ProbeResponse {
    ok: bool,
    content_length: Option<u64>,
    content_type: Option<String>,
    file_name: Option<String>,
    supports_range: bool,
}

#[derive(Debug, Serialize)]
struct PickFolderResponse {
    ok: bool,
    path: Option<String>,
}

#[derive(Debug, Serialize)]
struct DownloadSummaryItem {
    id: i64,
    file_name: String,
    status: String,
    downloaded_bytes: u64,
    total_bytes: u64,
    file_exist: bool,
    url: String,
    extension: String,
}

#[derive(Debug, Serialize)]
struct DownloadsListResponse {
    ok: bool,
    downloads: Vec<DownloadSummaryItem>,
}

#[derive(Debug, Serialize)]
struct ChunkStatusItem {
    index: i64,
    downloaded_bytes: u64,
    total_bytes: u64,
    status: String,
}

#[derive(Debug, Serialize)]
struct DownloadStatusResponse {
    ok: bool,
    download_id: i64,
    file_name: String,
    file_path: String,
    url: String,
    content_type: String,
    status: String,
    downloaded_bytes: u64,
    total_bytes: u64,
    speed_bps: u64,
    disk_speed_bps: u64,
    eta_secs: u64,
    supports_range: bool,
    chunk_count: i64,
    chunks: Vec<ChunkStatusItem>,
    error_message: Option<String>,
}

pub fn spawn_browser_bridge() {
    tokio::spawn(async move {
        let listener = match TcpListener::bind(BRIDGE_ADDR).await {
            Ok(l) => {
                debug!("danDown browser bridge listening on http://{BRIDGE_ADDR}");
                l
            }
            Err(err) => {
                warn!("Could not bind browser bridge on {BRIDGE_ADDR}: {err}");
                return;
            }
        };

        loop {
            let Ok((stream, _)) = listener.accept().await else {
                continue;
            };
            tokio::spawn(handle_connection(stream));
        }
    });
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Ok(hi), Ok(lo)) = (
                u8::from_str_radix(&input[i + 1..i + 2], 16),
                u8::from_str_radix(&input[i + 2..i + 3], 16),
            ) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        } else if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn parse_query(raw_path: &str) -> (&str, HashMap<String, String>) {
    let mut map = HashMap::new();
    let Some((path, query)) = raw_path.split_once('?') else {
        return (raw_path, map);
    };
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            map.insert(percent_decode(k), percent_decode(v));
        }
    }
    (path, map)
}

async fn handle_connection(mut stream: TcpStream) {
    let mut buf = Vec::with_capacity(4096);
    let mut tmp = [0u8; 2048];
    let header_end = loop {
        match stream.read(&mut tmp).await {
            Ok(0) | Err(_) => return,
            Ok(n) => {
                buf.extend_from_slice(&tmp[..n]);
                if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    break pos + 4;
                }
                if buf.len() > 512 * 1024 {
                    return;
                }
            }
        }
    };

    let head_str = String::from_utf8_lossy(&buf[..header_end]).into_owned();
    let mut lines = head_str.lines();
    let req_line = lines.next().unwrap_or("");
    let mut parts = req_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let raw_path = parts.next().unwrap_or("");
    let (path, query) = parse_query(raw_path);

    let mut content_length = 0usize;
    let mut origin_header: Option<String> = None;
    for l in lines {
        if let Some((k, v)) = l.split_once(':') {
            let key = k.trim();
            if key.eq_ignore_ascii_case("content-length") {
                if let Ok(parsed) = v.trim().parse::<usize>() {
                    content_length = parsed;
                }
            } else if key.eq_ignore_ascii_case("origin") {
                origin_header = Some(v.trim().to_ascii_lowercase());
            }
        }
    }

    if let Some(origin) = origin_header.as_deref() {
        if !is_allowed_bridge_origin(origin) {
            let _ = write_forbidden(&mut stream).await;
            return;
        }
        if origin.starts_with("chrome-extension://")
            || origin.starts_with("moz-extension://")
            || origin.starts_with("safari-web-extension://")
            || origin.starts_with("extension://")
        {
            mark_extension_connected();
        }
    }

    if content_length > 512 * 1024 {
        let _ = write_json(&mut stream, 413, false, "Payload too large", None).await;
        return;
    }

    while buf.len() < header_end + content_length {
        match stream.read(&mut tmp).await {
            Ok(0) | Err(_) => break,
            Ok(n) => buf.extend_from_slice(&tmp[..n]),
        }
    }

    if method == "OPTIONS" {
        let _ = write_cors_preflight(&mut stream, origin_header.as_deref()).await;
        return;
    }

    let origin_for_task = origin_header.clone();
    REQUEST_ORIGIN
        .scope(origin_for_task, async move {
            handle_authorized_request(stream, method, path, query, buf, header_end, content_length)
                .await;
        })
        .await;
}

async fn handle_authorized_request(
    mut stream: TcpStream,
    method: &str,
    path: &str,
    query: HashMap<String, String>,
    buf: Vec<u8>,
    header_end: usize,
    content_length: usize,
) {

    match (method, path) {
        ("GET", "/ping") => {
            let _ = write_json(&mut stream, 200, true, "danDown bridge online", None).await;
        }
        ("GET", "/extension-status") => {
            let state = load_ext_banner_state();
            let connected = EXT_CONNECTED_SESSION.load(Ordering::Relaxed);
            let installed =
                connected || state.seen_connected || detect_installed_browser_extension();
            let resp = ExtensionStatusResponse {
                connected,
                installed,
                dismissed: state.dismissed,
            };
            let _ = write_raw_json(&mut stream, 200, &resp).await;
        }
        ("POST", "/extension-banner/dismiss") => {
            mark_extension_banner_dismissed();
            let _ = write_json(&mut stream, 200, true, "Extension banner dismissed", None).await;
        }
        ("GET", "/downloads") => {
            handle_downloads_list(&mut stream).await;
        }
        ("GET", "/defaults") => {
            mark_extension_connected();
            let payload = current_app_defaults();
            let _ = write_raw_json(&mut stream, 200, &payload).await;
        }
        ("POST", "/defaults") => {
            let body = &buf[header_end..buf.len().min(header_end + content_length)];
            if let Ok(parsed) = serde_json::from_slice::<AppDefaultsPayload>(body) {
                let speed_bps = parsed.global_speed_limit_kbps.saturating_mul(1024);
                if let Ok(mut guard) = APP_DEFAULTS.write() {
                    guard.default_download_dir = parsed
                        .default_download_dir
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(String::from);
                    guard.chunk_count = parsed.chunk_count.clamp(1, 16);
                    guard.auto_categorize_folders = parsed.auto_categorize_folders;
                    guard.duplicate_policy =
                        match parsed.duplicate_policy.trim().to_ascii_lowercase().as_str() {
                            "overwrite" => "overwrite".to_string(),
                            "skip" => "skip".to_string(),
                            _ => "rename".to_string(),
                        };
                    guard.global_speed_limit_kbps = parsed.global_speed_limit_kbps;
                    guard.ext_auto_intercept = parsed.ext_auto_intercept;
                    guard.ext_show_popup = parsed.ext_show_popup;
                    guard.ext_floating_button = parsed.ext_floating_button;
                    guard.ext_selection_pill = parsed.ext_selection_pill;
                    guard.ext_min_capture_mb = parsed.ext_min_capture_mb.clamp(0.0, 1024.0);
                    guard.ext_ignored_domains = parsed
                        .ext_ignored_domains
                        .into_iter()
                        .map(|s| s.trim().to_ascii_lowercase())
                        .filter(|s| !s.is_empty())
                        .collect();
                    guard.ext_ignored_exts = parsed
                        .ext_ignored_exts
                        .into_iter()
                        .map(|s| s.trim().trim_start_matches('.').to_ascii_lowercase())
                        .filter(|s| !s.is_empty())
                        .collect();
                }
                crate::manager::bandwidth::set_user_global_limit_bps(speed_bps);
                let _ = write_json(&mut stream, 200, true, "Defaults synced", None).await;
            } else {
                let _ = write_json(&mut stream, 400, false, "Invalid defaults payload", None).await;
            }
        }
        ("POST", "/cookies") => {
            mark_extension_connected();
            let body = &buf[header_end..buf.len().min(header_end + content_length)];
            if let Ok(parsed) = serde_json::from_slice::<CookiesSyncPayload>(body) {
                save_session_cookies(parsed.netscape_cookies);
                let _ = write_json(&mut stream, 200, true, "Cookies synced", None).await;
            } else {
                let _ = write_json(&mut stream, 400, false, "Invalid cookies payload", None).await;
            }
        }
        ("GET", "/probe") => {
            mark_extension_connected();
            let Some(url) = query.get("url").cloned().filter(|u| !u.is_empty()) else {
                let _ = write_json(&mut stream, 400, false, "Missing url parameter", None).await;
                return;
            };
            handle_probe(&mut stream, &url).await;
        }
        ("POST", "/show") => {
            use tauri::Manager;
            let handle = Registry::get_state().app_handle.clone();
            let main_handle = handle.clone();
            let _ = handle.run_on_main_thread(move || {
                if let Some(win) = main_handle.get_webview_window("main") {
                    let _ = win.set_skip_taskbar(false);
                    let _ = win.show();
                    let _ = win.unminimize();
                    let _ = win.set_focus();
                }
            });
            let _ = write_json(&mut stream, 200, true, "danDown window shown", None).await;
        }
        ("POST", "/open-video-dialog") => {
            use tauri::Manager;
            let body = &buf[header_end..buf.len().min(header_end + content_length)];
            if let Ok(parsed) = serde_json::from_slice::<OpenVideoDialogPayload>(body) {
                let target_url = parsed.url.trim().to_string();
                if target_url.is_empty() {
                    let _ = write_json(&mut stream, 400, false, "Missing url", None).await;
                    return;
                }
                let handle = Registry::get_state().app_handle.clone();
                let main_handle = handle.clone();
                let _ = handle.run_on_main_thread(move || {
                    if let Some(win) = main_handle.get_webview_window("main") {
                        let _ = win.set_skip_taskbar(false);
                        let _ = win.show();
                        let _ = win.unminimize();
                        let _ = win.set_focus();
                    }
                });
                crate::emitter::Emitter::emit_event("open_video_dialog", target_url);
                let _ = write_json(&mut stream, 200, true, "Opened video dialog", None).await;
            } else {
                let _ = write_json(&mut stream, 400, false, "Invalid payload", None).await;
            }
        }
        ("POST", "/pick-folder") => {
            let dir = query.get("dir").cloned();
            handle_pick_folder(&mut stream, dir).await;
        }
        ("GET", "/status") => {
            let Some(id) = query.get("id").and_then(|v| v.parse::<i64>().ok()) else {
                let _ = write_json(&mut stream, 400, false, "Missing id parameter", None).await;
                return;
            };
            handle_status(&mut stream, id).await;
        }
        ("POST", "/pause") => {
            let Some(id) = query.get("id").and_then(|v| v.parse::<i64>().ok()) else {
                let _ = write_json(&mut stream, 400, false, "Missing id parameter", None).await;
                return;
            };
            let _ = dispatch!(registry, PauseDownload, (id));
            let _ = write_json(&mut stream, 200, true, "Download paused", Some(id)).await;
        }
        ("POST", "/resume") => {
            let Some(id) = query.get("id").and_then(|v| v.parse::<i64>().ok()) else {
                let _ = write_json(&mut stream, 400, false, "Missing id parameter", None).await;
                return;
            };
            let _ = dispatch!(registry, ResumeDownload, (id));
            let _ = write_json(&mut stream, 200, true, "Download resumed", Some(id)).await;
        }
        ("POST", "/cancel") => {
            let Some(id) = query.get("id").and_then(|v| v.parse::<i64>().ok()) else {
                let _ = write_json(&mut stream, 400, false, "Missing id parameter", None).await;
                return;
            };
            let _ = dispatch!(registry, RemoveDownload, (id, true));
            let _ = write_json(&mut stream, 200, true, "Download cancelled", Some(id)).await;
        }
        ("POST", "/open") => {
            let Some(id) = query.get("id").and_then(|v| v.parse::<i64>().ok()) else {
                let _ = write_json(&mut stream, 400, false, "Missing id parameter", None).await;
                return;
            };
            let mode = query.get("mode").map(String::as_str).unwrap_or("file");
            handle_open(&mut stream, id, mode).await;
        }
        ("POST", "/download") => {
            let body = &buf[header_end..buf.len().min(header_end + content_length)];
            match serde_json::from_slice::<ExtensionCapturePayload>(body) {
                Ok(payload) => {
                    let clean_title = payload
                        .title
                        .as_deref()
                        .map(crate::client::sanitize_file_name)
                        .filter(|s| !s.is_empty());
                    let clean_dir = payload
                        .file_path
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(String::from)
                        .or_else(|| {
                            APP_DEFAULTS
                                .read()
                                .ok()
                                .and_then(|d| d.default_download_dir.clone())
                        });
                    let mut headers = payload.headers.unwrap_or_default();
                    if let Some(referer) = payload.referrer.filter(|s| !s.is_empty()) {
                        headers.entry("Referer".to_string()).or_insert(referer);
                    }
                    if let Some(ua) = payload.user_agent.filter(|s| !s.is_empty()) {
                        headers.entry("User-Agent".to_string()).or_insert(ua);
                    }
                    if let Some(cookie) = payload.cookie_header.filter(|s| !s.is_empty()) {
                        headers.entry("Cookie".to_string()).or_insert(cookie);
                    }

                    let start_paused = payload.start_paused.unwrap_or(false);

                    // Route video/audio pages (YouTube, SoundCloud, Instagram Reels, TikTok, X, Twitch, etc.)
                    // through yt-dlp so they always download as playable media instead of raw HTML.
                    if crate::ytdlp::is_supported_video_site_url(&payload.url) {
                        let explicit_fmt = payload
                            .format_id
                            .as_deref()
                            .map(str::trim)
                            .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("auto"));
                        let show_dialog = APP_DEFAULTS
                            .read()
                            .map(|d| d.ext_show_popup)
                            .unwrap_or(true);

                        // When no explicit quality was chosen and capture confirmation is enabled,
                        // bring danDown to the foreground and open the quality/audio options dialog
                        // instead of silently downloading a default MP4 in the background.
                        if explicit_fmt.is_none() && !start_paused && show_dialog {
                            use tauri::Manager;
                            let target_url = payload.url.trim().to_string();
                            let handle = Registry::get_state().app_handle.clone();
                            let main_handle = handle.clone();
                            let _ = handle.run_on_main_thread(move || {
                                if let Some(win) = main_handle.get_webview_window("main") {
                                    let _ = win.set_skip_taskbar(false);
                                    let _ = win.show();
                                    let _ = win.unminimize();
                                    let _ = win.set_focus();
                                }
                            });
                            crate::emitter::Emitter::emit_event("open_video_dialog", target_url);
                            let _ = write_json(
                                &mut stream,
                                200,
                                true,
                                "Opened media options in danDown",
                                None,
                            )
                            .await;
                            return;
                        }

                        let fmt = explicit_fmt.unwrap_or("auto").to_string();
                        match crate::ytdlp::start_ytdlp_download_with_pause(
                            payload.url,
                            fmt,
                            clean_title,
                            clean_dir,
                            None,
                            Some("auto".to_string()),
                            None,
                            None,
                            None,
                            start_paused,
                        )
                        .await
                        {
                            Ok(download_id) => {
                                let _ = write_json(
                                    &mut stream,
                                    200,
                                    true,
                                    if start_paused {
                                        "Media queued for later"
                                    } else {
                                        "Media download started in danDown"
                                    },
                                    Some(download_id),
                                )
                                .await;
                            }
                            Err(err) => {
                                let _ = write_json(&mut stream, 400, false, &err, None).await;
                            }
                        }
                        return;
                    }

                    let options = DownloadOptions {
                        file_path: clean_dir,
                        file_name: clean_title,
                        chunk_count: payload.chunk_count.unwrap_or(8),
                        proxy: None,
                        auth: None,
                        headers: if headers.is_empty() {
                            None
                        } else {
                            Some(headers)
                        },
                        cookies: None,
                        speed_limit: None,
                        max_retries: Some(5),
                        delay_secs: None,
                        backoff_factor: Some(2.0),
                        timeout_secs: Some(30.0),
                        start_at_unix_ms: None,
                        engine: None,
                        aria2_path: None,
                    };

                    match DownloadsManager::add_new_download_returning_id(payload.url, options)
                        .await
                    {
                        Ok(download_id) => {
                            if start_paused {
                                let _ = dispatch!(registry, PauseDownload, (download_id));
                            }
                            let _ = write_json(
                                &mut stream,
                                200,
                                true,
                                if start_paused {
                                    "Download queued for later"
                                } else {
                                    "Download added to danDown"
                                },
                                Some(download_id),
                            )
                            .await;
                        }
                        Err(err) => {
                            let _ = write_json(&mut stream, 400, false, &err, None).await;
                        }
                    }
                }
                Err(err) => {
                    let _ = write_json(
                        &mut stream,
                        400,
                        false,
                        &format!("Invalid JSON: {err}"),
                        None,
                    )
                    .await;
                }
            }
        }
        _ => {
            let _ = write_json(&mut stream, 404, false, "Not found", None).await;
        }
    }
}

async fn handle_probe(stream: &mut TcpStream, url: &str) {
    let client = match tauri_plugin_http::reqwest::Client::builder()
        .timeout(Duration::from_secs(6))
        .build()
    {
        Ok(c) => c,
        Err(_) => {
            let _ = write_json(stream, 500, false, "Probe client failed", None).await;
            return;
        }
    };

    let resp = match client.head(url).send().await {
        Ok(r) if r.status().is_success() => r,
        _ => {
            // Fallback to ranged GET 0-0 for servers rejecting HEAD
            match client.get(url).header("Range", "bytes=0-0").send().await {
                Ok(r) if r.status().is_success() => r,
                _ => {
                    let _ = write_raw_json(
                        stream,
                        200,
                        &ProbeResponse {
                            ok: true,
                            content_length: None,
                            content_type: None,
                            file_name: None,
                            supports_range: false,
                        },
                    )
                    .await;
                    return;
                }
            }
        }
    };

    let headers = resp.headers();
    let content_type = headers
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.split(';').next().unwrap_or(s).trim().to_string())
        .filter(|s| !s.is_empty());

    let content_length = headers
        .get("content-range")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.rsplit('/').next())
        .and_then(|n| n.parse::<u64>().ok())
        .or_else(|| {
            headers
                .get("content-length")
                .and_then(|v| v.to_str().ok())
                .and_then(|n| n.parse::<u64>().ok())
        })
        .filter(|n| *n > 0);

    let supports_range = headers
        .get("accept-ranges")
        .and_then(|v| v.to_str().ok())
        .map(|v| v.to_ascii_lowercase().contains("bytes"))
        .unwrap_or(false)
        || headers.contains_key("content-range");

    let file_name = headers
        .get("content-disposition")
        .and_then(|v| v.to_str().ok())
        .and_then(parse_cd_filename)
        .or_else(|| {
            let (_, q) = parse_query(url);
            q.get("response-content-disposition")
                .or_else(|| q.get("rscd"))
                .or_else(|| q.get("content-disposition"))
                .and_then(|raw| parse_cd_filename(raw))
                .or_else(|| {
                    q.get("filename")
                        .or_else(|| q.get("file"))
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty())
                })
        });

    let _ = write_raw_json(
        stream,
        200,
        &ProbeResponse {
            ok: true,
            content_length,
            content_type,
            file_name,
            supports_range,
        },
    )
    .await;
}

fn parse_cd_filename(cd: &str) -> Option<String> {
    let mut plain: Option<String> = None;
    for part in cd.split(';') {
        let trimmed = part.trim();
        let lower = trimmed.to_ascii_lowercase();
        if lower.starts_with("filename*=") {
            if let Some((_, val)) = trimmed.split_once('=') {
                let raw = val.trim().trim_matches('"').trim_matches('\'');
                let encoded = raw
                    .strip_prefix("UTF-8''")
                    .or_else(|| raw.strip_prefix("utf-8''"))
                    .unwrap_or(raw);
                let decoded = percent_decode(encoded);
                let clean = decoded
                    .rsplit(['/', '\\'])
                    .next()
                    .unwrap_or(&decoded)
                    .trim();
                if !clean.is_empty() {
                    return Some(clean.to_string());
                }
            }
        } else if lower.starts_with("filename=") {
            if let Some((_, val)) = trimmed.split_once('=') {
                let raw = val.trim().trim_matches('"').trim_matches('\'');
                let decoded = percent_decode(raw);
                let clean = decoded
                    .rsplit(['/', '\\'])
                    .next()
                    .unwrap_or(&decoded)
                    .trim();
                if !clean.is_empty() {
                    plain = Some(clean.to_string());
                }
            }
        }
    }
    plain
}

async fn handle_status(stream: &mut TcpStream, download_id: i64) {
    let Ok(download) = DownloadRepository::find(download_id).await else {
        let _ = write_json(stream, 404, false, "Download not found", None).await;
        return;
    };

    let mut total_bytes = download.total_bytes.max(0) as u64;
    let mut downloaded_bytes: u64 = 0;
    let mut speed_bps: u64 = 0;
    let mut disk_speed_bps: u64 = 0;
    let mut eta_secs: u64 = 0;
    let mut chunks_out: Vec<ChunkStatusItem> = Vec::new();

    if let Some(live) = aria2::get_live_progress(download_id) {
        downloaded_bytes = live.downloaded_bytes;
        if live.total_bytes > 0 {
            total_bytes = live.total_bytes;
        }
        speed_bps = live.speed_bps;
        disk_speed_bps = live.speed_bps;
        eta_secs = live.eta_secs;
    } else if let Some((yt_dl, yt_tot)) = crate::ytdlp::get_live_progress(download_id) {
        downloaded_bytes = yt_dl;
        if yt_tot > 0 {
            total_bytes = yt_tot;
        }
    } else if let Some(report) = Registry::get_state().reports.get(&download_id) {
        downloaded_bytes = report.total_downloaded_bytes.load(Ordering::Relaxed);
        if report.total_bytes > 0 {
            total_bytes = report.total_bytes;
        }
        speed_bps = report.speed_bps.load(Ordering::Relaxed);
        let wrote_hist = report.wrote_history.lock().await;
        if !wrote_hist.is_empty() {
            disk_speed_bps = wrote_hist.iter().sum::<u64>() / wrote_hist.len() as u64;
        } else {
            disk_speed_bps = speed_bps;
        }
        if speed_bps > 0 && total_bytes > downloaded_bytes {
            eta_secs = (total_bytes - downloaded_bytes) / speed_bps;
        }
        if let Ok(db_chunks) = ChunkRepository::find_all(download_id).await {
            for c in db_chunks {
                let len = if c.end_byte >= c.start_byte {
                    (c.end_byte - c.start_byte + 1) as u64
                } else {
                    0
                };
                let done_b = report
                    .chunks_wrote_bytes
                    .get(&c.chunk_index)
                    .map(|v| v.load(Ordering::Relaxed))
                    .unwrap_or_else(|| c.downloaded_bytes.max(0) as u64);
                let st = if len > 0 && done_b >= len {
                    "Done"
                } else if download.status == "paused" {
                    "Paused"
                } else if download.status == "downloading" {
                    if done_b > 0 {
                        "Receiving"
                    } else {
                        "Connecting"
                    }
                } else if download.status == "failed" {
                    "Disconnected"
                } else {
                    "Waiting"
                };
                chunks_out.push(ChunkStatusItem {
                    index: c.chunk_index + 1,
                    downloaded_bytes: done_b,
                    total_bytes: len,
                    status: st.to_string(),
                });
            }
        }
    } else if download.status == "completed" {
        downloaded_bytes = total_bytes;
    } else if let Ok(chunks) = ChunkRepository::find_all(download_id).await {
        downloaded_bytes = chunks
            .iter()
            .map(|c| c.downloaded_bytes.max(0) as u64)
            .sum();
    }

    // For aria2 or completed/paused downloads without per-chunk DB rows, synthesize
    // N balanced connection segments matching download.chunk_count so the segmented
    // bar & details table stay accurate and smooth.
    let count = download.chunk_count.clamp(1, 16) as usize;
    if chunks_out.len() <= 1 && count >= 1 {
        chunks_out.clear();
        let seg_total = if total_bytes > 0 {
            total_bytes / count as u64
        } else {
            0
        };
        let seg_done_base = downloaded_bytes / count as u64;
        let seg_done_rem = downloaded_bytes % count as u64;
        for i in 0..count {
            let st_total = if i == count - 1 && total_bytes > 0 {
                total_bytes - seg_total * (count as u64 - 1)
            } else {
                seg_total
            };
            let st_done = if download.status == "completed" {
                st_total
            } else {
                (seg_done_base + if (i as u64) < seg_done_rem { 1 } else { 0 })
                    .min(if st_total > 0 { st_total } else { u64::MAX })
            };
            let st_label =
                if download.status == "completed" || (st_total > 0 && st_done >= st_total) {
                    "Done"
                } else if download.status == "paused" {
                    "Paused"
                } else if download.status == "failed" {
                    "Disconnected"
                } else if download.status == "downloading" {
                    if speed_bps > 0 || st_done > 0 {
                        "Receiving"
                    } else {
                        "Connecting"
                    }
                } else {
                    "Connecting"
                };
            chunks_out.push(ChunkStatusItem {
                index: (i + 1) as i64,
                downloaded_bytes: st_done,
                total_bytes: st_total,
                status: st_label.to_string(),
            });
        }
    }

    let payload = DownloadStatusResponse {
        ok: true,
        download_id,
        file_name: download.file_name,
        file_path: download.file_path,
        url: download.url,
        content_type: download.content_type,
        status: download.status,
        downloaded_bytes,
        total_bytes,
        speed_bps,
        disk_speed_bps,
        eta_secs,
        supports_range: download.supports_range,
        chunk_count: download.chunk_count,
        chunks: chunks_out,
        error_message: download.error_message.filter(|s| !s.is_empty()),
    };

    let _ = write_raw_json(stream, 200, &payload).await;
}

async fn handle_downloads_list(stream: &mut TcpStream) {
    let Ok(mut list) = DownloadRepository::find_all(None).await else {
        let _ = write_raw_json(
            stream,
            500,
            &DownloadsListResponse {
                ok: false,
                downloads: Vec::new(),
            },
        )
        .await;
        return;
    };

    list.sort_by(|a, b| b.id.cmp(&a.id));
    let reports = &Registry::get_state().reports;

    let downloads = list
        .into_iter()
        .take(40)
        .map(|d| {
            let mut total_bytes = d.total_bytes.max(0) as u64;
            let mut downloaded_bytes = d.downloaded_bytes.max(0) as u64;

            if let Some(live) = aria2::get_live_progress(d.id) {
                downloaded_bytes = live.downloaded_bytes;
                if live.total_bytes > 0 {
                    total_bytes = live.total_bytes;
                }
            } else if let Some((yt_dl, yt_tot)) = crate::ytdlp::get_live_progress(d.id) {
                downloaded_bytes = yt_dl;
                if yt_tot > 0 {
                    total_bytes = yt_tot;
                }
            } else if let Some(report) = reports.get(&d.id) {
                downloaded_bytes = report.total_downloaded_bytes.load(Ordering::Relaxed);
                if report.total_bytes > 0 {
                    total_bytes = report.total_bytes;
                }
            } else if d.status == "completed" && total_bytes > 0 {
                downloaded_bytes = total_bytes;
            }

            DownloadSummaryItem {
                id: d.id,
                file_name: d.file_name,
                status: d.status,
                downloaded_bytes,
                total_bytes,
                file_exist: d.file_exist,
                url: d.url,
                extension: d.extension,
            }
        })
        .collect();

    let _ = write_raw_json(
        stream,
        200,
        &DownloadsListResponse {
            ok: true,
            downloads,
        },
    )
    .await;
}

async fn handle_open(stream: &mut TcpStream, download_id: i64, mode: &str) {
    let Ok(download) = DownloadRepository::find(download_id).await else {
        let _ = write_json(stream, 404, false, "Download not found", None).await;
        return;
    };

    let path = download.file_path;
    let result = if mode == "folder" {
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            let norm = path.trim_start_matches(r"\\?\").replace('/', r"\");
            std::process::Command::new("explorer.exe")
                .raw_arg(format!("/select,\"{norm}\""))
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
        }
        #[cfg(target_os = "macos")]
        {
            std::process::Command::new("open")
                .args(["-R", &path])
                .spawn()
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            let parent = std::path::Path::new(&path)
                .parent()
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_else(|| path.clone());
            std::process::Command::new("xdg-open").arg(parent).spawn()
        }
    } else {
        #[cfg(target_os = "windows")]
        {
            let norm = path.trim_start_matches(r"\\?\").replace('/', r"\");
            std::process::Command::new("explorer.exe")
                .arg(&norm)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
        }
        #[cfg(target_os = "macos")]
        {
            std::process::Command::new("open").arg(&path).spawn()
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            std::process::Command::new("xdg-open").arg(&path).spawn()
        }
    };

    match result {
        Ok(_) => {
            let _ = write_json(stream, 200, true, "Opened", Some(download_id)).await;
        }
        Err(err) => {
            let _ = write_json(stream, 500, false, &err.to_string(), None).await;
        }
    }
}

async fn handle_pick_folder(stream: &mut TcpStream, initial_dir: Option<String>) {
    use tauri_plugin_dialog::DialogExt;
    let app = Registry::get_state().app_handle.clone();
    let app_for_dialog = app.clone();
    let (tx, rx) = tokio::sync::oneshot::channel();
    let run_res = app.run_on_main_thread(move || {
        let mut builder = app_for_dialog
            .dialog()
            .file()
            .set_title("Select Download Folder");
        if let Some(dir) = initial_dir.filter(|s| !s.trim().is_empty()) {
            let clean = dir.trim().trim_start_matches(r"\\?\");
            let p = std::path::PathBuf::from(clean);
            if p.is_dir() {
                builder = builder.set_directory(p);
            }
        }
        builder.pick_folder(move |picked| {
            let path_str = picked
                .and_then(|fp| fp.into_path().ok())
                .map(|p| p.to_string_lossy().trim_start_matches(r"\\?\").to_string());
            let _ = tx.send(path_str);
        });
    });
    if let Err(err) = run_res {
        let _ = write_json(stream, 500, false, &err.to_string(), None).await;
        return;
    }
    let path = rx.await.ok().flatten();
    let _ = write_raw_json(stream, 200, &PickFolderResponse { ok: true, path }).await;
}

async fn write_forbidden(stream: &mut TcpStream) -> std::io::Result<()> {
    let body = br#"{"ok":false,"message":"Forbidden origin"}"#;
    let head = format!(
        "HTTP/1.1 403 Forbidden\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes()).await?;
    stream.write_all(body).await
}

async fn write_cors_preflight(stream: &mut TcpStream, origin: Option<&str>) -> std::io::Result<()> {
    let allow_origin = origin
        .filter(|o| is_allowed_bridge_origin(o))
        .unwrap_or("http://tauri.localhost");
    let resp = format!(
        "HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: {allow_origin}\r\nVary: Origin\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nAccess-Control-Allow-Headers: Content-Type\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(resp.as_bytes()).await
}

async fn write_json(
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

async fn write_raw_json<T: Serialize>(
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

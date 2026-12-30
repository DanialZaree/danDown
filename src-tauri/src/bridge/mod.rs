//! Local-only HTTP bridge (127.0.0.1:17890) used by the danDown Browser Extension
//! to probe URLs, hand off intercepted downloads, query live download & chunk progress,
//! and control pause/resume/cancel/open actions directly from the capture popup.

mod extension;
mod handlers;

use std::{
    collections::HashMap,
    sync::{atomic::Ordering, RwLock},
    time::Duration,
};

use log::{debug, warn};
use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};
use tauri::Manager;
use tokio::{
    io::AsyncReadExt,
    net::{TcpListener, TcpStream},
};

use self::{
    extension::{
        detect_installed_browser_extension, is_allowed_bridge_origin, load_ext_banner_state,
        mark_extension_banner_dismissed, mark_extension_connected, write_cors_preflight,
        write_forbidden, write_json, write_raw_json, ExtensionStatusResponse,
        EXT_CONNECTED_SESSION, REQUEST_ORIGIN,
    },
    handlers::{
        handle_downloads_list, handle_open, handle_pick_folder, handle_probe, handle_status,
        parse_query, CookiesSyncPayload, ExtensionCapturePayload, OpenVideoDialogPayload,
    },
};
use crate::{
    dispatch,
    manager::{DownloadOptions, DownloadsManager},
    registry::Registry,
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


pub(super) fn persisted_cookies_path() -> Option<std::path::PathBuf> {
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

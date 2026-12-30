//! System-installed `aria2c` adapter for danDown's SQLite-backed download manager.
//! Reuses `crate::engine::rpc::Aria2Client` for all JSON-RPC 2.0 communication.

use std::{
    path::{Path, PathBuf},
    process::Stdio,
    sync::{
        atomic::{AtomicBool, Ordering},
        LazyLock,
    },
    time::Duration,
};

use dashmap::{DashMap, DashSet};
use log::{debug, warn};
use serde::Serialize;
use tokio::{
    process::{Child, Command},
    sync::Mutex,
    time::sleep,
};

use crate::{
    client::ProxyType,
    emitter::Emitter,
    engine::rpc::{Aria2Client, DownloadOptions as RpcDownloadOptions, DownloadTask},
    file::File,
    manager::DownloadOptions,
    models::{UpdateChunk, UpdateDownload},
    repository::{chunk::ChunkRepository, download::DownloadRepository, engine::EngineRepository},
};

const ARIA2_RPC_PORT: u16 = 16800;

#[derive(Debug, Clone, Serialize)]
pub struct Aria2StatusInfo {
    pub available: bool,
    pub binary_path: Option<String>,
    pub version: Option<String>,
    pub rpc_running: bool,
    pub message: String,
}

#[derive(Clone, Serialize)]
struct SpeedAndRemaining {
    speed: u64,
    remaining_time: u64,
}

struct Aria2Runtime {
    child: Option<Child>,
    client: Aria2Client,
}

#[derive(Debug, Clone, Copy)]
pub struct LiveProgress {
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub speed_bps: u64,
    pub eta_secs: u64,
}

static RUNTIME: LazyLock<Mutex<Option<Aria2Runtime>>> = LazyLock::new(|| Mutex::new(None));
static SIDECAR_CLIENT: LazyLock<Mutex<Option<Aria2Client>>> = LazyLock::new(|| Mutex::new(None));
static ACTIVE_GIDS: LazyLock<DashMap<i64, String>> = LazyLock::new(DashMap::new);
static KNOWN_TOTALS: LazyLock<DashMap<i64, u64>> = LazyLock::new(DashMap::new);
static LIVE_PROGRESS: LazyLock<DashMap<i64, LiveProgress>> = LazyLock::new(DashMap::new);
static IN_FLIGHT_OPS: LazyLock<DashSet<i64>> = LazyLock::new(DashSet::new);
static POLLER_RUNNING: AtomicBool = AtomicBool::new(false);

struct OpGuard(i64);
impl Drop for OpGuard {
    fn drop(&mut self) {
        IN_FLIGHT_OPS.remove(&self.0);
    }
}

pub fn get_live_progress(download_id: i64) -> Option<LiveProgress> {
    LIVE_PROGRESS.get(&download_id).map(|v| *v)
}

/// Returns `(downloaded_bytes, total_bytes)` pairs for all active `aria2c` downloads.
pub fn snapshot_active_progress() -> Vec<(u64, u64)> {
    ACTIVE_GIDS
        .iter()
        .map(|entry| {
            LIVE_PROGRESS
                .get(entry.key())
                .map(|p| (p.downloaded_bytes, p.total_bytes))
                .unwrap_or((0, 0))
        })
        .collect()
}

/// Registers the bundled `aria2c` sidecar's `Aria2Client` so all downloads reuse
/// the same daemon without spawning a second `aria2c` process.
pub async fn register_sidecar_client(client: Aria2Client) {
    *SIDECAR_CLIENT.lock().await = Some(client);
}

pub async fn is_ready_or_available(custom_path: Option<&str>) -> bool {
    if SIDECAR_CLIENT.lock().await.is_some() {
        return true;
    }
    find_aria2_binary(custom_path).is_some()
}

/// Finds the `aria2c` executable from an optional user override, adjacent to the
/// danDown binary, system `PATH`, or common OS install directories.
pub fn find_aria2_binary(custom_path: Option<&str>) -> Option<PathBuf> {
    if let Some(custom) = custom_path.map(str::trim).filter(|s| !s.is_empty()) {
        let p = PathBuf::from(custom);
        if p.is_file() {
            return Some(p);
        }
    }

    let bin_name = if cfg!(windows) {
        "aria2c.exe"
    } else {
        "aria2c"
    };

    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let adjacent = dir.join(bin_name);
            if adjacent.is_file() {
                return Some(adjacent);
            }
        }
    }

    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let candidate = dir.join(bin_name);
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }

    common_install_candidates()
        .into_iter()
        .find(|candidate| candidate.is_file())
}

fn common_install_candidates() -> Vec<PathBuf> {
    let mut candidates = Vec::new();
    #[cfg(target_os = "windows")]
    {
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            candidates.push(PathBuf::from(&local).join("Microsoft/WinGet/Links/aria2c.exe"));
            candidates.push(PathBuf::from(&local).join("Programs/aria2/aria2c.exe"));
        }
        if let Ok(profile) = std::env::var("USERPROFILE") {
            candidates.push(PathBuf::from(&profile).join("scoop/shims/aria2c.exe"));
        }
        candidates.push(PathBuf::from(r"C:\ProgramData\chocolatey\bin\aria2c.exe"));
        candidates.push(PathBuf::from(r"C:\Program Files\aria2\aria2c.exe"));
    }
    #[cfg(not(target_os = "windows"))]
    {
        candidates.push(PathBuf::from("/opt/homebrew/bin/aria2c"));
        candidates.push(PathBuf::from("/usr/local/bin/aria2c"));
        candidates.push(PathBuf::from("/usr/bin/aria2c"));
    }
    candidates
}

async fn read_binary_version(binary: &Path) -> Option<String> {
    let mut cmd = Command::new(binary);
    cmd.arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let output = cmd.output().await.ok()?;
    if !output.status.success() {
        return None;
    }
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .next()
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty())
}

pub async fn check_status(custom_path: Option<String>) -> Aria2StatusInfo {
    let has_custom = custom_path
        .as_deref()
        .map(str::trim)
        .is_some_and(|s| !s.is_empty());

    let Some(binary) = find_aria2_binary(custom_path.as_deref()) else {
        return Aria2StatusInfo {
            available: false,
            binary_path: None,
            version: None,
            rpc_running: false,
            message: "aria2c executable not found. Install aria2 or set a custom aria2c path."
                .to_string(),
        };
    };

    if !has_custom {
        if let Some(sidecar) = SIDECAR_CLIENT.lock().await.clone() {
            if let Ok(ver) = sidecar.get_version().await {
                return Aria2StatusInfo {
                    available: true,
                    binary_path: Some(binary.to_string_lossy().into_owned()),
                    version: Some(format!("aria2 version {}", ver.version)),
                    rpc_running: true,
                    message: "aria2c found and JSON-RPC daemon is active".to_string(),
                };
            }
        }
    }

    let version = read_binary_version(&binary).await;
    let rpc_running = if let Some(sidecar) = SIDECAR_CLIENT.lock().await.clone() {
        sidecar.get_version().await.is_ok()
    } else {
        let guard = RUNTIME.lock().await;
        match guard.as_ref() {
            Some(rt) => rt.client.get_version().await.is_ok(),
            None => false,
        }
    };

    Aria2StatusInfo {
        available: true,
        binary_path: Some(binary.to_string_lossy().into_owned()),
        version,
        rpc_running,
        message: if rpc_running {
            "aria2c found and JSON-RPC daemon is active".to_string()
        } else {
            "aria2c found (daemon starts automatically on first aria2 download)".to_string()
        },
    }
}

async fn ensure_daemon(custom_path: Option<&str>) -> Result<Aria2Client, String> {
    if let Some(sidecar) = SIDECAR_CLIENT.lock().await.clone() {
        if sidecar.get_version().await.is_ok() {
            return Ok(sidecar);
        }
    }

    let mut guard = RUNTIME.lock().await;

    if let Some(rt) = guard.as_mut() {
        let alive = match rt.child.as_mut() {
            Some(child) => matches!(child.try_wait(), Ok(None)),
            None => false,
        };
        if alive {
            return Ok(rt.client.clone());
        }
        *guard = None;
    }

    let binary = find_aria2_binary(custom_path).ok_or_else(|| {
        "aria2c executable not found. Install aria2 (e.g. `winget install aria2.aria2` / `brew install aria2`) or configure its path in Settings."
            .to_string()
    })?;

    let secret = format!("danDown_{:016x}", fastrand::u64(..));
    let mut cmd = Command::new(&binary);
    cmd.args([
        "--enable-rpc=true",
        "--rpc-listen-all=false",
        &format!("--rpc-listen-port={ARIA2_RPC_PORT}"),
        &format!("--rpc-secret={secret}"),
        "--continue=true",
        "--auto-file-renaming=false",
        "--allow-overwrite=false",
        "--file-allocation=none",
        "--max-concurrent-downloads=16",
        "--max-connection-per-server=16",
        "--split=16",
        "--max-tries=5",
        "--retry-wait=2",
        "--quiet=true",
    ])
    .stdin(Stdio::null())
    .stdout(Stdio::null())
    .stderr(Stdio::null());

    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start aria2c ({}): {e}", binary.display()))?;

    debug!(
        "Spawned aria2c RPC daemon from {} on port {}",
        binary.display(),
        ARIA2_RPC_PORT
    );

    let client = Aria2Client::new(ARIA2_RPC_PORT, secret).map_err(|e| e.to_string())?;
    *guard = Some(Aria2Runtime {
        child: Some(child),
        client: client.clone(),
    });
    drop(guard);

    for _ in 0..25 {
        if client.get_version().await.is_ok() {
            return Ok(client);
        }
        sleep(Duration::from_millis(80)).await;
    }

    Err("Timed out waiting for aria2c JSON-RPC daemon to start".to_string())
}

fn format_proxy_url(
    scheme: &str,
    host: &str,
    port: u16,
    username: &Option<String>,
    password: &Option<String>,
) -> String {
    let auth = match (username, password) {
        (Some(u), Some(p)) if !u.is_empty() => format!("{u}:{p}@"),
        (Some(u), None) if !u.is_empty() => format!("{u}@"),
        _ => String::new(),
    };
    format!("{scheme}://{auth}{host}:{port}")
}

pub fn to_rpc_options(
    dir: &str,
    out_file: Option<&str>,
    options: &DownloadOptions,
) -> RpcDownloadOptions {
    let mut header_lines = Vec::new();
    if let Some(headers) = &options.headers {
        for (k, v) in headers {
            header_lines.push(format!("{k}: {v}"));
        }
    }
    if let Some(cookies) = &options.cookies {
        let cookie_str = cookies
            .iter()
            .map(|(k, v)| format!("{k}={v}"))
            .collect::<Vec<_>>()
            .join("; ");
        if !cookie_str.is_empty() {
            header_lines.push(format!("Cookie: {cookie_str}"));
        }
    }

    let mut extra = serde_json::Map::new();
    extra.insert("min-split-size".into(), "1M".into());
    extra.insert("continue".into(), "true".into());
    // danDown resolves unique target paths up front via `resolve_target_path`;
    // disabling aria2 auto-renaming prevents duplicate `.1.ext` copies on resume.
    extra.insert("auto-file-renaming".into(), "false".into());
    if crate::bridge::current_app_defaults().duplicate_policy == "overwrite" {
        extra.insert("allow-overwrite".into(), "true".into());
    }
    if let Some(limit) = options.speed_limit.filter(|l| *l > 0) {
        extra.insert("max-download-limit".into(), limit.to_string().into());
    }
    if let Some(retries) = options.max_retries {
        extra.insert("max-tries".into(), retries.max(0).to_string().into());
    }
    if let Some(timeout) = options.timeout_secs {
        extra.insert(
            "timeout".into(),
            (timeout.max(5.0) as i64).to_string().into(),
        );
    }
    if let Some(proxy) = &options.proxy {
        match proxy {
            ProxyType::Http {
                host,
                port,
                username,
                password,
            } => {
                extra.insert(
                    "all-proxy".into(),
                    format_proxy_url("http", host, *port, username, password).into(),
                );
            }
            ProxyType::Https {
                host,
                port,
                username,
                password,
            } => {
                extra.insert(
                    "all-proxy".into(),
                    format_proxy_url("https", host, *port, username, password).into(),
                );
            }
            ProxyType::Socks5 { .. } | ProxyType::System => {}
        }
    }

    let conns = options.chunk_count.clamp(1, 32) as u32;
    RpcDownloadOptions {
        dir: Some(dir.to_string()),
        out: out_file.filter(|s| !s.is_empty()).map(str::to_string),
        header: (!header_lines.is_empty()).then_some(header_lines),
        split: Some(conns),
        // Standard aria2c rejects max-connection-per-server > 16.
        max_connection_per_server: Some(conns.min(16)),
        extra,
    }
}

fn percent_decode_uri_component(input: &str) -> String {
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

fn parse_cd_filename_value(raw: &str) -> Option<String> {
    let mut plain: Option<String> = None;
    for part in raw.split(';') {
        let trimmed = part.trim();
        let lower = trimmed.to_ascii_lowercase();
        if lower.starts_with("filename*=") {
            if let Some((_, val)) = trimmed.split_once('=') {
                let v = val.trim().trim_matches('"').trim_matches('\'');
                let v = v
                    .strip_prefix("UTF-8''")
                    .or_else(|| v.strip_prefix("utf-8''"))
                    .unwrap_or(v);
                let decoded = percent_decode_uri_component(v);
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
                let v = val.trim().trim_matches('"').trim_matches('\'');
                let decoded = percent_decode_uri_component(v);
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

pub fn infer_name_from_uri(url: &str) -> (String, String) {
    if url.to_ascii_lowercase().starts_with("magnet:") {
        let dn = url
            .split('&')
            .find_map(|part| part.trim_start_matches("magnet:?").strip_prefix("dn="))
            .map(|raw| percent_decode_uri_component(raw))
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "magnet-download".to_string());
        return (dn, "torrent".to_string());
    }

    if let Some((_, query)) = url.split_once('?') {
        let mut cd_candidate: Option<String> = None;
        let mut param_candidate: Option<String> = None;
        for pair in query.split('&') {
            let Some((raw_k, raw_v)) = pair.split_once('=') else {
                continue;
            };
            let k = raw_k.to_ascii_lowercase();
            let v = percent_decode_uri_component(raw_v);
            if matches!(
                k.as_str(),
                "response-content-disposition" | "rscd" | "content-disposition"
            ) {
                if let Some(found) = parse_cd_filename_value(&v) {
                    cd_candidate = Some(found);
                    break;
                }
            } else if matches!(k.as_str(), "filename" | "file") {
                let clean = v.rsplit(['/', '\\']).next().unwrap_or(&v).trim();
                if Path::new(clean).extension().is_some() {
                    param_candidate = Some(clean.to_string());
                }
            }
        }
        if let Some(name) = cd_candidate.or(param_candidate) {
            let ext = Path::new(&name)
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("bin")
                .to_ascii_lowercase();
            return (name, ext);
        }
    }

    let raw_path_name = url
        .split('?')
        .next()
        .unwrap_or(url)
        .rsplit('/')
        .next()
        .filter(|s| !s.is_empty())
        .unwrap_or("download.bin");

    let path_name = percent_decode_uri_component(raw_path_name);

    let ext = Path::new(&path_name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("bin")
        .to_ascii_lowercase();

    (path_name, ext)
}

pub async fn start_download(download_id: i64, options: &DownloadOptions) -> Result<(), String> {
    start_download_inner(download_id, options, false).await
}

async fn start_download_inner(
    download_id: i64,
    options: &DownloadOptions,
    force_fresh_overwrite: bool,
) -> Result<(), String> {
    let download = DownloadRepository::find(download_id)
        .await
        .map_err(|e| e.to_string())?;

    let client = ensure_daemon(options.aria2_path.as_deref()).await?;

    let raw_dir = Path::new(&download.file_path)
        .parent()
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or_else(|| ".".to_string());
    let cleaned_dir = raw_dir.trim_start_matches(r"\\?\");
    let dir = if cfg!(windows) {
        cleaned_dir.replace('\\', "/")
    } else {
        cleaned_dir.to_string()
    };

    let out_name = (!download.url.to_ascii_lowercase().starts_with("magnet:"))
        .then_some(download.file_name.as_str());

    let mut rpc_opts = to_rpc_options(&dir, out_name, options);
    if force_fresh_overwrite {
        rpc_opts
            .extra
            .insert("allow-overwrite".into(), "true".into());
        rpc_opts.extra.insert("continue".into(), "false".into());
        rpc_opts
            .extra
            .insert("auto-file-renaming".into(), "false".into());
    }

    let gid = client
        .add_uri(vec![download.url], Some(rpc_opts))
        .await
        .map_err(|e| e.to_string())?;

    EngineRepository::update_gid(download_id, &gid)
        .await
        .map_err(|e| e.to_string())?;
    ACTIVE_GIDS.insert(download_id, gid);

    File::touch_download_ancestors(&download.file_path).await;
    set_download_status(download_id, "downloading", None).await?;
    ensure_poller();
    Ok(())
}

pub async fn pause_download(download_id: i64) -> Result<(), String> {
    if !IN_FLIGHT_OPS.insert(download_id) {
        return Ok(());
    }
    let _guard = OpGuard(download_id);

    ACTIVE_GIDS.remove(&download_id);
    if let Some(gid) = resolve_gid(download_id).await {
        if let Some(client) = active_client().await {
            let _ = client.force_pause(gid.clone()).await;
            if let Ok(task) = client.tell_status(gid).await {
                persist_chunk_progress(download_id, task.completed_length as i64).await;
            }
            let _ = client.save_session().await;
        }
    }

    set_download_status(download_id, "paused", None).await
}

pub async fn resume_download(download_id: i64) -> Result<(), String> {
    if !IN_FLIGHT_OPS.insert(download_id) {
        return Ok(());
    }
    let _guard = OpGuard(download_id);

    let download = DownloadRepository::find(download_id)
        .await
        .map_err(|e| e.to_string())?;

    let target_path = Path::new(&download.file_path);
    let control_path = PathBuf::from(format!("{}.aria2", download.file_path));

    // Never duplicate or overwrite a file that has already finished cleanly.
    if download.status == "completed" && target_path.is_file() && !control_path.exists() {
        Emitter::emit_event("download_item", &download);
        return Ok(());
    }

    let existing_gid = resolve_gid(download_id).await;
    let client = ensure_daemon(None).await?;

    if let Some(gid) = existing_gid {
        if let Ok(task) = client.tell_status(gid.clone()).await {
            match task.status.as_str() {
                "active" | "waiting" => {
                    ACTIVE_GIDS.insert(download_id, gid);
                    set_download_status(download_id, "downloading", Some(String::new())).await?;
                    ensure_poller();
                    return Ok(());
                }
                "complete" => {
                    ACTIVE_GIDS.remove(&download_id);
                    KNOWN_TOTALS.remove(&download_id);
                    LIVE_PROGRESS.remove(&download_id);
                    let final_bytes = task.total_length.max(task.completed_length) as i64;
                    persist_chunk_progress(download_id, final_bytes).await;
                    let _ = DownloadRepository::update(
                        download_id,
                        UpdateDownload {
                            status: Some("completed".to_string()),
                            total_bytes: (final_bytes > 0).then_some(final_bytes),
                            error_message: Some(String::new()),
                            ..Default::default()
                        },
                    )
                    .await;
                    File::touch_download_ancestors(&download.file_path).await;
                    if let Ok(updated) = DownloadRepository::find(download_id).await {
                        Emitter::emit_event("download_item", &updated);
                    }
                    return Ok(());
                }
                "paused" => {
                    if client.unpause(gid.clone()).await.is_ok() {
                        ACTIVE_GIDS.insert(download_id, gid);
                        set_download_status(download_id, "downloading", Some(String::new()))
                            .await?;
                        ensure_poller();
                        return Ok(());
                    }
                    // Unpause failed — cleanly release old GID before recreating task.
                    let _ = client.force_remove(gid.clone()).await;
                    let _ = client.remove_download_result(gid).await;
                }
                _ => {
                    // Clean up errored/removed GID so it releases file locks before re-adding.
                    let _ = client.force_remove(gid.clone()).await;
                    let _ = client.remove_download_result(gid).await;
                }
            }
        }
    }

    // If an incomplete file exists on disk WITHOUT its `.aria2` control file, it is an
    // orphaned/corrupted partial file. Remove it cleanly and overwrite in place rather than
    // letting aria2 create a duplicate `.1.ext` copy alongside a corrupted original.
    let mut force_fresh_overwrite = false;
    if target_path.exists() && !control_path.exists() {
        let _ = tokio::fs::remove_file(target_path).await;
        force_fresh_overwrite = true;
    }

    let options = DownloadOptions {
        file_path: Path::new(&download.file_path)
            .parent()
            .map(|p| p.to_string_lossy().into_owned()),
        file_name: None,
        chunk_count: download.chunk_count,
        proxy: download.proxy,
        auth: download.auth,
        headers: download.headers,
        cookies: download.cookies,
        speed_limit: download.speed_limit,
        max_retries: Some(download.max_retries),
        delay_secs: Some(download.delay_secs),
        backoff_factor: Some(download.backoff_factor),
        timeout_secs: Some(download.timeout_secs as f64),
        start_at_unix_ms: None,
        engine: None,
        aria2_path: None,
    };

    start_download_inner(download_id, &options, force_fresh_overwrite).await
}

pub async fn remove_download(download_id: i64, remove_file: bool) -> Result<(), String> {
    if let Some((_, gid)) = ACTIVE_GIDS.remove(&download_id) {
        if let Some(client) = active_client().await {
            let _ = client.force_remove(gid.clone()).await;
            let _ = client.remove_download_result(gid).await;
        }
    } else if let Some(gid) = resolve_gid(download_id).await {
        if let Some(client) = active_client().await {
            let _ = client.force_remove(gid.clone()).await;
            let _ = client.remove_download_result(gid).await;
        }
    }

    let file_path = DownloadRepository::delete(download_id)
        .await
        .map_err(|e| e.to_string())?;
    if remove_file {
        let _ = File::remove_file(&file_path);
        let control_path = format!("{file_path}.aria2");
        let _ = File::remove_file(&control_path);
    }
    Emitter::emit_event("download_removed", download_id);
    Ok(())
}

pub async fn shutdown() {
    let mut guard = RUNTIME.lock().await;
    if let Some(mut rt) = guard.take() {
        let _ = rt.client.shutdown().await;
        if let Some(mut child) = rt.child.take() {
            let _ = child.kill();
        }
    }
}

pub async fn set_global_speed_limit(limit_kbps: u64) {
    if let Some(client) = active_client().await {
        let mut opts = std::collections::HashMap::new();
        let val = if limit_kbps == 0 {
            "0".to_string()
        } else {
            format!("{limit_kbps}K")
        };
        opts.insert("max-overall-download-limit".to_string(), val);
        let _ = client.change_global_option(opts).await;
    }
}

async fn resolve_gid(download_id: i64) -> Option<String> {
    if let Some(g) = ACTIVE_GIDS.get(&download_id) {
        return Some(g.clone());
    }
    EngineRepository::get(download_id)
        .await
        .ok()
        .flatten()
        .and_then(|(_, g)| g)
}

async fn active_client() -> Option<Aria2Client> {
    if let Some(sidecar) = SIDECAR_CLIENT.lock().await.clone() {
        return Some(sidecar);
    }
    RUNTIME.lock().await.as_ref().map(|rt| rt.client.clone())
}

async fn set_download_status(
    download_id: i64,
    status: &str,
    error_message: Option<String>,
) -> Result<(), String> {
    DownloadRepository::update(
        download_id,
        UpdateDownload {
            status: Some(status.to_string()),
            error_message,
            ..Default::default()
        },
    )
    .await
    .map_err(|e| e.to_string())?;

    if let Ok(updated) = DownloadRepository::find(download_id).await {
        Emitter::emit_event("download_item", &updated);
    }
    Ok(())
}

fn ensure_poller() {
    if POLLER_RUNNING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }

    tokio::spawn(async move {
        loop {
            if ACTIVE_GIDS.is_empty() {
                POLLER_RUNNING.store(false, Ordering::SeqCst);
                break;
            }

            if let Some(client) = active_client().await {
                let entries: Vec<(i64, String)> = ACTIVE_GIDS
                    .iter()
                    .map(|e| (*e.key(), e.value().clone()))
                    .collect();

                for (download_id, gid) in entries {
                    if let Err(err) = poll_single(&client, download_id, &gid).await {
                        warn!("aria2 poll failed for download {download_id}: {err}");
                    }
                }
            }

            sleep(Duration::from_millis(500)).await;
        }
    });
}

async fn poll_single(client: &Aria2Client, download_id: i64, gid: &str) -> Result<(), String> {
    let task: DownloadTask = client
        .tell_status(gid.to_string())
        .await
        .map_err(|e| e.to_string())?;

    let speed_kb = task.download_speed / 1024;
    let remaining_time = task.eta_seconds.unwrap_or(0);

    LIVE_PROGRESS.insert(
        download_id,
        LiveProgress {
            downloaded_bytes: task.completed_length,
            total_bytes: task.total_length,
            speed_bps: task.download_speed,
            eta_secs: remaining_time,
        },
    );

    Emitter::emit_event(
        &format!("downloaded_bytes_{download_id}"),
        task.completed_length,
    );
    Emitter::emit_event(&format!("wrote_bytes_{download_id}"), task.completed_length);
    Emitter::emit_event(&format!("disk_speed_{download_id}"), speed_kb);
    Emitter::emit_event(
        &format!("speed_and_remaining_{download_id}"),
        SpeedAndRemaining {
            speed: speed_kb,
            remaining_time,
        },
    );

    if task.total_length > 0 {
        let prev_total = KNOWN_TOTALS.get(&download_id).map(|v| *v).unwrap_or(0);
        if prev_total != task.total_length {
            KNOWN_TOTALS.insert(download_id, task.total_length);
            let _ = DownloadRepository::update(
                download_id,
                UpdateDownload {
                    total_bytes: Some(task.total_length as i64),
                    ..Default::default()
                },
            )
            .await;
            if let Ok(download) = DownloadRepository::find(download_id).await {
                Emitter::emit_event("download_item", &download);
            }
        }
    }

    match task.status.as_str() {
        "complete" => {
            ACTIVE_GIDS.remove(&download_id);
            KNOWN_TOTALS.remove(&download_id);
            LIVE_PROGRESS.remove(&download_id);
            let final_bytes = task.total_length.max(task.completed_length) as i64;
            persist_chunk_progress(download_id, final_bytes).await;
            let _ = DownloadRepository::update(
                download_id,
                UpdateDownload {
                    status: Some("completed".to_string()),
                    total_bytes: (final_bytes > 0).then_some(final_bytes),
                    ..Default::default()
                },
            )
            .await;

            if let Ok(download) = DownloadRepository::find(download_id).await {
                File::touch_download_ancestors(&download.file_path).await;
                Emitter::emit_event("download_item", &download);
                Emitter::emit_notification("Download Completed", download.file_name);
            }
        }
        "error" => {
            ACTIVE_GIDS.remove(&download_id);
            KNOWN_TOTALS.remove(&download_id);
            LIVE_PROGRESS.remove(&download_id);
            let is_tls_error = task
                .error_message
                .as_deref()
                .map(|m| {
                    let lower = m.to_ascii_lowercase();
                    lower.contains("ssl/tls")
                        || lower.contains("tls")
                        || lower.contains("handshake")
                })
                .unwrap_or(false);

            if is_tls_error && task.completed_length == 0 {
                debug!("aria2 TLS handshake failed for download {download_id}; falling back to native Rust engine");
                if crate::manager::DownloadsManager::fallback_to_native(download_id)
                    .await
                    .is_ok()
                {
                    return Ok(());
                }
            }

            persist_chunk_progress(download_id, task.completed_length as i64).await;
            let _ = set_download_status(download_id, "failed", task.error_message).await;
        }
        "paused" => {
            ACTIVE_GIDS.remove(&download_id);
            KNOWN_TOTALS.remove(&download_id);
            persist_chunk_progress(download_id, task.completed_length as i64).await;
            let _ = set_download_status(download_id, "paused", None).await;
        }
        "removed" => {
            ACTIVE_GIDS.remove(&download_id);
            KNOWN_TOTALS.remove(&download_id);
        }
        _ => {}
    }

    Ok(())
}

async fn persist_chunk_progress(download_id: i64, bytes: i64) {
    let _ = ChunkRepository::update(
        download_id,
        UpdateChunk {
            chunk_index: 0,
            downloaded_bytes: Some(bytes),
            expected_hash: None,
        },
    )
    .await;
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;

    fn sample_options() -> DownloadOptions {
        let mut headers = HashMap::new();
        headers.insert("Referer".into(), "https://example.com".into());
        DownloadOptions {
            file_path: None,
            file_name: None,
            chunk_count: 12,
            proxy: Some(ProxyType::Http {
                host: "127.0.0.1".into(),
                port: 8080,
                username: Some("alice".into()),
                password: Some("pw".into()),
            }),
            auth: None,
            headers: Some(headers),
            cookies: None,
            speed_limit: Some(2_097_152),
            max_retries: Some(5),
            delay_secs: None,
            backoff_factor: None,
            timeout_secs: Some(45.0),
            start_at_unix_ms: None,
            engine: None,
            aria2_path: None,
        }
    }

    #[test]
    fn builds_aria2_rpc_options_from_download_options() {
        let map = to_rpc_options("/tmp/dl", Some("archive.zip"), &sample_options()).to_rpc_map();
        assert_eq!(map.get("dir").and_then(|v| v.as_str()), Some("/tmp/dl"));
        assert_eq!(map.get("out").and_then(|v| v.as_str()), Some("archive.zip"));
        assert_eq!(map.get("split").and_then(|v| v.as_str()), Some("12"));
        assert_eq!(
            map.get("max-download-limit").and_then(|v| v.as_str()),
            Some("2097152")
        );
        assert_eq!(
            map.get("all-proxy").and_then(|v| v.as_str()),
            Some("http://alice:pw@127.0.0.1:8080")
        );
        assert_eq!(
            map.get("auto-file-renaming").and_then(|v| v.as_str()),
            Some("false")
        );
    }

    #[test]
    fn infers_magnet_and_http_names() {
        let (name, ext) = infer_name_from_uri("magnet:?xt=urn:btih:1234&dn=Ubuntu+24.04+LTS");
        assert_eq!(name, "Ubuntu 24.04 LTS");
        assert_eq!(ext, "torrent");

        let (name2, ext2) = infer_name_from_uri("ftp://mirror.example.com/pub/release.tar.gz?v=1");
        assert_eq!(name2, "release.tar.gz");
        assert_eq!(ext2, "gz");

        let (name3, ext3) = infer_name_from_uri(
            "https://release-assets.githubusercontent.com/github-production-release-asset/123/0d6ea112-4318-4901-b039-69382392d3ab?response-content-disposition=attachment%3B%20filename%3DdanDown.Beta._0.1.6_x64-setup.exe",
        );
        assert_eq!(name3, "danDown.Beta._0.1.6_x64-setup.exe");
        assert_eq!(ext3, "exe");
    }
}

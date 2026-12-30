use std::{collections::HashMap, sync::atomic::Ordering, time::Duration};

use serde::{Deserialize, Serialize};
use tokio::net::TcpStream;

use super::extension::{write_json, write_raw_json};
use crate::{
    aria2,
    registry::Registry,
    repository::{chunk::ChunkRepository, download::DownloadRepository},
};
#[derive(Debug, Deserialize)]
pub(super) struct CookiesSyncPayload {
    pub(super) netscape_cookies: String,
}

#[derive(Debug, Deserialize)]
pub(super) struct ExtensionCapturePayload {
    pub(super) url: String,
    pub(super) title: Option<String>,
    pub(super) file_path: Option<String>,
    pub(super) referrer: Option<String>,
    pub(super) user_agent: Option<String>,
    pub(super) cookie_header: Option<String>,
    pub(super) headers: Option<HashMap<String, String>>,
    pub(super) chunk_count: Option<i64>,
    pub(super) start_paused: Option<bool>,
    pub(super) format_id: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(super) struct OpenVideoDialogPayload {
    pub(super) url: String,
}

#[derive(Debug, Serialize)]
pub(super) struct BridgeResponse {
    pub(super) ok: bool,
    pub(super) message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) download_id: Option<i64>,
}

#[derive(Debug, Serialize)]
pub(super) struct ProbeResponse {
    pub(super) ok: bool,
    pub(super) content_length: Option<u64>,
    pub(super) content_type: Option<String>,
    pub(super) file_name: Option<String>,
    pub(super) supports_range: bool,
}

#[derive(Debug, Serialize)]
pub(super) struct PickFolderResponse {
    pub(super) ok: bool,
    pub(super) path: Option<String>,
}

#[derive(Debug, Serialize)]
pub(super) struct DownloadSummaryItem {
    pub(super) id: i64,
    pub(super) file_name: String,
    pub(super) status: String,
    pub(super) downloaded_bytes: u64,
    pub(super) total_bytes: u64,
    pub(super) file_exist: bool,
    pub(super) url: String,
    pub(super) extension: String,
}

#[derive(Debug, Serialize)]
pub(super) struct DownloadsListResponse {
    pub(super) ok: bool,
    pub(super) downloads: Vec<DownloadSummaryItem>,
}

#[derive(Debug, Serialize)]
pub(super) struct ChunkStatusItem {
    pub(super) index: i64,
    pub(super) downloaded_bytes: u64,
    pub(super) total_bytes: u64,
    pub(super) status: String,
}

#[derive(Debug, Serialize)]
pub(super) struct DownloadStatusResponse {
    pub(super) ok: bool,
    pub(super) download_id: i64,
    pub(super) file_name: String,
    pub(super) file_path: String,
    pub(super) url: String,
    pub(super) content_type: String,
    pub(super) status: String,
    pub(super) downloaded_bytes: u64,
    pub(super) total_bytes: u64,
    pub(super) speed_bps: u64,
    pub(super) disk_speed_bps: u64,
    pub(super) eta_secs: u64,
    pub(super) supports_range: bool,
    pub(super) chunk_count: i64,
    pub(super) chunks: Vec<ChunkStatusItem>,
    pub(super) error_message: Option<String>,
}

pub(super) fn percent_decode(input: &str) -> String {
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

pub(super) fn parse_query(raw_path: &str) -> (&str, HashMap<String, String>) {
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

pub(super) async fn handle_probe(stream: &mut TcpStream, url: &str) {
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

pub(super) async fn handle_status(stream: &mut TcpStream, download_id: i64) {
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

pub(super) async fn handle_downloads_list(stream: &mut TcpStream) {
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

pub(super) async fn handle_open(stream: &mut TcpStream, download_id: i64, mode: &str) {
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

pub(super) async fn handle_pick_folder(stream: &mut TcpStream, initial_dir: Option<String>) {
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

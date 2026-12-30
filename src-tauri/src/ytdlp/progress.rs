use std::sync::Arc;

use super::{SpeedAndRemaining, FILE_PRINT_PREFIX, YTDLP_PROGRESS};
use crate::{
    emitter::Emitter,
    models::UpdateDownload,
    repository::download::DownloadRepository,
};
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

pub(super) async fn handle_ytdlp_progress_line(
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

pub(super) fn parse_final_filepath(line: &str) -> Option<String> {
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

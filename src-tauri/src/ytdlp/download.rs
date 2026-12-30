use std::{
    path::{Path, PathBuf},
    process::Stdio,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;
use tokio_util::sync::CancellationToken;

use super::{
    probe::{
        clear_info_cache, format_probe_error, fresh_info_cache, has_known_media_extension,
        is_audio_only_site_url, is_rejected_youtube_session, is_terminal_error, is_youtube_url,
        resolve_explicit_cookie_arg, CookieArg,
    },
    progress::{handle_ytdlp_progress_line, parse_final_filepath},
    tools::{
        cleanup_zero_byte_partials, collect_js_runtime_args, configure_no_window, find_ffmpeg_dir,
        find_ytdlp_binary, has_ffmpeg, kill_process_tree,
    },
    PP_PROGRESS_TEMPLATE, PROGRESS_TEMPLATE, YTDLP_ACTIVE, YTDLP_PROGRESS, YTDLP_SEMAPHORE,
};
use crate::{
    aria2,
    client::sanitize_file_name,
    emitter::Emitter,
    file::File,
    manager::DownloadsManager,
    models::{NewDownload, UpdateChunk, UpdateDownload},
    repository::{chunk::ChunkRepository, download::DownloadRepository, engine::EngineRepository},
};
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

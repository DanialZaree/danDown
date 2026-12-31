use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    process::Stdio,
    time::{Duration, SystemTime},
};

use serde_json::Value;
use tokio::process::Command;

use super::{
    tools::{
        collect_js_runtime_args, configure_no_window, find_ffmpeg_dir, find_ytdlp_binary,
        has_firefox_profile,
    },
    PlaylistEntry, PlaylistProbeInfo, VideoFormatOption, VideoProbeInfo, INFO_CACHE_MAX_AGE,
    LAST_YT_STRATEGY,
};
pub(super) fn is_youtube_url(url: &str) -> bool {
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
        || host == "fxtwitter.com"
        || host == "vxtwitter.com"
        || host == "fixupx.com"
        || host == "fixvx.com"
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
    if host == "reddit.com"
        || host.ends_with(".reddit.com")
        || host == "v.redd.it"
        || host == "redd.it"
    {
        return host == "v.redd.it" || host == "redd.it" || path.contains("/comments/");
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
    if host.ends_with(".bandcamp.com") || host == "bandcamp.com" {
        return path.starts_with("/track/") || path.starts_with("/album/");
    }
    if host == "mixcloud.com" || host.ends_with(".mixcloud.com") {
        return path.split('/').filter(|s| !s.is_empty()).count() >= 2;
    }
    if host == "audiomack.com" || host.ends_with(".audiomack.com") {
        return path.contains("/song/") || path.contains("/album/");
    }
    if host == "rumble.com" || host.ends_with(".rumble.com") {
        return path.starts_with("/v");
    }
    if host == "bilibili.com" || host.ends_with(".bilibili.com") || host == "b23.tv" {
        return host == "b23.tv" || path.starts_with("/video/");
    }
    if host == "kick.com" || host.ends_with(".kick.com") {
        return path.contains("/videos/") || path.contains("/clips/");
    }
    if host == "threads.net"
        || host.ends_with(".threads.net")
        || host == "threads.com"
        || host.ends_with(".threads.com")
    {
        return path.contains("/post/");
    }
    if host == "bsky.app" {
        return path.contains("/post/");
    }
    if host == "pinterest.com" || host.ends_with(".pinterest.com") || host == "pin.it" {
        return host == "pin.it" || path.starts_with("/pin/");
    }
    if host == "streamable.com" || host.ends_with(".streamable.com") {
        return path.len() > 1;
    }
    if host == "loom.com" || host.ends_with(".loom.com") {
        return path.starts_with("/share/");
    }
    if host == "vk.com" || host.ends_with(".vk.com") || host == "vkvideo.ru" {
        return path.contains("/video") || path.contains("/clip");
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

pub(super) fn fresh_info_cache(url: &str) -> Option<PathBuf> {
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

pub(super) fn clear_info_cache(url: &str) {
    let _ = std::fs::remove_file(info_cache_path(url));
}

#[derive(Clone, PartialEq, Eq)]
pub(super) enum CookieArg {
    None,
    File(String),
    Browser(String),
}

impl CookieArg {
    pub(super) fn apply(&self, cmd: &mut Command) {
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

    pub(super) fn is_none(&self) -> bool {
        matches!(self, CookieArg::None)
    }

    pub(super) fn to_spec(&self) -> String {
        match self {
            CookieArg::None => "none".to_string(),
            CookieArg::File(p) => format!("file:{p}"),
            CookieArg::Browser(b) => format!("browser:{b}"),
        }
    }

    pub(super) fn from_spec(spec: &str) -> Self {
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

pub(super) fn write_extension_cookies_temp_file() -> Option<String> {
    let raw = crate::bridge::get_extension_netscape_cookies();
    if raw.trim().is_empty() {
        return None;
    }
    let temp_path = std::env::temp_dir().join("dandown_ext_cookies.txt");
    std::fs::write(&temp_path, raw.as_bytes()).ok()?;
    Some(temp_path.to_string_lossy().into_owned())
}

pub(super) fn resolve_explicit_cookie_arg(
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

pub(super) fn is_terminal_error(stderr_lower: &str) -> bool {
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

pub(super) fn is_rejected_youtube_session(stderr_lower: &str) -> bool {
    stderr_lower.contains("the page needs to be reloaded")
        || stderr_lower.contains("cookies are no longer valid")
        || stderr_lower.contains("requested format is not available")
}

pub(super) fn last_error_line(raw: &str) -> String {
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

pub(super) fn format_probe_error(raw: &str) -> String {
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
    let mut has_audio_stream = false;
    let mut best_audio_ext: Option<String> = None;

    let is_video_ext = |ext: &str| {
        matches!(
            ext,
            "mp4" | "webm" | "mkv" | "mov" | "flv" | "m4v" | "ts" | "gif" | "3gp" | "avi"
        )
    };
    let is_audio_ext = |ext: &str| {
        matches!(
            ext,
            "m4a" | "mp3" | "opus" | "ogg" | "flac" | "wav" | "aac" | "weba"
        )
    };

    if let Some(arr) = json.get("formats").and_then(Value::as_array) {
        let dur_secs = duration.unwrap_or(0.0);
        for fmt in arr {
            let vcodec_opt = fmt.get("vcodec").and_then(Value::as_str);
            let acodec_opt = fmt.get("acodec").and_then(Value::as_str);
            let vcodec = vcodec_opt.unwrap_or("");
            let acodec = acodec_opt.unwrap_or("");
            let ext_str = fmt.get("ext").and_then(Value::as_str).unwrap_or("");
            let lower_ext = ext_str.to_ascii_lowercase();
            let height_opt = fmt.get("height").and_then(Value::as_u64).filter(|&h| h > 0);
            let width_opt = fmt.get("width").and_then(Value::as_u64).filter(|&w| w > 0);
            let fps_opt = fmt.get("fps").and_then(Value::as_f64).filter(|&f| f > 0.0);
            let vbr_opt = fmt.get("vbr").and_then(Value::as_f64).filter(|&b| b > 0.0);

            // Many extractors (including X/Twitter GIFs & direct MP4s, Reddit, Instagram, etc.)
            // omit `vcodec` (null) even for video/GIF streams. Only treat a format as explicitly
            // video-less when `vcodec == "none"`, or when it has an audio-only extension with no dimensions.
            let fmt_is_video = if vcodec == "none" {
                false
            } else if !vcodec.is_empty() {
                true
            } else {
                height_opt.is_some()
                    || width_opt.is_some()
                    || fps_opt.is_some()
                    || vbr_opt.is_some()
                    || is_video_ext(&lower_ext)
            };

            let fmt_is_audio_only = !fmt_is_video
                && (acodec != "none" && (!acodec.is_empty() || is_audio_ext(&lower_ext)));

            if acodec != "none" && (!acodec.is_empty() || is_audio_ext(&lower_ext)) {
                has_audio_stream = true;
            }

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

            if fmt_is_audio_only {
                if is_audio_ext(&lower_ext) {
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

            if fmt_is_video {
                has_video_stream = true;
                // Use the shorter dimension when both width & height are known so vertical videos
                // (e.g. 1080x1920 TikTok/Reels/Shorts/X) tier as 1080p instead of 1440p.
                let short_side = match (width_opt, height_opt) {
                    (Some(w), Some(h)) => Some(w.min(h)),
                    (_, h) => h,
                };
                if let Some(h) = short_side {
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
                        let target_map = if acodec != "none" && !acodec.is_empty() {
                            &mut muxed_heights
                        } else {
                            &mut video_only_heights
                        };
                        let is_h264_mp4 = vcodec.starts_with("avc1")
                            || vcodec.starts_with("h264")
                            || lower_ext == "mp4";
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

    // Fallback to top-level metadata for single-format extractors (e.g. X GIFs or direct media)
    // where `formats` may be empty or lack codec tags.
    if !has_video_stream {
        let top_vcodec = json.get("vcodec").and_then(Value::as_str).unwrap_or("");
        let top_ext = json
            .get("ext")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_ascii_lowercase();
        let top_has_dims = json.get("height").and_then(Value::as_u64).unwrap_or(0) > 0
            || json.get("width").and_then(Value::as_u64).unwrap_or(0) > 0;
        if top_vcodec != "none" && (!top_vcodec.is_empty() || top_has_dims || is_video_ext(&top_ext))
        {
            has_video_stream = true;
        }
    }

    let best_audio_bytes = best_audio_size.map(|(_, sz)| sz);

    let is_audio_only_media = if is_audio_only_site_url(&webpage_url) {
        !has_video_stream
    } else {
        !has_video_stream && has_audio_stream
    };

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
                        "bv*[height<={height}]+ba[ext=m4a]/bv*[width<={height}]+ba[ext=m4a]/bv*[height<={height}]+ba/bv*[width<={height}]+ba/b[height<={height}]/b[width<={height}]/b"
                    ),
                    (video_sz > 0).then_some(video_sz.saturating_add(audio_pad)),
                )
            } else {
                (
                    format!("b[height<={height}][ext=mp4]/b[width<={height}][ext=mp4]/b[height<={height}]/b[width<={height}]/b"),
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

        if has_audio_stream || is_youtube_url(&webpage_url) {
            formats.push(VideoFormatOption {
                format_id: "ba/b".to_string(),
                label: "Audio Only (Best)".to_string(),
                ext: "m4a".to_string(),
                filesize: best_audio_bytes,
                is_audio_only: true,
            });
        }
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

pub(super) fn is_audio_only_site_url(raw_url: &str) -> bool {
    let lower = raw_url.trim().to_ascii_lowercase();
    lower.contains("soundcloud.com/")
        || lower.contains("on.soundcloud.com/")
        || lower.contains("bandcamp.com/")
        || lower.contains("mixcloud.com/")
        || lower.contains("audiomack.com/")
}

pub(super) fn has_known_media_extension(name: &str) -> bool {
    let Some(ext) = Path::new(name).extension().and_then(|s| s.to_str()) else {
        return false;
    };
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "mp4" | "mkv" | "webm" | "mov" | "m4a" | "mp3" | "opus" | "ogg" | "flac" | "wav" | "aac"
    )
}


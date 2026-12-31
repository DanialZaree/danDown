mod download;
mod probe;
mod progress;
mod tools;

use std::{
    sync::{Arc, LazyLock},
    time::Duration,
};

use dashmap::DashMap;
use serde::{Deserialize, Serialize};
use tokio_util::sync::CancellationToken;

use self::probe::CookieArg;

pub use self::{
    download::{
        cancel_ytdlp_download, is_ytdlp_download, resume_ytdlp_download,
        start_ytdlp_download_with_pause,
    },
    probe::{is_playlist_url, is_supported_video_site_url, probe_formats, probe_playlist},
    tools::{check_status, install_ffmpeg, update_ytdlp},
};
pub(super) const PROGRESS_TEMPLATE: &str = "download:DANDOWN_PROG|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s";
pub(super) const PP_PROGRESS_TEMPLATE: &str = "postprocess:DANDOWN_PP|%(progress)j";
pub(super) const FILE_PRINT_PREFIX: &str = "DANDOWN_FILE|";
pub(super) const INFO_CACHE_MAX_AGE: Duration = Duration::from_secs(5 * 60);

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
pub(super) struct SpeedAndRemaining {
    pub(super) speed: u64,
    pub(super) remaining_time: u64,
}

pub(super) static YTDLP_ACTIVE: LazyLock<DashMap<i64, CancellationToken>> =
    LazyLock::new(DashMap::new);
pub(super) static YTDLP_PROGRESS: LazyLock<DashMap<i64, (u64, u64)>> =
    LazyLock::new(DashMap::new);
pub(super) static YTDLP_SEMAPHORE: LazyLock<Arc<tokio::sync::Semaphore>> =
    LazyLock::new(|| Arc::new(tokio::sync::Semaphore::new(3)));

/// Returns `(downloaded_bytes, total_bytes)` pairs for all active `yt-dlp` downloads.
pub fn snapshot_active_progress() -> Vec<(u64, u64)> {
    YTDLP_PROGRESS.iter().map(|entry| *entry.value()).collect()
}

pub fn get_live_progress(download_id: i64) -> Option<(u64, u64)> {
    YTDLP_PROGRESS.get(&download_id).map(|entry| *entry.value())
}
pub(super) static FFMPEG_INSTALL_LOCK: LazyLock<tokio::sync::Mutex<()>> =
    LazyLock::new(|| tokio::sync::Mutex::new(()));
pub(super) static YTDLP_UPDATE_LOCK: LazyLock<tokio::sync::Mutex<()>> =
    LazyLock::new(|| tokio::sync::Mutex::new(()));
static LAST_YT_STRATEGY: LazyLock<std::sync::RwLock<Option<(CookieArg, Option<String>)>>> =
    LazyLock::new(|| std::sync::RwLock::new(None));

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
        assert!(is_supported_video_site_url(
            "https://fxtwitter.com/user/status/1234567890"
        ));
        assert!(is_supported_video_site_url(
            "https://artist.bandcamp.com/track/demo-song"
        ));
        assert!(is_supported_video_site_url(
            "https://www.mixcloud.com/dj/live-set/"
        ));
        assert!(is_supported_video_site_url(
            "https://audiomack.com/artist/song/track-name"
        ));
        assert!(is_supported_video_site_url(
            "https://www.threads.net/@user/post/ABC123"
        ));
        assert!(is_supported_video_site_url(
            "https://bsky.app/profile/user.bsky.social/post/3l12345"
        ));
        assert!(is_supported_video_site_url(
            "https://kick.com/streamer/clips/clip_123"
        ));
        assert!(is_supported_video_site_url(
            "https://www.pinterest.com/pin/123456789/"
        ));
        assert!(is_supported_video_site_url(
            "https://streamable.com/abc123"
        ));
        assert!(is_supported_video_site_url(
            "https://www.loom.com/share/abc123def456"
        ));
        assert!(!is_supported_video_site_url(
            "https://cdn.example.com/archive.rar"
        ));
        assert!(!is_supported_video_site_url(
            "https://cdn.example.com/movie.mp4"
        ));
        assert!(!is_supported_video_site_url(
            "https://cdn.example.com/reaction.gif"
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

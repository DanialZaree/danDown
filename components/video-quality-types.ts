export interface VideoFormatOption {
  format_id: string;
  label: string;
  ext: string;
  filesize: number | null;
  is_audio_only: boolean;
}

export interface VideoProbeInfo {
  title: string;
  uploader: string | null;
  duration: number | null;
  thumbnail: string | null;
  webpage_url: string;
  resolved_cookies_source?: string | null;
  resolved_extractor_args?: string | null;
  ffmpeg_available?: boolean;
  formats: VideoFormatOption[];
}

export interface PlaylistEntry {
  id: string;
  title: string;
  url: string;
  duration: number | null;
  uploader: string | null;
  thumbnail: string | null;
}

export interface PlaylistProbeInfo {
  title: string;
  uploader: string | null;
  webpage_url: string;
  entries: PlaylistEntry[];
  resolved_cookies_source?: string | null;
  ffmpeg_available?: boolean;
}

export const PLAYLIST_QUALITY_PRESETS = [
  { id: 'auto', label: 'Best Available MP4 (Auto)', isAudio: false },
  {
    id: 'bv*[height<=2160]+ba[ext=m4a]/bv*[height<=2160]+ba/b[height<=2160][ext=mp4]/b',
    label: '2160p (4K UHD)',
    isAudio: false,
  },
  {
    id: 'bv*[height<=1440]+ba[ext=m4a]/bv*[height<=1440]+ba/b[height<=1440][ext=mp4]/b',
    label: '1440p (2K QHD)',
    isAudio: false,
  },
  {
    id: 'bv*[height<=1080]+ba[ext=m4a]/bv*[height<=1080]+ba/b[height<=1080][ext=mp4]/b',
    label: '1080p (Full HD)',
    isAudio: false,
  },
  {
    id: 'bv*[height<=720]+ba[ext=m4a]/bv*[height<=720]+ba/b[height<=720][ext=mp4]/b',
    label: '720p (HD)',
    isAudio: false,
  },
  {
    id: 'bv*[height<=480]+ba[ext=m4a]/bv*[height<=480]+ba/b[height<=480][ext=mp4]/b',
    label: '480p (SD)',
    isAudio: false,
  },
  { id: 'ba/b', label: 'Audio Only (Best M4A)', isAudio: true },
];

export function fmtDuration(secs?: number | null): string {
  if (!secs || secs <= 0) return '';
  const total = Math.round(secs);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

export function fmtSize(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes >= 1024 * 1024 * 1024) return `~${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  return `~${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function isAudioSiteUrl(rawUrl: string): boolean {
  const lower = rawUrl.trim().toLowerCase();
  return (
    lower.includes('soundcloud.com/') ||
    lower.includes('bandcamp.com/') ||
    lower.includes('mixcloud.com/') ||
    lower.includes('audiomack.com/')
  );
}

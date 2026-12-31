export type BuilderPreset = 'default' | 'high-throughput' | 'low-cpu' | 'satellite' | 'custom';
export type DownloadEngine = 'native' | 'aria2';
export type DuplicatePolicy = 'rename' | 'overwrite' | 'skip';
export type PostDownloadAction = 'none' | 'notify' | 'quit' | 'sleep' | 'shutdown';

export interface AppSettings {
  schemaVersion: number;
  preset: BuilderPreset;
  defaultEngine: DownloadEngine;
  aria2Path: string;
  ytdlpPath: string;
  ytdlpCookiesBrowser: string;
  ytdlpCookiesFile: string;
  maxConcurrentDownloads: number;
  chunkCount: number;
  maxRetries: number;
  backoffFactor: number;
  timeoutSecs: number;
  defaultDownloadDir: string;
  autoCategorizeFolders: boolean;
  duplicatePolicy: DuplicatePolicy;
  globalSpeedLimitKbps: number;
  speedLimitEnabled: boolean;
  savedSpeedLimitKbps: number;
  postDownloadAction: PostDownloadAction;
  clipboardMonitor: boolean;
  autoCheckUpdates: boolean;
  extAutoIntercept: boolean;
  extShowPopup: boolean;
  extFloatingButton: boolean;
  extSelectionPill: boolean;
  extMinCaptureMb: number;
  extIgnoredDomains: string;
  extIgnoredExts: string;
}

export const PRESET_CONFIGS: Record<
  Exclude<BuilderPreset, 'custom'>,
  Pick<AppSettings, 'chunkCount' | 'maxRetries' | 'backoffFactor' | 'timeoutSecs'>
> = {
  default: {
    chunkCount: 8,
    maxRetries: 3,
    backoffFactor: 2,
    timeoutSecs: 30,
  },
  'high-throughput': {
    chunkCount: 16,
    maxRetries: 5,
    backoffFactor: 2,
    timeoutSecs: 45,
  },
  'low-cpu': {
    chunkCount: 2,
    maxRetries: 3,
    backoffFactor: 2,
    timeoutSecs: 30,
  },
  satellite: {
    chunkCount: 8,
    maxRetries: 10,
    backoffFactor: 3,
    timeoutSecs: 90,
  },
};

export const DEFAULT_APP_SETTINGS: AppSettings = {
  schemaVersion: 4,
  preset: 'default',
  defaultEngine: 'aria2',
  aria2Path: '',
  ytdlpPath: '',
  ytdlpCookiesBrowser: 'auto',
  ytdlpCookiesFile: '',
  maxConcurrentDownloads: 16,
  ...PRESET_CONFIGS.default,
  defaultDownloadDir: '',
  autoCategorizeFolders: true,
  duplicatePolicy: 'rename',
  globalSpeedLimitKbps: 0,
  speedLimitEnabled: false,
  savedSpeedLimitKbps: 2048,
  postDownloadAction: 'notify',
  clipboardMonitor: false,
  autoCheckUpdates: true,
  extAutoIntercept: true,
  extShowPopup: true,
  extFloatingButton: false,
  extSelectionPill: true,
  extMinCaptureMb: 0,
  extIgnoredDomains: '',
  extIgnoredExts: '',
};

const STORAGE_KEY = 'danDown_app_settings_v1';
const SETTINGS_EVENT = 'danDown-settings-changed';

export function getAppSettings(): AppSettings {
  if (typeof window === 'undefined') {
    return DEFAULT_APP_SETTINGS;
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return DEFAULT_APP_SETTINGS;
    }
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    const merged: AppSettings = {
      ...DEFAULT_APP_SETTINGS,
      ...parsed,
      chunkCount: Math.min(32, Math.max(1, Number(parsed.chunkCount ?? 8))),
      maxConcurrentDownloads: Math.min(
        16,
        Math.max(1, Number(parsed.maxConcurrentDownloads ?? 16)),
      ),
      extMinCaptureMb: Math.max(
        0,
        Number.isFinite(Number(parsed.extMinCaptureMb)) ? Number(parsed.extMinCaptureMb) : 0,
      ),
    };

    if (parsed.schemaVersion === undefined || parsed.schemaVersion < 4) {
      merged.schemaVersion = 4;
      merged.extFloatingButton = false;
      if (parsed.schemaVersion === undefined || parsed.schemaVersion < 3) {
        merged.autoCategorizeFolders = true;
      }
      if (parsed.schemaVersion === undefined || parsed.schemaVersion < 2) {
        merged.maxConcurrentDownloads = 16;
        merged.extMinCaptureMb = 0;
        if (merged.ytdlpPath && !merged.ytdlpPath.toLowerCase().includes('yt-dlp')) {
          merged.ytdlpPath = '';
        }
      }
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
    }

    return merged;
  } catch {
    return DEFAULT_APP_SETTINGS;
  }
}

export function saveAppSettings(next: AppSettings): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent(SETTINGS_EVENT));
  } catch (err) {
    console.error('Failed to save settings:', err);
  }
}

export function subscribeAppSettings(listener: () => void): () => void {
  if (typeof window === 'undefined') {
    return () => {};
  }
  window.addEventListener(SETTINGS_EVENT, listener);
  window.addEventListener('storage', listener);
  return () => {
    window.removeEventListener(SETTINGS_EVENT, listener);
    window.removeEventListener('storage', listener);
  };
}

const DOWNLOADABLE_URL_RE =
  /\.(zip|rar|7z|tar|gz|bz2|xz|iso|exe|msi|dmg|pkg|deb|rpm|appimage|apk|mp4|mkv|webm|avi|mov|mp3|flac|wav|ogg|m4a|pdf|epub|csv|json|sql|bin|img|m3u8)(\?|#|$)/i;

export function looksLikeDownloadableUrl(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.includes(' ') || trimmed.includes('\n')) {
    return false;
  }
  if (/^magnet:\?\S+/i.test(trimmed)) {
    return true;
  }
  try {
    const u = new URL(trimmed);
    if (!['http:', 'https:', 'ftp:', 'sftp:'].includes(u.protocol)) {
      return false;
    }
    return DOWNLOADABLE_URL_RE.test(u.pathname);
  } catch {
    return false;
  }
}

function trimTrailingPunctuation(raw: string): string {
  let out = raw.trim().replace(/[.,;:!?'"\]}>]+$/, '');
  while (out.endsWith(')')) {
    const opens = (out.match(/\(/g) || []).length;
    const closes = (out.match(/\)/g) || []).length;
    if (closes > opens) {
      out = out.slice(0, -1).replace(/[.,;:!?'"\]}>]+$/, '');
    } else {
      break;
    }
  }
  return out;
}

function tryAddCandidate(raw: string, unique: Set<string>, assumeHttps = false): void {
  const cleaned = trimTrailingPunctuation(raw);
  if (!cleaned) return;
  if (/^magnet:\?/i.test(cleaned)) {
    unique.add(cleaned);
    return;
  }
  const normalized =
    assumeHttps && !/^[a-z][a-z0-9+.-]*:\/\//i.test(cleaned) ? `https://${cleaned}` : cleaned;
  try {
    const parsed = new URL(normalized);
    if (['http:', 'https:', 'ftp:', 'sftp:'].includes(parsed.protocol)) {
      unique.add(parsed.toString());
    }
  } catch {
    // ignore malformed URL tokens
  }
}

export function extractUrlsFromText(text: string, html?: string): string[] {
  const unique = new Set<string>();

  if (html && typeof DOMParser !== 'undefined') {
    try {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      doc.querySelectorAll('a[href], video[src], audio[src], source[src]').forEach((el) => {
        const attr = el.getAttribute('href') || el.getAttribute('src') || '';
        if (/^(?:https?|s?ftp):\/\/|^magnet:\?/i.test(attr.trim())) {
          tryAddCandidate(attr, unique, false);
        }
      });
    } catch {
      // ignore malformed clipboard HTML
    }
  }

  const schemeMatches =
    text.match(/(?:https?|s?ftp):\/\/[^\s"'<>`\[\]{}|\\^]+|magnet:\?[^\s"'<>`\[\]{}|\\^]+/gi) ?? [];
  for (const raw of schemeMatches) {
    tryAddCandidate(raw, unique, false);
  }

  const wwwMatches =
    text.match(/(?<![a-z0-9@/:.-])www\.[a-z0-9-]+(?:\.[a-z0-9-]+)+\/[^\s"'<>`\[\]{}|\\^]+/gi) ?? [];
  for (const raw of wwwMatches) {
    tryAddCandidate(raw, unique, true);
  }

  return Array.from(unique);
}

function splitCommaTokens(raw: string, stripDot = false): string[] {
  return raw
    .split(/[\s,;]+/)
    .map((s) => s.trim().toLowerCase())
    .map((s) => (stripDot ? s.replace(/^\.+/, '') : s))
    .filter(Boolean);
}

export async function syncSettingsToBridge(settings: AppSettings): Promise<void> {
  const effectiveSpeedLimitKbps = settings.speedLimitEnabled
    ? Math.max(0, Math.round(settings.savedSpeedLimitKbps || settings.globalSpeedLimitKbps || 0))
    : 0;

  try {
    await fetch('http://127.0.0.1:17890/defaults', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        default_download_dir: settings.defaultDownloadDir || null,
        chunk_count: settings.chunkCount,
        auto_categorize_folders: settings.autoCategorizeFolders,
        duplicate_policy: settings.duplicatePolicy,
        global_speed_limit_kbps: effectiveSpeedLimitKbps,
        ext_auto_intercept: settings.extAutoIntercept,
        ext_show_popup: settings.extShowPopup,
        ext_floating_button: settings.extFloatingButton,
        ext_selection_pill: settings.extSelectionPill,
        ext_min_capture_mb: settings.extMinCaptureMb,
        ext_ignored_domains: splitCommaTokens(settings.extIgnoredDomains),
        ext_ignored_exts: splitCommaTokens(settings.extIgnoredExts, true),
      }),
    });
  } catch {
    // bridge offline
  }

  if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('set_global_speed_limit', { limitKbps: effectiveSpeedLimitKbps });
      await invoke('engine_change_global_option', {
        options: {
          'max-concurrent-downloads': String(settings.maxConcurrentDownloads || 16),
        },
      }).catch(() => {});
    } catch {
      // ignore outside tauri
    }
  }
}

export function isSupportedVideoSiteUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl.trim());
    if (!['http:', 'https:'].includes(u.protocol)) return false;
    const host = u.hostname.toLowerCase();
    const path = u.pathname.toLowerCase();

    if (
      /\.(mp4|mkv|webm|mov|avi|mp3|m4a|flac|wav|ogg|m3u8|mpd|zip|rar|7z|tar|gz|iso|exe|msi|dmg|deb|rpm|pdf|png|jpe?g|webp|gif)$/i.test(
        path,
      )
    ) {
      return false;
    }

    if (
      (host === 'youtube.com' || host.endsWith('.youtube.com')) &&
      (path.startsWith('/watch') ||
        path.startsWith('/shorts/') ||
        path.startsWith('/live/') ||
        path.startsWith('/playlist') ||
        path.startsWith('/embed/'))
    ) {
      return true;
    }
    if (host === 'youtu.be' && path.length > 1) return true;
    if ((host === 'vimeo.com' || host.endsWith('.vimeo.com')) && /^\/\d+/.test(path)) return true;
    if (
      (host === 'twitch.tv' || host.endsWith('.twitch.tv')) &&
      (path.includes('/videos/') || path.includes('/clip/') || host.startsWith('clips.'))
    ) {
      return true;
    }
    if (
      (host === 'x.com' ||
        host.endsWith('.x.com') ||
        host === 'twitter.com' ||
        host.endsWith('.twitter.com') ||
        host === 'fxtwitter.com' ||
        host === 'vxtwitter.com' ||
        host === 'fixupx.com' ||
        host === 'fixvx.com') &&
      (path.includes('/status/') || path.includes('/i/broadcasts/'))
    ) {
      return true;
    }
    if (
      (host === 'instagram.com' || host.endsWith('.instagram.com')) &&
      (path.startsWith('/reel/') ||
        path.startsWith('/reels/') ||
        path.startsWith('/p/') ||
        path.startsWith('/tv/') ||
        path.startsWith('/stories/'))
    ) {
      return true;
    }
    if (
      (host === 'tiktok.com' || host.endsWith('.tiktok.com')) &&
      (path.includes('/video/') ||
        path.includes('/photo/') ||
        host.startsWith('vm.') ||
        host.startsWith('vt.'))
    ) {
      return true;
    }
    if (
      (host === 'reddit.com' ||
        host.endsWith('.reddit.com') ||
        host === 'v.redd.it' ||
        host === 'redd.it') &&
      (host === 'v.redd.it' || host === 'redd.it' || path.includes('/comments/'))
    ) {
      return true;
    }
    if (
      (host === 'facebook.com' || host.endsWith('.facebook.com') || host === 'fb.watch') &&
      (host === 'fb.watch' ||
        path.startsWith('/watch') ||
        path.includes('/reel/') ||
        path.includes('/videos/') ||
        path.startsWith('/share/v/') ||
        path.startsWith('/share/r/'))
    ) {
      return true;
    }
    if (
      (host === 'dailymotion.com' || host.endsWith('.dailymotion.com') || host === 'dai.ly') &&
      (host === 'dai.ly' || path.startsWith('/video/'))
    ) {
      return true;
    }
    if (
      (host === 'soundcloud.com' || host.endsWith('.soundcloud.com')) &&
      path.split('/').filter(Boolean).length >= 2
    ) {
      return true;
    }
    if (
      (host === 'bandcamp.com' || host.endsWith('.bandcamp.com')) &&
      (path.startsWith('/track/') || path.startsWith('/album/'))
    ) {
      return true;
    }
    if (
      (host === 'mixcloud.com' || host.endsWith('.mixcloud.com')) &&
      path.split('/').filter(Boolean).length >= 2
    ) {
      return true;
    }
    if (
      (host === 'audiomack.com' || host.endsWith('.audiomack.com')) &&
      (path.includes('/song/') || path.includes('/album/'))
    ) {
      return true;
    }
    if ((host === 'rumble.com' || host.endsWith('.rumble.com')) && path.startsWith('/v')) {
      return true;
    }
    if (
      (host === 'bilibili.com' || host.endsWith('.bilibili.com') || host === 'b23.tv') &&
      (host === 'b23.tv' || path.startsWith('/video/'))
    ) {
      return true;
    }
    if (
      (host === 'kick.com' || host.endsWith('.kick.com')) &&
      (path.includes('/videos/') || path.includes('/clips/'))
    ) {
      return true;
    }
    if (
      (host === 'threads.net' ||
        host.endsWith('.threads.net') ||
        host === 'threads.com' ||
        host.endsWith('.threads.com')) &&
      path.includes('/post/')
    ) {
      return true;
    }
    if (host === 'bsky.app' && path.includes('/post/')) {
      return true;
    }
    if (
      (host === 'pinterest.com' || host.endsWith('.pinterest.com') || host === 'pin.it') &&
      (host === 'pin.it' || path.startsWith('/pin/'))
    ) {
      return true;
    }
    if ((host === 'streamable.com' || host.endsWith('.streamable.com')) && path.length > 1) {
      return true;
    }
    if ((host === 'loom.com' || host.endsWith('.loom.com')) && path.startsWith('/share/')) {
      return true;
    }
    if (
      (host === 'vk.com' || host.endsWith('.vk.com') || host === 'vkvideo.ru') &&
      (path.includes('/video') || path.includes('/clip'))
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function isVideoPlaylistUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl.trim());
    const host = u.hostname.toLowerCase();
    const path = u.pathname.toLowerCase();
    if (host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtu.be') {
      if (path.startsWith('/playlist')) return true;
      const list = u.searchParams.get('list')?.trim();
      return Boolean(list);
    }
    if (
      (host === 'soundcloud.com' || host.endsWith('.soundcloud.com')) &&
      path.includes('/sets/')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function isPurePlaylistUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl.trim());
    const host = u.hostname.toLowerCase();
    const path = u.pathname.toLowerCase();
    if ((host === 'youtube.com' || host.endsWith('.youtube.com')) && path.startsWith('/playlist')) {
      return true;
    }
    if (
      (host === 'soundcloud.com' || host.endsWith('.soundcloud.com')) &&
      path.includes('/sets/')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

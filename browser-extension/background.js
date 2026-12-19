const BRIDGE_BASE = 'http://127.0.0.1:17890';
const actionApi = chrome.action || chrome.browserAction;
const sessionStore = chrome.storage?.session || chrome.storage?.local;
const MIN_CAPTURE_BYTES = 0; // Default 0 MB captures all sizes unless user sets a threshold
const MIN_DIRECT_MEDIA_BYTES = 512 * 1024; // Ignore tiny segment chunks (< 512 KiB)
const POPUP_DEDUPE_MS = 4000;
let altBypassUntil = 0;

const PLAYLIST_URL_RE = /\.(m3u8|mpd)(\?|#|$)/i;
const PLAYLIST_MIME_RE = /(mpegurl|dash\+xml)/i;
const DIRECT_MEDIA_URL_RE = /\.(mp4|webm|mkv|m4a|mp3|flac|ogg)(\?|#|$)/i;
const DIRECT_MEDIA_MIME_RE = /(video\/mp4|video\/webm|video\/x-matroska|audio\/mpeg|audio\/flac)/i;
const SEGMENT_URL_RE =
  /(\.(m4s|ts|cmfa|cmfv|fmp4)(\?|#|$)|\/(data|seg|segment|chunk|media|frag)[-_]?\d+\.)/i;

// Per-tab detected media streams: Map<tabId, Array<{ url, type, title, referrer, seenAt }>>
const tabMedia = new Map();
// Short-lived bypass set when user clicks "Browser Download" in the capture dialog
const browserBypassUrls = new Set();
// Bounded set of download IDs already handled to avoid duplicate processing
const handledDownloadIds = new Set();
// Short-lived per-URL popup dedupe so browser redirects/session restores don't double-open popups
const recentPopupUrls = new Map();
// Grace window on browser startup so restored tabs/downloads don't trigger popups
let browserStartupGraceUntil = 0;

function recordHandledDownloadId(id) {
  handledDownloadIds.add(id);
  if (handledDownloadIds.size > 500) {
    const oldest = handledDownloadIds.values().next().value;
    if (oldest !== undefined) handledDownloadIds.delete(oldest);
  }
}

const DEFAULT_PREFS = {
  autoIntercept: true,
  showPopup: true,
  floatingButton: false,
  selectionPill: true,
  minCaptureMb: 0,
  ignoredDomains: [],
  ignoredExts: [],
};

let lastDefaultsSyncAt = 0;

async function syncBridgeDefaults(force = false) {
  const now = Date.now();
  if (!force && now - lastDefaultsSyncAt < 8000) return;
  lastDefaultsSyncAt = now;
  try {
    const res = await fetch(`${BRIDGE_BASE}/defaults`, {
      method: 'GET',
      signal: AbortSignal.timeout(600),
    });
    if (!res.ok) return;
    const data = await res.json();
    const parsedMin = Number(data.ext_min_capture_mb);
    const patch = {
      autoIntercept: data.ext_auto_intercept !== false,
      showPopup: data.ext_show_popup !== false,
      floatingButton: false,
      selectionPill: data.ext_selection_pill !== false,
      minCaptureMb: Number.isFinite(parsedMin) && parsedMin >= 0 ? parsedMin : 0,
      ignoredDomains: Array.isArray(data.ext_ignored_domains) ? data.ext_ignored_domains : [],
      ignoredExts: Array.isArray(data.ext_ignored_exts) ? data.ext_ignored_exts : [],
    };
    await chrome.storage.local.set(patch);
    void syncVideoCookiesToBridge();
  } catch {
    // bridge offline; keep cached storage values
  }
}

let lastCookieSyncAt = 0;

const FRAGMENTED_CDN_RE =
  /(googlevideo\.com\/videoplayback|fbcdn\.net\/|cdninstagram\.com\/|tiktokcdn|twimg\.com\/ext_tw_video|v\.redd\.it\/.*DASH_)/i;

function isVideoSiteUrl(rawUrl) {
  if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) return false;
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return [
      'youtube.com',
      'youtu.be',
      'twitch.tv',
      'x.com',
      'twitter.com',
      'instagram.com',
      'tiktok.com',
      'vimeo.com',
      'soundcloud.com',
      'reddit.com',
      'facebook.com',
      'fb.watch',
      'dailymotion.com',
      'rumble.com',
      'bilibili.com',
    ].some((d) => host === d || host.endsWith(`.${d}`));
  } catch {
    return false;
  }
}

function cleanPageTitle(rawTitle, site) {
  let t = String(rawTitle || '').trim();
  t = t
    .replace(/^\(\d+\)\s*/, '')
    .replace(
      /\s*[-–—|]\s*(YouTube|Instagram|TikTok|X|Twitter|Twitch|Vimeo|SoundCloud|Dailymotion|Reddit|Facebook)\s*$/i,
      '',
    )
    .trim();
  return t || site || 'Page Media';
}

/**
 * Recognizes playable video / reel / playlist pages (YouTube, Instagram Reels & Posts,
 * TikTok, X/Twitter, Twitch, Vimeo, Reddit, Facebook, SoundCloud, etc.) so they always
 * appear in the extension's "This Page" tab and toolbar badge even when the site uses MSE/blobs.
 */
function detectPageVideoEntries(tab) {
  const rawUrl = tab?.url || '';
  if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) return [];
  let u;
  try {
    u = new URL(rawUrl);
  } catch {
    return [];
  }
  const host = u.hostname.toLowerCase();
  const path = u.pathname.toLowerCase();
  const out = [];

  if (host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtu.be') {
    const listId = u.searchParams.get('list')?.trim() || '';
    const title = cleanPageTitle(tab?.title, 'YouTube');
    if (path.startsWith('/playlist') && listId) {
      out.push({
        url: rawUrl,
        type: 'PLAYLIST',
        title,
        referrer: rawUrl,
        isPageMedia: true,
        isPlaylist: true,
        site: 'YouTube',
      });
    } else if (
      (host === 'youtu.be' && path.length > 1) ||
      path.startsWith('/watch') ||
      path.startsWith('/shorts/') ||
      path.startsWith('/live/')
    ) {
      out.push({
        url: rawUrl,
        type: path.startsWith('/shorts/') ? 'SHORT' : 'YOUTUBE',
        title,
        referrer: rawUrl,
        isPageMedia: true,
        isPlaylist: false,
        hasPlaylist: Boolean(listId),
        site: 'YouTube',
      });
      if (listId) {
        out.push({
          url: `https://www.youtube.com/playlist?list=${encodeURIComponent(listId)}`,
          type: 'PLAYLIST',
          title: `Full Playlist (${title})`,
          referrer: rawUrl,
          isPageMedia: true,
          isPlaylist: true,
          site: 'YouTube',
        });
      }
    }
    return out;
  }

  if (host === 'instagram.com' || host.endsWith('.instagram.com')) {
    if (
      path.startsWith('/reel/') ||
      path.startsWith('/reels/') ||
      path.startsWith('/p/') ||
      path.startsWith('/tv/') ||
      path.startsWith('/stories/')
    ) {
      const segs = u.pathname.split('/').filter(Boolean);
      const isReel = path.startsWith('/reel/') || path.startsWith('/reels/');
      const title = cleanPageTitle(
        tab?.title,
        isReel ? `Instagram Reel ${segs[1] || ''}`.trim() : 'Instagram Media',
      );
      out.push({
        url: rawUrl,
        type: isReel ? 'REEL' : 'INSTAGRAM',
        title,
        referrer: rawUrl,
        isPageMedia: true,
        isPlaylist: false,
        site: 'Instagram',
      });
    }
    return out;
  }

  if (
    (host === 'tiktok.com' || host.endsWith('.tiktok.com')) &&
    (path.includes('/video/') ||
      path.includes('/photo/') ||
      host.startsWith('vm.') ||
      host.startsWith('vt.'))
  ) {
    out.push({
      url: rawUrl,
      type: 'TIKTOK',
      title: cleanPageTitle(tab?.title, 'TikTok Video'),
      referrer: rawUrl,
      isPageMedia: true,
      isPlaylist: false,
      site: 'TikTok',
    });
    return out;
  }

  if (
    (host === 'x.com' ||
      host.endsWith('.x.com') ||
      host === 'twitter.com' ||
      host.endsWith('.twitter.com')) &&
    (path.includes('/status/') || path.includes('/i/broadcasts/'))
  ) {
    out.push({
      url: rawUrl,
      type: 'X VIDEO',
      title: cleanPageTitle(tab?.title, 'X Video'),
      referrer: rawUrl,
      isPageMedia: true,
      isPlaylist: false,
      site: 'X',
    });
    return out;
  }

  if (
    (host === 'twitch.tv' || host.endsWith('.twitch.tv')) &&
    (path.includes('/videos/') || path.includes('/clip/') || host.startsWith('clips.'))
  ) {
    out.push({
      url: rawUrl,
      type: 'TWITCH',
      title: cleanPageTitle(tab?.title, 'Twitch Video'),
      referrer: rawUrl,
      isPageMedia: true,
      isPlaylist: false,
      site: 'Twitch',
    });
    return out;
  }

  if ((host === 'vimeo.com' || host.endsWith('.vimeo.com')) && /^\/\d+/.test(path)) {
    out.push({
      url: rawUrl,
      type: 'VIMEO',
      title: cleanPageTitle(tab?.title, 'Vimeo Video'),
      referrer: rawUrl,
      isPageMedia: true,
      isPlaylist: false,
      site: 'Vimeo',
    });
    return out;
  }

  if ((host === 'reddit.com' || host.endsWith('.reddit.com')) && path.includes('/comments/')) {
    out.push({
      url: rawUrl,
      type: 'REDDIT',
      title: cleanPageTitle(tab?.title, 'Reddit Video'),
      referrer: rawUrl,
      isPageMedia: true,
      isPlaylist: false,
      site: 'Reddit',
    });
    return out;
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
    out.push({
      url: rawUrl,
      type: 'FACEBOOK',
      title: cleanPageTitle(tab?.title, 'Facebook Video'),
      referrer: rawUrl,
      isPageMedia: true,
      isPlaylist: false,
      site: 'Facebook',
    });
    return out;
  }

  if (
    (host === 'soundcloud.com' || host.endsWith('.soundcloud.com')) &&
    path.split('/').filter(Boolean).length >= 2
  ) {
    const isSet = path.includes('/sets/');
    out.push({
      url: rawUrl,
      type: isSet ? 'PLAYLIST' : 'AUDIO',
      title: cleanPageTitle(tab?.title, 'SoundCloud'),
      referrer: rawUrl,
      isPageMedia: true,
      isPlaylist: isSet,
      site: 'SoundCloud',
    });
    return out;
  }

  if (
    (host === 'dailymotion.com' || host.endsWith('.dailymotion.com')) &&
    path.startsWith('/video/')
  ) {
    out.push({
      url: rawUrl,
      type: 'VIDEO',
      title: cleanPageTitle(tab?.title, 'Dailymotion Video'),
      referrer: rawUrl,
      isPageMedia: true,
      isPlaylist: false,
      site: 'Dailymotion',
    });
    return out;
  }

  return out;
}

async function syncVideoCookiesToBridge(force = false) {
  if (!chrome.cookies?.getAll) return;
  const now = Date.now();
  if (!force && now - lastCookieSyncAt < 15_000) return;
  lastCookieSyncAt = now;
  try {
    const all = await chrome.cookies.getAll({});
    const suffixes = [
      'youtube.com',
      'google.com',
      'x.com',
      'twitter.com',
      'instagram.com',
      'tiktok.com',
      'twitch.tv',
      'vimeo.com',
      'soundcloud.com',
      'reddit.com',
      'facebook.com',
    ];
    const matched = all.filter((c) => {
      const dom = String(c.domain || '')
        .replace(/^\./, '')
        .toLowerCase();
      return suffixes.some((s) => dom === s || dom.endsWith(`.${s}`));
    });
    if (matched.length === 0) return;
    const lines = ['# Netscape HTTP Cookie File'];
    for (const c of matched) {
      const dom = String(c.domain || '');
      const sub = dom.startsWith('.') ? 'TRUE' : 'FALSE';
      const path = c.path || '/';
      const sec = c.secure ? 'TRUE' : 'FALSE';
      const exp = c.expirationDate ? Math.floor(c.expirationDate) : 0;
      lines.push(`${dom}\t${sub}\t${path}\t${sec}\t${exp}\t${c.name}\t${c.value}`);
    }
    await fetch(`${BRIDGE_BASE}/cookies`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ netscape_cookies: `${lines.join('\n')}\n` }),
      signal: AbortSignal.timeout(800),
    });
  } catch {
    // ignore if bridge offline
  }
}

async function getSettings() {
  await syncBridgeDefaults(false);
  return chrome.storage.local.get(DEFAULT_PREFS);
}

function isIgnoredByRules(targetUrl, referrerUrl, prefs) {
  const ignoredDomains = Array.isArray(prefs?.ignoredDomains) ? prefs.ignoredDomains : [];
  const ignoredExts = Array.isArray(prefs?.ignoredExts) ? prefs.ignoredExts : [];

  const checkHost = (rawUrl) => {
    if (!rawUrl || ignoredDomains.length === 0) return false;
    try {
      const host = new URL(rawUrl).hostname.toLowerCase();
      return ignoredDomains.some((dom) => {
        const clean = String(dom || '')
          .trim()
          .toLowerCase();
        return clean && (host === clean || host.endsWith(`.${clean}`) || host.includes(clean));
      });
    } catch {
      return false;
    }
  };

  if (checkHost(targetUrl) || checkHost(referrerUrl)) {
    return true;
  }

  if (ignoredExts.length > 0 && targetUrl) {
    try {
      const pathname = new URL(targetUrl).pathname;
      const extMatch = pathname.match(/\.([a-z0-9]{1,10})$/i);
      const ext = extMatch ? extMatch[1].toLowerCase() : '';
      if (
        ext &&
        ignoredExts.some(
          (e) =>
            String(e || '')
              .trim()
              .replace(/^\./, '')
              .toLowerCase() === ext,
        )
      ) {
        return true;
      }
    } catch {
      // ignore invalid URL
    }
  }

  return false;
}

async function isBridgeAlive(timeoutMs = 800) {
  try {
    const res = await fetch(`${BRIDGE_BASE}/ping`, {
      method: 'GET',
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function waitForBridge(timeoutMs = 4500) {
  if (await isBridgeAlive()) return true;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 400));
    if (await isBridgeAlive()) return true;
  }
  return false;
}

async function cleanupStaleWakeTabs(closeExtensionPopups = false) {
  try {
    const capturePrefix = chrome.runtime.getURL('capture.html');
    const batchPrefix = chrome.runtime.getURL('batch.html');
    const tabs = await chrome.tabs.query({});
    const staleIds = tabs
      .filter((tab) => {
        const url = tab.url || tab.pendingUrl || '';
        if (url.startsWith('dandown://')) return true;
        if (
          closeExtensionPopups &&
          (url.startsWith(capturePrefix) || url.startsWith(batchPrefix))
        ) {
          return true;
        }
        return false;
      })
      .map((tab) => tab.id)
      .filter((id) => typeof id === 'number');
    if (staleIds.length > 0) {
      await chrome.tabs.remove(staleIds).catch(() => {});
    }
  } catch {
    // ignore tab query/removal errors
  }
}

function ensureContextMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create(
      {
        id: 'dandown-download-link',
        title: 'Download with danDown',
        contexts: ['link', 'video', 'audio'],
      },
      () => void chrome.runtime.lastError,
    );
    chrome.contextMenus.create(
      {
        id: 'dandown-download-selection',
        title: 'Download selected links with danDown',
        contexts: ['selection'],
      },
      () => void chrome.runtime.lastError,
    );
    chrome.contextMenus.create(
      {
        id: 'dandown-download-all',
        title: 'Download all links with danDown',
        contexts: ['page'],
      },
      () => void chrome.runtime.lastError,
    );
    chrome.contextMenus.create(
      {
        id: 'dandown-download-page-media',
        title: 'Download page video / playlist with danDown',
        contexts: ['page'],
      },
      () => void chrome.runtime.lastError,
    );
  });
}

async function getCookieHeader(url) {
  try {
    const cookies = await chrome.cookies.getAll({ url });
    return cookies.map((c) => `${c.name}=${c.value}`).join('; ');
  } catch {
    return '';
  }
}

async function openVideoDialogInApp(url) {
  await syncVideoCookiesToBridge(true);
  const res = await fetch(`${BRIDGE_BASE}/open-video-dialog`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url }),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(data?.message || `danDown bridge returned HTTP ${res.status}`);
  }
  return data || { ok: true };
}

async function sendToDanDown({
  url,
  referrer,
  title,
  filePath,
  chunkCount = 8,
  startPaused = false,
}) {
  const cookieHeader = await getCookieHeader(url);
  const res = await fetch(`${BRIDGE_BASE}/download`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      url,
      referrer: referrer || undefined,
      title: title || undefined,
      file_path: filePath || undefined,
      user_agent: navigator.userAgent,
      cookie_header: cookieHeader || undefined,
      chunk_count: chunkCount,
      start_paused: Boolean(startPaused),
    }),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(data?.message || `danDown bridge returned HTTP ${res.status}`);
  }
  return data || { ok: true };
}

async function probeUrl(url) {
  const res = await fetch(`${BRIDGE_BASE}/probe?url=${encodeURIComponent(url)}`, {
    method: 'GET',
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.ok) {
    return { ok: false };
  }
  return data;
}

async function pickFolder(currentDir) {
  const res = await fetch(
    `${BRIDGE_BASE}/pick-folder?dir=${encodeURIComponent(currentDir || '')}`,
    { method: 'POST' },
  );
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.ok) {
    throw new Error(data?.message || `Folder picker error HTTP ${res.status}`);
  }
  return data;
}

async function getDownloadStatus(downloadId) {
  const res = await fetch(`${BRIDGE_BASE}/status?id=${encodeURIComponent(downloadId)}`, {
    method: 'GET',
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.ok) {
    const err = new Error(data?.message || `Status error HTTP ${res.status}`);
    if (res.status === 404) err.notFound = true;
    throw err;
  }
  return data;
}

async function controlDownload(downloadId, action) {
  let endpoint = '';
  if (action === 'pause') endpoint = `/pause?id=${encodeURIComponent(downloadId)}`;
  else if (action === 'resume') endpoint = `/resume?id=${encodeURIComponent(downloadId)}`;
  else if (action === 'cancel') endpoint = `/cancel?id=${encodeURIComponent(downloadId)}`;
  else if (action === 'open-file')
    endpoint = `/open?id=${encodeURIComponent(downloadId)}&mode=file`;
  else if (action === 'open-folder')
    endpoint = `/open?id=${encodeURIComponent(downloadId)}&mode=folder`;
  else throw new Error(`Unknown action: ${action}`);

  const res = await fetch(`${BRIDGE_BASE}${endpoint}`, { method: 'POST' });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(data?.message || `Action failed HTTP ${res.status}`);
  }
  return data || { ok: true };
}

function parseContentDispositionFilename(raw) {
  if (!raw || typeof raw !== 'string') return '';
  const utfMatch = raw.match(/filename\*\s*=\s*(?:UTF-8'')?([^;]+)/i);
  if (utfMatch?.[1]) {
    const cleaned = utfMatch[1].trim().replace(/^["']|["']$/g, '');
    try {
      const decoded = decodeURIComponent(cleaned).split(/[/\\]/).pop()?.trim() || '';
      if (decoded) return decoded;
    } catch {
      const fallback = cleaned.split(/[/\\]/).pop()?.trim() || '';
      if (fallback) return fallback;
    }
  }
  const plainMatch = raw.match(/filename\s*=\s*(?:"([^"]+)"|'([^']+)'|([^;]+))/i);
  const candidate = (plainMatch?.[1] || plainMatch?.[2] || plainMatch?.[3] || '').trim();
  if (!candidate) return '';
  try {
    return decodeURIComponent(candidate).split(/[/\\]/).pop()?.trim() || candidate;
  } catch {
    return candidate.split(/[/\\]/).pop()?.trim() || candidate;
  }
}

function isOpaqueOrExtensionless(name) {
  const clean = (name || '').trim();
  if (!clean) return true;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clean)) return true;
  if (/^[0-9a-f]{24,}$/i.test(clean)) return true;
  return !/\.[a-z0-9]{1,8}$/i.test(clean);
}

function extractFilenameFromUrl(rawUrl, queryOnly = false) {
  if (!rawUrl) return '';
  try {
    const u = new URL(rawUrl);
    for (const key of ['response-content-disposition', 'rscd', 'content-disposition']) {
      const val = u.searchParams.get(key);
      if (val) {
        const parsed = parseContentDispositionFilename(val);
        if (parsed) return parsed;
      }
    }
    for (const key of ['filename', 'file', 'name', 'download']) {
      const val = u.searchParams.get(key)?.trim() || '';
      if (val && /\.[a-z0-9]{1,8}$/i.test(val)) {
        return val.split(/[/\\]/).pop()?.trim() || val;
      }
    }
    if (queryOnly) return '';
    const last = u.pathname.split('/').pop() || '';
    try {
      return decodeURIComponent(last).trim();
    } catch {
      return last.trim();
    }
  } catch {
    return '';
  }
}

function inferSmartFilename({ itemFilename, finalUrl, originalUrl }) {
  const itemBase = (itemFilename || '').split(/[/\\]/).pop()?.trim() || '';
  if (itemBase && !isOpaqueOrExtensionless(itemBase)) return itemBase;

  const queryFinal = extractFilenameFromUrl(finalUrl, true);
  if (queryFinal && !isOpaqueOrExtensionless(queryFinal)) return queryFinal;

  const queryOrig = extractFilenameFromUrl(originalUrl, true);
  if (queryOrig && !isOpaqueOrExtensionless(queryOrig)) return queryOrig;

  const finalBase = extractFilenameFromUrl(finalUrl, false);
  const origBase = extractFilenameFromUrl(originalUrl, false);
  if (isOpaqueOrExtensionless(finalBase) && origBase && !isOpaqueOrExtensionless(origBase)) {
    return origBase;
  }
  return itemBase || queryFinal || queryOrig || finalBase || origBase || '';
}

function classifyExtCategory(ext, url) {
  if (/^magnet:\?/i.test(url)) return 'Archive';
  if (['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'iso', 'torrent'].includes(ext)) {
    return 'Archive';
  }
  if (['mp4', 'mkv', 'webm', 'mov', 'avi', 'flv', 'wmv', 'm3u8', 'mpd'].includes(ext)) {
    return 'Video';
  }
  if (['mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a', 'opus'].includes(ext)) {
    return 'Audio';
  }
  if (['exe', 'msi', 'dmg', 'pkg', 'deb', 'rpm', 'appimage', 'apk'].includes(ext)) {
    return 'Programs';
  }
  if (
    ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'csv', 'epub', 'rtf'].includes(ext)
  ) {
    return 'Documents';
  }
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico'].includes(ext)) {
    return 'Images';
  }
  if (detectPageVideoEntries({ url, title: '' }).length > 0) {
    return 'Video';
  }
  return 'Other';
}

function pruneRecentPopupUrls(now) {
  for (const [key, ts] of recentPopupUrls.entries()) {
    if (now - ts > POPUP_DEDUPE_MS) recentPopupUrls.delete(key);
  }
}

async function openCapturePopup({ url, originalUrl, referrer, title, filename, totalBytes, kind }) {
  const now = Date.now();
  pruneRecentPopupUrls(now);
  const primaryKey = url || '';
  const origKey = originalUrl || primaryKey;
  if (
    (primaryKey && now - (recentPopupUrls.get(primaryKey) || 0) < POPUP_DEDUPE_MS) ||
    (origKey && now - (recentPopupUrls.get(origKey) || 0) < POPUP_DEDUPE_MS)
  ) {
    return;
  }
  if (primaryKey) recentPopupUrls.set(primaryKey, now);
  if (origKey) recentPopupUrls.set(origKey, now);

  const captureId = `${now}_${Math.random().toString(36).slice(2, 8)}`;
  await sessionStore.set({
    [`capture_${captureId}`]: {
      url,
      originalUrl: originalUrl || url,
      referrer: referrer || '',
      title: title || '',
      filename: filename || '',
      totalBytes: totalBytes || 0,
      kind: kind || 'Direct File',
    },
  });

  const width = 580;
  const height = 355;
  let left;
  let top;
  try {
    const win = await chrome.windows.getLastFocused();
    if (win && typeof win.left === 'number' && typeof win.width === 'number') {
      left = Math.max(0, Math.round(win.left + (win.width - width) / 2));
      top = Math.max(0, Math.round(win.top + (win.height - height) / 2));
    }
  } catch {
    // fallback to default OS placement
  }

  const created = await chrome.windows.create({
    url: chrome.runtime.getURL(`capture.html?id=${encodeURIComponent(captureId)}`),
    type: 'popup',
    width,
    height,
    ...(left !== undefined ? { left, top } : {}),
  });
  if (created?.id !== undefined) {
    chrome.windows.update(created.id, { focused: true }).catch(() => {});
  }
}

async function openBatchPopup({ items, referrer, pageTitle, mode }) {
  const batchId = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  await sessionStore.set({
    [`batch_${batchId}`]: {
      items,
      referrer: referrer || '',
      pageTitle: pageTitle || '',
      mode: mode || 'all',
    },
  });

  const width = 600;
  const height = 470;
  let left;
  let top;
  try {
    const win = await chrome.windows.getLastFocused();
    if (win && typeof win.left === 'number' && typeof win.width === 'number') {
      left = Math.max(0, Math.round(win.left + (win.width - width) / 2));
      top = Math.max(0, Math.round(win.top + (win.height - height) / 2));
    }
  } catch {
    // fallback
  }

  const created = await chrome.windows.create({
    url: chrome.runtime.getURL(`batch.html?id=${encodeURIComponent(batchId)}`),
    type: 'popup',
    width,
    height,
    ...(left !== undefined ? { left, top } : {}),
  });
  if (created?.id !== undefined) {
    chrome.windows.update(created.id, { focused: true }).catch(() => {});
  }
}

async function extractTabLinks(tabId, mode, fallbackText, pageUrl) {
  let rawEntries = [];

  if (typeof tabId === 'number' && tabId >= 0) {
    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId },
        args: [mode],
        func: (targetMode) => {
          const URL_TEXT_RE = /(?:https?|s?ftp):\/\/[^\s"'<>]+|magnet:\?[^\s"'<>]+/gi;
          const SIZE_HINT_RE = /\b\d+(?:\.\d+)?\s*(?:B|KB|MB|GB|TB|KiB|MiB|GiB)\b/i;
          const entries = [];
          const collectFromNode = (el) => {
            const rawUrl = el.tagName === 'A' ? el.href : el.currentSrc || el.src;
            if (!rawUrl) return;
            const row = el.closest?.('li, tr, [role="row"], .Box-row');
            const sizeMatch = row?.textContent?.match(SIZE_HINT_RE);
            const text = (el.textContent || el.getAttribute('title') || '').trim();
            entries.push({ url: rawUrl, label: text, sizeHint: sizeMatch ? sizeMatch[0] : '' });
          };

          if (targetMode === 'selection') {
            const sel = window.getSelection();
            if (sel && !sel.isCollapsed && sel.rangeCount > 0) {
              document
                .querySelectorAll('a[href], video[src], audio[src], source[src]')
                .forEach((el) => {
                  try {
                    if (sel.containsNode(el, true)) collectFromNode(el);
                  } catch {
                    // ignore cross-boundary node errors
                  }
                });
              const plain = sel.toString() || '';
              const matches = plain.match(URL_TEXT_RE) || [];
              matches.forEach((m) => entries.push({ url: m, label: '', sizeHint: '' }));
            }
          } else {
            document
              .querySelectorAll('a[href], video[src], audio[src], source[src]')
              .forEach(collectFromNode);
          }
          return entries;
        },
      });
      if (Array.isArray(results?.[0]?.result)) {
        rawEntries = results[0].result;
      }
    } catch {
      // Restricted page (chrome:// etc.) — fall back to selection text below
    }
  }

  if (fallbackText) {
    const matches =
      fallbackText.match(/(?:https?|s?ftp):\/\/[^\s"'<>]+|magnet:\?[^\s"'<>]+/gi) || [];
    for (const m of matches) {
      rawEntries.push({ url: m, label: '' });
    }
  }

  if (mode === 'all' && typeof tabId === 'number') {
    const detected = tabMedia.get(tabId) || [];
    for (const media of detected) {
      rawEntries.unshift({ url: media.url, label: media.title || media.type });
    }
  }

  let pageBase = '';
  try {
    if (pageUrl) {
      const pu = new URL(pageUrl);
      pu.hash = '';
      pageBase = pu.toString();
    }
  } catch {
    // ignore
  }

  const seen = new Set();
  const normalized = [];

  for (const entry of rawEntries) {
    let raw = (entry?.url || '').trim();
    if (!raw) continue;

    const isMagnet = /^magnet:\?/i.test(raw);
    if (!isMagnet) {
      raw = raw.replace(/[),.;]+$/, '');
    }

    let parsedUrl;
    if (!isMagnet) {
      try {
        parsedUrl = new URL(raw);
      } catch {
        continue;
      }
      if (!['http:', 'https:', 'ftp:', 'sftp:'].includes(parsedUrl.protocol)) continue;
      if (parsedUrl.hash && pageBase) {
        const noHash = new URL(parsedUrl.toString());
        noHash.hash = '';
        if (noHash.toString() === pageBase) continue;
      }
      raw = parsedUrl.toString();
    }

    if (seen.has(raw)) continue;
    seen.add(raw);

    const filename = isMagnet
      ? (() => {
          const dn = raw.match(/(?:^|[?&])dn=([^&]+)/i)?.[1];
          if (dn) {
            try {
              return decodeURIComponent(dn.replace(/\+/g, ' '));
            } catch {
              return dn;
            }
          }
          return 'magnet-download';
        })()
      : extractFilenameFromUrl(raw, false);

    const extCompound = (filename || '').match(/\.(tar\.(?:gz|bz2|xz)|app\.tar\.gz)$/i);
    const extSingle = (filename || '').match(/\.([a-z0-9]{1,10})$/i);
    const ext = isMagnet
      ? 'torrent'
      : extCompound
        ? extCompound[1].toLowerCase()
        : extSingle
          ? extSingle[1].toLowerCase()
          : '';
    const cleanLabel = (entry?.label || '').replace(/\s+/g, ' ').trim();
    const displayName =
      filename && !isOpaqueOrExtensionless(filename)
        ? filename
        : cleanLabel && cleanLabel.length <= 120
          ? cleanLabel
          : filename || raw;

    normalized.push({
      url: raw,
      label: cleanLabel,
      filename: displayName,
      ext,
      category: classifyExtCategory(ext.split('.').pop() || ext, raw),
      sizeHint: entry?.sizeHint || '',
    });
  }

  return normalized;
}

async function updateActionBadge(tabId) {
  if (!actionApi?.setBadgeText) return;
  try {
    const prefs = await chrome.storage.local.get(DEFAULT_PREFS);
    if (!prefs.autoIntercept) {
      await actionApi.setBadgeText({ text: 'OFF' }).catch(() => {});
      await actionApi.setBadgeBackgroundColor?.({ color: '#52525b' }).catch(() => {});
      return;
    }

    let targetTab = null;
    if (typeof tabId === 'number' && tabId >= 0) {
      targetTab = await chrome.tabs.get(tabId).catch(() => null);
    } else {
      const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
      targetTab = active || null;
    }
    const targetTabId = targetTab?.id;
    if (typeof targetTabId !== 'number' || targetTabId < 0) {
      await actionApi.setBadgeText({ text: '' }).catch(() => {});
      return;
    }

    const pageEntries = detectPageVideoEntries(targetTab);
    const streamCount = pageEntries.length > 0 ? 0 : (tabMedia.get(targetTabId) || []).length;
    const count = pageEntries.length + streamCount;
    await actionApi
      .setBadgeText({ tabId: targetTabId, text: count > 0 ? String(count) : '' })
      .catch(() => {});
    if (count > 0) {
      await actionApi
        .setBadgeBackgroundColor?.({ tabId: targetTabId, color: '#2563eb' })
        .catch(() => {});
    }
  } catch {
    // ignore badge errors on closed tabs
  }
}

async function pushPrefsPatchToBridge(bridgePatch) {
  try {
    const res = await fetch(`${BRIDGE_BASE}/defaults`, {
      method: 'GET',
      signal: AbortSignal.timeout(600),
    });
    if (!res.ok) return;
    const current = await res.json();
    await fetch(`${BRIDGE_BASE}/defaults`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...current, ...bridgePatch }),
      signal: AbortSignal.timeout(800),
    });
  } catch {
    // bridge offline
  }
}

async function recordMedia(tabId, url, type, referrer) {
  if (tabId < 0 || !/^https?:\/\//i.test(url)) return;
  if (FRAGMENTED_CDN_RE.test(url)) return;
  const settings = await getSettings();
  if (isIgnoredByRules(url, referrer, settings)) return;

  const list = tabMedia.get(tabId) || [];
  if (list.some((item) => item.url === url)) return;

  chrome.tabs
    .get(tabId)
    .then((tab) => {
      if (isIgnoredByRules(url, tab?.url || referrer, settings)) return;
      // On supported video sites (YouTube, Instagram, TikTok, etc.), the page URL itself
      // is captured cleanly via yt-dlp; skip raw fragmented CDN URLs so users never download
      // unplayable audio-less chunks.
      if (detectPageVideoEntries(tab).length > 0) {
        void updateActionBadge(tabId);
        return;
      }
      const title = (tab?.title || '').replace(/\s*[|–—-]\s*SoundCloud.*$/i, '').trim();
      const entry = { url, type, title, referrer: tab?.url || referrer, seenAt: Date.now() };
      if (type === 'HLS' || type === 'DASH') {
        list.unshift(entry);
      } else {
        list.push(entry);
      }
      if (list.length > 15) list.pop();
      tabMedia.set(tabId, list);
      void updateActionBadge(tabId);
    })
    .catch(() => {});
}

chrome.runtime.onInstalled.addListener(async (details) => {
  const existing = await chrome.storage.local.get([
    'autoIntercept',
    'showPopup',
    'floatingButton',
    'selectionPill',
    'minCaptureMb',
  ]);
  const defaultsToSet = {};
  if (existing.autoIntercept === undefined) defaultsToSet.autoIntercept = true;
  if (existing.showPopup === undefined) defaultsToSet.showPopup = true;
  defaultsToSet.floatingButton = false;
  if (existing.selectionPill === undefined) defaultsToSet.selectionPill = true;
  if (existing.minCaptureMb === undefined) defaultsToSet.minCaptureMb = 0;
  if (Object.keys(defaultsToSet).length > 0) {
    await chrome.storage.local.set(defaultsToSet);
  }
  ensureContextMenus();
  cleanupStaleWakeTabs(false);
  void syncVideoCookiesToBridge(true);
  void updateActionBadge();

  if (details?.reason === 'install') {
    const bridgeUp = await fetch(`${BRIDGE_BASE}/ping`, { cache: 'no-store' })
      .then((r) => r.ok)
      .catch(() => false);
    if (!bridgeUp) {
      chrome.tabs.create({ url: chrome.runtime.getURL('welcome.html') }).catch(() => {});
    }
  }
});

chrome.runtime.onStartup.addListener(() => {
  browserStartupGraceUntil = Date.now() + 8000;
  cleanupStaleWakeTabs(true);
  ensureContextMenus();
  void syncVideoCookiesToBridge(true);
  void updateActionBadge();
});

cleanupStaleWakeTabs(false);
void syncVideoCookiesToBridge(false);
void updateActionBadge();

chrome.tabs.onRemoved.addListener((tabId) => {
  tabMedia.delete(tabId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status === 'loading') {
    tabMedia.delete(tabId);
    void updateActionBadge(tabId);
  } else if (changeInfo.url || changeInfo.title) {
    // Handle SPA navigation (e.g. scrolling Instagram Reels or switching YouTube videos)
    void updateActionBadge(tabId);
    if (isVideoSiteUrl(tab?.url)) {
      void syncVideoCookiesToBridge(false);
    }
  } else if (changeInfo.status === 'complete') {
    void updateActionBadge(tabId);
    if (isVideoSiteUrl(tab?.url)) {
      void syncVideoCookiesToBridge(false);
    }
  }
});

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  try {
    void updateActionBadge(tabId);
    const tab = await chrome.tabs.get(tabId);
    if (isVideoSiteUrl(tab?.url)) {
      void syncVideoCookiesToBridge(false);
    }
  } catch {
    // ignore transient tab errors
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.autoIntercept) {
    void updateActionBadge();
  }
});

chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    if (details.tabId < 0 || details.method !== 'GET') return;
    if (details.statusCode && details.statusCode >= 400) return;

    const getHeader = (name) =>
      details.responseHeaders?.find((h) => h.name.toLowerCase() === name)?.value || '';

    const contentType = getHeader('content-type');
    const contentLength = Number.parseInt(getHeader('content-length') || '0', 10) || 0;

    if (PLAYLIST_URL_RE.test(details.url) || PLAYLIST_MIME_RE.test(contentType)) {
      const kind = /\.mpd/i.test(details.url) || /dash\+xml/i.test(contentType) ? 'DASH' : 'HLS';
      recordMedia(details.tabId, details.url, kind, details.initiator || details.documentUrl);
      return;
    }

    if (SEGMENT_URL_RE.test(details.url)) return;

    if (DIRECT_MEDIA_URL_RE.test(details.url) || DIRECT_MEDIA_MIME_RE.test(contentType)) {
      if (contentLength > 0 && contentLength < MIN_DIRECT_MEDIA_BYTES) return;
      recordMedia(details.tabId, details.url, 'MEDIA', details.initiator || details.documentUrl);
    }
  },
  { urls: ['<all_urls>'] },
  ['responseHeaders'],
);

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'GET_TAB_MEDIA') {
    sendResponse({ items: tabMedia.get(msg.tabId) || [] });
    return true;
  }

  if (msg?.type === 'BYPASS_NEXT_DOWNLOAD') {
    altBypassUntil = Date.now() + 3000;
    sendResponse({ ok: true });
    return true;
  }

  if (msg?.type === 'REPORT_DOM_MEDIA') {
    const tabId = sender?.tab?.id;
    if (typeof tabId === 'number' && tabId >= 0 && msg.url) {
      void recordMedia(tabId, msg.url, msg.kind || 'MEDIA', msg.referrer || sender?.tab?.url);
    }
    sendResponse({ ok: true });
    return true;
  }

  if (msg?.type === 'GET_POPUP_STATE') {
    (async () => {
      const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
      let hostname = '';
      if (activeTab?.url && /^https?:\/\//i.test(activeTab.url)) {
        try {
          hostname = new URL(activeTab.url).hostname.toLowerCase();
        } catch {
          hostname = '';
        }
      }
      const prefs = await getSettings();
      const online = await isBridgeAlive(600);
      const pageEntries = detectPageVideoEntries(activeTab);
      if (pageEntries.length > 0 && online) {
        void syncVideoCookiesToBridge(false);
      }
      const sniffed = typeof activeTab?.id === 'number' ? tabMedia.get(activeTab.id) || [] : [];
      const seenUrls = new Set(pageEntries.map((e) => e.url));
      const media = [
        ...pageEntries,
        ...sniffed.filter((s) => !seenUrls.has(s.url) && !FRAGMENTED_CDN_RE.test(s.url)),
      ];
      return {
        ok: true,
        bridgeOnline: online,
        tab: activeTab
          ? {
              id: activeTab.id,
              url: activeTab.url || '',
              title: activeTab.title || '',
              hostname,
            }
          : null,
        media,
        prefs,
      };
    })()
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (msg?.type === 'DOWNLOAD_MEDIA_ITEM') {
    (async () => {
      const m = msg.item;
      if (!m?.url) return { ok: false };
      if (m.isPageMedia) {
        if (m.isPlaylist || msg.mode === 'quality') {
          await openVideoDialogInApp(m.url);
          return { ok: true, openedDialog: true };
        }
        await syncVideoCookiesToBridge(true);
        const res = await sendToDanDown({
          url: m.url,
          referrer: m.referrer || msg.pageUrl || '',
          title: m.title || msg.pageTitle || '',
        });
        return { ok: true, downloadId: res?.download_id ?? null };
      }
      const prefs = await getSettings();
      if (prefs.showPopup) {
        await openCapturePopup({
          url: m.url,
          originalUrl: m.url,
          referrer: m.referrer || msg.pageUrl || '',
          title: m.title || msg.pageTitle || '',
          kind: m.type || 'MEDIA',
        });
      } else {
        await sendToDanDown({
          url: m.url,
          referrer: m.referrer || msg.pageUrl || '',
          title: m.title || msg.pageTitle || '',
        });
      }
      return { ok: true };
    })()
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg?.type === 'OPEN_VIDEO_IN_APP') {
    (async () => {
      if (!msg.url) return { ok: false };
      await openVideoDialogInApp(msg.url);
      return { ok: true };
    })()
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg?.type === 'TOGGLE_SITE_IGNORE') {
    (async () => {
      const host = String(msg.hostname || '')
        .trim()
        .toLowerCase();
      if (!host) return { ok: false };
      const prefs = await chrome.storage.local.get(DEFAULT_PREFS);
      const currentList = Array.isArray(prefs.ignoredDomains) ? prefs.ignoredDomains : [];
      const exists = currentList.some((d) => host === d || host.endsWith(`.${d}`));
      const nextList = exists
        ? currentList.filter((d) => !(host === d || host.endsWith(`.${d}`)))
        : [...currentList, host];
      await chrome.storage.local.set({ ignoredDomains: nextList });
      lastDefaultsSyncAt = Date.now();
      await pushPrefsPatchToBridge({ ext_ignored_domains: nextList });
      const updated = await chrome.storage.local.get(DEFAULT_PREFS);
      return { ok: true, prefs: updated };
    })()
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg?.type === 'UPDATE_EXT_PREF') {
    (async () => {
      const key = String(msg.key || '');
      const val = Boolean(msg.value);
      const bridgeKeyMap = {
        autoIntercept: 'ext_auto_intercept',
        showPopup: 'ext_show_popup',
        floatingButton: 'ext_floating_button',
        selectionPill: 'ext_selection_pill',
      };
      if (!bridgeKeyMap[key]) return { ok: false };
      await chrome.storage.local.set({ [key]: val });
      lastDefaultsSyncAt = Date.now();
      await pushPrefsPatchToBridge({ [bridgeKeyMap[key]]: val });
      void updateActionBadge();
      const updated = await chrome.storage.local.get(DEFAULT_PREFS);
      return { ok: true, prefs: updated };
    })()
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg?.type === 'OPEN_CAPTURE_POPUP') {
    openCapturePopup({
      url: msg.url,
      originalUrl: msg.originalUrl || msg.url,
      referrer: msg.referrer,
      title: msg.title,
      filename: msg.filename,
      totalBytes: msg.totalBytes,
      kind: msg.kind,
    })
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg?.type === 'OPEN_BATCH_WITH_ITEMS') {
    const items = Array.isArray(msg.items) ? msg.items : [];
    if (items.length === 0) {
      sendResponse({ ok: false, error: 'No links provided.' });
      return true;
    }
    openBatchPopup({
      items,
      referrer: msg.referrer || '',
      pageTitle: msg.pageTitle || '',
      mode: msg.mode || 'selection',
    })
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg?.type === 'QUICK_QUEUE_SELECTION') {
    (async () => {
      const list = Array.isArray(msg.items) ? msg.items : [];
      if (list.length === 0) return { ok: false, error: 'No links provided.' };
      if (!(await isBridgeAlive(700))) {
        await openBatchPopup({
          items: list,
          referrer: msg.referrer || '',
          pageTitle: '',
          mode: 'selection',
        });
        return { ok: false, offline: true };
      }

      let added = 0;
      for (const it of list) {
        try {
          await sendToDanDown({
            url: it.url,
            referrer: msg.referrer || '',
            title: it.ext ? it.filename : undefined,
          });
          added += 1;
        } catch {
          // continue queueing remaining items
        }
      }
      return { ok: added > 0, added };
    })()
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg?.type === 'OPEN_BATCH_FROM_TAB' || msg?.type === 'OPEN_BATCH_FOR_TAB') {
    (async () => {
      const items = await extractTabLinks(msg.tabId, msg.mode || 'all', '', msg.pageUrl);
      if (items.length === 0) {
        return { ok: false, error: 'No downloadable links found on this tab.' };
      }
      await openBatchPopup({
        items,
        referrer: msg.pageUrl || '',
        pageTitle: msg.pageTitle || '',
        mode: msg.mode || 'all',
      });
      return { ok: true, count: items.length };
    })()
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (msg?.type === 'CONFIRM_BATCH_DOWNLOAD') {
    (async () => {
      const list = Array.isArray(msg.items) ? msg.items : [];
      let added = 0;
      const failed = [];
      for (const item of list) {
        try {
          await sendToDanDown({
            url: item.url,
            referrer: msg.referrer,
            title: item.title || undefined,
            filePath: msg.filePath || undefined,
            chunkCount: msg.chunkCount || 8,
            startPaused: Boolean(msg.startPaused),
          });
          added += 1;
        } catch (err) {
          failed.push(`${item.url}: ${err?.message || String(err)}`);
        }
      }
      if (msg.batchId) {
        await sessionStore.remove(`batch_${msg.batchId}`).catch(() => {});
      }
      return { ok: added > 0, added, failed };
    })()
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg?.type === 'CONFIRM_DOWNLOAD' || msg?.type === 'SEND_TO_DANDOWN') {
    sendToDanDown({
      url: msg.url,
      referrer: msg.referrer,
      title: msg.title,
      filePath: msg.filePath,
      chunkCount: msg.chunkCount || 8,
      startPaused: msg.startPaused || false,
    })
      .then((data) => {
        if (msg.captureId) {
          sessionStore.remove(`capture_${msg.captureId}`);
        }
        sendResponse({ ok: true, downloadId: data?.download_id ?? null });
      })
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg?.type === 'PROBE_URL') {
    probeUrl(msg.url)
      .then((data) => sendResponse({ ok: true, data }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (msg?.type === 'PICK_FOLDER') {
    pickFolder(msg.currentDir)
      .then((data) => sendResponse({ ok: true, path: data?.path || null }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg?.type === 'GET_DOWNLOAD_STATUS') {
    getDownloadStatus(msg.downloadId)
      .then((data) => sendResponse({ ok: true, data }))
      .catch((err) =>
        sendResponse({
          ok: false,
          notFound: Boolean(err?.notFound),
          error: err?.message || String(err),
        }),
      );
    return true;
  }

  if (msg?.type === 'WAKE_DANDOWN') {
    waitForBridge(4500)
      .then((alive) => sendResponse({ ok: alive }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (msg?.type === 'CONTROL_DOWNLOAD') {
    controlDownload(msg.downloadId, msg.action)
      .then((data) => sendResponse({ ok: true, data }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg?.type === 'FALLBACK_BROWSER_DOWNLOAD') {
    if (msg.captureId) {
      sessionStore.remove(`capture_${msg.captureId}`);
    }
    if (msg.url) {
      browserBypassUrls.add(msg.url);
      setTimeout(() => browserBypassUrls.delete(msg.url), 15000);
      chrome.downloads.download({ url: msg.url });
    }
    sendResponse({ ok: true });
    return true;
  }

  return false;
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === 'dandown-download-link') {
    const targetUrl = info.linkUrl || info.srcUrl;
    if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) return;

    const inferredName = inferSmartFilename({ finalUrl: targetUrl, originalUrl: targetUrl });
    const { showPopup } = await getSettings();
    const alive = showPopup ? true : await isBridgeAlive();
    if (showPopup || !alive) {
      await openCapturePopup({
        url: targetUrl,
        originalUrl: targetUrl,
        referrer: tab?.url || info.pageUrl,
        title: tab?.title,
        filename: inferredName,
        kind: 'Link',
      });
    } else {
      await sendToDanDown({
        url: targetUrl,
        referrer: tab?.url || info.pageUrl,
        title: inferredName || tab?.title,
      }).catch(() => {});
    }
    return;
  }

  if (info.menuItemId === 'dandown-download-page-media') {
    const pageUrl = tab?.url || info.pageUrl || '';
    if (!pageUrl || !/^https?:\/\//i.test(pageUrl)) return;
    await openVideoDialogInApp(pageUrl).catch(() => {});
    return;
  }

  if (
    info.menuItemId === 'dandown-download-selection' ||
    info.menuItemId === 'dandown-download-all'
  ) {
    const mode = info.menuItemId === 'dandown-download-selection' ? 'selection' : 'all';
    const items = await extractTabLinks(
      tab?.id,
      mode,
      info.selectionText || '',
      tab?.url || info.pageUrl || '',
    );
    if (items.length === 0) return;

    if (mode === 'selection' && items.length === 1) {
      const single = items[0];
      await openCapturePopup({
        url: single.url,
        originalUrl: single.url,
        referrer: tab?.url || info.pageUrl || '',
        title: single.filename,
        filename: single.ext ? single.filename : '',
        kind: 'Link',
      });
      return;
    }

    await openBatchPopup({
      items,
      referrer: tab?.url || info.pageUrl || '',
      pageTitle: tab?.title || '',
      mode,
    });
  }
});

chrome.downloads.onCreated.addListener(async (item) => {
  if (Date.now() < browserStartupGraceUntil) return;
  if (Date.now() < altBypassUntil) return;
  if (!item || (item.state && item.state !== 'in_progress')) return;
  if (item.byExtensionId && item.byExtensionId === chrome.runtime.id) return;
  if (item.startTime) {
    const startedMs = Date.parse(item.startTime);
    if (!Number.isNaN(startedMs) && Date.now() - startedMs > 10_000) return;
  }
  if (handledDownloadIds.has(item.id)) return;

  const targetUrl = item.finalUrl || item.url;
  if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) return;

  if (browserBypassUrls.has(targetUrl) || browserBypassUrls.has(item.url)) {
    browserBypassUrls.delete(targetUrl);
    browserBypassUrls.delete(item.url);
    return;
  }

  const settings = await getSettings();
  const rawMinMb = Number(settings.minCaptureMb ?? 0);
  const minBytes = Number.isFinite(rawMinMb) && rawMinMb > 0 ? rawMinMb * 1024 * 1024 : 0;
  if (minBytes > 0 && item.totalBytes > 0 && item.totalBytes < minBytes) return;

  if (!settings.autoIntercept) return;
  if (isIgnoredByRules(targetUrl, item.referrer, settings)) return;
  const { showPopup } = settings;

  // Passive check only: never open tabs or wake the desktop app on background events.
  if (!(await isBridgeAlive())) return;

  recordHandledDownloadId(item.id);
  chrome.downloads.cancel(item.id, () => {
    void chrome.runtime.lastError;
    chrome.downloads.erase({ id: item.id }, () => void chrome.runtime.lastError);
  });

  const inferredName = inferSmartFilename({
    itemFilename: item.filename,
    finalUrl: targetUrl,
    originalUrl: item.url,
  });

  if (showPopup) {
    await openCapturePopup({
      url: targetUrl,
      originalUrl: item.url || targetUrl,
      referrer: item.referrer,
      filename: inferredName,
      totalBytes: item.totalBytes,
      kind: item.mime || 'Direct File',
    });
  } else {
    await sendToDanDown({
      url: targetUrl,
      referrer: item.referrer,
      title: inferredName,
    }).catch(() => {});
  }
});

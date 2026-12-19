'use client';

import {
  isPurePlaylistUrl,
  isSupportedVideoSiteUrl,
  type PostDownloadAction,
} from './app-settings';

export interface DownloadQueue {
  id: string;
  name: string;
  createdAt: number;
  downloadIds: number[];
  maxConcurrent: number;
  running: boolean;
  scheduleEnabled: boolean;
  startTime: string;
  stopTime: string;
  postAction: PostDownloadAction;
}

export type UrlItemCategory =
  | 'Archive'
  | 'Video'
  | 'Audio'
  | 'Programs'
  | 'Documents'
  | 'Images'
  | 'Other';

export interface ParsedUrlItem {
  url: string;
  filename: string;
  ext: string;
  normalizedExt: string;
  category: UrlItemCategory;
  host: string;
}

const QUEUES_STORAGE_KEY = 'danDown_queues_v1';
const QUEUES_EVENT = 'danDown-queues-changed';

function readStoredQueues(): DownloadQueue[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(QUEUES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((q) => q && typeof q.id === 'string' && typeof q.name === 'string')
      .map((q) => ({
        id: q.id,
        name: q.name,
        createdAt: Number(q.createdAt) || Date.now(),
        downloadIds: Array.isArray(q.downloadIds)
          ? q.downloadIds.filter((id: unknown) => typeof id === 'number')
          : [],
        maxConcurrent: Math.max(1, Math.min(16, Number(q.maxConcurrent) || 16)),
        running: Boolean(q.running),
        scheduleEnabled: Boolean(q.scheduleEnabled),
        startTime: typeof q.startTime === 'string' && q.startTime ? q.startTime : '02:00',
        stopTime: typeof q.stopTime === 'string' && q.stopTime ? q.stopTime : '07:00',
        postAction:
          q.postAction === 'notify' ||
          q.postAction === 'quit' ||
          q.postAction === 'sleep' ||
          q.postAction === 'shutdown'
            ? q.postAction
            : 'none',
      }));
  } catch {
    return [];
  }
}

function writeStoredQueues(queues: DownloadQueue[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(QUEUES_STORAGE_KEY, JSON.stringify(queues));
    window.dispatchEvent(new CustomEvent(QUEUES_EVENT));
  } catch (err) {
    console.error('Failed to persist download queues:', err);
  }
}

export function getQueues(): DownloadQueue[] {
  return readStoredQueues();
}

export function createQueue(name: string): DownloadQueue {
  const trimmed = name.trim() || 'New Queue';
  const queues = readStoredQueues();
  const created: DownloadQueue = {
    id: `q_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    name: trimmed,
    createdAt: Date.now(),
    downloadIds: [],
    maxConcurrent: 16,
    running: false,
    scheduleEnabled: false,
    startTime: '02:00',
    stopTime: '07:00',
    postAction: 'none',
  };
  writeStoredQueues([...queues, created]);
  return created;
}

export function updateQueue(
  id: string,
  patch: Partial<Omit<DownloadQueue, 'id' | 'createdAt'>>,
): void {
  const queues = readStoredQueues().map((q) => (q.id === id ? { ...q, ...patch } : q));
  writeStoredQueues(queues);
}

export function moveDownloadInQueue(
  queueId: string,
  downloadId: number,
  direction: 'up' | 'down',
): void {
  const queues = readStoredQueues().map((q) => {
    if (q.id !== queueId) return q;
    const ids = [...q.downloadIds];
    const idx = ids.indexOf(downloadId);
    if (idx === -1) return q;
    const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (swapIdx < 0 || swapIdx >= ids.length) return q;
    [ids[idx], ids[swapIdx]] = [ids[swapIdx], ids[idx]];
    return { ...q, downloadIds: ids };
  });
  writeStoredQueues(queues);
}

export function deleteQueue(id: string): void {
  const queues = readStoredQueues().filter((q) => q.id !== id);
  writeStoredQueues(queues);
}

export function assignDownloadsToQueue(queueId: string, downloadIds: number[]): void {
  if (!queueId || downloadIds.length === 0) return;
  const queues = readStoredQueues().map((q) => {
    if (q.id !== queueId) return q;
    const merged = Array.from(new Set([...q.downloadIds, ...downloadIds]));
    return { ...q, downloadIds: merged };
  });
  writeStoredQueues(queues);
}

export function removeDownloadFromQueues(downloadId: number): void {
  const queues = readStoredQueues();
  let changed = false;
  const next = queues.map((q) => {
    if (!q.downloadIds.includes(downloadId)) return q;
    changed = true;
    return { ...q, downloadIds: q.downloadIds.filter((id) => id !== downloadId) };
  });
  if (changed) writeStoredQueues(next);
}

export function subscribeQueues(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  window.addEventListener(QUEUES_EVENT, listener);
  window.addEventListener('storage', listener);
  return () => {
    window.removeEventListener(QUEUES_EVENT, listener);
    window.removeEventListener('storage', listener);
  };
}

function parseCdFilename(raw: string): string {
  const utfMatch = raw.match(/filename\*\s*=\s*(?:UTF-8'')?([^;]+)/i);
  if (utfMatch?.[1]) {
    const cleaned = utfMatch[1].trim().replace(/^["']|["']$/g, '');
    try {
      const decoded = decodeURIComponent(cleaned).split(/[/\\]/).pop()?.trim() || '';
      if (decoded) return decoded;
    } catch {
      const fb = cleaned.split(/[/\\]/).pop()?.trim() || '';
      if (fb) return fb;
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

function classifyExtCategory(ext: string, url: string): UrlItemCategory {
  if (/^magnet:\?/i.test(url)) return 'Archive';
  const tail = ext.toLowerCase().split('.').pop() || ext.toLowerCase();
  if (['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'iso', 'torrent'].includes(tail)) {
    return 'Archive';
  }
  if (['mp4', 'mkv', 'webm', 'mov', 'avi', 'flv', 'wmv', 'm3u8', 'mpd'].includes(tail)) {
    return 'Video';
  }
  if (['mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a', 'opus'].includes(tail)) {
    return 'Audio';
  }
  if (['exe', 'msi', 'dmg', 'pkg', 'deb', 'rpm', 'appimage', 'apk'].includes(tail)) {
    return 'Programs';
  }
  if (
    ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'csv', 'epub', 'rtf'].includes(tail)
  ) {
    return 'Documents';
  }
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico'].includes(tail)) {
    return 'Images';
  }
  return 'Other';
}

export function parseUrlItem(rawUrl: string): ParsedUrlItem {
  const url = rawUrl.trim();
  if (/^magnet:\?/i.test(url)) {
    const dnMatch = url.match(/(?:^|[?&])dn=([^&]+)/i)?.[1];
    let name = 'magnet-download';
    if (dnMatch) {
      try {
        name = decodeURIComponent(dnMatch.replace(/\+/g, ' '));
      } catch {
        name = dnMatch;
      }
    }
    return {
      url,
      filename: name,
      ext: 'torrent',
      normalizedExt: 'torrent',
      category: 'Archive',
      host: 'magnet',
    };
  }

  let filename = '';
  let host = '';
  try {
    const u = new URL(url);
    host = u.hostname;

    for (const key of ['response-content-disposition', 'rscd', 'content-disposition']) {
      const val = u.searchParams.get(key);
      if (val) {
        const parsed = parseCdFilename(val);
        if (parsed) {
          filename = parsed;
          break;
        }
      }
    }

    if (!filename) {
      for (const key of ['filename', 'file', 'name', 'download']) {
        const val = u.searchParams.get(key)?.trim() || '';
        if (val && /\.[a-z0-9]{1,10}$/i.test(val)) {
          filename = val.split(/[/\\]/).pop()?.trim() || val;
          break;
        }
      }
    }

    if (!filename) {
      const last = u.pathname.split('/').pop() || '';
      try {
        filename = decodeURIComponent(last).trim();
      } catch {
        filename = last.trim();
      }
    }
  } catch {
    filename = url;
  }

  const compound = filename.match(/\.(tar\.(?:gz|bz2|xz)|app\.tar\.gz)$/i);
  const single = filename.match(/\.([a-z0-9]{1,10})$/i);
  const ext = compound ? compound[1].toLowerCase() : single ? single[1].toLowerCase() : '';
  const normalizedExt = ext === 'app.tar.gz' ? 'tar.gz' : ext;

  if (isSupportedVideoSiteUrl(url)) {
    let videoLabel = filename || url;
    try {
      const u = new URL(url);
      const h = u.hostname.toLowerCase();
      if (isPurePlaylistUrl(url)) {
        const listId = u.searchParams.get('list');
        videoLabel = listId ? `YouTube Playlist (${listId.slice(0, 14)})` : 'Video Playlist';
      } else if (h.includes('youtube.com') || h === 'youtu.be') {
        const vid = u.searchParams.get('v') || u.pathname.split('/').filter(Boolean).pop();
        videoLabel = vid ? `YouTube Video (${vid})` : 'YouTube Video';
      } else if (h.includes('instagram.com')) {
        const segs = u.pathname.split('/').filter(Boolean);
        videoLabel = segs[1] ? `Instagram Reel (${segs[1]})` : 'Instagram Video';
      } else if (h.includes('tiktok.com')) {
        const segs = u.pathname.split('/').filter(Boolean);
        videoLabel = segs.length > 0 ? `TikTok (${segs[segs.length - 1]})` : 'TikTok Video';
      } else if (h.includes('x.com') || h.includes('twitter.com')) {
        videoLabel = `X / Twitter Video (${filename || 'post'})`;
      }
    } catch {
      // keep fallback
    }
    return {
      url,
      filename: videoLabel,
      ext: 'mp4',
      normalizedExt: 'mp4',
      category: 'Video',
      host,
    };
  }

  return {
    url,
    filename: filename || url,
    ext,
    normalizedExt,
    category: classifyExtCategory(ext, url),
    host,
  };
}

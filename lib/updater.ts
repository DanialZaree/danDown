'use client';

import { getVersion } from '@tauri-apps/api/app';
import { arch, type as osType } from '@tauri-apps/plugin-os';

export const DANDOWN_VERSION_ENDPOINT = 'https://dandown.tech/version.json';
export const GITHUB_LATEST_RELEASE_API =
  'https://api.github.com/repos/DanialZaree/danDown/releases/latest';
export const GITHUB_RELEASES_PAGE = 'https://github.com/DanialZaree/danDown/releases/latest';
const SESSION_CACHE_KEY = 'danDown_update_check_v1';
const CACHE_TTL_MS = 15 * 60 * 1000;
export const UPDATE_STATUS_EVENT = 'danDown-update-status';

export interface ReleaseAsset {
  name: string;
  browser_download_url: string;
  size: number;
}

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string;
  hasUpdate: boolean;
  releaseUrl: string;
  releaseNotes: string;
  publishedAt: string | null;
  asset: ReleaseAsset | null;
}

export async function getCurrentAppVersion(): Promise<string> {
  try {
    const v = await getVersion();
    if (v) return v;
  } catch {
    // Fallback outside Tauri runtime
  }
  return '0.6.3';
}

export function compareSemver(a: string, b: string): number {
  const parse = (raw: string) =>
    raw
      .trim()
      .replace(/^[vV]/, '')
      .split('-')[0]
      .split('.')
      .map((part) => Number.parseInt(part, 10) || 0);

  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i += 1) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va < vb) return -1;
    if (va > vb) return 1;
  }
  return 0;
}

function detectPlatformFallback(): { platform: string; cpuArch: string } {
  if (typeof navigator === 'undefined') {
    return { platform: 'windows', cpuArch: 'x86_64' };
  }
  const ua = navigator.userAgent.toLowerCase();
  const platform = ua.includes('mac') ? 'macos' : ua.includes('linux') ? 'linux' : 'windows';
  const cpuArch = ua.includes('arm64') || ua.includes('aarch64') ? 'aarch64' : 'x86_64';
  return { platform, cpuArch };
}

export function pickPlatformAsset(assets: ReleaseAsset[]): ReleaseAsset | null {
  if (!Array.isArray(assets) || assets.length === 0) return null;

  let platform = 'windows';
  let cpuArch = 'x86_64';
  try {
    platform = osType();
    cpuArch = arch();
  } catch {
    const fb = detectPlatformFallback();
    platform = fb.platform;
    cpuArch = fb.cpuArch;
  }

  const isArm64 = cpuArch === 'aarch64';

  if (platform === 'windows') {
    if (isArm64) {
      return (
        assets.find((a) => /(arm64|aarch64)/i.test(a.name) && /\.(exe|msi)$/i.test(a.name)) ||
        assets.find((a) => /setup\.exe$/i.test(a.name)) ||
        assets.find((a) => /\.(exe|msi)$/i.test(a.name)) ||
        null
      );
    }
    return (
      assets.find((a) => /(x64|amd64|x86_64).*setup\.exe$/i.test(a.name)) ||
      assets.find((a) => /setup\.exe$/i.test(a.name)) ||
      assets.find((a) => /(x64|amd64|x86_64).*\.(exe|msi)$/i.test(a.name)) ||
      assets.find((a) => /\.(exe|msi)$/i.test(a.name)) ||
      null
    );
  }

  if (platform === 'macos') {
    if (isArm64) {
      return (
        assets.find((a) => /(aarch64|arm64|universal).*\.dmg$/i.test(a.name)) ||
        assets.find((a) => /\.dmg$/i.test(a.name)) ||
        null
      );
    }
    return (
      assets.find((a) => /(x64|x86_64|intel|universal).*\.dmg$/i.test(a.name)) ||
      assets.find((a) => /\.dmg$/i.test(a.name)) ||
      null
    );
  }

  return (
    assets.find((a) => /\.AppImage$/i.test(a.name)) ||
    assets.find((a) => /\.deb$/i.test(a.name)) ||
    assets.find((a) => /\.rpm$/i.test(a.name)) ||
    null
  );
}

export async function checkForAppUpdates(options?: {
  force?: boolean;
}): Promise<UpdateCheckResult> {
  const currentVersion = await getCurrentAppVersion();

  if (!options?.force && typeof window !== 'undefined') {
    try {
      const cachedRaw = window.sessionStorage.getItem(SESSION_CACHE_KEY);
      if (cachedRaw) {
        const cached = JSON.parse(cachedRaw) as {
          ts: number;
          data: UpdateCheckResult;
        };
        if (
          Date.now() - cached.ts < CACHE_TTL_MS &&
          cached.data?.currentVersion === currentVersion
        ) {
          return cached.data;
        }
      }
    } catch {
      // ignore sessionStorage read issues
    }
  }

  let latestVersion = '';
  let releaseUrl = GITHUB_RELEASES_PAGE;
  let releaseNotes = '';
  let publishedAt: string | null = null;
  let assets: ReleaseAsset[] = [];

  // Prefer dandown.tech/version.json (fast CDN, avoids GitHub API rate limits)
  let fetchedPrimary = false;
  try {
    const primaryRes = await fetch(DANDOWN_VERSION_ENDPOINT, {
      cache: 'no-store',
      headers: { Accept: 'application/json' },
    });
    if (primaryRes.ok) {
      const data = (await primaryRes.json()) as {
        version?: string;
        tag?: string;
        releaseUrl?: string;
        releaseNotes?: string;
        publishedAt?: string | null;
        assets?: ReleaseAsset[];
      };
      const parsedVer = (data.version || data.tag || '').replace(/^[vV]/, '').trim();
      if (parsedVer) {
        latestVersion = parsedVer;
        releaseUrl = data.releaseUrl || GITHUB_RELEASES_PAGE;
        releaseNotes = data.releaseNotes || '';
        publishedAt = data.publishedAt ?? null;
        assets = Array.isArray(data.assets) ? data.assets : [];
        fetchedPrimary = true;
      }
    }
  } catch {
    // Fall back to GitHub Releases API below
  }

  if (!fetchedPrimary) {
    const res = await fetch(GITHUB_LATEST_RELEASE_API, {
      headers: { Accept: 'application/vnd.github+json' },
    });
    if (res.status === 404) {
      const fallback: UpdateCheckResult = {
        currentVersion,
        latestVersion: currentVersion,
        hasUpdate: false,
        releaseUrl: GITHUB_RELEASES_PAGE,
        releaseNotes: '',
        publishedAt: null,
        asset: null,
      };
      if (typeof window !== 'undefined') {
        try {
          window.sessionStorage.setItem(
            SESSION_CACHE_KEY,
            JSON.stringify({ ts: Date.now(), data: fallback }),
          );
          window.dispatchEvent(
            new CustomEvent<UpdateCheckResult>(UPDATE_STATUS_EVENT, { detail: fallback }),
          );
        } catch {
          // ignore sessionStorage write issues
        }
      }
      return fallback;
    }
    if (!res.ok) {
      throw new Error(`GitHub Releases returned HTTP ${res.status}`);
    }

    const json = (await res.json()) as {
      tag_name?: string;
      html_url?: string;
      body?: string;
      published_at?: string;
      assets?: ReleaseAsset[];
    };

    latestVersion = (json.tag_name || '').replace(/^[vV]/, '') || currentVersion;
    releaseUrl = json.html_url || GITHUB_RELEASES_PAGE;
    releaseNotes = json.body || '';
    publishedAt = json.published_at || null;
    assets = json.assets || [];
  }

  const result: UpdateCheckResult = {
    currentVersion,
    latestVersion: latestVersion || currentVersion,
    hasUpdate: compareSemver(currentVersion, latestVersion || currentVersion) < 0,
    releaseUrl,
    releaseNotes,
    publishedAt,
    asset: pickPlatformAsset(assets),
  };

  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage.setItem(
        SESSION_CACHE_KEY,
        JSON.stringify({ ts: Date.now(), data: result }),
      );
      window.dispatchEvent(
        new CustomEvent<UpdateCheckResult>(UPDATE_STATUS_EVENT, { detail: result }),
      );
    } catch {
      // ignore sessionStorage write issues
    }
  }

  return result;
}

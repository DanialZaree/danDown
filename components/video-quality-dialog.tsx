'use client';

import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import {
  Film,
  FolderOpen,
  KeyRound,
  ListVideo,
  Loader2,
  Music,
  RefreshCw,
  Search,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  getAppSettings,
  isPurePlaylistUrl,
  isVideoPlaylistUrl,
  saveAppSettings,
} from '@/lib/app-settings';
import { assignDownloadsToQueue, type DownloadQueue } from '@/lib/queues';

interface VideoFormatOption {
  format_id: string;
  label: string;
  ext: string;
  filesize: number | null;
  is_audio_only: boolean;
}

interface VideoProbeInfo {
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

interface PlaylistEntry {
  id: string;
  title: string;
  url: string;
  duration: number | null;
  uploader: string | null;
  thumbnail: string | null;
}

interface PlaylistProbeInfo {
  title: string;
  uploader: string | null;
  webpage_url: string;
  entries: PlaylistEntry[];
  resolved_cookies_source?: string | null;
  ffmpeg_available?: boolean;
}

const PLAYLIST_QUALITY_PRESETS = [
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

function fmtDuration(secs?: number | null): string {
  if (!secs || secs <= 0) return '';
  const total = Math.round(secs);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

function fmtSize(bytes?: number | null): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes >= 1024 * 1024 * 1024) return `~${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  return `~${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isAudioSiteUrl(rawUrl: string): boolean {
  const lower = rawUrl.trim().toLowerCase();
  return (
    lower.includes('soundcloud.com/') ||
    lower.includes('bandcamp.com/') ||
    lower.includes('mixcloud.com/') ||
    lower.includes('audiomack.com/')
  );
}

export function VideoQualityDialog({
  open: isOpen,
  onOpenChange,
  url,
  queues,
  selectedQueueId,
  onFallbackDirectDownload,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  url: string;
  queues: DownloadQueue[];
  selectedQueueId?: string | null;
  onFallbackDirectDownload: (url: string) => Promise<void>;
}) {
  const isPurePlaylist = isPurePlaylistUrl(url);
  const hasPlaylistParam = isVideoPlaylistUrl(url);

  const [mode, setMode] = useState<'single' | 'playlist'>(isPurePlaylist ? 'playlist' : 'single');
  const [probing, setProbing] = useState(false);
  const [probe, setProbe] = useState<VideoProbeInfo | null>(null);
  const [playlistProbe, setPlaylistProbe] = useState<PlaylistProbeInfo | null>(null);
  const [selectedEntryUrls, setSelectedEntryUrls] = useState<Set<string>>(() => new Set());
  const [playlistSearch, setPlaylistSearch] = useState('');
  const [playlistFormatId, setPlaylistFormatId] = useState('auto');
  const [probeError, setProbeError] = useState<string | null>(null);
  const [selectedFormatId, setSelectedFormatId] = useState('bv*+ba[ext=m4a]/bv*+ba/b');
  const [saveDir, setSaveDir] = useState('');
  const [targetQueueId, setTargetQueueId] = useState(selectedQueueId || '');
  const [cookiesBrowser, setCookiesBrowser] = useState('auto');
  const [cookiesFile, setCookiesFile] = useState('');
  const [probeTrigger, setProbeTrigger] = useState(0);
  const [installingFfmpeg, setInstallingFfmpeg] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!isOpen || !url) return;
    setMode(isPurePlaylistUrl(url) ? 'playlist' : 'single');
    setPlaylistSearch('');
  }, [isOpen, url]);

  useEffect(() => {
    if (!isOpen || !url) return;
    let cancelled = false;
    const settings = getAppSettings();
    setSaveDir(settings.defaultDownloadDir || '');
    setTargetQueueId(selectedQueueId || '');
    setCookiesBrowser(settings.ytdlpCookiesBrowser || 'auto');
    setCookiesFile(settings.ytdlpCookiesFile || '');
    setProbe(null);
    setPlaylistProbe(null);
    setProbeError(null);
    setProbing(true);

    const activeBrowser = settings.ytdlpCookiesBrowser || 'auto';
    const activeFile = activeBrowser === 'file' ? settings.ytdlpCookiesFile || '' : '';

    if (mode === 'playlist') {
      invoke<PlaylistProbeInfo>('probe_video_playlist', {
        url,
        customPath: settings.ytdlpPath || null,
        cookiesBrowser: activeBrowser,
        cookiesFile: activeFile || null,
      })
        .then((res) => {
          if (cancelled) return;
          setPlaylistProbe(res);
          setSelectedEntryUrls(new Set(res.entries.map((e) => e.url)));
          setPlaylistFormatId(res.ffmpeg_available === false ? 'b[ext=mp4]/b' : 'auto');
        })
        .catch((err) => {
          if (!cancelled) setProbeError(String(err));
        })
        .finally(() => {
          if (!cancelled) setProbing(false);
        });
    } else {
      invoke<VideoProbeInfo>('probe_video_formats', {
        url,
        customPath: settings.ytdlpPath || null,
        cookiesBrowser: activeBrowser,
        cookiesFile: activeFile || null,
      })
        .then((res) => {
          if (cancelled) return;
          setProbe(res);
          if (res.formats.length > 0) {
            setSelectedFormatId(res.formats[0].format_id);
          }
        })
        .catch((err) => {
          if (!cancelled) setProbeError(String(err));
        })
        .finally(() => {
          if (!cancelled) setProbing(false);
        });
    }

    return () => {
      cancelled = true;
    };
  }, [isOpen, url, mode, selectedQueueId, probeTrigger]);

  const filteredPlaylistEntries = useMemo(() => {
    if (!playlistProbe) return [];
    const q = playlistSearch.trim().toLowerCase();
    if (!q) return playlistProbe.entries;
    return playlistProbe.entries.filter(
      (e) => e.title.toLowerCase().includes(q) || (e.uploader || '').toLowerCase().includes(q),
    );
  }, [playlistProbe, playlistSearch]);

  const selectedPlaylistEntries = useMemo(() => {
    if (!playlistProbe) return [];
    return playlistProbe.entries.filter((e) => selectedEntryUrls.has(e.url));
  }, [playlistProbe, selectedEntryUrls]);

  const allVisibleChecked =
    filteredPlaylistEntries.length > 0 &&
    filteredPlaylistEntries.every((e) => selectedEntryUrls.has(e.url));
  const someVisibleChecked =
    filteredPlaylistEntries.some((e) => selectedEntryUrls.has(e.url)) && !allVisibleChecked;

  const handleCookieSourceChange = (nextSource: string) => {
    setCookiesBrowser(nextSource);
    const cur = getAppSettings();
    saveAppSettings({ ...cur, ytdlpCookiesBrowser: nextSource });
    if (nextSource !== 'file') {
      setProbeTrigger((n) => n + 1);
    }
  };

  const handleBrowseCookiesFile = async () => {
    try {
      const picked = await open({
        directory: false,
        multiple: false,
        title: 'Select cookies.txt (Netscape format)',
        filters: [{ name: 'Cookies file', extensions: ['txt'] }],
      });
      if (typeof picked === 'string') {
        setCookiesFile(picked);
        setCookiesBrowser('file');
        const cur = getAppSettings();
        saveAppSettings({ ...cur, ytdlpCookiesBrowser: 'file', ytdlpCookiesFile: picked });
        setProbeTrigger((n) => n + 1);
      }
    } catch {
      // ignore cancel
    }
  };

  const handleBrowseFolder = async () => {
    try {
      const picked = await open({ directory: true, multiple: false, title: 'Select Save Folder' });
      if (typeof picked === 'string') setSaveDir(picked);
    } catch {
      // ignore cancel
    }
  };

  const handleInstallFfmpeg = async () => {
    setInstallingFfmpeg(true);
    try {
      await invoke<string>('install_ffmpeg');
      toast.success('FFmpeg installed — reloading HD formats');
      setProbeTrigger((n) => n + 1);
    } catch (err) {
      toast.error('FFmpeg install failed', { description: String(err) });
    } finally {
      setInstallingFfmpeg(false);
    }
  };

  const resolveCookieParams = (resolvedSource?: string | null) => {
    let effectiveBrowser = cookiesBrowser;
    let effectiveFile = cookiesBrowser === 'file' ? cookiesFile : '';
    const resolved = resolvedSource || '';
    if (resolved.startsWith('browser:')) {
      effectiveBrowser = resolved.slice('browser:'.length);
    } else if (resolved.startsWith('file:')) {
      effectiveFile = resolved.slice('file:'.length);
    }
    return { effectiveBrowser, effectiveFile };
  };

  const handleDownloadSingle = async () => {
    const settings = getAppSettings();
    const { effectiveBrowser, effectiveFile } = resolveCookieParams(probe?.resolved_cookies_source);
    const selectedFormat = probe?.formats.find((f) => f.format_id === selectedFormatId);
    setSubmitting(true);
    try {
      const downloadId = await invoke<number>('download_video_with_ytdlp', {
        url: probe?.webpage_url || url,
        formatId: selectedFormatId,
        title: probe?.title || null,
        saveDir: saveDir || null,
        customPath: settings.ytdlpPath || null,
        cookiesBrowser: effectiveBrowser || null,
        cookiesFile: effectiveFile || null,
        extractorArgs: probe?.resolved_extractor_args || null,
        estimatedSize: selectedFormat?.filesize ?? null,
        startPaused: false,
      });
      if (targetQueueId && typeof downloadId === 'number') {
        assignDownloadsToQueue(targetQueueId, [downloadId]);
      }
      toast.success(
        `Started ${selectedFormat?.is_audio_only ? 'audio' : 'video'} download${probe?.title ? `: ${probe.title}` : ''}`,
      );
      onOpenChange(false);
    } catch (err) {
      toast.error(`${selectedFormat?.is_audio_only ? 'Audio' : 'Video'} download failed`, {
        description: String(err),
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleDownloadPlaylist = async () => {
    if (!playlistProbe || selectedPlaylistEntries.length === 0) {
      toast.error('Select at least one video');
      return;
    }
    const settings = getAppSettings();
    const { effectiveBrowser, effectiveFile } = resolveCookieParams(
      playlistProbe.resolved_cookies_source,
    );
    const createdIds: number[] = [];
    const failed: string[] = [];

    setSubmitting(true);
    try {
      for (let i = 0; i < selectedPlaylistEntries.length; i += 1) {
        const entry = selectedPlaylistEntries[i];
        try {
          const numberedTitle = `${String(i + 1).padStart(2, '0')} - ${entry.title}`;
          const downloadId = await invoke<number>('download_video_with_ytdlp', {
            url: entry.url,
            formatId: playlistFormatId,
            title: numberedTitle,
            saveDir: saveDir || null,
            customPath: settings.ytdlpPath || null,
            cookiesBrowser: effectiveBrowser || null,
            cookiesFile: effectiveFile || null,
            extractorArgs: null,
            estimatedSize: null,
            startPaused: false,
          });
          if (typeof downloadId === 'number') createdIds.push(downloadId);
        } catch (err) {
          failed.push(`${entry.title}: ${String(err)}`);
        }
      }

      if (targetQueueId && createdIds.length > 0) {
        assignDownloadsToQueue(targetQueueId, createdIds);
      }
      if (createdIds.length > 0) {
        toast.success(
          `Queued ${createdIds.length} playlist video${createdIds.length === 1 ? '' : 's'}`,
        );
        onOpenChange(false);
      }
      if (failed.length > 0) {
        toast.error(`${failed.length} video(s) failed to start`, { description: failed[0] });
      }
    } finally {
      setSubmitting(false);
    }
  };

  const toggleAllVisible = () => {
    setSelectedEntryUrls((prev) => {
      const next = new Set(prev);
      if (allVisibleChecked) {
        filteredPlaylistEntries.forEach((e) => next.delete(e.url));
      } else {
        filteredPlaylistEntries.forEach((e) => next.add(e.url));
      }
      return next;
    });
  };

  const isAudioOnlyMedia = Boolean(
    (probe && probe.formats.length > 0 && probe.formats.every((f) => f.is_audio_only)) ||
      (!probe && isAudioSiteUrl(url)),
  );
  const selectedFormat = probe?.formats.find((f) => f.format_id === selectedFormatId);
  const isAudioSelection = isAudioOnlyMedia || Boolean(selectedFormat?.is_audio_only);

  const ffmpegMissing =
    mode === 'playlist'
      ? playlistProbe?.ffmpeg_available === false
      : probe?.ffmpeg_available === false;

  return (
    <Dialog open={isOpen} onOpenChange={(next) => !submitting && onOpenChange(next)}>
      <DialogContent className="border-border bg-card max-w-lg gap-4 p-5">
        <DialogHeader className="space-y-1">
          <DialogTitle className="flex items-center justify-between gap-2 pr-6 text-sm font-semibold">
            <span className="flex items-center gap-2">
              {mode === 'playlist' ? (
                <ListVideo className="h-4 w-4" />
              ) : isAudioOnlyMedia ? (
                <Music className="h-4 w-4" />
              ) : (
                <Film className="h-4 w-4" />
              )}
              <span>
                {mode === 'playlist'
                  ? 'Playlist Download Options'
                  : isAudioOnlyMedia
                    ? 'Audio Download Options'
                    : 'Video Download Options'}
              </span>
            </span>

            {hasPlaylistParam && !isPurePlaylist && (
              <div className="bg-background border-border inline-flex items-center rounded-md border p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setMode('single')}
                  className={`rounded px-2 py-0.5 font-medium transition-colors ${
                    mode === 'single'
                      ? 'bg-primary text-primary-foreground'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  Single Video
                </button>
                <button
                  type="button"
                  onClick={() => setMode('playlist')}
                  className={`rounded px-2 py-0.5 font-medium transition-colors ${
                    mode === 'playlist'
                      ? 'bg-primary text-primary-foreground'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  Playlist
                </button>
              </div>
            )}
          </DialogTitle>
          <DialogDescription className="text-muted-foreground truncate text-xs">
            {url}
          </DialogDescription>
        </DialogHeader>

        {probing ? (
          <div className="text-muted-foreground flex flex-col items-center justify-center gap-2 py-10 text-xs">
            <Loader2 className="h-5 w-5 animate-spin" />
            <span>
              {mode === 'playlist'
                ? 'Loading playlist items via yt-dlp…'
                : isAudioOnlyMedia
                  ? 'Inspecting available audio formats via yt-dlp…'
                  : 'Inspecting available video and audio qualities via yt-dlp…'}
            </span>
          </div>
        ) : probeError ? (
          <div className="space-y-3 py-2">
            <div className="border-border bg-background rounded-lg border p-3 text-xs leading-relaxed text-amber-300">
              {probeError}
            </div>

            <div className="space-y-1.5">
              <div className="text-muted-foreground flex items-center gap-1.5 text-[11px]">
                <KeyRound className="h-3 w-3" />
                <span>Browser cookies</span>
              </div>
              <div className="flex items-center gap-1.5">
                <Select value={cookiesBrowser} onValueChange={handleCookieSourceChange}>
                  <SelectTrigger className="!h-8 flex-1 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">Auto</SelectItem>
                    <SelectItem value="firefox">Firefox</SelectItem>
                    <SelectItem value="edge">Microsoft Edge</SelectItem>
                    <SelectItem value="brave">Brave</SelectItem>
                    <SelectItem value="chrome">Google Chrome</SelectItem>
                    <SelectItem value="file">Cookies.txt file…</SelectItem>
                    <SelectItem value="none">None</SelectItem>
                  </SelectContent>
                </Select>
                {cookiesBrowser === 'file' && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-8 gap-1 px-2.5 text-xs"
                    onClick={handleBrowseCookiesFile}
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    {cookiesFile ? 'Change…' : 'Browse…'}
                  </Button>
                )}
              </div>
              {cookiesBrowser === 'file' && cookiesFile && (
                <p
                  className="text-muted-foreground truncate font-mono text-[10px]"
                  title={cookiesFile}
                >
                  {cookiesFile}
                </p>
              )}
            </div>

            <DialogFooter>
              <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              {mode === 'single' && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    onOpenChange(false);
                    void onFallbackDirectDownload(url);
                  }}
                >
                  Download URL directly
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                className="gap-1.5 bg-white text-black hover:bg-zinc-200"
                onClick={() => setProbeTrigger((n) => n + 1)}
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Retry
              </Button>
            </DialogFooter>
          </div>
        ) : mode === 'playlist' && playlistProbe ? (
          <div className="space-y-3.5">
            <div className="border-border bg-background flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="text-foreground truncate text-xs font-medium">
                  {playlistProbe.title}
                </div>
                <div className="text-muted-foreground mt-0.5 text-[11px]">
                  {[
                    playlistProbe.uploader,
                    `${playlistProbe.entries.length} video${playlistProbe.entries.length === 1 ? '' : 's'}`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              </div>
              <Select value={cookiesBrowser} onValueChange={handleCookieSourceChange}>
                <SelectTrigger
                  className="!h-7 w-auto min-w-28 text-[11px]"
                  title="Cookie session source"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="auto">Auto</SelectItem>
                  <SelectItem value="firefox">Firefox</SelectItem>
                  <SelectItem value="edge">Microsoft Edge</SelectItem>
                  <SelectItem value="brave">Brave</SelectItem>
                  <SelectItem value="chrome">Google Chrome</SelectItem>
                  <SelectItem value="file">Cookies.txt file…</SelectItem>
                  <SelectItem value="none">No cookies</SelectItem>
                </SelectContent>
              </Select>
            </div>

            {ffmpegMissing && (
              <div className="border-border bg-background/70 flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs">
                <span className="text-muted-foreground">
                  FFmpeg needed for 1080p/4K video+audio merging
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 shrink-0 gap-1.5 px-2.5 text-[11px]"
                  disabled={installingFfmpeg}
                  onClick={handleInstallFfmpeg}
                >
                  {installingFfmpeg && <Loader2 className="h-3 w-3 animate-spin" />}
                  {installingFfmpeg ? 'Installing…' : 'Install FFmpeg'}
                </Button>
              </div>
            )}

            <div className="bg-background border-border overflow-hidden rounded-xl border">
              <div className="border-border flex h-9 items-center gap-2 border-b px-3 text-[11px]">
                <Checkbox
                  checked={allVisibleChecked ? true : someVisibleChecked ? 'indeterminate' : false}
                  onCheckedChange={toggleAllVisible}
                  aria-label="Select all playlist videos"
                />
                <span className="text-muted-foreground shrink-0 font-medium tabular-nums">
                  {selectedPlaylistEntries.length} / {playlistProbe.entries.length}
                </span>
                <div className="relative ml-auto w-44">
                  <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2 h-3 w-3 -translate-y-1/2" />
                  <Input
                    value={playlistSearch}
                    onChange={(e) => setPlaylistSearch(e.target.value)}
                    placeholder="Filter videos…"
                    className="h-6 border-0 bg-transparent pl-6 text-[11px] shadow-none focus-visible:ring-0"
                  />
                </div>
              </div>

              <div className="max-h-48 overflow-y-auto">
                {filteredPlaylistEntries.map((entry, idx) => {
                  const checked = selectedEntryUrls.has(entry.url);
                  return (
                    <div
                      key={`${entry.id}-${idx}`}
                      role="checkbox"
                      aria-checked={checked}
                      tabIndex={0}
                      onClick={() => {
                        setSelectedEntryUrls((prev) => {
                          const next = new Set(prev);
                          if (next.has(entry.url)) next.delete(entry.url);
                          else next.add(entry.url);
                          return next;
                        });
                      }}
                      onKeyDown={(e) => {
                        if (e.key === ' ' || e.key === 'Enter') {
                          e.preventDefault();
                          setSelectedEntryUrls((prev) => {
                            const next = new Set(prev);
                            if (next.has(entry.url)) next.delete(entry.url);
                            else next.add(entry.url);
                            return next;
                          });
                        }
                      }}
                      className={`border-border/60 hover:bg-accent/60 flex h-8 cursor-pointer items-center gap-2 border-b px-3 text-xs transition-colors select-none last:border-b-0 ${
                        !checked ? 'opacity-55' : ''
                      }`}
                    >
                      <Checkbox
                        checked={checked}
                        onClick={(e) => e.stopPropagation()}
                        onCheckedChange={() => {
                          setSelectedEntryUrls((prev) => {
                            const next = new Set(prev);
                            if (next.has(entry.url)) next.delete(entry.url);
                            else next.add(entry.url);
                            return next;
                          });
                        }}
                      />
                      <span className="text-muted-foreground w-5 shrink-0 text-[10.5px] tabular-nums">
                        {idx + 1}.
                      </span>
                      <span className="text-foreground min-w-0 flex-1 truncate">{entry.title}</span>
                      {entry.duration ? (
                        <span className="text-muted-foreground shrink-0 text-[10.5px] tabular-nums">
                          {fmtDuration(entry.duration)}
                        </span>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>

            <div>
              <div className="text-muted-foreground mb-1 text-[11px]">Video quality</div>
              <Select value={playlistFormatId} onValueChange={setPlaylistFormatId}>
                <SelectTrigger className="!h-8 w-full text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PLAYLIST_QUALITY_PRESETS.map((opt) => (
                    <SelectItem key={opt.id} value={opt.id}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div>
                <div className="text-muted-foreground mb-1 text-[11px]">Save folder</div>
                <div className="flex items-center gap-1.5">
                  <Input
                    value={saveDir}
                    onChange={(e) => setSaveDir(e.target.value)}
                    placeholder="Default Downloads folder"
                    className="bg-input border-border text-foreground placeholder:text-muted-foreground/70 h-8 min-w-0 flex-1 rounded-md border px-2.5 text-xs shadow-none focus-visible:ring-0"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-8 px-2"
                    onClick={handleBrowseFolder}
                    title="Browse folder"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>

              <div>
                <div className="text-muted-foreground mb-1 text-[11px]">Queue</div>
                <Select
                  value={targetQueueId || '__none__'}
                  onValueChange={(v) => setTargetQueueId(v === '__none__' ? '' : v)}
                >
                  <SelectTrigger className="!h-8 w-full text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">None (All Downloads)</SelectItem>
                    {queues.map((q) => (
                      <SelectItem key={q.id} value={q.id}>
                        {q.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <DialogFooter>
              <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={submitting || selectedPlaylistEntries.length === 0}
                onClick={handleDownloadPlaylist}
                className="bg-primary text-primary-foreground hover:bg-primary/90"
              >
                {submitting
                  ? 'Queueing…'
                  : `Download ${selectedPlaylistEntries.length} Video${selectedPlaylistEntries.length === 1 ? '' : 's'}`}
              </Button>
            </DialogFooter>
          </div>
        ) : probe ? (
          <div className="space-y-4">
            {/* Media info header card */}
            <div className="border-border bg-background/70 flex items-center gap-3 rounded-xl border p-3">
              {probe.thumbnail ? (
                <img
                  src={probe.thumbnail}
                  alt=""
                  className="border-border h-11 w-11 shrink-0 rounded-lg border object-cover"
                />
              ) : (
                <div className="border-border bg-card flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border">
                  {isAudioOnlyMedia ? (
                    <Music className="text-muted-foreground h-4 w-4" />
                  ) : (
                    <Film className="text-muted-foreground h-4 w-4" />
                  )}
                </div>
              )}
              <div className="min-w-0 flex-1">
                <div className="text-foreground truncate text-[13px] leading-snug font-medium">
                  {probe.title}
                </div>
                <div className="text-muted-foreground mt-0.5 flex items-center gap-1.5 truncate text-[11px]">
                  {[probe.uploader, fmtDuration(probe.duration)].filter(Boolean).join(' · ') ||
                    'Ready to download'}
                </div>
              </div>
            </div>

            {ffmpegMissing && !isAudioOnlyMedia && (
              <div className="border-border bg-background/70 flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs">
                <span className="text-muted-foreground">
                  FFmpeg needed for 1080p/4K video+audio merging
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 shrink-0 gap-1.5 px-2.5 text-[11px]"
                  disabled={installingFfmpeg}
                  onClick={handleInstallFfmpeg}
                >
                  {installingFfmpeg && <Loader2 className="h-3 w-3 animate-spin" />}
                  {installingFfmpeg ? 'Installing…' : 'Install FFmpeg'}
                </Button>
              </div>
            )}

            {/* Format / Quality selector — compact 2-column card grid */}
            {(() => {
              const videoFormats = probe.formats.filter((f) => !f.is_audio_only);
              const audioFormats = probe.formats.filter((f) => f.is_audio_only);
              const firstSpansFull = videoFormats.length % 2 === 1;

              const renderFormatCard = (fmt: VideoFormatOption, spanFull = false) => {
                const active = fmt.format_id === selectedFormatId;
                const sizeText = fmtSize(fmt.filesize);
                return (
                  <button
                    key={fmt.format_id}
                    type="button"
                    onClick={() => setSelectedFormatId(fmt.format_id)}
                    className={`group flex flex-col justify-between gap-1.5 rounded-lg border px-3 py-2.5 text-left transition-all ${
                      spanFull ? 'col-span-2' : ''
                    } ${
                      active
                        ? 'border-foreground/45 bg-accent/80 text-foreground shadow-xs'
                        : 'border-border bg-background/70 text-muted-foreground hover:border-foreground/25 hover:bg-accent/45 hover:text-foreground'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-2 text-xs font-medium">
                        {fmt.is_audio_only ? (
                          <Music
                            className={`h-3.5 w-3.5 shrink-0 ${active ? 'text-foreground' : 'opacity-70'}`}
                          />
                        ) : (
                          <Film
                            className={`h-3.5 w-3.5 shrink-0 ${active ? 'text-foreground' : 'opacity-70'}`}
                          />
                        )}
                        <span className="truncate">{fmt.label}</span>
                      </span>
                      <span
                        className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border transition-colors ${
                          active ? 'border-foreground' : 'border-muted-foreground/40'
                        }`}
                      >
                        {active && <span className="bg-foreground h-1.5 w-1.5 rounded-full" />}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5 pl-5 text-[10.5px] tabular-nums">
                      <span
                        className={`rounded px-1.5 py-0.5 font-mono text-[9.5px] font-medium ${
                          active
                            ? 'bg-foreground/12 text-foreground'
                            : 'bg-muted text-muted-foreground'
                        }`}
                      >
                        {fmt.ext.toUpperCase()}
                      </span>
                      {sizeText && <span className="text-muted-foreground">{sizeText}</span>}
                    </div>
                  </button>
                );
              };

              return (
                <div className="space-y-3">
                  {videoFormats.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-muted-foreground px-0.5 text-[11px] font-medium">
                        Video quality
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        {videoFormats.map((fmt, idx) =>
                          renderFormatCard(fmt, idx === 0 && firstSpansFull),
                        )}
                      </div>
                    </div>
                  )}

                  {audioFormats.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-muted-foreground px-0.5 text-[11px] font-medium">
                        {videoFormats.length > 0 ? 'Audio only' : 'Audio format'}
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        {audioFormats.map((fmt) =>
                          renderFormatCard(fmt, audioFormats.length === 1),
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Destination & options */}
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div>
                <div className="text-muted-foreground mb-1.5 text-[11px] font-medium">
                  Save folder
                </div>
                <div className="flex items-center gap-1.5">
                  <Input
                    value={saveDir}
                    onChange={(e) => setSaveDir(e.target.value)}
                    placeholder={
                      isAudioSelection ? 'danDown/audio (default)' : 'danDown/video (default)'
                    }
                    className="bg-input border-border text-foreground placeholder:text-muted-foreground/70 h-8 min-w-0 flex-1 rounded-md border px-2.5 text-xs shadow-none focus-visible:ring-0"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-8 shrink-0 px-2.5"
                    onClick={handleBrowseFolder}
                    title="Browse folder"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>

              <div>
                <div className="text-muted-foreground mb-1.5 text-[11px] font-medium">Queue</div>
                <Select
                  value={targetQueueId || '__none__'}
                  onValueChange={(v) => setTargetQueueId(v === '__none__' ? '' : v)}
                >
                  <SelectTrigger className="!h-8 w-full text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">None (All Downloads)</SelectItem>
                    {queues.map((q) => (
                      <SelectItem key={q.id} value={q.id}>
                        {q.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="border-border/70 flex items-center justify-between gap-3 border-t pt-3">
              <div className="flex items-center gap-2">
                <KeyRound className="text-muted-foreground h-3.5 w-3.5 shrink-0" />
                <span className="text-muted-foreground text-[11px]">Cookies</span>
                <Select value={cookiesBrowser} onValueChange={handleCookieSourceChange}>
                  <SelectTrigger
                    className="!h-7 w-auto min-w-24 text-[11px]"
                    title="Browser cookie session source"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">Auto</SelectItem>
                    <SelectItem value="firefox">Firefox</SelectItem>
                    <SelectItem value="edge">Microsoft Edge</SelectItem>
                    <SelectItem value="brave">Brave</SelectItem>
                    <SelectItem value="chrome">Google Chrome</SelectItem>
                    <SelectItem value="file">Cookies.txt…</SelectItem>
                    <SelectItem value="none">None</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="flex items-center gap-2">
                <Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
                  Cancel
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={submitting}
                  onClick={handleDownloadSingle}
                  className="bg-primary text-primary-foreground hover:bg-primary/90"
                >
                  {submitting
                    ? 'Starting…'
                    : isAudioSelection
                      ? 'Start Audio Download'
                      : 'Start Video Download'}
                </Button>
              </div>
            </div>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

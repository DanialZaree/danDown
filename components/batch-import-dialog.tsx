'use client';

import { invoke } from '@tauri-apps/api/core';
import { open as openDialog } from '@tauri-apps/plugin-dialog';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

import { useDownloads } from '@/components/download-context';
import {
  ClipboardPaste,
  File as GenericFileIcon,
  FileArchive,
  FileAudio,
  FileCode,
  FileImage,
  FileText,
  FileVideo,
  FolderOpen,
  ListPlus,
  MoreHorizontal,
  Plus,
  Search,
} from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Loading } from '@/components/ui/loading';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import {
  extractUrlsFromText,
  getAppSettings,
  isPurePlaylistUrl,
  isSupportedVideoSiteUrl,
} from '@/lib/app-settings';
import {
  assignDownloadsToQueue,
  createQueue,
  parseUrlItem,
  type ParsedUrlItem,
  type UrlItemCategory,
} from '@/lib/queues';
import { cn } from '@/lib/utils';

import type { DownloadType } from '@/components/types';

interface BatchResult {
  added: number;
  failed: string[];
}

interface BatchImportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialText?: string;
  defaultQueueId?: string | null;
}

function CategoryFileIcon({ category }: { category: UrlItemCategory }) {
  const cls = 'h-4 w-4 shrink-0 text-muted-foreground';
  switch (category) {
    case 'Archive':
      return <FileArchive className={cls} />;
    case 'Video':
      return <FileVideo className={cls} />;
    case 'Audio':
      return <FileAudio className={cls} />;
    case 'Programs':
      return <FileCode className={cls} />;
    case 'Documents':
      return <FileText className={cls} />;
    case 'Images':
      return <FileImage className={cls} />;
    default:
      return <GenericFileIcon className={cls} />;
  }
}

export function BatchImportDialog({
  open,
  onOpenChange,
  initialText,
  defaultQueueId,
}: BatchImportDialogProps) {
  const { queues } = useDownloads();
  const [rawText, setRawText] = useState('');
  const [editingRaw, setEditingRaw] = useState(false);
  const [selectedUrls, setSelectedUrls] = useState<Set<string>>(() => new Set());
  const [activeExtFilter, setActiveExtFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [lastClickedIdx, setLastClickedIdx] = useState(-1);
  const [saveDir, setSaveDir] = useState('');
  const [videoFormatId, setVideoFormatId] = useState('auto');
  const [targetQueueId, setTargetQueueId] = useState<string>('none');
  const [creatingQueue, setCreatingQueue] = useState(false);
  const [newQueueName, setNewQueueName] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const newQueueInputRef = useRef<HTMLInputElement | null>(null);
  const rawTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (creatingQueue) newQueueInputRef.current?.focus();
  }, [creatingQueue]);

  useEffect(() => {
    if (open && editingRaw) rawTextareaRef.current?.focus();
  }, [open, editingRaw]);

  const parsedItems = useMemo<ParsedUrlItem[]>(() => {
    return extractUrlsFromText(rawText).map(parseUrlItem);
  }, [rawText]);

  useEffect(() => {
    if (!open) return;

    const defaults = getAppSettings();
    setSaveDir(defaults.defaultDownloadDir || '');
    setTargetQueueId(defaultQueueId || 'none');
    setCreatingQueue(false);
    setNewQueueName('');
    setActiveExtFilter('');
    setSearchQuery('');
    setLastClickedIdx(-1);

    const applyInitialLinks = (text: string) => {
      const urls = extractUrlsFromText(text);
      setRawText(text);
      setSelectedUrls(new Set(urls));
      setEditingRaw(urls.length === 0);
    };

    if (initialText && initialText.trim()) {
      applyInitialLinks(initialText);
      return;
    }

    let cancelled = false;
    setRawText('');
    setSelectedUrls(new Set());
    setEditingRaw(true);

    navigator.clipboard
      ?.readText()
      .then((clip) => {
        if (cancelled || !clip) return;
        const urls = extractUrlsFromText(clip);
        if (urls.length > 0) {
          applyInitialLinks(clip);
        }
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [open, initialText, defaultQueueId]);

  const presentExtTabs = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of parsedItems) {
      if (!item.normalizedExt) continue;
      counts.set(item.normalizedExt, (counts.get(item.normalizedExt) || 0) + 1);
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6);
  }, [parsedItems]);

  const visibleItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return parsedItems.filter((item) => {
      if (activeExtFilter && item.normalizedExt !== activeExtFilter) return false;
      if (!q) return true;
      return (
        item.filename.toLowerCase().includes(q) ||
        item.url.toLowerCase().includes(q) ||
        item.ext.toLowerCase().includes(q)
      );
    });
  }, [parsedItems, activeExtFilter, searchQuery]);

  const hostInfo = useMemo(() => {
    const hosts = new Set(parsedItems.map((it) => it.host).filter(Boolean));
    return {
      multipleHosts: hosts.size > 1,
      singleHost: hosts.size === 1 ? Array.from(hosts)[0] : '',
    };
  }, [parsedItems]);

  const selectedCount = useMemo(
    () => parsedItems.filter((it) => selectedUrls.has(it.url)).length,
    [parsedItems, selectedUrls],
  );

  const hasVideoSiteItems = useMemo(
    () => parsedItems.some((it) => isSupportedVideoSiteUrl(it.url)),
    [parsedItems],
  );

  const visibleSelectedCount = useMemo(
    () => visibleItems.filter((it) => selectedUrls.has(it.url)).length,
    [visibleItems, selectedUrls],
  );

  const allVisibleSelected =
    visibleItems.length > 0 && visibleSelectedCount === visibleItems.length;
  const someVisibleSelected =
    visibleSelectedCount > 0 && visibleSelectedCount < visibleItems.length;

  const handlePasteClipboard = async () => {
    try {
      const clip = await navigator.clipboard.readText();
      if (!clip.trim()) {
        toast.info('Clipboard is empty');
        return;
      }
      const next = rawText.trim() ? `${rawText.trimEnd()}\n${clip}` : clip;
      const nextUrls = extractUrlsFromText(next);
      setRawText(next);
      setSelectedUrls((prev) => new Set([...prev, ...nextUrls]));
    } catch {
      toast.error('Could not read clipboard');
    }
  };

  const handleEnterListView = () => {
    const urls = extractUrlsFromText(rawText);
    if (urls.length === 0) {
      toast.error('No valid download URLs found');
      return;
    }
    setSelectedUrls(new Set(urls));
    setActiveExtFilter('');
    setSearchQuery('');
    setEditingRaw(false);
  };

  const handleChooseFolder = async () => {
    try {
      const selected = await openDialog({
        directory: true,
        multiple: false,
        title: 'Select Destination Folder',
      });
      if (typeof selected === 'string') {
        setSaveDir(selected);
      }
    } catch {
      // ignore cancelled folder dialog
    }
  };

  const handleCreateInlineQueue = () => {
    const trimmed = newQueueName.trim();
    if (!trimmed) {
      setCreatingQueue(false);
      return;
    }
    const created = createQueue(trimmed);
    setTargetQueueId(created.id);
    setNewQueueName('');
    setCreatingQueue(false);
  };

  const handleToggleItem = (idx: number, url: string, shiftKey: boolean) => {
    const nextChecked = !selectedUrls.has(url);
    setSelectedUrls((prev) => {
      const copy = new Set(prev);
      if (shiftKey && lastClickedIdx >= 0 && lastClickedIdx < visibleItems.length) {
        const start = Math.min(lastClickedIdx, idx);
        const end = Math.max(lastClickedIdx, idx);
        for (let i = start; i <= end; i += 1) {
          if (nextChecked) copy.add(visibleItems[i].url);
          else copy.delete(visibleItems[i].url);
        }
      } else if (nextChecked) {
        copy.add(url);
      } else {
        copy.delete(url);
      }
      return copy;
    });
    setLastClickedIdx(idx);
  };

  const handleToggleAllVisible = () => {
    setSelectedUrls((prev) => {
      const copy = new Set(prev);
      if (allVisibleSelected) {
        visibleItems.forEach((it) => copy.delete(it.url));
      } else {
        visibleItems.forEach((it) => copy.add(it.url));
      }
      return copy;
    });
  };

  const submitSelected = async (startPaused: boolean) => {
    const chosen = parsedItems.filter((it) => selectedUrls.has(it.url));
    if (chosen.length === 0) {
      toast.error('Select at least one link');
      return;
    }

    const defaults = getAppSettings();
    const dir = saveDir.trim() || undefined;
    setIsSubmitting(true);

    const createdIds: number[] = [];
    const failed: string[] = [];

    try {
      const videoItems = chosen.filter((it) => isSupportedVideoSiteUrl(it.url));
      const directItems = chosen.filter((it) => !isSupportedVideoSiteUrl(it.url));

      // Route video-site URLs & playlists cleanly through yt-dlp so every video is playable MP4
      for (const item of videoItems) {
        if (isPurePlaylistUrl(item.url)) {
          try {
            const pl = await invoke<{
              entries: Array<{ title: string; url: string }>;
              resolved_cookies_source?: string | null;
            }>('probe_video_playlist', {
              url: item.url,
              customPath: defaults.ytdlpPath || null,
              cookiesBrowser: defaults.ytdlpCookiesBrowser || 'auto',
              cookiesFile:
                defaults.ytdlpCookiesBrowser === 'file' ? defaults.ytdlpCookiesFile || null : null,
            });
            for (let i = 0; i < pl.entries.length; i += 1) {
              const entry = pl.entries[i];
              try {
                const id = await invoke<number>('download_video_with_ytdlp', {
                  url: entry.url,
                  formatId: videoFormatId,
                  title: `${String(i + 1).padStart(2, '0')} - ${entry.title}`,
                  saveDir: dir || null,
                  customPath: defaults.ytdlpPath || null,
                  cookiesBrowser: defaults.ytdlpCookiesBrowser || 'auto',
                  cookiesFile:
                    defaults.ytdlpCookiesBrowser === 'file'
                      ? defaults.ytdlpCookiesFile || null
                      : null,
                  extractorArgs: null,
                  estimatedSize: null,
                  startPaused,
                });
                if (typeof id === 'number') createdIds.push(id);
              } catch (err) {
                failed.push(`${entry.title}: ${String(err)}`);
              }
            }
          } catch (err) {
            failed.push(`${item.filename}: ${String(err)}`);
          }
          continue;
        }

        try {
          const id = await invoke<number>('download_video_with_ytdlp', {
            url: item.url,
            formatId: videoFormatId,
            title: null,
            saveDir: dir || null,
            customPath: defaults.ytdlpPath || null,
            cookiesBrowser: defaults.ytdlpCookiesBrowser || 'auto',
            cookiesFile:
              defaults.ytdlpCookiesBrowser === 'file' ? defaults.ytdlpCookiesFile || null : null,
            extractorArgs: null,
            estimatedSize: null,
            startPaused,
          });
          if (typeof id === 'number') createdIds.push(id);
        } catch (err) {
          failed.push(`${item.filename}: ${String(err)}`);
        }
      }

      let bridgeAvailable = directItems.length > 0;
      for (const item of directItems) {
        try {
          const res = await fetch('http://127.0.0.1:17890/download', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              url: item.url,
              title: item.ext ? item.filename : undefined,
              file_path: dir,
              chunk_count: defaults.chunkCount,
              start_paused: startPaused,
            }),
          });
          const data = (await res.json().catch(() => null)) as {
            ok?: boolean;
            download_id?: number;
            message?: string;
          } | null;

          if (!res.ok) {
            failed.push(`${item.filename}: ${data?.message || `HTTP ${res.status}`}`);
          } else if (typeof data?.download_id === 'number') {
            createdIds.push(data.download_id);
          }
        } catch {
          bridgeAvailable = false;
          break;
        }
      }

      if (directItems.length > 0 && !bridgeAvailable) {
        const beforeList = await invoke<DownloadType[]>('get_download_list').catch(() => []);
        const beforeIds = new Set(beforeList.map((d) => d.id));

        const result = await invoke<BatchResult>('add_batch_downloads', {
          urls: directItems.map((c) => c.url),
          options: {
            chunk_count: defaults.chunkCount,
            max_retries: defaults.maxRetries,
            backoff_factor: defaults.backoffFactor,
            timeout_secs: defaults.timeoutSecs,
            engine: defaults.defaultEngine,
            aria2_path: defaults.aria2Path || undefined,
            ...(dir ? { file_path: dir } : {}),
          },
        });
        failed.push(...result.failed);

        const afterList = await invoke<DownloadType[]>('get_download_list').catch(() => []);
        const newIds = afterList.filter((d) => !beforeIds.has(d.id)).map((d) => d.id);
        createdIds.push(...newIds);
        if (startPaused) {
          await Promise.all(newIds.map((id) => invoke('pause_download', { id })));
        }
      }

      if (targetQueueId !== 'none' && createdIds.length > 0) {
        assignDownloadsToQueue(targetQueueId, createdIds);
      }

      const queuedCount = createdIds.length;
      if (queuedCount > 0) {
        const queueLabel =
          targetQueueId !== 'none' ? queues.find((q) => q.id === targetQueueId)?.name : undefined;
        toast.success(
          startPaused
            ? `Added ${queuedCount} file${queuedCount === 1 ? '' : 's'}${queueLabel ? ` to "${queueLabel}"` : ' to queue'}`
            : `Downloading ${queuedCount} file${queuedCount === 1 ? '' : 's'}${queueLabel ? ` in "${queueLabel}"` : ''}`,
        );
      }
      if (failed.length > 0) {
        toast.error(`${failed.length} link(s) failed`, { description: failed[0] });
      }

      if (queuedCount > 0 || failed.length === 0) {
        setRawText('');
        onOpenChange(false);
      }
    } catch (err) {
      toast.error('Batch import failed', { description: String(err) });
    } finally {
      setIsSubmitting(false);
    }
  };

  const showListMode = parsedItems.length > 0 && !editingRaw;

  return (
    <Dialog open={open} onOpenChange={(next) => !isSubmitting && onOpenChange(next)}>
      <DialogContent className="border-border bg-background gap-3 p-4 sm:max-w-[620px]">
        <DialogHeader className="space-y-0.5">
          <DialogTitle className="flex items-center gap-2 text-sm font-semibold">
            <ListPlus className="h-4 w-4" />
            Batch Download Links
          </DialogTitle>
          <DialogDescription className="sr-only">
            Review, filter, and assign pasted download links to a queue.
          </DialogDescription>
        </DialogHeader>

        {showListMode ? (
          <>
            <div className="flex items-center gap-2">
              <div className="min-w-0 flex-1 overflow-x-auto">
                <div className="bg-card border-border inline-flex items-center gap-0.5 rounded-lg border p-[3px] whitespace-nowrap">
                  <button
                    type="button"
                    onClick={() => {
                      setActiveExtFilter('');
                      setLastClickedIdx(-1);
                    }}
                    className={cn(
                      'inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11.5px] font-medium transition-colors',
                      activeExtFilter === ''
                        ? 'text-foreground bg-[#2a2a2d]'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    <span>All</span>
                    <span className="text-[10.5px] tabular-nums opacity-65">
                      {parsedItems.length}
                    </span>
                  </button>
                  {presentExtTabs.map(([extKey, count]) => (
                    <button
                      key={extKey}
                      type="button"
                      onClick={() => {
                        setActiveExtFilter(extKey);
                        setLastClickedIdx(-1);
                      }}
                      className={cn(
                        'inline-flex h-6 items-center gap-1 rounded-md px-2 text-[11.5px] font-medium transition-colors',
                        activeExtFilter === extKey
                          ? 'text-foreground bg-[#2a2a2d]'
                          : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      <span>.{extKey}</span>
                      <span className="text-[10.5px] tabular-nums opacity-65">{count}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="relative flex w-44 shrink-0 items-center">
                <Search className="text-muted-foreground pointer-events-none absolute left-2.5 h-3.5 w-3.5" />
                <Input
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setLastClickedIdx(-1);
                  }}
                  placeholder="Filter files…"
                  className="h-8 pl-8 text-xs"
                />
              </div>
            </div>

            <div className="bg-card border-border overflow-hidden rounded-xl border">
              <div className="border-border flex h-8 items-center gap-2.5 border-b px-3.5 text-[11px]">
                <Checkbox
                  checked={
                    allVisibleSelected ? true : someVisibleSelected ? 'indeterminate' : false
                  }
                  onCheckedChange={handleToggleAllVisible}
                  aria-label="Select all visible links"
                />
                <span className="text-muted-foreground flex-1 font-medium tabular-nums">
                  {selectedCount} of {parsedItems.length} selected
                </span>
              </div>

              <div className="max-h-[238px] overflow-y-auto">
                {visibleItems.length === 0 ? (
                  <div className="text-muted-foreground py-8 text-center text-xs">
                    No links match the current filter.
                  </div>
                ) : (
                  visibleItems.map((item, idx) => {
                    const checked = selectedUrls.has(item.url);
                    return (
                      <div
                        key={item.url}
                        role="checkbox"
                        aria-checked={checked}
                        tabIndex={0}
                        title={item.url}
                        onClick={(e) => handleToggleItem(idx, item.url, e.shiftKey)}
                        onKeyDown={(e) => {
                          if (e.key === ' ' || e.key === 'Enter') {
                            e.preventDefault();
                            handleToggleItem(idx, item.url, e.shiftKey);
                          }
                        }}
                        className={cn(
                          'border-border/60 hover:bg-accent/60 flex h-[34px] cursor-pointer items-center gap-2.5 border-b px-3.5 transition-colors select-none last:border-b-0',
                          !checked && 'opacity-60',
                        )}
                      >
                        <Checkbox
                          checked={checked}
                          onClick={(e) => e.stopPropagation()}
                          onCheckedChange={() => handleToggleItem(idx, item.url, false)}
                          aria-label={`Select ${item.filename}`}
                        />
                        <CategoryFileIcon category={item.category} />
                        <span className="text-foreground min-w-0 flex-1 truncate text-[12.5px]">
                          {item.filename}
                        </span>
                        {hostInfo.multipleHosts && item.host && (
                          <span className="text-muted-foreground max-w-[130px] shrink-0 truncate text-[11px]">
                            {item.host}
                          </span>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {hasVideoSiteItems && (
              <div className="border-border bg-muted/50 flex items-center justify-between gap-2 rounded-lg border px-3 py-1.5">
                <span className="text-muted-foreground text-[11.5px]">
                  Video links will be downloaded &amp; merged as playable MP4 via yt-dlp
                </span>
                <Select value={videoFormatId} onValueChange={setVideoFormatId}>
                  <SelectTrigger className="!h-7 w-40 shrink-0 text-[11.5px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">Best MP4 (Auto)</SelectItem>
                    <SelectItem value="bv*[height<=1080]+ba[ext=m4a]/bv*[height<=1080]+ba/b[height<=1080][ext=mp4]/b">
                      1080p Full HD
                    </SelectItem>
                    <SelectItem value="bv*[height<=720]+ba[ext=m4a]/bv*[height<=720]+ba/b[height<=720][ext=mp4]/b">
                      720p HD
                    </SelectItem>
                    <SelectItem value="bv*[height<=480]+ba[ext=m4a]/bv*[height<=480]+ba/b[height<=480][ext=mp4]/b">
                      480p SD
                    </SelectItem>
                    <SelectItem value="ba/b">Audio Only (M4A)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <div className="flex items-center gap-1.5">
                <div className="bg-input/40 border-border flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg border px-2.5">
                  <FolderOpen className="text-muted-foreground h-3.5 w-3.5 shrink-0" />
                  <Input
                    type="text"
                    value={saveDir}
                    onChange={(e) => setSaveDir(e.target.value)}
                    placeholder="Default Downloads folder"
                    className="text-foreground placeholder:text-muted-foreground/70 h-full min-w-0 flex-1 border-0 bg-transparent px-0 text-xs shadow-none focus-visible:ring-0"
                  />
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8 w-8 shrink-0 p-0"
                  onClick={handleChooseFolder}
                  title="Choose destination folder"
                  aria-label="Choose destination folder"
                >
                  <MoreHorizontal className="h-3.5 w-3.5" />
                </Button>
              </div>

              <div className="flex items-center gap-1.5">
                {creatingQueue ? (
                  <div className="flex flex-1 items-center gap-1.5">
                    <Input
                      ref={newQueueInputRef}
                      value={newQueueName}
                      onChange={(e) => setNewQueueName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleCreateInlineQueue();
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          setCreatingQueue(false);
                        }
                      }}
                      placeholder="New queue name…"
                      className="h-8 flex-1 text-xs"
                    />
                    <Button
                      type="button"
                      size="sm"
                      className="h-8 px-2.5 text-xs"
                      onClick={handleCreateInlineQueue}
                    >
                      Save
                    </Button>
                  </div>
                ) : (
                  <>
                    <Select value={targetQueueId} onValueChange={setTargetQueueId}>
                      <SelectTrigger className="h-8 flex-1 text-xs">
                        <SelectValue placeholder="Assign to queue" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none">No queue (All Downloads)</SelectItem>
                        {queues.map((q) => (
                          <SelectItem key={q.id} value={q.id}>
                            {q.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-8 w-8 shrink-0 p-0"
                      onClick={() => setCreatingQueue(true)}
                      title="Create new queue"
                      aria-label="Create new queue"
                    >
                      <Plus className="h-3.5 w-3.5" />
                    </Button>
                  </>
                )}
              </div>
            </div>

            <div className="border-border flex items-center justify-between gap-2 border-t pt-3">
              <div className="flex min-w-0 items-center gap-2">
                <span className="text-muted-foreground truncate text-[11.5px] tabular-nums">
                  {selectedCount} file{selectedCount === 1 ? '' : 's'}
                  {!hostInfo.multipleHosts && hostInfo.singleHost
                    ? ` · ${hostInfo.singleHost}`
                    : ''}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-muted-foreground hover:text-foreground h-7 px-2 text-xs"
                  onClick={() => setEditingRaw(true)}
                  disabled={isSubmitting}
                >
                  Edit links
                </Button>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-muted-foreground hover:text-foreground h-8 px-2.5 text-xs"
                  onClick={() => submitSelected(true)}
                  disabled={isSubmitting || selectedCount === 0}
                >
                  Add to queue
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-muted-foreground hover:text-foreground h-8 px-2.5 text-xs"
                  onClick={() => onOpenChange(false)}
                  disabled={isSubmitting}
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  size="sm"
                  className="h-8 bg-white px-3.5 text-xs font-semibold text-[#121212] hover:bg-zinc-200"
                  onClick={() => submitSelected(false)}
                  disabled={isSubmitting || selectedCount === 0}
                >
                  {isSubmitting ? (
                    <Loading className="h-3.5 w-3.5" />
                  ) : selectedCount === 0 ? (
                    'Download'
                  ) : selectedCount === 1 ? (
                    'Download 1 file'
                  ) : (
                    `Download ${selectedCount} files`
                  )}
                </Button>
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground text-xs">
                  Paste multiple URLs (Ctrl+V) or text containing links
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={handlePasteClipboard}
                    className="text-muted-foreground hover:text-foreground h-6 px-2 text-xs"
                  >
                    <ClipboardPaste className="mr-1 h-3 w-3" />
                    Paste clipboard
                  </Button>
                  <span className="text-muted-foreground text-xs tabular-nums">
                    {parsedItems.length} link{parsedItems.length === 1 ? '' : 's'}
                  </span>
                </div>
              </div>
              <Textarea
                ref={rawTextareaRef}
                id="batch-urls"
                rows={8}
                value={rawText}
                onChange={(e) => setRawText(e.target.value)}
                onPaste={(ev) => {
                  const plain = ev.clipboardData.getData('text/plain') || '';
                  const html = ev.clipboardData.getData('text/html') || '';
                  const htmlUrls = html ? extractUrlsFromText('', html) : [];
                  if (htmlUrls.length > 0) {
                    const plainUrls = new Set(extractUrlsFromText(plain));
                    const extra = htmlUrls.filter((u) => !plainUrls.has(u));
                    if (extra.length > 0) {
                      ev.preventDefault();
                      const combined = Array.from(
                        new Set([...extractUrlsFromText(plain), ...htmlUrls]),
                      );
                      setRawText((prev) =>
                        prev.trim()
                          ? `${prev.trimEnd()}\n${combined.join('\n')}`
                          : combined.join('\n'),
                      );
                    }
                  }
                }}
                placeholder={'https://example.com/part1.zip\nhttps://example.com/part2.zip'}
                className="border-border bg-input/60 placeholder:text-muted-foreground/70 focus-visible:border-foreground/30 min-h-0 w-full rounded-xl border px-3 py-2.5 font-mono text-xs shadow-none focus-visible:ring-0"
              />
            </div>

            <div className="border-border flex items-center justify-end gap-1.5 border-t pt-3">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-muted-foreground hover:text-foreground h-8 px-2.5 text-xs"
                onClick={() => onOpenChange(false)}
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                className="h-8 bg-white px-3.5 text-xs font-semibold text-[#121212] hover:bg-zinc-200"
                onClick={handleEnterListView}
                disabled={parsedItems.length === 0}
              >
                Review {parsedItems.length || ''} link{parsedItems.length === 1 ? '' : 's'}
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

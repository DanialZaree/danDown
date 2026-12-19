'use client';

import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import { save } from '@tauri-apps/plugin-dialog';
import { AnimatePresence, motion } from 'framer-motion';
import {
  DownloadIcon,
  FileDown,
  Layers,
  ListPlus,
  Pause,
  Play,
  Search,
  SlidersHorizontal,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

import { BatchImportDialog } from '@/components/batch-import-dialog';
import DownloadBar from '@/components/download-bar';
import { EmptyDownloadsIntro, type EmptyDownloadsVariant } from '@/components/empty-download-intro';
import { QueueSettingsDialog } from '@/components/queue-settings-dialog';
import { StatusFooter } from '@/components/status-footer';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { getAppSettings, syncSettingsToBridge } from '@/lib/app-settings';
import { assignDownloadsToQueue, updateQueue } from '@/lib/queues';
import { labelForMime } from '@/utils/mime-utils';

import { useDownloads } from '../components/download-context';
import DownloadItem from '../components/download-item';
import DownloadSettingSheet from '../components/download-setting/download-setting-sheet';
import { Status } from '../components/types';

type StatusFilter = 'all' | 'active' | 'paused' | 'completed' | 'failed';
type SortKey = 'recent' | 'name' | 'size' | 'progress';

const statusRank = (s: Status) => {
  switch (s) {
    case Status.Downloading:
    case Status.Writing:
    case Status.Trying:
      return 0;
    case Status.Queued:
      return 1;
    default:
      return 2;
  }
};

function matchesStatusFilter(s: Status, filter: StatusFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'active') {
    return (
      s === Status.Downloading || s === Status.Queued || s === Status.Trying || s === Status.Writing
    );
  }
  if (filter === 'paused') return s === Status.Paused;
  if (filter === 'completed') return s === Status.Completed;
  return s === Status.Failed;
}

export default function Page() {
  const {
    filteredDownloads,
    isLoading,
    removeDownload,
    queues,
    selectedQueueId,
    selectedMimeType,
    setSelectedMimeType,
    setSelectedQueueId,
  } = useDownloads();
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [queueBatchOpen, setQueueBatchOpen] = useState(false);
  const [queueSettingsOpen, setQueueSettingsOpen] = useState(false);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [url, setUrl] = useState('');

  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [sortBy, setSortBy] = useState<SortKey>('recent');
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [bulkQueueTarget, setBulkQueueTarget] = useState('');

  const lastSelectedIdRef = useRef<number | null>(null);
  const prevStatus = useRef<Map<number, Status>>(new Map());
  const [justPromotedId, setJustPromotedId] = useState<number | null>(null);

  useEffect(() => {
    void syncSettingsToBridge(getAppSettings());
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) {
      return undefined;
    }
    const unlisten = listen<string>('error', (ev) => {
      toast.error('Error', { description: ev.payload });
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) {
      return undefined;
    }
    let cancelled = false;
    const unlistenPromise = getCurrentWebview().onDragDropEvent(async (event) => {
      if (cancelled) {
        return;
      }
      if (event.payload.type === 'enter' || event.payload.type === 'over') {
        setIsDraggingFiles(true);
      } else if (event.payload.type === 'leave') {
        setIsDraggingFiles(false);
      } else if (event.payload.type === 'drop') {
        setIsDraggingFiles(false);
        const paths = event.payload.paths;
        if (paths.length === 0) {
          return;
        }
        try {
          const count = await invoke<number>('import_dropped_files', { paths });
          if (count > 0) {
            toast.success(`Imported ${count} download${count === 1 ? '' : 's'} from dropped file`);
          } else {
            toast.info('Drop a .torrent file or .txt URL list to import downloads');
          }
        } catch (err) {
          toast.error('Failed to import dropped file', { description: String(err) });
        }
      }
    });

    return () => {
      cancelled = true;
      unlistenPromise.then((fn) => fn());
    };
  }, []);

  useEffect(() => {
    for (const d of filteredDownloads) {
      const prev = prevStatus.current.get(d.id);
      if (prev && prev !== Status.Downloading && d.status === Status.Downloading) {
        setJustPromotedId(d.id);
        setTimeout(() => {
          setJustPromotedId((x) => (x === d.id ? null : x));
        }, 1200);
      }
    }
    for (const d of filteredDownloads) {
      prevStatus.current.set(d.id, d.status);
    }
  }, [filteredDownloads]);

  useEffect(() => {
    const validIds = new Set(filteredDownloads.map((d) => d.id));
    setSelectedIds((prev) => {
      const next = new Set(Array.from(prev).filter((id) => validIds.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [filteredDownloads]);

  const activeQueue = useMemo(
    () => (selectedQueueId ? (queues.find((q) => q.id === selectedQueueId) ?? null) : null),
    [queues, selectedQueueId],
  );

  const ordered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const visible = filteredDownloads.filter((d) => {
      if (!matchesStatusFilter(d.status, statusFilter)) return false;
      if (!q) return true;
      return (
        d.file_name.toLowerCase().includes(q) ||
        d.url.toLowerCase().includes(q) ||
        d.extension.toLowerCase().includes(q)
      );
    });

    if (activeQueue && sortBy === 'recent') {
      return visible;
    }

    return [...visible].sort((a, b) => {
      if (sortBy === 'name') {
        return a.file_name.localeCompare(b.file_name);
      }
      if (sortBy === 'size') {
        const sizeA = a.total_bytes || a.downloaded_bytes;
        const sizeB = b.total_bytes || b.downloaded_bytes;
        return sizeB - sizeA;
      }
      if (sortBy === 'progress') {
        const pctA =
          a.status === Status.Completed
            ? 1
            : a.total_bytes > 0
              ? a.downloaded_bytes / a.total_bytes
              : 0;
        const pctB =
          b.status === Status.Completed
            ? 1
            : b.total_bytes > 0
              ? b.downloaded_bytes / b.total_bytes
              : 0;
        return pctB - pctA;
      }

      const rA = statusRank(a.status);
      const rB = statusRank(b.status);
      if (rA !== rB) return rA - rB;
      if (a.status === Status.Downloading && b.status === Status.Downloading) {
        return new Date(b.modified_at).getTime() - new Date(a.modified_at).getTime();
      }
      return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
    });
  }, [activeQueue, filteredDownloads, searchQuery, sortBy, statusFilter]);

  const stats = useMemo(() => {
    let active = 0;
    let paused = 0;
    let completed = 0;
    let failed = 0;
    for (const d of filteredDownloads) {
      if (
        d.status === Status.Downloading ||
        d.status === Status.Queued ||
        d.status === Status.Trying ||
        d.status === Status.Writing
      ) {
        active += 1;
      } else if (d.status === Status.Paused) {
        paused += 1;
      } else if (d.status === Status.Completed) {
        completed += 1;
      } else if (d.status === Status.Failed) {
        failed += 1;
      }
    }
    return { active, paused, completed, failed };
  }, [filteredDownloads]);

  const filterTabs = useMemo(() => {
    const items: { key: StatusFilter; label: string; count?: number }[] = [
      { key: 'all', label: 'All', count: filteredDownloads.length },
      { key: 'active', label: 'Active', count: stats.active },
      { key: 'paused', label: 'Paused', count: stats.paused },
      { key: 'completed', label: 'Done', count: stats.completed },
    ];
    if (stats.failed > 0 || statusFilter === 'failed') {
      items.push({ key: 'failed', label: 'Failed', count: stats.failed });
    }
    return items;
  }, [
    filteredDownloads.length,
    stats.active,
    stats.paused,
    stats.completed,
    stats.failed,
    statusFilter,
  ]);

  const handleToggleSelect = (id: number, shiftKey: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (shiftKey && lastSelectedIdRef.current !== null) {
        const ids = ordered.map((d) => d.id);
        const startIdx = ids.indexOf(lastSelectedIdRef.current);
        const endIdx = ids.indexOf(id);
        if (startIdx !== -1 && endIdx !== -1) {
          const [lo, hi] = startIdx < endIdx ? [startIdx, endIdx] : [endIdx, startIdx];
          for (let i = lo; i <= hi; i += 1) next.add(ids[i]);
          lastSelectedIdRef.current = id;
          return next;
        }
      }
      if (next.has(id)) next.delete(id);
      else next.add(id);
      lastSelectedIdRef.current = id;
      return next;
    });
  };

  const handlePauseAll = async () => {
    const targets = ordered.filter(
      (d) =>
        d.status === Status.Downloading || d.status === Status.Queued || d.status === Status.Trying,
    );
    await Promise.all(targets.map((d) => invoke('pause_download', { id: d.id })));
  };

  const handleResumeAll = async () => {
    const targets = ordered.filter((d) => d.status === Status.Paused || d.status === Status.Failed);
    await Promise.all(targets.map((d) => invoke('resume_download', { id: d.id })));
  };

  const handleClearCompleted = async () => {
    const targets = ordered.filter((d) => d.status === Status.Completed);
    await Promise.all(targets.map((d) => removeDownload(d.id, false)));
    if (targets.length > 0) {
      toast.success(`Cleared ${targets.length} completed item${targets.length === 1 ? '' : 's'}`);
    }
  };

  const selectedItems = useMemo(
    () => ordered.filter((d) => selectedIds.has(d.id)),
    [ordered, selectedIds],
  );

  const handleBulkExportUrls = async () => {
    const urlsText = selectedItems.map((d) => d.url).join('\n');
    try {
      const path = await save({
        defaultPath: 'downloads-urls.txt',
        filters: [{ name: 'URL List', extensions: ['txt'] }],
      });
      if (path) {
        await navigator.clipboard.writeText(urlsText);
        toast.success(`Copied ${selectedItems.length} URLs (save path picked: ${path})`);
      }
    } catch {
      await navigator.clipboard.writeText(urlsText).catch(() => {});
      toast.success(`Copied ${selectedItems.length} URLs to clipboard`);
    }
  };

  const handleToggleQueueRunning = () => {
    if (!activeQueue) return;
    const nextRunning = !activeQueue.running;
    updateQueue(activeQueue.id, { running: nextRunning });
    if (!nextRunning) {
      for (const d of filteredDownloads) {
        if (
          d.status === Status.Downloading ||
          d.status === Status.Queued ||
          d.status === Status.Trying
        ) {
          void invoke('pause_download', { id: d.id }).catch(() => {});
        }
      }
    }
  };

  const handlePasteFromClipboard = async () => {
    try {
      const clip = (await navigator.clipboard.readText()).trim();
      if (clip) {
        setUrl(clip);
        toast.success('Pasted link from clipboard');
        return;
      }
      toast.info('Clipboard is empty — paste a URL in the bar above');
    } catch {
      toast.info('Click the URL bar above and press Ctrl+V to paste a link');
    }
  };

  const emptyVariant: EmptyDownloadsVariant = (() => {
    const q = searchQuery.trim();
    if (q) {
      return { kind: 'search', query: q, hasStatusFilter: statusFilter !== 'all' };
    }
    if (statusFilter !== 'all' && filteredDownloads.length > 0) {
      return { kind: 'status', status: statusFilter };
    }
    if (activeQueue) {
      return { kind: 'queue', queueName: activeQueue.name };
    }
    if (selectedMimeType) {
      return { kind: 'category', categoryLabel: labelForMime(selectedMimeType) };
    }
    return { kind: 'fresh' };
  })();

  if (isLoading) {
    return (
      <div className="mx-auto max-w-4xl px-5 py-4">
        <div className="flex h-64 items-center justify-center">
          <div className="text-center">
            <DownloadIcon className="text-muted-foreground mx-auto mb-2 h-6 w-6 animate-pulse" />
            <p className="text-muted-foreground text-xs">Loading downloads…</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-full w-full min-w-0 flex-col">
      <div className="relative mx-auto w-full max-w-4xl min-w-0 flex-1 space-y-3 px-6 py-5">
        {isDraggingFiles && (
          <div className="bg-background/85 fixed inset-0 z-50 flex flex-col items-center justify-center gap-3 backdrop-blur-sm">
            <div className="border-primary/60 bg-card flex flex-col items-center gap-2 rounded-xl border-2 border-dashed px-10 py-8 shadow-lg">
              <Upload className="text-primary h-10 w-10" />
              <p className="text-base font-semibold">Drop .torrent or .txt URL list</p>
              <p className="text-muted-foreground text-xs">
                danDown will automatically queue all links and torrents
              </p>
            </div>
          </div>
        )}

        <div className="bg-background/95 sticky top-0 z-20 space-y-2.5 pb-1 backdrop-blur-sm">
          <DownloadBar
            setUrl={setUrl}
            url={url}
            setIsModalOpen={setIsModalOpen}
            selectedQueueId={selectedQueueId}
          />

          {(filteredDownloads.length > 0 || activeQueue) && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Tabs
                value={statusFilter}
                onValueChange={(v) => setStatusFilter(v as StatusFilter)}
                className="gap-0"
              >
                <TabsList className="bg-card border-border inline-flex h-7 items-center gap-0.5 rounded-lg border p-0.5">
                  {filterTabs.map(({ key, label, count }) => (
                    <TabsTrigger
                      key={key}
                      value={key}
                      className="text-muted-foreground hover:text-foreground inline-flex h-6 flex-none items-center gap-1 rounded-md border-0 px-2 py-0 text-[11px] font-medium shadow-none transition-colors focus-visible:ring-0 data-[state=active]:bg-white data-[state=active]:text-black data-[state=active]:shadow-xs dark:data-[state=active]:border-transparent dark:data-[state=active]:bg-white dark:data-[state=active]:text-black"
                    >
                      <span>{label}</span>
                      {count !== undefined && count > 0 && (
                        <span className="text-[10px] tabular-nums opacity-70">{count}</span>
                      )}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>

              <div className="flex flex-wrap items-center gap-1.5">
                <div className="relative w-40 sm:w-48">
                  <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2" />
                  <Input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Filter downloads…"
                    className="bg-card border-border h-7 pr-7 pl-8 text-xs"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery('')}
                      className="text-muted-foreground hover:text-foreground absolute top-1/2 right-2 -translate-y-1/2"
                      aria-label="Clear search"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>

                <Select value={sortBy} onValueChange={(v) => setSortBy(v as SortKey)}>
                  <SelectTrigger
                    aria-label="Sort downloads"
                    className="bg-card border-border !h-7 w-[114px] px-2.5 text-xs"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent align="end" className="text-xs">
                    <SelectItem value="recent" className="text-xs">
                      {activeQueue ? 'Queue order' : 'Recent'}
                    </SelectItem>
                    <SelectItem value="name" className="text-xs">
                      Name
                    </SelectItem>
                    <SelectItem value="size" className="text-xs">
                      Size
                    </SelectItem>
                    <SelectItem value="progress" className="text-xs">
                      Progress
                    </SelectItem>
                  </SelectContent>
                </Select>

                {stats.active > 0 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="text-muted-foreground hover:text-foreground h-7 px-2 text-xs"
                    onClick={handlePauseAll}
                    title="Pause all active downloads"
                  >
                    <Pause className="mr-1 h-3 w-3" />
                    Pause all
                  </Button>
                )}
                {stats.paused > 0 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="text-muted-foreground hover:text-foreground h-7 px-2 text-xs"
                    onClick={handleResumeAll}
                    title="Resume all paused downloads"
                  >
                    <Play className="mr-1 h-3 w-3" />
                    Resume all
                  </Button>
                )}
                {stats.completed > 0 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="text-muted-foreground hover:text-foreground h-7 px-2 text-xs"
                    onClick={handleClearCompleted}
                    title="Remove completed items from list"
                  >
                    <Trash2 className="mr-1 h-3 w-3" />
                    Clear done
                  </Button>
                )}
              </div>
            </div>
          )}
        </div>

        {activeQueue && (
          <div className="bg-card border-border flex flex-wrap items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs">
            <div className="flex min-w-0 items-center gap-2.5">
              <div className="text-muted-foreground grid h-7 w-7 shrink-0 place-items-center rounded-lg border border-white/[0.06] bg-white/[0.03]">
                <Layers className="h-3.5 w-3.5" />
              </div>
              <span className="text-foreground truncate text-[13px] leading-none font-semibold">
                {activeQueue.name}
              </span>
              <span className="text-muted-foreground border-border bg-background inline-flex h-5 shrink-0 items-center rounded-md border px-1.5 text-[11px] leading-none tabular-nums">
                {activeQueue.maxConcurrent} concurrent
              </span>
              {activeQueue.scheduleEnabled && (
                <span className="text-muted-foreground border-border bg-background inline-flex h-5 shrink-0 items-center rounded-md border px-1.5 text-[11px] leading-none tabular-nums">
                  {activeQueue.startTime}–{activeQueue.stopTime}
                </span>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 gap-1.5 px-2.5 text-xs"
                onClick={() => setQueueBatchOpen(true)}
              >
                <ListPlus className="h-3.5 w-3.5" />
                Add links
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 gap-1.5 px-2.5 text-xs"
                onClick={() => setQueueSettingsOpen(true)}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                Settings
              </Button>
              <Button
                type="button"
                size="sm"
                variant={activeQueue.running ? 'outline' : 'default'}
                className={`h-7 gap-1.5 px-3 text-xs ${
                  activeQueue.running ? '' : 'bg-white text-black hover:bg-zinc-200'
                }`}
                onClick={handleToggleQueueRunning}
              >
                {activeQueue.running ? (
                  <>
                    <Pause className="h-3.5 w-3.5" />
                    Stop
                  </>
                ) : (
                  <>
                    <Play className="h-3.5 w-3.5" />
                    Start
                  </>
                )}
              </Button>
            </div>
          </div>
        )}

        {selectedIds.size > 0 && (
          <div className="border-border bg-card flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs">
            <div className="flex items-center gap-2">
              <span className="font-medium tabular-nums">{selectedIds.size} selected</span>
              <Button
                type="button"
                variant="link"
                size="sm"
                onClick={() => setSelectedIds(new Set(ordered.map((d) => d.id)))}
                className="text-muted-foreground hover:text-foreground h-auto p-0 text-[11px] font-normal"
              >
                Select all ({ordered.length})
              </Button>
              <Button
                type="button"
                variant="link"
                size="sm"
                onClick={() => setSelectedIds(new Set())}
                className="text-muted-foreground hover:text-foreground h-auto p-0 text-[11px] font-normal"
              >
                Clear
              </Button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-xs"
                onClick={() => {
                  for (const item of selectedItems) {
                    if (item.status === Status.Paused || item.status === Status.Failed) {
                      void invoke('resume_download', { id: item.id });
                    }
                  }
                }}
              >
                <Play className="mr-1 h-3 w-3" /> Resume
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-xs"
                onClick={() => {
                  for (const item of selectedItems) {
                    if (item.status === Status.Downloading || item.status === Status.Queued) {
                      void invoke('pause_download', { id: item.id });
                    }
                  }
                }}
              >
                <Pause className="mr-1 h-3 w-3" /> Pause
              </Button>
              {queues.length > 0 && (
                <Select
                  value={bulkQueueTarget}
                  onValueChange={(qid) => {
                    if (!qid) return;
                    assignDownloadsToQueue(qid, Array.from(selectedIds));
                    toast.success(`Added ${selectedIds.size} item(s) to queue`);
                    setBulkQueueTarget('');
                  }}
                >
                  <SelectTrigger
                    aria-label="Move selected to queue"
                    className="bg-input border-border !h-7 w-36 px-2 text-xs"
                  >
                    <SelectValue placeholder="Move to queue…" />
                  </SelectTrigger>
                  <SelectContent className="text-xs">
                    {queues.map((q) => (
                      <SelectItem key={q.id} value={q.id} className="text-xs">
                        {q.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-xs"
                onClick={handleBulkExportUrls}
              >
                <FileDown className="mr-1 h-3 w-3" /> Copy URLs
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 px-2 text-xs text-red-400 hover:bg-red-500/10 hover:text-red-300"
                onClick={async () => {
                  const targets = selectedItems.filter(
                    (d) => d.status !== Status.Downloading && d.status !== Status.Writing,
                  );
                  await Promise.all(targets.map((d) => removeDownload(d.id, false)));
                  setSelectedIds(new Set());
                }}
              >
                <Trash2 className="mr-1 h-3 w-3" /> Remove
              </Button>
            </div>
          </div>
        )}

        {ordered.length === 0 ? (
          <EmptyDownloadsIntro
            variant={emptyVariant}
            onPasteUrl={() => void handlePasteFromClipboard()}
            onOpenBatchImport={() => setQueueBatchOpen(true)}
            onOpenQueueSettings={() => setQueueSettingsOpen(true)}
            onClearSearch={() => setSearchQuery('')}
            onResetFilters={() => {
              setSearchQuery('');
              setStatusFilter('all');
            }}
            onShowAll={() => {
              setSearchQuery('');
              setStatusFilter('all');
              setSelectedMimeType(null);
              setSelectedQueueId(null);
            }}
          />
        ) : (
          <div className="flex flex-col gap-2">
            <AnimatePresence initial={false}>
              {ordered.map((item, idx) => {
                const highlighted = justPromotedId === item.id;
                const inQueueOrder = Boolean(activeQueue && sortBy === 'recent');
                return (
                  <motion.div
                    key={item.id}
                    layout
                    initial={highlighted ? { opacity: 0, y: 12 } : false}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -6 }}
                    transition={{
                      duration: 0.18,
                      ease: 'easeOut',
                    }}
                    className={highlighted ? 'rounded-xl ring-2 ring-blue-500/40' : ''}
                  >
                    <DownloadItem
                      download={item}
                      selected={selectedIds.has(item.id)}
                      selectionMode={selectedIds.size > 0}
                      onToggleSelect={handleToggleSelect}
                      queueId={inQueueOrder ? activeQueue?.id : null}
                      canMoveUp={inQueueOrder && idx > 0}
                      canMoveDown={inQueueOrder && idx < ordered.length - 1}
                    />
                  </motion.div>
                );
              })}
            </AnimatePresence>
          </div>
        )}

        <DownloadSettingSheet
          setUrl={setUrl}
          url={url}
          open={isModalOpen}
          onOpenChange={setIsModalOpen}
        />

        <BatchImportDialog
          open={queueBatchOpen}
          onOpenChange={setQueueBatchOpen}
          defaultQueueId={selectedQueueId}
        />

        <QueueSettingsDialog
          open={queueSettingsOpen}
          onOpenChange={setQueueSettingsOpen}
          queue={activeQueue}
        />
      </div>

      <StatusFooter />
    </div>
  );
}

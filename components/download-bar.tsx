'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open } from '@tauri-apps/plugin-dialog';
import {
  DownloadIcon,
  FileUp,
  Film,
  Link2,
  ListPlus,
  ListVideo,
  SlidersHorizontal,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  extractUrlsFromText,
  getAppSettings,
  isPurePlaylistUrl,
  isSupportedVideoSiteUrl,
} from '@/lib/app-settings';
import { assignDownloadsToQueue } from '@/lib/queues';
import { cn } from '@/lib/utils';
import { urlFormSchema } from '@/lib/validation';

import { BatchImportDialog } from './batch-import-dialog';
import { useDownloads } from './download-context';
import { Form, FormControl, FormField, FormItem } from './ui/form';
import { Loading } from './ui/loading';
import { VideoQualityDialog } from './video-quality-dialog';

import type { DownloadType } from './types';
import type React from 'react';
import type { z } from 'zod';

interface DownloadBarProps {
  setIsModalOpen: (open: boolean) => void;
  url: string;
  setUrl: (url: string) => void;
  selectedQueueId?: string | null;
}

type UrlFormData = z.infer<typeof urlFormSchema>;

export default function DownloadBar({
  setIsModalOpen,
  setUrl,
  url,
  selectedQueueId,
}: DownloadBarProps) {
  const { queues } = useDownloads();
  const [isLoading, setIsLoading] = useState(false);
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchInitialText, setBatchInitialText] = useState<string | undefined>(undefined);
  const [videoDialogOpen, setVideoDialogOpen] = useState(false);
  const [videoProbeUrl, setVideoProbeUrl] = useState('');

  const form = useForm<UrlFormData>({
    resolver: zodResolver(urlFormSchema),
    defaultValues: { url },
    mode: 'onChange',
  });

  useEffect(() => {
    if (form.getValues('url') !== url) {
      form.setValue('url', url, { shouldValidate: false });
    }
  }, [form, url]);

  useEffect(() => {
    if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) {
      return undefined;
    }
    const unlisten = listen<string>('open_video_dialog', (ev) => {
      const target = String(ev.payload || '').trim();
      if (!target) return;
      setVideoProbeUrl(target);
      setVideoDialogOpen(true);
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  useEffect(() => {
    const handleGlobalPaste = (ev: ClipboardEvent) => {
      if (batchOpen) return;
      const active = document.activeElement as HTMLElement | null;
      if (
        active &&
        (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)
      ) {
        return;
      }

      const plain = ev.clipboardData?.getData('text/plain') || '';
      const html = ev.clipboardData?.getData('text/html') || '';
      const urls = extractUrlsFromText(plain, html);
      if (urls.length >= 2) {
        ev.preventDefault();
        setBatchInitialText(urls.join('\n'));
        setBatchOpen(true);
      } else if (urls.length === 1) {
        ev.preventDefault();
        setUrl(urls[0]);
        form.setValue('url', urls[0], { shouldValidate: true });
        toast.info('Extracted download link — press Add or Enter to start');
      }
    };

    window.addEventListener('paste', handleGlobalPaste);
    return () => window.removeEventListener('paste', handleGlobalPaste);
  }, [batchOpen, form, setUrl]);

  const urlError = form.formState.errors.url;
  const hasUrl = url.trim().length > 0;

  const startDirectDownload = useCallback(
    async (targetUrl: string) => {
      const defaults = getAppSettings();
      setIsLoading(true);
      try {
        const beforeList = selectedQueueId
          ? await invoke<DownloadType[]>('get_download_list').catch(() => [])
          : [];
        const beforeIds = new Set(beforeList.map((d) => d.id));

        await invoke('add_new_download', {
          url: targetUrl,
          options: {
            chunk_count: defaults.chunkCount,
            max_retries: defaults.maxRetries,
            backoff_factor: defaults.backoffFactor,
            timeout_secs: defaults.timeoutSecs,
            engine: defaults.defaultEngine,
            aria2_path: defaults.aria2Path || undefined,
            ...(defaults.defaultDownloadDir ? { file_path: defaults.defaultDownloadDir } : {}),
          },
        });
        if (selectedQueueId) {
          const afterList = await invoke<DownloadType[]>('get_download_list').catch(() => []);
          const newIds = afterList.filter((d) => !beforeIds.has(d.id)).map((d) => d.id);
          if (newIds.length > 0) assignDownloadsToQueue(selectedQueueId, newIds);
        }
        form.setValue('url', '');
        setUrl('');
      } catch (error) {
        toast.error(`${error}`);
      } finally {
        setIsLoading(false);
      }
    },
    [form, selectedQueueId, setUrl],
  );

  const handleSubmit = async (value: z.infer<typeof urlFormSchema>) => {
    const trimmed = value.url.trim();
    if (!trimmed) {
      return;
    }

    const multiUrls = extractUrlsFromText(trimmed);
    if (multiUrls.length >= 2) {
      form.setValue('url', '');
      setUrl('');
      setBatchInitialText(multiUrls.join('\n'));
      setBatchOpen(true);
      return;
    }

    if (isSupportedVideoSiteUrl(trimmed)) {
      setVideoProbeUrl(trimmed);
      setVideoDialogOpen(true);
      return;
    }

    await startDirectDownload(trimmed);
  };

  const handleImportFile = async () => {
    try {
      const selected = await open({
        directory: false,
        multiple: true,
        title: 'Import .torrent or URL list (.txt)',
        filters: [{ name: 'Torrents & URL Lists', extensions: ['torrent', 'txt', 'lst', 'urls'] }],
      });
      const paths = Array.isArray(selected) ? selected : selected ? [selected] : [];
      if (paths.length === 0) {
        return;
      }
      const count = await invoke<number>('import_dropped_files', { paths });
      if (count > 0) {
        toast.success(`Queued ${count} download${count === 1 ? '' : 's'}`);
      } else {
        toast.info('No downloadable links found in selected file');
      }
    } catch (err) {
      toast.error('Failed to import file', { description: String(err) });
    }
  };

  const handleUrlFieldChange = (ev: React.ChangeEvent<HTMLInputElement>) => {
    if (urlError) {
      form.clearErrors('url');
    }
    setUrl(ev.target.value);
    form.setValue('url', ev.target.value, { shouldValidate: false });
  };

  const handleInputPaste = (ev: React.ClipboardEvent<HTMLInputElement>) => {
    const pasted = ev.clipboardData.getData('text/plain') || '';
    const html = ev.clipboardData.getData('text/html') || '';
    const urls = extractUrlsFromText(pasted, html);
    if (urls.length >= 2) {
      ev.preventDefault();
      form.setValue('url', '');
      setUrl('');
      setBatchInitialText(urls.join('\n'));
      setBatchOpen(true);
    } else if (urls.length === 1 && pasted !== urls[0]) {
      ev.preventDefault();
      setUrl(urls[0]);
      form.setValue('url', urls[0], { shouldValidate: true });
      if (pasted.trim() !== urls[0]) {
        toast.info('Extracted link from pasted text');
      }
    }
  };

  const triggerUrlSubmit = () => {
    void form.handleSubmit(handleSubmit, (errors) => {
      const embedded = extractUrlsFromText(form.getValues('url'));
      if (embedded.length >= 2) {
        form.setValue('url', '');
        setUrl('');
        setBatchInitialText(embedded.join('\n'));
        setBatchOpen(true);
        return;
      }
      if (embedded.length === 1) {
        void handleSubmit({ url: embedded[0] });
        return;
      }
      if (errors.url?.message) {
        toast.error(errors.url.message);
      }
    })();
  };

  return (
    <>
      <BatchImportDialog
        open={batchOpen}
        onOpenChange={(next) => {
          setBatchOpen(next);
          if (!next) setBatchInitialText(undefined);
        }}
        initialText={batchInitialText}
        defaultQueueId={selectedQueueId}
      />

      <VideoQualityDialog
        open={videoDialogOpen}
        onOpenChange={setVideoDialogOpen}
        url={videoProbeUrl}
        queues={queues}
        selectedQueueId={selectedQueueId}
        onFallbackDirectDownload={startDirectDownload}
      />

      <div
        className={cn(
          'bg-card border-border flex h-10 items-center gap-1.5 rounded-lg border px-3 transition-colors focus-within:border-white/20',
          {
            'border-red-500/40 focus-within:border-red-500/60': urlError,
          },
        )}
      >
        <Link2 className="text-muted-foreground h-4 w-4 shrink-0" />

        <Form {...form}>
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <FormField
              control={form.control}
              name="url"
              render={({ field }) => (
                <FormItem className="min-w-0 flex-1">
                  <FormControl>
                    <Input
                      ref={field.ref}
                      name="dd_link_input_nourl"
                      type="text"
                      inputMode="url"
                      autoComplete="off"
                      aria-autocomplete="none"
                      placeholder="Paste URL or Ctrl+V a list of links…"
                      value={field.value}
                      onBlur={field.onBlur}
                      onChange={handleUrlFieldChange}
                      onPaste={handleInputPaste}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          triggerUrlSubmit();
                        }
                      }}
                      className="placeholder:text-muted-foreground/75 h-9 w-full border-none !bg-transparent px-1.5 text-[13px] shadow-none focus-visible:ring-0"
                    />
                  </FormControl>
                </FormItem>
              )}
            />
            {hasUrl && isSupportedVideoSiteUrl(url) && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 shrink-0 rounded-md px-2 text-xs"
                onClick={() => {
                  setVideoProbeUrl(url.trim());
                  setVideoDialogOpen(true);
                }}
                title={
                  isPurePlaylistUrl(url)
                    ? 'Select videos and quality from playlist (yt-dlp)'
                    : 'Choose video/audio quality (yt-dlp)'
                }
              >
                {isPurePlaylistUrl(url) ? (
                  <>
                    <ListVideo className="mr-1 h-3.5 w-3.5" />
                    Playlist
                  </>
                ) : (
                  <>
                    <Film className="mr-1 h-3.5 w-3.5" />
                    Video
                  </>
                )}
              </Button>
            )}
            {hasUrl && (
              <Button
                type="button"
                size="sm"
                disabled={isLoading}
                onClick={triggerUrlSubmit}
                className="h-7 shrink-0 rounded-md px-2.5 text-xs font-medium"
                title="Download now"
                aria-label="Download now"
              >
                {isLoading ? (
                  <Loading className="h-3.5 w-3.5" />
                ) : (
                  <>
                    <DownloadIcon className="mr-1 h-3.5 w-3.5" />
                    Add
                  </>
                )}
              </Button>
            )}
          </div>
        </Form>

        <div className="bg-border mx-0.5 h-4 w-px shrink-0" />

        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            type="button"
            onClick={handleImportFile}
            variant="ghost"
            className="text-muted-foreground hover:text-foreground h-7 w-7 p-0"
            title="Import .torrent or .txt URL list"
            aria-label="Import .torrent or .txt URL list"
          >
            <FileUp className="h-3.5 w-3.5" />
          </Button>

          <Button
            type="button"
            onClick={() => {
              setBatchInitialText(undefined);
              setBatchOpen(true);
            }}
            variant="ghost"
            className="text-muted-foreground hover:text-foreground h-7 w-7 p-0"
            title="Batch URL import"
            aria-label="Batch URL import"
          >
            <ListPlus className="h-3.5 w-3.5" />
          </Button>

          <Button
            type="button"
            onClick={() => setIsModalOpen(true)}
            variant="ghost"
            className="text-muted-foreground hover:text-foreground h-7 w-7 p-0"
            title="Advanced download options"
            aria-label="Advanced download options"
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
    </>
  );
}

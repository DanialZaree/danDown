'use client';

import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';

import { Power } from '@/components/icons';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  getAppSettings,
  saveAppSettings,
  subscribeAppSettings,
  syncSettingsToBridge,
  type AppSettings,
  type PostDownloadAction,
} from '@/lib/app-settings';

import { POST_ACTION_TRIGGER_EVENT, useDownloads } from './download-context';
import { Status } from './types';

function fmtSpeedKB(kbps: number): string {
  if (kbps <= 0) return '0 KB/s';
  if (kbps >= 1000) return `${(kbps / 1000).toFixed(1)} MB/s`;
  return `${Math.round(kbps)} KB/s`;
}

export function StatusFooter() {
  const { downloads } = useDownloads();
  const [settings, setSettings] = useState<AppSettings>(getAppSettings);
  const [totalSpeedKB, setTotalSpeedKB] = useState(0);

  const speedsRef = useRef<Map<number, number>>(new Map());
  const hadActiveRef = useRef(false);
  const pendingActionTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const refresh = () => {
      setSettings(getAppSettings());
    };
    refresh();
    return subscribeAppSettings(refresh);
  }, []);

  const activeDownloads = useMemo(
    () =>
      downloads.filter(
        (d) =>
          d.status === Status.Downloading ||
          d.status === Status.Queued ||
          d.status === Status.Trying ||
          d.status === Status.Writing,
      ),
    [downloads],
  );

  const activeIdsKey = useMemo(
    () =>
      activeDownloads
        .map((d) => d.id)
        .sort((a, b) => a - b)
        .join(','),
    [activeDownloads],
  );

  useEffect(() => {
    const ids = activeIdsKey ? activeIdsKey.split(',').map(Number) : [];
    const activeSet = new Set(ids);
    for (const k of Array.from(speedsRef.current.keys())) {
      if (!activeSet.has(k)) speedsRef.current.delete(k);
    }

    const recompute = () => {
      let sum = 0;
      for (const v of speedsRef.current.values()) sum += v;
      setTotalSpeedKB(sum);
    };
    recompute();

    if (ids.length === 0) return undefined;

    const unlisteners = ids.map((id) =>
      listen<{ speed: number }>(`speed_and_remaining_${id}`, (ev) => {
        speedsRef.current.set(id, Math.max(0, ev.payload?.speed ?? 0));
        recompute();
      }),
    );

    return () => {
      for (const p of unlisteners) {
        void p.then((fn) => fn());
      }
    };
  }, [activeIdsKey]);

  const runPostAction = useCallback((action: PostDownloadAction, source: string) => {
    if (action === 'none') return;
    if (action === 'notify') {
      toast.success(`${source} completed`);
      return;
    }

    if (pendingActionTimerRef.current) {
      clearTimeout(pendingActionTimerRef.current);
      pendingActionTimerRef.current = null;
    }

    const verb =
      action === 'quit' ? 'Quitting danDown' : action === 'sleep' ? 'Sleeping PC' : 'Shutting down';
    const toastId = toast.warning(`${verb} in 15s`, {
      description: `${source} finished all active downloads.`,
      duration: 15_000,
      action: {
        label: 'Cancel',
        onClick: () => {
          if (pendingActionTimerRef.current) {
            clearTimeout(pendingActionTimerRef.current);
            pendingActionTimerRef.current = null;
          }
          toast.info('Post-download action cancelled');
        },
      },
    });

    pendingActionTimerRef.current = setTimeout(() => {
      pendingActionTimerRef.current = null;
      toast.dismiss(toastId);
      void invoke('execute_post_download_action', { action }).catch((err) => {
        toast.error(`Failed to run ${action}`, { description: String(err) });
      });
    }, 15_000);
  }, []);

  useEffect(() => {
    const onQueuePostAction = (ev: Event) => {
      const detail = (ev as CustomEvent<{ action: PostDownloadAction; source: string }>).detail;
      if (detail) runPostAction(detail.action, detail.source);
    };
    window.addEventListener(POST_ACTION_TRIGGER_EVENT, onQueuePostAction);
    return () => window.removeEventListener(POST_ACTION_TRIGGER_EVENT, onQueuePostAction);
  }, [runPostAction]);

  useEffect(() => {
    if (activeDownloads.length > 0) {
      hadActiveRef.current = true;
      return;
    }
    if (hadActiveRef.current) {
      hadActiveRef.current = false;
      if (settings.postDownloadAction !== 'none') {
        runPostAction(settings.postDownloadAction, 'All active downloads');
      }
    }
  }, [activeDownloads.length, runPostAction, settings.postDownloadAction]);

  const applySettingsPatch = (patch: Partial<AppSettings>) => {
    const next = { ...getAppSettings(), ...patch };
    saveAppSettings(next);
    setSettings(next);
    void syncSettingsToBridge(next);
  };

  return (
    <footer className="border-border bg-background/95 sticky bottom-0 z-20 flex h-9 shrink-0 items-center justify-between gap-3 border-t px-6 text-xs backdrop-blur-sm">
      <div className="text-muted-foreground flex items-center gap-2 tabular-nums">
        <span
          className={`h-1.5 w-1.5 rounded-full ${
            activeDownloads.length > 0 ? 'bg-blue-500' : 'bg-zinc-600'
          }`}
        />
        <span>
          {activeDownloads.length > 0
            ? `${activeDownloads.length} active · ${fmtSpeedKB(totalSpeedKB)}`
            : 'Idle'}
        </span>
      </div>

      <div className="flex items-center gap-2">
        <div className="flex items-center gap-1">
          <Power className="text-muted-foreground h-3 w-3 shrink-0" />
          <span className="text-muted-foreground hidden text-[11px] sm:inline">When done</span>
          <Select
            value={settings.postDownloadAction}
            onValueChange={(v) =>
              applySettingsPatch({ postDownloadAction: v as PostDownloadAction })
            }
          >
            <SelectTrigger
              aria-label="Action when all downloads complete"
              className="hover:bg-accent !h-6 w-[108px] border-none bg-transparent px-1.5 text-[11px] shadow-none focus-visible:ring-0"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end" className="text-xs">
              <SelectItem value="none" className="text-xs">
                Do nothing
              </SelectItem>
              <SelectItem value="notify" className="text-xs">
                Notify
              </SelectItem>
              <SelectItem value="quit" className="text-xs">
                Quit app
              </SelectItem>
              <SelectItem value="sleep" className="text-xs">
                Sleep PC
              </SelectItem>
              <SelectItem value="shutdown" className="text-xs">
                Shut down PC
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>
    </footer>
  );
}

'use client';

import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { openUrl } from '@tauri-apps/plugin-opener';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';

import {
  ExternalLink,
  FileIcon,
  Layers,
  Pause,
  Play,
  Plus,
  Settings as SettingsIcon,
  Trash2,
  X,
} from '@/components/icons';
import { Button } from '@/components/ui/button';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { Input } from '@/components/ui/input';
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from '@/components/ui/sidebar';
import { getAppSettings } from '@/lib/app-settings';
import { createQueue, deleteQueue, updateQueue } from '@/lib/queues';
import { checkForAppUpdates, UPDATE_STATUS_EVENT, type UpdateCheckResult } from '@/lib/updater';
import { cn } from '@/lib/utils';
import { iconForMime, labelForMime, resolveEffectiveMime } from '@/utils/mime-utils';

import { CHROME_WEB_STORE_URL, FIREFOX_ADDONS_URL } from './app-context-menu';
import { useDownloads } from './download-context';
import { Status } from './types';

export default function AppSidebar() {
  const pathname = usePathname();
  const router = useRouter();
  const {
    downloads,
    queues,
    selectedMimeType,
    selectedQueueId,
    setSelectedMimeType,
    setSelectedQueueId,
  } = useDownloads();
  const [bridgeOnline, setBridgeOnline] = useState<boolean | null>(null);
  const [updateAvailableVersion, setUpdateAvailableVersion] = useState<string | null>(null);
  const [showExtBanner, setShowExtBanner] = useState(false);
  const [creatingQueue, setCreatingQueue] = useState(false);
  const [newQueueName, setNewQueueName] = useState('');
  const newQueueInputRef = useRef<HTMLInputElement | null>(null);

  const dismissExtBanner = () => {
    setShowExtBanner(false);
    try {
      window.localStorage.setItem('danDown_ext_install_dismissed_v1', '1');
    } catch {
      // ignore storage write errors
    }
    void fetch('http://127.0.0.1:17890/extension-banner/dismiss', { method: 'POST' }).catch(
      () => {},
    );
  };

  useEffect(() => {
    let active = true;
    const checkBridge = () => {
      fetch('http://127.0.0.1:17890/ping')
        .then((res) => {
          if (active) setBridgeOnline(res.ok);
          if (!res.ok || !active) return;

          let locallyDismissed = false;
          try {
            locallyDismissed = Boolean(
              window.localStorage.getItem('danDown_ext_install_dismissed_v1'),
            );
          } catch {
            // ignore storage read errors
          }
          if (locallyDismissed) {
            setShowExtBanner(false);
            return;
          }

          return fetch('http://127.0.0.1:17890/extension-status')
            .then((statusRes) => (statusRes.ok ? statusRes.json() : null))
            .then(
              (
                status: { connected?: boolean; installed?: boolean; dismissed?: boolean } | null,
              ) => {
                if (!active || !status) return;
                if (status.dismissed) {
                  try {
                    window.localStorage.setItem('danDown_ext_install_dismissed_v1', '1');
                  } catch {
                    // ignore
                  }
                  setShowExtBanner(false);
                } else if (status.connected || status.installed) {
                  setShowExtBanner(false);
                } else {
                  setShowExtBanner(true);
                }
              },
            )
            .catch(() => {});
        })
        .catch(() => {
          if (active) setBridgeOnline(false);
        });
    };
    checkBridge();
    const timer = setInterval(checkBridge, 10_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    let active = true;
    if (getAppSettings().autoCheckUpdates) {
      checkForAppUpdates()
        .then((res) => {
          if (active) {
            setUpdateAvailableVersion(res.hasUpdate ? res.latestVersion : null);
          }
        })
        .catch(() => {});
    }

    const onUpdateStatus = (ev: Event) => {
      const detail = (ev as CustomEvent<UpdateCheckResult>).detail;
      if (detail) {
        setUpdateAvailableVersion(detail.hasUpdate ? detail.latestVersion : null);
      }
    };

    window.addEventListener(UPDATE_STATUS_EVENT, onUpdateStatus);
    return () => {
      active = false;
      window.removeEventListener(UPDATE_STATUS_EVENT, onUpdateStatus);
    };
  }, []);

  useEffect(() => {
    if (pathname === '/' || typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) {
      return undefined;
    }
    const unlisten = listen<string>('open_video_dialog', (ev) => {
      const target = String(ev.payload || '').trim();
      if (!target) return;
      try {
        window.sessionStorage.setItem('danDown_pending_video_dialog_url', target);
      } catch {
        // ignore storage errors
      }
      router.push('/');
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, [pathname, router]);

  useEffect(() => {
    if (creatingQueue) {
      newQueueInputRef.current?.focus();
    }
  }, [creatingQueue]);

  const existingDownloadIds = useMemo(() => new Set(downloads.map((d) => d.id)), [downloads]);

  const mimeCounts = downloads.reduce(
    (acc, d) => {
      const mime = resolveEffectiveMime(d.content_type, d.file_name, d.extension);
      acc[mime] = (acc[mime] || 0) + 1;
      return acc;
    },
    {} as Record<string, number>,
  );

  const grouped = Object.entries(mimeCounts).reduce(
    (acc, [mime, count]) => {
      const label = labelForMime(mime);
      if (!acc[label]) acc[label] = { count: 0, mimeTypes: [] as string[] };
      acc[label].count += count;
      acc[label].mimeTypes.push(mime);
      return acc;
    },
    {} as Record<string, { count: number; mimeTypes: string[] }>,
  );

  const categories = Object.entries(grouped).sort((a, b) => {
    if (b[1].count !== a[1].count) return b[1].count - a[1].count;
    return a[0].localeCompare(b[0]);
  });

  const total = downloads.length;
  const isFiltered = selectedMimeType !== null || selectedQueueId !== null;

  const goHomeThen = (fn?: () => void) => {
    if (pathname !== '/') router.push('/');
    fn?.();
  };

  const commitNewQueue = () => {
    const trimmed = newQueueName.trim();
    if (trimmed) {
      const created = createQueue(trimmed);
      goHomeThen(() => setSelectedQueueId(created.id));
    }
    setNewQueueName('');
    setCreatingQueue(false);
  };

  return (
    <Sidebar collapsible="none" className="w-52 shrink-0 border-none select-none">
      <SidebarContent className="flex flex-col px-2">
        <SidebarGroup className="pt-7 pb-1">
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  isActive={pathname === '/' && !isFiltered}
                  onClick={() =>
                    goHomeThen(() => {
                      setSelectedMimeType(null);
                      setSelectedQueueId(null);
                    })
                  }
                  className="h-[34px] w-full justify-between rounded-lg px-2.5 text-[13px]"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    <FileIcon className="h-4 w-4 shrink-0" />
                    <span className="truncate leading-none font-medium">All Downloads</span>
                  </div>

                  <span className="text-muted-foreground ml-2 text-xs tabular-nums">{total}</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        <SidebarGroup className="py-1">
          <div className="flex items-center justify-between px-2.5 py-1.5">
            <span className="text-muted-foreground/80 text-[11px] font-medium tracking-wide uppercase">
              Queues
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => setCreatingQueue((prev) => !prev)}
              className="text-muted-foreground hover:text-foreground hover:bg-accent -mr-[7px] h-5 w-5 rounded"
              title="Create new queue"
              aria-label="Create new queue"
            >
              <Plus className="h-3.5 w-3.5" />
            </Button>
          </div>
          <SidebarGroupContent>
            {creatingQueue && (
              <div className="px-1 pb-1.5">
                <Input
                  ref={newQueueInputRef}
                  type="text"
                  value={newQueueName}
                  onChange={(e) => setNewQueueName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      commitNewQueue();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      setNewQueueName('');
                      setCreatingQueue(false);
                    }
                  }}
                  onBlur={commitNewQueue}
                  placeholder="Queue name…"
                  className="bg-input border-border text-foreground placeholder:text-muted-foreground/70 focus-visible:border-foreground/30 h-8 w-full rounded-lg border px-2.5 text-xs shadow-none focus-visible:ring-0"
                />
              </div>
            )}

            <SidebarMenu>
              {queues.length === 0 && !creatingQueue && (
                <li className="px-1 py-0.5">
                  <button
                    type="button"
                    onClick={() => setCreatingQueue(true)}
                    className="border-border/70 text-muted-foreground/80 hover:border-border hover:text-foreground flex h-8 w-full items-center gap-2 rounded-lg border border-dashed px-2.5 text-xs transition-colors"
                  >
                    <Plus className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">Create a queue</span>
                  </button>
                </li>
              )}
              {queues.map((queue) => {
                const count = queue.downloadIds.filter((id) => existingDownloadIds.has(id)).length;
                const isSelected = pathname === '/' && selectedQueueId === queue.id;
                return (
                  <ContextMenu key={queue.id}>
                    <ContextMenuTrigger asChild>
                      <SidebarMenuItem>
                        <SidebarMenuButton
                          isActive={isSelected}
                          onClick={() =>
                            goHomeThen(() => setSelectedQueueId(isSelected ? null : queue.id))
                          }
                          className="group h-[34px] w-full justify-between rounded-lg px-2.5 text-[13px]"
                        >
                          <div className="flex min-w-0 flex-1 items-center gap-2">
                            <Layers className="h-4 w-4 shrink-0" />
                            <span className="truncate leading-none font-medium">{queue.name}</span>
                          </div>
                          <div className="ml-2 flex w-5 shrink-0 items-center justify-end">
                            <span className="text-muted-foreground text-xs tabular-nums group-hover:hidden">
                              {count}
                            </span>
                            <span
                              role="button"
                              tabIndex={0}
                              onClick={(e) => {
                                e.stopPropagation();
                                deleteQueue(queue.id);
                                if (selectedQueueId === queue.id) setSelectedQueueId(null);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  deleteQueue(queue.id);
                                  if (selectedQueueId === queue.id) setSelectedQueueId(null);
                                }
                              }}
                              className="text-muted-foreground hover:text-foreground hover:bg-accent -mr-1 hidden h-4 w-4 items-center justify-center rounded group-hover:inline-flex"
                              title="Delete queue"
                              aria-label={`Delete ${queue.name}`}
                            >
                              <X className="h-3 w-3" />
                            </span>
                          </div>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    </ContextMenuTrigger>
                    <ContextMenuContent className="w-auto min-w-36 text-xs whitespace-nowrap">
                      <ContextMenuItem
                        onSelect={() => {
                          const nextRunning = !queue.running;
                          updateQueue(queue.id, { running: nextRunning });
                          if (
                            !nextRunning &&
                            typeof window !== 'undefined' &&
                            '__TAURI_INTERNALS__' in window
                          ) {
                            const ids = new Set(queue.downloadIds);
                            for (const d of downloads) {
                              if (
                                ids.has(d.id) &&
                                (d.status === Status.Downloading ||
                                  d.status === Status.Queued ||
                                  d.status === Status.Trying)
                              ) {
                                void invoke('pause_download', { id: d.id }).catch(() => {});
                              }
                            }
                          }
                        }}
                      >
                        {queue.running ? (
                          <>
                            <Pause className="mr-2 h-3.5 w-3.5" />
                            Stop queue
                          </>
                        ) : (
                          <>
                            <Play className="mr-2 h-3.5 w-3.5" />
                            Start queue
                          </>
                        )}
                      </ContextMenuItem>
                      <ContextMenuSeparator />
                      <ContextMenuItem
                        onSelect={() => {
                          deleteQueue(queue.id);
                          if (selectedQueueId === queue.id) setSelectedQueueId(null);
                        }}
                        className="text-red-400 focus:text-red-300"
                      >
                        <Trash2 className="mr-2 h-3.5 w-3.5 text-red-400" />
                        Delete queue
                      </ContextMenuItem>
                    </ContextMenuContent>
                  </ContextMenu>
                );
              })}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>

        {!!total && (
          <SidebarGroup className="py-1">
            <SidebarGroupLabel className="text-muted-foreground/80 px-2.5 text-[11px] font-medium tracking-wide uppercase">
              File Types
            </SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {categories.map(([label, { count, mimeTypes }]) => {
                  const isSelected =
                    selectedQueueId === null && mimeTypes.some((mime) => selectedMimeType === mime);
                  const primaryMime = mimeTypes[0];

                  return (
                    <SidebarMenuItem key={label}>
                      <SidebarMenuButton
                        isActive={pathname === '/' && isSelected}
                        onClick={() =>
                          goHomeThen(() => setSelectedMimeType(isSelected ? null : primaryMime))
                        }
                        className={cn(
                          'h-[34px] w-full justify-between rounded-lg px-2.5 text-[13px]',
                        )}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          {iconForMime(primaryMime)}
                          <span className="truncate">{label}</span>
                        </div>
                        <span className="text-muted-foreground ml-2 text-xs tabular-nums">
                          {count}
                        </span>
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        )}

        <SidebarGroup className="border-border/60 mt-auto border-t pt-2 pb-2">
          <SidebarGroupContent>
            {showExtBanner && (
              <div className="border-border bg-muted/50 mb-1.5 flex items-center justify-between gap-1 rounded-lg border px-2.5 py-1.5 text-xs">
                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  <ExternalLink className="h-3.5 w-3.5 shrink-0 text-blue-400" />
                  <button
                    type="button"
                    onClick={() => {
                      dismissExtBanner();
                      void openUrl(CHROME_WEB_STORE_URL).catch(() =>
                        window.open(CHROME_WEB_STORE_URL, '_blank'),
                      );
                    }}
                    className="text-foreground truncate font-medium transition-colors hover:text-blue-400"
                    title="Install danDown Browser Extension from Chrome Web Store"
                  >
                    Chrome
                  </button>
                  <span className="text-muted-foreground/60" aria-hidden="true">
                    ·
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      dismissExtBanner();
                      void openUrl(FIREFOX_ADDONS_URL).catch(() =>
                        window.open(FIREFOX_ADDONS_URL, '_blank'),
                      );
                    }}
                    className="text-foreground truncate font-medium transition-colors hover:text-blue-400"
                    title="Install danDown Browser Extension from Firefox Add-ons"
                  >
                    Firefox
                  </button>
                </div>
                <button
                  type="button"
                  onClick={dismissExtBanner}
                  className="text-muted-foreground hover:text-foreground rounded p-0.5 transition-colors"
                  aria-label="Dismiss extension prompt"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            )}
            {updateAvailableVersion && (
              <button
                type="button"
                onClick={() => router.push('/settings')}
                className="mb-1 flex h-8 w-full items-center justify-between rounded-lg border border-blue-500/20 bg-blue-500/10 px-2.5 text-xs font-medium text-blue-400 transition-colors hover:bg-blue-500/15"
              >
                <span>Update available</span>
                <span className="tabular-nums">v{updateAvailableVersion}</span>
              </button>
            )}
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  isActive={pathname.startsWith('/settings')}
                  onClick={() => router.push('/settings')}
                  className="h-[34px] w-full justify-between rounded-lg px-2.5 text-[13px]"
                >
                  <div className="flex items-center gap-2">
                    <SettingsIcon className="h-4 w-4 shrink-0" />
                    <span className="font-medium">Settings</span>
                  </div>
                  {bridgeOnline === false && (
                    <span
                      className="h-1.5 w-1.5 rounded-full bg-amber-400/90"
                      title="Extension bridge offline"
                    />
                  )}
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
    </Sidebar>
  );
}

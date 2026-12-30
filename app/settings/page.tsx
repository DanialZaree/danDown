'use client';

import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open } from '@tauri-apps/plugin-dialog';
import { openPath, openUrl } from '@tauri-apps/plugin-opener';
import { useTheme } from 'next-themes';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';

import { useDownloads } from '@/components/download-context';
import { FolderOpen, Monitor, Moon, RefreshCw, Sun } from '@/components/icons';
import { BrowserIntegrationSection } from '@/components/settings/browser-integration-section';
import { SettingRow, type YtdlpStatusInfo } from '@/components/settings/setting-row';
import { VideoSitesSection } from '@/components/settings/video-sites-section';
import { Status } from '@/components/types';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';
import {
  DEFAULT_APP_SETTINGS,
  getAppSettings,
  PRESET_CONFIGS,
  saveAppSettings,
  syncSettingsToBridge,
} from '@/lib/app-settings';
import {
  checkForAppUpdates,
  getCurrentAppVersion,
  UPDATE_STATUS_EVENT,
  type UpdateCheckResult,
} from '@/lib/updater';

import type {
  AppSettings,
  BuilderPreset,
  DownloadEngine,
  DuplicatePolicy,
} from '@/lib/app-settings';

interface Aria2StatusInfo {
  available: boolean;
  binary_path: string | null;
  version: string | null;
  rpc_running: boolean;
  message: string;
}

export default function SettingsPage() {
  const { theme, setTheme } = useTheme();
  const { downloads } = useDownloads();
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const [bridgeOnline, setBridgeOnline] = useState<boolean | null>(null);
  const [aria2Status, setAria2Status] = useState<Aria2StatusInfo | null>(null);
  const [checkingAria2, setCheckingAria2] = useState(false);
  const [ytdlpStatus, setYtdlpStatus] = useState<YtdlpStatusInfo | null>(null);
  const [checkingYtdlp, setCheckingYtdlp] = useState(false);
  const [updatingYtdlp, setUpdatingYtdlp] = useState(false);
  const [installingFfmpeg, setInstallingFfmpeg] = useState(false);
  const [globalMaxConcurrent, setGlobalMaxConcurrent] = useState('16');
  const [globalSpeedLimitMb, setGlobalSpeedLimitMb] = useState('');

  const [currentVersion, setCurrentVersion] = useState('0.6.3');
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [startingUpdateDownload, setStartingUpdateDownload] = useState(false);
  const [liveUpdateDownloadedBytes, setLiveUpdateDownloadedBytes] = useState(0);
  const [startupEnabled, setStartupEnabled] = useState(true);

  const refreshAria2Status = useCallback(async (customPath: string) => {
    setCheckingAria2(true);
    try {
      const info = await invoke<Aria2StatusInfo>('check_aria2_status', {
        customPath: customPath || null,
      });
      setAria2Status(info);
    } catch {
      setAria2Status(null);
    } finally {
      setCheckingAria2(false);
    }
  }, []);

  const refreshYtdlpStatus = useCallback(async (customPath: string) => {
    setCheckingYtdlp(true);
    try {
      const info = await invoke<YtdlpStatusInfo>('check_ytdlp_status', {
        customPath: customPath || null,
      });
      setYtdlpStatus(info);
    } catch {
      setYtdlpStatus(null);
    } finally {
      setCheckingYtdlp(false);
    }
  }, []);

  const syncDefaultsToBridge = useCallback((next: AppSettings) => {
    void syncSettingsToBridge(next);
  }, []);

  const handleCheckUpdates = useCallback(async (force = false) => {
    setCheckingUpdates(true);
    setUpdateError(null);
    try {
      const res = await checkForAppUpdates({ force });
      setCurrentVersion(res.currentVersion);
      setUpdateInfo(res);
    } catch (err) {
      setUpdateError(err instanceof Error ? err.message : String(err));
    } finally {
      setCheckingUpdates(false);
    }
  }, []);

  useEffect(() => {
    const loaded = getAppSettings();
    setSettings(loaded);
    setGlobalMaxConcurrent(String(loaded.maxConcurrentDownloads || 16));
    if (loaded.speedLimitEnabled && loaded.savedSpeedLimitKbps > 0) {
      const mb = loaded.savedSpeedLimitKbps / 1024;
      setGlobalSpeedLimitMb(mb % 1 === 0 ? String(mb) : mb.toFixed(1));
    }
    refreshAria2Status(loaded.aria2Path);
    refreshYtdlpStatus('');
    syncDefaultsToBridge(loaded);

    getCurrentAppVersion()
      .then(setCurrentVersion)
      .catch(() => {});
    invoke<boolean>('get_startup_enabled')
      .then(setStartupEnabled)
      .catch(() => {});
    if (loaded.autoCheckUpdates) {
      void handleCheckUpdates(false);
    }

    const onUpdateStatus = (ev: Event) => {
      const detail = (ev as CustomEvent<UpdateCheckResult>).detail;
      if (detail) {
        setCurrentVersion(detail.currentVersion);
        setUpdateInfo(detail);
      }
    };
    window.addEventListener(UPDATE_STATUS_EVENT, onUpdateStatus);
    return () => window.removeEventListener(UPDATE_STATUS_EVENT, onUpdateStatus);
  }, [handleCheckUpdates, refreshAria2Status, refreshYtdlpStatus, syncDefaultsToBridge]);

  useEffect(() => {
    let active = true;
    fetch('http://127.0.0.1:17890/ping')
      .then((r) => {
        if (active) {
          setBridgeOnline(r.ok);
        }
        return null;
      })
      .catch(() => {
        if (active) {
          setBridgeOnline(false);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const matchedUpdateDownload = useMemo(() => {
    const asset = updateInfo?.asset;
    if (!asset) return null;
    return (
      downloads.find((d) => d.url === asset.browser_download_url || d.file_name === asset.name) ??
      null
    );
  }, [downloads, updateInfo]);

  const matchedUpdateId = matchedUpdateDownload?.id;
  const matchedUpdateStatus = matchedUpdateDownload?.status;
  const matchedUpdateDownloadedBytes = matchedUpdateDownload?.downloaded_bytes ?? 0;

  useEffect(() => {
    setLiveUpdateDownloadedBytes(matchedUpdateDownloadedBytes);
    if (matchedUpdateId == null || matchedUpdateStatus === Status.Completed) {
      return undefined;
    }

    const unlistenPromise = listen<number>(`downloaded_bytes_${matchedUpdateId}`, (ev) => {
      setLiveUpdateDownloadedBytes(ev.payload);
    });

    return () => {
      unlistenPromise.then((unlisten) => unlisten());
    };
  }, [matchedUpdateId, matchedUpdateStatus, matchedUpdateDownloadedBytes]);

  const updateDownloadPct = useMemo(() => {
    if (!matchedUpdateDownload) return 0;
    const total =
      matchedUpdateDownload.total_bytes > 0
        ? matchedUpdateDownload.total_bytes
        : (updateInfo?.asset?.size ?? 0);
    if (total <= 0) return 0;
    const downloaded = Math.max(matchedUpdateDownload.downloaded_bytes, liveUpdateDownloadedBytes);
    return Math.min(100, Math.round((downloaded / total) * 100));
  }, [matchedUpdateDownload, liveUpdateDownloadedBytes, updateInfo?.asset?.size]);

  const handleDownloadUpdate = async () => {
    if (!updateInfo) return;
    const asset = updateInfo.asset;
    if (!asset) {
      try {
        await openUrl(updateInfo.releaseUrl);
      } catch (err) {
        toast.error('Could not open release page', { description: String(err) });
      }
      return;
    }

    setStartingUpdateDownload(true);
    try {
      await invoke('add_new_download', {
        url: asset.browser_download_url,
        options: {
          file_name: asset.name,
          chunk_count: settings.chunkCount,
          max_retries: settings.maxRetries,
          backoff_factor: settings.backoffFactor,
          timeout_secs: settings.timeoutSecs,
          engine: settings.defaultEngine,
          aria2_path: settings.aria2Path || undefined,
          ...(settings.defaultDownloadDir ? { file_path: settings.defaultDownloadDir } : {}),
        },
      });
      toast.success(`Downloading ${asset.name}`);
    } catch (err) {
      toast.error('Failed to start update download', { description: String(err) });
    } finally {
      setStartingUpdateDownload(false);
    }
  };

  const handleInstallUpdate = async () => {
    if (!matchedUpdateDownload) return;
    try {
      await invoke('launch_installer', { path: matchedUpdateDownload.file_path });
      return;
    } catch {
      // Command unavailable on older binaries; try opener plugin next
    }
    try {
      await openPath(matchedUpdateDownload.file_path);
      return;
    } catch {
      // Capability may be missing on older binaries; fall back to revealing in folder
    }
    try {
      await invoke('reveal_download_file', { path: matchedUpdateDownload.file_path });
      toast.info('Opened installer folder', {
        description: `Double-click ${matchedUpdateDownload.file_name} to install the update.`,
      });
    } catch (err) {
      toast.error('Could not launch installer', { description: String(err) });
    }
  };

  const updateSettings = (patch: Partial<AppSettings>) => {
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      saveAppSettings(next);
      syncDefaultsToBridge(next);
      return next;
    });
  };

  const handlePresetChange = (preset: BuilderPreset) => {
    if (preset === 'custom') {
      updateSettings({ preset });
      return;
    }
    updateSettings({
      preset,
      ...PRESET_CONFIGS[preset],
    });
    toast.success(`Applied "${preset}" profile`);
  };

  const handleChooseDefaultDir = async () => {
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: 'Select Default Download Folder',
      });
      if (typeof selected === 'string') {
        updateSettings({ defaultDownloadDir: selected });
      }
    } catch (err) {
      console.error('Failed to pick folder:', err);
    }
  };

  const handleChooseAria2Binary = async () => {
    try {
      const selected = await open({
        directory: false,
        multiple: false,
        title: 'Select aria2c Executable',
      });
      if (typeof selected === 'string') {
        updateSettings({ aria2Path: selected });
        refreshAria2Status(selected);
      }
    } catch (err) {
      console.error('Failed to pick aria2c executable:', err);
    }
  };

  const handleApplyGlobalAria2Options = async (concurrentRaw?: string, speedRaw?: string) => {
    const concurrentVal = concurrentRaw ?? globalMaxConcurrent;
    const speedVal = speedRaw ?? globalSpeedLimitMb;
    const concurrent = Math.max(1, Math.min(16, Number.parseInt(concurrentVal, 10) || 16));
    setGlobalMaxConcurrent(String(concurrent));
    const speedMb = Number.parseFloat(speedVal);
    const hasSpeedLimit = Number.isFinite(speedMb) && speedMb > 0;
    const kbps = hasSpeedLimit ? Math.max(64, Math.round(speedMb * 1024)) : 0;
    const limitValue = hasSpeedLimit ? `${kbps}K` : '0';

    updateSettings({
      maxConcurrentDownloads: concurrent,
      speedLimitEnabled: hasSpeedLimit,
      ...(hasSpeedLimit ? { savedSpeedLimitKbps: kbps, globalSpeedLimitKbps: kbps } : {}),
    });

    try {
      await invoke('set_global_speed_limit', { limitKbps: kbps });
      await invoke('engine_change_global_option', {
        options: {
          'max-concurrent-downloads': String(concurrent),
          'max-overall-download-limit': limitValue,
        },
      }).catch(() => {});
      toast.success('Updated live engine limits');
    } catch (err) {
      toast.error('Could not update limits', { description: String(err) });
    }
  };

  const isUpdateReady =
    matchedUpdateDownload?.status === Status.Completed && matchedUpdateDownload.file_exist;
  const isUpdateDownloading =
    matchedUpdateDownload &&
    (matchedUpdateDownload.status === Status.Downloading ||
      matchedUpdateDownload.status === Status.Writing ||
      matchedUpdateDownload.status === Status.Queued ||
      matchedUpdateDownload.status === Status.Trying);

  return (
    <div className="mx-auto w-full max-w-3xl min-w-0 space-y-6 px-6 py-6 sm:px-8">
      <h1 className="text-lg font-semibold tracking-tight">Settings</h1>

      <section className="space-y-2">
        <div className="flex items-center justify-between px-1">
          <h2 className="text-muted-foreground text-[11px] font-medium tracking-wider uppercase">
            Updates
          </h2>
          <span className="text-muted-foreground text-xs tabular-nums">v{currentVersion}</span>
        </div>

        <div className="bg-card border-border divide-border divide-y rounded-xl border">
          {updateInfo?.hasUpdate ? (
            <SettingRow
              title={`danDown v${updateInfo.latestVersion} available`}
              description={
                updateInfo.asset
                  ? `${updateInfo.asset.name} · ${(updateInfo.asset.size / (1024 * 1024)).toFixed(1)} MB`
                  : 'New release available on GitHub'
              }
            >
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-muted-foreground hover:text-foreground h-8 text-xs"
                onClick={() => {
                  openUrl(updateInfo.releaseUrl).catch(() => {});
                }}
              >
                Release notes
              </Button>
              {isUpdateReady ? (
                <Button
                  type="button"
                  size="sm"
                  className="h-8 text-xs"
                  onClick={handleInstallUpdate}
                >
                  Install Update
                </Button>
              ) : isUpdateDownloading ? (
                <Button type="button" variant="outline" size="sm" className="h-8 text-xs" disabled>
                  Downloading… {updateDownloadPct}%
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  className="h-8 text-xs"
                  disabled={startingUpdateDownload}
                  onClick={handleDownloadUpdate}
                >
                  Download Update
                </Button>
              )}
            </SettingRow>
          ) : (
            <SettingRow
              title="Application updates"
              description={
                updateError
                  ? updateError
                  : updateInfo
                    ? `danDown v${currentVersion} is up to date`
                    : `Current version v${currentVersion}`
              }
            >
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 text-xs"
                disabled={checkingUpdates}
                onClick={() => handleCheckUpdates(true)}
              >
                <RefreshCw
                  className={`mr-1.5 h-3.5 w-3.5 ${checkingUpdates ? 'animate-spin' : ''}`}
                />
                {checkingUpdates ? 'Checking…' : 'Check for updates'}
              </Button>
            </SettingRow>
          )}

          <SettingRow
            title="Automatic update checks"
            description="Check GitHub Releases on startup"
          >
            <Switch
              id="auto-check-updates"
              checked={settings.autoCheckUpdates}
              onCheckedChange={(checked) => updateSettings({ autoCheckUpdates: checked })}
            />
          </SettingRow>
        </div>
      </section>

      <section className="space-y-2">
        <div className="flex items-center justify-between px-1">
          <h2 className="text-muted-foreground text-[11px] font-medium tracking-wider uppercase">
            Download Engine
          </h2>
          {aria2Status && (
            <span className="text-muted-foreground inline-flex items-center gap-1.5 text-xs">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  aria2Status.available ? 'bg-emerald-400' : 'bg-amber-400'
                }`}
              />
              {aria2Status.available
                ? aria2Status.version || 'aria2 ready'
                : aria2Status.message || 'aria2 unavailable'}
            </span>
          )}
        </div>

        <div className="bg-card border-border divide-border divide-y rounded-xl border">
          <SettingRow
            title="Default engine"
            description="Magnet, .torrent, FTP, and SFTP links always use aria2"
          >
            <Select
              value={settings.defaultEngine}
              onValueChange={(v) => updateSettings({ defaultEngine: v as DownloadEngine })}
            >
              <SelectTrigger id="default-engine" className="h-8 w-52 text-xs">
                <SelectValue placeholder="Select engine" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="aria2">aria2 (Multi-protocol)</SelectItem>
                <SelectItem value="native">Native Rust Engine</SelectItem>
              </SelectContent>
            </Select>
          </SettingRow>

          <SettingRow
            title="Custom aria2c path"
            description={
              settings.aria2Path
                ? settings.aria2Path
                : aria2Status?.available
                  ? 'Using bundled aria2c sidecar'
                  : aria2Status?.message || 'Bundled sidecar'
            }
          >
            <Input
              id="aria2-path"
              value={settings.aria2Path}
              onChange={(e) => updateSettings({ aria2Path: e.target.value })}
              placeholder="Default (bundled)"
              className="h-8 w-52 font-mono text-xs"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 w-8 p-0"
              onClick={handleChooseAria2Binary}
              title="Browse aria2c binary"
              aria-label="Browse aria2c binary"
            >
              <FolderOpen className="h-3.5 w-3.5" />
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 w-8 p-0"
              onClick={() => refreshAria2Status(settings.aria2Path)}
              disabled={checkingAria2}
              title="Re-check aria2c"
              aria-label="Re-check aria2c"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${checkingAria2 ? 'animate-spin' : ''}`} />
            </Button>
          </SettingRow>

          <SettingRow
            title="Max concurrent downloads"
            description="Simultaneous active transfers (1–16)"
          >
            <Input
              id="global-concurrent"
              type="number"
              min={1}
              max={16}
              value={globalMaxConcurrent}
              onChange={(e) => setGlobalMaxConcurrent(e.target.value)}
              onBlur={() => handleApplyGlobalAria2Options()}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.currentTarget.blur();
                }
              }}
              className="h-8 w-20 text-right text-xs tabular-nums"
            />
          </SettingRow>

          <SettingRow title="Global speed cap" description="Leave empty for unlimited bandwidth">
            <div className="relative flex items-center">
              <Input
                id="global-speed-cap"
                type="number"
                min={0}
                step="0.5"
                placeholder="Unlimited"
                value={globalSpeedLimitMb}
                onChange={(e) => setGlobalSpeedLimitMb(e.target.value)}
                onBlur={() => handleApplyGlobalAria2Options()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.currentTarget.blur();
                  }
                }}
                className="h-8 w-32 pr-11 text-right text-xs tabular-nums"
              />
              <span className="text-muted-foreground pointer-events-none absolute right-2.5 text-[11px]">
                MB/s
              </span>
            </div>
          </SettingRow>
        </div>
      </section>

      <section className="space-y-2">
        <div className="px-1">
          <h2 className="text-muted-foreground text-[11px] font-medium tracking-wider uppercase">
            Appearance & Behavior
          </h2>
        </div>

        <div className="bg-card border-border divide-border divide-y rounded-xl border">
          <SettingRow title="Theme" description="Interface color scheme">
            <Select value={theme ?? 'system'} onValueChange={setTheme}>
              <SelectTrigger id="theme" className="h-8 w-36 text-xs">
                <SelectValue placeholder="Select theme" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="light">
                  <div className="flex items-center gap-2">
                    <Sun className="h-3.5 w-3.5" />
                    <span>Light</span>
                  </div>
                </SelectItem>
                <SelectItem value="dark">
                  <div className="flex items-center gap-2">
                    <Moon className="h-3.5 w-3.5" />
                    <span>Dark</span>
                  </div>
                </SelectItem>
                <SelectItem value="system">
                  <div className="flex items-center gap-2">
                    <Monitor className="h-3.5 w-3.5" />
                    <span>System</span>
                  </div>
                </SelectItem>
              </SelectContent>
            </Select>
          </SettingRow>

          <SettingRow
            title="Launch at system startup"
            description="Start danDown in the background (system tray) when you sign in; closing the window keeps it running in the tray"
          >
            <Switch
              id="launch-at-startup"
              checked={startupEnabled}
              onCheckedChange={async (checked) => {
                setStartupEnabled(checked);
                try {
                  await invoke('set_startup_enabled', { enabled: checked });
                  toast.success(
                    checked ? 'Enabled launch at startup' : 'Disabled launch at startup',
                  );
                } catch (err) {
                  setStartupEnabled(!checked);
                  toast.error('Could not update startup setting', { description: String(err) });
                }
              }}
            />
          </SettingRow>
        </div>
      </section>

      <section className="space-y-2">
        <div className="px-1">
          <h2 className="text-muted-foreground text-[11px] font-medium tracking-wider uppercase">
            Transfer Defaults
          </h2>
        </div>

        <div className="bg-card border-border divide-border divide-y rounded-xl border">
          <SettingRow
            title="Download folder"
            description={settings.defaultDownloadDir || 'Default system Downloads folder'}
          >
            {settings.defaultDownloadDir && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 text-xs"
                onClick={() => updateSettings({ defaultDownloadDir: '' })}
              >
                Reset
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 text-xs"
              onClick={handleChooseDefaultDir}
            >
              Choose…
            </Button>
          </SettingRow>

          <SettingRow
            title="Auto-categorize downloads"
            description="Sort default downloads into Programs, Archives, Video, Audio, Documents, and Images"
          >
            <Switch
              id="auto-categorize-folders"
              checked={settings.autoCategorizeFolders}
              onCheckedChange={(checked) => updateSettings({ autoCategorizeFolders: checked })}
            />
          </SettingRow>

          <SettingRow
            title="Duplicate file behavior"
            description="What to do if the target filename already exists"
          >
            <Select
              value={settings.duplicatePolicy}
              onValueChange={(v) => updateSettings({ duplicatePolicy: v as DuplicatePolicy })}
            >
              <SelectTrigger id="duplicate-policy" className="h-8 w-48 text-xs">
                <SelectValue placeholder="Auto-rename" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="rename">Auto-rename (file (1))</SelectItem>
                <SelectItem value="overwrite">Overwrite existing</SelectItem>
                <SelectItem value="skip">Skip existing file</SelectItem>
              </SelectContent>
            </Select>
          </SettingRow>

          <SettingRow title="Connection profile" description="Preset concurrency and retry tuning">
            <Select
              value={settings.preset}
              onValueChange={(v) => handlePresetChange(v as BuilderPreset)}
            >
              <SelectTrigger id="builder-preset" className="h-8 w-48 text-xs">
                <SelectValue placeholder="Select preset" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="default">Default (8 chunks)</SelectItem>
                <SelectItem value="high-throughput">High Throughput (16)</SelectItem>
                <SelectItem value="low-cpu">Low CPU / Gentle (2)</SelectItem>
                <SelectItem value="satellite">High Latency / Resilient</SelectItem>
                <SelectItem value="custom">Custom</SelectItem>
              </SelectContent>
            </Select>
          </SettingRow>

          <SettingRow title="Parallel connections" description="Segments per download">
            <Slider
              className="w-36"
              min={1}
              max={32}
              step={1}
              value={[settings.chunkCount]}
              onValueChange={(v) => updateSettings({ preset: 'custom', chunkCount: v[0] })}
            />
            <span className="text-muted-foreground w-8 text-right text-xs tabular-nums">
              {settings.chunkCount}
            </span>
          </SettingRow>

          <SettingRow title="Max retries" description="Automatic retry attempts per segment">
            <Slider
              className="w-36"
              min={0}
              max={20}
              step={1}
              value={[settings.maxRetries]}
              onValueChange={(v) => updateSettings({ preset: 'custom', maxRetries: v[0] })}
            />
            <span className="text-muted-foreground w-8 text-right text-xs tabular-nums">
              {settings.maxRetries}
            </span>
          </SettingRow>

          <SettingRow
            title="Stream timeout"
            description="Seconds before stalling connection resets"
          >
            <Slider
              className="w-36"
              min={10}
              max={120}
              step={5}
              value={[settings.timeoutSecs]}
              onValueChange={(v) => updateSettings({ preset: 'custom', timeoutSecs: v[0] })}
            />
            <span className="text-muted-foreground w-8 text-right text-xs tabular-nums">
              {settings.timeoutSecs}s
            </span>
          </SettingRow>
        </div>
      </section>

      <VideoSitesSection
        ytdlpStatus={ytdlpStatus}
        setYtdlpStatus={setYtdlpStatus}
        checkingYtdlp={checkingYtdlp}
        installingFfmpeg={installingFfmpeg}
        setInstallingFfmpeg={setInstallingFfmpeg}
        updatingYtdlp={updatingYtdlp}
        setUpdatingYtdlp={setUpdatingYtdlp}
        refreshYtdlpStatus={refreshYtdlpStatus}
      />

      <BrowserIntegrationSection
        bridgeOnline={bridgeOnline}
        settings={settings}
        updateSettings={updateSettings}
      />
    </div>
  );
}

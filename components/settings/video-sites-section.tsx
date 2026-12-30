'use client';

import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';

import { RefreshCw } from '@/components/icons';
import { SettingRow, type YtdlpStatusInfo } from '@/components/settings/setting-row';
import { Button } from '@/components/ui/button';

export function VideoSitesSection({
  ytdlpStatus,
  setYtdlpStatus,
  checkingYtdlp,
  installingFfmpeg,
  setInstallingFfmpeg,
  updatingYtdlp,
  setUpdatingYtdlp,
  refreshYtdlpStatus,
}: {
  ytdlpStatus: YtdlpStatusInfo | null;
  setYtdlpStatus: (status: YtdlpStatusInfo | null) => void;
  checkingYtdlp: boolean;
  installingFfmpeg: boolean;
  setInstallingFfmpeg: (v: boolean) => void;
  updatingYtdlp: boolean;
  setUpdatingYtdlp: (v: boolean) => void;
  refreshYtdlpStatus: (customPath: string) => Promise<void>;
}) {
  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between px-1">
        <h2 className="text-muted-foreground text-[11px] font-medium tracking-wider uppercase">
          Video Sites (yt-dlp)
        </h2>
        {ytdlpStatus && (
          <span className="text-muted-foreground inline-flex items-center gap-1.5 text-xs">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                ytdlpStatus.available ? 'bg-emerald-400' : 'bg-amber-400'
              }`}
            />
            {ytdlpStatus.available
              ? `yt-dlp ${ytdlpStatus.version || 'ready'} · ${ytdlpStatus.ffmpeg_available ? 'FFmpeg ready' : 'FFmpeg missing'}`
              : 'yt-dlp not found'}
          </span>
        )}
      </div>

      <div className="bg-card border-border divide-border divide-y rounded-xl border">
        <SettingRow
          title="Built-in video extractor"
          description="Bundled yt-dlp engine for YouTube, Twitch, X, Instagram, TikTok, Vimeo, and HLS/DASH — no external download required"
        >
          {ytdlpStatus && !ytdlpStatus.ffmpeg_available && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 gap-1.5 text-xs"
              disabled={installingFfmpeg}
              onClick={async () => {
                setInstallingFfmpeg(true);
                try {
                  await invoke<string>('install_ffmpeg');
                  toast.success('FFmpeg installed cleanly');
                  void refreshYtdlpStatus('');
                } catch (err) {
                  toast.error('FFmpeg install failed', { description: String(err) });
                } finally {
                  setInstallingFfmpeg(false);
                }
              }}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${installingFfmpeg ? 'animate-spin' : ''}`} />
              {installingFfmpeg ? 'Installing FFmpeg…' : 'Install FFmpeg'}
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 gap-1.5 text-xs"
            disabled={updatingYtdlp}
            onClick={async () => {
              setUpdatingYtdlp(true);
              try {
                const status = await invoke<YtdlpStatusInfo>('update_ytdlp');
                setYtdlpStatus(status);
                toast.success(
                  status.version ? `yt-dlp updated to ${status.version}` : 'yt-dlp updated',
                );
              } catch (err) {
                toast.error('yt-dlp update failed', { description: String(err) });
              } finally {
                setUpdatingYtdlp(false);
              }
            }}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${updatingYtdlp ? 'animate-spin' : ''}`} />
            {updatingYtdlp ? 'Updating…' : 'Update yt-dlp'}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 gap-1.5 text-xs"
            onClick={() => refreshYtdlpStatus('')}
            disabled={checkingYtdlp}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${checkingYtdlp ? 'animate-spin' : ''}`} />
            Verify
          </Button>
        </SettingRow>
      </div>
    </section>
  );
}

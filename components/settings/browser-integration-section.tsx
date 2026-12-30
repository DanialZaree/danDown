'use client';

import { invoke } from '@tauri-apps/api/core';
import { openUrl } from '@tauri-apps/plugin-opener';
import { toast } from 'sonner';

import { CHROME_WEB_STORE_URL, FIREFOX_ADDONS_URL } from '@/components/app-context-menu';
import { ExternalLink, FolderOpen } from '@/components/icons';
import { SettingRow } from '@/components/settings/setting-row';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';

import type { AppSettings } from '@/lib/app-settings';

export function BrowserIntegrationSection({
  bridgeOnline,
  settings,
  updateSettings,
}: {
  bridgeOnline: boolean | null;
  settings: AppSettings;
  updateSettings: (patch: Partial<AppSettings>) => void;
}) {
  return (
    <section className="space-y-2">
      <div className="flex items-center justify-between px-1">
        <h2 className="text-muted-foreground text-[11px] font-medium tracking-wider uppercase">
          Browser Integration
        </h2>
        {bridgeOnline !== null && (
          <span className="text-muted-foreground inline-flex items-center gap-1.5 text-xs">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                bridgeOnline ? 'bg-emerald-400' : 'bg-amber-400'
              }`}
            />
            {bridgeOnline ? 'Connected · 127.0.0.1:17890' : 'Bridge Offline'}
          </span>
        )}
      </div>

      <div className="bg-card border-border divide-border divide-y rounded-xl border">
        <SettingRow
          stacked
          title="Chrome / Edge / Firefox extension"
          description="Install directly from the Chrome Web Store or Firefox Add-ons, or open the local extension folder"
        >
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              className="h-8 text-xs"
              onClick={async () => {
                try {
                  await openUrl(CHROME_WEB_STORE_URL);
                } catch {
                  window.open(CHROME_WEB_STORE_URL, '_blank');
                }
              }}
            >
              <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
              Chrome Web Store
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="h-8 text-xs"
              onClick={async () => {
                try {
                  await openUrl(FIREFOX_ADDONS_URL);
                } catch {
                  window.open(FIREFOX_ADDONS_URL, '_blank');
                }
              }}
            >
              <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
              Firefox Add-ons
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 text-xs"
              onClick={async () => {
                try {
                  const extPath = await invoke<string>('open_extension_folder');
                  toast.success('Opened extension folder', { description: extPath });
                } catch (err) {
                  toast.error('Could not open extension folder', { description: String(err) });
                }
              }}
            >
              <FolderOpen className="mr-1.5 h-3.5 w-3.5" />
              Open Extension Folder
            </Button>
          </div>
        </SettingRow>

        <SettingRow
          title="Auto-intercept browser downloads"
          description="Capture eligible browser downloads automatically in danDown"
        >
          <Switch
            id="ext-auto-intercept"
            checked={settings.extAutoIntercept}
            onCheckedChange={(checked) => updateSettings({ extAutoIntercept: checked })}
          />
        </SettingRow>

        <SettingRow
          title="Show capture confirmation dialog"
          description="Ask for save path, filename, and connections before starting"
        >
          <Switch
            id="ext-show-popup"
            checked={settings.extShowPopup}
            onCheckedChange={(checked) => updateSettings({ extShowPopup: checked })}
          />
        </SettingRow>

        <SettingRow
          title="Left-click selection pill"
          description="Show floating pill when highlighting hyperlinks on web pages"
        >
          <Switch
            id="ext-selection-pill"
            checked={settings.extSelectionPill}
            onCheckedChange={(checked) => updateSettings({ extSelectionPill: checked })}
          />
        </SettingRow>

        <SettingRow
          title="Minimum intercept size"
          description="Ignore smaller browser downloads (0 MB captures all sizes)"
        >
          <div className="relative flex items-center">
            <Input
              id="ext-min-capture-mb"
              type="number"
              min={0}
              step={0.5}
              value={settings.extMinCaptureMb}
              onChange={(e) => {
                const raw = e.target.value;
                const parsed = raw === '' ? 0 : Number.parseFloat(raw);
                updateSettings({
                  extMinCaptureMb: Number.isFinite(parsed) ? Math.max(0, parsed) : 0,
                });
              }}
              className="h-8 w-28 pr-10 text-right text-xs tabular-nums"
            />
            <span className="text-muted-foreground pointer-events-none absolute right-2.5 text-[11px]">
              MB
            </span>
          </div>
        </SettingRow>

        <SettingRow
          title="Ignored domains"
          description="Skip interception & pills on matching sites (comma-separated)"
        >
          <Input
            id="ext-ignored-domains"
            value={settings.extIgnoredDomains}
            onChange={(e) => updateSettings({ extIgnoredDomains: e.target.value })}
            placeholder="e.g. docs.google.com, localhost"
            className="h-8 w-56 text-xs"
          />
        </SettingRow>

        <SettingRow
          title="Ignored file extensions"
          description="Let the browser handle these extensions directly (comma-separated)"
        >
          <Input
            id="ext-ignored-exts"
            value={settings.extIgnoredExts}
            onChange={(e) => updateSettings({ extIgnoredExts: e.target.value })}
            placeholder="e.g. pdf, svg"
            className="h-8 w-56 text-xs"
          />
        </SettingRow>
      </div>
    </section>
  );
}

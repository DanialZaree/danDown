'use client';

import {
  Activity,
  CheckCircle2,
  ClipboardPaste,
  FolderOpen,
  Layers,
  ListPlus,
  PauseCircle,
  RotateCcw,
  SearchX,
  ShieldCheck,
  SlidersHorizontal,
} from '@/components/icons';
import { Button } from '@/components/ui/button';

import { BrandSquircleBadge } from './brand-logo';

export type EmptyDownloadsVariant =
  | { kind: 'fresh' }
  | { kind: 'queue'; queueName: string }
  | { kind: 'category'; categoryLabel?: string }
  | { kind: 'status'; status: 'active' | 'paused' | 'completed' | 'failed' }
  | { kind: 'search'; query: string; hasStatusFilter: boolean };

interface EmptyDownloadsIntroProps {
  variant?: EmptyDownloadsVariant;
  onPasteUrl?: () => void;
  onOpenBatchImport?: () => void;
  onOpenQueueSettings?: () => void;
  onClearSearch?: () => void;
  onResetFilters?: () => void;
  onShowAll?: () => void;
}

const STATUS_COPY = {
  active: {
    Icon: Activity,
    title: 'No active downloads',
    description: 'Start a new download or resume a paused transfer to monitor live progress here.',
  },
  paused: {
    Icon: PauseCircle,
    title: 'No paused downloads',
    description: 'Paused transfers stay safely persisted in SQLite so you can resume anytime.',
  },
  completed: {
    Icon: CheckCircle2,
    title: 'No completed downloads yet',
    description: 'Finished files appear here with quick Open and Reveal in Folder actions.',
  },
  failed: {
    Icon: ShieldCheck,
    title: 'No failed downloads',
    description: 'Everything looks healthy — no transfers have failed.',
  },
} as const;

export function EmptyDownloadsIntro({
  variant = { kind: 'fresh' },
  onPasteUrl,
  onOpenBatchImport,
  onOpenQueueSettings,
  onClearSearch,
  onResetFilters,
  onShowAll,
}: EmptyDownloadsIntroProps) {
  if (variant.kind === 'search') {
    return (
      <div className="border-border/60 bg-card/40 flex flex-col items-center rounded-2xl border border-dashed px-6 py-16 text-center">
        <div className="bg-card border-border text-muted-foreground grid h-11 w-11 place-items-center rounded-xl border">
          <SearchX className="h-5 w-5" />
        </div>
        <h3 className="text-foreground mt-3.5 text-sm font-semibold">
          No results for &ldquo;{variant.query}&rdquo;
        </h3>
        <p className="text-muted-foreground mt-1 max-w-xs text-xs leading-relaxed">
          Try a different filename, domain, or extension, or clear your active filter.
        </p>
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          {onClearSearch && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 gap-1.5 px-3 text-xs"
              onClick={onClearSearch}
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Clear search
            </Button>
          )}
          {variant.hasStatusFilter && onResetFilters && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="text-muted-foreground hover:text-foreground h-8 px-3 text-xs"
              onClick={onResetFilters}
            >
              Reset all filters
            </Button>
          )}
        </div>
      </div>
    );
  }

  if (variant.kind === 'status') {
    const { Icon, title, description } = STATUS_COPY[variant.status];
    return (
      <div className="border-border/60 bg-card/40 flex flex-col items-center rounded-2xl border border-dashed px-6 py-16 text-center">
        <div className="bg-card border-border text-muted-foreground grid h-11 w-11 place-items-center rounded-xl border">
          <Icon className="h-5 w-5" />
        </div>
        <h3 className="text-foreground mt-3.5 text-sm font-semibold">{title}</h3>
        <p className="text-muted-foreground mt-1 max-w-xs text-xs leading-relaxed">{description}</p>
        {onShowAll && (
          <div className="mt-4">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 px-3 text-xs"
              onClick={onShowAll}
            >
              View all downloads
            </Button>
          </div>
        )}
      </div>
    );
  }

  if (variant.kind === 'queue') {
    return (
      <div className="border-border/60 bg-card/40 flex flex-col items-center rounded-2xl border border-dashed px-6 py-16 text-center">
        <div className="bg-card border-border text-muted-foreground grid h-11 w-11 place-items-center rounded-xl border">
          <Layers className="h-5 w-5" />
        </div>
        <h3 className="text-foreground mt-3.5 text-sm font-semibold">
          &ldquo;{variant.queueName}&rdquo; is empty
        </h3>
        <p className="text-muted-foreground mt-1 max-w-sm text-xs leading-relaxed">
          Add links directly to this queue or select existing items in All Downloads and move them
          here.
        </p>
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          {onOpenBatchImport && (
            <Button
              type="button"
              size="sm"
              className="h-8 gap-1.5 bg-white px-3 text-xs text-black hover:bg-zinc-200"
              onClick={onOpenBatchImport}
            >
              <ListPlus className="h-3.5 w-3.5" />
              Add links to queue
            </Button>
          )}
          {onOpenQueueSettings && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 gap-1.5 px-3 text-xs"
              onClick={onOpenQueueSettings}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              Queue settings
            </Button>
          )}
        </div>
      </div>
    );
  }

  if (variant.kind === 'category') {
    return (
      <div className="border-border/60 bg-card/40 flex flex-col items-center rounded-2xl border border-dashed px-6 py-16 text-center">
        <div className="bg-card border-border text-muted-foreground grid h-11 w-11 place-items-center rounded-xl border">
          <FolderOpen className="h-5 w-5" />
        </div>
        <h3 className="text-foreground mt-3.5 text-sm font-semibold">
          {variant.categoryLabel
            ? `No ${variant.categoryLabel.toLowerCase()} yet`
            : 'No files here'}
        </h3>
        <p className="text-muted-foreground mt-1 max-w-xs text-xs leading-relaxed">
          Downloads in this file category are organized here automatically.
        </p>
        {onShowAll && (
          <div className="mt-4">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 px-3 text-xs"
              onClick={onShowAll}
            >
              Show all downloads
            </Button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="border-border/60 bg-card/40 flex flex-col items-center rounded-2xl border border-dashed px-6 py-16 text-center">
      <BrandSquircleBadge className="h-12 w-12 drop-shadow-sm" />
      <h3 className="text-foreground mt-4 text-sm font-semibold">Ready to download</h3>
      <p className="text-muted-foreground mt-1 max-w-sm text-xs leading-relaxed">
        Paste a direct file URL or video link above, capture downloads from Chrome or Firefox, or
        drop a <span className="text-foreground/80 font-mono">.torrent</span> /{' '}
        <span className="text-foreground/80 font-mono">.txt</span> link list anywhere.
      </p>

      <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
        {onPasteUrl && (
          <Button
            type="button"
            size="sm"
            className="h-8 gap-1.5 bg-white px-3.5 text-xs font-medium text-black hover:bg-zinc-200"
            onClick={onPasteUrl}
          >
            <ClipboardPaste className="h-3.5 w-3.5" />
            Paste from clipboard
          </Button>
        )}
        {onOpenBatchImport && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8 gap-1.5 px-3 text-xs"
            onClick={onOpenBatchImport}
          >
            <ListPlus className="h-3.5 w-3.5" />
            Batch import
          </Button>
        )}
      </div>

      <div className="text-muted-foreground/80 mt-5 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[11px]">
        <span>Multi-chunk Rust &amp; aria2c</span>
        <span aria-hidden="true">·</span>
        <span>4K video via yt-dlp</span>
        <span aria-hidden="true">·</span>
        <span>Auto-categorized folders</span>
      </div>
    </div>
  );
}

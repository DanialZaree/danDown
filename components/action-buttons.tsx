'use client';

import { invoke } from '@tauri-apps/api/core';
import { useCallback, useState } from 'react';
import { toast } from 'sonner';

import {
  ArrowDown,
  ArrowUp,
  Copy,
  ExternalLink,
  Folder,
  Info,
  Link2,
  MoreHorizontal,
  Pause,
  Play,
  RotateCw,
  Trash2,
} from '@/components/icons';
import { getAppSettings } from '@/lib/app-settings';
import { moveDownloadInQueue } from '@/lib/queues';

import { RemoveDownloadDialog } from './confirm-modal';
import { useDownloads } from './download-context';
import { DownloadDetailsDialog } from './download-details-dialog';
import { RefreshUrlDialog } from './refresh-url-dialog';
import { Status } from './types';
import { Button } from './ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';

const buttonClassName =
  'h-7 w-7 p-0 text-muted-foreground hover:text-foreground hover:bg-accent rounded-md transition-colors';

export interface DownloadRowActionTarget {
  status: Status;
  downloadId: number;
  url: string;
  filePath: string;
  filename: string;
  fileExist: boolean;
}

export function useDownloadRowActions({
  status,
  downloadId,
  url,
  filePath,
  filename,
  fileExist,
}: DownloadRowActionTarget) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [refreshOpen, setRefreshOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const { removeDownload } = useDownloads();

  const isResumeDisabled = status === Status.Writing;
  const canToggle = status !== Status.Completed && status !== Status.Failed;
  const canRemove = status !== Status.Downloading && status !== Status.Writing;
  const canReveal = status === Status.Completed && fileExist;
  const canRetry = status === Status.Failed;
  const canRedownload = status === Status.Completed || status === Status.Failed;
  const canRefreshUrl = status === Status.Paused || status === Status.Failed;

  const handleToggleDownload = useCallback(async () => {
    if (status === Status.Paused || status === Status.Failed) {
      await invoke('resume_download', { id: downloadId });
    } else {
      await invoke('pause_download', { id: downloadId });
    }
  }, [status, downloadId]);

  const handleRemoveConfirmed = useCallback(
    async (removeFile?: boolean) => {
      await removeDownload(downloadId, !!removeFile);
      setConfirmOpen(false);
    },
    [removeDownload, downloadId],
  );

  const handleRevealInFolder = useCallback(async () => {
    try {
      await invoke('reveal_download_file', { path: filePath });
    } catch (e) {
      toast.error('Could not open folder', { description: String(e) });
    }
  }, [filePath]);

  const handleOpenFile = useCallback(async () => {
    try {
      await invoke('open_download_file', { path: filePath });
    } catch (err) {
      toast.error('Could not open file', { description: String(err) });
    }
  }, [filePath]);

  const handleCopyUrl = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success('Copied download URL');
    } catch {
      toast.error('Failed to copy URL');
    }
  }, [url]);

  const handleRedownload = useCallback(async () => {
    const s = getAppSettings();
    try {
      await invoke('add_new_download', {
        url,
        options: {
          file_name: filename,
          chunk_count: s.chunkCount,
          max_retries: s.maxRetries,
          backoff_factor: s.backoffFactor,
          timeout_secs: s.timeoutSecs,
          engine: s.defaultEngine,
          aria2_path: s.aria2Path || undefined,
          ...(s.defaultDownloadDir ? { file_path: s.defaultDownloadDir } : {}),
        },
      });
      toast.success(`Redownloading ${filename}`);
    } catch (err) {
      toast.error('Redownload failed', { description: String(err) });
    }
  }, [url, filename]);

  return {
    confirmOpen,
    setConfirmOpen,
    refreshOpen,
    setRefreshOpen,
    detailsOpen,
    setDetailsOpen,
    isResumeDisabled,
    canToggle,
    canRemove,
    canReveal,
    canRetry,
    canRedownload,
    canRefreshUrl,
    handleToggleDownload,
    handleRemoveConfirmed,
    handleRevealInFolder,
    handleOpenFile,
    handleCopyUrl,
    handleRedownload,
  };
}

export type DownloadRowActions = ReturnType<typeof useDownloadRowActions>;

export function DownloadActionDialogs({
  downloadId,
  url,
  filename,
  fileExist,
  actions,
}: {
  downloadId: number;
  url: string;
  filename: string;
  fileExist: boolean;
  actions: DownloadRowActions;
}) {
  return (
    <>
      <RemoveDownloadDialog
        open={actions.confirmOpen}
        onOpenChange={actions.setConfirmOpen}
        onConfirm={actions.handleRemoveConfirmed}
        filename={filename}
        fileExist={fileExist}
      />

      <RefreshUrlDialog
        open={actions.refreshOpen}
        onOpenChange={actions.setRefreshOpen}
        downloadId={downloadId}
        currentUrl={url}
        filename={filename}
      />

      <DownloadDetailsDialog
        open={actions.detailsOpen}
        onOpenChange={actions.setDetailsOpen}
        downloadId={downloadId}
        fileName={filename}
      />
    </>
  );
}

interface ActionButtonsProps extends DownloadRowActionTarget {
  queueId?: string | null;
  canMoveUp?: boolean;
  canMoveDown?: boolean;
  actions: DownloadRowActions;
}

export default function ActionButtons({
  status,
  downloadId,
  queueId,
  canMoveUp,
  canMoveDown,
  actions,
}: ActionButtonsProps) {
  const {
    isResumeDisabled,
    canToggle,
    canRemove,
    canReveal,
    canRetry,
    canRedownload,
    canRefreshUrl,
    handleToggleDownload,
    handleRevealInFolder,
    handleOpenFile,
    handleCopyUrl,
    handleRedownload,
    setDetailsOpen,
    setRefreshOpen,
    setConfirmOpen,
  } = actions;

  return (
    <div className="flex shrink-0 items-center gap-0.5">
      {queueId && (canMoveUp || canMoveDown) && (
        <>
          <Button
            onClick={() => moveDownloadInQueue(queueId, downloadId, 'up')}
            variant="ghost"
            size="sm"
            className={buttonClassName}
            disabled={!canMoveUp}
            aria-label="Move up in queue"
            title="Move up in queue"
          >
            <ArrowUp className="h-3.5 w-3.5" />
          </Button>
          <Button
            onClick={() => moveDownloadInQueue(queueId, downloadId, 'down')}
            variant="ghost"
            size="sm"
            className={buttonClassName}
            disabled={!canMoveDown}
            aria-label="Move down in queue"
            title="Move down in queue"
          >
            <ArrowDown className="h-3.5 w-3.5" />
          </Button>
        </>
      )}

      {canReveal ? (
        <>
          <Button
            onClick={handleOpenFile}
            variant="ghost"
            size="sm"
            className={buttonClassName}
            aria-label="Open file"
            title="Open file"
          >
            <ExternalLink className="h-3.5 w-3.5" />
          </Button>
          <Button
            onClick={handleRevealInFolder}
            variant="ghost"
            size="sm"
            className={buttonClassName}
            aria-label="Show in folder"
            title="Show in folder"
          >
            <Folder className="h-3.5 w-3.5" />
          </Button>
        </>
      ) : canToggle ? (
        <Button
          onClick={handleToggleDownload}
          variant="ghost"
          size="sm"
          className={buttonClassName}
          disabled={isResumeDisabled}
          aria-label={status === Status.Paused ? 'Resume' : 'Pause'}
          title={status === Status.Paused ? 'Resume' : 'Pause'}
        >
          {status === Status.Paused ? (
            <Play className="h-3.5 w-3.5" />
          ) : (
            <Pause className="h-3.5 w-3.5" />
          )}
        </Button>
      ) : canRetry ? (
        <Button
          onClick={handleToggleDownload}
          variant="ghost"
          size="sm"
          className={buttonClassName}
          aria-label="Retry"
          title="Retry"
        >
          <RotateCw className="h-3.5 w-3.5" />
        </Button>
      ) : null}

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            className={buttonClassName}
            aria-label="More actions"
            title="More actions"
          >
            <MoreHorizontal className="h-4 w-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-36 text-xs whitespace-nowrap">
          <DropdownMenuItem onClick={() => setDetailsOpen(true)}>
            <Info className="mr-2 h-3.5 w-3.5" />
            Details
          </DropdownMenuItem>
          <DropdownMenuItem onClick={handleCopyUrl}>
            <Copy className="mr-2 h-3.5 w-3.5" />
            Copy link
          </DropdownMenuItem>
          {canRefreshUrl && (
            <DropdownMenuItem onClick={() => setRefreshOpen(true)}>
              <Link2 className="mr-2 h-3.5 w-3.5" />
              Update link
            </DropdownMenuItem>
          )}
          {canRedownload && (
            <DropdownMenuItem onClick={handleRedownload}>
              <RotateCw className="mr-2 h-3.5 w-3.5" />
              Redownload
            </DropdownMenuItem>
          )}
          {canRemove && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onClick={() => setConfirmOpen(true)}
                className="text-red-400 focus:text-red-300"
              >
                <Trash2 className="mr-2 h-3.5 w-3.5 text-red-400" />
                Delete
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

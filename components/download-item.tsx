'use client';

import { memo } from 'react';

import {
  Copy,
  ExternalLink,
  Folder,
  Info,
  Link2,
  Pause,
  Play,
  RotateCw,
  Trash2,
} from '@/components/icons';

import ActionButtons, { DownloadActionDialogs, useDownloadRowActions } from './action-buttons';
import { FileIcon } from './file-icon';
import StatusAndSpeed from './status-and-speed';
import { Status } from './types';
import { Checkbox } from './ui/checkbox';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from './ui/context-menu';

import type { DownloadType } from './types';

function DownloadItem({
  download,
  selected = false,
  onToggleSelect,
  queueId,
  canMoveUp,
  canMoveDown,
}: {
  download: DownloadType;
  selected?: boolean;
  selectionMode?: boolean;
  onToggleSelect?: (id: number, shiftKey: boolean) => void;
  queueId?: string | null;
  canMoveUp?: boolean;
  canMoveDown?: boolean;
}) {
  const actions = useDownloadRowActions({
    status: download.status,
    downloadId: download.id,
    url: download.url,
    filePath: download.file_path,
    filename: download.file_name,
    fileExist: download.file_exist,
  });

  const isDone = download.status === Status.Completed;
  const sizeLabel =
    download.total_bytes > 0
      ? `${(download.total_bytes / (1024 * 1024)).toFixed(1)} MB`
      : download.downloaded_bytes > 0
        ? `${(download.downloaded_bytes / (1024 * 1024)).toFixed(1)} MB`
        : 'Unknown size';

  const showCheckbox = selected;
  const hasPrimaryContextAction = actions.canReveal || actions.canToggle || actions.canRetry;

  return (
    <>
      <DownloadActionDialogs
        downloadId={download.id}
        url={download.url}
        filename={download.file_name}
        fileExist={download.file_exist}
        actions={actions}
      />

      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            className={`group bg-card rounded-xl border px-4 py-3 transition-colors ${
              selected
                ? 'border-foreground/30 bg-accent/60'
                : 'border-border hover:border-foreground/20'
            }`}
          >
            <div className="flex items-center justify-between gap-3">
              <div className="flex min-w-0 flex-1 items-center gap-3">
                {onToggleSelect && (
                  <div
                    className={
                      showCheckbox
                        ? 'flex w-4 shrink-0 items-center opacity-100 transition-all duration-150'
                        : 'pointer-events-none -mr-3 flex w-0 shrink-0 items-center overflow-hidden opacity-0 transition-all duration-150 group-hover:pointer-events-auto group-hover:mr-0 group-hover:w-4 group-hover:opacity-100'
                    }
                  >
                    <Checkbox
                      checked={selected}
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleSelect(download.id, e.shiftKey);
                        (e.currentTarget as HTMLButtonElement).blur();
                      }}
                      aria-label={`Select ${download.file_name}`}
                    />
                  </div>
                )}
                <div className="text-muted-foreground border-border bg-muted/60 grid h-9 w-9 shrink-0 place-items-center rounded-lg border">
                  <FileIcon extension={download.extension} />
                </div>
                <div className="min-w-0 flex-1">
                  <h3
                    className="text-foreground truncate text-[13.5px] leading-snug font-medium"
                    title={download.file_name}
                  >
                    {download.file_name}
                  </h3>
                  {isDone && (
                    <p className="text-muted-foreground mt-0.5 flex items-center gap-1.5 text-xs tabular-nums">
                      <span className="inline-block h-1.5 w-1.5 rounded-full bg-emerald-500" />
                      Completed · {sizeLabel}
                    </p>
                  )}
                </div>
              </div>

              <ActionButtons
                fileExist={download.file_exist}
                filePath={download.file_path}
                downloadId={download.id}
                url={download.url}
                status={download.status}
                filename={download.file_name}
                queueId={queueId}
                canMoveUp={canMoveUp}
                canMoveDown={canMoveDown}
                actions={actions}
              />
            </div>

            {!isDone && (
              <div className="mt-2.5">
                <StatusAndSpeed
                  errorMessage={download.error_message}
                  id={download.id}
                  totalBytes={download.total_bytes}
                  downloadedBytes={download.downloaded_bytes}
                  status={download.status}
                />
              </div>
            )}
          </div>
        </ContextMenuTrigger>

        <ContextMenuContent className="w-auto min-w-36 text-xs whitespace-nowrap">
          {actions.canReveal ? (
            <>
              <ContextMenuItem onSelect={actions.handleOpenFile}>
                <ExternalLink className="mr-2 h-3.5 w-3.5" />
                Open file
              </ContextMenuItem>
              <ContextMenuItem onSelect={actions.handleRevealInFolder}>
                <Folder className="mr-2 h-3.5 w-3.5" />
                Show in folder
              </ContextMenuItem>
            </>
          ) : actions.canToggle ? (
            <ContextMenuItem
              disabled={actions.isResumeDisabled}
              onSelect={actions.handleToggleDownload}
            >
              {download.status === Status.Paused ? (
                <>
                  <Play className="mr-2 h-3.5 w-3.5" />
                  Resume
                </>
              ) : (
                <>
                  <Pause className="mr-2 h-3.5 w-3.5" />
                  Pause
                </>
              )}
            </ContextMenuItem>
          ) : actions.canRetry ? (
            <ContextMenuItem onSelect={actions.handleToggleDownload}>
              <RotateCw className="mr-2 h-3.5 w-3.5" />
              Retry
            </ContextMenuItem>
          ) : null}

          {hasPrimaryContextAction && <ContextMenuSeparator />}

          <ContextMenuItem onSelect={() => actions.setDetailsOpen(true)}>
            <Info className="mr-2 h-3.5 w-3.5" />
            Details
          </ContextMenuItem>
          <ContextMenuItem onSelect={actions.handleCopyUrl}>
            <Copy className="mr-2 h-3.5 w-3.5" />
            Copy link
          </ContextMenuItem>
          {actions.canRefreshUrl && (
            <ContextMenuItem onSelect={() => actions.setRefreshOpen(true)}>
              <Link2 className="mr-2 h-3.5 w-3.5" />
              Update link
            </ContextMenuItem>
          )}
          {actions.canRedownload && (
            <ContextMenuItem onSelect={actions.handleRedownload}>
              <RotateCw className="mr-2 h-3.5 w-3.5" />
              Redownload
            </ContextMenuItem>
          )}
          {actions.canRemove && (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem
                onSelect={() => actions.setConfirmOpen(true)}
                className="text-red-400 focus:text-red-300"
              >
                <Trash2 className="mr-2 h-3.5 w-3.5 text-red-400" />
                Delete
              </ContextMenuItem>
            </>
          )}
        </ContextMenuContent>
      </ContextMenu>
    </>
  );
}

export default memo(DownloadItem);

'use client';

import { invoke } from '@tauri-apps/api/core';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';

import { Check, Copy, ExternalLink, Folder, ShieldCheck, X } from '@/components/icons';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';

import type { DownloadType } from './types';

interface DownloadChunkDto {
  download_id: number;
  chunk_index: number;
  start_byte: number;
  end_byte: number;
  downloaded_bytes: number;
}

interface DownloadDetailsDto {
  download: DownloadType;
  engine: string;
  chunks: DownloadChunkDto[];
}

interface FileChecksumDto {
  sha256: string;
  blake3: string;
  size_bytes: number;
}

function fmtBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

export function DownloadDetailsDialog({
  open,
  onOpenChange,
  downloadId,
  fileName,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  downloadId: number;
  fileName: string;
}) {
  const [details, setDetails] = useState<DownloadDetailsDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [checksum, setChecksum] = useState<FileChecksumDto | null>(null);
  const [hashing, setHashing] = useState(false);
  const [expectedHash, setExpectedHash] = useState('');
  const [copiedField, setCopiedField] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setLoading(true);
    setChecksum(null);
    invoke<DownloadDetailsDto>('get_download_details', { id: downloadId })
      .then(setDetails)
      .catch((err) => {
        toast.error('Failed to load download details', { description: String(err) });
      })
      .finally(() => setLoading(false));
  }, [open, downloadId]);

  const copyValue = async (key: string, val: string) => {
    try {
      await navigator.clipboard.writeText(val);
      setCopiedField(key);
      setTimeout(() => setCopiedField((prev) => (prev === key ? null : prev)), 1500);
    } catch {
      toast.error('Failed to copy to clipboard');
    }
  };

  const handleComputeChecksum = async () => {
    const path = details?.download.file_path;
    if (!path) return;
    setHashing(true);
    try {
      const res = await invoke<FileChecksumDto>('compute_file_checksum', { path });
      setChecksum(res);
    } catch (err) {
      toast.error('Checksum failed', { description: String(err) });
    } finally {
      setHashing(false);
    }
  };

  const normalizedExpected = expectedHash.trim().toLowerCase();
  const hashMatchState = (() => {
    if (!checksum || !normalizedExpected) return null;
    if (checksum.sha256 === normalizedExpected) return 'SHA-256 match';
    if (checksum.blake3 === normalizedExpected) return 'BLAKE3 match';
    return 'mismatch';
  })();

  const dl = details?.download;
  const engineLabel =
    details?.engine === 'aria2' ? 'aria2c' : details?.engine === 'ytdlp' ? 'yt-dlp' : 'Rust Native';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="border-border bg-card overflow-hidden sm:max-w-xl">
        <DialogHeader className="min-w-0">
          <DialogTitle className="truncate pr-6 text-sm font-semibold">{fileName}</DialogTitle>
          <DialogDescription className="text-muted-foreground text-xs">
            Transfer metadata, chunk allocation, and file checksum verification.
          </DialogDescription>
        </DialogHeader>

        {loading || !dl ? (
          <div className="text-muted-foreground py-8 text-center text-xs">
            Loading transfer details…
          </div>
        ) : (
          <div className="w-full min-w-0 space-y-4 overflow-hidden">
            <div className="grid grid-cols-3 gap-2 text-xs">
              <div className="bg-background border-border rounded-lg border px-3 py-2">
                <div className="text-muted-foreground text-[11px]">Engine</div>
                <div className="text-foreground mt-0.5 font-medium">{engineLabel}</div>
              </div>
              <div className="bg-background border-border rounded-lg border px-3 py-2">
                <div className="text-muted-foreground text-[11px]">Size</div>
                <div className="text-foreground mt-0.5 font-medium tabular-nums">
                  {dl.total_bytes > 0
                    ? `${fmtBytes(dl.downloaded_bytes)} / ${fmtBytes(dl.total_bytes)}`
                    : fmtBytes(dl.downloaded_bytes)}
                </div>
              </div>
              <div className="bg-background border-border rounded-lg border px-3 py-2">
                <div className="text-muted-foreground text-[11px]">Connections</div>
                <div className="text-foreground mt-0.5 font-medium tabular-nums">
                  {dl.chunk_count} chunk{dl.chunk_count === 1 ? '' : 's'}
                </div>
              </div>
            </div>

            <div className="min-w-0 space-y-2 text-xs">
              <div className="min-w-0">
                <div className="text-muted-foreground mb-1 text-[11px]">Source URL</div>
                <div className="bg-background border-border flex min-w-0 items-center gap-2 rounded-lg border px-2.5 py-1.5">
                  <span className="text-foreground min-w-0 flex-1 truncate font-mono text-[11px]">
                    {dl.url}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-6 shrink-0 px-2 text-[11px]"
                    onClick={() => copyValue('url', dl.url)}
                  >
                    {copiedField === 'url' ? (
                      <Check className="h-3 w-3 text-emerald-400" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                  </Button>
                </div>
              </div>

              <div className="min-w-0">
                <div className="text-muted-foreground mb-1 text-[11px]">Save Path</div>
                <div className="bg-background border-border flex min-w-0 items-center gap-1.5 rounded-lg border px-2.5 py-1.5">
                  <span
                    className="text-foreground min-w-0 flex-1 truncate font-mono text-[11px]"
                    title={dl.file_path}
                  >
                    {dl.file_path}
                  </span>
                  {dl.file_exist && (
                    <>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-6 shrink-0 px-2 text-[11px]"
                        title="Open file"
                        onClick={() => {
                          void invoke('open_download_file', { path: dl.file_path }).catch((e) =>
                            toast.error('Could not open file', { description: String(e) }),
                          );
                        }}
                      >
                        <ExternalLink className="h-3 w-3" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-6 shrink-0 px-2 text-[11px]"
                        title="Show in folder"
                        onClick={() => {
                          void invoke('reveal_download_file', { path: dl.file_path }).catch((e) =>
                            toast.error('Could not open folder', { description: String(e) }),
                          );
                        }}
                      >
                        <Folder className="h-3 w-3" />
                      </Button>
                    </>
                  )}
                </div>
              </div>
            </div>

            {details.chunks.length > 0 && dl.total_bytes > 0 && (
              <div>
                <div className="text-muted-foreground mb-1.5 flex items-center justify-between text-[11px]">
                  <span>Segment Map</span>
                  <span className="tabular-nums">
                    {details.chunks.length} {details.chunks.length === 1 ? 'segment' : 'segments'}
                  </span>
                </div>
                <div className="bg-background border-border flex h-2.5 gap-0.5 overflow-hidden rounded-full border p-0.5">
                  {details.chunks.map((c) => {
                    const span = Math.max(1, c.end_byte - c.start_byte + 1);
                    const ratio = Math.min(1, Math.max(0, c.downloaded_bytes / span));
                    return (
                      <div
                        key={c.chunk_index}
                        className="bg-muted h-full flex-1 overflow-hidden rounded-xs"
                        title={`Chunk #${c.chunk_index + 1}: ${Math.round(ratio * 100)}%`}
                      >
                        <div
                          className="h-full bg-white transition-all duration-300"
                          style={{ width: `${Math.round(ratio * 100)}%` }}
                        />
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="border-border bg-background space-y-2.5 rounded-xl border p-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-medium">
                  <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                  <span>File Integrity Verification</span>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 text-xs"
                  disabled={!dl.file_exist || hashing}
                  onClick={handleComputeChecksum}
                >
                  {hashing ? 'Computing…' : checksum ? 'Recompute' : 'Compute SHA-256 & BLAKE3'}
                </Button>
              </div>

              {checksum && (
                <div className="space-y-2 text-[11px]">
                  <div className="space-y-1">
                    <div className="text-muted-foreground flex items-center justify-between">
                      <span>SHA-256</span>
                      <button
                        type="button"
                        className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1"
                        onClick={() => copyValue('sha256', checksum.sha256)}
                      >
                        {copiedField === 'sha256' ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                    <div className="bg-card border-border rounded border px-2 py-1 font-mono break-all text-zinc-200 select-all">
                      {checksum.sha256}
                    </div>
                  </div>

                  <div className="space-y-1">
                    <div className="text-muted-foreground flex items-center justify-between">
                      <span>BLAKE3</span>
                      <button
                        type="button"
                        className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1"
                        onClick={() => copyValue('blake3', checksum.blake3)}
                      >
                        {copiedField === 'blake3' ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                    <div className="bg-card border-border rounded border px-2 py-1 font-mono break-all text-zinc-200 select-all">
                      {checksum.blake3}
                    </div>
                  </div>

                  <div className="pt-1">
                    <Input
                      value={expectedHash}
                      onChange={(e) => setExpectedHash(e.target.value)}
                      placeholder="Paste expected SHA-256 or BLAKE3 hash to verify…"
                      className="h-8 font-mono text-[11px]"
                    />
                    {hashMatchState && (
                      <div
                        className={`mt-1.5 flex items-center gap-1.5 text-xs font-medium ${
                          hashMatchState === 'mismatch' ? 'text-red-400' : 'text-emerald-400'
                        }`}
                      >
                        {hashMatchState === 'mismatch' ? (
                          <>
                            <X className="h-3.5 w-3.5" /> Hash mismatch — file does not match
                          </>
                        ) : (
                          <>
                            <Check className="h-3.5 w-3.5" /> Verified ({hashMatchState})
                          </>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

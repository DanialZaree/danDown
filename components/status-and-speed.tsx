'use client';

import { listen } from '@tauri-apps/api/event';
import { clsx } from 'clsx';
import { memo, useEffect, useMemo, useRef, useState } from 'react';

import { ChevronDown, ChevronUp } from '@/components/icons';

import { SpeedChart, type SpeedPoint } from './speed-chart';
import { Status } from './types';

interface SpeedAndRemaining {
  speed: number;
  remaining_time: number;
}

const MAX_POINTS = 120; // 60 seconds @ 500ms
const SAMPLE_INTERVAL_MS = 500;

function fmtThroughputKB(kb: number) {
  const mb = kb / 1000;
  const gb = mb / 1000;
  if (gb >= 1) return `${gb.toFixed(1)} GB/s`;
  if (mb >= 1) return `${mb.toFixed(1)} MB/s`;
  return `${Math.max(0, kb).toFixed(0)} KB/s`;
}

function fmtRemaining(s: number) {
  if (!s || s <= 0 || !Number.isFinite(s)) return '--';
  const total = Math.round(s);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}

function StatusAndSpeed({
  id,
  totalBytes,
  status,
  errorMessage,
  downloadedBytes: initialDownloadedBytes,
}: {
  id: number;
  totalBytes: number;
  status: Status;
  downloadedBytes: number;
  errorMessage: string;
}) {
  const [downloadedBytes, setDownloadedBytes] = useState(initialDownloadedBytes);
  const [wroteBytes, setWroteBytes] = useState(initialDownloadedBytes);
  const [sr, setSr] = useState<SpeedAndRemaining>({ speed: 0, remaining_time: 0 });
  const [diskSpeedKB, setDiskSpeedKB] = useState(0);
  const [lastNetKB, setLastNetKB] = useState(0);
  const [lastDiskKB, setLastDiskKB] = useState(0);
  const [peakNetKB, setPeakNetKB] = useState(0);

  const [series, setSeries] = useState<SpeedPoint[]>([]);
  const [totalSamples, setTotalSamples] = useState(0);
  const [showChart, setShowChart] = useState(true);

  const tRef = useRef(0);
  const latestNetRef = useRef(0);
  const latestDiskRef = useRef(0);

  const isWriting = status === Status.Writing;
  const isDownloading = status === Status.Downloading || status === Status.Trying;
  const isPaused = status === Status.Paused;
  const isFailed = status === Status.Failed;
  const isStreamingTelemetry = isDownloading || isWriting;

  useEffect(() => {
    const un1 = listen<number>(`downloaded_bytes_${id}`, (ev) => {
      setDownloadedBytes(ev.payload);
    });

    const un2 = listen<number>(`wrote_bytes_${id}`, (ev) => {
      setWroteBytes(ev.payload);
    });

    const un3 = listen<SpeedAndRemaining>(`speed_and_remaining_${id}`, (ev) => {
      const net = Math.max(0, ev.payload.speed ?? 0);
      latestNetRef.current = net;
      setSr({ speed: net, remaining_time: ev.payload.remaining_time ?? 0 });
      if (net > 0) setLastNetKB(net);
      setPeakNetKB((prev) => Math.max(prev, net));
    });

    const un4 = listen<number>(`disk_speed_${id}`, (ev) => {
      const disk = Math.max(0, ev.payload ?? 0);
      latestDiskRef.current = disk;
      setDiskSpeedKB(disk);
      if (disk > 0) setLastDiskKB(disk);
    });

    return () => {
      un1.then((f) => f());
      un2.then((f) => f());
      un3.then((f) => f());
      un4.then((f) => f());
    };
  }, [id]);

  useEffect(() => {
    if (!isStreamingTelemetry) return undefined;

    const pushSample = () => {
      tRef.current += 1;
      const sample: SpeedPoint = {
        t: tRef.current,
        net: latestNetRef.current,
        disk: latestDiskRef.current,
      };
      setTotalSamples((n) => n + 1);
      setSeries((old) => {
        const next = [...old, sample];
        if (next.length > MAX_POINTS) next.shift();
        return next;
      });
    };

    const timer = setInterval(pushSample, SAMPLE_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [isStreamingTelemetry]);

  useEffect(() => {
    setDownloadedBytes(initialDownloadedBytes);
    setWroteBytes(initialDownloadedBytes);
  }, [initialDownloadedBytes]);

  const progress = useMemo(() => {
    if (totalBytes <= 0) {
      return 0;
    }
    const bytes = isWriting ? wroteBytes : downloadedBytes;
    return Math.min(100, Math.round((Math.min(bytes, totalBytes) / Math.max(totalBytes, 1)) * 100));
  }, [isWriting, wroteBytes, downloadedBytes, totalBytes]);

  const currentBytes = isWriting ? wroteBytes : downloadedBytes;
  const currentMB = (currentBytes / (1024 * 1024)).toFixed(1);
  const totalMB = (totalBytes / (1024 * 1024)).toFixed(1);

  const fillColor = isFailed
    ? '#ef4444'
    : isPaused
      ? '#5f7396'
      : isWriting
        ? '#a855f7'
        : isDownloading
          ? '#3b82f6'
          : '#52525b';

  const etaLabel = fmtRemaining(sr.remaining_time);
  const displayNetKB = isPaused ? lastNetKB : sr.speed;
  const displayDiskKB = isPaused ? lastDiskKB : diskSpeedKB;
  const hasChartData = isStreamingTelemetry || (isPaused && series.length > 0);

  const isActivelyTransferring = isDownloading && (currentBytes > 0 || sr.speed > 0);
  const isIndeterminate = totalBytes <= 0 && isActivelyTransferring;

  return (
    <div className="space-y-2">
      <div
        className="h-[5px] w-full overflow-hidden rounded-full bg-[#2a2a2d]"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={progress}
      >
        <div
          className={clsx('h-full rounded-full transition-[width,background-color] duration-200', {
            'animate-pulse': isIndeterminate,
          })}
          style={{
            width: `${isIndeterminate ? 35 : progress}%`,
            backgroundColor: fillColor,
          }}
        />
      </div>

      <div className="flex items-center justify-between gap-3 text-xs tabular-nums">
        <span className="text-muted-foreground truncate">
          {totalBytes > 0 ? `${currentMB} of ${totalMB} MB · ${progress}%` : `${currentMB} MB`}
          {isFailed && errorMessage && (
            <>
              {' · '}
              <span className="text-red-400">{errorMessage}</span>
            </>
          )}
        </span>

        <div className="flex shrink-0 items-center gap-1.5">
          {isDownloading && (
            <>
              {!showChart && sr.speed > 0 && (
                <span className="font-medium text-blue-400">{fmtThroughputKB(sr.speed)}</span>
              )}
              <span className="text-muted-foreground">
                {sr.speed > 0 && etaLabel !== '--'
                  ? `${etaLabel} left`
                  : isActivelyTransferring
                    ? 'Transferring'
                    : 'Connecting…'}
              </span>
            </>
          )}
          {isPaused && <span className="text-[#93a8cc]">Paused</span>}
          {isWriting && <span className="text-purple-400">Finalizing file…</span>}
          {status === Status.Queued && <span className="text-muted-foreground">Queued</span>}
          {isFailed && <span className="text-red-400">Failed</span>}

          {hasChartData && (
            <button
              type="button"
              onClick={() => setShowChart((prev) => !prev)}
              className="text-muted-foreground hover:text-foreground hover:bg-accent inline-flex h-5 w-5 items-center justify-center rounded transition-colors"
              title={showChart ? 'Hide telemetry chart' : 'Show telemetry chart'}
              aria-label="Toggle telemetry chart"
              aria-expanded={showChart}
            >
              {showChart ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>
          )}
        </div>
      </div>

      {showChart && hasChartData && (
        <div className="border-border mt-2.5 space-y-1.5 border-t pt-2.5">
          <div className="flex items-center justify-between gap-3 text-[11.5px] tabular-nums">
            <div className="flex items-center gap-4">
              <span className="inline-flex items-center gap-1.5">
                <span
                  className="h-2 w-2 rounded-full"
                  style={{ backgroundColor: isPaused ? '#5f7396' : '#3b82f6' }}
                />
                <span className="text-muted-foreground">Internet</span>
                <span
                  className={
                    isPaused ? 'text-muted-foreground font-medium' : 'text-foreground font-medium'
                  }
                >
                  {fmtThroughputKB(displayNetKB)}
                </span>
              </span>

              <span className="inline-flex items-center gap-1.5">
                <span
                  className="inline-block h-[2px] w-3 rounded-full"
                  style={{
                    backgroundImage: isPaused
                      ? 'repeating-linear-gradient(90deg, #64748b 0 3px, transparent 3px 5px)'
                      : 'repeating-linear-gradient(90deg, #22c55e 0 3px, transparent 3px 5px)',
                  }}
                />
                <span className="text-muted-foreground">Disk I/O</span>
                <span
                  className={
                    isPaused ? 'text-muted-foreground font-medium' : 'text-foreground font-medium'
                  }
                >
                  {fmtThroughputKB(displayDiskKB)}
                </span>
              </span>
            </div>

            {peakNetKB > 0 && (
              <span className="text-muted-foreground text-[11px]">
                Peak{' '}
                <strong className="text-foreground/85 font-medium">
                  {fmtThroughputKB(peakNetKB)}
                </strong>
              </span>
            )}
          </div>

          <SpeedChart data={series} totalSamples={totalSamples} isPaused={isPaused} />
        </div>
      )}
    </div>
  );
}

export default memo(StatusAndSpeed);

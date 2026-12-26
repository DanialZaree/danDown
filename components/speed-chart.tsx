'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';

export type SpeedPoint = { t: number; net: number; disk: number };

const VIEW_WIDTH = 560;
const VIEW_HEIGHT = 68;
const WARMUP_SAMPLES = 4;
const MIN_Y_MAX_KB = 64;

function smoothMA5(values: number[]): number[] {
  const out: number[] = [];
  for (let i = 0; i < values.length; i += 1) {
    const start = Math.max(0, i - 4);
    let sum = 0;
    for (let j = start; j <= i; j += 1) sum += values[j];
    out.push(sum / (i - start + 1));
  }
  return out;
}

function smoothEMA(values: number[], alpha = 0.42): number[] {
  if (values.length === 0) return [];
  const out: number[] = [values[0]];
  for (let i = 1; i < values.length; i += 1) {
    out.push(alpha * values[i] + (1 - alpha) * out[i - 1]);
  }
  return out;
}

function buildSmoothPath(
  values: number[],
  width: number,
  height: number,
  yMax: number,
): { line: string; area: string } {
  const padTop = 6;
  const padBottom = 4;
  const usableH = height - padTop - padBottom;
  const baseY = height - padBottom;

  if (values.length === 0) {
    const yStr = baseY.toFixed(1);
    return {
      line: `M 0 ${yStr} L ${width} ${yStr}`,
      area: `M 0 ${height} L 0 ${yStr} L ${width} ${yStr} L ${width} ${height} Z`,
    };
  }

  const n = values.length;
  const safeMax = Math.max(yMax, 1);
  const coords: Array<[number, number]> = values.map((val, i) => {
    const x = n === 1 ? width : (i / (n - 1)) * width;
    const clamped = Math.max(0, Math.min(1, val / safeMax));
    const y = padTop + usableH * (1 - clamped);
    return [x, y];
  });

  if (coords.length === 1) {
    const yStr = coords[0][1].toFixed(1);
    return {
      line: `M 0 ${yStr} L ${width} ${yStr}`,
      area: `M 0 ${height} L 0 ${yStr} L ${width} ${yStr} L ${width} ${height} Z`,
    };
  }

  let line = `M ${coords[0][0].toFixed(1)} ${coords[0][1].toFixed(1)}`;
  for (let i = 1; i < coords.length; i += 1) {
    const [x0, y0] = coords[i - 1];
    const [x1, y1] = coords[i];
    const cx = ((x0 + x1) / 2).toFixed(1);
    line += ` C ${cx} ${y0.toFixed(1)}, ${cx} ${y1.toFixed(1)}, ${x1.toFixed(1)} ${y1.toFixed(1)}`;
  }

  return {
    line,
    area: `${line} L ${width} ${height} L 0 ${height} Z`,
  };
}

export function SpeedChart({
  data,
  totalSamples,
  isPaused = false,
}: {
  data: SpeedPoint[];
  totalSamples: number;
  isPaused?: boolean;
}) {
  const uid = useId().replace(/:/g, '');
  const netGradActiveId = `netGradActive-${uid}`;
  const netGradPausedId = `netGradPaused-${uid}`;
  const diskGradActiveId = `diskGradActive-${uid}`;

  const smoothedNet = useMemo(() => smoothMA5(data.map((d) => d.net)), [data]);
  const smoothedDisk = useMemo(
    () =>
      smoothEMA(
        data.map((d) => d.disk),
        0.42,
      ),
    [data],
  );

  const targetYMax = useMemo(() => {
    const len = smoothedNet.length;
    if (len === 0) return MIN_Y_MAX_KB;
    const validStart =
      totalSamples > WARMUP_SAMPLES ? Math.max(0, WARMUP_SAMPLES - (totalSamples - len)) : 0;

    let visibleMax = 0;
    for (let i = validStart; i < len; i += 1) {
      if (smoothedNet[i] > visibleMax) visibleMax = smoothedNet[i];
      if (smoothedDisk[i] > visibleMax) visibleMax = smoothedDisk[i];
    }

    if (visibleMax === 0) {
      for (let i = 0; i < len; i += 1) {
        if (smoothedNet[i] > visibleMax) visibleMax = smoothedNet[i];
        if (smoothedDisk[i] > visibleMax) visibleMax = smoothedDisk[i];
      }
    }

    return Math.max(visibleMax * 1.2, MIN_Y_MAX_KB);
  }, [smoothedNet, smoothedDisk, totalSamples]);

  const displayedYMaxRef = useRef(MIN_Y_MAX_KB);
  const [displayedYMax, setDisplayedYMax] = useState(MIN_Y_MAX_KB);

  useEffect(() => {
    const startVal = displayedYMaxRef.current;
    const endVal = targetYMax;
    if (Math.abs(endVal - startVal) < 0.5) {
      displayedYMaxRef.current = endVal;
      setDisplayedYMax(endVal);
      return;
    }

    let rafId = 0;
    const startTs = performance.now();
    const duration = 280;

    const step = (now: number) => {
      const t = Math.min(1, (now - startTs) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      const next = startVal + (endVal - startVal) * eased;
      displayedYMaxRef.current = next;
      setDisplayedYMax(next);
      if (t < 1) {
        rafId = requestAnimationFrame(step);
      } else {
        displayedYMaxRef.current = endVal;
        setDisplayedYMax(endVal);
      }
    };

    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [targetYMax]);

  const netPaths = useMemo(
    () => buildSmoothPath(smoothedNet, VIEW_WIDTH, VIEW_HEIGHT, displayedYMax),
    [smoothedNet, displayedYMax],
  );

  const diskPaths = useMemo(
    () => buildSmoothPath(smoothedDisk, VIEW_WIDTH, VIEW_HEIGHT, displayedYMax),
    [smoothedDisk, displayedYMax],
  );

  return (
    <div className="bg-muted/35 pointer-events-none relative w-full overflow-hidden rounded-md">
      <svg
        viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
        preserveAspectRatio="none"
        className="block h-[68px] w-full overflow-visible"
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={netGradActiveId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#3b82f6" stopOpacity="0.22" />
            <stop offset="100%" stopColor="#3b82f6" stopOpacity="0" />
          </linearGradient>
          <linearGradient id={netGradPausedId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#5f7396" stopOpacity="0.16" />
            <stop offset="100%" stopColor="#5f7396" stopOpacity="0" />
          </linearGradient>
          <linearGradient id={diskGradActiveId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#22c55e" stopOpacity="0.08" />
            <stop offset="100%" stopColor="#22c55e" stopOpacity="0" />
          </linearGradient>
        </defs>

        {[14, 34, 54].map((y) => (
          <line
            key={y}
            x1="0"
            y1={y}
            x2={VIEW_WIDTH}
            y2={y}
            stroke="rgba(255,255,255,0.045)"
            strokeWidth="1"
            vectorEffect="non-scaling-stroke"
          />
        ))}

        <path d={diskPaths.area} fill={isPaused ? 'none' : `url(#${diskGradActiveId})`} />
        <path
          d={netPaths.area}
          fill={isPaused ? `url(#${netGradPausedId})` : `url(#${netGradActiveId})`}
        />
        <path
          d={diskPaths.line}
          fill="none"
          stroke={isPaused ? '#64748b' : '#22c55e'}
          strokeWidth="1.5"
          strokeDasharray="4 3"
          strokeOpacity={isPaused ? 0.6 : 0.92}
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
        <path
          d={netPaths.line}
          fill="none"
          stroke={isPaused ? '#5f7396' : '#3b82f6'}
          strokeWidth="1.85"
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
    </div>
  );
}

'use client';

import type React from 'react';

export interface YtdlpStatusInfo {
  available: boolean;
  binary_path: string | null;
  version: string | null;
  ffmpeg_available: boolean;
  message: string;
}

export function SettingRow({
  title,
  description,
  stacked = false,
  children,
}: {
  title: string;
  description?: string;
  stacked?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div
      className={
        stacked
          ? 'flex flex-col gap-3 px-5 py-3.5'
          : 'flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5 px-5 py-3.5 lg:flex-nowrap'
      }
    >
      <div className="min-w-0 flex-1 pr-2">
        <div className="text-foreground text-[13px] font-medium">{title}</div>
        {description && (
          <p className="text-muted-foreground mt-0.5 text-xs break-words" title={description}>
            {description}
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}

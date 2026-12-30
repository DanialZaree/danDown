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
  children,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5 px-5 py-3.5 sm:flex-nowrap">
      <div className="min-w-0 flex-1 pr-2">
        <div className="text-foreground text-[13px] font-medium">{title}</div>
        {description && (
          <p className="text-muted-foreground mt-0.5 truncate text-xs" title={description}>
            {description}
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </div>
  );
}

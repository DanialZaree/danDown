'use client';

import { type } from '@tauri-apps/plugin-os';
import { clsx } from 'clsx';
import { useEffect, useLayoutEffect, useState } from 'react';

import { AppContextMenu } from '@/components/app-context-menu';
import { DownloadProvider } from '@/components/download-context';
import AppSidebar from '@/components/sidebar';
import { ThemeProvider } from '@/components/theme-provider';
import { SidebarProvider } from '@/components/ui/sidebar';
import { Toaster } from '@/components/ui/sonner';

import type { OsType } from '@tauri-apps/plugin-os';
import type React from 'react';

import './globals.css';

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const [OS, setOS] = useState<OsType>('windows');

  useLayoutEffect(() => {
    if (typeof window !== 'undefined' && '__TAURI_OS_PLUGIN_INTERNALS__' in window) {
      try {
        setOS(type());
      } catch {
        setOS('windows');
      }
    }
  }, []);

  useEffect(() => {
    const onAuxClick = (e: MouseEvent) => {
      if (e.button === 1 && (e.target as HTMLElement | null)?.closest('a')) {
        e.preventDefault();
      }
    };
    const onClick = (e: MouseEvent) => {
      if (
        (e.ctrlKey || e.shiftKey || e.metaKey) &&
        (e.target as HTMLElement | null)?.closest('a')
      ) {
        e.preventDefault();
      }
    };
    document.addEventListener('auxclick', onAuxClick, true);
    document.addEventListener('click', onClick, true);

    // macOS WKWebView safeguard: Radix Dialog/Select/ContextMenu can occasionally leave
    // `pointer-events: none` stuck on <body> after closing during a download state update,
    // which makes every button in the app unclickable. Automatically clear it when no modal is open.
    let clearTimer: ReturnType<typeof setTimeout> | null = null;
    const ensureBodyClickable = () => {
      if (document.body.style.pointerEvents !== 'none') return;
      if (clearTimer) clearTimeout(clearTimer);
      clearTimer = setTimeout(() => {
        const hasOpenLayer = Boolean(
          document.querySelector(
            '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], [role="menu"][data-state="open"], [role="listbox"][data-state="open"], [data-radix-popper-content-wrapper]',
          ),
        );
        if (!hasOpenLayer && document.body.style.pointerEvents === 'none') {
          document.body.style.pointerEvents = '';
        }
      }, 120);
    };
    const bodyObserver = new MutationObserver(ensureBodyClickable);
    bodyObserver.observe(document.body, { attributes: true, attributeFilter: ['style'] });
    window.addEventListener('pointerdown', ensureBodyClickable, true);

    return () => {
      document.removeEventListener('auxclick', onAuxClick, true);
      document.removeEventListener('click', onClick, true);
      window.removeEventListener('pointerdown', ensureBodyClickable, true);
      bodyObserver.disconnect();
      if (clearTimer) clearTimeout(clearTimer);
    };
  }, []);

  return (
    <html lang="en" suppressHydrationWarning>
      <body
        className={clsx('antialiased', {
          'bg-secondary': OS === 'linux' || OS === 'windows',
          'bg-background/30': OS === 'macos',
        })}
      >
        <ThemeProvider
          attribute="class"
          defaultTheme="system"
          enableSystem
          disableTransitionOnChange
          storageKey="theme"
          themes={['light', 'dark']}
        >
          <DownloadProvider>
            <div className="h-screen w-screen overflow-hidden">
              <div
                className="fixed top-0 left-0 z-10 h-7 w-full bg-transparent"
                data-tauri-drag-region
              />
              <SidebarProvider className="flex h-screen w-screen overflow-hidden">
                <AppSidebar />

                <main className="flex h-screen min-w-0 flex-1 flex-col py-2 pr-2.5">
                  <div className="bg-background border-border relative flex h-full min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto rounded-xl border">
                    {children}
                    <AppContextMenu />
                    <Toaster />
                  </div>
                </main>
              </SidebarProvider>
            </div>
          </DownloadProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}

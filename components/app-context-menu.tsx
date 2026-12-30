'use client';

import { openUrl } from '@tauri-apps/plugin-opener';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

import {
  ClipboardPaste,
  Copy,
  Download,
  ExternalLink,
  RefreshCw,
  Scissors,
  Settings,
  TextSelect,
  Undo2,
  X,
} from '@/components/icons';

export const CHROME_WEB_STORE_URL =
  'https://chromewebstore.google.com/detail/dandown-download-manager/jhknfnjnndeaiccohmnkoffkgffbhoab';
export const FIREFOX_ADDONS_URL = 'https://addons.mozilla.org/en-US/firefox/addon/dandown/';

interface MenuState {
  x: number;
  y: number;
  kind: 'editable' | 'selection' | 'page';
  target: HTMLInputElement | HTMLTextAreaElement | null;
  selectedText: string;
  hasSelection: boolean;
  hasValue: boolean;
  readOnly: boolean;
}

function setNativeInputValue(el: HTMLInputElement | HTMLTextAreaElement, nextValue: string) {
  const proto =
    el instanceof HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) {
    setter.call(el, nextValue);
  } else {
    el.value = nextValue;
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function isEditableElement(el: EventTarget | null): el is HTMLInputElement | HTMLTextAreaElement {
  if (el instanceof HTMLTextAreaElement) return !el.disabled;
  if (el instanceof HTMLInputElement) {
    const nonTextTypes = new Set([
      'checkbox',
      'radio',
      'button',
      'submit',
      'reset',
      'range',
      'color',
      'file',
      'hidden',
    ]);
    return !el.disabled && !nonTextTypes.has(el.type);
  }
  return false;
}

export function AppContextMenu() {
  const router = useRouter();
  const pathname = usePathname();
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);

  useEffect(() => {
    const onContextMenu = (e: MouseEvent) => {
      if (e.defaultPrevented) return;
      const targetEl = e.target as HTMLElement | null;
      if (targetEl?.closest('[data-slot="context-menu-trigger"]')) {
        return;
      }

      e.preventDefault();

      if (isEditableElement(targetEl)) {
        const start = targetEl.selectionStart ?? 0;
        const end = targetEl.selectionEnd ?? 0;
        const selectedText = end > start ? targetEl.value.slice(start, end) : '';
        setMenu({
          x: e.clientX,
          y: e.clientY,
          kind: 'editable',
          target: targetEl,
          selectedText,
          hasSelection: selectedText.length > 0,
          hasValue: targetEl.value.length > 0,
          readOnly: targetEl.readOnly,
        });
        return;
      }

      const sel = window.getSelection()?.toString() || '';
      if (sel.trim().length > 0) {
        setMenu({
          x: e.clientX,
          y: e.clientY,
          kind: 'selection',
          target: null,
          selectedText: sel,
          hasSelection: true,
          hasValue: false,
          readOnly: true,
        });
        return;
      }

      setMenu({
        x: e.clientX,
        y: e.clientY,
        kind: 'page',
        target: null,
        selectedText: '',
        hasSelection: false,
        hasValue: false,
        readOnly: true,
      });
    };

    const close = () => setMenu(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    const onMouseDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        close();
      }
    };

    document.addEventListener('contextmenu', onContextMenu);
    document.addEventListener('mousedown', onMouseDown, true);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('blur', close);
    window.addEventListener('resize', close);
    return () => {
      document.removeEventListener('contextmenu', onContextMenu);
      document.removeEventListener('mousedown', onMouseDown, true);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('blur', close);
      window.removeEventListener('resize', close);
    };
  }, []);

  if (!menu) return null;

  const menuWidth = 190;
  const menuHeight = menu.kind === 'editable' ? 220 : menu.kind === 'page' ? 155 : 120;
  const left = Math.min(menu.x, Math.max(8, window.innerWidth - menuWidth - 8));
  const top = Math.min(menu.y, Math.max(8, window.innerHeight - menuHeight - 8));

  const close = () => setMenu(null);

  const handleCopy = async () => {
    const text = menu.selectedText;
    close();
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      document.execCommand('copy');
    }
  };

  const handleCut = async () => {
    const el = menu.target;
    const text = menu.selectedText;
    close();
    if (!el || !text || menu.readOnly) return;
    el.focus();
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? 0;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      // ignore clipboard write errors
    }
    const next = el.value.slice(0, start) + el.value.slice(end);
    setNativeInputValue(el, next);
    el.setSelectionRange(start, start);
  };

  const handlePaste = async () => {
    const el = menu.target;
    close();
    if (!el || menu.readOnly) return;
    el.focus();
    try {
      const clip = await navigator.clipboard.readText();
      if (!clip) return;
      const start = el.selectionStart ?? el.value.length;
      const end = el.selectionEnd ?? el.value.length;
      const next = el.value.slice(0, start) + clip + el.value.slice(end);
      setNativeInputValue(el, next);
      const pos = start + clip.length;
      el.setSelectionRange(pos, pos);
    } catch {
      document.execCommand('paste');
    }
  };

  const handleUndo = () => {
    const el = menu.target;
    close();
    if (!el || menu.readOnly) return;
    el.focus();
    document.execCommand('undo');
  };

  const handleSelectAll = () => {
    const el = menu.target;
    close();
    if (el) {
      el.focus();
      el.select();
    } else {
      document.execCommand('selectAll');
    }
  };

  const handleClear = () => {
    const el = menu.target;
    close();
    if (!el || menu.readOnly) return;
    el.focus();
    setNativeInputValue(el, '');
  };

  const itemCls =
    'focus:bg-accent hover:bg-accent hover:text-accent-foreground flex w-full cursor-default items-center justify-between gap-4 rounded-sm px-2 py-1.5 text-left text-xs transition-colors outline-none disabled:pointer-events-none disabled:opacity-40';

  return (
    <div
      ref={menuRef}
      role="menu"
      tabIndex={-1}
      style={{ left, top }}
      className="bg-popover text-popover-foreground border-border fixed z-[100] min-w-[176px] rounded-md border p-1 shadow-md select-none"
      onContextMenu={(e) => e.preventDefault()}
    >
      {menu.kind === 'editable' && (
        <>
          <button type="button" className={itemCls} disabled={menu.readOnly} onClick={handleUndo}>
            <span className="flex items-center gap-2">
              <Undo2 className="h-3.5 w-3.5 opacity-75" />
              Undo
            </span>
            <span className="text-muted-foreground text-[10px]">Ctrl+Z</span>
          </button>
          <div className="bg-border my-1 h-px" />
          <button
            type="button"
            className={itemCls}
            disabled={!menu.hasSelection || menu.readOnly}
            onClick={handleCut}
          >
            <span className="flex items-center gap-2">
              <Scissors className="h-3.5 w-3.5 opacity-75" />
              Cut
            </span>
            <span className="text-muted-foreground text-[10px]">Ctrl+X</span>
          </button>
          <button
            type="button"
            className={itemCls}
            disabled={!menu.hasSelection}
            onClick={handleCopy}
          >
            <span className="flex items-center gap-2">
              <Copy className="h-3.5 w-3.5 opacity-75" />
              Copy
            </span>
            <span className="text-muted-foreground text-[10px]">Ctrl+C</span>
          </button>
          <button type="button" className={itemCls} disabled={menu.readOnly} onClick={handlePaste}>
            <span className="flex items-center gap-2">
              <ClipboardPaste className="h-3.5 w-3.5 opacity-75" />
              Paste
            </span>
            <span className="text-muted-foreground text-[10px]">Ctrl+V</span>
          </button>
          <div className="bg-border my-1 h-px" />
          <button
            type="button"
            className={itemCls}
            disabled={!menu.hasValue}
            onClick={handleSelectAll}
          >
            <span className="flex items-center gap-2">
              <TextSelect className="h-3.5 w-3.5 opacity-75" />
              Select all
            </span>
            <span className="text-muted-foreground text-[10px]">Ctrl+A</span>
          </button>
          {menu.hasValue && !menu.readOnly && (
            <button type="button" className={itemCls} onClick={handleClear}>
              <span className="flex items-center gap-2">
                <X className="h-3.5 w-3.5 opacity-75" />
                Clear
              </span>
            </button>
          )}
        </>
      )}

      {menu.kind === 'selection' && (
        <>
          <button type="button" className={itemCls} onClick={handleCopy}>
            <span className="flex items-center gap-2">
              <Copy className="h-3.5 w-3.5 opacity-75" />
              Copy
            </span>
            <span className="text-muted-foreground text-[10px]">Ctrl+C</span>
          </button>
          <button type="button" className={itemCls} onClick={handleSelectAll}>
            <span className="flex items-center gap-2">
              <TextSelect className="h-3.5 w-3.5 opacity-75" />
              Select all
            </span>
            <span className="text-muted-foreground text-[10px]">Ctrl+A</span>
          </button>
        </>
      )}

      {menu.kind === 'page' && (
        <>
          {pathname.startsWith('/settings') ? (
            <button
              type="button"
              className={itemCls}
              onClick={() => {
                close();
                router.push('/');
              }}
            >
              <span className="flex items-center gap-2">
                <Download className="h-3.5 w-3.5 opacity-75" />
                Downloads
              </span>
            </button>
          ) : (
            <button
              type="button"
              className={itemCls}
              onClick={() => {
                close();
                router.push('/settings');
              }}
            >
              <span className="flex items-center gap-2">
                <Settings className="h-3.5 w-3.5 opacity-75" />
                Settings
              </span>
            </button>
          )}
          <button
            type="button"
            className={itemCls}
            onClick={() => {
              close();
              void openUrl(CHROME_WEB_STORE_URL).catch(() =>
                window.open(CHROME_WEB_STORE_URL, '_blank'),
              );
            }}
          >
            <span className="flex items-center gap-2">
              <ExternalLink className="h-3.5 w-3.5 opacity-75" />
              Chrome Extension
            </span>
          </button>
          <button
            type="button"
            className={itemCls}
            onClick={() => {
              close();
              void openUrl(FIREFOX_ADDONS_URL).catch(() =>
                window.open(FIREFOX_ADDONS_URL, '_blank'),
              );
            }}
          >
            <span className="flex items-center gap-2">
              <ExternalLink className="h-3.5 w-3.5 opacity-75" />
              Firefox Add-on
            </span>
          </button>
          <div className="bg-border my-1 h-px" />
          <button
            type="button"
            className={itemCls}
            onClick={() => {
              close();
              window.location.reload();
            }}
          >
            <span className="flex items-center gap-2">
              <RefreshCw className="h-3.5 w-3.5 opacity-75" />
              Refresh
            </span>
          </button>
        </>
      )}
    </div>
  );
}

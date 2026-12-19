(() => {
  if (window !== window.top) return;

  const SELECTION_HOST_ID = 'dandown-selection-pill-host';
  const URL_TEXT_RE = /(?:https?|s?ftp):\/\/[^\s"'<>]+|magnet:\?[^\s"'<>]+/gi;
  const SIZE_HINT_RE = /\b\d+(?:\.\d+)?\s*(?:B|KB|MB|GB|TB|KiB|MiB|GiB)\b/i;
  const DOWNLOADABLE_EXTS = new Set([
    'zip',
    'rar',
    '7z',
    'tar',
    'gz',
    'bz2',
    'xz',
    'iso',
    'exe',
    'msi',
    'dmg',
    'pkg',
    'deb',
    'rpm',
    'appimage',
    'apk',
    'mp4',
    'mkv',
    'webm',
    'mov',
    'avi',
    'm3u8',
    'mpd',
    'mp3',
    'flac',
    'wav',
    'ogg',
    'm4a',
    'opus',
    'pdf',
    'epub',
    'doc',
    'docx',
    'xls',
    'xlsx',
    'ppt',
    'pptx',
    'torrent',
  ]);

  // Contextual selection pill state
  let selectionPillEnabled = true;
  let ignoredDomains = [];
  let ignoredExts = [];
  let selectionShadowRoot = null;
  let selectionItems = [];
  let selectionCheckTimer = null;
  let pillFadeTimer = null;
  let lastPointer = { x: 0, y: 0 };

  function isCurrentSiteIgnored() {
    const host = (window.location.hostname || '').toLowerCase();
    return ignoredDomains.some((dom) => {
      const clean = String(dom || '')
        .trim()
        .toLowerCase();
      return clean && (host === clean || host.endsWith(`.${clean}`) || host.includes(clean));
    });
  }

  function isItemIgnored(item) {
    if (isCurrentSiteIgnored()) return true;
    const ext = String(item?.ext || '').toLowerCase();
    if (
      ext &&
      ignoredExts.some(
        (e) =>
          String(e || '')
            .trim()
            .replace(/^\./, '')
            .toLowerCase() === ext,
      )
    ) {
      return true;
    }
    return false;
  }

  chrome.storage?.local?.get?.(
    { selectionPill: true, ignoredDomains: [], ignoredExts: [] },
    (prefs) => {
      selectionPillEnabled = prefs?.selectionPill !== false;
      ignoredDomains = Array.isArray(prefs?.ignoredDomains) ? prefs.ignoredDomains : [];
      ignoredExts = Array.isArray(prefs?.ignoredExts) ? prefs.ignoredExts : [];
    },
  );

  chrome.storage?.onChanged?.addListener?.((changes, area) => {
    if (area !== 'local') return;
    if (changes.selectionPill) {
      selectionPillEnabled = changes.selectionPill.newValue !== false;
      if (!selectionPillEnabled) hideSelectionPill();
    }
    if (changes.ignoredDomains) {
      ignoredDomains = Array.isArray(changes.ignoredDomains.newValue)
        ? changes.ignoredDomains.newValue
        : [];
      if (isCurrentSiteIgnored()) hideSelectionPill();
    }
    if (changes.ignoredExts) {
      ignoredExts = Array.isArray(changes.ignoredExts.newValue) ? changes.ignoredExts.newValue : [];
    }
  });

  function extractExt(filename, rawUrl) {
    const clean = (filename || '').trim();
    const compound = clean.match(/\.(tar\.(?:gz|bz2|xz)|app\.tar\.gz)$/i);
    if (compound) return compound[1].toLowerCase();
    const single = clean.match(/\.([a-z0-9]{1,10})$/i);
    if (single) return single[1].toLowerCase();
    if (/^magnet:\?/i.test(rawUrl)) return 'torrent';
    return '';
  }

  function classifyExtCategory(ext, url) {
    if (/^magnet:\?/i.test(url)) return 'Archive';
    const tail = ext.split('.').pop() || ext;
    if (['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'iso', 'torrent'].includes(tail)) {
      return 'Archive';
    }
    if (['mp4', 'mkv', 'webm', 'mov', 'avi', 'flv', 'wmv', 'm3u8', 'mpd'].includes(tail)) {
      return 'Video';
    }
    if (['mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a', 'opus'].includes(tail)) {
      return 'Audio';
    }
    if (['exe', 'msi', 'dmg', 'pkg', 'deb', 'rpm', 'appimage', 'apk'].includes(tail)) {
      return 'Programs';
    }
    if (
      ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'csv', 'epub', 'rtf'].includes(
        tail,
      )
    ) {
      return 'Documents';
    }
    if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico'].includes(tail)) {
      return 'Images';
    }
    return 'Other';
  }

  function extractFilenameFromUrl(rawUrl) {
    if (/^magnet:\?/i.test(rawUrl)) {
      const dn = rawUrl.match(/(?:^|[?&])dn=([^&]+)/i)?.[1];
      if (dn) {
        try {
          return decodeURIComponent(dn.replace(/\+/g, ' '));
        } catch {
          return dn;
        }
      }
      return 'magnet-download';
    }
    try {
      const u = new URL(rawUrl);
      const rcd = u.searchParams.get('response-content-disposition') || u.searchParams.get('rscd');
      if (rcd) {
        const m = rcd.match(/filename\*?\s*=\s*(?:UTF-8'')?(?:"([^"]+)"|'([^']+)'|([^;]+))/i);
        const raw = (m?.[1] || m?.[2] || m?.[3] || '').trim();
        if (raw) {
          try {
            return decodeURIComponent(raw).split(/[/\\]/).pop() || raw;
          } catch {
            return raw;
          }
        }
      }
      const last = u.pathname.split('/').pop() || '';
      try {
        return decodeURIComponent(last).trim();
      } catch {
        return last.trim();
      }
    } catch {
      return '';
    }
  }

  function isOpaqueName(name) {
    const clean = (name || '').trim();
    if (!clean) return true;
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clean)) return true;
    if (/^[0-9a-f]{24,}$/i.test(clean)) return true;
    return !/\.[a-z0-9]{1,10}$/i.test(clean);
  }

  function isDownloadableUrl(ext, rawUrl) {
    if (/^magnet:\?/i.test(rawUrl)) return true;
    const tail = ext.split('.').pop() || ext;
    if (tail && DOWNLOADABLE_EXTS.has(tail)) return true;
    return /\/releases\/download\/|\/download\//i.test(rawUrl);
  }

  function extractLinksFromCurrentSelection() {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return [];

    const rawEntries = [];
    document.querySelectorAll('a[href], video[src], audio[src], source[src]').forEach((el) => {
      try {
        if (!sel.containsNode(el, true)) return;
      } catch {
        return;
      }
      const rawUrl = el.tagName === 'A' ? el.href : el.currentSrc || el.src;
      if (!rawUrl) return;
      const row = el.closest('li, tr, [role="row"], .Box-row');
      const sizeMatch = row?.textContent?.match(SIZE_HINT_RE);
      rawEntries.push({
        url: rawUrl,
        label: (el.textContent || el.getAttribute('title') || '').replace(/\s+/g, ' ').trim(),
        sizeHint: sizeMatch ? sizeMatch[0] : '',
        fromDom: true,
      });
    });

    const plainSelection = sel.toString() || '';
    const textMatches = plainSelection.match(URL_TEXT_RE) || [];
    for (const m of textMatches) {
      rawEntries.push({ url: m, label: '', sizeHint: '', fromDom: false });
    }

    const pageBase = (() => {
      try {
        const u = new URL(window.location.href);
        u.hash = '';
        return u.toString();
      } catch {
        return '';
      }
    })();

    const seen = new Set();
    const normalized = [];
    let domLinkTextLen = 0;
    let plainUrlCount = 0;

    for (const entry of rawEntries) {
      let raw = (entry.url || '').trim();
      if (!raw) continue;
      const isMagnet = /^magnet:\?/i.test(raw);
      if (!isMagnet) raw = raw.replace(/[),.;]+$/, '');

      if (!isMagnet) {
        let parsed;
        try {
          parsed = new URL(raw);
        } catch {
          continue;
        }
        if (!['http:', 'https:', 'ftp:', 'sftp:'].includes(parsed.protocol)) continue;
        if (parsed.hash && pageBase) {
          const noHash = new URL(parsed.toString());
          noHash.hash = '';
          if (noHash.toString() === pageBase) continue;
        }
        raw = parsed.toString();
      }

      if (seen.has(raw)) continue;
      seen.add(raw);

      if (entry.fromDom) domLinkTextLen += entry.label.length;
      else plainUrlCount += 1;

      const filename = extractFilenameFromUrl(raw);
      const ext = extractExt(filename, raw);
      const displayName =
        filename && !isOpaqueName(filename)
          ? filename
          : entry.label && entry.label.length <= 120
            ? entry.label
            : filename || raw;

      normalized.push({
        url: raw,
        label: entry.label,
        filename: displayName,
        ext,
        category: classifyExtCategory(ext, raw),
        sizeHint: entry.sizeHint || '',
        isDownloadable: isDownloadableUrl(ext, raw),
      });
    }

    if (normalized.length === 0) return [];

    const hasDownloadable = normalized.some((it) => it.isDownloadable);
    const totalSelLen = Math.max(1, plainSelection.replace(/\s+/g, ' ').trim().length);
    const linkDensityOk = normalized.length >= 2 && domLinkTextLen / totalSelLen >= 0.22;

    if (!hasDownloadable && plainUrlCount < 2 && !linkDensityOk) {
      return [];
    }

    return normalized;
  }

  function hideSelectionPill() {
    if (pillFadeTimer) {
      clearTimeout(pillFadeTimer);
      pillFadeTimer = null;
    }
    const existing = document.getElementById(SELECTION_HOST_ID);
    if (existing) existing.remove();
    selectionShadowRoot = null;
    selectionItems = [];
  }

  const SVG_NS = 'http://www.w3.org/2000/svg';

  function createSvg(attrs, shapes) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    for (const [k, v] of Object.entries(attrs)) {
      svg.setAttribute(k, v);
    }
    for (const [tag, shapeAttrs] of shapes) {
      const el = document.createElementNS(SVG_NS, tag);
      for (const [k, v] of Object.entries(shapeAttrs)) {
        el.setAttribute(k, v);
      }
      svg.appendChild(el);
    }
    return svg;
  }

  function buildDanDownLogoSvg(size) {
    return createSvg(
      { width: String(size), height: String(size), viewBox: '0 0 200 200', fill: 'none' },
      [
        [
          'path',
          {
            d: 'M0 99.329L100 200L200 99.329L101.333 99.329L200 0L0 0L98.667 99.329L0 99.329Z',
            'fill-rule': 'evenodd',
            'clip-rule': 'evenodd',
            fill: 'currentColor',
          },
        ],
      ],
    );
  }

  function showSelectionPill(items, x, y) {
    const visibleItems = items.filter((it) => !isItemIgnored(it));
    if (!selectionPillEnabled || visibleItems.length === 0) {
      hideSelectionPill();
      return;
    }

    if (pillFadeTimer) {
      clearTimeout(pillFadeTimer);
      pillFadeTimer = null;
    }

    selectionItems = visibleItems;
    items = visibleItems;
    let host = document.getElementById(SELECTION_HOST_ID);
    if (!host) {
      host = document.createElement('div');
      host.id = SELECTION_HOST_ID;
      host.style.position = 'fixed';
      host.style.zIndex = '2147483647';
      selectionShadowRoot = host.attachShadow({ mode: 'open' });
      document.documentElement.appendChild(host);
    }

    const left = Math.max(12, Math.min(window.innerWidth - 290, Math.round(x - 24)));
    const top = y < 56 ? Math.min(window.innerHeight - 44, Math.round(y + 18)) : Math.round(y - 44);
    host.style.left = `${left}px`;
    host.style.top = `${top}px`;

    const downloadableOnly = items.filter((it) => it.isDownloadable);
    const actionableItems = downloadableOnly.length >= 1 ? downloadableOnly : items;
    const isSingle = items.length === 1;
    const labelCount = actionableItems.length;

    const styleEl = document.createElement('style');
    styleEl.textContent = `
      .pill {
        display: inline-flex;
        align-items: center;
        height: 32px;
        padding: 0 4px;
        gap: 2px;
        background: #141416;
        border: 1px solid rgba(255, 255, 255, 0.14);
        border-radius: 9px;
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.58);
        font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
        color: #f2f2f3;
        animation: dd-pop 120ms ease-out;
        user-select: none;
      }
      @keyframes dd-pop {
        from { opacity: 0; transform: translateY(4px); }
        to { opacity: 1; transform: translateY(0); }
      }
      .act {
        all: unset;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        height: 24px;
        padding: 0 9px;
        border-radius: 6px;
        font-size: 12px;
        font-weight: 500;
        color: #f2f2f3;
        cursor: pointer;
        white-space: nowrap;
      }
      .act:hover {
        background: rgba(255, 255, 255, 0.09);
      }
      .act.muted {
        color: #a1a1aa;
      }
      .act.muted:hover {
        color: #f2f2f3;
      }
      .act.done {
        color: #4ade80;
      }
      .div {
        width: 1px;
        height: 15px;
        background: rgba(255, 255, 255, 0.1);
        margin: 0 1px;
      }
      svg {
        flex-shrink: 0;
      }
    `;

    const pillEl = document.createElement('div');
    pillEl.className = 'pill';
    pillEl.id = 'dd-sel-pill';

    const mainBtn = document.createElement('button');
    mainBtn.className = 'act';
    mainBtn.id = 'dd-sel-main';
    mainBtn.type = 'button';
    const mainLabel = document.createElement('span');
    mainLabel.textContent = isSingle
      ? 'Download with danDown'
      : `Download ${labelCount} link${labelCount === 1 ? '' : 's'}`;
    mainBtn.append(buildDanDownLogoSvg(12), mainLabel);
    pillEl.appendChild(mainBtn);

    let quickBtn = null;
    if (!isSingle) {
      const divider = document.createElement('span');
      divider.className = 'div';
      quickBtn = document.createElement('button');
      quickBtn.className = 'act muted';
      quickBtn.id = 'dd-sel-quick';
      quickBtn.type = 'button';
      quickBtn.title = 'Send directly to danDown without popup';
      const boltSvg = createSvg(
        {
          width: '12',
          height: '12',
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          'stroke-width': '2.1',
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
        },
        [['polygon', { points: '13 2 3 14 12 14 11 22 21 10 12 10 13 2' }]],
      );
      const quickLabel = document.createElement('span');
      quickLabel.textContent = 'Queue now';
      quickBtn.append(boltSvg, quickLabel);
      pillEl.append(divider, quickBtn);
    }

    selectionShadowRoot.replaceChildren(styleEl, pillEl);

    pillEl.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
    });

    mainBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const snapshot = [...selectionItems];
      hideSelectionPill();
      if (snapshot.length === 1) {
        const single = snapshot[0];
        chrome.runtime.sendMessage({
          type: 'OPEN_CAPTURE_POPUP',
          url: single.url,
          originalUrl: single.url,
          referrer: window.location.href,
          title: single.filename,
          filename: single.ext ? single.filename : '',
          kind: 'Link',
        });
      } else {
        chrome.runtime.sendMessage({
          type: 'OPEN_BATCH_WITH_ITEMS',
          items: snapshot,
          referrer: window.location.href,
          pageTitle: document.title,
          mode: 'selection',
        });
      }
    });

    if (quickBtn) {
      quickBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const queueTargets = downloadableOnly.length >= 1 ? downloadableOnly : selectionItems;
        quickBtn.textContent = 'Queueing…';
        chrome.runtime.sendMessage(
          {
            type: 'QUICK_QUEUE_SELECTION',
            items: queueTargets,
            referrer: window.location.href,
          },
          (resp) => {
            if (resp?.ok) {
              const doneSpan = document.createElement('span');
              doneSpan.className = 'act done';
              const checkSvg = createSvg(
                {
                  width: '13',
                  height: '13',
                  viewBox: '0 0 24 24',
                  fill: 'none',
                  stroke: 'currentColor',
                  'stroke-width': '2.4',
                  'stroke-linecap': 'round',
                  'stroke-linejoin': 'round',
                },
                [['polyline', { points: '20 6 9 17 4 12' }]],
              );
              doneSpan.append(checkSvg, document.createTextNode(`Queued ${resp.added} in danDown`));
              pillEl.replaceChildren(doneSpan);
              pillFadeTimer = setTimeout(hideSelectionPill, 1300);
            } else {
              hideSelectionPill();
            }
          },
        );
      });
    }
  }

  function scheduleSelectionEvaluation(anchorPoint) {
    if (!selectionPillEnabled) return;
    if (selectionCheckTimer) clearTimeout(selectionCheckTimer);
    selectionCheckTimer = setTimeout(() => {
      const active = document.activeElement;
      if (
        active &&
        (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)
      ) {
        hideSelectionPill();
        return;
      }

      const items = extractLinksFromCurrentSelection();
      if (items.length === 0) {
        hideSelectionPill();
        return;
      }

      let x = anchorPoint?.x || 0;
      let y = anchorPoint?.y || 0;
      if (!x && !y) {
        try {
          const rect = window.getSelection().getRangeAt(0).getBoundingClientRect();
          x = rect.right;
          y = rect.top;
        } catch {
          x = window.innerWidth / 2;
          y = 80;
        }
      }
      showSelectionPill(items, x, y);
    }, 30);
  }

  document.addEventListener('mousedown', (e) => {
    const path = e.composedPath?.() || [];
    if (path.some((n) => n?.id === SELECTION_HOST_ID)) {
      return;
    }
    lastPointer = { x: e.clientX, y: e.clientY };
    hideSelectionPill();
  });

  document.addEventListener('mouseup', (e) => {
    const path = e.composedPath?.() || [];
    if (path.some((n) => n?.id === SELECTION_HOST_ID)) {
      return;
    }
    lastPointer = { x: e.clientX, y: e.clientY };
    scheduleSelectionEvaluation(lastPointer);
  });

  document.addEventListener('keyup', (e) => {
    if (e.key === 'Escape') {
      hideSelectionPill();
      return;
    }
    if (e.shiftKey || e.key === 'Shift') {
      scheduleSelectionEvaluation(null);
    }
  });

  document.addEventListener('selectionchange', () => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) {
      hideSelectionPill();
    }
  });

  window.addEventListener('scroll', hideSelectionPill, { passive: true });

  // Alt + Left-Click any link to immediately open danDown Download File Info
  document.addEventListener(
    'click',
    (e) => {
      if (!e.altKey || e.ctrlKey || e.shiftKey || e.metaKey || e.button !== 0) return;
      const anchor = e.target?.closest?.('a[href]');
      if (!anchor?.href) return;
      if (!/^(?:https?|s?ftp):\/\/|^magnet:\?/i.test(anchor.href)) return;

      e.preventDefault();
      e.stopPropagation();
      const filename = extractFilenameFromUrl(anchor.href);
      const ext = extractExt(filename, anchor.href);
      chrome.runtime.sendMessage({
        type: 'OPEN_CAPTURE_POPUP',
        url: anchor.href,
        originalUrl: anchor.href,
        referrer: window.location.href,
        title: filename || anchor.textContent?.trim() || '',
        filename: ext ? filename : '',
        kind: 'Link',
      });
    },
    true,
  );

  // Alt+click bypasses extension interception so browser downloads directly
  document.addEventListener(
    'click',
    (e) => {
      if (!e.altKey || e.button !== 0) return;
      const anchor = e.target?.closest?.('a[href]');
      if (!anchor || !/^https?:\/\//i.test(anchor.href)) return;
      chrome.runtime?.sendMessage?.({ type: 'BYPASS_NEXT_DOWNLOAD' }).catch?.(() => {});
    },
    true,
  );

  // Direct DOM <video>/<audio> element sniffer for non-MSE progressive streams
  let lastScannedHref = window.location.href;
  const reportedDomUrls = new Set();

  function scanDomMedia() {
    if (window.location.href !== lastScannedHref) {
      lastScannedHref = window.location.href;
      reportedDomUrls.clear();
    }
    if (isCurrentSiteIgnored()) return;

    const mediaEls = document.querySelectorAll('video, audio');
    for (const el of mediaEls) {
      const candidates = [el.currentSrc, el.getAttribute('src')];
      for (const sourceEl of el.querySelectorAll('source[src]')) {
        candidates.push(sourceEl.getAttribute('src'));
      }
      for (const raw of candidates) {
        if (!raw || !/^https?:\/\//i.test(raw) || reportedDomUrls.has(raw)) continue;
        reportedDomUrls.add(raw);
        chrome.runtime
          ?.sendMessage?.({
            type: 'REPORT_DOM_MEDIA',
            url: raw,
            kind: el.tagName === 'AUDIO' ? 'AUDIO' : 'MEDIA',
            referrer: window.location.href,
          })
          .catch?.(() => {});
      }
    }
  }

  setTimeout(scanDomMedia, 1200);
  document.addEventListener('play', scanDomMedia, true);
  document.addEventListener('loadedmetadata', scanDomMedia, true);
  window.addEventListener('yt-navigate-finish', () => setTimeout(scanDomMedia, 900));
  window.addEventListener('popstate', () => setTimeout(scanDomMedia, 900));
})();

const BRIDGE_BASE = 'http://127.0.0.1:17890';
const sessionStore = chrome.storage?.session || chrome.storage?.local;
const WAKE_COOLDOWN_MS = 10_000;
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

const SVG_NS = 'http://www.w3.org/2000/svg';

const ICON_SHAPES = {
  Archive: [
    ['path', { d: 'M10 12v-1' }],
    ['path', { d: 'M10 18v-2' }],
    ['path', { d: 'M10 7V6' }],
    ['path', { d: 'M14 2v4a2 2 0 0 0 2 2h4' }],
    ['path', { d: 'M15.5 22H18a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v16a2 2 0 0 0 .274 1.01' }],
    ['circle', { cx: '10', cy: '20', r: '2' }],
  ],
  Video: [
    ['path', { d: 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z' }],
    ['path', { d: 'M14 2v4a2 2 0 0 0 2 2h4' }],
    ['path', { d: 'm10 11 5 3-5 3v-6Z' }],
  ],
  Audio: [
    ['path', { d: 'M17.5 22h.5a2 2 0 0 0 2-2V7l-5-5H6a2 2 0 0 0-2 2v3' }],
    ['path', { d: 'M14 2v4a2 2 0 0 0 2 2h4' }],
    [
      'path',
      {
        d: 'M2 19a2 2 0 1 1 4 0v1a2 2 0 1 1-4 0v-4a6 6 0 0 1 12 0v4a2 2 0 1 1-4 0v-1a2 2 0 1 1 4 0',
      },
    ],
  ],
  Images: [
    ['path', { d: 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z' }],
    ['path', { d: 'M14 2v4a2 2 0 0 0 2 2h4' }],
    ['circle', { cx: '10', cy: '12', r: '2' }],
    ['path', { d: 'm20 17-1.296-1.296a2.41 2.41 0 0 0-3.408 0L9 22' }],
  ],
  Documents: [
    ['path', { d: 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z' }],
    ['path', { d: 'M14 2v4a2 2 0 0 0 2 2h4' }],
    ['path', { d: 'M10 9H8' }],
    ['path', { d: 'M16 13H8' }],
    ['path', { d: 'M16 17H8' }],
  ],
  Programs: [
    ['path', { d: 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z' }],
    ['path', { d: 'M14 2v4a2 2 0 0 0 2 2h4' }],
    ['path', { d: 'm10 13-2 2 2 2' }],
    ['path', { d: 'm14 17 2-2-2-2' }],
  ],
  Other: [
    ['path', { d: 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z' }],
    ['path', { d: 'M14 2v4a2 2 0 0 0 2 2h4' }],
  ],
};

function buildCategoryIconSvg(category) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  const shapes = ICON_SHAPES[category] || ICON_SHAPES.Other;
  for (const [tag, attrs] of shapes) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      el.setAttribute(k, v);
    }
    svg.appendChild(el);
  }
  return svg;
}

const params = new URLSearchParams(window.location.search);
const batchId = params.get('id');

const filterTabsEl = document.getElementById('filter-tabs');
const searchEl = document.getElementById('search-input');
const selectAllEl = document.getElementById('select-all-visible');
const selectionLabelEl = document.getElementById('selection-label');
const linksBodyEl = document.getElementById('links-body');
const saveDirEl = document.getElementById('save-dir');
const btnBrowse = document.getElementById('btn-browse');
const errorEl = document.getElementById('batch-error');
const footerMetaEl = document.getElementById('footer-meta');
const btnLater = document.getElementById('btn-later');
const btnCancel = document.getElementById('btn-cancel');
const btnDownload = document.getElementById('btn-download');

let batchSession = null;
let items = [];
const selectedUrls = new Set();
let activeExtFilter = '';
let searchQuery = '';
let lastClickedIdx = -1;
let defaultChunkCount = 8;
let multipleHosts = false;
let singleHost = '';
let wakeInFlight = null;
let lastWakeAttemptAt = 0;

function normalizeFilterExt(ext) {
  const lower = (ext || '').toLowerCase();
  if (!lower) return '';
  if (lower === 'app.tar.gz') return 'tar.gz';
  return lower;
}

function isDownloadableItem(item) {
  if (/^magnet:\?/i.test(item.url)) return true;
  const tail = (item.ext || '').toLowerCase().split('.').pop();
  return Boolean(tail && DOWNLOADABLE_EXTS.has(tail));
}

function parseSizeHintBytes(hint) {
  if (!hint) return 0;
  const m = hint.match(/^(\d+(?:\.\d+)?)\s*(B|KB|MB|GB|TB|KiB|MiB|GiB)$/i);
  if (!m) return 0;
  const val = Number.parseFloat(m[1]);
  const unit = m[2].toUpperCase();
  const mult =
    unit === 'B'
      ? 1
      : unit === 'KB' || unit === 'KIB'
        ? 1024
        : unit === 'MB' || unit === 'MIB'
          ? 1024 ** 2
          : unit === 'GB' || unit === 'GIB'
            ? 1024 ** 3
            : 1024 ** 4;
  return Number.isFinite(val) ? val * mult : 0;
}

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

function getHostLabel(url) {
  if (/^magnet:\?/i.test(url)) return 'magnet';
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

async function pingBridge(timeoutMs = 500) {
  try {
    const res = await fetch(`${BRIDGE_BASE}/ping`, {
      method: 'GET',
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function wakeDanDownInPopup() {
  if (await pingBridge(500)) return true;
  if (wakeInFlight) return wakeInFlight;

  wakeInFlight = (async () => {
    try {
      if (Date.now() - lastWakeAttemptAt >= WAKE_COOLDOWN_MS) {
        lastWakeAttemptAt = Date.now();
        const iframe = document.createElement('iframe');
        iframe.style.display = 'none';
        iframe.setAttribute('aria-hidden', 'true');
        iframe.src = 'dandown://wake';
        document.body.appendChild(iframe);
        setTimeout(() => iframe.remove(), 1500);
      }

      const deadline = Date.now() + 4500;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 350));
        if (await pingBridge(500)) return true;
      }
      return false;
    } finally {
      wakeInFlight = null;
    }
  })();

  return wakeInFlight;
}

function showError(msg) {
  if (msg) {
    errorEl.textContent = msg;
    errorEl.classList.remove('hidden');
  } else {
    errorEl.textContent = '';
    errorEl.classList.add('hidden');
  }
}

function getVisibleItems() {
  const q = searchQuery.trim().toLowerCase();
  return items.filter((item) => {
    if (activeExtFilter) {
      if (normalizeFilterExt(item.ext) !== activeExtFilter) return false;
    }
    if (!q) return true;
    return (
      (item.filename || '').toLowerCase().includes(q) ||
      item.url.toLowerCase().includes(q) ||
      (item.ext || '').toLowerCase().includes(q)
    );
  });
}

function renderFilterTabs() {
  filterTabsEl.replaceChildren();

  const extCounts = new Map();
  items.forEach((it) => {
    const key = normalizeFilterExt(it.ext);
    if (!key) return;
    extCounts.set(key, (extCounts.get(key) || 0) + 1);
  });

  const makeTab = (label, count, extKey) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    const isActive = activeExtFilter === extKey;
    btn.className = isActive ? 'seg-tab active' : 'seg-tab';
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', String(isActive));
    const labelSpan = document.createElement('span');
    labelSpan.textContent = label;
    const countSpan = document.createElement('span');
    countSpan.className = 'tab-cnt num';
    countSpan.textContent = String(count);
    btn.append(labelSpan, countSpan);
    btn.addEventListener('click', () => {
      activeExtFilter = extKey;
      lastClickedIdx = -1;
      renderFilterTabs();
      renderList();
    });
    filterTabsEl.appendChild(btn);
  };

  makeTab('All', items.length, '');

  const sortedExts = Array.from(extCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6);

  sortedExts.forEach(([extKey, count]) => {
    makeTab(`.${extKey}`, count, extKey);
  });
}

function updateCounts(visible) {
  const selCount = selectedUrls.size;
  selectionLabelEl.textContent = `${selCount} of ${items.length} selected`;

  btnDownload.textContent =
    selCount === 0 ? 'Download' : selCount === 1 ? 'Download 1 file' : `Download ${selCount} files`;
  btnDownload.disabled = selCount === 0;
  btnLater.disabled = selCount === 0;

  let totalBytes = 0;
  items.forEach((it) => {
    if (selectedUrls.has(it.url) && it.sizeHint) {
      totalBytes += parseSizeHintBytes(it.sizeHint);
    }
  });

  const metaParts = [`${selCount} file${selCount === 1 ? '' : 's'}`];
  const sizeStr = formatBytes(totalBytes);
  if (sizeStr) metaParts.push(sizeStr);
  if (!multipleHosts && singleHost) metaParts.push(singleHost);
  footerMetaEl.textContent = metaParts.join(' · ');

  const visibleSelectedCount = visible.filter((it) => selectedUrls.has(it.url)).length;
  selectAllEl.checked = visible.length > 0 && visibleSelectedCount === visible.length;
  selectAllEl.indeterminate = visibleSelectedCount > 0 && visibleSelectedCount < visible.length;
}

function renderList() {
  const visible = getVisibleItems();
  linksBodyEl.replaceChildren();

  if (visible.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-row';
    empty.textContent = 'No links match the current filter.';
    linksBodyEl.appendChild(empty);
    updateCounts(visible);
    return;
  }

  visible.forEach((item, idx) => {
    const isChecked = selectedUrls.has(item.url);
    const row = document.createElement('div');
    row.className = isChecked ? 'link-row' : 'link-row unselected';
    row.title = item.url;

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.className = 'cb';
    cb.checked = isChecked;

    const iconWrap = document.createElement('span');
    iconWrap.className = 'row-icon';
    iconWrap.appendChild(buildCategoryIconSvg(item.category));

    const name = document.createElement('span');
    name.className = 'row-name';
    name.textContent = item.filename || item.url;

    const handleToggle = (e) => {
      e.stopPropagation();
      const targetChecked = e.target === cb ? cb.checked : !selectedUrls.has(item.url);

      if (e.shiftKey && lastClickedIdx >= 0 && lastClickedIdx < visible.length) {
        const start = Math.min(lastClickedIdx, idx);
        const end = Math.max(lastClickedIdx, idx);
        for (let i = start; i <= end; i += 1) {
          if (targetChecked) selectedUrls.add(visible[i].url);
          else selectedUrls.delete(visible[i].url);
        }
        lastClickedIdx = idx;
        renderList();
        return;
      }

      if (targetChecked) selectedUrls.add(item.url);
      else selectedUrls.delete(item.url);
      cb.checked = targetChecked;
      row.classList.toggle('unselected', !targetChecked);
      lastClickedIdx = idx;
      updateCounts(visible);
    };

    cb.addEventListener('click', handleToggle);
    row.addEventListener('click', (e) => {
      if (e.target !== cb) handleToggle(e);
    });

    row.append(cb, iconWrap, name);

    if (multipleHosts) {
      const host = document.createElement('span');
      host.className = 'row-host';
      host.textContent = getHostLabel(item.url);
      row.appendChild(host);
    }

    const sizeSpan = document.createElement('span');
    sizeSpan.className = 'row-size num';
    sizeSpan.textContent = item.sizeHint || '—';
    row.appendChild(sizeSpan);

    linksBodyEl.appendChild(row);
  });

  updateCounts(visible);
}

async function submitBatch(startPaused) {
  const chosen = items.filter((it) => selectedUrls.has(it.url));
  if (chosen.length === 0) return;

  showError('');
  btnDownload.disabled = true;
  btnLater.disabled = true;
  const origText = btnDownload.textContent;

  if (!(await pingBridge(500))) {
    btnDownload.textContent = 'Waking danDown…';
    const awake = await wakeDanDownInPopup();
    if (!awake) {
      btnDownload.disabled = false;
      btnLater.disabled = false;
      btnDownload.textContent = origText;
      showError('Could not reach danDown. Make sure the desktop app is installed/running.');
      return;
    }
  }

  btnDownload.textContent = startPaused ? 'Queueing…' : 'Starting…';

  const dir = saveDirEl.value.trim();
  const payloadItems = chosen.map((it) => ({
    url: it.url,
    title: it.ext ? it.filename : undefined,
  }));

  chrome.runtime.sendMessage(
    {
      type: 'CONFIRM_BATCH_DOWNLOAD',
      batchId,
      items: payloadItems,
      referrer: batchSession?.referrer || '',
      filePath: dir || undefined,
      chunkCount: defaultChunkCount,
      startPaused,
    },
    (resp) => {
      if (resp?.ok) {
        window.close();
      } else {
        btnDownload.disabled = false;
        btnLater.disabled = false;
        btnDownload.textContent = origText;
        showError(resp?.error || 'Failed to queue selected links.');
      }
    },
  );
}

selectAllEl.addEventListener('change', () => {
  const visible = getVisibleItems();
  if (selectAllEl.checked) {
    visible.forEach((it) => selectedUrls.add(it.url));
  } else {
    visible.forEach((it) => selectedUrls.delete(it.url));
  }
  renderList();
});

searchEl.addEventListener('input', () => {
  searchQuery = searchEl.value;
  lastClickedIdx = -1;
  renderList();
});

btnBrowse.addEventListener('click', async () => {
  btnBrowse.disabled = true;
  showError('');
  try {
    if (!(await pingBridge(500))) {
      await wakeDanDownInPopup();
    }
    const res = await fetch(
      `${BRIDGE_BASE}/pick-folder?dir=${encodeURIComponent(saveDirEl.value.trim())}`,
      { method: 'POST' },
    );
    const data = await res.json().catch(() => null);
    if (res.ok && data?.ok && data.path) {
      saveDirEl.value = data.path;
    } else if (!res.ok) {
      showError(data?.message || `Folder picker error (HTTP ${res.status})`);
    }
  } catch {
    showError('Could not reach danDown to open folder picker.');
  } finally {
    btnBrowse.disabled = false;
  }
});

btnDownload.addEventListener('click', () => submitBatch(false));
btnLater.addEventListener('click', () => submitBatch(true));
btnCancel.addEventListener('click', () => {
  if (batchId) sessionStore.remove(`batch_${batchId}`);
  window.close();
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    btnCancel.click();
  }
});

async function init() {
  if (!batchId) {
    window.close();
    return;
  }

  const key = `batch_${batchId}`;
  const stored = await sessionStore.get(key);
  batchSession = stored[key];
  if (!batchSession || !Array.isArray(batchSession.items) || batchSession.items.length === 0) {
    window.close();
    return;
  }

  items = batchSession.items;
  const isSelectionMode = batchSession.mode === 'selection';
  document.title = `${isSelectionMode ? 'Download Selected Links' : 'Download All Links'} — danDown`;

  const hosts = new Set(items.map((it) => getHostLabel(it.url)).filter(Boolean));
  multipleHosts = hosts.size > 1;
  singleHost = hosts.size === 1 ? Array.from(hosts)[0] : '';

  const downloadable = items.filter(isDownloadableItem);
  if (isSelectionMode) {
    if (downloadable.length > 0) {
      downloadable.forEach((it) => selectedUrls.add(it.url));
    } else {
      items.forEach((it) => selectedUrls.add(it.url));
    }
  } else {
    downloadable.forEach((it) => selectedUrls.add(it.url));
  }

  fetch(`${BRIDGE_BASE}/defaults`)
    .then((r) => (r.ok ? r.json() : null))
    .then((defs) => {
      if (!defs) return;
      if (!saveDirEl.value.trim() && defs.default_download_dir) {
        saveDirEl.value = defs.default_download_dir;
      }
      if (defs.chunk_count) defaultChunkCount = defs.chunk_count;
    })
    .catch(() => {});

  renderFilterTabs();
  renderList();
}

init();

const BRIDGE_BASE = 'http://127.0.0.1:17890';
const $ = (id) => document.getElementById(id);

let currentTab = 'downloads';
let currentFilter = 'all';
let searchQuery = '';
let bridgeOnline = false;
let activeTabInfo = null;
let cachedDownloads = [];
let cachedMedia = [];
let currentPrefs = {};

function fmtBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

function setBridgeStatus(online) {
  bridgeOnline = online;
  const pill = $('bridge-status');
  const txt = $('bridge-status-text');
  pill.classList.toggle('online', online);
  pill.classList.toggle('offline', !online);
  txt.textContent = online ? 'Connected' : 'Bridge Offline';
}

function switchTab(tab) {
  currentTab = tab;
  for (const btn of document.querySelectorAll('.tab')) {
    btn.classList.toggle('active', btn.dataset.tab === tab);
  }
  $('panel-downloads').hidden = tab !== 'downloads';
  $('panel-page').hidden = tab !== 'page';
  $('panel-settings').hidden = tab !== 'settings';
}

function renderDownloads() {
  const container = $('downloads-list');
  const activeCount = cachedDownloads.filter((d) =>
    ['downloading', 'queued', 'trying', 'writing'].includes(d.status),
  ).length;

  const activeBadge = $('badge-active');
  if (activeCount > 0) {
    activeBadge.textContent = String(activeCount);
    activeBadge.hidden = false;
  } else {
    activeBadge.hidden = true;
  }

  if (!bridgeOnline && cachedDownloads.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    const msg = document.createElement('div');
    msg.textContent = 'danDown desktop app is not running.';
    const btnWrap = document.createElement('div');
    btnWrap.style.marginTop = '10px';
    btnWrap.style.display = 'flex';
    btnWrap.style.gap = '8px';
    btnWrap.style.justifyContent = 'center';
    const link = document.createElement('a');
    link.href = 'https://github.com/DanialZaree/downdan/releases/latest';
    link.target = '_blank';
    link.rel = 'noreferrer';
    link.className = 'btn-primary-sm';
    link.style.textDecoration = 'none';
    link.style.display = 'inline-flex';
    link.style.alignItems = 'center';
    link.textContent = 'Download danDown App';
    btnWrap.appendChild(link);
    empty.append(msg, btnWrap);
    container.replaceChildren(empty);
    return;
  }

  const q = searchQuery.trim().toLowerCase();
  const visible = cachedDownloads.filter((d) => {
    if (currentFilter === 'active') {
      if (!['downloading', 'queued', 'trying', 'writing', 'paused'].includes(d.status))
        return false;
    } else if (currentFilter === 'done') {
      if (d.status !== 'completed') return false;
    }
    if (!q) return true;
    return (
      String(d.file_name || '')
        .toLowerCase()
        .includes(q) ||
      String(d.url || '')
        .toLowerCase()
        .includes(q)
    );
  });

  if (visible.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = 'No downloads match this filter.';
    container.replaceChildren(empty);
    return;
  }

  container.textContent = '';
  for (const item of visible) {
    const card = document.createElement('div');
    card.className = 'row-card';

    const top = document.createElement('div');
    top.className = 'row-top';

    const name = document.createElement('div');
    name.className = 'row-name';
    name.textContent = item.file_name || item.url;
    name.title = item.file_name || item.url;

    const actions = document.createElement('div');
    actions.className = 'row-actions';

    if (item.status === 'downloading' || item.status === 'queued' || item.status === 'trying') {
      const pauseBtn = document.createElement('button');
      pauseBtn.type = 'button';
      pauseBtn.className = 'mini-btn';
      pauseBtn.textContent = 'Pause';
      pauseBtn.addEventListener('click', () => void controlItem(item.id, 'pause'));
      actions.appendChild(pauseBtn);
    } else if (item.status === 'paused' || item.status === 'failed') {
      const resumeBtn = document.createElement('button');
      resumeBtn.type = 'button';
      resumeBtn.className = 'mini-btn';
      resumeBtn.textContent = item.status === 'failed' ? 'Retry' : 'Resume';
      resumeBtn.addEventListener('click', () => void controlItem(item.id, 'resume'));
      actions.appendChild(resumeBtn);
    } else if (item.status === 'completed' && item.file_exist) {
      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'mini-btn';
      openBtn.textContent = 'Open';
      openBtn.addEventListener('click', () => void openItem(item.id, 'file'));

      const dirBtn = document.createElement('button');
      dirBtn.type = 'button';
      dirBtn.className = 'mini-btn';
      dirBtn.textContent = 'Folder';
      dirBtn.addEventListener('click', () => void openItem(item.id, 'folder'));
      actions.append(openBtn, dirBtn);
    }

    top.append(name, actions);

    const pct =
      item.status === 'completed'
        ? 100
        : item.total_bytes > 0
          ? Math.min(100, Math.round((item.downloaded_bytes / item.total_bytes) * 100))
          : 0;

    const track = document.createElement('div');
    track.className = 'progress-track';
    const fill = document.createElement('div');
    fill.className = `progress-fill ${
      item.status === 'completed' ? 'done' : item.status === 'failed' ? 'failed' : ''
    }`;
    fill.style.width = `${pct}%`;
    track.appendChild(fill);

    const meta = document.createElement('div');
    meta.className = 'row-meta';
    const sizeText =
      item.total_bytes > 0
        ? `${fmtBytes(item.downloaded_bytes)} / ${fmtBytes(item.total_bytes)}`
        : fmtBytes(item.downloaded_bytes);
    const statusLabel = item.status.charAt(0).toUpperCase() + item.status.slice(1);
    const leftSpan = document.createElement('span');
    leftSpan.textContent = sizeText;
    const rightSpan = document.createElement('span');
    rightSpan.textContent =
      item.total_bytes > 0 && item.status !== 'completed'
        ? `${statusLabel} · ${pct}%`
        : statusLabel;
    meta.append(leftSpan, rightSpan);

    card.append(top, track, meta);
    container.appendChild(card);
  }
}

function renderThisPage() {
  const mediaBadge = $('badge-media');
  if (cachedMedia.length > 0) {
    mediaBadge.textContent = String(cachedMedia.length);
    mediaBadge.hidden = false;
  } else {
    mediaBadge.hidden = true;
  }

  const host = activeTabInfo?.hostname || '';
  const ignoredList = Array.isArray(currentPrefs.ignoredDomains) ? currentPrefs.ignoredDomains : [];
  const isIgnored = Boolean(
    host && ignoredList.some((d) => host === d || host.endsWith(`.${d}`) || host.includes(d)),
  );

  $('page-host').textContent = host ? `Site: ${host}` : 'Active tab has no web host';
  const ignoreBtn = $('toggle-ignore-btn');
  ignoreBtn.disabled = !host;
  ignoreBtn.textContent = isIgnored ? 'Enable on site' : 'Ignore site';

  const mediaContainer = $('media-list');
  if (cachedMedia.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    const msg = document.createElement('div');
    msg.textContent =
      'No media streams detected on this tab yet. Play the video or use Grab All Links.';
    empty.appendChild(msg);
    if (activeTabInfo?.url && /^https?:\/\//i.test(activeTabInfo.url)) {
      const btnWrap = document.createElement('div');
      btnWrap.style.marginTop = '10px';
      const tryVideoBtn = document.createElement('button');
      tryVideoBtn.type = 'button';
      tryVideoBtn.className = 'btn-outline-sm';
      tryVideoBtn.textContent = 'Inspect Page Video in danDown';
      tryVideoBtn.addEventListener('click', () => {
        void chrome.runtime.sendMessage({
          type: 'OPEN_VIDEO_IN_APP',
          url: activeTabInfo.url,
        });
      });
      btnWrap.appendChild(tryVideoBtn);
      empty.appendChild(btnWrap);
    }
    mediaContainer.replaceChildren(empty);
    return;
  }

  mediaContainer.textContent = '';
  for (const m of cachedMedia) {
    const card = document.createElement('div');
    card.className = 'row-card';
    const top = document.createElement('div');
    top.className = 'row-top';

    const tag = document.createElement('span');
    tag.className = 'kind-tag';
    tag.textContent = m.type || 'MEDIA';

    const name = document.createElement('div');
    name.className = 'row-name';
    const fallbackName =
      String(m.url || '')
        .split('/')
        .pop()
        ?.split('?')[0] || m.url;
    name.textContent = m.title || fallbackName;
    name.title = m.url;

    const actions = document.createElement('div');
    actions.className = 'row-actions';

    if (m.isPageMedia) {
      if (m.isPlaylist) {
        const plBtn = document.createElement('button');
        plBtn.type = 'button';
        plBtn.className = 'mini-btn';
        plBtn.textContent = 'Select Videos';
        plBtn.addEventListener('click', async () => {
          plBtn.disabled = true;
          plBtn.textContent = 'Opening…';
          await chrome.runtime.sendMessage({
            type: 'DOWNLOAD_MEDIA_ITEM',
            item: m,
            mode: 'quality',
            pageTitle: activeTabInfo?.title || '',
            pageUrl: activeTabInfo?.url || '',
          });
          plBtn.textContent = 'Opened ✓';
          setTimeout(() => {
            plBtn.disabled = false;
            plBtn.textContent = 'Select Videos';
          }, 1500);
        });
        actions.appendChild(plBtn);
      } else {
        const dlBtn = document.createElement('button');
        dlBtn.type = 'button';
        dlBtn.className = 'mini-btn';
        dlBtn.textContent = 'Download';
        dlBtn.addEventListener('click', async () => {
          dlBtn.disabled = true;
          dlBtn.textContent = 'Starting…';
          const res = await chrome.runtime
            .sendMessage({
              type: 'DOWNLOAD_MEDIA_ITEM',
              item: m,
              mode: 'instant',
              pageTitle: activeTabInfo?.title || '',
              pageUrl: activeTabInfo?.url || '',
            })
            .catch(() => null);
          dlBtn.textContent = res?.ok ? 'Queued ✓' : 'Retry';
          if (res?.ok) {
            void pollDownloads();
          }
          setTimeout(() => {
            dlBtn.disabled = false;
            dlBtn.textContent = 'Download';
          }, 1800);
        });

        const qualBtn = document.createElement('button');
        qualBtn.type = 'button';
        qualBtn.className = 'mini-btn';
        qualBtn.textContent = 'Quality';
        qualBtn.title = 'Choose resolution, audio-only, or playlist options in danDown';
        qualBtn.addEventListener('click', async () => {
          qualBtn.disabled = true;
          qualBtn.textContent = 'Opening…';
          await chrome.runtime.sendMessage({
            type: 'DOWNLOAD_MEDIA_ITEM',
            item: m,
            mode: 'quality',
            pageTitle: activeTabInfo?.title || '',
            pageUrl: activeTabInfo?.url || '',
          });
          setTimeout(() => {
            qualBtn.disabled = false;
            qualBtn.textContent = 'Quality';
          }, 1500);
        });

        actions.append(dlBtn, qualBtn);
      }
    } else {
      const dlBtn = document.createElement('button');
      dlBtn.type = 'button';
      dlBtn.className = 'mini-btn';
      dlBtn.textContent = 'Download';
      dlBtn.addEventListener('click', () => {
        void chrome.runtime.sendMessage({
          type: 'DOWNLOAD_MEDIA_ITEM',
          item: m,
          pageTitle: activeTabInfo?.title || '',
          pageUrl: activeTabInfo?.url || '',
        });
      });
      actions.appendChild(dlBtn);
    }

    top.append(tag, name, actions);
    card.appendChild(top);
    mediaContainer.appendChild(card);
  }
}

function renderSettings() {
  $('pref-auto-intercept').checked = currentPrefs.autoIntercept !== false;
  $('pref-show-popup').checked = currentPrefs.showPopup !== false;
  $('pref-selection-pill').checked = currentPrefs.selectionPill !== false;
}

const controlBusy = new Set();

async function controlItem(id, action) {
  if (controlBusy.has(id)) return;
  controlBusy.add(id);
  try {
    await fetch(`${BRIDGE_BASE}/${action}?id=${encodeURIComponent(id)}`, { method: 'POST' }).catch(
      () => {},
    );
    await pollDownloads();
  } finally {
    controlBusy.delete(id);
  }
}

async function openItem(id, mode) {
  await fetch(`${BRIDGE_BASE}/open?id=${encodeURIComponent(id)}&mode=${encodeURIComponent(mode)}`, {
    method: 'POST',
  }).catch(() => {});
}

async function pollDownloads() {
  try {
    const res = await fetch(`${BRIDGE_BASE}/downloads`, {
      method: 'GET',
      signal: AbortSignal.timeout(900),
    });
    if (!res.ok) throw new Error('HTTP error');
    const data = await res.json();
    setBridgeStatus(true);
    cachedDownloads = Array.isArray(data?.downloads) ? data.downloads : [];
  } catch {
    setBridgeStatus(false);
  }
  renderDownloads();
}

async function loadState() {
  const res = await chrome.runtime.sendMessage({ type: 'GET_POPUP_STATE' }).catch(() => null);
  if (res?.ok) {
    setBridgeStatus(Boolean(res.bridgeOnline));
    activeTabInfo = res.tab || null;
    cachedMedia = Array.isArray(res.media) ? res.media : [];
    currentPrefs = res.prefs || {};
    renderThisPage();
    renderSettings();
  }
  await pollDownloads();
}

document.addEventListener('DOMContentLoaded', () => {
  for (const btn of document.querySelectorAll('.tab')) {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  }

  for (const chip of document.querySelectorAll('.filter-chip')) {
    chip.addEventListener('click', () => {
      currentFilter = chip.dataset.filter;
      for (const c of document.querySelectorAll('.filter-chip')) {
        c.classList.toggle('active', c === chip);
      }
      renderDownloads();
    });
  }

  $('dl-search').addEventListener('input', (e) => {
    searchQuery = e.target.value || '';
    renderDownloads();
  });

  $('open-app-btn').addEventListener('click', () => {
    fetch(`${BRIDGE_BASE}/show`, { method: 'POST' }).catch(() => {});
  });

  $('grab-links-btn').addEventListener('click', async () => {
    if (!activeTabInfo?.id) return;
    await chrome.runtime.sendMessage({
      type: 'OPEN_BATCH_FOR_TAB',
      tabId: activeTabInfo.id,
      pageUrl: activeTabInfo.url || '',
      pageTitle: activeTabInfo.title || '',
    });
  });

  $('toggle-ignore-btn').addEventListener('click', async () => {
    if (!activeTabInfo?.hostname) return;
    const res = await chrome.runtime
      .sendMessage({
        type: 'TOGGLE_SITE_IGNORE',
        hostname: activeTabInfo.hostname,
      })
      .catch(() => null);
    if (res?.ok && res.prefs) {
      currentPrefs = res.prefs;
      renderThisPage();
    }
  });

  const bindPrefToggle = (elemId, prefKey) => {
    $(elemId).addEventListener('change', async (e) => {
      const res = await chrome.runtime
        .sendMessage({
          type: 'UPDATE_EXT_PREF',
          key: prefKey,
          value: Boolean(e.target.checked),
        })
        .catch(() => null);
      if (res?.ok && res.prefs) {
        currentPrefs = res.prefs;
      }
    });
  };

  bindPrefToggle('pref-auto-intercept', 'autoIntercept');
  bindPrefToggle('pref-show-popup', 'showPopup');
  bindPrefToggle('pref-selection-pill', 'selectionPill');

  void loadState();
  const timer = setInterval(() => {
    if (currentTab === 'downloads') {
      void pollDownloads();
    }
  }, 1500);
  window.addEventListener('unload', () => clearInterval(timer));
});

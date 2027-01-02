const Rules = globalThis.RJSPInterceptRules;
const HOST_NAME = 'com.vektor.downloadmanager';
const DESKTOP_API_BASE = 'http://127.0.0.1:37419';

const statusEl = document.getElementById('status');
const badgeEl = document.getElementById('host-badge');
const speedsEl = document.getElementById('speeds');
const proxyPillEl = document.getElementById('proxy-pill');
const chipActive = document.getElementById('chip-active');
const chipRules = document.getElementById('chip-rules');
const chipRss = document.getElementById('chip-rss');
const chipConv = document.getElementById('chip-conv');
const autoToggle = document.getElementById('auto-intercept');
const siteToggle = document.getElementById('site-toggle');
const siteToggleLabel = document.getElementById('site-toggle-label');
const cookiesToggle = document.getElementById('intercept-cookies');
const urlInput = document.getElementById('url');
let currentTabHost = '';

function formatRate(bps) {
  if (!bps || bps <= 0) return '0 B/s';
  const units = ['B/s', 'KB/s', 'MB/s', 'GB/s'];
  let v = Number(bps);
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 10 || i === 0 ? 0 : 1)} ${units[i]}`;
}

function sendViaNativeHost(payload) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendNativeMessage(HOST_NAME, payload, (res) => {
        const lastErr = chrome.runtime.lastError;
        if (lastErr || !res || !res.ok) {
          resolve({ ok: false, error: lastErr ? lastErr.message : (res && res.error) || 'Unavailable' });
          return;
        }
        resolve({ ...res, via: 'native' });
      });
    } catch (err) {
      resolve({ ok: false, error: err instanceof Error ? err.message : 'Unavailable' });
    }
  });
}

async function getCookiesIfEnabled(url) {
  if (!cookiesToggle.checked || !chrome.cookies?.getAll || !/^https?:\/\//i.test(url)) return '';
  return new Promise((resolve) => {
    try {
      chrome.cookies.getAll({ url }, (cookies) => {
        void chrome.runtime.lastError;
        if (!Array.isArray(cookies) || cookies.length === 0) {
          resolve('');
          return;
        }
        resolve(
          Rules.sanitizeHeaderValue(
            cookies.filter((c) => c && c.name && typeof c.value === 'string').map((c) => `${c.name}=${c.value}`).join('; '),
          ),
        );
      });
    } catch {
      resolve('');
    }
  });
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 4500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function sendViaLocalHttp(payload) {
  try {
    if (payload && payload.ping === true) {
      const resp = await fetchWithTimeout(`${DESKTOP_API_BASE}/api/extension/status`, { cache: 'no-store' }, 2500);
      if (!resp.ok) return { ok: false, reachable: true };
      const data = await resp.json();
      return { ok: true, data, via: 'http' };
    }
    const url = Rules.normalizeInterceptUrl(payload?.url || '');
    const isMagnet = Rules.isMagnetUrl(url);
    if (!isMagnet && !/^(https?|ftps?):\/\//i.test(url)) {
      return { ok: false, reachable: true, error: 'Unsupported URL scheme.' };
    }
    const cookie = await getCookiesIfEnabled(url);
    const resp = await fetchWithTimeout(
      `${DESKTOP_API_BASE}/api/downloads/intercept`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url,
          referrer: payload?.referrer || undefined,
          cookie: cookie || undefined,
          convertFormat: payload?.convertFormat || undefined,
          userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : undefined,
        }),
      },
      8000,
    );
    if (!resp.ok) {
      const errData = await resp.json().catch(() => ({}));
      return { ok: false, reachable: true, error: errData.error || `HTTP ${resp.status}` };
    }
    return { ok: true, via: 'http' };
  } catch {
    return { ok: false, reachable: false, error: 'Open RJSP Download Manager on Windows first.' };
  }
}

async function checkHost() {
  const httpRes = await sendViaLocalHttp({ ping: true });
  if (httpRes.ok && httpRes.data) {
    const data = httpRes.data;
    badgeEl.textContent = `v${data.version || '1.23.0'}`;
    badgeEl.classList.add('ok');

    speedsEl.textContent = `↓ ${formatRate(data.totalDownloadBps)} · ↑ ${formatRate(data.totalUploadBps)}`;
    if (data.proxy?.enabled) {
      proxyPillEl.textContent = `Proxy: ${String(data.proxy.type).toUpperCase()}`;
      proxyPillEl.classList.add('ok');
    } else {
      proxyPillEl.textContent = 'Proxy: OFF';
      proxyPillEl.classList.remove('ok');
    }

    const totalActive = (data.activeDownloads || 0) + (data.activeTorrents || 0);
    chipActive.textContent = `${totalActive} Active`;
    if (totalActive > 0) chipActive.classList.add('active');

    chipRules.textContent = `${data.enabledRules || 0} Rules`;
    chipRss.textContent = `${data.enabledRssFeeds || 0} RSS`;
    chipConv.textContent = `${data.activeConversions || 0} Conv`;
    if (data.activeConversions > 0) chipConv.classList.add('active');
    return;
  }

  const nativeRes = await sendViaNativeHost({ ping: true });
  if (nativeRes.ok) {
    badgeEl.textContent = 'Native Ready';
    badgeEl.classList.add('ok');
    speedsEl.textContent = 'Desktop Running';
    return;
  }

  badgeEl.textContent = 'App Closed';
  badgeEl.classList.remove('ok');
  speedsEl.textContent = 'Engine offline';
  proxyPillEl.textContent = 'Offline';
}

function refreshSiteToggle(excludedHosts) {
  if (!currentTabHost) {
    siteToggle.disabled = true;
    siteToggle.checked = false;
    siteToggleLabel.textContent = 'No web site active';
    return;
  }
  const excluded = Rules.isHostExcluded(`https://${currentTabHost}/`, excludedHosts);
  siteToggle.disabled = false;
  siteToggle.checked = !excluded;
  siteToggleLabel.textContent = excluded ? `Paused on ${currentTabHost}` : `Active on ${currentTabHost}`;
}

chrome.storage.local.get({ autoIntercept: true, interceptCookies: true, excludedHosts: [] }, (cfg) => {
  void chrome.runtime.lastError;
  autoToggle.checked = Boolean(cfg ? cfg.autoIntercept : true);
  cookiesToggle.checked = Boolean(cfg ? cfg.interceptCookies : true);
  const excludedHosts = Array.isArray(cfg?.excludedHosts) ? cfg.excludedHosts : [];

  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    void chrome.runtime.lastError;
    const rawUrl = tabs && tabs[0] ? tabs[0].url : '';
    try {
      const parsed = new URL(rawUrl);
      if (/^https?:$/.test(parsed.protocol) && parsed.hostname) {
        currentTabHost = parsed.hostname.toLowerCase();
      }
    } catch {
      currentTabHost = '';
    }
    refreshSiteToggle(excludedHosts);
  });
});

siteToggle.addEventListener('change', () => {
  if (!currentTabHost) return;
  chrome.storage.local.get({ excludedHosts: [] }, (cfg) => {
    void chrome.runtime.lastError;
    const list = Array.isArray(cfg?.excludedHosts) ? cfg.excludedHosts.filter((h) => String(h).toLowerCase() !== currentTabHost) : [];
    const next = siteToggle.checked ? list : [...list, currentTabHost];
    chrome.storage.local.set({ excludedHosts: next }, () => {
      void chrome.runtime.lastError;
      refreshSiteToggle(next);
      statusEl.textContent = siteToggle.checked
        ? `Enabled interception on ${currentTabHost}.`
        : `Paused interception on ${currentTabHost}.`;
    });
  });
});

document.getElementById('pause-all').addEventListener('click', () => {
  statusEl.textContent = 'Pausing all transfers…';
  fetchWithTimeout(`${DESKTOP_API_BASE}/api/downloads/pause-all`, { method: 'POST' }, 4000)
    .then((r) => {
      if (!r.ok) throw new Error('failed');
      statusEl.textContent = 'Paused all downloads & torrents.';
      void checkHost();
    })
    .catch(() => {
      statusEl.textContent = 'Open RJSP Download Manager on Windows first.';
    });
});

document.getElementById('resume-all').addEventListener('click', () => {
  statusEl.textContent = 'Resuming transfers…';
  fetchWithTimeout(`${DESKTOP_API_BASE}/api/downloads/resume-all`, { method: 'POST' }, 4000)
    .then((r) => {
      if (!r.ok) throw new Error('failed');
      statusEl.textContent = 'Resumed paused downloads.';
      void checkHost();
    })
    .catch(() => {
      statusEl.textContent = 'Open RJSP Download Manager on Windows first.';
    });
});

autoToggle.addEventListener('change', () => {
  chrome.storage.local.set({ autoIntercept: autoToggle.checked }, () => {
    void chrome.runtime.lastError;
    statusEl.textContent = autoToggle.checked
      ? 'Auto-interception enabled.'
      : 'Auto-interception paused (context menu still active).';
  });
});

cookiesToggle.addEventListener('change', () => {
  chrome.storage.local.set({ interceptCookies: cookiesToggle.checked }, () => {
    void chrome.runtime.lastError;
    statusEl.textContent = cookiesToggle.checked
      ? 'Cookies will be forwarded for gated downloads.'
      : 'Cookie forwarding disabled.';
  });
});

async function dispatchUrl(url, referrer, convertFormat) {
  statusEl.textContent = 'Sending to RJSP Download Manager…';
  let res = await sendViaLocalHttp({ url, referrer, convertFormat });
  if (!res.ok && !res.reachable) {
    res = await sendViaNativeHost({ url, referrer, convertFormat });
  }
  if (!res.ok) {
    statusEl.textContent = res.error || 'Open RJSP Download Manager on Windows first.';
  } else {
    statusEl.textContent = convertFormat
      ? 'Queued & set to auto-convert to MP3.'
      : 'Queued in RJSP Download Manager.';
    urlInput.value = '';
    void checkHost();
  }
}

document.getElementById('send').addEventListener('click', () => {
  const url = urlInput.value.trim();
  if (!url) {
    statusEl.textContent = 'Enter a link first.';
    return;
  }
  void dispatchUrl(url);
});

document.getElementById('send-tab').addEventListener('click', () => {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    void chrome.runtime.lastError;
    const activeUrl = tabs && tabs[0] ? tabs[0].url : '';
    if (!activeUrl || !/^(https?|ftps?):\/\//i.test(activeUrl)) {
      statusEl.textContent = 'No downloadable URL on active tab.';
      return;
    }
    void dispatchUrl(activeUrl, activeUrl);
  });
});

document.getElementById('convert-tab-mp3').addEventListener('click', () => {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    void chrome.runtime.lastError;
    const activeUrl = tabs && tabs[0] ? tabs[0].url : '';
    if (!activeUrl || !/^(https?|ftps?):\/\//i.test(activeUrl)) {
      statusEl.textContent = 'No downloadable media URL on active tab.';
      return;
    }
    void dispatchUrl(activeUrl, activeUrl, 'mp3');
  });
});

document.getElementById('sub-rss').addEventListener('click', () => {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    void chrome.runtime.lastError;
    const activeUrl = tabs && tabs[0] ? tabs[0].url : '';
    if (!activeUrl || !/^https?:\/\//i.test(activeUrl)) {
      statusEl.textContent = 'No valid URL on active tab.';
      return;
    }
    statusEl.textContent = 'Subscribing RSS feed…';
    fetchWithTimeout(
      `${DESKTOP_API_BASE}/api/rss`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: activeUrl, name: tabs[0]?.title || undefined }),
      },
      6000,
    )
      .then((res) => res.json())
      .then((data) => {
        if (data && !data.error) {
          statusEl.textContent = `Subscribed to ${data.name || 'feed'}.`;
          void checkHost();
        } else {
          statusEl.textContent = data?.error || 'Failed to subscribe.';
        }
      })
      .catch(() => {
        statusEl.textContent = 'Open RJSP Download Manager on Windows first.';
      });
  });
});

void checkHost();

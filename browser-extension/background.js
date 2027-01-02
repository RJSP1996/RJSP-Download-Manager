/**
 * RJSP Download Manager — Browser Extension Background Worker (MV3 Chrome/Edge/Brave/Firefox)
 * Immediately pauses browser downloads and hands them off to RJSP Download Manager with
 * cookies, Referer, User-Agent, and server-determined filenames (Content-Disposition).
 */
if (typeof importScripts === 'function' && !globalThis.RJSPInterceptRules) {
  importScripts('intercept-rules.js');
}

const Rules = globalThis.RJSPInterceptRules;
const HOST_NAME = 'com.vektor.downloadmanager';
const DESKTOP_API_BASE = 'http://127.0.0.1:37419';
const DEDUP_WINDOW_MS = 4000;
const BYPASS_WINDOW_MS = 15000;

let cachedAutoIntercept = true;
let cachedInterceptCookies = true;
let cachedExcludedHosts = [];
const recentlyForwarded = new Map(); // normalizedUrl -> timestamp
const bypassUrls = new Map(); // normalizedUrl -> expiryTimestamp
const pendingDownloads = new Map(); // downloadId -> { handled, timer, item }

function loadSettingsIntoCache() {
  if (!chrome.storage?.local) return;
  chrome.storage.local.get({ autoIntercept: true, interceptCookies: true, excludedHosts: [] }, (items) => {
    void chrome.runtime.lastError;
    if (items && typeof items.autoIntercept === 'boolean') cachedAutoIntercept = items.autoIntercept;
    if (items && typeof items.interceptCookies === 'boolean') cachedInterceptCookies = items.interceptCookies;
    if (items && Array.isArray(items.excludedHosts)) cachedExcludedHosts = items.excludedHosts;
  });
}

loadSettingsIntoCache();

chrome.storage?.onChanged?.addListener((changes, areaName) => {
  if (areaName !== 'local') return;
  if (changes.autoIntercept) cachedAutoIntercept = Boolean(changes.autoIntercept.newValue);
  if (changes.interceptCookies) cachedInterceptCookies = Boolean(changes.interceptCookies.newValue);
  if (changes.excludedHosts) cachedExcludedHosts = Array.isArray(changes.excludedHosts.newValue) ? changes.excludedHosts.newValue : [];
});

function pruneMap(map, now) {
  for (const [key, ts] of map.entries()) {
    if (ts <= now) map.delete(key);
  }
}

function markBypass(rawUrl, durationMs = BYPASS_WINDOW_MS) {
  const url = Rules.normalizeInterceptUrl(rawUrl);
  if (!url) return;
  const now = Date.now();
  pruneMap(bypassUrls, now);
  bypassUrls.set(url, now + durationMs);
}

function isBypassed(rawUrl) {
  const url = Rules.normalizeInterceptUrl(rawUrl);
  if (!url) return false;
  const now = Date.now();
  const expiry = bypassUrls.get(url);
  if (!expiry) return false;
  if (expiry <= now) {
    bypassUrls.delete(url);
    return false;
  }
  return true;
}

function markForwarded(rawUrl) {
  const url = Rules.normalizeInterceptUrl(rawUrl);
  if (!url) return;
  const now = Date.now();
  pruneMap(recentlyForwarded, now);
  recentlyForwarded.set(url, now + DEDUP_WINDOW_MS);
}

function unmarkForwarded(rawUrl) {
  const url = Rules.normalizeInterceptUrl(rawUrl);
  if (!url) return;
  recentlyForwarded.delete(url);
}

function wasRecentlyForwarded(rawUrl) {
  const url = Rules.normalizeInterceptUrl(rawUrl);
  if (!url) return false;
  const now = Date.now();
  const expiry = recentlyForwarded.get(url);
  if (!expiry) return false;
  if (expiry <= now) {
    recentlyForwarded.delete(url);
    return false;
  }
  return true;
}

function getCookiesForUrl(url) {
  return new Promise((resolve) => {
    if (!cachedInterceptCookies || !chrome.cookies?.getAll || !/^https?:\/\//i.test(url)) {
      resolve('');
      return;
    }
    try {
      chrome.cookies.getAll({ url }, (cookies) => {
        void chrome.runtime.lastError;
        if (!Array.isArray(cookies) || cookies.length === 0) {
          resolve('');
          return;
        }
        const header = cookies
          .filter((c) => c && c.name && typeof c.value === 'string')
          .map((c) => `${c.name}=${c.value}`)
          .join('; ');
        resolve(Rules.sanitizeHeaderValue(header));
      });
    } catch {
      resolve('');
    }
  });
}

function sendViaNativeHost(payload) {
  return new Promise((resolve) => {
    try {
      if (!chrome.runtime?.sendNativeMessage) {
        resolve({ ok: false, error: 'Native messaging unavailable' });
        return;
      }
      chrome.runtime.sendNativeMessage(HOST_NAME, payload, (res) => {
        const lastErr = chrome.runtime.lastError;
        if (lastErr || !res || !res.ok) {
          resolve({ ok: false, error: lastErr ? lastErr.message : (res && res.error) || 'Unavailable' });
          return;
        }
        resolve(res);
      });
    } catch (err) {
      resolve({ ok: false, error: err instanceof Error ? err.message : 'Native host error' });
    }
  });
}

async function fetchWithTimeout(url, options, timeoutMs = 3000) {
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
      const resp = await fetchWithTimeout(`${DESKTOP_API_BASE}/api/health`, { method: 'GET' }, 1500);
      return { ok: resp.ok, via: 'http' };
    }

    const url = Rules.normalizeInterceptUrl(payload?.url || '');
    const isMagnet = Rules.isMagnetUrl(url);
    if (!isMagnet && !/^(https?|ftps?):\/\//i.test(url)) {
      return { ok: false, error: 'Unsupported URL scheme' };
    }

    const interceptBody = {
      url,
      source: payload?.source || undefined,
      filename: payload?.filename ? Rules.extractBasename(payload.filename) || undefined : undefined,
      referrer: payload?.referrer || undefined,
      cookie: payload?.cookie || undefined,
      userAgent: payload?.userAgent || undefined,
      mimeType: payload?.mimeType || undefined,
    };

    const resp = await fetchWithTimeout(
      `${DESKTOP_API_BASE}/api/downloads/intercept`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(interceptBody),
      },
      8000,
    );

    if (resp.status === 404) {
      // Backwards compatibility with older desktop server builds
      const fallbackEndpoint = isMagnet ? '/api/torrents/magnet' : '/api/downloads';
      const fallbackHeaders = Rules.buildBrowserHeaders({
        referrer: payload?.referrer,
        cookie: payload?.cookie,
        userAgent: payload?.userAgent,
      });
      const fallbackBody = isMagnet
        ? { magnetUri: url }
        : {
            url,
            filename: interceptBody.filename,
            customHeaders: Object.keys(fallbackHeaders).length > 0 ? fallbackHeaders : undefined,
          };
      const fbResp = await fetchWithTimeout(
        `${DESKTOP_API_BASE}${fallbackEndpoint}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(fallbackBody),
        },
        8000,
      );
      if (!fbResp.ok) {
        const errData = await fbResp.json().catch(() => ({}));
        return { ok: false, reachable: true, error: errData.error || `HTTP ${fbResp.status}` };
      }
      return { ok: true, via: 'http', engine: isMagnet ? 'torrent' : 'direct' };
    }

    if (!resp.ok) {
      const errData = await resp.json().catch(() => ({}));
      return { ok: false, reachable: true, error: errData.error || `HTTP ${resp.status}` };
    }
    const data = await resp.json().catch(() => ({}));
    return {
      ok: true,
      via: 'http',
      engine: data.engine || (isMagnet ? 'torrent' : 'direct'),
      deduplicated: Boolean(data.deduplicated),
      prompted: Boolean(data.prompted),
    };
  } catch {
    return { ok: false, reachable: false, error: 'RJSP desktop app is not running.' };
  }
}

async function sendToDesktopApp(payload) {
  const url = Rules.normalizeInterceptUrl(payload?.url || '');
  const cookie = payload?.cookie || (await getCookiesForUrl(url));
  const userAgent =
    payload?.userAgent ||
    (typeof navigator !== 'undefined' && navigator.userAgent ? navigator.userAgent : undefined);
  const enriched = {
    ...payload,
    url,
    filename: payload?.filename ? Rules.extractBasename(payload.filename) || undefined : undefined,
    cookie: cookie || undefined,
    userAgent,
  };

  // Prefer instant local HTTP first (avoids native-host process spawn latency)
  const httpRes = await sendViaLocalHttp(enriched);
  if (httpRes.ok || httpRes.reachable) return httpRes;

  const nativeRes = await sendViaNativeHost(enriched);
  if (nativeRes.ok || nativeRes.reachable) return { ...nativeRes, via: 'native' };

  return httpRes;
}

function notifyActiveTab(tabId, title, message, isSuccess = true) {
  const send = (targetTabId) => {
    if (typeof targetTabId !== 'number') return;
    try {
      chrome.tabs.sendMessage(targetTabId, { action: 'RJSP_TOAST', title, message, isSuccess }, () => {
        void chrome.runtime.lastError;
      });
    } catch {
      // Tab may not have content script injected
    }
  };
  if (typeof tabId === 'number' && tabId >= 0) {
    send(tabId);
    return;
  }
  chrome.tabs?.query({ active: true, currentWindow: true }, (tabs) => {
    void chrome.runtime.lastError;
    if (tabs && tabs[0]?.id !== undefined) send(tabs[0].id);
  });
}

function cancelAndEraseBrowserDownload(downloadId) {
  chrome.downloads.cancel(downloadId, () => {
    void chrome.runtime.lastError;
    chrome.downloads.erase({ id: downloadId }, () => {
      void chrome.runtime.lastError;
    });
  });
}

function resumeBrowserDownload(downloadId) {
  chrome.downloads.resume(downloadId, () => {
    void chrome.runtime.lastError;
  });
}

async function interceptBrowserDownloadItem(item, suggestCallback) {
  const id = item.id;
  const entry = pendingDownloads.get(id);
  if (entry?.handled) {
    if (typeof suggestCallback === 'function') suggestCallback();
    return;
  }
  if (entry?.timer) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }

  const targetUrl = item.finalUrl || item.url;
  const baseFilename = Rules.extractBasename(item.filename || '');

  if (
    !cachedAutoIntercept ||
    isBypassed(targetUrl) ||
    isBypassed(item.url) ||
    Rules.isHostExcluded(targetUrl, cachedExcludedHosts) ||
    Rules.isHostExcluded(item.referrer || '', cachedExcludedHosts) ||
    Rules.shouldSkipIntercept(targetUrl, baseFilename, item.mime)
  ) {
    pendingDownloads.delete(id);
    if (typeof suggestCallback === 'function') suggestCallback();
    resumeBrowserDownload(id);
    return;
  }

  pendingDownloads.set(id, { handled: true, timer: null, item });

  // Deduplicate if content.js already queued this exact URL moments ago
  if (wasRecentlyForwarded(targetUrl) || wasRecentlyForwarded(item.url)) {
    cancelAndEraseBrowserDownload(id);
    pendingDownloads.delete(id);
    return;
  }

  markForwarded(targetUrl);
  if (item.url && item.url !== targetUrl) markForwarded(item.url);

  const res = await sendToDesktopApp({
    url: targetUrl,
    filename: baseFilename || undefined,
    referrer: item.referrer || undefined,
    mimeType: item.mime || undefined,
  });

  pendingDownloads.delete(id);

  if (res.ok) {
    cancelAndEraseBrowserDownload(id);
    const label = baseFilename || (Rules.isTorrentFileUrl(targetUrl, baseFilename) ? 'Torrent' : 'Download');
    notifyActiveTab(item.tabId, 'RJSP Download Manager', `Intercepted: ${label}`, true);
  } else {
    // App closed, unreachable, or rejected — clear dedup & bypass so the browser download completes cleanly
    unmarkForwarded(targetUrl);
    if (item.url && item.url !== targetUrl) unmarkForwarded(item.url);
    markBypass(targetUrl);
    if (item.url && item.url !== targetUrl) markBypass(item.url);
    if (typeof suggestCallback === 'function') suggestCallback();
    resumeBrowserDownload(id);
    notifyActiveTab(
      item.tabId,
      res.reachable ? 'Download Rejected by RJSP' : 'RJSP App Closed',
      res.reachable ? (res.error || 'Continuing download in browser.') : 'Continuing download in browser.',
      false,
    );
  }
}

function registerContextMenus() {
  if (!chrome.contextMenus) return;
  chrome.contextMenus.removeAll(() => {
    void chrome.runtime.lastError;
    chrome.contextMenus.create(
      {
        id: 'vektor-send-link',
        title: 'Download with RJSP Download Manager',
        contexts: ['link', 'video', 'audio'],
      },
      () => void chrome.runtime.lastError,
    );
    chrome.contextMenus.create(
      {
        id: 'vektor-convert-mp3',
        title: 'Download & Convert to MP3 (RJSP)',
        contexts: ['link', 'video', 'audio'],
      },
      () => void chrome.runtime.lastError,
    );
    chrome.contextMenus.create(
      {
        id: 'vektor-subscribe-rss',
        title: 'Subscribe RSS Feed in RJSP',
        contexts: ['link', 'page'],
      },
      () => void chrome.runtime.lastError,
    );
  });
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get({ autoIntercept: true, interceptCookies: true }, (items) => {
    void chrome.runtime.lastError;
    const patch = {};
    if (!items || typeof items.autoIntercept !== 'boolean') patch.autoIntercept = true;
    if (!items || typeof items.interceptCookies !== 'boolean') patch.interceptCookies = true;
    if (Object.keys(patch).length > 0) {
      chrome.storage.local.set(patch, () => {
        void chrome.runtime.lastError;
      });
    }
    loadSettingsIntoCache();
  });
  registerContextMenus();
});

chrome.runtime.onStartup.addListener(() => {
  loadSettingsIntoCache();
  registerContextMenus();
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message) return false;

  if (message.action === 'BYPASS_URL' && typeof message.url === 'string') {
    markBypass(message.url, typeof message.durationMs === 'number' ? message.durationMs : BYPASS_WINDOW_MS);
    sendResponse({ ok: true });
    return false;
  }

  if (message.action === 'SUBSCRIBE_RSS' && typeof message.url === 'string') {
    fetchWithTimeout(
      `${DESKTOP_API_BASE}/api/rss`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: message.url, name: message.name || undefined }),
      },
      5000,
    )
      .then((res) => res.json())
      .then((data) => sendResponse({ ok: Boolean(data && !data.error), data }))
      .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : 'Failed' }));
    return true;
  }

  if (message.action === 'INTERCEPT_DOWNLOAD' || message.action === 'DOWNLOAD_MAGNET' || message.url) {
    const rawUrl = Rules.normalizeInterceptUrl(message.url || '');
    if (!rawUrl) {
      sendResponse({ ok: false, error: 'Missing URL' });
      return false;
    }
    if (!cachedAutoIntercept && message.source === 'click') {
      sendResponse({ ok: false, bypassed: true });
      return false;
    }
    markForwarded(rawUrl);
    sendToDesktopApp({
      url: rawUrl,
      source: message.source || undefined,
      referrer: message.referrer || sender?.tab?.url || undefined,
      filename: message.filename || undefined,
      mimeType: message.mimeType || undefined,
      convertFormat: message.convertFormat || undefined,
    })
      .then((res) => {
        if (res.ok) {
          markForwarded(rawUrl);
        } else {
          unmarkForwarded(rawUrl);
          markBypass(rawUrl, BYPASS_WINDOW_MS);
        }
        sendResponse(res);
      })
      .catch((err) => {
        unmarkForwarded(rawUrl);
        markBypass(rawUrl, BYPASS_WINDOW_MS);
        sendResponse({ ok: false, reachable: false, error: err instanceof Error ? err.message : 'Failed' });
      });
    return true;
  }

  return false;
});

if (chrome.contextMenus?.onClicked) {
  chrome.contextMenus.onClicked.addListener((info, tab) => {
    const targetUrl = info.linkUrl || info.srcUrl || info.pageUrl;
    if (!targetUrl) return;

    if (info.menuItemId === 'vektor-subscribe-rss') {
      fetchWithTimeout(
        `${DESKTOP_API_BASE}/api/rss`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: targetUrl, name: tab?.title || undefined }),
        },
        5000,
      )
        .then((res) => res.json())
        .then((data) => {
          if (data && !data.error) {
            notifyActiveTab(tab?.id, 'RSS Subscribed', `Subscribed to ${data.name || targetUrl}`, true);
          } else {
            notifyActiveTab(tab?.id, 'RSS Subscription Failed', data?.error || 'Feed could not be parsed.', false);
          }
        })
        .catch(() => {
          notifyActiveTab(tab?.id, 'RJSP App Closed', 'Open RJSP Download Manager on Windows first.', false);
        });
      return;
    }

    const convertFormat = info.menuItemId === 'vektor-convert-mp3' ? 'mp3' : undefined;
    void sendToDesktopApp({
      url: targetUrl,
      referrer: info.pageUrl || tab?.url || undefined,
      convertFormat,
    }).then((res) => {
      if (res.ok) {
        notifyActiveTab(
          tab?.id,
          'RJSP Download Manager',
          convertFormat ? 'Queued & set to auto-convert to MP3.' : 'Queued in RJSP Download Manager.',
          true,
        );
      } else {
        notifyActiveTab(
          tab?.id,
          res.reachable ? 'Download Rejected by RJSP' : 'RJSP App Closed',
          res.error || 'Open RJSP Download Manager first.',
          false,
        );
      }
    });
  });
}

if (chrome.downloads?.onCreated) {
  chrome.downloads.onCreated.addListener((item) => {
    if (!cachedAutoIntercept) return;
    const targetUrl = item.finalUrl || item.url;
    if (
      isBypassed(targetUrl) ||
      isBypassed(item.url) ||
      Rules.isHostExcluded(targetUrl, cachedExcludedHosts) ||
      Rules.isHostExcluded(item.referrer || '', cachedExcludedHosts) ||
      Rules.shouldSkipIntercept(targetUrl, Rules.extractBasename(item.filename || ''), item.mime)
    ) {
      return;
    }

    // Immediately pause the browser download to prevent racing ahead or finishing small files
    chrome.downloads.pause(item.id, () => {
      void chrome.runtime.lastError;
    });

    if (wasRecentlyForwarded(targetUrl) || wasRecentlyForwarded(item.url)) {
      cancelAndEraseBrowserDownload(item.id);
      return;
    }

    // If onDeterminingFilename is supported and filename/finalUrl isn't settled yet, wait briefly for it
    const canWaitForFilename = Boolean(chrome.downloads?.onDeterminingFilename) && !item.filename;
    if (canWaitForFilename) {
      const timer = setTimeout(() => {
        void interceptBrowserDownloadItem(item);
      }, 350);
      pendingDownloads.set(item.id, { handled: false, timer, item });
    } else {
      void interceptBrowserDownloadItem(item);
    }
  });
}

if (chrome.downloads?.onDeterminingFilename) {
  chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
    if (!cachedAutoIntercept) {
      suggest();
      return false;
    }
    const targetUrl = item.finalUrl || item.url;
    const baseFilename = Rules.extractBasename(item.filename || '');
    if (
      isBypassed(targetUrl) ||
      isBypassed(item.url) ||
      Rules.isHostExcluded(targetUrl, cachedExcludedHosts) ||
      Rules.isHostExcluded(item.referrer || '', cachedExcludedHosts) ||
      Rules.shouldSkipIntercept(targetUrl, baseFilename, item.mime)
    ) {
      suggest();
      return false;
    }

    // Make sure browser download stays paused while we hand off
    chrome.downloads.pause(item.id, () => {
      void chrome.runtime.lastError;
    });

    void interceptBrowserDownloadItem(item, suggest);
    return true; // Asynchronous suggest() if fallback to browser is needed
  });
}

const HOST_NAME = 'com.vektor.downloadmanager';
const DESKTOP_API_BASE = 'http://127.0.0.1:37419';

function shouldSkipIntercept(rawUrl, filename) {
  if (!rawUrl || !/^(https?|ftp):\/\//i.test(rawUrl)) return true;
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(rawUrl)) return true;
  if (filename && /rjsp-download-manager-.*windows-buildkit\.zip$/i.test(filename)) return true;
  if (/rjsp-download-manager-.*windows-buildkit\.zip/i.test(rawUrl)) return true;
  return false;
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
        resolve(res);
      });
    } catch (err) {
      resolve({ ok: false, error: err instanceof Error ? err.message : 'Native host error' });
    }
  });
}

async function sendViaLocalHttp(payload) {
  try {
    if (payload && payload.ping === true) {
      const resp = await fetch(`${DESKTOP_API_BASE}/api/health`);
      return { ok: resp.ok, via: 'http' };
    }
    const url = typeof payload?.url === 'string' ? payload.url.trim() : '';
    if (!/^(https?:\/\/|ftp:\/\/|magnet:\?)/i.test(url)) {
      return { ok: false, error: 'Unsupported URL scheme' };
    }
    const isMagnet = url.toLowerCase().startsWith('magnet:?');
    const endpoint = isMagnet ? '/api/torrents/magnet' : '/api/downloads';
    const bodyObj = isMagnet
      ? { magnetUri: url }
      : {
          url,
          filename: typeof payload?.filename === 'string' && payload.filename.trim() ? payload.filename.trim() : undefined,
          customHeaders:
            typeof payload?.referrer === 'string' && /^https?:\/\//i.test(payload.referrer)
              ? { Referer: payload.referrer.trim() }
              : undefined,
        };
    const resp = await fetch(`${DESKTOP_API_BASE}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(bodyObj),
    });
    if (!resp.ok) {
      const errData = await resp.json().catch(() => ({}));
      return { ok: false, error: errData.error || `HTTP ${resp.status}` };
    }
    return { ok: true, via: 'http' };
  } catch {
    return { ok: false, error: 'RJSP desktop app is not running.' };
  }
}

async function sendToDesktopApp(payload) {
  const nativeRes = await sendViaNativeHost(payload);
  if (nativeRes.ok) return { ...nativeRes, via: 'native' };
  return sendViaLocalHttp(payload);
}

function registerContextMenu() {
  if (!chrome.contextMenus) return;
  chrome.contextMenus.removeAll(() => {
    void chrome.runtime.lastError;
    chrome.contextMenus.create(
      {
        id: 'vektor-send-link',
        title: 'Download with RJSP Download Manager',
        contexts: ['link'],
      },
      () => {
        void chrome.runtime.lastError;
      },
    );
  });
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get({ autoIntercept: true }, (items) => {
    void chrome.runtime.lastError;
    if (!items || typeof items.autoIntercept !== 'boolean') {
      chrome.storage.local.set({ autoIntercept: true }, () => {
        void chrome.runtime.lastError;
      });
    }
  });
  registerContextMenu();
});

chrome.runtime.onStartup.addListener(() => {
  registerContextMenu();
});

if (chrome.contextMenus?.onClicked) {
  chrome.contextMenus.onClicked.addListener((info) => {
    if (info.menuItemId === 'vektor-send-link' && info.linkUrl) {
      void sendToDesktopApp({
        url: info.linkUrl,
        referrer: info.pageUrl || undefined,
      });
    }
  });
}

if (chrome.downloads?.onCreated) {
  chrome.downloads.onCreated.addListener((item) => {
    const targetUrl = item.finalUrl || item.url;
    if (shouldSkipIntercept(targetUrl, item.filename)) return;

    chrome.storage.local.get({ autoIntercept: true }, async (cfg) => {
      void chrome.runtime.lastError;
      if (!cfg || !cfg.autoIntercept) return;
      const res = await sendToDesktopApp({
        url: targetUrl,
        filename: item.filename || undefined,
        referrer: item.referrer || undefined,
      });
      if (res.ok && typeof item.id === 'number') {
        chrome.downloads.cancel(item.id, () => {
          void chrome.runtime.lastError;
          chrome.downloads.erase({ id: item.id }, () => {
            void chrome.runtime.lastError;
          });
        });
      }
    });
  });
}

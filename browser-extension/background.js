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

function normalizeMagnetOrUrl(raw) {
  if (!raw || typeof raw !== 'string') return '';
  let cleaned = raw.trim();
  if ((cleaned.startsWith('"') && cleaned.endsWith('"')) || (cleaned.startsWith("'") && cleaned.endsWith("'"))) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (/^magnet:\/\/\??/i.test(cleaned)) {
    cleaned = cleaned.replace(/^magnet:\/\/\??/i, 'magnet:?');
  }
  return cleaned;
}

function isMagnetUrl(url) {
  return /^magnet:\?/i.test(url) || url.includes('xt=urn:btih:');
}

async function sendViaLocalHttp(payload) {
  try {
    if (payload && payload.ping === true) {
      const resp = await fetch(`${DESKTOP_API_BASE}/api/health`);
      return { ok: resp.ok, via: 'http' };
    }
    const rawUrl = typeof payload?.url === 'string' ? payload.url : '';
    const url = normalizeMagnetOrUrl(rawUrl);
    const isMagnet = isMagnetUrl(url);

    if (!isMagnet && !/^(https?:\/\/|ftp:\/\/)/i.test(url)) {
      return { ok: false, error: 'Unsupported URL scheme' };
    }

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
  const rawUrl = typeof payload?.url === 'string' ? payload.url : '';
  const url = normalizeMagnetOrUrl(rawUrl);
  const normalizedPayload = { ...payload, url };

  const nativeRes = await sendViaNativeHost(normalizedPayload);
  if (nativeRes.ok) return { ...nativeRes, via: 'native' };
  return sendViaLocalHttp(normalizedPayload);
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

// Listen for messages from content.js (in-page magnet clicks) and popup
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message && (message.action === 'DOWNLOAD_MAGNET' || message.url)) {
    sendToDesktopApp({
      url: message.url,
      referrer: message.referrer,
      filename: message.filename,
    })
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : 'Failed' }));
    return true; // Keep message channel open for async response
  }
  return false;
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


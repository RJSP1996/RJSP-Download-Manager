const HOST_NAME = 'com.vektor.downloadmanager';
const DESKTOP_API_BASE = 'http://127.0.0.1:37419';

const statusEl = document.getElementById('status');
const badgeEl = document.getElementById('host-badge');
const autoToggle = document.getElementById('auto-intercept');
const urlInput = document.getElementById('url');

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
      return { ok: false, error: 'Unsupported URL scheme.' };
    }
    const endpoint = isMagnet ? '/api/torrents/magnet' : '/api/downloads';
    const bodyObj = isMagnet
      ? { magnetUri: url }
      : {
          url,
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
    return { ok: false, error: 'Open RJSP Download Manager on Windows first.' };
  }
}

async function checkHost() {
  const nativeRes = await sendViaNativeHost({ ping: true });
  if (nativeRes.ok) {
    badgeEl.textContent = 'Native Ready';
    badgeEl.classList.add('ok');
    return;
  }
  const httpRes = await sendViaLocalHttp({ ping: true });
  if (httpRes.ok) {
    badgeEl.textContent = 'Desktop Ready';
    badgeEl.classList.add('ok');
    return;
  }
  badgeEl.textContent = 'App Closed';
  badgeEl.classList.remove('ok');
}

chrome.storage.local.get({ autoIntercept: true }, (cfg) => {
  void chrome.runtime.lastError;
  autoToggle.checked = Boolean(cfg ? cfg.autoIntercept : true);
});

autoToggle.addEventListener('change', () => {
  chrome.storage.local.set({ autoIntercept: autoToggle.checked }, () => {
    void chrome.runtime.lastError;
    statusEl.textContent = autoToggle.checked
      ? 'Auto-interception enabled.'
      : 'Auto-interception paused (context menu still active).';
  });
});

async function dispatchUrl(url, referrer) {
  statusEl.textContent = 'Sending to RJSP Download Manager…';
  let res = await sendViaNativeHost({ url, referrer });
  if (!res.ok) {
    res = await sendViaLocalHttp({ url, referrer });
  }
  if (!res.ok) {
    statusEl.textContent = res.error || 'Open RJSP Download Manager on Windows first.';
  } else {
    statusEl.textContent = 'Queued in RJSP Download Manager.';
    urlInput.value = '';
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
    if (!activeUrl || !/^(https?|ftp):\/\//i.test(activeUrl)) {
      statusEl.textContent = 'No downloadable URL on active tab.';
      return;
    }
    void dispatchUrl(activeUrl);
  });
});

void checkHost();

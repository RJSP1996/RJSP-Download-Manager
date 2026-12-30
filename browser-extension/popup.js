const Rules = globalThis.RJSPInterceptRules;
const HOST_NAME = 'com.vektor.downloadmanager';
const DESKTOP_API_BASE = 'http://127.0.0.1:37419';

const statusEl = document.getElementById('status');
const badgeEl = document.getElementById('host-badge');
const autoToggle = document.getElementById('auto-intercept');
const cookiesToggle = document.getElementById('intercept-cookies');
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

async function sendViaLocalHttp(payload) {
  try {
    if (payload && payload.ping === true) {
      const resp = await fetch(`${DESKTOP_API_BASE}/api/health`);
      return { ok: resp.ok, via: 'http' };
    }
    const url = Rules.normalizeInterceptUrl(payload?.url || '');
    const isMagnet = Rules.isMagnetUrl(url);
    if (!isMagnet && !/^(https?|ftps?):\/\//i.test(url)) {
      return { ok: false, error: 'Unsupported URL scheme.' };
    }
    const cookie = await getCookiesIfEnabled(url);
    const resp = await fetch(`${DESKTOP_API_BASE}/api/downloads/intercept`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        url,
        referrer: payload?.referrer || undefined,
        cookie: cookie || undefined,
        userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : undefined,
      }),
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
  const httpRes = await sendViaLocalHttp({ ping: true });
  if (httpRes.ok) {
    badgeEl.textContent = 'Connected';
    badgeEl.classList.add('ok');
    return;
  }
  const nativeRes = await sendViaNativeHost({ ping: true });
  if (nativeRes.ok) {
    badgeEl.textContent = 'Native Ready';
    badgeEl.classList.add('ok');
    return;
  }
  badgeEl.textContent = 'App Closed';
  badgeEl.classList.remove('ok');
}

chrome.storage.local.get({ autoIntercept: true, interceptCookies: true }, (cfg) => {
  void chrome.runtime.lastError;
  autoToggle.checked = Boolean(cfg ? cfg.autoIntercept : true);
  cookiesToggle.checked = Boolean(cfg ? cfg.interceptCookies : true);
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

async function dispatchUrl(url, referrer) {
  statusEl.textContent = 'Sending to RJSP Download Manager…';
  let res = await sendViaLocalHttp({ url, referrer });
  if (!res.ok) {
    res = await sendViaNativeHost({ url, referrer });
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
    if (!activeUrl || !/^(https?|ftps?):\/\//i.test(activeUrl)) {
      statusEl.textContent = 'No downloadable URL on active tab.';
      return;
    }
    void dispatchUrl(activeUrl);
  });
});

void checkHost();

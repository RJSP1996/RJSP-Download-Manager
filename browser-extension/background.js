const HOST_NAME = 'com.vektor.downloadmanager';

function shouldSkipIntercept(rawUrl, filename) {
  if (!rawUrl || !/^(https?|ftp):\/\//i.test(rawUrl)) return true;
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(rawUrl)) return true;
  if (filename && /rjsp-download-manager-.*windows-buildkit\.zip$/i.test(filename)) return true;
  if (/rjsp-download-manager-.*windows-buildkit\.zip/i.test(rawUrl)) return true;
  return false;
}

function sendToDesktopApp(payload) {
  return new Promise((resolve) => {
    chrome.runtime.sendNativeMessage(HOST_NAME, payload, (res) => {
      if (chrome.runtime.lastError || !res?.ok) {
        resolve({ ok: false, error: chrome.runtime.lastError?.message || res?.error || 'Unavailable' });
        return;
      }
      resolve(res);
    });
  });
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get({ autoIntercept: true }, (items) => {
    if (typeof items.autoIntercept !== 'boolean') {
      chrome.storage.local.set({ autoIntercept: true });
    }
  });
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'vektor-send-link',
      title: 'Download with RJSP Download Manager',
      contexts: ['link'],
    });
  });
});

chrome.contextMenus.onClicked.addListener((info) => {
  if (info.menuItemId === 'vektor-send-link' && info.linkUrl) {
    void sendToDesktopApp({
      url: info.linkUrl,
      referrer: info.pageUrl || undefined,
    });
  }
});

chrome.downloads.onCreated.addListener((item) => {
  const targetUrl = item.finalUrl || item.url;
  if (shouldSkipIntercept(targetUrl, item.filename)) return;

  chrome.storage.local.get({ autoIntercept: true }, async (cfg) => {
    if (!cfg.autoIntercept) return;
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

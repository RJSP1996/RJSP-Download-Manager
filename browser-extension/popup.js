const HOST_NAME = 'com.vektor.downloadmanager';
const statusEl = document.getElementById('status');
const badgeEl = document.getElementById('host-badge');
const autoToggle = document.getElementById('auto-intercept');
const urlInput = document.getElementById('url');

function checkHost() {
  chrome.runtime.sendNativeMessage(HOST_NAME, { ping: true }, (res) => {
    if (chrome.runtime.lastError || !res?.ok) {
      badgeEl.textContent = 'Host Not Linked';
      badgeEl.classList.remove('ok');
    } else {
      badgeEl.textContent = 'Desktop Ready';
      badgeEl.classList.add('ok');
    }
  });
}

chrome.storage.local.get({ autoIntercept: true }, (cfg) => {
  autoToggle.checked = Boolean(cfg.autoIntercept);
});

autoToggle.addEventListener('change', () => {
  chrome.storage.local.set({ autoIntercept: autoToggle.checked }, () => {
    statusEl.textContent = autoToggle.checked
      ? 'Auto-interception enabled.'
      : 'Auto-interception paused (context menu still active).';
  });
});

function dispatchUrl(url, referrer) {
  chrome.runtime.sendNativeMessage(HOST_NAME, { url, referrer }, (res) => {
    if (chrome.runtime.lastError || !res?.ok) {
      statusEl.textContent = res?.error || 'Native host not registered or desktop app closed.';
    } else {
      statusEl.textContent = 'Queued in RJSP Download Manager.';
      urlInput.value = '';
    }
  });
}

document.getElementById('send').addEventListener('click', () => {
  const url = urlInput.value.trim();
  if (!url) {
    statusEl.textContent = 'Enter a link first.';
    return;
  }
  dispatchUrl(url);
});

document.getElementById('send-tab').addEventListener('click', () => {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const activeUrl = tabs?.[0]?.url;
    if (!activeUrl || !/^(https?|ftp):\/\//i.test(activeUrl)) {
      statusEl.textContent = 'No downloadable URL on active tab.';
      return;
    }
    dispatchUrl(activeUrl);
  });
});

checkHost();

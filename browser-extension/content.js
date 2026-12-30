/**
 * RJSP Download Manager — In-Page Content Script
 * Intercepts clicks on magnet: and torrent links across all web pages and forwards
 * them seamlessly to RJSP Download Manager via the background extension runner.
 */
(() => {
  let toastContainer = null;
  let cachedAutoIntercept = true;

  // Sync settings with storage
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    chrome.storage.local.get({ autoIntercept: true }, (items) => {
      if (items && typeof items.autoIntercept === 'boolean') {
        cachedAutoIntercept = items.autoIntercept;
      }
    });

    chrome.storage.onChanged?.addListener((changes, areaName) => {
      if (areaName === 'local' && changes.autoIntercept) {
        cachedAutoIntercept = Boolean(changes.autoIntercept.newValue);
      }
    });
  }

  function getOrCreateToastContainer() {
    if (toastContainer && document.body.contains(toastContainer)) {
      return toastContainer;
    }
    toastContainer = document.createElement('div');
    toastContainer.id = 'rjsp-toast-container';
    toastContainer.style.cssText = [
      'position: fixed',
      'bottom: 24px',
      'right: 24px',
      'z-index: 2147483647',
      'display: flex',
      'flex-direction: column',
      'gap: 10px',
      'pointer-events: none',
      'font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
      'font-size: 13px',
      'line-height: 1.4',
    ].join(';');
    document.body.appendChild(toastContainer);
    return toastContainer;
  }

  function showNotification(title, message, isSuccess = true, duration = 4000) {
    try {
      const container = getOrCreateToastContainer();
      const toast = document.createElement('div');
      toast.style.cssText = [
        'pointer-events: auto',
        'background-color: #1e2025',
        'color: #e5e7eb',
        `border: 1px solid ${isSuccess ? 'rgba(56, 189, 248, 0.4)' : 'rgba(239, 68, 68, 0.4)'}`,
        'border-radius: 10px',
        'padding: 12px 16px',
        'box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.6), 0 8px 10px -6px rgba(0, 0, 0, 0.6)',
        'display: flex',
        'align-items: center',
        'gap: 12px',
        'min-width: 280px',
        'max-width: 380px',
        'transition: all 0.25s cubic-bezier(0.16, 1, 0.3, 1)',
        'transform: translateY(12px) scale(0.97)',
        'opacity: 0',
      ].join(';');

      const iconBg = isSuccess ? '#0284c7' : '#dc2626';
      const iconSvg = isSuccess
        ? '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>'
        : '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>';

      toast.innerHTML = `
        <div style="width:28px;height:28px;border-radius:6px;background:${iconBg};display:flex;align-items:center;justify-content:center;color:#fff;flex-shrink:0;">
          ${iconSvg}
        </div>
        <div style="flex:1;min-width:0;">
          <div style="font-weight:600;color:#f3f4f6;font-size:12px;letter-spacing:-0.01em;">${title}</div>
          <div style="font-size:11px;color:#9ca3af;margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${message}</div>
        </div>
      `;

      container.appendChild(toast);

      requestAnimationFrame(() => {
        toast.style.transform = 'translateY(0) scale(1)';
        toast.style.opacity = '1';
      });

      setTimeout(() => {
        toast.style.transform = 'translateY(10px) scale(0.97)';
        toast.style.opacity = '0';
        setTimeout(() => toast.remove(), 250);
      }, duration);
    } catch {
      // Ignore DOM injection issues on constrained pages
    }
  }

  function findMagnetUri(target) {
    let el = target;
    for (let depth = 0; el && depth < 5; depth++, el = el.parentElement) {
      if (el.tagName === 'A') {
        const href = el.getAttribute('href') || el.href || '';
        if (/^magnet:\?/i.test(href) || /^magnet:\/\//i.test(href) || href.includes('xt=urn:btih:')) {
          return href;
        }
      }
      const dataMagnet = el.getAttribute?.('data-magnet') || el.getAttribute?.('data-uri');
      if (dataMagnet && (/^magnet:\?/i.test(dataMagnet) || dataMagnet.includes('xt=urn:btih:'))) {
        return dataMagnet;
      }
    }
    return null;
  }

  document.addEventListener(
    'click',
    (e) => {
      if (!cachedAutoIntercept) return;
      if (e.defaultPrevented) return;

      const rawMagnet = findMagnetUri(e.target);
      if (!rawMagnet) return;

      // Found a magnet link click! Prevent browser's protocol handling dialog or navigation
      e.preventDefault();
      e.stopPropagation();

      showNotification('RJSP Download Manager', 'Sending magnet link to download engine…', true, 2000);

      chrome.runtime.sendMessage(
        {
          action: 'DOWNLOAD_MAGNET',
          url: rawMagnet,
          referrer: window.location.href,
          title: document.title,
        },
        (res) => {
          const err = chrome.runtime.lastError;
          if (err || !res || !res.ok) {
            showNotification(
              'Failed to add torrent',
              (res && res.error) || (err && err.message) || 'RJSP Download Manager is not running.',
              false,
              5000,
            );
          } else {
            showNotification('Torrent Added', 'Magnet link queued in RJSP Download Manager.', true, 3500);
          }
        },
      );
    },
    true, // Capturing phase to intercept before site's internal event handlers
  );
})();

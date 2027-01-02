/**
 * RJSP Download Manager — In-Page Content Script
 * Intercepts clicks on magnet links, <a download> links, and direct file downloads
 * at document_start, with Alt+Click bypass and loop-safe automatic fallback if the app is closed.
 */
(() => {
  const Rules = globalThis.RJSPInterceptRules;
  if (!Rules) return;

  const FALLBACK_BYPASS_MS = 15000;
  const IN_FLIGHT_MAX_MS = 12000;
  const MAX_VISIBLE_TOASTS = 3;

  let toastContainer = null;
  let cachedAutoIntercept = true;
  let cachedExcludedHosts = [];
  const bypassAnchors = new WeakSet();
  const localBypassUrls = new Map(); // normalizedUrl -> expiryTimestamp
  const inFlightUrls = new Map(); // normalizedUrl -> expiryTimestamp
  let lastToastKey = '';
  let lastToastTs = 0;

  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    chrome.storage.local.get({ autoIntercept: true, excludedHosts: [] }, (items) => {
      void chrome.runtime.lastError;
      if (items && typeof items.autoIntercept === 'boolean') {
        cachedAutoIntercept = items.autoIntercept;
      }
      if (items && Array.isArray(items.excludedHosts)) {
        cachedExcludedHosts = items.excludedHosts;
      }
    });

    chrome.storage.onChanged?.addListener((changes, areaName) => {
      if (areaName !== 'local') return;
      if (changes.autoIntercept) {
        cachedAutoIntercept = Boolean(changes.autoIntercept.newValue);
      }
      if (changes.excludedHosts) {
        cachedExcludedHosts = Array.isArray(changes.excludedHosts.newValue)
          ? changes.excludedHosts.newValue
          : [];
      }
    });
  }

  function pruneMap(map, now) {
    for (const [key, ts] of map.entries()) {
      if (ts <= now) map.delete(key);
    }
  }

  function markLocalBypass(rawUrl, durationMs = FALLBACK_BYPASS_MS) {
    const url = Rules.normalizeInterceptUrl(rawUrl);
    if (!url) return;
    const now = Date.now();
    pruneMap(localBypassUrls, now);
    localBypassUrls.set(url, now + durationMs);
  }

  function isLocallyBypassed(rawUrl) {
    const url = Rules.normalizeInterceptUrl(rawUrl);
    if (!url) return false;
    const now = Date.now();
    const expiry = localBypassUrls.get(url);
    if (!expiry) return false;
    if (expiry <= now) {
      localBypassUrls.delete(url);
      return false;
    }
    return true;
  }

  function markInFlight(rawUrl) {
    const url = Rules.normalizeInterceptUrl(rawUrl);
    if (!url) return;
    const now = Date.now();
    pruneMap(inFlightUrls, now);
    inFlightUrls.set(url, now + IN_FLIGHT_MAX_MS);
  }

  function clearInFlight(rawUrl) {
    const url = Rules.normalizeInterceptUrl(rawUrl);
    if (!url) return;
    inFlightUrls.delete(url);
  }

  function isInFlight(rawUrl) {
    const url = Rules.normalizeInterceptUrl(rawUrl);
    if (!url) return false;
    const now = Date.now();
    const expiry = inFlightUrls.get(url);
    if (!expiry) return false;
    if (expiry <= now) {
      inFlightUrls.delete(url);
      return false;
    }
    return true;
  }

  function getOrCreateToastContainer() {
    if (toastContainer && document.body && document.body.contains(toastContainer)) {
      return toastContainer;
    }
    if (!document.body) return null;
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

  function showNotification(title, message, isSuccess = true, duration = 3500) {
    try {
      const container = getOrCreateToastContainer();
      if (!container) return;

      const dedupKey = `${isSuccess ? 1 : 0}|${String(title || '')}|${String(message || '')}`;
      const now = Date.now();
      if (dedupKey === lastToastKey && now - lastToastTs < 1500) {
        return;
      }
      lastToastKey = dedupKey;
      lastToastTs = now;

      while (container.children.length >= MAX_VISIBLE_TOASTS) {
        container.firstElementChild?.remove();
      }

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
        'min-width: 260px',
        'max-width: 380px',
        'transition: all 0.22s cubic-bezier(0.16, 1, 0.3, 1)',
        'transform: translateY(12px) scale(0.97)',
        'opacity: 0',
      ].join(';');

      const iconWrap = document.createElement('div');
      iconWrap.style.cssText = [
        'width: 28px',
        'height: 28px',
        'border-radius: 6px',
        `background: ${isSuccess ? '#0284c7' : '#dc2626'}`,
        'display: flex',
        'align-items: center',
        'justify-content: center',
        'color: #fff',
        'flex-shrink: 0',
      ].join(';');

      const svgNS = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(svgNS, 'svg');
      svg.setAttribute('width', '16');
      svg.setAttribute('height', '16');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('fill', 'none');
      svg.setAttribute('stroke', 'currentColor');
      svg.setAttribute('stroke-width', '2.5');
      svg.setAttribute('stroke-linecap', 'round');
      svg.setAttribute('stroke-linejoin', 'round');
      if (isSuccess) {
        const path = document.createElementNS(svgNS, 'path');
        path.setAttribute('d', 'M20 6 9 17l-5-5');
        svg.appendChild(path);
      } else {
        const circle = document.createElementNS(svgNS, 'circle');
        circle.setAttribute('cx', '12');
        circle.setAttribute('cy', '12');
        circle.setAttribute('r', '10');
        const l1 = document.createElementNS(svgNS, 'line');
        l1.setAttribute('x1', '12');
        l1.setAttribute('y1', '8');
        l1.setAttribute('x2', '12');
        l1.setAttribute('y2', '12');
        const l2 = document.createElementNS(svgNS, 'line');
        l2.setAttribute('x1', '12');
        l2.setAttribute('y1', '16');
        l2.setAttribute('x2', '12.01');
        l2.setAttribute('y2', '16');
        svg.append(circle, l1, l2);
      }
      iconWrap.appendChild(svg);

      const textWrap = document.createElement('div');
      textWrap.style.cssText = 'flex: 1; min-width: 0;';

      const titleEl = document.createElement('div');
      titleEl.style.cssText = 'font-weight: 600; color: #f3f4f6; font-size: 12px; letter-spacing: -0.01em;';
      titleEl.textContent = String(title || 'RJSP Download Manager');

      const msgEl = document.createElement('div');
      msgEl.style.cssText = 'font-size: 11px; color: #9ca3af; margin-top: 2px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;';
      msgEl.textContent = String(message || '');

      textWrap.append(titleEl, msgEl);
      toast.append(iconWrap, textWrap);
      container.appendChild(toast);

      requestAnimationFrame(() => {
        toast.style.transform = 'translateY(0) scale(1)';
        toast.style.opacity = '1';
      });

      setTimeout(() => {
        toast.style.transform = 'translateY(10px) scale(0.97)';
        toast.style.opacity = '0';
        setTimeout(() => toast.remove(), 240);
      }, duration);
    } catch {
      // Ignore DOM injection issues on restricted pages
    }
  }

  function findLinkCandidate(target) {
    let el = target;
    for (let depth = 0; el && depth < 6; depth++, el = el.parentElement) {
      if (el.tagName === 'A' || el.tagName === 'AREA') {
        const rawAttr = el.getAttribute('href') || '';
        const resolvedHref = typeof el.href === 'string' && el.href ? el.href : rawAttr;
        const href = Rules.isMagnetUrl(rawAttr) ? rawAttr : resolvedHref;
        const hasDownloadAttr = el.hasAttribute('download');
        const downloadFilename = el.getAttribute('download') || '';
        if (href) {
          return { el, href, hasDownloadAttr, downloadFilename };
        }
      }
      const dataMagnet = el.getAttribute?.('data-magnet') || el.getAttribute?.('data-uri');
      if (dataMagnet && Rules.isMagnetUrl(dataMagnet)) {
        return { el, href: dataMagnet, hasDownloadAttr: false, downloadFilename: '' };
      }
    }
    return null;
  }

  function triggerNativeBrowserFallback(url, filename) {
    if (!url || !/^(https?|ftps?):\/\//i.test(url)) return;
    // Mark bypassed locally BEFORE dispatching synthetic anchor click to prevent re-interception loops
    markLocalBypass(url, FALLBACK_BYPASS_MS);

    let dispatched = false;
    const dispatchClick = () => {
      if (dispatched) return;
      dispatched = true;
      const a = document.createElement('a');
      bypassAnchors.add(a);
      a.href = url;
      if (filename) a.setAttribute('download', filename);
      a.rel = 'noopener noreferrer';
      a.style.display = 'none';
      (document.body || document.documentElement).appendChild(a);
      a.click();
      setTimeout(() => a.remove(), 150);
    };

    const fallbackTimer = setTimeout(dispatchClick, 250);
    try {
      chrome.runtime.sendMessage({ action: 'BYPASS_URL', url, durationMs: FALLBACK_BYPASS_MS }, () => {
        void chrome.runtime.lastError;
        clearTimeout(fallbackTimer);
        dispatchClick();
      });
    } catch {
      clearTimeout(fallbackTimer);
      dispatchClick();
    }
  }

  chrome.runtime?.onMessage?.addListener((message) => {
    if (message && message.action === 'RJSP_TOAST') {
      showNotification(message.title, message.message, Boolean(message.isSuccess), message.isSuccess ? 3500 : 4500);
    }
  });

  document.addEventListener(
    'click',
    (e) => {
      if (!cachedAutoIntercept) return;
      if (e.defaultPrevented) return;
      // Only intercept primary left-clicks without modifier keys
      if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;

      const candidate = findLinkCandidate(e.target);
      if (!candidate) return;

      // Never re-intercept synthetic fallback anchors created by this content script
      if (candidate.el && bypassAnchors.has(candidate.el)) return;

      const normalizedUrl = Rules.normalizeInterceptUrl(candidate.href);

      // Respect active bypass window (Alt+Click or recent app-closed fallback)
      if (isLocallyBypassed(normalizedUrl)) return;

      // Respect user's excluded hosts list for both the link target and current page
      if (
        Rules.isHostExcluded(normalizedUrl, cachedExcludedHosts) ||
        Rules.isHostExcluded(window.location.href, cachedExcludedHosts)
      ) {
        return;
      }

      // Alt+Click power-user bypass: let the browser handle this download directly
      if (e.altKey) {
        markLocalBypass(normalizedUrl, FALLBACK_BYPASS_MS);
        chrome.runtime.sendMessage({ action: 'BYPASS_URL', url: normalizedUrl, durationMs: FALLBACK_BYPASS_MS }, () => {
          void chrome.runtime.lastError;
        });
        return;
      }

      if (!Rules.isDirectDownloadLinkClick(candidate)) return;

      const isMagnet = Rules.isMagnetUrl(normalizedUrl);
      const isTorrent = Rules.isTorrentFileUrl(normalizedUrl, candidate.downloadFilename);

      e.preventDefault();
      e.stopPropagation();

      // Prevent duplicate rapid clicks while the exact same link is already being forwarded
      if (isInFlight(normalizedUrl)) return;
      markInFlight(normalizedUrl);

      const label =
        candidate.downloadFilename ||
        (isMagnet ? 'magnet link' : isTorrent ? 'torrent file' : Rules.extractBasename(normalizedUrl) || 'download');

      showNotification('RJSP Download Manager', `Sending ${label}…`, true, 2200);

      chrome.runtime.sendMessage(
        {
          action: 'INTERCEPT_DOWNLOAD',
          source: 'click',
          url: normalizedUrl,
          referrer: window.location.href,
          filename: candidate.downloadFilename || undefined,
        },
        (res) => {
          clearInFlight(normalizedUrl);
          const err = chrome.runtime.lastError;
          if (err || !res || !res.ok) {
            if (res && res.bypassed) {
              triggerNativeBrowserFallback(normalizedUrl, candidate.downloadFilename);
              return;
            }
            if (isMagnet) {
              showNotification(
                res && res.reachable ? 'Could not add torrent' : 'Failed to add torrent',
                (res && res.error) || (err && err.message) || 'RJSP Download Manager is not running.',
                false,
                5000,
              );
              return;
            }
            if (res && res.reachable) {
              showNotification(
                'Download Rejected by RJSP',
                res.error || 'Continuing download in browser…',
                false,
                4500,
              );
              triggerNativeBrowserFallback(normalizedUrl, candidate.downloadFilename);
              return;
            }
            showNotification('RJSP App Closed', 'Continuing download in browser…', false, 3500);
            triggerNativeBrowserFallback(normalizedUrl, candidate.downloadFilename);
          } else {
            const doneMsg = res.prompted
              ? `Choose save location for ${label}…`
              : isMagnet || isTorrent || res.engine === 'torrent'
              ? `Torrent queued: ${label}`
              : `Download started: ${label}`;
            showNotification('RJSP Download Manager', doneMsg, true, 3500);
          }
        },
      );
    },
    true,
  );
})();

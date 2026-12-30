/**
 * RJSP Download Manager — Shared Browser Interception Rules
 * Loaded by both background.js (via importScripts / background.scripts) and content.js.
 */
((root) => {
  const DOWNLOADABLE_EXTENSIONS = new Set([
    // Archives & compressed
    'zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'zst', 'cab',
    // Disk & VM images
    'iso', 'img', 'vhd', 'vhdx', 'ova', 'vmdk',
    // Installers & executables
    'exe', 'msi', 'msix', 'dmg', 'pkg', 'deb', 'rpm', 'appimage', 'apk', 'ipa',
    // BitTorrent
    'torrent',
    // Video
    'mp4', 'mkv', 'avi', 'mov', 'webm', 'flv', 'wmv', 'm4v', 'mpg', 'mpeg',
    // Audio
    'mp3', 'wav', 'flac', 'aac', 'ogg', 'm4a', 'opus', 'wma',
    // Office & data files (note: plain .pdf links open inline unless download attr or Content-Disposition)
    'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'epub', 'mobi', 'csv', 'sql',
  ]);

  function normalizeInterceptUrl(raw) {
    if (!raw || typeof raw !== 'string') return '';
    let cleaned = raw.trim();
    if ((cleaned.startsWith('"') && cleaned.endsWith('"')) || (cleaned.startsWith("'") && cleaned.endsWith("'"))) {
      cleaned = cleaned.slice(1, -1).trim();
    }
    if (/^magnet:\/\/\??/i.test(cleaned)) {
      cleaned = cleaned.replace(/^magnet:\/\/\??/i, 'magnet:?');
    } else if (/^magnet:%3f/i.test(cleaned)) {
      try {
        cleaned = 'magnet:?' + decodeURIComponent(cleaned.slice('magnet:%3f'.length));
      } catch {
        // Keep raw
      }
    }
    return cleaned;
  }

  function isMagnetUrl(url) {
    if (!url || typeof url !== 'string') return false;
    return /^magnet:(\?|\/\/)/i.test(url) || url.includes('xt=urn:btih:');
  }

  function getFileExtensionFromPath(rawUrlOrPath) {
    if (!rawUrlOrPath || typeof rawUrlOrPath !== 'string') return '';
    let pathname = rawUrlOrPath;
    try {
      const parsed = new URL(rawUrlOrPath);
      pathname = parsed.pathname || '';
    } catch {
      pathname = rawUrlOrPath.split('?')[0].split('#')[0];
    }
    const base = pathname.split(/[/\\]/).pop() || '';
    const dot = base.lastIndexOf('.');
    if (dot <= 0 || dot === base.length - 1) return '';
    return base.slice(dot + 1).toLowerCase();
  }

  function isTorrentFileUrl(rawUrl, filename) {
    if (filename && getFileExtensionFromPath(filename) === 'torrent') return true;
    if (rawUrl && getFileExtensionFromPath(rawUrl) === 'torrent') return true;
    return false;
  }

  function shouldSkipIntercept(rawUrl, filename, mimeType) {
    if (!rawUrl || typeof rawUrl !== 'string') return true;
    const trimmed = rawUrl.trim();
    if (!trimmed) return true;
    // Skip browser-internal, blob, data, and file schemes
    if (/^(blob|data|javascript|about|chrome|edge|brave|moz-extension|chrome-extension|file):/i.test(trimmed)) {
      return true;
    }
    if (!/^(https?|ftps?):\/\//i.test(trimmed)) return true;
    // Skip localhost / loopback (including RJSP desktop UI and Build Kit downloads)
    if (/^https?:\/\/(localhost|127\.0\.0\.1|\[\:\:1\])(:|\/|$)/i.test(trimmed)) return true;
    if (filename && /rjsp-download-manager-.*windows-buildkit\.zip$/i.test(filename)) return true;
    if (/rjsp-download-manager-.*windows-buildkit\.zip/i.test(trimmed)) return true;
    // Skip HTML web page saves
    if (mimeType && /^text\/html\b/i.test(mimeType) && !filename) return true;
    return false;
  }

  function isDirectDownloadLinkClick(input) {
    const href = input && typeof input.href === 'string' ? normalizeInterceptUrl(input.href) : '';
    const hasDownloadAttr = Boolean(input && input.hasDownloadAttr);
    if (!href) return false;
    if (isMagnetUrl(href)) return true;
    if (shouldSkipIntercept(href, input && input.downloadFilename, '')) return false;
    if (hasDownloadAttr) return true;
    const ext = getFileExtensionFromPath(href);
    return DOWNLOADABLE_EXTENSIONS.has(ext);
  }

  function extractBasename(rawPath) {
    if (!rawPath || typeof rawPath !== 'string') return '';
    const parts = rawPath.replace(/\\/g, '/').split('/').filter(Boolean);
    return parts.length > 0 ? parts[parts.length - 1].trim() : '';
  }

  function sanitizeHeaderValue(raw) {
    if (!raw || typeof raw !== 'string') return '';
    return raw.replace(/[\r\n\x00-\x1f\x7f]/g, '').trim();
  }

  function buildBrowserHeaders(input) {
    const headers = {};
    const referrer = sanitizeHeaderValue(input && input.referrer);
    const userAgent = sanitizeHeaderValue(input && input.userAgent);
    const cookie = sanitizeHeaderValue(input && input.cookie);
    if (referrer && /^https?:\/\//i.test(referrer)) headers.Referer = referrer;
    if (userAgent) headers['User-Agent'] = userAgent;
    if (cookie) headers.Cookie = cookie;
    return headers;
  }

  function isHostExcluded(rawUrl, excludedHosts) {
    if (!rawUrl || !Array.isArray(excludedHosts) || excludedHosts.length === 0) return false;
    let host = '';
    try {
      host = new URL(rawUrl).hostname.toLowerCase();
    } catch {
      return false;
    }
    if (!host) return false;
    return excludedHosts.some((entry) => {
      const clean = String(entry || '').trim().toLowerCase().replace(/^\*\./, '').replace(/^\./, '');
      if (!clean) return false;
      return host === clean || host.endsWith('.' + clean);
    });
  }

  root.RJSPInterceptRules = {
    DOWNLOADABLE_EXTENSIONS,
    normalizeInterceptUrl,
    isMagnetUrl,
    getFileExtensionFromPath,
    isTorrentFileUrl,
    shouldSkipIntercept,
    isHostExcluded,
    isDirectDownloadLinkClick,
    extractBasename,
    sanitizeHeaderValue,
    buildBrowserHeaders,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);

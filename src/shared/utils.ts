import type { AutoRule, DownloadCategory, DownloadItem, LinkType, MediaConvertFormat, SitePreset, TorrentHealthSummary, TorrentItem, UiScalePreference } from './types';

export const INTERNAL_TEST_SCHEME = 'vektor-test://';

export interface ParsedMagnet {
  infoHash: string;
  name: string;
  trackers: string[];
  webSeeds: string[];
  exactLength: number | null;
}

const EXTENSION_CATEGORY_MAP: Record<string, DownloadCategory> = {
  // Documents
  pdf: 'Documents', doc: 'Documents', docx: 'Documents', xls: 'Documents', xlsx: 'Documents',
  ppt: 'Documents', pptx: 'Documents', txt: 'Documents', md: 'Documents', csv: 'Documents',
  rtf: 'Documents', epub: 'Documents', odt: 'Documents', json: 'Documents', xml: 'Documents',
  // Compressed
  zip: 'Compressed', rar: 'Compressed', '7z': 'Compressed', tar: 'Compressed', gz: 'Compressed',
  bz2: 'Compressed', xz: 'Compressed', tgz: 'Compressed', zst: 'Compressed', iso: 'Compressed',
  img: 'Compressed',
  // Videos
  mp4: 'Videos', mkv: 'Videos', avi: 'Videos', mov: 'Videos', wmv: 'Videos', flv: 'Videos',
  webm: 'Videos', m4v: 'Videos', mpg: 'Videos', mpeg: 'Videos', ts: 'Videos',
  // Audio
  mp3: 'Audio', flac: 'Audio', wav: 'Audio', aac: 'Audio', ogg: 'Audio', m4a: 'Audio',
  opus: 'Audio', wma: 'Audio', aiff: 'Audio',
  // Programs
  exe: 'Programs', msi: 'Programs', dmg: 'Programs', pkg: 'Programs', deb: 'Programs',
  rpm: 'Programs', appimage: 'Programs', apk: 'Programs', bat: 'Programs', cmd: 'Programs',
  ps1: 'Programs', sh: 'Programs', bin: 'Programs', dll: 'Programs',
  // Images
  png: 'Images', jpg: 'Images', jpeg: 'Images', gif: 'Images', webp: 'Images', svg: 'Images',
  bmp: 'Images', ico: 'Images', tif: 'Images', tiff: 'Images', avif: 'Images', psd: 'Images',
  // Torrents
  torrent: 'Torrents',
};

export function normalizeMagnetUri(raw: string): string {
  let cleaned = raw.trim().replace(/^[\\"'`\s]+|[\\"'`\s]+$/g, '').trim();
  cleaned = cleaned.replace(/\/+$/, '');
  if (cleaned.toLowerCase().startsWith('magnet:%3f')) {
    try {
      cleaned = 'magnet:?' + decodeURIComponent(cleaned.slice('magnet:%3f'.length));
    } catch {
      // ignore
    }
  } else if (cleaned.toLowerCase().startsWith('magnet://?')) {
    cleaned = 'magnet:?' + cleaned.slice('magnet://?'.length);
  } else if (cleaned.toLowerCase().startsWith('magnet://')) {
    cleaned = 'magnet:?' + cleaned.slice('magnet://'.length);
  }
  return cleaned;
}

const YOUTUBE_HOSTNAMES = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be',
  'www.youtu.be',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
]);

export function extractYouTubeVideoId(rawInput: string): string | null {
  const input = rawInput.trim().replace(/^[\\"'`\s]+|[\\"'`\s]+$/g, '').trim();
  if (!input) return null;
  try {
    const parsed = new URL(input);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    if (!YOUTUBE_HOSTNAMES.has(host)) return null;

    let candidate: string | null = null;
    if (host === 'youtu.be' || host === 'www.youtu.be') {
      candidate = parsed.pathname.split('/').filter(Boolean)[0] ?? null;
    } else {
      const segments = parsed.pathname.split('/').filter(Boolean);
      if (parsed.pathname === '/watch' || parsed.pathname === '/watch/') {
        candidate = parsed.searchParams.get('v');
      } else if (
        segments.length >= 2 &&
        (segments[0] === 'shorts' || segments[0] === 'live' || segments[0] === 'embed' || segments[0] === 'v')
      ) {
        candidate = segments[1];
      } else if (parsed.searchParams.has('v')) {
        candidate = parsed.searchParams.get('v');
      }
    }

    if (candidate && /^[A-Za-z0-9_-]{11}$/.test(candidate)) {
      return candidate;
    }
    return null;
  } catch {
    return null;
  }
}

export function isYouTubeUrl(rawInput: string): boolean {
  return extractYouTubeVideoId(rawInput) !== null;
}

export function extractYouTubePlaylistId(rawInput: string): string | null {
  const input = rawInput.trim().replace(/^[\\"'`\s]+|[\\"'`\s]+$/g, '').trim();
  if (!input) return null;
  try {
    const parsed = new URL(input);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    if (!YOUTUBE_HOSTNAMES.has(host)) return null;
    const listId = parsed.searchParams.get('list')?.trim();
    if (listId && /^[A-Za-z0-9_-]{10,64}$/.test(listId)) {
      return listId;
    }
    return null;
  } catch {
    return null;
  }
}

export function isYouTubePlaylistUrl(rawInput: string): boolean {
  return extractYouTubePlaylistId(rawInput) !== null;
}

export function isYouTubeChannelUrl(rawInput: string): boolean {
  const input = rawInput.trim().replace(/^[\\"'`\s]+|[\\"'`\s]+$/g, '').trim();
  if (!input) return false;
  try {
    const parsed = new URL(input);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (!YOUTUBE_HOSTNAMES.has(host) || host.includes('youtu.be')) return false;
    const pathname = parsed.pathname;
    if (/^\/@[A-Za-z0-9._-]{2,}(\/(videos|shorts|streams|playlists|releases)?)?\/?$/i.test(pathname)) return true;
    if (/^\/channel\/UC[A-Za-z0-9_-]{18,}(\/(videos|shorts|streams|playlists)?)?\/?$/i.test(pathname)) return true;
    if (/^\/(c|user)\/[A-Za-z0-9._-]{2,}(\/(videos|shorts|streams|playlists)?)?\/?$/i.test(pathname)) return true;
    return false;
  } catch {
    return false;
  }
}

export function isYouTubeCollectionUrl(rawInput: string): boolean {
  if (isYouTubeChannelUrl(rawInput)) return true;
  const listId = extractYouTubePlaylistId(rawInput);
  if (!listId) return false;
  // Pure playlist URL (/playlist?list=...) or non-Radio watch URL with list=
  try {
    const parsed = new URL(rawInput.trim());
    if (parsed.pathname.startsWith('/playlist')) return true;
    if (listId.startsWith('RD') && extractYouTubeVideoId(rawInput)) return false;
    return true;
  } catch {
    return false;
  }
}

export function ensureMediaExtension(rawFilename: string, ext: MediaConvertFormat | string): string {
  const clean = sanitizeFilename(rawFilename, `youtube-video.${ext}`);
  const withoutMediaExt = clean.replace(/\.(mp3|mp4|webm|wav|m4a|mkv|flac|ogg)$/i, '');
  return sanitizeFilename(`${withoutMediaExt || 'youtube-video'}.${ext}`, `youtube-video.${ext}`);
}

export function detectLinkType(rawInput: string): LinkType {
  const input = rawInput.trim().replace(/^[\\"'`\s]+|[\\"'`\s]+$/g, '').trim();
  if (!input) return 'unknown';
  if (input.toLowerCase().startsWith(INTERNAL_TEST_SCHEME)) return 'internal-test';
  if (/^magnet:(\/\/|\?|%3f)/i.test(input) || input.toLowerCase().startsWith('magnet:')) return 'magnet';

  try {
    const parsed = new URL(input);
    const protocol = parsed.protocol.toLowerCase();
    const pathname = parsed.pathname.toLowerCase();

    if (protocol === 'ftp:') return 'ftp';
    if (protocol === 'ftps:') return 'ftps';
    if (protocol === 'http:' || protocol === 'https:') {
      if (pathname.endsWith('.torrent')) return 'torrent';
      if (extractYouTubeVideoId(input)) return 'youtube';
      return protocol === 'https:' ? 'https' : 'http';
    }
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

export function validateDownloadUrl(rawInput: string): { valid: boolean; reason?: string; protocol: LinkType } {
  const input = rawInput.trim().replace(/^[\\"'`\s]+|[\\"'`\s]+$/g, '').trim();
  if (!input) {
    return { valid: false, reason: 'Enter a download URL or magnet link.', protocol: 'unknown' };
  }
  const protocol = detectLinkType(input);
  if (protocol === 'internal-test' || protocol === 'youtube') {
    return { valid: true, protocol };
  }
  if (protocol === 'magnet') {
    const magnet = parseMagnetUri(input);
    if (!magnet) {
      return { valid: false, reason: 'Invalid magnet URI: missing valid btih info hash.', protocol };
    }
    return { valid: true, protocol };
  }
  if (protocol === 'http' || protocol === 'https' || protocol === 'torrent' || protocol === 'ftp' || protocol === 'ftps') {
    return { valid: true, protocol };
  }
  return {
    valid: false,
    reason: 'Unsupported link format. Use HTTP, HTTPS, FTP, FTPS, YouTube URL, .torrent URL, or magnet link.',
    protocol: 'unknown',
  };
}

export function parseMagnetUri(rawUri: string): ParsedMagnet | null {
  const uri = normalizeMagnetUri(rawUri);
  if (!uri.toLowerCase().startsWith('magnet:?')) return null;

  const queryString = uri.slice('magnet:?'.length);
  const params = new URLSearchParams(queryString);
  const xts = params.getAll('xt');
  let infoHash = '';

  for (const rawXt of xts) {
    const xt = rawXt.trim().replace(/\/+$/, '');
    const match = xt.match(/^urn:btih:([a-fA-F0-9]{40}|[A-Za-z2-7]{32})$/i);
    if (match) {
      const rawHash = match[1];
      infoHash = rawHash.length === 40 ? rawHash.toLowerCase() : base32ToHex(rawHash);
      break;
    }
  }

  // Direct regex fallback across queryString in case URLSearchParams had delimiters/escapes
  if (!infoHash) {
    const directMatch = queryString.match(/urn:btih:([a-fA-F0-9]{40}|[A-Za-z2-7]{32})/i);
    if (directMatch) {
      const rawHash = directMatch[1];
      infoHash = rawHash.length === 40 ? rawHash.toLowerCase() : base32ToHex(rawHash);
    }
  }

  if (!infoHash) return null;

  const dn = params.get('dn');
  let name = dn ? dn.trim().replace(/\/+$/, '') : '';
  if (!name) {
    const nameMatch = queryString.match(/[?&]dn=([^&]+)/i);
    if (nameMatch) {
      try {
        name = decodeURIComponent(nameMatch[1].replace(/\+/g, ' ')).trim().replace(/\/+$/, '');
      } catch {
        name = nameMatch[1];
      }
    }
  }
  if (!name) name = `Torrent-${infoHash.slice(0, 8)}`;

  const trackers = Array.from(
    new Set(
      params
        .getAll('tr')
        .map((t) => t.trim().replace(/\/+$/, ''))
        .filter((t) => /^(udp|http|https|ws|wss):\/\//i.test(t)),
    ),
  );
  if (trackers.length === 0) {
    const trMatches = queryString.matchAll(/[?&]tr=([^&]+)/gi);
    for (const m of trMatches) {
      try {
        const decoded = decodeURIComponent(m[1]).trim().replace(/\/+$/, '');
        if (/^(udp|http|https|ws|wss):\/\//i.test(decoded)) {
          trackers.push(decoded);
        }
      } catch {
        // ignore
      }
    }
  }

  const webSeeds = Array.from(
    new Set(
      params
        .getAll('ws')
        .map((w) => w.trim())
        .filter((w) => /^https?:\/\//i.test(w)),
    ),
  );

  const xlRaw = params.get('xl');
  const xlParsed = xlRaw && /^\d+$/.test(xlRaw) ? Number(xlRaw) : null;
  const exactLength =
    xlParsed !== null && Number.isSafeInteger(xlParsed) && xlParsed > 0 ? xlParsed : null;

  return { infoHash, name, trackers: Array.from(new Set(trackers)), webSeeds, exactLength };
}

function base32ToHex(base32: string): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const cleaned = base32.toUpperCase().replace(/=+$/, '');
  let bits = '';
  for (const ch of cleaned) {
    const val = alphabet.indexOf(ch);
    if (val === -1) return cleaned.toLowerCase();
    bits += val.toString(2).padStart(5, '0');
  }
  let hex = '';
  for (let i = 0; i + 4 <= bits.length; i += 4) {
    hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  }
  return hex.slice(0, 40).toLowerCase();
}

export function sanitizeFilename(rawName: string, fallback = 'download.bin'): string {
  const trimmed = rawName.trim();
  if (!trimmed) return fallback;

  // Strip directory components from both POSIX and Windows separators
  const base = trimmed.split(/[\\/]/).pop() ?? fallback;

  // Remove control characters, null bytes, and Windows-illegal characters
  const cleaned = base
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, '_')
    .replace(/^\.+/, '')
    .replace(/\.+$/, '')
    .trim();

  if (!cleaned) return fallback;

  // Guard against Windows reserved device names
  const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
  const safe = reserved.test(cleaned) ? `_${cleaned}` : cleaned;

  return safe.slice(0, 200);
}

export function extractFilenameFromUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  const ytId = extractYouTubeVideoId(trimmed);
  if (ytId) {
    return `youtube-${ytId}.mp4`;
  }
  if (trimmed.toLowerCase().startsWith(INTERNAL_TEST_SCHEME)) {
    const name = trimmed.slice(INTERNAL_TEST_SCHEME.length).split('?')[0];
    return sanitizeFilename(name || 'vektor-speedtest-16mb.bin');
  }
  try {
    const parsed = new URL(trimmed);
    const segment = parsed.pathname.split('/').filter(Boolean).pop();
    if (!segment) return 'download.bin';
    return sanitizeFilename(decodeURIComponent(segment));
  } catch {
    return 'download.bin';
  }
}

export function categorizeFile(filename: string): DownloadCategory {
  const base = filename.toLowerCase().trim();
  const dotIdx = base.lastIndexOf('.');
  if (dotIdx === -1 || dotIdx === base.length - 1) return 'Other';
  const ext = base.slice(dotIdx + 1);
  return EXTENSION_CATEGORY_MAP[ext] ?? 'Other';
}

export function formatBytes(bytes: number, decimals = 1): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const k = 1024;
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), units.length - 1);
  const val = bytes / Math.pow(k, i);
  const fixed = i === 0 ? 0 : decimals;
  return `${val.toFixed(fixed)} ${units[i]}`;
}

export function formatSpeed(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '0 B/s';
  return `${formatBytes(bytesPerSecond, bytesPerSecond >= 1024 * 1024 ? 2 : 1)}/s`;
}

export function formatEta(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return '—';
  }
  if (seconds === 0) return '0s';
  const total = Math.ceil(seconds);
  const d = Math.floor(total / 86400);
  const h = Math.floor((total % 86400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

export function formatRatio(uploadedBytes: number, downloadedBytes: number): string {
  if (!Number.isFinite(downloadedBytes) || downloadedBytes <= 0) {
    return uploadedBytes > 0 ? '∞' : '0.00';
  }
  return (uploadedBytes / downloadedBytes).toFixed(2);
}

export function computeOverallProgress(downloadedBytes: number, totalBytes: number): number {
  if (!Number.isFinite(totalBytes) || totalBytes <= 0) return 0;
  const pct = (Math.max(0, downloadedBytes) / totalBytes) * 100;
  return Math.min(100, Math.round(pct * 10) / 10);
}

export const MAX_ETA_SECONDS = 315_360_000; // 10 years

export function computeEtaSeconds(remainingBytes: number, speedBps: number): number | null {
  if (!Number.isFinite(remainingBytes) || remainingBytes <= 0) return 0;
  if (!Number.isFinite(speedBps) || speedBps < 1) return null;
  const eta = Math.ceil(remainingBytes / speedBps);
  if (!Number.isFinite(eta) || eta > MAX_ETA_SECONDS) return null;
  return eta;
}

export function formatRelativeTime(timestamp: number | null | undefined): string {
  if (!timestamp) return '—';
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays < 30) return `${diffDays}d ago`;
  return new Date(timestamp).toLocaleDateString();
}

export function sortDownloads(
  items: DownloadItem[],
  sortBy: 'name' | 'size' | 'date' | 'status' | 'speed' | 'progress',
  dir: 'asc' | 'desc',
): DownloadItem[] {
  const mult = dir === 'asc' ? 1 : -1;
  return [...items].sort((a, b) => {
    switch (sortBy) {
      case 'name':
        return a.filename.localeCompare(b.filename) * mult;
      case 'size':
        return (a.totalBytes - b.totalBytes) * mult;
      case 'date':
        return (a.createdAt - b.createdAt) * mult;
      case 'status':
        return a.status.localeCompare(b.status) * mult;
      case 'speed':
        return (a.speedBps - b.speedBps) * mult;
      case 'progress':
        return (
          (computeOverallProgress(a.downloadedBytes, a.totalBytes) -
            computeOverallProgress(b.downloadedBytes, b.totalBytes)) *
          mult
        );
      default:
        return 0;
    }
  });
}

export function getProtocolLabel(protocol: LinkType): string {
  switch (protocol) {
    case 'http': return 'HTTP';
    case 'https': return 'HTTPS';
    case 'ftp': return 'FTP';
    case 'ftps': return 'FTPS';
    case 'magnet': return 'Magnet';
    case 'torrent': return 'Torrent';
    case 'youtube': return 'YouTube';
    case 'internal-test': return 'Local Test';
    default: return 'Unknown';
  }
}

export function buildMagnetUri(infoHash: string, name: string, trackers: string[]): string {
  const params = new URLSearchParams();
  params.append('xt', `urn:btih:${infoHash.toLowerCase()}`);
  if (name) params.append('dn', name);
  for (const tr of trackers) {
    params.append('tr', tr);
  }
  return `magnet:?${params.toString().replace(/%3A/gi, ':').replace(/%2F/gi, '/')}`;
}

export function normalizeHexPrefix(input: string): string {
  return input.trim().toLowerCase().replace(/[^a-f0-9]/g, '');
}

export interface ExtractedLink {
  url: string;
  filename: string;
  protocol: LinkType;
  category: DownloadCategory;
}

/**
 * Extracts valid HTTP/HTTPS/FTP/magnet/.torrent download links from raw multi-line text or HTML markup.
 */
export function extractDownloadLinksFromText(rawText: string, baseUrl?: string): ExtractedLink[] {
  const candidates = new Set<string>();
  const trimmed = rawText.trim();
  if (!trimmed) return [];

  // 1. Extract href/src attributes from HTML if present
  const attrRegex = /\b(?:href|src)\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'<>`]+))/gi;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(trimmed)) !== null) {
    const rawAttr = (match[1] ?? match[2] ?? match[3] ?? '').trim();
    if (!rawAttr || rawAttr.startsWith('#') || /^(javascript|mailto|tel|data|blob):/i.test(rawAttr)) {
      continue;
    }
    if (/^(https?|ftps?):\/\//i.test(rawAttr) || /^magnet:\?/i.test(rawAttr)) {
      candidates.add(rawAttr);
    } else if (baseUrl) {
      try {
        const resolved = new URL(rawAttr, baseUrl).toString();
        candidates.add(resolved);
      } catch {
        // Ignore unresolvable relative URL
      }
    }
  }

  // 2. Extract standalone URLs & magnet URIs from plain text / lines
  const urlRegex = /(?:https?:\/\/|ftps?:\/\/|vektor-test:\/\/)[^\s"'<>`)\]]+|magnet:\?[^\s"'<>`]+/gi;
  while ((match = urlRegex.exec(trimmed)) !== null) {
    const cleaned = match[0].replace(/[.,;]+$/, '');
    if (cleaned) candidates.add(cleaned);
  }

  const results: ExtractedLink[] = [];
  const seen = new Set<string>();

  for (const candidate of candidates) {
    const check = validateDownloadUrl(candidate);
    if (!check.valid || check.protocol === 'unknown') continue;
    const normalized = candidate.trim();
    if (seen.has(normalized)) continue;
    seen.add(normalized);

    let filename = 'download.bin';
    if (check.protocol === 'magnet') {
      const m = parseMagnetUri(normalized);
      filename = m?.name ?? 'magnet-torrent';
    } else {
      filename = extractFilenameFromUrl(normalized);
    }

    results.push({
      url: normalized,
      filename,
      protocol: check.protocol,
      category: check.protocol === 'magnet' || check.protocol === 'torrent' ? 'Torrents' : categorizeFile(filename),
    });
  }

  return results;
}

export function parseCustomHeadersText(raw: string): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const colon = trimmed.indexOf(':');
    if (colon <= 0) continue;
    const key = trimmed.slice(0, colon).replace(/[\r\n\x00-\x1f\x7f]/g, '').trim();
    const value = trimmed.slice(colon + 1).replace(/[\r\n\x00-\x1f\x7f]/g, '').trim();
    if (key && value && /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(key)) {
      headers[key] = value;
    }
  }
  return headers;
}

export function formatCustomHeadersText(headers: Record<string, string> | null | undefined): string {
  if (!headers) return '';
  return Object.entries(headers)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n');
}

export function parseMirrorUrlsText(raw: string): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  for (const part of raw.split(/[\r\n,]+/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const proto = detectLinkType(trimmed);
    if ((proto === 'http' || proto === 'https' || proto === 'ftp' || proto === 'ftps') && !seen.has(trimmed)) {
      seen.add(trimmed);
      urls.push(trimmed);
    }
  }
  return urls;
}

export function matchSitePresetDomain(pattern: string, hostname: string): boolean {
  const cleanPattern = pattern.trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0]?.split(':')[0] ?? '';
  const cleanHost = hostname.trim().toLowerCase().split(':')[0] ?? '';
  if (!cleanPattern || !cleanHost) return false;
  if (cleanPattern.startsWith('*.')) {
    const base = cleanPattern.slice(2);
    return Boolean(base) && (cleanHost === base || cleanHost.endsWith(`.${base}`));
  }
  return cleanHost === cleanPattern || cleanHost.endsWith(`.${cleanPattern}`);
}

export function findMatchingSitePreset(rawUrl: string, presets: SitePreset[]): SitePreset | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase();
    // Prefer longest exact/wildcard pattern match
    const enabled = presets.filter((p) => p.enabled && matchSitePresetDomain(p.domainPattern, host));
    enabled.sort((a, b) => b.domainPattern.length - a.domainPattern.length);
    return enabled[0] ?? null;
  } catch {
    return null;
  }
}

export function buildSitePresetHeaders(preset: SitePreset): Record<string, string> {
  const out: Record<string, string> = {};
  if (preset.headers) {
    for (const [k, v] of Object.entries(preset.headers)) {
      const cleanK = k.replace(/[\r\n\x00-\x1f\x7f]/g, '').trim();
      const cleanV = String(v).replace(/[\r\n\x00-\x1f\x7f]/g, '').trim();
      if (cleanK && cleanV) out[cleanK] = cleanV;
    }
  }
  if (preset.cookie?.trim()) {
    out.Cookie = preset.cookie.replace(/[\r\n\x00-\x1f\x7f]/g, '').trim();
  }
  if (preset.username?.trim() && !out.Authorization) {
    const rawCreds = `${preset.username}:${preset.password ?? ''}`;
    const bytes = new TextEncoder().encode(rawCreds);
    let bin = '';
    for (const b of bytes) bin += String.fromCharCode(b);
    out.Authorization = `Basic ${btoa(bin)}`;
  }
  return out;
}

export type PreviewKind = 'image' | 'video' | 'audio' | 'text' | 'none';

const IMAGE_PREVIEW_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif']);
const VIDEO_PREVIEW_EXTS = new Set(['mp4', 'webm', 'mov', 'm4v', 'ogv']);
const AUDIO_PREVIEW_EXTS = new Set(['mp3', 'wav', 'ogg', 'opus', 'flac', 'm4a', 'aac']);
const TEXT_PREVIEW_EXTS = new Set([
  'txt', 'log', 'json', 'csv', 'md', 'xml', 'yaml', 'yml', 'ini', 'conf', 'cfg',
  'ts', 'tsx', 'js', 'jsx', 'css', 'html', 'htm', 'py', 'sh', 'bat', 'ps1', 'sql', 'env',
]);

export function getPreviewKind(filename: string, mimeType?: string | null): PreviewKind {
  const ext = filename.toLowerCase().trim().split('.').pop() ?? '';
  if (IMAGE_PREVIEW_EXTS.has(ext)) return 'image';
  if (VIDEO_PREVIEW_EXTS.has(ext)) return 'video';
  if (AUDIO_PREVIEW_EXTS.has(ext)) return 'audio';
  if (TEXT_PREVIEW_EXTS.has(ext)) return 'text';

  const mime = (mimeType ?? '').toLowerCase();
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime.startsWith('text/') || mime.includes('json') || mime.includes('xml')) return 'text';
  return 'none';
}

export interface PieceBucket {
  index: number;
  startPiece: number;
  endPiece: number;
  totalPieces: number;
  havePieces: number;
  ratio: number;
}

export function computePieceBuckets(
  piecesHex: string,
  pieceCount: number,
  maxBuckets = 240,
): { buckets: PieceBucket[]; verifiedCount: number } {
  if (!Number.isFinite(pieceCount) || pieceCount <= 0) {
    return { buckets: [], verifiedCount: 0 };
  }

  const isPieceHave = (pieceIndex: number): boolean => {
    const byteIndex = Math.floor(pieceIndex / 8);
    if (piecesHex.length < (byteIndex + 1) * 2) return false;
    const byteVal = parseInt(piecesHex.slice(byteIndex * 2, byteIndex * 2 + 2), 16);
    if (Number.isNaN(byteVal)) return false;
    return (byteVal & (1 << (7 - (pieceIndex % 8)))) !== 0;
  };

  let verifiedCount = 0;
  const bucketCount = Math.min(pieceCount, Math.max(1, maxBuckets));
  const buckets: PieceBucket[] = [];

  for (let b = 0; b < bucketCount; b++) {
    const startPiece = Math.floor((b * pieceCount) / bucketCount);
    const endPiece = Math.max(startPiece, Math.floor(((b + 1) * pieceCount) / bucketCount) - 1);
    let havePieces = 0;
    const totalPieces = endPiece - startPiece + 1;
    for (let p = startPiece; p <= endPiece; p++) {
      if (isPieceHave(p)) {
        havePieces++;
        verifiedCount++;
      }
    }
    buckets.push({
      index: b,
      startPiece,
      endPiece,
      totalPieces,
      havePieces,
      ratio: totalPieces > 0 ? havePieces / totalPieces : 0,
    });
  }

  return { buckets, verifiedCount };
}

/**
 * Matches a download URL + filename against enabled Smart Auto-Rules in priority order.
 */
export function matchAutoRule(url: string, filename: string, rules: AutoRule[]): AutoRule | null {
  let hostname = '';
  try {
    hostname = new URL(url).hostname.toLowerCase();
  } catch {
    hostname = '';
  }
  const cleanName = filename.trim().toLowerCase();
  const dot = cleanName.lastIndexOf('.');
  const ext = dot > 0 ? cleanName.slice(dot + 1) : '';
  const combined = `${url} ${filename}`;

  for (const rule of rules) {
    if (!rule.enabled || !rule.pattern.trim()) continue;
    const rawPattern = rule.pattern.trim();
    const parts = rawPattern.split(',').map((p) => p.trim()).filter(Boolean);

    if (rule.matchType === 'domain') {
      if (hostname && parts.some((p) => matchSitePresetDomain(p, hostname))) {
        return rule;
      }
    } else if (rule.matchType === 'extension') {
      if (ext && parts.some((p) => p.replace(/^\*\./, '').replace(/^\./, '').toLowerCase() === ext)) {
        return rule;
      }
    } else if (rule.matchType === 'keyword') {
      const hay = combined.toLowerCase();
      if (parts.some((p) => hay.includes(p.toLowerCase()))) {
        return rule;
      }
    } else if (rule.matchType === 'regex') {
      try {
        const re = new RegExp(rawPattern, 'i');
        if (re.test(url) || re.test(filename)) {
          return rule;
        }
      } catch {
        // Ignore invalid user regex
      }
    }
  }
  return null;
}

export function shouldBypassProxy(hostname: string, bypassHosts?: string): boolean {
  const cleanHost = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!cleanHost) return true;
  if (cleanHost === 'localhost' || cleanHost === '127.0.0.1' || cleanHost === '::1') return true;
  if (!bypassHosts?.trim()) return false;
  const entries = bypassHosts.split(/[\s,;]+/).map((s) => s.trim().toLowerCase()).filter(Boolean);
  for (const entry of entries) {
    if (entry === '*') return true;
    if (entry.startsWith('*.')) {
      const base = entry.slice(2);
      if (cleanHost === base || cleanHost.endsWith(`.${base}`)) return true;
    } else if (entry.startsWith('.')) {
      if (cleanHost === entry.slice(1) || cleanHost.endsWith(entry)) return true;
    } else if (cleanHost === entry) {
      return true;
    }
  }
  return false;
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, n) => String.fromCharCode(parseInt(n, 16)))
    .trim();
}

export interface ParsedRssEntry {
  guid: string;
  title: string;
  url: string;
  publishedAt: number | null;
  sizeBytes: number;
}

export function parseRssXml(xml: string): { feedTitle: string; items: ParsedRssEntry[] } {
  const titleMatch = xml.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const feedTitle = titleMatch ? decodeXmlEntities(titleMatch[1]) : 'RSS Feed';

  const items: ParsedRssEntry[] = [];
  const blockRegex = /<(item|entry)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let match: RegExpExecArray | null;

  while ((match = blockRegex.exec(xml)) !== null) {
    const body = match[2];
    const tMatch = body.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = tMatch ? decodeXmlEntities(tMatch[1]) : 'Untitled item';

    // Prefer <enclosure url="..." length="..."/> for podcasts / .torrent feeds
    const encMatch = body.match(/<enclosure\b([^>]*)\/?\s*>/i);
    let url = '';
    let sizeBytes = 0;
    if (encMatch) {
      const attrs = encMatch[1];
      const u = attrs.match(/\burl\s*=\s*["']([^"']+)["']/i);
      const l = attrs.match(/\blength\s*=\s*["'](\d+)["']/i);
      if (u?.[1]) url = decodeXmlEntities(u[1]);
      if (l?.[1]) sizeBytes = Math.max(0, Number(l[1]) || 0);
    }

    // Fallback to <link href="..."/> (Atom) or <link>...</link> (RSS)
    if (!url) {
      const atomEnc = body.match(/<link\b[^>]*rel\s*=\s*["']enclosure["'][^>]*href\s*=\s*["']([^"']+)["'][^>]*>/i);
      const atomHref = body.match(/<link\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>/i);
      const rssLink = body.match(/<link[^>]*>([\s\S]*?)<\/link>/i);
      url = decodeXmlEntities(atomEnc?.[1] ?? atomHref?.[1] ?? rssLink?.[1] ?? '');
    }

    // Support magnet links embedded in description or content
    if (!url || (!/^magnet:\?/i.test(url) && !/^(https?|ftps?):\/\//i.test(url))) {
      const mag = body.match(/magnet:\?[^\s"'<>]+/i);
      if (mag) url = decodeXmlEntities(mag[0]);
    }

    if (!url || (!/^magnet:\?/i.test(url) && !/^(https?|ftps?):\/\//i.test(url))) continue;

    const guidMatch = body.match(/<(?:guid|id)[^>]*>([\s\S]*?)<\/(?:guid|id)>/i);
    const guid = (guidMatch ? decodeXmlEntities(guidMatch[1]) : '') || url;

    const dateMatch = body.match(/<(?:pubDate|published|updated)[^>]*>([\s\S]*?)<\/(?:pubDate|published|updated)>/i);
    const parsedDate = dateMatch ? Date.parse(decodeXmlEntities(dateMatch[1])) : NaN;
    const publishedAt = Number.isFinite(parsedDate) ? parsedDate : null;

    items.push({ guid, title, url, publishedAt, sizeBytes });
  }

  return { feedTitle, items };
}

export function matchesRssFilters(
  title: string,
  url: string,
  includeFilter?: string,
  excludeFilter?: string,
): boolean {
  const hay = `${title} ${url}`;
  const matchesTerm = (term: string): boolean => {
    const trimmed = term.trim();
    if (!trimmed) return false;
    if (trimmed.startsWith('/') && trimmed.lastIndexOf('/') > 0) {
      const last = trimmed.lastIndexOf('/');
      const body = trimmed.slice(1, last);
      const flags = trimmed.slice(last + 1) || 'i';
      try {
        return new RegExp(body, flags).test(hay);
      } catch {
        return false;
      }
    }
    return hay.toLowerCase().includes(trimmed.toLowerCase());
  };

  const includes = (includeFilter ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (includes.length > 0 && !includes.some(matchesTerm)) {
    return false;
  }
  const excludes = (excludeFilter ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (excludes.length > 0 && excludes.some(matchesTerm)) {
    return false;
  }
  return true;
}

export function formatDateKey(timestamp = Date.now()): string {
  const d = new Date(timestamp);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function smoothSpeedBps(prevSmoothed: number, sampleBps: number, alpha = 0.28): number {
  const cleanSample = Number.isFinite(sampleBps) && sampleBps > 0 ? sampleBps : 0;
  if (!Number.isFinite(prevSmoothed) || prevSmoothed <= 0) return cleanSample;
  if (cleanSample === 0) {
    const decayed = Math.floor(prevSmoothed * (1 - alpha));
    return decayed < 1 ? 0 : decayed;
  }
  return Math.round(prevSmoothed * (1 - alpha) + cleanSample * alpha);
}

export function computeTorrentHealth(torrent: Pick<TorrentItem, 'status' | 'seeds' | 'peers' | 'availability' | 'trackers' | 'downloadedBytes' | 'totalBytes' | 'downSpeedBps' | 'upSpeedBps' | 'errorMessage'>): TorrentHealthSummary {
  const workingTrackers = torrent.trackers.filter((tr) => tr.status === 'working').length;
  const errorTrackers = torrent.trackers.filter((tr) => tr.status === 'error').length;
  const isComplete = torrent.totalBytes > 0 && torrent.downloadedBytes >= torrent.totalBytes;

  if (torrent.status === 'error') {
    return {
      score: 0,
      label: 'error',
      reason: torrent.errorMessage || 'Torrent reported an error. Try re-announcing or force rechecking.',
      workingTrackers,
      errorTrackers,
    };
  }

  let score = 0;
  if (torrent.seeds >= 10) score += 45;
  else if (torrent.seeds >= 3) score += 32;
  else if (torrent.seeds >= 1) score += 20;

  if (torrent.peers >= 15) score += 20;
  else if (torrent.peers >= 5) score += 14;
  else if (torrent.peers >= 1) score += 8;

  if (torrent.availability >= 2 || isComplete) score += 20;
  else if (torrent.availability >= 1) score += 12;
  else if (torrent.availability > 0) score += 5;

  if (workingTrackers > 0) score += 15;
  else if (errorTrackers === 0 && torrent.trackers.length > 0) score += 5;

  if (torrent.downSpeedBps > 0 || torrent.upSpeedBps > 0) score = Math.min(100, score + 10);
  score = Math.max(0, Math.min(100, score));

  if (isComplete && (torrent.status === 'seeding' || torrent.status === 'completed')) {
    return {
      score: Math.max(score, 75),
      label: workingTrackers > 0 || torrent.peers > 0 ? 'healthy' : 'fair',
      reason: workingTrackers > 0
        ? `Complete locally · ${workingTrackers} working tracker${workingTrackers === 1 ? '' : 's'}`
        : 'Complete locally · ready to seed',
      workingTrackers,
      errorTrackers,
    };
  }

  if (score >= 70) {
    return {
      score,
      label: 'healthy',
      reason: `${torrent.seeds} seed${torrent.seeds === 1 ? '' : 's'}, ${torrent.peers} peer${torrent.peers === 1 ? '' : 's'}, availability ${torrent.availability.toFixed(2)}`,
      workingTrackers,
      errorTrackers,
    };
  }
  if (score >= 40) {
    return {
      score,
      label: 'fair',
      reason: `Moderate swarm (${torrent.seeds} seeds, ${torrent.peers} peers${errorTrackers > 0 ? `, ${errorTrackers} tracker errors` : ''})`,
      workingTrackers,
      errorTrackers,
    };
  }
  if (torrent.status === 'paused' || torrent.status === 'queued') {
    return {
      score,
      label: 'weak',
      reason: `Paused/queued · ${torrent.seeds} seeds, ${workingTrackers} working trackers`,
      workingTrackers,
      errorTrackers,
    };
  }
  if (torrent.seeds === 0 && torrent.peers === 0 && torrent.downSpeedBps === 0) {
    return {
      score,
      label: 'stalled',
      reason: workingTrackers === 0 && errorTrackers > 0
        ? `All ${errorTrackers} tracker${errorTrackers === 1 ? '' : 's'} returned errors. Add trackers or re-announce.`
        : 'No reachable seeds or peers found yet. Try re-announcing trackers & DHT.',
      workingTrackers,
      errorTrackers,
    };
  }
  return {
    score,
    label: 'weak',
    reason: `Low swarm health (${torrent.seeds} seeds, ${torrent.peers} peers, availability ${torrent.availability.toFixed(2)})`,
    workingTrackers,
    errorTrackers,
  };
}

export interface BatchRenameOptions {
  prefix?: string;
  suffix?: string;
  find?: string;
  replace?: string;
  caseMode?: 'keep' | 'lower' | 'upper' | 'title';
  template?: string;
  category?: string;
  startIndex?: number;
}

export function applyBatchRenamePattern(
  filename: string,
  zeroBasedIndex: number,
  opts: BatchRenameOptions,
): string {
  const cleanOriginal = sanitizeFilename(filename, 'download.bin');
  const dotIdx = cleanOriginal.lastIndexOf('.');
  const hasExt = dotIdx > 0 && dotIdx < cleanOriginal.length - 1;
  let stem = hasExt ? cleanOriginal.slice(0, dotIdx) : cleanOriginal;
  const ext = hasExt ? cleanOriginal.slice(dotIdx) : '';

  const num = (opts.startIndex ?? 1) + zeroBasedIndex;
  const padded = String(num).padStart(2, '0');
  const cat = opts.category || categorizeFile(cleanOriginal);

  if (opts.template && opts.template.trim()) {
    stem = opts.template
      .replace(/\{name\}/gi, stem)
      .replace(/\{index\}/gi, padded)
      .replace(/\{n\}/gi, String(num))
      .replace(/\{category\}/gi, cat)
      .replace(/\{ext\}/gi, ext.replace(/^\./, ''));
  }

  if (opts.find) {
    stem = stem.split(opts.find).join(opts.replace ?? '');
  }

  if (opts.prefix) {
    stem = `${opts.prefix}${stem}`;
  }
  if (opts.suffix) {
    stem = `${stem}${opts.suffix}`;
  }

  switch (opts.caseMode) {
    case 'lower':
      stem = stem.toLowerCase();
      break;
    case 'upper':
      stem = stem.toUpperCase();
      break;
    case 'title':
      stem = stem.replace(/\b([a-z])/g, (m) => m.toUpperCase());
      break;
    default:
      break;
  }

  return sanitizeFilename(`${stem.trim() || 'download'}${ext}`, cleanOriginal);
}

export function parsePlaylistRange(rangeText: string, maxItems: number): Set<number> {
  const selected = new Set<number>();
  if (!Number.isFinite(maxItems) || maxItems <= 0) return selected;
  const parts = rangeText.split(/[,;\s]+/).map((p) => p.trim()).filter(Boolean);
  for (const part of parts) {
    const span = part.match(/^(\d+)\s*-\s*(\d+)$/);
    if (span) {
      let start = Math.max(1, Number(span[1]));
      let end = Math.min(maxItems, Number(span[2]));
      if (start > end) {
        const tmp = start;
        start = end;
        end = tmp;
      }
      for (let i = start; i <= end; i++) {
        selected.add(i - 1);
      }
      continue;
    }
    const single = part.match(/^(\d+)$/);
    if (single) {
      const idx = Number(single[1]);
      if (idx >= 1 && idx <= maxItems) {
        selected.add(idx - 1);
      }
    }
  }
  return selected;
}

export interface ParsedChecksumSidecar {
  algorithm: 'sha256' | 'md5';
  hash: string;
}

/**
 * Parses standard .sha256/.sha256sum/.md5/.md5sum sidecar files, BSD-style digests, or bare hex hashes.
 */
export function parseChecksumSidecar(text: string, targetFilename?: string): ParsedChecksumSidecar | null {
  if (!text || typeof text !== 'string') return null;
  const targetBase = targetFilename ? targetFilename.split(/[/\\]/).pop()?.toLowerCase() || '' : '';
  const candidates: Array<{ algo: 'sha256' | 'md5'; hash: string; file: string }> = [];

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;

    // BSD style: SHA256 (file.zip) = <hex> or MD5 (file.zip) = <hex>
    const bsd = line.match(/^(SHA-?256|MD5)\s*\(([^)]+)\)\s*=\s*([a-fA-F0-9]{32}|[a-fA-F0-9]{64})$/i);
    if (bsd) {
      const algo = bsd[1].toUpperCase().startsWith('SHA') ? 'sha256' : 'md5';
      const hash = bsd[3].toLowerCase();
      if ((algo === 'sha256' && hash.length === 64) || (algo === 'md5' && hash.length === 32)) {
        candidates.push({ algo, hash, file: bsd[2].trim().split(/[/\\]/).pop()?.toLowerCase() || '' });
      }
      continue;
    }

    // GNU style: <hex>  [*]<filename>
    const gnu = line.match(/^([a-fA-F0-9]{64}|[a-fA-F0-9]{32})\s+\*?(.+)$/);
    if (gnu) {
      const hash = gnu[1].toLowerCase();
      const algo: 'sha256' | 'md5' = hash.length === 64 ? 'sha256' : 'md5';
      const file = gnu[2].trim().split(/[/\\]/).pop()?.toLowerCase() || '';
      candidates.push({ algo, hash, file });
      continue;
    }

    // Bare hex digest
    const bare = line.match(/^([a-fA-F0-9]{64}|[a-fA-F0-9]{32})$/);
    if (bare) {
      const hash = bare[1].toLowerCase();
      candidates.push({ algo: hash.length === 64 ? 'sha256' : 'md5', hash, file: '' });
    }
  }

  if (candidates.length === 0) return null;
  if (targetBase) {
    const exact = candidates.find((c) => c.file === targetBase);
    if (exact) return { algorithm: exact.algo, hash: exact.hash };
  }
  const first = candidates[0];
  return { algorithm: first.algo, hash: first.hash };
}

/**
 * Skips automatic retries for permanent HTTP client errors or invalid URLs.
 */
export function isRetryableDownloadError(message: string): boolean {
  const m = (message || '').toLowerCase();
  if (!m) return true;
  if (/\b(http\s*)?(400|401|403|404|405|410|451)\b/.test(m)) return false;
  if (m.includes('unsupported url') || m.includes('invalid url') || m.includes('checksum mismatch') || m.includes('sha-256 mismatch')) {
    return false;
  }
  return true;
}

/**
 * Exponential backoff delay (2s, 4s, 8s, 16s, 32s, capped at 60s) with optional jitter.
 */
export function computeRetryBackoffMs(retryAttempt: number, jitterRatio = 0): number {
  const exp = Math.max(0, Math.floor(retryAttempt) - 1);
  const base = Math.min(60_000, 2_000 * Math.pow(2, exp));
  const clampedJitter = Math.max(0, Math.min(0.5, jitterRatio));
  return Math.round(base * (1 + clampedJitter));
}

export interface AdaptiveScaleInput {
  viewportWidth: number;
  viewportHeight: number;
  workAreaWidth?: number;
  workAreaHeight?: number;
  devicePixelRatio?: number;
  preference?: UiScalePreference | null;
}

/**
 * Computes an adaptive root `html` font-size (px) so rem-scaled Tailwind typography,
 * padding, and component dimensions automatically stay crisp and proportional on
 * lower-resolution Windows displays (1024x768, 1280x720, 1366x768, 125%-150% DPI)
 * as well as Full HD, 2K, and 4K monitors.
 */
export function computeAdaptiveRootFontSize(input: AdaptiveScaleInput): number {
  const pref = input.preference ?? 'auto';
  if (pref === 'compact') return 13;
  if (pref === 'balanced') return 14.25;
  if (pref === 'standard') return 16;
  if (pref === 'large') return 17.5;

  const vw = Math.max(320, Number.isFinite(input.viewportWidth) ? input.viewportWidth : 1280);
  const vh = Math.max(320, Number.isFinite(input.viewportHeight) ? input.viewportHeight : 720);

  if (vw < 640) {
    return 14;
  }

  // Evaluate effective usable area (viewport inside window, optionally bounded by screen workArea)
  const effectiveW = input.workAreaWidth && input.workAreaWidth > 0 ? Math.min(vw, input.workAreaWidth) : vw;
  const effectiveH = input.workAreaHeight && input.workAreaHeight > 0 ? Math.min(vh, input.workAreaHeight) : vh;

  const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
  const wFactor = clamp01((effectiveW - 920) / (1520 - 920));
  const hFactor = clamp01((effectiveH - 540) / (860 - 540));

  // Height is usually the scarcest resource on 720p/768p laptops; use bottleneck blend
  let factor = Math.min(wFactor, hFactor) * 0.72 + ((wFactor + hFactor) / 2) * 0.28;

  // Slightly trim high-DPI laptops (>100% OS scaling) when effective CSS area is modest (125%-150%+ scaling)
  const dpr = input.devicePixelRatio && Number.isFinite(input.devicePixelRatio) ? input.devicePixelRatio : 1;
  if (dpr >= 1.4 && effectiveW <= 1540) {
    factor = Math.max(0, factor - 0.08);
  } else if (dpr >= 1.2 && effectiveW <= 1540) {
    factor = Math.max(0, factor - 0.04);
  }

  const minPx = 12.75;
  const maxPx = 16;
  let rawPx = minPx + factor * (maxPx - minPx);

  // Gently scale up on 2K / 4K monitors without changing 1080p (16px)
  if (effectiveW >= 2200 && effectiveH >= 1150) {
    const hiResFactor = clamp01((effectiveW - 2200) / (3400 - 2200));
    rawPx += hiResFactor * 0.5;
  }

  // Snap to 0.25px increments for clean text rasterization
  return Math.max(12.5, Math.min(16.5, Math.round(rawPx * 4) / 4));
}

export interface ScreenWorkArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SavedWindowBoundsInput {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  maximized?: boolean;
}

export interface ConstrainedWindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  minWidth: number;
  minHeight: number;
  maximized: boolean;
}

/**
 * Computes resolution-aware Electron window bounds and minimum dimensions clamped inside
 * a monitor's usable workArea (preventing taskbar clipping or off-screen placement).
 */
export function computeConstrainedWindowBounds(
  saved: SavedWindowBoundsInput | null | undefined,
  workArea: ScreenWorkArea,
): ConstrainedWindowBounds {
  const waX = Number.isFinite(workArea.x) ? Math.round(workArea.x) : 0;
  const waY = Number.isFinite(workArea.y) ? Math.round(workArea.y) : 0;
  const waW = Math.max(480, Math.round(Number.isFinite(workArea.width) ? workArea.width : 1280));
  const waH = Math.max(360, Math.round(Number.isFinite(workArea.height) ? workArea.height : 720));

  const minWidth = Math.min(820, Math.max(560, Math.floor(waW * 0.72)), waW);
  const minHeight = Math.min(520, Math.max(400, Math.floor(waH * 0.72)), waH);

  const defaultW = Math.min(1340, Math.max(minWidth, Math.round(waW * 0.88)), waW);
  const defaultH = Math.min(840, Math.max(minHeight, Math.round(waH * 0.88)), waH);

  const rawW = typeof saved?.width === 'number' && Number.isFinite(saved.width) ? Math.round(saved.width) : defaultW;
  const rawH = typeof saved?.height === 'number' && Number.isFinite(saved.height) ? Math.round(saved.height) : defaultH;

  const width = Math.max(minWidth, Math.min(waW, rawW));
  const height = Math.max(minHeight, Math.min(waH, rawH));

  const centeredX = waX + Math.floor((waW - width) / 2);
  const centeredY = waY + Math.floor((waH - height) / 2);

  const rawX = typeof saved?.x === 'number' && Number.isFinite(saved.x) ? Math.round(saved.x) : centeredX;
  const rawY = typeof saved?.y === 'number' && Number.isFinite(saved.y) ? Math.round(saved.y) : centeredY;

  const maxX = waX + Math.max(0, waW - width);
  const maxY = waY + Math.max(0, waH - height);

  const x = Math.max(waX, Math.min(maxX, rawX));
  const y = Math.max(waY, Math.min(maxY, rawY));

  return {
    x,
    y,
    width,
    height,
    minWidth,
    minHeight,
    maximized: Boolean(saved?.maximized),
  };
}

/**
 * Selects public fallback trackers not yet present on a torrent, strictly respecting
 * BEP-27 private torrents (`isPrivate = true` always returns an empty array).
 */
export function selectFallbackTrackers(
  existingUrls: string[],
  candidates: string[],
  isPrivate = false,
): string[] {
  if (isPrivate) return [];
  const seen = new Set(existingUrls.map((u) => u.trim().toLowerCase()).filter(Boolean));
  const missing: string[] = [];
  for (const raw of candidates) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      missing.push(trimmed);
    }
  }
  return missing;
}



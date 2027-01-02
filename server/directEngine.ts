import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import type { DownloadCategory, DownloadItem, DownloadSegment, FileConflictPolicy, ProbeResult, YouTubeFormat } from '../src/shared/types';
import {
  buildSitePresetHeaders,
  categorizeFile,
  computeEtaSeconds,
  computeRetryBackoffMs,
  detectLinkType,
  ensureMediaExtension,
  extractFilenameFromUrl,
  findMatchingSitePreset,
  INTERNAL_TEST_SCHEME,
  isRetryableDownloadError,
  matchAutoRule,
  parseChecksumSidecar,
  parseMagnetUri,
  sanitizeFilename,
  smoothSpeedBps,
} from '../src/shared/utils';
import { extractArchiveFile, isSupportedArchive, type ExtractResult } from './archiveExtractor';
import { DATA_DIR, db, DEFAULT_DOWNLOADS_DIR } from './database';
import { downloadFtpRange, probeFtp } from './ftpClient';
import { isProxyActiveFor, openProxyTunnel } from './proxyAgent';
import {
  assertAllowedStorageDir,
  assertInsideDirectory,
  resolveSafeChildPath,
  validateExternalFtpUrl,
  validateExternalHttpUrl,
} from './security';
import { downloadYouTubeMedia, probeYouTubeVideo } from './youtubeClient';

interface ActiveJob {
  id: string;
  aborted: boolean;
  paused: boolean;
  controllers: Set<AbortController>;
  timers: Set<NodeJS.Timeout>;
  bytesSinceLastTick: number;
  lastTickTs: number;
  smoothedSpeedBps: number;
  speedLimitKbps: number;
  totalBytes: number;
  segmentBytes: Map<number, number>;
  segmentStatuses: Map<number, DownloadSegment['status']>;
  activeSegments: Set<number>;
}

const MAX_REDIRECTS = 5;
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function isGenericOrExtensionlessFilename(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed || trimmed === 'download.bin' || trimmed === 'download') return true;
  // Pure numeric or short attachment slug without a recognized extension (e.g. "1", "macos-iso-torrent.42175")
  if (/^\d+$/.test(trimmed)) return true;
  const dot = trimmed.lastIndexOf('.');
  if (dot <= 0) return true;
  const ext = trimmed.slice(dot + 1);
  if (/^\d+$/.test(ext)) return true;
  return false;
}

function parseContentDispositionFilename(header: string | undefined): string | null {
  if (!header) return null;
  const utf8Match = header.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
  if (utf8Match?.[1]) {
    try {
      return sanitizeFilename(decodeURIComponent(utf8Match[1].trim()));
    } catch {
      return sanitizeFilename(utf8Match[1].trim());
    }
  }
  const plainMatch = header.match(/filename\s*=\s*"?([^";]+)"?/i);
  if (plainMatch?.[1]) {
    return sanitizeFilename(plainMatch[1].trim());
  }
  return null;
}

function parseInternalTestSpec(rawUrl: string): { filename: string; sizeBytes: number; rateCapBps: number } | null {
  if (!rawUrl.toLowerCase().startsWith(INTERNAL_TEST_SCHEME)) return null;
  const withoutScheme = rawUrl.slice(INTERNAL_TEST_SCHEME.length);
  const [namePart, queryPart] = withoutScheme.split('?');
  const params = new URLSearchParams(queryPart || '');
  const sizeMbRaw = Number(params.get('mb') || '16');
  const sizeMb = Math.min(256, Math.max(1, Number.isFinite(sizeMbRaw) ? sizeMbRaw : 16));
  const speedMbRaw = Number(params.get('speed') || '6');
  const speedMb = Math.min(100, Math.max(0.5, Number.isFinite(speedMbRaw) ? speedMbRaw : 6));
  const filename = sanitizeFilename(namePart || `vektor-test-${sizeMb}mb.bin`);
  return {
    filename,
    sizeBytes: Math.round(sizeMb * 1024 * 1024),
    rateCapBps: Math.round(speedMb * 1024 * 1024),
  };
}

function resolveCategoryDir(
  baseDir: string,
  category: DownloadCategory,
  useCategoryFolders: boolean,
  categoryFolderMap?: Partial<Record<DownloadCategory, string>>,
): string {
  const mapped = categoryFolderMap?.[category]?.trim();
  const dir = mapped
    ? path.resolve(mapped)
    : useCategoryFolders
      ? path.join(path.resolve(baseDir || DEFAULT_DOWNLOADS_DIR), sanitizeFilename(category))
      : path.resolve(baseDir || DEFAULT_DOWNLOADS_DIR);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export class DirectDownloadEngine {
  private activeJobs = new Map<string, ActiveJob>();
  private retryTimers = new Map<string, NodeJS.Timeout>();
  private liveStageLabels = new Map<string, string>();
  private onChange: () => void;
  private onCompleted: ((item: DownloadItem) => void) | null = null;
  private keepAliveHttp = new http.Agent({ keepAlive: true, maxSockets: 64 });
  private keepAliveHttps = new https.Agent({ keepAlive: true, maxSockets: 64 });
  private effectiveDownloadLimitBps = 0;

  setOnCompleted(cb: (item: DownloadItem) => void): void {
    this.onCompleted = cb;
  }

  getLiveStageLabel(id: string): string | null {
    return this.liveStageLabels.get(id) ?? null;
  }

  setStageLabel(id: string, label: string | null): void {
    if (label && label.trim()) {
      this.liveStageLabels.set(id, label.trim());
    } else {
      this.liveStageLabels.delete(id);
    }
    this.onChange();
  }

  constructor(onChange: () => void) {
    this.onChange = onChange;
  }

  setEffectiveDownloadLimitKbps(kbps: number): void {
    this.effectiveDownloadLimitBps = kbps > 0 ? kbps * 1024 : 0;
  }

  getTotalSpeedBps(): number {
    let total = 0;
    for (const job of this.activeJobs.values()) {
      if (!job.paused && !job.aborted) {
        total += job.smoothedSpeedBps;
      }
    }
    return Math.round(total);
  }

  getActiveCount(): number {
    return this.activeJobs.size;
  }

  private resolveEffectiveHeaders(
    rawUrl: string,
    explicitHeaders?: Record<string, string> | null,
  ): Record<string, string> | null {
    const merged: Record<string, string> = {};
    const lowerToKey = new Map<string, string>();
    const setKey = (k: string, v: string) => {
      const cleanK = k.replace(/[\r\n\x00-\x1f\x7f]/g, '').trim();
      const cleanV = String(v).replace(/[\r\n\x00-\x1f\x7f]/g, '').trim();
      if (!cleanK || !cleanV || !/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(cleanK)) return;
      const prevKey = lowerToKey.get(cleanK.toLowerCase());
      if (prevKey && prevKey !== cleanK) delete merged[prevKey];
      lowerToKey.set(cleanK.toLowerCase(), cleanK);
      merged[cleanK] = cleanV;
    };

    const preset = findMatchingSitePreset(rawUrl, db.listSitePresets());
    if (preset) {
      for (const [k, v] of Object.entries(buildSitePresetHeaders(preset))) {
        setKey(k, v);
      }
    }
    if (explicitHeaders) {
      for (const [k, v] of Object.entries(explicitHeaders)) {
        setKey(k, v);
      }
    }
    return Object.keys(merged).length > 0 ? merged : null;
  }

  async probe(
    rawUrl: string,
    customHeaders?: Record<string, string> | null,
    youtubeFormat: YouTubeFormat = 'mp4',
  ): Promise<ProbeResult> {
    const url = rawUrl.trim();
    const protocol = detectLinkType(url);

    if (protocol === 'internal-test') {
      const spec = parseInternalTestSpec(url);
      if (!spec) {
        return { url, protocol, valid: false, filename: '', totalBytes: 0, supportsResume: true, mimeType: null, category: 'Other', error: 'Invalid test URL.' };
      }
      const dup = db.findDownloadByUrl(url);
      return {
        url,
        protocol,
        valid: true,
        filename: spec.filename,
        totalBytes: spec.sizeBytes,
        supportsResume: true,
        mimeType: 'application/octet-stream',
        category: categorizeFile(spec.filename),
        isDuplicate: Boolean(dup),
        duplicateId: dup?.id,
      };
    }

    if (protocol === 'magnet') {
      const magnet = parseMagnetUri(url);
      if (!magnet) {
        return { url, protocol, valid: false, filename: '', totalBytes: 0, supportsResume: false, mimeType: null, category: 'Torrents', error: 'Invalid magnet URI: missing valid btih info hash.' };
      }
      const dup = db.findTorrentByHash(magnet.infoHash);
      return {
        url,
        protocol,
        valid: true,
        filename: magnet.name,
        totalBytes: magnet.exactLength ?? 0,
        supportsResume: true,
        mimeType: 'application/x-bittorrent',
        category: 'Torrents',
        isDuplicate: Boolean(dup),
        duplicateId: dup?.id,
        magnetInfo: { infoHash: magnet.infoHash, name: magnet.name, trackers: magnet.trackers },
      };
    }

    if (protocol === 'youtube') {
      try {
        const fmt: YouTubeFormat = youtubeFormat === 'mp3' ? 'mp3' : 'mp4';
        const effectiveHeaders = this.resolveEffectiveHeaders(url, customHeaders);
        const ytInfo = await probeYouTubeVideo(url, fmt, effectiveHeaders?.Cookie ?? null);
        const dup = db.findDownloadByUrl(url);
        return {
          url,
          protocol,
          valid: true,
          filename: ytInfo.filename,
          totalBytes: ytInfo.estimatedBytes,
          supportsResume: false,
          mimeType: ytInfo.mimeType,
          category: fmt === 'mp3' ? 'Audio' : 'Videos',
          isDuplicate: Boolean(dup),
          duplicateId: dup?.id,
          youtubeInfo: {
            videoId: ytInfo.videoId,
            title: ytInfo.title,
            author: ytInfo.author,
            durationSeconds: ytInfo.durationSeconds,
            thumbnailUrl: ytInfo.thumbnailUrl,
            availableQualities: ytInfo.availableQualities,
          },
        };
      } catch (err) {
        const fallbackName = ensureMediaExtension(extractFilenameFromUrl(url), youtubeFormat === 'mp3' ? 'mp3' : 'mp4');
        return {
          url,
          protocol,
          valid: false,
          filename: fallbackName,
          totalBytes: 0,
          supportsResume: false,
          mimeType: youtubeFormat === 'mp3' ? 'audio/mpeg' : 'video/mp4',
          category: youtubeFormat === 'mp3' ? 'Audio' : 'Videos',
          error: err instanceof Error ? err.message : 'Unable to probe YouTube video.',
        };
      }
    }

    if (protocol === 'ftp' || protocol === 'ftps') {
      try {
        const validated = await validateExternalFtpUrl(url);
        const info = await probeFtp(validated);
        const dup = db.findDownloadByUrl(url);
        return {
          url,
          protocol,
          valid: true,
          filename: info.filename,
          totalBytes: info.totalBytes,
          supportsResume: info.supportsResume,
          mimeType: info.mimeType,
          category: categorizeFile(info.filename),
          isDuplicate: Boolean(dup),
          duplicateId: dup?.id,
        };
      } catch (err) {
        const filename = extractFilenameFromUrl(url);
        return {
          url,
          protocol,
          valid: false,
          filename,
          totalBytes: 0,
          supportsResume: false,
          mimeType: 'application/octet-stream',
          category: categorizeFile(filename),
          error: err instanceof Error ? err.message : 'Unable to probe FTP server.',
        };
      }
    }

    if (protocol !== 'http' && protocol !== 'https' && protocol !== 'torrent') {
      return {
        url,
        protocol,
        valid: false,
        filename: '',
        totalBytes: 0,
        supportsResume: false,
        mimeType: null,
        category: 'Other',
        error: 'Unsupported URL scheme. Use HTTP, HTTPS, FTP, FTPS, YouTube URL, magnet, or .torrent links.',
      };
    }

    try {
      const validated = await validateExternalHttpUrl(url);
      const effectiveHeaders = this.resolveEffectiveHeaders(url, customHeaders);
      const info = await this.probeHttpWithRedirects(validated, 0, effectiveHeaders);
      const dup = db.findDownloadByUrl(url);
      return {
        url,
        protocol,
        valid: true,
        filename: info.filename,
        totalBytes: info.totalBytes,
        supportsResume: info.supportsResume,
        mimeType: info.mimeType,
        category: categorizeFile(info.filename),
        isDuplicate: Boolean(dup),
        duplicateId: dup?.id,
      };
    } catch (err) {
      const fallbackName = extractFilenameFromUrl(url);
      return {
        url,
        protocol,
        valid: false,
        filename: fallbackName,
        totalBytes: 0,
        supportsResume: false,
        mimeType: null,
        category: categorizeFile(fallbackName),
        error: err instanceof Error ? err.message : 'Unable to probe URL.',
      };
    }
  }

  private buildRequestHeaders(
    customHeaders: Record<string, string> | null | undefined,
    extra: Record<string, string>,
    stripSensitive = false,
  ): Record<string, string> {
    const out: Record<string, string> = {};
    let hasUserAgent = false;
    let hasAccept = false;
    if (customHeaders) {
      for (const [k, v] of Object.entries(customHeaders)) {
        const lower = k.toLowerCase();
        if (lower === 'host' || lower === 'content-length' || lower === 'connection') continue;
        if (stripSensitive && (lower === 'authorization' || lower === 'cookie')) continue;
        if (lower === 'user-agent') hasUserAgent = true;
        if (lower === 'accept') hasAccept = true;
        out[k] = v;
      }
    }
    if (!hasUserAgent) out['User-Agent'] = USER_AGENT;
    if (!hasAccept) out.Accept = '*/*';
    return { ...out, ...extra };
  }

  private async prepareProxyConnection(
    url: URL,
    timeoutMs: number,
  ): Promise<{ createConnection?: () => net.Socket; proxied: boolean }> {
    const proxy = db.getSettings().proxy;
    if (!isProxyActiveFor(proxy, 'direct', url.hostname) || !proxy) {
      return { proxied: false };
    }
    const isHttps = url.protocol === 'https:';
    const port = url.port ? Number(url.port) : isHttps ? 443 : 80;
    const rawTunnel = await openProxyTunnel(proxy, url.hostname, port, timeoutMs);
    const socket = isHttps ? tls.connect({ socket: rawTunnel, servername: url.hostname }) : rawTunnel;
    return {
      proxied: true,
      createConnection: () => socket,
    };
  }

  private async probeHttpWithRedirects(
    url: URL,
    redirectCount: number,
    customHeaders?: Record<string, string> | null,
    originHost?: string,
  ): Promise<{ filename: string; totalBytes: number; supportsResume: boolean; mimeType: string | null }> {
    if (redirectCount > MAX_REDIRECTS) throw new Error('Too many redirects while probing URL.');
    const initialHost = originHost ?? url.origin;
    const crossOrigin = url.origin !== initialHost;
    const fallbackToRange = () => this.probeRangeFallback(url, 0, customHeaders, initialHost);
    const proxyConn = await this.prepareProxyConnection(url, 8000);
    return new Promise((resolve, reject) => {
      const client = url.protocol === 'https:' ? https : http;
      const headers = this.buildRequestHeaders(customHeaders, { Connection: 'close' }, crossOrigin);
      let settled = false;
      const finishResolve = (val: { filename: string; totalBytes: number; supportsResume: boolean; mimeType: string | null }) => {
        if (settled) return;
        settled = true;
        resolve(val);
      };
      const finishReject = (err: Error) => {
        if (settled) return;
        settled = true;
        reject(err);
      };
      const req = client.request(
        url,
        {
          method: 'HEAD',
          agent: proxyConn.proxied ? false : undefined,
          ...(proxyConn.createConnection ? { createConnection: proxyConn.createConnection } : {}),
          headers,
          timeout: 8000,
        },
        async (res) => {
          const status = res.statusCode ?? 0;
          if (status >= 300 && status < 400 && res.headers.location) {
            res.resume();
            try {
              const nextUrl = new URL(res.headers.location, url);
              const checked = await validateExternalHttpUrl(nextUrl.toString());
              finishResolve(await this.probeHttpWithRedirects(checked, redirectCount + 1, customHeaders, initialHost));
            } catch (e) {
              finishReject(e instanceof Error ? e : new Error('Redirect failed.'));
            }
            return;
          }

          if (status === 405 || status === 403 || status === 400 || status === 501 || status === 429) {
            res.resume();
            try {
              finishResolve(await fallbackToRange());
            } catch (e) {
              finishReject(e instanceof Error ? e : new Error('Range probe failed.'));
            }
            return;
          }

          if (status >= 400) {
            res.resume();
            finishReject(new Error(`Server responded with HTTP ${status}.`));
            return;
          }

          const contentLength = Number(res.headers['content-length'] ?? '0');
          const acceptRanges = String(res.headers['accept-ranges'] ?? '').toLowerCase();
          const mimeType = res.headers['content-type'] ? String(res.headers['content-type']).split(';')[0] : null;
          const filename =
            parseContentDispositionFilename(String(res.headers['content-disposition'] ?? '')) ??
            extractFilenameFromUrl(url.toString());

          res.resume();
          finishResolve({
            filename,
            totalBytes: Number.isFinite(contentLength) && contentLength > 0 ? contentLength : 0,
            supportsResume: acceptRanges.includes('bytes') && contentLength > 0,
            mimeType,
          });
        },
      );
      req.on('timeout', () => {
        req.destroy();
        // Servers like XenForo/Cloudflare often stall HEAD — try Range GET fallback
        void fallbackToRange().then(finishResolve, (e) =>
          finishReject(e instanceof Error ? e : new Error('Connection timed out while probing server.')),
        );
      });
      req.on('error', (err) => {
        if (settled) return;
        void fallbackToRange().then(finishResolve, () => finishReject(err));
      });
      req.end();
    });
  }

  private async probeRangeFallback(
    url: URL,
    redirectCount = 0,
    customHeaders?: Record<string, string> | null,
    originHost?: string,
  ): Promise<{ filename: string; totalBytes: number; supportsResume: boolean; mimeType: string | null }> {
    if (redirectCount > MAX_REDIRECTS) throw new Error('Too many redirects while probing URL.');
    const initialHost = originHost ?? url.origin;
    const crossOrigin = url.origin !== initialHost;
    const proxyConn = await this.prepareProxyConnection(url, 8000);
    return new Promise((resolve, reject) => {
      const client = url.protocol === 'https:' ? https : http;
      const headers = this.buildRequestHeaders(
        customHeaders,
        { Range: 'bytes=0-0', Connection: 'close' },
        crossOrigin,
      );
      let settled = false;
      const finishResolve = (val: { filename: string; totalBytes: number; supportsResume: boolean; mimeType: string | null }) => {
        if (settled) return;
        settled = true;
        resolve(val);
      };
      const finishReject = (err: Error) => {
        if (settled) return;
        settled = true;
        reject(err);
      };
      const req = client.request(
        url,
        {
          method: 'GET',
          agent: proxyConn.proxied ? false : undefined,
          ...(proxyConn.createConnection ? { createConnection: proxyConn.createConnection } : {}),
          headers,
          timeout: 8000,
        },
        async (res) => {
          const status = res.statusCode ?? 0;
          if (status >= 300 && status < 400 && res.headers.location) {
            res.resume();
            try {
              const nextUrl = new URL(res.headers.location, url);
              const checked = await validateExternalHttpUrl(nextUrl.toString());
              finishResolve(await this.probeRangeFallback(checked, redirectCount + 1, customHeaders, initialHost));
            } catch (e) {
              finishReject(e instanceof Error ? e : new Error('Redirect failed.'));
            }
            return;
          }
          if (status >= 400) {
            res.resume();
            finishReject(new Error(`Server responded with HTTP ${status}.`));
            return;
          }
          const contentRange = String(res.headers['content-range'] ?? '');
          const match = contentRange.match(/\/(\d+)$/);
          const totalBytes = match ? Number(match[1]) : Number(res.headers['content-length'] ?? '0');
          const mimeType = res.headers['content-type'] ? String(res.headers['content-type']).split(';')[0] : null;
          const filename =
            parseContentDispositionFilename(String(res.headers['content-disposition'] ?? '')) ??
            extractFilenameFromUrl(url.toString());
          res.destroy();
          finishResolve({
            filename,
            totalBytes: Number.isFinite(totalBytes) ? totalBytes : 0,
            supportsResume: status === 206 && totalBytes > 0,
            mimeType,
          });
        },
      );
      req.on('timeout', () => {
        req.destroy();
        finishReject(new Error('Range probe timed out.'));
      });
      req.on('error', (err) => finishReject(err));
      req.end();
    });
  }

  async addDownload(input: {
    url: string;
    filename?: string;
    destinationDir?: string | null;
    connections?: number;
    checksumExpected?: string;
    scheduledAt?: number | null;
    startImmediately?: boolean;
    priority?: number;
    speedLimitKbps?: number;
    customHeaders?: Record<string, string> | null;
    mirrorUrls?: string[];
    conflictPolicy?: FileConflictPolicy | null;
    youtubeFormat?: YouTubeFormat | null;
    youtubeQuality?: string | null;
    youtubeSubtitles?: boolean;
    youtubeSubtitleLang?: string | null;
    youtubeSubtitleFormat?: 'srt' | 'vtt' | null;
  }): Promise<DownloadItem> {
    const url = input.url.trim();
    const protocol = detectLinkType(url);
    const settings = db.getSettings();

    if (
      protocol !== 'http' &&
      protocol !== 'https' &&
      protocol !== 'internal-test' &&
      protocol !== 'ftp' &&
      protocol !== 'ftps' &&
      protocol !== 'youtube'
    ) {
      throw new Error('Only HTTP, HTTPS, FTP, FTPS, YouTube, and local speed-test URLs can be sent to the Direct Engine.');
    }

    if (protocol === 'http' || protocol === 'https' || protocol === 'youtube') {
      await validateExternalHttpUrl(url);
    } else if (protocol === 'ftp' || protocol === 'ftps') {
      await validateExternalFtpUrl(url);
    }

    const validatedMirrors: string[] = [];
    for (const rawMirror of input.mirrorUrls ?? []) {
      const m = rawMirror.trim();
      if (!m || m === url) continue;
      const mProto = detectLinkType(m);
      if (mProto === 'http' || mProto === 'https') {
        await validateExternalHttpUrl(m);
        validatedMirrors.push(m);
      } else if (mProto === 'ftp' || mProto === 'ftps') {
        await validateExternalFtpUrl(m);
        validatedMirrors.push(m);
      }
    }

    const cleanHeaders = this.resolveEffectiveHeaders(url, input.customHeaders) ?? {};

    const youtubeFormat: YouTubeFormat | null =
      protocol === 'youtube' ? (input.youtubeFormat === 'mp3' ? 'mp3' : 'mp4') : null;
    const youtubeQuality: string | null =
      protocol === 'youtube'
        ? input.youtubeQuality?.trim() || (youtubeFormat === 'mp3' ? '320kbps' : 'best')
        : null;
    const youtubeSubtitles = protocol === 'youtube' && youtubeFormat !== 'mp3' ? Boolean(input.youtubeSubtitles) : false;
    const youtubeSubtitleLang = youtubeSubtitles
      ? (input.youtubeSubtitleLang?.trim() || 'en')
      : null;
    const youtubeSubtitleFormat: 'srt' | 'vtt' | null = youtubeSubtitles
      ? (input.youtubeSubtitleFormat === 'vtt' ? 'vtt' : 'srt')
      : null;

    const rawName = input.filename?.trim() || extractFilenameFromUrl(url);
    const filename =
      protocol === 'youtube' && youtubeFormat
        ? ensureMediaExtension(rawName, youtubeFormat)
        : sanitizeFilename(rawName);
    const matchedRule = matchAutoRule(url, filename, db.listAutoRules());
    const category = matchedRule?.targetCategory
      ?? (protocol === 'youtube' ? (youtubeFormat === 'mp3' ? 'Audio' : 'Videos') : categorizeFile(filename));
    let destDir: string;
    const requestedDir = input.destinationDir?.trim() || matchedRule?.destinationDir?.trim() || '';
    if (requestedDir) {
      const configuredRoots = [
        DATA_DIR,
        DEFAULT_DOWNLOADS_DIR,
        settings.defaultDownloadDir,
        settings.defaultTorrentDir,
        ...Object.values(settings.categoryFolderMap ?? {}),
        ...db.listAutoRules().map((r) => r.destinationDir).filter((d): d is string => Boolean(d && d.trim())),
      ];
      destDir = assertAllowedStorageDir(requestedDir, configuredRoots);
      fs.mkdirSync(destDir, { recursive: true });
    } else {
      destDir = resolveCategoryDir(
        settings.defaultDownloadDir,
        category,
        settings.categoryFoldersEnabled,
        settings.categoryFolderMap,
      );
    }
    const effectivePolicy: FileConflictPolicy = input.conflictPolicy ?? settings.fileConflictPolicy ?? 'auto-rename';

    if (effectivePolicy === 'skip') {
      const targetPath = resolveSafeChildPath(destDir, filename);
      if (fs.existsSync(targetPath)) {
        throw new Error(`Skipped "${filename}": file already exists in destination folder.`);
      }
    }

    const matchedPreset = findMatchingSitePreset(url, db.listSitePresets());
    const presetMaxConn = matchedPreset?.maxConnections && matchedPreset.maxConnections > 0
      ? Math.min(16, Math.max(1, Math.round(matchedPreset.maxConnections)))
      : 0;
    const presetSpeedCapKbps = matchedPreset?.speedLimitKbps && matchedPreset.speedLimitKbps > 0
      ? Math.round(matchedPreset.speedLimitKbps)
      : 0;

    const ruleConn = matchedRule?.connections && matchedRule.connections > 0 ? matchedRule.connections : 0;
    const ruleSpeedCapKbps = matchedRule?.speedLimitKbps && matchedRule.speedLimitKbps > 0 ? matchedRule.speedLimitKbps : 0;
    const requestedConn = input.connections ?? (ruleConn > 0 ? ruleConn : presetMaxConn > 0 ? presetMaxConn : settings.defaultConnectionsPerDownload);
    const cappedConn = presetMaxConn > 0 ? Math.min(requestedConn, presetMaxConn) : requestedConn;
    const maxConn = settings.lowResourceMode ? Math.min(4, cappedConn) : cappedConn;
    const connections = protocol === 'youtube' ? 1 : Math.max(1, Math.min(16, maxConn));
    const effectiveSpeedLimitKbps =
      input.speedLimitKbps && input.speedLimitKbps > 0
        ? Math.max(0, Math.round(input.speedLimitKbps))
        : ruleSpeedCapKbps > 0
          ? Math.round(ruleSpeedCapKbps)
          : presetSpeedCapKbps;
    const effectivePriority = input.priority ?? (matchedRule?.priority && matchedRule.priority > 0 ? matchedRule.priority : 5);
    const shouldStartPaused = Boolean(matchedRule?.startPaused) && input.startImmediately === undefined;
    const existing = db.listDownloads();

    const id = `dl_${crypto.randomUUID().slice(0, 12)}`;
    const now = Date.now();
    const isScheduled = Boolean(input.scheduledAt && input.scheduledAt > now);

    const item: DownloadItem = {
      id,
      url,
      filename,
      category,
      protocol,
      destinationDir: destDir,
      totalBytes: 0,
      downloadedBytes: 0,
      speedBps: 0,
      etaSeconds: null,
      status: isScheduled ? 'scheduled' : shouldStartPaused ? 'paused' : 'queued',
      connections,
      activeConnections: 0,
      supportsResume: protocol === 'internal-test' || protocol === 'youtube',
      priority: effectivePriority,
      queuePosition: existing.length + 1,
      retries: 0,
      maxRetries: settings.maxRetries,
      checksumExpected: input.checksumExpected?.trim().toLowerCase() || null,
      checksumActual: null,
      checksumVerified: null,
      errorMessage: null,
      mimeType: protocol === 'youtube' ? (youtubeFormat === 'mp3' ? 'audio/mpeg' : 'video/mp4') : null,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      scheduledAt: input.scheduledAt ?? null,
      speedLimitKbps: effectiveSpeedLimitKbps,
      customHeaders: Object.keys(cleanHeaders).length > 0 ? cleanHeaders : null,
      mirrorUrls: validatedMirrors,
      conflictPolicy: input.conflictPolicy ?? null,
      youtubeFormat,
      youtubeQuality,
      youtubeSubtitles,
      youtubeSubtitleLang,
      youtubeSubtitleFormat,
    };

    if (protocol === 'internal-test') {
      const spec = parseInternalTestSpec(url);
      if (spec) {
        item.totalBytes = spec.sizeBytes;
        item.mimeType = 'application/octet-stream';
        item.supportsResume = true;
      }
    }

    db.insertDownload(item);
    if (matchedRule) {
      db.incrementAutoRuleMatch(matchedRule.id);
    }
    this.onChange();

    if (!isScheduled && !shouldStartPaused && input.startImmediately !== false) {
      void this.startDownload(id);
    }

    return db.getDownload(id) ?? item;
  }

  setSpeedLimit(id: string, speedLimitKbps: number): void {
    const clean = Math.max(0, Math.round(speedLimitKbps));
    const active = this.activeJobs.get(id);
    if (active) active.speedLimitKbps = clean;
    db.updateDownload(id, { speedLimitKbps: clean });
    this.onChange();
  }

  reorderQueue(id: string, target: 'up' | 'down' | number): boolean {
    const changed = db.reorderDownloadQueue(id, target);
    if (changed) this.onChange();
    return changed;
  }

  private clearRetryTimer(id: string): void {
    const timer = this.retryTimers.get(id);
    if (timer) {
      clearTimeout(timer);
      this.retryTimers.delete(id);
    }
  }

  private getEffectivePerConnectionCapBps(job: ActiveJob): number {
    const itemCapBps = job.speedLimitKbps > 0 ? job.speedLimitKbps * 1024 : 0;
    const globalCapBps = this.effectiveDownloadLimitBps;

    let combined = 0;
    if (globalCapBps > 0 && itemCapBps > 0) combined = Math.min(globalCapBps, itemCapBps);
    else combined = globalCapBps > 0 ? globalCapBps : itemCapBps;

    if (combined <= 0) return 0;
    return Math.max(16 * 1024, Math.floor(combined / Math.max(1, job.activeSegments.size)));
  }

  async startDownload(id: string): Promise<void> {
    if (this.activeJobs.has(id)) return;
    this.clearRetryTimer(id);
    const item = db.getDownload(id);
    if (!item || item.status === 'completed') return;

    const job: ActiveJob = {
      id,
      aborted: false,
      paused: false,
      controllers: new Set(),
      timers: new Set(),
      bytesSinceLastTick: 0,
      lastTickTs: Date.now(),
      smoothedSpeedBps: 0,
      speedLimitKbps: item.speedLimitKbps ?? 0,
      totalBytes: item.totalBytes,
      segmentBytes: new Map(),
      segmentStatuses: new Map(),
      activeSegments: new Set(),
    };
    this.activeJobs.set(id, job);

    db.updateDownload(id, { status: 'connecting', errorMessage: null, speedBps: 0 });
    this.onChange();

    try {
      if (item.protocol === 'internal-test') {
        await this.runInternalTestDownload(item, job);
      } else if (item.protocol === 'ftp' || item.protocol === 'ftps') {
        await this.runFtpDownload(item, job);
      } else if (item.protocol === 'youtube') {
        await this.runYouTubeDownload(item, job);
      } else {
        await this.runHttpDownload(item, job);
      }
    } catch (err) {
      if (!job.paused && !job.aborted) {
        const current = db.getDownload(id);
        const settings = db.getSettings();
        const retries = (current?.retries ?? 0) + 1;
        const maxRetries = current?.maxRetries ?? settings.maxRetries;
        const message = err instanceof Error ? err.message : 'Download failed unexpectedly.';
        const retryable = isRetryableDownloadError(message);

        if (settings.autoRetry && retryable && retries <= maxRetries) {
          const backoffMs = computeRetryBackoffMs(retries, Math.random() * 0.25);
          const backoffSec = Math.max(1, Math.round(backoffMs / 1000));
          db.updateDownload(id, {
            status: 'connecting',
            retries,
            speedBps: 0,
            activeConnections: 0,
            errorMessage: `Retry ${retries}/${maxRetries} in ${backoffSec}s: ${message}`,
          });
          db.addActivityLog({
            level: 'warning',
            source: 'direct',
            itemId: id,
            message: `Retrying "${current?.filename ?? id}" (${retries}/${maxRetries}) in ${backoffSec}s`,
            detail: message,
          });
          this.activeJobs.delete(id);
          this.onChange();
          const retryTimer = setTimeout(() => {
            this.retryTimers.delete(id);
            const latest = db.getDownload(id);
            if (latest && latest.status === 'connecting') {
              void this.startDownload(id);
            }
          }, backoffMs);
          this.retryTimers.set(id, retryTimer);
          return;
        }

        db.updateDownload(id, {
          status: 'failed',
          speedBps: 0,
          activeConnections: 0,
          etaSeconds: null,
          errorMessage: retryable ? message : `${message} (non-retryable)`,
        });
        db.addActivityLog({
          level: 'error',
          source: 'direct',
          itemId: id,
          message: `Download failed: "${current?.filename ?? id}"`,
          detail: message,
        });
      }
    } finally {
      for (const t of job.timers) clearInterval(t);
      job.timers.clear();
      this.activeJobs.delete(id);
      this.onChange();
    }
  }

  private getTmpDir(downloadId: string): string {
    const dir = path.join(DEFAULT_DOWNLOADS_DIR, '.tmp', sanitizeFilename(downloadId));
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  private getSegmentPartPath(downloadId: string, segIndex: number): string {
    return resolveSafeChildPath(this.getTmpDir(downloadId), `seg_${segIndex}.part`);
  }

  private buildInitialSegments(totalBytes: number, count: number): Array<Omit<DownloadSegment, 'id' | 'downloadId'>> {
    const effectiveCount = totalBytes < 256 * 1024 ? 1 : Math.max(1, Math.min(count, 16));
    const chunkSize = Math.floor(totalBytes / effectiveCount);
    const segments: Array<Omit<DownloadSegment, 'id' | 'downloadId'>> = [];
    for (let i = 0; i < effectiveCount; i++) {
      const startByte = i * chunkSize;
      const endByte = i === effectiveCount - 1 ? totalBytes - 1 : (i + 1) * chunkSize - 1;
      segments.push({
        segmentIndex: i,
        startByte,
        endByte,
        downloadedBytes: 0,
        status: 'pending',
      });
    }
    return segments;
  }

  private attachProgressTicker(item: DownloadItem, job: ActiveJob): NodeJS.Timeout {
    let lastFlushTs = 0;
    let lastWrittenBytes = -1;
    let lastWrittenSpeed = -1;
    let lastWrittenConns = -1;
    const timer = setInterval(() => {
      if (job.aborted || job.paused) return;
      const now = Date.now();
      const settings = db.getSettings();
      const minIntervalMs = settings.lowResourceMode ? 950 : 450;
      if (lastFlushTs > 0 && now - lastFlushTs < minIntervalMs) return;

      const dtSec = Math.max(0.1, (now - job.lastTickTs) / 1000);
      const instant = job.bytesSinceLastTick / dtSec;
      job.smoothedSpeedBps = smoothSpeedBps(job.smoothedSpeedBps, instant, 0.25);
      job.bytesSinceLastTick = 0;
      job.lastTickTs = now;
      lastFlushTs = now;

      let totalDownloaded = 0;
      const segUpdates: Array<{ segmentIndex: number; downloadedBytes: number; status: DownloadSegment['status'] }> = [];
      for (const [segIdx, bytes] of job.segmentBytes.entries()) {
        totalDownloaded += bytes;
        if (job.segmentStatuses.get(segIdx) !== 'completed' && job.activeSegments.has(segIdx)) {
          segUpdates.push({ segmentIndex: segIdx, downloadedBytes: bytes, status: 'active' });
        }
      }

      const roundedSpeed = Math.round(job.smoothedSpeedBps);
      const activeConns = job.activeSegments.size;
      if (
        totalDownloaded === lastWrittenBytes &&
        roundedSpeed === lastWrittenSpeed &&
        activeConns === lastWrittenConns
      ) {
        return;
      }
      lastWrittenBytes = totalDownloaded;
      lastWrittenSpeed = roundedSpeed;
      lastWrittenConns = activeConns;

      if (segUpdates.length > 0) {
        db.updateSegmentsBatch(item.id, segUpdates);
      }

      const totalBytes = job.totalBytes;
      const remaining = totalBytes > 0 ? Math.max(0, totalBytes - totalDownloaded) : 0;
      const eta = totalBytes > 0 ? computeEtaSeconds(remaining, job.smoothedSpeedBps) : null;

      db.updateDownload(item.id, {
        downloadedBytes: totalDownloaded,
        speedBps: roundedSpeed,
        activeConnections: activeConns,
        etaSeconds: eta,
        status: 'downloading',
      });
      this.onChange();
    }, 500);
    job.timers.add(timer);
    return timer;
  }

  /**
   * Deterministic internal byte-stream download engine.
   * Performs REAL multi-connection segmentation, REAL .part file disk writes,
   * REAL pause/resume byte offsets, REAL file assembly, and REAL SHA-256 verification.
   */
  private async runInternalTestDownload(item: DownloadItem, job: ActiveJob): Promise<void> {
    const spec = parseInternalTestSpec(item.url);
    if (!spec) throw new Error('Invalid internal test specification.');

    let segments = db.getSegments(item.id);
    if (segments.length === 0) {
      const created = this.buildInitialSegments(spec.sizeBytes, item.connections);
      db.replaceSegments(item.id, created);
      segments = db.getSegments(item.id);
    }

    for (const seg of segments) {
      job.segmentBytes.set(seg.segmentIndex, seg.downloadedBytes);
      job.segmentStatuses.set(seg.segmentIndex, seg.status);
    }
    job.totalBytes = spec.sizeBytes;

    db.updateDownload(item.id, {
      status: 'downloading',
      totalBytes: spec.sizeBytes,
      supportsResume: true,
      mimeType: 'application/octet-stream',
    });

    const timer = this.attachProgressTicker(item, job);

    const perConnLimit = () => {
      const cap = this.getEffectivePerConnectionCapBps(job);
      if (cap > 0) return Math.min(spec.rateCapBps, cap);
      const activeCount = Math.max(1, job.activeSegments.size);
      return Math.max(64 * 1024, spec.rateCapBps / activeCount);
    };

    const runSegment = async (seg: DownloadSegment) => {
      const partPath = this.getSegmentPartPath(item.id, seg.segmentIndex);
      const segTotal = seg.endByte - seg.startByte + 1;
      let offset = fs.existsSync(partPath) ? fs.statSync(partPath).size : 0;
      if (offset >= segTotal) {
        job.segmentBytes.set(seg.segmentIndex, segTotal);
        job.segmentStatuses.set(seg.segmentIndex, 'completed');
        db.updateSegment(item.id, seg.segmentIndex, segTotal, 'completed');
        return;
      }

      job.activeSegments.add(seg.segmentIndex);
      job.segmentBytes.set(seg.segmentIndex, offset);
      job.segmentStatuses.set(seg.segmentIndex, 'active');
      db.updateSegment(item.id, seg.segmentIndex, offset, 'active');

      const fd = await fs.promises.open(partPath, offset > 0 ? 'a' : 'w');
      const chunkSize = 64 * 1024;
      const buffer = Buffer.allocUnsafe(chunkSize);
      // Fill with deterministic pseudo-binary pattern per segment
      for (let i = 0; i < chunkSize; i++) {
        buffer[i] = (i * 31 + seg.segmentIndex * 17) & 0xff;
      }

      try {
        while (offset < segTotal) {
          if (job.aborted || job.paused) {
            db.updateSegment(item.id, seg.segmentIndex, offset, 'paused');
            return;
          }
          const toWrite = Math.min(chunkSize, segTotal - offset);
          const startedAt = Date.now();
          await fd.write(buffer, 0, toWrite);
          offset += toWrite;
          job.bytesSinceLastTick += toWrite;
          job.segmentBytes.set(seg.segmentIndex, offset);

          // Real token-rate pacing so users can watch multi-segment acceleration, pause & resume cleanly
          const targetMs = (toWrite / perConnLimit()) * 1000;
          const elapsed = Date.now() - startedAt;
          if (targetMs > elapsed) {
            await new Promise((r) => setTimeout(r, Math.min(250, targetMs - elapsed)));
          }
        }
        if (job.aborted || job.paused) {
          job.segmentStatuses.set(seg.segmentIndex, 'paused');
          db.updateSegment(item.id, seg.segmentIndex, offset, 'paused');
          return;
        }
        job.segmentStatuses.set(seg.segmentIndex, 'completed');
        db.updateSegment(item.id, seg.segmentIndex, segTotal, 'completed');
      } finally {
        job.activeSegments.delete(seg.segmentIndex);
        await fd.close();
      }
    };

    await Promise.all(segments.map((s) => runSegment(s)));
    clearInterval(timer);

    if (job.aborted || job.paused) return;

    await this.assembleAndVerify(item, segments, job);
  }

  private async runFtpDownload(item: DownloadItem, job: ActiveJob): Promise<void> {
    const validatedUrl = await validateExternalFtpUrl(item.url);
    let totalBytes = item.totalBytes;
    let supportsResume = item.supportsResume;
    let filename = item.filename;
    let mimeType = item.mimeType;

    if (totalBytes <= 0) {
      const probed = await probeFtp(validatedUrl);
      totalBytes = probed.totalBytes;
      supportsResume = probed.supportsResume;
      mimeType = probed.mimeType;
      if (!item.filename || item.filename === 'download.bin') {
        filename = probed.filename;
      }
      job.totalBytes = totalBytes;
      db.updateDownload(item.id, { totalBytes, supportsResume, mimeType, filename });
    }

    let segments = db.getSegments(item.id);
    if (segments.length === 0) {
      const segCount = supportsResume && totalBytes > 0 ? Math.min(4, item.connections) : 1;
      const created = totalBytes > 0
        ? this.buildInitialSegments(totalBytes, segCount)
        : [{ segmentIndex: 0, startByte: 0, endByte: -1, downloadedBytes: 0, status: 'pending' as const }];
      db.replaceSegments(item.id, created);
      segments = db.getSegments(item.id);
    }

    for (const seg of segments) {
      job.segmentBytes.set(seg.segmentIndex, seg.downloadedBytes);
      job.segmentStatuses.set(seg.segmentIndex, seg.status);
    }

    db.updateDownload(item.id, { status: 'downloading' });
    const timer = this.attachProgressTicker(item, job);

    const runFtpSegment = async (seg: DownloadSegment) => {
      const partPath = this.getSegmentPartPath(item.id, seg.segmentIndex);
      const isRange = seg.endByte >= 0 && supportsResume;
      const segTotal = isRange ? seg.endByte - seg.startByte + 1 : 0;
      const existingSize = fs.existsSync(partPath) ? fs.statSync(partPath).size : 0;

      if (isRange && existingSize >= segTotal) {
        job.segmentBytes.set(seg.segmentIndex, segTotal);
        job.segmentStatuses.set(seg.segmentIndex, 'completed');
        db.updateSegment(item.id, seg.segmentIndex, segTotal, 'completed');
        return;
      }

      const startOffset = isRange ? seg.startByte + existingSize : 0;
      let downloaded = isRange ? existingSize : 0;
      job.activeSegments.add(seg.segmentIndex);
      job.segmentBytes.set(seg.segmentIndex, downloaded);
      job.segmentStatuses.set(seg.segmentIndex, 'active');
      db.updateSegment(item.id, seg.segmentIndex, downloaded, 'active');

      const controller = new AbortController();
      job.controllers.add(controller);
      const out = fs.createWriteStream(partPath, { flags: isRange && existingSize > 0 ? 'a' : 'w' });

      try {
        await downloadFtpRange({
          url: validatedUrl,
          startOffset,
          endByte: isRange ? seg.endByte : -1,
          outStream: out,
          signal: controller.signal,
          onData: (len) => {
            downloaded += len;
            job.bytesSinceLastTick += len;
            job.segmentBytes.set(seg.segmentIndex, downloaded);
          },
          getRateLimitBps: () => this.getEffectivePerConnectionCapBps(job),
        });
        const nextStatus = job.aborted || job.paused ? 'paused' : 'completed';
        job.segmentStatuses.set(seg.segmentIndex, nextStatus);
        db.updateSegment(item.id, seg.segmentIndex, downloaded, nextStatus);
      } catch (err) {
        out.destroy();
        if (job.aborted || job.paused) {
          job.segmentStatuses.set(seg.segmentIndex, 'paused');
          db.updateSegment(item.id, seg.segmentIndex, downloaded, 'paused');
        } else {
          throw err;
        }
      } finally {
        job.controllers.delete(controller);
        job.activeSegments.delete(seg.segmentIndex);
      }
    };

    await Promise.all(segments.map((s) => runFtpSegment(s)));
    clearInterval(timer);

    if (job.aborted || job.paused) return;

    await this.assembleAndVerify(item, segments, job);
  }

  private async runYouTubeDownload(item: DownloadItem, job: ActiveJob): Promise<void> {
    const format: YouTubeFormat = item.youtubeFormat === 'mp3' ? 'mp3' : 'mp4';
    const quality = item.youtubeQuality ?? (format === 'mp3' ? '320kbps' : 'best');
    const cookie = this.resolveEffectiveHeaders(item.url, item.customHeaders)?.Cookie ?? null;

    const existingSegBytes = Math.max(0, item.downloadedBytes || 0);
    const segments = [
      { segmentIndex: 0, startByte: 0, endByte: -1, downloadedBytes: existingSegBytes, status: 'active' as const },
    ];
    db.replaceSegments(item.id, segments);

    const tmpDir = this.getTmpDir(item.id);
    const partPath = this.getSegmentPartPath(item.id, 0);
    const controller = new AbortController();
    job.controllers.add(controller);
    job.activeSegments.add(0);

    db.updateDownload(item.id, {
      status: 'downloading',
      supportsResume: true,
      activeConnections: 1,
      mimeType: format === 'mp3' ? 'audio/mpeg' : 'video/mp4',
    });
    this.onChange();

    const isPlaceholderName = /^youtube-[A-Za-z0-9_-]{11}\.(mp3|mp4)$/i.test(item.filename);

    try {
      const result = await downloadYouTubeMedia({
        url: item.url,
        format,
        quality,
        cookie,
        subtitles: Boolean(item.youtubeSubtitles),
        subtitleLang: item.youtubeSubtitleLang ?? 'en',
        subtitleFormat: item.youtubeSubtitleFormat === 'vtt' ? 'vtt' : 'srt',
        subtitleDestDir: item.destinationDir,
        subtitleStem: item.filename.replace(/\.[^.]+$/, ''),
        tmpDir,
        outputPartPath: partPath,
        signal: controller.signal,
        getRateLimitBps: () => this.getEffectivePerConnectionCapBps(job),
        onMetadata: (meta) => {
          if (job.aborted || job.paused) return;
          const patch: Partial<DownloadItem> = {};
          if (meta.estimatedBytes > 0) {
            job.totalBytes = meta.estimatedBytes;
            patch.totalBytes = meta.estimatedBytes;
          }
          if (isPlaceholderName && meta.filename) {
            const finalName = ensureMediaExtension(meta.filename, format);
            const settings = db.getSettings();
            const cat = format === 'mp3' ? 'Audio' : 'Videos';
            patch.filename = finalName;
            patch.category = cat;
            patch.destinationDir = resolveCategoryDir(
              settings.defaultDownloadDir,
              cat,
              settings.categoryFoldersEnabled,
              settings.categoryFolderMap,
            );
          }
          if (Object.keys(patch).length > 0) {
            db.updateDownload(item.id, patch);
            this.onChange();
          }
        },
        onProgress: ({ downloadedBytes, totalBytes, speedBps, etaSeconds, status, stageLabel }) => {
          if (job.aborted || job.paused) return;
          if (stageLabel) {
            this.liveStageLabels.set(item.id, stageLabel);
          } else {
            this.liveStageLabels.delete(item.id);
          }
          job.smoothedSpeedBps = smoothSpeedBps(job.smoothedSpeedBps, speedBps, 0.25);
          if (totalBytes > 0) job.totalBytes = totalBytes;
          const nextStatus = status ?? 'downloading';
          const smoothEta =
            totalBytes > 0 && nextStatus === 'downloading'
              ? computeEtaSeconds(Math.max(0, totalBytes - downloadedBytes), job.smoothedSpeedBps)
              : etaSeconds;
          db.updateSegment(item.id, 0, downloadedBytes, nextStatus === 'verifying' ? 'completed' : 'active');
          db.updateDownload(item.id, {
            downloadedBytes,
            ...(totalBytes > 0 ? { totalBytes } : {}),
            speedBps: Math.round(job.smoothedSpeedBps),
            etaSeconds: smoothEta,
            activeConnections: nextStatus === 'verifying' ? 0 : 1,
            status: nextStatus,
          });
          this.onChange();
        },
      });

      if (job.aborted || job.paused) return;
      this.liveStageLabels.delete(item.id);

      db.updateSegment(item.id, 0, result.totalBytes, 'completed');
      const finalPatch: Partial<DownloadItem> = {
        totalBytes: result.totalBytes,
        downloadedBytes: result.totalBytes,
        mimeType: result.mimeType,
      };
      if (isPlaceholderName && result.filename) {
        finalPatch.filename = ensureMediaExtension(result.filename, format);
      }
      db.updateDownload(item.id, finalPatch);

      const dbSegs = db.getSegments(item.id);
      await this.assembleAndVerify(item, dbSegs, job);
    } finally {
      this.liveStageLabels.delete(item.id);
      job.controllers.delete(controller);
      job.activeSegments.delete(0);
    }
  }

  private async runHttpDownload(item: DownloadItem, job: ActiveJob): Promise<void> {
    const validatedUrl = await validateExternalHttpUrl(item.url);
    let totalBytes = item.totalBytes;
    let supportsResume = item.supportsResume;
    let filename = item.filename;
    let mimeType = item.mimeType;

    if (totalBytes <= 0) {
      try {
        const probed = await this.probeHttpWithRedirects(validatedUrl, 0, item.customHeaders);
        totalBytes = probed.totalBytes;
        supportsResume = probed.supportsResume;
        mimeType = probed.mimeType;
        const updates: Partial<DownloadItem> = { totalBytes, supportsResume, mimeType };
        if (
          isGenericOrExtensionlessFilename(item.filename) &&
          probed.filename &&
          probed.filename !== 'download.bin'
        ) {
          filename = probed.filename;
          updates.filename = filename;
          const settings = db.getSettings();
          const newCat = categorizeFile(filename);
          updates.category = newCat;
          updates.destinationDir = resolveCategoryDir(
            settings.defaultDownloadDir,
            newCat,
            settings.categoryFoldersEnabled,
            settings.categoryFolderMap,
          );
        }
        job.totalBytes = totalBytes;
        db.updateDownload(item.id, updates);
      } catch {
        // Probe failed (e.g. server stalled HEAD / Range: bytes=0-0).
        // Fall through to a direct single-stream GET request, which captures headers & filename.
        totalBytes = 0;
        supportsResume = false;
      }
    }

    let segments = db.getSegments(item.id);
    if (segments.length === 0) {
      const segCount = supportsResume && totalBytes > 0 ? item.connections : 1;
      const created = totalBytes > 0
        ? this.buildInitialSegments(totalBytes, segCount)
        : [{ segmentIndex: 0, startByte: 0, endByte: -1, downloadedBytes: 0, status: 'pending' as const }];
      db.replaceSegments(item.id, created);
      segments = db.getSegments(item.id);
    }

    for (const seg of segments) {
      job.segmentBytes.set(seg.segmentIndex, seg.downloadedBytes);
      job.segmentStatuses.set(seg.segmentIndex, seg.status);
    }

    db.updateDownload(item.id, { status: 'downloading' });
    const timer = this.attachProgressTicker(item, job);

    const candidateUrls = [item.url, ...(item.mirrorUrls ?? [])].filter(Boolean);
    const totalSegCount = segments.length;

    const downloadHttpUrlRange = async (
      targetUrl: URL,
      seg: DownloadSegment,
      startOffset: number,
      existingSize: number,
      isRange: boolean,
      segTotal: number,
      controller: AbortController,
      partPath: string,
      onDownloaded: (bytes: number) => void,
    ): Promise<void> => {
      const runWithRedirects = async (currentUrl: URL, redirectCount: number): Promise<void> => {
        if (redirectCount > MAX_REDIRECTS) throw new Error('Too many redirects while downloading.');
        const crossOrigin = currentUrl.origin !== targetUrl.origin;
        const proxyConn = await this.prepareProxyConnection(currentUrl, 20000);
        await new Promise<void>((resolve, reject) => {
          const client = currentUrl.protocol === 'https:' ? https : http;
          const agent = proxyConn.proxied ? false : currentUrl.protocol === 'https:' ? this.keepAliveHttps : this.keepAliveHttp;
          const extra: Record<string, string> = isRange ? { Range: `bytes=${startOffset}-${seg.endByte}` } : {};
          const headers = this.buildRequestHeaders(item.customHeaders, extra, crossOrigin);

          const req = client.request(
            currentUrl,
            {
              method: 'GET',
              agent,
              ...(proxyConn.createConnection ? { createConnection: proxyConn.createConnection } : {}),
              headers,
              signal: controller.signal,
              timeout: 20000,
            },
            async (res) => {
              const status = res.statusCode ?? 0;
              if (status >= 300 && status < 400 && res.headers.location) {
                res.resume();
                try {
                  const nextUrl = new URL(res.headers.location, currentUrl);
                  const checked = await validateExternalHttpUrl(nextUrl.toString());
                  await runWithRedirects(checked, redirectCount + 1);
                  resolve();
                } catch (e) {
                  reject(e);
                }
                return;
              }
              if (status < 200 || status >= 400) {
                res.resume();
                reject(new Error(`HTTP ${status} while downloading segment ${seg.segmentIndex + 1}.`));
                return;
              }

              // Guard against servers returning 200 OK instead of 206 Partial Content for a Range request
              let effectiveRange = isRange;
              if (isRange && status !== 206) {
                if (totalSegCount > 1 || seg.segmentIndex > 0) {
                  res.resume();
                  reject(new Error(`Server returned HTTP ${status} instead of 206 Partial Content for ranged segment ${seg.segmentIndex + 1}.`));
                  return;
                }
                // Single-stream fallback: server ignored Range header, restart stream from byte 0
                effectiveRange = false;
              }

              // Capture real Content-Disposition filename, Content-Type, and Content-Length on GET response
              if (seg.segmentIndex === 0) {
                const headerUpdates: Partial<DownloadItem> = {};
                const cdName = parseContentDispositionFilename(String(res.headers['content-disposition'] ?? ''));
                const respMime = res.headers['content-type']
                  ? String(res.headers['content-type']).split(';')[0].trim()
                  : null;
                const respLen = Number(res.headers['content-length'] ?? '0');

                if (status === 200 && totalBytes <= 0 && Number.isFinite(respLen) && respLen > 0) {
                  totalBytes = respLen;
                  job.totalBytes = respLen;
                  headerUpdates.totalBytes = respLen;
                }
                if (respMime && (!mimeType || mimeType === 'application/octet-stream')) {
                  mimeType = respMime;
                  headerUpdates.mimeType = respMime;
                }
                if (cdName && cdName !== 'download.bin' && isGenericOrExtensionlessFilename(filename)) {
                  filename = cdName;
                  const settings = db.getSettings();
                  const newCat = categorizeFile(cdName);
                  headerUpdates.filename = cdName;
                  headerUpdates.category = newCat;
                  headerUpdates.destinationDir = resolveCategoryDir(
                    settings.defaultDownloadDir,
                    newCat,
                    settings.categoryFoldersEnabled,
                    settings.categoryFolderMap,
                  );
                }
                if (Object.keys(headerUpdates).length > 0) {
                  db.updateDownload(item.id, headerUpdates);
                  this.onChange();
                }
              }

              let downloaded = effectiveRange && existingSize > 0 && status === 206 ? existingSize : 0;
              const writeFlags = effectiveRange && existingSize > 0 && status === 206 ? 'a' : 'w';
              onDownloaded(downloaded);
              const out = fs.createWriteStream(partPath, { flags: writeFlags });
              let throttleTimer: NodeJS.Timeout | null = null;
              let outWaitingDrain = false;
              let settled = false;

              const cleanupTimers = () => {
                if (throttleTimer) {
                  clearTimeout(throttleTimer);
                  throttleTimer = null;
                }
              };

              const finishErr = (err: Error) => {
                if (settled) return;
                settled = true;
                cleanupTimers();
                out.destroy();
                reject(err);
              };

              const maybeResume = () => {
                if (!job.aborted && !job.paused && !outWaitingDrain && !throttleTimer) {
                  res.resume();
                }
              };

              res.on('data', (chunk: Buffer) => {
                if (settled) return;
                if (job.aborted || job.paused) {
                  cleanupTimers();
                  req.destroy();
                  out.end(() => {
                    if (!settled) {
                      settled = true;
                      job.segmentStatuses.set(seg.segmentIndex, 'paused');
                      db.updateSegment(item.id, seg.segmentIndex, downloaded, 'paused');
                      resolve();
                    }
                  });
                  return;
                }

                let slice = chunk;
                if (effectiveRange && segTotal > 0) {
                  const remainingSeg = segTotal - downloaded;
                  if (remainingSeg <= 0) {
                    res.destroy();
                    return;
                  }
                  if (slice.length > remainingSeg) {
                    slice = slice.subarray(0, remainingSeg);
                  }
                }

                downloaded += slice.length;
                job.bytesSinceLastTick += slice.length;
                onDownloaded(downloaded);

                if (!out.write(slice) && !outWaitingDrain) {
                  outWaitingDrain = true;
                  res.pause();
                  out.once('drain', () => {
                    outWaitingDrain = false;
                    maybeResume();
                  });
                }

                const capBps = this.getEffectivePerConnectionCapBps(job);
                if (capBps > 0 && !throttleTimer) {
                  const delayMs = Math.min(250, Math.round((slice.length / capBps) * 1000));
                  if (delayMs >= 8) {
                    res.pause();
                    throttleTimer = setTimeout(() => {
                      throttleTimer = null;
                      maybeResume();
                    }, delayMs);
                  }
                }
              });

              res.on('end', () => {
                cleanupTimers();
                if (settled) return;
                if (job.aborted || job.paused) {
                  out.end(() => {
                    if (!settled) {
                      settled = true;
                      job.segmentStatuses.set(seg.segmentIndex, 'paused');
                      db.updateSegment(item.id, seg.segmentIndex, downloaded, 'paused');
                      resolve();
                    }
                  });
                  return;
                }
                if (res.complete === false || (effectiveRange && segTotal > 0 && downloaded < segTotal)) {
                  finishErr(new Error(`HTTP stream truncated on segment ${seg.segmentIndex + 1} (${downloaded}/${segTotal || '?'} bytes).`));
                  return;
                }
                out.end(() => {
                  if (!settled) {
                    settled = true;
                    job.segmentStatuses.set(seg.segmentIndex, 'completed');
                    db.updateSegment(item.id, seg.segmentIndex, downloaded, 'completed');
                    resolve();
                  }
                });
              });

              out.on('error', (e) => finishErr(e));
              res.on('error', (e) => {
                if (job.aborted || job.paused) {
                  out.end(() => {
                    if (!settled) {
                      settled = true;
                      resolve();
                    }
                  });
                } else {
                  finishErr(e);
                }
              });
            },
          );
          req.on('timeout', () => req.destroy(new Error('Download connection timed out.')));
          req.on('error', (err) => {
            if (job.paused || job.aborted) {
              resolve();
            } else {
              reject(err);
            }
          });
          req.end();
        });
      };

      await runWithRedirects(targetUrl, 0);
    };

    const runHttpSegment = async (seg: DownloadSegment) => {
      const partPath = this.getSegmentPartPath(item.id, seg.segmentIndex);
      const isRange = seg.endByte >= 0 && supportsResume;
      const segTotal = isRange ? seg.endByte - seg.startByte + 1 : 0;
      const existingSize = fs.existsSync(partPath) ? fs.statSync(partPath).size : 0;

      if (isRange && existingSize >= segTotal) {
        job.segmentBytes.set(seg.segmentIndex, segTotal);
        job.segmentStatuses.set(seg.segmentIndex, 'completed');
        db.updateSegment(item.id, seg.segmentIndex, segTotal, 'completed');
        return;
      }

      const startOffset = isRange ? seg.startByte + existingSize : 0;
      let downloaded = isRange ? existingSize : 0;
      job.activeSegments.add(seg.segmentIndex);
      job.segmentBytes.set(seg.segmentIndex, downloaded);
      job.segmentStatuses.set(seg.segmentIndex, 'active');
      db.updateSegment(item.id, seg.segmentIndex, downloaded, 'active');

      const controller = new AbortController();
      job.controllers.add(controller);

      // Rotate primary/mirrors per segment with automatic failover on error
      const orderedMirrors: string[] = [];
      for (let i = 0; i < candidateUrls.length; i++) {
        orderedMirrors.push(candidateUrls[(seg.segmentIndex + i) % candidateUrls.length]);
      }

      let lastErr: Error | null = null;
      try {
        for (const candidate of orderedMirrors) {
          if (job.aborted || job.paused) break;
          try {
            const proto = detectLinkType(candidate);
            if (proto === 'ftp' || proto === 'ftps') {
              const ftpUrl = await validateExternalFtpUrl(candidate);
              const out = fs.createWriteStream(partPath, { flags: isRange && existingSize > 0 ? 'a' : 'w' });
              try {
                await downloadFtpRange({
                  url: ftpUrl,
                  startOffset,
                  endByte: isRange ? seg.endByte : -1,
                  outStream: out,
                  signal: controller.signal,
                  onData: (len) => {
                    downloaded += len;
                    job.bytesSinceLastTick += len;
                    job.segmentBytes.set(seg.segmentIndex, downloaded);
                  },
                  getRateLimitBps: () => this.getEffectivePerConnectionCapBps(job),
                });
              } catch (ftpErr) {
                out.destroy();
                throw ftpErr;
              }
              const st = job.aborted || job.paused ? 'paused' : 'completed';
              job.segmentStatuses.set(seg.segmentIndex, st);
              db.updateSegment(item.id, seg.segmentIndex, downloaded, st);
            } else {
              const httpUrl = await validateExternalHttpUrl(candidate);
              await downloadHttpUrlRange(
                httpUrl,
                seg,
                startOffset,
                existingSize,
                isRange,
                segTotal,
                controller,
                partPath,
                (val) => {
                  downloaded = val;
                  job.segmentBytes.set(seg.segmentIndex, val);
                },
              );
            }
            lastErr = null;
            break;
          } catch (err) {
            lastErr = err instanceof Error ? err : new Error('Mirror transfer failed.');
          }
        }
        if (lastErr && !job.aborted && !job.paused) {
          throw lastErr;
        }
      } finally {
        job.controllers.delete(controller);
        job.activeSegments.delete(seg.segmentIndex);
      }
    };

    await Promise.all(segments.map((s) => runHttpSegment(s)));
    clearInterval(timer);

    if (job.aborted || job.paused) return;

    await this.assembleAndVerify(item, segments, job);
  }

  private async assembleAndVerify(item: DownloadItem, segments: DownloadSegment[], job: ActiveJob): Promise<void> {
    const latest = db.getDownload(item.id) ?? item;
    const settings = db.getSettings();
    const policy: FileConflictPolicy = latest.conflictPolicy ?? settings.fileConflictPolicy ?? 'auto-rename';

    db.updateDownload(latest.id, { status: 'verifying', activeConnections: 0, speedBps: 0 });
    this.onChange();

    const resolvedDest = this.resolveDestPathByPolicy(latest.destinationDir, latest.filename, policy);
    if (!resolvedDest) {
      fs.rmSync(this.getTmpDir(latest.id), { recursive: true, force: true });
      db.updateDownload(latest.id, {
        status: 'cancelled',
        speedBps: 0,
        activeConnections: 0,
        etaSeconds: null,
        errorMessage: `Skipped "${latest.filename}": file already exists in destination folder.`,
      });
      this.onChange();
      return;
    }

    const destPath = resolvedDest;
    const hash = crypto.createHash('sha256');
    let totalWritten = 0;

    const out = fs.createWriteStream(destPath);
    for (const seg of segments) {
      if (job.aborted) {
        out.destroy();
        fs.rmSync(destPath, { force: true });
        return;
      }
      const partPath = this.getSegmentPartPath(latest.id, seg.segmentIndex);
      if (!fs.existsSync(partPath)) {
        out.destroy();
        fs.rmSync(destPath, { force: true });
        throw new Error(`Missing temporary data for segment ${seg.segmentIndex + 1}.`);
      }
      if (seg.endByte >= 0) {
        const expectedSegSize = seg.endByte - seg.startByte + 1;
        const actualSegSize = fs.statSync(partPath).size;
        if (actualSegSize < expectedSegSize) {
          out.destroy();
          fs.rmSync(destPath, { force: true });
          throw new Error(`Incomplete segment ${seg.segmentIndex + 1} (${actualSegSize}/${expectedSegSize} bytes).`);
        }
      }
      await new Promise<void>((resolve, reject) => {
        const rs = fs.createReadStream(partPath);
        rs.on('data', (chunk) => {
          hash.update(chunk);
          totalWritten += chunk.length;
        });
        rs.on('error', reject);
        rs.on('end', resolve);
        rs.pipe(out, { end: false });
      });
    }
    await new Promise<void>((resolve, reject) => {
      out.end(() => resolve());
      out.on('error', reject);
    });

    let checksumActual = hash.digest('hex');
    let expected = latest.checksumExpected?.trim().toLowerCase() || null;
    let algoLabel: 'SHA-256' | 'MD5' = expected?.length === 32 ? 'MD5' : 'SHA-256';
    let sidecarSource: string | null = null;

    if (!expected) {
      const sidecar = this.findSidecarChecksum(destPath, path.basename(destPath));
      if (sidecar) {
        expected = sidecar.hash;
        algoLabel = sidecar.algorithm === 'md5' ? 'MD5' : 'SHA-256';
        sidecarSource = sidecar.sidecarName;
      }
    }

    if (expected && algoLabel === 'MD5') {
      checksumActual = await this.computeFileDigest(destPath, 'md5');
    }
    const verified = expected ? checksumActual === expected : true;

    // Clean up temporary part files after successful assembly
    fs.rmSync(this.getTmpDir(latest.id), { recursive: true, force: true });

    let extractNote: string | null = null;
    if (verified && settings.autoExtractArchives && isSupportedArchive(destPath)) {
      try {
        await extractArchiveFile(destPath);
        if (settings.autoExtractDeleteArchive && fs.existsSync(destPath)) {
          fs.rmSync(destPath, { force: true });
        }
      } catch (err) {
        extractNote = `Downloaded OK, archive extraction failed: ${err instanceof Error ? err.message : 'unknown error'}`;
      }
    }

    const verifyNote = verified
      ? sidecarSource
        ? `Verified via ${sidecarSource} (${algoLabel})`
        : extractNote
      : `${algoLabel} mismatch (expected ${expected}, got ${checksumActual.slice(0, 16)}…).`;

    const completedAt = Date.now();
    db.updateDownload(latest.id, {
      filename: path.basename(destPath),
      totalBytes: totalWritten,
      downloadedBytes: totalWritten,
      speedBps: 0,
      etaSeconds: 0,
      activeConnections: 0,
      status: verified ? 'completed' : 'failed',
      checksumExpected: expected,
      checksumActual,
      checksumVerified: verified,
      errorMessage: verifyNote,
      completedAt: verified ? completedAt : null,
    });

    db.addHistory({
      id: `hist_${crypto.randomUUID().slice(0, 12)}`,
      itemId: latest.id,
      engine: 'direct',
      name: path.basename(destPath),
      urlOrHash: latest.url,
      category: latest.category,
      sizeBytes: totalWritten,
      status: verified ? 'completed' : 'checksum-failed',
      destination: destPath,
      checksum: checksumActual,
      completedAt,
    });
    db.addActivityLog({
      level: verified ? 'success' : 'error',
      source: expected ? 'checksum' : 'direct',
      itemId: latest.id,
      message: verified
        ? sidecarSource
          ? `Completed & verified "${path.basename(destPath)}" via ${sidecarSource}`
          : `Completed "${path.basename(destPath)}"`
        : `${algoLabel} verification failed for "${path.basename(destPath)}"`,
      detail: expected ? `Expected ${expected} / Actual ${checksumActual}` : null,
    });
    if (verified) {
      db.recordDailyTransfer({ downloadBytes: totalWritten, completedCount: 1 });
      const completedItem = db.getDownload(latest.id);
      if (completedItem && this.onCompleted) {
        try {
          this.onCompleted(completedItem);
        } catch {
          // Do not break completion state if post-action fails
        }
      }
    }
    this.onChange();
  }

  private resolveDestPathByPolicy(dir: string, filename: string, policy: FileConflictPolicy): string | null {
    fs.mkdirSync(dir, { recursive: true });
    const exact = resolveSafeChildPath(dir, filename);
    if (!fs.existsSync(exact)) return exact;

    if (policy === 'overwrite') {
      return exact;
    }
    if (policy === 'skip') {
      return null;
    }

    const ext = path.extname(filename);
    const stem = filename.slice(0, filename.length - ext.length);
    for (let i = 1; i < 1000; i++) {
      const candidate = resolveSafeChildPath(dir, `${stem} (${i})${ext}`);
      if (!fs.existsSync(candidate)) return candidate;
    }
    return resolveSafeChildPath(dir, `${stem}-${Date.now()}${ext}`);
  }

  pauseDownload(id: string): void {
    this.clearRetryTimer(id);
    const job = this.activeJobs.get(id);
    if (job) {
      job.paused = true;
      for (const c of job.controllers) c.abort();
      for (const t of job.timers) clearInterval(t);
    }
    const current = db.getDownload(id);
    if (current && current.status !== 'completed') {
      db.updateDownload(id, { status: 'paused', speedBps: 0, activeConnections: 0, etaSeconds: null });
      this.onChange();
    }
  }

  cancelDownload(id: string): void {
    this.clearRetryTimer(id);
    const job = this.activeJobs.get(id);
    if (job) {
      job.aborted = true;
      for (const c of job.controllers) c.abort();
      for (const t of job.timers) clearInterval(t);
    }
    fs.rmSync(path.join(DEFAULT_DOWNLOADS_DIR, '.tmp', sanitizeFilename(id)), { recursive: true, force: true });
    db.updateDownload(id, { status: 'cancelled', speedBps: 0, activeConnections: 0, etaSeconds: null });
    this.onChange();
  }

  restartDownload(id: string): void {
    this.clearRetryTimer(id);
    const item = db.getDownload(id);
    if (!item) return;
    this.pauseDownload(id);
    fs.rmSync(path.join(DEFAULT_DOWNLOADS_DIR, '.tmp', sanitizeFilename(id)), { recursive: true, force: true });
    db.replaceSegments(id, []);
    db.updateDownload(id, {
      status: 'queued',
      downloadedBytes: 0,
      speedBps: 0,
      etaSeconds: null,
      activeConnections: 0,
      retries: 0,
      checksumActual: null,
      checksumVerified: null,
      errorMessage: null,
      completedAt: null,
    });
    this.onChange();
    void this.startDownload(id);
  }

  private assertAllowedDownloadPath(target: string, itemDestDir?: string): string {
    const settings = db.getSettings();
    const roots = [
      DATA_DIR,
      DEFAULT_DOWNLOADS_DIR,
      settings.defaultDownloadDir,
      settings.defaultTorrentDir,
      ...Object.values(settings.categoryFolderMap ?? {}),
    ].filter((r): r is string => Boolean(r && r.trim()));

    if (itemDestDir?.trim()) {
      try {
        roots.push(assertAllowedStorageDir(itemDestDir, roots));
      } catch {
        // Ignore unpermitted custom root
      }
    }

    for (const root of roots) {
      try {
        return assertInsideDirectory(root, target);
      } catch {
        // check next configured root
      }
    }
    throw new Error('Path is outside configured download directories.');
  }

  removeDownload(id: string, deleteFile: boolean): void {
    this.cancelDownload(id);
    const item = db.getDownload(id);
    if (item && deleteFile) {
      const target = path.join(item.destinationDir, item.filename);
      try {
        const safe = this.assertAllowedDownloadPath(target, item.destinationDir);
        if (fs.existsSync(safe)) fs.rmSync(safe, { force: true });
      } catch {
        // Ignore if outside root
      }
    }
    db.deleteDownload(id);
    this.onChange();
  }

  getFilePath(id: string): string | null {
    const item = db.getDownload(id);
    if (!item || item.status !== 'completed') return null;
    try {
      const target = path.join(item.destinationDir, item.filename);
      const safe = this.assertAllowedDownloadPath(target, item.destinationDir);
      return fs.existsSync(safe) ? safe : null;
    } catch {
      return null;
    }
  }

  async extractArchive(id: string): Promise<ExtractResult> {
    const filePath = this.getFilePath(id);
    if (!filePath) {
      throw new Error('Completed archive file not found on disk.');
    }
    return extractArchiveFile(filePath);
  }

  private findSidecarChecksum(
    destPath: string,
    filename: string,
  ): { algorithm: 'sha256' | 'md5'; hash: string; sidecarName: string } | null {
    const exts = ['.sha256', '.sha256sum', '.md5', '.md5sum'];
    for (const ext of exts) {
      const candidate = `${destPath}${ext}`;
      try {
        if (!fs.existsSync(candidate)) continue;
        const stat = fs.statSync(candidate);
        if (stat.size <= 0 || stat.size > 128 * 1024) continue;
        const content = fs.readFileSync(candidate, 'utf8');
        const parsed = parseChecksumSidecar(content, filename);
        if (parsed) {
          return { ...parsed, sidecarName: path.basename(candidate) };
        }
      } catch {
        // Ignore unreadable sidecars
      }
    }
    return null;
  }

  private async computeFileDigest(filePath: string, algorithm: 'sha256' | 'md5'): Promise<string> {
    return new Promise((resolve, reject) => {
      const hash = crypto.createHash(algorithm);
      const rs = fs.createReadStream(filePath);
      rs.on('data', (chunk) => hash.update(chunk));
      rs.on('error', reject);
      rs.on('end', () => resolve(hash.digest('hex')));
    });
  }

  async verifyDownloadFile(id: string): Promise<{
    ok: boolean;
    algorithm: 'sha256' | 'md5';
    expected: string | null;
    actual: string;
    sidecarUsed: string | null;
    message: string;
  }> {
    const item = db.getDownload(id);
    if (!item) throw new Error('Download item not found.');
    const target = path.join(item.destinationDir, item.filename);
    const safePath = this.assertAllowedDownloadPath(target, item.destinationDir);
    if (!fs.existsSync(safePath)) {
      throw new Error('File not found on disk.');
    }

    let expected = item.checksumExpected?.trim().toLowerCase() || null;
    let algorithm: 'sha256' | 'md5' = expected?.length === 32 ? 'md5' : 'sha256';
    let sidecarUsed: string | null = null;

    if (!expected) {
      const sidecar = this.findSidecarChecksum(safePath, item.filename);
      if (sidecar) {
        expected = sidecar.hash;
        algorithm = sidecar.algorithm;
        sidecarUsed = sidecar.sidecarName;
      }
    }

    const actual = await this.computeFileDigest(safePath, algorithm);
    const ok = expected ? actual === expected : true;
    const algoLabel = algorithm === 'md5' ? 'MD5' : 'SHA-256';
    const message = expected
      ? ok
        ? sidecarUsed
          ? `${algoLabel} verified via ${sidecarUsed}.`
          : `${algoLabel} matches expected digest.`
        : `${algoLabel} mismatch (expected ${expected.slice(0, 12)}…, got ${actual.slice(0, 12)}…).`
      : `Computed ${algoLabel}: ${actual.slice(0, 16)}…`;

    db.updateDownload(id, {
      checksumExpected: expected,
      checksumActual: actual,
      checksumVerified: ok,
      errorMessage: ok ? item.errorMessage?.startsWith('SHA-256 mismatch') || item.errorMessage?.startsWith('MD5 mismatch') ? null : item.errorMessage : message,
    });
    db.addActivityLog({
      level: ok ? 'success' : 'error',
      source: 'checksum',
      itemId: id,
      message: `${ok ? 'Integrity verified' : 'Integrity mismatch'}: "${item.filename}"`,
      detail: `${algoLabel}${sidecarUsed ? ` (${sidecarUsed})` : ''} — expected ${expected ?? 'none'} / actual ${actual}`,
    });
    this.onChange();

    return { ok, algorithm, expected, actual, sidecarUsed, message };
  }

  pauseAll(): void {
    for (const dl of db.listDownloads()) {
      if (dl.status === 'downloading' || dl.status === 'connecting' || dl.status === 'queued') {
        this.pauseDownload(dl.id);
      }
    }
  }

  resumeAll(): void {
    for (const dl of db.listDownloads()) {
      if (dl.status === 'paused' || dl.status === 'queued') {
        void this.startDownload(dl.id);
      }
    }
  }

  shutdown(): void {
    for (const timer of this.retryTimers.values()) clearTimeout(timer);
    this.retryTimers.clear();
    for (const id of Array.from(this.activeJobs.keys())) {
      this.pauseDownload(id);
    }
    this.keepAliveHttp.destroy();
    this.keepAliveHttps.destroy();
  }
}

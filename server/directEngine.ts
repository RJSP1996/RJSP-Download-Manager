import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import type { DownloadItem, DownloadSegment, ProbeResult } from '../src/shared/types';
import {
  buildSitePresetHeaders,
  categorizeFile,
  computeEtaSeconds,
  detectLinkType,
  extractFilenameFromUrl,
  findMatchingSitePreset,
  INTERNAL_TEST_SCHEME,
  parseMagnetUri,
  sanitizeFilename,
} from '../src/shared/utils';
import { db, DEFAULT_DOWNLOADS_DIR } from './database';
import { downloadFtpRange, probeFtp } from './ftpClient';
import { assertInsideDirectory, resolveSafeChildPath, validateExternalFtpUrl, validateExternalHttpUrl } from './security';

interface ActiveJob {
  id: string;
  aborted: boolean;
  paused: boolean;
  controllers: Set<AbortController>;
  timers: Set<NodeJS.Timeout>;
  bytesSinceLastTick: number;
  lastTickTs: number;
  smoothedSpeedBps: number;
  segmentBytes: Map<number, number>;
  activeSegments: Set<number>;
}

const MAX_REDIRECTS = 5;
const USER_AGENT = 'VektorDownloadManager/1.0 (+https://vektor.local)';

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

function resolveCategoryDir(baseDir: string, category: string, useCategoryFolders: boolean): string {
  const safeBase = path.resolve(baseDir || DEFAULT_DOWNLOADS_DIR);
  const dir = useCategoryFolders ? path.join(safeBase, sanitizeFilename(category)) : safeBase;
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export class DirectDownloadEngine {
  private activeJobs = new Map<string, ActiveJob>();
  private onChange: () => void;
  private keepAliveHttp = new http.Agent({ keepAlive: true, maxSockets: 64 });
  private keepAliveHttps = new https.Agent({ keepAlive: true, maxSockets: 64 });
  private effectiveDownloadLimitBps = 0;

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

  async probe(rawUrl: string, customHeaders?: Record<string, string> | null): Promise<ProbeResult> {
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

    if (protocol === 'ftp') {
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
        error: 'Unsupported URL scheme. Use HTTP, HTTPS, FTP, magnet, or .torrent links.',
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
    const out: Record<string, string> = { 'User-Agent': USER_AGENT };
    if (customHeaders) {
      for (const [k, v] of Object.entries(customHeaders)) {
        const lower = k.toLowerCase();
        if (lower === 'host' || lower === 'content-length' || lower === 'connection') continue;
        if (stripSensitive && (lower === 'authorization' || lower === 'cookie')) continue;
        out[k] = v;
      }
    }
    return { ...out, ...extra };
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
    return new Promise((resolve, reject) => {
      const client = url.protocol === 'https:' ? https : http;
      const agent = url.protocol === 'https:' ? this.keepAliveHttps : this.keepAliveHttp;
      const headers = this.buildRequestHeaders(customHeaders, {}, crossOrigin);
      const req = client.request(
        url,
        { method: 'HEAD', agent, headers, timeout: 10000 },
        async (res) => {
          const status = res.statusCode ?? 0;
          if (status >= 300 && status < 400 && res.headers.location) {
            res.resume();
            try {
              const nextUrl = new URL(res.headers.location, url);
              const checked = await validateExternalHttpUrl(nextUrl.toString());
              resolve(await this.probeHttpWithRedirects(checked, redirectCount + 1, customHeaders, initialHost));
            } catch (e) {
              reject(e);
            }
            return;
          }

          if (status === 405 || status === 403 || status === 400) {
            res.resume();
            // Fallback to a single-byte Range GET probe
            try {
              resolve(await this.probeRangeFallback(url, customHeaders, crossOrigin));
            } catch (e) {
              reject(e);
            }
            return;
          }

          if (status >= 400) {
            res.resume();
            reject(new Error(`Server responded with HTTP ${status}.`));
            return;
          }

          const contentLength = Number(res.headers['content-length'] ?? '0');
          const acceptRanges = String(res.headers['accept-ranges'] ?? '').toLowerCase();
          const mimeType = res.headers['content-type'] ? String(res.headers['content-type']).split(';')[0] : null;
          const filename =
            parseContentDispositionFilename(String(res.headers['content-disposition'] ?? '')) ??
            extractFilenameFromUrl(url.toString());

          res.resume();
          resolve({
            filename,
            totalBytes: Number.isFinite(contentLength) && contentLength > 0 ? contentLength : 0,
            supportsResume: acceptRanges.includes('bytes') && contentLength > 0,
            mimeType,
          });
        },
      );
      req.on('timeout', () => {
        req.destroy(new Error('Connection timed out while probing server.'));
      });
      req.on('error', reject);
      req.end();
    });
  }

  private async probeRangeFallback(
    url: URL,
    customHeaders?: Record<string, string> | null,
    stripSensitive = false,
  ): Promise<{ filename: string; totalBytes: number; supportsResume: boolean; mimeType: string | null }> {
    return new Promise((resolve, reject) => {
      const client = url.protocol === 'https:' ? https : http;
      const agent = url.protocol === 'https:' ? this.keepAliveHttps : this.keepAliveHttp;
      const headers = this.buildRequestHeaders(customHeaders, { Range: 'bytes=0-0' }, stripSensitive);
      const req = client.request(
        url,
        { method: 'GET', agent, headers, timeout: 10000 },
        (res) => {
          const contentRange = String(res.headers['content-range'] ?? '');
          const match = contentRange.match(/\/(\d+)$/);
          const totalBytes = match ? Number(match[1]) : Number(res.headers['content-length'] ?? '0');
          const mimeType = res.headers['content-type'] ? String(res.headers['content-type']).split(';')[0] : null;
          const filename =
            parseContentDispositionFilename(String(res.headers['content-disposition'] ?? '')) ??
            extractFilenameFromUrl(url.toString());
          res.destroy();
          resolve({
            filename,
            totalBytes: Number.isFinite(totalBytes) ? totalBytes : 0,
            supportsResume: res.statusCode === 206 && totalBytes > 0,
            mimeType,
          });
        },
      );
      req.on('timeout', () => req.destroy(new Error('Range probe timed out.')));
      req.on('error', reject);
      req.end();
    });
  }

  async addDownload(input: {
    url: string;
    filename?: string;
    connections?: number;
    checksumExpected?: string;
    scheduledAt?: number | null;
    startImmediately?: boolean;
    priority?: number;
    speedLimitKbps?: number;
    customHeaders?: Record<string, string> | null;
    mirrorUrls?: string[];
  }): Promise<DownloadItem> {
    const url = input.url.trim();
    const protocol = detectLinkType(url);
    const settings = db.getSettings();

    if (protocol !== 'http' && protocol !== 'https' && protocol !== 'internal-test' && protocol !== 'ftp') {
      throw new Error('Only HTTP, HTTPS, FTP, and local speed-test URLs can be sent to the Direct Engine.');
    }

    if (protocol === 'http' || protocol === 'https') {
      await validateExternalHttpUrl(url);
    } else if (protocol === 'ftp') {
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
      } else if (mProto === 'ftp') {
        await validateExternalFtpUrl(m);
        validatedMirrors.push(m);
      }
    }

    const cleanHeaders = this.resolveEffectiveHeaders(url, input.customHeaders) ?? {};

    const rawName = input.filename?.trim() || extractFilenameFromUrl(url);
    const filename = sanitizeFilename(rawName);
    const category = categorizeFile(filename);
    const destDir = resolveCategoryDir(settings.defaultDownloadDir, category, settings.categoryFoldersEnabled);
    const maxConn = settings.lowResourceMode ? Math.min(4, input.connections ?? settings.defaultConnectionsPerDownload) : (input.connections ?? settings.defaultConnectionsPerDownload);
    const connections = Math.max(1, Math.min(16, maxConn));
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
      status: isScheduled ? 'scheduled' : 'queued',
      connections,
      activeConnections: 0,
      supportsResume: protocol === 'internal-test',
      priority: input.priority ?? 5,
      queuePosition: existing.length + 1,
      retries: 0,
      maxRetries: settings.maxRetries,
      checksumExpected: input.checksumExpected?.trim().toLowerCase() || null,
      checksumActual: null,
      checksumVerified: null,
      errorMessage: null,
      mimeType: null,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      scheduledAt: input.scheduledAt ?? null,
      speedLimitKbps: Math.max(0, Math.round(input.speedLimitKbps ?? 0)),
      customHeaders: Object.keys(cleanHeaders).length > 0 ? cleanHeaders : null,
      mirrorUrls: validatedMirrors,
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
    this.onChange();

    if (!isScheduled && input.startImmediately !== false) {
      void this.startDownload(id);
    }

    return db.getDownload(id) ?? item;
  }

  setSpeedLimit(id: string, speedLimitKbps: number): void {
    const clean = Math.max(0, Math.round(speedLimitKbps));
    db.updateDownload(id, { speedLimitKbps: clean });
    this.onChange();
  }

  reorderQueue(id: string, target: 'up' | 'down' | number): boolean {
    const changed = db.reorderDownloadQueue(id, target);
    if (changed) this.onChange();
    return changed;
  }

  private getEffectivePerConnectionCapBps(itemId: string, job: ActiveJob): number {
    const latest = db.getDownload(itemId);
    const itemCapBps = latest?.speedLimitKbps && latest.speedLimitKbps > 0 ? latest.speedLimitKbps * 1024 : 0;
    const globalCapBps = this.effectiveDownloadLimitBps;

    let combined = 0;
    if (globalCapBps > 0 && itemCapBps > 0) combined = Math.min(globalCapBps, itemCapBps);
    else combined = globalCapBps > 0 ? globalCapBps : itemCapBps;

    if (combined <= 0) return 0;
    return Math.max(16 * 1024, Math.floor(combined / Math.max(1, job.activeSegments.size)));
  }

  async startDownload(id: string): Promise<void> {
    if (this.activeJobs.has(id)) return;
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
      segmentBytes: new Map(),
      activeSegments: new Set(),
    };
    this.activeJobs.set(id, job);

    db.updateDownload(id, { status: 'connecting', errorMessage: null, speedBps: 0 });
    this.onChange();

    try {
      if (item.protocol === 'internal-test') {
        await this.runInternalTestDownload(item, job);
      } else if (item.protocol === 'ftp') {
        await this.runFtpDownload(item, job);
      } else {
        await this.runHttpDownload(item, job);
      }
    } catch (err) {
      if (!job.paused && !job.aborted) {
        const current = db.getDownload(id);
        const settings = db.getSettings();
        const retries = (current?.retries ?? 0) + 1;
        const message = err instanceof Error ? err.message : 'Download failed unexpectedly.';

        if (settings.autoRetry && retries <= (current?.maxRetries ?? settings.maxRetries)) {
          db.updateDownload(id, {
            status: 'connecting',
            retries,
            speedBps: 0,
            activeConnections: 0,
            errorMessage: `Retry ${retries}/${current?.maxRetries ?? settings.maxRetries}: ${message}`,
          });
          this.activeJobs.delete(id);
          this.onChange();
          const backoffMs = Math.min(8000, 1000 * Math.pow(2, retries - 1));
          setTimeout(() => {
            const latest = db.getDownload(id);
            if (latest && latest.status === 'connecting') {
              void this.startDownload(id);
            }
          }, backoffMs);
          return;
        }

        db.updateDownload(id, {
          status: 'failed',
          speedBps: 0,
          activeConnections: 0,
          etaSeconds: null,
          errorMessage: message,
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
    const timer = setInterval(() => {
      if (job.aborted || job.paused) return;
      const now = Date.now();
      const dtSec = Math.max(0.1, (now - job.lastTickTs) / 1000);
      const instant = job.bytesSinceLastTick / dtSec;
      job.smoothedSpeedBps = job.smoothedSpeedBps === 0 ? instant : job.smoothedSpeedBps * 0.65 + instant * 0.35;
      job.bytesSinceLastTick = 0;
      job.lastTickTs = now;

      let totalDownloaded = 0;
      for (const [segIdx, bytes] of job.segmentBytes.entries()) {
        totalDownloaded += bytes;
        const existingSeg = db.getSegments(item.id).find((s) => s.segmentIndex === segIdx);
        if (existingSeg && existingSeg.status !== 'completed') {
          db.updateSegment(item.id, segIdx, bytes, 'active');
        }
      }

      const current = db.getDownload(item.id);
      const totalBytes = current?.totalBytes ?? item.totalBytes;
      const remaining = totalBytes > 0 ? Math.max(0, totalBytes - totalDownloaded) : 0;
      const eta = totalBytes > 0 ? computeEtaSeconds(remaining, job.smoothedSpeedBps) : null;

      db.updateDownload(item.id, {
        downloadedBytes: totalDownloaded,
        speedBps: Math.round(job.smoothedSpeedBps),
        activeConnections: job.activeSegments.size,
        etaSeconds: eta,
        status: 'downloading',
      });
      this.onChange();
    }, 350);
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
    }

    db.updateDownload(item.id, {
      status: 'downloading',
      totalBytes: spec.sizeBytes,
      supportsResume: true,
      mimeType: 'application/octet-stream',
    });

    const timer = this.attachProgressTicker(item, job);

    const perConnLimit = () => {
      const cap = this.getEffectivePerConnectionCapBps(item.id, job);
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
        db.updateSegment(item.id, seg.segmentIndex, segTotal, 'completed');
        return;
      }

      job.activeSegments.add(seg.segmentIndex);
      job.segmentBytes.set(seg.segmentIndex, offset);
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
        db.updateSegment(item.id, seg.segmentIndex, segTotal, 'completed');
        return;
      }

      const startOffset = isRange ? seg.startByte + existingSize : 0;
      let downloaded = isRange ? existingSize : 0;
      job.activeSegments.add(seg.segmentIndex);
      job.segmentBytes.set(seg.segmentIndex, downloaded);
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
          getRateLimitBps: () => this.getEffectivePerConnectionCapBps(item.id, job),
        });
        if (job.aborted || job.paused) {
          db.updateSegment(item.id, seg.segmentIndex, downloaded, 'paused');
        } else {
          db.updateSegment(item.id, seg.segmentIndex, downloaded, 'completed');
        }
      } catch (err) {
        if (job.aborted || job.paused) {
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

  private async runHttpDownload(item: DownloadItem, job: ActiveJob): Promise<void> {
    const validatedUrl = await validateExternalHttpUrl(item.url);
    let totalBytes = item.totalBytes;
    let supportsResume = item.supportsResume;
    let filename = item.filename;
    let mimeType = item.mimeType;

    if (totalBytes <= 0) {
      const probed = await this.probeHttpWithRedirects(validatedUrl, 0, item.customHeaders);
      totalBytes = probed.totalBytes;
      supportsResume = probed.supportsResume;
      mimeType = probed.mimeType;
      if (!item.filename || item.filename === 'download.bin') {
        filename = probed.filename;
      }
      db.updateDownload(item.id, { totalBytes, supportsResume, mimeType, filename });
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
    }

    db.updateDownload(item.id, { status: 'downloading' });
    const timer = this.attachProgressTicker(item, job);

    const candidateUrls = [item.url, ...(item.mirrorUrls ?? [])].filter(Boolean);

    const downloadHttpUrlRange = async (
      targetUrl: URL,
      seg: DownloadSegment,
      startOffset: number,
      existingSize: number,
      isRange: boolean,
      controller: AbortController,
      partPath: string,
      onDownloaded: (bytes: number) => void,
    ): Promise<void> => {
      const runWithRedirects = async (currentUrl: URL, redirectCount: number): Promise<void> => {
        if (redirectCount > MAX_REDIRECTS) throw new Error('Too many redirects while downloading.');
        const crossOrigin = currentUrl.origin !== targetUrl.origin;
        await new Promise<void>((resolve, reject) => {
          const client = currentUrl.protocol === 'https:' ? https : http;
          const agent = currentUrl.protocol === 'https:' ? this.keepAliveHttps : this.keepAliveHttp;
          const extra: Record<string, string> = isRange ? { Range: `bytes=${startOffset}-${seg.endByte}` } : {};
          const headers = this.buildRequestHeaders(item.customHeaders, extra, crossOrigin);

          const req = client.request(
            currentUrl,
            { method: 'GET', agent, headers, signal: controller.signal, timeout: 20000 },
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
              if (status >= 400) {
                res.resume();
                reject(new Error(`HTTP ${status} while downloading segment ${seg.segmentIndex + 1}.`));
                return;
              }
              let downloaded = isRange && existingSize > 0 && status === 206 ? existingSize : 0;
              const writeFlags = isRange && existingSize > 0 && status === 206 ? 'a' : 'w';
              onDownloaded(downloaded);
              const out = fs.createWriteStream(partPath, { flags: writeFlags });
              let throttleTimer: NodeJS.Timeout | null = null;

              res.on('data', (chunk: Buffer) => {
                if (job.aborted || job.paused) {
                  if (throttleTimer) clearTimeout(throttleTimer);
                  req.destroy();
                  return;
                }
                downloaded += chunk.length;
                job.bytesSinceLastTick += chunk.length;
                onDownloaded(downloaded);

                const capBps = this.getEffectivePerConnectionCapBps(item.id, job);
                if (capBps > 0 && !throttleTimer) {
                  const delayMs = Math.min(250, Math.round((chunk.length / capBps) * 1000));
                  if (delayMs >= 8) {
                    res.pause();
                    throttleTimer = setTimeout(() => {
                      throttleTimer = null;
                      if (!job.aborted && !job.paused) res.resume();
                    }, delayMs);
                  }
                }
              });
              res.pipe(out);
              out.on('finish', () => {
                if (throttleTimer) clearTimeout(throttleTimer);
                if (job.aborted || job.paused) {
                  db.updateSegment(item.id, seg.segmentIndex, downloaded, 'paused');
                } else {
                  db.updateSegment(item.id, seg.segmentIndex, downloaded, 'completed');
                }
                resolve();
              });
              out.on('error', (e) => {
                if (throttleTimer) clearTimeout(throttleTimer);
                reject(e);
              });
              res.on('error', (e) => {
                if (throttleTimer) clearTimeout(throttleTimer);
                reject(e);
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
        db.updateSegment(item.id, seg.segmentIndex, segTotal, 'completed');
        return;
      }

      const startOffset = isRange ? seg.startByte + existingSize : 0;
      let downloaded = isRange ? existingSize : 0;
      job.activeSegments.add(seg.segmentIndex);
      job.segmentBytes.set(seg.segmentIndex, downloaded);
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
            if (proto === 'ftp') {
              const ftpUrl = await validateExternalFtpUrl(candidate);
              const out = fs.createWriteStream(partPath, { flags: isRange && existingSize > 0 ? 'a' : 'w' });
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
                getRateLimitBps: () => this.getEffectivePerConnectionCapBps(item.id, job),
              });
              db.updateSegment(item.id, seg.segmentIndex, downloaded, job.aborted || job.paused ? 'paused' : 'completed');
            } else {
              const httpUrl = await validateExternalHttpUrl(candidate);
              await downloadHttpUrlRange(
                httpUrl,
                seg,
                startOffset,
                existingSize,
                isRange,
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
    db.updateDownload(item.id, { status: 'verifying', activeConnections: 0, speedBps: 0 });
    this.onChange();

    const destPath = this.getUniqueDestPath(item.destinationDir, item.filename);
    const hash = crypto.createHash('sha256');
    let totalWritten = 0;

    const out = fs.createWriteStream(destPath);
    for (const seg of segments) {
      if (job.aborted) {
        out.destroy();
        fs.rmSync(destPath, { force: true });
        return;
      }
      const partPath = this.getSegmentPartPath(item.id, seg.segmentIndex);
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

    const checksumActual = hash.digest('hex');
    const expected = item.checksumExpected?.trim().toLowerCase() || null;
    const verified = expected ? checksumActual === expected : true;

    // Clean up temporary part files after successful assembly
    fs.rmSync(this.getTmpDir(item.id), { recursive: true, force: true });

    const completedAt = Date.now();
    db.updateDownload(item.id, {
      filename: path.basename(destPath),
      totalBytes: totalWritten,
      downloadedBytes: totalWritten,
      speedBps: 0,
      etaSeconds: 0,
      activeConnections: 0,
      status: verified ? 'completed' : 'failed',
      checksumActual,
      checksumVerified: verified,
      errorMessage: verified ? null : `SHA-256 mismatch (expected ${expected}, got ${checksumActual.slice(0, 16)}…).`,
      completedAt: verified ? completedAt : null,
    });

    db.addHistory({
      id: `hist_${crypto.randomUUID().slice(0, 12)}`,
      itemId: item.id,
      engine: 'direct',
      name: path.basename(destPath),
      urlOrHash: item.url,
      category: item.category,
      sizeBytes: totalWritten,
      status: verified ? 'completed' : 'checksum-failed',
      destination: destPath,
      checksum: checksumActual,
      completedAt,
    });
  }

  private getUniqueDestPath(dir: string, filename: string): string {
    fs.mkdirSync(dir, { recursive: true });
    let candidate = resolveSafeChildPath(dir, filename);
    if (!fs.existsSync(candidate)) return candidate;

    const ext = path.extname(filename);
    const stem = filename.slice(0, filename.length - ext.length);
    for (let i = 1; i < 1000; i++) {
      candidate = resolveSafeChildPath(dir, `${stem} (${i})${ext}`);
      if (!fs.existsSync(candidate)) return candidate;
    }
    return resolveSafeChildPath(dir, `${stem}-${Date.now()}${ext}`);
  }

  pauseDownload(id: string): void {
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

  removeDownload(id: string, deleteFile: boolean): void {
    this.cancelDownload(id);
    const item = db.getDownload(id);
    if (item && deleteFile) {
      const target = path.join(item.destinationDir, item.filename);
      try {
        const safe = assertInsideDirectory(DEFAULT_DOWNLOADS_DIR, target);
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
      const safe = assertInsideDirectory(DEFAULT_DOWNLOADS_DIR, target);
      return fs.existsSync(safe) ? safe : null;
    } catch {
      return null;
    }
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
    for (const id of Array.from(this.activeJobs.keys())) {
      this.pauseDownload(id);
    }
    this.keepAliveHttp.destroy();
    this.keepAliveHttps.destroy();
  }
}

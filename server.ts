import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import crypto from 'node:crypto';
import type {
  ActivityLogLevel,
  ActivityLogSource,
  AppSettings,
  AppSnapshot,
  AutoRule,
  BuildKitInfo,
  DownloadCategory,
  DownloadItem,
  FileConflictPolicy,
  FilePriority,
  MediaConvertFormat,
  PendingSavePrompt,
  ProxySettings,
  RssFeed,
  ScheduleRule,
  SitePreset,
  StorageInfo,
  VideoPreset,
} from './src/shared/types';
import {
  buildSitePresetHeaders,
  categorizeFile,
  ensureMediaExtension,
  extractDownloadLinksFromText,
  findMatchingSitePreset,
  matchAutoRule,
  parseMagnetUri,
  sanitizeFilename,
} from './src/shared/utils';
import { isSupportedArchive } from './server/archiveExtractor';
import { MediaConverterQueue } from './server/converterQueue';
import { DATA_DIR, db, DB_PATH, DEFAULT_DOWNLOADS_DIR } from './server/database';
import { DirectDownloadEngine } from './server/directEngine';
import { fetchUrlBuffer, isProxyActiveFor, testProxyConnection } from './server/proxyAgent';
import { RssFeedManager } from './server/rssManager';
import { assertAllowedStorageDir, resolveSafeChildPath, validateExternalHttpUrl } from './server/security';
import { TorrentEngine } from './server/torrentEngine';
import { DownloadScheduler } from './server/scheduler';
import { convertMediaFile, probeYouTubePlaylist } from './server/youtubeClient';

const execAsync = promisify(exec);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_ROOT = path.basename(__dirname) === 'dist-electron-main' ? path.dirname(__dirname) : __dirname;

const IS_ELECTRON = process.env.VEKTOR_ELECTRON === '1' || process.env.RJSP_ELECTRON === '1';
const PORT = IS_ELECTRON ? Number(process.env.PORT || '37419') : 3000;
const BIND_HOST = IS_ELECTRON ? '127.0.0.1' : '0.0.0.0';
const IS_PROD = process.env.NODE_ENV === 'production';

function readAppVersion(): string {
  try {
    const pkgRaw = fs.readFileSync(path.join(APP_ROOT, 'package.json'), 'utf8');
    const pkg = JSON.parse(pkgRaw) as { version?: string };
    if (pkg.version?.trim()) return pkg.version.trim();
  } catch {
    // Fallback
  }
  return '1.23.0';
}

const APP_VERSION = readAppVersion();
const PUBLIC_DIR = path.join(APP_ROOT, 'public');
const BUILDKIT_META_PATH = path.join(PUBLIC_DIR, 'rjsp-download-manager-windows-buildkit.json');

function isValidZipFile(filePath: string): boolean {
  try {
    if (!fs.existsSync(filePath)) return false;
    const stat = fs.statSync(filePath);
    if (stat.size < 100_000) return false;
    const fd = fs.openSync(filePath, 'r');
    try {
      const header = Buffer.alloc(4);
      const bytesRead = fs.readSync(fd, header, 0, 4, 0);
      return bytesRead === 4 && header[0] === 0x50 && header[1] === 0x4b && header[2] === 0x03 && header[3] === 0x04;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

let buildKitCache: { expiresAt: number; data: { meta: BuildKitInfo; zipPath: string } } | null = null;

function getBuildKitPaths(forceRefresh = false): { meta: BuildKitInfo; zipPath: string } {
  const now = Date.now();
  if (!forceRefresh && buildKitCache && now < buildKitCache.expiresAt) {
    return buildKitCache.data;
  }

  const defaultFileName = `rjsp-download-manager-v${APP_VERSION}-windows-buildkit.zip`;
  const defaultZipPath = path.join(PUBLIC_DIR, defaultFileName);

  try {
    if (fs.existsSync(BUILDKIT_META_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(BUILDKIT_META_PATH, 'utf8')) as BuildKitInfo;
      const candidateZip = path.join(PUBLIC_DIR, parsed.fileName || defaultFileName);
      if (parsed.version === APP_VERSION && isValidZipFile(candidateZip)) {
        const result = {
          meta: { ...parsed, exists: true },
          zipPath: candidateZip,
        };
        buildKitCache = { expiresAt: now + 15_000, data: result };
        return result;
      }
    }
  } catch {
    // Fallback below
  }

  const exists = isValidZipFile(defaultZipPath);
  const stat = exists ? fs.statSync(defaultZipPath) : null;
  const result = {
    meta: {
      appName: 'RJSP Download Manager',
      author: 'RJSP (Rodney Jan S. Parian)',
      version: APP_VERSION,
      fileName: defaultFileName,
      fileSizeBytes: stat?.size ?? 0,
      fileSizeFormatted: stat ? `${(stat.size / (1024 * 1024)).toFixed(1)} MB` : 'Packaging...',
      downloadUrl: '/api/buildkit/download',
      staticUrl: `/${defaultFileName}`,
      exists,
    },
    zipPath: defaultZipPath,
  };
  buildKitCache = { expiresAt: now + 15_000, data: result };
  return result;
}

let buildKitBuildPromise: Promise<BuildKitInfo> | null = null;

function getNewestMtimeMs(targets: string[]): number {
  let newest = 0;
  const walk = (p: string) => {
    try {
      const stat = fs.statSync(p);
      if (stat.isDirectory()) {
        const base = path.basename(p);
        if (base === 'node_modules' || base === '.git' || base === 'dist' || base === 'data' || base === 'aistudio') return;
        for (const entry of fs.readdirSync(p)) {
          walk(path.join(p, entry));
        }
      } else {
        if (p.endsWith('.zip') || p.endsWith('-windows-buildkit.json')) return;
        if (stat.mtimeMs > newest) newest = stat.mtimeMs;
      }
    } catch {
      // ignore
    }
  };
  for (const t of targets) walk(t);
  return newest;
}

function isBuildKitStale(): boolean {
  const { meta, zipPath } = getBuildKitPaths();
  if (!meta.exists || meta.version !== APP_VERSION || !isValidZipFile(zipPath)) {
    return true;
  }
  try {
    const zipMtime = fs.statSync(zipPath).mtimeMs;
    const newestSourceMtime = getNewestMtimeMs([
      path.join(APP_ROOT, 'package.json'),
      path.join(APP_ROOT, 'server.ts'),
      path.join(APP_ROOT, 'build.bat'),
      path.join(APP_ROOT, 'electron-builder.json'),
      path.join(APP_ROOT, 'src'),
      path.join(APP_ROOT, 'server'),
      path.join(APP_ROOT, 'electron'),
      path.join(APP_ROOT, 'scripts'),
      path.join(APP_ROOT, 'build'),
    ]);
    return newestSourceMtime > zipMtime + 2000;
  } catch {
    return false;
  }
}

async function regenerateBuildKit(rebuildFrontend = true): Promise<BuildKitInfo> {
  if (buildKitBuildPromise) return buildKitBuildPromise;
  buildKitBuildPromise = (async () => {
    try {
      if (rebuildFrontend || !fs.existsSync(path.join(APP_ROOT, 'dist', 'index.html'))) {
        await execAsync('npm run build', { cwd: APP_ROOT });
      }
      await execAsync('python3 scripts/package-buildkit.py', { cwd: APP_ROOT });
      buildKitCache = null;
      const { meta } = getBuildKitPaths(true);
      scheduleBroadcast();
      return meta;
    } finally {
      buildKitBuildPromise = null;
    }
  })();
  return buildKitBuildPromise;
}

// SSE client registry
const sseClients = new Set<express.Response>();
const sseKeepAlives = new Set<NodeJS.Timeout>();
let broadcastTimer: NodeJS.Timeout | null = null;
let lastBroadcastTs = 0;

// Pending save-location prompts triggered by clicking external magnet links
let pendingSavePrompts: PendingSavePrompt[] = [];
const PROMPT_TTL_MS = 15 * 60 * 1000;

function prunePendingSavePrompts(): PendingSavePrompt[] {
  const cutoff = Date.now() - PROMPT_TTL_MS;
  pendingSavePrompts = pendingSavePrompts.filter((p) => p.createdAt >= cutoff);
  return pendingSavePrompts;
}

function clearPendingPromptsForHash(infoHash: string): void {
  const lower = infoHash.toLowerCase();
  pendingSavePrompts = pendingSavePrompts.filter((p) => p.infoHash.toLowerCase() !== lower);
}

let storageCache: { dir: string; expiresAt: number; info: StorageInfo } | null = null;
let analyticsCache: { expiresAt: number; summary: ReturnType<typeof db.getAnalyticsSummary> } | null = null;
let browserHostCache: {
  expiresAt: number;
  browserIntegrationInstalled: boolean;
  detectedBrowsers: string[];
  hostCmdPath: string;
} | null = null;

function readStorageInfo(): StorageInfo {
  const settings = db.getSettings();
  const targetDir = settings.defaultDownloadDir || DEFAULT_DOWNLOADS_DIR;
  const now = Date.now();
  if (storageCache && storageCache.dir === targetDir && now < storageCache.expiresAt) {
    return storageCache.info;
  }
  try {
    fs.mkdirSync(targetDir, { recursive: true });
    const stat = fs.statfsSync(targetDir);
    const totalBytes = stat.blocks * stat.bsize;
    const freeBytes = stat.bfree * stat.bsize;
    const info: StorageInfo = {
      downloadDir: targetDir,
      totalBytes,
      freeBytes,
      usedBytes: Math.max(0, totalBytes - freeBytes),
      available: true,
    };
    storageCache = { dir: targetDir, expiresAt: now + 10_000, info };
    return info;
  } catch {
    return {
      downloadDir: targetDir,
      totalBytes: 0,
      freeBytes: 0,
      usedBytes: 0,
      available: false,
    };
  }
}

function getBrowserHostIntegrationStatus(): {
  browserIntegrationInstalled: boolean;
  detectedBrowsers: string[];
  hostCmdPath: string;
} {
  const now = Date.now();
  if (browserHostCache && now < browserHostCache.expiresAt) {
    return browserHostCache;
  }
  if (process.platform !== 'win32') {
    browserHostCache = {
      expiresAt: now + 60_000,
      browserIntegrationInstalled: false,
      detectedBrowsers: [],
      hostCmdPath: '',
    };
    return browserHostCache;
  }
  const appDataDir = process.env.APPDATA || '';
  const nativeHostDir = appDataDir ? path.join(appDataDir, 'RJSP-Download-Manager', 'native-host') : '';
  const chromeManifestExists = Boolean(
    nativeHostDir && fs.existsSync(path.join(nativeHostDir, 'com.vektor.downloadmanager.chrome.json')),
  );
  const firefoxManifestExists = Boolean(
    nativeHostDir && fs.existsSync(path.join(nativeHostDir, 'com.vektor.downloadmanager.firefox.json')),
  );
  const hostCmdPath = nativeHostDir ? path.join(nativeHostDir, 'vektor-host.cmd') : '';
  const hostCmdExists = Boolean(hostCmdPath && fs.existsSync(hostCmdPath));
  const detectedBrowsers: string[] = [];
  if (chromeManifestExists) detectedBrowsers.push('Chrome', 'Edge', 'Brave');
  if (firefoxManifestExists) detectedBrowsers.push('Firefox');
  const browserIntegrationInstalled = hostCmdExists && detectedBrowsers.length > 0;
  browserHostCache = {
    expiresAt: now + 10_000,
    browserIntegrationInstalled,
    detectedBrowsers,
    hostCmdPath,
  };
  return browserHostCache;
}

function buildSnapshot(): AppSnapshot {
  const downloads = db.listDownloads().map((d) => ({
    ...d,
    stageLabel: directEngine.getLiveStageLabel(d.id),
  }));
  const torrents = db.listTorrents().map((t) => ({
    ...t,
    peerList: torrentEngine.getLivePeerList(t.id),
    speedHistory: torrentEngine.getLiveSpeedHistory(t.id),
    hasTorrentFile: torrentEngine.hasTorrentFileByHash(t.infoHash),
  }));
  const history = db.listHistory(250);
  const schedules = db.listSchedules();
  const sitePresets = db.listSitePresets();
  const settings = db.getSettings();
  const speedHistory = db.getSpeedSamples(60);
  const storage = readStorageInfo();
  const mem = process.memoryUsage();
  const torrentAvail = torrentEngine.getEngineAvailability();

  const autoRules = db.listAutoRules();
  const rssFeeds = db.listRssFeeds();
  const conversionJobs = db.listConversionJobs(60);
  const nowTs = Date.now();
  if (!analyticsCache || nowTs >= analyticsCache.expiresAt) {
    analyticsCache = { expiresAt: nowTs + 10_000, summary: db.getAnalyticsSummary(30) };
  }
  const analyticsSummary = analyticsCache.summary;

  let activeDownloads = 0;
  let completedDownloads = 0;
  let pausedDownloads = 0;
  let failedDownloads = 0;
  let queuedDownloads = 0;
  let scheduledDownloads = 0;
  for (const d of downloads) {
    if (d.status === 'downloading' || d.status === 'connecting' || d.status === 'verifying') activeDownloads++;
    else if (d.status === 'completed') completedDownloads++;
    else if (d.status === 'paused') pausedDownloads++;
    else if (d.status === 'failed' || d.status === 'cancelled') failedDownloads++;
    else if (d.status === 'queued') queuedDownloads++;
    else if (d.status === 'scheduled') scheduledDownloads++;
  }

  let activeTorrents = 0;
  let seedingTorrents = 0;
  for (const t of torrents) {
    if (t.status === 'downloading' || t.status === 'metadata' || t.status === 'checking') activeTorrents++;
    else if (t.status === 'seeding') seedingTorrents++;
  }

  let activeConversions = 0;
  let queuedConversions = 0;
  for (const j of conversionJobs) {
    if (j.status === 'converting') activeConversions++;
    else if (j.status === 'queued') queuedConversions++;
  }

  let enabledRules = 0;
  for (const r of autoRules) {
    if (r.enabled) enabledRules++;
  }

  let enabledRssFeeds = 0;
  for (const f of rssFeeds) {
    if (f.enabled) enabledRssFeeds++;
  }

  const stats = {
    activeDownloads,
    completedDownloads,
    pausedDownloads,
    failedDownloads,
    queuedDownloads,
    scheduledDownloads,
    activeTorrents,
    seedingTorrents,
    totalDownloadBps: directEngine.getTotalSpeedBps() + torrentEngine.getTotalDownSpeedBps(),
    totalUploadBps: torrentEngine.getTotalUpSpeedBps(),
    activeConversions,
    queuedConversions,
    enabledRules,
    enabledRssFeeds,
  };

  const { browserIntegrationInstalled, detectedBrowsers, hostCmdPath } = getBrowserHostIntegrationStatus();

  return {
    downloads,
    torrents,
    history,
    schedules,
    sitePresets,
    autoRules,
    rssFeeds,
    conversionJobs,
    analyticsSummary,
    pendingSavePrompts: prunePendingSavePrompts(),
    settings,
    speedHistory,
    storage,
    runtime: {
      appVersion: APP_VERSION,
      mode: IS_ELECTRON ? 'electron-native' : 'web-preview',
      platform: process.platform,
      arch: process.arch,
      nodeVersion: process.version,
      dbPath: DB_PATH,
      downloadsDir: settings.defaultDownloadDir || DEFAULT_DOWNLOADS_DIR,
      torrentEngineAvailable: torrentAvail.available,
      torrentEngineNote: torrentAvail.note,
      browserIntegrationInstalled,
      browserIntegrationNote: browserIntegrationInstalled
        ? `Native messaging host registered for ${detectedBrowsers.join(', ')}.`
        : IS_ELECTRON
          ? 'Click Register Native Host in Desktop & Browser settings to enable browser interception.'
          : 'WebExtension (browser-extension/) + scripts/register-native-host.ps1 are packaged in the Windows Build Kit.',
      uptimeSeconds: Math.round(process.uptime()),
      memoryRssBytes: mem.rss,
      memoryHeapUsedBytes: mem.heapUsed,
      buildKit: getBuildKitPaths().meta,
      dhtNodes: torrentEngine.getDhtNodeCount(),
      browserHostDetails: {
        supported: process.platform === 'win32',
        installed: browserIntegrationInstalled,
        browsers: detectedBrowsers,
        hostPath: hostCmdPath,
        message: browserIntegrationInstalled
          ? `Registered for ${detectedBrowsers.join(', ')}`
          : 'Not yet registered in Windows HKCU Registry.',
      },
    },
    stats,
  };
}

function scheduleBroadcast(): void {
  if (sseClients.size === 0) return;
  const settings = db.getSettings();
  const minInterval = settings.lowResourceMode
    ? Math.max(900, settings.uiRefreshIntervalMs)
    : Math.max(250, Math.min(2000, settings.uiRefreshIntervalMs));
  const elapsed = Date.now() - lastBroadcastTs;

  if (elapsed >= minInterval) {
    flushBroadcast();
    return;
  }
  if (!broadcastTimer) {
    broadcastTimer = setTimeout(() => {
      broadcastTimer = null;
      flushBroadcast();
    }, minInterval - elapsed);
  }
}

function flushBroadcast(): void {
  lastBroadcastTs = Date.now();
  if (sseClients.size === 0) return;
  const payload = `data: ${JSON.stringify(buildSnapshot())}\n\n`;
  for (const res of sseClients) {
    if (res.destroyed || res.writableEnded) {
      sseClients.delete(res);
      continue;
    }
    // Skip frame for severely backpressured/suspended clients to protect Node heap
    if (res.writableLength > 512 * 1024) {
      continue;
    }
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

const directEngine = new DirectDownloadEngine(scheduleBroadcast);
const torrentEngine = new TorrentEngine(scheduleBroadcast);
const scheduler = new DownloadScheduler(directEngine, torrentEngine, scheduleBroadcast);
const converterQueue = new MediaConverterQueue(directEngine, scheduleBroadcast);
const rssManager = new RssFeedManager(directEngine, torrentEngine, scheduleBroadcast);
const pendingAutoConvert = new Map<string, MediaConvertFormat>();

directEngine.setOnCompleted((item) => {
  const explicitFormat = pendingAutoConvert.get(item.id);
  if (explicitFormat) {
    pendingAutoConvert.delete(item.id);
    try {
      converterQueue.enqueueFromDownload(item.id, explicitFormat);
    } catch {
      // ignore if file missing or unsupported
    }
  }
  const matched = matchAutoRule(item.url, item.filename, db.listAutoRules());
  if (!matched) return;
  if (matched.autoExtract && isSupportedArchive(item.filename)) {
    void directEngine.extractArchive(item.id).catch(() => {
      // ignore auto-extract failure
    });
  }
  if (matched.autoConvertFormat && matched.autoConvertFormat !== explicitFormat) {
    try {
      converterQueue.enqueueFromDownload(item.id, matched.autoConvertFormat);
    } catch {
      // ignore auto-convert failure
    }
  }
});

let lastTorrentUploadedTotal = db.getTotalTorrentUploadedBytes();
const analyticsTimer = setInterval(() => {
  const downBps = directEngine.getTotalSpeedBps() + torrentEngine.getTotalDownSpeedBps();
  const upBps = torrentEngine.getTotalUpSpeedBps();
  const currentUploadedTotal = db.getTotalTorrentUploadedBytes();
  const uploadDelta = Math.max(0, currentUploadedTotal - lastTorrentUploadedTotal);
  lastTorrentUploadedTotal = currentUploadedTotal;
  if (downBps > 0 || upBps > 0 || uploadDelta > 0) {
    db.recordDailyTransfer({
      uploadBytes: uploadDelta,
      peakDownBps: downBps,
      peakUpBps: upBps,
    });
  }
}, 5000);

scheduler.start();
rssManager.start();

// Resume incomplete downloads on startup if enabled
const startupSettings = db.getSettings();
if (startupSettings.resumeIncompleteOnStartup && startupSettings.globalDownloadLimitKbps > 0) {
  directEngine.setEffectiveDownloadLimitKbps(startupSettings.globalDownloadLimitKbps);
}

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json({ limit: '50mb' }));
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (typeof origin === 'string' && /^(chrome-extension|moz-extension|extension):\/\//i.test(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      if (req.headers['access-control-request-private-network']) {
        res.setHeader('Access-Control-Allow-Private-Network', 'true');
      }
      if (req.method === 'OPTIONS') {
        res.status(204).end();
        return;
      }
    }
    next();
  });

  // Health endpoint
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, version: APP_VERSION, mode: IS_ELECTRON ? 'electron-native' : 'web-preview' });
  });

  // Compact live status endpoint for the browser extension popup & Electron tray
  app.get('/api/extension/status', (_req, res) => {
    const settings = db.getSettings();
    const counts = db.getExtensionStatusCounts();
    res.json({
      ok: true,
      version: APP_VERSION,
      mode: IS_ELECTRON ? 'electron-native' : 'web-preview',
      totalDownloadBps: directEngine.getTotalSpeedBps() + torrentEngine.getTotalDownSpeedBps(),
      totalUploadBps: torrentEngine.getTotalUpSpeedBps(),
      activeDownloads: counts.activeDownloads,
      activeTorrents: counts.activeTorrents,
      seedingTorrents: counts.seedingTorrents,
      activeConversions: counts.activeConversions,
      enabledRules: counts.enabledRules,
      enabledRssFeeds: counts.enabledRssFeeds,
      globalDownloadLimitKbps: settings.globalDownloadLimitKbps ?? 0,
      proxy: {
        enabled: Boolean(settings.proxy?.enabled && settings.proxy?.host),
        type: settings.proxy?.type ?? 'socks5',
        host: settings.proxy?.host ?? '',
        port: settings.proxy?.port ?? 1080,
      },
    });
  });

  // Full state snapshot
  app.get('/api/snapshot', (_req, res) => {
    res.json(buildSnapshot());
  });

  // Server-Sent Events live stream
  app.get('/api/events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();
    sseClients.add(res);
    res.write(`data: ${JSON.stringify(buildSnapshot())}\n\n`);

    const keepAlive = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(keepAlive);
        sseKeepAlives.delete(keepAlive);
        sseClients.delete(res);
      }
    }, 20000);
    sseKeepAlives.add(keepAlive);

    req.on('close', () => {
      clearInterval(keepAlive);
      sseKeepAlives.delete(keepAlive);
      sseClients.delete(res);
    });
  });

  // --- Direct Downloads API ---
  app.post('/api/downloads/probe', async (req, res) => {
    const url = typeof req.body?.url === 'string' ? req.body.url : '';
    if (!url.trim()) {
      res.status(400).json({ error: 'URL is required.' });
      return;
    }
    const customHeaders = req.body?.customHeaders && typeof req.body.customHeaders === 'object'
      ? (req.body.customHeaders as Record<string, string>)
      : null;
    const youtubeFormat = req.body?.youtubeFormat === 'mp3' ? 'mp3' : 'mp4';
    const result = await directEngine.probe(url, customHeaders, youtubeFormat);
    res.json(result);
  });

  app.post('/api/youtube/playlist/probe', async (req, res) => {
    const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    if (!url) {
      res.status(400).json({ error: 'YouTube playlist or channel URL is required.' });
      return;
    }
    try {
      await validateExternalHttpUrl(url);
      const preset = findMatchingSitePreset(url, db.listSitePresets());
      const cookie = preset ? (buildSitePresetHeaders(preset).Cookie ?? null) : null;
      const info = await probeYouTubePlaylist(url, cookie);
      res.json(info);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to probe YouTube playlist or channel.' });
    }
  });

  app.post('/api/downloads/grab-links', async (req, res) => {
    try {
      const sourceUrl = typeof req.body?.sourceUrl === 'string' ? req.body.sourceUrl.trim() : '';
      const rawText = typeof req.body?.text === 'string' ? req.body.text : '';
      if (sourceUrl) {
        const validated = await validateExternalHttpUrl(sourceUrl);
        const body = await new Promise<string>((resolve, reject) => {
          const client = validated.protocol === 'https:' ? https : http;
          const request = client.get(
            validated,
            { timeout: 10000, headers: { 'User-Agent': `RJSPDownloadManager/${APP_VERSION}` } },
            (resp) => {
              if ((resp.statusCode ?? 0) >= 400) {
                resp.resume();
                reject(new Error(`Page returned HTTP ${resp.statusCode}.`));
                return;
              }
              const chunks: Buffer[] = [];
              let total = 0;
              resp.on('data', (c: Buffer) => {
                total += c.length;
                if (total <= 2 * 1024 * 1024) chunks.push(c);
                else resp.destroy();
              });
              resp.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
              resp.on('error', reject);
            },
          );
          request.on('timeout', () => request.destroy(new Error('Timed out fetching page links.')));
          request.on('error', reject);
        });
        res.json({ links: extractDownloadLinksFromText(body, validated.toString()) });
        return;
      }
      res.json({ links: extractDownloadLinksFromText(rawText) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to grab links.' });
    }
  });

  app.post('/api/downloads/batch', async (req, res) => {
    const urls = Array.isArray(req.body?.urls)
      ? req.body.urls.filter((u: unknown): u is string => typeof u === 'string' && Boolean(u.trim()))
      : [];
    if (urls.length === 0) {
      res.status(400).json({ error: 'Provide at least one URL.' });
      return;
    }
    const connections = typeof req.body?.connections === 'number' ? req.body.connections : undefined;
    const startImmediately = req.body?.startImmediately !== false;
    const speedLimitKbps = typeof req.body?.speedLimitKbps === 'number' ? req.body.speedLimitKbps : 0;
    const customHeaders = req.body?.customHeaders && typeof req.body.customHeaders === 'object'
      ? (req.body.customHeaders as Record<string, string>)
      : null;
    const rawPolicy = req.body?.conflictPolicy;
    const conflictPolicy: FileConflictPolicy | null =
      rawPolicy === 'auto-rename' || rawPolicy === 'overwrite' || rawPolicy === 'skip' ? rawPolicy : null;

    let addedCount = 0;
    const errors: string[] = [];
    for (const rawUrl of urls.slice(0, 100)) {
      const trimmed = rawUrl.trim();
      try {
        if (trimmed.toLowerCase().startsWith('magnet:?')) {
          await torrentEngine.addMagnet(trimmed, {
            saveDir: typeof req.body?.destinationDir === 'string' ? req.body.destinationDir : null,
          });
        } else {
          await directEngine.addDownload({
            url: trimmed,
            destinationDir: typeof req.body?.destinationDir === 'string' ? req.body.destinationDir : null,
            connections,
            startImmediately,
            speedLimitKbps,
            customHeaders,
            conflictPolicy,
          });
        }
        addedCount++;
      } catch (err) {
        errors.push(`${trimmed}: ${err instanceof Error ? err.message : 'failed'}`);
      }
    }
    res.status(addedCount > 0 ? 201 : 400).json({ ok: addedCount > 0, addedCount, errors });
  });

  app.post('/api/downloads', async (req, res) => {
    try {
      const url = typeof req.body?.url === 'string' ? req.body.url : '';
      if (!url.trim()) {
        res.status(400).json({ error: 'URL is required.' });
        return;
      }
      const rawPolicy = req.body?.conflictPolicy;
      const conflictPolicy: FileConflictPolicy | null =
        rawPolicy === 'auto-rename' || rawPolicy === 'overwrite' || rawPolicy === 'skip' ? rawPolicy : null;
      const item = await directEngine.addDownload({
        url,
        filename: typeof req.body?.filename === 'string' ? req.body.filename : undefined,
        destinationDir: typeof req.body?.destinationDir === 'string' ? req.body.destinationDir : null,
        connections: typeof req.body?.connections === 'number' ? req.body.connections : undefined,
        checksumExpected: typeof req.body?.checksumExpected === 'string' ? req.body.checksumExpected : undefined,
        scheduledAt: typeof req.body?.scheduledAt === 'number' ? req.body.scheduledAt : null,
        startImmediately: req.body?.startImmediately !== false,
        priority: typeof req.body?.priority === 'number' ? req.body.priority : 5,
        speedLimitKbps: typeof req.body?.speedLimitKbps === 'number' ? req.body.speedLimitKbps : 0,
        customHeaders: req.body?.customHeaders && typeof req.body.customHeaders === 'object'
          ? (req.body.customHeaders as Record<string, string>)
          : null,
        mirrorUrls: Array.isArray(req.body?.mirrorUrls)
          ? req.body.mirrorUrls.filter((x: unknown): x is string => typeof x === 'string')
          : [],
        conflictPolicy,
        youtubeFormat: req.body?.youtubeFormat === 'mp3' ? 'mp3' : req.body?.youtubeFormat === 'mp4' ? 'mp4' : null,
        youtubeQuality: typeof req.body?.youtubeQuality === 'string' ? req.body.youtubeQuality : null,
        youtubeSubtitles: Boolean(req.body?.youtubeSubtitles),
        youtubeSubtitleLang: typeof req.body?.youtubeSubtitleLang === 'string' ? req.body.youtubeSubtitleLang : null,
        youtubeSubtitleFormat: req.body?.youtubeSubtitleFormat === 'vtt' ? 'vtt' : req.body?.youtubeSubtitleFormat === 'srt' ? 'srt' : null,
      });
      res.status(201).json(item);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not add download.' });
    }
  });

  // Unified browser interception endpoint (handles magnet:, .torrent URLs, and direct HTTP/HTTPS/FTP downloads)
  const recentIntercepts = new Map<string, { ts: number; engine: 'direct' | 'torrent'; id: string }>();

  function buildSafeInterceptHeaders(input: {
    referrer?: unknown;
    cookie?: unknown;
    userAgent?: unknown;
  }): Record<string, string> | null {
    const out: Record<string, string> = {};
    const clean = (v: unknown) =>
      typeof v === 'string' ? v.replace(/[\r\n\x00-\x1f\x7f]/g, '').trim() : '';
    const ref = clean(input.referrer);
    const cookie = clean(input.cookie);
    const ua = clean(input.userAgent);
    if (ref && /^https?:\/\//i.test(ref)) out.Referer = ref;
    if (cookie) out.Cookie = cookie;
    if (ua) out['User-Agent'] = ua;
    return Object.keys(out).length > 0 ? out : null;
  }

  async function fetchTorrentBufferFromUrl(
    rawUrl: string,
    customHeaders: Record<string, string> | null,
    redirectCount = 0,
    originUrl?: string,
  ): Promise<Buffer> {
    if (redirectCount > 5) throw new Error('Too many redirects while fetching .torrent file.');
    const checked = await validateExternalHttpUrl(rawUrl);
    const initialOrigin = originUrl ?? checked.origin;
    const isCrossOrigin = checked.origin !== initialOrigin;
    const reqHeaders: Record<string, string> = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      Accept: 'application/x-bittorrent, application/octet-stream, */*',
    };
    if (customHeaders) {
      for (const [k, v] of Object.entries(customHeaders)) {
        const lower = k.toLowerCase();
        if (lower === 'host' || lower === 'content-length' || lower === 'connection') continue;
        if (isCrossOrigin && (lower === 'cookie' || lower === 'authorization')) continue;
        if (lower === 'user-agent') delete reqHeaders['User-Agent'];
        reqHeaders[k] = v;
      }
    }
    const settings = db.getSettings();
    if (isProxyActiveFor(settings.proxy, 'torrents', checked.hostname)) {
      const resp = await fetchUrlBuffer(checked.toString(), {
        scope: 'torrents',
        proxy: settings.proxy,
        headers: reqHeaders,
        timeoutMs: 12000,
        maxBytes: 5 * 1024 * 1024,
      });
      if (resp.statusCode < 200 || resp.statusCode >= 400) {
        throw new Error(`Server responded with HTTP ${resp.statusCode}.`);
      }
      return resp.buffer;
    }
    return new Promise((resolve, reject) => {
      const client = checked.protocol === 'https:' ? https : http;
      const req = client.get(checked, { headers: reqHeaders, timeout: 12000 }, async (resp) => {
        const status = resp.statusCode ?? 0;
        if (status >= 300 && status < 400 && resp.headers.location) {
          resp.resume();
          try {
            const next = new URL(resp.headers.location, checked);
            resolve(await fetchTorrentBufferFromUrl(next.toString(), customHeaders, redirectCount + 1, initialOrigin));
          } catch (e) {
            reject(e);
          }
          return;
        }
        if (status < 200 || status >= 400) {
          resp.resume();
          reject(new Error(`Server responded with HTTP ${status}.`));
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        resp.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > 5 * 1024 * 1024) {
            resp.destroy(new Error('.torrent file exceeds 5 MB limit.'));
            return;
          }
          chunks.push(chunk);
        });
        resp.on('end', () => resolve(Buffer.concat(chunks)));
        resp.on('error', reject);
      });
      req.on('timeout', () => req.destroy(new Error('Timed out fetching .torrent file.')));
      req.on('error', reject);
    });
  }

  app.post('/api/downloads/intercept', async (req, res) => {
    try {
      const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
      if (!rawUrl) {
        res.status(400).json({ error: 'URL is required.' });
        return;
      }

      let normalizedUrl = rawUrl;
      if (/^magnet:\/\/\??/i.test(normalizedUrl)) {
        normalizedUrl = normalizedUrl.replace(/^magnet:\/\/\??/i, 'magnet:?');
      }

      const now = Date.now();
      for (const [k, v] of recentIntercepts.entries()) {
        if (now - v.ts > 4000) recentIntercepts.delete(k);
      }
      const prev = recentIntercepts.get(normalizedUrl);
      if (prev) {
        res.status(200).json({ ok: true, deduplicated: true, engine: prev.engine, id: prev.id });
        return;
      }

      const isMagnet = /^magnet:\?/i.test(normalizedUrl) || normalizedUrl.includes('xt=urn:btih:');
      if (isMagnet) {
        const explicitSaveDir = typeof req.body?.saveDir === 'string' && req.body.saveDir.trim() ? req.body.saveDir.trim() : null;
        const parsedMagnet = parseMagnetUri(normalizedUrl);
        if (!parsedMagnet) {
          res.status(400).json({ error: 'Invalid magnet link. Expected magnet:?xt=urn:btih:<40-hex-or-32-base32>.' });
          return;
        }
        const existingTorrent = db.findTorrentByHash(parsedMagnet.infoHash);
        if (existingTorrent) {
          res.status(400).json({ error: `Torrent "${existingTorrent.name}" is already in your list.` });
          return;
        }

        const settings = db.getSettings();
        if (!explicitSaveDir && settings.askSaveLocation && !req.body?.skipPrompt) {
          prunePendingSavePrompts();
          const existingPrompt = pendingSavePrompts.find((p) => p.infoHash === parsedMagnet.infoHash);
          if (existingPrompt) {
            recentIntercepts.set(normalizedUrl, { ts: now, engine: 'torrent', id: existingPrompt.id });
            res.status(202).json({
              ok: true,
              engine: 'torrent',
              prompted: true,
              deduplicated: true,
              promptId: existingPrompt.id,
              name: existingPrompt.name,
            });
            return;
          }
          const prompt: PendingSavePrompt = {
            id: `prompt_${crypto.randomUUID().slice(0, 10)}`,
            kind: 'magnet',
            url: normalizedUrl,
            name: parsedMagnet.name,
            infoHash: parsedMagnet.infoHash,
            exactLength: parsedMagnet.exactLength ?? null,
            createdAt: now,
          };
          pendingSavePrompts.push(prompt);
          recentIntercepts.set(normalizedUrl, { ts: now, engine: 'torrent', id: prompt.id });
          scheduleBroadcast();
          res.status(202).json({
            ok: true,
            engine: 'torrent',
            prompted: true,
            promptId: prompt.id,
            name: prompt.name,
          });
          return;
        }

        const item = await torrentEngine.addMagnet(normalizedUrl, {
          saveDir: explicitSaveDir,
        });
        clearPendingPromptsForHash(item.infoHash);
        recentIntercepts.set(normalizedUrl, { ts: now, engine: 'torrent', id: item.id });
        res.status(201).json({ ok: true, engine: 'torrent', item });
        return;
      }

      const customHeaders = buildSafeInterceptHeaders({
        referrer: req.body?.referrer,
        cookie: req.body?.cookie,
        userAgent: req.body?.userAgent,
      });
      const filename = typeof req.body?.filename === 'string' && req.body.filename.trim()
        ? sanitizeFilename(req.body.filename.trim())
        : undefined;
      const mimeType = typeof req.body?.mimeType === 'string' ? req.body.mimeType.trim().toLowerCase() : '';
      const pathnameLower = (() => {
        try {
          return new URL(normalizedUrl).pathname.toLowerCase();
        } catch {
          return '';
        }
      })();
      const looksLikeTorrent =
        mimeType === 'application/x-bittorrent' ||
        pathnameLower.endsWith('.torrent') ||
        Boolean(filename && filename.toLowerCase().endsWith('.torrent'));

      if (looksLikeTorrent && /^https?:\/\//i.test(normalizedUrl)) {
        try {
          const buffer = await fetchTorrentBufferFromUrl(normalizedUrl, customHeaders);
          const item = await torrentEngine.addTorrentBuffer(buffer, {
            saveDir: typeof req.body?.saveDir === 'string' ? req.body.saveDir : null,
          });
          recentIntercepts.set(normalizedUrl, { ts: now, engine: 'torrent', id: item.id });
          res.status(201).json({ ok: true, engine: 'torrent', item });
          return;
        } catch {
          // If fetching/parsing as torrent failed (e.g. HTML login page or non-torrent), fall through to direct engine
        }
      }

      const rawConvert = req.body?.convertFormat;
      const convertFormat: MediaConvertFormat | null =
        rawConvert === 'mp3' || rawConvert === 'm4a' || rawConvert === 'wav' || rawConvert === 'flac' || rawConvert === 'mp4' || rawConvert === 'webm'
          ? rawConvert
          : null;

      const item = await directEngine.addDownload({
        url: normalizedUrl,
        filename,
        startImmediately: true,
        customHeaders,
        youtubeFormat: convertFormat === 'mp3' && /youtu\.?be/i.test(normalizedUrl) ? 'mp3' : undefined,
      });
      if (convertFormat && !/youtu\.?be/i.test(normalizedUrl)) {
        pendingAutoConvert.set(item.id, convertFormat);
      }
      recentIntercepts.set(normalizedUrl, { ts: now, engine: 'direct', id: item.id });
      res.status(201).json({ ok: true, engine: 'direct', item });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not intercept download.' });
    }
  });

  app.post('/api/prompts/:id/dismiss', (req, res) => {
    const targetId = req.params.id;
    const removed = pendingSavePrompts.find((p) => p.id === targetId);
    pendingSavePrompts = pendingSavePrompts.filter((p) => p.id !== targetId);
    if (removed) {
      recentIntercepts.delete(removed.url);
    }
    scheduleBroadcast();
    res.json({ ok: true });
  });

  app.post('/api/downloads/:id/priority', (req, res) => {
    const targetPos = typeof req.body?.targetPosition === 'number' ? req.body.targetPosition : null;
    const direction = req.body?.direction === 'up' ? 'up' : req.body?.direction === 'down' ? 'down' : null;
    const arg = targetPos !== null ? targetPos : direction;
    if (arg === null) {
      res.status(400).json({ error: 'Provide direction (up/down) or targetPosition.' });
      return;
    }
    const changed = directEngine.reorderQueue(req.params.id, arg);
    res.json({ ok: true, changed });
  });

  app.post('/api/downloads/:id/speed-limit', (req, res) => {
    const kbps = Number(req.body?.speedLimitKbps ?? 0);
    directEngine.setSpeedLimit(req.params.id, Number.isFinite(kbps) ? kbps : 0);
    res.json({ ok: true });
  });

  app.post('/api/downloads/:id/pause', (req, res) => {
    directEngine.pauseDownload(req.params.id);
    res.json({ ok: true });
  });

  app.post('/api/downloads/:id/resume', (req, res) => {
    void directEngine.startDownload(req.params.id);
    res.json({ ok: true });
  });

  app.post('/api/downloads/:id/cancel', (req, res) => {
    directEngine.cancelDownload(req.params.id);
    res.json({ ok: true });
  });

  app.post('/api/downloads/:id/restart', (req, res) => {
    directEngine.restartDownload(req.params.id);
    res.json({ ok: true });
  });

  app.delete('/api/downloads/:id', (req, res) => {
    const deleteFile = req.query.deleteFile === 'true';
    directEngine.removeDownload(req.params.id, deleteFile);
    res.json({ ok: true });
  });

  app.post('/api/downloads/bulk', (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter((x: unknown): x is string => typeof x === 'string') : [];
    const action = String(req.body?.action || '');
    const deleteFile = Boolean(req.body?.deleteFile);
    for (const id of ids) {
      if (action === 'pause') directEngine.pauseDownload(id);
      else if (action === 'resume') void directEngine.startDownload(id);
      else if (action === 'cancel') directEngine.cancelDownload(id);
      else if (action === 'restart') directEngine.restartDownload(id);
      else if (action === 'remove') directEngine.removeDownload(id, deleteFile);
    }
    res.json({ ok: true, count: ids.length });
  });

  app.post('/api/downloads/batch-rename', (req, res) => {
    const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
    const organizeByCategory = Boolean(req.body?.organizeByCategory);
    if (rawItems.length === 0) {
      res.status(400).json({ error: 'Provide at least one item to rename.' });
      return;
    }

    const settings = db.getSettings();
    const configuredRoots = [
      DATA_DIR,
      DEFAULT_DOWNLOADS_DIR,
      settings.defaultDownloadDir,
      settings.defaultTorrentDir,
      ...Object.values(settings.categoryFolderMap ?? {}),
    ].filter((r): r is string => Boolean(r && r.trim()));

    let updated = 0;
    let skipped = 0;
    const errors: string[] = [];

    for (const raw of rawItems.slice(0, 200)) {
      const id = typeof raw?.id === 'string' ? raw.id : '';
      const requestedName = typeof raw?.filename === 'string' ? raw.filename.trim() : '';
      if (!id || !requestedName) {
        skipped++;
        continue;
      }
      const item = db.getDownload(id);
      if (!item) {
        skipped++;
        continue;
      }
      const nextName = sanitizeFilename(requestedName, item.filename);
      const nextCategory = categorizeFile(nextName);
      let nextDir = item.destinationDir;
      if (organizeByCategory && nextCategory !== 'Other') {
        const mapped = settings.categoryFolderMap?.[nextCategory]?.trim();
        nextDir = mapped || path.join(settings.defaultDownloadDir || DEFAULT_DOWNLOADS_DIR, nextCategory);
      }

      if (nextName === item.filename && path.resolve(nextDir) === path.resolve(item.destinationDir)) {
        skipped++;
        continue;
      }

      try {
        const safeSrcDir = assertAllowedStorageDir(item.destinationDir, configuredRoots);
        const safeDstDir = assertAllowedStorageDir(nextDir, configuredRoots);
        const srcPath = resolveSafeChildPath(safeSrcDir, item.filename);
        let finalName = nextName;
        let dstPath = resolveSafeChildPath(safeDstDir, finalName);

        if (item.status === 'completed' && fs.existsSync(srcPath)) {
          fs.mkdirSync(safeDstDir, { recursive: true });
          if (fs.existsSync(dstPath) && path.resolve(srcPath) !== path.resolve(dstPath)) {
            const ext = path.extname(nextName);
            const stem = nextName.slice(0, nextName.length - ext.length);
            for (let i = 1; i < 500; i++) {
              const cand = `${stem} (${i})${ext}`;
              const candPath = resolveSafeChildPath(safeDstDir, cand);
              if (!fs.existsSync(candPath)) {
                finalName = cand;
                dstPath = candPath;
                break;
              }
            }
          }
          if (path.resolve(srcPath) !== path.resolve(dstPath)) {
            fs.renameSync(srcPath, dstPath);
          }
        }

        db.updateDownload(id, {
          filename: finalName,
          category: nextCategory,
          destinationDir: safeDstDir,
        });
        updated++;
      } catch (err) {
        errors.push(`${item.filename}: ${err instanceof Error ? err.message : 'rename failed'}`);
      }
    }

    scheduleBroadcast();
    res.json({ ok: true, updated, skipped, errors });
  });

  app.get('/api/downloads/:id/file', (req, res) => {
    const filePath = directEngine.getFilePath(req.params.id);
    if (!filePath) {
      res.status(404).json({ error: 'Completed file not found on disk.' });
      return;
    }
    if (req.query.inline === '1') {
      const ext = path.extname(filePath).toLowerCase();
      const textLike = new Set(['.txt', '.log', '.md', '.csv', '.ini', '.conf', '.cfg', '.ts', '.tsx', '.js', '.jsx', '.py', '.sh', '.bat', '.ps1', '.sql', '.yaml', '.yml', '.env']);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader(
        'Content-Security-Policy',
        "sandbox; default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'",
      );
      if (textLike.has(ext) || ext === '.html' || ext === '.htm' || ext === '.xhtml' || ext === '.svg' || ext === '.xml') {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      }
      res.sendFile(filePath);
      return;
    }
    res.download(filePath, path.basename(filePath));
  });

  app.post('/api/downloads/:id/extract', async (req, res) => {
    try {
      const result = await directEngine.extractArchive(req.params.id);
      scheduleBroadcast();
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to extract archive.' });
    }
  });

  app.post('/api/downloads/:id/convert', async (req, res) => {
    const sourceId = req.params.id;
    const item = db.getDownload(sourceId);
    if (!item || item.status !== 'completed') {
      res.status(400).json({ error: 'Only completed downloads can be converted.' });
      return;
    }
    const rawFormat = typeof req.body?.format === 'string' ? req.body.format.toLowerCase() : '';
    if (!['mp4', 'mp3', 'wav', 'webm'].includes(rawFormat)) {
      res.status(400).json({ error: 'Supported conversion formats are mp4, mp3, wav, and webm.' });
      return;
    }
    const format = rawFormat as MediaConvertFormat;
    const bitrateKbps = typeof req.body?.bitrateKbps === 'number' ? req.body.bitrateKbps : 192;

    const inputPath = directEngine.getFilePath(sourceId);
    if (!inputPath) {
      res.status(404).json({ error: 'Source file not found on disk.' });
      return;
    }

    const settings = db.getSettings();
    const configuredRoots = [
      DATA_DIR,
      DEFAULT_DOWNLOADS_DIR,
      settings.defaultDownloadDir,
      settings.defaultTorrentDir,
      ...Object.values(settings.categoryFolderMap ?? {}),
    ].filter((r): r is string => Boolean(r && r.trim()));

    let safeDir: string;
    try {
      safeDir = assertAllowedStorageDir(item.destinationDir, configuredRoots);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Destination folder is not permitted.' });
      return;
    }

    const baseName = ensureMediaExtension(item.filename, format);
    let outputFilename = baseName;
    let outputPath = resolveSafeChildPath(safeDir, outputFilename);
    if (fs.existsSync(outputPath)) {
      const ext = path.extname(baseName);
      const stem = baseName.slice(0, baseName.length - ext.length);
      for (let i = 1; i < 1000; i++) {
        const candidateName = `${stem} (${i})${ext}`;
        const candidatePath = resolveSafeChildPath(safeDir, candidateName);
        if (!fs.existsSync(candidatePath)) {
          outputFilename = candidateName;
          outputPath = candidatePath;
          break;
        }
      }
    }

    const fmtUpper = format.toUpperCase();
    directEngine.setStageLabel(sourceId, `Starting ${fmtUpper} conversion…`);
    res.status(202).json({ ok: true, outputFilename, format });

    const abortController = new AbortController();
    void convertMediaFile({
      inputPath,
      outputPath,
      format,
      mp3BitrateKbps: bitrateKbps,
      signal: abortController.signal,
      onProgress: ({ stageLabel }) => {
        directEngine.setStageLabel(sourceId, stageLabel);
      },
    })
      .then(({ outputBytes }) => {
        const now = Date.now();
        const isAudio = format === 'mp3' || format === 'wav' || format === 'm4a' || format === 'flac';
        const convertedId = `dl_${crypto.randomUUID().slice(0, 12)}`;
        const mimeMap: Record<MediaConvertFormat, string> = {
          mp4: 'video/mp4',
          mp3: 'audio/mpeg',
          wav: 'audio/wav',
          webm: 'video/webm',
          m4a: 'audio/mp4',
          flac: 'audio/flac',
        };
        const convertedItem: DownloadItem = {
          id: convertedId,
          url: item.url,
          filename: outputFilename,
          category: isAudio ? 'Audio' : 'Videos',
          protocol: item.protocol,
          destinationDir: safeDir,
          totalBytes: outputBytes,
          downloadedBytes: outputBytes,
          speedBps: 0,
          etaSeconds: 0,
          status: 'completed',
          connections: 1,
          activeConnections: 0,
          supportsResume: false,
          priority: 5,
          queuePosition: db.listDownloads().length + 1,
          retries: 0,
          maxRetries: 0,
          checksumExpected: null,
          checksumActual: null,
          checksumVerified: true,
          errorMessage: null,
          mimeType: mimeMap[format],
          createdAt: now,
          updatedAt: now,
          completedAt: now,
          scheduledAt: null,
          speedLimitKbps: 0,
          customHeaders: null,
          mirrorUrls: [],
          conflictPolicy: null,
          youtubeFormat: format === 'mp3' || format === 'mp4' ? format : item.youtubeFormat,
          youtubeQuality: format === 'mp3' ? `${bitrateKbps}kbps` : item.youtubeQuality,
        };
        db.insertDownload(convertedItem);
        db.addHistory({
          id: `hist_${crypto.randomUUID().slice(0, 12)}`,
          itemId: convertedId,
          engine: 'direct',
          name: outputFilename,
          urlOrHash: item.url,
          category: convertedItem.category,
          sizeBytes: outputBytes,
          status: 'completed',
          destination: outputPath,
          checksum: null,
          completedAt: now,
        });
        directEngine.setStageLabel(sourceId, `Converted → ${outputFilename}`);
        setTimeout(() => directEngine.setStageLabel(sourceId, null), 6000);
        scheduleBroadcast();
      })
      .catch((err) => {
        const msg = err instanceof Error ? err.message : 'Conversion failed.';
        directEngine.setStageLabel(sourceId, `Convert error: ${msg}`);
        setTimeout(() => directEngine.setStageLabel(sourceId, null), 8000);
        scheduleBroadcast();
      });
  });

  app.post('/api/downloads/:id/verify', async (req, res) => {
    try {
      const result = await directEngine.verifyDownloadFile(req.params.id);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to verify file.' });
    }
  });

  app.get('/api/logs', (req, res) => {
    const levelRaw = typeof req.query.level === 'string' ? req.query.level : '';
    const sourceRaw = typeof req.query.source === 'string' ? req.query.source : '';
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 250;
    const validLevels = new Set(['info', 'success', 'warning', 'error']);
    const validSources = new Set(['direct', 'torrent', 'scheduler', 'checksum', 'rss', 'converter', 'system']);
    const logs = db.listActivityLogs({
      level: validLevels.has(levelRaw) ? (levelRaw as ActivityLogLevel) : undefined,
      source: validSources.has(sourceRaw) ? (sourceRaw as ActivityLogSource) : undefined,
      q,
      limit: Number.isFinite(limit) ? limit : 250,
    });
    res.json(logs);
  });

  app.delete('/api/logs', (_req, res) => {
    db.clearActivityLogs();
    res.json({ ok: true });
  });

  app.post('/api/downloads/pause-all', (_req, res) => {
    directEngine.pauseAll();
    torrentEngine.pauseAll();
    db.addActivityLog({ level: 'info', source: 'system', message: 'Paused all active downloads and torrents' });
    res.json({ ok: true });
  });

  app.post('/api/downloads/resume-all', (_req, res) => {
    directEngine.resumeAll();
    db.addActivityLog({ level: 'info', source: 'system', message: 'Resumed paused downloads' });
    res.json({ ok: true });
  });

  // --- BitTorrent API ---
  app.post('/api/torrents/magnet', async (req, res) => {
    try {
      const magnetUri = typeof req.body?.magnetUri === 'string' ? req.body.magnetUri : '';
      const item = await torrentEngine.addMagnet(magnetUri, {
        sequential: Boolean(req.body?.sequential),
        ratioLimit: typeof req.body?.ratioLimit === 'number' ? req.body.ratioLimit : undefined,
        seedTimeLimitMinutes: typeof req.body?.seedTimeLimitMinutes === 'number' ? req.body.seedTimeLimitMinutes : undefined,
        saveDir: typeof req.body?.saveDir === 'string' ? req.body.saveDir : null,
      });
      clearPendingPromptsForHash(item.infoHash);
      scheduleBroadcast();
      res.status(201).json(item);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid magnet link.' });
    }
  });

  app.post('/api/torrents/upload', async (req, res) => {
    try {
      const base64 = typeof req.body?.contentBase64 === 'string' ? req.body.contentBase64 : '';
      if (!base64) {
        res.status(400).json({ error: 'Missing torrent file data.' });
        return;
      }
      const buffer = Buffer.from(base64, 'base64');
      if (buffer.length > 5 * 1024 * 1024) {
        res.status(400).json({ error: 'Torrent file exceeds 5 MB limit.' });
        return;
      }
      const item = await torrentEngine.addTorrentBuffer(buffer, {
        sequential: Boolean(req.body?.sequential),
        ratioLimit: typeof req.body?.ratioLimit === 'number' ? req.body.ratioLimit : undefined,
        seedTimeLimitMinutes: typeof req.body?.seedTimeLimitMinutes === 'number' ? req.body.seedTimeLimitMinutes : undefined,
        saveDir: typeof req.body?.saveDir === 'string' ? req.body.saveDir : null,
      });
      res.status(201).json(item);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid .torrent file.' });
    }
  });

  app.post('/api/torrents/add-url', async (req, res) => {
    try {
      const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
      if (!url) {
        res.status(400).json({ error: 'Torrent URL is required.' });
        return;
      }
      const customHeaders = buildSafeInterceptHeaders({
        referrer: req.body?.referrer,
        cookie: req.body?.cookie,
        userAgent: req.body?.userAgent,
      });
      const buffer = await fetchTorrentBufferFromUrl(url, customHeaders);
      const item = await torrentEngine.addTorrentBuffer(buffer, {
        sequential: Boolean(req.body?.sequential),
        ratioLimit: typeof req.body?.ratioLimit === 'number' ? req.body.ratioLimit : undefined,
        seedTimeLimitMinutes: typeof req.body?.seedTimeLimitMinutes === 'number' ? req.body.seedTimeLimitMinutes : undefined,
        saveDir: typeof req.body?.saveDir === 'string' ? req.body.saveDir : null,
      });
      res.status(201).json(item);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not add .torrent URL.' });
    }
  });

  app.post('/api/torrents/create', async (req, res) => {
    try {
      const trackersRaw = Array.isArray(req.body?.trackers)
        ? req.body.trackers.filter((x: unknown): x is string => typeof x === 'string')
        : typeof req.body?.trackersText === 'string'
        ? req.body.trackersText.split(/[\r\n,]+/).map((s: string) => s.trim()).filter(Boolean)
        : undefined;
      const result = await torrentEngine.createAndSeedTorrent({
        name: typeof req.body?.name === 'string' ? req.body.name : undefined,
        sourcePath: typeof req.body?.sourcePath === 'string' ? req.body.sourcePath : undefined,
        uploadedFiles: Array.isArray(req.body?.uploadedFiles) ? req.body.uploadedFiles : undefined,
        trackers: trackersRaw,
        pieceLengthKb: typeof req.body?.pieceLengthKb === 'number' ? req.body.pieceLengthKb : undefined,
        comment: typeof req.body?.comment === 'string' ? req.body.comment : undefined,
        isPrivate: Boolean(req.body?.isPrivate),
      });
      res.status(201).json({
        ...result,
        torrent: {
          ...result.torrent,
          hasTorrentFile: torrentEngine.hasTorrentFile(result.torrent.id),
        },
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create .torrent file.' });
    }
  });

  app.get('/api/torrents/:id/torrent-file', (req, res) => {
    const t = db.getTorrent(req.params.id);
    const torrentPath = torrentEngine.getTorrentFilePath(req.params.id);
    if (!t || !torrentPath) {
      res.status(404).json({ error: '.torrent metadata file not available.' });
      return;
    }
    const safeName = `${t.name.replace(/[^\w.-]+/g, '_') || 'download'}.torrent`;
    res.download(torrentPath, safeName);
  });

  app.post('/api/torrents/:id/pause', (req, res) => {
    torrentEngine.pauseTorrent(req.params.id);
    res.json({ ok: true });
  });

  app.post('/api/torrents/:id/resume', (req, res) => {
    torrentEngine.resumeTorrent(req.params.id);
    res.json({ ok: true });
  });

  app.post('/api/torrents/:id/announce', (req, res) => {
    void torrentEngine.announceTrackers(req.params.id);
    res.json({ ok: true });
  });

  app.post('/api/torrents/:id/sequential', (req, res) => {
    torrentEngine.setSequential(req.params.id, Boolean(req.body?.sequential));
    res.json({ ok: true });
  });

  app.post('/api/torrents/:id/seeding', (req, res) => {
    torrentEngine.setSeedingLimits(
      req.params.id,
      Number(req.body?.ratioLimit ?? 2),
      Number(req.body?.seedTimeLimitMinutes ?? 1440),
    );
    res.json({ ok: true });
  });

  app.post('/api/torrents/:id/files/:fileIndex/priority', (req, res) => {
    const priority = String(req.body?.priority || 'normal') as FilePriority;
    if (!['skip', 'low', 'normal', 'high'].includes(priority)) {
      res.status(400).json({ error: 'Invalid file priority.' });
      return;
    }
    torrentEngine.setFilePriority(req.params.id, Number(req.params.fileIndex), priority);
    res.json({ ok: true });
  });

  app.post('/api/torrents/:id/trackers', (req, res) => {
    try {
      const url = typeof req.body?.url === 'string' ? req.body.url : '';
      torrentEngine.addTracker(req.params.id, url);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid tracker URL.' });
    }
  });

  app.post('/api/torrents/:id/public-trackers', async (req, res) => {
    try {
      const summary = await torrentEngine.addPublicTrackers(req.params.id);
      res.json({ ok: true, ...summary });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to add public trackers.' });
    }
  });

  app.post('/api/torrents/:id/speed-limit', (req, res) => {
    const downLimitKbps = Number(req.body?.downLimitKbps ?? 0);
    const upLimitKbps = Number(req.body?.upLimitKbps ?? 0);
    torrentEngine.setTorrentSpeedLimits(
      req.params.id,
      Number.isFinite(downLimitKbps) ? downLimitKbps : 0,
      Number.isFinite(upLimitKbps) ? upLimitKbps : 0,
    );
    res.json({ ok: true });
  });

  app.post('/api/torrents/:id/recheck', async (req, res) => {
    try {
      const summary = await torrentEngine.forceRecheck(req.params.id);
      res.json({ ok: true, ...summary });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to recheck torrent pieces.' });
    }
  });

  app.delete('/api/torrents/:id', (req, res) => {
    torrentEngine.removeTorrent(req.params.id, req.query.deleteFiles === 'true');
    res.json({ ok: true });
  });

  // --- Schedules API ---
  app.get('/api/schedules', (_req, res) => {
    res.json(db.listSchedules());
  });

  app.post('/api/schedules', (req, res) => {
    const body = req.body as Partial<ScheduleRule>;
    if (!body?.id || !body?.name || !body?.startTime || !body?.endTime) {
      res.status(400).json({ error: 'Incomplete schedule rule.' });
      return;
    }
    const rule: ScheduleRule = {
      id: String(body.id),
      name: String(body.name).slice(0, 80),
      enabled: Boolean(body.enabled),
      type: body.type === 'queue-window' ? 'queue-window' : 'bandwidth',
      startTime: String(body.startTime),
      endTime: String(body.endTime),
      days: Array.isArray(body.days) ? body.days.filter((d) => typeof d === 'number' && d >= 0 && d <= 6) : [0, 1, 2, 3, 4, 5, 6],
      maxDownloadKbps: Math.max(0, Number(body.maxDownloadKbps ?? 0)),
      maxUploadKbps: Math.max(0, Number(body.maxUploadKbps ?? 0)),
      action: body.action === 'pause-all' || body.action === 'resume-all' ? body.action : 'limit',
    };
    db.upsertSchedule(rule);
    scheduleBroadcast();
    res.json(rule);
  });

  app.delete('/api/schedules/:id', (req, res) => {
    db.deleteSchedule(req.params.id);
    scheduleBroadcast();
    res.json({ ok: true });
  });

  // --- Per-Site Login & Cookie Presets API ---
  app.get('/api/site-presets', (_req, res) => {
    res.json(db.listSitePresets());
  });

  app.post('/api/site-presets', (req, res) => {
    const body = req.body as Partial<SitePreset>;
    const domainPattern = typeof body?.domainPattern === 'string' ? body.domainPattern.trim().toLowerCase() : '';
    if (!domainPattern) {
      res.status(400).json({ error: 'Domain pattern is required (e.g. *.example.com).' });
      return;
    }
    const now = Date.now();
    const cleanHeaders: Record<string, string> = {};
    if (body.headers && typeof body.headers === 'object') {
      for (const [k, v] of Object.entries(body.headers)) {
        const cleanK = k.replace(/[\r\n\x00-\x1f\x7f]/g, '').trim();
        const cleanV = String(v).replace(/[\r\n\x00-\x1f\x7f]/g, '').trim();
        if (cleanK && cleanV) cleanHeaders[cleanK] = cleanV;
      }
    }
    const preset: SitePreset = {
      id: typeof body.id === 'string' && body.id.trim() ? body.id.trim() : `preset_${crypto.randomUUID().slice(0, 10)}`,
      domainPattern,
      label: typeof body.label === 'string' && body.label.trim() ? body.label.trim().slice(0, 80) : domainPattern,
      username: typeof body.username === 'string' ? body.username : '',
      password: typeof body.password === 'string' ? body.password : '',
      cookie: typeof body.cookie === 'string' ? body.cookie.replace(/[\r\n\x00-\x1f\x7f]/g, '').trim() : '',
      headers: cleanHeaders,
      maxConnections: Math.max(0, Math.min(32, Math.round(Number(body.maxConnections ?? 0) || 0))),
      speedLimitKbps: Math.max(0, Math.round(Number(body.speedLimitKbps ?? 0) || 0)),
      enabled: body.enabled !== false,
      createdAt: typeof body.createdAt === 'number' ? body.createdAt : now,
      updatedAt: now,
    };
    db.upsertSitePreset(preset);
    scheduleBroadcast();
    res.json(preset);
  });

  app.delete('/api/site-presets/:id', (req, res) => {
    db.deleteSitePreset(req.params.id);
    scheduleBroadcast();
    res.json({ ok: true });
  });

  // --- Smart Auto-Rules API ---
  const VALID_CATEGORIES = new Set<DownloadCategory>(['Programs', 'Videos', 'Audio', 'Documents', 'Compressed', 'Torrents', 'Other']);
  const VALID_CONVERT_FORMATS = new Set<MediaConvertFormat>(['mp3', 'm4a', 'wav', 'flac', 'mp4', 'webm']);
  const VALID_VIDEO_PRESETS = new Set<VideoPreset>(['original', '1080p', '720p', '480p']);

  app.get('/api/rules', (_req, res) => {
    res.json(db.listAutoRules());
  });

  app.post('/api/rules', (req, res) => {
    const body = req.body as Partial<AutoRule>;
    const pattern = typeof body?.pattern === 'string' ? body.pattern.trim() : '';
    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    if (!pattern || !name) {
      res.status(400).json({ error: 'Rule name and pattern are required.' });
      return;
    }
    const now = Date.now();
    const existing = body.id ? db.listAutoRules().find((r) => r.id === body.id) : undefined;
    const matchType =
      body.matchType === 'domain' || body.matchType === 'extension' || body.matchType === 'regex' || body.matchType === 'contains' || body.matchType === 'keyword'
        ? body.matchType
        : 'domain';
    const targetCategory = body.targetCategory && VALID_CATEGORIES.has(body.targetCategory) ? body.targetCategory : null;
    const autoConvertFormat =
      body.autoConvertFormat && VALID_CONVERT_FORMATS.has(body.autoConvertFormat) ? body.autoConvertFormat : null;
    const rule: AutoRule = {
      id: existing?.id ?? (typeof body.id === 'string' && body.id.trim() ? body.id.trim() : `rule_${crypto.randomUUID().slice(0, 10)}`),
      name: name.slice(0, 80),
      enabled: body.enabled !== false,
      matchType,
      pattern: pattern.slice(0, 240),
      targetCategory,
      destinationDir: typeof body.destinationDir === 'string' && body.destinationDir.trim() ? body.destinationDir.trim() : null,
      connections: Math.max(0, Math.min(32, Math.round(Number(body.connections ?? 0) || 0))),
      speedLimitKbps: Math.max(0, Math.round(Number(body.speedLimitKbps ?? 0) || 0)),
      priority: Math.max(1, Math.min(10, Math.round(Number(body.priority ?? 5) || 5))),
      startPaused: Boolean(body.startPaused),
      autoExtract: Boolean(body.autoExtract),
      autoConvertFormat,
      sortOrder: Math.max(0, Math.round(Number(body.sortOrder ?? existing?.sortOrder ?? db.listAutoRules().length) || 0)),
      matchCount: existing?.matchCount ?? 0,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    db.upsertAutoRule(rule);
    scheduleBroadcast();
    res.json(rule);
  });

  app.delete('/api/rules/:id', (req, res) => {
    db.deleteAutoRule(req.params.id);
    scheduleBroadcast();
    res.json({ ok: true });
  });

  app.post('/api/rules/test', (req, res) => {
    const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    const filename = typeof req.body?.filename === 'string' ? req.body.filename.trim() : '';
    if (!url && !filename) {
      res.status(400).json({ error: 'Provide a URL or filename to test.' });
      return;
    }
    const matched = matchAutoRule(url, filename, db.listAutoRules());
    res.json({ matched });
  });

  // --- Proxy & SOCKS5 API ---
  app.post('/api/proxy/test', async (req, res) => {
    try {
      const body = (req.body ?? {}) as Partial<ProxySettings>;
      const fallback = db.getSettings().proxy;
      const proxy: ProxySettings = {
        enabled: true,
        type: body.type === 'http' || body.type === 'https' || body.type === 'socks5' ? body.type : fallback?.type ?? 'socks5',
        host: typeof body.host === 'string' ? body.host.trim() : fallback?.host ?? '',
        port: Number(body.port ?? fallback?.port ?? 1080),
        username: typeof body.username === 'string' ? body.username : fallback?.username ?? '',
        password: typeof body.password === 'string' ? body.password : fallback?.password ?? '',
        bypassHosts: typeof body.bypassHosts === 'string' ? body.bypassHosts : fallback?.bypassHosts ?? 'localhost,127.0.0.1',
        applyToDirect: body.applyToDirect ?? fallback?.applyToDirect ?? true,
        applyToTorrents: body.applyToTorrents ?? fallback?.applyToTorrents ?? true,
        applyToRss: body.applyToRss ?? fallback?.applyToRss ?? true,
      };
      const result = await testProxyConnection(proxy);
      res.json(result);
    } catch (err) {
      res.status(400).json({ ok: false, latencyMs: 0, error: err instanceof Error ? err.message : 'Proxy test failed.' });
    }
  });

  // --- RSS Feeds Auto-Downloader API ---
  app.get('/api/rss', (_req, res) => {
    res.json(db.listRssFeeds());
  });

  app.post('/api/rss', async (req, res) => {
    try {
      const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
      if (!url) {
        res.status(400).json({ error: 'RSS feed URL is required.' });
        return;
      }
      const feed = await rssManager.addOrUpdateFeed({
        id: typeof req.body?.id === 'string' ? req.body.id : undefined,
        name: typeof req.body?.name === 'string' ? req.body.name : undefined,
        url,
        enabled: req.body?.enabled !== false,
        pollIntervalMinutes: typeof req.body?.pollIntervalMinutes === 'number' ? req.body.pollIntervalMinutes : undefined,
        includeFilter: typeof req.body?.includeFilter === 'string' ? req.body.includeFilter : '',
        excludeFilter: typeof req.body?.excludeFilter === 'string' ? req.body.excludeFilter : '',
        destinationDir: typeof req.body?.destinationDir === 'string' ? req.body.destinationDir : null,
        autoDownload: req.body?.autoDownload !== false,
        startPaused: Boolean(req.body?.startPaused),
      });
      res.json(feed);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not save RSS feed.' });
    }
  });

  app.delete('/api/rss/:id', (req, res) => {
    db.deleteRssFeed(req.params.id);
    scheduleBroadcast();
    res.json({ ok: true });
  });

  app.post('/api/rss/check-all', async (_req, res) => {
    const result = await rssManager.checkAll();
    res.json(result);
  });

  app.post('/api/rss/:id/check', async (req, res) => {
    const result = await rssManager.checkFeed(req.params.id);
    res.status(result.ok ? 200 : 400).json(result);
  });

  app.get('/api/rss/:id/items', (req, res) => {
    res.json(db.listRssItems(req.params.id, 100));
  });

  // --- Media Converter Queue API ---
  app.get('/api/converter/jobs', (_req, res) => {
    res.json(db.listConversionJobs(100));
  });

  app.post('/api/converter/jobs', (req, res) => {
    try {
      const sourceDownloadId = typeof req.body?.sourceDownloadId === 'string' ? req.body.sourceDownloadId.trim() : '';
      const rawFormat = req.body?.format;
      if (!sourceDownloadId || !VALID_CONVERT_FORMATS.has(rawFormat)) {
        res.status(400).json({ error: 'Valid source download and target format are required.' });
        return;
      }
      const videoPreset: VideoPreset =
        req.body?.videoPreset && VALID_VIDEO_PRESETS.has(req.body.videoPreset) ? req.body.videoPreset : 'original';
      const bitrateKbps = typeof req.body?.bitrateKbps === 'number' ? req.body.bitrateKbps : 192;
      const job = converterQueue.enqueueFromDownload(sourceDownloadId, rawFormat, { bitrateKbps, videoPreset });
      res.status(201).json(job);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to queue conversion.' });
    }
  });

  app.post('/api/converter/jobs/:id/cancel', (req, res) => {
    res.json({ ok: converterQueue.cancelJob(req.params.id) });
  });

  app.post('/api/converter/jobs/:id/retry', (req, res) => {
    res.json({ ok: converterQueue.retryJob(req.params.id) });
  });

  app.delete('/api/converter/jobs/:id', (req, res) => {
    converterQueue.deleteJob(req.params.id);
    res.json({ ok: true });
  });

  app.post('/api/converter/clear-completed', (_req, res) => {
    converterQueue.clearCompleted();
    res.json({ ok: true });
  });

  // --- Analytics & Transfer History API ---
  app.get('/api/analytics', (req, res) => {
    const days = Math.max(1, Math.min(90, Math.round(Number(req.query.days ?? 30) || 30)));
    res.json(db.getAnalyticsSummary(days));
  });

  app.get('/api/analytics/export', (req, res) => {
    const days = Math.max(1, Math.min(90, Math.round(Number(req.query.days ?? 30) || 30)));
    const summary = db.getAnalyticsSummary(days);
    const lines = [
      'date,download_bytes,upload_bytes,completed_count,peak_down_bps,peak_up_bps',
      ...summary.daily.map(
        (d) => `${d.dateKey},${d.downloadBytes},${d.uploadBytes},${d.completedCount},${Math.round(d.peakDownBps)},${Math.round(d.peakUpBps)}`,
      ),
    ];
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="rjsp-analytics-${days}d.csv"`);
    res.send(lines.join('\n'));
  });

  // --- History & Maintenance API ---
  app.delete('/api/history/:id', (req, res) => {
    db.deleteHistoryEntry(req.params.id);
    scheduleBroadcast();
    res.json({ ok: true });
  });

  app.delete('/api/history', (_req, res) => {
    db.clearHistory();
    scheduleBroadcast();
    res.json({ ok: true });
  });

  app.get('/api/storage/browse', (req, res) => {
    try {
      const settings = db.getSettings();
      const configuredRoots = [
        DATA_DIR,
        DEFAULT_DOWNLOADS_DIR,
        settings.defaultDownloadDir,
        settings.defaultTorrentDir,
        ...Object.values(settings.categoryFolderMap ?? {}),
      ].filter((r): r is string => Boolean(r && r.trim()));

      const requested = typeof req.query.dir === 'string' && req.query.dir.trim()
        ? req.query.dir.trim()
        : settings.defaultDownloadDir || DEFAULT_DOWNLOADS_DIR;

      const safeDir = assertAllowedStorageDir(requested, configuredRoots);
      const dlRootPath = path.resolve(settings.defaultDownloadDir || DEFAULT_DOWNLOADS_DIR);
      const torRootPath = path.resolve(settings.defaultTorrentDir || path.join(DEFAULT_DOWNLOADS_DIR, 'Torrents'));
      const autoCreatableDirs = new Set<string>([
        dlRootPath,
        torRootPath,
        DEFAULT_DOWNLOADS_DIR,
        path.join(dlRootPath, 'Videos'),
        path.join(dlRootPath, 'Audio'),
        path.join(dlRootPath, 'Documents'),
        path.join(dlRootPath, 'Programs'),
        path.join(dlRootPath, 'Compressed'),
        ...Object.values(settings.categoryFolderMap ?? {})
          .filter((d): d is string => Boolean(d && d.trim()))
          .map((d) => path.resolve(d.trim())),
      ]);
      if (!fs.existsSync(safeDir) && autoCreatableDirs.has(safeDir)) {
        fs.mkdirSync(safeDir, { recursive: true });
      }
      if (!fs.existsSync(safeDir)) {
        res.status(404).json({ error: 'Folder does not exist on disk.' });
        return;
      }
      const stat = fs.statSync(safeDir);
      if (!stat.isDirectory()) {
        res.status(400).json({ error: 'Selected path is not a folder.' });
        return;
      }

      const folders = fs
        .readdirSync(safeDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
        .sort((a, b) => a.name.localeCompare(b.name))
        .slice(0, 200)
        .map((entry) => ({
          name: entry.name,
          path: path.join(safeDir, entry.name),
        }));

      const rawParent = path.dirname(safeDir);
      let parentDir: string | null = null;
      if (rawParent && rawParent !== safeDir) {
        try {
          parentDir = assertAllowedStorageDir(rawParent, configuredRoots);
        } catch {
          parentDir = null;
        }
      }

      let freeBytes = 0;
      try {
        const fsStat = fs.statfsSync(safeDir);
        freeBytes = fsStat.bfree * fsStat.bsize;
      } catch {
        // Ignore statfs error
      }

      const dlRoot = path.resolve(settings.defaultDownloadDir || DEFAULT_DOWNLOADS_DIR);
      const torRoot = path.resolve(settings.defaultTorrentDir || path.join(DEFAULT_DOWNLOADS_DIR, 'Torrents'));
      const homeDir = path.resolve(os.homedir());
      const desktopDir = path.join(homeDir, 'Desktop');
      const systemDownloadsDir = path.join(homeDir, 'Downloads');

      const candidateRoots: Array<{ label: string; path: string }> = [
        { label: 'Default Downloads', path: dlRoot },
        { label: 'Torrents Folder', path: torRoot },
        { label: 'Videos', path: settings.categoryFolderMap?.Videos || path.join(dlRoot, 'Videos') },
        { label: 'Audio', path: settings.categoryFolderMap?.Audio || path.join(dlRoot, 'Audio') },
        { label: 'Documents', path: settings.categoryFolderMap?.Documents || path.join(dlRoot, 'Documents') },
        { label: 'Programs', path: settings.categoryFolderMap?.Programs || path.join(dlRoot, 'Programs') },
        { label: 'Compressed', path: settings.categoryFolderMap?.Compressed || path.join(dlRoot, 'Compressed') },
      ];
      if (fs.existsSync(systemDownloadsDir)) {
        candidateRoots.push({ label: 'User Downloads', path: systemDownloadsDir });
      }
      if (fs.existsSync(desktopDir)) {
        candidateRoots.push({ label: 'Desktop', path: desktopDir });
      }
      candidateRoots.push({ label: 'Home Folder', path: homeDir });

      const seenPaths = new Set<string>();
      const roots = candidateRoots.filter((item) => {
        const norm = path.resolve(item.path);
        if (seenPaths.has(norm)) return false;
        seenPaths.add(norm);
        return true;
      });

      res.json({
        currentDir: safeDir,
        parentDir,
        freeBytes,
        separator: path.sep,
        roots,
        folders,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to browse folder.' });
    }
  });

  app.post('/api/storage/mkdir', (req, res) => {
    try {
      const settings = db.getSettings();
      const configuredRoots = [
        DATA_DIR,
        DEFAULT_DOWNLOADS_DIR,
        settings.defaultDownloadDir,
        settings.defaultTorrentDir,
        ...Object.values(settings.categoryFolderMap ?? {}),
      ].filter((r): r is string => Boolean(r && r.trim()));

      const parentRaw = typeof req.body?.parentDir === 'string' ? req.body.parentDir.trim() : '';
      const nameRaw = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      if (!parentRaw || !nameRaw) {
        res.status(400).json({ error: 'Parent folder and new folder name are required.' });
        return;
      }
      const safeParent = assertAllowedStorageDir(parentRaw, configuredRoots);
      const targetPath = resolveSafeChildPath(safeParent, nameRaw);
      fs.mkdirSync(targetPath, { recursive: true });
      res.status(201).json({ ok: true, path: targetPath });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create folder.' });
    }
  });

  app.post('/api/storage/cleanup-temp', (_req, res) => {
    const tmpRoot = path.join(DEFAULT_DOWNLOADS_DIR, '.tmp');
    let removed = 0;
    if (fs.existsSync(tmpRoot)) {
      const activeIds = new Set(
        db.listDownloads()
          .filter((d) => d.status === 'downloading' || d.status === 'paused' || d.status === 'connecting' || d.status === 'queued')
          .map((d) => d.id),
      );
      for (const entry of fs.readdirSync(tmpRoot)) {
        if (!activeIds.has(entry)) {
          fs.rmSync(path.join(tmpRoot, entry), { recursive: true, force: true });
          removed++;
        }
      }
    }
    res.json({ ok: true, removedFolders: removed });
  });

  // --- Settings API ---
  app.put('/api/settings', (req, res) => {
    const patch = (req.body ?? {}) as Partial<AppSettings>;
    const saved = db.saveSettings(patch);
    directEngine.setEffectiveDownloadLimitKbps(saved.globalDownloadLimitKbps);
    torrentEngine.enforceQueue();
    if (saved.torrentWatchFolderEnabled) {
      void torrentEngine.scanWatchFolder();
    }
    scheduleBroadcast();
    res.json(saved);
  });

  app.get('/api/settings/export', (_req, res) => {
    const data = {
      exportedAt: new Date().toISOString(),
      version: APP_VERSION,
      settings: db.getSettings(),
      schedules: db.listSchedules(),
    };
    res.setHeader('Content-Disposition', 'attachment; filename="rjsp-settings-backup.json"');
    res.json(data);
  });

  app.post('/api/settings/import', (req, res) => {
    const payload = req.body as { settings?: Partial<AppSettings>; schedules?: ScheduleRule[] };
    if (!payload || typeof payload !== 'object' || !payload.settings) {
      res.status(400).json({ error: 'Invalid settings backup file.' });
      return;
    }
    const saved = db.saveSettings(payload.settings);
    if (Array.isArray(payload.schedules)) {
      for (const rule of payload.schedules) {
        if (rule.id && rule.name && rule.startTime && rule.endTime) {
          db.upsertSchedule(rule);
        }
      }
    }
    scheduleBroadcast();
    res.json({ ok: true, settings: saved });
  });

  app.get('/api/backup/export', (_req, res) => {
    const data = {
      schemaVersion: 1,
      appName: 'RJSP Download Manager',
      version: APP_VERSION,
      exportedAt: new Date().toISOString(),
      settings: db.getSettings(),
      autoRules: db.listAutoRules(),
      rssFeeds: db.listRssFeeds(),
      schedules: db.listSchedules(),
      sitePresets: db.listSitePresets(),
    };
    const dateStamp = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Disposition', `attachment; filename="rjsp-backup-${dateStamp}.json"`);
    res.setHeader('Cache-Control', 'no-store');
    res.json(data);
  });

  app.post('/api/backup/import', (req, res) => {
    const body = req.body as {
      backup?: {
        settings?: Partial<AppSettings>;
        autoRules?: Array<Partial<AutoRule>>;
        rssFeeds?: Array<Partial<RssFeed>>;
        schedules?: Array<Partial<ScheduleRule>>;
        sitePresets?: Array<Partial<SitePreset>>;
      };
      mode?: 'merge' | 'replace';
      include?: {
        settings?: boolean;
        autoRules?: boolean;
        rssFeeds?: boolean;
        schedules?: boolean;
        sitePresets?: boolean;
      };
    };

    const payload = body?.backup;
    if (!payload || typeof payload !== 'object') {
      res.status(400).json({ error: 'Invalid backup payload.' });
      return;
    }

    const mode = body.mode === 'replace' ? 'replace' : 'merge';
    const inc = {
      settings: body.include?.settings !== false,
      autoRules: body.include?.autoRules !== false,
      rssFeeds: body.include?.rssFeeds !== false,
      schedules: body.include?.schedules !== false,
      sitePresets: body.include?.sitePresets !== false,
    };

    const imported = {
      settings: false,
      autoRules: 0,
      rssFeeds: 0,
      schedules: 0,
      sitePresets: 0,
    };
    let skipped = 0;
    const now = Date.now();

    if (inc.settings && payload.settings && typeof payload.settings === 'object' && !Array.isArray(payload.settings)) {
      const saved = db.saveSettings(payload.settings);
      directEngine.setEffectiveDownloadLimitKbps(saved.globalDownloadLimitKbps);
      torrentEngine.enforceQueue();
      if (saved.torrentWatchFolderEnabled) {
        void torrentEngine.scanWatchFolder();
      }
      imported.settings = true;
    }

    if (inc.autoRules && Array.isArray(payload.autoRules)) {
      if (mode === 'replace') {
        for (const existing of db.listAutoRules()) db.deleteAutoRule(existing.id);
      }
      for (const raw of payload.autoRules) {
        if (!raw || typeof raw.name !== 'string' || !raw.name.trim() || typeof raw.pattern !== 'string' || !raw.pattern.trim()) {
          skipped++;
          continue;
        }
        const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `rule_${now}_${Math.random().toString(36).slice(2, 7)}`;
        db.upsertAutoRule({
          id,
          name: raw.name.trim(),
          enabled: raw.enabled !== false,
          matchType: (['domain', 'extension', 'regex', 'keyword', 'contains'] as const).includes(raw.matchType as AutoRule['matchType'])
            ? (raw.matchType as AutoRule['matchType'])
            : 'domain',
          pattern: raw.pattern.trim(),
          targetCategory: raw.targetCategory ?? null,
          destinationDir: raw.destinationDir ?? null,
          connections: Math.max(0, Math.min(32, Math.round(Number(raw.connections) || 0))),
          speedLimitKbps: Math.max(0, Math.round(Number(raw.speedLimitKbps) || 0)),
          priority: Math.max(0, Math.min(10, Math.round(Number(raw.priority) || 5))),
          autoExtract: Boolean(raw.autoExtract),
          autoConvertFormat: raw.autoConvertFormat ?? null,
          startPaused: Boolean(raw.startPaused),
          matchCount: Math.max(0, Math.round(Number(raw.matchCount) || 0)),
          sortOrder: Math.max(0, Math.round(Number(raw.sortOrder ?? imported.autoRules) || 0)),
          createdAt: Number(raw.createdAt) || now,
          updatedAt: now,
        });
        imported.autoRules++;
      }
    }

    if (inc.rssFeeds && Array.isArray(payload.rssFeeds)) {
      if (mode === 'replace') {
        for (const existing of db.listRssFeeds()) db.deleteRssFeed(existing.id);
      }
      for (const raw of payload.rssFeeds) {
        const feedUrl = typeof raw?.url === 'string' ? raw.url.trim() : '';
        let validUrl = false;
        try {
          const u = new URL(feedUrl);
          validUrl = u.protocol === 'http:' || u.protocol === 'https:';
        } catch {
          validUrl = false;
        }
        if (!validUrl) {
          skipped++;
          continue;
        }
        const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `rss_${now}_${Math.random().toString(36).slice(2, 7)}`;
        db.upsertRssFeed({
          id,
          name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : feedUrl,
          url: feedUrl,
          enabled: raw.enabled !== false,
          pollIntervalMinutes: Math.max(5, Math.min(1440, Math.round(Number(raw.pollIntervalMinutes) || 30))),
          includeFilter: typeof raw.includeFilter === 'string' ? raw.includeFilter : '',
          excludeFilter: typeof raw.excludeFilter === 'string' ? raw.excludeFilter : '',
          destinationDir: raw.destinationDir ?? null,
          autoDownload: raw.autoDownload !== false,
          startPaused: Boolean(raw.startPaused),
          lastCheckedAt: null,
          lastStatus: 'Imported',
          lastError: null,
          matchedCount: 0,
          createdAt: Number(raw.createdAt) || now,
          updatedAt: now,
        });
        imported.rssFeeds++;
      }
    }

    if (inc.schedules && Array.isArray(payload.schedules)) {
      if (mode === 'replace') {
        for (const existing of db.listSchedules()) db.deleteSchedule(existing.id);
      }
      for (const raw of payload.schedules) {
        if (!raw || typeof raw.name !== 'string' || !raw.name.trim() || !raw.startTime || !raw.endTime) {
          skipped++;
          continue;
        }
        const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `sched_${now}_${Math.random().toString(36).slice(2, 7)}`;
        db.upsertSchedule({
          id,
          name: raw.name.trim(),
          enabled: raw.enabled !== false,
          type: raw.type === 'queue-window' ? 'queue-window' : 'bandwidth',
          startTime: String(raw.startTime),
          endTime: String(raw.endTime),
          days: Array.isArray(raw.days) ? raw.days.map(Number).filter((d) => d >= 0 && d <= 6) : [0, 1, 2, 3, 4, 5, 6],
          maxDownloadKbps: Math.max(0, Math.round(Number(raw.maxDownloadKbps) || 0)),
          maxUploadKbps: Math.max(0, Math.round(Number(raw.maxUploadKbps) || 0)),
          action: raw.action === 'pause-all' || raw.action === 'resume-all' ? raw.action : 'limit',
        });
        imported.schedules++;
      }
    }

    if (inc.sitePresets && Array.isArray(payload.sitePresets)) {
      if (mode === 'replace') {
        for (const existing of db.listSitePresets()) db.deleteSitePreset(existing.id);
      }
      for (const raw of payload.sitePresets) {
        if (!raw || typeof raw.domainPattern !== 'string' || !raw.domainPattern.trim()) {
          skipped++;
          continue;
        }
        const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `preset_${now}_${Math.random().toString(36).slice(2, 7)}`;
        db.upsertSitePreset({
          id,
          label: typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim() : raw.domainPattern.trim(),
          domainPattern: raw.domainPattern.trim(),
          username: typeof raw.username === 'string' ? raw.username : '',
          password: typeof raw.password === 'string' ? raw.password : '',
          cookie: typeof raw.cookie === 'string' ? raw.cookie : '',
          headers: raw.headers && typeof raw.headers === 'object' && !Array.isArray(raw.headers) ? raw.headers : {},
          maxConnections: Math.max(0, Math.min(32, Math.round(Number(raw.maxConnections) || 0))),
          speedLimitKbps: Math.max(0, Math.round(Number(raw.speedLimitKbps) || 0)),
          enabled: raw.enabled !== false,
          createdAt: Number(raw.createdAt) || now,
          updatedAt: now,
        });
        imported.sitePresets++;
      }
    }

    scheduleBroadcast();
    res.json({ ok: true, imported, skipped });
  });

  // --- Windows Build Kit & Installer API ---
  app.get('/api/buildkit/info', async (_req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      if (isBuildKitStale() && !IS_ELECTRON) {
        try {
          await regenerateBuildKit(true);
        } catch (err) {
          console.warn('Build Kit refresh failed on /info, serving existing archive:', err instanceof Error ? err.message : err);
        }
      }
      const { meta } = getBuildKitPaths();
      res.json(meta);
    } catch {
      res.status(500).json({ error: 'Failed to read Build Kit information.' });
    }
  });

  app.get('/api/buildkit/download', async (_req, res) => {
    try {
      if (isBuildKitStale() && !IS_ELECTRON) {
        try {
          await regenerateBuildKit(true);
        } catch (err) {
          console.warn('Build Kit refresh failed on /download, serving existing archive:', err instanceof Error ? err.message : err);
        }
      }
      const { meta, zipPath } = getBuildKitPaths();
      if (!isValidZipFile(zipPath)) {
        res.status(404).json({ error: 'Build Kit .zip not yet generated. Please click Refresh Kit.' });
        return;
      }
      const stat = fs.statSync(zipPath);
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Length', stat.size);
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Disposition', `attachment; filename="${meta.fileName}"`);
      const stream = fs.createReadStream(zipPath);
      stream.pipe(res);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to stream Build Kit.' });
    }
  });

  app.get('/api/buildkit/base64', async (_req, res) => {
    try {
      if (isBuildKitStale() && !IS_ELECTRON) {
        try {
          await regenerateBuildKit(true);
        } catch (err) {
          console.warn('Build Kit refresh failed on /base64, serving existing archive:', err instanceof Error ? err.message : err);
        }
      }
      const { meta, zipPath } = getBuildKitPaths();
      if (!isValidZipFile(zipPath)) {
        res.status(404).json({ error: 'Build Kit .zip not yet generated.' });
        return;
      }
      const buffer = fs.readFileSync(zipPath);
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.json({
        ok: true,
        version: meta.version,
        fileName: meta.fileName,
        fileSizeBytes: buffer.length,
        fileSizeFormatted: `${(buffer.length / (1024 * 1024)).toFixed(1)} MB`,
        sha256: meta.sha256,
        dataBase64: buffer.toString('base64'),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to encode Build Kit.' });
    }
  });

  app.post('/api/buildkit/generate', async (_req, res) => {
    try {
      const metadata = await regenerateBuildKit(true);
      res.json({ ok: true, metadata });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to generate Build Kit.' });
    }
  });

  // Frontend serving (Vite dev middleware vs production dist/)
  let viteServer: { close: () => Promise<void> } | null = null;
  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    viteServer = vite;
    app.use(vite.middlewares);
  } else {
    const distDir = path.join(APP_ROOT, 'dist');
    const distIndex = path.join(distDir, 'index.html');
    app.use(express.static(distDir, { maxAge: '1h' }));
    app.get(/^(?!\/api\/).*/, (_req, res) => {
      if (!fs.existsSync(distIndex)) {
        res.status(500).type('html').send(`<!doctype html><html><body style="background:#17191d;color:#f3f4f6;font-family:Segoe UI,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0"><div style="max-width:460px;padding:24px;border:1px solid #343a43;border-radius:12px;background:#202329"><h2 style="margin:0 0 8px;font-size:15px">Missing UI bundle</h2><p style="margin:0;font-size:13px;color:#9ca3af">Could not find <code>${distIndex}</code>. Run <code>npm run build</code> or rebuild the Windows package.</p></div></body></html>`);
        return;
      }
      res.sendFile(distIndex);
    });
  }

  const server = http.createServer(app);
  let shuttingDown = false;

  const stopServices = () => {
    clearInterval(analyticsTimer);
    if (broadcastTimer) {
      clearTimeout(broadcastTimer);
      broadcastTimer = null;
    }
    for (const timer of sseKeepAlives) {
      clearInterval(timer);
    }
    sseKeepAlives.clear();
    for (const clientRes of sseClients) {
      try {
        clientRes.end();
      } catch {
        // ignore closed stream
      }
    }
    sseClients.clear();
    rssManager.stop();
    scheduler.stop();
    converterQueue.shutdown();
    directEngine.shutdown();
    torrentEngine.shutdown();
    try {
      db.close();
    } catch {
      // ignore if already closed
    }
  };

  const cleanShutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    stopServices();
    if (viteServer) {
      void viteServer.close().catch(() => {});
    }
    const forceExit = setTimeout(() => process.exit(0), 400);
    forceExit.unref();
    try {
      server.close(() => {
        clearTimeout(forceExit);
        process.exit(0);
      });
      server.closeAllConnections?.();
    } catch {
      process.exit(0);
    }
  };

  process.on('SIGINT', cleanShutdown);
  process.on('SIGTERM', cleanShutdown);

  const maxListenRetries = 8;
  await new Promise<void>((resolve, reject) => {
    let attempts = 0;

    const onError = (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE' && attempts < maxListenRetries && !shuttingDown) {
        attempts += 1;
        console.warn(`Port ${PORT} is busy, retrying bind (${attempts}/${maxListenRetries})...`);
        setTimeout(() => {
          if (!shuttingDown) {
            server.listen(PORT, BIND_HOST);
          }
        }, 350);
        return;
      }
      server.off('listening', onListening);
      reject(err);
    };

    const onListening = () => {
      server.off('error', onError);
      server.on('error', (err) => {
        console.error('HTTP server error:', err);
      });
      console.log(`RJSP Download Manager v${APP_VERSION} server listening on http://${BIND_HOST === '0.0.0.0' ? 'localhost' : BIND_HOST}:${PORT} (${IS_ELECTRON ? 'electron-native' : 'web-preview'})`);
      db.addActivityLog({
        level: 'info',
        source: 'system',
        message: `Engine started (v${APP_VERSION}, ${IS_ELECTRON ? 'desktop' : 'web'})`,
      });
      if (!IS_ELECTRON && isBuildKitStale()) {
        void regenerateBuildKit(true).catch((err) => {
          console.warn('Auto Build Kit refresh deferred:', err instanceof Error ? err.message : err);
        });
      }
      resolve();
    };

    server.on('error', onError);
    server.once('listening', onListening);
    server.listen(PORT, BIND_HOST);
  }).catch((err) => {
    console.error(`Failed to bind server on ${BIND_HOST}:${PORT}:`, err instanceof Error ? err.message : err);
    stopServices();
    if (viteServer) {
      void viteServer.close().catch(() => {});
    }
    process.exit(1);
  });
}

void startServer();

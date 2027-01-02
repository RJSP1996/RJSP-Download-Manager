import type {
  ActivityLogEntry,
  ActivityLogLevel,
  ActivityLogSource,
  AnalyticsSummary,
  AppSettings,
  AppSnapshot,
  AutoRule,
  BackupImportResult,
  BackupPayload,
  ConversionJob,
  DownloadItem,
  FileConflictPolicy,
  FilePriority,
  MediaConvertFormat,
  ProbeResult,
  ProxySettings,
  RssFeed,
  RssFeedItem,
  ScheduleRule,
  SitePreset,
  StorageBrowseResult,
  TorrentItem,
  VideoPreset,
  YouTubeFormat,
  YouTubePlaylistInfo,
} from '../shared/types';

async function requestJson<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options?.headers ?? {}) },
    ...options,
  });
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body?.error) msg = body.error;
    } catch {
      // Fallback to status text
    }
    throw new Error(msg);
  }
  return (await res.json()) as T;
}

export const api = {
  getSnapshot: () => requestJson<AppSnapshot>('/api/snapshot'),

  probeUrl: (url: string, customHeaders?: Record<string, string> | null, youtubeFormat?: YouTubeFormat) =>
    requestJson<ProbeResult>('/api/downloads/probe', {
      method: 'POST',
      body: JSON.stringify({ url, customHeaders, youtubeFormat }),
    }),

  probeYouTubePlaylist: (url: string) =>
    requestJson<YouTubePlaylistInfo>('/api/youtube/playlist/probe', {
      method: 'POST',
      body: JSON.stringify({ url }),
    }),

  grabLinks: (payload: { sourceUrl?: string; text?: string }) =>
    requestJson<{ links: Array<{ url: string; filename: string; protocol: string; category: string }> }>('/api/downloads/grab-links', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  addBatchDownloads: (payload: {
    urls: string[];
    destinationDir?: string | null;
    connections?: number;
    startImmediately?: boolean;
    speedLimitKbps?: number;
    customHeaders?: Record<string, string> | null;
    conflictPolicy?: FileConflictPolicy | null;
  }) =>
    requestJson<{ ok: boolean; addedCount: number; errors: string[] }>('/api/downloads/batch', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  addDownload: (payload: {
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
  }) =>
    requestJson<DownloadItem>('/api/downloads', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getDownloadFileUrl: (id: string, inline = false) =>
    `/api/downloads/${encodeURIComponent(id)}/file${inline ? '?inline=1' : ''}`,

  extractDownloadArchive: (id: string) =>
    requestJson<{ ok: true; targetDir: string; extractedFiles: number; extractedBytes: number }>(
      `/api/downloads/${encodeURIComponent(id)}/extract`,
      { method: 'POST' },
    ),

  convertDownloadMedia: (id: string, payload: { format: MediaConvertFormat; bitrateKbps?: number }) =>
    requestJson<{ ok: true; outputFilename: string; format: MediaConvertFormat }>(
      `/api/downloads/${encodeURIComponent(id)}/convert`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  reorderDownload: (id: string, target: 'up' | 'down' | number) =>
    requestJson<{ ok: true; changed: boolean }>(`/api/downloads/${encodeURIComponent(id)}/priority`, {
      method: 'POST',
      body: JSON.stringify(typeof target === 'number' ? { targetPosition: target } : { direction: target }),
    }),

  setDownloadSpeedLimit: (id: string, speedLimitKbps: number) =>
    requestJson<{ ok: true }>(`/api/downloads/${encodeURIComponent(id)}/speed-limit`, {
      method: 'POST',
      body: JSON.stringify({ speedLimitKbps }),
    }),

  pauseDownload: (id: string) => requestJson<{ ok: true }>(`/api/downloads/${encodeURIComponent(id)}/pause`, { method: 'POST' }),
  resumeDownload: (id: string) => requestJson<{ ok: true }>(`/api/downloads/${encodeURIComponent(id)}/resume`, { method: 'POST' }),
  cancelDownload: (id: string) => requestJson<{ ok: true }>(`/api/downloads/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
  restartDownload: (id: string) => requestJson<{ ok: true }>(`/api/downloads/${encodeURIComponent(id)}/restart`, { method: 'POST' }),
  removeDownload: (id: string, deleteFile: boolean) =>
    requestJson<{ ok: true }>(`/api/downloads/${encodeURIComponent(id)}?deleteFile=${deleteFile}`, { method: 'DELETE' }),

  bulkDownloads: (ids: string[], action: 'pause' | 'resume' | 'cancel' | 'restart' | 'remove', deleteFile = false) =>
    requestJson<{ ok: true; count: number }>('/api/downloads/bulk', {
      method: 'POST',
      body: JSON.stringify({ ids, action, deleteFile }),
    }),

  batchRenameDownloads: (payload: {
    items: Array<{ id: string; filename: string }>;
    organizeByCategory?: boolean;
  }) =>
    requestJson<{ ok: true; updated: number; skipped: number; errors: string[] }>('/api/downloads/batch-rename', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  verifyDownload: (id: string) =>
    requestJson<{
      ok: boolean;
      algorithm: 'sha256' | 'md5';
      expected: string | null;
      actual: string;
      sidecarUsed: string | null;
      message: string;
    }>(`/api/downloads/${encodeURIComponent(id)}/verify`, { method: 'POST' }),

  listActivityLogs: (opts?: { level?: ActivityLogLevel; source?: ActivityLogSource; q?: string; limit?: number }) => {
    const params = new URLSearchParams();
    if (opts?.level) params.set('level', opts.level);
    if (opts?.source) params.set('source', opts.source);
    if (opts?.q?.trim()) params.set('q', opts.q.trim());
    if (opts?.limit) params.set('limit', String(opts.limit));
    const qs = params.toString();
    return requestJson<ActivityLogEntry[]>(`/api/logs${qs ? `?${qs}` : ''}`);
  },

  clearActivityLogs: () => requestJson<{ ok: true }>('/api/logs', { method: 'DELETE' }),

  pauseAll: () => requestJson<{ ok: true }>('/api/downloads/pause-all', { method: 'POST' }),
  resumeAll: () => requestJson<{ ok: true }>('/api/downloads/resume-all', { method: 'POST' }),

  addMagnet: (
    magnetUri: string,
    opts?: { sequential?: boolean; ratioLimit?: number; seedTimeLimitMinutes?: number; saveDir?: string | null },
  ) =>
    requestJson<TorrentItem>('/api/torrents/magnet', {
      method: 'POST',
      body: JSON.stringify({ magnetUri, ...opts }),
    }),

  dismissSavePrompt: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/prompts/${encodeURIComponent(id)}/dismiss`, {
      method: 'POST',
    }),

  uploadTorrent: (
    contentBase64: string,
    opts?: { sequential?: boolean; ratioLimit?: number; seedTimeLimitMinutes?: number; saveDir?: string | null },
  ) =>
    requestJson<TorrentItem>('/api/torrents/upload', {
      method: 'POST',
      body: JSON.stringify({ contentBase64, ...opts }),
    }),

  createTorrent: (payload: {
    name?: string;
    sourcePath?: string;
    uploadedFiles?: Array<{ relativePath: string; contentBase64: string }>;
    trackers?: string[];
    pieceLengthKb?: number;
    comment?: string;
    isPrivate?: boolean;
  }) =>
    requestJson<{ torrent: TorrentItem; torrentFileName: string; magnetUri: string }>('/api/torrents/create', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getTorrentFileUrl: (id: string) => `/api/torrents/${encodeURIComponent(id)}/torrent-file`,

  pauseTorrent: (id: string) => requestJson<{ ok: true }>(`/api/torrents/${encodeURIComponent(id)}/pause`, { method: 'POST' }),
  resumeTorrent: (id: string) => requestJson<{ ok: true }>(`/api/torrents/${encodeURIComponent(id)}/resume`, { method: 'POST' }),
  announceTorrent: (id: string) => requestJson<{ ok: true }>(`/api/torrents/${encodeURIComponent(id)}/announce`, { method: 'POST' }),
  setTorrentSequential: (id: string, sequential: boolean) =>
    requestJson<{ ok: true }>(`/api/torrents/${encodeURIComponent(id)}/sequential`, {
      method: 'POST',
      body: JSON.stringify({ sequential }),
    }),
  setTorrentSeeding: (id: string, ratioLimit: number, seedTimeLimitMinutes: number) =>
    requestJson<{ ok: true }>(`/api/torrents/${encodeURIComponent(id)}/seeding`, {
      method: 'POST',
      body: JSON.stringify({ ratioLimit, seedTimeLimitMinutes }),
    }),
  setTorrentFilePriority: (id: string, fileIndex: number, priority: FilePriority) =>
    requestJson<{ ok: true }>(`/api/torrents/${encodeURIComponent(id)}/files/${fileIndex}/priority`, {
      method: 'POST',
      body: JSON.stringify({ priority }),
    }),
  addTorrentTracker: (id: string, url: string) =>
    requestJson<{ ok: true }>(`/api/torrents/${encodeURIComponent(id)}/trackers`, {
      method: 'POST',
      body: JSON.stringify({ url }),
    }),
  addPublicTrackers: (id: string) =>
    requestJson<{ ok: true; added: number; total: number }>(`/api/torrents/${encodeURIComponent(id)}/public-trackers`, {
      method: 'POST',
    }),
  setTorrentSpeedLimit: (id: string, downLimitKbps: number, upLimitKbps: number) =>
    requestJson<{ ok: true }>(`/api/torrents/${encodeURIComponent(id)}/speed-limit`, {
      method: 'POST',
      body: JSON.stringify({ downLimitKbps, upLimitKbps }),
    }),
  recheckTorrent: (id: string) =>
    requestJson<{ ok: true; verifiedPieces: number; totalPieces: number; downloadedBytes: number }>(
      `/api/torrents/${encodeURIComponent(id)}/recheck`,
      { method: 'POST' },
    ),
  removeTorrent: (id: string, deleteFiles: boolean) =>
    requestJson<{ ok: true }>(`/api/torrents/${encodeURIComponent(id)}?deleteFiles=${deleteFiles}`, { method: 'DELETE' }),

  saveSchedule: (rule: ScheduleRule) =>
    requestJson<ScheduleRule>('/api/schedules', {
      method: 'POST',
      body: JSON.stringify(rule),
    }),
  deleteSchedule: (id: string) =>
    requestJson<{ ok: true }>(`/api/schedules/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  listSitePresets: () => requestJson<SitePreset[]>('/api/site-presets'),
  saveSitePreset: (preset: Partial<SitePreset> & { domainPattern: string }) =>
    requestJson<SitePreset>('/api/site-presets', {
      method: 'POST',
      body: JSON.stringify(preset),
    }),
  deleteSitePreset: (id: string) =>
    requestJson<{ ok: true }>(`/api/site-presets/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  listAutoRules: () => requestJson<AutoRule[]>('/api/rules'),
  saveAutoRule: (rule: Partial<AutoRule> & { name: string; pattern: string }) =>
    requestJson<AutoRule>('/api/rules', {
      method: 'POST',
      body: JSON.stringify(rule),
    }),
  deleteAutoRule: (id: string) =>
    requestJson<{ ok: true }>(`/api/rules/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  testAutoRule: (url: string, filename: string) =>
    requestJson<{ matched: AutoRule | null }>('/api/rules/test', {
      method: 'POST',
      body: JSON.stringify({ url, filename }),
    }),

  testProxy: (proxy: Partial<ProxySettings>) =>
    requestJson<{ ok: boolean; latencyMs: number; error?: string }>('/api/proxy/test', {
      method: 'POST',
      body: JSON.stringify(proxy),
    }),

  listRssFeeds: () => requestJson<RssFeed[]>('/api/rss'),
  saveRssFeed: (feed: Partial<RssFeed> & { url: string }) =>
    requestJson<RssFeed>('/api/rss', {
      method: 'POST',
      body: JSON.stringify(feed),
    }),
  deleteRssFeed: (id: string) =>
    requestJson<{ ok: true }>(`/api/rss/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  checkRssFeed: (id: string) =>
    requestJson<{ ok: boolean; matched: number; totalItems: number; error?: string }>(
      `/api/rss/${encodeURIComponent(id)}/check`,
      { method: 'POST' },
    ),
  checkAllRssFeeds: () =>
    requestJson<{ checked: number; matched: number }>('/api/rss/check-all', { method: 'POST' }),
  listRssItems: (feedId: string) =>
    requestJson<RssFeedItem[]>(`/api/rss/${encodeURIComponent(feedId)}/items`),

  listConversionJobs: () => requestJson<ConversionJob[]>('/api/converter/jobs'),
  enqueueConversion: (payload: {
    sourceDownloadId: string;
    format: MediaConvertFormat;
    bitrateKbps?: number;
    videoPreset?: VideoPreset;
  }) =>
    requestJson<ConversionJob>('/api/converter/jobs', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  cancelConversion: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/converter/jobs/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),
  retryConversion: (id: string) =>
    requestJson<{ ok: boolean }>(`/api/converter/jobs/${encodeURIComponent(id)}/retry`, { method: 'POST' }),
  deleteConversion: (id: string) =>
    requestJson<{ ok: true }>(`/api/converter/jobs/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  clearCompletedConversions: () =>
    requestJson<{ ok: true }>('/api/converter/clear-completed', { method: 'POST' }),

  getAnalytics: (days = 30) =>
    requestJson<AnalyticsSummary>(`/api/analytics?days=${encodeURIComponent(days)}`),
  getAnalyticsExportUrl: (days = 30) => `/api/analytics/export?days=${encodeURIComponent(days)}`,

  deleteHistoryEntry: (id: string) =>
    requestJson<{ ok: true }>(`/api/history/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  clearHistory: () => requestJson<{ ok: true }>('/api/history', { method: 'DELETE' }),
  browseStorage: (dir?: string) =>
    requestJson<StorageBrowseResult>(`/api/storage/browse${dir ? `?dir=${encodeURIComponent(dir)}` : ''}`),
  createFolder: (parentDir: string, name: string) =>
    requestJson<{ ok: true; path: string }>('/api/storage/mkdir', {
      method: 'POST',
      body: JSON.stringify({ parentDir, name }),
    }),
  cleanupTemp: () => requestJson<{ ok: true; removedFolders: number }>('/api/storage/cleanup-temp', { method: 'POST' }),

  saveSettings: (patch: Partial<AppSettings>) =>
    requestJson<AppSettings>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  exportSettingsUrl: '/api/settings/export',
  importSettings: (payload: unknown) =>
    requestJson<{ ok: true; settings: AppSettings }>('/api/settings/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  exportBackup: () => requestJson<BackupPayload>('/api/backup/export'),
  importBackup: (payload: {
    backup: BackupPayload;
    mode: 'merge' | 'replace';
    include: {
      settings: boolean;
      autoRules: boolean;
      rssFeeds: boolean;
      schedules: boolean;
      sitePresets: boolean;
    };
  }) =>
    requestJson<BackupImportResult>('/api/backup/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getBuildKitInfo: () =>
    requestJson<{
      appName: string;
      author: string;
      version: string;
      fileName: string;
      fileSizeBytes: number;
      fileSizeFormatted: string;
      sha256?: string;
      downloadUrl: string;
      staticUrl: string;
      instructions?: string[];
      exists?: boolean;
    }>('/api/buildkit/info'),

  rebuildBuildKit: () =>
    requestJson<{ ok: true; metadata?: unknown }>('/api/buildkit/generate', { method: 'POST' }),
};

function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function isValidZipBytes(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 100_000 &&
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    bytes[2] === 0x03 &&
    bytes[3] === 0x04
  );
}

function decodeBase64ToBytes(base64: string): Uint8Array {
  const cleaned = base64.replace(/\s+/g, '');
  const binaryString = atob(cleaned);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes;
}

export async function downloadBuildKitZip(
  onProgress?: (progressPct: number, receivedBytes: number, totalBytes: number) => void,
): Promise<{ ok: boolean; size: number; fileName: string; version: string }> {
  const cacheBust = Date.now();
  let expectedFileName = 'rjsp-download-manager-windows-buildkit.zip';
  let expectedVersion = '';
  let expectedSize = 0;

  try {
    const infoRes = await fetch(`/api/buildkit/info?t=${cacheBust}`, {
      cache: 'no-store',
      credentials: 'same-origin',
    });
    if (infoRes.ok && (infoRes.headers.get('content-type') || '').includes('application/json')) {
      const info = (await infoRes.json()) as {
        fileName?: string;
        version?: string;
        fileSizeBytes?: number;
      };
      if (info.fileName) expectedFileName = info.fileName;
      if (info.version) expectedVersion = info.version;
      if (typeof info.fileSizeBytes === 'number' && info.fileSizeBytes > 0) {
        expectedSize = info.fileSizeBytes;
      }
    }
  } catch {
    // Continue to download attempts
  }

  // Attempt 1: Stream binary zip directly from /api/buildkit/download
  try {
    const res = await fetch(`/api/buildkit/download?t=${cacheBust}`, {
      cache: 'no-store',
      credentials: 'same-origin',
      headers: { 'Cache-Control': 'no-cache' },
    });

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const isHtmlOrJson = contentType.includes('text/html') || contentType.includes('application/json');

    if (res.ok && !res.redirected && !isHtmlOrJson) {
      const contentLength = Number(res.headers.get('content-length') || String(expectedSize || 0));
      let bytes: Uint8Array;

      if (res.body && typeof ReadableStream !== 'undefined' && contentLength > 0) {
        const reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
        let received = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            chunks.push(value);
            received += value.length;
            const pct = Math.min(100, Math.round((received / contentLength) * 100));
            onProgress?.(pct, received, contentLength);
          }
        }
        bytes = new Uint8Array(received);
        let offset = 0;
        for (const chunk of chunks) {
          bytes.set(chunk, offset);
          offset += chunk.length;
        }
      } else {
        const buf = await res.arrayBuffer();
        bytes = new Uint8Array(buf);
      }

      const sizeMatches = expectedSize === 0 || bytes.length === expectedSize;
      if (isValidZipBytes(bytes) && sizeMatches) {
        const blob = new Blob([bytes as BlobPart], { type: 'application/zip' });
        triggerBlobDownload(blob, expectedFileName);
        return { ok: true, size: bytes.length, fileName: expectedFileName, version: expectedVersion };
      }
    }
  } catch {
    // Fall back to base64 JSON endpoint below
  }

  // Attempt 2: JSON Base64 endpoint (bypasses proxy attachment/redirect issues)
  const base64Res = await fetch(`/api/buildkit/base64?t=${cacheBust}`, {
    cache: 'no-store',
    credentials: 'same-origin',
    headers: { 'Cache-Control': 'no-cache' },
  });
  if (!base64Res.ok) {
    throw new Error('Failed to retrieve Windows Build Kit package from server.');
  }
  const base64ContentType = (base64Res.headers.get('content-type') || '').toLowerCase();
  if (!base64ContentType.includes('application/json')) {
    throw new Error('Unexpected proxy response while downloading Windows Build Kit. Please reload and try again.');
  }

  const data = (await base64Res.json()) as {
    ok: boolean;
    version?: string;
    dataBase64: string;
    fileName: string;
    fileSizeBytes: number;
  };
  if (!data?.dataBase64) {
    throw new Error('Build Kit archive data was empty.');
  }

  const decodedBytes = decodeBase64ToBytes(data.dataBase64);
  if (!isValidZipBytes(decodedBytes)) {
    throw new Error('Downloaded Build Kit archive failed ZIP integrity verification.');
  }
  if (typeof data.fileSizeBytes === 'number' && data.fileSizeBytes > 0 && decodedBytes.length !== data.fileSizeBytes) {
    throw new Error('Downloaded Build Kit size mismatch. Please try again.');
  }

  onProgress?.(100, decodedBytes.length, decodedBytes.length);
  const fileName = data.fileName || expectedFileName;
  const version = data.version || expectedVersion;
  const finalBlob = new Blob([decodedBytes as BlobPart], { type: 'application/zip' });
  triggerBlobDownload(finalBlob, fileName);

  return { ok: true, size: decodedBytes.length, fileName, version };
}



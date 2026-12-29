import type {
  AppSettings,
  AppSnapshot,
  DownloadItem,
  FilePriority,
  ProbeResult,
  ScheduleRule,
  TorrentItem,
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

  probeUrl: (url: string) =>
    requestJson<ProbeResult>('/api/downloads/probe', {
      method: 'POST',
      body: JSON.stringify({ url }),
    }),

  addDownload: (payload: {
    url: string;
    filename?: string;
    connections?: number;
    checksumExpected?: string;
    scheduledAt?: number | null;
    startImmediately?: boolean;
    priority?: number;
  }) =>
    requestJson<DownloadItem>('/api/downloads', {
      method: 'POST',
      body: JSON.stringify(payload),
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

  pauseAll: () => requestJson<{ ok: true }>('/api/downloads/pause-all', { method: 'POST' }),
  resumeAll: () => requestJson<{ ok: true }>('/api/downloads/resume-all', { method: 'POST' }),

  addMagnet: (magnetUri: string, opts?: { sequential?: boolean; ratioLimit?: number; seedTimeLimitMinutes?: number }) =>
    requestJson<TorrentItem>('/api/torrents/magnet', {
      method: 'POST',
      body: JSON.stringify({ magnetUri, ...opts }),
    }),

  uploadTorrent: (contentBase64: string, opts?: { sequential?: boolean; ratioLimit?: number; seedTimeLimitMinutes?: number }) =>
    requestJson<TorrentItem>('/api/torrents/upload', {
      method: 'POST',
      body: JSON.stringify({ contentBase64, ...opts }),
    }),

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
  removeTorrent: (id: string, deleteFiles: boolean) =>
    requestJson<{ ok: true }>(`/api/torrents/${encodeURIComponent(id)}?deleteFiles=${deleteFiles}`, { method: 'DELETE' }),

  saveSchedule: (rule: ScheduleRule) =>
    requestJson<ScheduleRule>('/api/schedules', {
      method: 'POST',
      body: JSON.stringify(rule),
    }),
  deleteSchedule: (id: string) =>
    requestJson<{ ok: true }>(`/api/schedules/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  clearHistory: () => requestJson<{ ok: true }>('/api/history', { method: 'DELETE' }),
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

export async function downloadBuildKitZip(
  onProgress?: (progressPct: number, receivedBytes: number, totalBytes: number) => void
): Promise<{ ok: boolean; size: number }> {
  try {
    const res = await fetch('/api/buildkit/download', {
      headers: { 'Cache-Control': 'no-cache' },
    });
    if (res.ok) {
      const contentLength = Number(res.headers.get('content-length') || '0');
      const contentType = res.headers.get('content-type') || '';

      // If server returned binary zip stream
      if (!contentType.includes('text/html')) {
        let blob: Blob;
        if (res.body && typeof ReadableStream !== 'undefined' && contentLength > 0) {
          const reader = res.body.getReader();
          let received = 0;
          const chunks: Uint8Array[] = [];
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
          blob = new Blob(chunks as BlobPart[], { type: 'application/zip' });
        } else {
          blob = await res.blob();
        }

        // Real zip is ~2.0 MB (2,084,365 bytes); ensure it is not a truncated 10.7KB redirect page
        if (blob.size > 100000) {
          triggerBlobDownload(blob, 'rjsp-download-manager-v1.0-windows-buildkit.zip');
          return { ok: true, size: blob.size };
        }
      }
    }
  } catch {
    // Fallback to base64 API below
  }

  // Robust Fallback: Fetch via JSON base64 endpoint which guarantees bypass of iframe cookie redirects
  const base64Res = await fetch('/api/buildkit/base64');
  if (!base64Res.ok) {
    throw new Error('Failed to retrieve Windows Build Kit package from server.');
  }
  const data = (await base64Res.json()) as { ok: boolean; dataBase64: string; fileName: string; fileSizeBytes: number };
  if (!data?.dataBase64) {
    throw new Error('Build Kit data was empty.');
  }

  const binaryString = atob(data.dataBase64);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  const finalBlob = new Blob([bytes] as BlobPart[], { type: 'application/zip' });
  triggerBlobDownload(finalBlob, data.fileName || 'rjsp-download-manager-v1.0-windows-buildkit.zip');

  return { ok: true, size: finalBlob.size };
}



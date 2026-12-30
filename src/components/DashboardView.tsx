import { useMemo, useState, type FormEvent } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Copy,
  Download,
  Eye,
  FolderOpen,
  HardDrive,
  Magnet,
  Music,
  Package,
  Pause,
  Play,
  RotateCcw,
  Search,
  Trash2,
  Upload,
  Video,
  X,
} from 'lucide-react';
import type { AppSnapshot, DownloadItem, NavSection, TorrentItem, YouTubeFormat } from '../shared/types';
import {
  buildMagnetUri,
  computeOverallProgress,
  detectLinkType,
  formatBytes,
  formatEta,
  formatRatio,
  formatSpeed,
  getPreviewKind,
  getProtocolLabel,
  INTERNAL_TEST_SCHEME,
} from '../shared/utils';
import { isNativeDesktop } from '../lib/desktop';
import { downloadBuildKitZip } from '../lib/api';
import { SpeedChart } from './SpeedChart';

interface DashboardViewProps {
  snapshot: AppSnapshot;
  onQuickAdd: (url: string, opts?: { youtubeFormat?: YouTubeFormat; youtubeQuality?: string }) => Promise<void>;
  onUploadTorrentFile: (file: File) => Promise<void>;
  onOpenAddModal: () => void;
  onToggleAskSaveLocation: (next: boolean) => Promise<void>;
  onPauseDownload: (id: string) => Promise<void>;
  onResumeDownload: (id: string) => Promise<void>;
  onRestartDownload: (id: string) => Promise<void>;
  onRemoveDownload?: (item: DownloadItem) => void;
  onReorderDownload?: (id: string, target: 'up' | 'down' | number) => Promise<void>;
  onPreviewDownload?: (item: DownloadItem) => void;
  onCopy?: (text: string, label: string) => void;
  onPauseTorrent: (id: string) => Promise<void>;
  onResumeTorrent: (id: string) => Promise<void>;
  onPauseAll: () => Promise<void>;
  onResumeAll: () => Promise<void>;
  onNavigate: (section: NavSection) => void;
  onSelectDownload: (item: DownloadItem) => void;
  onSelectTorrent: (torrent: TorrentItem) => void;
}

export function DashboardView({
  snapshot,
  onQuickAdd,
  onUploadTorrentFile,
  onOpenAddModal,
  onToggleAskSaveLocation,
  onPauseDownload,
  onResumeDownload,
  onRestartDownload,
  onRemoveDownload,
  onReorderDownload,
  onPreviewDownload,
  onCopy,
  onPauseTorrent,
  onResumeTorrent,
  onPauseAll,
  onResumeAll,
  onNavigate,
  onSelectDownload,
  onSelectTorrent,
}: DashboardViewProps) {
  const [quickUrl, setQuickUrl] = useState('');
  const [youtubeFormat, setYoutubeFormat] = useState<YouTubeFormat>('mp4');
  const [submitting, setSubmitting] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [downloadingKit, setDownloadingKit] = useState(false);
  const [kitProgress, setKitProgress] = useState(0);
  const [transferFilter, setTransferFilter] = useState<'all' | 'active' | 'queued' | 'completed' | 'direct' | 'torrents'>('all');
  const [transferQuery, setTransferQuery] = useState('');
  const [showAllTransfers, setShowAllTransfers] = useState(false);

  const handleDownloadBuildKit = async () => {
    if (downloadingKit) return;
    setDownloadingKit(true);
    setKitProgress(0);
    setError(null);
    try {
      await downloadBuildKitZip((pct) => setKitProgress(pct));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to download Windows Build Kit.');
    } finally {
      setDownloadingKit(false);
    }
  };

  const appVersion = snapshot.runtime.appVersion || '1.14.0';
  const kitSizeLabel = snapshot.runtime.buildKit?.fileSizeFormatted || '2.0 MB';

  const detected = detectLinkType(quickUrl);
  const { stats, storage } = snapshot;
  const directDownBps = useMemo(
    () =>
      snapshot.downloads
        .filter((d) => d.status === 'downloading' || d.status === 'connecting' || d.status === 'verifying')
        .reduce((sum, d) => sum + (d.speedBps || 0), 0),
    [snapshot.downloads],
  );
  const torrentDownBps = useMemo(
    () => snapshot.torrents.reduce((sum, t) => sum + (t.downSpeedBps || 0), 0),
    [snapshot.torrents],
  );
  const queuedTorrentsCount = useMemo(
    () => snapshot.torrents.filter((t) => t.status === 'queued').length,
    [snapshot.torrents],
  );

  type UnifiedTransfer =
    | { kind: 'direct'; sortActive: number; updatedAt: number; item: DownloadItem }
    | { kind: 'torrent'; sortActive: number; updatedAt: number; item: TorrentItem };

  const allMatchingTransfers: UnifiedTransfer[] = useMemo(() => {
    const q = transferQuery.trim().toLowerCase();
    const items: UnifiedTransfer[] = [];
    if (transferFilter !== 'torrents') {
      for (const d of snapshot.downloads) {
        const isActive = d.status === 'downloading' || d.status === 'connecting' || d.status === 'verifying';
        if (transferFilter === 'active' && !isActive) continue;
        if (transferFilter === 'queued' && d.status !== 'queued' && d.status !== 'paused' && d.status !== 'scheduled') continue;
        if (transferFilter === 'completed' && d.status !== 'completed') continue;
        if (q && !d.filename.toLowerCase().includes(q) && !d.url.toLowerCase().includes(q) && !d.category.toLowerCase().includes(q)) continue;
        items.push({
          kind: 'direct',
          sortActive: isActive ? 2 : d.status === 'queued' ? 1 : 0,
          updatedAt: d.updatedAt || d.createdAt,
          item: d,
        });
      }
    }
    if (transferFilter !== 'direct' && transferFilter !== 'queued') {
      for (const t of snapshot.torrents) {
        const isActive = t.status === 'downloading' || t.status === 'metadata' || t.status === 'checking';
        if (transferFilter === 'active' && !isActive) continue;
        if (transferFilter === 'completed' && t.status !== 'completed' && t.status !== 'seeding') continue;
        if (q && !t.name.toLowerCase().includes(q) && !t.infoHash.toLowerCase().includes(q)) continue;
        items.push({
          kind: 'torrent',
          sortActive: isActive ? 2 : t.status === 'seeding' ? 1 : 0,
          updatedAt: t.updatedAt || t.createdAt,
          item: t,
        });
      }
    }
    items.sort((a, b) => (b.sortActive - a.sortActive) || (b.updatedAt - a.updatedAt));
    return items;
  }, [snapshot.downloads, snapshot.torrents, transferFilter, transferQuery]);

  const unifiedTransfers = useMemo(
    () => (showAllTransfers ? allMatchingTransfers : allMatchingTransfers.slice(0, 12)),
    [allMatchingTransfers, showAllTransfers],
  );

  const totalTransferCount = snapshot.downloads.length + snapshot.torrents.length;
  const storageUsedPct =
    storage.totalBytes > 0 ? Math.min(100, Math.round((storage.usedBytes / storage.totalBytes) * 100)) : 0;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = quickUrl.trim();
    if (!trimmed) {
      setError('Paste an HTTP, HTTPS, FTP, FTPS, YouTube, magnet, or .torrent link.');
      return;
    }
    if (detected === 'unknown') {
      setError('Unsupported link format. Use HTTP, HTTPS, FTP, FTPS, YouTube URL, magnet, or .torrent URLs.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onQuickAdd(trimmed, detected === 'youtube' ? { youtubeFormat } : undefined);
      setQuickUrl('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start download.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleFileInput = async (file: File | null) => {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.torrent')) {
      setError('Select a valid .torrent file.');
      return;
    }
    setError(null);
    try {
      await onUploadTorrentFile(file);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to parse .torrent file.');
    }
  };

  const kpiCards = useMemo(
    () => [
      {
        label: 'Active Downloads',
        value: String(stats.activeDownloads),
        sub: `${stats.queuedDownloads} queued`,
        icon: Download,
        accent: 'text-[var(--accent)]',
        onClick: () => onNavigate('downloading'),
      },
      {
        label: 'Download Speed',
        value: formatSpeed(stats.totalDownloadBps),
        sub: snapshot.settings.globalDownloadLimitKbps > 0
          ? `Cap ${snapshot.settings.globalDownloadLimitKbps} KB/s`
          : 'Uncapped',
        icon: ArrowDown,
        accent: 'text-[var(--accent)]',
        onClick: () => onNavigate('downloading'),
      },
      {
        label: 'Upload Speed',
        value: formatSpeed(stats.totalUploadBps),
        sub: `${stats.seedingTorrents} seeding`,
        icon: ArrowUp,
        accent: 'text-[var(--success)]',
        onClick: () => onNavigate('seeding'),
      },
      {
        label: 'Active Torrents',
        value: String(stats.activeTorrents),
        sub: `${snapshot.torrents.length} total`,
        icon: Magnet,
        accent: 'text-[var(--text-secondary)]',
        onClick: () => onNavigate('torrents'),
      },
      {
        label: 'Completed',
        value: String(stats.completedDownloads),
        sub: `${snapshot.history.length} in history`,
        icon: CheckCircle2,
        accent: 'text-[var(--success)]',
        onClick: () => onNavigate('completed'),
      },
      {
        label: 'Available Storage',
        value: storage.available ? formatBytes(storage.freeBytes, 1) : '—',
        sub: storage.available ? `${storageUsedPct}% used` : 'Unavailable',
        icon: HardDrive,
        accent: 'text-[var(--text-secondary)]',
        onClick: () => onNavigate('settings'),
      },
    ],
    [
      stats.activeDownloads,
      stats.queuedDownloads,
      stats.totalDownloadBps,
      stats.totalUploadBps,
      stats.seedingTorrents,
      stats.activeTorrents,
      stats.completedDownloads,
      snapshot.settings.globalDownloadLimitKbps,
      snapshot.torrents.length,
      snapshot.history.length,
      storage.available,
      storage.freeBytes,
      storageUsedPct,
      onNavigate,
    ],
  );

  return (
    <div className="space-y-4 pb-5">
      {/* Header row */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-[var(--text-main)]">Dashboard</h1>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            Direct multi-connection engine and BitTorrent session overview
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void onResumeAll()}
            className="vk-btn h-8 px-3 rounded-lg bg-[var(--bg-card)] border border-[var(--border)] text-xs font-medium text-[var(--text-main)] hover:bg-[var(--bg-hover)] flex items-center gap-1.5 whitespace-nowrap"
          >
            <Play className="w-3.5 h-3.5 text-[var(--success)]" />
            <span>Resume All</span>
          </button>
          <button
            type="button"
            onClick={() => void onPauseAll()}
            className="vk-btn h-8 px-3 rounded-lg bg-[var(--bg-card)] border border-[var(--border)] text-xs font-medium text-[var(--text-main)] hover:bg-[var(--bg-hover)] flex items-center gap-1.5 whitespace-nowrap"
          >
            <Pause className="w-3.5 h-3.5 text-[var(--warning)]" />
            <span>Pause All</span>
          </button>
        </div>
      </div>

      {/* Compact Windows Build Kit Download Bar - Available ONLY in Web Version */}
      {!isNativeDesktop() && (
        <div className="rounded-xl bg-[var(--bg-card)] border border-[var(--border)] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[var(--accent-soft)] border border-[var(--accent)]/25 flex items-center justify-center shrink-0">
              <Package className={`w-4 h-4 text-[var(--accent)] ${downloadingKit ? 'animate-bounce' : ''}`} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-semibold text-[var(--text-main)]">
                  RJSP Download Manager v{appVersion} · Windows Build Kit
                </span>
                <span className="text-[11px] text-[var(--text-muted)] hidden sm:inline">
                  Standalone source + prebuilt UI + <code className="font-mono text-[var(--text-secondary)]">build.bat</code>
                </span>
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void handleDownloadBuildKit()}
            disabled={downloadingKit}
            className="vk-btn h-7 px-3 rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] font-semibold text-xs flex items-center gap-1.5 hover:brightness-110 disabled:opacity-60 shrink-0"
          >
            <Download className={`w-3.5 h-3.5 ${downloadingKit ? 'animate-bounce' : ''}`} />
            <span>
              {downloadingKit
                ? `Downloading ${kitProgress > 0 ? `${kitProgress}%` : '…'}`
                : `Download .zip (${kitSizeLabel})`}
            </span>
          </button>
        </div>
      )}

      {/* Prominent Quick Download & Drop Zone */}
      <section
        aria-label="Quick download"
        onDragOver={(e) => {
          e.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragActive(false);
          const file = e.dataTransfer.files?.[0];
          if (file && file.name.toLowerCase().endsWith('.torrent')) {
            void handleFileInput(file);
            return;
          }
          const droppedText = e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain');
          if (droppedText) {
            setQuickUrl(droppedText.trim());
          }
        }}
        className={`rounded-xl bg-[var(--bg-card)] border p-4 transition-colors ${
          dragActive ? 'border-[var(--accent)] bg-[var(--accent-soft)]' : 'border-[var(--border)]'
        }`}
      >
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="quick-download-input" className="text-xs font-medium text-[var(--text-secondary)]">
              Quick Download · Paste HTTP, HTTPS, FTP, FTPS, YouTube URL (MP3/MP4), Magnet link, or drop a .torrent file
            </label>
            {quickUrl.trim() && (
              <span className="text-[11px] font-mono-tabular text-[var(--accent)]">
                Detected: {getProtocolLabel(detected)}{detected === 'youtube' ? ` (${youtubeFormat.toUpperCase()})` : ''}
              </span>
            )}
          </div>

          <div className="flex flex-col sm:flex-row gap-2">
            <input
              id="quick-download-input"
              type="text"
              value={quickUrl}
              onChange={(e) => {
                setQuickUrl(e.target.value);
                if (error) setError(null);
              }}
              placeholder="https://youtube.com/watch?v=..., https://example.com/file.zip, or magnet:?..."
              className="flex-1 h-9 px-3 rounded-lg bg-[var(--bg-input)] border border-[var(--border)] text-sm text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)] transition-colors font-mono-tabular"
            />
            <div className="flex items-center gap-2 shrink-0">
              {detected === 'youtube' && (
                <div
                  role="group"
                  aria-label="YouTube format"
                  className="inline-flex h-9 rounded-lg bg-[var(--bg-secondary)] p-0.5 border border-[var(--border)] text-xs shrink-0"
                >
                  <button
                    type="button"
                    onClick={() => setYoutubeFormat('mp4')}
                    className={`vk-btn px-2.5 rounded-md font-medium flex items-center gap-1 ${
                      youtubeFormat === 'mp4'
                        ? 'bg-[var(--accent)] text-[var(--accent-contrast)]'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-main)]'
                    }`}
                  >
                    <Video className="w-3.5 h-3.5" />
                    <span>MP4</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setYoutubeFormat('mp3')}
                    className={`vk-btn px-2.5 rounded-md font-medium flex items-center gap-1 ${
                      youtubeFormat === 'mp3'
                        ? 'bg-[var(--accent)] text-[var(--accent-contrast)]'
                        : 'text-[var(--text-secondary)] hover:text-[var(--text-main)]'
                    }`}
                  >
                    <Music className="w-3.5 h-3.5" />
                    <span>MP3</span>
                  </button>
                </div>
              )}
              <label className="vk-btn h-9 px-3 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-main)] hover:bg-[var(--bg-hover)] flex items-center gap-1.5 cursor-pointer whitespace-nowrap">
                <Upload className="w-3.5 h-3.5" />
                <span>.torrent</span>
                <input
                  type="file"
                  accept=".torrent"
                  className="sr-only"
                  onChange={(e) => {
                    void handleFileInput(e.target.files?.[0] ?? null);
                    e.target.value = '';
                  }}
                />
              </label>
              <button
                type="submit"
                disabled={submitting}
                className="vk-btn h-9 px-4 rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] font-semibold text-xs flex items-center gap-1.5 whitespace-nowrap hover:brightness-110 disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5 stroke-[2.5]" />
                <span>
                  {submitting
                    ? 'Starting…'
                    : detected === 'magnet'
                    ? 'Add Torrent'
                    : detected === 'youtube'
                    ? `Download ${youtubeFormat.toUpperCase()}`
                    : 'Download'}
                </span>
              </button>
            </div>
          </div>

          {error && (
            <p className="text-xs text-[var(--error)]" role="alert">
              {error}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 pt-1 text-[11px] text-[var(--text-muted)]">
            <span>Verify multi-connection engine locally:</span>
            <button
              type="button"
              onClick={() => void onQuickAdd(`${INTERNAL_TEST_SCHEME}vektor-sample-12mb.bin?mb=12&speed=3`)}
              className="vk-btn text-[var(--accent)] hover:underline font-medium"
            >
              12 MB Segmented Test
            </button>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={() => void onQuickAdd(`${INTERNAL_TEST_SCHEME}vektor-sample-32mb.bin?mb=32&speed=6`)}
              className="vk-btn text-[var(--accent)] hover:underline font-medium"
            >
              32 MB High-Speed Test
            </button>
            <span aria-hidden="true">·</span>
            <button
              type="button"
              onClick={onOpenAddModal}
              className="vk-btn text-[var(--text-secondary)] hover:text-[var(--text-main)] hover:underline"
            >
              Advanced Options (Checksum / Schedule)
            </button>
            <label className="ml-auto inline-flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={snapshot.settings.askSaveLocation}
                onChange={(e) => void onToggleAskSaveLocation(e.target.checked)}
                className="accent-[var(--accent)]"
              />
              <FolderOpen className="w-3 h-3 text-[var(--accent)]" />
              <span>Ask where to save</span>
            </label>
          </div>
        </form>
      </section>

      {/* KPI Strip */}
      <section aria-label="Transfer statistics" className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
        {kpiCards.map((card) => {
          const Icon = card.icon;
          return (
            <button
              key={card.label}
              type="button"
              onClick={card.onClick}
              className="vk-btn text-left rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] hover:border-[var(--border)] p-3.5 flex flex-col gap-2"
            >
              <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-secondary)]">
                <span className="truncate">{card.label}</span>
                <Icon className={`w-3.5 h-3.5 shrink-0 ${card.accent}`} />
              </div>
              <div className="text-lg font-semibold font-mono-tabular text-[var(--text-main)] leading-none truncate">
                {card.value}
              </div>
              <div className="text-[11px] text-[var(--text-muted)] font-mono-tabular truncate">
                {card.sub}
              </div>
            </button>
          );
        })}
      </section>

      {/* Main Split: Live Speed Graph + Storage & Engine Health */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4 items-stretch">
        <section className="xl:col-span-2 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] p-4 flex flex-col">
          <div className="flex items-center justify-between mb-2">
            <h2 className="text-sm font-semibold text-[var(--text-main)]">Current Network Activity</h2>
            <span className="text-[11px] text-[var(--text-muted)] font-mono-tabular">
              {snapshot.settings.lowResourceMode ? 'Low-resource polling' : 'Real-time SSE stream'}
            </span>
          </div>
          <div className="flex-1 flex flex-col justify-center">
            <SpeedChart samples={snapshot.speedHistory} height={138} />
          </div>
        </section>

        <section className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] p-4 flex flex-col justify-between gap-3">
          <div className="space-y-2.5">
            <h2 className="text-sm font-semibold text-[var(--text-main)]">Storage & Runtime</h2>
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-[var(--text-secondary)]">Destination volume</span>
                <span className="font-mono-tabular text-[var(--text-main)]">
                  {storage.available ? `${formatBytes(storage.freeBytes)} free` : '—'}
                </span>
              </div>
              <div className="h-2 w-full rounded-full bg-[var(--bg-secondary)] overflow-hidden">
                <div
                  className="h-full rounded-full transition-all duration-300"
                  style={{
                    width: `${storageUsedPct}%`,
                    backgroundColor: storageUsedPct > 90 ? 'var(--error)' : 'var(--accent)',
                  }}
                />
              </div>
              <div className="text-[11px] text-[var(--text-muted)] font-mono-tabular truncate" title={storage.downloadDir}>
                {storage.downloadDir}
              </div>
            </div>
          </div>

          <div className="border-t border-[var(--border-subtle)] pt-2.5 grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
            <div>
              <div className="text-[11px] text-[var(--text-muted)]">Speed Split (Direct / P2P)</div>
              <div className="font-mono-tabular text-[var(--text-main)] mt-0.5 truncate">
                {formatSpeed(directDownBps)} / {formatSpeed(torrentDownBps)}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-[var(--text-muted)]">Queue Slots</div>
              <div className="font-mono-tabular text-[var(--text-main)] mt-0.5">
                D: {stats.activeDownloads}/{snapshot.settings.maxSimultaneousDownloads} · T: {stats.activeTorrents}/{snapshot.settings.maxActiveTorrents}
                {queuedTorrentsCount > 0 ? ` (+${queuedTorrentsCount}q)` : ''}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-[var(--text-muted)]">DHT &amp; Environment</div>
              <div className="font-mono-tabular text-[var(--text-main)] mt-0.5 truncate">
                {snapshot.runtime.dhtNodes ?? 0} nodes · {snapshot.runtime.mode === 'electron-native' ? 'Desktop' : 'Web'}
              </div>
            </div>
            <div>
              <div className="text-[11px] text-[var(--text-muted)]">Memory / Automation</div>
              <div className="font-mono-tabular text-[var(--text-main)] mt-0.5 truncate">
                {formatBytes(snapshot.runtime.memoryRssBytes, 0)}
                {snapshot.settings.autoExtractArchives ? ' · Unpack' : ''}
                {snapshot.settings.torrentWatchFolderEnabled ? ' · Watch' : ''}
              </div>
            </div>
          </div>
        </section>
      </div>

      {/* Unified Active & Recent Transfers (Direct + BitTorrent) */}
      <section className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2.5 px-4 py-3 border-b border-[var(--border-subtle)]">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-sm font-semibold text-[var(--text-main)]">Transfers</h2>
            <div className="inline-flex flex-wrap rounded-lg bg-[var(--bg-secondary)] p-0.5 border border-[var(--border-subtle)] text-[11px]">
              {(
                [
                  { id: 'all', label: `All (${totalTransferCount})` },
                  { id: 'active', label: `Active (${stats.activeDownloads + stats.activeTorrents})` },
                  { id: 'queued', label: `Queue (${stats.queuedDownloads + stats.pausedDownloads})` },
                  { id: 'completed', label: `Done (${stats.completedDownloads})` },
                  { id: 'direct', label: `Direct (${snapshot.downloads.length})` },
                  { id: 'torrents', label: `Torrents (${snapshot.torrents.length})` },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setTransferFilter(opt.id)}
                  className={`vk-btn px-2 py-0.5 rounded-md font-medium whitespace-nowrap ${
                    transferFilter === opt.id
                      ? 'bg-[var(--accent)] text-[var(--accent-contrast)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-main)]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
          <div className="flex items-center gap-2 flex-1 sm:flex-initial justify-end">
            <div className="relative flex-1 sm:w-48 min-w-[140px]">
              <Search className="w-3 h-3 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={transferQuery}
                onChange={(e) => setTransferQuery(e.target.value)}
                placeholder="Filter transfers…"
                aria-label="Filter dashboard transfers"
                className="w-full h-7 pl-7 pr-6 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[11px] text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
              />
              {transferQuery && (
                <button
                  type="button"
                  onClick={() => setTransferQuery('')}
                  aria-label="Clear filter"
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-main)]"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => onNavigate('all')}
              className="vk-btn h-7 px-2.5 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-main)] hover:bg-[var(--bg-hover)] font-medium whitespace-nowrap"
            >
              Full Table
            </button>
          </div>
        </div>

        {unifiedTransfers.length === 0 ? (
          <div className="px-6 py-6 text-center space-y-2.5">
            <p className="text-sm font-medium text-[var(--text-main)]">
              {transferFilter === 'torrents'
                ? 'No torrents active yet'
                : transferFilter === 'direct'
                ? 'No direct downloads yet'
                : 'No transfers yet'}
            </p>
            <p className="text-xs text-[var(--text-secondary)] max-w-md mx-auto">
              Paste any HTTP/HTTPS/FTP URL or magnet link above, drop a .torrent file, or launch a local segmented test to verify parallel disk writes and SHA-256 integrity checking.
            </p>
            <div className="flex items-center justify-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => void onQuickAdd(`${INTERNAL_TEST_SCHEME}vektor-sample-12mb.bin?mb=12&speed=3`)}
                className="vk-btn h-8 px-3.5 rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] font-semibold text-xs hover:brightness-110"
              >
                Run 12 MB Segmented Test
              </button>
              <button
                type="button"
                onClick={onOpenAddModal}
                className="vk-btn h-8 px-3.5 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)] text-xs font-medium text-[var(--text-main)] hover:bg-[var(--bg-hover)]"
              >
                Add URL / Magnet
              </button>
            </div>
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-subtle)]">
            {unifiedTransfers.map((entry) => {
              if (entry.kind === 'direct') {
                const item = entry.item;
                const pct = computeOverallProgress(item.downloadedBytes, item.totalBytes);
                const isActive = item.status === 'downloading' || item.status === 'connecting' || item.status === 'verifying';
                return (
                  <div
                    key={`d_${item.id}`}
                    onClick={() => onSelectDownload(item)}
                    className="px-4 py-3 flex items-center gap-4 hover:bg-[var(--bg-hover)]/45 transition-colors cursor-pointer"
                  >
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-[10px] font-mono-tabular px-1.5 py-0.5 rounded bg-[var(--bg-secondary)] border border-[var(--border-subtle)] text-[var(--accent)] shrink-0">
                            {getProtocolLabel(item.protocol)}
                          </span>
                          <span className="text-[13px] font-medium text-[var(--text-main)] truncate">
                            {item.filename}
                          </span>
                        </div>
                        <span className="text-xs font-mono-tabular text-[var(--text-secondary)] shrink-0">
                          {pct.toFixed(1)}%
                        </span>
                      </div>
                      <div className="h-1.5 w-full rounded-full bg-[var(--bg-secondary)] overflow-hidden">
                        <div
                          className="h-full rounded-full transition-all duration-200"
                          style={{
                            width: `${pct}%`,
                            backgroundColor:
                              item.status === 'completed'
                                ? 'var(--success)'
                                : item.status === 'failed' || item.status === 'cancelled'
                                ? 'var(--error)'
                                : item.status === 'paused'
                                ? 'var(--warning)'
                                : 'var(--accent)',
                          }}
                        />
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[var(--text-muted)] font-mono-tabular">
                        <span className="capitalize text-[var(--text-secondary)]">
                          {item.stageLabel ? 'processing' : item.status}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {item.stageLabel
                            ? item.stageLabel
                            : `${formatBytes(item.downloadedBytes)} / ${item.totalBytes > 0 ? formatBytes(item.totalBytes) : '—'}`}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {item.stageLabel
                            ? item.etaSeconds !== null
                              ? `ETA ${formatEta(item.etaSeconds)}`
                              : 'Calculating ETA…'
                            : isActive
                            ? formatSpeed(item.speedBps)
                            : formatEta(item.etaSeconds)}
                        </span>
                        {item.activeConnections > 0 && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{item.activeConnections}/{item.connections} conns</span>
                          </>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-0.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                      {isActive ? (
                        <button
                          type="button"
                          onClick={() => void onPauseDownload(item.id)}
                          aria-label={`Pause ${item.filename}`}
                          title="Pause"
                          className="vk-btn w-7 h-7 rounded-md flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--warning)]"
                        >
                          <Pause className="w-3.5 h-3.5" />
                        </button>
                      ) : item.status === 'paused' || item.status === 'queued' || item.status === 'failed' ? (
                        <button
                          type="button"
                          onClick={() => void onResumeDownload(item.id)}
                          aria-label={`Resume ${item.filename}`}
                          title="Resume"
                          className="vk-btn w-7 h-7 rounded-md flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--accent)]"
                        >
                          <Play className="w-3.5 h-3.5" />
                        </button>
                      ) : (
                        <>
                          {onPreviewDownload && getPreviewKind(item.filename, item.mimeType) !== 'none' && (
                            <button
                              type="button"
                              onClick={() => onPreviewDownload(item)}
                              aria-label={`Preview ${item.filename}`}
                              title="Preview"
                              className="vk-btn w-7 h-7 rounded-md flex items-center justify-center text-[var(--accent)] hover:bg-[var(--bg-hover)]"
                            >
                              <Eye className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void onRestartDownload(item.id)}
                            aria-label={`Restart ${item.filename}`}
                            title="Restart"
                            className="vk-btn w-7 h-7 rounded-md flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-main)]"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                      {onReorderDownload && item.status !== 'completed' && item.status !== 'cancelled' && (
                        <>
                          <button
                            type="button"
                            onClick={() => void onReorderDownload(item.id, 'up')}
                            aria-label={`Move ${item.filename} up`}
                            title="Move up in queue"
                            className="vk-btn w-6 h-7 rounded-md hidden sm:flex items-center justify-center text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-main)]"
                          >
                            <ArrowUp className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void onReorderDownload(item.id, 'down')}
                            aria-label={`Move ${item.filename} down`}
                            title="Move down in queue"
                            className="vk-btn w-6 h-7 rounded-md hidden sm:flex items-center justify-center text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-main)]"
                          >
                            <ArrowDown className="w-3 h-3" />
                          </button>
                        </>
                      )}
                      {onCopy && (
                        <button
                          type="button"
                          onClick={() => onCopy(item.url, 'source URL')}
                          aria-label={`Copy URL for ${item.filename}`}
                          title="Copy URL"
                          className="vk-btn w-7 h-7 rounded-md hidden sm:flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-main)]"
                        >
                          <Copy className="w-3.5 h-3.5" />
                        </button>
                      )}
                      {onRemoveDownload && (
                        <button
                          type="button"
                          onClick={() => onRemoveDownload(item)}
                          aria-label={`Remove ${item.filename}`}
                          title="Remove"
                          className="vk-btn w-7 h-7 rounded-md flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--error)]"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                );
              }

              const t = entry.item;
              const pct = computeOverallProgress(t.downloadedBytes, t.totalBytes);
              const isPaused = t.status === 'paused';
              return (
                <div
                  key={`t_${t.id}`}
                  onClick={() => onSelectTorrent(t)}
                  className="px-4 py-3 flex items-center gap-4 hover:bg-[var(--bg-hover)]/45 transition-colors cursor-pointer"
                >
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-[10px] font-mono-tabular px-1.5 py-0.5 rounded bg-[var(--bg-secondary)] border border-[var(--border-subtle)] text-purple-400 shrink-0 inline-flex items-center gap-1">
                          <Magnet className="w-2.5 h-2.5" />
                          Torrent
                        </span>
                        <span className="text-[13px] font-medium text-[var(--text-main)] truncate">
                          {t.name}
                        </span>
                      </div>
                      <span className="text-xs font-mono-tabular text-[var(--text-secondary)] shrink-0">
                        {pct.toFixed(1)}%
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-[var(--bg-secondary)] overflow-hidden">
                      <div
                        className="h-full rounded-full transition-all duration-200"
                        style={{
                          width: `${pct}%`,
                          backgroundColor:
                            t.status === 'seeding' || t.status === 'completed'
                              ? 'var(--success)'
                              : t.status === 'error'
                              ? 'var(--error)'
                              : t.status === 'paused'
                              ? 'var(--warning)'
                              : 'var(--accent)',
                        }}
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[var(--text-muted)] font-mono-tabular">
                      <span className="capitalize text-[var(--text-secondary)]">{t.status}</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatBytes(t.downloadedBytes)} / {t.totalBytes > 0 ? formatBytes(t.totalBytes) : 'Metadata…'}</span>
                      <span aria-hidden="true">·</span>
                      <span>↓ {formatSpeed(t.downSpeedBps)} · ↑ {formatSpeed(t.upSpeedBps)}</span>
                      <span aria-hidden="true">·</span>
                      <span>{t.seeds}S / {t.peers}P · Ratio {formatRatio(t.uploadedBytes, t.downloadedBytes)}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-0.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                    {isPaused ? (
                      <button
                        type="button"
                        onClick={() => void onResumeTorrent(t.id)}
                        aria-label={`Resume ${t.name}`}
                        title="Resume"
                        className="vk-btn w-7 h-7 rounded-md flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--accent)]"
                      >
                        <Play className="w-3.5 h-3.5" />
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void onPauseTorrent(t.id)}
                        aria-label={`Pause ${t.name}`}
                        title="Pause"
                        className="vk-btn w-7 h-7 rounded-md flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--warning)]"
                      >
                        <Pause className="w-3.5 h-3.5" />
                      </button>
                    )}
                    {onCopy && (
                      <button
                        type="button"
                        onClick={() =>
                          onCopy(
                            t.magnetUri?.trim() || buildMagnetUri(t.infoHash, t.name, t.trackers.map((tr) => tr.url)),
                            'magnet link',
                          )
                        }
                        aria-label={`Copy magnet link for ${t.name}`}
                        title="Copy magnet link"
                        className="vk-btn w-7 h-7 rounded-md hidden sm:flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-main)]"
                      >
                        <Copy className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
            {allMatchingTransfers.length > 12 && (
              <div className="px-4 py-2.5 flex items-center justify-center bg-[var(--bg-secondary)]/40">
                <button
                  type="button"
                  onClick={() => setShowAllTransfers((v) => !v)}
                  className="vk-btn text-xs font-medium text-[var(--accent)] hover:underline"
                >
                  {showAllTransfers
                    ? 'Show fewer transfers'
                    : `Show all ${allMatchingTransfers.length} matching transfers`}
                </button>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

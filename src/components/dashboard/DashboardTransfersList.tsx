import { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Copy,
  Download,
  Eye,
  Magnet,
  Pause,
  Play,
  RotateCcw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { AppSnapshot, DownloadItem, NavSection, TorrentItem } from '../../shared/types';
import {
  buildMagnetUri,
  computeOverallProgress,
  formatBytes,
  formatEta,
  formatRatio,
  formatSpeed,
  getPreviewKind,
  getProtocolLabel,
  INTERNAL_TEST_SCHEME,
} from '../../shared/utils';

type UnifiedTransfer =
  | { kind: 'direct'; sortActive: number; updatedAt: number; item: DownloadItem }
  | { kind: 'torrent'; sortActive: number; updatedAt: number; item: TorrentItem };

interface DashboardTransfersListProps {
  snapshot: AppSnapshot;
  onQuickAdd: (url: string) => Promise<void>;
  onOpenAddModal: () => void;
  onPauseDownload: (id: string) => Promise<void>;
  onResumeDownload: (id: string) => Promise<void>;
  onRestartDownload: (id: string) => Promise<void>;
  onRemoveDownload?: (item: DownloadItem) => void;
  onReorderDownload?: (id: string, target: 'up' | 'down' | number) => Promise<void>;
  onPreviewDownload?: (item: DownloadItem) => void;
  onCopy?: (text: string, label: string) => void;
  onPauseTorrent: (id: string) => Promise<void>;
  onResumeTorrent: (id: string) => Promise<void>;
  onNavigate: (section: NavSection) => void;
  onSelectDownload: (item: DownloadItem) => void;
  onSelectTorrent: (torrent: TorrentItem) => void;
}

export function DashboardTransfersList({
  snapshot,
  onQuickAdd,
  onOpenAddModal,
  onPauseDownload,
  onResumeDownload,
  onRestartDownload,
  onRemoveDownload,
  onReorderDownload,
  onPreviewDownload,
  onCopy,
  onPauseTorrent,
  onResumeTorrent,
  onNavigate,
  onSelectDownload,
  onSelectTorrent,
}: DashboardTransfersListProps) {
  const [transferFilter, setTransferFilter] = useState<'all' | 'active' | 'queued' | 'completed' | 'direct' | 'torrents'>('all');
  const [transferQuery, setTransferQuery] = useState('');
  const [showAllTransfers, setShowAllTransfers] = useState(false);

  const { stats } = snapshot;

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

  return (
    <section className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2.5 px-3.5 sm:px-4 py-3 border-b border-[var(--border-subtle)]">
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
        <div className="px-6 py-8 text-center space-y-2.5">
          <Download className="w-8 h-8 text-[var(--text-muted)]/60 mx-auto" />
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
          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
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
                  className="px-3.5 sm:px-4 py-3 flex items-center gap-3 sm:gap-4 hover:bg-[var(--bg-hover)]/45 transition-colors cursor-pointer"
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
                      <span className="text-xs font-mono-tabular font-medium text-[var(--text-main)] shrink-0">
                        {pct.toFixed(1)}%
                      </span>
                    </div>
                    <div className="h-2 w-full rounded-full bg-[var(--bg-secondary)] border border-[var(--border-subtle)] overflow-hidden">
                      <div
                        className="h-full w-full rounded-full origin-left transition-transform duration-200 will-change-transform"
                        style={{
                          transform: `scaleX(${Math.max(0, Math.min(1, pct / 100))})`,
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
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[var(--text-secondary)] font-mono-tabular">
                      <span className="capitalize text-[var(--text-main)]">
                        {item.stageLabel ? 'processing' : item.status}
                      </span>
                      <span aria-hidden="true" className="text-[var(--text-muted)]">·</span>
                      <span>
                        {item.stageLabel
                          ? item.stageLabel
                          : `${formatBytes(item.downloadedBytes)} / ${item.totalBytes > 0 ? formatBytes(item.totalBytes) : '—'}`}
                      </span>
                      <span aria-hidden="true" className="text-[var(--text-muted)]">·</span>
                      <span className={isActive ? 'text-[var(--text-main)] font-medium' : ''}>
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
                          <span aria-hidden="true" className="text-[var(--text-muted)]">·</span>
                          <span className="text-[var(--text-muted)]">{item.activeConnections}/{item.connections} conns</span>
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
                className="px-3.5 sm:px-4 py-3 flex items-center gap-3 sm:gap-4 hover:bg-[var(--bg-hover)]/45 transition-colors cursor-pointer"
              >
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-[10px] font-mono-tabular px-1.5 py-0.5 rounded bg-[var(--accent-soft)] border border-[var(--accent)]/25 text-[var(--accent)] shrink-0 inline-flex items-center gap-1">
                        <Magnet className="w-2.5 h-2.5" />
                        Torrent
                      </span>
                      <span className="text-[13px] font-medium text-[var(--text-main)] truncate">
                        {t.name}
                      </span>
                    </div>
                    <span className="text-xs font-mono-tabular font-medium text-[var(--text-main)] shrink-0">
                      {pct.toFixed(1)}%
                    </span>
                  </div>
                  <div className="h-2 w-full rounded-full bg-[var(--bg-secondary)] border border-[var(--border-subtle)] overflow-hidden">
                    <div
                      className="h-full w-full rounded-full origin-left transition-transform duration-200 will-change-transform"
                      style={{
                        transform: `scaleX(${Math.max(0, Math.min(1, pct / 100))})`,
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
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[var(--text-secondary)] font-mono-tabular">
                    <span className="capitalize text-[var(--text-main)]">{t.status}</span>
                    <span aria-hidden="true" className="text-[var(--text-muted)]">·</span>
                    <span>{formatBytes(t.downloadedBytes)} / {t.totalBytes > 0 ? formatBytes(t.totalBytes) : 'Metadata…'}</span>
                    <span aria-hidden="true" className="text-[var(--text-muted)]">·</span>
                    <span className={t.downSpeedBps > 0 ? 'text-[var(--text-main)] font-medium' : ''}>
                      ↓ {formatSpeed(t.downSpeedBps)} · ↑ {formatSpeed(t.upSpeedBps)}
                    </span>
                    <span aria-hidden="true" className="text-[var(--text-muted)]">·</span>
                    <span className="text-[var(--text-muted)]">{t.seeds}S / {t.peers}P · Ratio {formatRatio(t.uploadedBytes, t.downloadedBytes)}</span>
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
  );
}

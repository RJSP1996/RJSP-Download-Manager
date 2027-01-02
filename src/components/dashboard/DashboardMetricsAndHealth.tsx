import { useMemo } from 'react';
import { ArrowDown, ArrowUp, CheckCircle2, Download, HardDrive, Magnet } from 'lucide-react';
import type { AppSnapshot, NavSection } from '../../shared/types';
import { formatBytes, formatSpeed } from '../../shared/utils';
import { SpeedChart } from '../SpeedChart';

interface DashboardMetricsAndHealthProps {
  snapshot: AppSnapshot;
  onNavigate: (section: NavSection) => void;
}

export function DashboardMetricsAndHealth({ snapshot, onNavigate }: DashboardMetricsAndHealthProps) {
  const { stats, storage } = snapshot;

  const { directDownBps, torrentDownBps, queuedTorrentsCount } = useMemo(() => {
    let direct = 0;
    for (const d of snapshot.downloads) {
      if (d.status === 'downloading' || d.status === 'connecting' || d.status === 'verifying') {
        direct += d.speedBps || 0;
      }
    }
    let torrent = 0;
    let queued = 0;
    for (const t of snapshot.torrents) {
      torrent += t.downSpeedBps || 0;
      if (t.status === 'queued') queued++;
    }
    return { directDownBps: direct, torrentDownBps: torrent, queuedTorrentsCount: queued };
  }, [snapshot.downloads, snapshot.torrents]);

  const storageUsedPct =
    storage.totalBytes > 0 ? Math.min(100, Math.round((storage.usedBytes / storage.totalBytes) * 100)) : 0;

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
        accent: storageUsedPct > 90 ? 'text-[var(--error)]' : 'text-[var(--text-secondary)]',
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
    <>
      <section aria-label="Transfer statistics" className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
        {kpiCards.map((card) => {
          const Icon = card.icon;
          return (
            <button
              key={card.label}
              type="button"
              onClick={card.onClick}
              className="vk-btn text-left rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] hover:border-[var(--border)] p-3 flex flex-col gap-1.5"
            >
              <div className="flex items-center justify-between gap-1.5 text-[0.6875rem] text-[var(--text-secondary)]">
                <span className="truncate">{card.label}</span>
                <Icon className={`w-3.5 h-3.5 shrink-0 ${card.accent}`} />
              </div>
              <div className="text-base font-semibold font-mono-tabular text-[var(--text-main)] leading-none truncate">
                {card.value}
              </div>
              <div className="text-[0.625rem] text-[var(--text-muted)] font-mono-tabular truncate">
                {card.sub}
              </div>
            </button>
          );
        })}
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 items-stretch">
        <section className="lg:col-span-2 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] p-3.5 flex flex-col">
          <div className="flex items-center justify-between gap-2 mb-1.5">
            <h2 className="text-sm font-semibold text-[var(--text-main)]">Current Network Activity</h2>
            <span className="text-[0.6875rem] text-[var(--text-muted)] font-mono-tabular">
              {snapshot.settings.lowResourceMode ? 'Low-resource polling' : 'Real-time SSE stream'}
            </span>
          </div>
          <div className="flex-1 flex flex-col justify-center">
            <SpeedChart samples={snapshot.speedHistory} height={122} />
          </div>
        </section>

        <section className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] p-3.5 flex flex-col justify-between gap-2.5">
          <div className="space-y-2">
            <h2 className="text-sm font-semibold text-[var(--text-main)]">Storage &amp; Runtime</h2>
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-[var(--text-secondary)]">Destination volume</span>
                <span className="font-mono-tabular text-[var(--text-main)]">
                  {storage.available ? `${formatBytes(storage.freeBytes)} free` : '—'}
                </span>
              </div>
              <div className="h-2 w-full rounded-full bg-[var(--bg-secondary)] border border-[var(--border-subtle)] overflow-hidden">
                <div
                  className="h-full w-full rounded-full origin-left transition-transform duration-300"
                  style={{
                    transform: `scaleX(${Math.max(0, Math.min(1, storageUsedPct / 100))})`,
                    backgroundColor: storageUsedPct > 90 ? 'var(--error)' : 'var(--accent)',
                  }}
                />
              </div>
              <div className="text-[0.6875rem] text-[var(--text-muted)] font-mono-tabular truncate" title={storage.downloadDir}>
                {storage.downloadDir}
              </div>
            </div>
          </div>

          <div className="border-t border-[var(--border-subtle)] pt-2 grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs">
            <div>
              <div className="text-[0.6875rem] text-[var(--text-muted)]">Speed Split (Direct / P2P)</div>
              <div className="font-mono-tabular text-[var(--text-main)] mt-0.5 truncate">
                {formatSpeed(directDownBps)} / {formatSpeed(torrentDownBps)}
              </div>
            </div>
            <div>
              <div className="text-[0.6875rem] text-[var(--text-muted)]">Queue Slots</div>
              <div className="font-mono-tabular text-[var(--text-main)] mt-0.5">
                D: {stats.activeDownloads}/{snapshot.settings.maxSimultaneousDownloads} · T: {stats.activeTorrents}/{snapshot.settings.maxActiveTorrents}
                {queuedTorrentsCount > 0 ? ` (+${queuedTorrentsCount}q)` : ''}
              </div>
            </div>
            <div>
              <div className="text-[0.6875rem] text-[var(--text-muted)]">DHT &amp; Environment</div>
              <div className="font-mono-tabular text-[var(--text-main)] mt-0.5 truncate">
                {snapshot.runtime.dhtNodes ?? 0} nodes · {snapshot.runtime.mode === 'electron-native' ? 'Desktop' : 'Web'}
              </div>
            </div>
            <div>
              <div className="text-[0.6875rem] text-[var(--text-muted)]">Memory / Automation</div>
              <div className="font-mono-tabular text-[var(--text-main)] mt-0.5 truncate">
                {formatBytes(snapshot.runtime.memoryRssBytes, 0)}
                {snapshot.settings.autoExtractArchives ? ' · Unpack' : ''}
                {snapshot.settings.torrentWatchFolderEnabled ? ' · Watch' : ''}
              </div>
            </div>
          </div>
        </section>
      </div>
    </>
  );
}

import { ArrowDown, ArrowUp, Maximize2, Pause, Play, X } from 'lucide-react';
import type { AppSnapshot } from '../shared/types';
import { formatBytes, formatSpeed } from '../shared/utils';

interface MiniSpeedOverlayProps {
  snapshot: AppSnapshot;
  isElectronMini: boolean;
  onPauseAll: () => void;
  onResumeAll: () => void;
  onRestoreFull: () => void;
  onCloseOverlay: () => void;
}

export function MiniSpeedOverlay({
  snapshot,
  isElectronMini,
  onPauseAll,
  onResumeAll,
  onRestoreFull,
  onCloseOverlay,
}: MiniSpeedOverlayProps) {
  let totalBytes = 0;
  let downloadedBytes = 0;
  let activeCount = 0;
  for (const d of snapshot.downloads) {
    if (d.status === 'downloading' || d.status === 'connecting' || d.status === 'verifying') {
      activeCount++;
      totalBytes += d.totalBytes;
      downloadedBytes += d.downloadedBytes;
    }
  }
  for (const t of snapshot.torrents) {
    if (t.status === 'downloading') {
      activeCount++;
      totalBytes += t.totalBytes;
      downloadedBytes += t.downloadedBytes;
    }
  }

  const pct = totalBytes > 0 ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 1000) / 10) : 0;

  return (
    <aside
      aria-label="Mini speed overlay"
      className={
        isElectronMini
          ? 'h-screen w-screen bg-[var(--bg-main)] text-[var(--text-main)] flex flex-col justify-between p-3.5 select-none border border-[var(--border)]'
          : 'fixed bottom-4 right-4 z-40 w-80 rounded-xl bg-[var(--bg-card)]/95 backdrop-blur-md border border-[var(--border)] shadow-2xl p-3.5 space-y-2.5'
      }
    >
      <div className={`flex items-center justify-between gap-2 ${isElectronMini ? 'app-drag' : ''}`}>
        <div className="flex items-center gap-2 min-w-0">
          <img src="/app-icon.png" alt="RJSP" className="w-4 h-4 rounded object-contain shrink-0" />
          <span className="text-xs font-semibold text-[var(--text-main)] truncate">
            RJSP Live Monitor
          </span>
        </div>
        <div className="flex items-center gap-1 shrink-0 app-no-drag">
          <button
            type="button"
            onClick={onRestoreFull}
            title="Restore full window"
            aria-label="Restore full window"
            className="vk-btn w-6 h-6 rounded flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-main)]"
          >
            <Maximize2 className="w-3 h-3" />
          </button>
          {!isElectronMini && (
            <button
              type="button"
              onClick={onCloseOverlay}
              title="Close mini overlay"
              aria-label="Close mini overlay"
              className="vk-btn w-6 h-6 rounded flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-main)]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 text-xs">
        <div className="rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-subtle)] px-2.5 py-2">
          <div className="text-[10px] text-[var(--text-muted)] flex items-center gap-1">
            <ArrowDown className="w-3 h-3 text-[var(--accent)]" />
            <span>Download</span>
          </div>
          <div className="text-sm font-semibold font-mono-tabular text-[var(--text-main)] mt-0.5">
            {formatSpeed(snapshot.stats.totalDownloadBps)}
          </div>
        </div>
        <div className="rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-subtle)] px-2.5 py-2">
          <div className="text-[10px] text-[var(--text-muted)] flex items-center gap-1">
            <ArrowUp className="w-3 h-3 text-[var(--success)]" />
            <span>Upload</span>
          </div>
          <div className="text-sm font-semibold font-mono-tabular text-[var(--text-main)] mt-0.5">
            {formatSpeed(snapshot.stats.totalUploadBps)}
          </div>
        </div>
      </div>

      <div className="space-y-1">
        <div className="flex items-center justify-between text-[11px] font-mono-tabular text-[var(--text-secondary)]">
          <span>
            {activeCount > 0 ? `${activeCount} active transfer${activeCount > 1 ? 's' : ''}` : 'Idle'}
          </span>
          <span>
            {totalBytes > 0 ? `${formatBytes(downloadedBytes)} / ${formatBytes(totalBytes)} (${pct.toFixed(0)}%)` : '—'}
          </span>
        </div>
        <div className="h-1.5 w-full rounded-full bg-[var(--bg-secondary)] overflow-hidden">
          <div
            className="h-full w-full rounded-full origin-left transition-transform duration-200 will-change-transform"
            style={{
              transform: `scaleX(${Math.max(0, Math.min(1, pct / 100))})`,
              backgroundColor: activeCount > 0 ? 'var(--accent)' : 'var(--border)',
            }}
          />
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 pt-0.5">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onResumeAll}
            className="vk-btn h-7 px-2.5 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[11px] font-medium text-[var(--text-main)] flex items-center gap-1"
          >
            <Play className="w-3 h-3 text-[var(--success)]" /> Resume All
          </button>
          <button
            type="button"
            onClick={onPauseAll}
            className="vk-btn h-7 px-2.5 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[11px] font-medium text-[var(--text-main)] flex items-center gap-1"
          >
            <Pause className="w-3 h-3 text-[var(--warning)]" /> Pause All
          </button>
        </div>
        <span className="text-[10px] font-mono-tabular text-[var(--text-muted)]">
          {snapshot.stats.seedingTorrents > 0 ? `${snapshot.stats.seedingTorrents} seed` : ''}
        </span>
      </div>
    </aside>
  );
}

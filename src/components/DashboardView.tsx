import { useState } from 'react';
import { Download, Package, Pause, Play } from 'lucide-react';
import type { AppSnapshot, DownloadItem, NavSection, TorrentItem, YouTubeFormat } from '../shared/types';
import { isNativeDesktop } from '../lib/desktop';
import { downloadBuildKitZip } from '../lib/api';
import { DashboardQuickAdd } from './dashboard/DashboardQuickAdd';
import { DashboardMetricsAndHealth } from './dashboard/DashboardMetricsAndHealth';
import { DashboardTransfersList } from './dashboard/DashboardTransfersList';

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
  const [error, setError] = useState<string | null>(null);
  const [downloadingKit, setDownloadingKit] = useState(false);
  const [kitProgress, setKitProgress] = useState(0);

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

  const appVersion = snapshot.runtime.appVersion || '1.20.0';
  const kitSizeLabel = snapshot.runtime.buildKit?.fileSizeFormatted || '2.0 MB';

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

      <DashboardQuickAdd
        askSaveLocation={snapshot.settings.askSaveLocation}
        error={error}
        onClearError={() => setError(null)}
        onSetError={setError}
        onQuickAdd={onQuickAdd}
        onUploadTorrentFile={onUploadTorrentFile}
        onOpenAddModal={onOpenAddModal}
        onToggleAskSaveLocation={onToggleAskSaveLocation}
      />

      <DashboardMetricsAndHealth snapshot={snapshot} onNavigate={onNavigate} />

      <DashboardTransfersList
        snapshot={snapshot}
        onQuickAdd={onQuickAdd}
        onOpenAddModal={onOpenAddModal}
        onPauseDownload={onPauseDownload}
        onResumeDownload={onResumeDownload}
        onRestartDownload={onRestartDownload}
        onRemoveDownload={onRemoveDownload}
        onReorderDownload={onReorderDownload}
        onPreviewDownload={onPreviewDownload}
        onCopy={onCopy}
        onPauseTorrent={onPauseTorrent}
        onResumeTorrent={onResumeTorrent}
        onNavigate={onNavigate}
        onSelectDownload={onSelectDownload}
        onSelectTorrent={onSelectTorrent}
      />
    </div>
  );
}

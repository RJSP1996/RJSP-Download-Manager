import { FolderOpen, KeyRound, ListVideo, Search, Upload } from 'lucide-react';
import type { FileConflictPolicy, ProbeResult, SitePreset, YouTubeFormat } from '../../shared/types';
import {
  formatBytes,
  formatEta,
  getProtocolLabel,
  INTERNAL_TEST_SCHEME,
  isYouTubeCollectionUrl,
} from '../../shared/utils';
import { YouTubeOptionsPanel } from './YouTubeOptionsPanel';
import { AdvancedHeadersPanel } from './AdvancedHeadersPanel';

interface SingleUrlTabProps {
  url: string;
  detected: ReturnType<typeof import('../../shared/utils').detectLinkType>;
  probing: boolean;
  probe: ProbeResult | null;
  matchedPreset: SitePreset | null;
  filename: string;
  connections: number;
  checksum: string;
  scheduleTime: string;
  startImmediately: boolean;
  sequential: boolean;
  showAdvanced: boolean;
  speedLimitKbps: number;
  headersText: string;
  mirrorsText: string;
  conflictPolicy: 'default' | FileConflictPolicy;
  headerCount: number;
  mirrorCount: number;
  youtubeFormat: YouTubeFormat;
  youtubeQuality: string;
  ytSubtitles: boolean;
  ytSubtitleLang: string;
  ytSubtitleFormat: 'srt' | 'vtt';
  destinationDir: string;
  folderTouched: boolean;
  defaultTorrentDir: string;
  onChangeUrl: (val: string) => void;
  onProbe: () => void;
  onFillLocalTest: () => void;
  onUploadTorrent: (file: File, saveDir?: string | null) => Promise<void>;
  onSwitchToPlaylist: (playlistUrl: string) => void;
  onChangeFilename: (val: string) => void;
  onChangeConnections: (val: number) => void;
  onChangeChecksum: (val: string) => void;
  onChangeScheduleTime: (val: string) => void;
  onChangeStartImmediately: (val: boolean) => void;
  onChangeSequential: (val: boolean) => void;
  onToggleAdvanced: () => void;
  onChangeSpeedLimit: (kbps: number) => void;
  onChangeConflictPolicy: (policy: 'default' | FileConflictPolicy) => void;
  onChangeHeadersText: (text: string) => void;
  onChangeMirrorsText: (text: string) => void;
  onSelectYouTubeFormat: (fmt: YouTubeFormat) => void;
  onChangeYouTubeQuality: (q: string) => void;
  onChangeYtSubtitles: (enabled: boolean) => void;
  onChangeYtSubtitleLang: (lang: string) => void;
  onChangeYtSubtitleFormat: (fmt: 'srt' | 'vtt') => void;
  onChangeDestinationDir: (dir: string) => void;
  onResetFolderTouched: () => void;
  onOpenFolderPicker: () => void;
  onError: (msg: string) => void;
  onCloseAfterTorrent: () => void;
}

export function SingleUrlTab({
  url,
  detected,
  probing,
  probe,
  matchedPreset,
  filename,
  connections,
  checksum,
  scheduleTime,
  startImmediately,
  sequential,
  showAdvanced,
  speedLimitKbps,
  headersText,
  mirrorsText,
  conflictPolicy,
  headerCount,
  mirrorCount,
  youtubeFormat,
  youtubeQuality,
  ytSubtitles,
  ytSubtitleLang,
  ytSubtitleFormat,
  destinationDir,
  folderTouched,
  defaultTorrentDir,
  onChangeUrl,
  onProbe,
  onFillLocalTest,
  onUploadTorrent,
  onSwitchToPlaylist,
  onChangeFilename,
  onChangeConnections,
  onChangeChecksum,
  onChangeScheduleTime,
  onChangeStartImmediately,
  onChangeSequential,
  onToggleAdvanced,
  onChangeSpeedLimit,
  onChangeConflictPolicy,
  onChangeHeadersText,
  onChangeMirrorsText,
  onSelectYouTubeFormat,
  onChangeYouTubeQuality,
  onChangeYtSubtitles,
  onChangeYtSubtitleLang,
  onChangeYtSubtitleFormat,
  onChangeDestinationDir,
  onResetFolderTouched,
  onOpenFolderPicker,
  onError,
  onCloseAfterTorrent,
}: SingleUrlTabProps) {
  return (
    <>
      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="modal-url-input" className="text-[11px] font-medium text-[var(--text-secondary)]">
            URL or Magnet Link (HTTP, HTTPS, FTP/FTPS, YouTube, Magnet)
          </label>
          {url.trim() && (
            <span className="text-[11px] font-mono-tabular text-[var(--accent)] shrink-0">
              {getProtocolLabel(detected)}
            </span>
          )}
        </div>
        <div className="flex gap-2">
          <input
            id="modal-url-input"
            type="text"
            autoFocus
            value={url}
            onChange={(e) => onChangeUrl(e.target.value)}
            placeholder="https://youtube.com/watch?v=..., https://example.com/file.zip, or magnet:?..."
            className="flex-1 min-w-0 h-9 px-3 rounded-lg bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)] focus:outline-none focus:border-[var(--accent)]"
          />
          <button
            type="button"
            onClick={onProbe}
            disabled={probing || !url.trim()}
            className="vk-btn h-9 px-3 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)] flex items-center gap-1 disabled:opacity-50 shrink-0"
          >
            <Search className="w-3.5 h-3.5" />
            <span>{probing ? 'Probing…' : 'Probe'}</span>
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--text-muted)] pt-0.5">
          <span>Quick fill:</span>
          <button
            type="button"
            onClick={onFillLocalTest}
            title={`${INTERNAL_TEST_SCHEME}vektor-verify-24mb.bin?mb=24&speed=4`}
            className="vk-btn text-[var(--accent)] hover:underline"
          >
            24 MB Local Segmented Test
          </button>
          <span aria-hidden="true">·</span>
          <label className="vk-btn text-[var(--text-secondary)] hover:text-[var(--text-main)] hover:underline cursor-pointer inline-flex items-center gap-1">
            <Upload className="w-3 h-3" /> Upload .torrent
            <input
              type="file"
              accept=".torrent"
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) {
                  void onUploadTorrent(file, destinationDir.trim() || defaultTorrentDir)
                    .then(onCloseAfterTorrent)
                    .catch((err) => onError(err instanceof Error ? err.message : 'Invalid .torrent file.'));
                }
              }}
            />
          </label>
        </div>
        {isYouTubeCollectionUrl(url) && (
          <div className="mt-1.5 rounded-md bg-[var(--accent-soft)] border border-[var(--accent)]/40 px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px] text-[var(--text-main)]">
            <span className="flex items-center gap-1.5 truncate">
              <ListVideo className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
              <span>YouTube playlist or channel link detected.</span>
            </span>
            <button
              type="button"
              onClick={() => onSwitchToPlaylist(url.trim())}
              className="vk-btn px-2 py-0.5 rounded bg-[var(--accent)] text-[var(--accent-contrast)] font-semibold shrink-0"
            >
              Open in Playlist Tab
            </button>
          </div>
        )}
        {matchedPreset && (
          <div className="mt-1.5 rounded-md bg-[var(--accent-soft)] border border-[var(--accent)]/40 px-2.5 py-1.5 flex items-center gap-2 text-[11px] text-[var(--text-main)]">
            <KeyRound className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
            <span className="truncate">
              Matched site preset <span className="font-semibold">{matchedPreset.label || matchedPreset.domainPattern}</span> — saved credentials &amp; cookies will attach automatically.
            </span>
          </div>
        )}
      </div>

      {probe && (
        <div className="rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-subtle)] p-3 space-y-2 text-[11px] font-mono-tabular">
          {probe.youtubeInfo && (
            <div className="flex items-center gap-3 pb-2 border-b border-[var(--border-subtle)]">
              {probe.youtubeInfo.thumbnailUrl && /^https:\/\//i.test(probe.youtubeInfo.thumbnailUrl) && (
                <img
                  src={probe.youtubeInfo.thumbnailUrl}
                  alt={probe.youtubeInfo.title}
                  className="w-20 h-12 object-cover rounded border border-[var(--border-subtle)] shrink-0"
                />
              )}
              <div className="min-w-0 flex-1 space-y-0.5 font-sans">
                <div className="text-xs font-semibold text-[var(--text-main)] truncate">
                  {probe.youtubeInfo.title}
                </div>
                <div className="text-[11px] text-[var(--text-muted)] truncate">
                  {probe.youtubeInfo.author}
                  {probe.youtubeInfo.durationSeconds > 0 ? ` · ${formatEta(probe.youtubeInfo.durationSeconds)}` : ''}
                </div>
              </div>
            </div>
          )}
          <div className="flex justify-between gap-2">
            <span className="text-[var(--text-muted)]">Detected File</span>
            <span className="text-[var(--text-main)] truncate max-w-[260px]">{probe.filename || '—'}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-[var(--text-muted)]">Size / Resume</span>
            <span className="text-[var(--text-main)]">
              {probe.totalBytes > 0 ? formatBytes(probe.totalBytes) : 'Unknown'} · {probe.supportsResume ? 'Resumable' : 'Single stream'}
            </span>
          </div>
          {probe.isDuplicate && (
            <div className="text-[var(--warning)] pt-0.5">
              Warning: this URL or hash already exists in your downloads list.
            </div>
          )}
        </div>
      )}

      {detected !== 'magnet' ? (
        <>
          {detected === 'youtube' && (
            <YouTubeOptionsPanel
              youtubeFormat={youtubeFormat}
              youtubeQuality={youtubeQuality}
              ytSubtitles={ytSubtitles}
              ytSubtitleLang={ytSubtitleLang}
              ytSubtitleFormat={ytSubtitleFormat}
              probe={probe}
              onSelectFormat={onSelectYouTubeFormat}
              onChangeQuality={onChangeYouTubeQuality}
              onChangeSubtitles={onChangeYtSubtitles}
              onChangeSubtitleLang={onChangeYtSubtitleLang}
              onChangeSubtitleFormat={onChangeYtSubtitleFormat}
            />
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className={`space-y-1 ${detected === 'youtube' ? 'sm:col-span-2' : ''}`}>
              <span className="text-[11px] text-[var(--text-secondary)]">Save As (optional)</span>
              <input
                type="text"
                value={filename}
                onChange={(e) => onChangeFilename(e.target.value)}
                placeholder={detected === 'youtube' ? `Auto-detected video title (.${youtubeFormat})` : 'Auto-detected from URL'}
                className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
              />
            </label>
            {detected !== 'youtube' && (
              <label className="space-y-1">
                <span className="text-[11px] text-[var(--text-secondary)]">
                  Parallel Connections ({connections})
                </span>
                <input
                  type="range"
                  min={1}
                  max={16}
                  value={connections}
                  onChange={(e) => onChangeConnections(Number(e.target.value))}
                  className="w-full accent-[var(--accent)] mt-2"
                />
              </label>
            )}
          </div>

          {detected !== 'youtube' && (
            <label className="space-y-1 block">
              <span className="text-[11px] text-[var(--text-secondary)]">Expected SHA-256 Checksum (optional)</span>
              <input
                type="text"
                value={checksum}
                onChange={(e) => onChangeChecksum(e.target.value)}
                placeholder="64-character hex digest for post-download verification"
                className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
              />
            </label>
          )}

          <AdvancedHeadersPanel
            showAdvanced={showAdvanced}
            onToggleAdvanced={onToggleAdvanced}
            speedLimitKbps={speedLimitKbps}
            onChangeSpeedLimit={onChangeSpeedLimit}
            conflictPolicy={conflictPolicy}
            onChangeConflictPolicy={onChangeConflictPolicy}
            headersText={headersText}
            onChangeHeadersText={onChangeHeadersText}
            mirrorsText={mirrorsText}
            onChangeMirrorsText={onChangeMirrorsText}
            headerCount={headerCount}
            mirrorCount={mirrorCount}
          />

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <label className="inline-flex items-center gap-2 text-[var(--text-secondary)] cursor-pointer">
              <input
                type="checkbox"
                checked={startImmediately}
                onChange={(e) => onChangeStartImmediately(e.target.checked)}
                className="accent-[var(--accent)]"
              />
              <span>Start download immediately</span>
            </label>
            {!startImmediately && (
              <input
                type="datetime-local"
                value={scheduleTime}
                onChange={(e) => onChangeScheduleTime(e.target.value)}
                aria-label="Scheduled start date and time"
                className="h-8 px-2 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
              />
            )}
          </div>
        </>
      ) : (
        <label className="inline-flex items-center gap-2 text-[var(--text-secondary)] cursor-pointer">
          <input
            type="checkbox"
            checked={sequential}
            onChange={(e) => onChangeSequential(e.target.checked)}
            className="accent-[var(--accent)]"
          />
          <span>Download pieces sequentially</span>
        </label>
      )}

      <div className="space-y-1.5 pt-1 border-t border-[var(--border-subtle)]">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="modal-save-dir" className="text-[11px] font-medium text-[var(--text-secondary)]">
            Save To Folder
          </label>
          {folderTouched && (
            <button
              type="button"
              onClick={onResetFolderTouched}
              className="text-[10px] text-[var(--accent)] hover:underline"
            >
              Reset to auto-folder
            </button>
          )}
        </div>
        <div className="flex gap-2">
          <input
            id="modal-save-dir"
            type="text"
            value={destinationDir}
            onChange={(e) => onChangeDestinationDir(e.target.value)}
            className="flex-1 min-w-0 h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)] focus:outline-none focus:border-[var(--accent)]"
          />
          <button
            type="button"
            onClick={onOpenFolderPicker}
            className="vk-btn h-8 px-3 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)] flex items-center gap-1.5 shrink-0"
          >
            <FolderOpen className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>Browse…</span>
          </button>
        </div>
      </div>
    </>
  );
}

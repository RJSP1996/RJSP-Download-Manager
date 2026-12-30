import { useState, type FormEvent } from 'react';
import { Download, FolderOpen, Music, Upload, Video } from 'lucide-react';
import type { YouTubeFormat } from '../../shared/types';
import { detectLinkType, getProtocolLabel, INTERNAL_TEST_SCHEME } from '../../shared/utils';

interface DashboardQuickAddProps {
  askSaveLocation: boolean;
  error: string | null;
  onClearError: () => void;
  onSetError: (msg: string | null) => void;
  onQuickAdd: (url: string, opts?: { youtubeFormat?: YouTubeFormat; youtubeQuality?: string }) => Promise<void>;
  onUploadTorrentFile: (file: File) => Promise<void>;
  onOpenAddModal: () => void;
  onToggleAskSaveLocation: (next: boolean) => Promise<void>;
}

export function DashboardQuickAdd({
  askSaveLocation,
  error,
  onClearError,
  onSetError,
  onQuickAdd,
  onUploadTorrentFile,
  onOpenAddModal,
  onToggleAskSaveLocation,
}: DashboardQuickAddProps) {
  const [quickUrl, setQuickUrl] = useState('');
  const [youtubeFormat, setYoutubeFormat] = useState<YouTubeFormat>('mp4');
  const [submitting, setSubmitting] = useState(false);
  const [dragActive, setDragActive] = useState(false);

  const detected = detectLinkType(quickUrl);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = quickUrl.trim();
    if (!trimmed) {
      onSetError('Paste an HTTP, HTTPS, FTP, FTPS, YouTube, magnet, or .torrent link.');
      return;
    }
    if (detected === 'unknown') {
      onSetError('Unsupported link format. Use HTTP, HTTPS, FTP, FTPS, YouTube URL, magnet, or .torrent URLs.');
      return;
    }
    setSubmitting(true);
    onClearError();
    try {
      await onQuickAdd(trimmed, detected === 'youtube' ? { youtubeFormat } : undefined);
      setQuickUrl('');
    } catch (err) {
      onSetError(err instanceof Error ? err.message : 'Unable to start download.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleFileInput = async (file: File | null) => {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.torrent')) {
      onSetError('Select a valid .torrent file.');
      return;
    }
    onClearError();
    try {
      await onUploadTorrentFile(file);
    } catch (err) {
      onSetError(err instanceof Error ? err.message : 'Failed to parse .torrent file.');
    }
  };

  return (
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
      className={`rounded-xl bg-[var(--bg-card)] border p-3.5 sm:p-4 transition-colors ${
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
              if (error) onClearError();
            }}
            placeholder="https://youtube.com/watch?v=..., https://example.com/file.zip, or magnet:?..."
            className="flex-1 min-w-0 h-9 px-3 rounded-lg bg-[var(--bg-input)] border border-[var(--border)] text-sm text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)] transition-colors font-mono-tabular"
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
          <label className="sm:ml-auto inline-flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={askSaveLocation}
              onChange={(e) => void onToggleAskSaveLocation(e.target.checked)}
              className="accent-[var(--accent)]"
            />
            <FolderOpen className="w-3 h-3 text-[var(--accent)]" />
            <span>Ask where to save</span>
          </label>
        </div>
      </form>
    </section>
  );
}

import { useState, type FormEvent } from 'react';
import { Download, Search, Upload, X } from 'lucide-react';
import type { ProbeResult } from '../shared/types';
import { detectLinkType, formatBytes, getProtocolLabel, INTERNAL_TEST_SCHEME } from '../shared/utils';
import { api } from '../lib/api';

interface AddDownloadModalProps {
  open: boolean;
  defaultConnections: number;
  onClose: () => void;
  onAddDirect: (payload: {
    url: string;
    filename?: string;
    connections: number;
    checksumExpected?: string;
    scheduledAt?: number | null;
    startImmediately: boolean;
  }) => Promise<void>;
  onAddMagnet: (magnetUri: string, sequential: boolean) => Promise<void>;
  onUploadTorrent: (file: File) => Promise<void>;
}

export function AddDownloadModal({
  open,
  defaultConnections,
  onClose,
  onAddDirect,
  onAddMagnet,
  onUploadTorrent,
}: AddDownloadModalProps) {
  const [url, setUrl] = useState('');
  const [filename, setFilename] = useState('');
  const [connections, setConnections] = useState(defaultConnections);
  const [checksum, setChecksum] = useState('');
  const [scheduleTime, setScheduleTime] = useState('');
  const [startImmediately, setStartImmediately] = useState(true);
  const [sequential, setSequential] = useState(false);
  const [probing, setProbing] = useState(false);
  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const detected = detectLinkType(url);

  const handleProbe = async () => {
    if (!url.trim()) return;
    setProbing(true);
    setError(null);
    try {
      const result = await api.probeUrl(url.trim());
      setProbe(result);
      if (result.filename && !filename) setFilename(result.filename);
      if (!result.valid && result.error) setError(result.error);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to probe URL.');
    } finally {
      setProbing(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = url.trim();
    if (!trimmed) {
      setError('Enter a download URL or magnet link.');
      return;
    }
    if (detected === 'unknown') {
      setError('Unsupported link format.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      if (detected === 'magnet') {
        await onAddMagnet(trimmed, sequential);
      } else {
        const scheduledAt = !startImmediately && scheduleTime ? new Date(scheduleTime).getTime() : null;
        await onAddDirect({
          url: trimmed,
          filename: filename.trim() || undefined,
          connections,
          checksumExpected: checksum.trim() || undefined,
          scheduledAt: scheduledAt && Number.isFinite(scheduledAt) ? scheduledAt : null,
          startImmediately,
        });
      }
      setUrl('');
      setFilename('');
      setChecksum('');
      setScheduleTime('');
      setProbe(null);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add download.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Add new download"
    >
      <div className="w-full max-w-lg rounded-xl bg-[var(--bg-card)] border border-[var(--border)] shadow-2xl overflow-hidden">
        <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[var(--text-main)]">Add Download</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="vk-btn p-1 rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-main)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-4 space-y-4 text-xs">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label htmlFor="modal-url-input" className="text-[11px] font-medium text-[var(--text-secondary)]">
                URL or Magnet Link
              </label>
              {url.trim() && (
                <span className="text-[11px] font-mono-tabular text-[var(--accent)]">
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
                onChange={(e) => {
                  setUrl(e.target.value);
                  setProbe(null);
                  setError(null);
                }}
                placeholder="https://example.com/file.zip or magnet:?xt=urn:btih:..."
                className="flex-1 h-9 px-3 rounded-lg bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)] focus:outline-none focus:border-[var(--accent)]"
              />
              <button
                type="button"
                onClick={() => void handleProbe()}
                disabled={probing || !url.trim()}
                className="vk-btn h-9 px-3 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)] flex items-center gap-1 disabled:opacity-50"
              >
                <Search className="w-3.5 h-3.5" />
                <span>{probing ? 'Probing…' : 'Probe'}</span>
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--text-muted)] pt-0.5">
              <span>Quick fill:</span>
              <button
                type="button"
                onClick={() => {
                  setUrl(`${INTERNAL_TEST_SCHEME}vektor-verify-24mb.bin?mb=24&speed=4`);
                  setFilename('vektor-verify-24mb.bin');
                  setProbe(null);
                }}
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
                      void onUploadTorrent(file).then(onClose).catch((err) => setError(err instanceof Error ? err.message : 'Invalid .torrent file.'));
                    }
                  }}
                />
              </label>
            </div>
          </div>

          {probe && (
            <div className="rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-subtle)] p-3 space-y-1 text-[11px] font-mono-tabular">
              <div className="flex justify-between">
                <span className="text-[var(--text-muted)]">Detected File</span>
                <span className="text-[var(--text-main)] truncate max-w-[260px]">{probe.filename || '—'}</span>
              </div>
              <div className="flex justify-between">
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
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="text-[11px] text-[var(--text-secondary)]">Save As (optional)</span>
                  <input
                    type="text"
                    value={filename}
                    onChange={(e) => setFilename(e.target.value)}
                    placeholder="Auto-detected from URL"
                    className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-[var(--text-secondary)]">
                    Parallel Connections ({connections})
                  </span>
                  <input
                    type="range"
                    min={1}
                    max={16}
                    value={connections}
                    onChange={(e) => setConnections(Number(e.target.value))}
                    className="w-full accent-[var(--accent)] mt-2"
                  />
                </label>
              </div>

              <label className="space-y-1 block">
                <span className="text-[11px] text-[var(--text-secondary)]">Expected SHA-256 Checksum (optional)</span>
                <input
                  type="text"
                  value={checksum}
                  onChange={(e) => setChecksum(e.target.value)}
                  placeholder="64-character hex digest for post-download verification"
                  className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
                />
              </label>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <label className="inline-flex items-center gap-2 text-[var(--text-secondary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={startImmediately}
                    onChange={(e) => setStartImmediately(e.target.checked)}
                    className="accent-[var(--accent)]"
                  />
                  <span>Start download immediately</span>
                </label>
                {!startImmediately && (
                  <input
                    type="datetime-local"
                    value={scheduleTime}
                    onChange={(e) => setScheduleTime(e.target.value)}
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
                onChange={(e) => setSequential(e.target.checked)}
                className="accent-[var(--accent)]"
              />
              <span>Download pieces sequentially</span>
            </label>
          )}

          {error && (
            <p className="text-xs text-[var(--error)]" role="alert">
              {error}
            </p>
          )}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-subtle)]">
            <button
              type="button"
              onClick={onClose}
              className="vk-btn h-8 px-3.5 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)] text-[var(--text-main)] hover:bg-[var(--bg-hover)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="vk-btn h-8 px-4 rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] font-semibold flex items-center gap-1.5 hover:brightness-110 disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              <span>{submitting ? 'Adding…' : startImmediately || detected === 'magnet' ? 'Add & Start' : 'Schedule'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

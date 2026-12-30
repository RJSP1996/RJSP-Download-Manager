import { useEffect, useState } from 'react';
import { Archive, ArrowRightLeft, Copy, ExternalLink, Eye, FolderOpen, Gauge, Pause, Play, RotateCcw, ShieldCheck, X } from 'lucide-react';
import type { DownloadItem, MediaConvertFormat } from '../shared/types';
import {
  computeOverallProgress,
  formatBytes,
  formatEta,
  formatSpeed,
  getPreviewKind,
  getProtocolLabel,
} from '../shared/utils';

interface DownloadDetailDrawerProps {
  item: DownloadItem | null;
  onClose: () => void;
  onPause: (id: string) => Promise<void>;
  onResume: (id: string) => Promise<void>;
  onRestart: (id: string) => Promise<void>;
  onSetSpeedLimit?: (id: string, kbps: number) => Promise<void>;
  onExtractArchive?: (id: string) => Promise<void>;
  onVerify?: (id: string) => Promise<void>;
  onConvert?: (id: string, format: MediaConvertFormat, bitrateKbps?: number) => Promise<void>;
  onQueueConvert?: (id: string, format: MediaConvertFormat, bitrateKbps?: number) => Promise<void>;
  onRevealFolder: (item: DownloadItem) => void;
  onCopy?: (text: string, label: string) => void;
  onPreview?: (item: DownloadItem) => void;
}

export function DownloadDetailDrawer({
  item,
  onClose,
  onPause,
  onResume,
  onRestart,
  onSetSpeedLimit,
  onExtractArchive,
  onVerify,
  onConvert,
  onQueueConvert,
  onRevealFolder,
  onCopy,
  onPreview,
}: DownloadDetailDrawerProps) {
  const [speedCapDraft, setSpeedCapDraft] = useState('0');
  const [extracting, setExtracting] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [convertFormat, setConvertFormat] = useState<MediaConvertFormat>('mp3');
  const [convertBitrate, setConvertBitrate] = useState(192);
  const [converting, setConverting] = useState(false);

  useEffect(() => {
    if (item) {
      setSpeedCapDraft(String(item.speedLimitKbps ?? 0));
      setConvertFormat(item.filename.toLowerCase().endsWith('.mp3') ? 'wav' : 'mp3');
    }
  }, [item?.id, item?.speedLimitKbps, item?.filename]);

  if (!item) return null;

  const pct = computeOverallProgress(item.downloadedBytes, item.totalBytes);
  const isActive = item.status === 'downloading' || item.status === 'connecting' || item.status === 'verifying';
  const segments = item.segments ?? [];
  const canPreview = item.status === 'completed' && getPreviewKind(item.filename, item.mimeType) !== 'none';
  const canExtract = item.status === 'completed' && /(\.zip|\.tar\.gz|\.tgz|\.tar)$/i.test(item.filename);
  const canConvert =
    item.status === 'completed' &&
    Boolean(onConvert) &&
    (item.protocol === 'youtube' || /\.(mp4|mp3|wav|webm|mkv|m4a|flac|ogg|mov|avi)$/i.test(item.filename));

  return (
    <div
      className="fixed inset-y-0 right-0 z-40 w-full max-w-md bg-[var(--bg-secondary)] border-l border-[var(--border)] shadow-2xl flex flex-col"
      role="dialog"
      aria-label={`Details for ${item.filename}`}
    >
      <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-[var(--text-main)] truncate" title={item.filename}>
            {item.filename}
          </h2>
          <p className="text-[11px] text-[var(--text-muted)] font-mono-tabular mt-0.5">
            {getProtocolLabel(item.protocol)}
            {item.protocol === 'youtube' && item.youtubeFormat ? ` (${item.youtubeFormat.toUpperCase()}${item.youtubeQuality ? ` · ${item.youtubeQuality}` : ''})` : ''}
            {' · '}
            {item.category} · {item.status}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close download details"
          className="vk-btn p-1.5 rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-main)]"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-5 text-xs">
        {/* Progress */}
        <div className="space-y-2">
          <div className="flex items-center justify-between font-mono-tabular">
            <span className="text-[var(--text-secondary)]">
              {formatBytes(item.downloadedBytes)} / {item.totalBytes > 0 ? formatBytes(item.totalBytes) : '—'}
            </span>
            <span className="text-[var(--text-main)] font-semibold">{pct.toFixed(1)}%</span>
          </div>
          <div className="h-2 w-full rounded-full bg-[var(--bg-card)] overflow-hidden">
            <div
              className="h-full rounded-full transition-all duration-200"
              style={{
                width: `${pct}%`,
                backgroundColor: item.status === 'completed' ? 'var(--success)' : item.status === 'failed' ? 'var(--error)' : 'var(--accent)',
              }}
            />
          </div>
          <div className="flex items-center justify-between text-[11px] font-mono-tabular text-[var(--text-muted)]">
            <span>
              {item.stageLabel
                ? item.stageLabel
                : `Speed: ${isActive ? formatSpeed(item.speedBps) : '0 B/s'}`}
            </span>
            <span>
              ETA: {isActive ? (item.etaSeconds !== null ? formatEta(item.etaSeconds) : item.status === 'verifying' ? 'Calculating…' : '—') : '—'}
            </span>
          </div>
        </div>

        {/* Multi-connection Segments */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold text-[var(--text-main)]">
              Segments ({segments.length || item.connections})
            </h3>
            <span className="text-[11px] text-[var(--text-muted)] font-mono-tabular">
              {item.supportsResume ? 'Byte-range resume supported' : 'Single stream'}
            </span>
          </div>

          {segments.length === 0 ? (
            <div className="rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)] p-3 text-[var(--text-muted)]">
              Segments will appear once the server responds with byte-range headers.
            </div>
          ) : (
            <div className="space-y-2">
              {segments.map((seg) => {
                const segSize = seg.endByte >= seg.startByte ? seg.endByte - seg.startByte + 1 : 0;
                const segPct = segSize > 0 ? Math.min(100, (seg.downloadedBytes / segSize) * 100) : 0;
                return (
                  <div key={seg.segmentIndex} className="space-y-1">
                    <div className="flex items-center justify-between text-[11px] font-mono-tabular">
                      <span className="text-[var(--text-secondary)]">
                        #{seg.segmentIndex + 1} · {formatBytes(seg.downloadedBytes)} / {segSize > 0 ? formatBytes(segSize) : '—'}
                      </span>
                      <span className="text-[var(--text-muted)] capitalize">{seg.status}</span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-[var(--bg-card)] overflow-hidden">
                      <div
                        className="h-full rounded-full transition-all duration-150"
                        style={{
                          width: `${segPct}%`,
                          backgroundColor: seg.status === 'completed' ? 'var(--success)' : seg.status === 'paused' ? 'var(--warning)' : 'var(--accent)',
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Integrity & Metadata */}
        <div className="border-t border-[var(--border-subtle)] pt-4 space-y-2.5">
          <h3 className="font-semibold text-[var(--text-main)] flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>Integrity & Destination</span>
          </h3>
          <dl className="space-y-2">
            <div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[var(--text-muted)] text-[11px]">Source URL</dt>
                {onCopy && (
                  <button
                    type="button"
                    onClick={() => onCopy(item.url, 'source URL')}
                    className="vk-btn text-[10px] text-[var(--accent)] hover:underline inline-flex items-center gap-1"
                  >
                    <Copy className="w-3 h-3" /> Copy
                  </button>
                )}
              </div>
              <dd className="font-mono-tabular text-[var(--text-main)] break-all mt-0.5">{item.url}</dd>
            </div>
            <div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-[var(--text-muted)] text-[11px]">Destination Folder</dt>
                {onCopy && (
                  <button
                    type="button"
                    onClick={() => onCopy(`${item.destinationDir}/${item.filename}`, 'file path')}
                    className="vk-btn text-[10px] text-[var(--accent)] hover:underline inline-flex items-center gap-1"
                  >
                    <Copy className="w-3 h-3" /> Copy Path
                  </button>
                )}
              </div>
              <dd className="font-mono-tabular text-[var(--text-main)] break-all mt-0.5">{item.destinationDir}</dd>
            </div>
            {onSetSpeedLimit && item.status !== 'completed' && (
              <div className="pt-1">
                <dt className="text-[var(--text-muted)] text-[11px] flex items-center gap-1">
                  <Gauge className="w-3 h-3 text-[var(--accent)]" /> Per-Item Speed Cap (KB/s, 0 = unlimited)
                </dt>
                <dd className="flex items-center gap-2 mt-1">
                  <input
                    type="number"
                    min={0}
                    value={speedCapDraft}
                    onChange={(e) => setSpeedCapDraft(e.target.value)}
                    className="flex-1 h-7 px-2 rounded bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
                  />
                  <button
                    type="button"
                    onClick={() => void onSetSpeedLimit(item.id, Math.max(0, Number(speedCapDraft) || 0))}
                    className="vk-btn h-7 px-2.5 rounded bg-[var(--bg-card)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)]"
                  >
                    Apply
                  </button>
                </dd>
              </div>
            )}
            {item.mirrorUrls && item.mirrorUrls.length > 0 && (
              <div>
                <dt className="text-[var(--text-muted)] text-[11px]">Mirror URLs ({item.mirrorUrls.length})</dt>
                <dd className="font-mono-tabular text-[11px] text-[var(--text-secondary)] space-y-0.5 mt-0.5">
                  {item.mirrorUrls.map((m) => (
                    <div key={m} className="break-all">{m}</div>
                  ))}
                </dd>
              </div>
            )}
            {item.customHeaders && Object.keys(item.customHeaders).length > 0 && (
              <div>
                <dt className="text-[var(--text-muted)] text-[11px]">Custom HTTP Headers</dt>
                <dd className="font-mono-tabular text-[11px] text-[var(--text-secondary)] mt-0.5">
                  {Object.keys(item.customHeaders).join(', ')}
                </dd>
              </div>
            )}
            {item.checksumActual && (
              <div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-[var(--text-muted)] text-[11px]">
                    SHA-256 Checksum ({item.checksumVerified ? 'Verified' : 'Mismatch'})
                  </dt>
                  {onCopy && (
                    <button
                      type="button"
                      onClick={() => onCopy(item.checksumActual!, 'SHA-256 checksum')}
                      className="vk-btn text-[10px] text-[var(--accent)] hover:underline inline-flex items-center gap-1"
                    >
                      <Copy className="w-3 h-3" /> Copy
                    </button>
                  )}
                </div>
                <dd className={`font-mono-tabular break-all mt-0.5 text-[11px] ${item.checksumVerified ? 'text-[var(--success)]' : 'text-[var(--error)]'}`}>
                  {item.checksumActual}
                </dd>
              </div>
            )}
            {item.errorMessage && (
              <div className="rounded-lg bg-[var(--error)]/10 border border-[var(--error)]/30 p-2.5 text-[var(--error)]">
                {item.errorMessage}
              </div>
            )}
          </dl>
        </div>

        {/* Post-Download Format Converter */}
        {canConvert && onConvert && (
          <div className="border-t border-[var(--border-subtle)] pt-4 space-y-2.5">
            <h3 className="font-semibold text-[var(--text-main)] flex items-center gap-1.5">
              <ArrowRightLeft className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>Convert Format</span>
            </h3>
            <div className="rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)] p-3 space-y-2.5">
              <div className="grid grid-cols-4 gap-1.5">
                {(['mp4', 'mp3', 'wav', 'webm'] as MediaConvertFormat[]).map((fmt) => (
                  <button
                    key={fmt}
                    type="button"
                    onClick={() => setConvertFormat(fmt)}
                    className={`vk-btn h-7 rounded-md border text-[11px] font-semibold uppercase ${
                      convertFormat === fmt
                        ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-contrast)]'
                        : 'border-[var(--border)] bg-[var(--bg-input)] text-[var(--text-secondary)] hover:text-[var(--text-main)]'
                    }`}
                  >
                    {fmt}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2">
                {convertFormat === 'mp3' ? (
                  <select
                    aria-label="MP3 bitrate"
                    value={convertBitrate}
                    onChange={(e) => setConvertBitrate(Number(e.target.value) || 192)}
                    className="flex-1 h-7 px-2 rounded bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
                  >
                    <option value={320}>320 kbps</option>
                    <option value={192}>192 kbps</option>
                    <option value={128}>128 kbps</option>
                  </select>
                ) : (
                  <span className="flex-1 text-[11px] text-[var(--text-muted)]">
                    Saves a new .{convertFormat} copy in the same folder
                  </span>
                )}
                <button
                  type="button"
                  disabled={converting}
                  onClick={() => {
                    setConverting(true);
                    void onConvert(item.id, convertFormat, convertFormat === 'mp3' ? convertBitrate : undefined).finally(
                      () => setConverting(false),
                    );
                  }}
                  className="vk-btn h-7 px-3 rounded-md bg-[var(--accent)] text-[var(--accent-contrast)] font-semibold hover:brightness-110 disabled:opacity-50"
                >
                  {converting ? 'Starting…' : `Convert`}
                </button>
              </div>
              {onQueueConvert && (
                <button
                  type="button"
                  onClick={() =>
                    void onQueueConvert(item.id, convertFormat, convertFormat === 'mp3' ? convertBitrate : undefined)
                  }
                  className="vk-btn w-full h-7 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] text-[11px] font-medium text-[var(--text-main)] hover:bg-[var(--bg-hover)]"
                >
                  Send to Media Converter Queue ({convertFormat.toUpperCase()})
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Footer Actions */}
      <div className="p-3 border-t border-[var(--border-subtle)] flex items-center gap-2">
        {isActive ? (
          <button
            type="button"
            onClick={() => void onPause(item.id)}
            className="vk-btn flex-1 h-8 rounded-lg bg-[var(--bg-card)] border border-[var(--border)] text-xs font-medium text-[var(--text-main)] hover:bg-[var(--bg-hover)] flex items-center justify-center gap-1.5"
          >
            <Pause className="w-3.5 h-3.5 text-[var(--warning)]" /> Pause
          </button>
        ) : item.status === 'completed' ? (
          <>
            {canPreview && onPreview && (
              <button
                type="button"
                onClick={() => onPreview(item)}
                className="vk-btn h-8 px-3 rounded-lg bg-[var(--bg-card)] border border-[var(--accent)]/40 text-xs font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)] flex items-center gap-1.5"
              >
                <Eye className="w-3.5 h-3.5" /> Preview
              </button>
            )}
            {onVerify && (
              <button
                type="button"
                disabled={verifying}
                onClick={() => {
                  setVerifying(true);
                  void onVerify(item.id).finally(() => setVerifying(false));
                }}
                title="Verify SHA-256 / MD5 or sidecar checksum"
                className="vk-btn h-8 px-3 rounded-lg bg-[var(--bg-card)] border border-[var(--border)] text-xs font-medium text-[var(--text-main)] hover:bg-[var(--bg-hover)] flex items-center gap-1.5 disabled:opacity-50"
              >
                <ShieldCheck className="w-3.5 h-3.5 text-[var(--success)]" /> {verifying ? 'Checking…' : 'Verify'}
              </button>
            )}
            {canExtract && onExtractArchive && (
              <button
                type="button"
                disabled={extracting}
                onClick={() => {
                  setExtracting(true);
                  void onExtractArchive(item.id).finally(() => setExtracting(false));
                }}
                className="vk-btn h-8 px-3 rounded-lg bg-[var(--bg-card)] border border-[var(--warning)]/40 text-xs font-medium text-[var(--warning)] hover:bg-[var(--warning)]/10 flex items-center gap-1.5 disabled:opacity-50"
              >
                <Archive className="w-3.5 h-3.5" /> {extracting ? 'Extracting…' : 'Extract'}
              </button>
            )}
            <a
              href={`/api/downloads/${encodeURIComponent(item.id)}/file`}
              download={item.filename}
              className="vk-btn flex-1 h-8 rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] text-xs font-semibold flex items-center justify-center gap-1.5 hover:brightness-110"
            >
              <ExternalLink className="w-3.5 h-3.5" /> Save / Open
            </a>
            <button
              type="button"
              onClick={() => onRevealFolder(item)}
              className="vk-btn h-8 px-3 rounded-lg bg-[var(--bg-card)] border border-[var(--border)] text-xs font-medium text-[var(--text-main)] hover:bg-[var(--bg-hover)] flex items-center gap-1.5"
            >
              <FolderOpen className="w-3.5 h-3.5" /> Folder
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={() => void onResume(item.id)}
            className="vk-btn flex-1 h-8 rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] text-xs font-semibold flex items-center justify-center gap-1.5 hover:brightness-110"
          >
            <Play className="w-3.5 h-3.5" /> Resume
          </button>
        )}
        <button
          type="button"
          onClick={() => void onRestart(item.id)}
          className="vk-btn h-8 px-3 rounded-lg bg-[var(--bg-card)] border border-[var(--border)] text-xs font-medium text-[var(--text-main)] hover:bg-[var(--bg-hover)] flex items-center gap-1.5"
        >
          <RotateCcw className="w-3.5 h-3.5" /> Restart
        </button>
      </div>
    </div>
  );
}

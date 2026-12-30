import { useMemo, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  Clapperboard,
  Plus,
  RotateCcw,
  Trash2,
  XCircle,
} from 'lucide-react';
import type {
  ConversionJob,
  DownloadItem,
  MediaConvertFormat,
  VideoPreset,
} from '../shared/types';
import { formatBytes, formatEta } from '../shared/utils';

interface ConverterQueueViewProps {
  jobs: ConversionJob[];
  downloads: DownloadItem[];
  onEnqueue: (payload: {
    sourceDownloadId: string;
    format: MediaConvertFormat;
    bitrateKbps: number;
    videoPreset: VideoPreset;
  }) => Promise<void>;
  onCancel: (id: string) => Promise<void>;
  onRetry: (id: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onClearCompleted: () => Promise<void>;
  onNotify: (msg: string, tone?: 'success' | 'info' | 'error') => void;
}

const FORMATS: MediaConvertFormat[] = ['mp3', 'm4a', 'wav', 'flac', 'mp4', 'webm'];
const BITRATES = [128, 192, 256, 320];
const VIDEO_PRESETS: Array<{ id: VideoPreset; label: string }> = [
  { id: 'original', label: 'Original Res' },
  { id: '1080p', label: '1080p Max' },
  { id: '720p', label: '720p Max' },
  { id: '480p', label: '480p Max' },
];

export function ConverterQueueView({
  jobs,
  downloads,
  onEnqueue,
  onCancel,
  onRetry,
  onDelete,
  onClearCompleted,
  onNotify,
}: ConverterQueueViewProps) {
  const completedDownloads = useMemo(
    () => downloads.filter((d) => d.status === 'completed'),
    [downloads],
  );

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [format, setFormat] = useState<MediaConvertFormat>('mp3');
  const [bitrateKbps, setBitrateKbps] = useState(192);
  const [videoPreset, setVideoPreset] = useState<VideoPreset>('original');
  const [submitting, setSubmitting] = useState(false);

  const isVideoTarget = format === 'mp4' || format === 'webm';
  const validSelectedIds = useMemo(
    () => completedDownloads.filter((d) => selectedIds.has(d.id)).map((d) => d.id),
    [completedDownloads, selectedIds],
  );
  const allSelected = completedDownloads.length > 0 && validSelectedIds.length === completedDownloads.length;

  const toggleOne = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAll = () => {
    if (allSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(completedDownloads.map((d) => d.id)));
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (validSelectedIds.length === 0) {
      onNotify('Select one or more completed downloads to convert.', 'error');
      return;
    }
    setSubmitting(true);
    let queued = 0;
    let failed = 0;
    try {
      for (const sourceDownloadId of validSelectedIds) {
        try {
          await onEnqueue({
            sourceDownloadId,
            format,
            bitrateKbps,
            videoPreset: isVideoTarget ? videoPreset : 'original',
          });
          queued++;
        } catch {
          failed++;
        }
      }
      if (queued > 0) {
        onNotify(
          `Queued ${queued} conversion${queued === 1 ? '' : 's'} (${format.toUpperCase()})${failed > 0 ? ` — ${failed} failed` : ''}.`,
          failed > 0 ? 'info' : 'success',
        );
        setSelectedIds(new Set());
      } else {
        onNotify('Unable to queue selected conversions.', 'error');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const completedCount = jobs.filter((j) => j.status === 'completed' || j.status === 'cancelled').length;

  return (
    <div className="space-y-5 pb-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-[var(--text-main)]">Media Converter Queue</h1>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            Batch transcode completed downloads sequentially using built-in FFmpeg (MP3, M4A, WAV, FLAC, MP4, WebM)
          </p>
        </div>
        {completedCount > 0 && (
          <button
            type="button"
            onClick={() => void onClearCompleted()}
            className="vk-btn h-8 px-3 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)] text-xs text-[var(--text-secondary)] hover:text-[var(--text-main)] hover:bg-[var(--bg-hover)]"
          >
            Clear Finished ({completedCount})
          </button>
        )}
      </div>

      {/* Batch Add Job Form */}
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] p-4 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-[var(--text-main)] flex items-center gap-2">
            <Clapperboard className="w-4 h-4 text-[var(--accent)]" />
            <span>Batch Queue Media Conversion</span>
          </h2>
          {completedDownloads.length > 0 && (
            <button
              type="button"
              onClick={toggleAll}
              className="vk-btn text-[11px] font-medium text-[var(--accent)] hover:underline"
            >
              {allSelected ? 'Clear selection' : `Select all (${completedDownloads.length})`}
            </button>
          )}
        </div>

        {/* Multi-select completed downloads */}
        {completedDownloads.length === 0 ? (
          <div className="rounded-lg bg-[var(--bg-secondary)]/60 border border-[var(--border-subtle)] px-3 py-5 text-center text-xs text-[var(--text-muted)]">
            No completed downloads available yet. Finish a download to queue it for conversion.
          </div>
        ) : (
          <div className="rounded-lg bg-[var(--bg-secondary)]/40 border border-[var(--border-subtle)] max-h-48 overflow-y-auto divide-y divide-[var(--border-subtle)]/70">
            {completedDownloads.map((d) => {
              const checked = selectedIds.has(d.id);
              return (
                <label
                  key={d.id}
                  className={`flex items-center justify-between gap-3 px-3 py-2 text-xs cursor-pointer transition-colors ${
                    checked ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--bg-hover)]/40'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleOne(d.id)}
                      className="rounded border-[var(--border)] accent-[var(--accent)] shrink-0"
                    />
                    <span className="text-[var(--text-main)] truncate">{d.filename}</span>
                  </div>
                  <span className="text-[11px] font-mono-tabular text-[var(--text-muted)] shrink-0">
                    {formatBytes(d.totalBytes || d.downloadedBytes)}
                  </span>
                </label>
              );
            })}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs pt-1">
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--text-secondary)]">Target Format</span>
            <select
              value={format}
              onChange={(e) => setFormat(e.target.value as MediaConvertFormat)}
              className="w-full h-8 px-2 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
            >
              {FORMATS.map((f) => (
                <option key={f} value={f}>{f.toUpperCase()}</option>
              ))}
            </select>
          </label>
          {isVideoTarget ? (
            <label className="space-y-1">
              <span className="text-[11px] text-[var(--text-secondary)]">Resolution</span>
              <select
                value={videoPreset}
                onChange={(e) => setVideoPreset(e.target.value as VideoPreset)}
                className="w-full h-8 px-2 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
              >
                {VIDEO_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>{p.label}</option>
                ))}
              </select>
            </label>
          ) : (
            <label className="space-y-1">
              <span className="text-[11px] text-[var(--text-secondary)]">Audio Bitrate</span>
              <select
                value={bitrateKbps}
                onChange={(e) => setBitrateKbps(Number(e.target.value))}
                className="w-full h-8 px-2 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
              >
                {BITRATES.map((b) => (
                  <option key={b} value={b}>{b} kbps</option>
                ))}
              </select>
            </label>
          )}
          <div className="flex items-end">
            <button
              type="submit"
              disabled={submitting || validSelectedIds.length === 0}
              className="vk-btn w-full h-8 px-3 rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] font-semibold text-xs flex items-center justify-center gap-1.5 hover:brightness-110 disabled:opacity-50"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>
                {submitting
                  ? 'Queueing…'
                  : validSelectedIds.length > 1
                  ? `Queue ${validSelectedIds.length} Selected`
                  : 'Add to Queue'}
              </span>
            </button>
          </div>
        </div>
      </form>

      {/* Queue List */}
      <div className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] overflow-hidden">
        <div className="px-4 py-2.5 border-b border-[var(--border-subtle)] flex items-center justify-between">
          <h2 className="text-xs font-semibold text-[var(--text-main)]">
            Conversion Jobs ({jobs.length})
          </h2>
          <span className="text-[11px] text-[var(--text-muted)]">Processed sequentially</span>
        </div>

        {jobs.length === 0 ? (
          <div className="px-6 py-12 text-center space-y-1.5">
            <Clapperboard className="w-5 h-5 text-[var(--text-muted)] mx-auto" />
            <p className="text-sm font-medium text-[var(--text-main)]">Converter queue is empty</p>
            <p className="text-xs text-[var(--text-secondary)]">
              Check one or more completed downloads above, or send a file from the download details drawer.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-subtle)]">
            {jobs.map((job) => (
              <div key={job.id} className="px-4 py-3 space-y-2 hover:bg-[var(--bg-hover)]/35 transition-colors">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-xs">
                      <span className="font-semibold text-[var(--text-main)] truncate">{job.outputFilename}</span>
                      <span className="text-[10px] font-mono-tabular uppercase px-1.5 py-0.5 rounded bg-[var(--bg-secondary)] border border-[var(--border-subtle)] text-[var(--text-secondary)]">
                        {job.format}
                      </span>
                      {job.videoPreset !== 'original' && (
                        <span className="text-[10px] font-mono-tabular text-[var(--accent)]">{job.videoPreset}</span>
                      )}
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)] truncate mt-0.5">
                      From: {job.sourceName} ·{' '}
                      {job.errorMessage ? (
                        <span className="text-[var(--error)]">{job.errorMessage}</span>
                      ) : (
                        job.stageLabel
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {job.status === 'completed' && (
                      <span className="text-[11px] font-mono-tabular text-[var(--success)] flex items-center gap-1 mr-1">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        {formatBytes(job.outputBytes)}
                      </span>
                    )}
                    {(job.status === 'converting' || job.status === 'queued') && (
                      <button
                        type="button"
                        onClick={() => void onCancel(job.id)}
                        className="vk-btn h-7 px-2 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] text-[11px] text-[var(--warning)] hover:bg-[var(--bg-hover)] flex items-center gap-1"
                      >
                        <XCircle className="w-3 h-3" />
                        Cancel
                      </button>
                    )}
                    {(job.status === 'failed' || job.status === 'cancelled') && (
                      <button
                        type="button"
                        onClick={() => void onRetry(job.id)}
                        className="vk-btn h-7 px-2 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] text-[11px] text-[var(--accent)] hover:bg-[var(--bg-hover)] flex items-center gap-1"
                      >
                        <RotateCcw className="w-3 h-3" />
                        Retry
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void onDelete(job.id)}
                      aria-label="Remove conversion job"
                      className="vk-btn h-7 w-7 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--error)] hover:bg-[var(--error)]/10"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {(job.status === 'converting' || job.status === 'queued') && (
                  <div className="space-y-1">
                    <div className="h-1.5 rounded-full bg-[var(--bg-secondary)] overflow-hidden">
                      <div
                        className="h-full bg-[var(--accent)] transition-all duration-300"
                        style={{ width: `${Math.max(2, Math.min(100, job.progressPct))}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between text-[11px] font-mono-tabular text-[var(--text-secondary)]">
                      <span>{Math.round(job.progressPct)}%</span>
                      <span>
                        {job.speedMultiplier > 0 ? `${job.speedMultiplier.toFixed(1)}x` : ''}
                        {job.etaSeconds ? ` · ETA ${formatEta(job.etaSeconds)}` : ''}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

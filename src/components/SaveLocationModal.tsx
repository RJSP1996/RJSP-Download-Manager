import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Download, Folder, FolderOpen, HardDrive, Magnet, Music, Video, X } from 'lucide-react';
import type {
  AppSettings,
  DownloadCategory,
  FileConflictPolicy,
  ProbeResult,
  YouTubeFormat,
} from '../shared/types';
import {
  categorizeFile,
  detectLinkType,
  ensureMediaExtension,
  extractFilenameFromUrl,
  formatBytes,
  formatEta,
  getProtocolLabel,
  parseMagnetUri,
} from '../shared/utils';
import { api } from '../lib/api';
import { FolderPickerOverlay } from './FolderPickerOverlay';

export type PendingSaveTarget =
  | {
      kind: 'direct';
      url: string;
      filename?: string;
      youtubeFormat?: YouTubeFormat;
      youtubeQuality?: string;
      connections?: number;
      checksumExpected?: string;
      scheduledAt?: number | null;
      startImmediately?: boolean;
      speedLimitKbps?: number;
      customHeaders?: Record<string, string> | null;
      mirrorUrls?: string[];
      conflictPolicy?: FileConflictPolicy | null;
    }
  | {
      kind: 'magnet';
      magnetUri: string;
      sequential?: boolean;
      promptId?: string;
    }
  | {
      kind: 'torrent-file';
      fileName: string;
      contentBase64: string;
      totalBytes?: number;
      sequential?: boolean;
    };

interface SaveLocationModalProps {
  open: boolean;
  target: PendingSaveTarget | null;
  settings: AppSettings;
  onCancel: () => void;
  onConfirmDirect: (
    payload: {
      url: string;
      filename?: string;
      destinationDir: string;
      connections?: number;
      checksumExpected?: string;
      scheduledAt?: number | null;
      startImmediately?: boolean;
      speedLimitKbps?: number;
      customHeaders?: Record<string, string> | null;
      mirrorUrls?: string[];
      conflictPolicy?: FileConflictPolicy | null;
      youtubeFormat?: YouTubeFormat | null;
      youtubeQuality?: string | null;
    },
    dontAskAgain: boolean,
  ) => Promise<void>;
  onConfirmMagnet: (
    payload: { magnetUri: string; saveDir: string; sequential: boolean },
    dontAskAgain: boolean,
  ) => Promise<void>;
  onConfirmTorrentFile: (
    payload: { contentBase64: string; saveDir: string; sequential: boolean },
    dontAskAgain: boolean,
  ) => Promise<void>;
}

function joinFolder(base: string, sub: string): string {
  const sep = base.includes('\\') ? '\\' : '/';
  const clean = base.replace(/[\\/]+$/, '');
  return `${clean}${sep}${sub}`;
}

function resolveDefaultCategoryFolder(settings: AppSettings, category: DownloadCategory): string {
  const custom = settings.categoryFolderMap?.[category]?.trim();
  if (custom) return custom;
  const base = settings.defaultDownloadDir;
  return settings.categoryFoldersEnabled ? joinFolder(base, category) : base;
}

export function SaveLocationModal({
  open,
  target,
  settings,
  onCancel,
  onConfirmDirect,
  onConfirmMagnet,
  onConfirmTorrentFile,
}: SaveLocationModalProps) {
  const [saveDir, setSaveDir] = useState('');
  const [customDirTouched, setCustomDirTouched] = useState(false);
  const [filename, setFilename] = useState('');
  const [youtubeFormat, setYoutubeFormat] = useState<YouTubeFormat>('mp4');
  const [youtubeQuality, setYoutubeQuality] = useState('best');
  const [sequential, setSequential] = useState(false);
  const [conflictPolicy, setConflictPolicy] = useState<'default' | FileConflictPolicy>('default');
  const [dontAskAgain, setDontAskAgain] = useState(false);
  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [probing, setProbing] = useState(false);
  const [freeBytes, setFreeBytes] = useState<number | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const initializedTargetKeyRef = useRef<string | null>(null);
  const customDirTouchedRef = useRef(false);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const isTorrent = target?.kind === 'magnet' || target?.kind === 'torrent-file';
  const directProtocol = target?.kind === 'direct' ? detectLinkType(target.url) : 'unknown';
  const isYouTube = target?.kind === 'direct' && directProtocol === 'youtube';

  const parsedMagnet = useMemo(
    () => (target?.kind === 'magnet' ? parseMagnetUri(target.magnetUri) : null),
    [target],
  );

  const targetKey = !target
    ? null
    : target.kind === 'magnet'
      ? `magnet:${target.promptId ?? ''}:${target.magnetUri}`
      : target.kind === 'torrent-file'
        ? `torrent:${target.fileName}:${target.totalBytes ?? 0}`
        : `direct:${target.url}:${target.filename ?? ''}`;

  // Initialize fields once per opened target so live SSE snapshot updates never overwrite chosen folders
  useEffect(() => {
    if (!open || !target || !targetKey) {
      initializedTargetKeyRef.current = null;
      customDirTouchedRef.current = false;
      return;
    }
    if (initializedTargetKeyRef.current === targetKey) {
      return;
    }
    initializedTargetKeyRef.current = targetKey;
    customDirTouchedRef.current = false;

    const currentSettings = settingsRef.current;
    setError(null);
    setProbe(null);
    setCustomDirTouched(false);
    setDontAskAgain(false);
    setSubmitting(false);

    if (target.kind === 'magnet' || target.kind === 'torrent-file') {
      const magnetInfo = target.kind === 'magnet' ? parseMagnetUri(target.magnetUri) : null;
      setSaveDir(currentSettings.defaultTorrentDir);
      setSequential(Boolean(target.sequential));
      setFilename(target.kind === 'magnet' ? magnetInfo?.name || 'Torrent' : target.fileName.replace(/\.torrent$/i, ''));
      return;
    }

    const fmt = target.youtubeFormat ?? 'mp4';
    const qual = target.youtubeQuality || (fmt === 'mp3' ? '320kbps' : 'best');
    const proto = detectLinkType(target.url);
    setYoutubeFormat(fmt);
    setYoutubeQuality(qual);
    setConflictPolicy(target.conflictPolicy ?? 'default');

    const initialName = target.filename?.trim() || extractFilenameFromUrl(target.url);
    const cleanName = proto === 'youtube' ? ensureMediaExtension(initialName, fmt) : initialName;
    setFilename(cleanName);

    const cat: DownloadCategory =
      proto === 'youtube' ? (fmt === 'mp3' ? 'Audio' : 'Videos') : categorizeFile(cleanName);
    setSaveDir(resolveDefaultCategoryFolder(currentSettings, cat));

    let cancelled = false;
    setProbing(true);
    void api
      .probeUrl(target.url, target.customHeaders ?? null, proto === 'youtube' ? fmt : undefined)
      .then((res) => {
        if (cancelled) return;
        setProbe(res);
        if (res.filename && !target.filename) {
          const nextName =
            proto === 'youtube' ? ensureMediaExtension(res.filename, fmt) : res.filename;
          setFilename(nextName);
          if (!customDirTouchedRef.current) {
            const nextCat: DownloadCategory =
              proto === 'youtube' ? (fmt === 'mp3' ? 'Audio' : 'Videos') : categorizeFile(nextName);
            setSaveDir((prev) => (prev ? resolveDefaultCategoryFolder(settingsRef.current, nextCat) : prev));
          }
        }
      })
      .catch(() => {
        // Probe failures are non-fatal; user can still save & start
      })
      .finally(() => {
        if (!cancelled) setProbing(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, target, targetKey]);

  // Check free space at current saveDir
  useEffect(() => {
    if (!open || !saveDir.trim()) return;
    let cancelled = false;
    void api
      .browseStorage(saveDir.trim())
      .then((res) => {
        if (!cancelled) setFreeBytes(res.freeBytes > 0 ? res.freeBytes : null);
      })
      .catch(() => {
        if (!cancelled) setFreeBytes(null);
      });
    return () => {
      cancelled = true;
    };
  }, [open, saveDir]);

  useEffect(() => {
    if (!open || pickerOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, pickerOpen, onCancel]);

  if (!open || !target) return null;

  const quickFolders: Array<{ label: string; path: string }> = isTorrent
    ? [
        { label: 'Torrents Default', path: settings.defaultTorrentDir },
        { label: 'Main Downloads', path: settings.defaultDownloadDir },
        { label: 'Videos', path: resolveDefaultCategoryFolder(settings, 'Videos') },
        { label: 'Programs', path: resolveDefaultCategoryFolder(settings, 'Programs') },
      ]
    : [
        { label: 'Main Downloads', path: settings.defaultDownloadDir },
        { label: 'Videos', path: resolveDefaultCategoryFolder(settings, 'Videos') },
        { label: 'Audio', path: resolveDefaultCategoryFolder(settings, 'Audio') },
        { label: 'Documents', path: resolveDefaultCategoryFolder(settings, 'Documents') },
        { label: 'Programs', path: resolveDefaultCategoryFolder(settings, 'Programs') },
        { label: 'Compressed', path: resolveDefaultCategoryFolder(settings, 'Compressed') },
      ];

  const handleYouTubeFormatSwitch = (nextFmt: YouTubeFormat) => {
    setYoutubeFormat(nextFmt);
    setYoutubeQuality(nextFmt === 'mp3' ? '320kbps' : 'best');
    if (filename.trim()) {
      setFilename(ensureMediaExtension(filename.trim(), nextFmt));
    }
    if (!customDirTouched) {
      setSaveDir(resolveDefaultCategoryFolder(settings, nextFmt === 'mp3' ? 'Audio' : 'Videos'));
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const chosenDir = saveDir.trim();
    if (!chosenDir) {
      setError('Choose a destination folder.');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      if (target.kind === 'magnet') {
        await onConfirmMagnet(
          { magnetUri: target.magnetUri, saveDir: chosenDir, sequential },
          dontAskAgain,
        );
      } else if (target.kind === 'torrent-file') {
        await onConfirmTorrentFile(
          { contentBase64: target.contentBase64, saveDir: chosenDir, sequential },
          dontAskAgain,
        );
      } else {
        await onConfirmDirect(
          {
            url: target.url,
            filename: filename.trim() || undefined,
            destinationDir: chosenDir,
            connections: target.connections,
            checksumExpected: target.checksumExpected,
            scheduledAt: target.scheduledAt,
            startImmediately: target.startImmediately ?? true,
            speedLimitKbps: target.speedLimitKbps,
            customHeaders: target.customHeaders,
            mirrorUrls: target.mirrorUrls,
            conflictPolicy: conflictPolicy === 'default' ? null : conflictPolicy,
            youtubeFormat: isYouTube ? youtubeFormat : null,
            youtubeQuality: isYouTube ? youtubeQuality : null,
          },
          dontAskAgain,
        );
      }
      onCancel();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save to the selected folder.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      <div
        className="fixed inset-0 z-[60] flex items-center justify-center bg-black/65 p-4"
        role="dialog"
        aria-modal="true"
        aria-label={isTorrent ? 'Choose where to save torrent' : 'Choose where to save download'}
      >
        <div className="w-full max-w-lg rounded-xl bg-[var(--bg-card)] border border-[var(--border)] shadow-2xl overflow-hidden flex flex-col max-h-[92vh]">
          <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              {isTorrent ? (
                <Magnet className="w-4 h-4 text-purple-400 shrink-0" />
              ) : (
                <FolderOpen className="w-4 h-4 text-[var(--accent)] shrink-0" />
              )}
              <h2 className="text-sm font-semibold text-[var(--text-main)]">
                {isTorrent ? 'Save Torrent To…' : 'Save Download To…'}
              </h2>
            </div>
            <button
              type="button"
              onClick={onCancel}
              aria-label="Cancel save prompt"
              className="vk-btn p-1 rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-main)]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <form onSubmit={(e) => void handleSubmit(e)} className="p-4 space-y-4 text-xs overflow-y-auto">
            {/* Summary banner */}
            <div className="rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-subtle)] p-3 space-y-2">
              {probe?.youtubeInfo && (
                <div className="flex items-center gap-3 pb-2 border-b border-[var(--border-subtle)]">
                  {probe.youtubeInfo.thumbnailUrl && /^https:\/\//i.test(probe.youtubeInfo.thumbnailUrl) && (
                    <img
                      src={probe.youtubeInfo.thumbnailUrl}
                      alt={probe.youtubeInfo.title}
                      className="w-20 h-12 object-cover rounded border border-[var(--border-subtle)] shrink-0"
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="font-semibold text-[var(--text-main)] truncate">{probe.youtubeInfo.title}</div>
                    <div className="text-[11px] text-[var(--text-muted)] truncate">
                      {probe.youtubeInfo.author}
                      {probe.youtubeInfo.durationSeconds > 0 ? ` · ${formatEta(probe.youtubeInfo.durationSeconds)}` : ''}
                    </div>
                  </div>
                </div>
              )}

              <div className="flex items-center justify-between gap-2">
                <span className="px-1.5 py-0.5 rounded bg-[var(--bg-card)] border border-[var(--border-subtle)] font-mono-tabular text-[10px] text-[var(--accent)]">
                  {target.kind === 'magnet'
                    ? 'Magnet'
                    : target.kind === 'torrent-file'
                    ? '.torrent'
                    : getProtocolLabel(directProtocol)}
                </span>
                <span className="text-[11px] font-mono-tabular text-[var(--text-muted)]">
                  {probing
                    ? 'Inspecting link…'
                    : target.kind === 'magnet'
                    ? `${parsedMagnet?.trackers.length ?? 0} tracker(s)${
                        parsedMagnet?.exactLength ? ` · ${formatBytes(parsedMagnet.exactLength)}` : ''
                      }`
                    : target.kind === 'torrent-file'
                    ? target.totalBytes
                      ? formatBytes(target.totalBytes)
                      : 'Torrent file'
                    : probe && probe.totalBytes > 0
                    ? formatBytes(probe.totalBytes)
                    : 'Ready'}
                </span>
              </div>

              <div className="font-mono-tabular text-[11px] text-[var(--text-secondary)] truncate">
                {target.kind === 'magnet'
                  ? parsedMagnet?.name || target.magnetUri
                  : target.kind === 'torrent-file'
                  ? target.fileName
                  : target.url}
              </div>
            </div>

            {/* YouTube MP3 / MP4 quick selector if saving a YouTube video */}
            {isYouTube && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => handleYouTubeFormatSwitch('mp4')}
                    className={`vk-btn h-8 px-2.5 rounded-md border font-medium flex items-center justify-center gap-1.5 ${
                      youtubeFormat === 'mp4'
                        ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-contrast)]'
                        : 'border-[var(--border)] bg-[var(--bg-input)] text-[var(--text-secondary)] hover:text-[var(--text-main)]'
                    }`}
                  >
                    <Video className="w-3.5 h-3.5" />
                    <span>MP4 Video</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleYouTubeFormatSwitch('mp3')}
                    className={`vk-btn h-8 px-2.5 rounded-md border font-medium flex items-center justify-center gap-1.5 ${
                      youtubeFormat === 'mp3'
                        ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-contrast)]'
                        : 'border-[var(--border)] bg-[var(--bg-input)] text-[var(--text-secondary)] hover:text-[var(--text-main)]'
                    }`}
                  >
                    <Music className="w-3.5 h-3.5" />
                    <span>MP3 Audio</span>
                  </button>
                </div>
                <select
                  aria-label="YouTube quality"
                  value={youtubeQuality}
                  onChange={(e) => setYoutubeQuality(e.target.value)}
                  className="h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
                >
                  {youtubeFormat === 'mp3' ? (
                    <>
                      <option value="320kbps">320 kbps MP3 (Best Audio)</option>
                      <option value="192kbps">192 kbps MP3 (Balanced)</option>
                      <option value="128kbps">128 kbps MP3 (Compact)</option>
                    </>
                  ) : (
                    (probe?.youtubeInfo?.availableQualities?.length
                      ? probe.youtubeInfo.availableQualities
                      : ['best', '1080p', '720p', '480p', '360p']
                    ).map((q) => (
                      <option key={q} value={q}>
                        {q === 'best' ? 'Best Available MP4' : `${q} MP4`}
                      </option>
                    ))
                  )}
                </select>
              </div>
            )}

            {/* Save In Folder + Browse Overlay button */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="save-loc-dir" className="text-[11px] font-medium text-[var(--text-secondary)]">
                  Save To Folder
                </label>
                {freeBytes !== null && (
                  <span className="inline-flex items-center gap-1 text-[10px] font-mono-tabular text-[var(--text-muted)]">
                    <HardDrive className="w-3 h-3 text-[var(--accent)]" />
                    {formatBytes(freeBytes)} free
                  </span>
                )}
              </div>
              <div className="flex gap-2">
                <input
                  id="save-loc-dir"
                  type="text"
                  value={saveDir}
                  onChange={(e) => {
                    setSaveDir(e.target.value);
                    setCustomDirTouched(true);
                    customDirTouchedRef.current = true;
                  }}
                  className="flex-1 min-w-0 h-9 px-3 rounded-lg bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)] focus:outline-none focus:border-[var(--accent)]"
                />
                <button
                  type="button"
                  onClick={() => setPickerOpen(true)}
                  className="vk-btn h-9 px-3 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)] font-medium flex items-center gap-1.5 shrink-0"
                >
                  <FolderOpen className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span>Browse…</span>
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                {quickFolders.map((qf) => {
                  const active = saveDir.trim() === qf.path;
                  return (
                    <button
                      key={qf.label}
                      type="button"
                      onClick={() => {
                        setSaveDir(qf.path);
                        setCustomDirTouched(true);
                        customDirTouchedRef.current = true;
                      }}
                      className={`vk-btn px-2 py-0.5 rounded-md border text-[10px] flex items-center gap-1 ${
                        active
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] font-semibold'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-secondary)] text-[var(--text-secondary)] hover:text-[var(--text-main)]'
                      }`}
                    >
                      <Folder className="w-2.5 h-2.5" />
                      <span>{qf.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Filename or Torrent folder note */}
            {!isTorrent ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="space-y-1 block">
                  <span className="text-[11px] text-[var(--text-secondary)]">File Name</span>
                  <input
                    type="text"
                    value={filename}
                    onChange={(e) => setFilename(e.target.value)}
                    placeholder="Auto-detected"
                    className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
                  />
                </label>
                <label className="space-y-1 block">
                  <span className="text-[11px] text-[var(--text-secondary)]">If File Exists</span>
                  <select
                    value={conflictPolicy}
                    onChange={(e) => setConflictPolicy(e.target.value as 'default' | FileConflictPolicy)}
                    className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
                  >
                    <option value="default">Use Global Setting</option>
                    <option value="auto-rename">Auto-rename</option>
                    <option value="overwrite">Overwrite existing</option>
                    <option value="skip">Skip if exists</option>
                  </select>
                </label>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="text-[11px] text-[var(--text-muted)] font-mono-tabular truncate">
                  Torrent subfolder: {joinFolder(saveDir || settings.defaultTorrentDir, filename || 'Torrent')}
                </div>
                <label className="inline-flex items-center gap-2 text-[var(--text-secondary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={sequential}
                    onChange={(e) => setSequential(e.target.checked)}
                    className="accent-[var(--accent)]"
                  />
                  <span>Download pieces sequentially (stream-friendly order)</span>
                </label>
              </div>
            )}

            {error && (
              <p className="text-xs text-[var(--error)]" role="alert">
                {error}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[var(--border-subtle)]">
              <label className="inline-flex items-center gap-2 text-[11px] text-[var(--text-muted)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={dontAskAgain}
                  onChange={(e) => setDontAskAgain(e.target.checked)}
                  className="accent-[var(--accent)]"
                />
                <span>Use this folder &amp; don&apos;t ask again</span>
              </label>
              <div className="flex items-center gap-2 ml-auto">
                <button
                  type="button"
                  onClick={onCancel}
                  className="vk-btn h-8 px-3.5 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)] text-[var(--text-main)] hover:bg-[var(--bg-hover)]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting || !saveDir.trim()}
                  className="vk-btn h-8 px-4 rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] font-semibold flex items-center gap-1.5 hover:brightness-110 disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>{submitting ? 'Starting…' : isTorrent ? 'Add Torrent' : 'Start Download'}</span>
                </button>
              </div>
            </div>
          </form>
        </div>
      </div>

      <FolderPickerOverlay
        open={pickerOpen}
        initialDir={saveDir}
        title={isTorrent ? 'Select Torrent Save Folder' : 'Select Download Save Folder'}
        onCancel={() => setPickerOpen(false)}
        onSelect={(picked) => {
          setSaveDir(picked);
          setCustomDirTouched(true);
          customDirTouchedRef.current = true;
          setPickerOpen(false);
        }}
      />
    </>
  );
}

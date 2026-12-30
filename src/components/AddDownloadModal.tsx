import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { ChevronDown, ChevronRight, Download, FolderOpen, Globe, KeyRound, Layers, ListVideo, Music, Search, Subtitles, Upload, Video, X } from 'lucide-react';
import type { DownloadCategory, FileConflictPolicy, ProbeResult, SitePreset, YouTubeFormat, YouTubePlaylistInfo } from '../shared/types';
import {
  categorizeFile,
  detectLinkType,
  ensureMediaExtension,
  extractDownloadLinksFromText,
  findMatchingSitePreset,
  formatBytes,
  formatEta,
  getProtocolLabel,
  INTERNAL_TEST_SCHEME,
  isYouTubeCollectionUrl,
  parseCustomHeadersText,
  parseMirrorUrlsText,
  parsePlaylistRange,
} from '../shared/utils';
import { api } from '../lib/api';
import { FolderPickerOverlay } from './FolderPickerOverlay';

interface GrabCandidate {
  url: string;
  filename: string;
  protocol: string;
  category: string;
}

interface AddDownloadModalProps {
  open: boolean;
  initialUrl?: string;
  defaultConnections: number;
  defaultDownloadDir: string;
  defaultTorrentDir: string;
  categoryFoldersEnabled: boolean;
  categoryFolderMap?: Partial<Record<DownloadCategory, string>>;
  sitePresets?: SitePreset[];
  onClose: () => void;
  onAddDirect: (payload: {
    url: string;
    filename?: string;
    destinationDir?: string | null;
    connections: number;
    checksumExpected?: string;
    scheduledAt?: number | null;
    startImmediately: boolean;
    speedLimitKbps?: number;
    customHeaders?: Record<string, string> | null;
    mirrorUrls?: string[];
    conflictPolicy?: FileConflictPolicy | null;
    youtubeFormat?: YouTubeFormat | null;
    youtubeQuality?: string | null;
    youtubeSubtitles?: boolean;
    youtubeSubtitleLang?: string | null;
    youtubeSubtitleFormat?: 'srt' | 'vtt' | null;
  }) => Promise<void>;
  onAddBatch: (payload: {
    urls: string[];
    destinationDir?: string | null;
    connections: number;
    startImmediately: boolean;
    speedLimitKbps?: number;
    customHeaders?: Record<string, string> | null;
    conflictPolicy?: FileConflictPolicy | null;
  }) => Promise<void>;
  onAddMagnet: (magnetUri: string, sequential: boolean, saveDir?: string | null) => Promise<void>;
  onUploadTorrent: (file: File, saveDir?: string | null) => Promise<void>;
}

export function AddDownloadModal({
  open,
  initialUrl,
  defaultConnections,
  defaultDownloadDir,
  defaultTorrentDir,
  categoryFoldersEnabled,
  categoryFolderMap,
  sitePresets,
  onClose,
  onAddDirect,
  onAddBatch,
  onAddMagnet,
  onUploadTorrent,
}: AddDownloadModalProps) {
  const [mode, setMode] = useState<'single' | 'playlist' | 'batch'>('single');
  const [url, setUrl] = useState('');
  const [filename, setFilename] = useState('');
  const [connections, setConnections] = useState(defaultConnections);
  const [checksum, setChecksum] = useState('');
  const [scheduleTime, setScheduleTime] = useState('');
  const [startImmediately, setStartImmediately] = useState(true);
  const [sequential, setSequential] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [speedLimitKbps, setSpeedLimitKbps] = useState(0);
  const [headersText, setHeadersText] = useState('');
  const [mirrorsText, setMirrorsText] = useState('');
  const [conflictPolicy, setConflictPolicy] = useState<'default' | FileConflictPolicy>('default');
  const [youtubeFormat, setYoutubeFormat] = useState<YouTubeFormat>('mp4');
  const [youtubeQuality, setYoutubeQuality] = useState<string>('best');
  const [ytSubtitles, setYtSubtitles] = useState(false);
  const [ytSubtitleLang, setYtSubtitleLang] = useState('en');
  const [ytSubtitleFormat, setYtSubtitleFormat] = useState<'srt' | 'vtt'>('srt');
  const [destinationDir, setDestinationDir] = useState('');
  const [folderTouched, setFolderTouched] = useState(false);
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);

  const [probing, setProbing] = useState(false);
  const [probe, setProbe] = useState<ProbeResult | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // YouTube Playlist / Channel state
  const [playlistUrl, setPlaylistUrl] = useState('');
  const [probingPlaylist, setProbingPlaylist] = useState(false);
  const [playlistInfo, setPlaylistInfo] = useState<YouTubePlaylistInfo | null>(null);
  const [selectedPlaylistIds, setSelectedPlaylistIds] = useState<Set<string>>(new Set());
  const [playlistFormat, setPlaylistFormat] = useState<YouTubeFormat>('mp4');
  const [playlistQuality, setPlaylistQuality] = useState<string>('best');
  const [playlistFilter, setPlaylistFilter] = useState('');
  const [playlistRange, setPlaylistRange] = useState('');

  // Batch & Link Grabber state
  const [grabPageUrl, setGrabPageUrl] = useState('');
  const [batchRawText, setBatchRawText] = useState('');
  const [grabbing, setGrabbing] = useState(false);
  const [grabbedLinks, setGrabbedLinks] = useState<GrabCandidate[]>([]);
  const [selectedBatchUrls, setSelectedBatchUrls] = useState<Set<string>>(new Set());
  const [batchFilter, setBatchFilter] = useState<string>('All');

  useEffect(() => {
    if (open) {
      setFolderTouched(false);
      setDestinationDir(defaultDownloadDir);
      if (initialUrl) {
        if (isYouTubeCollectionUrl(initialUrl)) {
          setMode('playlist');
          setPlaylistUrl(initialUrl);
          setPlaylistInfo(null);
          setSelectedPlaylistIds(new Set());
        } else {
          setMode('single');
          setUrl(initialUrl);
        }
        setProbe(null);
        setError(null);
      }
    }
  }, [open, initialUrl, defaultDownloadDir]);

  const detectedForEffect = detectLinkType(url);

  useEffect(() => {
    if (!open || folderTouched) return;
    if (detectedForEffect === 'magnet') {
      setDestinationDir(defaultTorrentDir);
      return;
    }
    const targetName = filename.trim() || probe?.filename || (url.trim() ? url.trim() : '');
    const cat: DownloadCategory =
      detectedForEffect === 'youtube'
        ? youtubeFormat === 'mp3'
          ? 'Audio'
          : 'Videos'
        : targetName
        ? categorizeFile(targetName)
        : 'Other';
    const mapped = categoryFolderMap?.[cat]?.trim();
    if (mapped) {
      setDestinationDir(mapped);
    } else if (categoryFoldersEnabled && cat !== 'Other') {
      const sep = defaultDownloadDir.includes('\\') ? '\\' : '/';
      const clean = defaultDownloadDir.replace(/[\\/]+$/, '');
      setDestinationDir(`${clean}${sep}${cat}`);
    } else {
      setDestinationDir(defaultDownloadDir);
    }
  }, [
    open,
    folderTouched,
    detectedForEffect,
    youtubeFormat,
    filename,
    probe?.filename,
    url,
    defaultDownloadDir,
    defaultTorrentDir,
    categoryFoldersEnabled,
    categoryFolderMap,
  ]);

  const parsedHeaders = useMemo(() => parseCustomHeadersText(headersText), [headersText]);
  const parsedMirrors = useMemo(() => parseMirrorUrlsText(mirrorsText), [mirrorsText]);
  const matchedPreset = useMemo(
    () => (sitePresets && url.trim() ? findMatchingSitePreset(url.trim(), sitePresets) : null),
    [sitePresets, url],
  );

  const filteredBatchLinks = useMemo(() => {
    if (batchFilter === 'All') return grabbedLinks;
    return grabbedLinks.filter((l) => l.category === batchFilter);
  }, [grabbedLinks, batchFilter]);

  const filteredPlaylistItems = useMemo(() => {
    if (!playlistInfo) return [];
    const q = playlistFilter.trim().toLowerCase();
    const indexed = playlistInfo.items.map((item, index) => ({ item, index }));
    if (!q) return indexed;
    return indexed.filter(
      ({ item }) =>
        item.title.toLowerCase().includes(q) || (item.author || '').toLowerCase().includes(q),
    );
  }, [playlistInfo, playlistFilter]);

  const selectedPlaylistDuration = useMemo(() => {
    if (!playlistInfo) return 0;
    return playlistInfo.items.reduce(
      (sum, it) => (selectedPlaylistIds.has(it.videoId) ? sum + Math.max(0, it.durationSeconds || 0) : sum),
      0,
    );
  }, [playlistInfo, selectedPlaylistIds]);

  if (!open) return null;

  const detected = detectLinkType(url);

  const handleSelectYouTubeFormat = (nextFmt: YouTubeFormat) => {
    setYoutubeFormat(nextFmt);
    setYoutubeQuality(nextFmt === 'mp3' ? '320kbps' : 'best');
    if (filename.trim()) {
      setFilename(ensureMediaExtension(filename.trim(), nextFmt));
    }
    if (probe?.youtubeInfo) {
      setProbe((prev) =>
        prev
          ? {
              ...prev,
              filename: ensureMediaExtension(prev.youtubeInfo?.title || prev.filename, nextFmt),
              youtubeInfo: prev.youtubeInfo
                ? {
                    ...prev.youtubeInfo,
                    availableQualities: nextFmt === 'mp3' ? ['320kbps', '192kbps', '128kbps'] : prev.youtubeInfo.availableQualities,
                  }
                : undefined,
            }
          : null,
      );
    }
  };

  const handleProbe = async () => {
    if (!url.trim()) return;
    setProbing(true);
    setError(null);
    try {
      const headers = Object.keys(parsedHeaders).length > 0 ? parsedHeaders : null;
      const result = await api.probeUrl(url.trim(), headers, detected === 'youtube' ? youtubeFormat : undefined);
      setProbe(result);
      if (result.filename) {
        setFilename(
          detected === 'youtube'
            ? ensureMediaExtension(result.filename, youtubeFormat)
            : filename || result.filename,
        );
      }
      if (!result.valid && result.error) setError(result.error);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to probe URL.');
    } finally {
      setProbing(false);
    }
  };

  const handleGrabFromPage = async () => {
    const trimmed = grabPageUrl.trim();
    if (!trimmed) return;
    setGrabbing(true);
    setError(null);
    try {
      const res = await api.grabLinks({ sourceUrl: trimmed });
      setGrabbedLinks(res.links);
      setSelectedBatchUrls(new Set(res.links.map((l) => l.url)));
      if (res.links.length === 0) {
        setError('No downloadable HTTP, HTTPS, FTP, or magnet links found on that page.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to grab links from page.');
    } finally {
      setGrabbing(false);
    }
  };

  const handleExtractPastedText = (text: string) => {
    setBatchRawText(text);
    const extracted = extractDownloadLinksFromText(text);
    setGrabbedLinks(extracted);
    setSelectedBatchUrls(new Set(extracted.map((l) => l.url)));
    setError(null);
  };

  const handleProbePlaylist = async () => {
    const trimmed = playlistUrl.trim();
    if (!trimmed) return;
    setProbingPlaylist(true);
    setError(null);
    setPlaylistInfo(null);
    try {
      const info = await api.probeYouTubePlaylist(trimmed);
      setPlaylistInfo(info);
      setSelectedPlaylistIds(new Set(info.items.map((it) => it.videoId)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to probe YouTube playlist or channel.');
    } finally {
      setProbingPlaylist(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (mode === 'playlist') {
      if (!playlistInfo || selectedPlaylistIds.size === 0) {
        setError('Probe a YouTube playlist/channel and select at least one video.');
        return;
      }
      setSubmitting(true);
      setError(null);
      try {
        const chosen = playlistInfo.items.filter((it) => selectedPlaylistIds.has(it.videoId));
        for (const vid of chosen) {
          await onAddDirect({
            url: vid.url,
            filename: ensureMediaExtension(vid.title, playlistFormat),
            destinationDir: destinationDir.trim() || null,
            connections: 1,
            startImmediately,
            speedLimitKbps,
            customHeaders: Object.keys(parsedHeaders).length > 0 ? parsedHeaders : null,
            conflictPolicy: conflictPolicy === 'default' ? null : conflictPolicy,
            youtubeFormat: playlistFormat,
            youtubeQuality: playlistQuality,
            youtubeSubtitles: playlistFormat === 'mp4' ? ytSubtitles : false,
            youtubeSubtitleLang: playlistFormat === 'mp4' && ytSubtitles ? ytSubtitleLang : null,
            youtubeSubtitleFormat: playlistFormat === 'mp4' && ytSubtitles ? ytSubtitleFormat : null,
          });
        }
        setPlaylistUrl('');
        setPlaylistInfo(null);
        setSelectedPlaylistIds(new Set());
        setPlaylistFilter('');
        setPlaylistRange('');
        setYtSubtitles(false);
        onClose();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to queue playlist videos.');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (mode === 'batch') {
      const urls = Array.from(selectedBatchUrls);
      if (urls.length === 0) {
        setError('Select or paste at least one valid download link.');
        return;
      }
      setSubmitting(true);
      setError(null);
      try {
        await onAddBatch({
          urls,
          destinationDir: folderTouched && destinationDir.trim() ? destinationDir.trim() : null,
          connections,
          startImmediately,
          speedLimitKbps,
          customHeaders: Object.keys(parsedHeaders).length > 0 ? parsedHeaders : null,
          conflictPolicy: conflictPolicy === 'default' ? null : conflictPolicy,
        });
        setGrabPageUrl('');
        setBatchRawText('');
        setGrabbedLinks([]);
        setSelectedBatchUrls(new Set());
        onClose();
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Batch import failed.');
      } finally {
        setSubmitting(false);
      }
      return;
    }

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
        await onAddMagnet(trimmed, sequential, destinationDir.trim() || defaultTorrentDir);
      } else {
        const scheduledAt = !startImmediately && scheduleTime ? new Date(scheduleTime).getTime() : null;
        await onAddDirect({
          url: trimmed,
          filename: filename.trim() || undefined,
          destinationDir: destinationDir.trim() || null,
          connections,
          checksumExpected: checksum.trim() || undefined,
          scheduledAt: scheduledAt && Number.isFinite(scheduledAt) ? scheduledAt : null,
          startImmediately,
          speedLimitKbps,
          customHeaders: Object.keys(parsedHeaders).length > 0 ? parsedHeaders : null,
          mirrorUrls: parsedMirrors,
          conflictPolicy: conflictPolicy === 'default' ? null : conflictPolicy,
          youtubeFormat: detected === 'youtube' ? youtubeFormat : null,
          youtubeQuality: detected === 'youtube' ? youtubeQuality : null,
          youtubeSubtitles: detected === 'youtube' && youtubeFormat === 'mp4' ? ytSubtitles : false,
          youtubeSubtitleLang: detected === 'youtube' && youtubeFormat === 'mp4' && ytSubtitles ? ytSubtitleLang : null,
          youtubeSubtitleFormat: detected === 'youtube' && youtubeFormat === 'mp4' && ytSubtitles ? ytSubtitleFormat : null,
        });
      }
      setUrl('');
      setFilename('');
      setChecksum('');
      setScheduleTime('');
      setHeadersText('');
      setMirrorsText('');
      setSpeedLimitKbps(0);
      setConflictPolicy('default');
      setYoutubeFormat('mp4');
      setYoutubeQuality('best');
      setYtSubtitles(false);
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
      <div className="w-full max-w-xl rounded-xl bg-[var(--bg-card)] border border-[var(--border)] shadow-2xl overflow-hidden max-h-[92vh] flex flex-col">
        <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center justify-between">
          <div className="flex items-center gap-3">
            <h2 className="text-sm font-semibold text-[var(--text-main)]">Add Download</h2>
            <div className="inline-flex rounded-lg bg-[var(--bg-secondary)] p-0.5 border border-[var(--border-subtle)] text-[11px]">
              <button
                type="button"
                onClick={() => {
                  setMode('single');
                  setError(null);
                }}
                className={`vk-btn px-2.5 py-1 rounded-md font-medium ${
                  mode === 'single'
                    ? 'bg-[var(--accent)] text-[var(--accent-contrast)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-main)]'
                }`}
              >
                Single URL
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('playlist');
                  setError(null);
                }}
                className={`vk-btn px-2.5 py-1 rounded-md font-medium flex items-center gap-1 ${
                  mode === 'playlist'
                    ? 'bg-[var(--accent)] text-[var(--accent-contrast)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-main)]'
                }`}
              >
                <ListVideo className="w-3 h-3" /> Playlist
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('batch');
                  setError(null);
                }}
                className={`vk-btn px-2.5 py-1 rounded-md font-medium flex items-center gap-1 ${
                  mode === 'batch'
                    ? 'bg-[var(--accent)] text-[var(--accent-contrast)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-main)]'
                }`}
              >
                <Layers className="w-3 h-3" /> Batch / Grabber
              </button>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="vk-btn p-1 rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-main)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-4 space-y-4 text-xs overflow-y-auto">
          {mode === 'single' ? (
            <>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <label htmlFor="modal-url-input" className="text-[11px] font-medium text-[var(--text-secondary)]">
                    URL or Magnet Link (HTTP, HTTPS, FTP/FTPS, YouTube, Magnet)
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
                      const nextVal = e.target.value;
                      setUrl(nextVal);
                      setProbe(null);
                      setError(null);
                    }}
                    placeholder="https://youtube.com/watch?v=..., https://example.com/file.zip, or magnet:?..."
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
                          void onUploadTorrent(file, destinationDir.trim() || defaultTorrentDir)
                            .then(onClose)
                            .catch((err) => setError(err instanceof Error ? err.message : 'Invalid .torrent file.'));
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
                      onClick={() => {
                        setPlaylistUrl(url.trim());
                        setMode('playlist');
                        setPlaylistInfo(null);
                        setError(null);
                      }}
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
                  {detected === 'youtube' && (
                    <div className="rounded-lg bg-[var(--bg-secondary)] border border-[var(--accent)]/40 p-3 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold text-[var(--text-main)]">
                          YouTube Output Format
                        </span>
                        <span className="text-[10px] font-mono-tabular text-[var(--accent)]">
                          Saves to {youtubeFormat === 'mp3' ? 'Audio' : 'Videos'} folder
                        </span>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div className="grid grid-cols-2 gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleSelectYouTubeFormat('mp4')}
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
                            onClick={() => handleSelectYouTubeFormat('mp3')}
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
                      {youtubeFormat === 'mp4' && (
                        <div className="pt-2 border-t border-[var(--border-subtle)] flex flex-wrap items-center gap-2 text-[11px]">
                          <label className="inline-flex items-center gap-1.5 text-[var(--text-secondary)] cursor-pointer mr-auto">
                            <input
                              type="checkbox"
                              checked={ytSubtitles}
                              onChange={(e) => setYtSubtitles(e.target.checked)}
                              className="accent-[var(--accent)]"
                            />
                            <Subtitles className="w-3.5 h-3.5 text-[var(--accent)]" />
                            <span>Download subtitles / captions</span>
                          </label>
                          {ytSubtitles && (
                            <>
                              <select
                                aria-label="Subtitle language"
                                value={ytSubtitleLang}
                                onChange={(e) => setYtSubtitleLang(e.target.value)}
                                className="h-7 px-2 rounded bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
                              >
                                <option value="en">English (en)</option>
                                <option value="auto">Auto (en.*)</option>
                                <option value="es">Spanish (es)</option>
                                <option value="fr">French (fr)</option>
                                <option value="de">German (de)</option>
                                <option value="ja">Japanese (ja)</option>
                                <option value="ko">Korean (ko)</option>
                                <option value="pt">Portuguese (pt)</option>
                                <option value="zh">Chinese (zh)</option>
                                <option value="hi">Hindi (hi)</option>
                                <option value="tl">Filipino (tl)</option>
                              </select>
                              <select
                                aria-label="Subtitle format"
                                value={ytSubtitleFormat}
                                onChange={(e) => setYtSubtitleFormat(e.target.value as 'srt' | 'vtt')}
                                className="h-7 px-2 rounded bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)] uppercase"
                              >
                                <option value="srt">SRT</option>
                                <option value="vtt">VTT</option>
                              </select>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <label className={`space-y-1 ${detected === 'youtube' ? 'sm:col-span-2' : ''}`}>
                      <span className="text-[11px] text-[var(--text-secondary)]">Save As (optional)</span>
                      <input
                        type="text"
                        value={filename}
                        onChange={(e) => setFilename(e.target.value)}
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
                          onChange={(e) => setConnections(Number(e.target.value))}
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
                        onChange={(e) => setChecksum(e.target.value)}
                        placeholder="64-character hex digest for post-download verification"
                        className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
                      />
                    </label>
                  )}

                  {/* Collapsible Headers, Cookies, Mirrors & Speed Cap */}
                  <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-secondary)]/50">
                    <button
                      type="button"
                      onClick={() => setShowAdvanced((v) => !v)}
                      className="w-full px-3 py-2 flex items-center justify-between text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-main)]"
                    >
                      <span className="flex items-center gap-1.5">
                        {showAdvanced ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                        <span>Headers, Cookies, Mirrors &amp; Speed Limit</span>
                      </span>
                      <span className="font-mono-tabular text-[var(--text-muted)]">
                        {Object.keys(parsedHeaders).length > 0 ? `${Object.keys(parsedHeaders).length} hdr ` : ''}
                        {parsedMirrors.length > 0 ? `${parsedMirrors.length} mirror ` : ''}
                        {speedLimitKbps > 0 ? `${speedLimitKbps} KB/s` : ''}
                      </span>
                    </button>

                    {showAdvanced && (
                      <div className="px-3 pb-3 pt-1 space-y-3 border-t border-[var(--border-subtle)]">
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <label className="space-y-1 block">
                            <span className="text-[11px] text-[var(--text-secondary)]">Per-Item Speed Cap (KB/s, 0 = unlimited)</span>
                            <input
                              type="number"
                              min={0}
                              value={speedLimitKbps}
                              onChange={(e) => setSpeedLimitKbps(Math.max(0, Number(e.target.value) || 0))}
                              className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
                            />
                          </label>
                          <label className="space-y-1 block">
                            <span className="text-[11px] text-[var(--text-secondary)]">Duplicate File Handling</span>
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
                        <label className="space-y-1 block">
                          <span className="text-[11px] text-[var(--text-secondary)]">Custom HTTP Headers / Cookies (one per line: Key: Value)</span>
                          <textarea
                            rows={2}
                            value={headersText}
                            onChange={(e) => setHeadersText(e.target.value)}
                            placeholder={'Cookie: session=...\nReferer: https://example.com/\nAuthorization: Bearer ...'}
                            className="w-full p-2 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[11px] text-[var(--text-main)]"
                          />
                        </label>
                        <label className="space-y-1 block">
                          <span className="text-[11px] text-[var(--text-secondary)]">Mirror URLs (failover &amp; multi-source segment balancing)</span>
                          <textarea
                            rows={2}
                            value={mirrorsText}
                            onChange={(e) => setMirrorsText(e.target.value)}
                            placeholder={'https://mirror1.example.org/file.zip\nftps://mirror2.example.org/file.zip'}
                            className="w-full p-2 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[11px] text-[var(--text-main)]"
                          />
                        </label>
                      </div>
                    )}
                  </div>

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

              {/* Save To Destination Folder Selector */}
              <div className="space-y-1.5 pt-1 border-t border-[var(--border-subtle)]">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="modal-save-dir" className="text-[11px] font-medium text-[var(--text-secondary)]">
                    Save To Folder
                  </label>
                  {folderTouched && (
                    <button
                      type="button"
                      onClick={() => setFolderTouched(false)}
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
                    onChange={(e) => {
                      setDestinationDir(e.target.value);
                      setFolderTouched(true);
                    }}
                    className="flex-1 min-w-0 h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)] focus:outline-none focus:border-[var(--accent)]"
                  />
                  <button
                    type="button"
                    onClick={() => setFolderPickerOpen(true)}
                    className="vk-btn h-8 px-3 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)] flex items-center gap-1.5 shrink-0"
                  >
                    <FolderOpen className="w-3.5 h-3.5 text-[var(--accent)]" />
                    <span>Browse…</span>
                  </button>
                </div>
              </div>
            </>
          ) : mode === 'playlist' ? (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <label htmlFor="playlist-url-input" className="text-[11px] font-medium text-[var(--text-secondary)]">
                  YouTube Playlist or Channel URL
                </label>
                <div className="flex gap-2">
                  <input
                    id="playlist-url-input"
                    type="text"
                    value={playlistUrl}
                    onChange={(e) => {
                      setPlaylistUrl(e.target.value);
                      setError(null);
                    }}
                    placeholder="https://www.youtube.com/playlist?list=... or https://www.youtube.com/@channel"
                    className="flex-1 h-9 px-3 rounded-lg bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)] focus:outline-none focus:border-[var(--accent)]"
                  />
                  <button
                    type="button"
                    onClick={() => void handleProbePlaylist()}
                    disabled={probingPlaylist || !playlistUrl.trim()}
                    className="vk-btn h-9 px-3 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)] flex items-center gap-1 disabled:opacity-50"
                  >
                    <Search className="w-3.5 h-3.5" />
                    <span>{probingPlaylist ? 'Loading…' : 'Load'}</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-subtle)] p-2.5">
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setPlaylistFormat('mp4');
                      setPlaylistQuality('best');
                    }}
                    className={`vk-btn h-8 px-2.5 rounded-md border font-medium flex items-center justify-center gap-1.5 ${
                      playlistFormat === 'mp4'
                        ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-contrast)]'
                        : 'border-[var(--border)] bg-[var(--bg-input)] text-[var(--text-secondary)] hover:text-[var(--text-main)]'
                    }`}
                  >
                    <Video className="w-3.5 h-3.5" /> MP4
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPlaylistFormat('mp3');
                      setPlaylistQuality('320kbps');
                    }}
                    className={`vk-btn h-8 px-2.5 rounded-md border font-medium flex items-center justify-center gap-1.5 ${
                      playlistFormat === 'mp3'
                        ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-contrast)]'
                        : 'border-[var(--border)] bg-[var(--bg-input)] text-[var(--text-secondary)] hover:text-[var(--text-main)]'
                    }`}
                  >
                    <Music className="w-3.5 h-3.5" /> MP3
                  </button>
                </div>
                <select
                  aria-label="Playlist quality"
                  value={playlistQuality}
                  onChange={(e) => setPlaylistQuality(e.target.value)}
                  className="h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
                >
                  {playlistFormat === 'mp3' ? (
                    <>
                      <option value="320kbps">320 kbps MP3 (Best Audio)</option>
                      <option value="192kbps">192 kbps MP3 (Balanced)</option>
                      <option value="128kbps">128 kbps MP3 (Compact)</option>
                    </>
                  ) : (
                    <>
                      <option value="best">Best Available MP4</option>
                      <option value="1080p">1080p MP4</option>
                      <option value="720p">720p MP4</option>
                      <option value="480p">480p MP4</option>
                      <option value="360p">360p MP4</option>
                    </>
                  )}
                </select>
                {playlistFormat === 'mp4' && (
                  <div className="sm:col-span-2 pt-2 border-t border-[var(--border-subtle)] flex flex-wrap items-center gap-2 text-[11px]">
                    <label className="inline-flex items-center gap-1.5 text-[var(--text-secondary)] cursor-pointer mr-auto">
                      <input
                        type="checkbox"
                        checked={ytSubtitles}
                        onChange={(e) => setYtSubtitles(e.target.checked)}
                        className="accent-[var(--accent)]"
                      />
                      <Subtitles className="w-3.5 h-3.5 text-[var(--accent)]" />
                      <span>Include subtitles / captions</span>
                    </label>
                    {ytSubtitles && (
                      <>
                        <select
                          aria-label="Playlist subtitle language"
                          value={ytSubtitleLang}
                          onChange={(e) => setYtSubtitleLang(e.target.value)}
                          className="h-7 px-2 rounded bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
                        >
                          <option value="en">English (en)</option>
                          <option value="auto">Auto (en.*)</option>
                          <option value="es">Spanish (es)</option>
                          <option value="fr">French (fr)</option>
                          <option value="de">German (de)</option>
                          <option value="ja">Japanese (ja)</option>
                          <option value="ko">Korean (ko)</option>
                          <option value="pt">Portuguese (pt)</option>
                          <option value="zh">Chinese (zh)</option>
                          <option value="hi">Hindi (hi)</option>
                          <option value="tl">Filipino (tl)</option>
                        </select>
                        <select
                          aria-label="Playlist subtitle format"
                          value={ytSubtitleFormat}
                          onChange={(e) => setYtSubtitleFormat(e.target.value as 'srt' | 'vtt')}
                          className="h-7 px-2 rounded bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)] uppercase"
                        >
                          <option value="srt">SRT</option>
                          <option value="vtt">VTT</option>
                        </select>
                      </>
                    )}
                  </div>
                )}
              </div>

              {playlistInfo && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <div className="min-w-0">
                      <span className="font-semibold text-[var(--text-main)]">{playlistInfo.title}</span>
                      <span className="text-[var(--text-muted)] ml-2 font-mono-tabular">
                        {playlistInfo.author} · {selectedPlaylistIds.size}/{playlistInfo.itemCount} selected
                        {selectedPlaylistDuration > 0 ? ` · ${formatEta(selectedPlaylistDuration)}` : ''}
                      </span>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    <div className="relative flex-1 min-w-[140px]">
                      <Search className="w-3 h-3 text-[var(--text-muted)] absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={playlistFilter}
                        onChange={(e) => setPlaylistFilter(e.target.value)}
                        placeholder="Filter by title or author…"
                        aria-label="Filter playlist items"
                        className="w-full h-7 pl-6 pr-2 rounded bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)] placeholder:text-[var(--text-muted)]"
                      />
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <input
                        type="text"
                        value={playlistRange}
                        onChange={(e) => setPlaylistRange(e.target.value)}
                        placeholder="Range: 1-5, 8"
                        aria-label="Playlist item range"
                        className="w-28 h-7 px-2 rounded bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)] placeholder:text-[var(--text-muted)]"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const indices = parsePlaylistRange(playlistRange, playlistInfo.items.length);
                          const ids = new Set<string>();
                          for (const idx of indices) {
                            const vid = playlistInfo.items[idx];
                            if (vid) ids.add(vid.videoId);
                          }
                          setSelectedPlaylistIds(ids);
                        }}
                        className="vk-btn h-7 px-2 rounded bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)]"
                      >
                        Apply
                      </button>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <span className="text-[var(--text-muted)] font-mono-tabular">
                      Showing {filteredPlaylistItems.length} of {playlistInfo.items.length}
                    </span>
                    <div className="flex items-center gap-2.5 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedPlaylistIds((prev) => {
                            const next = new Set(prev);
                            for (const { item } of filteredPlaylistItems) next.add(item.videoId);
                            return next;
                          })
                        }
                        className="text-[var(--accent)] hover:underline"
                      >
                        Select visible
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedPlaylistIds(new Set(playlistInfo.items.map((it) => it.videoId)))}
                        className="text-[var(--accent)] hover:underline"
                      >
                        Select all
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedPlaylistIds((prev) => {
                            const next = new Set<string>();
                            for (const it of playlistInfo.items) {
                              if (!prev.has(it.videoId)) next.add(it.videoId);
                            }
                            return next;
                          })
                        }
                        className="text-[var(--text-secondary)] hover:underline"
                      >
                        Invert
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedPlaylistIds(new Set())}
                        className="text-[var(--text-muted)] hover:underline"
                      >
                        Clear
                      </button>
                    </div>
                  </div>
                  <div className="max-h-52 overflow-y-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-secondary)] divide-y divide-[var(--border-subtle)]">
                    {filteredPlaylistItems.length === 0 ? (
                      <div className="px-3 py-4 text-center text-[11px] text-[var(--text-muted)]">
                        No videos match "{playlistFilter}".
                      </div>
                    ) : (
                      filteredPlaylistItems.map(({ item: vid, index }) => {
                        const checked = selectedPlaylistIds.has(vid.videoId);
                        return (
                          <label
                            key={vid.videoId}
                            className="flex items-center gap-2.5 px-2.5 py-1.5 cursor-pointer hover:bg-[var(--bg-hover)]/40"
                          >
                            <span className="w-5 text-right font-mono-tabular text-[10px] text-[var(--text-muted)] shrink-0">
                              {index + 1}
                            </span>
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => {
                                setSelectedPlaylistIds((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(vid.videoId)) next.delete(vid.videoId);
                                  else next.add(vid.videoId);
                                  return next;
                                });
                              }}
                              className="accent-[var(--accent)] shrink-0"
                            />
                            {vid.thumbnailUrl && /^https:\/\//i.test(vid.thumbnailUrl) && (
                              <img
                                src={vid.thumbnailUrl}
                                alt=""
                                className="w-12 h-7 object-cover rounded shrink-0 border border-[var(--border-subtle)]"
                              />
                            )}
                            <div className="min-w-0 flex-1">
                              <div className="font-medium text-[var(--text-main)] truncate">{vid.title}</div>
                              <div className="text-[10px] font-mono-tabular text-[var(--text-muted)] truncate">
                                {vid.author}
                                {vid.durationSeconds > 0 ? ` · ${formatEta(vid.durationSeconds)}` : ''}
                              </div>
                            </div>
                          </label>
                        );
                      })
                    )}
                  </div>
                </div>
              )}

              <div className="space-y-1.5 pt-1 border-t border-[var(--border-subtle)]">
                <label htmlFor="playlist-save-dir" className="text-[11px] font-medium text-[var(--text-secondary)]">
                  Save To Folder
                </label>
                <div className="flex gap-2">
                  <input
                    id="playlist-save-dir"
                    type="text"
                    value={destinationDir}
                    onChange={(e) => {
                      setDestinationDir(e.target.value);
                      setFolderTouched(true);
                    }}
                    className="flex-1 min-w-0 h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)] focus:outline-none focus:border-[var(--accent)]"
                  />
                  <button
                    type="button"
                    onClick={() => setFolderPickerOpen(true)}
                    className="vk-btn h-8 px-3 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)] flex items-center gap-1.5 shrink-0"
                  >
                    <FolderOpen className="w-3.5 h-3.5 text-[var(--accent)]" />
                    <span>Browse…</span>
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {/* Grab from web page */}
              <div className="space-y-1">
                <span className="text-[11px] text-[var(--text-secondary)]">Grab Links from Web Page URL</span>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={grabPageUrl}
                    onChange={(e) => setGrabPageUrl(e.target.value)}
                    placeholder="https://releases.example.org/downloads/"
                    className="flex-1 h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
                  />
                  <button
                    type="button"
                    disabled={grabbing || !grabPageUrl.trim()}
                    onClick={() => void handleGrabFromPage()}
                    className="vk-btn h-8 px-3 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)] flex items-center gap-1 disabled:opacity-50"
                  >
                    <Globe className="w-3.5 h-3.5" />
                    <span>{grabbing ? 'Scanning…' : 'Grab Links'}</span>
                  </button>
                </div>
              </div>

              {/* Paste multi-line URLs or HTML */}
              <label className="space-y-1 block">
                <span className="text-[11px] text-[var(--text-secondary)]">Or Paste Multiple URLs / HTML Markup</span>
                <textarea
                  rows={3}
                  value={batchRawText}
                  onChange={(e) => handleExtractPastedText(e.target.value)}
                  placeholder="Paste one URL per line, magnet links, or raw HTML snippet..."
                  className="w-full p-2 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[11px] text-[var(--text-main)]"
                />
              </label>

              {grabbedLinks.length > 0 && (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1 text-[11px]">
                      {['All', 'Compressed', 'Programs', 'Videos', 'Documents', 'Torrents'].map((cat) => (
                        <button
                          key={cat}
                          type="button"
                          onClick={() => setBatchFilter(cat)}
                          className={`px-2 py-0.5 rounded border ${
                            batchFilter === cat
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                              : 'border-[var(--border-subtle)] text-[var(--text-muted)]'
                          }`}
                        >
                          {cat}
                        </button>
                      ))}
                    </div>
                    <div className="flex items-center gap-2 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setSelectedBatchUrls(new Set(filteredBatchLinks.map((l) => l.url)))}
                        className="text-[var(--accent)] hover:underline"
                      >
                        Select all ({filteredBatchLinks.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedBatchUrls(new Set())}
                        className="text-[var(--text-muted)] hover:underline"
                      >
                        Clear
                      </button>
                    </div>
                  </div>

                  <div className="max-h-44 overflow-y-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-secondary)] divide-y divide-[var(--border-subtle)]">
                    {filteredBatchLinks.map((link) => {
                      const checked = selectedBatchUrls.has(link.url);
                      return (
                        <label
                          key={link.url}
                          className="flex items-center gap-2 px-2.5 py-1.5 cursor-pointer hover:bg-[var(--bg-hover)]/40"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => {
                              setSelectedBatchUrls((prev) => {
                                const next = new Set(prev);
                                if (next.has(link.url)) next.delete(link.url);
                                else next.add(link.url);
                                return next;
                              });
                            }}
                            className="accent-[var(--accent)] shrink-0"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="font-medium text-[var(--text-main)] truncate">{link.filename}</div>
                            <div className="text-[10px] font-mono-tabular text-[var(--text-muted)] truncate">{link.url}</div>
                          </div>
                          <span className="text-[10px] font-mono-tabular text-[var(--accent)] shrink-0">
                            {link.category}
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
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
              disabled={
                submitting ||
                (mode === 'batch' && selectedBatchUrls.size === 0) ||
                (mode === 'playlist' && (!playlistInfo || selectedPlaylistIds.size === 0))
              }
              className="vk-btn h-8 px-4 rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] font-semibold flex items-center gap-1.5 hover:brightness-110 disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              <span>
                {submitting
                  ? 'Adding…'
                  : mode === 'playlist'
                  ? `Queue Selected (${selectedPlaylistIds.size})`
                  : mode === 'batch'
                  ? `Add ${selectedBatchUrls.size} Selected`
                  : startImmediately || detected === 'magnet'
                  ? 'Add & Start'
                  : 'Schedule'}
              </span>
            </button>
          </div>
        </form>
      </div>

      <FolderPickerOverlay
        open={folderPickerOpen}
        initialDir={destinationDir || defaultDownloadDir}
        title={detected === 'magnet' ? 'Select Torrent Save Folder' : 'Select Download Save Folder'}
        onCancel={() => setFolderPickerOpen(false)}
        onSelect={(picked) => {
          setDestinationDir(picked);
          setFolderTouched(true);
          setFolderPickerOpen(false);
        }}
      />
    </div>
  );
}

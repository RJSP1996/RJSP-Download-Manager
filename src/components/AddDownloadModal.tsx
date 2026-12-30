import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Download, Layers, ListVideo, X } from 'lucide-react';
import type { DownloadCategory, FileConflictPolicy, ProbeResult, SitePreset, YouTubeFormat, YouTubePlaylistInfo } from '../shared/types';
import {
  categorizeFile,
  detectLinkType,
  ensureMediaExtension,
  extractDownloadLinksFromText,
  findMatchingSitePreset,
  INTERNAL_TEST_SCHEME,
  isYouTubeCollectionUrl,
  parseCustomHeadersText,
  parseMirrorUrlsText,
} from '../shared/utils';
import { api } from '../lib/api';
import { FolderPickerOverlay } from './FolderPickerOverlay';
import type { AddDownloadMode, GrabCandidate } from './add-download/types';
import { SingleUrlTab } from './add-download/SingleUrlTab';
import { PlaylistTab } from './add-download/PlaylistTab';
import { BatchGrabberTab } from './add-download/BatchGrabberTab';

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
  const [mode, setMode] = useState<AddDownloadMode>('single');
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
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Add new download"
    >
      <div className="w-full max-w-xl rounded-xl bg-[var(--bg-card)] border border-[var(--border)] shadow-2xl overflow-hidden max-h-[92vh] flex flex-col">
        <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2.5 min-w-0">
            <h2 className="text-sm font-semibold text-[var(--text-main)] whitespace-nowrap">Add Download</h2>
            <div className="inline-flex rounded-lg bg-[var(--bg-secondary)] p-0.5 border border-[var(--border-subtle)] text-[11px]">
              <button
                type="button"
                onClick={() => {
                  setMode('single');
                  setError(null);
                }}
                className={`vk-btn px-2.5 py-1 rounded-md font-medium whitespace-nowrap ${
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
                className={`vk-btn px-2.5 py-1 rounded-md font-medium flex items-center gap-1 whitespace-nowrap ${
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
                className={`vk-btn px-2.5 py-1 rounded-md font-medium flex items-center gap-1 whitespace-nowrap ${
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
            className="vk-btn p-1 rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-main)] shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-4 space-y-4 text-xs overflow-y-auto">
          {mode === 'single' ? (
            <SingleUrlTab
              url={url}
              detected={detected}
              probing={probing}
              probe={probe}
              matchedPreset={matchedPreset}
              filename={filename}
              connections={connections}
              checksum={checksum}
              scheduleTime={scheduleTime}
              startImmediately={startImmediately}
              sequential={sequential}
              showAdvanced={showAdvanced}
              speedLimitKbps={speedLimitKbps}
              headersText={headersText}
              mirrorsText={mirrorsText}
              conflictPolicy={conflictPolicy}
              headerCount={Object.keys(parsedHeaders).length}
              mirrorCount={parsedMirrors.length}
              youtubeFormat={youtubeFormat}
              youtubeQuality={youtubeQuality}
              ytSubtitles={ytSubtitles}
              ytSubtitleLang={ytSubtitleLang}
              ytSubtitleFormat={ytSubtitleFormat}
              destinationDir={destinationDir}
              folderTouched={folderTouched}
              defaultTorrentDir={defaultTorrentDir}
              onChangeUrl={(nextVal) => {
                setUrl(nextVal);
                setProbe(null);
                setError(null);
              }}
              onProbe={() => void handleProbe()}
              onFillLocalTest={() => {
                setUrl(`${INTERNAL_TEST_SCHEME}vektor-verify-24mb.bin?mb=24&speed=4`);
                setFilename('vektor-verify-24mb.bin');
                setProbe(null);
              }}
              onUploadTorrent={onUploadTorrent}
              onSwitchToPlaylist={(nextPlaylistUrl) => {
                setPlaylistUrl(nextPlaylistUrl);
                setMode('playlist');
                setPlaylistInfo(null);
                setError(null);
              }}
              onChangeFilename={setFilename}
              onChangeConnections={setConnections}
              onChangeChecksum={setChecksum}
              onChangeScheduleTime={setScheduleTime}
              onChangeStartImmediately={setStartImmediately}
              onChangeSequential={setSequential}
              onToggleAdvanced={() => setShowAdvanced((v) => !v)}
              onChangeSpeedLimit={setSpeedLimitKbps}
              onChangeConflictPolicy={setConflictPolicy}
              onChangeHeadersText={setHeadersText}
              onChangeMirrorsText={setMirrorsText}
              onSelectYouTubeFormat={handleSelectYouTubeFormat}
              onChangeYouTubeQuality={setYoutubeQuality}
              onChangeYtSubtitles={setYtSubtitles}
              onChangeYtSubtitleLang={setYtSubtitleLang}
              onChangeYtSubtitleFormat={setYtSubtitleFormat}
              onChangeDestinationDir={(dir) => {
                setDestinationDir(dir);
                setFolderTouched(true);
              }}
              onResetFolderTouched={() => setFolderTouched(false)}
              onOpenFolderPicker={() => setFolderPickerOpen(true)}
              onError={setError}
              onCloseAfterTorrent={onClose}
            />
          ) : mode === 'playlist' ? (
            <PlaylistTab
              playlistUrl={playlistUrl}
              probingPlaylist={probingPlaylist}
              playlistInfo={playlistInfo}
              selectedPlaylistIds={selectedPlaylistIds}
              playlistFormat={playlistFormat}
              playlistQuality={playlistQuality}
              playlistFilter={playlistFilter}
              playlistRange={playlistRange}
              filteredPlaylistItems={filteredPlaylistItems}
              selectedPlaylistDuration={selectedPlaylistDuration}
              ytSubtitles={ytSubtitles}
              ytSubtitleLang={ytSubtitleLang}
              ytSubtitleFormat={ytSubtitleFormat}
              destinationDir={destinationDir}
              onChangePlaylistUrl={(val) => {
                setPlaylistUrl(val);
                setError(null);
              }}
              onProbePlaylist={() => void handleProbePlaylist()}
              onChangeFormat={(fmt) => {
                setPlaylistFormat(fmt);
                setPlaylistQuality(fmt === 'mp3' ? '320kbps' : 'best');
              }}
              onChangeQuality={setPlaylistQuality}
              onChangeSubtitles={setYtSubtitles}
              onChangeSubtitleLang={setYtSubtitleLang}
              onChangeSubtitleFormat={setYtSubtitleFormat}
              onChangeFilter={setPlaylistFilter}
              onChangeRange={setPlaylistRange}
              onUpdateSelection={setSelectedPlaylistIds}
              onChangeDestinationDir={(dir) => {
                setDestinationDir(dir);
                setFolderTouched(true);
              }}
              onOpenFolderPicker={() => setFolderPickerOpen(true)}
            />
          ) : (
            <BatchGrabberTab
              grabPageUrl={grabPageUrl}
              batchRawText={batchRawText}
              grabbing={grabbing}
              grabbedLinks={grabbedLinks}
              filteredBatchLinks={filteredBatchLinks}
              selectedBatchUrls={selectedBatchUrls}
              batchFilter={batchFilter}
              onChangeGrabPageUrl={setGrabPageUrl}
              onGrabFromPage={() => void handleGrabFromPage()}
              onExtractPastedText={handleExtractPastedText}
              onChangeBatchFilter={setBatchFilter}
              onUpdateSelection={setSelectedBatchUrls}
            />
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

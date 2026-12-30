import { useState, type FormEvent } from 'react';
import {
  Download,
  FilePlus2,
  FolderOpen,
  Info,
  Magnet,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { FilePriority, SpeedSample, TorrentItem } from '../shared/types';
import {
  computeOverallProgress,
  formatBytes,
  formatEta,
  formatRatio,
  formatRelativeTime,
  formatSpeed,
} from '../shared/utils';
import { api } from '../lib/api';
import { desktopSelectTorrentSource, isNativeDesktop } from '../lib/desktop';
import { SpeedChart } from './SpeedChart';

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error(`Failed to read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

interface TorrentsViewProps {
  title: string;
  torrents: TorrentItem[];
  globalSpeedHistory: SpeedSample[];
  engineNote: string;
  dhtNodes?: number;
  onAddMagnet: (magnetUri: string) => Promise<void>;
  onUploadTorrent: (file: File) => Promise<void>;
  onCreateTorrent: (payload: {
    name?: string;
    sourcePath?: string;
    uploadedFiles?: Array<{ relativePath: string; contentBase64: string }>;
    trackers?: string[];
    pieceLengthKb?: number;
    comment?: string;
    isPrivate?: boolean;
  }) => Promise<void>;
  onPause: (id: string) => Promise<void>;
  onResume: (id: string) => Promise<void>;
  onAnnounce: (id: string) => Promise<void>;
  onSetSequential: (id: string, seq: boolean) => Promise<void>;
  onSetSeedingLimits: (id: string, ratio: number, minutes: number) => Promise<void>;
  onSetFilePriority: (id: string, fileIndex: number, priority: FilePriority) => Promise<void>;
  onAddTracker: (id: string, url: string) => Promise<void>;
  onRemove: (item: TorrentItem) => void;
}

type InspectorTab = 'general' | 'files' | 'peers' | 'trackers' | 'pieces' | 'speed';

const DEFAULT_CREATE_TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
].join('\n');

export function TorrentsView({
  title,
  torrents,
  globalSpeedHistory,
  engineNote,
  dhtNodes = 0,
  onAddMagnet,
  onUploadTorrent,
  onCreateTorrent,
  onPause,
  onResume,
  onAnnounce,
  onSetSequential,
  onSetSeedingLimits,
  onSetFilePriority,
  onAddTracker,
  onRemove,
}: TorrentsViewProps) {
  const [selectedId, setSelectedId] = useState<string | null>(torrents[0]?.id ?? null);
  const [tab, setTab] = useState<InspectorTab>('general');
  const [magnetInput, setMagnetInput] = useState('');
  const [trackerInput, setTrackerInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [ratioDraft, setRatioDraft] = useState<string>('');
  const [seedMinsDraft, setSeedMinsDraft] = useState<string>('');

  // Create .torrent modal state
  const [createOpen, setCreateOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [createName, setCreateName] = useState('');
  const [createSourcePath, setCreateSourcePath] = useState('');
  const [createBrowserFiles, setCreateBrowserFiles] = useState<File[]>([]);
  const [createTrackersText, setCreateTrackersText] = useState(DEFAULT_CREATE_TRACKERS);
  const [createPieceKb, setCreatePieceKb] = useState<number>(0);
  const [createComment, setCreateComment] = useState('');
  const [createPrivate, setCreatePrivate] = useState(false);
  const native = isNativeDesktop();

  const selected = torrents.find((t) => t.id === selectedId) ?? torrents[0] ?? null;

  const handleMagnetSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!magnetInput.trim()) return;
    setError(null);
    try {
      await onAddMagnet(magnetInput.trim());
      setMagnetInput('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add magnet link.');
    }
  };

  const handleCreateSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!createSourcePath.trim() && createBrowserFiles.length === 0) {
      setCreateError('Select at least one local file or folder to package.');
      return;
    }
    setCreating(true);
    setCreateError(null);
    try {
      let uploadedFiles: Array<{ relativePath: string; contentBase64: string }> | undefined;
      if (!createSourcePath.trim() && createBrowserFiles.length > 0) {
        uploadedFiles = [];
        for (const f of createBrowserFiles) {
          const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
          uploadedFiles.push({
            relativePath: rel,
            contentBase64: await fileToBase64(f),
          });
        }
      }
      const trackers = createTrackersText
        .split(/[\r\n,]+/)
        .map((s) => s.trim())
        .filter((s) => s.startsWith('udp://') || s.startsWith('http://') || s.startsWith('https://'));

      await onCreateTorrent({
        name: createName.trim() || undefined,
        sourcePath: createSourcePath.trim() || undefined,
        uploadedFiles,
        trackers,
        pieceLengthKb: createPieceKb > 0 ? createPieceKb : undefined,
        comment: createComment.trim() || undefined,
        isPrivate: createPrivate,
      });

      setCreateOpen(false);
      setCreateName('');
      setCreateSourcePath('');
      setCreateBrowserFiles([]);
      setCreateComment('');
      setCreatePrivate(false);
      setCreatePieceKb(0);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Failed to create .torrent file.');
    } finally {
      setCreating(false);
    }
  };

  const handleAddTracker = async (e: FormEvent) => {
    e.preventDefault();
    if (!selected || !trackerInput.trim()) return;
    setError(null);
    try {
      await onAddTracker(selected.id, trackerInput.trim());
      setTrackerInput('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add tracker.');
    }
  };

  const handleSaveSeeding = async () => {
    if (!selected) return;
    const ratio = Number(ratioDraft || selected.ratioLimit);
    const mins = Number(seedMinsDraft || selected.seedTimeLimitMinutes);
    await onSetSeedingLimits(selected.id, Number.isFinite(ratio) ? ratio : 2, Number.isFinite(mins) ? mins : 1440);
    setRatioDraft('');
    setSeedMinsDraft('');
  };

  const inspectorTabs: Array<{ id: InspectorTab; label: string; color: string; border: string }> = [
    { id: 'general', label: 'General', color: 'text-sky-400', border: 'border-sky-400' },
    { id: 'files', label: `Files (${selected?.files.length ?? 0})`, color: 'text-orange-400', border: 'border-orange-400' },
    { id: 'peers', label: `Peers (${selected?.peerList.length ?? 0})`, color: 'text-teal-400', border: 'border-teal-400' },
    { id: 'trackers', label: `Trackers (${selected?.trackers.length ?? 0})`, color: 'text-lime-400', border: 'border-lime-400' },
    { id: 'pieces', label: 'Pieces', color: 'text-amber-400', border: 'border-amber-400' },
    { id: 'speed', label: 'Speed Graph', color: 'text-rose-400', border: 'border-rose-400' },
  ];

  return (
    <div className="space-y-4 pb-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-[var(--text-main)]">{title}</h1>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5 flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5">
              <Info className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
              <span>{engineNote}</span>
            </span>
            <span className="text-[11px] font-mono-tabular px-2 py-0.5 rounded bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--text-main)]">
              DHT Nodes: {dhtNodes}
            </span>
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setCreateError(null);
            setCreateOpen(true);
          }}
          className="vk-btn h-8 px-3 rounded-lg bg-[var(--bg-card)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-main)] flex items-center gap-1.5 whitespace-nowrap"
        >
          <FilePlus2 className="w-3.5 h-3.5 text-[var(--accent)]" />
          <span>Create .torrent</span>
        </button>
      </div>

      {/* Add Magnet / .torrent bar */}
      <form
        onSubmit={(e) => void handleMagnetSubmit(e)}
        className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] p-3 flex flex-col sm:flex-row gap-2"
      >
        <input
          type="text"
          value={magnetInput}
          onChange={(e) => {
            setMagnetInput(e.target.value);
            if (error) setError(null);
          }}
          placeholder="Paste magnet:?xt=urn:btih:... link"
          aria-label="Magnet URI input"
          className="flex-1 h-8 px-3 rounded-lg bg-[var(--bg-input)] border border-[var(--border)] text-xs font-mono-tabular text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
        />
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="submit"
            className="vk-btn h-8 px-3 rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] text-xs font-semibold flex items-center gap-1.5 hover:brightness-110 whitespace-nowrap"
          >
            <Magnet className="w-3.5 h-3.5" /> Add Magnet
          </button>
          <label className="vk-btn h-8 px-3 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)] text-xs font-medium text-[var(--text-main)] hover:bg-[var(--bg-hover)] flex items-center gap-1.5 cursor-pointer whitespace-nowrap">
            <Upload className="w-3.5 h-3.5" /> Upload .torrent
            <input
              type="file"
              accept=".torrent"
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void onUploadTorrent(file).catch((err) => setError(err instanceof Error ? err.message : 'Invalid .torrent file.'));
                e.target.value = '';
              }}
            />
          </label>
        </div>
      </form>

      {error && (
        <p className="text-xs text-[var(--error)]" role="alert">
          {error}
        </p>
      )}

      {/* Torrents Table */}
      <div className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] overflow-hidden">
        {torrents.length === 0 ? (
          <div className="px-6 py-12 text-center space-y-2">
            <p className="text-sm font-medium text-[var(--text-main)]">No torrents added</p>
            <p className="text-xs text-[var(--text-secondary)] max-w-md mx-auto">
              Add a magnet link, upload a .torrent file, or create your own .torrent to seed files over DHT, LPD, and public trackers.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[920px] text-xs">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-secondary)] text-[11px] font-medium text-[var(--text-secondary)]">
                  <th className="px-4 py-2.5">Name</th>
                  <th className="px-2 py-2.5 w-24 whitespace-nowrap">Size</th>
                  <th className="px-2 py-2.5 w-40 whitespace-nowrap">Progress</th>
                  <th className="px-2 py-2.5 w-20 text-right whitespace-nowrap">Down</th>
                  <th className="px-2 py-2.5 w-20 text-right whitespace-nowrap">Up</th>
                  <th className="px-2 py-2.5 w-28 text-right whitespace-nowrap">Seeds / Peers</th>
                  <th className="px-2 py-2.5 w-16 text-right whitespace-nowrap">Ratio</th>
                  <th className="px-2 py-2.5 w-20 text-right whitespace-nowrap">ETA</th>
                  <th className="px-4 py-2.5 w-36 text-right whitespace-nowrap">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {torrents.map((t) => {
                  const pct = computeOverallProgress(t.downloadedBytes, t.totalBytes);
                  const isSel = selected?.id === t.id;
                  return (
                    <tr
                      key={t.id}
                      onClick={() => setSelectedId(t.id)}
                      className={`cursor-pointer transition-colors ${
                        isSel ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--bg-hover)]/40'
                      }`}
                    >
                      <td className="px-4 py-3 max-w-[260px]">
                        <div className="font-medium text-[var(--text-main)] truncate" title={t.name}>{t.name}</div>
                        <div
                          className="text-[11px] text-[var(--text-muted)] truncate font-mono-tabular"
                          title={`${t.status} · ${t.trackerStatus}`}
                        >
                          {t.status} · {t.trackerStatus}
                        </div>
                      </td>
                      <td className="px-2 py-3 font-mono-tabular text-[var(--text-secondary)] whitespace-nowrap">
                        {t.totalBytes > 0 ? formatBytes(t.totalBytes) : '—'}
                      </td>
                      <td className="px-2 py-3">
                        <div className="flex items-center gap-2">
                          <div className="flex-1 h-1.5 rounded-full bg-[var(--bg-secondary)] overflow-hidden">
                            <div
                              className="h-full rounded-full"
                              style={{
                                width: `${pct}%`,
                                backgroundColor: t.status === 'seeding' ? 'var(--success)' : t.status === 'paused' ? 'var(--warning)' : 'var(--accent)',
                              }}
                            />
                          </div>
                          <span className="font-mono-tabular text-[11px] text-[var(--text-secondary)] w-10 text-right">
                            {pct.toFixed(0)}%
                          </span>
                        </div>
                      </td>
                      <td className="px-2 py-3 font-mono-tabular text-right text-[var(--text-secondary)] whitespace-nowrap">
                        {t.downSpeedBps > 0 ? formatSpeed(t.downSpeedBps) : '—'}
                      </td>
                      <td className="px-2 py-3 font-mono-tabular text-right text-[var(--text-secondary)] whitespace-nowrap">
                        {t.upSpeedBps > 0 ? formatSpeed(t.upSpeedBps) : '—'}
                      </td>
                      <td className="px-2 py-3 font-mono-tabular text-right text-[var(--text-secondary)] whitespace-nowrap">
                        {t.seeds} / {t.peers}
                      </td>
                      <td className="px-2 py-3 font-mono-tabular text-right text-[var(--text-secondary)] whitespace-nowrap">
                        {formatRatio(t.uploadedBytes, t.downloadedBytes)}
                      </td>
                      <td className="px-2 py-3 font-mono-tabular text-right text-[var(--text-secondary)] whitespace-nowrap">
                        {formatEta(t.etaSeconds)}
                      </td>
                      <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center justify-end gap-1">
                          {t.hasTorrentFile && (
                            <a
                              href={api.getTorrentFileUrl(t.id)}
                              download={`${t.name}.torrent`}
                              aria-label={`Download ${t.name}.torrent`}
                              title="Download .torrent file"
                              className="vk-btn w-7 h-7 rounded-md flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--accent)]"
                            >
                              <Download className="w-3.5 h-3.5" />
                            </a>
                          )}
                          {t.status === 'paused' ? (
                            <button
                              type="button"
                              onClick={() => void onResume(t.id)}
                              aria-label={`Resume ${t.name}`}
                              className="vk-btn w-7 h-7 rounded-md flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--accent)]"
                            >
                              <Play className="w-3.5 h-3.5" />
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => void onPause(t.id)}
                              aria-label={`Pause ${t.name}`}
                              className="vk-btn w-7 h-7 rounded-md flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--warning)]"
                            >
                              <Pause className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void onAnnounce(t.id)}
                            aria-label={`Re-announce ${t.name}`}
                            title="Re-announce trackers & DHT"
                            className="vk-btn w-7 h-7 rounded-md flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-main)]"
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onRemove(t)}
                            aria-label={`Remove ${t.name}`}
                            className="vk-btn w-7 h-7 rounded-md flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--error)]"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Detailed 6-Tab Inspector */}
      {selected && (
        <section className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] overflow-hidden">
          <div className="flex items-center gap-1 px-3 pt-2 border-b border-[var(--border-subtle)] overflow-x-auto bg-[var(--bg-secondary)]">
            {inspectorTabs.map((item) => {
              const isSelected = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  onClick={() => setTab(item.id)}
                  className={`vk-btn px-3 py-2 text-xs font-medium whitespace-nowrap border-b-2 transition-colors ${
                    isSelected
                      ? `${item.border} ${item.color} font-semibold`
                      : `${item.color} opacity-75 hover:opacity-100 border-transparent`
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </div>

          <div className="p-4 text-xs">
            {tab === 'general' && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <dl className="space-y-2.5">
                  <div>
                    <dt className="text-[11px] text-[var(--text-muted)]">Info Hash (SHA-1)</dt>
                    <dd className="font-mono-tabular text-[var(--text-main)] break-all mt-0.5">{selected.infoHash}</dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-[var(--text-muted)]">Save Location</dt>
                    <dd className="font-mono-tabular text-[var(--text-main)] break-all mt-0.5">{selected.savePath}</dd>
                  </div>
                  <div className="flex gap-8 pt-1">
                    <div>
                      <dt className="text-[11px] text-[var(--text-muted)]">Total Size</dt>
                      <dd className="font-mono-tabular text-[var(--text-main)] mt-0.5">{selected.totalBytes > 0 ? formatBytes(selected.totalBytes) : 'Pending metadata'}</dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-[var(--text-muted)]">Pieces</dt>
                      <dd className="font-mono-tabular text-[var(--text-main)] mt-0.5">
                        {selected.pieceCount > 0 ? `${selected.pieceCount} × ${formatBytes(selected.pieceLength, 0)}` : '—'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-[var(--text-muted)]">Availability</dt>
                      <dd className="font-mono-tabular text-[var(--text-main)] mt-0.5">{selected.availability.toFixed(2)}</dd>
                    </div>
                  </div>
                  {selected.hasTorrentFile && (
                    <div className="pt-1">
                      <a
                        href={api.getTorrentFileUrl(selected.id)}
                        download={`${selected.name}.torrent`}
                        className="vk-btn inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-main)]"
                      >
                        <Download className="w-3.5 h-3.5 text-[var(--accent)]" />
                        <span>Download .torrent File</span>
                      </a>
                    </div>
                  )}
                </dl>

                <div className="space-y-3 border-t md:border-t-0 md:border-l border-[var(--border-subtle)] pt-4 md:pt-0 md:pl-6">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="font-medium text-[var(--text-main)]">Sequential Downloading</div>
                      <div className="text-[11px] text-[var(--text-muted)]">Download pieces in order for media previewing</div>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={selected.sequential}
                      onClick={() => void onSetSequential(selected.id, !selected.sequential)}
                      className={`vk-btn w-10 h-5 rounded-full relative transition-colors ${
                        selected.sequential ? 'bg-[var(--accent)]' : 'bg-[var(--bg-hover)]'
                      }`}
                    >
                      <span
                        className={`w-4 h-4 rounded-full bg-white absolute top-0.5 transition-transform ${
                          selected.sequential ? 'translate-x-5' : 'translate-x-0.5'
                        }`}
                      />
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-3 pt-1">
                    <label className="space-y-1">
                      <span className="text-[11px] text-[var(--text-muted)]">Seed Ratio Limit</span>
                      <input
                        type="number"
                        step="0.1"
                        min="0"
                        value={ratioDraft || selected.ratioLimit}
                        onChange={(e) => setRatioDraft(e.target.value)}
                        className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-[11px] text-[var(--text-muted)]">Seed Time (min)</span>
                      <input
                        type="number"
                        min="0"
                        value={seedMinsDraft || selected.seedTimeLimitMinutes}
                        onChange={(e) => setSeedMinsDraft(e.target.value)}
                        className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
                      />
                    </label>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleSaveSeeding()}
                    className="vk-btn h-8 px-3 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)] font-medium"
                  >
                    Apply Seeding Policy
                  </button>
                </div>
              </div>
            )}

            {tab === 'files' && (
              selected.files.length === 0 ? (
                <p className="text-[var(--text-muted)] py-4">
                  File list is unavailable until metadata is retrieved from a .torrent file or peer swarm.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)]">
                        <th className="py-2 pr-3">File Path</th>
                        <th className="py-2 px-3 w-28 text-right">Size</th>
                        <th className="py-2 pl-3 w-36 text-right">Priority</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-subtle)]">
                      {selected.files.map((f) => (
                        <tr key={f.fileIndex}>
                          <td className="py-2 pr-3 font-mono-tabular text-[var(--text-main)]">{f.path}</td>
                          <td className="py-2 px-3 font-mono-tabular text-right text-[var(--text-secondary)]">
                            {formatBytes(f.sizeBytes)}
                          </td>
                          <td className="py-2 pl-3 text-right">
                            <select
                              aria-label={`Priority for ${f.path}`}
                              value={f.priority}
                              onChange={(e) => void onSetFilePriority(selected.id, f.fileIndex, e.target.value as FilePriority)}
                              className="h-7 px-2 rounded bg-[var(--bg-input)] border border-[var(--border)] text-xs text-[var(--text-main)]"
                            >
                              <option value="skip">Do not download</option>
                              <option value="low">Low</option>
                              <option value="normal">Normal</option>
                              <option value="high">High</option>
                            </select>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            )}

            {tab === 'peers' && (
              selected.peerList.length === 0 ? (
                <div className="py-4 text-[var(--text-secondary)] space-y-1">
                  <p className="font-medium text-[var(--text-main)]">No active peer connections yet</p>
                  <p className="text-[11px] text-[var(--text-muted)]">
                    Real peers appear here as soon as trackers return reachable endpoints and TCP handshakes complete.
                  </p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)]">
                        <th className="py-2 pr-3">IP : Port</th>
                        <th className="py-2 px-3">Client</th>
                        <th className="py-2 px-3 w-20 text-right">Progress</th>
                        <th className="py-2 px-3 w-24 text-right">Down</th>
                        <th className="py-2 px-3 w-24 text-right">Up</th>
                        <th className="py-2 pl-3 w-24 text-right">Flags</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-subtle)] font-mono-tabular">
                      {selected.peerList.map((peer) => (
                        <tr key={`${peer.address}:${peer.port}`}>
                          <td className="py-2 pr-3 text-[var(--text-main)]">{peer.address}:{peer.port}</td>
                          <td className="py-2 px-3 text-[var(--text-secondary)]">{peer.client}</td>
                          <td className="py-2 px-3 text-right text-[var(--text-secondary)]">{peer.progress.toFixed(0)}%</td>
                          <td className="py-2 px-3 text-right text-[var(--accent)]">{peer.downSpeedBps > 0 ? formatSpeed(peer.downSpeedBps) : '—'}</td>
                          <td className="py-2 px-3 text-right text-[var(--success)]">{peer.upSpeedBps > 0 ? formatSpeed(peer.upSpeedBps) : '—'}</td>
                          <td className="py-2 pl-3 text-right text-[var(--text-muted)]">{peer.flags}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            )}

            {tab === 'trackers' && (
              <div className="space-y-3">
                <form onSubmit={(e) => void handleAddTracker(e)} className="flex gap-2">
                  <input
                    type="text"
                    value={trackerInput}
                    onChange={(e) => setTrackerInput(e.target.value)}
                    placeholder="udp://tracker.example.org:1337/announce"
                    className="flex-1 h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
                  />
                  <button
                    type="submit"
                    className="vk-btn h-8 px-3 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)] flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add Tracker
                  </button>
                </form>

                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)]">
                        <th className="py-2 pr-3">URL</th>
                        <th className="py-2 px-3 w-24">Status</th>
                        <th className="py-2 px-3 w-20 text-right">Seeds</th>
                        <th className="py-2 px-3 w-20 text-right">Peers</th>
                        <th className="py-2 px-3 w-28">Last Announce</th>
                        <th className="py-2 pl-3">Message</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-subtle)]">
                      {selected.trackers.map((tr) => (
                        <tr key={tr.url}>
                          <td className="py-2 pr-3 font-mono-tabular text-[var(--text-main)] break-all">{tr.url}</td>
                          <td className={`py-2 px-3 capitalize font-medium ${tr.status === 'working' ? 'text-[var(--success)]' : tr.status === 'error' ? 'text-[var(--error)]' : 'text-[var(--text-muted)]'}`}>
                            {tr.status}
                          </td>
                          <td className="py-2 px-3 text-right font-mono-tabular text-[var(--text-secondary)]">{tr.seeds}</td>
                          <td className="py-2 px-3 text-right font-mono-tabular text-[var(--text-secondary)]">{tr.peers}</td>
                          <td className="py-2 px-3 font-mono-tabular text-[var(--text-muted)]">{formatRelativeTime(tr.lastAnnounce)}</td>
                          <td className="py-2 pl-3 text-[var(--text-secondary)]">{tr.message}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {tab === 'pieces' && (
              <div className="space-y-3">
                <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)] font-mono-tabular">
                  <span>Total pieces: {selected.pieceCount || 0}</span>
                  <span>Piece length: {selected.pieceLength > 0 ? formatBytes(selected.pieceLength, 0) : '—'}</span>
                </div>
                {selected.pieceCount > 0 ? (
                  <div className="grid grid-cols-16 sm:grid-cols-32 gap-1">
                    {Array.from({ length: Math.min(selected.pieceCount, 96) }).map((_, i) => {
                      const hex = selected.piecesHex || '';
                      const byteIndex = Math.floor(i / 8);
                      const byteVal = hex.length >= (byteIndex + 1) * 2
                        ? parseInt(hex.slice(byteIndex * 2, byteIndex * 2 + 2), 16)
                        : 0;
                      const isHave = (byteVal & (1 << (7 - (i % 8)))) !== 0;
                      return (
                        <div
                          key={i}
                          title={`Piece #${i} · ${isHave ? 'Verified' : 'Pending'}`}
                          className={`h-3 rounded-[2px] border ${
                            isHave
                              ? 'bg-[var(--accent)] border-[var(--accent)]'
                              : 'bg-[var(--bg-secondary)] border-[var(--border-subtle)]'
                          }`}
                        />
                      );
                    })}
                  </div>
                ) : (
                  <p className="text-[var(--text-muted)]">Piece bitfield appears once .torrent metadata is loaded.</p>
                )}
              </div>
            )}

            {tab === 'speed' && (
              <SpeedChart samples={selected.speedHistory.length > 1 ? selected.speedHistory : globalSpeedHistory} height={150} />
            )}
          </div>
        </section>
      )}

      {/* Create .torrent Modal */}
      {createOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Create new .torrent file"
        >
          <div className="w-full max-w-lg rounded-xl bg-[var(--bg-card)] border border-[var(--border)] shadow-2xl overflow-hidden max-h-[92vh] flex flex-col">
            <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <FilePlus2 className="w-4 h-4 text-[var(--accent)]" />
                <h2 className="text-sm font-semibold text-[var(--text-main)]">Create &amp; Seed .torrent</h2>
              </div>
              <button
                type="button"
                onClick={() => setCreateOpen(false)}
                aria-label="Close create torrent dialog"
                className="vk-btn p-1 rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-main)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={(e) => void handleCreateSubmit(e)} className="p-4 space-y-3.5 text-xs overflow-y-auto">
              <div className="space-y-1.5">
                <span className="text-[11px] font-medium text-[var(--text-secondary)]">Source File or Folder</span>
                {native ? (
                  <div className="space-y-2">
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={createSourcePath}
                        onChange={(e) => {
                          setCreateSourcePath(e.target.value);
                          setCreateBrowserFiles([]);
                        }}
                        placeholder="Select a file or folder on your PC…"
                        className="flex-1 h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          void desktopSelectTorrentSource('file').then((picked) => {
                            if (picked) {
                              setCreateSourcePath(picked);
                              setCreateBrowserFiles([]);
                              if (!createName) {
                                const seg = picked.split(/[\\/]/).pop() ?? '';
                                setCreateName(seg);
                              }
                            }
                          })
                        }
                        className="vk-btn h-8 px-2.5 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)] whitespace-nowrap"
                      >
                        Pick File
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void desktopSelectTorrentSource('folder').then((picked) => {
                            if (picked) {
                              setCreateSourcePath(picked);
                              setCreateBrowserFiles([]);
                              if (!createName) {
                                const seg = picked.split(/[\\/]/).pop() ?? '';
                                setCreateName(seg);
                              }
                            }
                          })
                        }
                        className="vk-btn h-8 px-2.5 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)] flex items-center gap-1 whitespace-nowrap"
                      >
                        <FolderOpen className="w-3.5 h-3.5" /> Pick Folder
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="flex flex-wrap gap-2">
                      <label className="vk-btn h-8 px-3 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)] inline-flex items-center gap-1.5 cursor-pointer">
                        <Upload className="w-3.5 h-3.5" /> Select Files
                        <input
                          type="file"
                          multiple
                          className="sr-only"
                          onChange={(e) => {
                            const list = Array.from(e.target.files ?? []);
                            if (list.length > 0) {
                              setCreateBrowserFiles(list);
                              setCreateSourcePath('');
                              if (!createName) setCreateName(list[0].name);
                            }
                            e.target.value = '';
                          }}
                        />
                      </label>
                      <label className="vk-btn h-8 px-3 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)] inline-flex items-center gap-1.5 cursor-pointer">
                        <FolderOpen className="w-3.5 h-3.5" /> Select Folder
                        <input
                          type="file"
                          multiple
                          {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
                          className="sr-only"
                          onChange={(e) => {
                            const list = Array.from(e.target.files ?? []);
                            if (list.length > 0) {
                              setCreateBrowserFiles(list);
                              setCreateSourcePath('');
                              const firstRel = (list[0] as File & { webkitRelativePath?: string }).webkitRelativePath || '';
                              const rootFolder = firstRel.split('/')[0];
                              if (!createName && rootFolder) setCreateName(rootFolder);
                            }
                            e.target.value = '';
                          }}
                        />
                      </label>
                    </div>
                    {createBrowserFiles.length > 0 && (
                      <div className="rounded-md bg-[var(--bg-secondary)] border border-[var(--border-subtle)] px-2.5 py-1.5 text-[11px] font-mono-tabular text-[var(--text-secondary)]">
                        {createBrowserFiles.length} file{createBrowserFiles.length > 1 ? 's' : ''} staged (
                        {formatBytes(createBrowserFiles.reduce((acc, f) => acc + f.size, 0))})
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="text-[11px] text-[var(--text-secondary)]">Torrent Name (optional)</span>
                  <input
                    type="text"
                    value={createName}
                    onChange={(e) => setCreateName(e.target.value)}
                    placeholder="Auto-detected from source"
                    className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-[var(--text-secondary)]">Piece Size</span>
                  <select
                    value={createPieceKb}
                    onChange={(e) => setCreatePieceKb(Number(e.target.value))}
                    className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
                  >
                    <option value={0}>Auto (Recommended)</option>
                    <option value={64}>64 KB</option>
                    <option value={256}>256 KB</option>
                    <option value={512}>512 KB</option>
                    <option value={1024}>1 MB</option>
                  </select>
                </label>
              </div>

              <label className="space-y-1 block">
                <span className="text-[11px] text-[var(--text-secondary)]">Trackers (one URL per line)</span>
                <textarea
                  rows={3}
                  value={createTrackersText}
                  onChange={(e) => setCreateTrackersText(e.target.value)}
                  className="w-full p-2 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[11px] text-[var(--text-main)]"
                />
              </label>

              <label className="space-y-1 block">
                <span className="text-[11px] text-[var(--text-secondary)]">Comment (optional)</span>
                <input
                  type="text"
                  value={createComment}
                  onChange={(e) => setCreateComment(e.target.value)}
                  placeholder="Created with RJSP Download Manager"
                  className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
                />
              </label>

              <label className="inline-flex items-center gap-2 text-[var(--text-secondary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={createPrivate}
                  onChange={(e) => setCreatePrivate(e.target.checked)}
                  className="accent-[var(--accent)]"
                />
                <span>Private torrent (disable DHT/PEX redistribution)</span>
              </label>

              {createError && (
                <p className="text-xs text-[var(--error)]" role="alert">
                  {createError}
                </p>
              )}

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-subtle)]">
                <button
                  type="button"
                  onClick={() => setCreateOpen(false)}
                  className="vk-btn h-8 px-3.5 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)] text-[var(--text-main)] hover:bg-[var(--bg-hover)]"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={creating}
                  className="vk-btn h-8 px-4 rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] font-semibold flex items-center gap-1.5 hover:brightness-110 disabled:opacity-50"
                >
                  <FilePlus2 className="w-3.5 h-3.5" />
                  <span>{creating ? 'Hashing Pieces…' : 'Create & Seed'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

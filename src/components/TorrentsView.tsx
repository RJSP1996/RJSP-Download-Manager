import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ArrowUpDown,
  Copy,
  Download,
  FilePlus2,
  FolderOpen,
  Info,
  Magnet,
  Pause,
  Play,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { FilePriority, SpeedSample, TorrentItem } from '../shared/types';
import {
  buildMagnetUri,
  computeOverallProgress,
  computeTorrentHealth,
  formatBytes,
  formatEta,
  formatRatio,
  formatSpeed,
} from '../shared/utils';
import { api } from '../lib/api';
import { FolderPickerOverlay } from './FolderPickerOverlay';
import { CreateTorrentModal } from './torrents/CreateTorrentModal';
import { TorrentInspector } from './torrents/TorrentInspector';
import { HEALTH_META, type TorrentSortKey } from './torrents/types';

interface TorrentsViewProps {
  title: string;
  torrents: TorrentItem[];
  globalSpeedHistory: SpeedSample[];
  engineNote: string;
  dhtNodes?: number;
  defaultTorrentDir?: string;
  askSaveLocation?: boolean;
  onToggleAskSaveLocation?: (enabled: boolean) => void;
  onAddMagnet: (magnetUri: string, saveDir?: string | null) => Promise<void>;
  onUploadTorrent: (file: File, saveDir?: string | null) => Promise<void>;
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
  onRecheck?: (id: string) => Promise<void>;
  onSetSpeedLimit?: (id: string, downLimitKbps: number, upLimitKbps: number) => Promise<void>;
  onSetSequential: (id: string, seq: boolean) => Promise<void>;
  onSetSeedingLimits: (id: string, ratio: number, minutes: number) => Promise<void>;
  onSetFilePriority: (id: string, fileIndex: number, priority: FilePriority) => Promise<void>;
  onAddTracker: (id: string, url: string) => Promise<void>;
  onAddPublicTrackers?: (id: string) => Promise<void>;
  onRemove: (item: TorrentItem) => void;
  initialSelectedId?: string | null;
  onCopy?: (text: string, label: string) => void;
}

export function TorrentsView({
  title,
  torrents,
  globalSpeedHistory,
  engineNote,
  dhtNodes = 0,
  defaultTorrentDir,
  askSaveLocation,
  onToggleAskSaveLocation,
  onAddMagnet,
  onUploadTorrent,
  onCreateTorrent,
  onPause,
  onResume,
  onAnnounce,
  onRecheck,
  onSetSpeedLimit,
  onSetSequential,
  onSetSeedingLimits,
  onSetFilePriority,
  onAddTracker,
  onAddPublicTrackers,
  onRemove,
  initialSelectedId,
  onCopy,
}: TorrentsViewProps) {
  const [selectedId, setSelectedId] = useState<string | null>(initialSelectedId ?? torrents[0]?.id ?? null);
  const [magnetInput, setMagnetInput] = useState('');
  const [saveDir, setSaveDir] = useState<string>(defaultTorrentDir || '');
  const [customSaveDirTouched, setCustomSaveDirTouched] = useState(false);
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  const [sequentialInput, setSequentialInput] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recheckingId, setRecheckingId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);

  const [filterQuery, setFilterQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [sortBy, setSortBy] = useState<TorrentSortKey>('date');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  useEffect(() => {
    if (initialSelectedId) setSelectedId(initialSelectedId);
  }, [initialSelectedId]);

  useEffect(() => {
    if (defaultTorrentDir && !customSaveDirTouched) setSaveDir(defaultTorrentDir);
  }, [defaultTorrentDir, customSaveDirTouched]);

  const filteredTorrents = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    const list = torrents.filter((t) => {
      if (q && !t.name.toLowerCase().includes(q) && !t.infoHash.toLowerCase().includes(q) && !t.trackerStatus.toLowerCase().includes(q)) {
        return false;
      }
      if (statusFilter !== 'all') {
        if (statusFilter === 'active') {
          if (t.status !== 'downloading' && t.status !== 'metadata' && t.status !== 'checking') return false;
        } else if (t.status !== statusFilter) {
          return false;
        }
      }
      return true;
    });
    const mult = sortDir === 'asc' ? 1 : -1;
    return [...list].sort((a, b) => {
      switch (sortBy) {
        case 'name':
          return a.name.localeCompare(b.name) * mult;
        case 'size':
          return (a.totalBytes - b.totalBytes) * mult;
        case 'progress':
          return (computeOverallProgress(a.downloadedBytes, a.totalBytes) - computeOverallProgress(b.downloadedBytes, b.totalBytes)) * mult;
        case 'down':
          return (a.downSpeedBps - b.downSpeedBps) * mult;
        case 'up':
          return (a.upSpeedBps - b.upSpeedBps) * mult;
        case 'ratio': {
          const ra = a.downloadedBytes > 0 ? a.uploadedBytes / a.downloadedBytes : 0;
          const rb = b.downloadedBytes > 0 ? b.uploadedBytes / b.downloadedBytes : 0;
          return (ra - rb) * mult;
        }
        case 'date':
        default:
          return (a.createdAt - b.createdAt) * mult;
      }
    });
  }, [torrents, filterQuery, statusFilter, sortBy, sortDir]);

  const duplicateHashes = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of torrents) {
      const h = t.infoHash.toLowerCase();
      if (h) counts.set(h, (counts.get(h) ?? 0) + 1);
    }
    const dups = new Set<string>();
    for (const [k, c] of counts) {
      if (c > 1) dups.add(k);
    }
    return dups;
  }, [torrents]);

  const toggleSort = (key: TorrentSortKey) => {
    if (sortBy === key) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else {
      setSortBy(key);
      setSortDir(key === 'name' ? 'asc' : 'desc');
    }
  };

  const selected =
    filteredTorrents.find((t) => t.id === selectedId) ??
    torrents.find((t) => t.id === selectedId) ??
    filteredTorrents[0] ??
    torrents[0] ??
    null;

  const getMagnetFor = (t: TorrentItem): string =>
    t.magnetUri?.trim() || buildMagnetUri(t.infoHash, t.name, t.trackers.map((tr) => tr.url));

  const copyText = (text: string, label: string) => {
    if (onCopy) onCopy(text, label);
    else if (navigator.clipboard?.writeText) void navigator.clipboard.writeText(text);
  };

  const handleMagnetSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!magnetInput.trim()) return;
    setError(null);
    try {
      const chosenSaveDir = askSaveLocation && !customSaveDirTouched ? null : saveDir.trim() || null;
      await onAddMagnet(magnetInput.trim(), chosenSaveDir);
      setMagnetInput('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to add magnet link.');
    }
  };

  const handleRecheck = async (id: string) => {
    if (!onRecheck || recheckingId === id) return;
    setRecheckingId(id);
    setError(null);
    try {
      await onRecheck(id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to recheck torrent pieces.');
    } finally {
      setRecheckingId(null);
    }
  };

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
          onClick={() => setCreateOpen(true)}
          className="vk-btn h-8 px-3 rounded-lg bg-[var(--bg-card)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-main)] flex items-center gap-1.5 whitespace-nowrap"
        >
          <FilePlus2 className="w-3.5 h-3.5 text-[var(--accent)]" />
          <span>Create .torrent</span>
        </button>
      </div>

      {/* Add Magnet / .torrent bar with destination folder picker */}
      <form
        onSubmit={(e) => void handleMagnetSubmit(e)}
        className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] p-3 space-y-2.5"
      >
        <div className="flex flex-col sm:flex-row gap-2">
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
                  if (file) {
                    const chosenSaveDir = askSaveLocation && !customSaveDirTouched ? undefined : saveDir.trim() || null;
                    void onUploadTorrent(file, chosenSaveDir).catch((err) =>
                      setError(err instanceof Error ? err.message : 'Invalid .torrent file.'),
                    );
                  }
                  e.target.value = '';
                }}
              />
            </label>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)]/70 text-xs">
          <div className="flex items-center gap-2 flex-1 min-w-[240px]">
            <span className="text-[11px] text-[var(--text-secondary)] whitespace-nowrap flex items-center gap-1">
              <FolderOpen className="w-3.5 h-3.5 text-[var(--accent)]" /> Save to:
            </span>
            <input
              type="text"
              value={saveDir}
              onChange={(e) => {
                setSaveDir(e.target.value);
                setCustomSaveDirTouched(true);
              }}
              placeholder="Default torrents folder"
              className="flex-1 min-w-0 h-7 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[11px] text-[var(--text-main)] focus:outline-none focus:border-[var(--accent)]"
            />
            <button
              type="button"
              onClick={() => setFolderPickerOpen(true)}
              className="vk-btn h-7 px-2.5 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] text-[11px] font-medium text-[var(--text-main)] hover:bg-[var(--bg-hover)] flex items-center gap-1 shrink-0"
            >
              Browse…
            </button>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] cursor-pointer">
              <input
                type="checkbox"
                checked={sequentialInput}
                onChange={(e) => setSequentialInput(e.target.checked)}
                className="accent-[var(--accent)]"
              />
              <span>Sequential pieces</span>
            </label>
            {onToggleAskSaveLocation && (
              <label className="flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(askSaveLocation)}
                  onChange={(e) => onToggleAskSaveLocation(e.target.checked)}
                  className="accent-[var(--accent)]"
                />
                <span>Always prompt location</span>
              </label>
            )}
          </div>
        </div>
      </form>

      {error && (
        <p className="text-xs text-[var(--error)]" role="alert">
          {error}
        </p>
      )}

      {/* Search, Status Filter & Sort Bar */}
      <div className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] px-3 py-2 flex flex-wrap items-center gap-2 text-xs">
        <div className="relative flex-1 min-w-[180px]">
          <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={filterQuery}
            onChange={(e) => setFilterQuery(e.target.value)}
            placeholder="Filter torrents by name, info hash, or tracker…"
            aria-label="Filter torrents"
            className="w-full h-7 pl-8 pr-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-xs text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
          />
        </div>
        <select
          aria-label="Filter torrents by status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="h-7 px-2 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-xs text-[var(--text-main)]"
        >
          <option value="all">All Statuses</option>
          <option value="active">Downloading / Checking</option>
          <option value="queued">Queued</option>
          <option value="seeding">Seeding</option>
          <option value="paused">Paused</option>
          <option value="completed">Completed</option>
          <option value="error">Error</option>
        </select>
        <select
          aria-label="Sort torrents"
          value={`${sortBy}:${sortDir}`}
          onChange={(e) => {
            const [k, d] = e.target.value.split(':') as [TorrentSortKey, 'asc' | 'desc'];
            setSortBy(k);
            setSortDir(d);
          }}
          className="h-7 px-2 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-xs text-[var(--text-main)]"
        >
          <option value="date:desc">Newest first</option>
          <option value="name:asc">Name (A–Z)</option>
          <option value="size:desc">Largest size</option>
          <option value="progress:desc">Highest progress</option>
          <option value="down:desc">Download speed</option>
          <option value="up:desc">Upload speed</option>
          <option value="ratio:desc">Highest ratio</option>
        </select>
        {(filterQuery.trim() !== '' || statusFilter !== 'all') && (
          <button
            type="button"
            onClick={() => {
              setFilterQuery('');
              setStatusFilter('all');
            }}
            className="vk-btn h-7 px-2 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-main)] flex items-center gap-1"
          >
            <X className="w-3 h-3" />
            <span>Clear</span>
          </button>
        )}
      </div>

      {/* Torrents Table */}
      <div className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] overflow-hidden">
        {filteredTorrents.length === 0 ? (
          <div className="px-6 py-12 text-center space-y-2">
            <Magnet className="w-5 h-5 text-[var(--text-muted)] mx-auto" />
            <p className="text-sm font-medium text-[var(--text-main)]">
              {torrents.length === 0 ? 'No torrents added' : 'No matching torrents'}
            </p>
            <p className="text-xs text-[var(--text-secondary)] max-w-md mx-auto">
              {torrents.length === 0
                ? 'Add a magnet link, upload a .torrent file, or create your own .torrent to seed files over DHT, LPD, and public trackers.'
                : 'Adjust or clear your torrent search or status filter.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[48rem] text-xs">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-secondary)] text-[0.6875rem] font-medium text-[var(--text-secondary)]">
                  <th className="px-4 py-2.5">
                    <button type="button" onClick={() => toggleSort('name')} className="inline-flex items-center gap-1 hover:text-[var(--text-main)]">
                      Name <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="px-2 py-2.5 w-24 whitespace-nowrap">Health</th>
                  <th className="px-2 py-2.5 w-24 whitespace-nowrap">
                    <button type="button" onClick={() => toggleSort('size')} className="inline-flex items-center gap-1 hover:text-[var(--text-main)]">
                      Size <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="px-2 py-2.5 w-40 whitespace-nowrap">
                    <button type="button" onClick={() => toggleSort('progress')} className="inline-flex items-center gap-1 hover:text-[var(--text-main)]">
                      Progress <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="px-2 py-2.5 w-20 text-right whitespace-nowrap">
                    <button type="button" onClick={() => toggleSort('down')} className="inline-flex items-center gap-1 hover:text-[var(--text-main)] ml-auto">
                      Down <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="px-2 py-2.5 w-20 text-right whitespace-nowrap">
                    <button type="button" onClick={() => toggleSort('up')} className="inline-flex items-center gap-1 hover:text-[var(--text-main)] ml-auto">
                      Up <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="px-2 py-2.5 w-28 text-right whitespace-nowrap">Seeds / Peers</th>
                  <th className="px-2 py-2.5 w-16 text-right whitespace-nowrap">
                    <button type="button" onClick={() => toggleSort('ratio')} className="inline-flex items-center gap-1 hover:text-[var(--text-main)] ml-auto">
                      Ratio <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="px-2 py-2.5 w-20 text-right whitespace-nowrap">ETA</th>
                  <th className="px-4 py-2.5 w-44 text-right whitespace-nowrap">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {filteredTorrents.map((t) => {
                  const pct = computeOverallProgress(t.downloadedBytes, t.totalBytes);
                  const isSel = selected?.id === t.id;
                  const health = computeTorrentHealth(t);
                  const hMeta = HEALTH_META[health.label];
                  return (
                    <tr
                      key={t.id}
                      onClick={() => setSelectedId(t.id)}
                      className={`cursor-pointer transition-colors ${
                        isSel ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--bg-hover)]/40'
                      }`}
                    >
                      <td className="px-4 py-3 max-w-[260px]">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <div className="font-medium text-[var(--text-main)] truncate" title={t.name}>{t.name}</div>
                          {duplicateHashes.has(t.infoHash.toLowerCase()) && (
                            <span className="shrink-0 px-1.5 py-0.5 rounded bg-[var(--warning)]/15 text-[var(--warning)] font-mono-tabular text-[9px] font-semibold uppercase">
                              Dup
                            </span>
                          )}
                        </div>
                        <div
                          className="text-[11px] text-[var(--text-muted)] truncate font-mono-tabular"
                          title={`${t.status} · ${t.trackerStatus}`}
                        >
                          {t.status} · {t.trackerStatus}
                        </div>
                      </td>
                      <td className="px-2 py-3 whitespace-nowrap">
                        <span
                          title={health.reason}
                          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-medium font-mono-tabular ${hMeta.badgeClass}`}
                        >
                          <span>{hMeta.label}</span>
                          <span className="opacity-75">{health.score}</span>
                        </span>
                      </td>
                      <td className="px-2 py-3 font-mono-tabular text-[var(--text-secondary)] whitespace-nowrap">
                        {t.totalBytes > 0 ? formatBytes(t.totalBytes) : '—'}
                      </td>
                      <td className="px-2 py-3">
                        <div className="flex items-center gap-2">
                          <div className="flex-1 h-2 rounded-full bg-[var(--bg-secondary)] border border-[var(--border-subtle)] overflow-hidden">
                            <div
                              className="h-full rounded-full"
                              style={{
                                width: `${pct}%`,
                                backgroundColor: t.status === 'seeding' ? 'var(--success)' : t.status === 'paused' ? 'var(--warning)' : 'var(--accent)',
                              }}
                            />
                          </div>
                          <span className="font-mono-tabular text-[11px] font-medium text-[var(--text-main)] w-10 text-right">
                            {pct.toFixed(0)}%
                          </span>
                        </div>
                      </td>
                      <td className="px-2 py-3 font-mono-tabular text-right whitespace-nowrap text-[var(--text-main)]">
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
                      <td className="px-2 py-3 font-mono-tabular text-right whitespace-nowrap text-[var(--text-main)]">
                        {formatEta(t.etaSeconds)}
                      </td>
                      <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center justify-end gap-1">
                          <button
                            type="button"
                            onClick={() => copyText(getMagnetFor(t), 'Magnet link')}
                            aria-label={`Copy magnet link for ${t.name}`}
                            title="Copy magnet link"
                            className="vk-btn w-7 h-7 rounded-md flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--accent)]"
                          >
                            <Copy className="w-3.5 h-3.5" />
                          </button>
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
                          {onRecheck && (
                            <button
                              type="button"
                              disabled={recheckingId === t.id}
                              onClick={() => void handleRecheck(t.id)}
                              aria-label={`Force recheck ${t.name}`}
                              title="Force recheck pieces on disk"
                              className="vk-btn w-7 h-7 rounded-md flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--accent)] disabled:opacity-50"
                            >
                              <ShieldCheck className={`w-3.5 h-3.5 ${recheckingId === t.id ? 'animate-pulse text-[var(--accent)]' : ''}`} />
                            </button>
                          )}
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

      {selected && (
        <TorrentInspector
          selected={selected}
          globalSpeedHistory={globalSpeedHistory}
          recheckingId={recheckingId}
          getMagnetFor={getMagnetFor}
          copyText={copyText}
          onAnnounce={onAnnounce}
          onRecheck={onRecheck}
          onHandleRecheck={handleRecheck}
          onResume={onResume}
          onSetSequential={onSetSequential}
          onSetSpeedLimit={onSetSpeedLimit}
          onSetSeedingLimits={onSetSeedingLimits}
          onSetFilePriority={onSetFilePriority}
          onAddTracker={onAddTracker}
          onAddPublicTrackers={onAddPublicTrackers}
          onError={setError}
        />
      )}

      <CreateTorrentModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreateTorrent={onCreateTorrent}
      />

      <FolderPickerOverlay
        open={folderPickerOpen}
        initialDir={saveDir || defaultTorrentDir}
        title="Select Torrent Save Folder"
        onCancel={() => setFolderPickerOpen(false)}
        onSelect={(picked) => {
          setSaveDir(picked);
          setCustomSaveDirTouched(true);
          setFolderPickerOpen(false);
        }}
      />
    </div>
  );
}

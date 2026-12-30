import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpDown,
  CheckCircle2,
  Copy,
  Download,
  FilePlus2,
  FolderOpen,
  Gauge,
  Globe,
  HeartPulse,
  Info,
  Magnet,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { FilePriority, SpeedSample, TorrentHealthLabel, TorrentItem } from '../shared/types';
import {
  buildMagnetUri,
  computeOverallProgress,
  computePieceBuckets,
  computeTorrentHealth,
  formatBytes,
  formatEta,
  formatRatio,
  formatRelativeTime,
  formatSpeed,
} from '../shared/utils';
import { api } from '../lib/api';
import { desktopSelectTorrentSource, isNativeDesktop } from '../lib/desktop';
import { SpeedChart } from './SpeedChart';
import { FolderPickerOverlay } from './FolderPickerOverlay';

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
  onRemove: (item: TorrentItem) => void;
  initialSelectedId?: string | null;
  onCopy?: (text: string, label: string) => void;
}

type InspectorTab = 'general' | 'files' | 'peers' | 'trackers' | 'pieces' | 'speed';
type TorrentSortKey = 'date' | 'name' | 'size' | 'progress' | 'down' | 'up' | 'ratio';

const DEFAULT_CREATE_TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
].join('\n');

const HEALTH_META: Record<TorrentHealthLabel, { label: string; badgeClass: string }> = {
  healthy: {
    label: 'Healthy',
    badgeClass: 'bg-[var(--success)]/12 text-[var(--success)] border-[var(--success)]/30',
  },
  fair: {
    label: 'Fair',
    badgeClass: 'bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent)]/30',
  },
  weak: {
    label: 'Weak',
    badgeClass: 'bg-[var(--warning)]/12 text-[var(--warning)] border-[var(--warning)]/30',
  },
  stalled: {
    label: 'Stalled',
    badgeClass: 'bg-[var(--warning)]/15 text-[var(--warning)] border-[var(--warning)]/40',
  },
  error: {
    label: 'Error',
    badgeClass: 'bg-[var(--error)]/12 text-[var(--error)] border-[var(--error)]/35',
  },
};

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
  onRemove,
  initialSelectedId,
  onCopy,
}: TorrentsViewProps) {
  const [selectedId, setSelectedId] = useState<string | null>(initialSelectedId ?? torrents[0]?.id ?? null);
  const [tab, setTab] = useState<InspectorTab>('general');
  const [magnetInput, setMagnetInput] = useState('');
  const [saveDir, setSaveDir] = useState<string>(defaultTorrentDir || '');
  const [folderPickerOpen, setFolderPickerOpen] = useState(false);
  const [sequentialInput, setSequentialInput] = useState(false);
  const [trackerInput, setTrackerInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [ratioDraft, setRatioDraft] = useState<string>('');
  const [seedMinsDraft, setSeedMinsDraft] = useState<string>('');
  const [downLimitDraft, setDownLimitDraft] = useState<string>('');
  const [upLimitDraft, setUpLimitDraft] = useState<string>('');
  const [recheckingId, setRecheckingId] = useState<string | null>(null);

  // Search, filter & sort
  const [filterQuery, setFilterQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [sortBy, setSortBy] = useState<TorrentSortKey>('date');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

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

  useEffect(() => {
    if (initialSelectedId) {
      setSelectedId(initialSelectedId);
    }
  }, [initialSelectedId]);

  useEffect(() => {
    if (defaultTorrentDir && !saveDir) {
      setSaveDir(defaultTorrentDir);
    }
  }, [defaultTorrentDir]);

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

  const toggleSort = (key: TorrentSortKey) => {
    if (sortBy === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(key);
      setSortDir(key === 'name' ? 'asc' : 'desc');
    }
  };

  const selected = filteredTorrents.find((t) => t.id === selectedId) ?? torrents.find((t) => t.id === selectedId) ?? filteredTorrents[0] ?? torrents[0] ?? null;

  useEffect(() => {
    if (selected) {
      setDownLimitDraft(String(selected.downLimitKbps ?? 0));
      setUpLimitDraft(String(selected.upLimitKbps ?? 0));
    }
  }, [selected?.id, selected?.downLimitKbps, selected?.upLimitKbps]);

  const getMagnetFor = (t: TorrentItem): string =>
    t.magnetUri?.trim() || buildMagnetUri(t.infoHash, t.name, t.trackers.map((tr) => tr.url));

  const copyText = (text: string, label: string) => {
    if (onCopy) {
      onCopy(text, label);
    } else if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text);
    }
  };

  const pieceMap = useMemo(
    () => (selected ? computePieceBuckets(selected.piecesHex || '', selected.pieceCount || 0, 240) : { buckets: [], verifiedCount: 0 }),
    [selected?.piecesHex, selected?.pieceCount],
  );

  const handleMagnetSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!magnetInput.trim()) return;
    setError(null);
    try {
      await onAddMagnet(magnetInput.trim(), saveDir.trim() || null);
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

  const handleSaveSpeedLimits = async () => {
    if (!selected || !onSetSpeedLimit) return;
    const down = Math.max(0, Math.round(Number(downLimitDraft) || 0));
    const up = Math.max(0, Math.round(Number(upLimitDraft) || 0));
    await onSetSpeedLimit(selected.id, down, up);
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

  const selectedHealth = useMemo(
    () => (selected ? computeTorrentHealth(selected) : null),
    [selected],
  );

  const peerDiagnostics = useMemo(() => {
    if (!selected) {
      return {
        total: 0,
        ipv6: 0,
        unchoked: 0,
        encrypted: 0,
        topClient: '—',
        avgDownBps: 0,
      };
    }
    const list = selected.peerList;
    const total = list.length;
    let ipv6 = 0;
    let unchoked = 0;
    let encrypted = 0;
    let downSum = 0;
    const clientCounts = new Map<string, number>();
    for (const p of list) {
      if (p.address.includes(':')) ipv6++;
      const flags = p.flags || '';
      if (flags.includes('D') || flags.includes('U') || p.downSpeedBps > 0 || p.upSpeedBps > 0) unchoked++;
      if (flags.includes('E') || flags.includes('e')) encrypted++;
      downSum += p.downSpeedBps || 0;
      const clientName = (p.client || 'Unknown').trim() || 'Unknown';
      clientCounts.set(clientName, (clientCounts.get(clientName) ?? 0) + 1);
    }
    let topClient = '—';
    let topCount = 0;
    for (const [name, count] of clientCounts.entries()) {
      if (count > topCount) {
        topCount = count;
        topClient = name;
      }
    }
    return {
      total,
      ipv6,
      unchoked,
      encrypted,
      topClient,
      avgDownBps: total > 0 ? Math.round(downSum / total) : 0,
    };
  }, [selected]);

  const trackerDiagnostics = useMemo(() => {
    const counts = { working: 0, updating: 0, idle: 0, error: 0 };
    if (!selected) return counts;
    for (const tr of selected.trackers) {
      if (tr.status === 'working') counts.working++;
      else if (tr.status === 'updating') counts.updating++;
      else if (tr.status === 'error') counts.error++;
      else counts.idle++;
    }
    return counts;
  }, [selected]);

  const inspectorTabs: Array<{ id: InspectorTab; label: string }> = [
    { id: 'general', label: 'General' },
    { id: 'files', label: `Files (${selected?.files.length ?? 0})` },
    { id: 'peers', label: `Peers (${selected?.peerList.length ?? 0})` },
    { id: 'trackers', label: `Trackers (${selected?.trackers.length ?? 0})` },
    { id: 'pieces', label: 'Pieces' },
    { id: 'speed', label: 'Speed Graph' },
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
                    void onUploadTorrent(file, saveDir.trim() || null).catch((err) =>
                      setError(err instanceof Error ? err.message : 'Invalid .torrent file.'),
                    );
                  }
                  e.target.value = '';
                }}
              />
            </label>
          </div>
        </div>

        {/* Save Destination Row with Browse and Settings */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)]/70 text-xs">
          <div className="flex items-center gap-2 flex-1 min-w-[260px]">
            <span className="text-[11px] text-[var(--text-secondary)] whitespace-nowrap flex items-center gap-1">
              <FolderOpen className="w-3.5 h-3.5 text-[var(--accent)]" /> Save to:
            </span>
            <input
              type="text"
              value={saveDir}
              onChange={(e) => setSaveDir(e.target.value)}
              placeholder="Default torrents folder"
              className="flex-1 h-7 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[11px] text-[var(--text-main)] focus:outline-none focus:border-[var(--accent)]"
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
            <table className="w-full text-left border-collapse min-w-[920px] text-xs">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-secondary)] text-[11px] font-medium text-[var(--text-secondary)]">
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
                        <div className="font-medium text-[var(--text-main)] truncate" title={t.name}>{t.name}</div>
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
                      ? 'border-[var(--accent)] text-[var(--accent)] font-semibold'
                      : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text-main)]'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </div>

          <div className="p-4 text-xs">
            {tab === 'general' && (
              <div className="space-y-4">
                {selectedHealth && (
                  <div
                    className={`rounded-lg border px-3 py-2.5 flex flex-wrap items-center justify-between gap-3 ${
                      selectedHealth.label === 'error'
                        ? 'bg-[var(--error)]/10 border-[var(--error)]/30'
                        : selectedHealth.label === 'stalled' || selectedHealth.label === 'weak'
                        ? 'bg-[var(--warning)]/10 border-[var(--warning)]/30'
                        : 'bg-[var(--bg-secondary)] border-[var(--border-subtle)]'
                    }`}
                  >
                    <div className="min-w-0 flex items-center gap-2.5">
                      {selectedHealth.label === 'error' || selectedHealth.label === 'stalled' || selectedHealth.label === 'weak' ? (
                        <AlertTriangle className={`w-4 h-4 shrink-0 ${selectedHealth.label === 'error' ? 'text-[var(--error)]' : 'text-[var(--warning)]'}`} />
                      ) : (
                        <HeartPulse className="w-4 h-4 shrink-0 text-[var(--success)]" />
                      )}
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-[var(--text-main)]">
                            Swarm Health: {HEALTH_META[selectedHealth.label].label} ({selectedHealth.score}/100)
                          </span>
                          <span className="text-[10px] font-mono-tabular text-[var(--text-muted)]">
                            {selectedHealth.workingTrackers} working · {selectedHealth.errorTrackers} error tracker{selectedHealth.errorTrackers === 1 ? '' : 's'}
                          </span>
                        </div>
                        <p className="text-[11px] text-[var(--text-secondary)] truncate">{selectedHealth.reason}</p>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => void onAnnounce(selected.id)}
                        className="vk-btn h-7 px-2.5 rounded-md bg-[var(--bg-card)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[11px] font-medium text-[var(--text-main)] inline-flex items-center gap-1"
                      >
                        <RefreshCw className="w-3 h-3 text-[var(--accent)]" />
                        <span>Re-announce All</span>
                      </button>
                      {onRecheck && (
                        <button
                          type="button"
                          disabled={recheckingId === selected.id}
                          onClick={() => void handleRecheck(selected.id)}
                          className="vk-btn h-7 px-2.5 rounded-md bg-[var(--bg-card)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[11px] font-medium text-[var(--text-main)] inline-flex items-center gap-1 disabled:opacity-50"
                        >
                          <ShieldCheck className="w-3 h-3 text-[var(--accent)]" />
                          <span>{recheckingId === selected.id ? 'Checking…' : 'Force Recheck'}</span>
                        </button>
                      )}
                      {selected.status === 'paused' && (
                        <button
                          type="button"
                          onClick={() => void onResume(selected.id)}
                          className="vk-btn h-7 px-2.5 rounded-md bg-[var(--accent)] text-[var(--accent-contrast)] text-[11px] font-semibold inline-flex items-center gap-1 hover:brightness-110"
                        >
                          <Play className="w-3 h-3" />
                          <span>Resume</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => copyText(getMagnetFor(selected), 'Magnet link')}
                        className="vk-btn h-7 px-2.5 rounded-md bg-[var(--bg-card)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[11px] font-medium text-[var(--text-main)] inline-flex items-center gap-1"
                      >
                        <Copy className="w-3 h-3 text-[var(--text-secondary)]" />
                        <span>Copy Magnet</span>
                      </button>
                    </div>
                  </div>
                )}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <dl className="space-y-2.5">
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <dt className="text-[11px] text-[var(--text-muted)]">Info Hash (SHA-1)</dt>
                      <button
                        type="button"
                        onClick={() => copyText(selected.infoHash, 'Info hash')}
                        className="vk-btn inline-flex items-center gap-1 text-[11px] text-[var(--accent)] hover:underline"
                      >
                        <Copy className="w-3 h-3" /> Copy Hash
                      </button>
                    </div>
                    <dd className="font-mono-tabular text-[var(--text-main)] break-all mt-0.5">{selected.infoHash}</dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-[var(--text-muted)]">Save Location</dt>
                    <dd className="font-mono-tabular text-[var(--text-main)] break-all mt-0.5">{selected.savePath}</dd>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 pt-1">
                    <div>
                      <dt className="text-[11px] text-[var(--text-muted)]">Downloaded</dt>
                      <dd className="font-mono-tabular text-[var(--text-main)] mt-0.5">
                        {formatBytes(selected.downloadedBytes)} / {selected.totalBytes > 0 ? formatBytes(selected.totalBytes) : 'Pending'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-[var(--text-muted)]">Uploaded / Ratio</dt>
                      <dd className="font-mono-tabular text-[var(--text-main)] mt-0.5">
                        {formatBytes(selected.uploadedBytes)} · {formatRatio(selected.uploadedBytes, selected.downloadedBytes)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-[var(--text-muted)]">Remaining / ETA</dt>
                      <dd className="font-mono-tabular text-[var(--text-main)] mt-0.5">
                        {selected.totalBytes > selected.downloadedBytes ? formatBytes(selected.totalBytes - selected.downloadedBytes) : '0 B'} · {formatEta(selected.etaSeconds)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-[var(--text-muted)]">Verified Pieces</dt>
                      <dd className="font-mono-tabular text-[var(--text-main)] mt-0.5">
                        {selected.pieceCount > 0
                          ? `${pieceMap.verifiedCount}/${selected.pieceCount} × ${formatBytes(selected.pieceLength, 0)}`
                          : '—'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-[var(--text-muted)]">Availability</dt>
                      <dd className="font-mono-tabular text-[var(--text-main)] mt-0.5">{selected.availability.toFixed(2)}</dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-[var(--text-muted)]">Active Caps</dt>
                      <dd className="font-mono-tabular text-[var(--text-main)] mt-0.5">
                        {selected.downLimitKbps ? `${selected.downLimitKbps}K↓` : '∞↓'} / {selected.upLimitKbps ? `${selected.upLimitKbps}K↑` : '∞↑'}
                      </dd>
                    </div>
                  </div>
                  {selected.webSeeds && selected.webSeeds.length > 0 && (
                    <div>
                      <dt className="text-[11px] text-[var(--text-muted)] flex items-center gap-1">
                        <Globe className="w-3 h-3 text-[var(--accent)]" /> BEP-19 HTTP Web Seeds ({selected.webSeeds.length})
                      </dt>
                      <dd className="font-mono-tabular text-[11px] text-[var(--text-secondary)] space-y-0.5 mt-0.5 max-h-16 overflow-y-auto">
                        {selected.webSeeds.map((ws) => (
                          <div key={ws} className="truncate" title={ws}>
                            {ws}
                          </div>
                        ))}
                      </dd>
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => copyText(getMagnetFor(selected), 'Magnet link')}
                      className="vk-btn inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-main)]"
                    >
                      <Copy className="w-3.5 h-3.5 text-[var(--accent)]" />
                      <span>Copy Magnet Link</span>
                    </button>
                    {selected.hasTorrentFile && (
                      <a
                        href={api.getTorrentFileUrl(selected.id)}
                        download={`${selected.name}.torrent`}
                        className="vk-btn inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-main)]"
                      >
                        <Download className="w-3.5 h-3.5 text-[var(--accent)]" />
                        <span>Download .torrent File</span>
                      </a>
                    )}
                    {onRecheck && (
                      <button
                        type="button"
                        disabled={recheckingId === selected.id}
                        onClick={() => void handleRecheck(selected.id)}
                        className="vk-btn inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-main)] disabled:opacity-50"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5 text-[var(--success)]" />
                        <span>{recheckingId === selected.id ? 'Checking Pieces…' : 'Force Recheck'}</span>
                      </button>
                    )}
                  </div>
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

                  {onSetSpeedLimit && (
                    <div className="pt-2 border-t border-[var(--border-subtle)] space-y-2">
                      <div className="font-medium text-[var(--text-main)] flex items-center gap-1.5">
                        <Gauge className="w-3.5 h-3.5 text-[var(--accent)]" />
                        <span>Per-Torrent Speed Caps (KB/s, 0 = unlimited)</span>
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <label className="space-y-1">
                          <span className="text-[11px] text-[var(--text-muted)]">Download Cap</span>
                          <input
                            type="number"
                            min="0"
                            value={downLimitDraft}
                            onChange={(e) => setDownLimitDraft(e.target.value)}
                            className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
                          />
                        </label>
                        <label className="space-y-1">
                          <span className="text-[11px] text-[var(--text-muted)]">Upload Cap</span>
                          <input
                            type="number"
                            min="0"
                            value={upLimitDraft}
                            onChange={(e) => setUpLimitDraft(e.target.value)}
                            className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
                          />
                        </label>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleSaveSpeedLimits()}
                        className="vk-btn h-8 px-3 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)] font-medium"
                      >
                        Apply Speed Caps
                      </button>
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-3 pt-2 border-t border-[var(--border-subtle)]">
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
              <div className="space-y-3">
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
                  <div className="rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-subtle)] px-2.5 py-2">
                    <div className="text-[10px] text-[var(--text-muted)]">Total / IPv6</div>
                    <div className="font-mono-tabular text-xs font-semibold text-[var(--text-main)] mt-0.5">
                      {peerDiagnostics.total} <span className="text-[var(--text-muted)] font-normal">/ {peerDiagnostics.ipv6}</span>
                    </div>
                  </div>
                  <div className="rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-subtle)] px-2.5 py-2">
                    <div className="text-[10px] text-[var(--text-muted)]">Seeds / Leechers</div>
                    <div className="font-mono-tabular text-xs font-semibold text-[var(--text-main)] mt-0.5">
                      {selected.seeds} <span className="text-[var(--text-muted)] font-normal">/ {selected.peers}</span>
                    </div>
                  </div>
                  <div className="rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-subtle)] px-2.5 py-2">
                    <div className="text-[10px] text-[var(--text-muted)]">Trackers OK / Err</div>
                    <div className="font-mono-tabular text-xs font-semibold text-[var(--text-main)] mt-0.5">
                      <span className="text-[var(--success)]">{trackerDiagnostics.working}</span>
                      <span className="text-[var(--text-muted)] font-normal"> / </span>
                      <span className={trackerDiagnostics.error > 0 ? 'text-[var(--error)]' : 'text-[var(--text-secondary)]'}>{trackerDiagnostics.error}</span>
                    </div>
                  </div>
                  <div className="rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-subtle)] px-2.5 py-2">
                    <div className="text-[10px] text-[var(--text-muted)]">Active / Encrypted</div>
                    <div className="font-mono-tabular text-xs font-semibold text-[var(--text-main)] mt-0.5">
                      {peerDiagnostics.unchoked} <span className="text-[var(--text-muted)] font-normal">/ {peerDiagnostics.encrypted}</span>
                    </div>
                  </div>
                  <div className="rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-subtle)] px-2.5 py-2">
                    <div className="text-[10px] text-[var(--text-muted)]">Avg Peer Down</div>
                    <div className="font-mono-tabular text-xs font-semibold text-[var(--accent)] mt-0.5">
                      {peerDiagnostics.avgDownBps > 0 ? formatSpeed(peerDiagnostics.avgDownBps) : '—'}
                    </div>
                  </div>
                  <div className="rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-subtle)] px-2.5 py-2 min-w-0">
                    <div className="text-[10px] text-[var(--text-muted)]">Top Client</div>
                    <div className="text-xs font-semibold text-[var(--text-main)] mt-0.5 truncate" title={peerDiagnostics.topClient}>
                      {peerDiagnostics.topClient}
                    </div>
                  </div>
                </div>
              {selected.peerList.length === 0 ? (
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
                        <th className="py-2 px-3 w-24">Source</th>
                        <th className="py-2 px-3 w-20 text-right">Progress</th>
                        <th className="py-2 px-3 w-24 text-right">Down</th>
                        <th className="py-2 px-3 w-24 text-right">Up</th>
                        <th className="py-2 pl-3 w-24 text-right">Flags</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-subtle)] font-mono-tabular">
                      {selected.peerList.map((peer) => {
                        const isIpv6 = peer.address.includes(':');
                        const formattedEndpoint = isIpv6 ? `[${peer.address}]:${peer.port}` : `${peer.address}:${peer.port}`;
                        return (
                          <tr key={formattedEndpoint}>
                            <td className="py-2 pr-3 text-[var(--text-main)]">
                              <span>{formattedEndpoint}</span>
                              {isIpv6 && (
                                <span className="ml-1.5 px-1 py-0.2 rounded text-[9px] bg-[var(--accent-soft)] text-[var(--accent)]">
                                  IPv6
                                </span>
                              )}
                            </td>
                            <td className="py-2 px-3 text-[var(--text-secondary)]">{peer.client}</td>
                            <td className="py-2 px-3 text-[11px] text-[var(--text-muted)] uppercase">
                              {peer.source ?? 'peer'}
                            </td>
                            <td className="py-2 px-3 text-right text-[var(--text-secondary)]">{peer.progress.toFixed(0)}%</td>
                            <td className="py-2 px-3 text-right text-[var(--accent)]">{peer.downSpeedBps > 0 ? formatSpeed(peer.downSpeedBps) : '—'}</td>
                            <td className="py-2 px-3 text-right text-[var(--success)]">{peer.upSpeedBps > 0 ? formatSpeed(peer.upSpeedBps) : '—'}</td>
                            <td className="py-2 pl-3 text-right text-[var(--text-muted)]">{peer.flags}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              </div>
            )}

            {tab === 'trackers' && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-subtle)] px-3 py-2 text-[11px]">
                  <div className="flex flex-wrap items-center gap-3 font-mono-tabular">
                    <span className="inline-flex items-center gap-1.5 text-[var(--text-secondary)]">
                      <Activity className="w-3.5 h-3.5 text-[var(--accent)]" />
                      <span>Trackers:</span>
                    </span>
                    <span className="text-[var(--success)]">{trackerDiagnostics.working} working</span>
                    <span className="text-[var(--accent)]">{trackerDiagnostics.updating} updating</span>
                    <span className="text-[var(--text-muted)]">{trackerDiagnostics.idle} idle</span>
                    <span className={trackerDiagnostics.error > 0 ? 'text-[var(--error)] font-medium' : 'text-[var(--text-muted)]'}>
                      {trackerDiagnostics.error} error
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void onAnnounce(selected.id)}
                    className="vk-btn h-7 px-2.5 rounded-md bg-[var(--bg-card)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)] inline-flex items-center gap-1"
                  >
                    <RefreshCw className="w-3 h-3 text-[var(--accent)]" />
                    <span>Re-announce All</span>
                  </button>
                </div>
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
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)] font-mono-tabular">
                  <span>
                    Verified: <strong className="text-[var(--text-main)]">{pieceMap.verifiedCount}</strong> / {selected.pieceCount || 0} pieces
                    {selected.pieceCount > 0 ? ` (${((pieceMap.verifiedCount / selected.pieceCount) * 100).toFixed(1)}%)` : ''}
                  </span>
                  <div className="flex items-center gap-3">
                    <span>Piece length: {selected.pieceLength > 0 ? formatBytes(selected.pieceLength, 0) : '—'}</span>
                    {selected.pieceCount > pieceMap.buckets.length && (
                      <span>{pieceMap.buckets.length} proportional blocks</span>
                    )}
                  </div>
                </div>
                {selected.pieceCount > 0 ? (
                  <>
                    <div
                      className="grid gap-1"
                      style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(12px, 1fr))' }}
                    >
                      {pieceMap.buckets.map((bucket) => {
                        const rangeLabel =
                          bucket.startPiece === bucket.endPiece
                            ? `Piece #${bucket.startPiece}`
                            : `Pieces #${bucket.startPiece}–#${bucket.endPiece}`;
                        const statusClass =
                          bucket.ratio >= 1
                            ? 'bg-[var(--accent)] border-[var(--accent)]'
                            : bucket.ratio > 0
                            ? 'bg-[var(--accent)]/45 border-[var(--accent)]/60'
                            : 'bg-[var(--bg-secondary)] border-[var(--border-subtle)]';
                        return (
                          <div
                            key={bucket.index}
                            title={`${rangeLabel} · ${bucket.havePieces}/${bucket.totalPieces} verified`}
                            className={`h-3 rounded-[2px] border ${statusClass}`}
                          />
                        );
                      })}
                    </div>
                    <div className="flex flex-wrap items-center gap-4 text-[11px] text-[var(--text-muted)] pt-1">
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-2.5 h-2.5 rounded-[2px] bg-[var(--accent)] inline-block" /> Complete
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-2.5 h-2.5 rounded-[2px] bg-[var(--accent)]/45 border border-[var(--accent)]/60 inline-block" /> Partial
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-2.5 h-2.5 rounded-[2px] bg-[var(--bg-secondary)] border border-[var(--border-subtle)] inline-block" /> Pending
                      </span>
                    </div>
                  </>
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

      <FolderPickerOverlay
        open={folderPickerOpen}
        initialDir={saveDir || defaultTorrentDir}
        title="Select Torrent Save Folder"
        onCancel={() => setFolderPickerOpen(false)}
        onSelect={(picked) => {
          setSaveDir(picked);
          setFolderPickerOpen(false);
        }}
      />
    </div>
  );
}

import { useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  CheckCircle2,
  ChevronsDown,
  ChevronsUp,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FolderOpen,
  Gauge,
  GripVertical,
  Pause,
  PencilLine,
  Play,
  RotateCcw,
  Search,
  ShieldCheck,
  Square,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import type { DownloadCategory, DownloadItem, LayoutDensity } from '../shared/types';
import {
  computeOverallProgress,
  formatBytes,
  formatEta,
  formatSpeed,
  getPreviewKind,
  getProtocolLabel,
  sortDownloads,
} from '../shared/utils';
import { BatchRenameModal } from './BatchRenameModal';

interface DownloadsTableViewProps {
  title: string;
  subtitle: string;
  items: DownloadItem[];
  density: LayoutDensity;
  emptyTitle: string;
  emptySubtitle: string;
  onOpenAddModal: () => void;
  onSelectDownload: (item: DownloadItem) => void;
  onPause: (id: string) => Promise<void>;
  onResume: (id: string) => Promise<void>;
  onCancel: (id: string) => Promise<void>;
  onRestart: (id: string) => Promise<void>;
  onRemoveRequest: (item: DownloadItem) => void;
  onBulkAction: (ids: string[], action: 'pause' | 'resume' | 'cancel' | 'restart' | 'remove') => Promise<void>;
  onRevealFolder: (item: DownloadItem) => void;
  onReorderQueue?: (id: string, target: 'up' | 'down' | number) => Promise<void>;
  onSetSpeedLimit?: (id: string, speedLimitKbps: number) => Promise<void>;
  onBatchRename?: (payload: { items: Array<{ id: string; filename: string }>; organizeByCategory: boolean }) => Promise<void>;
  onQuickAddUrl?: (url: string) => Promise<void>;
  onCopy?: (text: string, label: string) => void;
  onPreview?: (item: DownloadItem) => void;
  defaultQueueOrder?: boolean;
}

type SortKey = 'queue' | 'date' | 'name' | 'size' | 'status' | 'speed' | 'progress';

const CATEGORY_FILTER_OPTIONS: DownloadCategory[] = [
  'Programs',
  'Compressed',
  'Videos',
  'Audio',
  'Documents',
  'Images',
  'Other',
];

export function DownloadsTableView({
  title,
  subtitle,
  items,
  density,
  emptyTitle,
  emptySubtitle,
  onOpenAddModal,
  onSelectDownload,
  onPause,
  onResume,
  onCancel,
  onRestart,
  onRemoveRequest,
  onBulkAction,
  onRevealFolder,
  onReorderQueue,
  onSetSpeedLimit,
  onBatchRename,
  onQuickAddUrl,
  onCopy,
  onPreview,
  defaultQueueOrder = false,
}: DownloadsTableViewProps) {
  const [sortBy, setSortBy] = useState<SortKey>(defaultQueueOrder ? 'queue' : 'date');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>(defaultQueueOrder ? 'asc' : 'desc');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // Inline filter controls
  const [filterQuery, setFilterQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [protocolFilter, setProtocolFilter] = useState<string>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');

  // Drag-and-drop queue priority & external URL drop state
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const [urlDragOver, setUrlDragOver] = useState(false);

  // Batch rename modal & inline speed cap popover
  const [renameItems, setRenameItems] = useState<DownloadItem[]>([]);
  const [speedCapOpenId, setSpeedCapOpenId] = useState<string | null>(null);

  const hasActiveFilters =
    filterQuery.trim() !== '' ||
    statusFilter !== 'all' ||
    protocolFilter !== 'all' ||
    categoryFilter !== 'all';

  const filteredItems = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (q && !item.filename.toLowerCase().includes(q) && !item.url.toLowerCase().includes(q)) {
        return false;
      }
      if (statusFilter !== 'all') {
        if (statusFilter === 'downloading') {
          if (item.status !== 'downloading' && item.status !== 'connecting' && item.status !== 'verifying') {
            return false;
          }
        } else if (statusFilter === 'failed') {
          if (item.status !== 'failed' && item.status !== 'cancelled') return false;
        } else if (item.status !== statusFilter) {
          return false;
        }
      }
      if (protocolFilter !== 'all' && item.protocol !== protocolFilter) {
        return false;
      }
      if (categoryFilter !== 'all' && item.category !== categoryFilter) {
        return false;
      }
      return true;
    });
  }, [items, filterQuery, statusFilter, protocolFilter, categoryFilter]);

  const duplicateUrls = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of items) {
      const key = item.url.trim().toLowerCase();
      if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const dups = new Set<string>();
    for (const [k, c] of counts) {
      if (c > 1) dups.add(k);
    }
    return dups;
  }, [items]);

  const sorted = useMemo(() => {
    if (sortBy === 'queue') {
      const mult = sortDir === 'asc' ? 1 : -1;
      return [...filteredItems].sort((a, b) => (a.queuePosition - b.queuePosition) * mult);
    }
    return sortDownloads(filteredItems, sortBy, sortDir);
  }, [filteredItems, sortBy, sortDir]);

  const toggleSort = (key: SortKey) => {
    if (sortBy === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(key);
      setSortDir(key === 'name' || key === 'queue' ? 'asc' : 'desc');
    }
  };

  const allSelected = sorted.length > 0 && sorted.every((i) => selectedIds.has(i.id));

  const toggleAll = () => {
    if (allSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(sorted.map((i) => i.id)));
    }
  };

  const toggleOne = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const clearFilters = () => {
    setFilterQuery('');
    setStatusFilter('all');
    setProtocolFilter('all');
    setCategoryFilter('all');
  };

  const selectedArray = Array.from(selectedIds).filter((id) => sorted.some((s) => s.id === id));
  const rowPad = density === 'compact' ? 'py-2' : 'py-3';

  return (
    <div className="space-y-4 pb-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-[var(--text-main)]">{title}</h1>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">{subtitle}</p>
        </div>
        <button
          type="button"
          onClick={onOpenAddModal}
          className="vk-btn h-8 px-3 rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] font-semibold text-xs flex items-center gap-1.5 whitespace-nowrap hover:brightness-110"
        >
          <Download className="w-3.5 h-3.5" />
          <span>Add Download</span>
        </button>
      </div>

      {/* Inline Search, Status, Protocol & Category Filter Bar */}
      <div className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] px-3 py-2 flex flex-wrap items-center gap-2 text-xs">
        <div className="relative flex-1 min-w-[180px]">
          <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={filterQuery}
            onChange={(e) => setFilterQuery(e.target.value)}
            placeholder="Filter by filename or URL…"
            aria-label="Filter downloads"
            className="w-full h-7 pl-8 pr-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-xs text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
          />
        </div>
        <select
          aria-label="Filter by status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="h-7 px-2 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-xs text-[var(--text-main)]"
        >
          <option value="all">All Statuses</option>
          <option value="downloading">Downloading</option>
          <option value="queued">Queued</option>
          <option value="paused">Paused</option>
          <option value="scheduled">Scheduled</option>
          <option value="completed">Completed</option>
          <option value="failed">Failed / Cancelled</option>
        </select>
        <select
          aria-label="Filter by protocol"
          value={protocolFilter}
          onChange={(e) => setProtocolFilter(e.target.value)}
          className="h-7 px-2 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-xs text-[var(--text-main)]"
        >
          <option value="all">All Protocols</option>
          <option value="youtube">YouTube</option>
          <option value="https">HTTPS</option>
          <option value="http">HTTP</option>
          <option value="ftps">FTPS</option>
          <option value="ftp">FTP</option>
          <option value="internal-test">Local Test</option>
        </select>
        <select
          aria-label="Filter by category"
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          className="h-7 px-2 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-xs text-[var(--text-main)]"
        >
          <option value="all">All Categories</option>
          {CATEGORY_FILTER_OPTIONS.map((cat) => (
            <option key={cat} value={cat}>
              {cat}
            </option>
          ))}
        </select>
        {hasActiveFilters && (
          <button
            type="button"
            onClick={clearFilters}
            className="vk-btn h-7 px-2 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-main)] flex items-center gap-1"
          >
            <X className="w-3 h-3" />
            <span>Clear</span>
          </button>
        )}
      </div>

      {/* Bulk action toolbar */}
      {selectedArray.length > 0 && (
        <div className="rounded-lg bg-[var(--bg-card)] border border-[var(--accent)]/40 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-medium text-[var(--text-main)] font-mono-tabular">
            {selectedArray.length} selected
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => void onBulkAction(selectedArray, 'resume')}
              className="vk-btn h-7 px-2.5 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)] flex items-center gap-1"
            >
              <Play className="w-3 h-3 text-[var(--success)]" /> Resume
            </button>
            <button
              type="button"
              onClick={() => void onBulkAction(selectedArray, 'pause')}
              className="vk-btn h-7 px-2.5 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)] flex items-center gap-1"
            >
              <Pause className="w-3 h-3 text-[var(--warning)]" /> Pause
            </button>
            <button
              type="button"
              onClick={() => void onBulkAction(selectedArray, 'restart')}
              className="vk-btn h-7 px-2.5 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)] flex items-center gap-1"
            >
              <RotateCcw className="w-3 h-3" /> Restart
            </button>
            {onBatchRename && (
              <button
                type="button"
                onClick={() => setRenameItems(sorted.filter((s) => selectedIds.has(s.id)))}
                className="vk-btn h-7 px-2.5 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)] flex items-center gap-1"
              >
                <PencilLine className="w-3 h-3 text-[var(--accent)]" /> Rename / Organize
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                void onBulkAction(selectedArray, 'remove');
                setSelectedIds(new Set());
              }}
              className="vk-btn h-7 px-2.5 rounded-md bg-[var(--bg-secondary)] border border-[var(--error)]/40 hover:bg-[var(--error)]/15 text-[var(--error)] flex items-center gap-1"
            >
              <Trash2 className="w-3 h-3" /> Remove
            </button>
          </div>
        </div>
      )}

      {/* Table (also accepts dropped HTTP/FTP/YouTube/magnet URLs) */}
      <div
        onDragOver={(e) => {
          if (draggedId || !onQuickAddUrl) return;
          if (e.dataTransfer.types.includes('text/uri-list') || e.dataTransfer.types.includes('text/plain')) {
            e.preventDefault();
            if (!urlDragOver) setUrlDragOver(true);
          }
        }}
        onDragLeave={() => setUrlDragOver(false)}
        onDrop={(e) => {
          setUrlDragOver(false);
          if (draggedId || !onQuickAddUrl) return;
          const droppedUrl = (e.dataTransfer.getData('text/uri-list') || e.dataTransfer.getData('text/plain')).trim();
          if (droppedUrl && /^(https?|ftps?):\/\/|^magnet:\?/i.test(droppedUrl)) {
            e.preventDefault();
            void onQuickAddUrl(droppedUrl.split(/\r?\n/)[0].trim());
          }
        }}
        className={`rounded-xl bg-[var(--bg-card)] border overflow-hidden transition-colors ${
          urlDragOver ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]/25' : 'border-[var(--border-subtle)]'
        }`}
      >
        {sorted.length === 0 ? (
          <div className="px-6 py-14 text-center space-y-2.5">
            <Download className="w-5 h-5 text-[var(--text-muted)] mx-auto" />
            <p className="text-sm font-medium text-[var(--text-main)]">
              {hasActiveFilters ? 'No matching downloads' : emptyTitle}
            </p>
            <p className="text-xs text-[var(--text-secondary)] max-w-md mx-auto">
              {hasActiveFilters ? 'Adjust or clear your active table filters to inspect all items.' : emptySubtitle}
            </p>
            <div className="pt-2">
              {hasActiveFilters ? (
                <button
                  type="button"
                  onClick={clearFilters}
                  className="vk-btn h-8 px-3.5 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)] text-xs font-medium text-[var(--text-main)] hover:bg-[var(--bg-hover)]"
                >
                  Clear Filters
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onOpenAddModal}
                  className="vk-btn h-8 px-3.5 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)] text-xs font-medium text-[var(--text-main)] hover:bg-[var(--bg-hover)]"
                >
                  Add Download
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[840px]">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-secondary)] text-[11px] font-medium text-[var(--text-secondary)]">
                  {onReorderQueue && <th className="w-7 pl-2 py-2.5" aria-label="Drag priority handle" />}
                  <th className={`w-10 ${onReorderQueue ? 'pl-1' : 'pl-4'} pr-2 py-2.5`}>
                    <input
                      type="checkbox"
                      checked={allSelected}
                      onChange={toggleAll}
                      aria-label="Select all downloads"
                      className="rounded border-[var(--border)] accent-[var(--accent)]"
                    />
                  </th>
                  <th className="px-2 py-2.5">
                    <button type="button" onClick={() => toggleSort('name')} className="inline-flex items-center gap-1 hover:text-[var(--text-main)]">
                      File <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="px-2 py-2.5 w-28">
                    <button type="button" onClick={() => toggleSort('size')} className="inline-flex items-center gap-1 hover:text-[var(--text-main)]">
                      Size <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="px-2 py-2.5 w-44">
                    <button type="button" onClick={() => toggleSort('progress')} className="inline-flex items-center gap-1 hover:text-[var(--text-main)]">
                      Progress <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="px-2 py-2.5 w-28 text-right">
                    <button type="button" onClick={() => toggleSort('speed')} className="inline-flex items-center gap-1 hover:text-[var(--text-main)] ml-auto">
                      Speed <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="px-2 py-2.5 w-20 text-right">ETA</th>
                  <th className="px-2 py-2.5 w-28">
                    <button type="button" onClick={() => toggleSort('status')} className="inline-flex items-center gap-1 hover:text-[var(--text-main)]">
                      Status <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="px-4 py-2.5 w-48 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)] text-xs">
                {sorted.map((item, idx) => {
                  const pct = computeOverallProgress(item.downloadedBytes, item.totalBytes);
                  const isActive = item.status === 'downloading' || item.status === 'connecting' || item.status === 'verifying';
                  const isQueueable = Boolean(onReorderQueue) && item.status !== 'completed' && item.status !== 'cancelled';
                  const checked = selectedIds.has(item.id);
                  const isDropTarget = dragOverId === item.id && draggedId !== item.id;
                  return (
                    <tr
                      key={item.id}
                      draggable={isQueueable}
                      onDragStart={(e) => {
                        if (!isQueueable) return;
                        setDraggedId(item.id);
                        e.dataTransfer.effectAllowed = 'move';
                        e.dataTransfer.setData('text/plain', item.id);
                      }}
                      onDragOver={(e) => {
                        if (!isQueueable || !draggedId || draggedId === item.id) return;
                        e.preventDefault();
                        e.dataTransfer.dropEffect = 'move';
                        if (dragOverId !== item.id) setDragOverId(item.id);
                      }}
                      onDragLeave={() => {
                        if (dragOverId === item.id) setDragOverId(null);
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        const sourceId = draggedId || e.dataTransfer.getData('text/plain');
                        setDraggedId(null);
                        setDragOverId(null);
                        if (!onReorderQueue || !isQueueable || !sourceId || sourceId === item.id) return;
                        const targetPos = item.queuePosition > 0 ? item.queuePosition : idx + 1;
                        void onReorderQueue(sourceId, targetPos);
                      }}
                      onDragEnd={() => {
                        setDraggedId(null);
                        setDragOverId(null);
                      }}
                      onClick={() => onSelectDownload(item)}
                      className={`transition-colors cursor-pointer ${
                        isDropTarget ? 'border-t-2 border-t-[var(--accent)] bg-[var(--accent-soft)]/50' : ''
                      } ${
                        draggedId === item.id ? 'opacity-50' : ''
                      } ${
                        checked ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--bg-hover)]/40'
                      }`}
                    >
                      {onReorderQueue && (
                        <td
                          className={`pl-2 ${rowPad} text-[var(--text-muted)]`}
                          onClick={(e) => e.stopPropagation()}
                        >
                          {isQueueable ? (
                            <span
                              title="Drag to reorder queue priority"
                              className="inline-flex items-center justify-center w-5 h-6 cursor-grab active:cursor-grabbing hover:text-[var(--text-main)]"
                            >
                              <GripVertical className="w-3.5 h-3.5" />
                            </span>
                          ) : null}
                        </td>
                      )}
                      <td className={`${onReorderQueue ? 'pl-1' : 'pl-4'} pr-2 ${rowPad}`} onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleOne(item.id)}
                          aria-label={`Select ${item.filename}`}
                          className="rounded border-[var(--border)] accent-[var(--accent)]"
                        />
                      </td>
                      <td className={`px-2 ${rowPad} max-w-[320px]`}>
                        <div className="flex items-center gap-1.5 min-w-0">
                          <div className="font-medium text-[var(--text-main)] truncate" title={item.filename}>
                            {item.filename}
                          </div>
                          {duplicateUrls.has(item.url.trim().toLowerCase()) && (
                            <span
                              title="Duplicate URL detected in download list"
                              className="shrink-0 px-1.5 py-0.5 rounded bg-[var(--warning)]/15 text-[var(--warning)] font-mono-tabular text-[9px] font-semibold uppercase"
                            >
                              Dup
                            </span>
                          )}
                        </div>
                        <div
                          className="text-[11px] text-[var(--text-muted)] truncate mt-0.5 font-mono-tabular"
                          title={`${item.category} · ${getProtocolLabel(item.protocol)} · ${item.connections} connections`}
                        >
                          {item.category} · {getProtocolLabel(item.protocol)}
                          {item.protocol === 'youtube' && item.youtubeFormat ? ` (${item.youtubeFormat.toUpperCase()})` : ''}
                          {' · '}
                          {isActive ? `${item.activeConnections}/${item.connections} conns` : `${item.connections} conns`}
                          {item.speedLimitKbps && item.speedLimitKbps > 0 ? ` · Cap ${item.speedLimitKbps} KB/s` : ''}
                          {item.mirrorUrls && item.mirrorUrls.length > 0 ? ` · ${item.mirrorUrls.length} mirror${item.mirrorUrls.length > 1 ? 's' : ''}` : ''}
                          {item.checksumVerified === true && item.status === 'completed' ? ' · SHA-256 OK' : ''}
                        </div>
                      </td>
                      <td className={`px-2 ${rowPad} font-mono-tabular text-[var(--text-secondary)] whitespace-nowrap`}>
                        {item.totalBytes > 0 ? formatBytes(item.totalBytes) : '—'}
                      </td>
                      <td className={`px-2 ${rowPad}`}>
                        <div className="flex items-center gap-2">
                          <div className="flex-1 h-2 rounded-full bg-[var(--bg-secondary)] border border-[var(--border-subtle)] overflow-hidden">
                            <div
                              className="h-full rounded-full transition-all duration-200"
                              style={{
                                width: `${pct}%`,
                                backgroundColor:
                                  item.status === 'completed'
                                    ? 'var(--success)'
                                    : item.status === 'failed' || item.status === 'cancelled'
                                    ? 'var(--error)'
                                    : item.status === 'paused'
                                    ? 'var(--warning)'
                                    : 'var(--accent)',
                              }}
                            />
                          </div>
                          <span className="font-mono-tabular text-[11px] font-medium text-[var(--text-main)] w-10 text-right">
                            {pct.toFixed(0)}%
                          </span>
                        </div>
                        <div className="text-[10px] text-[var(--text-secondary)] font-mono-tabular mt-0.5 truncate">
                          {item.stageLabel ? item.stageLabel : `${formatBytes(item.downloadedBytes)} downloaded`}
                        </div>
                      </td>
                      <td className={`px-2 ${rowPad} font-mono-tabular text-right whitespace-nowrap ${
                        isActive ? 'text-[var(--accent)] font-semibold' : 'text-[var(--text-muted)]'
                      }`}>
                        {isActive && !item.stageLabel ? formatSpeed(item.speedBps) : '—'}
                      </td>
                      <td className={`px-2 ${rowPad} font-mono-tabular text-right whitespace-nowrap ${
                        isActive && item.etaSeconds !== null ? 'text-[var(--text-main)] font-medium' : 'text-[var(--text-muted)]'
                      }`}>
                        {isActive ? (item.etaSeconds !== null ? formatEta(item.etaSeconds) : item.status === 'verifying' ? '…' : '—') : '—'}
                      </td>
                      <td className={`px-2 ${rowPad} whitespace-nowrap`}>
                        <span
                          className={`inline-flex items-center gap-1 font-medium capitalize ${
                            item.status === 'completed'
                              ? 'text-[var(--success)]'
                              : item.status === 'failed' || item.status === 'cancelled'
                              ? 'text-[var(--error)]'
                              : item.status === 'paused'
                              ? 'text-[var(--warning)]'
                              : isActive
                              ? 'text-[var(--accent)]'
                              : 'text-[var(--text-secondary)]'
                          }`}
                        >
                          {item.status === 'completed' && <CheckCircle2 className="w-3.5 h-3.5" />}
                          {item.status === 'verifying' && <ShieldCheck className="w-3.5 h-3.5" />}
                          {(item.status === 'failed' || item.status === 'cancelled') && <XCircle className="w-3.5 h-3.5" />}
                          {item.stageLabel ? 'processing' : item.status}
                        </span>
                      </td>
                      <td className={`px-4 ${rowPad}`} onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center justify-end gap-1">
                          {isActive ? (
                            <>
                              <button
                                type="button"
                                onClick={() => void onPause(item.id)}
                                aria-label={`Pause ${item.filename}`}
                                title="Pause"
                                className="vk-btn w-7 h-7 rounded-md flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--warning)]"
                              >
                                <Pause className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => void onCancel(item.id)}
                                aria-label={`Cancel ${item.filename}`}
                                title="Cancel"
                                className="vk-btn w-7 h-7 rounded-md flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--error)]"
                              >
                                <Square className="w-3 h-3" />
                              </button>
                            </>
                          ) : item.status === 'completed' ? (
                            <>
                              {onPreview && getPreviewKind(item.filename, item.mimeType) !== 'none' && (
                                <button
                                  type="button"
                                  onClick={() => onPreview(item)}
                                  aria-label={`Preview ${item.filename}`}
                                  title="Preview file"
                                  className="vk-btn w-7 h-7 rounded-md flex items-center justify-center text-[var(--accent)] hover:bg-[var(--bg-hover)]"
                                >
                                  <Eye className="w-3.5 h-3.5" />
                                </button>
                              )}
                              <a
                                href={`/api/downloads/${encodeURIComponent(item.id)}/file`}
                                download={item.filename}
                                aria-label={`Open or save ${item.filename}`}
                                title="Open / Save file"
                                className="vk-btn w-7 h-7 rounded-md flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--accent)]"
                              >
                                <ExternalLink className="w-3.5 h-3.5" />
                              </a>
                              <button
                                type="button"
                                onClick={() => onRevealFolder(item)}
                                aria-label={`Show ${item.filename} in folder`}
                                title="Show in folder"
                                className="vk-btn w-7 h-7 rounded-md flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-main)]"
                              >
                                <FolderOpen className="w-3.5 h-3.5" />
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={() => void onResume(item.id)}
                              aria-label={`Resume ${item.filename}`}
                              title="Resume / Start"
                              className="vk-btn w-7 h-7 rounded-md flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--accent)]"
                            >
                              <Play className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {onReorderQueue && item.status !== 'completed' && item.status !== 'cancelled' && (
                            <>
                              <button
                                type="button"
                                onClick={() => void onReorderQueue(item.id, 1)}
                                aria-label={`Move ${item.filename} to top of queue`}
                                title="Move to top"
                                className="vk-btn w-6 h-7 rounded-md flex items-center justify-center text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-main)]"
                              >
                                <ChevronsUp className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => void onReorderQueue(item.id, 'up')}
                                aria-label={`Move ${item.filename} up in queue`}
                                title="Move priority up"
                                className="vk-btn w-6 h-7 rounded-md flex items-center justify-center text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-main)]"
                              >
                                <ArrowUp className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => void onReorderQueue(item.id, 'down')}
                                aria-label={`Move ${item.filename} down in queue`}
                                title="Move priority down"
                                className="vk-btn w-6 h-7 rounded-md flex items-center justify-center text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-main)]"
                              >
                                <ArrowDown className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                onClick={() => void onReorderQueue(item.id, 9999)}
                                aria-label={`Move ${item.filename} to bottom of queue`}
                                title="Move to bottom"
                                className="vk-btn w-6 h-7 rounded-md flex items-center justify-center text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-main)]"
                              >
                                <ChevronsDown className="w-3 h-3" />
                              </button>
                            </>
                          )}
                          {onSetSpeedLimit && item.status !== 'completed' && item.status !== 'cancelled' && (
                            <div className="relative">
                              <button
                                type="button"
                                onClick={() => setSpeedCapOpenId((prev) => (prev === item.id ? null : item.id))}
                                aria-label={`Set speed cap for ${item.filename}`}
                                title={item.speedLimitKbps ? `Speed cap: ${item.speedLimitKbps} KB/s` : 'Set per-item speed cap'}
                                className={`vk-btn w-7 h-7 rounded-md flex items-center justify-center hover:bg-[var(--bg-hover)] ${
                                  item.speedLimitKbps ? 'text-[var(--accent)]' : 'text-[var(--text-secondary)] hover:text-[var(--text-main)]'
                                }`}
                              >
                                <Gauge className="w-3.5 h-3.5" />
                              </button>
                              {speedCapOpenId === item.id && (
                                <div className="absolute right-0 top-8 z-30 w-36 rounded-lg bg-[var(--bg-card)] border border-[var(--border)] shadow-xl p-1 text-[11px] font-mono-tabular">
                                  {[
                                    { label: 'Unlimited', kbps: 0 },
                                    { label: '256 KB/s', kbps: 256 },
                                    { label: '1 MB/s', kbps: 1024 },
                                    { label: '5 MB/s', kbps: 5120 },
                                    { label: '10 MB/s', kbps: 10240 },
                                  ].map((opt) => (
                                    <button
                                      key={opt.kbps}
                                      type="button"
                                      onClick={() => {
                                        void onSetSpeedLimit(item.id, opt.kbps);
                                        setSpeedCapOpenId(null);
                                      }}
                                      className={`w-full text-left px-2 py-1 rounded hover:bg-[var(--bg-hover)] ${
                                        (item.speedLimitKbps ?? 0) === opt.kbps ? 'text-[var(--accent)] font-semibold' : 'text-[var(--text-main)]'
                                      }`}
                                    >
                                      {opt.label}
                                    </button>
                                  ))}
                                </div>
                              )}
                            </div>
                          )}
                          {onBatchRename && (
                            <button
                              type="button"
                              onClick={() => setRenameItems([item])}
                              aria-label={`Rename ${item.filename}`}
                              title="Rename / Organize"
                              className="vk-btn w-7 h-7 rounded-md flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--accent)]"
                            >
                              <PencilLine className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {onCopy && (
                            <button
                              type="button"
                              onClick={() => onCopy(item.url, 'source URL')}
                              aria-label={`Copy URL for ${item.filename}`}
                              title="Copy source URL"
                              className="vk-btn w-7 h-7 rounded-md flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-main)]"
                            >
                              <Copy className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void onRestart(item.id)}
                            aria-label={`Restart ${item.filename}`}
                            title="Restart"
                            className="vk-btn w-7 h-7 rounded-md flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-main)]"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onRemoveRequest(item)}
                            aria-label={`Remove ${item.filename}`}
                            title="Remove"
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

      {onBatchRename && (
        <BatchRenameModal
          open={renameItems.length > 0}
          items={renameItems}
          onClose={() => setRenameItems([])}
          onApply={async (payload) => {
            await onBatchRename(payload);
            setSelectedIds(new Set());
          }}
        />
      )}
    </div>
  );
}

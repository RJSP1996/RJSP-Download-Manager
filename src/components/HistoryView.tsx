import { useMemo, useState } from 'react';
import { Copy, Download, History as HistoryIcon, RotateCcw, Search, Trash2, X } from 'lucide-react';
import type { DownloadCategory, HistoryEntry } from '../shared/types';
import { formatBytes } from '../shared/utils';

interface HistoryViewProps {
  entries: HistoryEntry[];
  onClearHistory: () => void;
  onDeleteEntry: (id: string) => Promise<void>;
  onRedownload: (entry: HistoryEntry) => Promise<void>;
  onCopy: (text: string, label: string) => void;
}

const HISTORY_CATEGORIES: DownloadCategory[] = [
  'Programs',
  'Compressed',
  'Videos',
  'Audio',
  'Documents',
  'Images',
  'Torrents',
  'Other',
];

export function HistoryView({
  entries,
  onClearHistory,
  onDeleteEntry,
  onRedownload,
  onCopy,
}: HistoryViewProps) {
  const [filterQuery, setFilterQuery] = useState('');
  const [engineFilter, setEngineFilter] = useState<'all' | 'direct' | 'torrent'>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [dateRange, setDateRange] = useState<'all' | 'today' | '7d' | '30d'>('all');
  const [busyId, setBusyId] = useState<string | null>(null);

  const hasFilters =
    filterQuery.trim() !== '' ||
    engineFilter !== 'all' ||
    categoryFilter !== 'all' ||
    dateRange !== 'all';

  const filteredEntries = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    const now = Date.now();
    const startOfToday = new Date();
    startOfToday.setHours(0, 0, 0, 0);

    return entries.filter((entry) => {
      if (engineFilter !== 'all' && entry.engine !== engineFilter) return false;
      if (categoryFilter !== 'all' && entry.category !== categoryFilter) return false;
      if (dateRange === 'today' && entry.completedAt < startOfToday.getTime()) return false;
      if (dateRange === '7d' && entry.completedAt < now - 7 * 86_400_000) return false;
      if (dateRange === '30d' && entry.completedAt < now - 30 * 86_400_000) return false;
      if (q) {
        const hay = `${entry.name} ${entry.urlOrHash} ${entry.destination} ${entry.checksum ?? ''} ${entry.category}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [entries, filterQuery, engineFilter, categoryFilter, dateRange]);

  const handleExportCsv = () => {
    const esc = (v: string | number | null | undefined) => {
      const s = String(v ?? '');
      return `"${s.replace(/"/g, '""')}"`;
    };
    const header = ['Name', 'Engine', 'Category', 'SizeBytes', 'Status', 'Destination', 'UrlOrHash', 'ChecksumSHA256', 'CompletedAt'];
    const rows = filteredEntries.map((e) =>
      [
        esc(e.name),
        esc(e.engine),
        esc(e.category),
        e.sizeBytes,
        esc(e.status),
        esc(e.destination),
        esc(e.urlOrHash),
        esc(e.checksum ?? ''),
        esc(new Date(e.completedAt).toISOString()),
      ].join(','),
    );
    const csv = [header.join(','), ...rows].join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `rjsp-history-${new Date().toISOString().slice(0, 10)}.csv`;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };

  const handleRedownloadClick = async (entry: HistoryEntry) => {
    setBusyId(entry.id);
    try {
      await onRedownload(entry);
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteClick = async (entry: HistoryEntry) => {
    setBusyId(entry.id);
    try {
      await onDeleteEntry(entry.id);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-4 pb-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-[var(--text-main)]">History</h1>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            Persistent SQLite transfer log with SHA-256 checksums, re-download, and copy actions
          </p>
        </div>
        {entries.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={filteredEntries.length === 0}
              className="vk-btn h-8 px-3 rounded-lg bg-[var(--bg-card)] border border-[var(--border)] text-xs font-medium text-[var(--text-main)] hover:bg-[var(--bg-hover)] flex items-center gap-1.5 disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5 text-[var(--accent)]" /> Export CSV ({filteredEntries.length})
            </button>
            <button
              type="button"
              onClick={onClearHistory}
              className="vk-btn h-8 px-3 rounded-lg bg-[var(--bg-card)] border border-[var(--border)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--error)] hover:border-[var(--error)]/40 flex items-center gap-1.5"
            >
              <Trash2 className="w-3.5 h-3.5" /> Clear History
            </button>
          </div>
        )}
      </div>

      {entries.length > 0 && (
        <div className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] px-3 py-2 flex flex-wrap items-center gap-2 text-xs">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={filterQuery}
              onChange={(e) => setFilterQuery(e.target.value)}
              placeholder="Filter by filename, URL/hash, path, or checksum…"
              aria-label="Filter history"
              className="w-full h-7 pl-8 pr-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-xs text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
            />
          </div>
          <select
            aria-label="Filter history by engine"
            value={engineFilter}
            onChange={(e) => setEngineFilter(e.target.value as 'all' | 'direct' | 'torrent')}
            className="h-7 px-2 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-xs text-[var(--text-main)]"
          >
            <option value="all">All Engines</option>
            <option value="direct">Direct</option>
            <option value="torrent">Torrent</option>
          </select>
          <select
            aria-label="Filter history by category"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="h-7 px-2 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-xs text-[var(--text-main)]"
          >
            <option value="all">All Categories</option>
            {HISTORY_CATEGORIES.map((cat) => (
              <option key={cat} value={cat}>
                {cat}
              </option>
            ))}
          </select>
          <select
            aria-label="Filter history by date range"
            value={dateRange}
            onChange={(e) => setDateRange(e.target.value as 'all' | 'today' | '7d' | '30d')}
            className="h-7 px-2 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-xs text-[var(--text-main)]"
          >
            <option value="all">All Time</option>
            <option value="today">Today</option>
            <option value="7d">Last 7 Days</option>
            <option value="30d">Last 30 Days</option>
          </select>
          {hasFilters && (
            <button
              type="button"
              onClick={() => {
                setFilterQuery('');
                setEngineFilter('all');
                setCategoryFilter('all');
                setDateRange('all');
              }}
              className="vk-btn h-7 px-2 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-main)] flex items-center gap-1"
            >
              <X className="w-3 h-3" /> Clear
            </button>
          )}
        </div>
      )}

      <div className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] overflow-hidden">
        {filteredEntries.length === 0 ? (
          <div className="px-6 py-14 text-center space-y-1.5">
            <HistoryIcon className="w-5 h-5 text-[var(--text-muted)] mx-auto" />
            <p className="text-sm font-medium text-[var(--text-main)]">
              {hasFilters ? 'No matching history entries' : 'Transfer history is empty'}
            </p>
            <p className="text-xs text-[var(--text-secondary)]">
              {hasFilters
                ? 'Adjust or clear your active filters to view recorded transfers.'
                : 'Completed downloads and checksum verification results will be recorded here automatically.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[880px] text-xs">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-secondary)] text-[11px] font-medium text-[var(--text-secondary)]">
                  <th className="px-4 py-2.5">File</th>
                  <th className="px-2 py-2.5 w-20">Engine</th>
                  <th className="px-2 py-2.5 w-24">Category</th>
                  <th className="px-2 py-2.5 w-24 text-right">Size</th>
                  <th className="px-2 py-2.5 w-36">SHA-256</th>
                  <th className="px-2 py-2.5 w-40 text-right">Completed</th>
                  <th className="px-4 py-2.5 w-28 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {filteredEntries.map((entry) => {
                  const canRedownload =
                    entry.engine === 'direct'
                      ? /^(https?|ftps?|vektor-test):\/\//i.test(entry.urlOrHash)
                      : /^[a-f0-9]{40}$/i.test(entry.urlOrHash) || entry.urlOrHash.toLowerCase().startsWith('magnet:');
                  const isBusy = busyId === entry.id;
                  return (
                    <tr key={entry.id} className="hover:bg-[var(--bg-hover)]/35">
                      <td className="px-4 py-3 max-w-[280px]">
                        <div className="font-medium text-[var(--text-main)] truncate" title={entry.name}>
                          {entry.name}
                        </div>
                        <div
                          className="text-[11px] text-[var(--text-muted)] font-mono-tabular truncate"
                          title={entry.urlOrHash || entry.destination}
                        >
                          {entry.destination}
                        </div>
                      </td>
                      <td className="px-2 py-3 capitalize text-[var(--text-secondary)]">{entry.engine}</td>
                      <td className="px-2 py-3 text-[var(--text-secondary)]">{entry.category}</td>
                      <td className="px-2 py-3 font-mono-tabular text-right text-[var(--text-secondary)]">
                        {formatBytes(entry.sizeBytes)}
                      </td>
                      <td className="px-2 py-3 font-mono-tabular text-[11px] text-[var(--text-muted)]">
                        {entry.checksum ? (
                          <button
                            type="button"
                            onClick={() => onCopy(entry.checksum!, 'SHA-256 checksum')}
                            title={`Copy full SHA-256: ${entry.checksum}`}
                            className="inline-flex items-center gap-1 hover:text-[var(--text-main)]"
                          >
                            <span>{entry.checksum.slice(0, 12)}…</span>
                            <Copy className="w-3 h-3 opacity-60" />
                          </button>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="px-2 py-3 font-mono-tabular text-right text-[var(--text-muted)] whitespace-nowrap">
                        {new Date(entry.completedAt).toLocaleString()}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center justify-end gap-1">
                          {entry.urlOrHash && (
                            <button
                              type="button"
                              onClick={() =>
                                onCopy(
                                  entry.urlOrHash,
                                  entry.engine === 'torrent' ? 'info hash' : 'source URL',
                                )
                              }
                              aria-label={`Copy ${entry.engine === 'torrent' ? 'info hash' : 'URL'} for ${entry.name}`}
                              title={entry.engine === 'torrent' ? 'Copy info hash' : 'Copy source URL'}
                              className="vk-btn w-7 h-7 rounded-md flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-main)]"
                            >
                              <Copy className="w-3.5 h-3.5" />
                            </button>
                          )}
                          {canRedownload && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handleRedownloadClick(entry)}
                              aria-label={`Re-download ${entry.name}`}
                              title="Re-download"
                              className="vk-btn w-7 h-7 rounded-md flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--accent)] disabled:opacity-50"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => void handleDeleteClick(entry)}
                            aria-label={`Delete history entry ${entry.name}`}
                            title="Delete history entry"
                            className="vk-btn w-7 h-7 rounded-md flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--error)] disabled:opacity-50"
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
    </div>
  );
}

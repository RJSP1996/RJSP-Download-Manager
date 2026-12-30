import { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  Info,
  RefreshCw,
  ScrollText,
  Search,
  Trash2,
  AlertTriangle,
  X,
} from 'lucide-react';
import type { ActivityLogEntry, ActivityLogLevel, ActivityLogSource } from '../shared/types';
import { api } from '../lib/api';

const LEVEL_OPTIONS: Array<{ value: '' | ActivityLogLevel; label: string }> = [
  { value: '', label: 'All Levels' },
  { value: 'error', label: 'Errors' },
  { value: 'warning', label: 'Warnings' },
  { value: 'success', label: 'Success' },
  { value: 'info', label: 'Info' },
];

const SOURCE_OPTIONS: Array<{ value: '' | ActivityLogSource; label: string }> = [
  { value: '', label: 'All Sources' },
  { value: 'direct', label: 'Direct Engine' },
  { value: 'torrent', label: 'BitTorrent' },
  { value: 'checksum', label: 'Checksum' },
  { value: 'scheduler', label: 'Scheduler' },
  { value: 'rss', label: 'RSS Feeds' },
  { value: 'converter', label: 'Media Queue' },
  { value: 'system', label: 'System' },
];

function escapeCsvCell(value: string): string {
  if (/[",\n\r]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function ActivityLogsView() {
  const [logs, setLogs] = useState<ActivityLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [level, setLevel] = useState<'' | ActivityLogLevel>('');
  const [source, setSource] = useState<'' | ActivityLogSource>('');
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string | null>(null);

  const loadLogs = useCallback(async () => {
    setError(null);
    try {
      const data = await api.listActivityLogs({
        level: level || undefined,
        source: source || undefined,
        q: query.trim() || undefined,
        limit: 300,
      });
      setLogs(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load activity logs.');
    } finally {
      setLoading(false);
    }
  }, [level, source, query]);

  useEffect(() => {
    const id = window.setTimeout(() => {
      void loadLogs();
    }, 150);
    return () => window.clearTimeout(id);
  }, [loadLogs]);

  const handleClear = async () => {
    try {
      await api.clearActivityLogs();
      setLogs([]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to clear logs.');
    }
  };

  const handleExportCsv = () => {
    const header = ['Timestamp', 'Level', 'Source', 'Message', 'Detail'];
    const rows = logs.map((entry) => [
      new Date(entry.createdAt).toISOString(),
      entry.level,
      entry.source,
      entry.message,
      entry.detail ?? '',
    ]);
    const csv = [header, ...rows].map((row) => row.map(escapeCsvCell).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `rjsp-activity-logs-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const levelMeta = (lvl: ActivityLogLevel) => {
    if (lvl === 'error') return { Icon: AlertCircle, color: 'text-[var(--error)]', bg: 'bg-[var(--error)]/10 border-[var(--error)]/30' };
    if (lvl === 'warning') return { Icon: AlertTriangle, color: 'text-[var(--warning)]', bg: 'bg-[var(--warning)]/10 border-[var(--warning)]/30' };
    if (lvl === 'success') return { Icon: CheckCircle2, color: 'text-[var(--success)]', bg: 'bg-[var(--success)]/10 border-[var(--success)]/30' };
    return { Icon: Info, color: 'text-[var(--accent)]', bg: 'bg-[var(--accent-soft)] border-[var(--accent)]/25' };
  };

  const errorCount = logs.filter((l) => l.level === 'error').length;
  const warningCount = logs.filter((l) => l.level === 'warning').length;

  return (
    <div className="space-y-4 pb-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-[var(--text-main)]">Activity &amp; Error Logs</h1>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            Track retries, checksum checks, schedule changes, and transfer failures
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadLogs()}
            className="vk-btn h-8 px-3 rounded-lg bg-[var(--bg-card)] border border-[var(--border)] text-xs font-medium text-[var(--text-main)] hover:bg-[var(--bg-hover)] flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={logs.length === 0}
            className="vk-btn h-8 px-3 rounded-lg bg-[var(--bg-card)] border border-[var(--border)] text-xs font-medium text-[var(--text-main)] hover:bg-[var(--bg-hover)] flex items-center gap-1.5 disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export CSV</span>
          </button>
          <button
            type="button"
            onClick={() => void handleClear()}
            disabled={logs.length === 0}
            className="vk-btn h-8 px-3 rounded-lg bg-[var(--bg-card)] border border-[var(--border)] text-xs font-medium text-[var(--error)] hover:bg-[var(--error)]/10 flex items-center gap-1.5 disabled:opacity-50"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>Clear Logs</span>
          </button>
        </div>
      </div>

      {/* Filter toolbar */}
      <div className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] p-3 flex flex-wrap items-center gap-2 text-xs">
        <div className="relative flex-1 min-w-[180px]">
          <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search messages or error details…"
            aria-label="Search activity logs"
            className="w-full h-8 pl-8 pr-7 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="Clear log search"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-[var(--text-main)]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
        <select
          aria-label="Filter by level"
          value={level}
          onChange={(e) => setLevel(e.target.value as '' | ActivityLogLevel)}
          className="h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
        >
          {LEVEL_OPTIONS.map((o) => (
            <option key={o.value || 'all'} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <select
          aria-label="Filter by source"
          value={source}
          onChange={(e) => setSource(e.target.value as '' | ActivityLogSource)}
          className="h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
        >
          {SOURCE_OPTIONS.map((o) => (
            <option key={o.value || 'all'} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <span className="text-[11px] font-mono-tabular text-[var(--text-muted)] ml-auto">
          {logs.length} shown{errorCount > 0 ? ` · ${errorCount} err` : ''}{warningCount > 0 ? ` · ${warningCount} warn` : ''}
        </span>
      </div>

      {error && (
        <p className="text-xs text-[var(--error)]" role="alert">
          {error}
        </p>
      )}

      <section className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] overflow-hidden">
        {loading && logs.length === 0 ? (
          <div className="p-8 text-center text-xs text-[var(--text-muted)]">Loading activity logs…</div>
        ) : logs.length === 0 ? (
          <div className="px-6 py-10 text-center space-y-2">
            <ScrollText className="w-8 h-8 text-[var(--text-muted)]/60 mx-auto" />
            <p className="text-sm font-medium text-[var(--text-main)]">No matching log entries</p>
            <p className="text-xs text-[var(--text-secondary)]">
              Retries, checksum checks, schedule changes, and errors will appear here automatically.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-subtle)] max-h-[65vh] overflow-y-auto">
            {logs.map((entry) => {
              const meta = levelMeta(entry.level);
              const Icon = meta.Icon;
              return (
                <div
                  key={entry.id}
                  className="px-3.5 sm:px-4 py-2.5 flex items-start gap-3 text-xs hover:bg-[var(--bg-hover)]/35 transition-colors"
                >
                  <span className={`mt-0.5 w-6 h-6 rounded-md border flex items-center justify-center shrink-0 ${meta.bg}`}>
                    <Icon className={`w-3.5 h-3.5 ${meta.color}`} />
                  </span>
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="font-medium text-[var(--text-main)] break-words">{entry.message}</span>
                      <span className="text-[10px] font-mono-tabular uppercase px-1.5 py-0.5 rounded bg-[var(--bg-secondary)] border border-[var(--border-subtle)] text-[var(--text-secondary)]">
                        {entry.source}
                      </span>
                    </div>
                    {entry.detail && (
                      <div className="text-[11px] font-mono-tabular text-[var(--text-muted)] break-all">
                        {entry.detail}
                      </div>
                    )}
                  </div>
                  <span className="text-[10px] font-mono-tabular text-[var(--text-muted)] shrink-0 whitespace-nowrap mt-0.5">
                    {new Date(entry.createdAt).toLocaleString()}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

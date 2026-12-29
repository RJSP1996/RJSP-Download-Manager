import { Trash2 } from 'lucide-react';
import type { HistoryEntry } from '../shared/types';
import { formatBytes } from '../shared/utils';

interface HistoryViewProps {
  entries: HistoryEntry[];
  onClearHistory: () => void;
}

export function HistoryView({ entries, onClearHistory }: HistoryViewProps) {
  return (
    <div className="space-y-4 pb-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-[var(--text-main)]">History</h1>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            Persistent SQLite transfer log with SHA-256 checksums
          </p>
        </div>
        {entries.length > 0 && (
          <button
            type="button"
            onClick={onClearHistory}
            className="vk-btn h-8 px-3 rounded-lg bg-[var(--bg-card)] border border-[var(--border)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--error)] hover:border-[var(--error)]/40 flex items-center gap-1.5"
          >
            <Trash2 className="w-3.5 h-3.5" /> Clear History
          </button>
        )}
      </div>

      <div className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] overflow-hidden">
        {entries.length === 0 ? (
          <div className="px-6 py-14 text-center space-y-1.5">
            <p className="text-sm font-medium text-[var(--text-main)]">Transfer history is empty</p>
            <p className="text-xs text-[var(--text-secondary)]">
              Completed downloads and checksum verification results will be recorded here automatically.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[760px] text-xs">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-secondary)] text-[11px] font-medium text-[var(--text-secondary)]">
                  <th className="px-4 py-2.5">File</th>
                  <th className="px-2 py-2.5 w-24">Engine</th>
                  <th className="px-2 py-2.5 w-24">Category</th>
                  <th className="px-2 py-2.5 w-24 text-right">Size</th>
                  <th className="px-2 py-2.5 w-36">SHA-256</th>
                  <th className="px-4 py-2.5 w-40 text-right">Completed</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {entries.map((entry) => (
                  <tr key={entry.id} className="hover:bg-[var(--bg-hover)]/35">
                    <td className="px-4 py-3 max-w-[260px]">
                      <div className="font-medium text-[var(--text-main)] truncate">{entry.name}</div>
                      <div className="text-[11px] text-[var(--text-muted)] font-mono-tabular truncate">{entry.destination}</div>
                    </td>
                    <td className="px-2 py-3 capitalize text-[var(--text-secondary)]">{entry.engine}</td>
                    <td className="px-2 py-3 text-[var(--text-secondary)]">{entry.category}</td>
                    <td className="px-2 py-3 font-mono-tabular text-right text-[var(--text-secondary)]">{formatBytes(entry.sizeBytes)}</td>
                    <td className="px-2 py-3 font-mono-tabular text-[11px] text-[var(--text-muted)]" title={entry.checksum ?? undefined}>
                      {entry.checksum ? `${entry.checksum.slice(0, 12)}…` : '—'}
                    </td>
                    <td className="px-4 py-3 font-mono-tabular text-right text-[var(--text-muted)] whitespace-nowrap">
                      {new Date(entry.completedAt).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

import { AlignJustify, Pause, PencilLine, Play, RotateCcw, Rows3, Search, Trash2, X } from 'lucide-react';
import type { LayoutDensity } from '../../shared/types';
import { CATEGORY_FILTER_OPTIONS } from './types';

interface DownloadsToolbarProps {
  filterQuery: string;
  statusFilter: string;
  protocolFilter: string;
  categoryFilter: string;
  density: LayoutDensity;
  hasActiveFilters: boolean;
  selectedCount: number;
  canBatchRename: boolean;
  onChangeQuery: (val: string) => void;
  onChangeStatus: (val: string) => void;
  onChangeProtocol: (val: string) => void;
  onChangeCategory: (val: string) => void;
  onChangeDensity?: (density: LayoutDensity) => void;
  onClearFilters: () => void;
  onBulkResume: () => void;
  onBulkPause: () => void;
  onBulkRestart: () => void;
  onBulkRename: () => void;
  onBulkRemove: () => void;
}

export function DownloadsToolbar({
  filterQuery,
  statusFilter,
  protocolFilter,
  categoryFilter,
  density,
  hasActiveFilters,
  selectedCount,
  canBatchRename,
  onChangeQuery,
  onChangeStatus,
  onChangeProtocol,
  onChangeCategory,
  onChangeDensity,
  onClearFilters,
  onBulkResume,
  onBulkPause,
  onBulkRestart,
  onBulkRename,
  onBulkRemove,
}: DownloadsToolbarProps) {
  return (
    <>
      <div className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] px-3 py-2 flex flex-wrap items-center gap-2 text-xs">
        <div className="relative flex-1 min-w-[180px]">
          <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={filterQuery}
            onChange={(e) => onChangeQuery(e.target.value)}
            placeholder="Filter by filename or URL…"
            aria-label="Filter downloads"
            className="w-full h-7 pl-8 pr-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-xs text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)]"
          />
        </div>
        <select
          aria-label="Filter by status"
          value={statusFilter}
          onChange={(e) => onChangeStatus(e.target.value)}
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
          onChange={(e) => onChangeProtocol(e.target.value)}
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
          onChange={(e) => onChangeCategory(e.target.value)}
          className="h-7 px-2 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-xs text-[var(--text-main)]"
        >
          <option value="all">All Categories</option>
          {CATEGORY_FILTER_OPTIONS.map((cat) => (
            <option key={cat} value={cat}>
              {cat}
            </option>
          ))}
        </select>

        {onChangeDensity && (
          <div
            role="group"
            aria-label="Table row density"
            className="inline-flex h-7 rounded-md bg-[var(--bg-secondary)] p-0.5 border border-[var(--border-subtle)] shrink-0"
          >
            <button
              type="button"
              onClick={() => onChangeDensity('comfortable')}
              title="Comfortable rows"
              aria-pressed={density === 'comfortable'}
              className={`vk-btn px-1.5 rounded flex items-center justify-center ${
                density === 'comfortable'
                  ? 'bg-[var(--accent)] text-[var(--accent-contrast)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-main)]'
              }`}
            >
              <Rows3 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => onChangeDensity('compact')}
              title="Compact rows"
              aria-pressed={density === 'compact'}
              className={`vk-btn px-1.5 rounded flex items-center justify-center ${
                density === 'compact'
                  ? 'bg-[var(--accent)] text-[var(--accent-contrast)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-main)]'
              }`}
            >
              <AlignJustify className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {hasActiveFilters && (
          <button
            type="button"
            onClick={onClearFilters}
            className="vk-btn h-7 px-2 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-main)] flex items-center gap-1"
          >
            <X className="w-3 h-3" />
            <span>Clear</span>
          </button>
        )}
      </div>

      {selectedCount > 0 && (
        <div className="rounded-lg bg-[var(--bg-card)] border border-[var(--accent)]/40 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-medium text-[var(--text-main)] font-mono-tabular">
            {selectedCount} selected
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={onBulkResume}
              className="vk-btn h-7 px-2.5 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)] flex items-center gap-1"
            >
              <Play className="w-3 h-3 text-[var(--success)]" /> Resume
            </button>
            <button
              type="button"
              onClick={onBulkPause}
              className="vk-btn h-7 px-2.5 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)] flex items-center gap-1"
            >
              <Pause className="w-3 h-3 text-[var(--warning)]" /> Pause
            </button>
            <button
              type="button"
              onClick={onBulkRestart}
              className="vk-btn h-7 px-2.5 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)] flex items-center gap-1"
            >
              <RotateCcw className="w-3 h-3" /> Restart
            </button>
            {canBatchRename && (
              <button
                type="button"
                onClick={onBulkRename}
                className="vk-btn h-7 px-2.5 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)] flex items-center gap-1"
              >
                <PencilLine className="w-3 h-3 text-[var(--accent)]" /> Rename / Organize
              </button>
            )}
            <button
              type="button"
              onClick={onBulkRemove}
              className="vk-btn h-7 px-2.5 rounded-md bg-[var(--bg-secondary)] border border-[var(--error)]/40 hover:bg-[var(--error)]/15 text-[var(--error)] flex items-center gap-1"
            >
              <Trash2 className="w-3 h-3" /> Remove
            </button>
          </div>
        </div>
      )}
    </>
  );
}

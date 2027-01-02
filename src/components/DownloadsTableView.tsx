import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpDown, Download } from 'lucide-react';
import type { DownloadItem, LayoutDensity } from '../shared/types';
import { sortDownloads } from '../shared/utils';
import { BatchRenameModal } from './BatchRenameModal';
import { DownloadsToolbar } from './downloads-table/DownloadsToolbar';
import { DownloadRow } from './downloads-table/DownloadRow';
import { RowContextMenu } from './downloads-table/RowContextMenu';
import type { ContextMenuState, SortKey } from './downloads-table/types';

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
  onVerify?: (id: string) => Promise<void>;
  onChangeDensity?: (density: LayoutDensity) => void;
  onQuickAddUrl?: (url: string) => Promise<void>;
  onCopy?: (text: string, label: string) => void;
  onPreview?: (item: DownloadItem) => void;
  defaultQueueOrder?: boolean;
}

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
  onVerify,
  onChangeDensity,
  onQuickAddUrl,
  onCopy,
  onPreview,
  defaultQueueOrder = false,
}: DownloadsTableViewProps) {
  const [sortBy, setSortBy] = useState<SortKey>(defaultQueueOrder ? 'queue' : 'date');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>(defaultQueueOrder ? 'asc' : 'desc');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  const [filterQuery, setFilterQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [protocolFilter, setProtocolFilter] = useState<string>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');

  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);
  const [urlDragOver, setUrlDragOver] = useState(false);

  const [renameItems, setRenameItems] = useState<DownloadItem[]>([]);
  const [speedCapOpenId, setSpeedCapOpenId] = useState<string | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  const draggedIdRef = useRef<string | null>(null);
  const dragOverIdRef = useRef<string | null>(null);
  draggedIdRef.current = draggedId;
  dragOverIdRef.current = dragOverId;

  const callbacksRef = useRef({
    onSelectDownload,
    onPause,
    onResume,
    onCancel,
    onRestart,
    onRemoveRequest,
    onRevealFolder,
    onReorderQueue,
    onSetSpeedLimit,
    onVerify,
    onCopy,
    onPreview,
  });
  useEffect(() => {
    callbacksRef.current = {
      onSelectDownload,
      onPause,
      onResume,
      onCancel,
      onRestart,
      onRemoveRequest,
      onRevealFolder,
      onReorderQueue,
      onSetSpeedLimit,
      onVerify,
      onCopy,
      onPreview,
    };
  });

  const handleToggleSpeedCap = useCallback((id: string) => {
    setSpeedCapOpenId((prev) => (prev === id ? null : id));
  }, []);
  const handleCloseSpeedCap = useCallback(() => setSpeedCapOpenId(null), []);
  const handleDragStart = useCallback((id: string) => setDraggedId(id), []);
  const handleDragOver = useCallback((id: string) => {
    const active = draggedIdRef.current;
    if (active && active !== id && dragOverIdRef.current !== id) setDragOverId(id);
  }, []);
  const handleDragLeave = useCallback((id: string) => {
    if (dragOverIdRef.current === id) setDragOverId(null);
  }, []);
  const handleDrop = useCallback((targetItem: DownloadItem, targetIdx: number, transferredId: string) => {
    const sourceId = draggedIdRef.current || transferredId;
    setDraggedId(null);
    setDragOverId(null);
    const reorder = callbacksRef.current.onReorderQueue;
    if (!reorder || !sourceId || sourceId === targetItem.id) return;
    const targetPos = targetItem.queuePosition > 0 ? targetItem.queuePosition : targetIdx + 1;
    void reorder(sourceId, targetPos);
  }, []);
  const handleDragEnd = useCallback(() => {
    setDraggedId(null);
    setDragOverId(null);
  }, []);
  const handleRowContextMenu = useCallback((target: DownloadItem, x: number, y: number) => {
    setContextMenu({ item: target, x, y });
  }, []);
  const handleSelectRow = useCallback((item: DownloadItem) => callbacksRef.current.onSelectDownload(item), []);
  const handlePauseRow = useCallback((id: string) => callbacksRef.current.onPause(id), []);
  const handleResumeRow = useCallback((id: string) => callbacksRef.current.onResume(id), []);
  const handleCancelRow = useCallback((id: string) => callbacksRef.current.onCancel(id), []);
  const handleRestartRow = useCallback((id: string) => callbacksRef.current.onRestart(id), []);
  const handleRemoveRow = useCallback((item: DownloadItem) => callbacksRef.current.onRemoveRequest(item), []);
  const handleRevealRow = useCallback((item: DownloadItem) => callbacksRef.current.onRevealFolder(item), []);
  const handleReorderRow = useCallback(
    (id: string, target: 'up' | 'down' | number) =>
      callbacksRef.current.onReorderQueue ? callbacksRef.current.onReorderQueue(id, target) : Promise.resolve(),
    [],
  );
  const handleSpeedLimitRow = useCallback(
    (id: string, kbps: number) =>
      callbacksRef.current.onSetSpeedLimit ? callbacksRef.current.onSetSpeedLimit(id, kbps) : Promise.resolve(),
    [],
  );
  const handleRenameRow = useCallback((target: DownloadItem) => setRenameItems([target]), []);
  const handleVerifyRow = useCallback(
    (id: string) => (callbacksRef.current.onVerify ? callbacksRef.current.onVerify(id) : Promise.resolve()),
    [],
  );
  const handleCopyRow = useCallback((text: string, label: string) => callbacksRef.current.onCopy?.(text, label), []);
  const handlePreviewRow = useCallback((item: DownloadItem) => callbacksRef.current.onPreview?.(item), []);

  const hasReorder = Boolean(onReorderQueue);
  const hasSpeedLimit = Boolean(onSetSpeedLimit);
  const hasBatchRename = Boolean(onBatchRename);
  const hasVerify = Boolean(onVerify);
  const hasCopy = Boolean(onCopy);
  const hasPreview = Boolean(onPreview);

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

  const toggleOne = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const clearFilters = () => {
    setFilterQuery('');
    setStatusFilter('all');
    setProtocolFilter('all');
    setCategoryFilter('all');
  };

  const selectedArray = Array.from(selectedIds).filter((id) => sorted.some((s) => s.id === id));

  return (
    <div className="space-y-4 pb-6">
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

      <DownloadsToolbar
        filterQuery={filterQuery}
        statusFilter={statusFilter}
        protocolFilter={protocolFilter}
        categoryFilter={categoryFilter}
        density={density}
        hasActiveFilters={hasActiveFilters}
        selectedCount={selectedArray.length}
        canBatchRename={Boolean(onBatchRename)}
        onChangeQuery={setFilterQuery}
        onChangeStatus={setStatusFilter}
        onChangeProtocol={setProtocolFilter}
        onChangeCategory={setCategoryFilter}
        onChangeDensity={onChangeDensity}
        onClearFilters={clearFilters}
        onBulkResume={() => void onBulkAction(selectedArray, 'resume')}
        onBulkPause={() => void onBulkAction(selectedArray, 'pause')}
        onBulkRestart={() => void onBulkAction(selectedArray, 'restart')}
        onBulkRename={() => setRenameItems(sorted.filter((s) => selectedIds.has(s.id)))}
        onBulkRemove={() => {
          void onBulkAction(selectedArray, 'remove');
          setSelectedIds(new Set());
        }}
      />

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
            <Download className="w-6 h-6 text-[var(--text-muted)]/70 mx-auto" />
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
            <table className="w-full text-left border-collapse min-w-[44rem]">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-secondary)] text-[0.6875rem] font-medium text-[var(--text-secondary)]">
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
                {sorted.map((item, idx) => (
                  <DownloadRow
                    key={item.id}
                    item={item}
                    index={idx}
                    density={density}
                    checked={selectedIds.has(item.id)}
                    isDuplicate={duplicateUrls.has(item.url.trim().toLowerCase())}
                    showReorder={Boolean(onReorderQueue)}
                    isDragged={draggedId === item.id}
                    isDropTarget={dragOverId === item.id && draggedId !== item.id}
                    speedCapOpen={speedCapOpenId === item.id}
                    onToggleOne={toggleOne}
                    onToggleSpeedCap={handleToggleSpeedCap}
                    onCloseSpeedCap={handleCloseSpeedCap}
                    onDragStart={handleDragStart}
                    onDragOver={handleDragOver}
                    onDragLeave={handleDragLeave}
                    onDrop={handleDrop}
                    onDragEnd={handleDragEnd}
                    onContextMenu={handleRowContextMenu}
                    onSelect={handleSelectRow}
                    onPause={handlePauseRow}
                    onResume={handleResumeRow}
                    onCancel={handleCancelRow}
                    onRestart={handleRestartRow}
                    onRemoveRequest={handleRemoveRow}
                    onRevealFolder={handleRevealRow}
                    onReorderQueue={hasReorder ? handleReorderRow : undefined}
                    onSetSpeedLimit={hasSpeedLimit ? handleSpeedLimitRow : undefined}
                    onRename={hasBatchRename ? handleRenameRow : undefined}
                    onVerify={hasVerify ? handleVerifyRow : undefined}
                    onCopy={hasCopy ? handleCopyRow : undefined}
                    onPreview={hasPreview ? handlePreviewRow : undefined}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <RowContextMenu
        menu={contextMenu}
        onClose={() => setContextMenu(null)}
        onSelectDownload={onSelectDownload}
        onPause={onPause}
        onResume={onResume}
        onRestart={onRestart}
        onRemoveRequest={onRemoveRequest}
        onRevealFolder={onRevealFolder}
        onReorderQueue={onReorderQueue}
        onVerify={onVerify}
        onRename={onBatchRename ? (target) => setRenameItems([target]) : undefined}
        onCopy={onCopy}
        onPreview={onPreview}
      />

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

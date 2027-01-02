import { memo } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  ChevronsDown,
  ChevronsUp,
  Copy,
  ExternalLink,
  Eye,
  FolderOpen,
  Gauge,
  GripVertical,
  Pause,
  PencilLine,
  Play,
  RotateCcw,
  ShieldCheck,
  Square,
  Trash2,
  XCircle,
} from 'lucide-react';
import type { DownloadItem, LayoutDensity } from '../../shared/types';
import {
  computeOverallProgress,
  formatBytes,
  formatEta,
  formatSpeed,
  getPreviewKind,
  getProtocolLabel,
} from '../../shared/utils';

interface DownloadRowProps {
  item: DownloadItem;
  index: number;
  density: LayoutDensity;
  checked: boolean;
  isDuplicate: boolean;
  showReorder: boolean;
  isDragged: boolean;
  isDropTarget: boolean;
  speedCapOpen: boolean;
  onToggleOne: (id: string) => void;
  onToggleSpeedCap: (id: string) => void;
  onCloseSpeedCap: () => void;
  onDragStart: (id: string) => void;
  onDragOver: (id: string) => void;
  onDragLeave: (id: string) => void;
  onDrop: (targetItem: DownloadItem, idx: number, sourceId: string) => void;
  onDragEnd: () => void;
  onContextMenu: (item: DownloadItem, x: number, y: number) => void;
  onSelect: (item: DownloadItem) => void;
  onPause: (id: string) => Promise<void>;
  onResume: (id: string) => Promise<void>;
  onCancel: (id: string) => Promise<void>;
  onRestart: (id: string) => Promise<void>;
  onRemoveRequest: (item: DownloadItem) => void;
  onRevealFolder: (item: DownloadItem) => void;
  onReorderQueue?: (id: string, target: 'up' | 'down' | number) => Promise<void>;
  onSetSpeedLimit?: (id: string, kbps: number) => Promise<void>;
  onRename?: (item: DownloadItem) => void;
  onVerify?: (id: string) => Promise<void>;
  onCopy?: (text: string, label: string) => void;
  onPreview?: (item: DownloadItem) => void;
}

export const DownloadRow = memo(function DownloadRow({
  item,
  index,
  density,
  checked,
  isDuplicate,
  showReorder,
  isDragged,
  isDropTarget,
  speedCapOpen,
  onToggleOne,
  onToggleSpeedCap,
  onCloseSpeedCap,
  onDragStart,
  onDragOver,
  onDragLeave,
  onDrop,
  onDragEnd,
  onContextMenu,
  onSelect,
  onPause,
  onResume,
  onCancel,
  onRestart,
  onRemoveRequest,
  onRevealFolder,
  onReorderQueue,
  onSetSpeedLimit,
  onRename,
  onVerify,
  onCopy,
  onPreview,
}: DownloadRowProps) {
  const pct = computeOverallProgress(item.downloadedBytes, item.totalBytes);
  const isActive = item.status === 'downloading' || item.status === 'connecting' || item.status === 'verifying';
  const isQueueable = showReorder && item.status !== 'completed' && item.status !== 'cancelled';
  const rowPad = density === 'compact' ? 'py-1.5' : 'py-3';

  return (
    <tr
      draggable={isQueueable}
      onDragStart={(e) => {
        if (!isQueueable) return;
        onDragStart(item.id);
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', item.id);
      }}
      onDragOver={(e) => {
        if (!isQueueable) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        onDragOver(item.id);
      }}
      onDragLeave={() => onDragLeave(item.id)}
      onDrop={(e) => {
        e.preventDefault();
        const sourceId = e.dataTransfer.getData('text/plain');
        onDrop(item, index, sourceId);
      }}
      onDragEnd={onDragEnd}
      onContextMenu={(e) => {
        e.preventDefault();
        onContextMenu(item, e.clientX, e.clientY);
      }}
      onClick={() => onSelect(item)}
      className={`transition-colors cursor-pointer ${
        isDropTarget ? 'border-t-2 border-t-[var(--accent)] bg-[var(--accent-soft)]/50' : ''
      } ${isDragged ? 'opacity-50' : ''} ${
        checked ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--bg-hover)]/40'
      }`}
    >
      {showReorder && (
        <td className={`pl-2 ${rowPad} text-[var(--text-muted)]`} onClick={(e) => e.stopPropagation()}>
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
      <td className={`${showReorder ? 'pl-1' : 'pl-4'} pr-2 ${rowPad}`} onClick={(e) => e.stopPropagation()}>
        <input
          type="checkbox"
          checked={checked}
          onChange={() => onToggleOne(item.id)}
          aria-label={`Select ${item.filename}`}
          className="rounded border-[var(--border)] accent-[var(--accent)]"
        />
      </td>
      <td className={`px-2 ${rowPad} max-w-[320px]`}>
        <div className="flex items-center gap-1.5 min-w-0">
          <div className="font-medium text-[var(--text-main)] truncate" title={item.filename}>
            {item.filename}
          </div>
          {isDuplicate && (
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
          {item.checksumVerified === true && item.status === 'completed' ? ' · Verified OK' : ''}
        </div>
      </td>
      <td className={`px-2 ${rowPad} font-mono-tabular text-[var(--text-secondary)] whitespace-nowrap`}>
        {item.totalBytes > 0 ? formatBytes(item.totalBytes) : '—'}
      </td>
      <td className={`px-2 ${rowPad}`}>
        <div className="flex items-center gap-2">
          <div className="flex-1 h-2 rounded-full bg-[var(--bg-secondary)] border border-[var(--border-subtle)] overflow-hidden">
            <div
              className="h-full w-full rounded-full origin-left transition-transform duration-200 will-change-transform"
              style={{
                transform: `scaleX(${Math.max(0, Math.min(1, pct / 100))})`,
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
        {density !== 'compact' && (
          <div className="text-[10px] text-[var(--text-secondary)] font-mono-tabular mt-0.5 truncate">
            {item.stageLabel ? item.stageLabel : `${formatBytes(item.downloadedBytes)} downloaded`}
          </div>
        )}
      </td>
      <td
        className={`px-2 ${rowPad} font-mono-tabular text-right whitespace-nowrap ${
          isActive ? 'text-[var(--accent)] font-semibold' : 'text-[var(--text-muted)]'
        }`}
      >
        {isActive && !item.stageLabel ? formatSpeed(item.speedBps) : '—'}
      </td>
      <td
        className={`px-2 ${rowPad} font-mono-tabular text-right whitespace-nowrap ${
          isActive && item.etaSeconds !== null ? 'text-[var(--text-main)] font-medium' : 'text-[var(--text-muted)]'
        }`}
      >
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
              {onVerify && (
                <button
                  type="button"
                  onClick={() => void onVerify(item.id)}
                  aria-label={`Verify ${item.filename}`}
                  title="Verify integrity (SHA-256 / MD5 / sidecar)"
                  className="vk-btn w-7 h-7 rounded-md flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--success)]"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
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
          {onReorderQueue && isQueueable && (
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
                onClick={() => onToggleSpeedCap(item.id)}
                aria-label={`Set speed cap for ${item.filename}`}
                title={item.speedLimitKbps ? `Speed cap: ${item.speedLimitKbps} KB/s` : 'Set per-item speed cap'}
                className={`vk-btn w-7 h-7 rounded-md flex items-center justify-center hover:bg-[var(--bg-hover)] ${
                  item.speedLimitKbps ? 'text-[var(--accent)]' : 'text-[var(--text-secondary)] hover:text-[var(--text-main)]'
                }`}
              >
                <Gauge className="w-3.5 h-3.5" />
              </button>
              {speedCapOpen && (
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
                        onCloseSpeedCap();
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
          {onRename && (
            <button
              type="button"
              onClick={() => onRename(item)}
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
});

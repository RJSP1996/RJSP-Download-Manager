import { useEffect, useRef } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronsDown,
  ChevronsUp,
  Copy,
  Eye,
  FolderOpen,
  Info,
  Pause,
  PencilLine,
  Play,
  RotateCcw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import type { DownloadItem } from '../../shared/types';
import { getPreviewKind } from '../../shared/utils';
import type { ContextMenuState } from './types';

interface RowContextMenuProps {
  menu: ContextMenuState | null;
  onClose: () => void;
  onSelectDownload: (item: DownloadItem) => void;
  onPause: (id: string) => Promise<void>;
  onResume: (id: string) => Promise<void>;
  onRestart: (id: string) => Promise<void>;
  onRemoveRequest: (item: DownloadItem) => void;
  onRevealFolder: (item: DownloadItem) => void;
  onReorderQueue?: (id: string, target: 'up' | 'down' | number) => Promise<void>;
  onVerify?: (id: string) => Promise<void>;
  onRename?: (item: DownloadItem) => void;
  onCopy?: (text: string, label: string) => void;
  onPreview?: (item: DownloadItem) => void;
}

export function RowContextMenu({
  menu,
  onClose,
  onSelectDownload,
  onPause,
  onResume,
  onRestart,
  onRemoveRequest,
  onRevealFolder,
  onReorderQueue,
  onVerify,
  onRename,
  onCopy,
  onPreview,
}: RowContextMenuProps) {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menu) return;
    const onPointerDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onScroll = () => onClose();
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [menu, onClose]);

  if (!menu) return null;
  const { item } = menu;
  const isActive = item.status === 'downloading' || item.status === 'connecting' || item.status === 'verifying';
  const isQueueable = Boolean(onReorderQueue) && item.status !== 'completed' && item.status !== 'cancelled';
  const canPreview = item.status === 'completed' && getPreviewKind(item.filename, item.mimeType) !== 'none';

  const left = Math.max(8, Math.min(menu.x, (typeof window !== 'undefined' ? window.innerWidth : 1024) - 224));
  const top = Math.max(8, Math.min(menu.y, (typeof window !== 'undefined' ? window.innerHeight : 768) - 320));

  const act = (fn: () => void) => {
    onClose();
    fn();
  };

  return (
    <div
      ref={ref}
      role="menu"
      aria-label={`Actions for ${item.filename}`}
      style={{ left, top }}
      className="fixed z-50 w-52 rounded-xl bg-[var(--bg-card)] border border-[var(--border)] shadow-2xl p-1.5 text-xs space-y-0.5"
    >
      <div className="px-2 py-1 text-[11px] font-medium text-[var(--text-muted)] truncate border-b border-[var(--border-subtle)] mb-1">
        {item.filename}
      </div>

      {isActive ? (
        <button
          type="button"
          role="menuitem"
          onClick={() => act(() => void onPause(item.id))}
          className="w-full px-2 py-1.5 rounded-md flex items-center gap-2 text-[var(--text-main)] hover:bg-[var(--bg-hover)]"
        >
          <Pause className="w-3.5 h-3.5 text-[var(--warning)]" /> Pause Transfer
        </button>
      ) : item.status !== 'completed' ? (
        <button
          type="button"
          role="menuitem"
          onClick={() => act(() => void onResume(item.id))}
          className="w-full px-2 py-1.5 rounded-md flex items-center gap-2 text-[var(--text-main)] hover:bg-[var(--bg-hover)]"
        >
          <Play className="w-3.5 h-3.5 text-[var(--accent)]" /> Resume / Start
        </button>
      ) : null}

      <button
        type="button"
        role="menuitem"
        onClick={() => act(() => onSelectDownload(item))}
        className="w-full px-2 py-1.5 rounded-md flex items-center gap-2 text-[var(--text-main)] hover:bg-[var(--bg-hover)]"
      >
        <Info className="w-3.5 h-3.5 text-[var(--text-secondary)]" /> Open Details
      </button>

      {canPreview && onPreview && (
        <button
          type="button"
          role="menuitem"
          onClick={() => act(() => onPreview(item))}
          className="w-full px-2 py-1.5 rounded-md flex items-center gap-2 text-[var(--accent)] hover:bg-[var(--bg-hover)]"
        >
          <Eye className="w-3.5 h-3.5" /> Preview File
        </button>
      )}

      {item.status === 'completed' && onVerify && (
        <button
          type="button"
          role="menuitem"
          onClick={() => act(() => void onVerify(item.id))}
          className="w-full px-2 py-1.5 rounded-md flex items-center gap-2 text-[var(--text-main)] hover:bg-[var(--bg-hover)]"
        >
          <ShieldCheck className="w-3.5 h-3.5 text-[var(--success)]" /> Verify Integrity
        </button>
      )}

      {item.status === 'completed' && (
        <button
          type="button"
          role="menuitem"
          onClick={() => act(() => onRevealFolder(item))}
          className="w-full px-2 py-1.5 rounded-md flex items-center gap-2 text-[var(--text-main)] hover:bg-[var(--bg-hover)]"
        >
          <FolderOpen className="w-3.5 h-3.5 text-[var(--text-secondary)]" /> Show in Folder
        </button>
      )}

      {isQueueable && onReorderQueue && (
        <div className="my-1 pt-1 border-t border-[var(--border-subtle)] grid grid-cols-4 gap-1 px-1">
          <button
            type="button"
            title="Move to top"
            onClick={() => act(() => void onReorderQueue(item.id, 1))}
            className="h-7 rounded-md bg-[var(--bg-secondary)] hover:bg-[var(--bg-hover)] flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-main)]"
          >
            <ChevronsUp className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            title="Move up"
            onClick={() => act(() => void onReorderQueue(item.id, 'up'))}
            className="h-7 rounded-md bg-[var(--bg-secondary)] hover:bg-[var(--bg-hover)] flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-main)]"
          >
            <ArrowUp className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            title="Move down"
            onClick={() => act(() => void onReorderQueue(item.id, 'down'))}
            className="h-7 rounded-md bg-[var(--bg-secondary)] hover:bg-[var(--bg-hover)] flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-main)]"
          >
            <ArrowDown className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            title="Move to bottom"
            onClick={() => act(() => void onReorderQueue(item.id, 9999))}
            className="h-7 rounded-md bg-[var(--bg-secondary)] hover:bg-[var(--bg-hover)] flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-main)]"
          >
            <ChevronsDown className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {onRename && (
        <button
          type="button"
          role="menuitem"
          onClick={() => act(() => onRename(item))}
          className="w-full px-2 py-1.5 rounded-md flex items-center gap-2 text-[var(--text-main)] hover:bg-[var(--bg-hover)]"
        >
          <PencilLine className="w-3.5 h-3.5 text-[var(--text-secondary)]" /> Rename / Organize
        </button>
      )}

      {onCopy && (
        <button
          type="button"
          role="menuitem"
          onClick={() => act(() => onCopy(item.url, 'source URL'))}
          className="w-full px-2 py-1.5 rounded-md flex items-center gap-2 text-[var(--text-main)] hover:bg-[var(--bg-hover)]"
        >
          <Copy className="w-3.5 h-3.5 text-[var(--text-secondary)]" /> Copy Source URL
        </button>
      )}

      <button
        type="button"
        role="menuitem"
        onClick={() => act(() => void onRestart(item.id))}
        className="w-full px-2 py-1.5 rounded-md flex items-center gap-2 text-[var(--text-main)] hover:bg-[var(--bg-hover)]"
      >
        <RotateCcw className="w-3.5 h-3.5 text-[var(--text-secondary)]" /> Restart
      </button>

      <div className="my-1 border-t border-[var(--border-subtle)]" />
      <button
        type="button"
        role="menuitem"
        onClick={() => act(() => onRemoveRequest(item))}
        className="w-full px-2 py-1.5 rounded-md flex items-center gap-2 text-[var(--error)] hover:bg-[var(--error)]/10"
      >
        <Trash2 className="w-3.5 h-3.5" /> Remove
      </button>
    </div>
  );
}

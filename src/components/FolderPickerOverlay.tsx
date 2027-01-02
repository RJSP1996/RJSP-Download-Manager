import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ArrowUp, Check, Folder, FolderOpen, FolderPlus, HardDrive, Monitor, RefreshCw, X } from 'lucide-react';
import type { StorageBrowseResult } from '../shared/types';
import { formatBytes } from '../shared/utils';
import { api } from '../lib/api';
import { desktopSelectFolder, isNativeDesktop } from '../lib/desktop';

interface FolderPickerOverlayProps {
  open: boolean;
  initialDir?: string;
  title?: string;
  onCancel: () => void;
  onSelect: (selectedPath: string) => void;
}

export function FolderPickerOverlay({
  open,
  initialDir,
  title = 'Choose Destination Folder',
  onCancel,
  onSelect,
}: FolderPickerOverlayProps) {
  const [data, setData] = useState<StorageBrowseResult | null>(null);
  const [pathDraft, setPathDraft] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [creating, setCreating] = useState(false);

  const native = isNativeDesktop();

  const loadDir = useCallback(async (dir?: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.browseStorage(dir);
      setData(res);
      setPathDraft(res.currentDir);
    } catch (err) {
      if (dir) {
        try {
          const fallback = await api.browseStorage();
          setData(fallback);
          setPathDraft(fallback.currentDir);
          setError(err instanceof Error ? `${err.message} Showing default folder instead.` : 'Folder unavailable.');
          return;
        } catch {
          // Fall through
        }
      }
      setError(err instanceof Error ? err.message : 'Unable to browse storage directory.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setNewFolderOpen(false);
    setNewFolderName('');
    setPathDraft(initialDir?.trim() || '');
    void loadDir(initialDir?.trim() || undefined);
  }, [open, initialDir, loadDir]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onCancel]);

  if (!open) return null;

  const handleGoPath = (e: FormEvent) => {
    e.preventDefault();
    if (!pathDraft.trim()) return;
    void loadDir(pathDraft.trim());
  };

  const handleCreateFolder = async (e: FormEvent) => {
    e.preventDefault();
    if (!data?.currentDir || !newFolderName.trim()) return;
    setCreating(true);
    setError(null);
    try {
      const res = await api.createFolder(data.currentDir, newFolderName.trim());
      setNewFolderName('');
      setNewFolderOpen(false);
      await loadDir(res.path);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create folder.');
    } finally {
      setCreating(false);
    }
  };

  const handleNativeBrowse = async () => {
    const picked = await desktopSelectFolder(data?.currentDir || initialDir);
    if (picked) {
      onSelect(picked);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={onCancel}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl rounded-xl bg-[var(--bg-card)] border border-[var(--border)] shadow-2xl overflow-hidden flex flex-col max-h-[86vh]"
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <FolderOpen className="w-4 h-4 text-[var(--accent)] shrink-0" />
            <h2 className="text-sm font-semibold text-[var(--text-main)] truncate">{title}</h2>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Close folder picker"
            className="vk-btn p-1 rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-main)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Navigation & Path Bar */}
        <div className="px-4 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-secondary)]/60 space-y-2 text-xs">
          <form onSubmit={handleGoPath} className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={!data?.parentDir || loading}
              onClick={() => data?.parentDir && void loadDir(data.parentDir)}
              title="Parent folder"
              aria-label="Go to parent folder"
              className="vk-btn h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--text-main)] disabled:opacity-40 shrink-0"
            >
              <ArrowUp className="w-3.5 h-3.5" />
            </button>
            <input
              type="text"
              value={pathDraft}
              onChange={(e) => setPathDraft(e.target.value)}
              aria-label="Folder path"
              className="flex-1 min-w-0 h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)] focus:outline-none focus:border-[var(--accent)]"
            />
            <button
              type="submit"
              disabled={loading || !pathDraft.trim()}
              className="vk-btn h-8 px-2.5 rounded-md bg-[var(--bg-card)] border border-[var(--border)] text-[var(--text-main)] hover:bg-[var(--bg-hover)] font-medium shrink-0"
            >
              Open
            </button>
            <button
              type="button"
              onClick={() => setNewFolderOpen((v) => !v)}
              title="Create new folder"
              aria-label="Create new folder"
              className={`vk-btn h-8 px-2.5 rounded-md border flex items-center gap-1 shrink-0 ${
                newFolderOpen
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'bg-[var(--bg-card)] border-[var(--border)] text-[var(--text-main)] hover:bg-[var(--bg-hover)]'
              }`}
            >
              <FolderPlus className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">New Folder</span>
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadDir(data?.currentDir)}
              title="Refresh folders"
              aria-label="Refresh folders"
              className="vk-btn h-8 px-2 rounded-md bg-[var(--bg-card)] border border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--text-main)] shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </form>

          {newFolderOpen && (
            <form onSubmit={(e) => void handleCreateFolder(e)} className="flex items-center gap-2 pt-0.5">
              <input
                type="text"
                autoFocus
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                placeholder="Enter new subfolder name…"
                aria-label="New subfolder name"
                className="flex-1 h-7 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--accent)]/60 text-xs text-[var(--text-main)] focus:outline-none"
              />
              <button
                type="submit"
                disabled={creating || !newFolderName.trim()}
                className="vk-btn h-7 px-3 rounded-md bg-[var(--accent)] text-[var(--accent-contrast)] font-semibold disabled:opacity-50"
              >
                {creating ? 'Creating…' : 'Create'}
              </button>
              <button
                type="button"
                onClick={() => {
                  setNewFolderOpen(false);
                  setNewFolderName('');
                }}
                className="vk-btn h-7 px-2 rounded-md text-[var(--text-muted)] hover:text-[var(--text-main)]"
              >
                Cancel
              </button>
            </form>
          )}
        </div>

        {/* Two-column Quick Roots + Subfolder List */}
        <div className="flex-1 min-h-[260px] flex flex-col sm:flex-row overflow-hidden text-xs">
          {/* Quick Locations Sidebar */}
          <aside className="sm:w-48 border-b sm:border-b-0 sm:border-r border-[var(--border-subtle)] bg-[var(--bg-secondary)]/35 p-2 overflow-y-auto shrink-0">
            <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Quick Locations
            </div>
            <div className="space-y-0.5 mt-1">
              {(data?.roots ?? []).map((root) => {
                const active = data?.currentDir === root.path;
                return (
                  <button
                    key={root.path}
                    type="button"
                    onClick={() => {
                      setPathDraft(root.path);
                      void loadDir(root.path);
                    }}
                    className={`vk-btn w-full text-left px-2.5 py-1.5 rounded-md flex items-center gap-2 transition-colors ${
                      active
                        ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-semibold'
                        : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-main)]'
                    }`}
                  >
                    <Folder className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{root.label}</span>
                  </button>
                );
              })}
            </div>
          </aside>

          {/* Directory Listing */}
          <div className="flex-1 overflow-y-auto p-2.5 space-y-1">
            {error && (
              <div className="mb-2 rounded-md bg-[var(--error)]/10 border border-[var(--error)]/30 px-2.5 py-1.5 text-[11px] text-[var(--error)]">
                {error}
              </div>
            )}

            {loading && !data ? (
              <div className="py-12 text-center text-[var(--text-muted)]">Loading folders…</div>
            ) : (data?.folders ?? []).length === 0 ? (
              <div className="py-12 text-center space-y-1.5">
                <p className="text-[var(--text-secondary)] font-medium">No subfolders inside this directory</p>
                <p className="text-[11px] text-[var(--text-muted)]">
                  Click &ldquo;Select This Folder&rdquo; below or use &ldquo;New Folder&rdquo; above to create one.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                {(data?.folders ?? []).map((folder) => (
                  <button
                    key={folder.path}
                    type="button"
                    onClick={() => {
                      setPathDraft(folder.path);
                      void loadDir(folder.path);
                    }}
                    className="vk-btn px-2.5 py-2 rounded-lg bg-[var(--bg-secondary)]/55 border border-[var(--border-subtle)] hover:border-[var(--accent)]/50 hover:bg-[var(--bg-hover)] text-left flex items-center gap-2 transition-colors"
                  >
                    <Folder className="w-4 h-4 text-[var(--accent)] shrink-0" />
                    <span className="truncate font-medium text-[var(--text-main)]">{folder.name}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-4 py-3 border-t border-[var(--border-subtle)] bg-[var(--bg-secondary)]/50 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-3 min-w-0">
            {data && data.freeBytes > 0 && (
              <span className="inline-flex items-center gap-1.5 text-[11px] font-mono-tabular text-[var(--text-muted)]">
                <HardDrive className="w-3.5 h-3.5 text-[var(--accent)]" />
                <span>{formatBytes(data.freeBytes)} free</span>
              </span>
            )}
            {native && (
              <button
                type="button"
                onClick={() => void handleNativeBrowse()}
                className="vk-btn h-7 px-2.5 rounded-md bg-[var(--bg-card)] border border-[var(--border)] text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-main)] inline-flex items-center gap-1.5"
              >
                <Monitor className="w-3 h-3" />
                <span>System Dialog…</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-2 ml-auto">
            <button
              type="button"
              onClick={onCancel}
              className="vk-btn h-8 px-3.5 rounded-lg bg-[var(--bg-card)] border border-[var(--border)] text-[var(--text-main)] hover:bg-[var(--bg-hover)]"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={loading || (!pathDraft.trim() && !data?.currentDir)}
              onClick={() => onSelect((pathDraft.trim() || data?.currentDir || '').trim())}
              className="vk-btn h-8 px-4 rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] font-semibold flex items-center gap-1.5 hover:brightness-110 disabled:opacity-50"
            >
              <Check className="w-3.5 h-3.5" />
              <span>Select This Folder</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

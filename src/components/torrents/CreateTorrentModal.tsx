import { useState, type FormEvent } from 'react';
import { FilePlus2, FolderOpen, Upload, X } from 'lucide-react';
import { formatBytes } from '../../shared/utils';
import { desktopSelectTorrentSource, isNativeDesktop } from '../../lib/desktop';

const DEFAULT_CREATE_TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
].join('\n');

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

interface CreateTorrentModalProps {
  open: boolean;
  onClose: () => void;
  onCreateTorrent: (payload: {
    name?: string;
    sourcePath?: string;
    uploadedFiles?: Array<{ relativePath: string; contentBase64: string }>;
    trackers?: string[];
    pieceLengthKb?: number;
    comment?: string;
    isPrivate?: boolean;
  }) => Promise<void>;
}

export function CreateTorrentModal({ open, onClose, onCreateTorrent }: CreateTorrentModalProps) {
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

  if (!open) return null;

  const handleSubmit = async (e: FormEvent) => {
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

      setCreateName('');
      setCreateSourcePath('');
      setCreateBrowserFiles([]);
      setCreateComment('');
      setCreatePrivate(false);
      setCreatePieceKb(0);
      onClose();
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Failed to create .torrent file.');
    } finally {
      setCreating(false);
    }
  };

  return (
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
            onClick={onClose}
            aria-label="Close create torrent dialog"
            className="vk-btn p-1 rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-main)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-4 space-y-3.5 text-xs overflow-y-auto">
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
              onClick={onClose}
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
  );
}

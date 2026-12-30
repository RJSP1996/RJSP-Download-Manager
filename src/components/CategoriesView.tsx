import { useState } from 'react';
import {
  Archive,
  Check,
  FileCode2,
  FileText,
  Film,
  Folder,
  FolderEdit,
  FolderOpen,
  Image as ImageIcon,
  Magnet,
  Music,
  RotateCcw,
} from 'lucide-react';
import type { DownloadCategory, DownloadItem, TorrentItem } from '../shared/types';
import { formatBytes } from '../shared/utils';
import { FolderPickerOverlay } from './FolderPickerOverlay';

interface CategoriesViewProps {
  downloads: DownloadItem[];
  torrents: TorrentItem[];
  baseDir: string;
  categoryFoldersEnabled: boolean;
  categoryFolderMap?: Partial<Record<DownloadCategory, string>>;
  onUpdateCategoryFolder?: (cat: DownloadCategory, dir: string | null) => Promise<void>;
  onSelectCategory: (cat: DownloadCategory) => void;
}

const CATEGORIES: Array<{ id: DownloadCategory; desc: string; exts: string; icon: typeof Folder; color: string; bg: string }> = [
  { id: 'Programs', desc: 'Installers, executables & packages', exts: '.exe · .msi · .dmg · .deb · .apk', icon: FileCode2, color: 'text-sky-400', bg: 'bg-sky-500/10 border-sky-500/30' },
  { id: 'Compressed', desc: 'Archives & disk images', exts: '.zip · .rar · .7z · .tar.gz · .iso', icon: Archive, color: 'text-amber-400', bg: 'bg-amber-500/10 border-amber-500/30' },
  { id: 'Videos', desc: 'Movies, clips & recordings', exts: '.mp4 · .mkv · .webm · .mov', icon: Film, color: 'text-rose-400', bg: 'bg-rose-500/10 border-rose-500/30' },
  { id: 'Audio', desc: 'Music, podcasts & lossless tracks', exts: '.mp3 · .flac · .wav · .opus', icon: Music, color: 'text-purple-400', bg: 'bg-purple-500/10 border-purple-500/30' },
  { id: 'Documents', desc: 'PDFs, sheets, text & data files', exts: '.pdf · .docx · .csv · .json', icon: FileText, color: 'text-emerald-400', bg: 'bg-emerald-500/10 border-emerald-500/30' },
  { id: 'Images', desc: 'Photos, icons & raster graphics', exts: '.png · .jpg · .webp · .svg', icon: ImageIcon, color: 'text-cyan-400', bg: 'bg-cyan-500/10 border-cyan-500/30' },
  { id: 'Torrents', desc: 'Peer-to-peer downloads & .torrent files', exts: '.torrent · magnet links', icon: Magnet, color: 'text-fuchsia-400', bg: 'bg-fuchsia-500/10 border-fuchsia-500/30' },
  { id: 'Other', desc: 'Uncategorized binary & data files', exts: 'All other extensions', icon: Folder, color: 'text-indigo-400', bg: 'bg-indigo-500/10 border-indigo-500/30' },
];

export function CategoriesView({
  downloads,
  torrents,
  baseDir,
  categoryFoldersEnabled,
  categoryFolderMap,
  onUpdateCategoryFolder,
  onSelectCategory,
}: CategoriesViewProps) {
  const [editingCat, setEditingCat] = useState<DownloadCategory | null>(null);
  const [folderDraft, setFolderDraft] = useState('');
  const [pickerOpen, setPickerOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  const getDefaultFolderFor = (cat: DownloadCategory): string => {
    if (cat === 'Torrents') return `${baseDir} (configured in BitTorrent settings)`;
    return categoryFoldersEnabled ? `${baseDir}/${cat}` : baseDir;
  };

  const startEditing = (cat: DownloadCategory) => {
    const custom = categoryFolderMap?.[cat];
    setEditingCat(cat);
    setFolderDraft(custom ?? (categoryFoldersEnabled ? `${baseDir}/${cat}` : baseDir));
  };

  const saveFolder = async (cat: DownloadCategory, val: string | null) => {
    if (!onUpdateCategoryFolder) return;
    setSaving(true);
    try {
      await onUpdateCategoryFolder(cat, val);
      setEditingCat(null);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4 pb-6">
      <div>
        <h1 className="text-lg font-semibold tracking-tight text-[var(--text-main)]">Categories &amp; Folder Routing</h1>
        <p className="text-xs text-[var(--text-secondary)] mt-0.5">
          {categoryFoldersEnabled
            ? `Auto-routing completed files into subfolders under ${baseDir} or custom per-category folders`
            : `All files save directly into ${baseDir} unless overridden by a custom category folder`}
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {CATEGORIES.map((cat) => {
          const Icon = cat.icon;
          const matches = cat.id === 'Torrents'
            ? torrents.map((t) => t.totalBytes)
            : downloads.filter((d) => d.category === cat.id).map((d) => d.totalBytes);
          const count = matches.length;
          const totalBytes = matches.reduce((sum, n) => sum + n, 0);
          const customDir = categoryFolderMap?.[cat.id];
          const resolvedDir = customDir || getDefaultFolderFor(cat.id);
          const isEditing = editingCat === cat.id;

          return (
            <div
              key={cat.id}
              onClick={() => {
                if (!isEditing) onSelectCategory(cat.id);
              }}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (!isEditing && (e.key === 'Enter' || e.key === ' ')) {
                  e.preventDefault();
                  onSelectCategory(cat.id);
                }
              }}
              className="vk-btn text-left rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] hover:border-[var(--border)] p-4 flex flex-col justify-between gap-3 cursor-pointer"
            >
              <div className="flex items-start justify-between gap-2">
                <div className={`w-9 h-9 rounded-lg border flex items-center justify-center ${cat.bg} ${cat.color}`}>
                  <Icon className="w-4 h-4" />
                </div>
                <span className="text-xs font-mono-tabular text-[var(--text-muted)]">
                  {count} {count === 1 ? 'item' : 'items'}
                </span>
              </div>
              <div>
                <div className="flex items-center justify-between gap-2">
                  <h2 className={`text-sm font-semibold ${cat.color}`}>{cat.id}</h2>
                  {customDir && (
                    <span className="text-[10px] font-mono-tabular px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)]">
                      Custom
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-[var(--text-secondary)] mt-0.5">{cat.desc}</p>
              </div>

              {onUpdateCategoryFolder && cat.id !== 'Torrents' && (
                <div
                  className="pt-2 border-t border-[var(--border-subtle)] space-y-1.5"
                  onClick={(e) => e.stopPropagation()}
                >
                  {isEditing ? (
                    <div className="space-y-1.5 text-[11px]">
                      <div className="flex gap-1">
                        <input
                          type="text"
                          value={folderDraft}
                          onChange={(e) => setFolderDraft(e.target.value)}
                          placeholder="/path/to/folder"
                          aria-label={`${cat.id} custom destination`}
                          className="flex-1 min-w-0 h-7 px-2 rounded bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
                        />
                        <button
                          type="button"
                          onClick={() => setPickerOpen(true)}
                          aria-label={`Browse folder for ${cat.id}`}
                          className="vk-btn h-7 px-2 rounded bg-[var(--bg-secondary)] border border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--text-main)]"
                        >
                          <FolderOpen className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <div className="flex items-center justify-between gap-1">
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => void saveFolder(cat.id, folderDraft)}
                          className="vk-btn h-6 px-2 rounded bg-[var(--accent)] text-[var(--accent-contrast)] font-semibold flex items-center gap-1"
                        >
                          <Check className="w-3 h-3" /> Save
                        </button>
                        {customDir && (
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => void saveFolder(cat.id, null)}
                            className="vk-btn h-6 px-2 rounded bg-[var(--bg-secondary)] border border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--text-main)] flex items-center gap-1"
                          >
                            <RotateCcw className="w-3 h-3" /> Reset
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setEditingCat(null)}
                          className="vk-btn h-6 px-2 rounded text-[var(--text-muted)] hover:text-[var(--text-main)]"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span
                        className="font-mono-tabular text-[var(--text-muted)] truncate"
                        title={resolvedDir}
                      >
                        {resolvedDir}
                      </span>
                      <button
                        type="button"
                        onClick={() => startEditing(cat.id)}
                        className="vk-btn shrink-0 px-1.5 py-0.5 rounded bg-[var(--bg-secondary)] border border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--text-main)] inline-flex items-center gap-1"
                        title={`Set custom save folder for ${cat.id}`}
                      >
                        <FolderEdit className="w-3 h-3" />
                        <span>Route</span>
                      </button>
                    </div>
                  )}
                </div>
              )}

              <div className="pt-2 border-t border-[var(--border-subtle)] flex items-center justify-between text-[11px] font-mono-tabular text-[var(--text-muted)]">
                <span className="truncate">{cat.exts}</span>
                <span className="text-[var(--text-main)] shrink-0 ml-2">{formatBytes(totalBytes, 0)}</span>
              </div>
            </div>
          );
        })}
      </div>

      <FolderPickerOverlay
        open={pickerOpen}
        initialDir={folderDraft || baseDir}
        title={editingCat ? `Choose Folder for ${editingCat}` : 'Choose Category Folder'}
        onCancel={() => setPickerOpen(false)}
        onSelect={(picked) => {
          setFolderDraft(picked);
          setPickerOpen(false);
        }}
      />
    </div>
  );
}


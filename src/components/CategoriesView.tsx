import {
  Archive,
  FileCode2,
  FileText,
  Film,
  Folder,
  Image as ImageIcon,
  Magnet,
  Music,
} from 'lucide-react';
import type { DownloadCategory, DownloadItem, TorrentItem } from '../shared/types';
import { formatBytes } from '../shared/utils';

interface CategoriesViewProps {
  downloads: DownloadItem[];
  torrents: TorrentItem[];
  baseDir: string;
  categoryFoldersEnabled: boolean;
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
  onSelectCategory,
}: CategoriesViewProps) {
  return (
    <div className="space-y-4 pb-6">
      <div>
        <h1 className="text-lg font-semibold tracking-tight text-[var(--text-main)]">Categories</h1>
        <p className="text-xs text-[var(--text-secondary)] mt-0.5">
          {categoryFoldersEnabled
            ? `Auto-routing completed files into subfolders under ${baseDir}`
            : `All files save directly into ${baseDir}`}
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

          return (
            <button
              key={cat.id}
              type="button"
              onClick={() => onSelectCategory(cat.id)}
              className="vk-btn text-left rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] hover:border-[var(--border)] p-4 flex flex-col justify-between gap-3"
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
                <h2 className={`text-sm font-semibold ${cat.color}`}>{cat.id}</h2>
                <p className="text-[11px] text-[var(--text-secondary)] mt-0.5">{cat.desc}</p>
              </div>
              <div className="pt-2 border-t border-[var(--border-subtle)] flex items-center justify-between text-[11px] font-mono-tabular text-[var(--text-muted)]">
                <span className="truncate">{cat.exts}</span>
                <span className="text-[var(--text-main)] shrink-0 ml-2">{formatBytes(totalBytes, 0)}</span>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

import { useEffect, useMemo, useRef, useState, type ComponentType } from 'react';
import {
  Activity,
  Archive,
  BarChart3,
  CalendarClock,
  CheckCircle2,
  CornerDownLeft,
  Download,
  FolderOpen,
  Gauge,
  History,
  Keyboard,
  LayoutDashboard,
  ListOrdered,
  Magnet,
  Pause,
  PictureInPicture2,
  Play,
  Plus,
  RefreshCw,
  Repeat2,
  Rss,
  ScrollText,
  Search,
  Settings,
  Trash2,
  Upload,
  XCircle,
  Zap,
} from 'lucide-react';
import type { DownloadItem, NavSection, TorrentItem } from '../shared/types';
import { computeOverallProgress, formatBytes } from '../shared/utils';

interface CommandPaletteProps {
  open: boolean;
  downloads: DownloadItem[];
  torrents: TorrentItem[];
  speedLimitKbps: number;
  lowResourceMode: boolean;
  miniOverlayOpen: boolean;
  onClose: () => void;
  onNavigate: (section: NavSection) => void;
  onOpenAddModal: () => void;
  onSelectDownload: (item: DownloadItem) => void;
  onSelectTorrent: (torrent: TorrentItem) => void;
  onPauseAll: () => void;
  onResumeAll: () => void;
  onToggleSpeedLimit: () => void;
  onToggleMiniOverlay: () => void;
  onToggleLowResource: () => void;
  onCheckAllRss: () => void;
  onExportBackup: () => void;
  onCleanupTemp: () => void;
  onOpenShortcuts?: () => void;
}

interface PaletteEntry {
  id: string;
  group: 'Actions' | 'Navigation' | 'Downloads' | 'Torrents';
  label: string;
  subtitle?: string;
  shortcut?: string;
  keywords: string;
  icon: ComponentType<{ className?: string }>;
  onSelect: () => void;
}

const NAV_ENTRIES: Array<{ section: NavSection; label: string; subtitle: string; icon: ComponentType<{ className?: string }> }> = [
  { section: 'dashboard', label: 'Dashboard', subtitle: 'Overview & live throughput', icon: LayoutDashboard },
  { section: 'all', label: 'All Downloads', subtitle: 'Complete transfer table', icon: Download },
  { section: 'downloading', label: 'Downloading', subtitle: 'Active transfers', icon: Activity },
  { section: 'queue', label: 'Download Queue', subtitle: 'Queued & waiting items', icon: ListOrdered },
  { section: 'completed', label: 'Completed', subtitle: 'Finished files', icon: CheckCircle2 },
  { section: 'paused', label: 'Paused', subtitle: 'Suspended transfers', icon: Pause },
  { section: 'failed', label: 'Failed', subtitle: 'Errors & cancelled items', icon: XCircle },
  { section: 'torrents', label: 'Torrents', subtitle: 'BitTorrent swarm manager', icon: Magnet },
  { section: 'seeding', label: 'Seeding', subtitle: 'Active uploads & ratios', icon: Upload },
  { section: 'scheduled', label: 'Scheduled', subtitle: 'Bandwidth & time windows', icon: CalendarClock },
  { section: 'rules', label: 'Auto-Rules', subtitle: 'Smart routing & actions', icon: Zap },
  { section: 'rss', label: 'RSS Feeds', subtitle: 'Feed subscriptions & filters', icon: Rss },
  { section: 'converter', label: 'Media Converter', subtitle: 'FFmpeg transcode queue', icon: Repeat2 },
  { section: 'analytics', label: 'Analytics', subtitle: 'Bandwidth & category stats', icon: BarChart3 },
  { section: 'categories', label: 'Categories', subtitle: 'Folder mapping rules', icon: FolderOpen },
  { section: 'history', label: 'History', subtitle: 'Past completed transfers', icon: History },
  { section: 'logs', label: 'Activity Logs', subtitle: 'Retries, checksum checks & errors', icon: ScrollText },
  { section: 'settings', label: 'Settings', subtitle: 'Preferences & backup/restore', icon: Settings },
];

export function CommandPalette({
  open,
  downloads,
  torrents,
  speedLimitKbps,
  lowResourceMode,
  miniOverlayOpen,
  onClose,
  onNavigate,
  onOpenAddModal,
  onSelectDownload,
  onSelectTorrent,
  onPauseAll,
  onResumeAll,
  onToggleSpeedLimit,
  onToggleMiniOverlay,
  onToggleLowResource,
  onCheckAllRss,
  onExportBackup,
  onCleanupTemp,
  onOpenShortcuts,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActiveIndex(0);
    const id = window.requestAnimationFrame(() => inputRef.current?.focus());
    return () => window.cancelAnimationFrame(id);
  }, [open]);

  const entries = useMemo<PaletteEntry[]>(() => {
    const run = (fn: () => void) => () => {
      onClose();
      fn();
    };

    const actions: PaletteEntry[] = [
      {
        id: 'act-add',
        group: 'Actions',
        label: 'Add New Download',
        subtitle: 'Open HTTP, FTP, YouTube, or magnet dialog',
        shortcut: 'Ctrl+N',
        keywords: 'add new url download magnet youtube playlist batch',
        icon: Plus,
        onSelect: run(onOpenAddModal),
      },
      {
        id: 'act-pause-all',
        group: 'Actions',
        label: 'Pause All Transfers',
        subtitle: 'Pause active direct downloads and torrents',
        keywords: 'pause stop halt freeze all',
        icon: Pause,
        onSelect: run(onPauseAll),
      },
      {
        id: 'act-resume-all',
        group: 'Actions',
        label: 'Resume All Transfers',
        subtitle: 'Start paused and queued items',
        keywords: 'resume start continue all queue',
        icon: Play,
        onSelect: run(onResumeAll),
      },
      {
        id: 'act-speed-limit',
        group: 'Actions',
        label: speedLimitKbps > 0 ? 'Remove Global Speed Limit' : 'Enable 2 MB/s Speed Limit',
        subtitle: speedLimitKbps > 0 ? `Currently capped at ${speedLimitKbps} KB/s` : 'Currently unlimited',
        keywords: 'speed cap throttle limit bandwidth unlimited',
        icon: Gauge,
        onSelect: run(onToggleSpeedLimit),
      },
      {
        id: 'act-mini',
        group: 'Actions',
        label: miniOverlayOpen ? 'Exit Mini Speed Overlay' : 'Open Mini Speed Overlay',
        subtitle: 'Compact floating speed monitor',
        keywords: 'mini overlay floating widget pip speed',
        icon: PictureInPicture2,
        onSelect: run(onToggleMiniOverlay),
      },
      {
        id: 'act-low-res',
        group: 'Actions',
        label: lowResourceMode ? 'Disable Low Resource Mode' : 'Enable Low Resource Mode',
        subtitle: 'Reduce concurrent connections and polling load',
        keywords: 'low resource eco battery cpu memory mode',
        icon: Zap,
        onSelect: run(onToggleLowResource),
      },
      {
        id: 'act-rss-check',
        group: 'Actions',
        label: 'Check All RSS Feeds Now',
        subtitle: 'Poll every enabled feed for new matches',
        keywords: 'rss refresh poll check feeds sync',
        icon: RefreshCw,
        onSelect: run(onCheckAllRss),
      },
      {
        id: 'act-backup',
        group: 'Actions',
        label: 'Export Backup (.json)',
        subtitle: 'Download settings, auto-rules, RSS, schedules, and site presets',
        keywords: 'backup export json save settings rules rss restore',
        icon: Archive,
        onSelect: run(onExportBackup),
      },
      {
        id: 'act-cleanup',
        group: 'Actions',
        label: 'Clean Orphaned Temp Files',
        subtitle: 'Remove unused partial segment folders',
        keywords: 'clean temp cleanup disk space part',
        icon: Trash2,
        onSelect: run(onCleanupTemp),
      },
      ...(onOpenShortcuts
        ? [
            {
              id: 'act-shortcuts',
              group: 'Actions' as const,
              label: 'Show Keyboard Shortcuts',
              subtitle: 'Open the shortcut cheat sheet modal',
              shortcut: '?',
              keywords: 'keyboard shortcuts hotkeys help cheatsheet',
              icon: Keyboard,
              onSelect: run(onOpenShortcuts),
            },
          ]
        : []),
    ];

    const nav: PaletteEntry[] = NAV_ENTRIES.map((item) => ({
      id: `nav-${item.section}`,
      group: 'Navigation',
      label: `Go to ${item.label}`,
      subtitle: item.subtitle,
      shortcut: item.section === 'settings' ? 'Ctrl+,' : undefined,
      keywords: `${item.label} ${item.subtitle} ${item.section} view go open`,
      icon: item.icon,
      onSelect: run(() => onNavigate(item.section)),
    }));

    const q = query.trim().toLowerCase();
    const matchedDownloads: PaletteEntry[] = q
      ? downloads
          .filter(
            (d) =>
              d.filename.toLowerCase().includes(q) ||
              d.url.toLowerCase().includes(q) ||
              d.category.toLowerCase().includes(q),
          )
          .slice(0, 6)
          .map((d) => {
            const pct = computeOverallProgress(d.downloadedBytes, d.totalBytes);
            return {
              id: `dl-${d.id}`,
              group: 'Downloads',
              label: d.filename,
              subtitle: `${d.status} · ${pct.toFixed(0)}% · ${d.totalBytes > 0 ? formatBytes(d.totalBytes) : 'Unknown size'}`,
              keywords: `${d.filename} ${d.url} ${d.category}`,
              icon: Download,
              onSelect: run(() => onSelectDownload(d)),
            };
          })
      : [];

    const matchedTorrents: PaletteEntry[] = q
      ? torrents
          .filter(
            (t) =>
              t.name.toLowerCase().includes(q) ||
              t.infoHash.toLowerCase().includes(q),
          )
          .slice(0, 5)
          .map((t) => {
            const pct = computeOverallProgress(t.downloadedBytes, t.totalBytes);
            return {
              id: `tor-${t.id}`,
              group: 'Torrents',
              label: t.name,
              subtitle: `${t.status} · ${pct.toFixed(0)}% · ${t.seeds} seeds`,
              keywords: `${t.name} ${t.infoHash}`,
              icon: Magnet,
              onSelect: run(() => onSelectTorrent(t)),
            };
          })
      : [];

    if (!q) {
      return [...actions, ...nav];
    }

    const filterStatic = (list: PaletteEntry[]) =>
      list.filter(
        (e) =>
          e.label.toLowerCase().includes(q) ||
          (e.subtitle?.toLowerCase().includes(q) ?? false) ||
          e.keywords.toLowerCase().includes(q),
      );

    return [...filterStatic(actions), ...filterStatic(nav), ...matchedDownloads, ...matchedTorrents];
  }, [
    downloads,
    torrents,
    query,
    speedLimitKbps,
    lowResourceMode,
    miniOverlayOpen,
    onClose,
    onOpenAddModal,
    onPauseAll,
    onResumeAll,
    onToggleSpeedLimit,
    onToggleMiniOverlay,
    onToggleLowResource,
    onCheckAllRss,
    onExportBackup,
    onCleanupTemp,
    onOpenShortcuts,
    onNavigate,
    onSelectDownload,
    onSelectTorrent,
  ]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const node = listRef.current?.querySelector<HTMLButtonElement>(`[data-idx="${activeIndex}"]`);
    node?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open]);

  if (!open) return null;

  const grouped: Array<{ group: PaletteEntry['group']; items: Array<{ entry: PaletteEntry; idx: number }> }> = [];
  entries.forEach((entry, idx) => {
    const existing = grouped.find((g) => g.group === entry.group);
    if (existing) existing.items.push({ entry, idx });
    else grouped.push({ group: entry.group, items: [{ entry, idx }] });
  });

  return (
    <div
      className="fixed inset-0 z-[70] flex items-start justify-center pt-[12vh] px-4 bg-black/55 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="Command palette"
      onClick={onClose}
    >
      <div
        className="w-full max-w-xl rounded-xl bg-[var(--bg-card)] border border-[var(--border)] shadow-2xl overflow-hidden flex flex-col max-h-[70vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 px-3.5 py-2.5 border-b border-[var(--border-subtle)] bg-[var(--bg-secondary)]">
          <Search className="w-4 h-4 text-[var(--accent)] shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveIndex((prev) => (entries.length ? (prev + 1) % entries.length : 0));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveIndex((prev) => (entries.length ? (prev - 1 + entries.length) % entries.length : 0));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                entries[activeIndex]?.onSelect();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              }
            }}
            placeholder="Run a command, jump to a view, or search downloads & torrents…"
            className="flex-1 bg-transparent text-sm text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:outline-none"
          />
          <kbd className="hidden sm:inline-flex px-1.5 py-0.5 rounded bg-[var(--bg-card)] border border-[var(--border-subtle)] font-mono-tabular text-[10px] text-[var(--text-muted)]">
            Esc
          </kbd>
        </div>

        <div ref={listRef} className="overflow-y-auto py-1.5">
          {entries.length === 0 ? (
            <div className="px-4 py-10 text-center text-xs text-[var(--text-muted)]">
              No matching commands, views, downloads, or torrents for "{query}".
            </div>
          ) : (
            grouped.map((sec) => (
              <div key={sec.group} className="mb-1 last:mb-0">
                <div className="px-3.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  {sec.group}
                </div>
                {sec.items.map(({ entry, idx }) => {
                  const Icon = entry.icon;
                  const active = idx === activeIndex;
                  return (
                    <button
                      key={entry.id}
                      type="button"
                      data-idx={idx}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={entry.onSelect}
                      className={`w-full px-3.5 py-2 flex items-center gap-3 text-left transition-colors ${
                        active
                          ? 'bg-[var(--accent-soft)] text-[var(--text-main)]'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]/50'
                      }`}
                    >
                      <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'}`} />
                      <div className="min-w-0 flex-1">
                        <div className={`text-xs font-medium truncate ${active ? 'text-[var(--text-main)]' : 'text-[var(--text-main)]/90'}`}>
                          {entry.label}
                        </div>
                        {entry.subtitle && (
                          <div className="text-[11px] text-[var(--text-muted)] truncate">{entry.subtitle}</div>
                        )}
                      </div>
                      {entry.shortcut ? (
                        <kbd className="px-1.5 py-0.5 rounded bg-[var(--bg-secondary)] border border-[var(--border-subtle)] font-mono-tabular text-[10px] text-[var(--text-muted)] shrink-0">
                          {entry.shortcut}
                        </kbd>
                      ) : active ? (
                        <CornerDownLeft className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        <div className="px-3.5 py-2 border-t border-[var(--border-subtle)] bg-[var(--bg-secondary)] flex items-center justify-between text-[10px] text-[var(--text-muted)]">
          <div className="flex items-center gap-3">
            <span>↑↓ Navigate</span>
            <span>↵ Run</span>
            <span>Esc Close</span>
          </div>
          <span className="font-mono-tabular">/ focuses table filter</span>
        </div>
      </div>
    </div>
  );
}

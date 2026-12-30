import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AppSettings,
  AppSnapshot,
  DownloadCategory,
  DownloadItem,
  FilePriority,
  HistoryEntry,
  NavSection,
  ScheduleRule,
  TorrentItem,
  YouTubeFormat,
} from './shared/types';
import { buildMagnetUri, detectLinkType, extractFilenameFromUrl, formatBytes, isYouTubeCollectionUrl, validateDownloadUrl } from './shared/utils';
import { api } from './lib/api';
import {
  desktopNotify,
  desktopOnExternalTorrent,
  desktopOnMiniModeChanged,
  desktopOnTrayNavigate,
  desktopOnTrayOpenAddModal,
  desktopReadClipboardText,
  desktopRunQueueCompleteAction,
  desktopSetMiniMode,
  desktopSetProgressBar,
  desktopShowInFolder,
  isNativeDesktop,
} from './lib/desktop';
import { TitleBar } from './components/TitleBar';
import { Sidebar } from './components/Sidebar';
import { DashboardView } from './components/DashboardView';
import { DownloadsTableView } from './components/DownloadsTableView';
import { ConfirmDialog } from './components/ConfirmDialog';
import { ToastContainer, type ToastItem } from './components/ToastContainer';
import { MiniSpeedOverlay } from './components/MiniSpeedOverlay';

const DownloadDetailDrawer = lazy(() =>
  import('./components/DownloadDetailDrawer').then((m) => ({ default: m.DownloadDetailDrawer })),
);
const TorrentsView = lazy(() => import('./components/TorrentsView').then((m) => ({ default: m.TorrentsView })));
const SchedulerView = lazy(() => import('./components/SchedulerView').then((m) => ({ default: m.SchedulerView })));
const AutoRulesView = lazy(() => import('./components/AutoRulesView').then((m) => ({ default: m.AutoRulesView })));
const RssFeedsView = lazy(() => import('./components/RssFeedsView').then((m) => ({ default: m.RssFeedsView })));
const ConverterQueueView = lazy(() =>
  import('./components/ConverterQueueView').then((m) => ({ default: m.ConverterQueueView })),
);
const AnalyticsView = lazy(() => import('./components/AnalyticsView').then((m) => ({ default: m.AnalyticsView })));
const CategoriesView = lazy(() => import('./components/CategoriesView').then((m) => ({ default: m.CategoriesView })));
const HistoryView = lazy(() => import('./components/HistoryView').then((m) => ({ default: m.HistoryView })));
const SettingsView = lazy(() => import('./components/SettingsView').then((m) => ({ default: m.SettingsView })));
const AddDownloadModal = lazy(() =>
  import('./components/AddDownloadModal').then((m) => ({ default: m.AddDownloadModal })),
);
const FilePreviewModal = lazy(() =>
  import('./components/FilePreviewModal').then((m) => ({ default: m.FilePreviewModal })),
);
const SaveLocationModal = lazy(() =>
  import('./components/SaveLocationModal').then((m) => ({ default: m.SaveLocationModal })),
);
const CommandPalette = lazy(() =>
  import('./components/CommandPalette').then((m) => ({ default: m.CommandPalette })),
);
const ShortcutsModal = lazy(() =>
  import('./components/ShortcutsModal').then((m) => ({ default: m.ShortcutsModal })),
);
import type { PendingSaveTarget } from './components/SaveLocationModal';

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('Could not read file.'));
    reader.readAsDataURL(file);
  });
}

export default function App() {
  const [snapshot, setSnapshot] = useState<AppSnapshot | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [activeNav, setActiveNav] = useState<NavSection>('dashboard');
  const [categoryFilter, setCategoryFilter] = useState<DownloadCategory | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedDownloadId, setSelectedDownloadId] = useState<string | null>(null);
  const [selectedTorrentId, setSelectedTorrentId] = useState<string | null>(null);
  const [previewDownloadId, setPreviewDownloadId] = useState<string | null>(null);
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [pendingSaveTarget, setPendingSaveTarget] = useState<PendingSaveTarget | null>(null);
  const [modalInitialUrl, setModalInitialUrl] = useState<string | undefined>(undefined);
  const [clipboardOffer, setClipboardOffer] = useState<{
    url: string;
    label: string;
    kind: 'standard' | 'youtube' | 'playlist';
  } | null>(null);
  const [queueCompleteCountdown, setQueueCompleteCountdown] = useState<number | null>(null);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [miniOverlayOpen, setMiniOverlayOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [diskWarningDismissed, setDiskWarningDismissed] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    title: string;
    description: string;
    confirmLabel: string;
    showDeleteFileOption: boolean;
    onConfirm: (deleteFile: boolean) => void;
  }>({
    open: false,
    title: '',
    description: '',
    confirmLabel: 'Confirm',
    showDeleteFileOption: false,
    onConfirm: () => {},
  });

  const completedIdsRef = useRef<Set<string>>(new Set());
  const firstSnapshotRef = useRef(true);
  const hadActiveQueueRef = useRef(false);
  const seenClipboardRef = useRef<Set<string>>(new Set());
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const notify = useCallback((message: string, tone: ToastItem['tone'] = 'info') => {
    const id = `toast_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev.slice(-3), { id, message, tone }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  }, []);

  const handleCopyText = useCallback(
    async (text: string, label = 'text') => {
      try {
        await navigator.clipboard.writeText(text);
        notify(`Copied ${label} to clipboard.`, 'success');
      } catch {
        notify('Could not write to clipboard.', 'error');
      }
    },
    [notify],
  );

  const refreshSnapshot = useCallback(async () => {
    try {
      const next = await api.getSnapshot();
      setSnapshot(next);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to connect to RJSP Download Manager engine.');
    }
  }, []);

  // Subscribe to SSE telemetry stream with fallback reconnect
  useEffect(() => {
    let es: EventSource | null = null;
    let closed = false;
    let retryTimer: number | null = null;

    const connect = () => {
      if (closed) return;
      es = new EventSource('/api/events');
      es.onmessage = (event) => {
        try {
          const next = JSON.parse(event.data) as AppSnapshot;
          // Fire real completion notifications once per download
          if (firstSnapshotRef.current) {
            firstSnapshotRef.current = false;
            completedIdsRef.current = new Set(
              next.downloads.filter((d) => d.status === 'completed').map((d) => d.id),
            );
          } else {
            for (const d of next.downloads) {
              if (d.status === 'completed' && !completedIdsRef.current.has(d.id)) {
                completedIdsRef.current.add(d.id);
                if (next.settings.notificationsEnabled) {
                  notify(`Completed: ${d.filename}`, 'success');
                  void desktopNotify('Download Completed', d.filename);
                }
              }
            }
          }
          setSnapshot(next);
          setLoadError(null);
        } catch {
          // Ignore malformed frame
        }
      };
      es.onerror = () => {
        es?.close();
        if (!closed) {
          retryTimer = window.setTimeout(connect, 2500);
        }
      };
    };

    void refreshSnapshot();
    connect();

    return () => {
      closed = true;
      es?.close();
      if (retryTimer) window.clearTimeout(retryTimer);
    };
  }, [notify, refreshSnapshot]);

  // Apply theme & accent attributes on <html>
  useEffect(() => {
    const theme = snapshot?.settings.theme ?? 'charcoal';
    const accent = snapshot?.settings.accent ?? 'sky';
    const html = document.documentElement;
    html.setAttribute('data-theme', theme);
    html.setAttribute('data-accent', accent);
    if (theme === 'light') {
      html.classList.remove('dark');
    } else {
      html.classList.add('dark');
    }
  }, [snapshot?.settings.theme, snapshot?.settings.accent]);

  // Clipboard link monitoring (opt-in via Settings -> General)
  useEffect(() => {
    const enabled = Boolean(snapshot?.settings.clipboardMonitoring);
    if (!enabled) {
      setClipboardOffer(null);
      return;
    }

    const inspectClipboard = async () => {
      try {
        const text = (await desktopReadClipboardText()).trim();
        if (!text || text.length > 2048 || seenClipboardRef.current.has(text)) return;
        const isPlaylist = isYouTubeCollectionUrl(text);
        const check = validateDownloadUrl(text);
        if (!isPlaylist && (!check.valid || check.protocol === 'unknown' || check.protocol === 'internal-test')) return;
        // Skip if already present in downloads or torrents
        const exists =
          snapshot?.downloads.some((d) => d.url === text) ||
          snapshot?.torrents.some((t) => t.magnetUri === text);
        if (exists) {
          seenClipboardRef.current.add(text);
          return;
        }
        seenClipboardRef.current.add(text);
        const kind: 'standard' | 'youtube' | 'playlist' = isPlaylist
          ? 'playlist'
          : check.protocol === 'youtube'
          ? 'youtube'
          : 'standard';
        setClipboardOffer({
          url: text,
          kind,
          label: isPlaylist
            ? 'YouTube Playlist / Channel'
            : check.protocol === 'youtube'
            ? 'YouTube Video'
            : check.protocol === 'magnet'
            ? 'Magnet link'
            : extractFilenameFromUrl(text),
        });
      } catch {
        // Ignore clipboard permission errors
      }
    };

    const onFocus = () => {
      void inspectClipboard();
    };
    window.addEventListener('focus', onFocus);
    void inspectClipboard();
    const pollMs = isNativeDesktop() ? 1800 : 3500;
    const timer = window.setInterval(() => {
      if (document.hasFocus()) void inspectClipboard();
    }, pollMs);

    return () => {
      window.removeEventListener('focus', onFocus);
      window.clearInterval(timer);
    };
  }, [snapshot?.settings.clipboardMonitoring, snapshot?.downloads, snapshot?.torrents]);

  // Global keyboard shortcuts
  useEffect(() => {
    const isEditableTarget = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();

      if (mod && key === 'n') {
        e.preventDefault();
        setModalInitialUrl(undefined);
        setAddModalOpen(true);
      } else if (mod && key === 'k') {
        e.preventDefault();
        setCommandPaletteOpen((v) => !v);
      } else if (e.key === '?' && !mod && !e.altKey && !isEditableTarget(e.target)) {
        e.preventDefault();
        setShortcutsOpen((v) => !v);
      } else if (e.key === '/' && !mod && !e.altKey && !isEditableTarget(e.target)) {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      } else if (mod && e.key === ',') {
        e.preventDefault();
        setCategoryFilter(null);
        setActiveNav('settings');
      } else if (e.key === 'Escape') {
        if (shortcutsOpen) {
          setShortcutsOpen(false);
        } else if (commandPaletteOpen) {
          setCommandPaletteOpen(false);
        } else if (pendingSaveTarget) {
          setPendingSaveTarget(null);
        } else if (previewDownloadId) {
          setPreviewDownloadId(null);
        } else if (addModalOpen) {
          setAddModalOpen(false);
        } else if (selectedDownloadId) {
          setSelectedDownloadId(null);
        } else if (document.activeElement === searchInputRef.current) {
          searchInputRef.current?.blur();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [shortcutsOpen, commandPaletteOpen, pendingSaveTarget, previewDownloadId, addModalOpen, selectedDownloadId]);

  // Windows taskbar progress bar synchronization
  useEffect(() => {
    if (!snapshot || !isNativeDesktop()) return;
    const activeDirect = snapshot.downloads.filter(
      (d) => d.status === 'downloading' || d.status === 'connecting' || d.status === 'verifying',
    );
    const activeTorrents = snapshot.torrents.filter((t) => t.status === 'downloading');
    if (activeDirect.length === 0 && activeTorrents.length === 0) {
      void desktopSetProgressBar(-1);
      return;
    }
    let total = 0;
    let done = 0;
    for (const d of activeDirect) {
      total += d.totalBytes;
      done += d.downloadedBytes;
    }
    for (const t of activeTorrents) {
      total += t.totalBytes;
      done += t.downloadedBytes;
    }
    const ratio = total > 0 ? Math.max(0.02, Math.min(1, done / total)) : 0.05;
    void desktopSetProgressBar(ratio);
  }, [snapshot]);

  // Queue completion watcher (triggers cancelable countdown when active+queued drops from >0 to 0)
  useEffect(() => {
    if (!snapshot) return;
    const totalPending =
      snapshot.stats.activeDownloads + snapshot.stats.queuedDownloads + snapshot.stats.activeTorrents;
    if (totalPending > 0) {
      hadActiveQueueRef.current = true;
      if (queueCompleteCountdown !== null) setQueueCompleteCountdown(null);
      return;
    }
    const action = snapshot.settings.onQueueCompleteAction ?? 'none';
    if (hadActiveQueueRef.current && action !== 'none') {
      hadActiveQueueRef.current = false;
      setQueueCompleteCountdown(8);
    }
  }, [snapshot, queueCompleteCountdown]);

  useEffect(() => {
    if (queueCompleteCountdown === null) return;
    if (queueCompleteCountdown <= 0) {
      setQueueCompleteCountdown(null);
      const action = snapshot?.settings.onQueueCompleteAction ?? 'none';
      const scriptPath = snapshot?.settings.onQueueCompleteScript ?? '';
      if (action !== 'none') {
        void desktopRunQueueCompleteAction(action, scriptPath).then((res) => {
          notify(res.message, res.ok ? 'info' : 'error');
        });
      }
      return;
    }
    const timer = window.setTimeout(() => {
      setQueueCompleteCountdown((c) => (c === null ? null : c - 1));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [queueCompleteCountdown, snapshot?.settings.onQueueCompleteAction, snapshot?.settings.onQueueCompleteScript, notify]);

  // Listen for external magnet:// or .torrent OS launches and tray actions forwarded by Electron
  useEffect(() => {
    const offExt = desktopOnExternalTorrent((payload) => {
      setActiveNav('torrents');
      notify(
        payload.type === 'magnet'
          ? 'Opened magnet link from Windows shell.'
          : 'Opened .torrent file from Windows Explorer.',
        'success',
      );
      void refreshSnapshot();
    });
    const offTrayAdd = desktopOnTrayOpenAddModal(() => {
      setModalInitialUrl(undefined);
      setAddModalOpen(true);
    });
    const offMini = desktopOnMiniModeChanged((enabled) => {
      setMiniOverlayOpen(enabled);
    });
    const offTrayNav = desktopOnTrayNavigate((section) => {
      setCategoryFilter(null);
      setActiveNav(section);
    });
    return () => {
      offExt();
      offTrayAdd();
      offMini();
      offTrayNav();
    };
  }, [notify, refreshSnapshot]);

  const handleQuickAdd = async (
    url: string,
    opts?: { youtubeFormat?: YouTubeFormat; youtubeQuality?: string },
  ) => {
    const proto = detectLinkType(url);
    if (snapshot?.settings.askSaveLocation) {
      if (proto === 'magnet') {
        setPendingSaveTarget({ kind: 'magnet', magnetUri: url });
      } else {
        setPendingSaveTarget({
          kind: 'direct',
          url,
          youtubeFormat: opts?.youtubeFormat,
          youtubeQuality: opts?.youtubeQuality,
        });
      }
      return;
    }
    if (proto === 'magnet') {
      await api.addMagnet(url);
      notify('Magnet link added to Torrents.', 'success');
      setActiveNav('torrents');
    } else {
      const added = await api.addDownload({
        url,
        youtubeFormat: opts?.youtubeFormat,
        youtubeQuality: opts?.youtubeQuality,
      });
      notify(`Started: ${added.filename}`, 'success');
    }
  };

  const handleSetItemSpeedLimit = (id: string, kbps: number) =>
    api.setDownloadSpeedLimit(id, kbps).then(() =>
      notify(kbps > 0 ? `Per-item speed cap set to ${kbps} KB/s.` : 'Per-item speed cap removed.', 'success'),
    );

  const handleBatchRename = async (payload: {
    items: Array<{ id: string; filename: string }>;
    organizeByCategory: boolean;
  }) => {
    const res = await api.batchRenameDownloads(payload);
    notify(
      `Updated ${res.updated} file${res.updated === 1 ? '' : 's'}${res.errors.length ? ` (${res.errors.length} failed)` : ''}.`,
      res.errors.length ? 'error' : 'success',
    );
    await refreshSnapshot();
  };

  const handleUploadTorrent = async (file: File, saveDir?: string | null) => {
    const b64 = await fileToBase64(file);
    if (saveDir === undefined && snapshot?.settings.askSaveLocation) {
      setPendingSaveTarget({
        kind: 'torrent-file',
        fileName: file.name,
        contentBase64: b64,
        totalBytes: file.size,
      });
      return;
    }
    const added = await api.uploadTorrent(b64, saveDir ? { saveDir } : undefined);
    notify(`Parsed torrent: ${added.name}`, 'success');
    setActiveNav('torrents');
  };

  const handleUpdateSettings = async (patch: Partial<AppSettings>) => {
    const saved = await api.saveSettings(patch);
    setSnapshot((prev) => (prev ? { ...prev, settings: saved } : prev));
  };

  const handleToggleSpeedLimit = async () => {
    if (!snapshot) return;
    const next = snapshot.settings.globalDownloadLimitKbps > 0 ? 0 : 2048;
    await handleUpdateSettings({ globalDownloadLimitKbps: next });
    notify(next > 0 ? 'Global speed limit set to 2 MB/s.' : 'Global speed limit removed.', 'info');
  };

  const handleToggleMiniOverlay = async () => {
    const next = !miniOverlayOpen;
    if (isNativeDesktop()) {
      const confirmed = await desktopSetMiniMode(next);
      setMiniOverlayOpen(confirmed);
    } else {
      setMiniOverlayOpen(next);
    }
  };

  const handleExportBackup = useCallback(async () => {
    try {
      const data = await api.exportBackup();
      const json = JSON.stringify(data, null, 2);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `rjsp-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      notify('Exported full backup (.json) with settings, rules, RSS, schedules, and presets.', 'success');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to export backup.', 'error');
    }
  }, [notify]);

  const handleRemoveDownloadRequest = (item: DownloadItem) => {
    if (!snapshot?.settings.confirmBeforeDelete) {
      void api.removeDownload(item.id, false).then(() => {
        if (selectedDownloadId === item.id) setSelectedDownloadId(null);
        notify(`Removed ${item.filename}.`, 'info');
      });
      return;
    }
    setConfirmState({
      open: true,
      title: 'Remove Download',
      description: `Remove "${item.filename}" from your download list?`,
      confirmLabel: 'Remove',
      showDeleteFileOption: true,
      onConfirm: (deleteFile) => {
        setConfirmState((s) => ({ ...s, open: false }));
        void api.removeDownload(item.id, deleteFile).then(() => {
          if (selectedDownloadId === item.id) setSelectedDownloadId(null);
          notify(deleteFile ? `Deleted ${item.filename} from disk.` : `Removed ${item.filename}.`, 'info');
        });
      },
    });
  };

  const handleRemoveTorrentRequest = (item: TorrentItem) => {
    setConfirmState({
      open: true,
      title: 'Remove Torrent',
      description: `Remove "${item.name}" from your torrent session?`,
      confirmLabel: 'Remove',
      showDeleteFileOption: true,
      onConfirm: (deleteFiles) => {
        setConfirmState((s) => ({ ...s, open: false }));
        void api.removeTorrent(item.id, deleteFiles).then(() => {
          notify(`Removed torrent ${item.name}.`, 'info');
        });
      },
    });
  };

  const handleClearHistory = () => {
    setConfirmState({
      open: true,
      title: 'Clear History',
      description: 'Delete all transfer history entries from the SQLite database? Downloaded files will remain untouched.',
      confirmLabel: 'Clear All',
      showDeleteFileOption: false,
      onConfirm: () => {
        setConfirmState((s) => ({ ...s, open: false }));
        void api.clearHistory().then(() => notify('Transfer history cleared.', 'info'));
      },
    });
  };

  const handleDeleteHistoryEntry = async (id: string) => {
    await api.deleteHistoryEntry(id);
    notify('Removed history entry.', 'info');
  };

  const handleRedownloadHistory = async (entry: HistoryEntry) => {
    if (entry.engine === 'torrent') {
      const uri = entry.urlOrHash.toLowerCase().startsWith('magnet:')
        ? entry.urlOrHash
        : buildMagnetUri(entry.urlOrHash, entry.name, []);
      if (snapshot?.settings.askSaveLocation) {
        setPendingSaveTarget({ kind: 'magnet', magnetUri: uri });
        return;
      }
      await api.addMagnet(uri);
      notify(`Added torrent: ${entry.name}`, 'success');
      setActiveNav('torrents');
    } else {
      const isYt = detectLinkType(entry.urlOrHash) === 'youtube';
      const ytFmt: YouTubeFormat | undefined = isYt
        ? entry.name.toLowerCase().endsWith('.mp3')
          ? 'mp3'
          : 'mp4'
        : undefined;
      if (snapshot?.settings.askSaveLocation) {
        setPendingSaveTarget({
          kind: 'direct',
          url: entry.urlOrHash,
          filename: entry.name,
          youtubeFormat: ytFmt,
        });
        return;
      }
      const added = await api.addDownload({
        url: entry.urlOrHash,
        filename: entry.name,
        youtubeFormat: ytFmt,
      });
      notify(`Re-downloading: ${added.filename}`, 'success');
      setActiveNav('downloading');
    }
  };

  const handleRevealFolder = async (item: DownloadItem) => {
    const res = await desktopShowInFolder(`${item.destinationDir}/${item.filename}`);
    if (!res.ok) notify(res.error ?? 'Folder reveal is available in the Windows desktop build.', 'info');
  };

  const handleSaveSchedule = async (rule: ScheduleRule) => {
    await api.saveSchedule(rule);
    notify(`Saved schedule "${rule.name}".`, 'success');
  };

  const filteredDownloads = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = snapshot?.downloads ?? [];
    return list.filter((d) => {
      if (categoryFilter && activeNav === 'all' && d.category !== categoryFilter) return false;
      if (q && !d.filename.toLowerCase().includes(q) && !d.url.toLowerCase().includes(q) && !d.category.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [snapshot?.downloads, searchQuery, categoryFilter, activeNav]);

  const filteredTorrents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = snapshot?.torrents ?? [];
    return list.filter((t) => !q || t.name.toLowerCase().includes(q) || t.infoHash.toLowerCase().includes(q));
  }, [snapshot?.torrents, searchQuery]);

  const filteredHistory = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = snapshot?.history ?? [];
    return list.filter((h) => !q || h.name.toLowerCase().includes(q) || h.category.toLowerCase().includes(q));
  }, [snapshot?.history, searchQuery]);

  const selectedDownload = useMemo(
    () => snapshot?.downloads.find((d) => d.id === selectedDownloadId) ?? null,
    [snapshot?.downloads, selectedDownloadId],
  );

  const previewDownload = useMemo(
    () => snapshot?.downloads.find((d) => d.id === previewDownloadId) ?? null,
    [snapshot?.downloads, previewDownloadId],
  );

  // Loading & Error Shell
  if (!snapshot) {
    return (
      <div className="h-screen w-screen bg-[var(--bg-main)] text-[var(--text-main)] flex flex-col items-center justify-center gap-3 p-6 text-center">
        <img src="/app-icon.png" alt="RJSP Download Manager" className="w-12 h-12 rounded-xl" />
        <h1 className="text-sm font-semibold">RJSP Download Manager</h1>
        {loadError ? (
          <div className="space-y-2 max-w-sm">
            <p className="text-xs text-[var(--error)]">{loadError}</p>
            <button
              type="button"
              onClick={() => void refreshSnapshot()}
              className="vk-btn h-8 px-4 rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] text-xs font-semibold"
            >
              Retry Connection
            </button>
          </div>
        ) : (
          <p className="text-xs text-[var(--text-secondary)]">Starting local download engine…</p>
        )}
      </div>
    );
  }

  const sidebarCounts = {
    all: snapshot.downloads.length,
    downloading: snapshot.stats.activeDownloads,
    completed: snapshot.stats.completedDownloads,
    paused: snapshot.stats.pausedDownloads,
    failed: snapshot.stats.failedDownloads,
    torrents: snapshot.torrents.length,
    seeding: snapshot.stats.seedingTorrents,
    queue: snapshot.stats.queuedDownloads,
    scheduled: snapshot.stats.scheduledDownloads,
    rules: snapshot.stats.enabledRules ?? (snapshot.autoRules?.filter((r) => r.enabled).length ?? 0),
    rss: snapshot.stats.enabledRssFeeds ?? (snapshot.rssFeeds?.filter((f) => f.enabled).length ?? 0),
    converter: (snapshot.stats.activeConversions ?? 0) + (snapshot.stats.queuedConversions ?? 0),
  };

  if (isNativeDesktop() && miniOverlayOpen) {
    return (
      <MiniSpeedOverlay
        snapshot={snapshot}
        isElectronMini
        onPauseAll={() => void api.pauseAll().then(() => notify('Paused all active transfers.', 'info'))}
        onResumeAll={() => void api.resumeAll().then(() => notify('Resumed queued & paused transfers.', 'info'))}
        onRestoreFull={() => void handleToggleMiniOverlay()}
        onCloseOverlay={() => void handleToggleMiniOverlay()}
      />
    );
  }

  const renderMainContent = () => {
    switch (activeNav) {
      case 'dashboard':
        return (
          <DashboardView
            snapshot={snapshot}
            onQuickAdd={handleQuickAdd}
            onUploadTorrentFile={handleUploadTorrent}
            onOpenAddModal={() => setAddModalOpen(true)}
            onPauseDownload={(id) => api.pauseDownload(id).then(() => {})}
            onResumeDownload={(id) => api.resumeDownload(id).then(() => {})}
            onRestartDownload={(id) => api.restartDownload(id).then(() => {})}
            onRemoveDownload={handleRemoveDownloadRequest}
            onReorderDownload={(id, target) => api.reorderDownload(id, target).then(() => {})}
            onPreviewDownload={(item) => setPreviewDownloadId(item.id)}
            onCopy={handleCopyText}
            onPauseTorrent={(id) => api.pauseTorrent(id).then(() => {})}
            onResumeTorrent={(id) => api.resumeTorrent(id).then(() => {})}
            onPauseAll={() => api.pauseAll().then(() => notify('Paused all active transfers.', 'info'))}
            onResumeAll={() => api.resumeAll().then(() => notify('Resumed queued & paused transfers.', 'info'))}
            onNavigate={(sec) => {
              setCategoryFilter(null);
              setActiveNav(sec);
            }}
            onSelectDownload={(item) => setSelectedDownloadId(item.id)}
            onSelectTorrent={(torrent) => {
              setSelectedTorrentId(torrent.id);
              setActiveNav('torrents');
            }}
            onToggleAskSaveLocation={(next) => handleUpdateSettings({ askSaveLocation: next })}
          />
        );

      case 'all':
        return (
          <DownloadsTableView
            title={categoryFilter ? `Downloads · ${categoryFilter}` : 'All Downloads'}
            subtitle={categoryFilter ? `Filtered by ${categoryFilter} category` : 'All HTTP, HTTPS, FTP, YouTube (MP3/MP4), and local test transfers'}
            items={filteredDownloads}
            density={snapshot.settings.density}
            emptyTitle="No downloads found"
            emptySubtitle="Add a new download URL or adjust your search filter."
            onOpenAddModal={() => {
              setModalInitialUrl(undefined);
              setAddModalOpen(true);
            }}
            onSelectDownload={(item) => setSelectedDownloadId(item.id)}
            onPause={(id) => api.pauseDownload(id).then(() => {})}
            onResume={(id) => api.resumeDownload(id).then(() => {})}
            onCancel={(id) => api.cancelDownload(id).then(() => {})}
            onRestart={(id) => api.restartDownload(id).then(() => {})}
            onRemoveRequest={handleRemoveDownloadRequest}
            onBulkAction={(ids, action) =>
              api.bulkDownloads(ids, action).then(() => notify(`Applied "${action}" to ${ids.length} item(s).`, 'info'))
            }
            onReorderQueue={(id, dir) => api.reorderDownload(id, dir).then(() => {})}
            onSetSpeedLimit={handleSetItemSpeedLimit}
            onBatchRename={handleBatchRename}
            onQuickAddUrl={(url) => handleQuickAdd(url)}
            onRevealFolder={handleRevealFolder}
            onCopy={handleCopyText}
            onPreview={(item) => setPreviewDownloadId(item.id)}
          />
        );

      case 'downloading':
        return (
          <DownloadsTableView
            title="Downloading"
            subtitle="Active multi-connection transfers currently writing to disk"
            items={filteredDownloads.filter((d) => d.status === 'downloading' || d.status === 'connecting' || d.status === 'verifying')}
            density={snapshot.settings.density}
            emptyTitle="No active downloads"
            emptySubtitle="Start a URL download or run a segmented test from the Dashboard."
            onOpenAddModal={() => setAddModalOpen(true)}
            onSelectDownload={(item) => setSelectedDownloadId(item.id)}
            onPause={(id) => api.pauseDownload(id).then(() => {})}
            onResume={(id) => api.resumeDownload(id).then(() => {})}
            onCancel={(id) => api.cancelDownload(id).then(() => {})}
            onRestart={(id) => api.restartDownload(id).then(() => {})}
            onRemoveRequest={handleRemoveDownloadRequest}
            onBulkAction={(ids, action) => api.bulkDownloads(ids, action).then(() => {})}
            onSetSpeedLimit={handleSetItemSpeedLimit}
            onBatchRename={handleBatchRename}
            onQuickAddUrl={(url) => handleQuickAdd(url)}
            onRevealFolder={handleRevealFolder}
            onCopy={handleCopyText}
            onPreview={(item) => setPreviewDownloadId(item.id)}
          />
        );

      case 'completed':
        return (
          <DownloadsTableView
            title="Completed"
            subtitle="Finished files verified and assembled on disk"
            items={filteredDownloads.filter((d) => d.status === 'completed')}
            density={snapshot.settings.density}
            emptyTitle="No completed downloads yet"
            emptySubtitle="Finished downloads with SHA-256 verification appear here."
            onOpenAddModal={() => setAddModalOpen(true)}
            onSelectDownload={(item) => setSelectedDownloadId(item.id)}
            onPause={(id) => api.pauseDownload(id).then(() => {})}
            onResume={(id) => api.resumeDownload(id).then(() => {})}
            onCancel={(id) => api.cancelDownload(id).then(() => {})}
            onRestart={(id) => api.restartDownload(id).then(() => {})}
            onRemoveRequest={handleRemoveDownloadRequest}
            onBulkAction={(ids, action) => api.bulkDownloads(ids, action).then(() => {})}
            onSetSpeedLimit={handleSetItemSpeedLimit}
            onBatchRename={handleBatchRename}
            onQuickAddUrl={(url) => handleQuickAdd(url)}
            onRevealFolder={handleRevealFolder}
            onCopy={handleCopyText}
            onPreview={(item) => setPreviewDownloadId(item.id)}
          />
        );

      case 'paused':
        return (
          <DownloadsTableView
            title="Paused"
            subtitle="Suspended downloads preserving byte-range progress for exact resumption"
            items={filteredDownloads.filter((d) => d.status === 'paused')}
            density={snapshot.settings.density}
            emptyTitle="No paused downloads"
            emptySubtitle="Pause any active download to keep its segment offsets saved in SQLite."
            onOpenAddModal={() => setAddModalOpen(true)}
            onSelectDownload={(item) => setSelectedDownloadId(item.id)}
            onPause={(id) => api.pauseDownload(id).then(() => {})}
            onResume={(id) => api.resumeDownload(id).then(() => {})}
            onCancel={(id) => api.cancelDownload(id).then(() => {})}
            onRestart={(id) => api.restartDownload(id).then(() => {})}
            onRemoveRequest={handleRemoveDownloadRequest}
            onBulkAction={(ids, action) => api.bulkDownloads(ids, action).then(() => {})}
            onSetSpeedLimit={handleSetItemSpeedLimit}
            onBatchRename={handleBatchRename}
            onQuickAddUrl={(url) => handleQuickAdd(url)}
            onRevealFolder={handleRevealFolder}
            onCopy={handleCopyText}
            onPreview={(item) => setPreviewDownloadId(item.id)}
          />
        );

      case 'failed':
        return (
          <DownloadsTableView
            title="Failed"
            subtitle="Interrupted, cancelled, or checksum-mismatched downloads"
            items={filteredDownloads.filter((d) => d.status === 'failed' || d.status === 'cancelled')}
            density={snapshot.settings.density}
            emptyTitle="No failed downloads"
            emptySubtitle="Downloads that encounter errors after automatic retries will be listed here."
            onOpenAddModal={() => setAddModalOpen(true)}
            onSelectDownload={(item) => setSelectedDownloadId(item.id)}
            onPause={(id) => api.pauseDownload(id).then(() => {})}
            onResume={(id) => api.resumeDownload(id).then(() => {})}
            onCancel={(id) => api.cancelDownload(id).then(() => {})}
            onRestart={(id) => api.restartDownload(id).then(() => {})}
            onRemoveRequest={handleRemoveDownloadRequest}
            onBulkAction={(ids, action) => api.bulkDownloads(ids, action).then(() => {})}
            onSetSpeedLimit={handleSetItemSpeedLimit}
            onBatchRename={handleBatchRename}
            onQuickAddUrl={(url) => handleQuickAdd(url)}
            onRevealFolder={handleRevealFolder}
            onCopy={handleCopyText}
            onPreview={(item) => setPreviewDownloadId(item.id)}
          />
        );

      case 'queue':
        return (
          <DownloadsTableView
            title="Download Queue"
            subtitle={`Queued transfers respecting max ${snapshot.settings.maxSimultaneousDownloads} simultaneous downloads`}
            items={filteredDownloads.filter((d) => d.status === 'queued' || d.status === 'scheduled' || d.status === 'paused')}
            density={snapshot.settings.density}
            defaultQueueOrder
            emptyTitle="Queue is empty"
            emptySubtitle="Downloads waiting for concurrency slots appear here in priority order."
            onOpenAddModal={() => {
              setModalInitialUrl(undefined);
              setAddModalOpen(true);
            }}
            onSelectDownload={(item) => setSelectedDownloadId(item.id)}
            onPause={(id) => api.pauseDownload(id).then(() => {})}
            onResume={(id) => api.resumeDownload(id).then(() => {})}
            onCancel={(id) => api.cancelDownload(id).then(() => {})}
            onRestart={(id) => api.restartDownload(id).then(() => {})}
            onRemoveRequest={handleRemoveDownloadRequest}
            onBulkAction={(ids, action) => api.bulkDownloads(ids, action).then(() => {})}
            onReorderQueue={(id, dir) => api.reorderDownload(id, dir).then(() => {})}
            onSetSpeedLimit={handleSetItemSpeedLimit}
            onBatchRename={handleBatchRename}
            onQuickAddUrl={(url) => handleQuickAdd(url)}
            onRevealFolder={handleRevealFolder}
            onCopy={handleCopyText}
            onPreview={(item) => setPreviewDownloadId(item.id)}
          />
        );

      case 'torrents':
        return (
          <TorrentsView
            title="Torrents"
            torrents={filteredTorrents}
            globalSpeedHistory={snapshot.speedHistory}
            engineNote={snapshot.runtime.torrentEngineNote}
            dhtNodes={snapshot.runtime.dhtNodes}
            defaultTorrentDir={snapshot.settings.defaultTorrentDir}
            askSaveLocation={snapshot.settings.askSaveLocation}
            onToggleAskSaveLocation={(val) => void handleUpdateSettings({ askSaveLocation: val })}
            onAddMagnet={async (uri, saveDir) => {
              if (saveDir) {
                await api.addMagnet(uri, { saveDir });
                notify('Magnet link parsed and added.', 'success');
                return;
              }
              if (snapshot.settings.askSaveLocation) {
                setPendingSaveTarget({ kind: 'magnet', magnetUri: uri });
                return;
              }
              await api.addMagnet(uri);
              notify('Magnet link parsed and added.', 'success');
            }}
            onUploadTorrent={handleUploadTorrent}
            onCreateTorrent={async (payload) => {
              const res = await api.createTorrent(payload);
              notify(`Created & seeding ${res.torrent.name}`, 'success');
            }}
            onPause={(id) => api.pauseTorrent(id).then(() => {})}
            onResume={(id) => api.resumeTorrent(id).then(() => {})}
            onAnnounce={(id) => api.announceTorrent(id).then(() => notify('Re-announcing trackers & DHT…', 'info'))}
            onRecheck={(id) => api.recheckTorrent(id).then(() => notify('Verified torrent pieces on disk.', 'success'))}
            onSetSpeedLimit={(id, downKbps, upKbps) =>
              api.setTorrentSpeedLimit(id, downKbps, upKbps).then(() => notify('Torrent speed limits updated.', 'success'))
            }
            onSetSequential={(id, seq) => api.setTorrentSequential(id, seq).then(() => {})}
            onSetSeedingLimits={(id, ratio, mins) => api.setTorrentSeeding(id, ratio, mins).then(() => notify('Seeding policy updated.', 'success'))}
            onSetFilePriority={(id, fileIndex, p: FilePriority) => api.setTorrentFilePriority(id, fileIndex, p).then(() => {})}
            onAddTracker={(id, url) => api.addTorrentTracker(id, url).then(() => notify('Tracker added.', 'success'))}
            onRemove={handleRemoveTorrentRequest}
            initialSelectedId={selectedTorrentId}
            onCopy={handleCopyText}
          />
        );

      case 'seeding':
        return (
          <TorrentsView
            title="Seeding"
            torrents={filteredTorrents.filter((t) => t.status === 'seeding')}
            globalSpeedHistory={snapshot.speedHistory}
            engineNote={snapshot.runtime.torrentEngineNote}
            dhtNodes={snapshot.runtime.dhtNodes}
            defaultTorrentDir={snapshot.settings.defaultTorrentDir}
            askSaveLocation={snapshot.settings.askSaveLocation}
            onToggleAskSaveLocation={(val) => void handleUpdateSettings({ askSaveLocation: val })}
            onAddMagnet={async (uri, saveDir) => {
              if (saveDir) {
                await api.addMagnet(uri, { saveDir });
                notify('Magnet link parsed and added.', 'success');
                return;
              }
              if (snapshot.settings.askSaveLocation) {
                setPendingSaveTarget({ kind: 'magnet', magnetUri: uri });
                return;
              }
              await api.addMagnet(uri);
              notify('Magnet link parsed and added.', 'success');
            }}
            onUploadTorrent={handleUploadTorrent}
            onCreateTorrent={async (payload) => {
              const res = await api.createTorrent(payload);
              notify(`Created & seeding ${res.torrent.name}`, 'success');
            }}
            onPause={(id) => api.pauseTorrent(id).then(() => {})}
            onResume={(id) => api.resumeTorrent(id).then(() => {})}
            onAnnounce={(id) => api.announceTorrent(id).then(() => {})}
            onRecheck={(id) => api.recheckTorrent(id).then(() => notify('Verified torrent pieces on disk.', 'success'))}
            onSetSpeedLimit={(id, downKbps, upKbps) =>
              api.setTorrentSpeedLimit(id, downKbps, upKbps).then(() => notify('Torrent speed limits updated.', 'success'))
            }
            onSetSequential={(id, seq) => api.setTorrentSequential(id, seq).then(() => {})}
            onSetSeedingLimits={(id, ratio, mins) => api.setTorrentSeeding(id, ratio, mins).then(() => {})}
            onSetFilePriority={(id, fileIndex, p: FilePriority) => api.setTorrentFilePriority(id, fileIndex, p).then(() => {})}
            onAddTracker={(id, url) => api.addTorrentTracker(id, url).then(() => {})}
            onRemove={handleRemoveTorrentRequest}
            onCopy={handleCopyText}
          />
        );

      case 'scheduled':
        return (
          <SchedulerView
            schedules={snapshot.schedules}
            scheduledDownloads={snapshot.downloads.filter((d) => d.status === 'scheduled')}
            onSaveRule={handleSaveSchedule}
            onDeleteRule={(id) => api.deleteSchedule(id).then(() => notify('Schedule rule deleted.', 'info'))}
            onStartDownloadNow={(id) => api.resumeDownload(id).then(() => notify('Download started immediately.', 'info'))}
          />
        );

      case 'rules':
        return (
          <AutoRulesView
            rules={snapshot.autoRules ?? []}
            onSaveRule={async (rule) => {
              await api.saveAutoRule(rule);
              await refreshSnapshot();
            }}
            onDeleteRule={async (id) => {
              await api.deleteAutoRule(id);
              notify('Auto-rule deleted.', 'info');
              await refreshSnapshot();
            }}
            onTestRule={(url, filename) => api.testAutoRule(url, filename)}
            onNotify={notify}
          />
        );

      case 'rss':
        return (
          <RssFeedsView
            feeds={snapshot.rssFeeds ?? []}
            onSaveFeed={async (feed) => {
              await api.saveRssFeed(feed);
              await refreshSnapshot();
            }}
            onDeleteFeed={async (id) => {
              await api.deleteRssFeed(id);
              notify('RSS feed removed.', 'info');
              await refreshSnapshot();
            }}
            onCheckFeed={async (id) => {
              const res = await api.checkRssFeed(id);
              await refreshSnapshot();
              return res;
            }}
            onCheckAll={async () => {
              const res = await api.checkAllRssFeeds();
              await refreshSnapshot();
              return res;
            }}
            onLoadItems={(feedId) => api.listRssItems(feedId)}
            onQueueUrl={async (url) => {
              await handleQuickAdd(url);
            }}
            onNotify={notify}
          />
        );

      case 'converter':
        return (
          <ConverterQueueView
            jobs={snapshot.conversionJobs ?? []}
            downloads={snapshot.downloads}
            onEnqueue={async (payload) => {
              await api.enqueueConversion(payload);
              await refreshSnapshot();
            }}
            onCancel={async (id) => {
              await api.cancelConversion(id);
              await refreshSnapshot();
            }}
            onRetry={async (id) => {
              await api.retryConversion(id);
              await refreshSnapshot();
            }}
            onDelete={async (id) => {
              await api.deleteConversion(id);
              await refreshSnapshot();
            }}
            onClearCompleted={async () => {
              await api.clearCompletedConversions();
              await refreshSnapshot();
            }}
            onNotify={notify}
          />
        );

      case 'analytics':
        return (
          <AnalyticsView
            initialSummary={snapshot.analyticsSummary}
            onFetchAnalytics={(days) => api.getAnalytics(days)}
            getExportUrl={(days) => api.getAnalyticsExportUrl(days)}
          />
        );

      case 'categories':
        return (
          <CategoriesView
            downloads={snapshot.downloads}
            torrents={snapshot.torrents}
            baseDir={snapshot.settings.defaultDownloadDir}
            categoryFoldersEnabled={snapshot.settings.categoryFoldersEnabled}
            categoryFolderMap={snapshot.settings.categoryFolderMap}
            onUpdateCategoryFolder={async (cat, dir) => {
              const nextMap = { ...(snapshot.settings.categoryFolderMap ?? {}) };
              if (dir && dir.trim()) {
                nextMap[cat] = dir.trim();
              } else {
                delete nextMap[cat];
              }
              await handleUpdateSettings({ categoryFolderMap: nextMap });
              notify(
                dir && dir.trim() ? `${cat} folder routed to ${dir.trim()}` : `${cat} reset to default folder rule.`,
                'success',
              );
            }}
            onSelectCategory={(cat) => {
              if (cat === 'Torrents') {
                setCategoryFilter(null);
                setActiveNav('torrents');
              } else {
                setCategoryFilter(cat);
                setActiveNav('all');
              }
            }}
          />
        );

      case 'history':
        return (
          <HistoryView
            entries={filteredHistory}
            onClearHistory={handleClearHistory}
            onDeleteEntry={handleDeleteHistoryEntry}
            onRedownload={handleRedownloadHistory}
            onCopy={handleCopyText}
          />
        );

      case 'settings':
        return (
          <SettingsView
            settings={snapshot.settings}
            runtime={snapshot.runtime}
            sitePresets={snapshot.sitePresets}
            backupCounts={{
              autoRules: (snapshot.autoRules ?? []).length,
              rssFeeds: (snapshot.rssFeeds ?? []).length,
              schedules: snapshot.schedules.length,
              sitePresets: snapshot.sitePresets.length,
            }}
            onUpdate={handleUpdateSettings}
            onCleanupTemp={async () => {
              const res = await api.cleanupTemp();
              notify(`Removed ${res.removedFolders} orphaned temporary folder(s).`, 'success');
            }}
            onSaveSitePreset={async (preset) => {
              await api.saveSitePreset(preset);
            }}
            onDeleteSitePreset={async (id) => {
              await api.deleteSitePreset(id);
            }}
            onRestored={refreshSnapshot}
            onNotify={notify}
          />
        );
    }
  };

  return (
    <div
      className="h-screen w-screen flex flex-col overflow-hidden bg-[var(--bg-main)] text-[var(--text-main)]"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        const file = e.dataTransfer.files?.[0];
        if (file && file.name.toLowerCase().endsWith('.torrent')) {
          e.preventDefault();
          void handleUploadTorrent(file).catch((err) =>
            notify(err instanceof Error ? err.message : 'Failed to parse .torrent file.', 'error'),
          );
        }
      }}
    >
      <TitleBar
        appVersion={snapshot.runtime.appVersion}
        searchQuery={searchQuery}
        onSearchChange={setSearchQuery}
        searchInputRef={searchInputRef}
        totalDownBps={snapshot.stats.totalDownloadBps}
        totalUpBps={snapshot.stats.totalUploadBps}
        speedLimitKbps={snapshot.settings.globalDownloadLimitKbps}
        miniOverlayOpen={miniOverlayOpen}
        onToggleMiniOverlay={() => void handleToggleMiniOverlay()}
        onToggleSpeedLimit={() => void handleToggleSpeedLimit()}
        onSetSpeedLimit={(kbps) =>
          void handleUpdateSettings({ globalDownloadLimitKbps: kbps }).then(() =>
            notify(
              kbps > 0 ? `Bandwidth profile set to ${kbps >= 1024 ? `${kbps / 1024} MB/s` : `${kbps} KB/s`}.` : 'Bandwidth limit removed (Unlimited).',
              'info',
            ),
          )
        }
        onOpenAddModal={() => setAddModalOpen(true)}
        onOpenCommandPalette={() => setCommandPaletteOpen(true)}
        onOpenShortcuts={() => setShortcutsOpen(true)}
        onToggleMobileNav={() => setMobileNavOpen((v) => !v)}
        onNotifyPreviewWindowAction={(msg) => notify(msg, 'info')}
      />

      <div className="flex-1 flex min-h-0 overflow-hidden">
        <Sidebar
          active={activeNav}
          onSelect={(sec) => {
            setCategoryFilter(null);
            setActiveNav(sec);
          }}
          counts={sidebarCounts}
          lowResourceMode={snapshot.settings.lowResourceMode}
          onToggleLowResource={() =>
            void handleUpdateSettings({ lowResourceMode: !snapshot.settings.lowResourceMode }).then(() =>
              notify(
                snapshot.settings.lowResourceMode ? 'Low Resource Mode disabled.' : 'Low Resource Mode enabled.',
                'info',
              ),
            )
          }
          mobileOpen={mobileNavOpen}
          onCloseMobile={() => setMobileNavOpen(false)}
        />

        <main className="flex-1 min-w-0 h-full overflow-y-auto px-3.5 sm:px-5 py-4 sm:py-5 bg-[var(--bg-main)]">
          {!diskWarningDismissed &&
            snapshot.storage.available &&
            snapshot.storage.totalBytes > 0 &&
            (snapshot.storage.freeBytes < 5 * 1024 * 1024 * 1024 ||
              snapshot.storage.freeBytes / snapshot.storage.totalBytes < 0.08) && (
              <div className="mb-4 rounded-xl bg-[var(--warning)]/10 border border-[var(--warning)]/40 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs">
                <div className="text-[var(--text-main)]">
                  <span className="font-semibold text-[var(--warning)]">Low disk space: </span>
                  <span>
                    Only <span className="font-mono-tabular font-semibold">{formatBytes(snapshot.storage.freeBytes)}</span> free on{' '}
                    <span className="font-mono-tabular text-[var(--text-secondary)]">{snapshot.storage.downloadDir}</span>.
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      void api
                        .cleanupTemp()
                        .then((res) => notify(`Removed ${res.removedFolders} orphaned temporary folder(s).`, 'success'))
                    }
                    className="vk-btn h-7 px-2.5 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] text-[var(--text-main)] font-medium hover:bg-[var(--bg-hover)]"
                  >
                    Clean Temp
                  </button>
                  <button
                    type="button"
                    onClick={() => setDiskWarningDismissed(true)}
                    className="vk-btn h-7 px-2 rounded-md text-[var(--text-muted)] hover:text-[var(--text-main)]"
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            )}
          {queueCompleteCountdown !== null && (
            <div className="mb-4 rounded-xl bg-[var(--warning)]/10 border border-[var(--warning)]/40 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs shadow-sm">
              <div className="text-[var(--text-main)]">
                <span className="font-semibold text-[var(--warning)]">Queue finished: </span>
                <span>
                  Running <span className="font-semibold capitalize">{snapshot.settings.onQueueCompleteAction}</span> in{' '}
                  <span className="font-mono-tabular font-semibold">{queueCompleteCountdown}s</span>…
                </span>
              </div>
              <button
                type="button"
                onClick={() => setQueueCompleteCountdown(null)}
                className="vk-btn h-7 px-3 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] text-[var(--text-main)] font-medium hover:bg-[var(--bg-hover)]"
              >
                Cancel Action
              </button>
            </div>
          )}
          {clipboardOffer && (
            <div className="mb-4 rounded-xl bg-[var(--bg-card)] border border-[var(--accent)]/50 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs shadow-sm">
              <div className="min-w-0 flex-1">
                <span className="font-semibold text-[var(--accent)]">
                  {clipboardOffer.kind === 'playlist'
                    ? 'YouTube playlist detected: '
                    : clipboardOffer.kind === 'youtube'
                    ? 'YouTube link detected: '
                    : 'Clipboard link detected: '}
                </span>
                <span className="font-medium text-[var(--text-main)]">{clipboardOffer.label}</span>
                <div className="text-[11px] font-mono-tabular text-[var(--text-muted)] truncate">{clipboardOffer.url}</div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {clipboardOffer.kind === 'playlist' ? (
                  <button
                    type="button"
                    onClick={() => {
                      setModalInitialUrl(clipboardOffer.url);
                      setClipboardOffer(null);
                      setAddModalOpen(true);
                    }}
                    className="vk-btn h-7 px-3 rounded-md bg-[var(--accent)] text-[var(--accent-contrast)] font-semibold hover:brightness-110"
                  >
                    Import Playlist…
                  </button>
                ) : clipboardOffer.kind === 'youtube' ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        const target = clipboardOffer.url;
                        setClipboardOffer(null);
                        void handleQuickAdd(target, { youtubeFormat: 'mp4', youtubeQuality: 'best' });
                      }}
                      className="vk-btn h-7 px-3 rounded-md bg-[var(--accent)] text-[var(--accent-contrast)] font-semibold hover:brightness-110"
                    >
                      Download MP4
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const target = clipboardOffer.url;
                        setClipboardOffer(null);
                        void handleQuickAdd(target, { youtubeFormat: 'mp3', youtubeQuality: '320kbps' });
                      }}
                      className="vk-btn h-7 px-3 rounded-md bg-[var(--bg-secondary)] border border-[var(--accent)]/50 text-[var(--accent)] font-semibold hover:bg-[var(--accent-soft)]"
                    >
                      Download MP3
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setModalInitialUrl(clipboardOffer.url);
                        setClipboardOffer(null);
                        setAddModalOpen(true);
                      }}
                      className="vk-btn h-7 px-2.5 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] text-[var(--text-main)] hover:bg-[var(--bg-hover)]"
                    >
                      Configure…
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        const target = clipboardOffer.url;
                        setClipboardOffer(null);
                        void handleQuickAdd(target);
                      }}
                      className="vk-btn h-7 px-3 rounded-md bg-[var(--accent)] text-[var(--accent-contrast)] font-semibold hover:brightness-110"
                    >
                      Download Now
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setModalInitialUrl(clipboardOffer.url);
                        setClipboardOffer(null);
                        setAddModalOpen(true);
                      }}
                      className="vk-btn h-7 px-2.5 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] text-[var(--text-main)] hover:bg-[var(--bg-hover)]"
                    >
                      Configure…
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => setClipboardOffer(null)}
                  className="vk-btn h-7 px-2 rounded-md text-[var(--text-muted)] hover:text-[var(--text-main)]"
                >
                  Dismiss
                </button>
              </div>
            </div>
          )}
          <Suspense
            fallback={
              <div className="py-12 text-center text-xs text-[var(--text-secondary)]">
                Loading view…
              </div>
            }
          >
            {renderMainContent()}
          </Suspense>
        </main>
      </div>

      <Suspense fallback={null}>
        {selectedDownload && (
          <DownloadDetailDrawer
            item={selectedDownload}
            onClose={() => setSelectedDownloadId(null)}
            onPause={(id) => api.pauseDownload(id).then(() => {})}
            onResume={(id) => api.resumeDownload(id).then(() => {})}
            onRestart={(id) => api.restartDownload(id).then(() => {})}
            onSetSpeedLimit={(id, kbps) =>
              api.setDownloadSpeedLimit(id, kbps).then(() =>
                notify(kbps > 0 ? `Per-item speed cap set to ${kbps} KB/s.` : 'Per-item speed cap removed.', 'info'),
              )
            }
            onExtractArchive={(id) =>
              api
                .extractDownloadArchive(id)
                .then((res) =>
                  notify(`Extracted ${res.extractedFiles} file(s) to ${res.targetDir}`, 'success'),
                )
                .catch((err) =>
                  notify(err instanceof Error ? err.message : 'Archive extraction failed.', 'error'),
                )
            }
            onConvert={(id, format, bitrateKbps) =>
              api
                .convertDownloadMedia(id, { format, bitrateKbps })
                .then((res) =>
                  notify(`Converting to ${res.outputFilename}…`, 'info'),
                )
                .catch((err) =>
                  notify(err instanceof Error ? err.message : 'Conversion failed to start.', 'error'),
                )
            }
            onQueueConvert={(id, format, bitrateKbps) =>
              api
                .enqueueConversion({ sourceDownloadId: id, format, bitrateKbps })
                .then(() => {
                  notify(`Added to Media Converter Queue (${format.toUpperCase()}).`, 'success');
                  setSelectedDownloadId(null);
                  setActiveNav('converter');
                })
                .catch((err) =>
                  notify(err instanceof Error ? err.message : 'Could not queue conversion.', 'error'),
                )
            }
            onRevealFolder={handleRevealFolder}
            onCopy={handleCopyText}
            onPreview={(item) => setPreviewDownloadId(item.id)}
          />
        )}

        {previewDownload && (
          <FilePreviewModal
            item={previewDownload}
            onClose={() => setPreviewDownloadId(null)}
            onCopy={handleCopyText}
          />
        )}

        {addModalOpen && (
          <AddDownloadModal
            open={addModalOpen}
            initialUrl={modalInitialUrl}
            defaultConnections={snapshot.settings.defaultConnectionsPerDownload}
            defaultDownloadDir={snapshot.settings.defaultDownloadDir}
            defaultTorrentDir={snapshot.settings.defaultTorrentDir}
            categoryFoldersEnabled={snapshot.settings.categoryFoldersEnabled}
            categoryFolderMap={snapshot.settings.categoryFolderMap}
            sitePresets={snapshot.sitePresets}
            onClose={() => {
              setAddModalOpen(false);
              setModalInitialUrl(undefined);
            }}
            onAddDirect={async (payload) => {
              const item = await api.addDownload(payload);
              notify(payload.startImmediately ? `Started: ${item.filename}` : `Scheduled: ${item.filename}`, 'success');
            }}
            onAddBatch={async (payload) => {
              const res = await api.addBatchDownloads(payload);
              notify(`Queued ${res.addedCount} download(s) from batch.`, 'success');
            }}
            onAddMagnet={async (uri, sequential, saveDir) => {
              await api.addMagnet(uri, { sequential, saveDir });
              notify('Magnet link added to Torrents.', 'success');
              setActiveNav('torrents');
            }}
            onUploadTorrent={handleUploadTorrent}
          />
        )}

        {pendingSaveTarget && (
          <SaveLocationModal
            open={Boolean(pendingSaveTarget)}
            target={pendingSaveTarget}
            settings={snapshot.settings}
            onCancel={() => setPendingSaveTarget(null)}
            onConfirmDirect={async (payload, dontAskAgain) => {
              const added = await api.addDownload(payload);
              if (dontAskAgain) {
                await handleUpdateSettings({
                  askSaveLocation: false,
                  defaultDownloadDir: payload.destinationDir,
                  categoryFoldersEnabled: false,
                });
              }
              setPendingSaveTarget(null);
              notify(`Started: ${added.filename}`, 'success');
            }}
            onConfirmMagnet={async (payload, dontAskAgain) => {
              await api.addMagnet(payload.magnetUri, {
                sequential: payload.sequential,
                saveDir: payload.saveDir,
              });
              if (dontAskAgain) {
                await handleUpdateSettings({
                  askSaveLocation: false,
                  defaultTorrentDir: payload.saveDir,
                });
              }
              setPendingSaveTarget(null);
              notify('Magnet link added to Torrents.', 'success');
              setActiveNav('torrents');
            }}
            onConfirmTorrentFile={async (payload, dontAskAgain) => {
              const added = await api.uploadTorrent(payload.contentBase64, {
                sequential: payload.sequential,
                saveDir: payload.saveDir,
              });
              if (dontAskAgain) {
                await handleUpdateSettings({
                  askSaveLocation: false,
                  defaultTorrentDir: payload.saveDir,
                });
              }
              setPendingSaveTarget(null);
              notify(`Parsed torrent: ${added.name}`, 'success');
              setActiveNav('torrents');
            }}
          />
        )}
        {commandPaletteOpen && (
          <CommandPalette
            open={commandPaletteOpen}
            downloads={snapshot.downloads}
            torrents={snapshot.torrents}
            speedLimitKbps={snapshot.settings.globalDownloadLimitKbps}
            lowResourceMode={snapshot.settings.lowResourceMode}
            miniOverlayOpen={miniOverlayOpen}
            onClose={() => setCommandPaletteOpen(false)}
            onNavigate={(sec) => {
              setCategoryFilter(null);
              setActiveNav(sec);
            }}
            onOpenAddModal={() => {
              setModalInitialUrl(undefined);
              setAddModalOpen(true);
            }}
            onSelectDownload={(item) => setSelectedDownloadId(item.id)}
            onSelectTorrent={(torrent) => {
              setSelectedTorrentId(torrent.id);
              setActiveNav('torrents');
            }}
            onPauseAll={() => void api.pauseAll().then(() => notify('Paused all active transfers.', 'info'))}
            onResumeAll={() => void api.resumeAll().then(() => notify('Resumed queued & paused transfers.', 'info'))}
            onToggleSpeedLimit={() => void handleToggleSpeedLimit()}
            onToggleMiniOverlay={() => void handleToggleMiniOverlay()}
            onToggleLowResource={() =>
              void handleUpdateSettings({ lowResourceMode: !snapshot.settings.lowResourceMode }).then(() =>
                notify(
                  snapshot.settings.lowResourceMode ? 'Low Resource Mode disabled.' : 'Low Resource Mode enabled.',
                  'info',
                ),
              )
            }
            onCheckAllRss={() =>
              void api
                .checkAllRssFeeds()
                .then((res) => {
                  notify(
                    `Checked ${res.checked} feed${res.checked === 1 ? '' : 's'} — ${res.matched} new match${res.matched === 1 ? '' : 'es'}.`,
                    'info',
                  );
                  return refreshSnapshot();
                })
                .catch((err) => notify(err instanceof Error ? err.message : 'RSS check failed.', 'error'))
            }
            onExportBackup={() => void handleExportBackup()}
            onCleanupTemp={() =>
              void api
                .cleanupTemp()
                .then((res) => notify(`Removed ${res.removedFolders} orphaned temporary folder(s).`, 'success'))
                .catch((err) => notify(err instanceof Error ? err.message : 'Temp cleanup failed.', 'error'))
            }
            onOpenShortcuts={() => setShortcutsOpen(true)}
          />
        )}
        {shortcutsOpen && (
          <ShortcutsModal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
        )}
      </Suspense>

      {miniOverlayOpen && !isNativeDesktop() && (
        <MiniSpeedOverlay
          snapshot={snapshot}
          isElectronMini={false}
          onPauseAll={() => void api.pauseAll().then(() => notify('Paused all active transfers.', 'info'))}
          onResumeAll={() => void api.resumeAll().then(() => notify('Resumed queued & paused transfers.', 'info'))}
          onRestoreFull={() => setMiniOverlayOpen(false)}
          onCloseOverlay={() => setMiniOverlayOpen(false)}
        />
      )}

      <ConfirmDialog
        open={confirmState.open}
        title={confirmState.title}
        description={confirmState.description}
        confirmLabel={confirmState.confirmLabel}
        showDeleteFileOption={confirmState.showDeleteFileOption}
        onCancel={() => setConfirmState((s) => ({ ...s, open: false }))}
        onConfirm={confirmState.onConfirm}
      />

      <ToastContainer
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
      />
    </div>
  );
}

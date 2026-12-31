import { memo, useEffect, useState, type RefObject } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Command,
  Gauge,
  Keyboard,
  Menu,
  Minus,
  Package,
  PictureInPicture2,
  Plus,
  Search,
  Square,
  Copy,
  X,
} from 'lucide-react';
import { formatSpeed } from '../shared/utils';
import {
  desktopClose,
  desktopMaximizeOrRestore,
  desktopMinimize,
  getAppIconSrc,
  isNativeDesktop,
} from '../lib/desktop';
import { downloadBuildKitZip } from '../lib/api';

interface TitleBarProps {
  appVersion: string;
  searchQuery: string;
  onSearchChange: (val: string) => void;
  searchInputRef?: RefObject<HTMLInputElement | null>;
  totalDownBps: number;
  totalUpBps: number;
  speedLimitKbps: number;
  onToggleSpeedLimit: () => void;
  onSetSpeedLimit?: (kbps: number) => void;
  onOpenAddModal: () => void;
  onOpenCommandPalette?: () => void;
  onOpenShortcuts?: () => void;
  onToggleMobileNav: () => void;
  miniOverlayOpen: boolean;
  onToggleMiniOverlay: () => void;
  onNotifyPreviewWindowAction: (action: string) => void;
}

export const TitleBar = memo(function TitleBar({
  appVersion,
  searchQuery,
  onSearchChange,
  searchInputRef,
  totalDownBps,
  totalUpBps,
  speedLimitKbps,
  onToggleSpeedLimit,
  onSetSpeedLimit,
  onOpenAddModal,
  onOpenCommandPalette,
  onOpenShortcuts,
  onToggleMobileNav,
  miniOverlayOpen,
  onToggleMiniOverlay,
  onNotifyPreviewWindowAction,
}: TitleBarProps) {
  const [maximized, setMaximized] = useState(false);
  const [downloadingKit, setDownloadingKit] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState(0);
  const [speedMenuOpen, setSpeedMenuOpen] = useState(false);
  const native = isNativeDesktop();

  const speedProfiles = [
    { label: 'Unlimited', desc: 'Full line speed', kbps: 0 },
    { label: '512 KB/s', desc: 'Light browsing', kbps: 512 },
    { label: '1 MB/s', desc: 'Work / calls', kbps: 1024 },
    { label: '2 MB/s', desc: 'Balanced', kbps: 2048 },
    { label: '5 MB/s', desc: 'Streaming friendly', kbps: 5120 },
    { label: '10 MB/s', desc: 'Fast capped', kbps: 10240 },
  ];

  const handleDownloadBuildKit = async () => {
    if (downloadingKit) return;
    setDownloadingKit(true);
    setDownloadProgress(0);
    try {
      const res = await downloadBuildKitZip((pct) => setDownloadProgress(pct));
      onNotifyPreviewWindowAction(`Downloaded ${res.fileName} (${(res.size / (1024 * 1024)).toFixed(1)} MB).`);
    } catch (err) {
      onNotifyPreviewWindowAction(err instanceof Error ? err.message : 'Download failed.');
    } finally {
      setDownloadingKit(false);
    }
  };

  useEffect(() => {
    if (!window.vektorDesktop) return;
    void window.vektorDesktop.isMaximized().then(setMaximized);
    return window.vektorDesktop.onWindowStateChange((st) => setMaximized(st.maximized));
  }, []);

  const handleMinimize = () => {
    if (native) void desktopMinimize();
    else onNotifyPreviewWindowAction('Minimize runs natively in the Windows desktop app.');
  };

  const handleMaxRestore = async () => {
    const next = await desktopMaximizeOrRestore();
    setMaximized(next);
  };

  const handleClose = () => {
    if (native) void desktopClose();
    else onNotifyPreviewWindowAction('Close-to-tray runs natively in the Windows desktop app.');
  };

  return (
    <header
      className="h-11 shrink-0 flex items-center justify-between gap-2.5 lg:gap-3.5 border-b border-[var(--border-subtle)] bg-[var(--bg-titlebar)] select-none app-drag px-2.5"
      aria-label="Window title bar"
    >
      {/* Left: Brand Identity */}
      <div className="flex items-center gap-2 min-w-0 shrink-0 app-no-drag">
        <button
          type="button"
          onClick={onToggleMobileNav}
          className="lg:hidden vk-btn p-1.5 rounded-md text-[var(--text-secondary)] hover:text-[var(--text-main)] hover:bg-[var(--bg-hover)]"
          aria-label="Toggle navigation menu"
        >
          <Menu className="w-4 h-4" />
        </button>
        <img
          src={getAppIconSrc()}
          alt="RJSP Download Manager"
          className="w-6 h-6 rounded-md object-contain shrink-0"
          draggable={false}
        />
        <div className="flex items-center gap-1.5 whitespace-nowrap shrink-0">
          <span className="text-[0.8125rem] font-semibold tracking-tight text-[var(--text-main)]">
            RJSP
          </span>
          <span className="hidden md:inline text-[0.6875rem] font-medium text-[var(--text-secondary)]">
            Download Manager
          </span>
        </div>
      </div>

      {/* Center: Global Search + Command Palette Trigger */}
      <div className="flex-1 min-w-[9.5rem] max-w-md hidden sm:flex items-center gap-1.5 app-no-drag">
        <div className="relative flex-1 min-w-0">
          <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            ref={searchInputRef}
            id="global-search-input"
            type="search"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Filter downloads, torrents, or history… (/)"
            aria-label="Search downloads and torrents"
            className="w-full h-7 pl-8 pr-2.5 rounded-md bg-[var(--bg-secondary)] border border-[var(--border-subtle)] text-xs text-[var(--text-main)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent)] transition-colors"
          />
        </div>
        {onOpenCommandPalette && (
          <button
            type="button"
            onClick={onOpenCommandPalette}
            title="Open Command Palette (Ctrl+K)"
            aria-label="Open Command Palette"
            className="vk-btn h-7 px-2 rounded-md bg-[var(--bg-secondary)] border border-[var(--border-subtle)] hover:border-[var(--border)] hover:bg-[var(--bg-hover)] text-[0.6875rem] text-[var(--text-secondary)] hover:text-[var(--text-main)] flex items-center gap-1 shrink-0"
          >
            <Command className="w-3 h-3 text-[var(--accent)]" />
            <span className="hidden xl:inline font-mono-tabular text-[0.625rem]">Ctrl+K</span>
          </button>
        )}
      </div>

      {/* Right: Transfer Readout + Primary Action + Window Controls */}
      <div className="flex items-center gap-1.5 shrink-0 app-no-drag">
        <div className="hidden xl:flex items-center gap-2.5 pr-1.5 text-[0.6875rem] font-mono-tabular text-[var(--text-secondary)]">
          <span className="flex items-center gap-1 whitespace-nowrap" title="Total download speed">
            <ArrowDown className="w-3 h-3 text-[var(--accent)]" />
            <span className="text-[var(--text-main)]">{formatSpeed(totalDownBps)}</span>
          </span>
          <span className="flex items-center gap-1 whitespace-nowrap" title="Total upload speed">
            <ArrowUp className="w-3 h-3 text-[var(--success)]" />
            <span>{formatSpeed(totalUpBps)}</span>
          </span>
        </div>

        <div className="relative shrink-0">
          <button
            type="button"
            onClick={() => {
              if (onSetSpeedLimit) setSpeedMenuOpen((v) => !v);
              else onToggleSpeedLimit();
            }}
            title={speedLimitKbps > 0 ? `Speed limit active (${speedLimitKbps} KB/s). Click to choose profile.` : 'Choose a saved bandwidth profile'}
            aria-label="Bandwidth speed profile"
            aria-expanded={onSetSpeedLimit ? speedMenuOpen : undefined}
            className={`vk-btn h-7 px-2 rounded-md flex items-center gap-1.5 text-[11px] font-medium whitespace-nowrap shrink-0 border ${
              speedLimitKbps > 0
                ? 'bg-[var(--accent-soft)] border-[var(--accent)]/40 text-[var(--accent)]'
                : 'bg-transparent border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-main)]'
            }`}
          >
            <Gauge className="w-3.5 h-3.5" />
            <span className="hidden xl:inline font-mono-tabular">
              {speedLimitKbps > 0 ? `${Math.round(speedLimitKbps)} KB/s` : 'Unlimited'}
            </span>
          </button>
          {onSetSpeedLimit && speedMenuOpen && (
            <>
              <div
                className="fixed inset-0 z-40"
                onClick={() => setSpeedMenuOpen(false)}
                aria-hidden="true"
              />
              <div className="absolute right-0 top-9 z-50 w-48 rounded-lg bg-[var(--bg-card)] border border-[var(--border)] shadow-xl p-1 text-xs">
                <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  Bandwidth Profiles
                </div>
                {speedProfiles.map((prof) => {
                  const active = speedLimitKbps === prof.kbps;
                  return (
                    <button
                      key={prof.kbps}
                      type="button"
                      onClick={() => {
                        onSetSpeedLimit(prof.kbps);
                        setSpeedMenuOpen(false);
                      }}
                      className={`w-full px-2 py-1.5 rounded-md flex items-center justify-between gap-2 text-left transition-colors ${
                        active
                          ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-semibold'
                          : 'text-[var(--text-main)] hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      <span className="font-mono-tabular">{prof.label}</span>
                      <span className="text-[10px] text-[var(--text-muted)]">{prof.desc}</span>
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>

        {onOpenShortcuts && (
          <button
            type="button"
            onClick={onOpenShortcuts}
            title="Keyboard shortcuts (?)"
            aria-label="Keyboard shortcuts"
            className="hidden md:flex vk-btn h-7 w-7 rounded-md items-center justify-center shrink-0 border bg-transparent border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-main)]"
          >
            <Keyboard className="w-3.5 h-3.5" />
          </button>
        )}

        <button
          type="button"
          onClick={onToggleMiniOverlay}
          title={miniOverlayOpen ? 'Exit Mini Speed Overlay' : 'Open Mini Speed Overlay'}
          aria-label="Toggle Mini Speed Overlay"
          className={`vk-btn h-7 w-7 rounded-md flex items-center justify-center shrink-0 border ${
            miniOverlayOpen
              ? 'bg-[var(--accent-soft)] border-[var(--accent)]/40 text-[var(--accent)]'
              : 'bg-transparent border-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-main)]'
          }`}
        >
          <PictureInPicture2 className="w-3.5 h-3.5" />
        </button>

        {/* Windows Build Kit button: Available ONLY in the Web version */}
        {!native && (
          <button
            type="button"
            onClick={() => void handleDownloadBuildKit()}
            disabled={downloadingKit}
            title={`Download complete standalone Windows Build Kit & Installer package (.zip) v${appVersion} by RJSP`}
            className="vk-btn h-7 px-2 rounded-md bg-[var(--bg-secondary)] border border-[var(--border-subtle)] hover:border-[var(--accent)] text-[var(--text-main)] text-xs flex items-center gap-1.5 whitespace-nowrap shrink-0 hover:bg-[var(--bg-hover)] transition-colors disabled:opacity-60"
          >
            <Package className={`w-3.5 h-3.5 text-[var(--accent)] ${downloadingKit ? 'animate-spin' : ''}`} />
            <span className="hidden xl:inline font-medium">
              {downloadingKit ? `Downloading ${downloadProgress > 0 ? `${downloadProgress}%` : ''}` : 'Windows Build Kit'}
            </span>
            <span className="px-1 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] font-mono-tabular text-[0.625rem] font-bold">
              v{appVersion}
            </span>
          </button>
        )}

        <button
          type="button"
          onClick={onOpenAddModal}
          title="Add download (Ctrl+N)"
          className="vk-btn h-7 px-2.5 rounded-md bg-[var(--accent)] text-[var(--accent-contrast)] font-semibold text-xs flex items-center gap-1 whitespace-nowrap shrink-0 hover:brightness-110"
        >
          <Plus className="w-3.5 h-3.5 stroke-[2.5]" />
          <span>Add Download</span>
        </button>

        {/* Native Window Controls (shown on desktop/tablet viewports) */}
        <div className="hidden sm:flex items-center ml-1 pl-2 border-l border-[var(--border-subtle)]">
          <button
            type="button"
            onClick={handleMinimize}
            aria-label="Minimize window"
            className="vk-btn w-8 h-7 flex items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-main)]"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => void handleMaxRestore()}
            aria-label={maximized ? 'Restore window' : 'Maximize window'}
            className="vk-btn w-8 h-7 flex items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-main)]"
          >
            {maximized ? <Copy className="w-3 h-3" /> : <Square className="w-3 h-3" />}
          </button>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close window"
            className="vk-btn w-8 h-7 flex items-center justify-center rounded text-[var(--text-secondary)] hover:bg-[var(--error)] hover:text-white"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </header>
  );
});

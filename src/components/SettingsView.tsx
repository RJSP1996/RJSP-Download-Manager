import { useState } from 'react';
import { FolderOpen, Trash2 } from 'lucide-react';
import type {
  AccentPreset,
  AppSettings,
  FileConflictPolicy,
  LayoutDensity,
  ProxySettings,
  QueueCompleteAction,
  RuntimeInfo,
  SitePreset,
  ThemeMode,
  UiScalePreference,
} from '../shared/types';
import { computeAdaptiveRootFontSize, formatBytes } from '../shared/utils';
import { isNativeDesktop } from '../lib/desktop';
import { FolderPickerOverlay } from './FolderPickerOverlay';
import { SwitchRow } from './settings/SwitchRow';
import { BackupRestoreSection } from './settings/BackupRestoreSection';
import { SitePresetsSection } from './settings/SitePresetsSection';
import { ProxySection } from './settings/ProxySection';
import { DesktopIntegrationSection } from './settings/DesktopIntegrationSection';

interface SettingsViewProps {
  settings: AppSettings;
  runtime: RuntimeInfo;
  sitePresets: SitePreset[];
  backupCounts?: {
    autoRules: number;
    rssFeeds: number;
    schedules: number;
    sitePresets: number;
  };
  onUpdate: (patch: Partial<AppSettings>) => Promise<void>;
  onCleanupTemp: () => Promise<void>;
  onSaveSitePreset: (preset: Partial<SitePreset> & { domainPattern: string }) => Promise<void>;
  onDeleteSitePreset: (id: string) => Promise<void>;
  onRestored?: () => Promise<void>;
  onNotify: (msg: string, tone?: 'success' | 'info' | 'error') => void;
}

type SettingsTab = 'general' | 'downloads' | 'bittorrent' | 'proxy' | 'performance' | 'appearance' | 'desktop';

const TABS: Array<{ id: SettingsTab; label: string }> = [
  { id: 'general', label: 'General' },
  { id: 'downloads', label: 'Downloads' },
  { id: 'bittorrent', label: 'BitTorrent' },
  { id: 'proxy', label: 'Proxy & SOCKS5' },
  { id: 'performance', label: 'Performance' },
  { id: 'appearance', label: 'Appearance' },
  { id: 'desktop', label: 'Desktop & Browser' },
];

const ACCENT_OPTIONS: Array<{ id: AccentPreset; label: string; swatch: string }> = [
  { id: 'sky', label: 'Sky', swatch: '#38BDF8' },
  { id: 'emerald', label: 'Emerald', swatch: '#22C55E' },
  { id: 'violet', label: 'Violet', swatch: '#A78BFA' },
  { id: 'amber', label: 'Amber', swatch: '#F59E0B' },
  { id: 'rose', label: 'Rose', swatch: '#FB7185' },
];

export function SettingsView({
  settings,
  runtime,
  sitePresets,
  backupCounts,
  onUpdate,
  onCleanupTemp,
  onSaveSitePreset,
  onDeleteSitePreset,
  onRestored,
  onNotify,
}: SettingsViewProps) {
  const [tab, setTab] = useState<SettingsTab>('general');
  const [browsingKey, setBrowsingKey] = useState<'defaultDownloadDir' | 'defaultTorrentDir' | 'torrentWatchFolderDir' | null>(null);

  const proxyDraft: ProxySettings = settings.proxy ?? {
    enabled: false,
    type: 'socks5',
    host: '',
    port: 1080,
    username: '',
    password: '',
    bypassHosts: 'localhost,127.0.0.1',
    applyToDirect: true,
    applyToTorrents: true,
    applyToRss: true,
  };

  const updateProxy = (patch: Partial<ProxySettings>) =>
    void onUpdate({ proxy: { ...proxyDraft, ...patch } });

  const native = isNativeDesktop();

  const resolvedBackupCounts = backupCounts ?? {
    autoRules: 0,
    rssFeeds: 0,
    schedules: 0,
    sitePresets: sitePresets.length,
  };

  return (
    <div className="space-y-4 pb-6">
      <div>
        <h1 className="text-lg font-semibold tracking-tight text-[var(--text-main)]">Settings</h1>
        <p className="text-xs text-[var(--text-secondary)] mt-0.5">
          All preferences are persisted automatically in local SQLite storage
        </p>
      </div>

      {/* Horizontal tabs with unified calm accent indicator */}
      <div className="flex items-center gap-1 border-b border-[var(--border-subtle)] overflow-x-auto" role="tablist">
        {TABS.map((t) => {
          const isSelected = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={isSelected}
              onClick={() => setTab(t.id)}
              className={`vk-btn px-3.5 py-2 text-xs whitespace-nowrap border-b-2 transition-colors ${
                isSelected
                  ? 'border-[var(--accent)] text-[var(--text-main)] font-semibold'
                  : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text-main)] font-medium'
              }`}
            >
              {t.label}
            </button>
          );
        })}
      </div>

      <div className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] p-5 max-w-3xl">
        {tab === 'general' && (
          <div>
            <SwitchRow
              label="Start with Windows"
              desc="Launch RJSP Download Manager automatically when signing into Windows (native build)"
              checked={settings.startWithWindows}
              onChange={(v) => void onUpdate({ startWithWindows: v })}
            />
            <SwitchRow
              label="Minimize to system tray"
              desc="Keep downloads active in the background when closing the main window"
              checked={settings.minimizeToTray}
              onChange={(v) => void onUpdate({ minimizeToTray: v })}
            />
            <SwitchRow
              label="Confirm before deleting"
              desc="Show confirmation dialog before removing items or deleting files"
              checked={settings.confirmBeforeDelete}
              onChange={(v) => void onUpdate({ confirmBeforeDelete: v })}
            />
            <SwitchRow
              label="Clipboard link monitoring"
              desc="Prompt to capture copied HTTP/HTTPS/magnet links (opt-in)"
              checked={settings.clipboardMonitoring}
              onChange={(v) => void onUpdate({ clipboardMonitoring: v })}
            />
            <SwitchRow
              label="Desktop notifications"
              desc="Notify when downloads finish or integrity verification fails"
              checked={settings.notificationsEnabled}
              onChange={(v) => void onUpdate({ notificationsEnabled: v })}
            />
            <div className="py-3 border-b border-[var(--border-subtle)] space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-medium text-[var(--text-main)]">When all downloads finish</div>
                  <div className="text-[11px] text-[var(--text-muted)] mt-0.5">
                    Runs automatically after an active queue becomes empty (Windows desktop app)
                  </div>
                </div>
                <select
                  aria-label="When all downloads finish"
                  value={settings.onQueueCompleteAction ?? 'none'}
                  onChange={(e) => void onUpdate({ onQueueCompleteAction: e.target.value as QueueCompleteAction })}
                  className="h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-xs text-[var(--text-main)]"
                >
                  <option value="none">Do nothing</option>
                  <option value="shutdown">Shut down PC</option>
                  <option value="sleep">Sleep PC</option>
                  <option value="script">Run custom script / executable</option>
                </select>
              </div>
              {settings.onQueueCompleteAction === 'script' && (
                <input
                  type="text"
                  value={settings.onQueueCompleteScript ?? ''}
                  onChange={(e) => void onUpdate({ onQueueCompleteScript: e.target.value })}
                  placeholder="C:\Scripts\after-downloads.bat or full executable path"
                  className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-xs text-[var(--text-main)]"
                />
              )}
            </div>

            <BackupRestoreSection
              counts={resolvedBackupCounts}
              onRestored={onRestored}
              onNotify={onNotify}
            />
          </div>
        )}

        {tab === 'downloads' && (
          <div className="space-y-5 text-xs">
            <div className="space-y-1.5">
              <label className="text-[11px] text-[var(--text-secondary)]">Default Download Folder</label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={settings.defaultDownloadDir}
                  onChange={(e) => void onUpdate({ defaultDownloadDir: e.target.value })}
                  className="flex-1 h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
                />
                <button
                  type="button"
                  onClick={() => setBrowsingKey('defaultDownloadDir')}
                  className="vk-btn h-8 px-3 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] flex items-center gap-1.5"
                >
                  <FolderOpen className="w-3.5 h-3.5" /> Browse
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="space-y-1">
                <span className="text-[11px] text-[var(--text-secondary)]">Simultaneous Downloads</span>
                <input
                  type="number"
                  min={1}
                  max={16}
                  value={settings.maxSimultaneousDownloads}
                  onChange={(e) => void onUpdate({ maxSimultaneousDownloads: Math.max(1, Math.min(16, Number(e.target.value) || 1)) })}
                  className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] text-[var(--text-secondary)]">Connections / Download</span>
                <input
                  type="number"
                  min={1}
                  max={16}
                  value={settings.defaultConnectionsPerDownload}
                  onChange={(e) => void onUpdate({ defaultConnectionsPerDownload: Math.max(1, Math.min(16, Number(e.target.value) || 1)) })}
                  className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] text-[var(--text-secondary)]">Speed Limit (KB/s, 0 = off)</span>
                <input
                  type="number"
                  min={0}
                  value={settings.globalDownloadLimitKbps}
                  onChange={(e) => void onUpdate({ globalDownloadLimitKbps: Math.max(0, Number(e.target.value) || 0) })}
                  className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
                />
              </label>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="conflict-policy-select" className="text-[11px] text-[var(--text-secondary)] block">
                Duplicate File Conflict Handling
              </label>
              <select
                id="conflict-policy-select"
                value={settings.fileConflictPolicy ?? 'auto-rename'}
                onChange={(e) => void onUpdate({ fileConflictPolicy: e.target.value as FileConflictPolicy })}
                className="w-full sm:w-80 h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-xs text-[var(--text-main)]"
              >
                <option value="auto-rename">Auto-rename (save as file (1).ext)</option>
                <option value="overwrite">Overwrite existing file</option>
                <option value="skip">Skip if destination file already exists</option>
              </select>
            </div>

            <div className="pt-1">
              <SwitchRow
                label="Ask where to save each download and torrent"
                desc="Show a pop-up destination picker overlay whenever starting a quick download, magnet, or .torrent file"
                checked={settings.askSaveLocation}
                onChange={(v) => void onUpdate({ askSaveLocation: v })}
              />
              <SwitchRow
                label="Sort files into category folders"
                desc="Automatically create Programs, Compressed, Videos, Documents, etc."
                checked={settings.categoryFoldersEnabled}
                onChange={(v) => void onUpdate({ categoryFoldersEnabled: v })}
              />
              <SwitchRow
                label="Auto-extract completed ZIP / TAR archives"
                desc="Automatically unpack .zip, .tar, .tar.gz, and .tgz archives into a folder beside the file"
                checked={settings.autoExtractArchives}
                onChange={(v) => void onUpdate({ autoExtractArchives: v })}
              />
              <SwitchRow
                label="Delete original archive after extraction"
                desc="Remove the compressed archive file once auto-extraction completes cleanly"
                checked={settings.autoExtractDeleteArchive}
                onChange={(v) => void onUpdate({ autoExtractDeleteArchive: v })}
              />
              <SwitchRow
                label="Automatic retry on transient errors"
                desc={`Retry failed HTTP segments with exponential backoff (max ${settings.maxRetries} attempts)`}
                checked={settings.autoRetry}
                onChange={(v) => void onUpdate({ autoRetry: v })}
              />
              <SwitchRow
                label="Recover incomplete downloads on startup"
                desc="Preserve partial byte-range segments across restarts via SQLite"
                checked={settings.resumeIncompleteOnStartup}
                onChange={(v) => void onUpdate({ resumeIncompleteOnStartup: v })}
              />
            </div>

            <SitePresetsSection
              sitePresets={sitePresets}
              onSaveSitePreset={onSaveSitePreset}
              onDeleteSitePreset={onDeleteSitePreset}
              onNotify={onNotify}
            />

            <div className="pt-3 border-t border-[var(--border-subtle)] flex items-center justify-between gap-3">
              <span className="text-[11px] text-[var(--text-muted)]">Remove orphaned temporary .part segment folders</span>
              <button
                type="button"
                onClick={() => void onCleanupTemp()}
                className="vk-btn h-8 px-3 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)] flex items-center gap-1.5 shrink-0"
              >
                <Trash2 className="w-3.5 h-3.5" /> Clean Temp Files
              </button>
            </div>
          </div>
        )}

        {tab === 'bittorrent' && (
          <div className="space-y-4 text-xs">
            <div className="space-y-1.5">
              <label className="text-[11px] text-[var(--text-secondary)]">Default Torrent Folder</label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={settings.defaultTorrentDir}
                  onChange={(e) => void onUpdate({ defaultTorrentDir: e.target.value })}
                  className="flex-1 h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
                />
                <button
                  type="button"
                  onClick={() => setBrowsingKey('defaultTorrentDir')}
                  className="vk-btn h-8 px-3 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] flex items-center gap-1.5"
                >
                  <FolderOpen className="w-3.5 h-3.5" /> Browse
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
              <label className="space-y-1">
                <span className="text-[11px] text-[var(--text-secondary)]">Max Active Queue</span>
                <input
                  type="number"
                  min={1}
                  max={25}
                  value={settings.maxActiveTorrents}
                  onChange={(e) => void onUpdate({ maxActiveTorrents: Math.max(1, Math.min(25, Number(e.target.value) || 4)) })}
                  className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] text-[var(--text-secondary)]">Incoming Port</span>
                <input
                  type="number"
                  min={1024}
                  max={65535}
                  value={settings.incomingPort}
                  onChange={(e) => void onUpdate({ incomingPort: Math.max(1024, Math.min(65535, Number(e.target.value) || 6881)) })}
                  className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] text-[var(--text-secondary)]">Seed Ratio Limit</span>
                <input
                  type="number"
                  step="0.1"
                  min={0}
                  value={settings.defaultSeedingRatio}
                  onChange={(e) => void onUpdate({ defaultSeedingRatio: Math.max(0, Number(e.target.value) || 0) })}
                  className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] text-[var(--text-secondary)]">Seed Time (min)</span>
                <input
                  type="number"
                  min={0}
                  value={settings.defaultSeedingTimeMinutes}
                  onChange={(e) => void onUpdate({ defaultSeedingTimeMinutes: Math.max(0, Number(e.target.value) || 0) })}
                  className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] text-[var(--text-secondary)]">Upload Limit (KB/s)</span>
                <input
                  type="number"
                  min={0}
                  value={settings.globalUploadLimitKbps}
                  onChange={(e) => void onUpdate({ globalUploadLimitKbps: Math.max(0, Number(e.target.value) || 0) })}
                  className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
                />
              </label>
            </div>

            <div>
              <SwitchRow
                label="DHT (Distributed Hash Table)"
                desc="Discover peers without centralized trackers"
                checked={settings.dhtEnabled}
                onChange={(v) => void onUpdate({ dhtEnabled: v })}
              />
              <SwitchRow
                label="PEX (Peer Exchange)"
                desc="Share peer lists directly with connected swarm peers"
                checked={settings.pexEnabled}
                onChange={(v) => void onUpdate({ pexEnabled: v })}
              />
              <SwitchRow
                label="LPD (Local Peer Discovery)"
                desc="Find peers on the same local area network"
                checked={settings.lpdEnabled}
                onChange={(v) => void onUpdate({ lpdEnabled: v })}
              />
            </div>

            <div className="pt-3 border-t border-[var(--border-subtle)] space-y-2">
              <SwitchRow
                label=".torrent Watch Folder Auto-Import"
                desc="Automatically monitor a folder and start any newly added .torrent files"
                checked={settings.torrentWatchFolderEnabled}
                onChange={(v) => void onUpdate({ torrentWatchFolderEnabled: v })}
              />
              <div className="space-y-1.5">
                <label className="text-[11px] text-[var(--text-secondary)]">Watch Folder Path</label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={settings.torrentWatchFolderDir}
                    onChange={(e) => void onUpdate({ torrentWatchFolderDir: e.target.value })}
                    placeholder="Select or type folder path to watch for .torrent files"
                    className="flex-1 h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
                  />
                  <button
                    type="button"
                    onClick={() => setBrowsingKey('torrentWatchFolderDir')}
                    className="vk-btn h-8 px-3 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] flex items-center gap-1.5"
                  >
                    <FolderOpen className="w-3.5 h-3.5" /> Browse
                  </button>
                </div>
              </div>
              <SwitchRow
                label="Delete imported .torrent files"
                desc="When disabled, imported files are renamed to .torrent.added instead of deleted"
                checked={settings.torrentWatchDeleteImported}
                onChange={(v) => void onUpdate({ torrentWatchDeleteImported: v })}
              />
            </div>
          </div>
        )}

        {tab === 'proxy' && (
          <ProxySection
            proxy={proxyDraft}
            onUpdateProxy={updateProxy}
            onNotify={onNotify}
          />
        )}

        {tab === 'performance' && (
          <div className="space-y-4 text-xs">
            <SwitchRow
              label="Low Resource Mode"
              desc="Caps simultaneous transfers to 2, segments to 4, and slows telemetry updates for older PCs"
              checked={settings.lowResourceMode}
              onChange={(v) => void onUpdate({ lowResourceMode: v })}
            />
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2">
              <label className="space-y-1">
                <span className="text-[11px] text-[var(--text-secondary)]">Disk Cache (MB)</span>
                <input
                  type="number"
                  min={16}
                  max={1024}
                  value={settings.diskCacheMb}
                  onChange={(e) => void onUpdate({ diskCacheMb: Math.max(16, Math.min(1024, Number(e.target.value) || 64)) })}
                  className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] text-[var(--text-secondary)]">Memory Budget (MB)</span>
                <input
                  type="number"
                  min={64}
                  max={2048}
                  value={settings.maxMemoryBudgetMb}
                  onChange={(e) => void onUpdate({ maxMemoryBudgetMb: Math.max(64, Math.min(2048, Number(e.target.value) || 256)) })}
                  className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] text-[var(--text-secondary)]">UI Update Cadence (ms)</span>
                <input
                  type="number"
                  min={250}
                  max={2000}
                  step={50}
                  value={settings.uiRefreshIntervalMs}
                  onChange={(e) => void onUpdate({ uiRefreshIntervalMs: Math.max(250, Math.min(2000, Number(e.target.value) || 500)) })}
                  className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
                />
              </label>
            </div>
            <div className="pt-3 border-t border-[var(--border-subtle)] grid grid-cols-2 sm:grid-cols-3 gap-4 font-mono-tabular">
              <div>
                <div className="text-[11px] text-[var(--text-muted)]">RSS Memory</div>
                <div className="text-[var(--text-main)] font-semibold mt-0.5">{formatBytes(runtime.memoryRssBytes, 1)}</div>
              </div>
              <div>
                <div className="text-[11px] text-[var(--text-muted)]">JS Heap Used</div>
                <div className="text-[var(--text-main)] font-semibold mt-0.5">{formatBytes(runtime.memoryHeapUsedBytes, 1)}</div>
              </div>
              <div>
                <div className="text-[11px] text-[var(--text-muted)]">Runtime Uptime</div>
                <div className="text-[var(--text-main)] font-semibold mt-0.5">{runtime.uptimeSeconds}s</div>
              </div>
            </div>
          </div>
        )}

        {tab === 'appearance' && (
          <div className="space-y-5 text-xs">
            <div className="space-y-2">
              <div className="font-medium text-[var(--text-main)]">Theme</div>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: 'charcoal', label: 'Charcoal Dark', preview: '#17191D' },
                    { id: 'amoled', label: 'AMOLED Dark', preview: '#090A0C' },
                    { id: 'light', label: 'Light Mode', preview: '#F3F4F6' },
                  ] as Array<{ id: ThemeMode; label: string; preview: string }>
                ).map((themeOpt) => (
                  <button
                    key={themeOpt.id}
                    type="button"
                    onClick={() => void onUpdate({ theme: themeOpt.id })}
                    className={`vk-btn p-3 rounded-lg border text-left space-y-2 ${
                      settings.theme === themeOpt.id
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                        : 'border-[var(--border)] bg-[var(--bg-secondary)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <div
                      className="h-6 w-full rounded border border-black/20"
                      style={{ backgroundColor: themeOpt.preview }}
                    />
                    <div className="font-medium text-[var(--text-main)]">{themeOpt.label}</div>
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <div className="font-medium text-[var(--text-main)]">Accent Color</div>
              <div className="flex flex-wrap gap-2">
                {ACCENT_OPTIONS.map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => void onUpdate({ accent: a.id })}
                    className={`vk-btn h-8 px-3 rounded-lg border flex items-center gap-2 ${
                      settings.accent === a.id
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-main)] font-medium'
                        : 'border-[var(--border)] bg-[var(--bg-secondary)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <span className="w-3 h-3 rounded-full" style={{ backgroundColor: a.swatch }} />
                    <span>{a.label}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <div className="font-medium text-[var(--text-main)]">Table Density</div>
              <div className="flex gap-2">
                {(['comfortable', 'compact'] as LayoutDensity[]).map((d) => (
                  <button
                    key={d}
                    type="button"
                    onClick={() => void onUpdate({ density: d })}
                    className={`vk-btn h-8 px-4 rounded-lg border capitalize ${
                      settings.density === d
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-main)] font-medium'
                        : 'border-[var(--border)] bg-[var(--bg-secondary)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    {d}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-[var(--text-main)]">Interface Scale (Monitor Resolution Adaptation)</span>
                <span className="text-[0.6875rem] font-mono-tabular text-[var(--text-muted)]">
                  Viewport {typeof window !== 'undefined' ? `${window.innerWidth}×${window.innerHeight}` : '—'} ·{' '}
                  {Math.round(
                    (computeAdaptiveRootFontSize({
                      viewportWidth: typeof window !== 'undefined' ? window.innerWidth : 1280,
                      viewportHeight: typeof window !== 'undefined' ? window.innerHeight : 720,
                      devicePixelRatio: typeof window !== 'undefined' ? window.devicePixelRatio : 1,
                      preference: settings.uiScale ?? 'auto',
                    }) /
                      16) *
                      100,
                  )}
                  % scale
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                {(
                  [
                    { id: 'auto', label: 'Auto', sub: 'Fits screen' },
                    { id: 'compact', label: 'Compact', sub: '81% · 720p' },
                    { id: 'balanced', label: 'Balanced', sub: '89% · 768p' },
                    { id: 'standard', label: 'Standard', sub: '100% · 1080p+' },
                    { id: 'large', label: 'Large', sub: '109% · 4K' },
                  ] as Array<{ id: UiScalePreference; label: string; sub: string }>
                ).map((opt) => {
                  const active = (settings.uiScale ?? 'auto') === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => void onUpdate({ uiScale: opt.id })}
                      className={`vk-btn px-3 py-2 rounded-lg border text-left ${
                        active
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-main)] font-medium'
                          : 'border-[var(--border)] bg-[var(--bg-secondary)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
                      }`}
                    >
                      <div className="text-xs font-medium text-[var(--text-main)]">{opt.label}</div>
                      <div className="text-[0.625rem] font-mono-tabular text-[var(--text-muted)] mt-0.5">{opt.sub}</div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {tab === 'desktop' && (
          <DesktopIntegrationSection
            runtime={runtime}
            native={native}
            onNotify={onNotify}
          />
        )}
      </div>

      <FolderPickerOverlay
        open={Boolean(browsingKey)}
        initialDir={browsingKey ? settings[browsingKey] : settings.defaultDownloadDir}
        title={
          browsingKey === 'defaultTorrentDir'
            ? 'Choose Default Torrent Folder'
            : browsingKey === 'torrentWatchFolderDir'
            ? 'Choose .torrent Watch Folder'
            : 'Choose Default Download Folder'
        }
        onCancel={() => setBrowsingKey(null)}
        onSelect={(picked) => {
          if (browsingKey) {
            void onUpdate({ [browsingKey]: picked }).then(() => {
              onNotify('Folder updated.', 'success');
            });
          }
          setBrowsingKey(null);
        }}
      />
    </div>
  );
}

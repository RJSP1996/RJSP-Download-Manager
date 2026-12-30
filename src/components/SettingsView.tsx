import { useEffect, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  Download,
  FolderOpen,
  Globe,
  KeyRound,
  Monitor,
  Package,
  Plus,
  RefreshCw,
  Shield,
  Trash2,
  Upload,
} from 'lucide-react';
import type { AccentPreset, AppSettings, BrowserHostStatus, FileConflictPolicy, LayoutDensity, ProxySettings, ProxyType, QueueCompleteAction, RuntimeInfo, SitePreset, ThemeMode } from '../shared/types';
import { formatBytes, formatCustomHeadersText, parseCustomHeadersText } from '../shared/utils';
import {
  desktopGetBrowserHostStatus,
  desktopRegisterBrowserHost,
  isNativeDesktop,
} from '../lib/desktop';
import { api, downloadBuildKitZip } from '../lib/api';
import { FolderPickerOverlay } from './FolderPickerOverlay';

interface SettingsViewProps {
  settings: AppSettings;
  runtime: RuntimeInfo;
  sitePresets: SitePreset[];
  onUpdate: (patch: Partial<AppSettings>) => Promise<void>;
  onCleanupTemp: () => Promise<void>;
  onSaveSitePreset: (preset: Partial<SitePreset> & { domainPattern: string }) => Promise<void>;
  onDeleteSitePreset: (id: string) => Promise<void>;
  onNotify: (msg: string, tone?: 'success' | 'info' | 'error') => void;
}

type SettingsTab = 'general' | 'downloads' | 'bittorrent' | 'proxy' | 'performance' | 'appearance' | 'desktop';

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
  onUpdate,
  onCleanupTemp,
  onSaveSitePreset,
  onDeleteSitePreset,
  onNotify,
}: SettingsViewProps) {
  const [tab, setTab] = useState<SettingsTab>('general');
  const [rebuildingKit, setRebuildingKit] = useState(false);
  const [downloadingKit, setDownloadingKit] = useState(false);
  const [kitProgress, setKitProgress] = useState(0);
  const [extensionId, setExtensionId] = useState('');
  const [registeringHost, setRegisteringHost] = useState(false);
  const [hostStatus, setHostStatus] = useState<BrowserHostStatus | null>(runtime.browserHostDetails ?? null);

  // Site preset draft state
  const [editingPresetId, setEditingPresetId] = useState<string | null>(null);
  const [presetLabel, setPresetLabel] = useState('');
  const [presetDomain, setPresetDomain] = useState('');
  const [presetUser, setPresetUser] = useState('');
  const [presetPassword, setPresetPassword] = useState('');
  const [presetCookie, setPresetCookie] = useState('');
  const [presetHeadersText, setPresetHeadersText] = useState('');
  const [presetMaxConnections, setPresetMaxConnections] = useState(0);
  const [presetSpeedLimitKbps, setPresetSpeedLimitKbps] = useState(0);
  const [savingPreset, setSavingPreset] = useState(false);
  const [browsingKey, setBrowsingKey] = useState<'defaultDownloadDir' | 'defaultTorrentDir' | 'torrentWatchFolderDir' | null>(null);

  const [testingProxy, setTestingProxy] = useState(false);
  const [proxyTestResult, setProxyTestResult] = useState<{ ok: boolean; latencyMs: number; error?: string } | null>(null);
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
    onUpdate({ proxy: { ...proxyDraft, ...patch } });

  const native = isNativeDesktop();

  const appVersion = runtime.appVersion || '1.14.0';
  const kitFileName = runtime.buildKit?.fileName || `rjsp-download-manager-v${appVersion}-windows-buildkit.zip`;
  const kitSizeLabel = runtime.buildKit?.fileSizeFormatted || '2.0 MB';

  useEffect(() => {
    if (tab === 'desktop' && native) {
      void desktopGetBrowserHostStatus().then((st) => setHostStatus(st));
    }
  }, [tab, native]);

  const resetPresetDraft = () => {
    setEditingPresetId(null);
    setPresetLabel('');
    setPresetDomain('');
    setPresetUser('');
    setPresetPassword('');
    setPresetCookie('');
    setPresetHeadersText('');
    setPresetMaxConnections(0);
    setPresetSpeedLimitKbps(0);
  };

  const handleEditPreset = (p: SitePreset) => {
    setEditingPresetId(p.id);
    setPresetLabel(p.label);
    setPresetDomain(p.domainPattern);
    setPresetUser(p.username);
    setPresetPassword(p.password);
    setPresetCookie(p.cookie);
    setPresetHeadersText(formatCustomHeadersText(p.headers));
    setPresetMaxConnections(p.maxConnections ?? 0);
    setPresetSpeedLimitKbps(p.speedLimitKbps ?? 0);
  };

  const handleSavePresetSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!presetDomain.trim()) {
      onNotify('Enter a domain pattern such as *.example.com or files.example.org.', 'error');
      return;
    }
    setSavingPreset(true);
    try {
      await onSaveSitePreset({
        id: editingPresetId ?? undefined,
        label: presetLabel.trim() || presetDomain.trim(),
        domainPattern: presetDomain.trim(),
        username: presetUser.trim(),
        password: presetPassword,
        cookie: presetCookie.trim(),
        headers: parseCustomHeadersText(presetHeadersText),
        maxConnections: Math.max(0, Math.min(32, Math.round(presetMaxConnections || 0))),
        speedLimitKbps: Math.max(0, Math.round(presetSpeedLimitKbps || 0)),
        enabled: true,
      });
      onNotify(editingPresetId ? 'Updated site preset.' : 'Saved new site preset.', 'success');
      resetPresetDraft();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to save site preset.', 'error');
    } finally {
      setSavingPreset(false);
    }
  };

  const handleRegisterBrowserHost = async () => {
    if (registeringHost) return;
    setRegisteringHost(true);
    try {
      const res = await desktopRegisterBrowserHost(extensionId.trim() || undefined);
      onNotify(res.message, res.ok ? 'success' : 'error');
      if (native) {
        const st = await desktopGetBrowserHostStatus();
        setHostStatus(st);
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Native host registration failed.', 'error');
    } finally {
      setRegisteringHost(false);
    }
  };

  const handleDownloadBuildKit = async () => {
    if (downloadingKit) return;
    setDownloadingKit(true);
    setKitProgress(0);
    try {
      const res = await downloadBuildKitZip((pct) => setKitProgress(pct));
      onNotify(`Downloaded ${res.fileName} (${(res.size / (1024 * 1024)).toFixed(1)} MB)! Check your downloads folder.`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to download Windows Build Kit.', 'error');
    } finally {
      setDownloadingKit(false);
    }
  };

  const handleRebuildKit = async () => {
    setRebuildingKit(true);
    try {
      await api.rebuildBuildKit();
      onNotify(`Windows Build Kit v${appVersion} (.zip) updated successfully!`, 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to update Build Kit', 'error');
    } finally {
      setRebuildingKit(false);
    }
  };

  const tabs: Array<{ id: SettingsTab; label: string; color: string; border: string }> = [
    { id: 'general', label: 'General', color: 'text-sky-400', border: 'border-sky-400' },
    { id: 'downloads', label: 'Downloads', color: 'text-amber-400', border: 'border-amber-400' },
    { id: 'bittorrent', label: 'BitTorrent', color: 'text-purple-400', border: 'border-purple-400' },
    { id: 'proxy', label: 'Proxy & SOCKS5', color: 'text-cyan-400', border: 'border-cyan-400' },
    { id: 'performance', label: 'Performance', color: 'text-emerald-400', border: 'border-emerald-400' },
    { id: 'appearance', label: 'Appearance', color: 'text-fuchsia-400', border: 'border-fuchsia-400' },
    { id: 'desktop', label: 'Desktop & Browser', color: 'text-indigo-400', border: 'border-indigo-400' },
  ];

  const handleBrowseFolder = (key: 'defaultDownloadDir' | 'defaultTorrentDir' | 'torrentWatchFolderDir') => {
    setBrowsingKey(key);
  };

  const handleImport = async (file: File | null) => {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as unknown;
      await api.importSettings(parsed);
      onNotify('Settings backup restored.', 'success');
    } catch {
      onNotify('Invalid JSON settings backup file.', 'error');
    }
  };

  const SwitchRow = ({
    label,
    desc,
    checked,
    onChange,
  }: {
    label: string;
    desc: string;
    checked: boolean;
    onChange: (next: boolean) => void;
  }) => (
    <div className="flex items-center justify-between gap-4 py-3 border-b border-[var(--border-subtle)] last:border-b-0">
      <div>
        <div className="text-xs font-medium text-[var(--text-main)]">{label}</div>
        <div className="text-[11px] text-[var(--text-muted)] mt-0.5">{desc}</div>
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={() => onChange(!checked)}
        className={`vk-btn w-10 h-5 rounded-full relative shrink-0 transition-colors ${
          checked ? 'bg-[var(--accent)]' : 'bg-[var(--bg-hover)]'
        }`}
      >
        <span
          className={`w-4 h-4 rounded-full bg-white absolute top-0.5 transition-transform ${
            checked ? 'translate-x-5' : 'translate-x-0.5'
          }`}
        />
      </button>
    </div>
  );

  return (
    <div className="space-y-4 pb-6">
      <div>
        <h1 className="text-lg font-semibold tracking-tight text-[var(--text-main)]">Settings</h1>
        <p className="text-xs text-[var(--text-secondary)] mt-0.5">
          All preferences are persisted automatically in local SQLite storage
        </p>
      </div>

      {/* Horizontal tabs with distinct tab colors */}
      <div className="flex items-center gap-1 border-b border-[var(--border-subtle)] overflow-x-auto">
        {tabs.map((t) => {
          const isSelected = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={isSelected}
              onClick={() => setTab(t.id)}
              className={`vk-btn px-3.5 py-2 text-xs font-medium whitespace-nowrap border-b-2 transition-colors ${
                isSelected
                  ? `${t.border} ${t.color} font-semibold`
                  : `${t.color} opacity-75 hover:opacity-100 border-transparent`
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
            <div className="pt-4 flex flex-wrap items-center gap-2">
              <a
                href={api.exportSettingsUrl}
                download="rjsp-settings-backup.json"
                className="vk-btn h-8 px-3 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)] text-xs font-medium text-[var(--text-main)] hover:bg-[var(--bg-hover)] flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" /> Export Backup
              </a>
              <label className="vk-btn h-8 px-3 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)] text-xs font-medium text-[var(--text-main)] hover:bg-[var(--bg-hover)] flex items-center gap-1.5 cursor-pointer">
                <Upload className="w-3.5 h-3.5" /> Import Backup
                <input
                  type="file"
                  accept="application/json,.json"
                  className="sr-only"
                  onChange={(e) => {
                    void handleImport(e.target.files?.[0] ?? null);
                    e.target.value = '';
                  }}
                />
              </label>
            </div>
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
                  onClick={() => void handleBrowseFolder('defaultDownloadDir')}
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

            {/* Per-Site Saved Login & Cookie Header Presets */}
            <div className="pt-3 border-t border-[var(--border-subtle)] space-y-3">
              <div className="flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-[var(--accent)]" />
                <div>
                  <div className="font-semibold text-[var(--text-main)]">Per-Site Auth &amp; Cookie Presets</div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    Automatically attach saved Basic auth, Cookies, and custom HTTP headers for matching domains
                  </div>
                </div>
              </div>

              <form onSubmit={(e) => void handleSavePresetSubmit(e)} className="rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-subtle)] p-3 space-y-2.5">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <label className="space-y-1">
                    <span className="text-[11px] text-[var(--text-secondary)]">Label</span>
                    <input
                      type="text"
                      value={presetLabel}
                      onChange={(e) => setPresetLabel(e.target.value)}
                      placeholder="e.g. Private Mirror"
                      className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] text-[var(--text-secondary)]">Domain Pattern</span>
                    <input
                      type="text"
                      value={presetDomain}
                      onChange={(e) => setPresetDomain(e.target.value)}
                      placeholder="*.example.com or files.example.org"
                      className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] text-[var(--text-secondary)]">Username (optional)</span>
                    <input
                      type="text"
                      value={presetUser}
                      onChange={(e) => setPresetUser(e.target.value)}
                      placeholder="HTTP Basic username"
                      className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] text-[var(--text-secondary)]">Password (optional)</span>
                    <input
                      type="password"
                      value={presetPassword}
                      onChange={(e) => setPresetPassword(e.target.value)}
                      placeholder="HTTP Basic password"
                      className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
                    />
                  </label>
                </div>
                <label className="space-y-1 block">
                  <span className="text-[11px] text-[var(--text-secondary)]">Cookie Header Value (optional)</span>
                  <input
                    type="text"
                    value={presetCookie}
                    onChange={(e) => setPresetCookie(e.target.value)}
                    placeholder="session_id=...; token=..."
                    className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
                  />
                </label>
                <label className="space-y-1 block">
                  <span className="text-[11px] text-[var(--text-secondary)]">Extra Headers (one Key: Value per line)</span>
                  <textarea
                    rows={2}
                    value={presetHeadersText}
                    onChange={(e) => setPresetHeadersText(e.target.value)}
                    placeholder={'Referer: https://example.com/\nX-API-Key: ...'}
                    className="w-full p-2 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[11px] text-[var(--text-main)]"
                  />
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <label className="space-y-1">
                    <span className="text-[11px] text-[var(--text-secondary)]">Max Connections (0 = global default)</span>
                    <input
                      type="number"
                      min={0}
                      max={32}
                      value={presetMaxConnections}
                      onChange={(e) => setPresetMaxConnections(Math.max(0, Math.min(32, Number(e.target.value) || 0)))}
                      className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] text-[var(--text-secondary)]">Domain Speed Cap (KB/s, 0 = unlimited)</span>
                    <input
                      type="number"
                      min={0}
                      value={presetSpeedLimitKbps}
                      onChange={(e) => setPresetSpeedLimitKbps(Math.max(0, Number(e.target.value) || 0))}
                      className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
                    />
                  </label>
                </div>
                <div className="flex items-center gap-2 pt-0.5">
                  <button
                    type="submit"
                    disabled={savingPreset}
                    className="vk-btn h-7 px-3 rounded-md bg-[var(--accent)] text-[var(--accent-contrast)] font-semibold flex items-center gap-1 hover:brightness-110 disabled:opacity-50"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{editingPresetId ? 'Update Preset' : 'Save Preset'}</span>
                  </button>
                  {editingPresetId && (
                    <button
                      type="button"
                      onClick={resetPresetDraft}
                      className="vk-btn h-7 px-2.5 rounded-md bg-[var(--bg-card)] border border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--text-main)]"
                    >
                      Cancel Edit
                    </button>
                  )}
                </div>
              </form>

              {sitePresets.length > 0 && (
                <div className="divide-y divide-[var(--border-subtle)] rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-secondary)]/50">
                  {sitePresets.map((p) => (
                    <div key={p.id} className="px-3 py-2 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="font-medium text-[var(--text-main)] truncate">{p.label || p.domainPattern}</div>
                        <div className="text-[11px] font-mono-tabular text-[var(--text-muted)] truncate">
                          {p.domainPattern}
                          {p.username ? ` · User: ${p.username}` : ''}
                          {p.cookie ? ' · Cookie saved' : ''}
                          {p.maxConnections && p.maxConnections > 0 ? ` · Max ${p.maxConnections} conn` : ''}
                          {p.speedLimitKbps && p.speedLimitKbps > 0 ? ` · Cap ${p.speedLimitKbps} KB/s` : ''}
                          {Object.keys(p.headers || {}).length > 0 ? ` · ${Object.keys(p.headers).length} header(s)` : ''}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={p.enabled}
                          aria-label={`Toggle preset ${p.label || p.domainPattern}`}
                          onClick={() =>
                            void onSaveSitePreset({ ...p, enabled: !p.enabled })
                          }
                          className={`vk-btn w-9 h-5 rounded-full relative transition-colors ${
                            p.enabled ? 'bg-[var(--accent)]' : 'bg-[var(--bg-hover)]'
                          }`}
                        >
                          <span
                            className={`w-3.5 h-3.5 rounded-full bg-white absolute top-0.75 transition-transform ${
                              p.enabled ? 'translate-x-4.5' : 'translate-x-0.5'
                            }`}
                          />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleEditPreset(p)}
                          className="vk-btn h-7 px-2 rounded-md bg-[var(--bg-card)] border border-[var(--border)] text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-main)]"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void onDeleteSitePreset(p.id).then(() => {
                              if (editingPresetId === p.id) resetPresetDraft();
                              onNotify('Deleted site preset.', 'info');
                            })
                          }
                          aria-label={`Delete preset ${p.label || p.domainPattern}`}
                          className="vk-btn w-7 h-7 rounded-md flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--error)]"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="pt-2 border-t border-[var(--border-subtle)] flex items-center justify-between">
              <span className="text-[11px] text-[var(--text-muted)]">Remove orphaned temporary .part segment folders</span>
              <button
                type="button"
                onClick={() => void onCleanupTemp()}
                className="vk-btn h-8 px-3 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)] flex items-center gap-1.5"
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
                  onClick={() => void handleBrowseFolder('defaultTorrentDir')}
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

            {/* .torrent Watch Folder */}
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
                    onClick={() => void handleBrowseFolder('torrentWatchFolderDir')}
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
          </div>
        )}

        {tab === 'desktop' && (
          <div className="space-y-4 text-xs">
            <div className="flex items-start gap-3">
              <Monitor className="w-5 h-5 text-[var(--accent)] shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div className="font-semibold text-[var(--text-main)]">
                  {runtime.mode === 'electron-native' ? 'Running in Native Windows Shell' : 'Running in Shared Web UI Preview'}
                </div>
                <p className="text-[var(--text-secondary)] leading-relaxed">
                  Both the Web UI Preview and the installed Windows application render this exact same React + Tailwind interface. Packaging assets, Electron main/preload scripts, multi-resolution ICO icons, NSIS installer configuration, and the Chrome/Edge/Firefox companion extension are included inside the repository.
                </p>
              </div>
            </div>

            <div className="rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-subtle)] p-3.5 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-semibold text-[var(--text-main)]">Project Information</span>
                <span className="text-[10px] font-mono-tabular text-[var(--accent)]">v{appVersion}</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                <div>
                  <span className="text-[11px] text-[var(--text-muted)]">Project Name:</span>
                  <div className="font-medium text-[var(--text-main)] mt-0.5">RJSP Download Manager</div>
                </div>
                <div>
                  <span className="text-[11px] text-[var(--text-muted)]">Author / Creator:</span>
                  <div className="font-medium text-[var(--accent)] mt-0.5">RJSP (Rodney Jan S. Parian)</div>
                </div>
              </div>
            </div>

            {/* Standalone Windows Installer Build Kit Package - Available ONLY in Web Version */}
            {!native ? (
              <div className="rounded-xl bg-gradient-to-br from-[var(--bg-secondary)] to-sky-950/20 border border-sky-500/30 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-lg bg-sky-500/20 border border-sky-500/40 flex items-center justify-center shrink-0">
                      <Package className="w-4 h-4 text-sky-400" />
                    </div>
                    <div>
                      <div className="text-xs font-semibold text-[var(--text-main)]">
                        Windows Installer & Build Kit Package (.zip)
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)]">
                        Includes source, pre-built web UI, build.bat, Electron configs, and icons ({kitSizeLabel})
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={rebuildingKit || downloadingKit}
                      onClick={() => void handleRebuildKit()}
                      className="vk-btn h-8 px-2.5 rounded-lg bg-[var(--bg-card)] border border-[var(--border)] text-xs text-[var(--text-secondary)] hover:text-[var(--text-main)] flex items-center gap-1.5"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${rebuildingKit ? 'animate-spin text-sky-400' : ''}`} />
                      <span>{rebuildingKit ? 'Packaging…' : 'Refresh Kit'}</span>
                    </button>
                    <button
                      type="button"
                      disabled={downloadingKit}
                      onClick={() => void handleDownloadBuildKit()}
                      className="vk-btn h-8 px-3.5 rounded-lg bg-sky-500 text-slate-950 font-semibold text-xs flex items-center gap-1.5 hover:bg-sky-400 transition-colors shadow-sm disabled:opacity-60"
                    >
                      <Download className={`w-3.5 h-3.5 ${downloadingKit ? 'animate-bounce' : ''}`} />
                      <span>
                        {downloadingKit
                          ? `Downloading ${kitProgress > 0 ? `(${kitProgress}%)` : '...'}`
                          : 'Download Windows Build Kit (.zip)'}
                      </span>
                    </button>
                  </div>
                </div>

                <div className="p-3 rounded-lg bg-black/30 border border-black/30 text-xs space-y-2">
                  <div className="text-[11px] font-semibold text-amber-300">How to create the Windows Installer .exe on your PC:</div>
                  <ol className="list-decimal list-inside space-y-1 text-[var(--text-secondary)] text-[11px]">
                    <li>Download and extract <code className="text-sky-300 font-mono">{kitFileName}</code> to any folder.</li>
                    <li>Double-click <code className="text-emerald-400 font-mono font-semibold">build.bat</code> (or run PowerShell build script).</li>
                    <li>The automated installer tool will package <code className="text-[var(--text-main)] font-mono font-semibold">dist-electron\RJSP Download Manager-{appVersion}-x64.exe</code>!</li>
                  </ol>
                </div>
              </div>
            ) : (
              <div className="rounded-xl bg-[var(--bg-secondary)] border border-emerald-500/30 p-3.5 flex items-center gap-3">
                <div className="w-8 h-8 rounded-lg bg-emerald-500/20 border border-emerald-500/40 flex items-center justify-center shrink-0">
                  <Monitor className="w-4 h-4 text-emerald-400" />
                </div>
                <div>
                  <div className="text-xs font-semibold text-emerald-400">Native Windows Desktop Application Active</div>
                  <p className="text-[11px] text-[var(--text-secondary)] mt-0.5">
                    You are running the compiled Windows desktop application with native OS window controls, system tray, and registry integration.
                  </p>
                </div>
              </div>
            )}

            {/* Browser Extension Auto-Interception & Windows Registry Setup */}
            <div className="rounded-xl bg-[var(--bg-secondary)] border border-[var(--border)] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-lg bg-indigo-500/15 border border-indigo-500/35 flex items-center justify-center shrink-0">
                    <Globe className="w-4 h-4 text-indigo-400" />
                  </div>
                  <div>
                    <div className="text-xs font-semibold text-[var(--text-main)]">
                      Browser Auto-Interception &amp; Registry Setup
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      Capture Chrome, Edge, Brave &amp; Firefox downloads directly into RJSP Download Manager
                    </div>
                  </div>
                </div>
                {hostStatus?.installed ? (
                  <span className="text-[11px] font-medium text-emerald-400 flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Registered ({hostStatus.browsers.join(', ')})
                  </span>
                ) : null}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto] gap-2 items-end">
                <label className="space-y-1">
                  <span className="text-[11px] text-[var(--text-secondary)]">
                    Unpacked Chrome / Edge Extension ID (32 characters, optional)
                  </span>
                  <input
                    type="text"
                    value={extensionId}
                    onChange={(e) => setExtensionId(e.target.value)}
                    placeholder="e.g. abcdefghijklmnopabcdefghijklmnop (from chrome://extensions)"
                    className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[11px] text-[var(--text-main)]"
                  />
                </label>
                {native ? (
                  <button
                    type="button"
                    disabled={registeringHost}
                    onClick={() => void handleRegisterBrowserHost()}
                    className="vk-btn h-8 px-3.5 rounded-md bg-indigo-500 text-white font-semibold text-xs hover:bg-indigo-400 transition-colors disabled:opacity-60 whitespace-nowrap"
                  >
                    {registeringHost ? 'Registering…' : 'Register Native Host (Windows Registry)'}
                  </button>
                ) : (
                  <div className="h-8 px-3 rounded-md bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)] flex items-center">
                    Available in Windows app or PowerShell
                  </div>
                )}
              </div>

              <div className="p-2.5 rounded-lg bg-black/25 border border-black/25 text-[11px] text-[var(--text-secondary)] space-y-1">
                <div>1. Load <code className="text-indigo-300 font-mono">browser-extension/</code> unpacked in <code className="text-[var(--text-main)] font-mono">chrome://extensions</code> (or <code className="text-[var(--text-main)] font-mono">edge://extensions</code>) with Developer Mode on. Clicks work immediately over localhost with cookie &amp; filename forwarding.</div>
                <div>2. Toggle <span className="text-[var(--text-main)] font-medium">Auto-intercept browser downloads</span> and <span className="text-[var(--text-main)] font-medium">Forward cookies</span> inside the extension popup. Hold <span className="text-[var(--text-main)] font-medium">Alt</span> while clicking any link to let the browser download it instead.</div>
                <div>3. Optional: {native ? 'Paste the 32-character Extension ID above and click Register Native Host for native browser messaging.' : <>Run <code className="text-emerald-400 font-mono">powershell -ExecutionPolicy Bypass -File scripts\register-native-host.ps1 -ExtensionId &lt;32-char-id&gt;</code> for native browser messaging.</>}</div>
              </div>
            </div>

            <dl className="divide-y divide-[var(--border-subtle)] border-t border-b border-[var(--border-subtle)]">
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-[var(--text-muted)]">Platform / Arch</dt>
                <dd className="font-mono-tabular text-[var(--text-main)]">{runtime.platform} · {runtime.arch}</dd>
              </div>
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-[var(--text-muted)]">SQLite Database</dt>
                <dd className="font-mono-tabular text-[var(--text-main)] truncate max-w-[360px]" title={runtime.dbPath}>{runtime.dbPath}</dd>
              </div>
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-[var(--text-muted)]">Browser Integration</dt>
                <dd className="text-[var(--text-secondary)] text-right max-w-[380px]">
                  {runtime.browserIntegrationInstalled ? 'Installed' : runtime.browserIntegrationNote}
                </dd>
              </div>
              <div className="py-2.5 flex justify-between gap-4">
                <dt className="text-[var(--text-muted)]">BitTorrent Engine</dt>
                <dd className="text-[var(--text-secondary)] text-right max-w-[380px]">{runtime.torrentEngineNote}</dd>
              </div>
            </dl>

            <div className="text-[11px] text-[var(--text-muted)] space-y-1 font-mono-tabular">
              <div>Build Kit: build.bat · scripts/build-windows.ps1 · electron-builder.json</div>
              <div>Browser Host: browser-extension/ · electron/native-host/</div>
              <div>Master Icons: build/icons/icon.ico (16–256px) + PNG set</div>
            </div>
          </div>
        )}

        {tab === 'proxy' && (
          <div className="space-y-4 text-xs">
            <div className="flex items-start justify-between gap-4 pb-3 border-b border-[var(--border-subtle)]">
              <div className="flex items-start gap-2.5">
                <Shield className="w-4 h-4 text-cyan-400 mt-0.5 shrink-0" />
                <div>
                  <h2 className="text-sm font-semibold text-[var(--text-main)]">Proxy &amp; SOCKS5 Routing</h2>
                  <p className="text-[11px] text-[var(--text-secondary)] mt-0.5">
                    Route HTTP/HTTPS downloads, torrent trackers/WebSeeds, and RSS feed polling through an HTTP, HTTPS, or SOCKS5 proxy
                  </p>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={proxyDraft.enabled}
                onClick={() => void updateProxy({ enabled: !proxyDraft.enabled })}
                className={`vk-btn w-10 h-5 rounded-full relative shrink-0 transition-colors ${
                  proxyDraft.enabled ? 'bg-[var(--accent)]' : 'bg-[var(--bg-hover)]'
                }`}
              >
                <span
                  className={`w-4 h-4 rounded-full bg-white absolute top-0.5 transition-transform ${
                    proxyDraft.enabled ? 'translate-x-5' : 'translate-x-0.5'
                  }`}
                />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="space-y-1">
                <span className="text-[11px] text-[var(--text-secondary)]">Protocol</span>
                <select
                  value={proxyDraft.type}
                  onChange={(e) => void updateProxy({ type: e.target.value as ProxyType })}
                  className="w-full h-8 px-2 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
                >
                  <option value="socks5">SOCKS5</option>
                  <option value="http">HTTP CONNECT</option>
                  <option value="https">HTTPS CONNECT</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[11px] text-[var(--text-secondary)]">Host</span>
                <input
                  type="text"
                  value={proxyDraft.host}
                  onChange={(e) => void updateProxy({ host: e.target.value })}
                  placeholder="127.0.0.1"
                  className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] text-[var(--text-secondary)]">Port</span>
                <input
                  type="number"
                  min={1}
                  max={65535}
                  value={proxyDraft.port}
                  onChange={(e) => void updateProxy({ port: Number(e.target.value) || 1080 })}
                  className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
                />
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="space-y-1">
                <span className="text-[11px] text-[var(--text-secondary)]">Username (optional)</span>
                <input
                  type="text"
                  value={proxyDraft.username}
                  onChange={(e) => void updateProxy({ username: e.target.value })}
                  className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[11px] text-[var(--text-secondary)]">Password (optional)</span>
                <input
                  type="password"
                  value={proxyDraft.password}
                  onChange={(e) => void updateProxy({ password: e.target.value })}
                  className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
                />
              </label>
            </div>

            <label className="block space-y-1">
              <span className="text-[11px] text-[var(--text-secondary)]">Bypass Hosts (comma-separated, supports *.local)</span>
              <input
                type="text"
                value={proxyDraft.bypassHosts}
                onChange={(e) => void updateProxy({ bypassHosts: e.target.value })}
                placeholder="localhost, 127.0.0.1, *.local"
                className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
              />
            </label>

            <div className="pt-1 space-y-2">
              <div className="text-[11px] font-medium text-[var(--text-secondary)]">Apply proxy to:</div>
              <div className="flex flex-wrap gap-5">
                <label className="flex items-center gap-2 cursor-pointer text-[var(--text-main)]">
                  <input
                    type="checkbox"
                    checked={proxyDraft.applyToDirect}
                    onChange={(e) => void updateProxy({ applyToDirect: e.target.checked })}
                    className="accent-[var(--accent)]"
                  />
                  <span>Direct HTTP/HTTPS Downloads</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer text-[var(--text-main)]">
                  <input
                    type="checkbox"
                    checked={proxyDraft.applyToTorrents}
                    onChange={(e) => void updateProxy({ applyToTorrents: e.target.checked })}
                    className="accent-[var(--accent)]"
                  />
                  <span>Torrents (Trackers &amp; WebSeeds)</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer text-[var(--text-main)]">
                  <input
                    type="checkbox"
                    checked={proxyDraft.applyToRss}
                    onChange={(e) => void updateProxy({ applyToRss: e.target.checked })}
                    className="accent-[var(--accent)]"
                  />
                  <span>RSS Feeds</span>
                </label>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-[var(--border-subtle)]">
              <button
                type="button"
                disabled={testingProxy || !proxyDraft.host.trim()}
                onClick={() => {
                  setTestingProxy(true);
                  setProxyTestResult(null);
                  void api
                    .testProxy(proxyDraft)
                    .then((res) => {
                      setProxyTestResult(res);
                      onNotify(
                        res.ok ? `Proxy connected (${res.latencyMs} ms)` : res.error || 'Proxy test failed.',
                        res.ok ? 'success' : 'error',
                      );
                    })
                    .catch((err) => {
                      const msg = err instanceof Error ? err.message : 'Proxy test failed.';
                      setProxyTestResult({ ok: false, latencyMs: 0, error: msg });
                      onNotify(msg, 'error');
                    })
                    .finally(() => setTestingProxy(false));
                }}
                className="vk-btn h-8 px-3.5 rounded-md bg-cyan-500 text-slate-950 font-semibold hover:bg-cyan-400 disabled:opacity-50"
              >
                {testingProxy ? 'Testing…' : 'Test Proxy Connection'}
              </button>
              {proxyTestResult && (
                <span className={`text-xs font-mono-tabular ${proxyTestResult.ok ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {proxyTestResult.ok
                    ? `Reachable in ${proxyTestResult.latencyMs} ms`
                    : proxyTestResult.error || 'Connection failed'}
                </span>
              )}
            </div>
          </div>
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

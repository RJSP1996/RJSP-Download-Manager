import { useEffect, useState } from 'react';
import { CheckCircle2, Download, Globe, Monitor, Package, RefreshCw } from 'lucide-react';
import type { BrowserHostStatus, RuntimeInfo } from '../../shared/types';
import { desktopGetBrowserHostStatus, desktopRegisterBrowserHost } from '../../lib/desktop';
import { api, downloadBuildKitZip } from '../../lib/api';

interface DesktopIntegrationSectionProps {
  runtime: RuntimeInfo;
  native: boolean;
  onNotify: (msg: string, tone?: 'success' | 'info' | 'error') => void;
}

export function DesktopIntegrationSection({ runtime, native, onNotify }: DesktopIntegrationSectionProps) {
  const [rebuildingKit, setRebuildingKit] = useState(false);
  const [downloadingKit, setDownloadingKit] = useState(false);
  const [kitProgress, setKitProgress] = useState(0);
  const [extensionId, setExtensionId] = useState('');
  const [registeringHost, setRegisteringHost] = useState(false);
  const [hostStatus, setHostStatus] = useState<BrowserHostStatus | null>(runtime.browserHostDetails ?? null);

  const appVersion = runtime.appVersion || '1.20.0';
  const kitFileName = runtime.buildKit?.fileName || `rjsp-download-manager-v${appVersion}-windows-buildkit.zip`;
  const kitSizeLabel = runtime.buildKit?.fileSizeFormatted || '2.2 MB';

  useEffect(() => {
    if (native) {
      void desktopGetBrowserHostStatus().then((st) => setHostStatus(st));
    }
  }, [native]);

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

  return (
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

      {!native ? (
        <div className="rounded-xl bg-[var(--bg-secondary)] border border-[var(--accent)]/30 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-[var(--accent-soft)] border border-[var(--accent)]/30 flex items-center justify-center shrink-0">
                <Package className="w-4 h-4 text-[var(--accent)]" />
              </div>
              <div>
                <div className="text-xs font-semibold text-[var(--text-main)]">
                  Windows Installer &amp; Build Kit Package (.zip)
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
                <RefreshCw className={`w-3.5 h-3.5 ${rebuildingKit ? 'animate-spin text-[var(--accent)]' : ''}`} />
                <span>{rebuildingKit ? 'Packaging…' : 'Refresh Kit'}</span>
              </button>
              <button
                type="button"
                disabled={downloadingKit}
                onClick={() => void handleDownloadBuildKit()}
                className="vk-btn h-8 px-3.5 rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] font-semibold text-xs flex items-center gap-1.5 hover:brightness-110 transition-colors disabled:opacity-60"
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

          <div className="p-3 rounded-lg bg-[var(--bg-input)] border border-[var(--border-subtle)] text-xs space-y-2">
            <div className="text-[11px] font-semibold text-[var(--text-main)]">How to create the Windows Installer .exe on your PC:</div>
            <ol className="list-decimal list-inside space-y-1 text-[var(--text-secondary)] text-[11px]">
              <li>Download and extract <code className="text-[var(--accent)] font-mono-tabular">{kitFileName}</code> to any folder.</li>
              <li>Double-click <code className="text-[var(--success)] font-mono-tabular font-semibold">build.bat</code> (or run PowerShell build script).</li>
              <li>The automated installer tool will package <code className="text-[var(--text-main)] font-mono-tabular font-semibold">dist-electron\RJSP Download Manager-{appVersion}-x64.exe</code>!</li>
            </ol>
          </div>
        </div>
      ) : (
        <div className="rounded-xl bg-[var(--bg-secondary)] border border-[var(--success)]/30 p-3.5 flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-[var(--success)]/15 border border-[var(--success)]/35 flex items-center justify-center shrink-0">
            <Monitor className="w-4 h-4 text-[var(--success)]" />
          </div>
          <div>
            <div className="text-xs font-semibold text-[var(--success)]">Native Windows Desktop Application Active</div>
            <p className="text-[11px] text-[var(--text-secondary)] mt-0.5">
              You are running the compiled Windows desktop application with native OS window controls, system tray, and registry integration.
            </p>
          </div>
        </div>
      )}

      <div className="rounded-xl bg-[var(--bg-secondary)] border border-[var(--border-subtle)] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-[var(--bg-card)] border border-[var(--border)] flex items-center justify-center shrink-0">
              <Globe className="w-4 h-4 text-[var(--accent)]" />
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
            <span className="text-[11px] font-medium text-[var(--success)] flex items-center gap-1">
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
              className="vk-btn h-8 px-3.5 rounded-md bg-[var(--accent)] text-[var(--accent-contrast)] font-semibold text-xs hover:brightness-110 transition-colors disabled:opacity-60 whitespace-nowrap"
            >
              {registeringHost ? 'Registering…' : 'Register Native Host (Windows Registry)'}
            </button>
          ) : (
            <div className="h-8 px-3 rounded-md bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)] flex items-center">
              Available in Windows app or PowerShell
            </div>
          )}
        </div>

        <div className="p-2.5 rounded-lg bg-[var(--bg-input)] border border-[var(--border-subtle)] text-[11px] text-[var(--text-secondary)] space-y-1">
          <div>1. Load <code className="text-[var(--accent)] font-mono-tabular">browser-extension/</code> unpacked in <code className="text-[var(--text-main)] font-mono-tabular">chrome://extensions</code> (or <code className="text-[var(--text-main)] font-mono-tabular">edge://extensions</code>) with Developer Mode on. Clicks work immediately over localhost with cookie &amp; filename forwarding.</div>
          <div>2. Toggle <span className="text-[var(--text-main)] font-medium">Auto-intercept browser downloads</span> and <span className="text-[var(--text-main)] font-medium">Forward cookies</span> inside the extension popup. Hold <span className="text-[var(--text-main)] font-medium">Alt</span> while clicking any link to let the browser download it instead.</div>
          <div>3. Optional: {native ? 'Paste the 32-character Extension ID above and click Register Native Host for native browser messaging.' : <>Run <code className="text-[var(--success)] font-mono-tabular">powershell -ExecutionPolicy Bypass -File scripts\register-native-host.ps1 -ExtensionId &lt;32-char-id&gt;</code> for native browser messaging.</>}</div>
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
  );
}

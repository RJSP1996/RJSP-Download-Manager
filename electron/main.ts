import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, Notification, screen, shell, Tray } from 'electron';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { computeConstrainedWindowBounds, type ConstrainedWindowBounds } from '../src/shared/utils';

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const APP_ID = 'com.rjsp.downloadmanager';
const DEFAULT_PORT = 37419;

interface WindowBounds {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized?: boolean;
}

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let serverProcess: ChildProcess | null = null;
let isQuitting = false;
let isMiniMode = false;
let fullWindowBoundsBeforeMini: Electron.Rectangle | null = null;
let fullWindowWasMaximized = false;
let trayRefreshTimer: ReturnType<typeof setTimeout> | null = null;
let saveBoundsTimer: ReturnType<typeof setTimeout> | null = null;
let metricsEmitTimer: ReturnType<typeof setTimeout> | null = null;
let lastEmittedMetricsKey = '';
let lastTrayMenuKey = '';
let lastTrayWasActive = false;
let pendingMaximizeOnShow = false;
let windowShownOnce = false;
let showFallbackTimer: ReturnType<typeof setTimeout> | null = null;
let backendExitedPermanently = false;
let backendErrorMessage: string | null = null;
let backendLogDirReady = false;
let backendLogQueue: string[] = [];
let backendLogFlushing = false;
const backendLogBuffer: string[] = [];
const queuedExternalArgs: string[] = [...process.argv];

const getBoundsFile = () => path.join(app.getPath('userData'), 'window-bounds.json');

function getCurrentDisplayMetrics() {
  const display =
    mainWindow && !mainWindow.isDestroyed()
      ? screen.getDisplayMatching(mainWindow.getBounds())
      : screen.getPrimaryDisplay();
  return {
    scaleFactor: display.scaleFactor || 1,
    workAreaWidth: display.workArea.width,
    workAreaHeight: display.workArea.height,
    boundsWidth: display.bounds.width,
    boundsHeight: display.bounds.height,
  };
}

function loadWindowBounds(): ConstrainedWindowBounds {
  const primaryWorkArea = screen.getPrimaryDisplay().workArea;
  try {
    const raw = fs.readFileSync(getBoundsFile(), 'utf8');
    const saved = JSON.parse(raw) as WindowBounds;
    if (!saved || typeof saved.width !== 'number' || typeof saved.height !== 'number') {
      return computeConstrainedWindowBounds(null, primaryWorkArea);
    }

    const displays = screen.getAllDisplays();
    const matchedDisplay =
      typeof saved.x === 'number' && typeof saved.y === 'number'
        ? displays.find((d) => {
            const b = d.workArea;
            return (
              saved.x! >= b.x - 100 &&
              saved.x! < b.x + b.width - 80 &&
              saved.y! >= b.y - 40 &&
              saved.y! < b.y + b.height - 80
            );
          })
        : undefined;

    const targetDisplay = matchedDisplay ?? screen.getPrimaryDisplay();
    return computeConstrainedWindowBounds(
      {
        x: matchedDisplay ? saved.x : undefined,
        y: matchedDisplay ? saved.y : undefined,
        width: saved.width,
        height: saved.height,
        maximized: saved.maximized,
      },
      targetDisplay.workArea,
    );
  } catch {
    return computeConstrainedWindowBounds(null, primaryWorkArea);
  }
}

function enforceDisplayWorkAreaFit(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('display:metrics-changed', getCurrentDisplayMetrics());
  if (isMiniMode) return;

  const display = screen.getDisplayMatching(mainWindow.getBounds());
  const current = mainWindow.isMaximized() ? undefined : mainWindow.getBounds();
  const constrained = computeConstrainedWindowBounds(current, display.workArea);
  mainWindow.setMinimumSize(constrained.minWidth, constrained.minHeight);
  if (!mainWindow.isMaximized()) {
    mainWindow.setBounds({
      x: constrained.x,
      y: constrained.y,
      width: constrained.width,
      height: constrained.height,
    });
  }
}

function saveWindowBounds(): void {
  if (!mainWindow || mainWindow.isDestroyed() || isMiniMode) return;
  if (saveBoundsTimer) {
    clearTimeout(saveBoundsTimer);
    saveBoundsTimer = null;
  }
  try {
    const bounds = mainWindow.getNormalBounds();
    const payload: WindowBounds = {
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      maximized: mainWindow.isMaximized(),
    };
    fs.writeFileSync(getBoundsFile(), JSON.stringify(payload, null, 2), 'utf8');
  } catch {
    // Ignore write failure on shutdown
  }
}

function scheduleSaveWindowBounds(): void {
  if (!mainWindow || mainWindow.isDestroyed() || isMiniMode) return;
  if (saveBoundsTimer) clearTimeout(saveBoundsTimer);
  saveBoundsTimer = setTimeout(() => {
    saveBoundsTimer = null;
    saveWindowBounds();
  }, 250);
}

function resolveIconPath(): string {
  const candidates = [
    path.join(process.resourcesPath, 'icons', 'icon.ico'),
    path.join(__dirname, '..', 'build', 'icons', 'icon.ico'),
    path.join(__dirname, '..', 'public', 'app-icon.png'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return path.join(__dirname, '..', 'public', 'app-icon.png');
}

function resolveBundledFfmpegPath(): string | null {
  const exeName = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const candidates = [
    path.join(process.resourcesPath, 'ffmpeg', exeName),
    path.join(process.resourcesPath, 'bin', exeName),
    path.join(process.resourcesPath, 'app', 'node_modules', 'ffmpeg-static', exeName),
    path.join(process.resourcesPath, 'app.asar.unpacked', 'node_modules', 'ffmpeg-static', exeName),
    path.join(__dirname, '..', 'node_modules', 'ffmpeg-static', exeName),
    path.join(path.dirname(process.execPath), 'resources', 'ffmpeg', exeName),
    path.join(path.dirname(process.execPath), exeName),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function flushBackendLogQueue(): void {
  if (backendLogFlushing || backendLogQueue.length === 0) return;
  backendLogFlushing = true;
  const payload = backendLogQueue.join('');
  backendLogQueue = [];
  try {
    const logPath = path.join(app.getPath('userData'), 'backend.log');
    const ensureDir = backendLogDirReady
      ? Promise.resolve()
      : fs.promises.mkdir(path.dirname(logPath), { recursive: true }).then(() => {
          backendLogDirReady = true;
        });
    void ensureDir
      .then(() => fs.promises.appendFile(logPath, payload, 'utf8'))
      .catch(() => {
        // Ignore log file write error
      })
      .finally(() => {
        backendLogFlushing = false;
        if (backendLogQueue.length > 0) flushBackendLogQueue();
      });
  } catch {
    backendLogFlushing = false;
  }
}

function appendBackendLog(source: string, chunk: Buffer | string): void {
  const text = String(chunk || '').replace(/\r/g, '');
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const entry = `[${source}] ${trimmed}`;
    backendLogBuffer.push(entry);
    if (backendLogBuffer.length > 80) backendLogBuffer.shift();
  }
  backendLogQueue.push(text.endsWith('\n') ? text : `${text}\n`);
  if (backendLogQueue.length > 200) {
    backendLogQueue.splice(0, backendLogQueue.length - 200);
  }
  flushBackendLogQueue();
}

function resolvePreloadPath(): string {
  const cjsPath = path.join(__dirname, 'preload.cjs');
  if (fs.existsSync(cjsPath)) return cjsPath;
  const jsPath = path.join(__dirname, 'preload.js');
  if (fs.existsSync(jsPath)) return jsPath;
  return cjsPath;
}

function buildBackendEnv(): NodeJS.ProcessEnv {
  const bundledFfmpeg = resolveBundledFfmpegPath();
  return {
    ...process.env,
    NODE_ENV: 'production',
    PORT: String(DEFAULT_PORT),
    RJSP_ELECTRON: '1',
    RJSP_RESOURCES_PATH: process.resourcesPath,
    RJSP_DATA_DIR: path.join(app.getPath('userData'), 'data'),
    RJSP_DOWNLOADS_DIR: path.join(app.getPath('downloads'), 'RJSP Downloads'),
    ...(bundledFfmpeg ? { FFMPEG_PATH: bundledFfmpeg, FFMPEG_BIN: bundledFfmpeg } : {}),
  };
}

function spawnBundledServer(
  bundledServer: string,
  mode: 'electron-sqlite-flag' | 'electron-plain' | 'system-node',
): void {
  const baseEnv = buildBackendEnv();
  const cmd = mode === 'system-node' ? 'node' : process.execPath;
  const args = mode === 'electron-sqlite-flag' ? ['--experimental-sqlite', bundledServer] : [bundledServer];
  const env = mode === 'system-node' ? baseEnv : { ...baseEnv, ELECTRON_RUN_AS_NODE: '1' };

  let combinedOutput = '';
  const child = spawn(cmd, args, {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  serverProcess = child;

  child.stdout?.on('data', (chunk: Buffer) => {
    const str = chunk.toString('utf8');
    combinedOutput = (combinedOutput + str).slice(-4000);
    appendBackendLog('stdout', str);
  });
  child.stderr?.on('data', (chunk: Buffer) => {
    const str = chunk.toString('utf8');
    combinedOutput = (combinedOutput + str).slice(-4000);
    appendBackendLog('stderr', str);
  });
  child.on('error', (err) => {
    appendBackendLog('spawn-error', err.message);
    if (serverProcess === child) serverProcess = null;
    if (!isQuitting) {
      if (mode === 'electron-sqlite-flag') {
        spawnBundledServer(bundledServer, 'electron-plain');
      } else if (mode === 'electron-plain') {
        spawnBundledServer(bundledServer, 'system-node');
      } else {
        backendExitedPermanently = true;
        backendErrorMessage = `Failed to start local engine: ${err.message}`;
      }
    }
  });
  child.on('exit', (code, signal) => {
    if (serverProcess === child) serverProcess = null;
    if (isQuitting) return;
    appendBackendLog('exit', `code=${code ?? 'null'} signal=${signal ?? 'null'} mode=${mode}`);
    const lower = combinedOutput.toLowerCase();
    if (
      mode === 'electron-sqlite-flag' &&
      (lower.includes('bad option') || lower.includes('unknown option') || lower.includes('--experimental-sqlite'))
    ) {
      spawnBundledServer(bundledServer, 'electron-plain');
      return;
    }
    if (
      mode !== 'system-node' &&
      (lower.includes('err_unknown_builtin_module') || lower.includes('node:sqlite'))
    ) {
      spawnBundledServer(bundledServer, 'system-node');
      return;
    }
    backendExitedPermanently = true;
    backendErrorMessage = `Local download engine exited unexpectedly (code ${code ?? 'unknown'}).`;
  });
}

function startBackendServer(): void {
  backendExitedPermanently = false;
  backendErrorMessage = null;
  backendLogBuffer.length = 0;

  if (serverProcess && !serverProcess.killed) {
    try {
      serverProcess.kill();
    } catch {
      // ignore
    }
    serverProcess = null;
  }

  const bundledServer = path.join(__dirname, 'server.mjs');
  const serverEntry = path.join(__dirname, '..', 'server.ts');

  if (fs.existsSync(bundledServer)) {
    spawnBundledServer(bundledServer, 'electron-sqlite-flag');
    return;
  }

  const env = buildBackendEnv();
  const tsxBin = path.join(__dirname, '..', 'node_modules', '.bin', process.platform === 'win32' ? 'tsx.cmd' : 'tsx');
  const child = spawn(tsxBin, [serverEntry], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    shell: process.platform === 'win32',
  });
  serverProcess = child;
  child.stdout?.on('data', (chunk: Buffer) => appendBackendLog('stdout', chunk));
  child.stderr?.on('data', (chunk: Buffer) => appendBackendLog('stderr', chunk));
  child.on('exit', (code) => {
    if (serverProcess === child) serverProcess = null;
    if (!isQuitting) {
      backendExitedPermanently = true;
      backendErrorMessage = `Local dev engine exited (code ${code ?? 'unknown'}).`;
    }
  });
}

async function waitForServer(timeoutMs = 15000): Promise<{ ok: boolean; error?: string }> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (backendExitedPermanently) {
      return { ok: false, error: backendErrorMessage || 'Local download engine exited before becoming ready.' };
    }
    try {
      const res = await fetch(`http://127.0.0.1:${DEFAULT_PORT}/api/health`, {
        signal: AbortSignal.timeout(800),
      });
      if (res.ok) return { ok: true };
    } catch {
      // Wait and retry
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  return {
    ok: false,
    error: backendErrorMessage || `Timed out waiting for local engine on port ${DEFAULT_PORT}.`,
  };
}

function formatTrayRate(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return '0 B/s';
  if (bps < 1024) return `${Math.round(bps)} B/s`;
  if (bps < 1024 * 1024) return `${(bps / 1024).toFixed(1)} KB/s`;
  return `${(bps / (1024 * 1024)).toFixed(2)} MB/s`;
}

function setMiniModeState(enabled: boolean, notifyRenderer = false): boolean {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (enabled && !isMiniMode) {
    fullWindowWasMaximized = mainWindow.isMaximized();
    if (fullWindowWasMaximized) mainWindow.unmaximize();
    fullWindowBoundsBeforeMini = mainWindow.getBounds();
    isMiniMode = true;
    const wa = screen.getDisplayMatching(mainWindow.getBounds()).workArea;
    const miniWidth = Math.min(400, Math.max(300, Math.round(wa.width * 0.34)));
    const miniHeight = Math.min(210, Math.max(168, Math.round(wa.height * 0.28)));
    mainWindow.setMinimumSize(Math.min(300, miniWidth), Math.min(168, miniHeight));
    mainWindow.setBounds({
      x: Math.max(wa.x, wa.x + wa.width - miniWidth - 16),
      y: Math.max(wa.y, wa.y + wa.height - miniHeight - 16),
      width: miniWidth,
      height: miniHeight,
    });
    mainWindow.setAlwaysOnTop(true, 'floating');
    mainWindow.show();
    if (notifyRenderer) mainWindow.webContents.send('tray:mini-mode-changed', true);
    void refreshTrayMenu(true);
    return true;
  }
  if (!enabled && isMiniMode) {
    isMiniMode = false;
    mainWindow.setAlwaysOnTop(false);
    const wa = screen.getDisplayMatching(mainWindow.getBounds()).workArea;
    const restored = computeConstrainedWindowBounds(fullWindowBoundsBeforeMini, wa);
    mainWindow.setMinimumSize(restored.minWidth, restored.minHeight);
    mainWindow.setBounds({
      x: restored.x,
      y: restored.y,
      width: restored.width,
      height: restored.height,
    });
    if (fullWindowWasMaximized) {
      mainWindow.maximize();
    }
    mainWindow.show();
    if (notifyRenderer) mainWindow.webContents.send('tray:mini-mode-changed', false);
    void refreshTrayMenu(true);
    return false;
  }
  return isMiniMode;
}

async function postApiAction(endpoint: string, method = 'POST', body?: unknown): Promise<void> {
  try {
    await fetch(`http://127.0.0.1:${DEFAULT_PORT}${endpoint}`, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    void refreshTrayMenu(true);
  } catch {
    // Ignore transient API error from tray
  }
}

function buildTrayMenu(stats?: {
  activeCount: number;
  downBps: number;
  upBps: number;
  limitKbps: number;
  activeConversions?: number;
  proxyEnabled?: boolean;
}): void {
  if (!tray) return;
  const activeCount = stats?.activeCount ?? 0;
  const downBps = stats?.downBps ?? 0;
  const upBps = stats?.upBps ?? 0;
  const limitKbps = stats?.limitKbps ?? 0;
  const activeConversions = stats?.activeConversions ?? 0;
  const proxyEnabled = Boolean(stats?.proxyEnabled);

  const transferParts: string[] = [];
  if (activeCount > 0 || downBps > 0 || upBps > 0) {
    transferParts.push(`↓ ${formatTrayRate(downBps)}`, `↑ ${formatTrayRate(upBps)}`, `${activeCount} active`);
  } else {
    transferParts.push('Idle');
  }
  if (activeConversions > 0) {
    transferParts.push(`${activeConversions} converting`);
  }
  if (proxyEnabled) {
    transferParts.push('[Proxy ON]');
  }
  const statusLabel = transferParts.join(' · ');

  tray.setToolTip(`RJSP Download Manager\n${statusLabel}`);

  const speedPresets = [
    { label: 'Unlimited', kbps: 0 },
    { label: '1 MB/s (1024 KB/s)', kbps: 1024 },
    { label: '2 MB/s (2048 KB/s)', kbps: 2048 },
    { label: '5 MB/s (5120 KB/s)', kbps: 5120 },
    { label: '10 MB/s (10240 KB/s)', kbps: 10240 },
  ];

  const menuKey = `${statusLabel}|${limitKbps}|${isMiniMode}|${proxyEnabled}|${mainWindow?.isVisible() ? 1 : 0}`;
  if (menuKey === lastTrayMenuKey) return;
  lastTrayMenuKey = menuKey;

  const navigateTo = (section: string) => {
    if (isMiniMode) setMiniModeState(false, true);
    showMainWindow();
    mainWindow?.webContents.send('tray:navigate', section);
  };

  const menu = Menu.buildFromTemplate([
    { label: statusLabel, enabled: false },
    { type: 'separator' },
    {
      label: mainWindow && mainWindow.isVisible() ? 'Hide RJSP Download Manager' : 'Show RJSP Download Manager',
      click: () => {
        if (mainWindow && mainWindow.isVisible() && !mainWindow.isMinimized()) {
          mainWindow.hide();
          void refreshTrayMenu(true);
        } else {
          showMainWindow();
          void refreshTrayMenu(true);
        }
      },
    },
    {
      label: 'New Download…',
      click: () => {
        if (isMiniMode) setMiniModeState(false, true);
        showMainWindow();
        mainWindow?.webContents.send('tray:open-add-modal');
      },
    },
    {
      label: isMiniMode ? 'Restore Full Window' : 'Mini Speed Overlay',
      click: () => {
        setMiniModeState(!isMiniMode, true);
      },
    },
    { type: 'separator' },
    {
      label: 'Go to Section',
      submenu: [
        { label: 'Dashboard', click: () => navigateTo('dashboard') },
        { label: 'All Downloads', click: () => navigateTo('all') },
        { label: 'BitTorrent', click: () => navigateTo('torrents') },
        { label: 'Auto-Rules', click: () => navigateTo('rules') },
        { label: 'RSS Feeds', click: () => navigateTo('rss') },
        { label: 'Media Converter Queue', click: () => navigateTo('converter') },
        { label: 'Analytics', click: () => navigateTo('analytics') },
        { label: 'Settings', click: () => navigateTo('settings') },
      ],
    },
    {
      label: 'Check RSS Feeds Now',
      click: () => void postApiAction('/api/rss/check-all'),
    },
    {
      label: proxyEnabled ? 'Proxy: Enabled' : 'Proxy: Disabled',
      click: () =>
        void postApiAction('/api/settings', 'PUT', {
          proxy: { enabled: !proxyEnabled },
        }).then(() => refreshTrayMenu(true)),
    },
    { type: 'separator' },
    {
      label: 'Resume All',
      click: () => void postApiAction('/api/downloads/resume-all'),
    },
    {
      label: 'Pause All',
      click: () => void postApiAction('/api/downloads/pause-all'),
    },
    {
      label: limitKbps > 0 ? `Speed Cap (${limitKbps} KB/s)` : 'Speed Cap (Unlimited)',
      submenu: speedPresets.map((preset) => ({
        label: preset.label,
        type: 'radio' as const,
        checked: limitKbps === preset.kbps,
        click: () => void postApiAction('/api/settings', 'PUT', { globalDownloadLimitKbps: preset.kbps }),
      })),
    },
    { type: 'separator' },
    {
      label: 'Quit RJSP Download Manager',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
}

async function refreshTrayMenu(force = false): Promise<void> {
  if (!tray) return;
  if (force) lastTrayMenuKey = '';
  try {
    const res = await fetch(`http://127.0.0.1:${DEFAULT_PORT}/api/extension/status`, {
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) return;
    const status = (await res.json()) as {
      activeDownloads?: number;
      activeTorrents?: number;
      seedingTorrents?: number;
      totalDownloadBps?: number;
      totalUploadBps?: number;
      activeConversions?: number;
      globalDownloadLimitKbps?: number;
      proxy?: { enabled?: boolean; host?: string };
    };
    const activeCount =
      (status.activeDownloads ?? 0) +
      (status.activeTorrents ?? 0) +
      (status.seedingTorrents ?? 0);
    lastTrayWasActive = activeCount > 0 || (status.activeConversions ?? 0) > 0;
    buildTrayMenu({
      activeCount,
      downBps: status.totalDownloadBps ?? 0,
      upBps: status.totalUploadBps ?? 0,
      limitKbps: status.globalDownloadLimitKbps ?? 0,
      activeConversions: status.activeConversions ?? 0,
      proxyEnabled: Boolean(status.proxy?.enabled && status.proxy?.host),
    });
  } catch {
    lastTrayWasActive = false;
    if (force) buildTrayMenu();
  }
}

function scheduleNextTrayRefresh(): void {
  if (trayRefreshTimer) {
    clearTimeout(trayRefreshTimer);
    trayRefreshTimer = null;
  }
  if (!tray || isQuitting) return;
  const visible = Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized());
  // Poll promptly when transfers are running; back off when completely idle to save CPU
  const delayMs = lastTrayWasActive ? 3000 : visible ? 8000 : 12000;
  trayRefreshTimer = setTimeout(() => {
    trayRefreshTimer = null;
    void refreshTrayMenu().finally(() => {
      scheduleNextTrayRefresh();
    });
  }, delayMs);
}

function createTray(iconPath: string): void {
  const image = nativeImage.createFromPath(iconPath);
  tray = new Tray(image);
  buildTrayMenu();
  tray.on('double-click', () => showMainWindow());
  scheduleNextTrayRefresh();
}

function showMainWindow(): void {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

async function handleExternalLaunchArgs(args: string[]): Promise<void> {
  for (const rawArg of args) {
    if (typeof rawArg !== 'string') continue;
    let arg = rawArg.trim();
    if (!arg) continue;
    if ((arg.startsWith('"') && arg.endsWith('"')) || (arg.startsWith("'") && arg.endsWith("'"))) {
      arg = arg.slice(1, -1).trim();
    }
    if (/^magnet:\/\/\??/i.test(arg)) {
      arg = arg.replace(/^magnet:\/\/\??/i, 'magnet:?');
    }
    if (arg.toLowerCase().startsWith('magnet:?') || arg.includes('xt=urn:btih:')) {
      try {
        const resp = await fetch(`http://127.0.0.1:${DEFAULT_PORT}/api/downloads/intercept`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: arg, source: 'os-protocol' }),
        });
        const data = (await resp.json().catch(() => ({}))) as { prompted?: boolean };
        mainWindow?.webContents.send('external:torrent-opened', {
          type: 'magnet',
          value: arg,
          prompted: Boolean(data?.prompted),
        });
      } catch {
        // Ignore if server unavailable or duplicate
      }
      if (isMiniMode) setMiniModeState(false, true);
      showMainWindow();
    } else if (arg.toLowerCase().endsWith('.torrent') && fs.existsSync(arg)) {
      try {
        const contentBase64 = fs.readFileSync(arg).toString('base64');
        await fetch(`http://127.0.0.1:${DEFAULT_PORT}/api/torrents/upload`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contentBase64 }),
        });
        mainWindow?.webContents.send('external:torrent-opened', { type: 'torrent-file', value: path.basename(arg) });
      } catch {
        // Ignore invalid/duplicate .torrent
      }
      showMainWindow();
    }
  }
}

function registerIpcHandlers(): void {
  ipcMain.handle('window:minimize', () => mainWindow?.minimize());
  ipcMain.handle('window:maximize-or-restore', () => {
    if (!mainWindow) return false;
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
      return false;
    }
    mainWindow.maximize();
    return true;
  });
  ipcMain.handle('window:is-maximized', () => mainWindow?.isMaximized() ?? false);
  ipcMain.handle('window:close', () => mainWindow?.close());
  ipcMain.handle('window:focus', () => {
    if (isMiniMode) setMiniModeState(false, true);
    showMainWindow();
  });
  ipcMain.handle('screen:get-metrics', () => getCurrentDisplayMetrics());

  ipcMain.handle('dialog:select-folder', async (_evt, defaultPath?: string) => {
    if (!mainWindow) return null;
    const res = await dialog.showOpenDialog(mainWindow, {
      defaultPath,
      properties: ['openDirectory', 'createDirectory'],
    });
    return res.canceled ? null : (res.filePaths[0] ?? null);
  });

  ipcMain.handle('shell:open-path', async (_evt, targetPath: string) => {
    const err = await shell.openPath(targetPath);
    return err ? { ok: false, error: err } : { ok: true };
  });

  ipcMain.handle('shell:show-in-folder', (_evt, targetPath: string) => {
    shell.showItemInFolder(targetPath);
    return { ok: true };
  });

  ipcMain.handle('notify:show', (_evt, title: string, body: string) => {
    if (Notification.isSupported()) {
      new Notification({ title, body, icon: resolveIconPath() }).show();
    }
  });

  ipcMain.handle('autostart:set', (_evt, enabled: boolean) => {
    app.setLoginItemSettings({ openAtLogin: enabled });
    return app.getLoginItemSettings().openAtLogin;
  });

  ipcMain.handle('clipboard:read-text', () => clipboard.readText());
  ipcMain.handle('app:get-version', () => app.getVersion());
  ipcMain.handle('browser:host-status', () => getBrowserHostStatus());
  ipcMain.handle('browser:register-host', (_evt, extensionId?: string) => registerBrowserHost(extensionId));

  ipcMain.handle('window:set-progress-bar', (_evt, progress: number) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const clamped = !Number.isFinite(progress) || progress < 0 ? -1 : Math.min(1, progress);
    mainWindow.setProgressBar(clamped);
  });

  ipcMain.handle('window:set-mini-mode', (_evt, enabled: boolean) => {
    return setMiniModeState(Boolean(enabled), false);
  });

  ipcMain.handle('dialog:select-torrent-source', async (_evt, mode: 'file' | 'folder') => {
    if (!mainWindow) return null;
    const res = await dialog.showOpenDialog(mainWindow, {
      properties: mode === 'folder' ? ['openDirectory'] : ['openFile'],
    });
    return res.canceled ? null : (res.filePaths[0] ?? null);
  });

  ipcMain.handle(
    'system:run-queue-action',
    async (_evt, action: string, scriptPath?: string): Promise<{ ok: boolean; message: string }> => {
      if (action === 'none' || !action) {
        return { ok: true, message: 'No action configured.' };
      }
      if (action === 'shutdown') {
        if (process.platform !== 'win32') {
          return { ok: false, message: 'System shutdown action is only supported on Windows.' };
        }
        try {
          const child = spawn('shutdown', ['/s', '/t', '30'], {
            shell: false,
            detached: true,
            windowsHide: true,
            stdio: 'ignore',
          });
          child.unref();
          return { ok: true, message: 'Windows shutdown scheduled in 30 seconds (run shutdown /a to cancel).' };
        } catch (err) {
          return { ok: false, message: err instanceof Error ? err.message : 'Failed to schedule shutdown.' };
        }
      }
      if (action === 'sleep') {
        if (process.platform !== 'win32') {
          return { ok: false, message: 'System sleep action is only supported on Windows.' };
        }
        try {
          const child = spawn('rundll32.exe', ['powrprof.dll,SetSuspendState', '0,1,0'], {
            shell: false,
            detached: true,
            windowsHide: true,
            stdio: 'ignore',
          });
          child.unref();
          return { ok: true, message: 'Entering sleep mode…' };
        } catch (err) {
          return { ok: false, message: err instanceof Error ? err.message : 'Failed to sleep PC.' };
        }
      }
      if (action === 'script') {
        const cleanPath = typeof scriptPath === 'string' ? scriptPath.trim() : '';
        if (!cleanPath) {
          return { ok: false, message: 'No custom script path configured.' };
        }
        try {
          const resolved = path.resolve(cleanPath);
          const stat = fs.statSync(resolved);
          if (!stat.isFile()) {
            return { ok: false, message: 'Configured script path is not a regular file.' };
          }
          const child = spawn(resolved, [], {
            shell: false,
            detached: true,
            windowsHide: true,
            stdio: 'ignore',
          });
          child.unref();
          return { ok: true, message: `Launched ${path.basename(resolved)}.` };
        } catch (err) {
          return { ok: false, message: err instanceof Error ? err.message : 'Failed to run custom script.' };
        }
      }
      return { ok: false, message: 'Unsupported queue completion action.' };
    },
  );

  ipcMain.handle('app:retry-backend', async () => {
    if (!serverProcess || backendExitedPermanently) {
      startBackendServer();
    }
    const status = await waitForServer(12000);
    if (status.ok && mainWindow && !mainWindow.isDestroyed()) {
      await mainWindow.loadURL(`http://127.0.0.1:${DEFAULT_PORT}`);
      return { ok: true };
    }
    return { ok: false, error: status.error || 'Local engine is still unavailable.' };
  });
}

const NATIVE_HOST_NAME = 'com.vektor.downloadmanager';
const CHROMIUM_REG_TARGETS = [
  { browser: 'Chrome', key: `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${NATIVE_HOST_NAME}` },
  { browser: 'Edge', key: `HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\${NATIVE_HOST_NAME}` },
  { browser: 'Brave', key: `HKCU\\Software\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts\\${NATIVE_HOST_NAME}` },
];
const FIREFOX_REG_KEY = `HKCU\\Software\\Mozilla\\NativeMessagingHosts\\${NATIVE_HOST_NAME}`;

function resolveNativeHostSource(): string {
  const candidates = [
    path.join(process.resourcesPath, 'native-host', 'vektor-host.cjs'),
    path.join(__dirname, '..', 'electron', 'native-host', 'vektor-host.cjs'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return candidates[1];
}

function getNativeHostDir(): string {
  return path.join(app.getPath('appData'), 'RJSP-Download-Manager', 'native-host');
}

async function getBrowserHostStatus(): Promise<{
  supported: boolean;
  installed: boolean;
  browsers: string[];
  hostPath: string;
  message: string;
}> {
  if (process.platform !== 'win32') {
    return {
      supported: false,
      installed: false,
      browsers: [],
      hostPath: '',
      message: 'Windows Registry native host registration is only available on Windows.',
    };
  }
  const hostDir = getNativeHostDir();
  const cmdPath = path.join(hostDir, 'vektor-host.cmd');
  const registeredBrowsers: string[] = [];

  for (const target of [...CHROMIUM_REG_TARGETS, { browser: 'Firefox', key: FIREFOX_REG_KEY }]) {
    try {
      await execFileAsync('reg.exe', ['QUERY', target.key, '/ve'], { windowsHide: true });
      registeredBrowsers.push(target.browser);
    } catch {
      // Not yet registered for this browser
    }
  }

  const installed = registeredBrowsers.length > 0 && fs.existsSync(cmdPath);
  return {
    supported: true,
    installed,
    browsers: registeredBrowsers,
    hostPath: cmdPath,
    message: installed
      ? `Native messaging host registered for ${registeredBrowsers.join(', ')}.`
      : 'Native messaging host is not yet registered in HKCU Registry.',
  };
}

async function registerBrowserHost(extensionId?: string): Promise<{
  ok: boolean;
  browsers: string[];
  message: string;
}> {
  if (process.platform !== 'win32') {
    return {
      ok: false,
      browsers: [],
      message: 'Native messaging Windows Registry setup requires Windows 10/11.',
    };
  }
  try {
    const srcScript = resolveNativeHostSource();
    if (!fs.existsSync(srcScript)) {
      return { ok: false, browsers: [], message: `Missing native host script at ${srcScript}` };
    }

    const hostDir = getNativeHostDir();
    fs.mkdirSync(hostDir, { recursive: true });

    const dstScript = path.join(hostDir, 'vektor-host.cjs');
    fs.copyFileSync(srcScript, dstScript);

    const cmdPath = path.join(hostDir, 'vektor-host.cmd');
    const cmdContent = `@echo off\r\nset "ELECTRON_RUN_AS_NODE=1"\r\n"${process.execPath}" "${dstScript}" %*\r\n`;
    fs.writeFileSync(cmdPath, cmdContent, 'ascii');

    const cleanId = typeof extensionId === 'string' ? extensionId.trim().toLowerCase() : '';
    const validChromeId = /^[a-p]{32}$/.test(cleanId) ? cleanId : 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const chromeManifestPath = path.join(hostDir, `${NATIVE_HOST_NAME}.chrome.json`);
    const firefoxManifestPath = path.join(hostDir, `${NATIVE_HOST_NAME}.firefox.json`);

    fs.writeFileSync(
      chromeManifestPath,
      JSON.stringify(
        {
          name: NATIVE_HOST_NAME,
          description: 'RJSP Download Manager Native Messaging Host',
          path: cmdPath,
          type: 'stdio',
          allowed_origins: [`chrome-extension://${validChromeId}/`],
        },
        null,
        2,
      ),
      'utf8',
    );

    fs.writeFileSync(
      firefoxManifestPath,
      JSON.stringify(
        {
          name: NATIVE_HOST_NAME,
          description: 'RJSP Download Manager Native Messaging Host',
          path: cmdPath,
          type: 'stdio',
          allowed_extensions: ['rjsp-download-manager@rjsp.local'],
        },
        null,
        2,
      ),
      'utf8',
    );

    const browsers: string[] = [];
    for (const target of CHROMIUM_REG_TARGETS) {
      await execFileAsync('reg.exe', ['ADD', target.key, '/ve', '/t', 'REG_SZ', '/d', chromeManifestPath, '/f'], {
        windowsHide: true,
      });
      browsers.push(target.browser);
    }
    await execFileAsync('reg.exe', ['ADD', FIREFOX_REG_KEY, '/ve', '/t', 'REG_SZ', '/d', firefoxManifestPath, '/f'], {
      windowsHide: true,
    });
    browsers.push('Firefox');

    // Register Windows magnet protocol handler in HKCU
    try {
      const magnetKey = 'HKCU\\Software\\Classes\\magnet';
      const magnetCmdKey = 'HKCU\\Software\\Classes\\magnet\\shell\\open\\command';
      await execFileAsync('reg.exe', ['ADD', magnetKey, '/ve', '/t', 'REG_SZ', '/d', 'URL:BitTorrent Magnet Link', '/f'], { windowsHide: true });
      await execFileAsync('reg.exe', ['ADD', magnetKey, '/v', 'URL Protocol', '/t', 'REG_SZ', '/d', '', '/f'], { windowsHide: true });
      await execFileAsync('reg.exe', ['ADD', magnetCmdKey, '/ve', '/t', 'REG_SZ', '/d', `"${process.execPath}" "%1"`, '/f'], { windowsHide: true });
    } catch {
      // Non-fatal if HKCU classes cannot be written
    }

    return {
      ok: true,
      browsers,
      message:
        cleanId && /^[a-p]{32}$/.test(cleanId)
          ? `Registered Native Host for ${browsers.join(', ')} with extension ID ${cleanId}.`
          : `Registered Native Host for ${browsers.join(', ')}. Enter your 32-char unpacked Chrome/Edge ID if needed.`,
    };
  } catch (err) {
    return {
      ok: false,
      browsers: [],
      message: err instanceof Error ? err.message : 'Failed to register native messaging host.',
    };
  }
}

function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showWindowSafely(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (showFallbackTimer) {
    clearTimeout(showFallbackTimer);
    showFallbackTimer = null;
  }
  if (!windowShownOnce || !mainWindow.isVisible()) {
    windowShownOnce = true;
    mainWindow.show();
    if (pendingMaximizeOnShow) {
      pendingMaximizeOnShow = false;
      mainWindow.maximize();
    }
    mainWindow.focus();
  }
}

async function loadRecoveryPage(title: string, message: string, details?: string): Promise<void> {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const logTail = details || backendLogBuffer.slice(-18).join('\n');
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>RJSP Download Manager — Recovery</title>
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0; height: 100vh; display: flex; flex-direction: column;
    background: #17191d; color: #f3f4f6;
    font-family: "Segoe UI", system-ui, -apple-system, sans-serif;
  }
  header {
    height: 44px; padding: 0 14px; display: flex; align-items: center; justify-content: space-between;
    background: #111317; border-bottom: 1px solid #2b303a; -webkit-app-region: drag;
    font-size: 13px; font-weight: 600;
  }
  header button {
    -webkit-app-region: no-drag; background: #242830; color: #e5e7eb; border: 1px solid #343a43;
    border-radius: 6px; padding: 4px 10px; font-size: 12px; cursor: pointer;
  }
  main {
    flex: 1; display: flex; align-items: center; justify-content: center; padding: 24px;
  }
  .card {
    width: 100%; max-width: 540px; background: #202329; border: 1px solid #343a43;
    border-radius: 12px; padding: 24px;
  }
  h1 { margin: 0 0 8px; font-size: 16px; }
  p { margin: 0 0 16px; font-size: 13px; color: #9ca3af; line-height: 1.5; }
  pre {
    margin: 0 0 16px; padding: 12px; border-radius: 8px; background: #14161a; border: 1px solid #2b303a;
    color: #cbd5e1; font-family: Consolas, monospace; font-size: 11px; max-height: 180px;
    overflow: auto; white-space: pre-wrap; word-break: break-word;
  }
  .actions { display: flex; gap: 10px; align-items: center; }
  .primary {
    background: #38bdf8; color: #0b1120; border: 0; border-radius: 8px;
    padding: 8px 16px; font-size: 13px; font-weight: 600; cursor: pointer;
  }
  .secondary {
    background: #2b303a; color: #e5e7eb; border: 1px solid #3b4250; border-radius: 8px;
    padding: 8px 14px; font-size: 13px; cursor: pointer;
  }
</style>
</head>
<body>
  <header>
    <span>RJSP Download Manager</span>
    <button onclick="window.vektorDesktop?.close?.()">Close</button>
  </header>
  <main>
    <div class="card">
      <h1>${escapeHtmlText(title)}</h1>
      <p>${escapeHtmlText(message)}</p>
      ${logTail ? `<pre>${escapeHtmlText(logTail)}</pre>` : ''}
      <div class="actions">
        <button id="retryBtn" class="primary">Retry Startup</button>
        <button class="secondary" onclick="window.location.href='http://127.0.0.1:${DEFAULT_PORT}'">Reload App</button>
      </div>
    </div>
  </main>
  <script>
    const btn = document.getElementById('retryBtn');
    btn?.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = 'Restarting Engine…';
      try {
        if (window.vektorDesktop?.retryBackend) {
          const res = await window.vektorDesktop.retryBackend();
          if (!res?.ok) {
            btn.disabled = false;
            btn.textContent = 'Retry Startup';
          }
        } else {
          window.location.href = 'http://127.0.0.1:${DEFAULT_PORT}';
        }
      } catch {
        window.location.href = 'http://127.0.0.1:${DEFAULT_PORT}';
      }
    });
  </script>
</body>
</html>`;
  await mainWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  showWindowSafely();
}

async function createMainWindow(initialBootError?: string | null): Promise<void> {
  const iconPath = resolveIconPath();
  const bounds = loadWindowBounds();
  pendingMaximizeOnShow = Boolean(bounds.maximized);
  windowShownOnce = false;

  mainWindow = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    minWidth: bounds.minWidth,
    minHeight: bounds.minHeight,
    frame: false,
    show: false,
    backgroundColor: '#17191D',
    icon: iconPath,
    title: 'RJSP Download Manager',
    webPreferences: {
      preload: resolvePreloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const emitDisplayMetrics = (force = false) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const metrics = getCurrentDisplayMetrics();
    const key = `${metrics.scaleFactor}|${metrics.workAreaWidth}x${metrics.workAreaHeight}|${metrics.boundsWidth}x${metrics.boundsHeight}`;
    if (!force && key === lastEmittedMetricsKey) return;
    lastEmittedMetricsKey = key;
    mainWindow.webContents.send('display:metrics-changed', metrics);
  };

  const scheduleEmitDisplayMetrics = () => {
    if (metricsEmitTimer) return;
    metricsEmitTimer = setTimeout(() => {
      metricsEmitTimer = null;
      emitDisplayMetrics();
    }, 100);
  };

  mainWindow.on('maximize', () => {
    mainWindow?.webContents.send('window:state', { maximized: true });
    emitDisplayMetrics(true);
  });
  mainWindow.on('unmaximize', () => {
    mainWindow?.webContents.send('window:state', { maximized: false });
    emitDisplayMetrics(true);
  });
  mainWindow.on('resize', () => {
    scheduleSaveWindowBounds();
    scheduleEmitDisplayMetrics();
  });
  mainWindow.on('move', () => {
    scheduleSaveWindowBounds();
    scheduleEmitDisplayMetrics();
  });

  const applyCrispZoomAndShow = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.setZoomFactor(1);
    void mainWindow.webContents.setVisualZoomLevelLimits(1, 1);
    emitDisplayMetrics();
  };

  mainWindow.webContents.on('dom-ready', applyCrispZoomAndShow);
  mainWindow.webContents.on('did-finish-load', () => {
    applyCrispZoomAndShow();
    showWindowSafely();
  });

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3 || validatedURL.startsWith('data:')) return;
    appendBackendLog('did-fail-load', `${errorCode} ${errorDescription} (${validatedURL})`);
    void loadRecoveryPage(
      'Unable to display RJSP Download Manager interface',
      `Failed to load local UI (${errorDescription || `Error ${errorCode}`}). Offline mode is supported — click Retry Startup below.`,
    );
  });

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    appendBackendLog('renderer-gone', `reason=${details.reason} exitCode=${details.exitCode}`);
    if (details.reason !== 'clean-exit') {
      void loadRecoveryPage(
        'Renderer process stopped unexpectedly',
        `Window renderer terminated (${details.reason}). Click Reload App to restore the interface.`,
      );
    }
  });

  screen.on('display-added', enforceDisplayWorkAreaFit);
  screen.on('display-metrics-changed', enforceDisplayWorkAreaFit);
  screen.on('display-removed', enforceDisplayWorkAreaFit);

  mainWindow.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      saveWindowBounds();
      mainWindow?.hide();
    }
  });

  mainWindow.on('closed', () => {
    if (showFallbackTimer) {
      clearTimeout(showFallbackTimer);
      showFallbackTimer = null;
    }
    if (saveBoundsTimer) {
      clearTimeout(saveBoundsTimer);
      saveBoundsTimer = null;
    }
    if (metricsEmitTimer) {
      clearTimeout(metricsEmitTimer);
      metricsEmitTimer = null;
    }
    screen.removeListener('display-added', enforceDisplayWorkAreaFit);
    screen.removeListener('display-metrics-changed', enforceDisplayWorkAreaFit);
    screen.removeListener('display-removed', enforceDisplayWorkAreaFit);
  });

  mainWindow.once('ready-to-show', () => {
    showWindowSafely();
  });

  // Safety net: ensure a frameless window never remains stuck hidden on Windows
  showFallbackTimer = setTimeout(() => {
    showWindowSafely();
  }, 3500);

  if (initialBootError) {
    await loadRecoveryPage('Local Download Engine Startup Issue', initialBootError);
    return;
  }

  try {
    await mainWindow.loadURL(`http://127.0.0.1:${DEFAULT_PORT}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unable to connect to local engine.';
    await loadRecoveryPage('Unable to load RJSP Download Manager', msg);
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.setAppUserModelId(APP_ID);
  if (process.defaultApp) {
    if (process.argv.length >= 2) {
      app.setAsDefaultProtocolClient('magnet', process.execPath, [path.resolve(process.argv[1])]);
    }
  } else {
    app.setAsDefaultProtocolClient('magnet');
  }

  app.on('second-instance', (_event, commandLine) => {
    showMainWindow();
    void handleExternalLaunchArgs(commandLine);
  });

  app.on('open-url', (event, url) => {
    event.preventDefault();
    if (mainWindow) void handleExternalLaunchArgs([url]);
    else queuedExternalArgs.push(url);
  });

  app.on('open-file', (event, filePath) => {
    event.preventDefault();
    if (mainWindow) void handleExternalLaunchArgs([filePath]);
    else queuedExternalArgs.push(filePath);
  });

  app.whenReady().then(async () => {
    startBackendServer();
    const serverStatus = await waitForServer();
    registerIpcHandlers();
    createTray(resolveIconPath());
    await createMainWindow(serverStatus.ok ? null : serverStatus.error);
    if (serverStatus.ok && queuedExternalArgs.length > 0) {
      void handleExternalLaunchArgs(queuedExternalArgs.splice(0));
    }
  });

  app.on('before-quit', () => {
    isQuitting = true;
    if (trayRefreshTimer) {
      clearTimeout(trayRefreshTimer);
      trayRefreshTimer = null;
    }
    if (saveBoundsTimer) {
      clearTimeout(saveBoundsTimer);
      saveBoundsTimer = null;
    }
    if (metricsEmitTimer) {
      clearTimeout(metricsEmitTimer);
      metricsEmitTimer = null;
    }
    saveWindowBounds();
    serverProcess?.kill();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && isQuitting) {
      app.quit();
    }
  });
}

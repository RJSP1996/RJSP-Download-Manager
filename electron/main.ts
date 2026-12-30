import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, Notification, screen, shell, Tray } from 'electron';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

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
const queuedExternalArgs: string[] = [...process.argv];

const getBoundsFile = () => path.join(app.getPath('userData'), 'window-bounds.json');

function loadWindowBounds(): WindowBounds {
  const fallback: WindowBounds = { width: 1280, height: 800 };
  try {
    const raw = fs.readFileSync(getBoundsFile(), 'utf8');
    const saved = JSON.parse(raw) as WindowBounds;
    if (!saved || typeof saved.width !== 'number' || typeof saved.height !== 'number') return fallback;

    const displays = screen.getAllDisplays();
    const visible =
      typeof saved.x === 'number' &&
      typeof saved.y === 'number' &&
      displays.some((d) => {
        const b = d.workArea;
        return saved.x! >= b.x - 100 && saved.x! < b.x + b.width - 100 && saved.y! >= b.y - 40 && saved.y! < b.y + b.height - 100;
      });

    return {
      width: Math.max(920, Math.min(saved.width, 3840)),
      height: Math.max(600, Math.min(saved.height, 2160)),
      x: visible ? saved.x : undefined,
      y: visible ? saved.y : undefined,
      maximized: Boolean(saved.maximized),
    };
  } catch {
    return fallback;
  }
}

function saveWindowBounds(): void {
  if (!mainWindow || mainWindow.isDestroyed() || isMiniMode) return;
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

function startBackendServer(): void {
  const bundledServer = path.join(__dirname, 'server.mjs');
  const serverEntry = path.join(__dirname, '..', 'server.ts');
  const env = {
    ...process.env,
    NODE_ENV: 'production',
    PORT: String(DEFAULT_PORT),
    RJSP_ELECTRON: '1',
    RJSP_DATA_DIR: path.join(app.getPath('userData'), 'data'),
    RJSP_DOWNLOADS_DIR: path.join(app.getPath('downloads'), 'RJSP Downloads'),
  };
  if (fs.existsSync(bundledServer)) {
    serverProcess = spawn(process.execPath, [bundledServer], {
      env: { ...env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: 'ignore',
      windowsHide: true,
    });
    return;
  }
  const tsxBin = path.join(__dirname, '..', 'node_modules', '.bin', process.platform === 'win32' ? 'tsx.cmd' : 'tsx');
  serverProcess = spawn(tsxBin, [serverEntry], {
    env,
    stdio: 'ignore',
    windowsHide: true,
    shell: process.platform === 'win32',
  });
}

async function waitForServer(timeoutMs = 15000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${DEFAULT_PORT}/api/health`);
      if (res.ok) return;
    } catch {
      // Wait and retry
    }
    await new Promise((r) => setTimeout(r, 150));
  }
}

function createTray(iconPath: string): void {
  const image = nativeImage.createFromPath(iconPath);
  tray = new Tray(image);
  tray.setToolTip('RJSP Download Manager');
  const menu = Menu.buildFromTemplate([
    { label: 'Show RJSP Download Manager', click: () => showMainWindow() },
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
  tray.on('double-click', () => showMainWindow());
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
        await fetch(`http://127.0.0.1:${DEFAULT_PORT}/api/torrents/magnet`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ magnetUri: arg }),
        });
        mainWindow?.webContents.send('external:torrent-opened', { type: 'magnet', value: arg });
      } catch {
        // Ignore if server unavailable or duplicate
      }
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
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    if (enabled && !isMiniMode) {
      fullWindowWasMaximized = mainWindow.isMaximized();
      if (fullWindowWasMaximized) mainWindow.unmaximize();
      fullWindowBoundsBeforeMini = mainWindow.getBounds();
      isMiniMode = true;
      mainWindow.setMinimumSize(340, 180);
      const wa = screen.getDisplayMatching(mainWindow.getBounds()).workArea;
      mainWindow.setBounds({
        x: Math.max(wa.x, wa.x + wa.width - 420),
        y: Math.max(wa.y, wa.y + wa.height - 230),
        width: 400,
        height: 210,
      });
      mainWindow.setAlwaysOnTop(true, 'floating');
      return true;
    }
    if (!enabled && isMiniMode) {
      isMiniMode = false;
      mainWindow.setAlwaysOnTop(false);
      mainWindow.setMinimumSize(920, 600);
      if (fullWindowBoundsBeforeMini) {
        mainWindow.setBounds(fullWindowBoundsBeforeMini);
      }
      if (fullWindowWasMaximized) {
        mainWindow.maximize();
      }
      return false;
    }
    return isMiniMode;
  });

  ipcMain.handle('dialog:select-torrent-source', async (_evt, mode: 'file' | 'folder') => {
    if (!mainWindow) return null;
    const res = await dialog.showOpenDialog(mainWindow, {
      properties: mode === 'folder' ? ['openDirectory'] : ['openFile'],
    });
    return res.canceled ? null : (res.filePaths[0] ?? null);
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

async function createMainWindow(): Promise<void> {
  const iconPath = resolveIconPath();
  const bounds = loadWindowBounds();

  mainWindow = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    minWidth: 920,
    minHeight: 600,
    frame: false,
    show: false,
    backgroundColor: '#17191D',
    icon: iconPath,
    title: 'RJSP Download Manager',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (bounds.maximized) mainWindow.maximize();

  mainWindow.on('maximize', () => mainWindow?.webContents.send('window:state', { maximized: true }));
  mainWindow.on('unmaximize', () => mainWindow?.webContents.send('window:state', { maximized: false }));
  mainWindow.on('resize', saveWindowBounds);
  mainWindow.on('move', saveWindowBounds);

  mainWindow.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      saveWindowBounds();
      mainWindow?.hide();
    }
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
  });

  await mainWindow.loadURL(`http://127.0.0.1:${DEFAULT_PORT}`);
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
    await waitForServer();
    registerIpcHandlers();
    createTray(resolveIconPath());
    await createMainWindow();
    if (queuedExternalArgs.length > 0) {
      void handleExternalLaunchArgs(queuedExternalArgs.splice(0));
    }
  });

  app.on('before-quit', () => {
    isQuitting = true;
    saveWindowBounds();
    serverProcess?.kill();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' && isQuitting) {
      app.quit();
    }
  });
}

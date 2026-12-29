import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, Notification, screen, shell, Tray } from 'electron';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
  if (!mainWindow || mainWindow.isDestroyed()) return;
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
  app.setAsDefaultProtocolClient('magnet');

  app.on('second-instance', () => showMainWindow());

  app.whenReady().then(async () => {
    startBackendServer();
    await waitForServer();
    registerIpcHandlers();
    createTray(resolveIconPath());
    await createMainWindow();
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

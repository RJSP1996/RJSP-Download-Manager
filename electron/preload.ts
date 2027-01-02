import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('vektorDesktop', {
  isNative: true,
  platform: process.platform,
  minimize: () => ipcRenderer.invoke('window:minimize'),
  maximizeOrRestore: () => ipcRenderer.invoke('window:maximize-or-restore'),
  isMaximized: () => ipcRenderer.invoke('window:is-maximized'),
  close: () => ipcRenderer.invoke('window:close'),
  focusWindow: () => ipcRenderer.invoke('window:focus'),
  onWindowStateChange: (cb: (state: { maximized: boolean }) => void) => {
    const listener = (_evt: unknown, state: { maximized: boolean }) => cb(state);
    ipcRenderer.on('window:state', listener);
    return () => ipcRenderer.removeListener('window:state', listener);
  },
  getDisplayMetrics: () => ipcRenderer.invoke('screen:get-metrics'),
  onDisplayMetricsChanged: (
    cb: (metrics: {
      scaleFactor: number;
      workAreaWidth: number;
      workAreaHeight: number;
      boundsWidth: number;
      boundsHeight: number;
    }) => void,
  ) => {
    const listener = (
      _evt: unknown,
      metrics: {
        scaleFactor: number;
        workAreaWidth: number;
        workAreaHeight: number;
        boundsWidth: number;
        boundsHeight: number;
      },
    ) => cb(metrics);
    ipcRenderer.on('display:metrics-changed', listener);
    return () => ipcRenderer.removeListener('display:metrics-changed', listener);
  },
  selectFolder: (defaultPath?: string) => ipcRenderer.invoke('dialog:select-folder', defaultPath),
  openPath: (targetPath: string) => ipcRenderer.invoke('shell:open-path', targetPath),
  showItemInFolder: (targetPath: string) => ipcRenderer.invoke('shell:show-in-folder', targetPath),
  showNotification: (title: string, body: string) => ipcRenderer.invoke('notify:show', title, body),
  setAutoStart: (enabled: boolean) => ipcRenderer.invoke('autostart:set', enabled),
  readClipboardText: () => ipcRenderer.invoke('clipboard:read-text'),
  getVersion: () => ipcRenderer.invoke('app:get-version'),
  registerBrowserHost: (extensionId?: string) => ipcRenderer.invoke('browser:register-host', extensionId),
  getBrowserHostStatus: () => ipcRenderer.invoke('browser:host-status'),
  setProgressBar: (progress: number) => ipcRenderer.invoke('window:set-progress-bar', progress),
  setMiniMode: (enabled: boolean) => ipcRenderer.invoke('window:set-mini-mode', enabled),
  selectTorrentSource: (mode: 'file' | 'folder') => ipcRenderer.invoke('dialog:select-torrent-source', mode),
  onExternalTorrent: (cb: (payload: { type: 'magnet' | 'torrent-file'; value: string; prompted?: boolean }) => void) => {
    const listener = (_evt: unknown, payload: { type: 'magnet' | 'torrent-file'; value: string; prompted?: boolean }) => cb(payload);
    ipcRenderer.on('external:torrent-opened', listener);
    return () => ipcRenderer.removeListener('external:torrent-opened', listener);
  },
  onTrayOpenAddModal: (cb: () => void) => {
    const listener = () => cb();
    ipcRenderer.on('tray:open-add-modal', listener);
    return () => ipcRenderer.removeListener('tray:open-add-modal', listener);
  },
  onMiniModeChanged: (cb: (enabled: boolean) => void) => {
    const listener = (_evt: unknown, enabled: boolean) => cb(Boolean(enabled));
    ipcRenderer.on('tray:mini-mode-changed', listener);
    return () => ipcRenderer.removeListener('tray:mini-mode-changed', listener);
  },
  onTrayNavigate: (cb: (section: string) => void) => {
    const listener = (_evt: unknown, section: string) => cb(String(section));
    ipcRenderer.on('tray:navigate', listener);
    return () => ipcRenderer.removeListener('tray:navigate', listener);
  },
  runQueueCompleteAction: (action: 'none' | 'shutdown' | 'sleep' | 'script', scriptPath?: string) =>
    ipcRenderer.invoke('system:run-queue-action', action, scriptPath),
  retryBackend: () => ipcRenderer.invoke('app:retry-backend'),
});

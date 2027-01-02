import type { BrowserHostStatus, DesktopDisplayMetrics, NavSection, QueueCompleteAction } from '../shared/types';

export const isNativeDesktop = (): boolean => Boolean(window.vektorDesktop?.isNative);

export async function desktopMinimize(): Promise<void> {
  if (window.vektorDesktop) await window.vektorDesktop.minimize();
}

export async function desktopMaximizeOrRestore(): Promise<boolean> {
  if (window.vektorDesktop) return window.vektorDesktop.maximizeOrRestore();
  if (!document.fullscreenElement) {
    try {
      await document.documentElement.requestFullscreen();
      return true;
    } catch {
      return false;
    }
  }
  try {
    await document.exitFullscreen();
  } catch {
    // ignore
  }
  return false;
}

export async function desktopClose(): Promise<void> {
  if (window.vektorDesktop) await window.vektorDesktop.close();
}

export async function desktopFocusWindow(): Promise<void> {
  if (window.vektorDesktop?.focusWindow) {
    await window.vektorDesktop.focusWindow();
  }
}

export async function desktopSelectFolder(defaultPath?: string): Promise<string | null> {
  if (window.vektorDesktop) return window.vektorDesktop.selectFolder(defaultPath);
  return null;
}

export async function desktopOpenPath(targetPath: string): Promise<{ ok: boolean; error?: string }> {
  if (window.vektorDesktop) return window.vektorDesktop.openPath(targetPath);
  return { ok: false, error: 'Opening local folders directly requires the installed Windows desktop app.' };
}

export async function desktopShowInFolder(targetPath: string): Promise<{ ok: boolean; error?: string }> {
  if (window.vektorDesktop) return window.vektorDesktop.showItemInFolder(targetPath);
  return { ok: false, error: 'Revealing files in Explorer requires the installed Windows desktop app.' };
}

export async function desktopNotify(title: string, body: string): Promise<void> {
  if (window.vektorDesktop) {
    await window.vektorDesktop.showNotification(title, body);
  }
}

export async function desktopReadClipboardText(): Promise<string> {
  if (window.vektorDesktop?.readClipboardText) {
    return window.vektorDesktop.readClipboardText();
  }
  if (typeof navigator !== 'undefined' && navigator.clipboard?.readText && document.hasFocus()) {
    try {
      return await navigator.clipboard.readText();
    } catch {
      return '';
    }
  }
  return '';
}

export async function desktopRegisterBrowserHost(extensionId?: string): Promise<{ ok: boolean; browsers: string[]; message: string }> {
  if (window.vektorDesktop?.registerBrowserHost) {
    return window.vektorDesktop.registerBrowserHost(extensionId);
  }
  return {
    ok: false,
    browsers: [],
    message: 'Registry setup runs inside the Windows desktop app or via scripts\\register-native-host.ps1.',
  };
}

export async function desktopGetBrowserHostStatus(): Promise<BrowserHostStatus> {
  if (window.vektorDesktop?.getBrowserHostStatus) {
    return window.vektorDesktop.getBrowserHostStatus();
  }
  return {
    supported: false,
    installed: false,
    browsers: [],
    hostPath: '',
    message: 'Browser host registry inspection requires the Windows desktop app.',
  };
}

export function getAppIconSrc(): string {
  return '/app-icon.png';
}

export async function desktopSetProgressBar(progress: number): Promise<void> {
  if (window.vektorDesktop?.setProgressBar) {
    await window.vektorDesktop.setProgressBar(progress);
  }
}

export async function desktopSetMiniMode(enabled: boolean): Promise<boolean> {
  if (window.vektorDesktop?.setMiniMode) {
    return window.vektorDesktop.setMiniMode(enabled);
  }
  return enabled;
}

export async function desktopSelectTorrentSource(mode: 'file' | 'folder'): Promise<string | null> {
  if (window.vektorDesktop?.selectTorrentSource) {
    return window.vektorDesktop.selectTorrentSource(mode);
  }
  return null;
}

export function desktopOnExternalTorrent(
  cb: (payload: { type: 'magnet' | 'torrent-file'; value: string; prompted?: boolean }) => void,
): () => void {
  if (window.vektorDesktop?.onExternalTorrent) {
    return window.vektorDesktop.onExternalTorrent(cb);
  }
  return () => {};
}

export function desktopOnTrayOpenAddModal(cb: () => void): () => void {
  if (window.vektorDesktop?.onTrayOpenAddModal) {
    return window.vektorDesktop.onTrayOpenAddModal(cb);
  }
  return () => {};
}

export function desktopOnMiniModeChanged(cb: (enabled: boolean) => void): () => void {
  if (window.vektorDesktop?.onMiniModeChanged) {
    return window.vektorDesktop.onMiniModeChanged(cb);
  }
  return () => {};
}

export function desktopOnTrayNavigate(cb: (section: NavSection) => void): () => void {
  if (window.vektorDesktop?.onTrayNavigate) {
    return window.vektorDesktop.onTrayNavigate(cb);
  }
  return () => {};
}

export async function desktopGetDisplayMetrics(): Promise<DesktopDisplayMetrics> {
  if (window.vektorDesktop?.getDisplayMetrics) {
    try {
      return await window.vektorDesktop.getDisplayMetrics();
    } catch {
      // Fallback to browser window screen values below
    }
  }
  const scr = typeof window !== 'undefined' ? window.screen : undefined;
  return {
    scaleFactor: typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
    workAreaWidth: scr?.availWidth || (typeof window !== 'undefined' ? window.innerWidth : 1280),
    workAreaHeight: scr?.availHeight || (typeof window !== 'undefined' ? window.innerHeight : 720),
    boundsWidth: scr?.width || (typeof window !== 'undefined' ? window.innerWidth : 1280),
    boundsHeight: scr?.height || (typeof window !== 'undefined' ? window.innerHeight : 720),
  };
}

export function desktopOnDisplayMetricsChanged(cb: (metrics: DesktopDisplayMetrics) => void): () => void {
  if (window.vektorDesktop?.onDisplayMetricsChanged) {
    return window.vektorDesktop.onDisplayMetricsChanged(cb);
  }
  return () => {};
}

export async function desktopRunQueueCompleteAction(
  action: QueueCompleteAction,
  scriptPath?: string,
): Promise<{ ok: boolean; message: string }> {
  if (window.vektorDesktop?.runQueueCompleteAction) {
    return window.vektorDesktop.runQueueCompleteAction(action, scriptPath);
  }
  return {
    ok: false,
    message: 'System power and custom script actions run in the installed Windows desktop app.',
  };
}


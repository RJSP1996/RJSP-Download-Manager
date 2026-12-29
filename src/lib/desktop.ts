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

export function getAppIconSrc(): string {
  return '/app-icon.png';
}

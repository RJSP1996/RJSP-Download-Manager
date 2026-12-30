import { useEffect, useRef } from 'react';
import type { AppSnapshot, DownloadStatus, TorrentStatus } from '../shared/types';
import { desktopNotify, isNativeDesktop } from '../lib/desktop';

/**
 * Fires native desktop or browser notifications when downloads/torrents transition to completed or failed.
 */
export function useTransferNotifications(snapshot: AppSnapshot | null) {
  const prevDownloadsRef = useRef<Map<string, DownloadStatus>>(new Map());
  const prevTorrentsRef = useRef<Map<string, TorrentStatus>>(new Map());
  const initializedRef = useRef(false);

  useEffect(() => {
    if (!snapshot) return;
    const enabled = snapshot.settings.notificationsEnabled;
    const nextDl = new Map<string, DownloadStatus>();
    const nextTr = new Map<string, TorrentStatus>();

    const sendNotification = (title: string, body: string) => {
      if (!enabled) return;
      if (isNativeDesktop()) {
        void desktopNotify(title, body);
        return;
      }
      if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
        try {
          new Notification(title, { body, icon: '/favicon.png' });
        } catch {
          // Ignore browser notification errors in restricted contexts
        }
      }
    };

    for (const d of snapshot.downloads) {
      nextDl.set(d.id, d.status);
      if (initializedRef.current) {
        const prev = prevDownloadsRef.current.get(d.id);
        if (prev && prev !== d.status) {
          if (d.status === 'completed') {
            sendNotification('Download Complete', d.filename);
          } else if (d.status === 'failed') {
            sendNotification('Download Failed', `${d.filename}${d.errorMessage ? ` — ${d.errorMessage}` : ''}`);
          }
        }
      }
    }

    for (const t of snapshot.torrents) {
      nextTr.set(t.id, t.status);
      if (initializedRef.current) {
        const prev = prevTorrentsRef.current.get(t.id);
        if (prev && prev !== t.status) {
          if (t.status === 'completed' || (t.status === 'seeding' && prev === 'downloading')) {
            sendNotification('Torrent Complete', t.name);
          } else if (t.status === 'error') {
            sendNotification('Torrent Error', `${t.name}${t.errorMessage ? ` — ${t.errorMessage}` : ''}`);
          }
        }
      }
    }

    prevDownloadsRef.current = nextDl;
    prevTorrentsRef.current = nextTr;
    initializedRef.current = true;
  }, [snapshot]);
}

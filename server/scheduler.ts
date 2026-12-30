import { db } from './database';
import type { DirectDownloadEngine } from './directEngine';
import type { TorrentEngine } from './torrentEngine';

function isTimeInRange(nowMinutes: number, startHHMM: string, endHHMM: string): boolean {
  const [sh, sm] = startHHMM.split(':').map(Number);
  const [eh, em] = endHHMM.split(':').map(Number);
  if ([sh, sm, eh, em].some((n) => Number.isNaN(n))) return false;
  const start = sh * 60 + sm;
  const end = eh * 60 + em;
  if (start <= end) {
    return nowMinutes >= start && nowMinutes <= end;
  }
  // Overnight wrap (e.g. 23:00 -> 06:00)
  return nowMinutes >= start || nowMinutes <= end;
}

export class DownloadScheduler {
  private timer: NodeJS.Timeout | null = null;
  private direct: DirectDownloadEngine;
  private torrent: TorrentEngine;
  private onTick: () => void;
  private wasIdle = false;

  constructor(direct: DirectDownloadEngine, torrent: TorrentEngine, onTick: () => void) {
    this.direct = direct;
    this.torrent = torrent;
    this.onTick = onTick;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), 2000);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private tick(): void {
    const now = new Date();
    const nowTs = now.getTime();
    const nowMinutes = now.getHours() * 60 + now.getMinutes();
    const day = now.getDay();
    const settings = db.getSettings();

    // 1. Evaluate global bandwidth / queue window schedules
    let effectiveDownKbps = settings.globalDownloadLimitKbps;
    const rules = db.listSchedules();
    for (const rule of rules) {
      if (!rule.enabled) continue;
      if (!rule.days.includes(day)) continue;
      if (!isTimeInRange(nowMinutes, rule.startTime, rule.endTime)) continue;

      if (rule.type === 'bandwidth' && rule.action === 'limit') {
        if (rule.maxDownloadKbps > 0) {
          effectiveDownKbps = effectiveDownKbps > 0
            ? Math.min(effectiveDownKbps, rule.maxDownloadKbps)
            : rule.maxDownloadKbps;
        }
      } else if (rule.action === 'pause-all') {
        this.direct.pauseAll();
        this.torrent.pauseAll();
      } else if (rule.action === 'resume-all') {
        this.direct.resumeAll();
      }
    }

    this.direct.setEffectiveDownloadLimitKbps(effectiveDownKbps);

    // 2. Launch due scheduled direct downloads (single DB fetch)
    const downloads = db.listDownloads();
    for (const dl of downloads) {
      if (dl.status === 'scheduled' && dl.scheduledAt && dl.scheduledAt <= nowTs) {
        db.updateDownload(dl.id, { status: 'queued', scheduledAt: null });
        dl.status = 'queued';
        dl.scheduledAt = null;
      }
    }

    // 3. Respect maxSimultaneousDownloads queue concurrency
    const maxSim = settings.lowResourceMode
      ? Math.min(2, settings.maxSimultaneousDownloads)
      : settings.maxSimultaneousDownloads;

    if (this.direct.getActiveCount() < maxSim) {
      const queued = downloads
        .filter((d) => d.status === 'queued')
        .sort((a, b) => a.priority - b.priority || a.queuePosition - b.queuePosition);

      const slots = Math.max(0, maxSim - this.direct.getActiveCount());
      for (const next of queued.slice(0, slots)) {
        void this.direct.startDownload(next.id);
      }
    }

    // 4. Record aggregate speed sample and avoid redundant SSE broadcasts when completely idle
    const downBps = this.direct.getTotalSpeedBps() + this.torrent.getTotalDownSpeedBps();
    const upBps = this.torrent.getTotalUpSpeedBps();
    const isIdle = this.direct.getActiveCount() === 0 && downBps === 0 && upBps === 0;

    if (!isIdle || !this.wasIdle) {
      db.recordSpeedSample(downBps, upBps);
      this.onTick();
    }
    this.wasIdle = isIdle;
  }
}

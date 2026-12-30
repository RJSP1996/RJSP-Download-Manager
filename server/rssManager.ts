import crypto from 'node:crypto';
import type { RssFeed } from '../src/shared/types';
import { matchesRssFilters, parseRssXml } from '../src/shared/utils';
import { db } from './database';
import type { DirectDownloadEngine } from './directEngine';
import { fetchUrlBuffer } from './proxyAgent';
import { validateExternalHttpUrl } from './security';
import type { TorrentEngine } from './torrentEngine';

export class RssFeedManager {
  private timer: NodeJS.Timeout | null = null;
  private checking = new Set<string>();
  private directEngine: DirectDownloadEngine;
  private torrentEngine: TorrentEngine;
  private onChange: () => void;

  constructor(
    directEngine: DirectDownloadEngine,
    torrentEngine: TorrentEngine,
    onChange: () => void,
  ) {
    this.directEngine = directEngine;
    this.torrentEngine = torrentEngine;
    this.onChange = onChange;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, 60_000);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async tick(): Promise<void> {
    const now = Date.now();
    const feeds = db.listRssFeeds();
    for (const feed of feeds) {
      if (!feed.enabled) continue;
      const intervalMs = Math.max(5, feed.pollIntervalMinutes) * 60_000;
      if (!feed.lastCheckedAt || now - feed.lastCheckedAt >= intervalMs) {
        await this.checkFeed(feed.id);
      }
    }
  }

  async checkAll(): Promise<{ checked: number; matched: number }> {
    const feeds = db.listRssFeeds().filter((f) => f.enabled);
    let matched = 0;
    for (const feed of feeds) {
      const res = await this.checkFeed(feed.id);
      matched += res.matched;
    }
    return { checked: feeds.length, matched };
  }

  async checkFeed(feedId: string): Promise<{ ok: boolean; matched: number; totalItems: number; error?: string }> {
    const feed = db.listRssFeeds().find((f) => f.id === feedId);
    if (!feed) return { ok: false, matched: 0, totalItems: 0, error: 'Feed not found.' };
    if (this.checking.has(feedId)) {
      return { ok: true, matched: 0, totalItems: 0 };
    }

    this.checking.add(feedId);
    try {
      await validateExternalHttpUrl(feed.url);
      const settings = db.getSettings();
      const resp = await fetchUrlBuffer(feed.url, {
        scope: 'rss',
        proxy: settings.proxy,
        maxBytes: 4 * 1024 * 1024,
        timeoutMs: 12_000,
        headers: {
          Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.5',
        },
      });
      if (resp.statusCode < 200 || resp.statusCode >= 400) {
        throw new Error(`Feed returned HTTP ${resp.statusCode}.`);
      }

      const parsed = parseRssXml(resp.buffer.toString('utf8'));
      let matched = 0;
      const now = Date.now();

      for (const entry of parsed.items.slice(0, 60)) {
        if (db.hasRssItem(feed.id, entry.guid)) continue;

        const passesFilter = matchesRssFilters(
          entry.title,
          entry.url,
          feed.includeFilter,
          feed.excludeFilter,
        );

        let status: 'seen' | 'queued' | 'skipped' | 'failed' = passesFilter ? 'seen' : 'skipped';

        if (passesFilter && feed.autoDownload) {
          try {
            const isMagnet = /^magnet:\?/i.test(entry.url);
            if (isMagnet) {
              await this.torrentEngine.addMagnet(entry.url, {
                saveDir: feed.destinationDir,
              });
            } else {
              await this.directEngine.addDownload({
                url: entry.url,
                destinationDir: feed.destinationDir,
                startImmediately: !feed.startPaused,
              });
            }
            status = 'queued';
            matched++;
          } catch {
            status = 'failed';
          }
        } else if (passesFilter) {
          matched++;
        }

        db.insertRssItem({
          id: `rssi_${crypto.randomUUID().slice(0, 12)}`,
          feedId: feed.id,
          guid: entry.guid,
          title: entry.title.slice(0, 240),
          url: entry.url,
          publishedAt: entry.publishedAt,
          sizeBytes: entry.sizeBytes,
          status,
          matchedAt: now,
        });
      }

      const statusLabel =
        matched > 0
          ? `Found ${matched} new match${matched === 1 ? '' : 'es'} (${parsed.items.length} items)`
          : `Up to date (${parsed.items.length} items)`;
      db.updateRssFeedStatus(feed.id, statusLabel, null, matched);
      this.onChange();
      return { ok: true, matched, totalItems: parsed.items.length };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to fetch RSS feed.';
      db.updateRssFeedStatus(feed.id, 'Error', msg, 0);
      this.onChange();
      return { ok: false, matched: 0, totalItems: 0, error: msg };
    } finally {
      this.checking.delete(feedId);
    }
  }

  async addOrUpdateFeed(input: Partial<RssFeed> & { url: string; name?: string }): Promise<RssFeed> {
    await validateExternalHttpUrl(input.url.trim());
    const existing = input.id ? db.listRssFeeds().find((f) => f.id === input.id) : undefined;
    const now = Date.now();
    const feed: RssFeed = {
      id: existing?.id ?? `rss_${crypto.randomUUID().slice(0, 10)}`,
      name: (input.name?.trim() || existing?.name || new URL(input.url.trim()).hostname).slice(0, 80),
      url: input.url.trim(),
      enabled: input.enabled !== false,
      pollIntervalMinutes: Math.max(5, Math.min(1440, Math.round(Number(input.pollIntervalMinutes ?? existing?.pollIntervalMinutes ?? 30) || 30))),
      includeFilter: (input.includeFilter ?? existing?.includeFilter ?? '').trim(),
      excludeFilter: (input.excludeFilter ?? existing?.excludeFilter ?? '').trim(),
      destinationDir: input.destinationDir?.trim() || existing?.destinationDir || null,
      autoDownload: input.autoDownload !== false,
      startPaused: Boolean(input.startPaused ?? existing?.startPaused ?? false),
      lastCheckedAt: existing?.lastCheckedAt ?? null,
      lastStatus: existing?.lastStatus ?? 'Never checked',
      lastError: existing?.lastError ?? null,
      matchedCount: existing?.matchedCount ?? 0,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    db.upsertRssFeed(feed);
    this.onChange();
    return feed;
  }
}

import { useState, type FormEvent } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Download,
  Plus,
  RefreshCw,
  Rss,
  Trash2,
} from 'lucide-react';
import type { RssFeed, RssFeedItem } from '../shared/types';
import { formatBytes } from '../shared/utils';

interface RssFeedsViewProps {
  feeds: RssFeed[];
  onSaveFeed: (feed: Partial<RssFeed> & { url: string }) => Promise<void>;
  onDeleteFeed: (id: string) => Promise<void>;
  onCheckFeed: (id: string) => Promise<{ ok: boolean; matched: number; totalItems: number; error?: string }>;
  onCheckAll: () => Promise<{ checked: number; matched: number }>;
  onLoadItems: (feedId: string) => Promise<RssFeedItem[]>;
  onQueueUrl: (url: string) => Promise<void>;
  onNotify: (msg: string, tone?: 'success' | 'info' | 'error') => void;
}

export function RssFeedsView({
  feeds,
  onSaveFeed,
  onDeleteFeed,
  onCheckFeed,
  onCheckAll,
  onLoadItems,
  onQueueUrl,
  onNotify,
}: RssFeedsViewProps) {
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [pollMinutes, setPollMinutes] = useState(30);
  const [includeFilter, setIncludeFilter] = useState('');
  const [excludeFilter, setExcludeFilter] = useState('');
  const [autoDownload, setAutoDownload] = useState(true);
  const [startPaused, setStartPaused] = useState(false);
  const [saving, setSaving] = useState(false);
  const [checkingAll, setCheckingAll] = useState(false);
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [itemsByFeed, setItemsByFeed] = useState<Record<string, RssFeedItem[]>>({});

  const handleAdd = async (e: FormEvent) => {
    e.preventDefault();
    if (!url.trim()) {
      onNotify('Enter an RSS or Atom feed URL.', 'error');
      return;
    }
    setSaving(true);
    try {
      await onSaveFeed({
        name: name.trim() || undefined,
        url: url.trim(),
        pollIntervalMinutes: pollMinutes,
        includeFilter: includeFilter.trim(),
        excludeFilter: excludeFilter.trim(),
        autoDownload,
        startPaused,
        enabled: true,
      });
      setName('');
      setUrl('');
      setIncludeFilter('');
      setExcludeFilter('');
      onNotify('RSS feed subscribed.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to save RSS feed.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleExpand = async (feedId: string) => {
    if (expandedId === feedId) {
      setExpandedId(null);
      return;
    }
    setExpandedId(feedId);
    try {
      const items = await onLoadItems(feedId);
      setItemsByFeed((prev) => ({ ...prev, [feedId]: items }));
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load feed items.', 'error');
    }
  };

  const handleCheckOne = async (feedId: string) => {
    setCheckingId(feedId);
    try {
      const res = await onCheckFeed(feedId);
      if (res.ok) {
        onNotify(`Checked feed: ${res.matched} new match${res.matched === 1 ? '' : 'es'} (${res.totalItems} items).`, 'success');
        if (expandedId === feedId) {
          const items = await onLoadItems(feedId);
          setItemsByFeed((prev) => ({ ...prev, [feedId]: items }));
        }
      } else {
        onNotify(res.error || 'Feed check failed.', 'error');
      }
    } finally {
      setCheckingId(null);
    }
  };

  const handleCheckAll = async () => {
    setCheckingAll(true);
    try {
      const res = await onCheckAll();
      onNotify(`Checked ${res.checked} feed${res.checked === 1 ? '' : 's'} — ${res.matched} new match${res.matched === 1 ? '' : 'es'}.`, 'info');
    } finally {
      setCheckingAll(false);
    }
  };

  return (
    <div className="space-y-5 pb-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-[var(--text-main)]">RSS Auto-Downloader</h1>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            Monitor torrent and podcast RSS/Atom feeds with include &amp; exclude filters (routed through your proxy when enabled)
          </p>
        </div>
        <button
          type="button"
          onClick={() => void handleCheckAll()}
          disabled={checkingAll || feeds.length === 0}
          className="vk-btn h-8 px-3 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] text-xs font-medium text-[var(--text-main)] flex items-center gap-1.5 hover:bg-[var(--bg-hover)] disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${checkingAll ? 'animate-spin' : ''}`} />
          Check All Now
        </button>
      </div>

      {/* Add Feed Form */}
      <form
        onSubmit={(e) => void handleAdd(e)}
        className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] p-4 space-y-3"
      >
        <h2 className="text-sm font-semibold text-[var(--text-main)] flex items-center gap-2">
          <Rss className="w-4 h-4 text-[var(--accent)]" />
          <span>Subscribe to Feed</span>
        </h2>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--text-secondary)]">Feed Name (optional)</span>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Linux Distro Torrents"
              className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
            />
          </label>
          <label className="space-y-1 lg:col-span-2">
            <span className="text-[11px] text-[var(--text-secondary)]">Feed URL</span>
            <input
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://example.org/rss.xml"
              className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--text-secondary)]">Poll Every (min)</span>
            <input
              type="number"
              min={5}
              max={1440}
              value={pollMinutes}
              onChange={(e) => setPollMinutes(Math.max(5, Number(e.target.value) || 30))}
              className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
            />
          </label>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--text-secondary)]">Include Filter (keywords or /regex/)</span>
            <input
              type="text"
              value={includeFilter}
              onChange={(e) => setIncludeFilter(e.target.value)}
              placeholder="ubuntu, 1080p, /episode \d+/"
              className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--text-secondary)]">Exclude Filter</span>
            <input
              type="text"
              value={excludeFilter}
              onChange={(e) => setExcludeFilter(e.target.value)}
              placeholder="beta, cam, sample"
              className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex flex-wrap items-center gap-4 text-xs text-[var(--text-secondary)]">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={autoDownload}
                onChange={(e) => setAutoDownload(e.target.checked)}
                className="accent-[var(--accent)]"
              />
              <span>Auto-queue matching items</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={startPaused}
                onChange={(e) => setStartPaused(e.target.checked)}
                className="accent-[var(--accent)]"
              />
              <span>Add paused</span>
            </label>
          </div>
          <button
            type="submit"
            disabled={saving}
            className="vk-btn h-8 px-3.5 rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] font-semibold text-xs flex items-center gap-1.5 hover:brightness-110 disabled:opacity-60"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Feed
          </button>
        </div>
      </form>

      {/* Feeds List */}
      <div className="space-y-2.5">
        {feeds.length === 0 ? (
          <div className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] p-8 text-center text-xs text-[var(--text-secondary)]">
            No RSS feeds yet. Add a torrent or podcast RSS feed above to start auto-downloading new releases.
          </div>
        ) : (
          feeds.map((feed) => {
            const expanded = expandedId === feed.id;
            const items = itemsByFeed[feed.id] ?? [];
            return (
              <div
                key={feed.id}
                className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] overflow-hidden"
              >
                <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => void handleToggleExpand(feed.id)}
                    className="flex items-start gap-2.5 min-w-0 text-left flex-1"
                  >
                    {expanded ? (
                      <ChevronDown className="w-4 h-4 mt-0.5 text-[var(--text-secondary)] shrink-0" />
                    ) : (
                      <ChevronRight className="w-4 h-4 mt-0.5 text-[var(--text-secondary)] shrink-0" />
                    )}
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-semibold text-[var(--text-main)] truncate">{feed.name}</span>
                        <span className="text-[10px] font-mono-tabular text-[var(--text-muted)]">
                          Every {feed.pollIntervalMinutes}m
                        </span>
                        {feed.matchedCount > 0 && (
                          <span className="text-[10px] font-mono-tabular text-[var(--success)]">
                            {feed.matchedCount} matched
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-[var(--text-secondary)] truncate">{feed.url}</div>
                      <div className="text-[11px] mt-0.5 flex flex-wrap gap-x-3 text-[var(--text-muted)]">
                        <span className={feed.lastError ? 'text-[var(--error)]' : ''}>
                          {feed.lastError ? feed.lastError : feed.lastStatus}
                        </span>
                        {feed.lastCheckedAt && (
                          <span>Checked {new Date(feed.lastCheckedAt).toLocaleTimeString()}</span>
                        )}
                      </div>
                    </div>
                  </button>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleCheckOne(feed.id)}
                      disabled={checkingId === feed.id}
                      className="vk-btn h-7 px-2.5 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] text-[11px] text-[var(--text-main)] flex items-center gap-1 hover:bg-[var(--bg-hover)] disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3 h-3 ${checkingId === feed.id ? 'animate-spin' : ''}`} />
                      Check
                    </button>
                    <button
                      type="button"
                      onClick={() => void onSaveFeed({ ...feed, enabled: !feed.enabled })}
                      className={`vk-btn h-7 px-2.5 rounded-md border text-[11px] font-semibold ${
                        feed.enabled
                          ? 'bg-[var(--accent-soft)] border-[var(--accent)]/40 text-[var(--accent)]'
                          : 'bg-[var(--bg-secondary)] border-[var(--border)] text-[var(--text-muted)]'
                      }`}
                    >
                      {feed.enabled ? 'ON' : 'OFF'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void onDeleteFeed(feed.id)}
                      aria-label="Delete feed"
                      className="vk-btn h-7 w-7 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--error)] hover:bg-[var(--error)]/10"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                {expanded && (
                  <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-secondary)]/40 max-h-72 overflow-y-auto">
                    {items.length === 0 ? (
                      <div className="px-4 py-5 text-xs text-[var(--text-muted)] text-center">
                        No items recorded yet. Click Check to pull this feed.
                      </div>
                    ) : (
                      <div className="divide-y divide-[var(--border-subtle)]/70">
                        {items.map((item) => (
                          <div key={item.id} className="px-4 py-2 flex items-center justify-between gap-3 text-xs">
                            <div className="min-w-0">
                              <div className="text-[var(--text-main)] truncate">{item.title}</div>
                              <div className="text-[11px] text-[var(--text-muted)] flex items-center gap-2.5">
                                <span
                                  className={
                                    item.status === 'queued'
                                      ? 'text-[var(--success)] font-medium'
                                      : item.status === 'failed'
                                        ? 'text-[var(--error)] font-medium'
                                        : ''
                                  }
                                >
                                  {item.status}
                                </span>
                                {item.sizeBytes > 0 && (
                                  <span className="font-mono-tabular">{formatBytes(item.sizeBytes)}</span>
                                )}
                                {item.publishedAt && (
                                  <span>{new Date(item.publishedAt).toLocaleDateString()}</span>
                                )}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => void onQueueUrl(item.url)}
                              className="vk-btn h-6 px-2 rounded bg-[var(--bg-card)] border border-[var(--border)] text-[11px] text-[var(--text-main)] hover:bg-[var(--bg-hover)] flex items-center gap-1 shrink-0"
                            >
                              <Download className="w-3 h-3" />
                              Queue
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

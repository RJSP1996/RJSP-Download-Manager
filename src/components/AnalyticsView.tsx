import { useEffect, useState } from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  CheckCircle2,
  Download,
  Gauge,
} from 'lucide-react';
import type { AnalyticsSummary } from '../shared/types';
import { formatBytes, formatSpeed } from '../shared/utils';

interface AnalyticsViewProps {
  initialSummary?: AnalyticsSummary;
  onFetchAnalytics: (days: number) => Promise<AnalyticsSummary>;
  getExportUrl: (days: number) => string;
}

const WINDOW_OPTIONS = [7, 30, 90];

export function AnalyticsView({ initialSummary, onFetchAnalytics, getExportUrl }: AnalyticsViewProps) {
  const [days, setDays] = useState(30);
  const [summary, setSummary] = useState<AnalyticsSummary | null>(initialSummary ?? null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    void onFetchAnalytics(days)
      .then((res) => {
        if (active) setSummary(res);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [days, onFetchAnalytics]);

  const data = summary ?? initialSummary;
  const daily = data?.daily ?? [];
  const maxBytes = Math.max(
    1,
    ...daily.map((d) => Math.max(d.downloadBytes, d.uploadBytes)),
  );
  const maxCatBytes = Math.max(1, ...(data?.byCategory ?? []).map((c) => c.bytes));
  const maxProtoBytes = Math.max(1, ...(data?.byProtocol ?? []).map((p) => p.bytes));

  return (
    <div className="space-y-5 pb-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-[var(--text-main)]">Transfer Analytics</h1>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            Historical bandwidth usage, peak speeds, completed volume, and category/protocol breakdowns
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex rounded-md border border-[var(--border)] overflow-hidden text-xs">
            {WINDOW_OPTIONS.map((w) => (
              <button
                key={w}
                type="button"
                onClick={() => setDays(w)}
                className={`vk-btn h-8 px-2.5 font-mono-tabular ${
                  days === w
                    ? 'bg-[var(--accent)] text-[var(--accent-contrast)] font-semibold'
                    : 'bg-[var(--bg-secondary)] text-[var(--text-secondary)] hover:text-[var(--text-main)]'
                }`}
              >
                {w}d
              </button>
            ))}
          </div>
          <a
            href={getExportUrl(days)}
            download
            className="vk-btn h-8 px-3 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] text-xs font-medium text-[var(--text-main)] flex items-center gap-1.5 hover:bg-[var(--bg-hover)]"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </a>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] p-4">
          <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
            <span>Downloaded ({days}d)</span>
            <ArrowDownRight className="w-4 h-4 text-[var(--accent)]" />
          </div>
          <div className="text-xl font-bold font-mono-tabular text-[var(--text-main)] mt-1.5">
            {formatBytes(data?.totalDownloadedBytes ?? 0)}
          </div>
        </div>
        <div className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] p-4">
          <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
            <span>Uploaded ({days}d)</span>
            <ArrowUpRight className="w-4 h-4 text-[var(--success)]" />
          </div>
          <div className="text-xl font-bold font-mono-tabular text-[var(--text-main)] mt-1.5">
            {formatBytes(data?.totalUploadedBytes ?? 0)}
          </div>
        </div>
        <div className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] p-4">
          <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
            <span>Peak Down Speed</span>
            <Gauge className="w-4 h-4 text-[var(--warning)]" />
          </div>
          <div className="text-xl font-bold font-mono-tabular text-[var(--text-main)] mt-1.5">
            {formatSpeed(data?.peakDownBps ?? 0)}
          </div>
        </div>
        <div className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] p-4">
          <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
            <span>Completed Files</span>
            <CheckCircle2 className="w-4 h-4 text-[var(--success)]" />
          </div>
          <div className="text-xl font-bold font-mono-tabular text-[var(--text-main)] mt-1.5">
            {data?.totalCompleted ?? 0}
          </div>
        </div>
      </div>

      {/* Daily Bandwidth Trend Chart */}
      <div className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[var(--text-main)] flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-[var(--accent)]" />
            <span>Daily Transfer Volume</span>
          </h2>
          <div className="flex items-center gap-3 text-[11px] text-[var(--text-secondary)]">
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-[var(--accent)] inline-block" /> Download
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-[var(--success)] inline-block" /> Upload
            </span>
          </div>
        </div>

        {loading && !data ? (
          <div className="h-44 flex items-center justify-center text-xs text-[var(--text-muted)]">
            Loading transfer data…
          </div>
        ) : daily.every((d) => d.downloadBytes === 0 && d.uploadBytes === 0) ? (
          <div className="h-44 flex flex-col items-center justify-center gap-1 text-center">
            <BarChart3 className="w-5 h-5 text-[var(--text-muted)]" />
            <p className="text-xs font-medium text-[var(--text-secondary)]">No transfer volume recorded in the last {days} days</p>
            <p className="text-[11px] text-[var(--text-muted)]">Completed downloads and torrent uploads will chart here automatically.</p>
          </div>
        ) : (
          <div className="h-48 flex items-end gap-1 pt-4">
            {daily.map((d) => {
              const downPct = (d.downloadBytes / maxBytes) * 100;
              const upPct = (d.uploadBytes / maxBytes) * 100;
              return (
                <div
                  key={d.dateKey}
                  title={`${d.dateKey}: ↓ ${formatBytes(d.downloadBytes)} · ↑ ${formatBytes(d.uploadBytes)} · ${d.completedCount} done`}
                  className="flex-1 h-full flex items-end justify-center gap-0.5 min-w-0 group"
                >
                  <div
                    className="w-1/2 rounded-t bg-[var(--accent)]/80 group-hover:bg-[var(--accent)] transition-all"
                    style={{ height: `${Math.max(d.downloadBytes > 0 ? 4 : 1, downPct)}%` }}
                  />
                  <div
                    className="w-1/2 rounded-t bg-[var(--success)]/75 group-hover:bg-[var(--success)] transition-all"
                    style={{ height: `${Math.max(d.uploadBytes > 0 ? 4 : 0, upPct)}%` }}
                  />
                </div>
              );
            })}
          </div>
        )}
        <div className="flex items-center justify-between text-[10px] font-mono-tabular text-[var(--text-muted)]">
          <span>{daily[0]?.dateKey ?? ''}</span>
          <span>{daily[Math.floor(daily.length / 2)]?.dateKey ?? ''}</span>
          <span>{daily[daily.length - 1]?.dateKey ?? ''}</span>
        </div>
      </div>

      {/* Category & Protocol Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] p-4 space-y-3">
          <h3 className="text-xs font-semibold text-[var(--text-main)]">By Category</h3>
          {(data?.byCategory ?? []).length === 0 ? (
            <div className="text-xs text-[var(--text-muted)] py-4">No completed transfers yet.</div>
          ) : (
            <div className="space-y-2.5">
              {(data?.byCategory ?? []).map((cat) => (
                <div key={cat.category} className="space-y-1 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-[var(--text-main)] font-medium">{cat.category}</span>
                    <span className="font-mono-tabular text-[var(--text-secondary)]">
                      {formatBytes(cat.bytes)} · {cat.count}
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-[var(--bg-secondary)] overflow-hidden">
                    <div
                      className="h-full bg-[var(--accent)]"
                      style={{ width: `${Math.max(3, (cat.bytes / maxCatBytes) * 100)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] p-4 space-y-3">
          <h3 className="text-xs font-semibold text-[var(--text-main)]">By Protocol</h3>
          {(data?.byProtocol ?? []).length === 0 ? (
            <div className="text-xs text-[var(--text-muted)] py-4">No completed transfers yet.</div>
          ) : (
            <div className="space-y-2.5">
              {(data?.byProtocol ?? []).map((proto) => (
                <div key={proto.protocol} className="space-y-1 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-[var(--text-main)] font-medium uppercase">{proto.protocol}</span>
                    <span className="font-mono-tabular text-[var(--text-secondary)]">
                      {formatBytes(proto.bytes)} · {proto.count}
                    </span>
                  </div>
                  <div className="h-1.5 rounded-full bg-[var(--bg-secondary)] overflow-hidden">
                    <div
                      className="h-full bg-[var(--success)]"
                      style={{ width: `${Math.max(3, (proto.bytes / maxProtoBytes) * 100)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

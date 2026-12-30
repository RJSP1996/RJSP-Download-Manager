import { useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Copy,
  Download,
  Gauge,
  Globe,
  HeartPulse,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import type { FilePriority, SpeedSample, TorrentItem } from '../../shared/types';
import {
  computePieceBuckets,
  computeTorrentHealth,
  formatBytes,
  formatEta,
  formatRatio,
  formatRelativeTime,
  formatSpeed,
} from '../../shared/utils';
import { api } from '../../lib/api';
import { SpeedChart } from '../SpeedChart';
import { HEALTH_META, type InspectorTab } from './types';

interface TorrentInspectorProps {
  selected: TorrentItem;
  globalSpeedHistory: SpeedSample[];
  recheckingId: string | null;
  getMagnetFor: (t: TorrentItem) => string;
  copyText: (text: string, label: string) => void;
  onAnnounce: (id: string) => Promise<void>;
  onRecheck?: (id: string) => Promise<void>;
  onHandleRecheck: (id: string) => Promise<void>;
  onResume: (id: string) => Promise<void>;
  onSetSequential: (id: string, seq: boolean) => Promise<void>;
  onSetSpeedLimit?: (id: string, downLimitKbps: number, upLimitKbps: number) => Promise<void>;
  onSetSeedingLimits: (id: string, ratio: number, minutes: number) => Promise<void>;
  onSetFilePriority: (id: string, fileIndex: number, priority: FilePriority) => Promise<void>;
  onAddTracker: (id: string, url: string) => Promise<void>;
  onAddPublicTrackers?: (id: string) => Promise<void>;
  onError: (msg: string | null) => void;
}

export function TorrentInspector({
  selected,
  globalSpeedHistory,
  recheckingId,
  getMagnetFor,
  copyText,
  onAnnounce,
  onRecheck,
  onHandleRecheck,
  onResume,
  onSetSequential,
  onSetSpeedLimit,
  onSetSeedingLimits,
  onSetFilePriority,
  onAddTracker,
  onAddPublicTrackers,
  onError,
}: TorrentInspectorProps) {
  const [tab, setTab] = useState<InspectorTab>('general');
  const [trackerInput, setTrackerInput] = useState('');
  const [ratioDraft, setRatioDraft] = useState<string>('');
  const [seedMinsDraft, setSeedMinsDraft] = useState<string>('');
  const [downLimitDraft, setDownLimitDraft] = useState<string>('');
  const [upLimitDraft, setUpLimitDraft] = useState<string>('');

  useEffect(() => {
    setDownLimitDraft(String(selected.downLimitKbps ?? 0));
    setUpLimitDraft(String(selected.upLimitKbps ?? 0));
  }, [selected.id, selected.downLimitKbps, selected.upLimitKbps]);

  const pieceMap = useMemo(
    () => computePieceBuckets(selected.piecesHex || '', selected.pieceCount || 0, 240),
    [selected.piecesHex, selected.pieceCount],
  );

  const selectedHealth = useMemo(() => computeTorrentHealth(selected), [selected]);

  const peerDiagnostics = useMemo(() => {
    const list = selected.peerList;
    const total = list.length;
    let ipv6 = 0;
    let unchoked = 0;
    let encrypted = 0;
    let downSum = 0;
    const clientCounts = new Map<string, number>();
    for (const p of list) {
      if (p.address.includes(':')) ipv6++;
      const flags = p.flags || '';
      if (flags.includes('D') || flags.includes('U') || p.downSpeedBps > 0 || p.upSpeedBps > 0) unchoked++;
      if (flags.includes('E') || flags.includes('e')) encrypted++;
      downSum += p.downSpeedBps || 0;
      const clientName = (p.client || 'Unknown').trim() || 'Unknown';
      clientCounts.set(clientName, (clientCounts.get(clientName) ?? 0) + 1);
    }
    let topClient = '—';
    let topCount = 0;
    for (const [name, count] of clientCounts.entries()) {
      if (count > topCount) {
        topCount = count;
        topClient = name;
      }
    }
    return {
      total,
      ipv6,
      unchoked,
      encrypted,
      topClient,
      avgDownBps: total > 0 ? Math.round(downSum / total) : 0,
    };
  }, [selected]);

  const trackerDiagnostics = useMemo(() => {
    const counts = { working: 0, updating: 0, idle: 0, error: 0 };
    for (const tr of selected.trackers) {
      if (tr.status === 'working') counts.working++;
      else if (tr.status === 'updating') counts.updating++;
      else if (tr.status === 'error') counts.error++;
      else counts.idle++;
    }
    return counts;
  }, [selected]);

  const handleAddTracker = async (e: FormEvent) => {
    e.preventDefault();
    if (!trackerInput.trim()) return;
    onError(null);
    try {
      await onAddTracker(selected.id, trackerInput.trim());
      setTrackerInput('');
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to add tracker.');
    }
  };

  const handleSaveSeeding = async () => {
    const ratio = Number(ratioDraft || selected.ratioLimit);
    const mins = Number(seedMinsDraft || selected.seedTimeLimitMinutes);
    await onSetSeedingLimits(selected.id, Number.isFinite(ratio) ? ratio : 2, Number.isFinite(mins) ? mins : 1440);
    setRatioDraft('');
    setSeedMinsDraft('');
  };

  const handleSaveSpeedLimits = async () => {
    if (!onSetSpeedLimit) return;
    const down = Math.max(0, Math.round(Number(downLimitDraft) || 0));
    const up = Math.max(0, Math.round(Number(upLimitDraft) || 0));
    await onSetSpeedLimit(selected.id, down, up);
  };

  const inspectorTabs: Array<{ id: InspectorTab; label: string }> = [
    { id: 'general', label: 'General' },
    { id: 'files', label: `Files (${selected.files.length})` },
    { id: 'peers', label: `Peers (${selected.peerList.length})` },
    { id: 'trackers', label: `Trackers (${selected.trackers.length})` },
    { id: 'pieces', label: 'Pieces' },
    { id: 'speed', label: 'Speed Graph' },
  ];

  return (
    <section className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] overflow-hidden">
      <div className="flex items-center gap-1 px-3 pt-2 border-b border-[var(--border-subtle)] overflow-x-auto bg-[var(--bg-secondary)]">
        {inspectorTabs.map((item) => {
          const isSelected = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={isSelected}
              onClick={() => setTab(item.id)}
              className={`vk-btn px-3 py-2 text-xs font-medium whitespace-nowrap border-b-2 transition-colors ${
                isSelected
                  ? 'border-[var(--accent)] text-[var(--accent)] font-semibold'
                  : 'border-transparent text-[var(--text-secondary)] hover:text-[var(--text-main)]'
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </div>

      <div className="p-4 text-xs">
        {tab === 'general' && (
          <div className="space-y-4">
            <div
              className={`rounded-lg border px-3 py-2.5 flex flex-wrap items-center justify-between gap-3 ${
                selectedHealth.label === 'error'
                  ? 'bg-[var(--error)]/10 border-[var(--error)]/30'
                  : selectedHealth.label === 'stalled' || selectedHealth.label === 'weak'
                  ? 'bg-[var(--warning)]/10 border-[var(--warning)]/30'
                  : 'bg-[var(--bg-secondary)] border-[var(--border-subtle)]'
              }`}
            >
              <div className="min-w-0 flex items-center gap-2.5">
                {selectedHealth.label === 'error' || selectedHealth.label === 'stalled' || selectedHealth.label === 'weak' ? (
                  <AlertTriangle className={`w-4 h-4 shrink-0 ${selectedHealth.label === 'error' ? 'text-[var(--error)]' : 'text-[var(--warning)]'}`} />
                ) : (
                  <HeartPulse className="w-4 h-4 shrink-0 text-[var(--success)]" />
                )}
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-[var(--text-main)]">
                      Swarm Health: {HEALTH_META[selectedHealth.label].label} ({selectedHealth.score}/100)
                    </span>
                    <span className="text-[10px] font-mono-tabular text-[var(--text-muted)]">
                      {selectedHealth.workingTrackers} working · {selectedHealth.errorTrackers} error tracker{selectedHealth.errorTrackers === 1 ? '' : 's'}
                    </span>
                  </div>
                  <p className="text-[11px] text-[var(--text-secondary)] truncate">{selectedHealth.reason}</p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => void onAnnounce(selected.id)}
                  className="vk-btn h-7 px-2.5 rounded-md bg-[var(--bg-card)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[11px] font-medium text-[var(--text-main)] inline-flex items-center gap-1"
                >
                  <RefreshCw className="w-3 h-3 text-[var(--accent)]" />
                  <span>Re-announce All</span>
                </button>
                {onAddPublicTrackers && selectedHealth.workingTrackers === 0 && (
                  <button
                    type="button"
                    onClick={() => void onAddPublicTrackers(selected.id)}
                    className="vk-btn h-7 px-2.5 rounded-md bg-[var(--bg-card)] border border-[var(--accent)]/40 hover:bg-[var(--accent-soft)] text-[11px] font-medium text-[var(--accent)] inline-flex items-center gap-1"
                  >
                    <Plus className="w-3 h-3" />
                    <span>Add Public Trackers</span>
                  </button>
                )}
                {onRecheck && (
                  <button
                    type="button"
                    disabled={recheckingId === selected.id}
                    onClick={() => void onHandleRecheck(selected.id)}
                    className="vk-btn h-7 px-2.5 rounded-md bg-[var(--bg-card)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[11px] font-medium text-[var(--text-main)] inline-flex items-center gap-1 disabled:opacity-50"
                  >
                    <ShieldCheck className="w-3 h-3 text-[var(--accent)]" />
                    <span>{recheckingId === selected.id ? 'Checking…' : 'Force Recheck'}</span>
                  </button>
                )}
                {selected.status === 'paused' && (
                  <button
                    type="button"
                    onClick={() => void onResume(selected.id)}
                    className="vk-btn h-7 px-2.5 rounded-md bg-[var(--accent)] text-[var(--accent-contrast)] text-[11px] font-semibold inline-flex items-center gap-1 hover:brightness-110"
                  >
                    <Play className="w-3 h-3" />
                    <span>Resume</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => copyText(getMagnetFor(selected), 'Magnet link')}
                  className="vk-btn h-7 px-2.5 rounded-md bg-[var(--bg-card)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[11px] font-medium text-[var(--text-main)] inline-flex items-center gap-1"
                >
                  <Copy className="w-3 h-3 text-[var(--text-secondary)]" />
                  <span>Copy Magnet</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <dl className="space-y-2.5">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <dt className="text-[11px] text-[var(--text-muted)]">Info Hash (SHA-1)</dt>
                    <button
                      type="button"
                      onClick={() => copyText(selected.infoHash, 'Info hash')}
                      className="vk-btn inline-flex items-center gap-1 text-[11px] text-[var(--accent)] hover:underline"
                    >
                      <Copy className="w-3 h-3" /> Copy Hash
                    </button>
                  </div>
                  <dd className="font-mono-tabular text-[var(--text-main)] break-all mt-0.5">{selected.infoHash}</dd>
                </div>
                <div>
                  <dt className="text-[11px] text-[var(--text-muted)]">Save Location</dt>
                  <dd className="font-mono-tabular text-[var(--text-main)] break-all mt-0.5">{selected.savePath}</dd>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 pt-1">
                  <div>
                    <dt className="text-[11px] text-[var(--text-muted)]">Downloaded</dt>
                    <dd className="font-mono-tabular text-[var(--text-main)] mt-0.5">
                      {formatBytes(selected.downloadedBytes)} / {selected.totalBytes > 0 ? formatBytes(selected.totalBytes) : 'Pending'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-[var(--text-muted)]">Uploaded / Ratio</dt>
                    <dd className="font-mono-tabular text-[var(--text-main)] mt-0.5">
                      {formatBytes(selected.uploadedBytes)} · {formatRatio(selected.uploadedBytes, selected.downloadedBytes)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-[var(--text-muted)]">Remaining / ETA</dt>
                    <dd className="font-mono-tabular text-[var(--text-main)] mt-0.5">
                      {selected.totalBytes > selected.downloadedBytes ? formatBytes(selected.totalBytes - selected.downloadedBytes) : '0 B'} · {formatEta(selected.etaSeconds)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-[var(--text-muted)]">Verified Pieces</dt>
                    <dd className="font-mono-tabular text-[var(--text-main)] mt-0.5">
                      {selected.pieceCount > 0
                        ? `${pieceMap.verifiedCount}/${selected.pieceCount} × ${formatBytes(selected.pieceLength, 0)}`
                        : '—'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-[var(--text-muted)]">Availability</dt>
                    <dd className="font-mono-tabular text-[var(--text-main)] mt-0.5">{selected.availability.toFixed(2)}</dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-[var(--text-muted)]">Active Caps</dt>
                    <dd className="font-mono-tabular text-[var(--text-main)] mt-0.5">
                      {selected.downLimitKbps ? `${selected.downLimitKbps}K↓` : '∞↓'} / {selected.upLimitKbps ? `${selected.upLimitKbps}K↑` : '∞↑'}
                    </dd>
                  </div>
                </div>
                {selected.webSeeds && selected.webSeeds.length > 0 && (
                  <div>
                    <dt className="text-[11px] text-[var(--text-muted)] flex items-center gap-1">
                      <Globe className="w-3 h-3 text-[var(--accent)]" /> BEP-19 HTTP Web Seeds ({selected.webSeeds.length})
                    </dt>
                    <dd className="font-mono-tabular text-[11px] text-[var(--text-secondary)] space-y-0.5 mt-0.5 max-h-16 overflow-y-auto">
                      {selected.webSeeds.map((ws) => (
                        <div key={ws} className="truncate" title={ws}>
                          {ws}
                        </div>
                      ))}
                    </dd>
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => copyText(getMagnetFor(selected), 'Magnet link')}
                    className="vk-btn inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-main)]"
                  >
                    <Copy className="w-3.5 h-3.5 text-[var(--accent)]" />
                    <span>Copy Magnet Link</span>
                  </button>
                  {selected.hasTorrentFile && (
                    <a
                      href={api.getTorrentFileUrl(selected.id)}
                      download={`${selected.name}.torrent`}
                      className="vk-btn inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-main)]"
                    >
                      <Download className="w-3.5 h-3.5 text-[var(--accent)]" />
                      <span>Download .torrent File</span>
                    </a>
                  )}
                  {onRecheck && (
                    <button
                      type="button"
                      disabled={recheckingId === selected.id}
                      onClick={() => void onHandleRecheck(selected.id)}
                      className="vk-btn inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-main)] disabled:opacity-50"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5 text-[var(--success)]" />
                      <span>{recheckingId === selected.id ? 'Checking Pieces…' : 'Force Recheck'}</span>
                    </button>
                  )}
                </div>
              </dl>

              <div className="space-y-3 border-t md:border-t-0 md:border-l border-[var(--border-subtle)] pt-4 md:pt-0 md:pl-6">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="font-medium text-[var(--text-main)]">Sequential Downloading</div>
                    <div className="text-[11px] text-[var(--text-muted)]">Download pieces in order for media previewing</div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={selected.sequential}
                    onClick={() => void onSetSequential(selected.id, !selected.sequential)}
                    className={`vk-btn w-10 h-5 rounded-full relative transition-colors ${
                      selected.sequential ? 'bg-[var(--accent)]' : 'bg-[var(--bg-hover)]'
                    }`}
                  >
                    <span
                      className={`w-4 h-4 rounded-full bg-white absolute top-0.5 transition-transform ${
                        selected.sequential ? 'translate-x-5' : 'translate-x-0.5'
                      }`}
                    />
                  </button>
                </div>

                {onSetSpeedLimit && (
                  <div className="pt-2 border-t border-[var(--border-subtle)] space-y-2">
                    <div className="font-medium text-[var(--text-main)] flex items-center gap-1.5">
                      <Gauge className="w-3.5 h-3.5 text-[var(--accent)]" />
                      <span>Per-Torrent Speed Caps (KB/s, 0 = unlimited)</span>
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                      <label className="space-y-1">
                        <span className="text-[11px] text-[var(--text-muted)]">Download Cap</span>
                        <input
                          type="number"
                          min="0"
                          value={downLimitDraft}
                          onChange={(e) => setDownLimitDraft(e.target.value)}
                          className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-[11px] text-[var(--text-muted)]">Upload Cap</span>
                        <input
                          type="number"
                          min="0"
                          value={upLimitDraft}
                          onChange={(e) => setUpLimitDraft(e.target.value)}
                          className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
                        />
                      </label>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleSaveSpeedLimits()}
                      className="vk-btn h-8 px-3 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)] font-medium"
                    >
                      Apply Speed Caps
                    </button>
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3 pt-2 border-t border-[var(--border-subtle)]">
                  <label className="space-y-1">
                    <span className="text-[11px] text-[var(--text-muted)]">Seed Ratio Limit</span>
                    <input
                      type="number"
                      step="0.1"
                      min="0"
                      value={ratioDraft || selected.ratioLimit}
                      onChange={(e) => setRatioDraft(e.target.value)}
                      className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] text-[var(--text-muted)]">Seed Time (min)</span>
                    <input
                      type="number"
                      min="0"
                      value={seedMinsDraft || selected.seedTimeLimitMinutes}
                      onChange={(e) => setSeedMinsDraft(e.target.value)}
                      className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
                    />
                  </label>
                </div>
                <button
                  type="button"
                  onClick={() => void handleSaveSeeding()}
                  className="vk-btn h-8 px-3 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)] font-medium"
                >
                  Apply Seeding Policy
                </button>
              </div>
            </div>
          </div>
        )}

        {tab === 'files' &&
          (selected.files.length === 0 ? (
            <p className="text-[var(--text-muted)] py-4">
              File list is unavailable until metadata is retrieved from a .torrent file or peer swarm.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)]">
                    <th className="py-2 pr-3">File Path</th>
                    <th className="py-2 px-3 w-28 text-right">Size</th>
                    <th className="py-2 pl-3 w-36 text-right">Priority</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {selected.files.map((f) => (
                    <tr key={f.fileIndex}>
                      <td className="py-2 pr-3 font-mono-tabular text-[var(--text-main)]">{f.path}</td>
                      <td className="py-2 px-3 font-mono-tabular text-right text-[var(--text-secondary)]">
                        {formatBytes(f.sizeBytes)}
                      </td>
                      <td className="py-2 pl-3 text-right">
                        <select
                          aria-label={`Priority for ${f.path}`}
                          value={f.priority}
                          onChange={(e) => void onSetFilePriority(selected.id, f.fileIndex, e.target.value as FilePriority)}
                          className="h-7 px-2 rounded bg-[var(--bg-input)] border border-[var(--border)] text-xs text-[var(--text-main)]"
                        >
                          <option value="skip">Do not download</option>
                          <option value="low">Low</option>
                          <option value="normal">Normal</option>
                          <option value="high">High</option>
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}

        {tab === 'peers' && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
              <div className="rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-subtle)] px-2.5 py-2">
                <div className="text-[10px] text-[var(--text-muted)]">Total / IPv6</div>
                <div className="font-mono-tabular text-xs font-semibold text-[var(--text-main)] mt-0.5">
                  {peerDiagnostics.total} <span className="text-[var(--text-muted)] font-normal">/ {peerDiagnostics.ipv6}</span>
                </div>
              </div>
              <div className="rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-subtle)] px-2.5 py-2">
                <div className="text-[10px] text-[var(--text-muted)]">Seeds / Leechers</div>
                <div className="font-mono-tabular text-xs font-semibold text-[var(--text-main)] mt-0.5">
                  {selected.seeds} <span className="text-[var(--text-muted)] font-normal">/ {selected.peers}</span>
                </div>
              </div>
              <div className="rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-subtle)] px-2.5 py-2">
                <div className="text-[10px] text-[var(--text-muted)]">Trackers OK / Err</div>
                <div className="font-mono-tabular text-xs font-semibold text-[var(--text-main)] mt-0.5">
                  <span className="text-[var(--success)]">{trackerDiagnostics.working}</span>
                  <span className="text-[var(--text-muted)] font-normal"> / </span>
                  <span className={trackerDiagnostics.error > 0 ? 'text-[var(--error)]' : 'text-[var(--text-secondary)]'}>{trackerDiagnostics.error}</span>
                </div>
              </div>
              <div className="rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-subtle)] px-2.5 py-2">
                <div className="text-[10px] text-[var(--text-muted)]">Active / Encrypted</div>
                <div className="font-mono-tabular text-xs font-semibold text-[var(--text-main)] mt-0.5">
                  {peerDiagnostics.unchoked} <span className="text-[var(--text-muted)] font-normal">/ {peerDiagnostics.encrypted}</span>
                </div>
              </div>
              <div className="rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-subtle)] px-2.5 py-2">
                <div className="text-[10px] text-[var(--text-muted)]">Avg Peer Down</div>
                <div className="font-mono-tabular text-xs font-semibold text-[var(--accent)] mt-0.5">
                  {peerDiagnostics.avgDownBps > 0 ? formatSpeed(peerDiagnostics.avgDownBps) : '—'}
                </div>
              </div>
              <div className="rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-subtle)] px-2.5 py-2 min-w-0">
                <div className="text-[10px] text-[var(--text-muted)]">Top Client</div>
                <div className="text-xs font-semibold text-[var(--text-main)] mt-0.5 truncate" title={peerDiagnostics.topClient}>
                  {peerDiagnostics.topClient}
                </div>
              </div>
            </div>
            {selected.peerList.length === 0 ? (
              <div className="py-4 text-[var(--text-secondary)] space-y-1">
                <p className="font-medium text-[var(--text-main)]">No active peer connections yet</p>
                <p className="text-[11px] text-[var(--text-muted)]">
                  Real peers appear here as soon as trackers return reachable endpoints and TCP handshakes complete.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)]">
                      <th className="py-2 pr-3">IP : Port</th>
                      <th className="py-2 px-3">Client</th>
                      <th className="py-2 px-3 w-24">Source</th>
                      <th className="py-2 px-3 w-20 text-right">Progress</th>
                      <th className="py-2 px-3 w-24 text-right">Down</th>
                      <th className="py-2 px-3 w-24 text-right">Up</th>
                      <th className="py-2 pl-3 w-24 text-right">Flags</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)] font-mono-tabular">
                    {selected.peerList.map((peer) => {
                      const isIpv6 = peer.address.includes(':');
                      const formattedEndpoint = isIpv6 ? `[${peer.address}]:${peer.port}` : `${peer.address}:${peer.port}`;
                      return (
                        <tr key={formattedEndpoint}>
                          <td className="py-2 pr-3 text-[var(--text-main)]">
                            <span>{formattedEndpoint}</span>
                            {isIpv6 && (
                              <span className="ml-1.5 px-1 py-0.2 rounded text-[9px] bg-[var(--accent-soft)] text-[var(--accent)]">
                                IPv6
                              </span>
                            )}
                          </td>
                          <td className="py-2 px-3 text-[var(--text-secondary)]">{peer.client}</td>
                          <td className="py-2 px-3 text-[11px] text-[var(--text-muted)] uppercase">
                            {peer.source ?? 'peer'}
                          </td>
                          <td className="py-2 px-3 text-right text-[var(--text-secondary)]">{peer.progress.toFixed(0)}%</td>
                          <td className="py-2 px-3 text-right text-[var(--accent)]">{peer.downSpeedBps > 0 ? formatSpeed(peer.downSpeedBps) : '—'}</td>
                          <td className="py-2 px-3 text-right text-[var(--success)]">{peer.upSpeedBps > 0 ? formatSpeed(peer.upSpeedBps) : '—'}</td>
                          <td className="py-2 pl-3 text-right text-[var(--text-muted)]">{peer.flags}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {tab === 'trackers' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-subtle)] px-3 py-2 text-[11px]">
              <div className="flex flex-wrap items-center gap-3 font-mono-tabular">
                <span className="inline-flex items-center gap-1.5 text-[var(--text-secondary)]">
                  <Activity className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span>Trackers:</span>
                </span>
                <span className="text-[var(--success)]">{trackerDiagnostics.working} working</span>
                <span className="text-[var(--accent)]">{trackerDiagnostics.updating} updating</span>
                <span className="text-[var(--text-muted)]">{trackerDiagnostics.idle} idle</span>
                <span className={trackerDiagnostics.error > 0 ? 'text-[var(--error)] font-medium' : 'text-[var(--text-muted)]'}>
                  {trackerDiagnostics.error} error
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {onAddPublicTrackers && (
                  <button
                    type="button"
                    onClick={() => void onAddPublicTrackers(selected.id)}
                    className="vk-btn h-7 px-2.5 rounded-md bg-[var(--bg-card)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)] inline-flex items-center gap-1"
                  >
                    <Plus className="w-3 h-3 text-[var(--accent)]" />
                    <span>Public Trackers</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void onAnnounce(selected.id)}
                  className="vk-btn h-7 px-2.5 rounded-md bg-[var(--bg-card)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)] inline-flex items-center gap-1"
                >
                  <RefreshCw className="w-3 h-3 text-[var(--accent)]" />
                  <span>Re-announce All</span>
                </button>
              </div>
            </div>
            <form onSubmit={(e) => void handleAddTracker(e)} className="flex gap-2">
              <input
                type="text"
                value={trackerInput}
                onChange={(e) => setTrackerInput(e.target.value)}
                placeholder="udp://tracker.example.org:1337/announce"
                className="flex-1 h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
              />
              <button
                type="submit"
                className="vk-btn h-8 px-3 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)] flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" /> Add Tracker
              </button>
            </form>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)]">
                    <th className="py-2 pr-3">URL</th>
                    <th className="py-2 px-3 w-24">Status</th>
                    <th className="py-2 px-3 w-20 text-right">Seeds</th>
                    <th className="py-2 px-3 w-20 text-right">Peers</th>
                    <th className="py-2 px-3 w-28">Last Announce</th>
                    <th className="py-2 pl-3">Message</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {selected.trackers.map((tr) => (
                    <tr key={tr.url}>
                      <td className="py-2 pr-3 font-mono-tabular text-[var(--text-main)] break-all">{tr.url}</td>
                      <td className={`py-2 px-3 capitalize font-medium ${tr.status === 'working' ? 'text-[var(--success)]' : tr.status === 'error' ? 'text-[var(--error)]' : 'text-[var(--text-muted)]'}`}>
                        {tr.status}
                      </td>
                      <td className="py-2 px-3 text-right font-mono-tabular text-[var(--text-secondary)]">{tr.seeds}</td>
                      <td className="py-2 px-3 text-right font-mono-tabular text-[var(--text-secondary)]">{tr.peers}</td>
                      <td className="py-2 px-3 font-mono-tabular text-[var(--text-muted)]">{formatRelativeTime(tr.lastAnnounce)}</td>
                      <td className="py-2 pl-3 text-[var(--text-secondary)]">{tr.message}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'pieces' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)] font-mono-tabular">
              <span>
                Verified: <strong className="text-[var(--text-main)]">{pieceMap.verifiedCount}</strong> / {selected.pieceCount || 0} pieces
                {selected.pieceCount > 0 ? ` (${((pieceMap.verifiedCount / selected.pieceCount) * 100).toFixed(1)}%)` : ''}
              </span>
              <div className="flex items-center gap-3">
                <span>Piece length: {selected.pieceLength > 0 ? formatBytes(selected.pieceLength, 0) : '—'}</span>
                {selected.pieceCount > pieceMap.buckets.length && (
                  <span>{pieceMap.buckets.length} proportional blocks</span>
                )}
              </div>
            </div>
            {selected.pieceCount > 0 ? (
              <>
                <div
                  className="grid gap-1"
                  style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(12px, 1fr))' }}
                >
                  {pieceMap.buckets.map((bucket) => {
                    const rangeLabel =
                      bucket.startPiece === bucket.endPiece
                        ? `Piece #${bucket.startPiece}`
                        : `Pieces #${bucket.startPiece}–#${bucket.endPiece}`;
                    const statusClass =
                      bucket.ratio >= 1
                        ? 'bg-[var(--accent)] border-[var(--accent)]'
                        : bucket.ratio > 0
                        ? 'bg-[var(--accent)]/45 border-[var(--accent)]/60'
                        : 'bg-[var(--bg-secondary)] border-[var(--border-subtle)]';
                    return (
                      <div
                        key={bucket.index}
                        title={`${rangeLabel} · ${bucket.havePieces}/${bucket.totalPieces} verified`}
                        className={`h-3 rounded-[2px] border ${statusClass}`}
                      />
                    );
                  })}
                </div>
                <div className="flex flex-wrap items-center gap-4 text-[11px] text-[var(--text-muted)] pt-1">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-[2px] bg-[var(--accent)] inline-block" /> Complete
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-[2px] bg-[var(--accent)]/45 border border-[var(--accent)]/60 inline-block" /> Partial
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-[2px] bg-[var(--bg-secondary)] border border-[var(--border-subtle)] inline-block" /> Pending
                  </span>
                </div>
              </>
            ) : (
              <p className="text-[var(--text-muted)]">Piece bitfield appears once .torrent metadata is loaded.</p>
            )}
          </div>
        )}

        {tab === 'speed' && (
          <SpeedChart samples={selected.speedHistory.length > 1 ? selected.speedHistory : globalSpeedHistory} height={150} />
        )}
      </div>
    </section>
  );
}

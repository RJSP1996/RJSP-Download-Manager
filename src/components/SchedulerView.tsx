import { useState, type FormEvent } from 'react';
import { CalendarClock, Moon, Plus, Sun, Trash2 } from 'lucide-react';
import type { DownloadItem, ScheduleRule } from '../shared/types';
import { formatBytes } from '../shared/utils';

interface SchedulerViewProps {
  schedules: ScheduleRule[];
  scheduledDownloads: DownloadItem[];
  onSaveRule: (rule: ScheduleRule) => Promise<void>;
  onDeleteRule: (id: string) => Promise<void>;
  onStartDownloadNow: (id: string) => Promise<void>;
}

const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function SchedulerView({
  schedules,
  scheduledDownloads,
  onSaveRule,
  onDeleteRule,
  onStartDownloadNow,
}: SchedulerViewProps) {
  const [name, setName] = useState('');
  const [startTime, setStartTime] = useState('22:00');
  const [endTime, setEndTime] = useState('06:00');
  const [action, setAction] = useState<ScheduleRule['action']>('limit');
  const [maxDown, setMaxDown] = useState('2048');
  const [days, setDays] = useState<number[]>([1, 2, 3, 4, 5]);
  const [error, setError] = useState<string | null>(null);

  const dayRule = schedules.find((s) => s.id === 'sched-day-cap');
  const nightRule = schedules.find((s) => s.id === 'sched-night-cap');
  const [dayCapInput, setDayCapInput] = useState(String(dayRule?.maxDownloadKbps || 2048));
  const [nightCapInput, setNightCapInput] = useState(String(nightRule?.maxDownloadKbps || 10240));

  const saveDayNightPreset = async (mode: 'day' | 'night', enabled: boolean) => {
    const isDay = mode === 'day';
    const rawCap = Math.max(0, Number(isDay ? dayCapInput : nightCapInput) || 0);
    await onSaveRule({
      id: isDay ? 'sched-day-cap' : 'sched-night-cap',
      name: isDay ? 'Daytime Bandwidth Cap' : 'Nighttime Bandwidth Cap',
      enabled,
      type: 'bandwidth',
      startTime: isDay ? dayRule?.startTime || '08:00' : nightRule?.startTime || '22:00',
      endTime: isDay ? dayRule?.endTime || '22:00' : nightRule?.endTime || '08:00',
      days: [0, 1, 2, 3, 4, 5, 6],
      maxDownloadKbps: rawCap,
      maxUploadKbps: 0,
      action: 'limit',
    });
  };

  const toggleDay = (d: number) => {
    setDays((prev) => (prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d].sort()));
  };

  const handleAdd = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('Enter a name for the schedule rule.');
      return;
    }
    if (days.length === 0) {
      setError('Select at least one day of the week.');
      return;
    }
    setError(null);
    await onSaveRule({
      id: `sched_${Date.now()}`,
      name: name.trim(),
      enabled: true,
      type: action === 'limit' ? 'bandwidth' : 'queue-window',
      startTime,
      endTime,
      days,
      maxDownloadKbps: action === 'limit' ? Math.max(0, Number(maxDown) || 0) : 0,
      maxUploadKbps: 0,
      action,
    });
    setName('');
  };

  return (
    <div className="space-y-5 pb-6">
      <div>
        <h1 className="text-lg font-semibold tracking-tight text-[var(--text-main)]">Scheduled Downloads</h1>
        <p className="text-xs text-[var(--text-secondary)] mt-0.5">
          Configure global bandwidth windows and automated queue start times
        </p>
      </div>

      {/* Day / Night Quick Bandwidth Presets */}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-8 h-8 rounded-lg bg-[var(--accent-soft)] border border-[var(--accent)]/25 flex items-center justify-center shrink-0">
                <Sun className="w-4 h-4 text-[var(--accent)]" />
              </span>
              <div className="min-w-0">
                <div className="text-xs font-semibold text-[var(--text-main)]">Daytime Cap</div>
                <div className="text-[11px] font-mono-tabular text-[var(--text-muted)]">
                  {dayRule?.startTime || '08:00'} – {dayRule?.endTime || '22:00'} daily
                </div>
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={Boolean(dayRule?.enabled)}
              aria-label="Toggle Daytime Bandwidth Cap"
              onClick={() => void saveDayNightPreset('day', !dayRule?.enabled)}
              className={`vk-btn w-10 h-5 rounded-full relative transition-colors shrink-0 ${
                dayRule?.enabled ? 'bg-[var(--accent)]' : 'bg-[var(--bg-hover)]'
              }`}
            >
              <span
                className={`w-4 h-4 rounded-full bg-white absolute top-0.5 transition-transform ${
                  dayRule?.enabled ? 'translate-x-5' : 'translate-x-0.5'
                }`}
              />
            </button>
          </div>
          <div className="flex items-center gap-2 text-xs">
            <input
              type="number"
              min="0"
              value={dayCapInput}
              onChange={(e) => setDayCapInput(e.target.value)}
              aria-label="Daytime cap in KB/s"
              className="flex-1 h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
            />
            <span className="text-[11px] text-[var(--text-muted)] shrink-0">KB/s</span>
            <button
              type="button"
              onClick={() => void saveDayNightPreset('day', true)}
              className="vk-btn h-8 px-3 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)] font-medium shrink-0"
            >
              Apply
            </button>
          </div>
        </div>

        <div className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-8 h-8 rounded-lg bg-[var(--accent-soft)] border border-[var(--accent)]/25 flex items-center justify-center shrink-0">
                <Moon className="w-4 h-4 text-[var(--accent)]" />
              </span>
              <div className="min-w-0">
                <div className="text-xs font-semibold text-[var(--text-main)]">Nighttime Cap</div>
                <div className="text-[11px] font-mono-tabular text-[var(--text-muted)]">
                  {nightRule?.startTime || '22:00'} – {nightRule?.endTime || '08:00'} daily
                </div>
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={Boolean(nightRule?.enabled)}
              aria-label="Toggle Nighttime Bandwidth Cap"
              onClick={() => void saveDayNightPreset('night', !nightRule?.enabled)}
              className={`vk-btn w-10 h-5 rounded-full relative transition-colors shrink-0 ${
                nightRule?.enabled ? 'bg-[var(--accent)]' : 'bg-[var(--bg-hover)]'
              }`}
            >
              <span
                className={`w-4 h-4 rounded-full bg-white absolute top-0.5 transition-transform ${
                  nightRule?.enabled ? 'translate-x-5' : 'translate-x-0.5'
                }`}
              />
            </button>
          </div>
          <div className="flex items-center gap-2 text-xs">
            <input
              type="number"
              min="0"
              value={nightCapInput}
              onChange={(e) => setNightCapInput(e.target.value)}
              aria-label="Nighttime cap in KB/s"
              className="flex-1 h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
            />
            <span className="text-[11px] text-[var(--text-muted)] shrink-0">KB/s</span>
            <button
              type="button"
              onClick={() => void saveDayNightPreset('night', true)}
              className="vk-btn h-8 px-3 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)] font-medium shrink-0"
            >
              Apply
            </button>
          </div>
        </div>
      </section>

      {/* Add Schedule Rule */}
      <form
        onSubmit={(e) => void handleAdd(e)}
        className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] p-4 space-y-3"
      >
        <h2 className="text-sm font-semibold text-[var(--text-main)] flex items-center gap-2">
          <CalendarClock className="w-4 h-4 text-[var(--accent)]" />
          <span>New Bandwidth or Queue Rule</span>
        </h2>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
          <label className="space-y-1 lg:col-span-2">
            <span className="text-[11px] text-[var(--text-secondary)]">Rule Name</span>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Evening Stream Protection"
              className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--text-secondary)]">Start</span>
            <input
              type="time"
              value={startTime}
              onChange={(e) => setStartTime(e.target.value)}
              className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--text-secondary)]">End</span>
            <input
              type="time"
              value={endTime}
              onChange={(e) => setEndTime(e.target.value)}
              className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--text-secondary)]">Action</span>
            <select
              value={action}
              onChange={(e) => setAction(e.target.value as ScheduleRule['action'])}
              className="w-full h-8 px-2 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
            >
              <option value="limit">Throttle speed</option>
              <option value="resume-all">Start queued</option>
              <option value="pause-all">Pause all</option>
            </select>
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex flex-wrap items-center gap-1.5">
            {DAY_LABELS.map((lbl, idx) => (
              <button
                key={lbl}
                type="button"
                onClick={() => toggleDay(idx)}
                className={`vk-btn h-7 px-2.5 rounded-md text-[11px] font-medium border ${
                  days.includes(idx)
                    ? 'bg-[var(--accent-soft)] border-[var(--accent)]/50 text-[var(--accent)]'
                    : 'bg-[var(--bg-secondary)] border-[var(--border-subtle)] text-[var(--text-muted)]'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            {action === 'limit' && (
              <label className="flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
                <span>Cap (KB/s)</span>
                <input
                  type="number"
                  min="0"
                  value={maxDown}
                  onChange={(e) => setMaxDown(e.target.value)}
                  className="w-24 h-8 px-2 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
                />
              </label>
            )}
            <button
              type="submit"
              className="vk-btn h-8 px-3.5 rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] text-xs font-semibold flex items-center gap-1.5 hover:brightness-110"
            >
              <Plus className="w-3.5 h-3.5" /> Add Rule
            </button>
          </div>
        </div>
        {error && <p className="text-xs text-[var(--error)]">{error}</p>}
      </form>

      {/* Active Rules */}
      <section className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] overflow-hidden">
        <div className="px-4 py-2.5 border-b border-[var(--border-subtle)] flex items-center justify-between">
          <h2 className="text-xs font-semibold text-[var(--text-main)]">
            Bandwidth &amp; Queue Rules ({schedules.length})
          </h2>
          <span className="text-[11px] text-[var(--text-muted)]">Evaluated every minute in local time</span>
        </div>
        {schedules.length === 0 ? (
          <p className="p-6 text-xs text-[var(--text-muted)] text-center">No schedule rules configured.</p>
        ) : (
          <div className="divide-y divide-[var(--border-subtle)]">
            {schedules.map((rule) => (
              <div key={rule.id} className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs hover:bg-[var(--bg-hover)]/40 transition-colors">
                <div className="min-w-0">
                  <div className="font-medium text-[var(--text-main)]">{rule.name}</div>
                  <div className="text-[11px] text-[var(--text-muted)] font-mono-tabular mt-0.5">
                    {rule.startTime} – {rule.endTime} · {rule.days.map((d) => DAY_LABELS[d]).join(', ')} ·{' '}
                    {rule.action === 'limit' ? `Limit ${rule.maxDownloadKbps} KB/s` : rule.action === 'pause-all' ? 'Pause all transfers' : 'Resume queued transfers'}
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={rule.enabled}
                    aria-label={`Toggle ${rule.name}`}
                    onClick={() => void onSaveRule({ ...rule, enabled: !rule.enabled })}
                    className={`vk-btn w-10 h-5 rounded-full relative transition-colors ${
                      rule.enabled ? 'bg-[var(--accent)]' : 'bg-[var(--bg-hover)]'
                    }`}
                  >
                    <span
                      className={`w-4 h-4 rounded-full bg-white absolute top-0.5 transition-transform ${
                        rule.enabled ? 'translate-x-5' : 'translate-x-0.5'
                      }`}
                    />
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete ${rule.name}`}
                    onClick={() => void onDeleteRule(rule.id)}
                    className="vk-btn h-7 w-7 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--error)] hover:bg-[var(--error)]/10"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Scheduled Individual Downloads */}
      <section className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] overflow-hidden">
        <div className="px-4 py-2.5 border-b border-[var(--border-subtle)]">
          <h2 className="text-xs font-semibold text-[var(--text-main)]">
            Queued for Future Start ({scheduledDownloads.length})
          </h2>
        </div>
        {scheduledDownloads.length === 0 ? (
          <p className="p-6 text-xs text-[var(--text-muted)] text-center">
            No individual downloads are scheduled for later. Use "Add Download" to pick a future start time.
          </p>
        ) : (
          <div className="divide-y divide-[var(--border-subtle)] text-xs">
            {scheduledDownloads.map((item) => (
              <div key={item.id} className="px-4 py-3 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="font-medium text-[var(--text-main)] truncate">{item.filename}</div>
                  <div className="text-[11px] text-[var(--text-muted)] font-mono-tabular">
                    Starts {item.scheduledAt ? new Date(item.scheduledAt).toLocaleString() : '—'} · {formatBytes(item.totalBytes)}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void onStartDownloadNow(item.id)}
                  className="vk-btn h-7 px-3 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)]"
                >
                  Start Now
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

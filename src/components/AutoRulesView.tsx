import { useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  FlaskConical,
  Pencil,
  Plus,
  Sparkles,
  Trash2,
  Zap,
} from 'lucide-react';
import type {
  AutoRule,
  AutoRuleMatchType,
  DownloadCategory,
  MediaConvertFormat,
} from '../shared/types';

interface AutoRulesViewProps {
  rules: AutoRule[];
  onSaveRule: (rule: Partial<AutoRule> & { name: string; pattern: string }) => Promise<void>;
  onDeleteRule: (id: string) => Promise<void>;
  onTestRule: (url: string, filename: string) => Promise<{ matched: AutoRule | null }>;
  onNotify: (msg: string, tone?: 'success' | 'info' | 'error') => void;
}

const MATCH_TYPES: Array<{ id: AutoRuleMatchType; label: string; hint: string }> = [
  { id: 'domain', label: 'Domain', hint: '*.github.com, releases.ubuntu.com' },
  { id: 'extension', label: 'Extension', hint: 'zip, rar, 7z, iso, mp4' },
  { id: 'contains', label: 'URL Contains', hint: '/releases/, podcast' },
  { id: 'regex', label: 'Regex', hint: '1080p|2160p' },
];

const CATEGORIES: DownloadCategory[] = ['Programs', 'Videos', 'Audio', 'Documents', 'Compressed', 'Torrents', 'Other'];
const CONVERT_FORMATS: MediaConvertFormat[] = ['mp3', 'm4a', 'wav', 'flac', 'mp4', 'webm'];

export function AutoRulesView({ rules, onSaveRule, onDeleteRule, onTestRule, onNotify }: AutoRulesViewProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [matchType, setMatchType] = useState<AutoRuleMatchType>('domain');
  const [pattern, setPattern] = useState('');
  const [targetCategory, setTargetCategory] = useState<DownloadCategory | ''>('');
  const [destinationDir, setDestinationDir] = useState('');
  const [connections, setConnections] = useState(0);
  const [speedLimitKbps, setSpeedLimitKbps] = useState(0);
  const [priority, setPriority] = useState(5);
  const [startPaused, setStartPaused] = useState(false);
  const [autoExtract, setAutoExtract] = useState(false);
  const [autoConvertFormat, setAutoConvertFormat] = useState<MediaConvertFormat | ''>('');
  const [saving, setSaving] = useState(false);

  const [testUrl, setTestUrl] = useState('');
  const [testFilename, setTestFilename] = useState('');
  const [testResult, setTestResult] = useState<{ tested: boolean; matched: AutoRule | null }>({ tested: false, matched: null });

  const resetForm = () => {
    setEditingId(null);
    setName('');
    setMatchType('domain');
    setPattern('');
    setTargetCategory('');
    setDestinationDir('');
    setConnections(0);
    setSpeedLimitKbps(0);
    setPriority(5);
    setStartPaused(false);
    setAutoExtract(false);
    setAutoConvertFormat('');
  };

  const applyPreset = (preset: 'youtube-mp3' | 'archives' | 'isos') => {
    setEditingId(null);
    if (preset === 'youtube-mp3') {
      setName('YouTube to MP3');
      setMatchType('domain');
      setPattern('*.youtube.com, youtu.be');
      setTargetCategory('Audio');
      setConnections(4);
      setSpeedLimitKbps(0);
      setPriority(6);
      setStartPaused(false);
      setAutoExtract(false);
      setAutoConvertFormat('mp3');
    } else if (preset === 'archives') {
      setName('Auto-Extract Archives');
      setMatchType('extension');
      setPattern('zip, tar, gz, 7z');
      setTargetCategory('Compressed');
      setConnections(8);
      setSpeedLimitKbps(0);
      setPriority(5);
      setStartPaused(false);
      setAutoExtract(true);
      setAutoConvertFormat('');
    } else {
      setName('High-Speed ISOs');
      setMatchType('extension');
      setPattern('iso, img, dmg');
      setTargetCategory('Programs');
      setConnections(16);
      setSpeedLimitKbps(0);
      setPriority(8);
      setStartPaused(false);
      setAutoExtract(false);
      setAutoConvertFormat('');
    }
  };

  const handleEdit = (rule: AutoRule) => {
    setEditingId(rule.id);
    setName(rule.name);
    setMatchType(rule.matchType);
    setPattern(rule.pattern);
    setTargetCategory(rule.targetCategory ?? '');
    setDestinationDir(rule.destinationDir ?? '');
    setConnections(rule.connections);
    setSpeedLimitKbps(rule.speedLimitKbps);
    setPriority(rule.priority);
    setStartPaused(rule.startPaused);
    setAutoExtract(rule.autoExtract);
    setAutoConvertFormat(rule.autoConvertFormat ?? '');
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim() || !pattern.trim()) {
      onNotify('Enter both a rule name and a matching pattern.', 'error');
      return;
    }
    setSaving(true);
    try {
      await onSaveRule({
        id: editingId ?? undefined,
        name: name.trim(),
        matchType,
        pattern: pattern.trim(),
        targetCategory: targetCategory || null,
        destinationDir: destinationDir.trim() || null,
        connections,
        speedLimitKbps,
        priority,
        startPaused,
        autoExtract,
        autoConvertFormat: autoConvertFormat || null,
        enabled: true,
      });
      onNotify(editingId ? 'Auto-rule updated.' : 'Auto-rule created.', 'success');
      resetForm();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Unable to save auto-rule.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleRunTest = async (e: FormEvent) => {
    e.preventDefault();
    if (!testUrl.trim() && !testFilename.trim()) {
      onNotify('Enter a sample URL or filename to test.', 'error');
      return;
    }
    try {
      const res = await onTestRule(testUrl.trim(), testFilename.trim());
      setTestResult({ tested: true, matched: res.matched });
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Rule test failed.', 'error');
    }
  };

  const activeHint = MATCH_TYPES.find((m) => m.id === matchType)?.hint ?? '';

  return (
    <div className="space-y-5 pb-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold tracking-tight text-[var(--text-main)]">Smart Auto-Rules</h1>
          <p className="text-xs text-[var(--text-secondary)] mt-0.5">
            Automatically route, tune connections, throttle, extract, or convert downloads by domain or file extension
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => applyPreset('youtube-mp3')}
            className="vk-btn h-7 px-2.5 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-main)] hover:bg-[var(--bg-hover)] flex items-center gap-1.5"
          >
            <Sparkles className="w-3 h-3 text-[var(--text-muted)]" />
            YouTube → MP3
          </button>
          <button
            type="button"
            onClick={() => applyPreset('archives')}
            className="vk-btn h-7 px-2.5 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-main)] hover:bg-[var(--bg-hover)] flex items-center gap-1.5"
          >
            <Sparkles className="w-3 h-3 text-[var(--text-muted)]" />
            Auto-Extract Archives
          </button>
          <button
            type="button"
            onClick={() => applyPreset('isos')}
            className="vk-btn h-7 px-2.5 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-main)] hover:bg-[var(--bg-hover)] flex items-center gap-1.5"
          >
            <Sparkles className="w-3 h-3 text-[var(--text-muted)]" />
            High-Speed ISOs
          </button>
        </div>
      </div>

      {/* Create / Edit Rule Form */}
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] p-4 space-y-3"
      >
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[var(--text-main)] flex items-center gap-2">
            <Zap className="w-4 h-4 text-[var(--accent)]" />
            <span>{editingId ? 'Edit Auto-Rule' : 'New Auto-Rule'}</span>
          </h2>
          {editingId && (
            <button
              type="button"
              onClick={resetForm}
              className="text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-main)]"
            >
              Cancel edit
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--text-secondary)]">Rule Name</span>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="GitHub Releases Fast"
              className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--text-secondary)]">Match Type</span>
            <select
              value={matchType}
              onChange={(e) => setMatchType(e.target.value as AutoRuleMatchType)}
              className="w-full h-8 px-2 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
            >
              {MATCH_TYPES.map((m) => (
                <option key={m.id} value={m.id}>{m.label}</option>
              ))}
            </select>
          </label>
          <label className="space-y-1 lg:col-span-2">
            <span className="text-[11px] text-[var(--text-secondary)]">Pattern (comma-separated for domain/ext)</span>
            <input
              type="text"
              value={pattern}
              onChange={(e) => setPattern(e.target.value)}
              placeholder={activeHint}
              className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
            />
          </label>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--text-secondary)]">Category</span>
            <select
              value={targetCategory}
              onChange={(e) => setTargetCategory(e.target.value as DownloadCategory | '')}
              className="w-full h-8 px-2 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
            >
              <option value="">Auto-detect</option>
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--text-secondary)]">Connections</span>
            <input
              type="number"
              min={0}
              max={32}
              value={connections}
              onChange={(e) => setConnections(Math.max(0, Math.min(32, Number(e.target.value) || 0)))}
              className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--text-secondary)]">Speed Limit (KB/s)</span>
            <input
              type="number"
              min={0}
              step={64}
              value={speedLimitKbps}
              onChange={(e) => setSpeedLimitKbps(Math.max(0, Number(e.target.value) || 0))}
              className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--text-secondary)]">Priority (1-10)</span>
            <input
              type="number"
              min={1}
              max={10}
              value={priority}
              onChange={(e) => setPriority(Math.max(1, Math.min(10, Number(e.target.value) || 5)))}
              className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--text-secondary)]">Auto-Convert</span>
            <select
              value={autoConvertFormat}
              onChange={(e) => setAutoConvertFormat(e.target.value as MediaConvertFormat | '')}
              className="w-full h-8 px-2 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
            >
              <option value="">None</option>
              {CONVERT_FORMATS.map((f) => (
                <option key={f} value={f}>{f.toUpperCase()}</option>
              ))}
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-[var(--text-secondary)]">Custom Folder</span>
            <input
              type="text"
              value={destinationDir}
              onChange={(e) => setDestinationDir(e.target.value)}
              placeholder="Default"
              className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex flex-wrap items-center gap-4 text-xs text-[var(--text-secondary)]">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={autoExtract}
                onChange={(e) => setAutoExtract(e.target.checked)}
                className="accent-[var(--accent)]"
              />
              <span>Auto-extract archives on finish</span>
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
            {editingId ? 'Save Changes' : 'Add Rule'}
          </button>
        </div>
      </form>

      {/* Rule Tester */}
      <form
        onSubmit={(e) => void handleRunTest(e)}
        className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] p-4 space-y-2.5"
      >
        <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-main)]">
          <FlaskConical className="w-4 h-4 text-[var(--accent)]" />
          <span>Rule Tester</span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
          <input
            type="text"
            value={testUrl}
            onChange={(e) => setTestUrl(e.target.value)}
            placeholder="https://github.com/org/repo/releases/app.zip"
            className="h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)] sm:col-span-2"
          />
          <div className="flex gap-2">
            <input
              type="text"
              value={testFilename}
              onChange={(e) => setTestFilename(e.target.value)}
              placeholder="Filename (optional)"
              className="flex-1 min-w-0 h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
            />
            <button
              type="submit"
              className="vk-btn h-8 px-3 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] text-[var(--text-main)] font-medium shrink-0 hover:bg-[var(--bg-hover)]"
            >
              Test
            </button>
          </div>
        </div>
        {testResult.tested && (
          <div className="text-xs pt-0.5">
            {testResult.matched ? (
              <span className="text-[var(--success)] flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5" />
                Matched rule: <strong className="text-[var(--text-main)]">{testResult.matched.name}</strong> ({testResult.matched.matchType}: <code className="font-mono-tabular">{testResult.matched.pattern}</code>)
              </span>
            ) : (
              <span className="text-[var(--text-secondary)]">No enabled auto-rule matched that URL/filename.</span>
            )}
          </div>
        )}
      </form>

      {/* Active Rules List */}
      <div className="rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] overflow-hidden">
        <div className="px-4 py-2.5 border-b border-[var(--border-subtle)] flex items-center justify-between">
          <h2 className="text-xs font-semibold text-[var(--text-main)]">
            Configured Rules ({rules.length})
          </h2>
          <span className="text-[11px] text-[var(--text-muted)]">First matching enabled rule wins</span>
        </div>
        {rules.length === 0 ? (
          <div className="p-8 text-center text-xs text-[var(--text-secondary)]">
            No auto-rules yet. Use a preset above or create a custom rule to automate new downloads.
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-subtle)]">
            {rules.map((rule) => (
              <div
                key={rule.id}
                className="px-4 py-3 flex flex-wrap items-center justify-between gap-3 hover:bg-[var(--bg-hover)]/40 transition-colors"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-2 text-xs">
                    <span className={`font-semibold ${rule.enabled ? 'text-[var(--text-main)]' : 'text-[var(--text-muted)] line-through'}`}>
                      {rule.name}
                    </span>
                    <span className="text-[10px] font-mono-tabular px-1.5 py-0.5 rounded bg-[var(--bg-secondary)] border border-[var(--border-subtle)] text-[var(--text-secondary)]">
                      {rule.matchType}: {rule.pattern}
                    </span>
                    {rule.matchCount > 0 && (
                      <span className="text-[10px] font-mono-tabular text-[var(--accent)]">
                        {rule.matchCount} hit{rule.matchCount === 1 ? '' : 's'}
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-[var(--text-secondary)] flex flex-wrap gap-x-3 gap-y-0.5">
                    {rule.targetCategory && <span>Category: {rule.targetCategory}</span>}
                    {rule.connections > 0 && <span>{rule.connections} conns</span>}
                    {rule.speedLimitKbps > 0 && <span>Limit {rule.speedLimitKbps} KB/s</span>}
                    <span>Priority {rule.priority}</span>
                    {rule.autoExtract && <span className="text-[var(--warning)]">Auto-extract</span>}
                    {rule.autoConvertFormat && (
                      <span className="text-[var(--accent)]">Convert → {rule.autoConvertFormat.toUpperCase()}</span>
                    )}
                    {rule.startPaused && <span>Starts paused</span>}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => void onSaveRule({ ...rule, enabled: !rule.enabled })}
                    className={`vk-btn h-7 px-2.5 rounded-md border text-[11px] font-semibold ${
                      rule.enabled
                        ? 'bg-[var(--accent-soft)] border-[var(--accent)]/40 text-[var(--accent)]'
                        : 'bg-[var(--bg-secondary)] border-[var(--border)] text-[var(--text-muted)]'
                    }`}
                  >
                    {rule.enabled ? 'ON' : 'OFF'}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleEdit(rule)}
                    aria-label="Edit rule"
                    className="vk-btn h-7 w-7 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-main)]"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => void onDeleteRule(rule.id)}
                    aria-label="Delete rule"
                    className="vk-btn h-7 w-7 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--error)] hover:bg-[var(--error)]/10"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

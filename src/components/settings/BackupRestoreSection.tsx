import { useState } from 'react';
import { Archive, CheckCircle2, Download, Upload, X } from 'lucide-react';
import type { BackupPayload } from '../../shared/types';
import { api } from '../../lib/api';

interface BackupRestoreSectionProps {
  counts: {
    autoRules: number;
    rssFeeds: number;
    schedules: number;
    sitePresets: number;
  };
  onRestored?: () => Promise<void>;
  onNotify: (msg: string, tone?: 'success' | 'info' | 'error') => void;
}

export function BackupRestoreSection({ counts, onRestored, onNotify }: BackupRestoreSectionProps) {
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [pendingFile, setPendingFile] = useState<string | null>(null);
  const [pendingBackup, setPendingBackup] = useState<BackupPayload | null>(null);
  const [mode, setMode] = useState<'merge' | 'replace'>('merge');
  const [include, setInclude] = useState({
    settings: true,
    autoRules: true,
    rssFeeds: true,
    schedules: true,
    sitePresets: true,
  });

  const handleExport = async () => {
    setExporting(true);
    try {
      const data = await api.exportBackup();
      const json = JSON.stringify(data, null, 2);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `rjsp-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      onNotify('Exported full backup (.json) with settings, rules, RSS, schedules, and presets.', 'success');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to export backup.', 'error');
    } finally {
      setExporting(false);
    }
  };

  const handlePickFile = async (file: File | null) => {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as BackupPayload;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Backup JSON must be an object.');
      }
      const hasAny =
        Boolean(parsed.settings) ||
        Array.isArray(parsed.autoRules) ||
        Array.isArray(parsed.rssFeeds) ||
        Array.isArray(parsed.schedules) ||
        Array.isArray(parsed.sitePresets);
      if (!hasAny) {
        throw new Error('No supported settings, rules, RSS, schedules, or presets found in file.');
      }
      setPendingFile(file.name);
      setPendingBackup(parsed);
      setInclude({
        settings: Boolean(parsed.settings),
        autoRules: Array.isArray(parsed.autoRules) && parsed.autoRules.length > 0,
        rssFeeds: Array.isArray(parsed.rssFeeds) && parsed.rssFeeds.length > 0,
        schedules: Array.isArray(parsed.schedules) && parsed.schedules.length > 0,
        sitePresets: Array.isArray(parsed.sitePresets) && parsed.sitePresets.length > 0,
      });
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Invalid JSON backup file.', 'error');
    }
  };

  const handleConfirmImport = async () => {
    if (!pendingBackup) return;
    setImporting(true);
    try {
      const res = await api.importBackup({
        backup: pendingBackup,
        mode,
        include,
      });
      const parts: string[] = [];
      if (res.imported.settings) parts.push('settings');
      if (res.imported.autoRules > 0) parts.push(`${res.imported.autoRules} rule(s)`);
      if (res.imported.rssFeeds > 0) parts.push(`${res.imported.rssFeeds} RSS feed(s)`);
      if (res.imported.schedules > 0) parts.push(`${res.imported.schedules} schedule(s)`);
      if (res.imported.sitePresets > 0) parts.push(`${res.imported.sitePresets} preset(s)`);
      const summary = parts.length > 0 ? parts.join(', ') : 'no changes';
      onNotify(
        `Restored ${summary}${res.skipped > 0 ? ` (${res.skipped} skipped)` : ''}.`,
        'success',
      );
      setPendingBackup(null);
      setPendingFile(null);
      await onRestored?.();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to import backup.', 'error');
    } finally {
      setImporting(false);
    }
  };

  const hasSelectedSection =
    include.settings || include.autoRules || include.rssFeeds || include.schedules || include.sitePresets;

  return (
    <div className="pt-4 mt-2 border-t border-[var(--border-subtle)] space-y-3 text-xs">
      <div className="flex items-start gap-2.5">
        <Archive className="w-4 h-4 text-[var(--accent)] mt-0.5 shrink-0" />
        <div>
          <div className="font-semibold text-[var(--text-main)]">Backup &amp; Restore</div>
          <div className="text-[11px] text-[var(--text-muted)] mt-0.5">
            Export or restore preferences, {counts.autoRules} auto-rule(s), {counts.rssFeeds} RSS feed(s),{' '}
            {counts.schedules} schedule(s), and {counts.sitePresets} site preset(s)
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={exporting}
          onClick={() => void handleExport()}
          className="vk-btn h-8 px-3 rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] font-semibold flex items-center gap-1.5 hover:brightness-110 disabled:opacity-60"
        >
          <Download className="w-3.5 h-3.5" />
          <span>{exporting ? 'Exporting…' : 'Export Full Backup (.json)'}</span>
        </button>

        <label className="vk-btn h-8 px-3 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)] text-[var(--text-main)] font-medium hover:bg-[var(--bg-hover)] flex items-center gap-1.5 cursor-pointer">
          <Upload className="w-3.5 h-3.5 text-[var(--accent)]" />
          <span>Import Backup…</span>
          <input
            type="file"
            accept="application/json,.json"
            className="sr-only"
            onChange={(e) => {
              void handlePickFile(e.target.files?.[0] ?? null);
              e.target.value = '';
            }}
          />
        </label>
      </div>

      {pendingBackup && (
        <div className="rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)] p-3.5 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="font-semibold text-[var(--text-main)] flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                <span className="truncate">{pendingFile}</span>
              </div>
              <div className="text-[11px] text-[var(--text-muted)] mt-0.5 font-mono-tabular">
                {pendingBackup.version ? `v${pendingBackup.version}` : 'Backup file'}
                {pendingBackup.exportedAt ? ` · ${new Date(pendingBackup.exportedAt).toLocaleString()}` : ''}
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setPendingBackup(null);
                setPendingFile(null);
              }}
              aria-label="Cancel import preview"
              className="vk-btn p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-hover)]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
            <label className={`flex items-center gap-2 ${pendingBackup.settings ? 'cursor-pointer text-[var(--text-main)]' : 'opacity-45 cursor-not-allowed text-[var(--text-muted)]'}`}>
              <input
                type="checkbox"
                disabled={!pendingBackup.settings}
                checked={include.settings}
                onChange={(e) => setInclude((prev) => ({ ...prev, settings: e.target.checked }))}
                className="accent-[var(--accent)]"
              />
              <span>Preferences &amp; folders</span>
            </label>
            <label className={`flex items-center gap-2 ${Array.isArray(pendingBackup.autoRules) ? 'cursor-pointer text-[var(--text-main)]' : 'opacity-45 cursor-not-allowed text-[var(--text-muted)]'}`}>
              <input
                type="checkbox"
                disabled={!Array.isArray(pendingBackup.autoRules)}
                checked={include.autoRules}
                onChange={(e) => setInclude((prev) => ({ ...prev, autoRules: e.target.checked }))}
                className="accent-[var(--accent)]"
              />
              <span>Auto-Rules ({pendingBackup.autoRules?.length ?? 0})</span>
            </label>
            <label className={`flex items-center gap-2 ${Array.isArray(pendingBackup.rssFeeds) ? 'cursor-pointer text-[var(--text-main)]' : 'opacity-45 cursor-not-allowed text-[var(--text-muted)]'}`}>
              <input
                type="checkbox"
                disabled={!Array.isArray(pendingBackup.rssFeeds)}
                checked={include.rssFeeds}
                onChange={(e) => setInclude((prev) => ({ ...prev, rssFeeds: e.target.checked }))}
                className="accent-[var(--accent)]"
              />
              <span>RSS Feeds ({pendingBackup.rssFeeds?.length ?? 0})</span>
            </label>
            <label className={`flex items-center gap-2 ${Array.isArray(pendingBackup.schedules) ? 'cursor-pointer text-[var(--text-main)]' : 'opacity-45 cursor-not-allowed text-[var(--text-muted)]'}`}>
              <input
                type="checkbox"
                disabled={!Array.isArray(pendingBackup.schedules)}
                checked={include.schedules}
                onChange={(e) => setInclude((prev) => ({ ...prev, schedules: e.target.checked }))}
                className="accent-[var(--accent)]"
              />
              <span>Schedules ({pendingBackup.schedules?.length ?? 0})</span>
            </label>
            <label className={`flex items-center gap-2 ${Array.isArray(pendingBackup.sitePresets) ? 'cursor-pointer text-[var(--text-main)]' : 'opacity-45 cursor-not-allowed text-[var(--text-muted)]'}`}>
              <input
                type="checkbox"
                disabled={!Array.isArray(pendingBackup.sitePresets)}
                checked={include.sitePresets}
                onChange={(e) => setInclude((prev) => ({ ...prev, sitePresets: e.target.checked }))}
                className="accent-[var(--accent)]"
              />
              <span>Site Presets ({pendingBackup.sitePresets?.length ?? 0})</span>
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--border-subtle)]">
            <select
              aria-label="Import mode"
              value={mode}
              onChange={(e) => setMode(e.target.value as 'merge' | 'replace')}
              className="h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[11px] text-[var(--text-main)]"
            >
              <option value="merge">Merge with existing items</option>
              <option value="replace">Replace selected sections</option>
            </select>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setPendingBackup(null);
                  setPendingFile(null);
                }}
                className="vk-btn h-8 px-3 rounded-md bg-[var(--bg-card)] border border-[var(--border)] text-[var(--text-secondary)] hover:text-[var(--text-main)]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={importing || !hasSelectedSection}
                onClick={() => void handleConfirmImport()}
                className="vk-btn h-8 px-3 rounded-md bg-[var(--accent)] text-[var(--accent-contrast)] font-semibold hover:brightness-110 disabled:opacity-50"
              >
                {importing ? 'Restoring…' : 'Restore Selected'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

import { useMemo, useState, type FormEvent } from 'react';
import { ArrowRight, FolderKanban, PencilLine, X } from 'lucide-react';
import type { DownloadItem } from '../shared/types';
import { applyBatchRenamePattern, categorizeFile } from '../shared/utils';

interface BatchRenameModalProps {
  open: boolean;
  items: DownloadItem[];
  onClose: () => void;
  onApply: (payload: {
    items: Array<{ id: string; filename: string }>;
    organizeByCategory: boolean;
  }) => Promise<void>;
}

export function BatchRenameModal({ open, items, onClose, onApply }: BatchRenameModalProps) {
  const [template, setTemplate] = useState('{name}');
  const [prefix, setPrefix] = useState('');
  const [suffix, setSuffix] = useState('');
  const [find, setFind] = useState('');
  const [replace, setReplace] = useState('');
  const [caseMode, setCaseMode] = useState<'keep' | 'lower' | 'upper' | 'title'>('keep');
  const [startIndex, setStartIndex] = useState(1);
  const [organizeByCategory, setOrganizeByCategory] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const previews = useMemo(
    () =>
      items.map((item, idx) => {
        const nextFilename = applyBatchRenamePattern(item.filename, idx, {
          template,
          prefix,
          suffix,
          find,
          replace,
          caseMode,
          category: item.category,
          startIndex,
        });
        const nextCategory = categorizeFile(nextFilename);
        const changed = nextFilename !== item.filename || (organizeByCategory && nextCategory !== item.category);
        return { item, nextFilename, nextCategory, changed };
      }),
    [items, template, prefix, suffix, find, replace, caseMode, startIndex, organizeByCategory],
  );

  if (!open || items.length === 0) return null;

  const changedCount = previews.filter((p) => p.changed).length;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      await onApply({
        items: previews.map((p) => ({ id: p.item.id, filename: p.nextFilename })),
        organizeByCategory,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to rename files.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Batch rename and organize downloads"
    >
      <div className="w-full max-w-2xl rounded-xl bg-[var(--bg-card)] border border-[var(--border)] shadow-2xl overflow-hidden max-h-[90vh] flex flex-col">
        <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <PencilLine className="w-4 h-4 text-[var(--accent)]" />
            <h2 className="text-sm font-semibold text-[var(--text-main)]">
              {items.length === 1 ? 'Rename & Organize File' : `Batch Rename & Organize (${items.length})`}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close rename modal"
            className="vk-btn p-1 rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-main)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-4 space-y-4 text-xs overflow-y-auto">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="space-y-1 sm:col-span-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-[var(--text-secondary)]">
                  Filename Template
                </span>
                <span className="text-[10px] font-mono-tabular text-[var(--text-muted)]">
                  Tokens: {'{name}'} {'{index}'} {'{n}'} {'{category}'}
                </span>
              </div>
              <input
                type="text"
                value={template}
                onChange={(e) => setTemplate(e.target.value)}
                placeholder="{index}_{name}"
                className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)] focus:outline-none focus:border-[var(--accent)]"
              />
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                {[
                  { label: 'Keep name', value: '{name}' },
                  { label: '01_name', value: '{index}_{name}' },
                  { label: 'Category - name', value: '{category} - {name}' },
                  { label: 'name (1)', value: '{name} ({n})' },
                ].map((preset) => (
                  <button
                    key={preset.value}
                    type="button"
                    onClick={() => setTemplate(preset.value)}
                    className="vk-btn px-2 py-0.5 rounded bg-[var(--bg-secondary)] border border-[var(--border-subtle)] text-[10px] text-[var(--text-secondary)] hover:text-[var(--text-main)] hover:bg-[var(--bg-hover)]"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </label>

            <label className="space-y-1">
              <span className="text-[11px] text-[var(--text-secondary)]">Prefix</span>
              <input
                type="text"
                value={prefix}
                onChange={(e) => setPrefix(e.target.value)}
                placeholder="e.g. 2026-"
                className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-[var(--text-secondary)]">Suffix (before extension)</span>
              <input
                type="text"
                value={suffix}
                onChange={(e) => setSuffix(e.target.value)}
                placeholder="e.g. -final"
                className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-[var(--text-secondary)]">Find</span>
              <input
                type="text"
                value={find}
                onChange={(e) => setFind(e.target.value)}
                placeholder="Text to replace"
                className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-[var(--text-secondary)]">Replace With</span>
              <input
                type="text"
                value={replace}
                onChange={(e) => setReplace(e.target.value)}
                placeholder="Replacement text"
                className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-[var(--text-secondary)]">Case Transform</span>
              <select
                value={caseMode}
                onChange={(e) => setCaseMode(e.target.value as 'keep' | 'lower' | 'upper' | 'title')}
                className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
              >
                <option value="keep">Keep Original</option>
                <option value="lower">lowercase</option>
                <option value="upper">UPPERCASE</option>
                <option value="title">Title Case</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="text-[11px] text-[var(--text-secondary)]">Start Index</span>
              <input
                type="number"
                min={0}
                value={startIndex}
                onChange={(e) => setStartIndex(Math.max(0, Number(e.target.value) || 0))}
                className="w-full h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
              />
            </label>
          </div>

          <label className="flex items-center gap-2 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-subtle)] px-3 py-2 cursor-pointer">
            <input
              type="checkbox"
              checked={organizeByCategory}
              onChange={(e) => setOrganizeByCategory(e.target.checked)}
              className="accent-[var(--accent)]"
            />
            <FolderKanban className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
            <span className="text-[var(--text-main)] font-medium">
              Smart-organize files into category subfolders (Videos, Audio, Documents, Programs, etc.)
            </span>
          </label>

          {/* Live Preview */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
              <span>Live Preview</span>
              <span className="font-mono-tabular">
                {changedCount} of {items.length} will change
              </span>
            </div>
            <div className="max-h-48 overflow-y-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-secondary)] divide-y divide-[var(--border-subtle)]">
              {previews.map(({ item, nextFilename, nextCategory, changed }) => (
                <div key={item.id} className="px-3 py-2 flex items-center gap-2 text-[11px] font-mono-tabular">
                  <span className="text-[var(--text-muted)] truncate flex-1" title={item.filename}>
                    {item.filename}
                  </span>
                  <ArrowRight className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
                  <span
                    className={`truncate flex-1 ${changed ? 'text-[var(--accent)] font-medium' : 'text-[var(--text-secondary)]'}`}
                    title={nextFilename}
                  >
                    {nextFilename}
                  </span>
                  {organizeByCategory && (
                    <span className="px-1.5 py-0.5 rounded bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[10px] text-[var(--text-secondary)] shrink-0">
                      /{nextCategory}
                    </span>
                  )}
                </div>
              ))}
            </div>
          </div>

          {error && (
            <p className="text-xs text-[var(--error)]" role="alert">
              {error}
            </p>
          )}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-subtle)]">
            <button
              type="button"
              onClick={onClose}
              className="vk-btn h-8 px-3.5 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)] text-[var(--text-main)] hover:bg-[var(--bg-hover)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || (changedCount === 0 && !organizeByCategory)}
              className="vk-btn h-8 px-4 rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] font-semibold hover:brightness-110 disabled:opacity-50"
            >
              {submitting ? 'Applying…' : `Apply to ${items.length} file${items.length === 1 ? '' : 's'}`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

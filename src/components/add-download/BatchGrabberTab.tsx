import { Globe } from 'lucide-react';
import type { GrabCandidate } from './types';

const BATCH_CATEGORIES = ['All', 'Compressed', 'Programs', 'Videos', 'Documents', 'Torrents'] as const;

interface BatchGrabberTabProps {
  grabPageUrl: string;
  batchRawText: string;
  grabbing: boolean;
  grabbedLinks: GrabCandidate[];
  filteredBatchLinks: GrabCandidate[];
  selectedBatchUrls: Set<string>;
  batchFilter: string;
  onChangeGrabPageUrl: (val: string) => void;
  onGrabFromPage: () => void;
  onExtractPastedText: (text: string) => void;
  onChangeBatchFilter: (cat: string) => void;
  onUpdateSelection: (updater: (prev: Set<string>) => Set<string>) => void;
}

export function BatchGrabberTab({
  grabPageUrl,
  batchRawText,
  grabbing,
  grabbedLinks,
  filteredBatchLinks,
  selectedBatchUrls,
  batchFilter,
  onChangeGrabPageUrl,
  onGrabFromPage,
  onExtractPastedText,
  onChangeBatchFilter,
  onUpdateSelection,
}: BatchGrabberTabProps) {
  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <span className="text-[11px] text-[var(--text-secondary)]">Grab Links from Web Page URL</span>
        <div className="flex gap-2">
          <input
            type="text"
            value={grabPageUrl}
            onChange={(e) => onChangeGrabPageUrl(e.target.value)}
            placeholder="https://releases.example.org/downloads/"
            className="flex-1 min-w-0 h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)]"
          />
          <button
            type="button"
            disabled={grabbing || !grabPageUrl.trim()}
            onClick={onGrabFromPage}
            className="vk-btn h-8 px-3 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)] flex items-center gap-1 disabled:opacity-50 shrink-0"
          >
            <Globe className="w-3.5 h-3.5" />
            <span>{grabbing ? 'Scanning…' : 'Grab Links'}</span>
          </button>
        </div>
      </div>

      <label className="space-y-1 block">
        <span className="text-[11px] text-[var(--text-secondary)]">Or Paste Multiple URLs / HTML Markup</span>
        <textarea
          rows={3}
          value={batchRawText}
          onChange={(e) => onExtractPastedText(e.target.value)}
          placeholder="Paste one URL per line, magnet links, or raw HTML snippet..."
          className="w-full p-2 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[11px] text-[var(--text-main)]"
        />
      </label>

      {grabbedLinks.length > 0 && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1 text-[11px]">
              {BATCH_CATEGORIES.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => onChangeBatchFilter(cat)}
                  className={`px-2 py-0.5 rounded border ${
                    batchFilter === cat
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                      : 'border-[var(--border-subtle)] text-[var(--text-muted)]'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2 text-[11px]">
              <button
                type="button"
                onClick={() => onUpdateSelection(() => new Set(filteredBatchLinks.map((l) => l.url)))}
                className="text-[var(--accent)] hover:underline"
              >
                Select all ({filteredBatchLinks.length})
              </button>
              <button
                type="button"
                onClick={() => onUpdateSelection(() => new Set())}
                className="text-[var(--text-muted)] hover:underline"
              >
                Clear
              </button>
            </div>
          </div>

          <div className="max-h-44 overflow-y-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-secondary)] divide-y divide-[var(--border-subtle)]">
            {filteredBatchLinks.map((link) => {
              const checked = selectedBatchUrls.has(link.url);
              return (
                <label
                  key={link.url}
                  className="flex items-center gap-2 px-2.5 py-1.5 cursor-pointer hover:bg-[var(--bg-hover)]/40"
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() =>
                      onUpdateSelection((prev) => {
                        const next = new Set(prev);
                        if (next.has(link.url)) next.delete(link.url);
                        else next.add(link.url);
                        return next;
                      })
                    }
                    className="accent-[var(--accent)] shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="font-medium text-[var(--text-main)] truncate">{link.filename}</div>
                    <div className="text-[10px] font-mono-tabular text-[var(--text-muted)] truncate">{link.url}</div>
                  </div>
                  <span className="text-[10px] font-mono-tabular text-[var(--accent)] shrink-0">
                    {link.category}
                  </span>
                </label>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

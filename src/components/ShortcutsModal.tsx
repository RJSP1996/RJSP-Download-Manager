import { Keyboard, X } from 'lucide-react';

interface ShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

const SHORTCUT_GROUPS: Array<{
  title: string;
  items: Array<{ keys: string[]; desc: string }>;
}> = [
  {
    title: 'General & Navigation',
    items: [
      { keys: ['Ctrl', 'K'], desc: 'Open Command Palette (actions, views, search)' },
      { keys: ['Ctrl', 'N'], desc: 'Add a new download, YouTube URL, or magnet link' },
      { keys: ['/'], desc: 'Focus the top filter bar' },
      { keys: ['Ctrl', ','], desc: 'Open Settings' },
      { keys: ['?'], desc: 'Show this keyboard shortcuts reference' },
      { keys: ['Esc'], desc: 'Close active modal, palette, drawer, or blur search' },
    ],
  },
  {
    title: 'Command Palette',
    items: [
      { keys: ['↑', '↓'], desc: 'Move between matching commands and items' },
      { keys: ['Enter'], desc: 'Run selected action or open download / torrent' },
      { keys: ['Esc'], desc: 'Dismiss Command Palette' },
    ],
  },
  {
    title: 'Transfers & Queue',
    items: [
      { keys: ['Drag', 'Drop'], desc: 'Drop HTTP/FTP/magnet URLs or .torrent files to add' },
      { keys: ['Drag', 'Handle'], desc: 'Reorder queued download priority in tables' },
      { keys: ['Click'], desc: 'Open detail drawer for segments, mirrors, or conversion' },
    ],
  },
];

export function ShortcutsModal({ open, onClose }: ShortcutsModalProps) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[75] flex items-center justify-center px-4 bg-black/55 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="Keyboard shortcuts"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-xl bg-[var(--bg-card)] border border-[var(--border)] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3 border-b border-[var(--border-subtle)] bg-[var(--bg-secondary)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Keyboard className="w-4 h-4 text-[var(--accent)]" />
            <h2 className="text-sm font-semibold text-[var(--text-main)]">Keyboard Shortcuts</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close shortcuts dialog"
            className="vk-btn p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-main)] hover:bg-[var(--bg-hover)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-4 max-h-[70vh] overflow-y-auto">
          {SHORTCUT_GROUPS.map((group) => (
            <div key={group.title} className="space-y-1.5">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                {group.title}
              </div>
              <div className="divide-y divide-[var(--border-subtle)] rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-secondary)]/40">
                {group.items.map((item) => (
                  <div key={item.desc} className="px-3 py-2 flex items-center justify-between gap-3 text-xs">
                    <span className="text-[var(--text-secondary)]">{item.desc}</span>
                    <div className="flex items-center gap-1 shrink-0">
                      {item.keys.map((k, idx) => (
                        <span key={`${item.desc}-${k}-${idx}`} className="inline-flex items-center gap-1">
                          <kbd className="px-1.5 py-0.5 rounded bg-[var(--bg-card)] border border-[var(--border)] font-mono-tabular text-[10px] text-[var(--text-main)]">
                            {k}
                          </kbd>
                          {idx < item.keys.length - 1 && (
                            <span className="text-[10px] text-[var(--text-muted)]">+</span>
                          )}
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>

        <div className="px-4 py-2.5 border-t border-[var(--border-subtle)] bg-[var(--bg-secondary)] flex items-center justify-between text-[11px] text-[var(--text-muted)]">
          <span>Use Cmd instead of Ctrl on macOS</span>
          <button
            type="button"
            onClick={onClose}
            className="vk-btn h-7 px-3 rounded-md bg-[var(--bg-card)] border border-[var(--border)] text-[var(--text-main)] hover:bg-[var(--bg-hover)] font-medium"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

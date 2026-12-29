import { useState } from 'react';
import { X } from 'lucide-react';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  showDeleteFileOption?: boolean;
  onCancel: () => void;
  onConfirm: (deleteFile: boolean) => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  showDeleteFileOption = false,
  onCancel,
  onConfirm,
}: ConfirmDialogProps) {
  const [deleteFile, setDeleteFile] = useState(false);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      role="alertdialog"
      aria-modal="true"
      aria-label={title}
    >
      <div className="w-full max-w-sm rounded-xl bg-[var(--bg-card)] border border-[var(--border)] shadow-2xl overflow-hidden">
        <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[var(--text-main)]">{title}</h2>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Close dialog"
            className="vk-btn p-1 rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-4 space-y-3 text-xs">
          <p className="text-[var(--text-secondary)] leading-relaxed">{description}</p>
          {showDeleteFileOption && (
            <label className="inline-flex items-center gap-2 text-[var(--text-main)] cursor-pointer">
              <input
                type="checkbox"
                checked={deleteFile}
                onChange={(e) => setDeleteFile(e.target.checked)}
                className="accent-[var(--error)]"
              />
              <span>Also delete downloaded file(s) from disk</span>
            </label>
          )}
        </div>
        <div className="px-4 py-3 border-t border-[var(--border-subtle)] flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="vk-btn h-8 px-3 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)] text-xs font-medium text-[var(--text-main)] hover:bg-[var(--bg-hover)]"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => {
              onConfirm(deleteFile);
              setDeleteFile(false);
            }}
            className="vk-btn h-8 px-3.5 rounded-lg bg-[var(--error)] text-white text-xs font-semibold hover:brightness-110"
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

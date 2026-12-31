import { memo } from 'react';
import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';

export interface ToastItem {
  id: string;
  message: string;
  tone: 'success' | 'info' | 'error';
}

interface ToastContainerProps {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}

export const ToastContainer = memo(function ToastContainer({ toasts, onDismiss }: ToastContainerProps) {
  if (toasts.length === 0) return null;

  return (
    <div
      className="fixed bottom-4 right-4 z-[60] flex flex-col gap-2 max-w-sm w-full pointer-events-none"
      aria-live="polite"
    >
      {toasts.map((t) => (
        <div
          key={t.id}
          className="pointer-events-auto rounded-lg bg-[var(--bg-card)] border border-[var(--border)] shadow-xl px-3.5 py-2.5 flex items-start gap-2.5 text-xs text-[var(--text-main)]"
        >
          {t.tone === 'success' && <CheckCircle2 className="w-4 h-4 text-[var(--success)] shrink-0 mt-0.5" />}
          {t.tone === 'error' && <AlertCircle className="w-4 h-4 text-[var(--error)] shrink-0 mt-0.5" />}
          {t.tone === 'info' && <Info className="w-4 h-4 text-[var(--accent)] shrink-0 mt-0.5" />}
          <span className="flex-1 leading-snug">{t.message}</span>
          <button
            type="button"
            aria-label="Dismiss notification"
            onClick={() => onDismiss(t.id)}
            className="text-[var(--text-muted)] hover:text-[var(--text-main)]"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
});

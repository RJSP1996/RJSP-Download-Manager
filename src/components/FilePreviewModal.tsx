import { useEffect, useState } from 'react';
import { Copy, Download, ExternalLink, FileText, Film, Image as ImageIcon, Music, X } from 'lucide-react';
import type { DownloadItem } from '../shared/types';
import { api } from '../lib/api';
import { formatBytes, getPreviewKind } from '../shared/utils';

interface FilePreviewModalProps {
  item: DownloadItem | null;
  onClose: () => void;
  onCopy?: (text: string, label: string) => void;
}

const MAX_TEXT_PREVIEW_CHARS = 262_144; // 256 KB

export function FilePreviewModal({ item, onClose, onCopy }: FilePreviewModalProps) {
  const [textContent, setTextContent] = useState<string>('');
  const [textTruncated, setTextTruncated] = useState(false);
  const [loadingText, setLoadingText] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);

  const kind = item ? getPreviewKind(item.filename, item.mimeType) : 'none';
  const inlineUrl = item ? api.getDownloadFileUrl(item.id, true) : '';
  const downloadUrl = item ? api.getDownloadFileUrl(item.id, false) : '';

  useEffect(() => {
    setMediaError(null);
    setTextContent('');
    setTextTruncated(false);

    if (!item || kind !== 'text') return;

    const controller = new AbortController();
    setLoadingText(true);
    fetch(inlineUrl, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`Unable to load file preview (${res.status})`);
        }
        const raw = await res.text();
        if (raw.length > MAX_TEXT_PREVIEW_CHARS) {
          setTextContent(raw.slice(0, MAX_TEXT_PREVIEW_CHARS));
          setTextTruncated(true);
        } else {
          setTextContent(raw);
          setTextTruncated(false);
        }
      })
      .catch((err) => {
        if ((err as { name?: string })?.name !== 'AbortError') {
          setMediaError(err instanceof Error ? err.message : 'Unable to load text preview.');
        }
      })
      .finally(() => setLoadingText(false));

    return () => controller.abort();
  }, [item?.id, kind, inlineUrl]);

  if (!item) return null;

  const KindIcon =
    kind === 'image' ? ImageIcon : kind === 'video' ? Film : kind === 'audio' ? Music : FileText;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={`Preview ${item.filename}`}
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl max-h-[90vh] rounded-xl bg-[var(--bg-card)] border border-[var(--border)] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-[var(--border-subtle)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-7 rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0">
              <KindIcon className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-[var(--text-main)] truncate" title={item.filename}>
                {item.filename}
              </h2>
              <p className="text-[11px] text-[var(--text-muted)] font-mono-tabular">
                {formatBytes(item.totalBytes || item.downloadedBytes)}
                {item.mimeType ? ` · ${item.mimeType}` : ''}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {kind === 'text' && textContent && onCopy && (
              <button
                type="button"
                onClick={() => onCopy(textContent, 'preview text')}
                className="vk-btn h-8 px-2.5 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)] text-xs text-[var(--text-main)] hover:bg-[var(--bg-hover)] flex items-center gap-1.5"
              >
                <Copy className="w-3.5 h-3.5" /> Copy Text
              </button>
            )}
            <a
              href={downloadUrl}
              download={item.filename}
              className="vk-btn h-8 px-3 rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] text-xs font-semibold flex items-center gap-1.5 hover:brightness-110"
            >
              <Download className="w-3.5 h-3.5" /> Save / Open
            </a>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close file preview"
              className="vk-btn p-1.5 rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-main)]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-auto p-4 bg-[var(--bg-main)] flex flex-col items-center justify-center min-h-[260px]">
          {mediaError ? (
            <div className="text-center space-y-2 max-w-md py-8">
              <p className="text-xs text-[var(--error)]">{mediaError}</p>
              <a
                href={downloadUrl}
                download={item.filename}
                className="vk-btn inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-[var(--bg-card)] border border-[var(--border)] text-xs text-[var(--text-main)] hover:bg-[var(--bg-hover)]"
              >
                <ExternalLink className="w-3.5 h-3.5" /> Download file instead
              </a>
            </div>
          ) : kind === 'image' ? (
            <img
              src={inlineUrl}
              alt={item.filename}
              onError={() => setMediaError('Failed to render image preview from disk.')}
              className="max-h-[72vh] max-w-full object-contain rounded-lg border border-[var(--border-subtle)] bg-black/20"
            />
          ) : kind === 'video' ? (
            <video
              src={inlineUrl}
              controls
              autoPlay={false}
              onError={() => setMediaError('This video format cannot be played inline by the browser.')}
              className="max-h-[72vh] w-full rounded-lg bg-black border border-[var(--border-subtle)]"
            />
          ) : kind === 'audio' ? (
            <div className="w-full max-w-lg rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] p-6 space-y-4">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-xl bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center shrink-0">
                  <Music className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-medium text-[var(--text-main)] truncate">{item.filename}</div>
                  <div className="text-[11px] font-mono-tabular text-[var(--text-muted)]">
                    {formatBytes(item.totalBytes || item.downloadedBytes)}
                  </div>
                </div>
              </div>
              <audio
                src={inlineUrl}
                controls
                onError={() => setMediaError('This audio format cannot be played inline by the browser.')}
                className="w-full"
              />
            </div>
          ) : kind === 'text' ? (
            loadingText ? (
              <div className="text-xs text-[var(--text-secondary)] py-10">Loading text preview…</div>
            ) : (
              <div className="w-full space-y-2">
                {textTruncated && (
                  <div className="rounded-lg bg-[var(--warning)]/10 border border-[var(--warning)]/30 px-3 py-1.5 text-[11px] text-[var(--warning)]">
                    Showing the first 256 KB of this file. Use Save / Open to view the complete file.
                  </div>
                )}
                <pre className="w-full max-h-[68vh] overflow-auto rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)] p-4 text-[11px] leading-relaxed font-mono-tabular text-[var(--text-main)] whitespace-pre-wrap break-words">
                  {textContent || '(Empty file)'}
                </pre>
              </div>
            )
          ) : (
            <div className="text-center space-y-2 py-8">
              <p className="text-xs text-[var(--text-secondary)]">
                In-app preview is not available for this file type.
              </p>
              <a
                href={downloadUrl}
                download={item.filename}
                className="vk-btn inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-[var(--accent)] text-[var(--accent-contrast)] text-xs font-semibold"
              >
                <Download className="w-3.5 h-3.5" /> Save / Open File
              </a>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

import { useEffect, useRef, useState } from 'react';

interface UseGlobalFileDropOptions {
  onTorrentFile: (file: File) => void;
  onDroppedUrl?: (url: string) => void;
}

/**
 * Enables dropping .torrent files (or URLs) anywhere inside the app window.
 */
export function useGlobalFileDrop({ onTorrentFile, onDroppedUrl }: UseGlobalFileDropOptions) {
  const [fileDragActive, setFileDragActive] = useState(false);
  const depthRef = useRef(0);

  useEffect(() => {
    const hasFiles = (e: DragEvent) => Boolean(e.dataTransfer?.types?.includes('Files'));

    const onDragEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depthRef.current += 1;
      setFileDragActive(true);
    };

    const onDragOver = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };

    const onDragLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depthRef.current = Math.max(0, depthRef.current - 1);
      if (depthRef.current === 0) setFileDragActive(false);
    };

    const onDrop = (e: DragEvent) => {
      depthRef.current = 0;
      setFileDragActive(false);
      const files = Array.from(e.dataTransfer?.files ?? []);
      const torrentFile = files.find((f) => f.name.toLowerCase().endsWith('.torrent'));
      if (torrentFile) {
        e.preventDefault();
        onTorrentFile(torrentFile);
        return;
      }
      if (files.length === 0 && onDroppedUrl) {
        const text = (e.dataTransfer?.getData('text/uri-list') || e.dataTransfer?.getData('text/plain') || '').trim();
        if (text && /^(https?|ftps?):\/\/|^magnet:\?/i.test(text)) {
          e.preventDefault();
          onDroppedUrl(text.split(/\r?\n/)[0].trim());
        }
      }
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [onTorrentFile, onDroppedUrl]);

  return fileDragActive;
}

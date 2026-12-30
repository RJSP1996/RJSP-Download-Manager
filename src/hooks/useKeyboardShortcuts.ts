import { useEffect, type RefObject } from 'react';

interface UseKeyboardShortcutsOptions {
  searchInputRef: RefObject<HTMLInputElement | null>;
  shortcutsOpen: boolean;
  commandPaletteOpen: boolean;
  hasPendingSaveTarget: boolean;
  hasPreviewDownload: boolean;
  addModalOpen: boolean;
  hasSelectedDownload: boolean;
  onOpenAddModal: () => void;
  onToggleCommandPalette: () => void;
  onToggleShortcuts: () => void;
  onOpenSettings: () => void;
  onCloseShortcuts: () => void;
  onCloseCommandPalette: () => void;
  onClosePendingSaveTarget: () => void;
  onClosePreviewDownload: () => void;
  onCloseAddModal: () => void;
  onCloseSelectedDownload: () => void;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

/**
 * Global keyboard shortcuts for RJSP Download Manager:
 * Ctrl/Cmd+N (Add), Ctrl/Cmd+K (Command Palette), Ctrl/Cmd+, (Settings),
 * ? (Shortcuts sheet), / (Focus search), Escape (Dismiss top overlay).
 */
export function useKeyboardShortcuts(opts: UseKeyboardShortcutsOptions) {
  const {
    searchInputRef,
    shortcutsOpen,
    commandPaletteOpen,
    hasPendingSaveTarget,
    hasPreviewDownload,
    addModalOpen,
    hasSelectedDownload,
    onOpenAddModal,
    onToggleCommandPalette,
    onToggleShortcuts,
    onOpenSettings,
    onCloseShortcuts,
    onCloseCommandPalette,
    onClosePendingSaveTarget,
    onClosePreviewDownload,
    onCloseAddModal,
    onCloseSelectedDownload,
  } = opts;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();

      if (mod && key === 'n') {
        e.preventDefault();
        onOpenAddModal();
      } else if (mod && key === 'k') {
        e.preventDefault();
        onToggleCommandPalette();
      } else if (e.key === '?' && !mod && !e.altKey && !isEditableTarget(e.target)) {
        e.preventDefault();
        onToggleShortcuts();
      } else if (e.key === '/' && !mod && !e.altKey && !isEditableTarget(e.target)) {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      } else if (mod && e.key === ',') {
        e.preventDefault();
        onOpenSettings();
      } else if (e.key === 'Escape') {
        if (shortcutsOpen) {
          onCloseShortcuts();
        } else if (commandPaletteOpen) {
          onCloseCommandPalette();
        } else if (hasPendingSaveTarget) {
          onClosePendingSaveTarget();
        } else if (hasPreviewDownload) {
          onClosePreviewDownload();
        } else if (addModalOpen) {
          onCloseAddModal();
        } else if (hasSelectedDownload) {
          onCloseSelectedDownload();
        } else if (document.activeElement === searchInputRef.current) {
          searchInputRef.current?.blur();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    searchInputRef,
    shortcutsOpen,
    commandPaletteOpen,
    hasPendingSaveTarget,
    hasPreviewDownload,
    addModalOpen,
    hasSelectedDownload,
    onOpenAddModal,
    onToggleCommandPalette,
    onToggleShortcuts,
    onOpenSettings,
    onCloseShortcuts,
    onCloseCommandPalette,
    onClosePendingSaveTarget,
    onClosePreviewDownload,
    onCloseAddModal,
    onCloseSelectedDownload,
  ]);
}

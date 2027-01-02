import { lazy, Suspense } from 'react';
import type {
  AppSettings,
  AppSnapshot,
  DownloadItem,
  NavSection,
  TorrentItem,
} from '../shared/types';
import { api } from '../lib/api';
import { ConfirmDialog } from './ConfirmDialog';
import type { PendingSaveTarget } from './SaveLocationModal';
import type { ToastItem } from './ToastContainer';

const DownloadDetailDrawer = lazy(() =>
  import('./DownloadDetailDrawer').then((m) => ({ default: m.DownloadDetailDrawer })),
);
const FilePreviewModal = lazy(() =>
  import('./FilePreviewModal').then((m) => ({ default: m.FilePreviewModal })),
);
const AddDownloadModal = lazy(() =>
  import('./AddDownloadModal').then((m) => ({ default: m.AddDownloadModal })),
);
const SaveLocationModal = lazy(() =>
  import('./SaveLocationModal').then((m) => ({ default: m.SaveLocationModal })),
);
const CommandPalette = lazy(() =>
  import('./CommandPalette').then((m) => ({ default: m.CommandPalette })),
);
const ShortcutsModal = lazy(() =>
  import('./ShortcutsModal').then((m) => ({ default: m.ShortcutsModal })),
);

export interface ConfirmState {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  showDeleteFileOption: boolean;
  onConfirm: (deleteFile: boolean) => void;
}

interface AppModalsHostProps {
  snapshot: AppSnapshot;
  selectedDownload: DownloadItem | null;
  previewDownload: DownloadItem | null;
  addModalOpen: boolean;
  modalInitialUrl?: string;
  pendingSaveTarget: PendingSaveTarget | null;
  commandPaletteOpen: boolean;
  shortcutsOpen: boolean;
  miniOverlayOpen: boolean;
  confirmState: ConfirmState;
  notify: (message: string, tone?: ToastItem['tone']) => void;
  refreshSnapshot: () => Promise<void>;
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  onUploadTorrent: (file: File, saveDir?: string | null) => Promise<void>;
  onVerifyDownload: (id: string) => Promise<void>;
  onRevealFolder: (item: DownloadItem) => Promise<void>;
  onCopy: (text: string, label?: string) => Promise<void>;
  onToggleSpeedLimit: () => Promise<void>;
  onToggleMiniOverlay: () => Promise<void>;
  onExportBackup: () => Promise<void>;
  onNavigate: (section: NavSection) => void;
  onSelectDownload: (id: string | null) => void;
  onSelectTorrent: (torrent: TorrentItem) => void;
  onSetPreviewDownloadId: (id: string | null) => void;
  onCloseAddModal: () => void;
  onOpenAddModal: () => void;
  onSetPendingSaveTarget: (target: PendingSaveTarget | null) => void;
  onCloseCommandPalette: () => void;
  onSetShortcutsOpen: (open: boolean) => void;
  onCancelConfirm: () => void;
}

export function AppModalsHost({
  snapshot,
  selectedDownload,
  previewDownload,
  addModalOpen,
  modalInitialUrl,
  pendingSaveTarget,
  commandPaletteOpen,
  shortcutsOpen,
  miniOverlayOpen,
  confirmState,
  notify,
  refreshSnapshot,
  onUpdateSettings,
  onUploadTorrent,
  onVerifyDownload,
  onRevealFolder,
  onCopy,
  onToggleSpeedLimit,
  onToggleMiniOverlay,
  onExportBackup,
  onNavigate,
  onSelectDownload,
  onSelectTorrent,
  onSetPreviewDownloadId,
  onCloseAddModal,
  onOpenAddModal,
  onSetPendingSaveTarget,
  onCloseCommandPalette,
  onSetShortcutsOpen,
  onCancelConfirm,
}: AppModalsHostProps) {
  return (
    <>
      <Suspense fallback={null}>
        {selectedDownload && (
          <DownloadDetailDrawer
            item={selectedDownload}
            onClose={() => onSelectDownload(null)}
            onPause={(id) => api.pauseDownload(id).then(() => {})}
            onResume={(id) => api.resumeDownload(id).then(() => {})}
            onRestart={(id) => api.restartDownload(id).then(() => {})}
            onSetSpeedLimit={(id, kbps) =>
              api.setDownloadSpeedLimit(id, kbps).then(() =>
                notify(kbps > 0 ? `Per-item speed cap set to ${kbps} KB/s.` : 'Per-item speed cap removed.', 'info'),
              )
            }
            onExtractArchive={(id) =>
              api
                .extractDownloadArchive(id)
                .then((res) =>
                  notify(`Extracted ${res.extractedFiles} file(s) to ${res.targetDir}`, 'success'),
                )
                .catch((err) =>
                  notify(err instanceof Error ? err.message : 'Archive extraction failed.', 'error'),
                )
            }
            onVerify={onVerifyDownload}
            onConvert={(id, format, bitrateKbps) =>
              api
                .convertDownloadMedia(id, { format, bitrateKbps })
                .then((res) => notify(`Converting to ${res.outputFilename}…`, 'info'))
                .catch((err) =>
                  notify(err instanceof Error ? err.message : 'Conversion failed to start.', 'error'),
                )
            }
            onQueueConvert={(id, format, bitrateKbps) =>
              api
                .enqueueConversion({ sourceDownloadId: id, format, bitrateKbps })
                .then(() => {
                  notify(`Added to Media Converter Queue (${format.toUpperCase()}).`, 'success');
                  onSelectDownload(null);
                  onNavigate('converter');
                })
                .catch((err) =>
                  notify(err instanceof Error ? err.message : 'Could not queue conversion.', 'error'),
                )
            }
            onRevealFolder={onRevealFolder}
            onCopy={onCopy}
            onPreview={(item) => onSetPreviewDownloadId(item.id)}
          />
        )}

        {previewDownload && (
          <FilePreviewModal
            item={previewDownload}
            onClose={() => onSetPreviewDownloadId(null)}
            onCopy={onCopy}
          />
        )}

        {addModalOpen && (
          <AddDownloadModal
            open={addModalOpen}
            initialUrl={modalInitialUrl}
            defaultConnections={snapshot.settings.defaultConnectionsPerDownload}
            defaultDownloadDir={snapshot.settings.defaultDownloadDir}
            defaultTorrentDir={snapshot.settings.defaultTorrentDir}
            categoryFoldersEnabled={snapshot.settings.categoryFoldersEnabled}
            categoryFolderMap={snapshot.settings.categoryFolderMap}
            sitePresets={snapshot.sitePresets}
            onClose={onCloseAddModal}
            onAddDirect={async (payload) => {
              const item = await api.addDownload(payload);
              notify(payload.startImmediately ? `Started: ${item.filename}` : `Scheduled: ${item.filename}`, 'success');
            }}
            onAddBatch={async (payload) => {
              const res = await api.addBatchDownloads(payload);
              notify(`Queued ${res.addedCount} download(s) from batch.`, 'success');
            }}
            onAddMagnet={async (uri, sequential, saveDir) => {
              await api.addMagnet(uri, { sequential, saveDir });
              notify('Magnet link added to Torrents.', 'success');
              onNavigate('torrents');
            }}
            onUploadTorrent={onUploadTorrent}
          />
        )}

        {pendingSaveTarget && (
          <SaveLocationModal
            open={Boolean(pendingSaveTarget)}
            target={pendingSaveTarget}
            settings={snapshot.settings}
            onCancel={() => {
              if (pendingSaveTarget.kind === 'magnet' && pendingSaveTarget.promptId) {
                void api.dismissSavePrompt(pendingSaveTarget.promptId).catch(() => {});
              }
              onSetPendingSaveTarget(null);
            }}
            onConfirmDirect={async (payload, dontAskAgain) => {
              const added = await api.addDownload(payload);
              if (dontAskAgain) {
                await onUpdateSettings({
                  askSaveLocation: false,
                  defaultDownloadDir: payload.destinationDir,
                  categoryFoldersEnabled: false,
                });
              }
              onSetPendingSaveTarget(null);
              notify(`Started: ${added.filename}`, 'success');
            }}
            onConfirmMagnet={async (payload, dontAskAgain) => {
              const activePromptId = pendingSaveTarget.kind === 'magnet' ? pendingSaveTarget.promptId : undefined;
              await api.addMagnet(payload.magnetUri, {
                sequential: payload.sequential,
                saveDir: payload.saveDir,
              });
              if (activePromptId) {
                void api.dismissSavePrompt(activePromptId).catch(() => {});
              }
              if (dontAskAgain) {
                await onUpdateSettings({
                  askSaveLocation: false,
                  defaultTorrentDir: payload.saveDir,
                });
              }
              onSetPendingSaveTarget(null);
              notify('Magnet link added to Torrents.', 'success');
              onNavigate('torrents');
            }}
            onConfirmTorrentFile={async (payload, dontAskAgain) => {
              const added = await api.uploadTorrent(payload.contentBase64, {
                sequential: payload.sequential,
                saveDir: payload.saveDir,
              });
              if (dontAskAgain) {
                await onUpdateSettings({
                  askSaveLocation: false,
                  defaultTorrentDir: payload.saveDir,
                });
              }
              onSetPendingSaveTarget(null);
              notify(`Parsed torrent: ${added.name}`, 'success');
              onNavigate('torrents');
            }}
          />
        )}

        {commandPaletteOpen && (
          <CommandPalette
            open={commandPaletteOpen}
            downloads={snapshot.downloads}
            torrents={snapshot.torrents}
            speedLimitKbps={snapshot.settings.globalDownloadLimitKbps}
            lowResourceMode={snapshot.settings.lowResourceMode}
            miniOverlayOpen={miniOverlayOpen}
            onClose={onCloseCommandPalette}
            onNavigate={onNavigate}
            onOpenAddModal={onOpenAddModal}
            onSelectDownload={(item) => onSelectDownload(item.id)}
            onSelectTorrent={onSelectTorrent}
            onPauseAll={() => void api.pauseAll().then(() => notify('Paused all active transfers.', 'info'))}
            onResumeAll={() => void api.resumeAll().then(() => notify('Resumed queued & paused transfers.', 'info'))}
            onToggleSpeedLimit={() => void onToggleSpeedLimit()}
            onToggleMiniOverlay={() => void onToggleMiniOverlay()}
            onToggleLowResource={() =>
              void onUpdateSettings({ lowResourceMode: !snapshot.settings.lowResourceMode }).then(() =>
                notify(
                  snapshot.settings.lowResourceMode ? 'Low Resource Mode disabled.' : 'Low Resource Mode enabled.',
                  'info',
                ),
              )
            }
            onCheckAllRss={() =>
              void api
                .checkAllRssFeeds()
                .then((res) => {
                  notify(
                    `Checked ${res.checked} feed${res.checked === 1 ? '' : 's'} — ${res.matched} new match${res.matched === 1 ? '' : 'es'}.`,
                    'info',
                  );
                  return refreshSnapshot();
                })
                .catch((err) => notify(err instanceof Error ? err.message : 'RSS check failed.', 'error'))
            }
            onExportBackup={() => void onExportBackup()}
            onCleanupTemp={() =>
              void api
                .cleanupTemp()
                .then((res) => notify(`Removed ${res.removedFolders} orphaned temporary folder(s).`, 'success'))
                .catch((err) => notify(err instanceof Error ? err.message : 'Temp cleanup failed.', 'error'))
            }
            onOpenShortcuts={() => onSetShortcutsOpen(true)}
          />
        )}

        {shortcutsOpen && (
          <ShortcutsModal open={shortcutsOpen} onClose={() => onSetShortcutsOpen(false)} />
        )}
      </Suspense>

      <ConfirmDialog
        open={confirmState.open}
        title={confirmState.title}
        description={confirmState.description}
        confirmLabel={confirmState.confirmLabel}
        showDeleteFileOption={confirmState.showDeleteFileOption}
        onCancel={onCancelConfirm}
        onConfirm={confirmState.onConfirm}
      />
    </>
  );
}

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ConversionJob, DownloadItem, MediaConvertFormat, VideoPreset } from '../src/shared/types';
import { ensureMediaExtension } from '../src/shared/utils';
import { DATA_DIR, db, DEFAULT_DOWNLOADS_DIR } from './database';
import type { DirectDownloadEngine } from './directEngine';
import { assertAllowedStorageDir, resolveSafeChildPath } from './security';
import { convertMediaFile } from './youtubeClient';

export class MediaConverterQueue {
  private activeJobId: string | null = null;
  private activeAbort: AbortController | null = null;
  private directEngine: DirectDownloadEngine;
  private onChange: () => void;

  constructor(directEngine: DirectDownloadEngine, onChange: () => void) {
    this.directEngine = directEngine;
    this.onChange = onChange;
    // Recover any interrupted conversions from prior unclean exit
    for (const job of db.listConversionJobs(100)) {
      if (job.status === 'converting') {
        db.updateConversionJob(job.id, { status: 'queued', progressPct: 0, stageLabel: 'Queued (resumed)' });
      }
    }
  }

  enqueueFromDownload(
    sourceDownloadId: string,
    format: MediaConvertFormat,
    opts?: { bitrateKbps?: number; videoPreset?: VideoPreset },
  ): ConversionJob {
    const item = db.getDownload(sourceDownloadId);
    if (!item || item.status !== 'completed') {
      throw new Error('Only completed downloads can be added to the converter queue.');
    }
    const inputPath = this.directEngine.getFilePath(sourceDownloadId);
    if (!inputPath) {
      throw new Error('Source file was not found on disk.');
    }

    const settings = db.getSettings();
    const configuredRoots = [
      DATA_DIR,
      DEFAULT_DOWNLOADS_DIR,
      settings.defaultDownloadDir,
      settings.defaultTorrentDir,
      ...Object.values(settings.categoryFolderMap ?? {}),
    ].filter((r): r is string => Boolean(r && r.trim()));
    const safeDir = assertAllowedStorageDir(item.destinationDir, configuredRoots);

    const baseName = ensureMediaExtension(item.filename, format);
    let outputFilename = baseName;
    let outputPath = resolveSafeChildPath(safeDir, outputFilename);
    if (fs.existsSync(outputPath)) {
      const ext = path.extname(baseName);
      const stem = baseName.slice(0, baseName.length - ext.length);
      for (let i = 1; i < 1000; i++) {
        const candidateName = `${stem} (${i})${ext}`;
        const candidatePath = resolveSafeChildPath(safeDir, candidateName);
        if (!fs.existsSync(candidatePath)) {
          outputFilename = candidateName;
          outputPath = candidatePath;
          break;
        }
      }
    }

    const now = Date.now();
    const bitrateKbps = Math.min(320, Math.max(96, Math.round(opts?.bitrateKbps ?? 192)));
    const videoPreset: VideoPreset = opts?.videoPreset ?? 'original';
    const job: ConversionJob = {
      id: `conv_${crypto.randomUUID().slice(0, 10)}`,
      sourceDownloadId: item.id,
      sourcePath: inputPath,
      sourceName: item.filename,
      outputFilename,
      outputPath,
      format,
      bitrateKbps,
      videoPreset,
      status: 'queued',
      progressPct: 0,
      speedMultiplier: 0,
      etaSeconds: null,
      stageLabel: 'Waiting in queue…',
      outputBytes: 0,
      errorMessage: null,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
    };

    db.insertConversionJob(job);
    this.onChange();
    this.pumpQueue();
    return job;
  }

  cancelJob(jobId: string): boolean {
    const job = db.getConversionJob(jobId);
    if (!job) return false;
    if (job.status === 'completed' || job.status === 'cancelled') return false;
    if (this.activeJobId === jobId && this.activeAbort) {
      this.activeAbort.abort();
    }
    db.updateConversionJob(jobId, {
      status: 'cancelled',
      stageLabel: 'Cancelled',
      etaSeconds: null,
    });
    this.onChange();
    return true;
  }

  retryJob(jobId: string): boolean {
    const job = db.getConversionJob(jobId);
    if (!job || (job.status !== 'failed' && job.status !== 'cancelled')) return false;
    db.updateConversionJob(jobId, {
      status: 'queued',
      progressPct: 0,
      speedMultiplier: 0,
      etaSeconds: null,
      errorMessage: null,
      stageLabel: 'Re-queued…',
    });
    this.onChange();
    this.pumpQueue();
    return true;
  }

  deleteJob(jobId: string): void {
    if (this.activeJobId === jobId && this.activeAbort) {
      this.activeAbort.abort();
    }
    db.deleteConversionJob(jobId);
    this.onChange();
  }

  clearCompleted(): void {
    db.clearCompletedConversionJobs();
    this.onChange();
  }

  pumpQueue(): void {
    if (this.activeJobId) return;
    const queued = db
      .listConversionJobs(100)
      .filter((j) => j.status === 'queued')
      .sort((a, b) => a.createdAt - b.createdAt)[0];
    if (!queued) return;

    this.activeJobId = queued.id;
    const controller = new AbortController();
    this.activeAbort = controller;
    db.updateConversionJob(queued.id, {
      status: 'converting',
      progressPct: 0,
      stageLabel: `Starting ${queued.format.toUpperCase()} conversion…`,
    });
    this.onChange();

    void convertMediaFile({
      inputPath: queued.sourcePath,
      outputPath: queued.outputPath,
      format: queued.format,
      mp3BitrateKbps: queued.bitrateKbps,
      videoPreset: queued.videoPreset,
      signal: controller.signal,
      onProgress: ({ percent, speedMultiplier, etaSeconds, stageLabel }) => {
        db.updateConversionJob(queued.id, {
          progressPct: percent !== null ? Math.min(99, Math.max(0, Math.round(percent))) : 0,
          speedMultiplier,
          etaSeconds,
          stageLabel,
        });
        this.onChange();
      },
    })
      .then(({ outputBytes }) => {
        const current = db.getConversionJob(queued.id);
        if (current?.status === 'cancelled') return;
        const now = Date.now();
        const isAudio = queued.format === 'mp3' || queued.format === 'wav' || queued.format === 'm4a' || queued.format === 'flac';
        const mimeMap: Record<MediaConvertFormat, string> = {
          mp4: 'video/mp4',
          mp3: 'audio/mpeg',
          wav: 'audio/wav',
          webm: 'video/webm',
          m4a: 'audio/mp4',
          flac: 'audio/flac',
        };
        const sourceItem = queued.sourceDownloadId ? db.getDownload(queued.sourceDownloadId) : null;
        const convertedId = `dl_${crypto.randomUUID().slice(0, 12)}`;
        const convertedItem: DownloadItem = {
          id: convertedId,
          url: sourceItem?.url ?? `file://${queued.sourcePath}`,
          filename: queued.outputFilename,
          category: isAudio ? 'Audio' : 'Videos',
          protocol: sourceItem?.protocol ?? 'http',
          destinationDir: path.dirname(queued.outputPath),
          totalBytes: outputBytes,
          downloadedBytes: outputBytes,
          speedBps: 0,
          etaSeconds: 0,
          status: 'completed',
          connections: 1,
          activeConnections: 0,
          supportsResume: false,
          priority: 5,
          queuePosition: db.listDownloads().length + 1,
          retries: 0,
          maxRetries: 0,
          checksumExpected: null,
          checksumActual: null,
          checksumVerified: true,
          errorMessage: null,
          mimeType: mimeMap[queued.format],
          createdAt: now,
          updatedAt: now,
          completedAt: now,
          scheduledAt: null,
          speedLimitKbps: 0,
          customHeaders: null,
          mirrorUrls: [],
          conflictPolicy: null,
          youtubeFormat: queued.format === 'mp3' || queued.format === 'mp4' ? queued.format : null,
          youtubeQuality: isAudio ? `${queued.bitrateKbps}kbps` : queued.videoPreset,
        };
        db.insertDownload(convertedItem);
        db.addHistory({
          id: `hist_${crypto.randomUUID().slice(0, 12)}`,
          itemId: convertedId,
          engine: 'direct',
          name: queued.outputFilename,
          urlOrHash: convertedItem.url,
          category: convertedItem.category,
          sizeBytes: outputBytes,
          status: 'completed',
          destination: queued.outputPath,
          checksum: null,
          completedAt: now,
        });
        db.updateConversionJob(queued.id, {
          status: 'completed',
          progressPct: 100,
          etaSeconds: 0,
          outputBytes,
          stageLabel: `Completed · ${queued.outputFilename}`,
          completedAt: now,
        });
        this.onChange();
      })
      .catch((err) => {
        const current = db.getConversionJob(queued.id);
        if (current?.status === 'cancelled' || controller.signal.aborted) return;
        const msg = err instanceof Error ? err.message : 'Conversion failed.';
        db.updateConversionJob(queued.id, {
          status: 'failed',
          errorMessage: msg,
          stageLabel: `Error: ${msg}`,
          etaSeconds: null,
        });
        this.onChange();
      })
      .finally(() => {
        this.activeJobId = null;
        this.activeAbort = null;
        setTimeout(() => this.pumpQueue(), 100);
      });
  }

  shutdown(): void {
    this.activeAbort?.abort();
  }
}

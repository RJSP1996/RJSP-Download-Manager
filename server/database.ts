import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  AppSettings,
  DownloadCategory,
  DownloadItem,
  DownloadSegment,
  DownloadStatus,
  FileConflictPolicy,
  FilePriority,
  HistoryEntry,
  LinkType,
  ScheduleRule,
  SitePreset,
  SpeedSample,
  TorrentFileItem,
  TorrentItem,
  TorrentStatus,
  TorrentTracker,
  YouTubeFormat,
} from '../src/shared/types';

export const DATA_DIR = path.resolve(
  process.env.VEKTOR_DATA_DIR || process.env.RJSP_DATA_DIR || path.join(process.cwd(), 'data'),
);
export const DEFAULT_DOWNLOADS_DIR = path.resolve(
  process.env.VEKTOR_DOWNLOADS_DIR || process.env.RJSP_DOWNLOADS_DIR || path.join(DATA_DIR, 'downloads'),
);
export const DB_PATH = path.join(DATA_DIR, 'vektor.db');

export function ensureDirectories(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(DEFAULT_DOWNLOADS_DIR, { recursive: true });
  fs.mkdirSync(path.join(DEFAULT_DOWNLOADS_DIR, '.tmp'), { recursive: true });
  fs.mkdirSync(path.join(DEFAULT_DOWNLOADS_DIR, 'Torrents'), { recursive: true });
}

export function getDefaultSettings(): AppSettings {
  return {
    startWithWindows: false,
    minimizeToTray: true,
    confirmBeforeDelete: true,
    clipboardMonitoring: false,
    notificationsEnabled: true,
    language: 'en-US',
    onQueueCompleteAction: 'none',
    onQueueCompleteScript: '',
    defaultDownloadDir: DEFAULT_DOWNLOADS_DIR,
    askSaveLocation: true,
    categoryFoldersEnabled: true,
    categoryFolderMap: {},
    autoExtractArchives: false,
    autoExtractDeleteArchive: false,
    maxSimultaneousDownloads: 4,
    defaultConnectionsPerDownload: 8,
    autoRetry: true,
    maxRetries: 3,
    resumeIncompleteOnStartup: true,
    globalDownloadLimitKbps: 0,
    fileConflictPolicy: 'auto-rename',
    defaultTorrentDir: path.join(DEFAULT_DOWNLOADS_DIR, 'Torrents'),
    torrentWatchFolderEnabled: false,
    torrentWatchFolderDir: path.join(DEFAULT_DOWNLOADS_DIR, 'Watch'),
    torrentWatchDeleteImported: false,
    maxActiveTorrents: 4,
    maxGlobalConnections: 200,
    dhtEnabled: true,
    pexEnabled: true,
    lpdEnabled: true,
    encryptionMode: 'preferred',
    defaultSeedingRatio: 2.0,
    defaultSeedingTimeMinutes: 1440,
    globalUploadLimitKbps: 0,
    incomingPort: 6881,
    lowResourceMode: false,
    diskCacheMb: 64,
    uiRefreshIntervalMs: 500,
    maxMemoryBudgetMb: 256,
    theme: 'charcoal',
    accent: 'sky',
    density: 'comfortable',
  };
}

class VektorDatabase {
  private db!: DatabaseSync;
  private stmtCache = new Map<string, ReturnType<DatabaseSync['prepare']>>();
  private settingsCache: AppSettings | null = null;
  private schedulesCache: ScheduleRule[] | null = null;
  private sitePresetsCache: SitePreset[] | null = null;
  private speedSampleWrites = 0;

  constructor() {
    ensureDirectories();
    this.removeOrphanedWalFiles();
    try {
      this.db = this.openAndInit();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const errCode = (err as { errcode?: number })?.errcode;
      const isCorrupt =
        errCode === 11 ||
        errCode === 26 ||
        /malformed|not a database|corrupt/i.test(msg);
      if (!isCorrupt) throw err;
      console.warn(`[database] Recovering from malformed SQLite database at ${DB_PATH}: ${msg}`);
      try {
        this.db?.close();
      } catch {
        // ignore close error
      }
      this.quarantineDatabaseFiles();
      this.db = this.openAndInit();
    }
  }

  private removeOrphanedWalFiles(): void {
    const dbExists = fs.existsSync(DB_PATH);
    const dbSize = dbExists ? fs.statSync(DB_PATH).size : 0;
    if (dbExists && dbSize > 0) return;
    for (const suffix of ['-wal', '-shm']) {
      const sidecar = `${DB_PATH}${suffix}`;
      if (fs.existsSync(sidecar)) {
        try {
          fs.unlinkSync(sidecar);
          console.warn(`[database] Removed orphaned SQLite sidecar file: ${sidecar}`);
        } catch {
          // ignore
        }
      }
    }
  }

  private quarantineDatabaseFiles(): void {
    const stamp = Date.now();
    for (const suffix of ['', '-wal', '-shm']) {
      const target = `${DB_PATH}${suffix}`;
      if (!fs.existsSync(target)) continue;
      try {
        fs.renameSync(target, `${target}.corrupt-${stamp}`);
      } catch {
        try {
          fs.unlinkSync(target);
        } catch {
          // ignore
        }
      }
    }
  }

  private openAndInit(): DatabaseSync {
    const db = new DatabaseSync(DB_PATH);
    this.db = db;
    this.stmtCache.clear();
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = NORMAL;');
    db.exec('PRAGMA foreign_keys = ON;');
    this.migrate();
    this.seedDefaultsIfNeeded();
    return db;
  }

  private prepareCached(sql: string): ReturnType<DatabaseSync['prepare']> {
    let stmt = this.stmtCache.get(sql);
    if (!stmt) {
      stmt = this.db.prepare(sql);
      this.stmtCache.set(sql, stmt);
    }
    return stmt;
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS downloads (
        id TEXT PRIMARY KEY,
        url TEXT NOT NULL,
        filename TEXT NOT NULL,
        category TEXT NOT NULL,
        protocol TEXT NOT NULL,
        destination_dir TEXT NOT NULL,
        total_bytes INTEGER NOT NULL DEFAULT 0,
        downloaded_bytes INTEGER NOT NULL DEFAULT 0,
        speed_bps INTEGER NOT NULL DEFAULT 0,
        eta_seconds INTEGER,
        status TEXT NOT NULL,
        connections INTEGER NOT NULL DEFAULT 4,
        active_connections INTEGER NOT NULL DEFAULT 0,
        supports_resume INTEGER NOT NULL DEFAULT 0,
        priority INTEGER NOT NULL DEFAULT 5,
        queue_position INTEGER NOT NULL DEFAULT 0,
        retries INTEGER NOT NULL DEFAULT 0,
        max_retries INTEGER NOT NULL DEFAULT 3,
        checksum_expected TEXT,
        checksum_actual TEXT,
        checksum_verified INTEGER,
        error_message TEXT,
        mime_type TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        completed_at INTEGER,
        scheduled_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS download_segments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        download_id TEXT NOT NULL,
        segment_index INTEGER NOT NULL,
        start_byte INTEGER NOT NULL,
        end_byte INTEGER NOT NULL,
        downloaded_bytes INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'pending',
        FOREIGN KEY (download_id) REFERENCES downloads(id) ON DELETE CASCADE,
        UNIQUE(download_id, segment_index)
      );

      CREATE TABLE IF NOT EXISTS torrents (
        id TEXT PRIMARY KEY,
        info_hash TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        magnet_uri TEXT,
        source_type TEXT NOT NULL,
        save_path TEXT NOT NULL,
        total_bytes INTEGER NOT NULL DEFAULT 0,
        downloaded_bytes INTEGER NOT NULL DEFAULT 0,
        uploaded_bytes INTEGER NOT NULL DEFAULT 0,
        down_speed_bps INTEGER NOT NULL DEFAULT 0,
        up_speed_bps INTEGER NOT NULL DEFAULT 0,
        ratio REAL NOT NULL DEFAULT 0,
        seeds INTEGER NOT NULL DEFAULT 0,
        peers INTEGER NOT NULL DEFAULT 0,
        availability REAL NOT NULL DEFAULT 0,
        eta_seconds INTEGER,
        status TEXT NOT NULL,
        tracker_status TEXT NOT NULL DEFAULT 'Idle',
        sequential INTEGER NOT NULL DEFAULT 0,
        ratio_limit REAL NOT NULL DEFAULT 2.0,
        seed_time_limit_minutes INTEGER NOT NULL DEFAULT 1440,
        piece_length INTEGER NOT NULL DEFAULT 0,
        piece_count INTEGER NOT NULL DEFAULT 0,
        pieces_hex TEXT NOT NULL DEFAULT '',
        error_message TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        completed_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS torrent_files (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        torrent_id TEXT NOT NULL,
        file_index INTEGER NOT NULL,
        path TEXT NOT NULL,
        size_bytes INTEGER NOT NULL DEFAULT 0,
        downloaded_bytes INTEGER NOT NULL DEFAULT 0,
        priority TEXT NOT NULL DEFAULT 'normal',
        FOREIGN KEY (torrent_id) REFERENCES torrents(id) ON DELETE CASCADE,
        UNIQUE(torrent_id, file_index)
      );

      CREATE TABLE IF NOT EXISTS torrent_trackers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        torrent_id TEXT NOT NULL,
        url TEXT NOT NULL,
        tier INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'idle',
        peers INTEGER NOT NULL DEFAULT 0,
        seeds INTEGER NOT NULL DEFAULT 0,
        leechers INTEGER NOT NULL DEFAULT 0,
        last_announce INTEGER,
        message TEXT NOT NULL DEFAULT 'Pending',
        FOREIGN KEY (torrent_id) REFERENCES torrents(id) ON DELETE CASCADE,
        UNIQUE(torrent_id, url)
      );

      CREATE TABLE IF NOT EXISTS history (
        id TEXT PRIMARY KEY,
        item_id TEXT NOT NULL,
        engine TEXT NOT NULL,
        name TEXT NOT NULL,
        url_or_hash TEXT NOT NULL,
        category TEXT NOT NULL,
        size_bytes INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL,
        destination TEXT NOT NULL,
        checksum TEXT,
        completed_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS schedules (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 0,
        type TEXT NOT NULL,
        start_time TEXT NOT NULL,
        end_time TEXT NOT NULL,
        days_json TEXT NOT NULL,
        max_download_kbps INTEGER NOT NULL DEFAULT 0,
        max_upload_kbps INTEGER NOT NULL DEFAULT 0,
        action TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS speed_samples (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        timestamp INTEGER NOT NULL,
        download_bps INTEGER NOT NULL,
        upload_bps INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS site_presets (
        id TEXT PRIMARY KEY,
        domain_pattern TEXT NOT NULL,
        label TEXT NOT NULL,
        username TEXT NOT NULL DEFAULT '',
        password TEXT NOT NULL DEFAULT '',
        cookie TEXT NOT NULL DEFAULT '',
        headers_json TEXT NOT NULL DEFAULT '{}',
        enabled INTEGER NOT NULL DEFAULT 1,
        max_connections INTEGER NOT NULL DEFAULT 0,
        speed_limit_kbps INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_downloads_status ON downloads(status);
      CREATE INDEX IF NOT EXISTS idx_segments_download ON download_segments(download_id);
      CREATE INDEX IF NOT EXISTS idx_history_completed ON history(completed_at DESC);
      CREATE INDEX IF NOT EXISTS idx_speed_samples_ts ON speed_samples(timestamp DESC);
    `);

    // Idempotent column migrations for pre-existing vektor.db files
    const dlCols = new Set(
      (this.db.prepare('PRAGMA table_info(downloads)').all() as Array<{ name: string }>).map((c) => c.name),
    );
    if (!dlCols.has('speed_limit_kbps')) {
      this.db.exec('ALTER TABLE downloads ADD COLUMN speed_limit_kbps INTEGER NOT NULL DEFAULT 0;');
    }
    if (!dlCols.has('custom_headers_json')) {
      this.db.exec('ALTER TABLE downloads ADD COLUMN custom_headers_json TEXT;');
    }
    if (!dlCols.has('mirror_urls_json')) {
      this.db.exec('ALTER TABLE downloads ADD COLUMN mirror_urls_json TEXT;');
    }
    if (!dlCols.has('conflict_policy')) {
      this.db.exec('ALTER TABLE downloads ADD COLUMN conflict_policy TEXT;');
    }
    const presetCols = new Set(
      (this.db.prepare('PRAGMA table_info(site_presets)').all() as Array<{ name: string }>).map((c) => c.name),
    );
    if (!presetCols.has('max_connections')) {
      this.db.exec('ALTER TABLE site_presets ADD COLUMN max_connections INTEGER NOT NULL DEFAULT 0;');
    }
    if (!presetCols.has('speed_limit_kbps')) {
      this.db.exec('ALTER TABLE site_presets ADD COLUMN speed_limit_kbps INTEGER NOT NULL DEFAULT 0;');
    }
    if (!dlCols.has('youtube_format')) {
      this.db.exec('ALTER TABLE downloads ADD COLUMN youtube_format TEXT;');
    }
    if (!dlCols.has('youtube_quality')) {
      this.db.exec('ALTER TABLE downloads ADD COLUMN youtube_quality TEXT;');
    }

    const torCols = new Set(
      (this.db.prepare('PRAGMA table_info(torrents)').all() as Array<{ name: string }>).map((c) => c.name),
    );
    if (!torCols.has('down_limit_kbps')) {
      this.db.exec('ALTER TABLE torrents ADD COLUMN down_limit_kbps INTEGER NOT NULL DEFAULT 0;');
    }
    if (!torCols.has('up_limit_kbps')) {
      this.db.exec('ALTER TABLE torrents ADD COLUMN up_limit_kbps INTEGER NOT NULL DEFAULT 0;');
    }
    if (!torCols.has('web_seeds_json')) {
      this.db.exec('ALTER TABLE torrents ADD COLUMN web_seeds_json TEXT;');
    }
    if (!torCols.has('queue_position')) {
      this.db.exec('ALTER TABLE torrents ADD COLUMN queue_position INTEGER NOT NULL DEFAULT 0;');
    }
  }

  private seedDefaultsIfNeeded(): void {
    const existingSettings = this.db.prepare('SELECT COUNT(*) as count FROM settings').get() as { count: number };
    if (existingSettings.count === 0) {
      this.saveSettings(getDefaultSettings());
    }

    const existingSchedules = this.db.prepare('SELECT COUNT(*) as count FROM schedules').get() as { count: number };
    if (existingSchedules.count === 0) {
      const insert = this.db.prepare(`
        INSERT INTO schedules (id, name, enabled, type, start_time, end_time, days_json, max_download_kbps, max_upload_kbps, action)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      insert.run('sched-work', 'Work Hours Throttle', 0, 'bandwidth', '09:00', '17:00', JSON.stringify([1, 2, 3, 4, 5]), 4096, 512, 'limit');
      insert.run('sched-night', 'Overnight Unthrottled Queue', 0, 'queue-window', '01:00', '06:00', JSON.stringify([0, 1, 2, 3, 4, 5, 6]), 0, 0, 'resume-all');
    }

    // Recover any interrupted active downloads from prior unclean exit into paused state
    this.db.prepare(`
      UPDATE downloads
      SET status = 'paused', speed_bps = 0, active_connections = 0, updated_at = ?
      WHERE status IN ('downloading', 'connecting', 'verifying')
    `).run(Date.now());
  }

  // --- Settings ---
  getSettings(): AppSettings {
    if (this.settingsCache) {
      return { ...this.settingsCache };
    }
    const defaults = getDefaultSettings();
    const rows = this.prepareCached('SELECT key, value_json FROM settings').all() as Array<{ key: string; value_json: string }>;
    const merged: Record<string, unknown> = { ...defaults };
    for (const row of rows) {
      try {
        merged[row.key] = JSON.parse(row.value_json);
      } catch {
        // Keep default on corrupt entry
      }
    }
    this.settingsCache = merged as unknown as AppSettings;
    return { ...this.settingsCache };
  }

  saveSettings(settings: Partial<AppSettings>): AppSettings {
    const next = { ...this.getSettings(), ...settings };
    const upsert = this.prepareCached(`
      INSERT INTO settings (key, value_json) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json
    `);
    this.db.exec('BEGIN TRANSACTION;');
    try {
      for (const [k, v] of Object.entries(next)) {
        upsert.run(k, JSON.stringify(v));
      }
      this.db.exec('COMMIT;');
      this.settingsCache = { ...next };
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
    return next;
  }

  // --- Downloads ---
  private mapDownload(row: Record<string, unknown>): DownloadItem {
    return {
      id: String(row.id),
      url: String(row.url),
      filename: String(row.filename),
      category: String(row.category) as DownloadCategory,
      protocol: String(row.protocol) as LinkType,
      destinationDir: String(row.destination_dir),
      totalBytes: Number(row.total_bytes),
      downloadedBytes: Number(row.downloaded_bytes),
      speedBps: Number(row.speed_bps),
      etaSeconds: row.eta_seconds === null ? null : Number(row.eta_seconds),
      status: String(row.status) as DownloadStatus,
      connections: Number(row.connections),
      activeConnections: Number(row.active_connections),
      supportsResume: Boolean(row.supports_resume),
      priority: Number(row.priority),
      queuePosition: Number(row.queue_position),
      retries: Number(row.retries),
      maxRetries: Number(row.max_retries),
      checksumExpected: row.checksum_expected ? String(row.checksum_expected) : null,
      checksumActual: row.checksum_actual ? String(row.checksum_actual) : null,
      checksumVerified: row.checksum_verified === null ? null : Boolean(row.checksum_verified),
      errorMessage: row.error_message ? String(row.error_message) : null,
      mimeType: row.mime_type ? String(row.mime_type) : null,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
      completedAt: row.completed_at === null ? null : Number(row.completed_at),
      scheduledAt: row.scheduled_at === null ? null : Number(row.scheduled_at),
      speedLimitKbps: row.speed_limit_kbps !== undefined ? Number(row.speed_limit_kbps) : 0,
      customHeaders: row.custom_headers_json ? (JSON.parse(String(row.custom_headers_json)) as Record<string, string>) : null,
      mirrorUrls: row.mirror_urls_json ? (JSON.parse(String(row.mirror_urls_json)) as string[]) : [],
      conflictPolicy: row.conflict_policy ? (String(row.conflict_policy) as FileConflictPolicy) : null,
      youtubeFormat: row.youtube_format ? (String(row.youtube_format) as YouTubeFormat) : null,
      youtubeQuality: row.youtube_quality ? String(row.youtube_quality) : null,
    };
  }

  listDownloads(): DownloadItem[] {
    const rows = this.db.prepare('SELECT * FROM downloads ORDER BY queue_position ASC, created_at DESC').all() as Array<Record<string, unknown>>;
    const segRows = this.db.prepare('SELECT * FROM download_segments ORDER BY download_id, segment_index').all() as Array<Record<string, unknown>>;
    const segMap = new Map<string, DownloadSegment[]>();
    for (const s of segRows) {
      const dlId = String(s.download_id);
      const list = segMap.get(dlId) ?? [];
      list.push({
        id: Number(s.id),
        downloadId: dlId,
        segmentIndex: Number(s.segment_index),
        startByte: Number(s.start_byte),
        endByte: Number(s.end_byte),
        downloadedBytes: Number(s.downloaded_bytes),
        status: String(s.status) as DownloadSegment['status'],
      });
      segMap.set(dlId, list);
    }
    return rows.map((r) => {
      const item = this.mapDownload(r);
      item.segments = segMap.get(item.id) ?? [];
      return item;
    });
  }

  getDownload(id: string): DownloadItem | null {
    const row = this.db.prepare('SELECT * FROM downloads WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    const item = this.mapDownload(row);
    item.segments = this.getSegments(id);
    return item;
  }

  findDownloadByUrl(url: string): DownloadItem | null {
    const row = this.db.prepare('SELECT * FROM downloads WHERE url = ? ORDER BY created_at DESC LIMIT 1').get(url) as Record<string, unknown> | undefined;
    return row ? this.mapDownload(row) : null;
  }

  insertDownload(item: DownloadItem): void {
    this.db.prepare(`
      INSERT INTO downloads (
        id, url, filename, category, protocol, destination_dir,
        total_bytes, downloaded_bytes, speed_bps, eta_seconds, status,
        connections, active_connections, supports_resume, priority, queue_position,
        retries, max_retries, checksum_expected, checksum_actual, checksum_verified,
        error_message, mime_type, created_at, updated_at, completed_at, scheduled_at,
        speed_limit_kbps, custom_headers_json, mirror_urls_json, conflict_policy,
        youtube_format, youtube_quality
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      item.id, item.url, item.filename, item.category, item.protocol, item.destinationDir,
      item.totalBytes, item.downloadedBytes, item.speedBps, item.etaSeconds, item.status,
      item.connections, item.activeConnections, item.supportsResume ? 1 : 0, item.priority, item.queuePosition,
      item.retries, item.maxRetries, item.checksumExpected, item.checksumActual,
      item.checksumVerified === null ? null : (item.checksumVerified ? 1 : 0),
      item.errorMessage, item.mimeType, item.createdAt, item.updatedAt, item.completedAt, item.scheduledAt,
      item.speedLimitKbps ?? 0,
      item.customHeaders && Object.keys(item.customHeaders).length > 0 ? JSON.stringify(item.customHeaders) : null,
      item.mirrorUrls && item.mirrorUrls.length > 0 ? JSON.stringify(item.mirrorUrls) : null,
      item.conflictPolicy ?? null,
      item.youtubeFormat ?? null,
      item.youtubeQuality ?? null,
    );
  }

  updateDownload(id: string, patch: Partial<DownloadItem>): void {
    const fields: string[] = [];
    const values: Array<string | number | null> = [];
    const map: Record<string, string> = {
      filename: 'filename',
      category: 'category',
      destinationDir: 'destination_dir',
      totalBytes: 'total_bytes',
      downloadedBytes: 'downloaded_bytes',
      speedBps: 'speed_bps',
      etaSeconds: 'eta_seconds',
      status: 'status',
      connections: 'connections',
      activeConnections: 'active_connections',
      supportsResume: 'supports_resume',
      priority: 'priority',
      queuePosition: 'queue_position',
      retries: 'retries',
      maxRetries: 'max_retries',
      checksumExpected: 'checksum_expected',
      checksumActual: 'checksum_actual',
      checksumVerified: 'checksum_verified',
      errorMessage: 'error_message',
      mimeType: 'mime_type',
      completedAt: 'completed_at',
      scheduledAt: 'scheduled_at',
      speedLimitKbps: 'speed_limit_kbps',
      conflictPolicy: 'conflict_policy',
      youtubeFormat: 'youtube_format',
      youtubeQuality: 'youtube_quality',
    };

    for (const [key, col] of Object.entries(map)) {
      if (key in patch) {
        fields.push(`${col} = ?`);
        const raw = (patch as Record<string, unknown>)[key];
        if (typeof raw === 'boolean') values.push(raw ? 1 : 0);
        else values.push((raw as string | number | null) ?? null);
      }
    }
    if ('customHeaders' in patch) {
      fields.push('custom_headers_json = ?');
      const h = patch.customHeaders;
      values.push(h && Object.keys(h).length > 0 ? JSON.stringify(h) : null);
    }
    if ('mirrorUrls' in patch) {
      fields.push('mirror_urls_json = ?');
      const m = patch.mirrorUrls;
      values.push(m && m.length > 0 ? JSON.stringify(m) : null);
    }
    fields.push('updated_at = ?');
    values.push(Date.now());
    values.push(id);

    this.db.prepare(`UPDATE downloads SET ${fields.join(', ')} WHERE id = ?`).run(...values);
  }

  reorderDownloadQueue(id: string, target: 'up' | 'down' | number): boolean {
    const rows = this.db
      .prepare('SELECT id, queue_position, priority, status FROM downloads ORDER BY queue_position ASC, created_at DESC')
      .all() as Array<{ id: string; queue_position: number; priority: number; status: string }>;
    if (rows.length < 2) return false;

    const activeQueue = rows.filter((r) => r.status !== 'completed' && r.status !== 'cancelled');
    const idx = activeQueue.findIndex((r) => r.id === id);
    if (idx === -1) return false;

    let destIdx = idx;
    if (typeof target === 'number') {
      destIdx = Math.max(0, Math.min(activeQueue.length - 1, Math.round(target) - 1));
    } else {
      destIdx = target === 'up' ? idx - 1 : idx + 1;
    }
    if (destIdx < 0 || destIdx >= activeQueue.length || destIdx === idx) return false;

    const [moved] = activeQueue.splice(idx, 1);
    activeQueue.splice(destIdx, 0, moved);

    this.db.exec('BEGIN TRANSACTION;');
    try {
      const upd = this.db.prepare('UPDATE downloads SET queue_position = ?, priority = ?, updated_at = ? WHERE id = ?');
      const now = Date.now();
      activeQueue.forEach((row, i) => {
        const nextPriority = row.id === moved.id
          ? Math.max(1, Math.min(10, Math.round(1 + (i / Math.max(1, activeQueue.length - 1)) * 9)))
          : row.priority;
        upd.run(i + 1, nextPriority, now, row.id);
      });
      this.db.exec('COMMIT;');
      return true;
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
  }

  deleteDownload(id: string): void {
    this.db.prepare('DELETE FROM downloads WHERE id = ?').run(id);
  }

  // --- Segments ---
  getSegments(downloadId: string): DownloadSegment[] {
    const rows = this.db.prepare('SELECT * FROM download_segments WHERE download_id = ? ORDER BY segment_index').all(downloadId) as Array<Record<string, unknown>>;
    return rows.map((s) => ({
      id: Number(s.id),
      downloadId: String(s.download_id),
      segmentIndex: Number(s.segment_index),
      startByte: Number(s.start_byte),
      endByte: Number(s.end_byte),
      downloadedBytes: Number(s.downloaded_bytes),
      status: String(s.status) as DownloadSegment['status'],
    }));
  }

  replaceSegments(downloadId: string, segments: Array<Omit<DownloadSegment, 'id' | 'downloadId'>>): void {
    this.db.exec('BEGIN TRANSACTION;');
    try {
      this.db.prepare('DELETE FROM download_segments WHERE download_id = ?').run(downloadId);
      const insert = this.db.prepare(`
        INSERT INTO download_segments (download_id, segment_index, start_byte, end_byte, downloaded_bytes, status)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      for (const seg of segments) {
        insert.run(downloadId, seg.segmentIndex, seg.startByte, seg.endByte, seg.downloadedBytes, seg.status);
      }
      this.db.exec('COMMIT;');
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
  }

  updateSegment(downloadId: string, segmentIndex: number, downloadedBytes: number, status: DownloadSegment['status']): void {
    this.prepareCached(`
      UPDATE download_segments
      SET downloaded_bytes = ?, status = ?
      WHERE download_id = ? AND segment_index = ?
    `).run(downloadedBytes, status, downloadId, segmentIndex);
  }

  updateSegmentsBatch(
    downloadId: string,
    updates: Array<{ segmentIndex: number; downloadedBytes: number; status: DownloadSegment['status'] }>,
  ): void {
    if (updates.length === 0) return;
    const stmt = this.prepareCached(`
      UPDATE download_segments
      SET downloaded_bytes = ?, status = ?
      WHERE download_id = ? AND segment_index = ?
    `);
    this.db.exec('BEGIN TRANSACTION;');
    try {
      for (const u of updates) {
        stmt.run(u.downloadedBytes, u.status, downloadId, u.segmentIndex);
      }
      this.db.exec('COMMIT;');
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
  }

  // --- Torrents ---
  listTorrents(): TorrentItem[] {
    const rows = this.prepareCached('SELECT * FROM torrents ORDER BY created_at DESC').all() as Array<Record<string, unknown>>;
    if (rows.length === 0) return [];

    const allFiles = this.prepareCached('SELECT * FROM torrent_files ORDER BY torrent_id, file_index').all() as Array<Record<string, unknown>>;
    const allTrackers = this.prepareCached('SELECT * FROM torrent_trackers ORDER BY torrent_id, tier, id').all() as Array<Record<string, unknown>>;

    const filesByTorrent = new Map<string, TorrentFileItem[]>();
    for (const f of allFiles) {
      const tid = String(f.torrent_id);
      const list = filesByTorrent.get(tid) ?? [];
      list.push({
        id: Number(f.id),
        torrentId: tid,
        fileIndex: Number(f.file_index),
        path: String(f.path),
        sizeBytes: Number(f.size_bytes),
        downloadedBytes: Number(f.downloaded_bytes),
        priority: String(f.priority) as FilePriority,
      });
      filesByTorrent.set(tid, list);
    }

    const trackersByTorrent = new Map<string, TorrentTracker[]>();
    for (const t of allTrackers) {
      const tid = String(t.torrent_id);
      const list = trackersByTorrent.get(tid) ?? [];
      list.push({
        url: String(t.url),
        tier: Number(t.tier),
        status: String(t.status) as TorrentTracker['status'],
        peers: Number(t.peers),
        seeds: Number(t.seeds),
        leechers: Number(t.leechers),
        lastAnnounce: t.last_announce === null ? null : Number(t.last_announce),
        message: String(t.message),
      });
      trackersByTorrent.set(tid, list);
    }

    return rows.map((row) => {
      const id = String(row.id);
      return this.mapTorrentRow(row, filesByTorrent.get(id) ?? [], trackersByTorrent.get(id) ?? []);
    });
  }

  getTorrent(id: string): TorrentItem | null {
    const row = this.prepareCached('SELECT * FROM torrents WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? this.hydrateTorrent(row) : null;
  }

  findTorrentByHash(infoHash: string): TorrentItem | null {
    const row = this.prepareCached('SELECT * FROM torrents WHERE info_hash = ?').get(infoHash.toLowerCase()) as Record<string, unknown> | undefined;
    return row ? this.hydrateTorrent(row) : null;
  }

  private hydrateTorrent(row: Record<string, unknown>): TorrentItem {
    const id = String(row.id);
    const fileRows = this.prepareCached('SELECT * FROM torrent_files WHERE torrent_id = ? ORDER BY file_index').all(id) as Array<Record<string, unknown>>;
    const trackerRows = this.prepareCached('SELECT * FROM torrent_trackers WHERE torrent_id = ? ORDER BY tier, id').all(id) as Array<Record<string, unknown>>;

    const files: TorrentFileItem[] = fileRows.map((f) => ({
      id: Number(f.id),
      torrentId: id,
      fileIndex: Number(f.file_index),
      path: String(f.path),
      sizeBytes: Number(f.size_bytes),
      downloadedBytes: Number(f.downloaded_bytes),
      priority: String(f.priority) as FilePriority,
    }));

    const trackers: TorrentTracker[] = trackerRows.map((t) => ({
      url: String(t.url),
      tier: Number(t.tier),
      status: String(t.status) as TorrentTracker['status'],
      peers: Number(t.peers),
      seeds: Number(t.seeds),
      leechers: Number(t.leechers),
      lastAnnounce: t.last_announce === null ? null : Number(t.last_announce),
      message: String(t.message),
    }));

    return this.mapTorrentRow(row, files, trackers);
  }

  private mapTorrentRow(row: Record<string, unknown>, files: TorrentFileItem[], trackers: TorrentTracker[]): TorrentItem {
    return {
      id: String(row.id),
      infoHash: String(row.info_hash),
      name: String(row.name),
      magnetUri: row.magnet_uri ? String(row.magnet_uri) : null,
      sourceType: String(row.source_type) as TorrentItem['sourceType'],
      savePath: String(row.save_path),
      totalBytes: Number(row.total_bytes),
      downloadedBytes: Number(row.downloaded_bytes),
      uploadedBytes: Number(row.uploaded_bytes),
      downSpeedBps: Number(row.down_speed_bps),
      upSpeedBps: Number(row.up_speed_bps),
      ratio: Number(row.ratio),
      seeds: Number(row.seeds),
      peers: Number(row.peers),
      availability: Number(row.availability),
      etaSeconds: row.eta_seconds === null ? null : Number(row.eta_seconds),
      status: String(row.status) as TorrentStatus,
      trackerStatus: String(row.tracker_status),
      sequential: Boolean(row.sequential),
      ratioLimit: Number(row.ratio_limit),
      seedTimeLimitMinutes: Number(row.seed_time_limit_minutes),
      pieceLength: Number(row.piece_length),
      pieceCount: Number(row.piece_count),
      piecesHex: String(row.pieces_hex),
      downLimitKbps: row.down_limit_kbps !== undefined ? Number(row.down_limit_kbps) : 0,
      upLimitKbps: row.up_limit_kbps !== undefined ? Number(row.up_limit_kbps) : 0,
      queuePosition: row.queue_position !== undefined ? Number(row.queue_position) : 0,
      webSeeds: (() => {
        if (!row.web_seeds_json) return [];
        try {
          return JSON.parse(String(row.web_seeds_json)) as string[];
        } catch {
          return [];
        }
      })(),
      errorMessage: row.error_message ? String(row.error_message) : null,
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
      completedAt: row.completed_at === null ? null : Number(row.completed_at),
      files,
      trackers,
      peerList: [],
      speedHistory: [],
    };
  }

  insertTorrent(item: Omit<TorrentItem, 'peerList' | 'speedHistory'>): void {
    this.db.exec('BEGIN TRANSACTION;');
    try {
      this.db.prepare(`
        INSERT INTO torrents (
          id, info_hash, name, magnet_uri, source_type, save_path,
          total_bytes, downloaded_bytes, uploaded_bytes, down_speed_bps, up_speed_bps,
          ratio, seeds, peers, availability, eta_seconds, status, tracker_status,
          sequential, ratio_limit, seed_time_limit_minutes, piece_length, piece_count,
          pieces_hex, error_message, created_at, updated_at, completed_at,
          down_limit_kbps, up_limit_kbps, web_seeds_json, queue_position
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        item.id, item.infoHash.toLowerCase(), item.name, item.magnetUri, item.sourceType, item.savePath,
        item.totalBytes, item.downloadedBytes, item.uploadedBytes, item.downSpeedBps, item.upSpeedBps,
        item.ratio, item.seeds, item.peers, item.availability, item.etaSeconds, item.status, item.trackerStatus,
        item.sequential ? 1 : 0, item.ratioLimit, item.seedTimeLimitMinutes, item.pieceLength, item.pieceCount,
        item.piecesHex, item.errorMessage, item.createdAt, item.updatedAt, item.completedAt,
        item.downLimitKbps ?? 0,
        item.upLimitKbps ?? 0,
        item.webSeeds && item.webSeeds.length > 0 ? JSON.stringify(item.webSeeds) : null,
        item.queuePosition ?? 0,
      );

      const insFile = this.db.prepare(`
        INSERT INTO torrent_files (torrent_id, file_index, path, size_bytes, downloaded_bytes, priority)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      for (const f of item.files) {
        insFile.run(item.id, f.fileIndex, f.path, f.sizeBytes, f.downloadedBytes, f.priority);
      }

      const insTracker = this.db.prepare(`
        INSERT OR IGNORE INTO torrent_trackers (torrent_id, url, tier, status, peers, seeds, leechers, last_announce, message)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const t of item.trackers) {
        insTracker.run(item.id, t.url, t.tier, t.status, t.peers, t.seeds, t.leechers, t.lastAnnounce, t.message);
      }

      this.db.exec('COMMIT;');
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
  }

  updateTorrent(id: string, patch: Partial<TorrentItem>): void {
    const fields: string[] = [];
    const values: Array<string | number | null> = [];
    const map: Record<string, string> = {
      status: 'status',
      trackerStatus: 'tracker_status',
      sequential: 'sequential',
      ratioLimit: 'ratio_limit',
      seedTimeLimitMinutes: 'seed_time_limit_minutes',
      seeds: 'seeds',
      peers: 'peers',
      availability: 'availability',
      downSpeedBps: 'down_speed_bps',
      upSpeedBps: 'up_speed_bps',
      downloadedBytes: 'downloaded_bytes',
      uploadedBytes: 'uploaded_bytes',
      ratio: 'ratio',
      etaSeconds: 'eta_seconds',
      errorMessage: 'error_message',
      completedAt: 'completed_at',
      piecesHex: 'pieces_hex',
      downLimitKbps: 'down_limit_kbps',
      upLimitKbps: 'up_limit_kbps',
      queuePosition: 'queue_position',
    };
    for (const [k, col] of Object.entries(map)) {
      if (k in patch) {
        fields.push(`${col} = ?`);
        const raw = (patch as Record<string, unknown>)[k];
        if (typeof raw === 'boolean') values.push(raw ? 1 : 0);
        else values.push((raw as string | number | null) ?? null);
      }
    }
    if ('webSeeds' in patch) {
      fields.push('web_seeds_json = ?');
      const ws = patch.webSeeds;
      values.push(ws && ws.length > 0 ? JSON.stringify(ws) : null);
    }
    fields.push('updated_at = ?');
    values.push(Date.now());
    values.push(id);
    this.db.prepare(`UPDATE torrents SET ${fields.join(', ')} WHERE id = ?`).run(...values);
  }

  updateTorrentMetadata(
    torrentId: string,
    meta: {
      name: string;
      totalBytes: number;
      pieceLength: number;
      pieceCount: number;
      piecesHex: string;
      files: Array<{ fileIndex: number; path: string; sizeBytes: number }>;
    },
  ): void {
    this.db.exec('BEGIN TRANSACTION;');
    try {
      this.db.prepare(`
        UPDATE torrents
        SET name = ?, total_bytes = ?, piece_length = ?, piece_count = ?, pieces_hex = ?, updated_at = ?
        WHERE id = ?
      `).run(meta.name, meta.totalBytes, meta.pieceLength, meta.pieceCount, meta.piecesHex, Date.now(), torrentId);

      const existingCount = (
        this.db.prepare('SELECT COUNT(*) as c FROM torrent_files WHERE torrent_id = ?').get(torrentId) as { c: number }
      ).c;
      if (existingCount === 0) {
        const insFile = this.db.prepare(`
          INSERT INTO torrent_files (torrent_id, file_index, path, size_bytes, downloaded_bytes, priority)
          VALUES (?, ?, ?, ?, 0, 'normal')
        `);
        for (const f of meta.files) {
          insFile.run(torrentId, f.fileIndex, f.path, f.sizeBytes);
        }
      }
      this.db.exec('COMMIT;');
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
  }

  updateTorrentFileDownloaded(torrentId: string, fileIndex: number, downloadedBytes: number): void {
    this.prepareCached(`
      UPDATE torrent_files SET downloaded_bytes = ? WHERE torrent_id = ? AND file_index = ?
    `).run(downloadedBytes, torrentId, fileIndex);
  }

  updateTorrentFilesBatch(torrentId: string, updates: Map<number, number>): void {
    if (updates.size === 0) return;
    const stmt = this.prepareCached(`
      UPDATE torrent_files SET downloaded_bytes = ? WHERE torrent_id = ? AND file_index = ?
    `);
    this.db.exec('BEGIN TRANSACTION;');
    try {
      for (const [fileIndex, downloadedBytes] of updates.entries()) {
        stmt.run(downloadedBytes, torrentId, fileIndex);
      }
      this.db.exec('COMMIT;');
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
  }

  updateTorrentFilePriority(torrentId: string, fileIndex: number, priority: FilePriority): void {
    this.db.prepare(`
      UPDATE torrent_files SET priority = ? WHERE torrent_id = ? AND file_index = ?
    `).run(priority, torrentId, fileIndex);
  }

  updateTorrentTracker(torrentId: string, url: string, patch: Partial<TorrentTracker>): void {
    this.db.prepare(`
      UPDATE torrent_trackers
      SET status = COALESCE(?, status),
          peers = COALESCE(?, peers),
          seeds = COALESCE(?, seeds),
          leechers = COALESCE(?, leechers),
          last_announce = COALESCE(?, last_announce),
          message = COALESCE(?, message)
      WHERE torrent_id = ? AND url = ?
    `).run(
      patch.status ?? null,
      patch.peers ?? null,
      patch.seeds ?? null,
      patch.leechers ?? null,
      patch.lastAnnounce ?? null,
      patch.message ?? null,
      torrentId,
      url,
    );
  }

  addTorrentTracker(torrentId: string, url: string): void {
    this.db.prepare(`
      INSERT OR IGNORE INTO torrent_trackers (torrent_id, url, tier, status, peers, seeds, leechers, last_announce, message)
      VALUES (?, ?, 0, 'idle', 0, 0, 0, NULL, 'Added by user')
    `).run(torrentId, url.trim());
  }

  deleteTorrent(id: string): void {
    this.db.prepare('DELETE FROM torrents WHERE id = ?').run(id);
  }

  // --- History ---
  listHistory(limit = 200): HistoryEntry[] {
    const rows = this.db.prepare('SELECT * FROM history ORDER BY completed_at DESC LIMIT ?').all(limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      itemId: String(r.item_id),
      engine: String(r.engine) as 'direct' | 'torrent',
      name: String(r.name),
      urlOrHash: String(r.url_or_hash),
      category: String(r.category) as DownloadCategory,
      sizeBytes: Number(r.size_bytes),
      status: String(r.status),
      destination: String(r.destination),
      checksum: r.checksum ? String(r.checksum) : null,
      completedAt: Number(r.completed_at),
    }));
  }

  addHistory(entry: HistoryEntry): void {
    this.db.prepare(`
      INSERT INTO history (id, item_id, engine, name, url_or_hash, category, size_bytes, status, destination, checksum, completed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      entry.id, entry.itemId, entry.engine, entry.name, entry.urlOrHash,
      entry.category, entry.sizeBytes, entry.status, entry.destination,
      entry.checksum, entry.completedAt,
    );
  }

  deleteHistoryEntry(id: string): void {
    this.db.prepare('DELETE FROM history WHERE id = ?').run(id);
  }

  clearHistory(): void {
    this.db.prepare('DELETE FROM history').run();
  }

  // --- Schedules ---
  listSchedules(): ScheduleRule[] {
    if (this.schedulesCache) {
      return this.schedulesCache.map((s) => ({ ...s, days: [...s.days] }));
    }
    const rows = this.prepareCached('SELECT * FROM schedules ORDER BY id').all() as Array<Record<string, unknown>>;
    this.schedulesCache = rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      enabled: Boolean(r.enabled),
      type: String(r.type) as ScheduleRule['type'],
      startTime: String(r.start_time),
      endTime: String(r.end_time),
      days: JSON.parse(String(r.days_json)) as number[],
      maxDownloadKbps: Number(r.max_download_kbps),
      maxUploadKbps: Number(r.max_upload_kbps),
      action: String(r.action) as ScheduleRule['action'],
    }));
    return this.schedulesCache.map((s) => ({ ...s, days: [...s.days] }));
  }

  upsertSchedule(rule: ScheduleRule): void {
    this.prepareCached(`
      INSERT INTO schedules (id, name, enabled, type, start_time, end_time, days_json, max_download_kbps, max_upload_kbps, action)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        enabled = excluded.enabled,
        type = excluded.type,
        start_time = excluded.start_time,
        end_time = excluded.end_time,
        days_json = excluded.days_json,
        max_download_kbps = excluded.max_download_kbps,
        max_upload_kbps = excluded.max_upload_kbps,
        action = excluded.action
    `).run(
      rule.id, rule.name, rule.enabled ? 1 : 0, rule.type, rule.startTime,
      rule.endTime, JSON.stringify(rule.days), rule.maxDownloadKbps,
      rule.maxUploadKbps, rule.action,
    );
    this.schedulesCache = null;
  }

  deleteSchedule(id: string): void {
    this.prepareCached('DELETE FROM schedules WHERE id = ?').run(id);
    this.schedulesCache = null;
  }

  // --- Per-Site Auth & Cookie Presets ---
  listSitePresets(): SitePreset[] {
    if (this.sitePresetsCache) {
      return this.sitePresetsCache.map((p) => ({ ...p, headers: { ...p.headers } }));
    }
    const rows = this.prepareCached('SELECT * FROM site_presets ORDER BY updated_at DESC').all() as Array<Record<string, unknown>>;
    this.sitePresetsCache = rows.map((r) => ({
      id: String(r.id),
      domainPattern: String(r.domain_pattern),
      label: String(r.label),
      username: String(r.username ?? ''),
      password: String(r.password ?? ''),
      cookie: String(r.cookie ?? ''),
      headers: (() => {
        try {
          return JSON.parse(String(r.headers_json || '{}')) as Record<string, string>;
        } catch {
          return {};
        }
      })(),
      maxConnections: Number(r.max_connections ?? 0) || 0,
      speedLimitKbps: Number(r.speed_limit_kbps ?? 0) || 0,
      enabled: Boolean(r.enabled),
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    }));
    return this.sitePresetsCache.map((p) => ({ ...p, headers: { ...p.headers } }));
  }

  upsertSitePreset(preset: SitePreset): void {
    this.prepareCached(`
      INSERT INTO site_presets (id, domain_pattern, label, username, password, cookie, headers_json, max_connections, speed_limit_kbps, enabled, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        domain_pattern = excluded.domain_pattern,
        label = excluded.label,
        username = excluded.username,
        password = excluded.password,
        cookie = excluded.cookie,
        headers_json = excluded.headers_json,
        max_connections = excluded.max_connections,
        speed_limit_kbps = excluded.speed_limit_kbps,
        enabled = excluded.enabled,
        updated_at = excluded.updated_at
    `).run(
      preset.id,
      preset.domainPattern.trim().toLowerCase(),
      preset.label.trim() || preset.domainPattern.trim(),
      preset.username ?? '',
      preset.password ?? '',
      preset.cookie ?? '',
      JSON.stringify(preset.headers ?? {}),
      Math.max(0, Math.min(32, Math.floor(preset.maxConnections ?? 0))),
      Math.max(0, Math.floor(preset.speedLimitKbps ?? 0)),
      preset.enabled ? 1 : 0,
      preset.createdAt,
      preset.updatedAt,
    );
    this.sitePresetsCache = null;
  }

  deleteSitePreset(id: string): void {
    this.prepareCached('DELETE FROM site_presets WHERE id = ?').run(id);
    this.sitePresetsCache = null;
  }

  // --- Speed samples ---
  recordSpeedSample(downloadBps: number, uploadBps: number): void {
    const ts = Date.now();
    this.prepareCached('INSERT INTO speed_samples (timestamp, download_bps, upload_bps) VALUES (?, ?, ?)').run(ts, downloadBps, uploadBps);
    this.speedSampleWrites++;
    if (this.speedSampleWrites % 30 === 0) {
      // Prune older than last 180 samples periodically to keep DB tiny
      this.prepareCached(`
        DELETE FROM speed_samples WHERE id NOT IN (
          SELECT id FROM speed_samples ORDER BY timestamp DESC LIMIT 180
        )
      `).run();
    }
  }

  getSpeedSamples(limit = 60): SpeedSample[] {
    const rows = this.prepareCached('SELECT timestamp, download_bps, upload_bps FROM speed_samples ORDER BY timestamp DESC LIMIT ?').all(limit) as Array<Record<string, unknown>>;
    return rows.reverse().map((r) => ({
      timestamp: Number(r.timestamp),
      downloadBps: Number(r.download_bps),
      uploadBps: Number(r.upload_bps),
    }));
  }

  close(): void {
    this.db.close();
  }
}

export const db = new VektorDatabase();

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  ActivityLogEntry,
  ActivityLogLevel,
  ActivityLogSource,
  AnalyticsSummary,
  AppSettings,
  AutoRule,
  AutoRuleMatchType,
  ConversionJob,
  ConversionJobStatus,
  DownloadCategory,
  DownloadItem,
  DownloadSegment,
  DownloadStatus,
  FileConflictPolicy,
  FilePriority,
  HistoryEntry,
  LinkType,
  MediaConvertFormat,
  RssFeed,
  RssFeedItem,
  ScheduleRule,
  SitePreset,
  SpeedSample,
  TorrentFileItem,
  TorrentItem,
  TorrentStatus,
  TorrentTracker,
  TransferDailyStat,
  VideoPreset,
  YouTubeFormat,
} from '../src/shared/types';
import { formatDateKey, MAX_ETA_SECONDS } from '../src/shared/utils';
import {
  coerceSqliteNumber,
  openSafeSqliteDatabase,
  sanitizeDbEta,
  sanitizeDbNonNegInt,
} from './sqliteSafe';

export { coerceSqliteNumber, openSafeSqliteDatabase, sanitizeDbEta, sanitizeDbNonNegInt };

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
    uiScale: 'auto',
    proxy: {
      enabled: false,
      type: 'socks5',
      host: '',
      port: 1080,
      username: '',
      password: '',
      applyToDirect: true,
      applyToTorrents: true,
      applyToRss: true,
      bypassHosts: 'localhost,127.0.0.1,::1',
    },
  };
}

class VektorDatabase {
  private db!: DatabaseSync;
  private stmtCache = new Map<string, ReturnType<DatabaseSync['prepare']>>();
  private settingsCache: AppSettings | null = null;
  private schedulesCache: ScheduleRule[] | null = null;
  private sitePresetsCache: SitePreset[] | null = null;
  private autoRulesCache: AutoRule[] | null = null;
  private rssFeedsCache: RssFeed[] | null = null;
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
    const db = openSafeSqliteDatabase(DB_PATH);
    this.db = db;
    this.stmtCache.clear();
    try {
      db.exec('PRAGMA journal_mode = WAL;');
    } catch {
      try {
        db.exec('PRAGMA journal_mode = DELETE;');
      } catch {
        // Ignore journal_mode fallback errors
      }
    }
    db.exec('PRAGMA synchronous = NORMAL;');
    db.exec('PRAGMA busy_timeout = 5000;');
    db.exec('PRAGMA temp_store = MEMORY;');
    db.exec('PRAGMA cache_size = -8000;'); // Bounded 8 MB page cache for fast reads with low RAM footprint
    db.exec('PRAGMA foreign_keys = ON;');
    this.migrate();
    this.repairOversizedIntegers();
    this.seedDefaultsIfNeeded();
    return db;
  }

  private repairOversizedIntegers(): void {
    try {
      this.db.exec(`
        UPDATE torrents
        SET eta_seconds = NULL
        WHERE eta_seconds IS NOT NULL AND (eta_seconds < 0 OR eta_seconds > ${MAX_ETA_SECONDS});
        UPDATE downloads
        SET eta_seconds = NULL
        WHERE eta_seconds IS NOT NULL AND (eta_seconds < 0 OR eta_seconds > ${MAX_ETA_SECONDS});
        UPDATE conversion_jobs
        SET eta_seconds = NULL
        WHERE eta_seconds IS NOT NULL AND (eta_seconds < 0 OR eta_seconds > ${MAX_ETA_SECONDS});
        UPDATE torrents
        SET down_speed_bps = 0
        WHERE down_speed_bps < 0 OR down_speed_bps > 100000000000000;
        UPDATE torrents
        SET up_speed_bps = 0
        WHERE up_speed_bps < 0 OR up_speed_bps > 100000000000000;
        UPDATE downloads
        SET speed_bps = 0
        WHERE speed_bps < 0 OR speed_bps > 100000000000000;
      `);
    } catch {
      // Ignore cleanup errors on read-only edge cases
    }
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

      CREATE TABLE IF NOT EXISTS activity_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        level TEXT NOT NULL,
        source TEXT NOT NULL,
        message TEXT NOT NULL,
        detail TEXT,
        item_id TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_activity_logs_created ON activity_logs(created_at DESC);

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

      CREATE TABLE IF NOT EXISTS auto_rules (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        match_type TEXT NOT NULL,
        pattern TEXT NOT NULL,
        target_category TEXT,
        destination_dir TEXT,
        connections INTEGER NOT NULL DEFAULT 0,
        speed_limit_kbps INTEGER NOT NULL DEFAULT 0,
        priority INTEGER NOT NULL DEFAULT 0,
        auto_extract INTEGER NOT NULL DEFAULT 0,
        auto_convert_format TEXT,
        start_paused INTEGER NOT NULL DEFAULT 0,
        match_count INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS rss_feeds (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        url TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        poll_interval_minutes INTEGER NOT NULL DEFAULT 30,
        include_filter TEXT NOT NULL DEFAULT '',
        exclude_filter TEXT NOT NULL DEFAULT '',
        destination_dir TEXT,
        auto_download INTEGER NOT NULL DEFAULT 1,
        start_paused INTEGER NOT NULL DEFAULT 0,
        last_checked_at INTEGER,
        last_status TEXT NOT NULL DEFAULT 'Never checked',
        last_error TEXT,
        matched_count INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS rss_items (
        id TEXT PRIMARY KEY,
        feed_id TEXT NOT NULL,
        guid TEXT NOT NULL,
        title TEXT NOT NULL,
        url TEXT NOT NULL,
        published_at INTEGER,
        size_bytes INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'seen',
        matched_at INTEGER NOT NULL,
        FOREIGN KEY (feed_id) REFERENCES rss_feeds(id) ON DELETE CASCADE,
        UNIQUE(feed_id, guid)
      );

      CREATE TABLE IF NOT EXISTS conversion_jobs (
        id TEXT PRIMARY KEY,
        source_download_id TEXT,
        source_path TEXT NOT NULL,
        source_name TEXT NOT NULL,
        output_filename TEXT NOT NULL,
        output_path TEXT NOT NULL,
        format TEXT NOT NULL,
        bitrate_kbps INTEGER NOT NULL DEFAULT 192,
        video_preset TEXT NOT NULL DEFAULT 'original',
        status TEXT NOT NULL DEFAULT 'queued',
        progress_pct REAL NOT NULL DEFAULT 0,
        speed_multiplier REAL NOT NULL DEFAULT 0,
        eta_seconds INTEGER,
        stage_label TEXT,
        output_bytes INTEGER NOT NULL DEFAULT 0,
        error_message TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        completed_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS transfer_daily_stats (
        date TEXT PRIMARY KEY,
        download_bytes INTEGER NOT NULL DEFAULT 0,
        upload_bytes INTEGER NOT NULL DEFAULT 0,
        completed_count INTEGER NOT NULL DEFAULT 0,
        peak_down_bps INTEGER NOT NULL DEFAULT 0,
        peak_up_bps INTEGER NOT NULL DEFAULT 0
      );

      CREATE INDEX IF NOT EXISTS idx_downloads_status ON downloads(status);
      CREATE INDEX IF NOT EXISTS idx_segments_download ON download_segments(download_id);
      CREATE INDEX IF NOT EXISTS idx_history_completed ON history(completed_at DESC);
      CREATE INDEX IF NOT EXISTS idx_speed_samples_ts ON speed_samples(timestamp DESC);
      CREATE INDEX IF NOT EXISTS idx_rss_items_feed ON rss_items(feed_id, matched_at DESC);
      CREATE INDEX IF NOT EXISTS idx_conversion_jobs_status ON conversion_jobs(status, created_at ASC);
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
    if (!dlCols.has('youtube_subtitles')) {
      this.db.exec('ALTER TABLE downloads ADD COLUMN youtube_subtitles INTEGER NOT NULL DEFAULT 0;');
    }
    if (!dlCols.has('youtube_subtitle_lang')) {
      this.db.exec('ALTER TABLE downloads ADD COLUMN youtube_subtitle_lang TEXT;');
    }
    if (!dlCols.has('youtube_subtitle_format')) {
      this.db.exec('ALTER TABLE downloads ADD COLUMN youtube_subtitle_format TEXT;');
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
      totalBytes: sanitizeDbNonNegInt(row.total_bytes),
      downloadedBytes: sanitizeDbNonNegInt(row.downloaded_bytes),
      speedBps: sanitizeDbNonNegInt(row.speed_bps),
      etaSeconds: sanitizeDbEta(row.eta_seconds),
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
      youtubeSubtitles: Boolean(row.youtube_subtitles),
      youtubeSubtitleLang: row.youtube_subtitle_lang ? String(row.youtube_subtitle_lang) : null,
      youtubeSubtitleFormat: row.youtube_subtitle_format === 'vtt' ? 'vtt' : row.youtube_subtitle_format === 'srt' ? 'srt' : null,
    };
  }

  listDownloads(): DownloadItem[] {
    const rows = this.prepareCached('SELECT * FROM downloads ORDER BY queue_position ASC, created_at DESC').all() as Array<Record<string, unknown>>;
    if (rows.length === 0) return [];
    const segRows = this.prepareCached('SELECT * FROM download_segments ORDER BY download_id, segment_index').all() as Array<Record<string, unknown>>;
    const segMap = new Map<string, DownloadSegment[]>();
    for (const s of segRows) {
      const dlId = String(s.download_id);
      let list = segMap.get(dlId);
      if (!list) {
        list = [];
        segMap.set(dlId, list);
      }
      list.push({
        id: Number(s.id),
        downloadId: dlId,
        segmentIndex: Number(s.segment_index),
        startByte: Number(s.start_byte),
        endByte: Number(s.end_byte),
        downloadedBytes: Number(s.downloaded_bytes),
        status: String(s.status) as DownloadSegment['status'],
      });
    }
    return rows.map((r) => {
      const item = this.mapDownload(r);
      item.segments = segMap.get(item.id) ?? [];
      return item;
    });
  }

  listDownloadQueueMeta(): Array<{
    id: string;
    status: DownloadStatus;
    scheduledAt: number | null;
    priority: number;
    queuePosition: number;
  }> {
    const rows = this.prepareCached(
      'SELECT id, status, scheduled_at, priority, queue_position FROM downloads WHERE status IN (\'scheduled\', \'queued\') ORDER BY priority ASC, queue_position ASC',
    ).all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      status: String(r.status) as DownloadStatus,
      scheduledAt: r.scheduled_at === null ? null : Number(r.scheduled_at),
      priority: Number(r.priority),
      queuePosition: Number(r.queue_position),
    }));
  }

  getTotalTorrentUploadedBytes(): number {
    const row = this.prepareCached('SELECT COALESCE(SUM(uploaded_bytes), 0) as total FROM torrents').get() as { total?: number } | undefined;
    return sanitizeDbNonNegInt(row?.total ?? 0);
  }

  getExtensionStatusCounts(): {
    activeDownloads: number;
    activeTorrents: number;
    seedingTorrents: number;
    activeConversions: number;
    enabledRules: number;
    enabledRssFeeds: number;
  } {
    const dl = this.prepareCached(
      "SELECT COUNT(*) as c FROM downloads WHERE status IN ('downloading', 'connecting', 'verifying')",
    ).get() as { c?: number } | undefined;
    const torActive = this.prepareCached(
      "SELECT COUNT(*) as c FROM torrents WHERE status IN ('downloading', 'metadata', 'checking')",
    ).get() as { c?: number } | undefined;
    const torSeed = this.prepareCached(
      "SELECT COUNT(*) as c FROM torrents WHERE status = 'seeding'",
    ).get() as { c?: number } | undefined;
    const conv = this.prepareCached(
      "SELECT COUNT(*) as c FROM conversion_jobs WHERE status IN ('converting', 'queued')",
    ).get() as { c?: number } | undefined;
    const rules = this.prepareCached(
      'SELECT COUNT(*) as c FROM auto_rules WHERE enabled = 1',
    ).get() as { c?: number } | undefined;
    const feeds = this.prepareCached(
      'SELECT COUNT(*) as c FROM rss_feeds WHERE enabled = 1',
    ).get() as { c?: number } | undefined;
    return {
      activeDownloads: Number(dl?.c ?? 0),
      activeTorrents: Number(torActive?.c ?? 0),
      seedingTorrents: Number(torSeed?.c ?? 0),
      activeConversions: Number(conv?.c ?? 0),
      enabledRules: Number(rules?.c ?? 0),
      enabledRssFeeds: Number(feeds?.c ?? 0),
    };
  }

  getDownload(id: string): DownloadItem | null {
    const row = this.prepareCached('SELECT * FROM downloads WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!row) return null;
    const item = this.mapDownload(row);
    item.segments = this.getSegments(id);
    return item;
  }

  findDownloadByUrl(url: string): DownloadItem | null {
    const row = this.prepareCached('SELECT * FROM downloads WHERE url = ? ORDER BY created_at DESC LIMIT 1').get(url) as Record<string, unknown> | undefined;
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
        youtube_format, youtube_quality, youtube_subtitles, youtube_subtitle_lang, youtube_subtitle_format
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      item.id, item.url, item.filename, item.category, item.protocol, item.destinationDir,
      sanitizeDbNonNegInt(item.totalBytes),
      sanitizeDbNonNegInt(item.downloadedBytes),
      sanitizeDbNonNegInt(item.speedBps),
      sanitizeDbEta(item.etaSeconds),
      item.status,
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
      item.youtubeSubtitles ? 1 : 0,
      item.youtubeSubtitleLang ?? null,
      item.youtubeSubtitleFormat ?? null,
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
      youtubeSubtitles: 'youtube_subtitles',
      youtubeSubtitleLang: 'youtube_subtitle_lang',
      youtubeSubtitleFormat: 'youtube_subtitle_format',
    };

    for (const [key, col] of Object.entries(map)) {
      if (key in patch) {
        fields.push(`${col} = ?`);
        const raw = (patch as Record<string, unknown>)[key];
        if (typeof raw === 'boolean') values.push(raw ? 1 : 0);
        else if (key === 'etaSeconds') values.push(sanitizeDbEta(raw));
        else if (key === 'totalBytes' || key === 'downloadedBytes' || key === 'speedBps') {
          values.push(sanitizeDbNonNegInt(raw));
        } else values.push((raw as string | number | null) ?? null);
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

    this.prepareCached(`UPDATE downloads SET ${fields.join(', ')} WHERE id = ?`).run(...values);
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
    this.prepareCached('DELETE FROM downloads WHERE id = ?').run(id);
  }

  // --- Segments ---
  getSegments(downloadId: string): DownloadSegment[] {
    const rows = this.prepareCached('SELECT * FROM download_segments WHERE download_id = ? ORDER BY segment_index').all(downloadId) as Array<Record<string, unknown>>;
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
      totalBytes: sanitizeDbNonNegInt(row.total_bytes),
      downloadedBytes: sanitizeDbNonNegInt(row.downloaded_bytes),
      uploadedBytes: sanitizeDbNonNegInt(row.uploaded_bytes),
      downSpeedBps: sanitizeDbNonNegInt(row.down_speed_bps),
      upSpeedBps: sanitizeDbNonNegInt(row.up_speed_bps),
      ratio: Number(row.ratio),
      seeds: Number(row.seeds),
      peers: Number(row.peers),
      availability: Number(row.availability),
      etaSeconds: sanitizeDbEta(row.eta_seconds),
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
        sanitizeDbNonNegInt(item.totalBytes),
        sanitizeDbNonNegInt(item.downloadedBytes),
        sanitizeDbNonNegInt(item.uploadedBytes),
        sanitizeDbNonNegInt(item.downSpeedBps),
        sanitizeDbNonNegInt(item.upSpeedBps),
        item.ratio, item.seeds, item.peers, item.availability,
        sanitizeDbEta(item.etaSeconds),
        item.status, item.trackerStatus,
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
        else if (k === 'etaSeconds') values.push(sanitizeDbEta(raw));
        else if (
          k === 'downloadedBytes' ||
          k === 'uploadedBytes' ||
          k === 'downSpeedBps' ||
          k === 'upSpeedBps'
        ) {
          values.push(sanitizeDbNonNegInt(raw));
        } else values.push((raw as string | number | null) ?? null);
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
    this.prepareCached(`UPDATE torrents SET ${fields.join(', ')} WHERE id = ?`).run(...values);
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
    this.prepareCached(`
      UPDATE torrent_files SET priority = ? WHERE torrent_id = ? AND file_index = ?
    `).run(priority, torrentId, fileIndex);
  }

  updateTorrentTracker(torrentId: string, url: string, patch: Partial<TorrentTracker>): void {
    this.prepareCached(`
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
    this.prepareCached(`
      INSERT OR IGNORE INTO torrent_trackers (torrent_id, url, tier, status, peers, seeds, leechers, last_announce, message)
      VALUES (?, ?, 0, 'idle', 0, 0, 0, NULL, 'Added by user')
    `).run(torrentId, url.trim());
  }

  deleteTorrent(id: string): void {
    this.prepareCached('DELETE FROM torrents WHERE id = ?').run(id);
  }

  // --- History ---
  listHistory(limit = 200): HistoryEntry[] {
    const rows = this.prepareCached('SELECT * FROM history ORDER BY completed_at DESC LIMIT ?').all(limit) as Array<Record<string, unknown>>;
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
    this.prepareCached(`
      INSERT INTO history (id, item_id, engine, name, url_or_hash, category, size_bytes, status, destination, checksum, completed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      entry.id, entry.itemId, entry.engine, entry.name, entry.urlOrHash,
      entry.category, entry.sizeBytes, entry.status, entry.destination,
      entry.checksum, entry.completedAt,
    );
  }

  deleteHistoryEntry(id: string): void {
    this.prepareCached('DELETE FROM history WHERE id = ?').run(id);
  }

  clearHistory(): void {
    this.prepareCached('DELETE FROM history').run();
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

  // --- Smart Auto-Rules ---
  listAutoRules(): AutoRule[] {
    if (this.autoRulesCache) {
      return this.autoRulesCache.map((r) => ({ ...r }));
    }
    const rows = this.prepareCached('SELECT * FROM auto_rules ORDER BY created_at ASC').all() as Array<Record<string, unknown>>;
    this.autoRulesCache = rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      enabled: Boolean(r.enabled),
      matchType: String(r.match_type) as AutoRuleMatchType,
      pattern: String(r.pattern),
      targetCategory: r.target_category ? (String(r.target_category) as DownloadCategory) : null,
      destinationDir: r.destination_dir ? String(r.destination_dir) : null,
      connections: Number(r.connections ?? 0),
      speedLimitKbps: Number(r.speed_limit_kbps ?? 0),
      priority: Number(r.priority ?? 0),
      autoExtract: Boolean(r.auto_extract),
      autoConvertFormat: r.auto_convert_format ? (String(r.auto_convert_format) as MediaConvertFormat) : null,
      startPaused: Boolean(r.start_paused),
      matchCount: Number(r.match_count ?? 0),
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    }));
    return this.autoRulesCache.map((r) => ({ ...r }));
  }

  upsertAutoRule(rule: AutoRule): void {
    this.prepareCached(`
      INSERT INTO auto_rules (
        id, name, enabled, match_type, pattern, target_category, destination_dir,
        connections, speed_limit_kbps, priority, auto_extract, auto_convert_format,
        start_paused, match_count, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        enabled = excluded.enabled,
        match_type = excluded.match_type,
        pattern = excluded.pattern,
        target_category = excluded.target_category,
        destination_dir = excluded.destination_dir,
        connections = excluded.connections,
        speed_limit_kbps = excluded.speed_limit_kbps,
        priority = excluded.priority,
        auto_extract = excluded.auto_extract,
        auto_convert_format = excluded.auto_convert_format,
        start_paused = excluded.start_paused,
        updated_at = excluded.updated_at
    `).run(
      rule.id,
      rule.name.trim(),
      rule.enabled ? 1 : 0,
      rule.matchType,
      rule.pattern.trim(),
      rule.targetCategory ?? null,
      rule.destinationDir?.trim() || null,
      Math.max(0, Math.min(16, Math.floor(rule.connections ?? 0))),
      Math.max(0, Math.floor(rule.speedLimitKbps ?? 0)),
      Math.max(0, Math.min(10, Math.floor(rule.priority ?? 0))),
      rule.autoExtract ? 1 : 0,
      rule.autoConvertFormat ?? null,
      rule.startPaused ? 1 : 0,
      Math.max(0, Math.floor(rule.matchCount ?? 0)),
      rule.createdAt,
      rule.updatedAt,
    );
    this.autoRulesCache = null;
  }

  incrementAutoRuleMatch(id: string): void {
    this.prepareCached('UPDATE auto_rules SET match_count = match_count + 1, updated_at = ? WHERE id = ?').run(Date.now(), id);
    this.autoRulesCache = null;
  }

  deleteAutoRule(id: string): void {
    this.prepareCached('DELETE FROM auto_rules WHERE id = ?').run(id);
    this.autoRulesCache = null;
  }

  // --- RSS Feeds ---
  listRssFeeds(): RssFeed[] {
    if (this.rssFeedsCache) {
      return this.rssFeedsCache.map((f) => ({ ...f }));
    }
    const rows = this.prepareCached('SELECT * FROM rss_feeds ORDER BY created_at DESC').all() as Array<Record<string, unknown>>;
    this.rssFeedsCache = rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      url: String(r.url),
      enabled: Boolean(r.enabled),
      pollIntervalMinutes: Number(r.poll_interval_minutes ?? 30),
      includeFilter: String(r.include_filter ?? ''),
      excludeFilter: String(r.exclude_filter ?? ''),
      destinationDir: r.destination_dir ? String(r.destination_dir) : null,
      autoDownload: Boolean(r.auto_download),
      startPaused: Boolean(r.start_paused),
      lastCheckedAt: r.last_checked_at === null ? null : Number(r.last_checked_at),
      lastStatus: String(r.last_status ?? 'Never checked'),
      lastError: r.last_error ? String(r.last_error) : null,
      matchedCount: Number(r.matched_count ?? 0),
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
    }));
    return this.rssFeedsCache.map((f) => ({ ...f }));
  }

  upsertRssFeed(feed: RssFeed): void {
    this.prepareCached(`
      INSERT INTO rss_feeds (
        id, name, url, enabled, poll_interval_minutes, include_filter, exclude_filter,
        destination_dir, auto_download, start_paused, last_checked_at, last_status,
        last_error, matched_count, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        url = excluded.url,
        enabled = excluded.enabled,
        poll_interval_minutes = excluded.poll_interval_minutes,
        include_filter = excluded.include_filter,
        exclude_filter = excluded.exclude_filter,
        destination_dir = excluded.destination_dir,
        auto_download = excluded.auto_download,
        start_paused = excluded.start_paused,
        updated_at = excluded.updated_at
    `).run(
      feed.id,
      feed.name.trim(),
      feed.url.trim(),
      feed.enabled ? 1 : 0,
      Math.max(5, Math.min(1440, Math.floor(feed.pollIntervalMinutes ?? 30))),
      feed.includeFilter ?? '',
      feed.excludeFilter ?? '',
      feed.destinationDir?.trim() || null,
      feed.autoDownload ? 1 : 0,
      feed.startPaused ? 1 : 0,
      feed.lastCheckedAt ?? null,
      feed.lastStatus ?? 'Never checked',
      feed.lastError ?? null,
      Math.max(0, Math.floor(feed.matchedCount ?? 0)),
      feed.createdAt,
      feed.updatedAt,
    );
    this.rssFeedsCache = null;
  }

  updateRssFeedStatus(id: string, status: string, error: string | null, addedMatches = 0): void {
    this.prepareCached(`
      UPDATE rss_feeds
      SET last_checked_at = ?, last_status = ?, last_error = ?, matched_count = matched_count + ?, updated_at = ?
      WHERE id = ?
    `).run(Date.now(), status, error, addedMatches, Date.now(), id);
    this.rssFeedsCache = null;
  }

  deleteRssFeed(id: string): void {
    this.prepareCached('DELETE FROM rss_feeds WHERE id = ?').run(id);
    this.rssFeedsCache = null;
  }

  hasRssItem(feedId: string, guid: string): boolean {
    const row = this.prepareCached('SELECT 1 as ok FROM rss_items WHERE feed_id = ? AND guid = ? LIMIT 1').get(feedId, guid) as { ok?: number } | undefined;
    return Boolean(row?.ok);
  }

  insertRssItem(item: RssFeedItem): void {
    this.prepareCached(`
      INSERT OR IGNORE INTO rss_items (id, feed_id, guid, title, url, published_at, size_bytes, status, matched_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      item.id, item.feedId, item.guid, item.title, item.url,
      item.publishedAt ?? null, Math.max(0, Math.floor(item.sizeBytes ?? 0)),
      item.status, item.matchedAt,
    );
  }

  listRssItems(feedId: string, limit = 100): RssFeedItem[] {
    const rows = this.prepareCached(
      'SELECT * FROM rss_items WHERE feed_id = ? ORDER BY matched_at DESC LIMIT ?',
    ).all(feedId, limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      feedId: String(r.feed_id),
      guid: String(r.guid),
      title: String(r.title),
      url: String(r.url),
      publishedAt: r.published_at === null ? null : Number(r.published_at),
      sizeBytes: Number(r.size_bytes ?? 0),
      status: String(r.status) as RssFeedItem['status'],
      matchedAt: Number(r.matched_at),
    }));
  }

  // --- Media Conversion Queue ---
  listConversionJobs(limit = 100): ConversionJob[] {
    const rows = this.prepareCached(
      'SELECT * FROM conversion_jobs ORDER BY created_at DESC LIMIT ?',
    ).all(limit) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r.id),
      sourceDownloadId: r.source_download_id ? String(r.source_download_id) : null,
      sourcePath: String(r.source_path),
      sourceName: String(r.source_name),
      outputFilename: String(r.output_filename),
      outputPath: String(r.output_path),
      format: String(r.format) as MediaConvertFormat,
      bitrateKbps: Number(r.bitrate_kbps ?? 192),
      videoPreset: String(r.video_preset ?? 'original') as VideoPreset,
      status: String(r.status) as ConversionJobStatus,
      progressPct: Number(r.progress_pct ?? 0),
      speedMultiplier: Number(r.speed_multiplier ?? 0),
      etaSeconds: sanitizeDbEta(r.eta_seconds),
      stageLabel: r.stage_label ? String(r.stage_label) : null,
      outputBytes: sanitizeDbNonNegInt(r.output_bytes ?? 0),
      errorMessage: r.error_message ? String(r.error_message) : null,
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
      completedAt: r.completed_at === null ? null : Number(r.completed_at),
    }));
  }

  getConversionJob(id: string): ConversionJob | null {
    const r = this.prepareCached('SELECT * FROM conversion_jobs WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      sourceDownloadId: r.source_download_id ? String(r.source_download_id) : null,
      sourcePath: String(r.source_path),
      sourceName: String(r.source_name),
      outputFilename: String(r.output_filename),
      outputPath: String(r.output_path),
      format: String(r.format) as MediaConvertFormat,
      bitrateKbps: Number(r.bitrate_kbps ?? 192),
      videoPreset: String(r.video_preset ?? 'original') as VideoPreset,
      status: String(r.status) as ConversionJobStatus,
      progressPct: Number(r.progress_pct ?? 0),
      speedMultiplier: Number(r.speed_multiplier ?? 0),
      etaSeconds: sanitizeDbEta(r.eta_seconds),
      stageLabel: r.stage_label ? String(r.stage_label) : null,
      outputBytes: sanitizeDbNonNegInt(r.output_bytes ?? 0),
      errorMessage: r.error_message ? String(r.error_message) : null,
      createdAt: Number(r.created_at),
      updatedAt: Number(r.updated_at),
      completedAt: r.completed_at === null ? null : Number(r.completed_at),
    };
  }

  insertConversionJob(job: ConversionJob): void {
    this.prepareCached(`
      INSERT INTO conversion_jobs (
        id, source_download_id, source_path, source_name, output_filename, output_path,
        format, bitrate_kbps, video_preset, status, progress_pct, speed_multiplier,
        eta_seconds, stage_label, output_bytes, error_message, created_at, updated_at, completed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      job.id, job.sourceDownloadId ?? null, job.sourcePath, job.sourceName, job.outputFilename, job.outputPath,
      job.format, job.bitrateKbps, job.videoPreset, job.status, job.progressPct, job.speedMultiplier,
      sanitizeDbEta(job.etaSeconds), job.stageLabel ?? null, sanitizeDbNonNegInt(job.outputBytes), job.errorMessage ?? null,
      job.createdAt, job.updatedAt, job.completedAt ?? null,
    );
  }

  updateConversionJob(id: string, patch: Partial<ConversionJob>): void {
    const fields: string[] = [];
    const values: Array<string | number | null> = [];
    const map: Record<string, string> = {
      status: 'status',
      progressPct: 'progress_pct',
      speedMultiplier: 'speed_multiplier',
      etaSeconds: 'eta_seconds',
      stageLabel: 'stage_label',
      outputBytes: 'output_bytes',
      errorMessage: 'error_message',
      completedAt: 'completed_at',
    };
    for (const [k, col] of Object.entries(map)) {
      if (k in patch) {
        fields.push(`${col} = ?`);
        const raw = (patch as Record<string, unknown>)[k];
        if (k === 'etaSeconds') values.push(sanitizeDbEta(raw));
        else if (k === 'outputBytes') values.push(sanitizeDbNonNegInt(raw));
        else values.push((raw as string | number | null) ?? null);
      }
    }
    fields.push('updated_at = ?');
    values.push(Date.now());
    values.push(id);
    this.prepareCached(`UPDATE conversion_jobs SET ${fields.join(', ')} WHERE id = ?`).run(...values);
  }

  deleteConversionJob(id: string): void {
    this.prepareCached('DELETE FROM conversion_jobs WHERE id = ?').run(id);
  }

  clearCompletedConversionJobs(): void {
    this.prepareCached("DELETE FROM conversion_jobs WHERE status IN ('completed', 'failed', 'cancelled')").run();
  }

  // --- Bandwidth & Transfer Analytics ---
  recordDailyTransfer(opts: {
    downloadBytes?: number;
    uploadBytes?: number;
    completedCount?: number;
    peakDownBps?: number;
    peakUpBps?: number;
  }): void {
    const date = formatDateKey(Date.now());
    this.prepareCached(`
      INSERT INTO transfer_daily_stats (date, download_bytes, upload_bytes, completed_count, peak_down_bps, peak_up_bps)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(date) DO UPDATE SET
        download_bytes = download_bytes + excluded.download_bytes,
        upload_bytes = upload_bytes + excluded.upload_bytes,
        completed_count = completed_count + excluded.completed_count,
        peak_down_bps = MAX(peak_down_bps, excluded.peak_down_bps),
        peak_up_bps = MAX(peak_up_bps, excluded.peak_up_bps)
    `).run(
      date,
      Math.max(0, Math.floor(opts.downloadBytes ?? 0)),
      Math.max(0, Math.floor(opts.uploadBytes ?? 0)),
      Math.max(0, Math.floor(opts.completedCount ?? 0)),
      Math.max(0, Math.floor(opts.peakDownBps ?? 0)),
      Math.max(0, Math.floor(opts.peakUpBps ?? 0)),
    );
  }

  getAnalyticsSummary(days = 30): AnalyticsSummary {
    const rows = this.prepareCached(
      'SELECT * FROM transfer_daily_stats ORDER BY date DESC LIMIT ?',
    ).all(days) as Array<Record<string, unknown>>;
    const daily: TransferDailyStat[] = rows.reverse().map((r) => ({
      date: String(r.date),
      dateKey: String(r.date),
      downloadBytes: Number(r.download_bytes ?? 0),
      uploadBytes: Number(r.upload_bytes ?? 0),
      completedCount: Number(r.completed_count ?? 0),
      peakDownBps: Number(r.peak_down_bps ?? 0),
      peakUpBps: Number(r.peak_up_bps ?? 0),
    }));

    const catRows = this.prepareCached(
      "SELECT category, COUNT(*) as cnt, COALESCE(SUM(size_bytes), 0) as bytes FROM history WHERE status = 'completed' GROUP BY category ORDER BY bytes DESC",
    ).all() as Array<{ category: string; cnt: number; bytes: number }>;

    const engRows = this.prepareCached(
      "SELECT engine, COUNT(*) as cnt, COALESCE(SUM(size_bytes), 0) as bytes FROM history WHERE status = 'completed' GROUP BY engine ORDER BY bytes DESC",
    ).all() as Array<{ engine: string; cnt: number; bytes: number }>;

    const protoRows = this.prepareCached(
      "SELECT protocol, COUNT(*) as cnt, COALESCE(SUM(downloaded_bytes), 0) as bytes FROM downloads GROUP BY protocol ORDER BY bytes DESC",
    ).all() as Array<{ protocol: string; cnt: number; bytes: number }>;

    const totals = this.prepareCached(`
      SELECT
        COALESCE(SUM(download_bytes), 0) as dl,
        COALESCE(SUM(upload_bytes), 0) as ul,
        COALESCE(SUM(completed_count), 0) as cnt,
        COALESCE(MAX(peak_down_bps), 0) as pdown,
        COALESCE(MAX(peak_up_bps), 0) as pup
      FROM transfer_daily_stats
    `).get() as { dl: number; ul: number; cnt: number; pdown: number; pup: number };

    // Fall back to history totals when daily table is newly created
    const histTotalBytes = catRows.reduce((s, r) => s + Number(r.bytes ?? 0), 0);
    const histTotalCount = catRows.reduce((s, r) => s + Number(r.cnt ?? 0), 0);
    const totalDownloadBytes = Math.max(Number(totals.dl ?? 0), histTotalBytes);
    const totalUploadBytes = Number(totals.ul ?? 0);
    const totalCompletedCount = Math.max(Number(totals.cnt ?? 0), histTotalCount);

    return {
      daily,
      totalDownloadBytes,
      totalDownloadedBytes: totalDownloadBytes,
      totalUploadBytes,
      totalUploadedBytes: totalUploadBytes,
      totalCompletedCount,
      totalCompleted: totalCompletedCount,
      peakDownBps: Number(totals.pdown ?? 0),
      peakUpBps: Number(totals.pup ?? 0),
      byCategory: catRows.map((r) => ({ category: String(r.category), count: Number(r.cnt), bytes: Number(r.bytes) })),
      byProtocol: protoRows.map((r) => ({ protocol: String(r.protocol), count: Number(r.cnt), bytes: Number(r.bytes) })),
      byEngine: engRows.map((r) => ({ engine: String(r.engine), count: Number(r.cnt), bytes: Number(r.bytes) })),
    };
  }

  addActivityLog(entry: {
    level: ActivityLogLevel;
    source: ActivityLogSource;
    message: string;
    detail?: string | null;
    itemId?: string | null;
  }): ActivityLogEntry {
    const createdAt = Date.now();
    const res = this.prepareCached(`
      INSERT INTO activity_logs (level, source, message, detail, item_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      entry.level,
      entry.source,
      entry.message.slice(0, 500),
      entry.detail ? entry.detail.slice(0, 2000) : null,
      entry.itemId ?? null,
      createdAt,
    );
    // Keep table lean: retain only newest 500 entries
    this.prepareCached(`
      DELETE FROM activity_logs
      WHERE id NOT IN (SELECT id FROM activity_logs ORDER BY id DESC LIMIT 500)
    `).run();
    return {
      id: Number(res.lastInsertRowid),
      level: entry.level,
      source: entry.source,
      message: entry.message.slice(0, 500),
      detail: entry.detail ? entry.detail.slice(0, 2000) : null,
      itemId: entry.itemId ?? null,
      createdAt,
    };
  }

  listActivityLogs(opts?: {
    level?: ActivityLogLevel;
    source?: ActivityLogSource;
    q?: string;
    limit?: number;
  }): ActivityLogEntry[] {
    const conditions: string[] = [];
    const params: Array<string | number> = [];
    if (opts?.level) {
      conditions.push('level = ?');
      params.push(opts.level);
    }
    if (opts?.source) {
      conditions.push('source = ?');
      params.push(opts.source);
    }
    if (opts?.q && opts.q.trim()) {
      const like = `%${opts.q.trim().toLowerCase()}%`;
      conditions.push('(LOWER(message) LIKE ? OR LOWER(COALESCE(detail, \'\')) LIKE ?)');
      params.push(like, like);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit = Math.max(1, Math.min(500, opts?.limit ?? 200));
    params.push(limit);
    const rows = this.db
      .prepare(`SELECT * FROM activity_logs ${where} ORDER BY id DESC LIMIT ?`)
      .all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: Number(r.id),
      level: String(r.level) as ActivityLogLevel,
      source: String(r.source) as ActivityLogSource,
      message: String(r.message),
      detail: r.detail ? String(r.detail) : null,
      itemId: r.item_id ? String(r.item_id) : null,
      createdAt: Number(r.created_at),
    }));
  }

  clearActivityLogs(): void {
    this.prepareCached('DELETE FROM activity_logs').run();
  }

  close(): void {
    this.db.close();
  }
}

export const db = new VektorDatabase();

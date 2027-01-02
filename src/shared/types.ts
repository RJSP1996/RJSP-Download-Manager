export type LinkType = 'http' | 'https' | 'ftp' | 'ftps' | 'magnet' | 'torrent' | 'youtube' | 'internal-test' | 'unknown';

export type YouTubeFormat = 'mp4' | 'mp3';

export type MediaConvertFormat = 'mp4' | 'mp3' | 'wav' | 'webm' | 'm4a' | 'flac';

export type QueueCompleteAction = 'none' | 'shutdown' | 'sleep' | 'script';

export type DownloadCategory =
  | 'Documents'
  | 'Compressed'
  | 'Videos'
  | 'Audio'
  | 'Programs'
  | 'Images'
  | 'Torrents'
  | 'Other';

export type DownloadStatus =
  | 'queued'
  | 'connecting'
  | 'downloading'
  | 'paused'
  | 'verifying'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'scheduled';

export type TorrentStatus =
  | 'metadata'
  | 'downloading'
  | 'seeding'
  | 'paused'
  | 'checking'
  | 'error'
  | 'queued'
  | 'completed';

export type NavSection =
  | 'dashboard'
  | 'all'
  | 'downloading'
  | 'completed'
  | 'paused'
  | 'failed'
  | 'torrents'
  | 'seeding'
  | 'queue'
  | 'scheduled'
  | 'rules'
  | 'rss'
  | 'converter'
  | 'analytics'
  | 'categories'
  | 'history'
  | 'logs'
  | 'settings';

export type ThemeMode = 'charcoal' | 'amoled' | 'light';

export type AccentPreset = 'sky' | 'emerald' | 'violet' | 'amber' | 'rose';

export type LayoutDensity = 'comfortable' | 'compact';

export type UiScalePreference = 'auto' | 'compact' | 'balanced' | 'standard' | 'large';

export type FileConflictPolicy = 'auto-rename' | 'overwrite' | 'skip';

export interface DownloadSegment {
  id: number;
  downloadId: string;
  segmentIndex: number;
  startByte: number;
  endByte: number;
  downloadedBytes: number;
  status: 'pending' | 'active' | 'paused' | 'completed' | 'failed';
}

export interface DownloadItem {
  id: string;
  url: string;
  filename: string;
  category: DownloadCategory;
  protocol: LinkType;
  destinationDir: string;
  totalBytes: number;
  downloadedBytes: number;
  speedBps: number;
  etaSeconds: number | null;
  status: DownloadStatus;
  connections: number;
  activeConnections: number;
  supportsResume: boolean;
  priority: number;
  queuePosition: number;
  retries: number;
  maxRetries: number;
  nextRetryAt?: number | null;
  checksumExpected: string | null;
  checksumActual: string | null;
  checksumVerified: boolean | null;
  errorMessage: string | null;
  mimeType: string | null;
  createdAt: number;
  updatedAt: number;
  completedAt: number | null;
  scheduledAt: number | null;
  speedLimitKbps?: number;
  customHeaders?: Record<string, string> | null;
  mirrorUrls?: string[];
  conflictPolicy?: FileConflictPolicy | null;
  youtubeFormat?: YouTubeFormat | null;
  youtubeQuality?: string | null;
  youtubeSubtitles?: boolean;
  youtubeSubtitleLang?: string | null;
  youtubeSubtitleFormat?: 'srt' | 'vtt' | null;
  stageLabel?: string | null;
  segments?: DownloadSegment[];
}

export type FilePriority = 'skip' | 'low' | 'normal' | 'high';

export interface TorrentFileItem {
  id: number;
  torrentId: string;
  fileIndex: number;
  path: string;
  sizeBytes: number;
  downloadedBytes: number;
  priority: FilePriority;
}

export interface TorrentTracker {
  url: string;
  tier: number;
  status: 'working' | 'updating' | 'idle' | 'error';
  peers: number;
  seeds: number;
  leechers: number;
  lastAnnounce: number | null;
  message: string;
}

export interface TorrentPeer {
  address: string;
  port: number;
  client: string;
  progress: number;
  downSpeedBps: number;
  upSpeedBps: number;
  flags: string;
  source?: string;
}

export type TorrentHealthLabel = 'healthy' | 'fair' | 'weak' | 'stalled' | 'error';

export interface TorrentHealthSummary {
  score: number;
  label: TorrentHealthLabel;
  reason: string;
  workingTrackers: number;
  errorTrackers: number;
}

export interface TorrentItem {
  id: string;
  infoHash: string;
  name: string;
  magnetUri: string | null;
  sourceType: 'magnet' | 'torrent-file' | 'torrent-url';
  savePath: string;
  totalBytes: number;
  downloadedBytes: number;
  uploadedBytes: number;
  downSpeedBps: number;
  upSpeedBps: number;
  ratio: number;
  seeds: number;
  peers: number;
  availability: number;
  etaSeconds: number | null;
  status: TorrentStatus;
  trackerStatus: string;
  sequential: boolean;
  ratioLimit: number;
  seedTimeLimitMinutes: number;
  downLimitKbps?: number;
  upLimitKbps?: number;
  queuePosition?: number;
  webSeeds?: string[];
  pieceLength: number;
  pieceCount: number;
  piecesHex: string;
  errorMessage: string | null;
  createdAt: number;
  updatedAt: number;
  completedAt: number | null;
  files: TorrentFileItem[];
  trackers: TorrentTracker[];
  peerList: TorrentPeer[];
  speedHistory: SpeedSample[];
  hasTorrentFile?: boolean;
}

export interface SitePreset {
  id: string;
  domainPattern: string;
  label: string;
  username: string;
  password: string;
  cookie: string;
  headers: Record<string, string>;
  maxConnections?: number;
  speedLimitKbps?: number;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface SpeedSample {
  timestamp: number;
  downloadBps: number;
  uploadBps: number;
}

export interface HistoryEntry {
  id: string;
  itemId: string;
  engine: 'direct' | 'torrent';
  name: string;
  urlOrHash: string;
  category: DownloadCategory;
  sizeBytes: number;
  status: string;
  destination: string;
  checksum: string | null;
  completedAt: number;
}

export type ActivityLogLevel = 'info' | 'success' | 'warning' | 'error';

export type ActivityLogSource =
  | 'direct'
  | 'torrent'
  | 'scheduler'
  | 'checksum'
  | 'rss'
  | 'converter'
  | 'system';

export interface ActivityLogEntry {
  id: number;
  level: ActivityLogLevel;
  source: ActivityLogSource;
  message: string;
  detail: string | null;
  itemId: string | null;
  createdAt: number;
}

export interface ScheduleRule {
  id: string;
  name: string;
  enabled: boolean;
  type: 'bandwidth' | 'queue-window';
  startTime: string; // HH:mm
  endTime: string;   // HH:mm
  days: number[];    // 0-6 (Sun-Sat)
  maxDownloadKbps: number;
  maxUploadKbps: number;
  action: 'limit' | 'pause-all' | 'resume-all';
}

export type ProxyType = 'http' | 'https' | 'socks5';

export interface ProxySettings {
  enabled: boolean;
  type: ProxyType;
  host: string;
  port: number;
  username: string;
  password: string;
  applyToDirect: boolean;
  applyToTorrents: boolean;
  applyToRss: boolean;
  bypassHosts: string;
}

export type AutoRuleMatchType = 'domain' | 'extension' | 'regex' | 'keyword' | 'contains';

export interface AutoRule {
  id: string;
  name: string;
  enabled: boolean;
  matchType: AutoRuleMatchType;
  pattern: string;
  targetCategory: DownloadCategory | null;
  destinationDir: string | null;
  connections: number; // 0 = inherit default
  speedLimitKbps: number; // 0 = inherit default
  priority: number; // 1-10, 0 = inherit
  autoExtract: boolean;
  autoConvertFormat: MediaConvertFormat | null;
  startPaused: boolean;
  matchCount: number;
  sortOrder?: number;
  createdAt: number;
  updatedAt: number;
}

export interface RssFeed {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  pollIntervalMinutes: number;
  includeFilter: string;
  excludeFilter: string;
  destinationDir: string | null;
  autoDownload: boolean;
  startPaused: boolean;
  lastCheckedAt: number | null;
  lastStatus: string;
  lastError: string | null;
  matchedCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface RssFeedItem {
  id: string;
  feedId: string;
  guid: string;
  title: string;
  url: string;
  publishedAt: number | null;
  sizeBytes: number;
  status: 'seen' | 'queued' | 'skipped' | 'failed';
  matchedAt: number;
}

export type VideoPreset = 'original' | '1080p' | '720p' | '480p';

export type ConversionJobStatus = 'queued' | 'converting' | 'completed' | 'failed' | 'cancelled';

export interface ConversionJob {
  id: string;
  sourceDownloadId: string | null;
  sourcePath: string;
  sourceName: string;
  outputFilename: string;
  outputPath: string;
  format: MediaConvertFormat;
  bitrateKbps: number;
  videoPreset: VideoPreset;
  status: ConversionJobStatus;
  progressPct: number;
  speedMultiplier: number;
  etaSeconds: number | null;
  stageLabel: string | null;
  outputBytes: number;
  errorMessage: string | null;
  createdAt: number;
  updatedAt: number;
  completedAt: number | null;
}

export interface TransferDailyStat {
  date: string; // YYYY-MM-DD
  dateKey?: string;
  downloadBytes: number;
  uploadBytes: number;
  completedCount: number;
  peakDownBps: number;
  peakUpBps: number;
}

export interface AnalyticsSummary {
  daily: TransferDailyStat[];
  totalDownloadBytes: number;
  totalDownloadedBytes?: number;
  totalUploadBytes: number;
  totalUploadedBytes?: number;
  totalCompletedCount: number;
  totalCompleted?: number;
  peakDownBps: number;
  peakUpBps: number;
  byCategory: Array<{ category: string; count: number; bytes: number }>;
  byProtocol: Array<{ protocol: string; count: number; bytes: number }>;
  byEngine: Array<{ engine: string; count: number; bytes: number }>;
}

export interface AppSettings {
  // General
  startWithWindows: boolean;
  minimizeToTray: boolean;
  confirmBeforeDelete: boolean;
  clipboardMonitoring: boolean;
  notificationsEnabled: boolean;
  language: string;
  onQueueCompleteAction: QueueCompleteAction;
  onQueueCompleteScript: string;
  // Downloads
  defaultDownloadDir: string;
  askSaveLocation: boolean;
  categoryFoldersEnabled: boolean;
  categoryFolderMap?: Partial<Record<DownloadCategory, string>>;
  maxSimultaneousDownloads: number;
  defaultConnectionsPerDownload: number;
  autoRetry: boolean;
  maxRetries: number;
  resumeIncompleteOnStartup: boolean;
  globalDownloadLimitKbps: number; // 0 = unlimited
  fileConflictPolicy: FileConflictPolicy;
  autoExtractArchives: boolean;
  autoExtractDeleteArchive: boolean;
  // BitTorrent
  defaultTorrentDir: string;
  maxActiveTorrents: number;
  maxGlobalConnections: number;
  dhtEnabled: boolean;
  pexEnabled: boolean;
  lpdEnabled: boolean;
  encryptionMode: 'preferred' | 'required' | 'disabled';
  defaultSeedingRatio: number;
  defaultSeedingTimeMinutes: number;
  globalUploadLimitKbps: number; // 0 = unlimited
  incomingPort: number;
  torrentWatchFolderEnabled: boolean;
  torrentWatchFolderDir: string;
  torrentWatchDeleteImported: boolean;
  // Performance
  lowResourceMode: boolean;
  diskCacheMb: number;
  uiRefreshIntervalMs: number;
  maxMemoryBudgetMb: number;
  // Appearance
  theme: ThemeMode;
  accent: AccentPreset;
  density: LayoutDensity;
  uiScale?: UiScalePreference;
  // Network / Proxy
  proxy?: ProxySettings;
}

export interface BackupPayload {
  schemaVersion?: number;
  appName?: string;
  version?: string;
  exportedAt?: string;
  settings?: Partial<AppSettings>;
  autoRules?: AutoRule[];
  rssFeeds?: RssFeed[];
  schedules?: ScheduleRule[];
  sitePresets?: SitePreset[];
}

export interface BackupImportResult {
  ok: true;
  imported: {
    settings: boolean;
    autoRules: number;
    rssFeeds: number;
    schedules: number;
    sitePresets: number;
  };
  skipped: number;
}

export interface StorageInfo {
  downloadDir: string;
  totalBytes: number;
  freeBytes: number;
  usedBytes: number;
  available: boolean;
}

export interface RuntimeInfo {
  appVersion: string;
  mode: 'web-preview' | 'electron-native';
  platform: string;
  arch: string;
  nodeVersion: string;
  dbPath: string;
  downloadsDir: string;
  torrentEngineAvailable: boolean;
  torrentEngineNote: string;
  browserIntegrationInstalled: boolean;
  browserIntegrationNote: string;
  uptimeSeconds: number;
  memoryRssBytes: number;
  memoryHeapUsedBytes: number;
  buildKit?: BuildKitInfo;
  browserHostDetails?: BrowserHostStatus;
  dhtNodes?: number;
}

export interface PendingSavePrompt {
  id: string;
  kind: 'magnet';
  url: string;
  name: string;
  infoHash: string;
  exactLength: number | null;
  createdAt: number;
}

export interface AppSnapshot {
  downloads: DownloadItem[];
  torrents: TorrentItem[];
  history: HistoryEntry[];
  schedules: ScheduleRule[];
  sitePresets: SitePreset[];
  autoRules?: AutoRule[];
  rssFeeds?: RssFeed[];
  conversionJobs?: ConversionJob[];
  analyticsSummary?: AnalyticsSummary;
  pendingSavePrompts?: PendingSavePrompt[];
  settings: AppSettings;
  speedHistory: SpeedSample[];
  storage: StorageInfo;
  runtime: RuntimeInfo;
  stats: {
    activeDownloads: number;
    completedDownloads: number;
    pausedDownloads: number;
    failedDownloads: number;
    queuedDownloads: number;
    scheduledDownloads: number;
    activeTorrents: number;
    seedingTorrents: number;
    totalDownloadBps: number;
    totalUploadBps: number;
    activeConversions?: number;
    queuedConversions?: number;
    enabledRules?: number;
    enabledRssFeeds?: number;
  };
}

export interface ProbeResult {
  url: string;
  protocol: LinkType;
  valid: boolean;
  filename: string;
  totalBytes: number;
  supportsResume: boolean;
  mimeType: string | null;
  category: DownloadCategory;
  error?: string;
  isDuplicate?: boolean;
  duplicateId?: string;
  magnetInfo?: {
    infoHash: string;
    name: string;
    trackers: string[];
  };
  youtubeInfo?: {
    videoId: string;
    title: string;
    author: string;
    durationSeconds: number;
    thumbnailUrl: string | null;
    availableQualities: string[];
  };
}

export interface DesktopDisplayMetrics {
  scaleFactor: number;
  workAreaWidth: number;
  workAreaHeight: number;
  boundsWidth: number;
  boundsHeight: number;
}

export interface VektorDesktopAPI {
  isNative: true;
  platform: string;
  minimize: () => Promise<void>;
  maximizeOrRestore: () => Promise<boolean>;
  isMaximized: () => Promise<boolean>;
  close: () => Promise<void>;
  focusWindow?: () => Promise<void>;
  onWindowStateChange: (cb: (state: { maximized: boolean }) => void) => () => void;
  getDisplayMetrics?: () => Promise<DesktopDisplayMetrics>;
  onDisplayMetricsChanged?: (cb: (metrics: DesktopDisplayMetrics) => void) => () => void;
  selectFolder: (defaultPath?: string) => Promise<string | null>;
  openPath: (targetPath: string) => Promise<{ ok: boolean; error?: string }>;
  showItemInFolder: (targetPath: string) => Promise<{ ok: boolean; error?: string }>;
  showNotification: (title: string, body: string) => Promise<void>;
  setAutoStart: (enabled: boolean) => Promise<boolean>;
  readClipboardText: () => Promise<string>;
  getVersion: () => Promise<string>;
  registerBrowserHost: (extensionId?: string) => Promise<{ ok: boolean; browsers: string[]; message: string }>;
  getBrowserHostStatus: () => Promise<BrowserHostStatus>;
  setProgressBar: (progress: number) => Promise<void>;
  setMiniMode: (enabled: boolean) => Promise<boolean>;
  selectTorrentSource: (mode: 'file' | 'folder') => Promise<string | null>;
  onExternalTorrent: (cb: (payload: { type: 'magnet' | 'torrent-file'; value: string; prompted?: boolean }) => void) => () => void;
  onTrayOpenAddModal?: (cb: () => void) => () => void;
  onTrayNavigate?: (cb: (section: NavSection) => void) => () => void;
  onMiniModeChanged?: (cb: (enabled: boolean) => void) => () => void;
  runQueueCompleteAction?: (action: QueueCompleteAction, scriptPath?: string) => Promise<{ ok: boolean; message: string }>;
}

export interface BrowserHostStatus {
  supported: boolean;
  installed: boolean;
  browsers: string[];
  hostPath: string;
  message: string;
}

export interface BuildKitInfo {
  appName: string;
  author: string;
  version: string;
  fileName: string;
  fileSizeBytes: number;
  fileSizeFormatted: string;
  uncompressedSizeBytes?: number;
  uncompressedSizeFormatted?: string;
  fileCount?: number;
  sha256?: string;
  generatedAt?: string;
  downloadUrl: string;
  staticUrl: string;
  instructions?: string[];
  exists?: boolean;
}

export interface StorageQuickRoot {
  label: string;
  path: string;
}

export interface StorageBrowseResult {
  currentDir: string;
  parentDir: string | null;
  freeBytes: number;
  separator: string;
  roots: StorageQuickRoot[];
  folders: Array<{ name: string; path: string }>;
}

export interface YouTubePlaylistItem {
  videoId: string;
  title: string;
  author: string;
  durationSeconds: number;
  thumbnailUrl: string | null;
  url: string;
}

export interface YouTubePlaylistInfo {
  kind: 'playlist' | 'channel';
  id: string;
  title: string;
  author: string;
  itemCount: number;
  items: YouTubePlaylistItem[];
}

declare global {
  interface Window {
    vektorDesktop?: VektorDesktopAPI;
  }
}


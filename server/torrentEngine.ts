import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { bencode, decodeBencode, parseCompactPeers, parseCompactPeers6, parseTorrentBuffer } from '../src/shared/bencode';
import type { FilePriority, SpeedSample, TorrentItem, TorrentPeer, TorrentTracker } from '../src/shared/types';
import { buildMagnetUri, parseMagnetUri, sanitizeFilename, selectFallbackTrackers } from '../src/shared/utils';
import { db, DATA_DIR, DEFAULT_DOWNLOADS_DIR } from './database';
import { DhtDiscoveryClient, LpdDiscoveryClient } from './dhtClient';
import { fetchUrlBuffer, isProxyActiveFor } from './proxyAgent';
import { assertAllowedStorageDir, resolveSafeChildPath, validateExternalHttpUrl } from './security';
import { announceUdpTracker, type DiscoveredPeer, TorrentSwarmSession } from './torrentSwarm';

const TORRENT_META_CACHE_DIR = path.join(DATA_DIR, 'torrent-meta');

export const DEFAULT_PUBLIC_TRACKERS = [
  'udp://tracker.opentrackr.org:1337/announce',
  'udp://open.stealth.si:80/announce',
  'udp://tracker.torrent.eu.org:451/announce',
  'udp://exodus.desync.com:6969/announce',
  'udp://open.demonii.com:1337/announce',
  'udp://explodie.org:6969/announce',
  'udp://tracker.bittor.pw:1337/announce',
  'udp://tracker-udp.gbitt.info:80/announce',
  'https://tracker.tamersunion.org:443/announce',
  'http://tracker.opentrackr.org:1337/announce',
  'udp://open.tracker.cl:1337/announce',
];

/**
 * Full BitTorrent Swarm Engine (BEP-3, BEP-9, BEP-10, BEP-15).
 * - Real BEncode .torrent file & Magnet URI parsing.
 * - Real HTTP/HTTPS (BEP-3) and UDP (BEP-15) tracker announces with compact peer extraction.
 * - Pure-Node TCP peer-wire swarm with BEP-9 ut_metadata fetching, SHA-1 piece verification,
 *   disk read/write, BEP-10 PEX, selective file priorities, sequential mode, and seeding policies.
 */
export class TorrentEngine {
  private onChange: () => void;
  private peerId: Buffer;
  private sessions = new Map<string, TorrentSwarmSession>();
  private incomingServer: net.Server | null = null;
  private dht = new DhtDiscoveryClient();
  private lpd = new LpdDiscoveryClient();
  private dhtPeerCounts = new Map<string, number>();
  private lastAnnounceAt = new Map<string, number>();
  private reannounceTimer: NodeJS.Timeout | null = null;
  private watchTimer: NodeJS.Timeout | null = null;
  private watchScanning = false;
  private checkingIds = new Set<string>();
  private knownTorrentFiles = new Map<string, boolean>();

  constructor(onChange: () => void) {
    this.onChange = onChange;
    this.peerId = Buffer.concat([Buffer.from('-VK1200-'), crypto.randomBytes(12)]);
    fs.mkdirSync(TORRENT_META_CACHE_DIR, { recursive: true });
    this.dht.setOnNodesChanged(() => this.onChange());
    this.startIncomingListener();
    this.restoreActiveSessions();
    this.reannounceTimer = setInterval(() => {
      void this.tickPeriodicReannounce();
    }, 30000);
    this.watchTimer = setInterval(() => {
      void this.scanWatchFolder();
    }, 5000);
    setTimeout(() => {
      void this.scanWatchFolder();
    }, 1500);
  }

  private getMetaCachePaths(infoHash: string): {
    infoPath: string;
    piecesPath: string;
    torrentPath: string;
    havePath: string;
  } {
    const clean = infoHash.toLowerCase().replace(/[^a-f0-9]/g, '');
    return {
      infoPath: path.join(TORRENT_META_CACHE_DIR, `${clean}.info`),
      piecesPath: path.join(TORRENT_META_CACHE_DIR, `${clean}.pieces`),
      torrentPath: path.join(TORRENT_META_CACHE_DIR, `${clean}.torrent`),
      havePath: path.join(TORRENT_META_CACHE_DIR, `${clean}.have`),
    };
  }

  private async tickPeriodicReannounce(): Promise<void> {
    if (this.sessions.size === 0) return;
    const now = Date.now();
    for (const [id, session] of this.sessions.entries()) {
      const t = db.getTorrent(id);
      if (!t || t.status === 'paused' || t.status === 'completed' || t.status === 'error' || t.status === 'queued') continue;
      const last = this.lastAnnounceAt.get(id) ?? 0;
      const starved = t.status === 'metadata' || session.getHandshakedPeerCount() < 2;
      const intervalMs = starved ? 45000 : 240000;
      if (now - last >= intervalMs) {
        void this.announceTrackers(id);
      }
    }
  }

  async scanWatchFolder(): Promise<number> {
    if (this.watchScanning) return 0;
    const settings = db.getSettings();
    if (!settings.torrentWatchFolderEnabled) return 0;
    const watchDir = settings.torrentWatchFolderDir?.trim();
    if (!watchDir) return 0;

    this.watchScanning = true;
    let imported = 0;
    try {
      const resolvedDir = path.resolve(watchDir);
      await fs.promises.mkdir(resolvedDir, { recursive: true });
      const entries = await fs.promises.readdir(resolvedDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        if (entry.name.startsWith('.') || !entry.name.toLowerCase().endsWith('.torrent')) continue;
        const fullPath = path.join(resolvedDir, entry.name);
        try {
          const stat = await fs.promises.stat(fullPath);
          if (stat.size <= 0 || stat.size > 15 * 1024 * 1024) continue;
          const buf = await fs.promises.readFile(fullPath);
          try {
            await this.addTorrentBuffer(buf);
            imported++;
          } catch (err) {
            const msg = err instanceof Error ? err.message : '';
            if (!msg.includes('already in your list')) {
              continue;
            }
          }
          if (settings.torrentWatchDeleteImported) {
            await fs.promises.rm(fullPath, { force: true });
          } else {
            const targetAdded = `${fullPath}.added`;
            const existsAdded = await fs.promises
              .access(targetAdded)
              .then(() => true)
              .catch(() => false);
            await fs.promises.rename(fullPath, existsAdded ? `${fullPath}.${Date.now()}.added` : targetAdded);
          }
        } catch {
          // ignore unreadable or partial watch file
        }
      }
    } catch {
      // ignore watch folder access errors
    } finally {
      this.watchScanning = false;
    }
    return imported;
  }

  hasTorrentFileByHash(infoHash: string): boolean {
    const clean = infoHash.toLowerCase();
    const cached = this.knownTorrentFiles.get(clean);
    if (cached !== undefined) return cached;
    const exists = fs.existsSync(this.getMetaCachePaths(clean).torrentPath);
    this.knownTorrentFiles.set(clean, exists);
    return exists;
  }

  hasTorrentFile(idOrInfoHash: string): boolean {
    const clean = idOrInfoHash.toLowerCase();
    if (/^[a-f0-9]{40}$/.test(clean)) {
      return this.hasTorrentFileByHash(clean);
    }
    const t = db.getTorrent(idOrInfoHash);
    const hash = t ? t.infoHash : idOrInfoHash;
    return this.hasTorrentFileByHash(hash);
  }

  getTorrentFilePath(id: string): string | null {
    const t = db.getTorrent(id);
    if (!t) return null;
    const p = this.getMetaCachePaths(t.infoHash).torrentPath;
    const exists = fs.existsSync(p);
    this.knownTorrentFiles.set(t.infoHash.toLowerCase(), exists);
    return exists ? p : null;
  }

  getDhtNodeCount(): number {
    return this.dht.getKnownNodeCount();
  }

  private getActiveDownloadingCount(): number {
    let count = 0;
    for (const t of db.listTorrents()) {
      if (t.status === 'downloading' || t.status === 'metadata' || t.status === 'checking') {
        count++;
      }
    }
    return count;
  }

  enforceQueue(): void {
    const settings = db.getSettings();
    const maxActive = Math.max(1, settings.maxActiveTorrents || 4);
    const all = db.listTorrents();
    let activeCount = all.filter(
      (t) => t.status === 'downloading' || t.status === 'metadata' || t.status === 'checking',
    ).length;

    if (activeCount >= maxActive) return;

    const queued = all
      .filter((t) => t.status === 'queued')
      .sort((a, b) => (a.queuePosition ?? 0) - (b.queuePosition ?? 0) || a.createdAt - b.createdAt);

    let changed = false;
    for (const t of queued) {
      if (activeCount >= maxActive) break;
      const nextStatus = t.pieceCount === 0 ? 'metadata' : 'downloading';
      db.updateTorrent(t.id, { status: nextStatus });
      const updated = db.getTorrent(t.id)!;
      this.ensureSession(updated);
      void this.announceTrackers(t.id);
      activeCount++;
      changed = true;
    }
    if (changed) this.onChange();
  }

  private restoreActiveSessions(): void {
    const settings = db.getSettings();
    for (const t of db.listTorrents()) {
      if (t.status === 'checking') {
        db.updateTorrent(t.id, { status: 'paused', downSpeedBps: 0, upSpeedBps: 0 });
      }
    }
    if (!settings.resumeIncompleteOnStartup) return;
    for (const t of db.listTorrents()) {
      if (t.status === 'downloading' || t.status === 'metadata' || t.status === 'seeding') {
        this.ensureSession(t);
        void this.announceTrackers(t.id);
      }
    }
    this.enforceQueue();
  }

  private startIncomingListener(): void {
    const createBtServer = () =>
      net.createServer((socket) => {
        let buf = Buffer.alloc(0);
        const timer = setTimeout(() => socket.destroy(), 5000);
        const onData = (chunk: Buffer) => {
          buf = Buffer.concat([buf, chunk]);
          if (buf.length < 68) return;
          clearTimeout(timer);
          socket.removeListener('data', onData);
          const pstrlen = buf[0];
          const proto = buf.subarray(1, 20).toString('ascii');
          if (pstrlen !== 19 || proto !== 'BitTorrent protocol') {
            socket.destroy();
            return;
          }
          const infoHashHex = buf.subarray(28, 48).toString('hex').toLowerCase();
          const remoteExt = (buf[25] & 0x10) !== 0;
          const remotePeerId = Buffer.from(buf.subarray(48, 68));
          const remainder = buf.subarray(68);

          for (const session of this.sessions.values()) {
            if (session.infoHashHex === infoHashHex) {
              session.attachIncomingSocket(socket, remainder, remotePeerId, remoteExt);
              return;
            }
          }
          socket.destroy();
        };
        socket.on('data', onData);
        socket.on('error', () => {
          clearTimeout(timer);
          socket.destroy();
        });
      });

    try {
      const settings = db.getSettings();
      const port = settings.incomingPort || 6881;
      const server = createBtServer();
      server.on('error', () => {
        try {
          const fallback = createBtServer();
          fallback.on('error', () => {
            this.incomingServer = null;
          });
          fallback.listen(port, '0.0.0.0');
          this.incomingServer = fallback;
        } catch {
          this.incomingServer = null;
        }
      });
      server.listen({ port, host: '::', ipv6Only: false });
      this.incomingServer = server;
    } catch {
      this.incomingServer = null;
    }
  }

  private ensureSession(torrent: TorrentItem, rawInfoBytes?: Buffer, rawPiecesBytes?: Buffer): TorrentSwarmSession {
    const existing = this.sessions.get(torrent.id);
    if (existing) return existing;

    const cache = this.getMetaCachePaths(torrent.infoHash);
    let infoBytes = rawInfoBytes ?? null;
    let piecesRaw = rawPiecesBytes ?? Buffer.alloc(0);

    if (infoBytes) {
      try {
        fs.writeFileSync(cache.infoPath, infoBytes);
      } catch {
        // ignore cache error
      }
    } else if (fs.existsSync(cache.infoPath)) {
      infoBytes = fs.readFileSync(cache.infoPath);
    }

    if (piecesRaw.length > 0) {
      try {
        fs.writeFileSync(cache.piecesPath, piecesRaw);
      } catch {
        // ignore cache error
      }
    } else if (fs.existsSync(cache.piecesPath)) {
      piecesRaw = fs.readFileSync(cache.piecesPath);
    }

    let havePieces: Buffer | null = null;
    if (fs.existsSync(cache.havePath)) {
      try {
        havePieces = fs.readFileSync(cache.havePath);
      } catch {
        havePieces = null;
      }
    }

    const lastFileBytes = new Map<number, number>();
    for (const f of torrent.files) {
      lastFileBytes.set(f.fileIndex, f.downloadedBytes);
    }
    let lastHavePersistAt = 0;

    const session = new TorrentSwarmSession({
      torrentId: torrent.id,
      torrentName: torrent.name,
      infoHash: torrent.infoHash,
      peerId: this.peerId,
      savePath: torrent.savePath,
      totalBytes: torrent.totalBytes,
      pieceLength: torrent.pieceLength,
      pieceCount: torrent.pieceCount,
      piecesRaw,
      infoBytes,
      havePieces,
      files: torrent.files,
      sequential: torrent.sequential,
      ratioLimit: torrent.ratioLimit,
      seedTimeLimitMinutes: torrent.seedTimeLimitMinutes,
      downLimitKbps: torrent.downLimitKbps ?? 0,
      upLimitKbps: torrent.upLimitKbps ?? 0,
      webSeeds: torrent.webSeeds ?? [],
      completedAt: torrent.completedAt,
      downloadedBytes: torrent.downloadedBytes,
      uploadedBytes: torrent.uploadedBytes,
      alreadyComplete: torrent.status === 'seeding' || (torrent.totalBytes > 0 && torrent.downloadedBytes >= torrent.totalBytes),
      callbacks: {
        getSettings: () => {
          const s = db.getSettings();
          return {
            maxGlobalConnections: s.maxGlobalConnections,
            lowResourceMode: s.lowResourceMode,
            pexEnabled: s.pexEnabled,
            globalUploadLimitKbps: s.globalUploadLimitKbps,
            incomingPort: s.incomingPort,
            proxy: s.proxy,
          };
        },
        onMetadataResolved: (meta) => {
          try {
            fs.writeFileSync(cache.infoPath, meta.infoBytes);
            fs.writeFileSync(cache.piecesPath, meta.piecesRaw);
          } catch {
            // ignore metadata cache write failure
          }
          db.updateTorrentMetadata(torrent.id, {
            name: meta.name,
            totalBytes: meta.totalBytes,
            pieceLength: meta.pieceLength,
            pieceCount: meta.pieceCount,
            piecesHex: meta.piecesHex,
            files: meta.files,
          });
          db.updateTorrent(torrent.id, { status: 'downloading' });
          this.onChange();
        },
        onSaveHavePieces: (buf) => {
          const now = Date.now();
          if (now - lastHavePersistAt < 1500) return;
          lastHavePersistAt = now;
          fs.promises.writeFile(cache.havePath, buf).catch(() => {
            // ignore write error
          });
        },
        onProgress: (patch) => {
          const cur = db.getTorrent(torrent.id);
          if (!cur || cur.status === 'paused' || cur.status === 'checking' || cur.status === 'queued') return;
          const prevStatus = cur.status;
          const nextStatus = patch.status ?? cur.status;
          const nextSeeds = Math.max(cur.seeds, patch.seeds);
          const nextPeers = Math.max(patch.peers, cur.peers);
          const nextCompletedAt = patch.completedAt ?? cur.completedAt;
          const ratio = patch.downloadedBytes > 0 ? Math.round((patch.uploadedBytes / patch.downloadedBytes) * 100) / 100 : 0;

          const fileUpdates = new Map<number, number>();
          for (const [fIdx, dlBytes] of patch.fileDownloadedBytes.entries()) {
            if (lastFileBytes.get(fIdx) !== dlBytes) {
              lastFileBytes.set(fIdx, dlBytes);
              fileUpdates.set(fIdx, dlBytes);
            }
          }

          // Skip redundant SQLite writes & SSE broadcasts when idle/unchanged
          const unchanged =
            fileUpdates.size === 0 &&
            cur.downloadedBytes === patch.downloadedBytes &&
            cur.uploadedBytes === patch.uploadedBytes &&
            cur.downSpeedBps === patch.downSpeedBps &&
            cur.upSpeedBps === patch.upSpeedBps &&
            cur.etaSeconds === patch.etaSeconds &&
            cur.seeds === nextSeeds &&
            cur.peers === nextPeers &&
            cur.availability === patch.availability &&
            cur.piecesHex === patch.piecesHex &&
            cur.ratio === ratio &&
            prevStatus === nextStatus &&
            cur.completedAt === nextCompletedAt;
          if (unchanged) return;

          db.updateTorrent(torrent.id, {
            downloadedBytes: patch.downloadedBytes,
            uploadedBytes: patch.uploadedBytes,
            downSpeedBps: patch.downSpeedBps,
            upSpeedBps: patch.upSpeedBps,
            etaSeconds: patch.etaSeconds,
            seeds: nextSeeds,
            peers: nextPeers,
            availability: patch.availability,
            piecesHex: patch.piecesHex,
            ratio,
            status: nextStatus,
            completedAt: nextCompletedAt,
          });
          if (fileUpdates.size > 0) {
            db.updateTorrentFilesBatch(torrent.id, fileUpdates);
          }
          if (patch.status === 'completed') {
            this.sessions.delete(torrent.id);
          }
          if ((patch.status === 'seeding' || patch.status === 'completed') && prevStatus !== patch.status) {
            this.enforceQueue();
          }
          this.onChange();
        },
        onPeersDiscovered: () => {
          this.onChange();
        },
        onCompletedHistory: () => {
          try {
            fs.writeFileSync(cache.havePath, session.getHavePiecesBuffer());
          } catch {
            // ignore
          }
          const t = db.getTorrent(torrent.id);
          if (!t) return;
          db.addHistory({
            id: `hist_${crypto.randomUUID().slice(0, 12)}`,
            itemId: t.id,
            engine: 'torrent',
            name: t.name,
            urlOrHash: t.infoHash,
            category: 'Torrents',
            sizeBytes: t.totalBytes,
            status: 'completed',
            destination: t.savePath,
            checksum: t.infoHash,
            completedAt: Date.now(),
          });
          this.onChange();
        },
      },
    });

    this.sessions.set(torrent.id, session);
    session.start();
    return session;
  }

  getEngineAvailability(): { available: boolean; note: string } {
    return {
      available: true,
      note: 'Full BitTorrent swarm engine active: BEP-5 DHT trackerless lookup, BEP-14 LAN LPD, BEP-3 HTTP & BEP-15 UDP trackers, BEP-9 magnet metadata, BEP-10 PEX, and .torrent creation.',
    };
  }

  getLivePeerList(torrentId: string): TorrentPeer[] {
    return this.sessions.get(torrentId)?.getPeerList() ?? [];
  }

  getLiveSpeedHistory(torrentId: string): SpeedSample[] {
    return this.sessions.get(torrentId)?.getSpeedHistory() ?? [];
  }

  getTotalDownSpeedBps(): number {
    let total = 0;
    for (const s of this.sessions.values()) total += s.getDownSpeedBps();
    return total;
  }

  getTotalUpSpeedBps(): number {
    let total = 0;
    for (const s of this.sessions.values()) total += s.getUpSpeedBps();
    return total;
  }

  async addMagnet(
    magnetUri: string,
    options?: { sequential?: boolean; ratioLimit?: number; seedTimeLimitMinutes?: number; saveDir?: string | null },
  ): Promise<TorrentItem> {
    const parsed = parseMagnetUri(magnetUri);
    if (!parsed) {
      throw new Error('Invalid magnet link. Expected magnet:?xt=urn:btih:<40-hex-or-32-base32>.');
    }

    const existing = db.findTorrentByHash(parsed.infoHash);
    if (existing) {
      throw new Error(`Torrent "${existing.name}" is already in your list.`);
    }

    const settings = db.getSettings();
    const id = `tor_${crypto.randomUUID().slice(0, 12)}`;
    const now = Date.now();
    const configuredRoots = [
      DATA_DIR,
      DEFAULT_DOWNLOADS_DIR,
      settings.defaultDownloadDir,
      settings.defaultTorrentDir,
      ...Object.values(settings.categoryFolderMap ?? {}),
    ];
    const baseTorrentDir = options?.saveDir?.trim()
      ? assertAllowedStorageDir(options.saveDir.trim(), configuredRoots)
      : path.resolve(settings.defaultTorrentDir || path.join(DEFAULT_DOWNLOADS_DIR, 'Torrents'));
    const savePath = path.join(baseTorrentDir, sanitizeFilename(parsed.name));
    fs.mkdirSync(savePath, { recursive: true });

    const initialTrackers = parsed.trackers.length > 0 ? parsed.trackers : DEFAULT_PUBLIC_TRACKERS;
    const trackers: TorrentTracker[] = initialTrackers.map((url, idx) => ({
      url,
      tier: idx,
      status: 'idle',
      peers: 0,
      seeds: 0,
      leechers: 0,
      lastAnnounce: null,
      message: 'Queued for announce',
    }));

    const maxQueue = db.listTorrents().reduce((m, x) => Math.max(m, x.queuePosition ?? 0), 0);
    const shouldQueue = this.getActiveDownloadingCount() >= Math.max(1, settings.maxActiveTorrents || 4);

    const item: Omit<TorrentItem, 'peerList' | 'speedHistory'> = {
      id,
      infoHash: parsed.infoHash,
      name: parsed.name,
      magnetUri: buildMagnetUri(parsed.infoHash, parsed.name, parsed.trackers),
      sourceType: 'magnet',
      savePath,
      totalBytes: parsed.exactLength ?? 0,
      downloadedBytes: 0,
      uploadedBytes: 0,
      downSpeedBps: 0,
      upSpeedBps: 0,
      ratio: 0,
      seeds: 0,
      peers: 0,
      availability: 0,
      etaSeconds: null,
      status: shouldQueue ? 'queued' : 'metadata',
      trackerStatus: shouldQueue
        ? 'Queued by active torrent limit'
        : trackers.length > 0
          ? 'Contacting trackers…'
          : 'No trackers specified',
      sequential: Boolean(options?.sequential),
      ratioLimit: options?.ratioLimit ?? settings.defaultSeedingRatio,
      seedTimeLimitMinutes: options?.seedTimeLimitMinutes ?? settings.defaultSeedingTimeMinutes,
      pieceLength: 0,
      pieceCount: 0,
      piecesHex: '',
      downLimitKbps: 0,
      upLimitKbps: 0,
      queuePosition: maxQueue + 1,
      webSeeds: parsed.webSeeds ?? [],
      errorMessage: null,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      files: [],
      trackers,
    };

    db.insertTorrent(item);
    const inserted = db.getTorrent(id)!;
    if (!shouldQueue) {
      this.ensureSession(inserted);
      void this.announceTrackers(id);
    }
    this.onChange();
    return inserted;
  }

  async addTorrentBuffer(
    buffer: Buffer,
    options?: { sequential?: boolean; ratioLimit?: number; seedTimeLimitMinutes?: number; saveDir?: string | null },
  ): Promise<TorrentItem> {
    const parsed = parseTorrentBuffer(new Uint8Array(buffer));
    const infoSlice = buffer.subarray(parsed.infoStart, parsed.infoEnd);
    const infoHash = crypto.createHash('sha1').update(infoSlice).digest('hex').toLowerCase();

    const existing = db.findTorrentByHash(infoHash);
    if (existing) {
      throw new Error(`Torrent "${existing.name}" is already in your list.`);
    }

    // Extract raw 20-byte SHA-1 piece hashes from info dict
    const decodedInfo = decodeBencode(new Uint8Array(infoSlice));
    let piecesRaw = Buffer.alloc(0);
    if (decodedInfo instanceof Map) {
      const p = decodedInfo.get('pieces');
      if (p instanceof Uint8Array) piecesRaw = Buffer.from(p);
    }

    const settings = db.getSettings();
    const id = `tor_${crypto.randomUUID().slice(0, 12)}`;
    const now = Date.now();
    const configuredRoots = [
      DATA_DIR,
      DEFAULT_DOWNLOADS_DIR,
      settings.defaultDownloadDir,
      settings.defaultTorrentDir,
      ...Object.values(settings.categoryFolderMap ?? {}),
    ];
    const baseTorrentDir = options?.saveDir?.trim()
      ? assertAllowedStorageDir(options.saveDir.trim(), configuredRoots)
      : path.resolve(settings.defaultTorrentDir || path.join(DEFAULT_DOWNLOADS_DIR, 'Torrents'));
    const savePath = path.join(baseTorrentDir, sanitizeFilename(parsed.name));
    fs.mkdirSync(savePath, { recursive: true });

    const files = parsed.files.map((f, idx) => ({
      id: idx,
      torrentId: id,
      fileIndex: idx,
      path: f.path,
      sizeBytes: f.sizeBytes,
      downloadedBytes: 0,
      priority: 'normal' as FilePriority,
    }));

    const initialTrackers =
      parsed.trackers.length > 0 || parsed.isPrivate ? parsed.trackers : DEFAULT_PUBLIC_TRACKERS;
    const trackers: TorrentTracker[] = initialTrackers.map((url, idx) => ({
      url,
      tier: idx,
      status: 'idle',
      peers: 0,
      seeds: 0,
      leechers: 0,
      lastAnnounce: null,
      message: 'Queued for announce',
    }));

    const bitfieldBytes = Math.ceil(Math.min(parsed.pieceCount, 256) / 8);
    const emptyPiecesHex = '00'.repeat(Math.max(1, bitfieldBytes));
    const maxQueue = db.listTorrents().reduce((m, x) => Math.max(m, x.queuePosition ?? 0), 0);
    const shouldQueue = this.getActiveDownloadingCount() >= Math.max(1, settings.maxActiveTorrents || 4);

    const item: Omit<TorrentItem, 'peerList' | 'speedHistory'> = {
      id,
      infoHash,
      name: parsed.name,
      magnetUri: buildMagnetUri(infoHash, parsed.name, parsed.trackers),
      sourceType: 'torrent-file',
      savePath,
      totalBytes: parsed.totalBytes,
      downloadedBytes: 0,
      uploadedBytes: 0,
      downSpeedBps: 0,
      upSpeedBps: 0,
      ratio: 0,
      seeds: 0,
      peers: 0,
      availability: 0,
      etaSeconds: null,
      status: shouldQueue ? 'queued' : 'downloading',
      trackerStatus: shouldQueue
        ? 'Queued by active torrent limit'
        : trackers.length > 0
          ? 'Contacting trackers…'
          : 'No trackers listed',
      sequential: Boolean(options?.sequential),
      ratioLimit: options?.ratioLimit ?? settings.defaultSeedingRatio,
      seedTimeLimitMinutes: options?.seedTimeLimitMinutes ?? settings.defaultSeedingTimeMinutes,
      pieceLength: parsed.pieceLength,
      pieceCount: parsed.pieceCount,
      piecesHex: emptyPiecesHex,
      downLimitKbps: 0,
      upLimitKbps: 0,
      queuePosition: maxQueue + 1,
      webSeeds: parsed.webSeeds ?? [],
      errorMessage: null,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      files,
      trackers,
    };

    db.insertTorrent(item);
    try {
      fs.writeFileSync(this.getMetaCachePaths(infoHash).torrentPath, buffer);
      this.knownTorrentFiles.set(infoHash.toLowerCase(), true);
    } catch {
      // ignore
    }
    const inserted = db.getTorrent(id)!;
    if (!shouldQueue) {
      this.ensureSession(inserted, Buffer.from(infoSlice), piecesRaw);
      void this.announceTrackers(id);
    }
    this.onChange();

    return inserted;
  }

  async createAndSeedTorrent(input: {
    name?: string;
    sourcePath?: string;
    uploadedFiles?: Array<{ relativePath: string; contentBase64: string }>;
    trackers?: string[];
    pieceLengthKb?: number;
    comment?: string;
    isPrivate?: boolean;
  }): Promise<{ torrent: TorrentItem; torrentFileName: string; magnetUri: string }> {
    const settings = db.getSettings();
    const collectedFiles: Array<{ relParts: string[]; srcPath?: string; buffer?: Buffer; sizeBytes: number }> = [];

    if (input.sourcePath?.trim()) {
      const resolvedSrc = path.resolve(input.sourcePath.trim());
      if (!fs.existsSync(resolvedSrc)) {
        throw new Error('Selected source file or folder does not exist.');
      }
      const stat = fs.statSync(resolvedSrc);
      if (stat.isFile()) {
        collectedFiles.push({
          relParts: [sanitizeFilename(path.basename(resolvedSrc))],
          srcPath: resolvedSrc,
          sizeBytes: stat.size,
        });
      } else if (stat.isDirectory()) {
        const walk = (dir: string, prefix: string[]) => {
          for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) {
              walk(full, [...prefix, sanitizeFilename(entry.name)]);
            } else if (entry.isFile()) {
              const s = fs.statSync(full);
              collectedFiles.push({
                relParts: [...prefix, sanitizeFilename(entry.name)],
                srcPath: full,
                sizeBytes: s.size,
              });
            }
          }
        };
        walk(resolvedSrc, []);
      }
    } else if (Array.isArray(input.uploadedFiles) && input.uploadedFiles.length > 0) {
      for (const f of input.uploadedFiles) {
        const parts = f.relativePath
          .split(/[\\/]+/)
          .filter(Boolean)
          .map((p) => sanitizeFilename(p));
        if (parts.length === 0) continue;
        const buf = Buffer.from(f.contentBase64, 'base64');
        collectedFiles.push({
          relParts: parts,
          buffer: buf,
          sizeBytes: buf.length,
        });
      }
    }

    if (collectedFiles.length === 0) {
      throw new Error('Choose at least one non-empty file or folder to build a .torrent.');
    }

    const totalBytes = collectedFiles.reduce((sum, f) => sum + f.sizeBytes, 0);
    if (totalBytes <= 0) {
      throw new Error('Total file size must be greater than 0 bytes.');
    }

    const baseName = sanitizeFilename(
      input.name?.trim() ||
        (input.sourcePath ? path.basename(path.resolve(input.sourcePath.trim())) : '') ||
        (collectedFiles.length === 1 ? collectedFiles[0].relParts[0] : 'RJSP-Shared-Bundle'),
    );

    const savePath = resolveSafeChildPath(settings.defaultTorrentDir, baseName);
    fs.mkdirSync(savePath, { recursive: true });

    // Copy or materialize files inside savePath so the seeding engine can read all piece blocks safely
    for (const f of collectedFiles) {
      const destFile = resolveSafeChildPath(savePath, path.join(...f.relParts));
      fs.mkdirSync(path.dirname(destFile), { recursive: true });
      if (f.buffer) {
        fs.writeFileSync(destFile, f.buffer);
      } else if (f.srcPath && path.resolve(f.srcPath) !== path.resolve(destFile)) {
        fs.copyFileSync(f.srcPath, destFile);
      }
    }

    let pieceLength = input.pieceLengthKb && input.pieceLengthKb > 0 ? input.pieceLengthKb * 1024 : 0;
    if (!pieceLength) {
      if (totalBytes < 4 * 1024 * 1024) pieceLength = 32 * 1024;
      else if (totalBytes < 64 * 1024 * 1024) pieceLength = 256 * 1024;
      else if (totalBytes < 512 * 1024 * 1024) pieceLength = 512 * 1024;
      else pieceLength = 1024 * 1024;
    }

    // Stream file contents cleanly through SHA-1 piece hasher
    const pieceHashes: Buffer[] = [];
    let currentHash = crypto.createHash('sha1');
    let currentLen = 0;

    for (const f of collectedFiles) {
      const diskPath = resolveSafeChildPath(savePath, path.join(...f.relParts));
      const fd = await fs.promises.open(diskPath, 'r');
      try {
        const readBuf = Buffer.allocUnsafe(64 * 1024);
        let pos = 0;
        while (pos < f.sizeBytes) {
          const { bytesRead } = await fd.read(readBuf, 0, Math.min(readBuf.length, f.sizeBytes - pos), pos);
          if (bytesRead <= 0) break;
          pos += bytesRead;
          let sliceOffset = 0;
          while (sliceOffset < bytesRead) {
            const take = Math.min(pieceLength - currentLen, bytesRead - sliceOffset);
            currentHash.update(readBuf.subarray(sliceOffset, sliceOffset + take));
            currentLen += take;
            sliceOffset += take;
            if (currentLen === pieceLength) {
              pieceHashes.push(currentHash.digest());
              currentHash = crypto.createHash('sha1');
              currentLen = 0;
            }
          }
        }
      } finally {
        await fd.close();
      }
    }
    if (currentLen > 0) {
      pieceHashes.push(currentHash.digest());
    }

    const piecesRaw = Buffer.concat(pieceHashes);
    const pieceCount = pieceHashes.length;
    const isMultiFile = collectedFiles.length > 1 || (collectedFiles[0]?.relParts.length ?? 0) > 1;

    const infoMap = new Map<string, unknown>();
    infoMap.set('name', baseName);
    infoMap.set('piece length', pieceLength);
    infoMap.set('pieces', new Uint8Array(piecesRaw));
    if (input.isPrivate) infoMap.set('private', 1);

    if (isMultiFile) {
      infoMap.set(
        'files',
        collectedFiles.map((f) => {
          const entry = new Map<string, unknown>();
          entry.set('length', f.sizeBytes);
          entry.set('path', f.relParts);
          return entry;
        }),
      );
    } else {
      infoMap.set('length', collectedFiles[0].sizeBytes);
    }

    const cleanTrackers = (input.trackers && input.trackers.length > 0 ? input.trackers : DEFAULT_PUBLIC_TRACKERS)
      .map((u) => u.trim())
      .filter((u) => /^(udp|http|https|ws|wss):\/\//i.test(u));

    const rootMap = new Map<string, unknown>();
    if (cleanTrackers.length > 0) {
      rootMap.set('announce', cleanTrackers[0]);
      rootMap.set('announce-list', cleanTrackers.map((t) => [t]));
    }
    if (input.comment?.trim()) rootMap.set('comment', input.comment.trim());
    rootMap.set('created by', 'RJSP Download Manager 1.23.0');
    rootMap.set('creation date', Math.floor(Date.now() / 1000));
    rootMap.set('info', infoMap);

    const torrentBuffer = Buffer.from(bencode(rootMap));
    const infoSlice = Buffer.from(bencode(infoMap));
    const infoHash = crypto.createHash('sha1').update(infoSlice).digest('hex').toLowerCase();

    const existing = db.findTorrentByHash(infoHash);
    if (existing) {
      throw new Error(`Torrent "${existing.name}" (${infoHash.slice(0, 8)}) already exists.`);
    }

    const id = `tor_${crypto.randomUUID().slice(0, 12)}`;
    const now = Date.now();
    const magnetUri = buildMagnetUri(infoHash, baseName, cleanTrackers);

    const slots = Math.min(256, pieceCount);
    const fullBitfield = Buffer.alloc(Math.max(1, Math.ceil(slots / 8)), 0xff).toString('hex');

    const files = collectedFiles.map((f, idx) => ({
      id: idx,
      torrentId: id,
      fileIndex: idx,
      path: isMultiFile ? f.relParts.join('/') : baseName,
      sizeBytes: f.sizeBytes,
      downloadedBytes: f.sizeBytes,
      priority: 'normal' as FilePriority,
    }));

    const trackers: TorrentTracker[] = cleanTrackers.map((url, idx) => ({
      url,
      tier: idx,
      status: 'idle',
      peers: 0,
      seeds: 1,
      leechers: 0,
      lastAnnounce: null,
      message: 'Ready to announce seed',
    }));

    const item: Omit<TorrentItem, 'peerList' | 'speedHistory'> = {
      id,
      infoHash,
      name: baseName,
      magnetUri,
      sourceType: 'torrent-file',
      savePath,
      totalBytes,
      downloadedBytes: totalBytes,
      uploadedBytes: 0,
      downSpeedBps: 0,
      upSpeedBps: 0,
      ratio: 0,
      seeds: 1,
      peers: 0,
      availability: 1,
      etaSeconds: 0,
      status: 'seeding',
      trackerStatus: 'Seeding local .torrent',
      sequential: false,
      ratioLimit: settings.defaultSeedingRatio,
      seedTimeLimitMinutes: settings.defaultSeedingTimeMinutes,
      pieceLength,
      pieceCount,
      piecesHex: fullBitfield,
      downLimitKbps: 0,
      upLimitKbps: 0,
      queuePosition: 0,
      webSeeds: [],
      errorMessage: null,
      createdAt: now,
      updatedAt: now,
      completedAt: now,
      files,
      trackers,
    };

    db.insertTorrent(item);
    const cache = this.getMetaCachePaths(infoHash);
    fs.writeFileSync(cache.torrentPath, torrentBuffer);
    fs.writeFileSync(cache.infoPath, infoSlice);
    fs.writeFileSync(cache.piecesPath, piecesRaw);

    const inserted = db.getTorrent(id)!;
    this.ensureSession(inserted, infoSlice, piecesRaw);
    this.onChange();
    void this.announceTrackers(id);

    return {
      torrent: inserted,
      torrentFileName: `${sanitizeFilename(baseName)}.torrent`,
      magnetUri,
    };
  }

  private isPrivateTorrent(infoHash: string): boolean {
    try {
      const cache = this.getMetaCachePaths(infoHash);
      if (fs.existsSync(cache.infoPath)) {
        const infoVal = decodeBencode(new Uint8Array(fs.readFileSync(cache.infoPath)));
        if (infoVal instanceof Map && infoVal.get('private') === 1) {
          return true;
        }
      }
      if (fs.existsSync(cache.torrentPath)) {
        const parsed = parseTorrentBuffer(new Uint8Array(fs.readFileSync(cache.torrentPath)));
        if (parsed.isPrivate) return true;
      }
    } catch {
      // Ignore cache read error
    }
    return false;
  }

  async addPublicTrackers(torrentId: string): Promise<{ added: number; total: number }> {
    const torrent = db.getTorrent(torrentId);
    if (!torrent) {
      throw new Error('Torrent not found.');
    }
    const isPrivate = this.isPrivateTorrent(torrent.infoHash);
    if (isPrivate) {
      throw new Error('Cannot add public trackers to a private-tracker torrent (BEP-27).');
    }
    const missing = selectFallbackTrackers(
      torrent.trackers.map((t) => t.url),
      DEFAULT_PUBLIC_TRACKERS,
      isPrivate,
    );
    for (const url of missing) {
      db.addTorrentTracker(torrentId, url);
    }
    this.onChange();
    if (torrent.status !== 'paused') {
      void this.announceTrackers(torrentId);
    }
    const updated = db.getTorrent(torrentId);
    return { added: missing.length, total: updated?.trackers.length ?? torrent.trackers.length + missing.length };
  }

  async announceTrackers(torrentId: string): Promise<void> {
    const torrent = db.getTorrent(torrentId);
    if (!torrent || torrent.status === 'paused') return;

    this.lastAnnounceAt.set(torrentId, Date.now());
    const session = this.ensureSession(torrent);
    const settings = db.getSettings();
    const isPrivate = this.isPrivateTorrent(torrent.infoHash);
    const infoHashBytes = Buffer.from(torrent.infoHash, 'hex');
    const left = Math.max(0, torrent.totalBytes - torrent.downloadedBytes);

    const addDiscovered = (source: 'DHT' | 'LPD', found: DiscoveredPeer[]) => {
      if (found.length === 0) return;
      const tagged = found.map((p) => ({ ...p, source: source.toLowerCase() }));
      session.addPeers(tagged);
      const prev = this.dhtPeerCounts.get(torrentId) ?? 0;
      const next = prev + found.length;
      this.dhtPeerCounts.set(torrentId, next);
      const cur = db.getTorrent(torrentId);
      if (cur) {
        db.updateTorrent(torrentId, {
          peers: Math.max(cur.peers, next),
          trackerStatus: `${source}: +${next} peer endpoints found`,
        });
      }
      this.onChange();
    };

    // Launch BEP-5 DHT and BEP-14 LAN LPD immediately (never block on HTTP/UDP tracker timeouts)
    if (!isPrivate && settings.dhtEnabled) {
      void this.dht.findPeers(torrent.infoHash, (found) => addDiscovered('DHT', found));
    }
    if (!isPrivate && settings.lpdEnabled) {
      this.lpd.registerInfoHash(torrent.infoHash, (found) => addDiscovered('LPD', found));
      this.lpd.announce(torrent.infoHash, settings.incomingPort || 6881);
    }

    let workingCount = 0;
    let totalSeeds = 0;
    let totalPeers = 0;
    const allDiscoveredPeers: DiscoveredPeer[] = [];

    const announceList = async (list: TorrentTracker[]) => {
      await Promise.all(
        list.map(async (tracker) => {
          if (tracker.url.startsWith('http://') || tracker.url.startsWith('https://')) {
            db.updateTorrentTracker(torrentId, tracker.url, { status: 'updating', message: 'Announcing…' });
            try {
              const checkedUrl = await validateExternalHttpUrl(tracker.url);
              const announceUrl = new URL(checkedUrl.toString());
              const encodedHash = Array.from(infoHashBytes)
                .map((b) => `%${b.toString(16).padStart(2, '0')}`)
                .join('');
              const encodedPeer = Array.from(this.peerId)
                .map((b) => `%${b.toString(16).padStart(2, '0')}`)
                .join('');

              const query = `info_hash=${encodedHash}&peer_id=${encodedPeer}&port=${settings.incomingPort}&uploaded=${torrent.uploadedBytes}&downloaded=${torrent.downloadedBytes}&left=${left}&compact=1&numwant=50&event=started`;
              const sep = announceUrl.search ? '&' : '?';
              const fullUrl = `${announceUrl.origin}${announceUrl.pathname}${announceUrl.search}${sep}${query}`;
              const res = await this.fetchHttpTracker(fullUrl);
              workingCount++;
              totalSeeds = Math.max(totalSeeds, res.seeds);
              totalPeers = Math.max(totalPeers, res.peers);
              allDiscoveredPeers.push(...res.peerList);
              if (res.peerList.length > 0) {
                session.addPeers(res.peerList.map((p) => ({ ...p, source: 'tracker' })));
              }
              db.updateTorrentTracker(torrentId, tracker.url, {
                status: 'working',
                seeds: res.seeds,
                leechers: res.leechers,
                peers: res.peerList.length || res.peers,
                lastAnnounce: Date.now(),
                message: res.message,
              });
            } catch (err) {
              db.updateTorrentTracker(torrentId, tracker.url, {
                status: 'error',
                lastAnnounce: Date.now(),
                message: err instanceof Error ? err.message.slice(0, 120) : 'Tracker unreachable',
              });
            }
          } else if (tracker.url.startsWith('udp://')) {
            db.updateTorrentTracker(torrentId, tracker.url, { status: 'updating', message: 'UDP Announcing…' });
            try {
              const udpRes = await announceUdpTracker(
                tracker.url,
                infoHashBytes,
                this.peerId,
                torrent.downloadedBytes,
                left,
                torrent.uploadedBytes,
                settings.incomingPort || 6881,
              );
              workingCount++;
              totalSeeds = Math.max(totalSeeds, udpRes.seeds);
              totalPeers = Math.max(totalPeers, udpRes.seeds + udpRes.leechers, udpRes.peers.length);
              allDiscoveredPeers.push(...udpRes.peers);
              if (udpRes.peers.length > 0) {
                session.addPeers(udpRes.peers.map((p) => ({ ...p, source: 'tracker' })));
              }
              db.updateTorrentTracker(torrentId, tracker.url, {
                status: 'working',
                seeds: udpRes.seeds,
                leechers: udpRes.leechers,
                peers: udpRes.peers.length || (udpRes.seeds + udpRes.leechers),
                lastAnnounce: Date.now(),
                message: `UDP Announced (${udpRes.seeds}S / ${udpRes.leechers}L · ${udpRes.peers.length} endpoints)`,
              });
            } catch (err) {
              db.updateTorrentTracker(torrentId, tracker.url, {
                status: 'error',
                lastAnnounce: Date.now(),
                message: err instanceof Error ? err.message.slice(0, 120) : 'UDP tracker unreachable',
              });
            }
          }
        }),
      );
    };

    await announceList(torrent.trackers);

    // If all embedded trackers failed (e.g. legacy 2013-2020 .torrent files), auto-supplement live public trackers
    if (workingCount === 0 && !isPrivate) {
      const missingPublic = selectFallbackTrackers(
        torrent.trackers.map((t) => t.url),
        DEFAULT_PUBLIC_TRACKERS,
        false,
      );
      if (missingPublic.length > 0) {
        const addedTrackers: TorrentTracker[] = [];
        for (const url of missingPublic) {
          db.addTorrentTracker(torrentId, url);
          addedTrackers.push({
            url,
            tier: 99,
            status: 'idle',
            peers: 0,
            seeds: 0,
            leechers: 0,
            lastAnnounce: null,
            message: 'Auto-added live public tracker',
          });
        }
        this.onChange();
        await announceList(addedTrackers);
      }
    }

    const latest = db.getTorrent(torrentId);
    const totalTrackerCount = latest?.trackers.length ?? torrent.trackers.length;
    const dhtTotal = this.dhtPeerCounts.get(torrentId) ?? 0;
    const trackerStatus = workingCount > 0
      ? `Working (${workingCount}/${totalTrackerCount}) · ${allDiscoveredPeers.length + dhtTotal} peers`
      : !isPrivate && (settings.dhtEnabled || settings.lpdEnabled)
        ? dhtTotal > 0
          ? `DHT / LPD · ${dhtTotal} peer endpoints`
          : `Querying DHT (${this.dht.getKnownNodeCount()} nodes) & LAN…`
        : 'Searching for reachable trackers / peers';

    db.updateTorrent(torrentId, {
      seeds: totalSeeds,
      peers: Math.max(totalPeers, allDiscoveredPeers.length + dhtTotal),
      trackerStatus,
      status: torrent.status === 'metadata' && torrent.pieceCount > 0 ? 'downloading' : torrent.status,
    });
    this.onChange();
  }

  private async fetchHttpTracker(urlStr: string, redirectDepth = 0): Promise<{
    seeds: number;
    leechers: number;
    peers: number;
    peerList: DiscoveredPeer[];
    message: string;
  }> {
    const parsed = new URL(urlStr);
    const settings = db.getSettings();
    if (isProxyActiveFor(settings.proxy, 'torrents', parsed.hostname)) {
      const resp = await fetchUrlBuffer(urlStr, {
        scope: 'torrents',
        proxy: settings.proxy,
        timeoutMs: 8000,
        maxBytes: 2 * 1024 * 1024,
      });
      if (resp.statusCode >= 400) {
        throw new Error(`HTTP ${resp.statusCode}`);
      }
      const decoded = decodeBencode(new Uint8Array(resp.buffer));
      if (!(decoded instanceof Map)) {
        throw new Error('Invalid tracker response');
      }
      const failure = decoded.get('failure reason');
      if (failure instanceof Uint8Array) {
        throw new Error(Buffer.from(failure).toString('utf8'));
      }
      const complete = Number(decoded.get('complete') ?? 0) || 0;
      const incomplete = Number(decoded.get('incomplete') ?? 0) || 0;
      const peerList: DiscoveredPeer[] = [];
      const peersVal = decoded.get('peers');
      if (peersVal instanceof Uint8Array) {
        for (const p of parseCompactPeers(peersVal)) {
          peerList.push({ address: p.address, port: p.port });
        }
      }
      const peers6Val = decoded.get('peers6');
      if (peers6Val instanceof Uint8Array) {
        for (const p of parseCompactPeers6(peers6Val)) {
          peerList.push({ address: p.address, port: p.port });
        }
      }
      return {
        seeds: complete,
        leechers: incomplete,
        peers: peerList.length || complete + incomplete,
        peerList,
        message: 'Working (via proxy)',
      };
    }

    return new Promise((resolve, reject) => {
      const client = urlStr.startsWith('https://') ? https : http;
      const req = client.get(
        urlStr,
        {
          timeout: 7000,
          headers: {
            'User-Agent': 'RJSP-Download-Manager/1.23.0',
            Accept: '*/*',
          },
        },
        (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location && redirectDepth < 3) {
          res.resume();
          const nextTarget = new URL(res.headers.location, urlStr).toString();
          void validateExternalHttpUrl(nextTarget)
            .then((checked) => this.fetchHttpTracker(checked.toString(), redirectDepth + 1))
            .then(resolve)
            .catch(reject);
          return;
        }

        const chunks: Buffer[] = [];
        let totalLen = 0;
        let overflowed = false;
        res.on('data', (c: Buffer) => {
          totalLen += c.length;
          if (totalLen > 2 * 1024 * 1024) {
            overflowed = true;
            req.destroy(new Error('Tracker response too large'));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => {
          if (overflowed) return;
          if (status >= 400) {
            reject(new Error(`HTTP ${status}`));
            return;
          }
          const raw = Buffer.concat(chunks);
          try {
            const decoded = decodeBencode(new Uint8Array(raw));
            if (!(decoded instanceof Map)) {
              throw new Error('Invalid tracker response');
            }
            const failure = decoded.get('failure reason');
            if (failure instanceof Uint8Array) {
              throw new Error(new TextDecoder().decode(failure));
            }
            const seeds = typeof decoded.get('complete') === 'number' ? Number(decoded.get('complete')) : 0;
            const leechers = typeof decoded.get('incomplete') === 'number' ? Number(decoded.get('incomplete')) : 0;

            const peerList: DiscoveredPeer[] = [];
            const peersVal = decoded.get('peers');
            if (peersVal instanceof Uint8Array) {
              peerList.push(...parseCompactPeers(peersVal));
            } else if (Array.isArray(peersVal)) {
              for (const entry of peersVal) {
                if (entry instanceof Map) {
                  const ipVal = entry.get('ip');
                  const portVal = entry.get('port');
                  if (ipVal instanceof Uint8Array && typeof portVal === 'number') {
                    peerList.push({ address: new TextDecoder().decode(ipVal), port: portVal });
                  }
                }
              }
            }
            const peers6Val = decoded.get('peers6');
            if (peers6Val instanceof Uint8Array) {
              peerList.push(...parseCompactPeers6(peers6Val));
            }

            const total = Math.max(seeds + leechers, peerList.length);
            resolve({
              seeds,
              leechers,
              peers: total,
              peerList,
              message: total > 0
                ? `Announced (${seeds}S / ${leechers}L · ${peerList.length} endpoints)`
                : 'Announced (0 peers reported)',
            });
          } catch (err) {
            reject(err instanceof Error ? err : new Error('Failed to parse tracker response'));
          }
        });
      });
      req.on('timeout', () => req.destroy(new Error('Tracker timeout')));
      req.on('error', reject);
    });
  }

  pauseTorrent(id: string): void {
    const session = this.sessions.get(id);
    if (session) {
      session.stop();
      this.sessions.delete(id);
    }
    db.updateTorrent(id, { status: 'paused', downSpeedBps: 0, upSpeedBps: 0, etaSeconds: null });
    this.enforceQueue();
    this.onChange();
  }

  resumeTorrent(id: string): void {
    const t = db.getTorrent(id);
    if (!t) return;
    if (t.status === 'checking') return;
    const settings = db.getSettings();
    const isComplete = t.downloadedBytes >= t.totalBytes && t.totalBytes > 0;
    if (!isComplete && this.getActiveDownloadingCount() >= Math.max(1, settings.maxActiveTorrents || 4)) {
      db.updateTorrent(id, { status: 'queued', trackerStatus: 'Queued by active torrent limit' });
      this.onChange();
      return;
    }
    const nextStatus = t.pieceCount === 0 ? 'metadata' : isComplete ? 'seeding' : 'downloading';
    db.updateTorrent(id, { status: nextStatus });
    const updated = db.getTorrent(id)!;
    this.ensureSession(updated);
    this.onChange();
    void this.announceTrackers(id);
  }

  setFilePriority(torrentId: string, fileIndex: number, priority: FilePriority): void {
    db.updateTorrentFilePriority(torrentId, fileIndex, priority);
    this.sessions.get(torrentId)?.setFilePriority(fileIndex, priority);
    this.onChange();
  }

  setSequential(torrentId: string, sequential: boolean): void {
    db.updateTorrent(torrentId, { sequential });
    this.sessions.get(torrentId)?.setSequential(sequential);
    this.onChange();
  }

  setSeedingLimits(torrentId: string, ratioLimit: number, seedTimeLimitMinutes: number): void {
    const cleanRatio = Math.max(0, ratioLimit);
    const cleanMins = Math.max(0, Math.round(seedTimeLimitMinutes));
    db.updateTorrent(torrentId, {
      ratioLimit: cleanRatio,
      seedTimeLimitMinutes: cleanMins,
    });
    this.sessions.get(torrentId)?.setSeedingLimits(cleanRatio, cleanMins);
    this.onChange();
  }

  setTorrentSpeedLimits(torrentId: string, downLimitKbps: number, upLimitKbps: number): void {
    const cleanDown = Math.max(0, Math.round(downLimitKbps));
    const cleanUp = Math.max(0, Math.round(upLimitKbps));
    db.updateTorrent(torrentId, { downLimitKbps: cleanDown, upLimitKbps: cleanUp });
    this.sessions.get(torrentId)?.setSpeedLimits(cleanDown, cleanUp);
    this.onChange();
  }

  async forceRecheck(id: string): Promise<{ verifiedPieces: number; totalPieces: number; downloadedBytes: number }> {
    if (this.checkingIds.has(id)) {
      throw new Error('Recheck already in progress for this torrent.');
    }
    const t = db.getTorrent(id);
    if (!t) throw new Error('Torrent not found.');
    if (t.pieceCount <= 0 || t.pieceLength <= 0) {
      throw new Error('Torrent metadata has not resolved yet.');
    }
    const cache = this.getMetaCachePaths(t.infoHash);
    if (!fs.existsSync(cache.piecesPath)) {
      throw new Error('Piece hash table is unavailable for verification.');
    }
    const piecesRaw = fs.readFileSync(cache.piecesPath);
    if (piecesRaw.length < t.pieceCount * 20) {
      throw new Error('Piece hash table is incomplete.');
    }

    const wasActive = t.status === 'downloading' || t.status === 'seeding';
    this.checkingIds.add(id);
    const existingSession = this.sessions.get(id);
    if (existingSession) {
      existingSession.stop();
      this.sessions.delete(id);
    }

    db.updateTorrent(id, {
      status: 'checking',
      downSpeedBps: 0,
      upSpeedBps: 0,
      etaSeconds: null,
      trackerStatus: 'Verifying pieces on disk…',
    });
    this.onChange();

    try {
      const rootResolved = path.resolve(t.savePath);
      const spans: Array<{ fileIndex: number; diskPath: string; offsetStart: number; offsetEnd: number; sizeBytes: number }> = [];
      let offset = 0;
      for (const f of t.files) {
        const safeRelParts = f.path
          .split(/[\\/]+/)
          .filter((part) => part && part !== '.' && part !== '..')
          .map((part) => sanitizeFilename(part));
        const cleanParts = safeRelParts.length > 0 ? safeRelParts : [sanitizeFilename(`file_${f.fileIndex}`)];
        const candidate = path.resolve(rootResolved, ...cleanParts);
        const diskPath =
          candidate === rootResolved || candidate.startsWith(rootResolved + path.sep)
            ? candidate
            : path.join(rootResolved, sanitizeFilename(`file_${f.fileIndex}`));
        spans.push({
          fileIndex: f.fileIndex,
          diskPath,
          offsetStart: offset,
          offsetEnd: offset + f.sizeBytes,
          sizeBytes: f.sizeBytes,
        });
        offset += f.sizeBytes;
      }

      const haveBuf = Buffer.alloc(Math.ceil(t.pieceCount / 8));
      let verifiedPieces = 0;
      let verifiedBytes = 0;
      const openFds = new Map<string, fs.promises.FileHandle>();

      try {
        for (let p = 0; p < t.pieceCount; p++) {
          const pieceBytes = p === t.pieceCount - 1 ? Math.max(0, t.totalBytes - p * t.pieceLength) : t.pieceLength;
          if (pieceBytes <= 0) continue;
          const pieceStart = p * t.pieceLength;
          const pieceEnd = pieceStart + pieceBytes;
          const pieceBuf = Buffer.alloc(pieceBytes);
          let hasAllData = true;

          for (const span of spans) {
            if (span.offsetEnd <= pieceStart || span.offsetStart >= pieceEnd) continue;
            if (!fs.existsSync(span.diskPath)) {
              hasAllData = false;
              break;
            }
            const overlapStart = Math.max(pieceStart, span.offsetStart);
            const overlapEnd = Math.min(pieceEnd, span.offsetEnd);
            const readLen = overlapEnd - overlapStart;
            let fd = openFds.get(span.diskPath);
            if (!fd) {
              fd = await fs.promises.open(span.diskPath, 'r');
              openFds.set(span.diskPath, fd);
            }
            const { bytesRead } = await fd.read(pieceBuf, overlapStart - pieceStart, readLen, overlapStart - span.offsetStart);
            if (bytesRead < readLen) {
              hasAllData = false;
              break;
            }
          }

          if (!hasAllData) continue;
          const expectedHash = piecesRaw.subarray(p * 20, p * 20 + 20);
          const actualHash = crypto.createHash('sha1').update(pieceBuf).digest();
          if (actualHash.equals(expectedHash)) {
            haveBuf[Math.floor(p / 8)] |= 1 << (7 - (p % 8));
            verifiedPieces++;
            verifiedBytes += pieceBytes;
          }
        }
      } finally {
        for (const fd of openFds.values()) {
          await fd.close().catch(() => {});
        }
      }

      verifiedBytes = Math.min(t.totalBytes, verifiedBytes);
      fs.writeFileSync(cache.havePath, haveBuf);

      const slots = Math.min(256, t.pieceCount);
      const displayBytes = new Uint8Array(Math.ceil(slots / 8));
      for (let s = 0; s < slots; s++) {
        const mappedPiece = Math.floor((s / slots) * t.pieceCount);
        if ((haveBuf[Math.floor(mappedPiece / 8)] & (1 << (7 - (mappedPiece % 8)))) !== 0) {
          displayBytes[Math.floor(s / 8)] |= 1 << (7 - (s % 8));
        }
      }
      const piecesHex = Buffer.from(displayBytes).toString('hex');

      const fileUpdates = new Map<number, number>();
      for (const span of spans) {
        if (span.sizeBytes <= 0) {
          fileUpdates.set(span.fileIndex, 0);
          continue;
        }
        const firstP = Math.floor(span.offsetStart / t.pieceLength);
        const lastP = Math.floor((span.offsetEnd - 1) / t.pieceLength);
        let fb = 0;
        for (let p = firstP; p <= lastP; p++) {
          if ((haveBuf[Math.floor(p / 8)] & (1 << (7 - (p % 8)))) === 0) continue;
          const pStart = p * t.pieceLength;
          const pEnd = Math.min(t.totalBytes, pStart + t.pieceLength);
          fb += Math.max(0, Math.min(pEnd, span.offsetEnd) - Math.max(pStart, span.offsetStart));
        }
        fileUpdates.set(span.fileIndex, fb);
      }
      db.updateTorrentFilesBatch(id, fileUpdates);

      const isComplete = verifiedBytes >= t.totalBytes && t.totalBytes > 0;
      db.updateTorrent(id, {
        downloadedBytes: verifiedBytes,
        piecesHex,
        completedAt: isComplete ? t.completedAt ?? Date.now() : null,
        status: isComplete ? 'seeding' : 'paused',
        trackerStatus: `Recheck complete: ${verifiedPieces}/${t.pieceCount} pieces valid`,
      });
      this.onChange();

      if (wasActive) {
        this.resumeTorrent(id);
      } else {
        this.enforceQueue();
      }
      return { verifiedPieces, totalPieces: t.pieceCount, downloadedBytes: verifiedBytes };
    } finally {
      this.checkingIds.delete(id);
    }
  }

  addTracker(torrentId: string, url: string): void {
    const trimmed = url.trim();
    if (!/^(udp|http|https|ws|wss):\/\//i.test(trimmed)) {
      throw new Error('Tracker URL must start with udp://, http://, or https://.');
    }
    db.addTorrentTracker(torrentId, trimmed);
    this.onChange();
    void this.announceTrackers(torrentId);
  }

  removeTorrent(id: string, deleteFiles: boolean): void {
    const session = this.sessions.get(id);
    if (session) {
      session.stop();
      this.sessions.delete(id);
    }
    this.lastAnnounceAt.delete(id);
    const t = db.getTorrent(id);
    if (t) {
      const cache = this.getMetaCachePaths(t.infoHash);
      fs.rmSync(cache.infoPath, { force: true });
      fs.rmSync(cache.piecesPath, { force: true });
      fs.rmSync(cache.torrentPath, { force: true });
      fs.rmSync(cache.havePath, { force: true });
      this.knownTorrentFiles.delete(t.infoHash.toLowerCase());
      this.lpd.unregisterInfoHash(t.infoHash);
      this.dhtPeerCounts.delete(id);
      if (deleteFiles && t.savePath) {
        try {
          const settings = db.getSettings();
          const roots = [DATA_DIR, DEFAULT_DOWNLOADS_DIR, settings.defaultDownloadDir, settings.defaultTorrentDir].filter(Boolean);
          const safeSavePath = assertAllowedStorageDir(t.savePath, roots);
          if (fs.existsSync(safeSavePath)) fs.rmSync(safeSavePath, { recursive: true, force: true });
        } catch {
          // Refuse to delete paths outside permitted storage roots
        }
      }
    }
    db.deleteTorrent(id);
    this.enforceQueue();
    this.onChange();
  }

  pauseAll(): void {
    for (const t of db.listTorrents()) {
      if (t.status !== 'paused') this.pauseTorrent(t.id);
    }
  }

  shutdown(): void {
    if (this.reannounceTimer) {
      clearInterval(this.reannounceTimer);
      this.reannounceTimer = null;
    }
    if (this.watchTimer) {
      clearInterval(this.watchTimer);
      this.watchTimer = null;
    }
    for (const session of this.sessions.values()) {
      session.stop();
    }
    this.sessions.clear();
    this.dht.stop();
    this.lpd.stop();
    this.incomingServer?.close();
  }
}

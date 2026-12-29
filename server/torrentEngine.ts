import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import { parseTorrentBuffer } from '../src/shared/bencode';
import type { FilePriority, TorrentItem, TorrentTracker } from '../src/shared/types';
import { buildMagnetUri, parseMagnetUri, sanitizeFilename } from '../src/shared/utils';
import { db, DEFAULT_DOWNLOADS_DIR } from './database';
import { assertInsideDirectory, validateExternalHttpUrl } from './security';

/**
 * BitTorrent metadata & tracker engine.
 * - Real BEncode .torrent file parsing + SHA-1 info hash calculation.
 * - Real Magnet URI parsing.
 * - Real HTTP/HTTPS BEP-3 tracker scrape/announce attempts (zero simulated peers or fake speeds).
 * - Selective file priority persistence, sequential toggle, seeding ratio/time policies.
 * - Full peer-wire / DHT / PEX / LPD transfer requires the native desktop runtime
 *   (or outbound TCP/UDP port access); statuses are reported honestly.
 */
export class TorrentEngine {
  private onChange: () => void;
  private peerId: Buffer;

  constructor(onChange: () => void) {
    this.onChange = onChange;
    this.peerId = Buffer.concat([Buffer.from('-VK0100-'), crypto.randomBytes(12)]);
  }

  getEngineAvailability(): { available: boolean; note: string } {
    return {
      available: true,
      note: 'Metadata parser (.torrent / Magnet) and HTTP/HTTPS tracker client active. Full TCP/UDP DHT/PEX peer swarm transport operates in the native Windows desktop build with open listening port.',
    };
  }

  getTotalDownSpeedBps(): number {
    return db.listTorrents().reduce((sum, t) => sum + t.downSpeedBps, 0);
  }

  getTotalUpSpeedBps(): number {
    return db.listTorrents().reduce((sum, t) => sum + t.upSpeedBps, 0);
  }

  async addMagnet(magnetUri: string, options?: { sequential?: boolean; ratioLimit?: number; seedTimeLimitMinutes?: number }): Promise<TorrentItem> {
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
    const savePath = path.join(settings.defaultTorrentDir, sanitizeFilename(parsed.name));
    fs.mkdirSync(savePath, { recursive: true });

    const trackers: TorrentTracker[] = parsed.trackers.map((url, idx) => ({
      url,
      tier: idx,
      status: 'idle',
      peers: 0,
      seeds: 0,
      leechers: 0,
      lastAnnounce: null,
      message: 'Queued for announce',
    }));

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
      status: 'metadata',
      trackerStatus: trackers.length > 0 ? 'Contacting trackers…' : 'No trackers specified (DHT required)',
      sequential: Boolean(options?.sequential),
      ratioLimit: options?.ratioLimit ?? settings.defaultSeedingRatio,
      seedTimeLimitMinutes: options?.seedTimeLimitMinutes ?? settings.defaultSeedingTimeMinutes,
      pieceLength: 0,
      pieceCount: 0,
      piecesHex: '',
      errorMessage: null,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      files: [],
      trackers,
    };

    db.insertTorrent(item);
    this.onChange();

    // Perform real tracker announce attempts in the background (no fake data!)
    void this.announceTrackers(id);

    return db.getTorrent(id)!;
  }

  async addTorrentBuffer(buffer: Buffer, options?: { sequential?: boolean; ratioLimit?: number; seedTimeLimitMinutes?: number }): Promise<TorrentItem> {
    const parsed = parseTorrentBuffer(new Uint8Array(buffer));
    const infoSlice = buffer.subarray(parsed.infoStart, parsed.infoEnd);
    const infoHash = crypto.createHash('sha1').update(infoSlice).digest('hex').toLowerCase();

    const existing = db.findTorrentByHash(infoHash);
    if (existing) {
      throw new Error(`Torrent "${existing.name}" is already in your list.`);
    }

    const settings = db.getSettings();
    const id = `tor_${crypto.randomUUID().slice(0, 12)}`;
    const now = Date.now();
    const savePath = path.join(settings.defaultTorrentDir, sanitizeFilename(parsed.name));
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

    const trackers: TorrentTracker[] = parsed.trackers.map((url, idx) => ({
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
      status: 'queued',
      trackerStatus: trackers.length > 0 ? 'Contacting trackers…' : 'No trackers listed',
      sequential: Boolean(options?.sequential),
      ratioLimit: options?.ratioLimit ?? settings.defaultSeedingRatio,
      seedTimeLimitMinutes: options?.seedTimeLimitMinutes ?? settings.defaultSeedingTimeMinutes,
      pieceLength: parsed.pieceLength,
      pieceCount: parsed.pieceCount,
      piecesHex: emptyPiecesHex,
      errorMessage: null,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      files,
      trackers,
    };

    db.insertTorrent(item);
    this.onChange();

    void this.announceTrackers(id);
    return db.getTorrent(id)!;
  }

  async announceTrackers(torrentId: string): Promise<void> {
    const torrent = db.getTorrent(torrentId);
    if (!torrent || torrent.status === 'paused') return;

    const settings = db.getSettings();
    let workingCount = 0;
    let totalSeeds = 0;
    let totalPeers = 0;

    for (const tracker of torrent.trackers) {
      if (tracker.url.startsWith('http://') || tracker.url.startsWith('https://')) {
        db.updateTorrentTracker(torrentId, tracker.url, { status: 'updating', message: 'Announcing…' });
        try {
          const checkedUrl = await validateExternalHttpUrl(tracker.url);
          const announceUrl = new URL(checkedUrl.toString());
          const infoHashBytes = Buffer.from(torrent.infoHash, 'hex');
          const encodedHash = Array.from(infoHashBytes)
            .map((b) => `%${b.toString(16).padStart(2, '0')}`)
            .join('');
          const encodedPeer = Array.from(this.peerId)
            .map((b) => `%${b.toString(16).padStart(2, '0')}`)
            .join('');

          const query = `info_hash=${encodedHash}&peer_id=${encodedPeer}&port=${settings.incomingPort}&uploaded=0&downloaded=0&left=${Math.max(0, torrent.totalBytes)}&compact=1&event=started`;
          const fullUrl = `${announceUrl.origin}${announceUrl.pathname}?${query}`;
          const res = await this.fetchHttpTracker(fullUrl);
          workingCount++;
          totalSeeds = Math.max(totalSeeds, res.seeds);
          totalPeers = Math.max(totalPeers, res.peers);
          db.updateTorrentTracker(torrentId, tracker.url, {
            status: 'working',
            seeds: res.seeds,
            leechers: res.leechers,
            peers: res.peers,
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
        db.updateTorrentTracker(torrentId, tracker.url, {
          status: 'idle',
          lastAnnounce: Date.now(),
          message: 'UDP BEP-15 tracker requires native Windows desktop socket access',
        });
      }
    }

    const trackerStatus = workingCount > 0
      ? `Working (${workingCount}/${torrent.trackers.length})`
      : 'Waiting for peers (native port / outbound UDP required)';

    db.updateTorrent(torrentId, {
      seeds: totalSeeds,
      peers: totalPeers,
      trackerStatus,
      status: torrent.status === 'metadata' ? 'queued' : torrent.status,
    });
    this.onChange();
  }

  private async fetchHttpTracker(urlStr: string): Promise<{ seeds: number; leechers: number; peers: number; message: string }> {
    return new Promise((resolve, reject) => {
      const client = urlStr.startsWith('https://') ? https : http;
      const req = client.get(urlStr, { timeout: 6000 }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          if ((res.statusCode ?? 0) >= 400) {
            reject(new Error(`HTTP ${res.statusCode}`));
            return;
          }
          const body = Buffer.concat(chunks).toString('latin1');
          const completeMatch = body.match(/8:completei(\d+)e/);
          const incompleteMatch = body.match(/10:incompletei(\d+)e/);
          const seeds = completeMatch ? Number(completeMatch[1]) : 0;
          const leechers = incompleteMatch ? Number(incompleteMatch[1]) : 0;
          resolve({
            seeds,
            leechers,
            peers: seeds + leechers,
            message: seeds + leechers > 0 ? `Announced (${seeds}S / ${leechers}L)` : 'Announced (0 peers reported)',
          });
        });
      });
      req.on('timeout', () => req.destroy(new Error('Tracker timeout')));
      req.on('error', reject);
    });
  }

  pauseTorrent(id: string): void {
    db.updateTorrent(id, { status: 'paused', downSpeedBps: 0, upSpeedBps: 0, etaSeconds: null });
    this.onChange();
  }

  resumeTorrent(id: string): void {
    const t = db.getTorrent(id);
    if (!t) return;
    db.updateTorrent(id, { status: t.downloadedBytes >= t.totalBytes && t.totalBytes > 0 ? 'seeding' : 'queued' });
    this.onChange();
    void this.announceTrackers(id);
  }

  setFilePriority(torrentId: string, fileIndex: number, priority: FilePriority): void {
    db.updateTorrentFilePriority(torrentId, fileIndex, priority);
    this.onChange();
  }

  setSequential(torrentId: string, sequential: boolean): void {
    db.updateTorrent(torrentId, { sequential });
    this.onChange();
  }

  setSeedingLimits(torrentId: string, ratioLimit: number, seedTimeLimitMinutes: number): void {
    db.updateTorrent(torrentId, {
      ratioLimit: Math.max(0, ratioLimit),
      seedTimeLimitMinutes: Math.max(0, Math.round(seedTimeLimitMinutes)),
    });
    this.onChange();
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
    const t = db.getTorrent(id);
    if (t && deleteFiles && t.savePath) {
      try {
        const safe = assertInsideDirectory(DEFAULT_DOWNLOADS_DIR, t.savePath);
        if (fs.existsSync(safe)) fs.rmSync(safe, { recursive: true, force: true });
      } catch {
        // Refuse to delete paths outside downloads root
      }
    }
    db.deleteTorrent(id);
    this.onChange();
  }

  pauseAll(): void {
    for (const t of db.listTorrents()) {
      if (t.status !== 'paused') this.pauseTorrent(t.id);
    }
  }
}

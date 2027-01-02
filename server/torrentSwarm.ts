import crypto from 'node:crypto';
import dgram from 'node:dgram';
import dns from 'node:dns';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import {
  bencode,
  decodeBencode,
  decodeBencodeWithOffset,
  parseCompactPeers,
  parseCompactPeers6,
  parseInfoDict,
} from '../src/shared/bencode';
import type { FilePriority, ProxySettings, SpeedSample, TorrentFileItem, TorrentPeer } from '../src/shared/types';
import { computeEtaSeconds, sanitizeFilename } from '../src/shared/utils';
import { fetchUrlBuffer, isProxyActiveFor } from './proxyAgent';
import { validateExternalHttpUrl } from './security';

const BLOCK_SIZE = 16384;
const METADATA_PIECE_SIZE = 16384;
const BT_PROTOCOL = 'BitTorrent protocol';
const CONNECT_HANDSHAKE_TIMEOUT_MS = 7500;
const IDLE_PEER_TIMEOUT_MS = 90000;
const KEEPALIVE_INTERVAL_MS = 45000;
const IN_FLIGHT_TIMEOUT_MS = 10000;
const STALE_PIECE_BUFFER_MS = 45000;
const METADATA_REQ_TIMEOUT_MS = 5000;

export interface DiscoveredPeer {
  address: string;
  port: number;
  source?: string;
}

export interface UdpTrackerResponse {
  seeds: number;
  leechers: number;
  interval: number;
  peers: DiscoveredPeer[];
}

export function formatPeerKey(address: string, port: number): string {
  const clean = address.trim();
  return clean.includes(':') && !clean.startsWith('[') ? `[${clean}]:${port}` : `${clean}:${port}`;
}

export async function announceUdpTracker(
  trackerUrl: string,
  infoHash: Buffer,
  peerId: Buffer,
  downloaded: number,
  left: number,
  uploaded: number,
  port: number,
): Promise<UdpTrackerResponse> {
  const parsed = new URL(trackerUrl);
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  const trackerPort = Number(parsed.port || '80');
  if (!host || !trackerPort) throw new Error('Invalid UDP tracker URL');

  let targetAddress = host;
  let family: 4 | 6 = net.isIPv6(host) ? 6 : 4;
  if (net.isIP(host) === 0) {
    const records = await dns.promises.lookup(host, { all: true });
    if (!records || records.length === 0) {
      throw new Error(`Could not resolve tracker host ${host}`);
    }
    const ipv4 = records.find((r) => r.family === 4);
    const chosen = ipv4 ?? records[0];
    targetAddress = chosen.address;
    family = chosen.family === 6 ? 6 : 4;
  }

  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket(family === 6 ? 'udp6' : 'udp4');
    let settled = false;
    let stage: 'connect' | 'announce' = 'connect';
    const txId = crypto.randomInt(0, 0x7fffffff);

    const buildConnectReq = () => {
      const connectReq = Buffer.alloc(16);
      connectReq.writeBigUInt64BE(0x41727101980n, 0);
      connectReq.writeUInt32BE(0, 8);
      connectReq.writeUInt32BE(txId, 12);
      return connectReq;
    };

    const retryTimer = setTimeout(() => {
      if (!settled && stage === 'connect') {
        try {
          socket.send(buildConnectReq(), trackerPort, targetAddress);
        } catch {
          // ignore
        }
      }
    }, 2500);

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        clearTimeout(retryTimer);
        try {
          socket.close();
        } catch {
          // ignore
        }
        reject(new Error('UDP tracker timed out'));
      }
    }, 6000);

    const finish = (err: Error | null, result?: UdpTrackerResponse) => {
      if (settled) return;
      settled = true;
      clearTimeout(retryTimer);
      clearTimeout(timer);
      try {
        socket.close();
      } catch {
        // ignore
      }
      if (err) reject(err);
      else resolve(result!);
    };

    socket.on('error', (err) => finish(err));

    socket.on('message', (msg) => {
      if (msg.length < 8) return;
      const action = msg.readUInt32BE(0);
      const rxTxId = msg.readUInt32BE(4);
      if (rxTxId !== txId) return;

      if (action === 3) {
        const reason = msg.subarray(8).toString('utf8');
        finish(new Error(reason || 'UDP tracker error'));
        return;
      }

      if (stage === 'connect' && action === 0 && msg.length >= 16) {
        clearTimeout(retryTimer);
        const connId = msg.subarray(8, 16);
        stage = 'announce';

        const req = Buffer.alloc(98);
        connId.copy(req, 0);
        req.writeUInt32BE(1, 8); // action: announce
        req.writeUInt32BE(txId, 12);
        infoHash.copy(req, 16);
        peerId.copy(req, 36);
        req.writeBigUInt64BE(BigInt(Math.max(0, Math.floor(downloaded))), 56);
        req.writeBigUInt64BE(BigInt(Math.max(0, Math.floor(left))), 64);
        req.writeBigUInt64BE(BigInt(Math.max(0, Math.floor(uploaded))), 72);
        req.writeUInt32BE(2, 80); // event: started
        req.writeUInt32BE(0, 84); // IP default
        req.writeUInt32BE(crypto.randomInt(0, 0x7fffffff), 88); // key
        req.writeInt32BE(50, 92); // num_want
        req.writeUInt16BE(port & 0xffff, 96);

        socket.send(req, trackerPort, targetAddress);
        return;
      }

      if (stage === 'announce' && action === 1 && msg.length >= 20) {
        const interval = msg.readUInt32BE(8);
        const leechers = msg.readUInt32BE(12);
        const seeds = msg.readUInt32BE(16);
        const body = msg.subarray(20);
        const peers = family === 6 ? parseCompactPeers6(body) : parseCompactPeers(body);
        finish(null, { seeds, leechers, interval, peers });
      }
    });

    // BEP-15 Connect Request
    socket.send(buildConnectReq(), trackerPort, targetAddress);
  });
}

function decodePeerClientName(peerId: Buffer): string {
  const s = peerId.toString('ascii');
  if (s.startsWith('-VK')) return `RJSP/Vektor ${s.slice(3, 7)}`;
  if (s.startsWith('-qB')) return `qBittorrent ${s.slice(3, 7)}`;
  if (s.startsWith('-TR')) return `Transmission ${s.slice(3, 7)}`;
  if (s.startsWith('-UT')) return `uTorrent ${s.slice(3, 7)}`;
  if (s.startsWith('-DE')) return `Deluge ${s.slice(3, 7)}`;
  if (s.startsWith('-AZ')) return `Vuze ${s.slice(3, 7)}`;
  if (s.startsWith('-LT') || s.startsWith('-lt')) return `libtorrent ${s.slice(3, 7)}`;
  if (s.startsWith('-BT')) return `BitTorrent ${s.slice(3, 7)}`;
  if (s.startsWith('-WW')) return `WebTorrent ${s.slice(3, 7)}`;
  return s.slice(0, 8).replace(/[^\x20-\x7e]/g, '.') || 'BitTorrent Peer';
}

function priorityToRank(priority: FilePriority): number {
  switch (priority) {
    case 'skip':
      return 0;
    case 'low':
      return 1;
    case 'normal':
      return 2;
    case 'high':
      return 3;
  }
}

interface ActivePeerConn {
  key: string;
  address: string;
  port: number;
  source: string;
  socket: net.Socket;
  connectTimer: NodeJS.Timeout | null;
  handshakeDone: boolean;
  remoteExtSupported: boolean;
  remoteUtMetadataId: number | null;
  remoteUtPexId: number | null;
  metadataSize: number;
  peerId: Buffer | null;
  client: string;
  chokedByRemote: boolean;
  amChokingRemote: boolean;
  amInterested: boolean;
  remoteInterested: boolean;
  bitfield: Uint8Array;
  haveCount: number;
  inFlight: Map<string, number>; // `${pieceIndex}:${blockOffset}` -> requestedAt
  downBytesTick: number;
  upBytesTick: number;
  downSpeedBps: number;
  upSpeedBps: number;
  lastTxAt: number;
  rxBuffer: Buffer;
  outgoing: boolean;
  throttledPaused: boolean;
}

interface WebSeedWorker {
  url: string;
  activePiece: number | null;
  downBytesTick: number;
  downSpeedBps: number;
  backoffUntil: number;
  errorCount: number;
}

interface PeerDialStat {
  failCount: number;
  lastTryAt: number;
  nextRetryAt: number;
}

interface FileSpan {
  fileIndex: number;
  relPath: string;
  diskPath: string;
  offsetStart: number;
  offsetEnd: number; // exclusive
  priority: FilePriority;
}

export interface SwarmSessionCallbacks {
  getSettings: () => {
    maxGlobalConnections: number;
    lowResourceMode: boolean;
    pexEnabled: boolean;
    globalUploadLimitKbps: number;
    incomingPort: number;
    proxy?: ProxySettings;
  };
  onMetadataResolved: (meta: {
    name: string;
    totalBytes: number;
    pieceLength: number;
    pieceCount: number;
    piecesHex: string;
    files: Array<{ fileIndex: number; path: string; sizeBytes: number }>;
    infoBytes: Buffer;
    piecesRaw: Buffer;
  }) => void;
  onProgress: (patch: {
    downloadedBytes: number;
    uploadedBytes: number;
    downSpeedBps: number;
    upSpeedBps: number;
    etaSeconds: number | null;
    seeds: number;
    peers: number;
    availability: number;
    piecesHex: string;
    status?: 'metadata' | 'downloading' | 'seeding' | 'completed';
    completedAt?: number | null;
    fileDownloadedBytes: Map<number, number>;
  }) => void;
  onPeersDiscovered: (peers: DiscoveredPeer[]) => void;
  onCompletedHistory: () => void;
  onSaveHavePieces?: (havePieces: Buffer) => void;
}

export class TorrentSwarmSession {
  readonly torrentId: string;
  readonly infoHashHex: string;
  readonly infoHashBuf: Buffer;
  readonly peerId: Buffer;
  private torrentName: string;
  private savePath: string;
  private totalBytes: number;
  private pieceLength: number;
  private pieceCount: number;
  private piecesRaw: Buffer = Buffer.alloc(0);
  private infoBytes: Buffer | null = null;
  private sequential: boolean;
  private ratioLimit: number;
  private seedTimeLimitMinutes: number;
  private downLimitKbps = 0;
  private upLimitKbps = 0;
  private downBytesThisSecond = 0;
  private upBytesThisSecond = 0;
  private completedAt: number | null;
  private downloadedBytes = 0;
  private uploadedBytes = 0;

  private fileSpans: FileSpan[] = [];
  private havePieces: Uint8Array = new Uint8Array(0);
  private piecePriorities: Uint8Array = new Uint8Array(0);
  private pieceAvailability: Uint16Array = new Uint16Array(0);
  private ensuredDirs = new Set<string>();
  private fileHandlePool = new Map<string, { handle: fs.promises.FileHandle; mode: 'r' | 'r+' }>();
  private fileHandleOpening = new Map<string, Promise<fs.promises.FileHandle>>();
  private readonly maxOpenFileHandles = 16;
  private pieceBuffers = new Map<
    number,
    { buf: Buffer; receivedBlocks: Set<number>; totalBlocks: number; lastActivity: number }
  >();
  private globalBlockRequested = new Map<string, number>();

  // BEP-19 HTTP/HTTPS web seeds
  private webSeeds: WebSeedWorker[] = [];
  private webSeedPiecesInFlight = new Set<number>();

  // Magnet metadata assembly
  private metadataPieces = new Map<number, Buffer>();
  private expectedMetadataSize = 0;
  private requestedMetadataAt = new Map<number, number>();

  private knownPeers = new Map<string, DiscoveredPeer>();
  private peerStats = new Map<string, PeerDialStat>();
  private activePeers = new Map<string, ActivePeerConn>();
  private speedHistory: SpeedSample[] = [];
  private currentDownBps = 0;
  private currentUpBps = 0;
  private dialScheduled = false;
  private tickTimer: NodeJS.Timeout | null = null;
  private stopped = false;
  private callbacks: SwarmSessionCallbacks;

  constructor(opts: {
    torrentId: string;
    torrentName?: string;
    infoHash: string;
    peerId: Buffer;
    savePath: string;
    totalBytes: number;
    pieceLength: number;
    pieceCount: number;
    piecesRaw?: Buffer;
    infoBytes?: Buffer | null;
    havePieces?: Uint8Array | Buffer | null;
    files: TorrentFileItem[];
    sequential: boolean;
    ratioLimit: number;
    seedTimeLimitMinutes: number;
    downLimitKbps?: number;
    upLimitKbps?: number;
    webSeeds?: string[];
    completedAt: number | null;
    downloadedBytes: number;
    uploadedBytes: number;
    alreadyComplete?: boolean;
    callbacks: SwarmSessionCallbacks;
  }) {
    this.torrentId = opts.torrentId;
    this.torrentName = opts.torrentName || path.basename(opts.savePath) || opts.infoHash;
    this.infoHashHex = opts.infoHash.toLowerCase();
    this.infoHashBuf = Buffer.from(this.infoHashHex, 'hex');
    this.peerId = opts.peerId;
    this.savePath = path.resolve(opts.savePath);
    this.totalBytes = opts.totalBytes;
    this.pieceLength = opts.pieceLength;
    this.pieceCount = opts.pieceCount;
    if (opts.piecesRaw) this.piecesRaw = opts.piecesRaw;
    this.infoBytes = opts.infoBytes ?? null;
    this.sequential = opts.sequential;
    this.ratioLimit = opts.ratioLimit;
    this.seedTimeLimitMinutes = opts.seedTimeLimitMinutes;
    this.downLimitKbps = Math.max(0, opts.downLimitKbps ?? 0);
    this.upLimitKbps = Math.max(0, opts.upLimitKbps ?? 0);
    this.webSeeds = (opts.webSeeds ?? [])
      .filter((u) => /^https?:\/\//i.test(u.trim()))
      .slice(0, 8)
      .map((url) => ({
        url: url.trim(),
        activePiece: null,
        downBytesTick: 0,
        downSpeedBps: 0,
        backoffUntil: 0,
        errorCount: 0,
      }));
    this.completedAt = opts.completedAt;
    this.downloadedBytes = opts.downloadedBytes;
    this.uploadedBytes = opts.uploadedBytes;
    this.callbacks = opts.callbacks;

    if (this.pieceCount > 0) {
      this.initPieceStructures(opts.files);
      if (opts.alreadyComplete || (this.totalBytes > 0 && this.downloadedBytes >= this.totalBytes)) {
        for (let i = 0; i < this.pieceCount; i++) {
          this.markHavePiece(i);
        }
      } else if (opts.havePieces && opts.havePieces.length === this.havePieces.length) {
        this.havePieces.set(opts.havePieces);
        this.downloadedBytes = this.recomputeDownloadedBytesFromPieces();
      }
    }
  }

  private initPieceStructures(files: TorrentFileItem[]): void {
    this.havePieces = new Uint8Array(Math.ceil(this.pieceCount / 8));
    this.pieceAvailability = new Uint16Array(this.pieceCount);
    this.fileSpans = [];
    const rootResolved = path.resolve(this.savePath);
    let offset = 0;
    for (const f of files) {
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
      this.fileSpans.push({
        fileIndex: f.fileIndex,
        relPath: cleanParts.join('/'),
        diskPath,
        offsetStart: offset,
        offsetEnd: offset + f.sizeBytes,
        priority: f.priority,
      });
      offset += f.sizeBytes;
    }
    this.rebuildPiecePriorities();
    this.rebuildPieceAvailability();
  }

  private rebuildPiecePriorities(): void {
    this.piecePriorities = new Uint8Array(this.pieceCount);
    if (this.pieceCount === 0) return;
    if (this.fileSpans.length === 0 || this.pieceLength <= 0) {
      this.piecePriorities.fill(2); // normal
      return;
    }
    this.piecePriorities.fill(0); // skip by default unless overlapped by non-skip file
    for (const f of this.fileSpans) {
      const r = priorityToRank(f.priority);
      if (r <= 0 || f.offsetEnd <= f.offsetStart) continue;
      const firstPiece = Math.max(0, Math.floor(f.offsetStart / this.pieceLength));
      const lastPiece = Math.min(this.pieceCount - 1, Math.floor((f.offsetEnd - 1) / this.pieceLength));
      for (let p = firstPiece; p <= lastPiece; p++) {
        if (r > this.piecePriorities[p]) {
          this.piecePriorities[p] = r;
        }
      }
    }
  }

  private rebuildPieceAvailability(): void {
    if (this.pieceCount === 0) {
      this.pieceAvailability = new Uint16Array(0);
      return;
    }
    this.pieceAvailability = new Uint16Array(this.pieceCount);
    for (const conn of this.activePeers.values()) {
      let count = 0;
      if (conn.handshakeDone) {
        for (let i = 0; i < this.pieceCount; i++) {
          if (this.peerHasPiece(conn, i)) {
            count++;
            this.pieceAvailability[i]++;
          }
        }
      }
      conn.haveCount = count;
    }
  }

  private recomputeDownloadedBytesFromPieces(): number {
    if (this.pieceCount === 0 || this.pieceLength <= 0) return 0;
    let total = 0;
    for (let i = 0; i < this.pieceCount; i++) {
      if (!this.weHavePiece(i)) continue;
      const pBytes = i === this.pieceCount - 1 ? Math.max(0, this.totalBytes - i * this.pieceLength) : this.pieceLength;
      total += pBytes;
    }
    return Math.min(this.totalBytes, total);
  }

  getHavePiecesBuffer(): Buffer {
    return Buffer.from(this.havePieces);
  }

  getHandshakedPeerCount(): number {
    let count = 0;
    for (const p of this.activePeers.values()) {
      if (p.handshakeDone) count++;
    }
    return count;
  }

  getDownSpeedBps(): number {
    return Math.round(this.currentDownBps);
  }

  getUpSpeedBps(): number {
    return Math.round(this.currentUpBps);
  }

  start(): void {
    if (this.tickTimer) return;
    this.stopped = false;
    this.tickTimer = setInterval(() => this.onTick(), 1000);
    this.scheduleDialPeers();
  }

  stop(): void {
    this.stopped = true;
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    if (this.havePieces.length > 0 && this.callbacks.onSaveHavePieces) {
      try {
        this.callbacks.onSaveHavePieces(this.getHavePiecesBuffer());
      } catch {
        // ignore save error on shutdown
      }
    }
    for (const peer of this.activePeers.values()) {
      if (peer.connectTimer) {
        clearTimeout(peer.connectTimer);
        peer.connectTimer = null;
      }
      peer.socket.destroy();
    }
    this.activePeers.clear();
    this.pieceBuffers.clear();
    this.globalBlockRequested.clear();
    this.closeAllFileHandles();
    this.currentDownBps = 0;
    this.currentUpBps = 0;
  }

  private closeAllFileHandles(): void {
    for (const entry of this.fileHandlePool.values()) {
      void entry.handle.close().catch(() => {});
    }
    this.fileHandlePool.clear();
    this.fileHandleOpening.clear();
  }

  private async acquireFileHandle(diskPath: string, neededMode: 'r' | 'r+'): Promise<fs.promises.FileHandle> {
    const existing = this.fileHandlePool.get(diskPath);
    if (existing && (neededMode === 'r' || existing.mode === 'r+')) {
      // Refresh LRU order
      this.fileHandlePool.delete(diskPath);
      this.fileHandlePool.set(diskPath, existing);
      return existing.handle;
    }
    if (existing && neededMode === 'r+' && existing.mode === 'r') {
      this.fileHandlePool.delete(diskPath);
      await existing.handle.close().catch(() => {});
    }
    const inflight = this.fileHandleOpening.get(diskPath);
    if (inflight) {
      return inflight;
    }
    const promise = (async () => {
      let openMode: 'r' | 'r+' = neededMode;
      let handle: fs.promises.FileHandle;
      if (neededMode === 'r+') {
        try {
          handle = await fs.promises.open(diskPath, 'r+');
        } catch (err) {
          if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
            handle = await fs.promises.open(diskPath, 'w+');
          } else {
            throw err;
          }
        }
      } else {
        handle = await fs.promises.open(diskPath, 'r');
        openMode = 'r';
      }
      if (this.stopped) {
        await handle.close().catch(() => {});
        throw new Error('Swarm stopped');
      }
      while (this.fileHandlePool.size >= this.maxOpenFileHandles) {
        const oldestKey = this.fileHandlePool.keys().next().value as string | undefined;
        if (!oldestKey) break;
        const oldest = this.fileHandlePool.get(oldestKey);
        this.fileHandlePool.delete(oldestKey);
        if (oldest) void oldest.handle.close().catch(() => {});
      }
      this.fileHandlePool.set(diskPath, { handle, mode: openMode });
      return handle;
    })().finally(() => {
      this.fileHandleOpening.delete(diskPath);
    });
    this.fileHandleOpening.set(diskPath, promise);
    return promise;
  }

  setSequential(seq: boolean): void {
    this.sequential = seq;
  }

  setSeedingLimits(ratio: number, mins: number): void {
    this.ratioLimit = ratio;
    this.seedTimeLimitMinutes = mins;
  }

  setSpeedLimits(downLimitKbps: number, upLimitKbps: number): void {
    this.downLimitKbps = Math.max(0, Math.round(downLimitKbps));
    this.upLimitKbps = Math.max(0, Math.round(upLimitKbps));
  }

  setFilePriority(fileIndex: number, priority: FilePriority): void {
    const span = this.fileSpans.find((f) => f.fileIndex === fileIndex);
    if (span) {
      span.priority = priority;
      this.rebuildPiecePriorities();
      for (const peer of this.activePeers.values()) {
        if (peer.handshakeDone) {
          this.evaluateInterest(peer);
        }
      }
    }
  }

  addPeers(peers: DiscoveredPeer[]): void {
    let addedNew = false;
    for (const p of peers) {
      if (!p.address || !p.port || p.port <= 0 || p.port > 65535) continue;
      const cleanAddr = p.address.replace(/^\[|\]$/g, '').trim();
      if (net.isIP(cleanAddr) === 0) continue;
      const normalizedPeer: DiscoveredPeer = {
        address: cleanAddr,
        port: p.port,
        source: p.source ?? 'tracker',
      };
      const key = formatPeerKey(cleanAddr, p.port);
      if (!this.knownPeers.has(key)) {
        this.knownPeers.set(key, normalizedPeer);
        addedNew = true;
        if (this.knownPeers.size > 1500) {
          // Prune oldest non-active entry to bound memory
          for (const oldKey of this.knownPeers.keys()) {
            if (!this.activePeers.has(oldKey)) {
              this.knownPeers.delete(oldKey);
              this.peerStats.delete(oldKey);
              break;
            }
          }
        }
      }
    }
    if (addedNew || this.activePeers.size === 0) {
      this.scheduleDialPeers();
    }
  }

  attachIncomingSocket(socket: net.Socket, initialBuffer: Buffer, remotePeerId: Buffer, remoteExt: boolean): void {
    if (this.stopped) {
      socket.destroy();
      return;
    }
    const addr = (socket.remoteAddress || 'unknown').replace(/^::ffff:/i, '');
    const port = socket.remotePort || 0;
    const key = formatPeerKey(addr, port);
    if (this.activePeers.has(key)) {
      socket.destroy();
      return;
    }

    const conn = this.createPeerConn(socket, addr, port, false, 'incoming');
    conn.handshakeDone = true;
    conn.peerId = remotePeerId;
    conn.client = decodePeerClientName(remotePeerId);
    conn.remoteExtSupported = remoteExt;
    conn.rxBuffer = initialBuffer;
    socket.setNoDelay(true);
    socket.setKeepAlive(true, 30000);
    socket.setTimeout(IDLE_PEER_TIMEOUT_MS);

    this.activePeers.set(key, conn);
    this.sendHandshake(conn);
    if (this.pieceCount > 0) this.sendBitfield(conn);
    if (remoteExt) this.sendExtendedHandshake(conn);
    if (conn.rxBuffer.length > 0) {
      this.processPeerBuffer(conn);
    }
  }

  getPeerList(): TorrentPeer[] {
    const list: TorrentPeer[] = [];
    for (const p of this.activePeers.values()) {
      const progress = this.pieceCount > 0 ? Math.min(100, Math.round((p.haveCount / this.pieceCount) * 1000) / 10) : 0;
      const flags = [
        p.chokedByRemote ? 'c' : 'U',
        p.amInterested ? 'I' : '',
        p.remoteInterested ? 'i' : '',
        p.outgoing ? 'Out' : 'In',
        p.address.includes(':') ? 'IPv6' : '',
      ]
        .filter(Boolean)
        .join(' ');

      list.push({
        address: p.address,
        port: p.port,
        client: p.client,
        progress,
        downSpeedBps: Math.round(p.downSpeedBps),
        upSpeedBps: Math.round(p.upSpeedBps),
        flags,
        source: p.source,
      });
    }
    for (const ws of this.webSeeds) {
      try {
        const u = new URL(ws.url);
        list.push({
          address: u.hostname,
          port: Number(u.port) || (u.protocol === 'https:' ? 443 : 80),
          client: 'Web Seed (BEP-19)',
          progress: 100,
          downSpeedBps: Math.round(ws.downSpeedBps),
          upSpeedBps: 0,
          flags: ws.activePiece !== null ? 'WS DL' : ws.errorCount > 0 ? 'WS Wait' : 'WS Ready',
          source: 'webseed',
        });
      } catch {
        // ignore invalid webseed display
      }
    }
    list.sort((a, b) => b.downSpeedBps - a.downSpeedBps || b.progress - a.progress);
    return list;
  }

  getSpeedHistory(): SpeedSample[] {
    return this.speedHistory;
  }

  private scheduleDialPeers(): void {
    if (this.stopped || this.dialScheduled) return;
    this.dialScheduled = true;
    queueMicrotask(() => {
      this.dialScheduled = false;
      this.dialPeers();
    });
  }

  private dialPeers(): void {
    if (this.stopped || this.knownPeers.size === 0) return;
    const settings = this.callbacks.getSettings();
    const maxEstablished = settings.lowResourceMode
      ? Math.min(20, settings.maxGlobalConnections)
      : Math.min(50, settings.maxGlobalConnections);
    const maxConnecting = settings.lowResourceMode ? 16 : 30;

    let establishedCount = 0;
    let connectingCount = 0;
    for (const p of this.activePeers.values()) {
      if (p.handshakeDone) establishedCount++;
      else connectingCount++;
    }

    if (establishedCount >= maxEstablished || connectingCount >= maxConnecting) return;

    const now = Date.now();
    const candidates: Array<{ key: string; peer: DiscoveredPeer; failCount: number; lastTryAt: number }> = [];

    for (const [key, peer] of this.knownPeers.entries()) {
      if (this.activePeers.has(key)) continue;
      const stat = this.peerStats.get(key);
      if (stat && now < stat.nextRetryAt) continue;
      candidates.push({
        key,
        peer,
        failCount: stat?.failCount ?? 0,
        lastTryAt: stat?.lastTryAt ?? 0,
      });
    }

    if (candidates.length === 0) return;

    // Dial never-tried peers first, then fewest failures & oldest attempt
    candidates.sort((a, b) => a.failCount - b.failCount || a.lastTryAt - b.lastTryAt);

    for (const c of candidates) {
      if (establishedCount >= maxEstablished || connectingCount >= maxConnecting) break;
      const prev = this.peerStats.get(c.key);
      this.peerStats.set(c.key, {
        failCount: prev?.failCount ?? 0,
        lastTryAt: now,
        nextRetryAt: now + 15000,
      });
      connectingCount++;
      this.connectToPeer(c.peer);
    }
  }

  private connectToPeer(peer: DiscoveredPeer): void {
    const key = formatPeerKey(peer.address, peer.port);
    const family = peer.address.includes(':') ? 6 : 4;
    const socket = net.connect({ host: peer.address, port: peer.port, family });
    socket.setTimeout(CONNECT_HANDSHAKE_TIMEOUT_MS);
    const conn = this.createPeerConn(socket, peer.address, peer.port, true, peer.source ?? 'tracker');

    conn.connectTimer = setTimeout(() => {
      conn.connectTimer = null;
      if (!conn.handshakeDone && !socket.destroyed) {
        socket.destroy();
      }
    }, CONNECT_HANDSHAKE_TIMEOUT_MS);

    this.activePeers.set(key, conn);

    socket.once('connect', () => {
      if (this.stopped) {
        socket.destroy();
        return;
      }
      conn.client = 'Handshaking…';
      socket.setNoDelay(true);
      socket.setKeepAlive(true, 30000);
      this.sendHandshake(conn);
    });
  }

  private createPeerConn(
    socket: net.Socket,
    address: string,
    port: number,
    outgoing: boolean,
    source = 'tracker',
  ): ActivePeerConn {
    const key = formatPeerKey(address, port);
    const conn: ActivePeerConn = {
      key,
      address,
      port,
      source,
      socket,
      connectTimer: null,
      handshakeDone: false,
      remoteExtSupported: false,
      remoteUtMetadataId: null,
      remoteUtPexId: null,
      metadataSize: 0,
      peerId: null,
      client: outgoing ? 'Connecting…' : 'Incoming…',
      chokedByRemote: true,
      amChokingRemote: true,
      amInterested: false,
      remoteInterested: false,
      bitfield: new Uint8Array(Math.max(1, Math.ceil(Math.max(1, this.pieceCount) / 8))),
      haveCount: 0,
      inFlight: new Map(),
      downBytesTick: 0,
      upBytesTick: 0,
      downSpeedBps: 0,
      upSpeedBps: 0,
      lastTxAt: Date.now(),
      rxBuffer: Buffer.alloc(0),
      outgoing,
      throttledPaused: false,
    };

    const cleanup = () => {
      if (conn.connectTimer) {
        clearTimeout(conn.connectTimer);
        conn.connectTimer = null;
      }
      if (!this.activePeers.delete(key)) return;

      for (const reqKey of conn.inFlight.keys()) {
        this.globalBlockRequested.delete(reqKey);
      }
      conn.inFlight.clear();

      if (conn.handshakeDone && conn.haveCount > 0 && this.pieceCount > 0) {
        for (let i = 0; i < this.pieceCount; i++) {
          if (this.peerHasPiece(conn, i) && this.pieceAvailability[i] > 0) {
            this.pieceAvailability[i]--;
          }
        }
      }

      if (outgoing && !this.stopped) {
        const now = Date.now();
        const prev = this.peerStats.get(key);
        if (!conn.handshakeDone) {
          const fails = (prev?.failCount ?? 0) + 1;
          const backoffMs =
            fails === 1 ? 15000 : fails === 2 ? 45000 : fails === 3 ? 120000 : 300000;
          this.peerStats.set(key, {
            failCount: fails,
            lastTryAt: prev?.lastTryAt ?? now,
            nextRetryAt: now + backoffMs,
          });
        } else {
          this.peerStats.set(key, {
            failCount: 0,
            lastTryAt: prev?.lastTryAt ?? now,
            nextRetryAt: now + 10000,
          });
        }
        this.scheduleDialPeers();
      }
    };

    socket.on('data', (chunk: Buffer) => {
      if (this.stopped) return;
      conn.rxBuffer = conn.rxBuffer.length === 0 ? chunk : Buffer.concat([conn.rxBuffer, chunk]);
      this.processPeerBuffer(conn);
    });

    socket.on('timeout', () => {
      if (!socket.destroyed) socket.destroy();
    });
    socket.on('error', cleanup);
    socket.on('close', cleanup);

    return conn;
  }

  private sendHandshake(conn: ActivePeerConn): void {
    const buf = Buffer.alloc(68);
    buf.writeUInt8(19, 0);
    buf.write(BT_PROTOCOL, 1, 'ascii');
    buf[25] = 0x10; // BEP-10 extension protocol
    buf[27] = 0x01; // BEP-5 DHT
    this.infoHashBuf.copy(buf, 28);
    this.peerId.copy(buf, 48);
    this.safeWrite(conn, buf);
  }

  private safeWrite(conn: ActivePeerConn, buf: Buffer): void {
    if (!conn.socket.destroyed && conn.socket.writable) {
      conn.lastTxAt = Date.now();
      conn.socket.write(buf);
    }
  }

  private sendMessage(conn: ActivePeerConn, id: number, payload?: Buffer): void {
    const len = 1 + (payload ? payload.length : 0);
    const out = Buffer.allocUnsafe(4 + len);
    out.writeUInt32BE(len, 0);
    out.writeUInt8(id, 4);
    if (payload && payload.length > 0) payload.copy(out, 5);
    this.safeWrite(conn, out);
  }

  private sendBitfield(conn: ActivePeerConn): void {
    if (this.havePieces.length === 0) return;
    this.sendMessage(conn, 5, Buffer.from(this.havePieces));
  }

  private sendExtendedHandshake(conn: ActivePeerConn): void {
    const settings = this.callbacks.getSettings();
    const dict: Record<string, unknown> = {
      m: { ut_metadata: 1, ut_pex: 2 },
      p: settings.incomingPort,
      v: 'RJSP Download Manager 1.23.0',
    };
    if (this.infoBytes) {
      dict.metadata_size = this.infoBytes.length;
    }
    const payload = Buffer.concat([Buffer.from([0]), Buffer.from(bencode(dict))]);
    this.sendMessage(conn, 20, payload);
  }

  private processPeerBuffer(conn: ActivePeerConn): void {
    if (!conn.handshakeDone) {
      if (conn.rxBuffer.length < 68) return;
      const pstrlen = conn.rxBuffer[0];
      const proto = conn.rxBuffer.subarray(1, 20).toString('ascii');
      if (pstrlen !== 19 || proto !== BT_PROTOCOL) {
        conn.socket.destroy();
        return;
      }
      const rxHash = conn.rxBuffer.subarray(28, 48);
      if (!rxHash.equals(this.infoHashBuf)) {
        conn.socket.destroy();
        return;
      }
      conn.handshakeDone = true;
      if (conn.connectTimer) {
        clearTimeout(conn.connectTimer);
        conn.connectTimer = null;
      }
      conn.socket.setTimeout(IDLE_PEER_TIMEOUT_MS);
      this.peerStats.set(conn.key, { failCount: 0, lastTryAt: Date.now(), nextRetryAt: Date.now() + 10000 });

      conn.remoteExtSupported = (conn.rxBuffer[25] & 0x10) !== 0;
      conn.peerId = Buffer.from(conn.rxBuffer.subarray(48, 68));
      conn.client = decodePeerClientName(conn.peerId);
      conn.rxBuffer = conn.rxBuffer.subarray(68);

      if (conn.remoteExtSupported) this.sendExtendedHandshake(conn);
      if (this.pieceCount > 0) this.sendBitfield(conn);
    }

    while (conn.rxBuffer.length >= 4) {
      const msgLen = conn.rxBuffer.readUInt32BE(0);
      if (msgLen > 2 * 1024 * 1024) {
        conn.socket.destroy();
        return;
      }
      if (conn.rxBuffer.length < 4 + msgLen) break;

      const frame = conn.rxBuffer.subarray(4, 4 + msgLen);
      conn.rxBuffer = conn.rxBuffer.subarray(4 + msgLen);

      if (msgLen === 0) continue; // keepalive
      const msgId = frame[0];
      const payload = frame.subarray(1);
      this.handlePeerMessage(conn, msgId, payload);
    }

    // Release large underlying ArrayBuffer slabs once drained or mostly consumed
    if (conn.rxBuffer.length === 0) {
      conn.rxBuffer = Buffer.alloc(0);
    } else if (conn.rxBuffer.buffer.byteLength > 65536 && conn.rxBuffer.byteLength * 4 < conn.rxBuffer.buffer.byteLength) {
      conn.rxBuffer = Buffer.from(conn.rxBuffer);
    }
  }

  private handlePeerMessage(conn: ActivePeerConn, msgId: number, payload: Buffer): void {
    switch (msgId) {
      case 0: // choke
        conn.chokedByRemote = true;
        for (const k of conn.inFlight.keys()) {
          this.globalBlockRequested.delete(k);
        }
        conn.inFlight.clear();
        break;
      case 1: // unchoke
        conn.chokedByRemote = false;
        this.pumpRequests(conn);
        break;
      case 2: // interested
        conn.remoteInterested = true;
        if (conn.amChokingRemote) {
          conn.amChokingRemote = false;
          this.sendMessage(conn, 1); // unchoke
        }
        break;
      case 3: // not interested
        conn.remoteInterested = false;
        break;
      case 4: // have
        if (payload.length >= 4) {
          const pieceIdx = payload.readUInt32BE(0);
          if (!this.peerHasPiece(conn, pieceIdx)) {
            this.setPeerBit(conn, pieceIdx);
            if (this.pieceCount === 0 || pieceIdx < this.pieceCount) {
              conn.haveCount++;
              if (pieceIdx < this.pieceAvailability.length) {
                this.pieceAvailability[pieceIdx]++;
              }
            }
          }
          this.evaluateInterest(conn);
          this.pumpRequests(conn);
        }
        break;
      case 5: // bitfield
        this.applyPeerBitfield(conn, payload);
        this.evaluateInterest(conn);
        this.pumpRequests(conn);
        break;
      case 6: // request (peer wants to download from us)
        if (payload.length >= 12) {
          const idx = payload.readUInt32BE(0);
          const begin = payload.readUInt32BE(4);
          const len = payload.readUInt32BE(8);
          void this.serveBlockRequest(conn, idx, begin, len);
        }
        break;
      case 7: // piece (incoming block from peer)
        if (payload.length >= 8) {
          const idx = payload.readUInt32BE(0);
          const begin = payload.readUInt32BE(4);
          const data = payload.subarray(8);
          const key = `${idx}:${begin}`;
          conn.downBytesTick += data.length;
          this.downBytesThisSecond += data.length;
          conn.inFlight.delete(key);
          this.globalBlockRequested.delete(key);
          if (this.downLimitKbps > 0 && this.downBytesThisSecond >= this.downLimitKbps * 1024) {
            if (!conn.throttledPaused && !conn.socket.destroyed) {
              conn.throttledPaused = true;
              conn.socket.pause();
            }
          }
          void this.handleIncomingBlock(idx, begin, data).then(() => {
            if (!conn.throttledPaused) {
              this.pumpRequests(conn);
            }
          });
        }
        break;
      case 20: // BEP-10 extended
        if (payload.length >= 1) {
          const extId = payload[0];
          this.handleExtendedMessage(conn, extId, payload.subarray(1));
        }
        break;
    }
  }

  private applyPeerBitfield(conn: ActivePeerConn, payload: Buffer): void {
    if (this.pieceCount > 0 && conn.haveCount > 0) {
      for (let i = 0; i < this.pieceCount; i++) {
        if (this.peerHasPiece(conn, i) && this.pieceAvailability[i] > 0) {
          this.pieceAvailability[i]--;
        }
      }
    }
    conn.bitfield = Uint8Array.from(payload);
    let count = 0;
    if (this.pieceCount > 0) {
      for (let i = 0; i < this.pieceCount; i++) {
        if (this.peerHasPiece(conn, i)) {
          count++;
          this.pieceAvailability[i]++;
        }
      }
    }
    conn.haveCount = count;
  }

  private handleExtendedMessage(conn: ActivePeerConn, extId: number, payload: Buffer): void {
    try {
      if (extId === 0) {
        const val = decodeBencode(payload);
        if (!(val instanceof Map)) return;
        const m = val.get('m');
        if (m instanceof Map) {
          const utMeta = m.get('ut_metadata');
          if (typeof utMeta === 'number') conn.remoteUtMetadataId = utMeta;
          const utPex = m.get('ut_pex');
          if (typeof utPex === 'number') conn.remoteUtPexId = utPex;
        }
        const metaSize = val.get('metadata_size');
        if (typeof metaSize === 'number' && metaSize > 0 && metaSize <= 10 * 1024 * 1024) {
          conn.metadataSize = metaSize;
          if (!this.infoBytes) {
            this.expectedMetadataSize = metaSize;
            this.requestMetadataPieces(conn);
          }
        }
        const clientName = val.get('v');
        if (clientName instanceof Uint8Array) {
          const decodedClient = new TextDecoder().decode(clientName).slice(0, 48).trim();
          if (decodedClient) conn.client = decodedClient;
        }
        return;
      }

      if (extId === 1) {
        const { value, nextOffset } = decodeBencodeWithOffset(payload);
        if (!(value instanceof Map)) return;
        const msgType = value.get('msg_type');
        const piece = value.get('piece');
        if (typeof msgType !== 'number' || typeof piece !== 'number') return;

        if (msgType === 1 && !this.infoBytes) {
          const data = payload.subarray(nextOffset);
          this.requestedMetadataAt.delete(piece);
          this.metadataPieces.set(piece, Buffer.from(data));
          this.tryFinalizeMetadata();
          if (!this.infoBytes) this.requestMetadataPieces(conn);
        } else if (msgType === 2 && !this.infoBytes) {
          // Peer rejected metadata piece request; allow another peer to serve it immediately
          this.requestedMetadataAt.delete(piece);
        } else if (msgType === 0 && this.infoBytes && conn.remoteUtMetadataId !== null) {
          const start = piece * METADATA_PIECE_SIZE;
          if (start < this.infoBytes.length) {
            const slice = this.infoBytes.subarray(start, start + METADATA_PIECE_SIZE);
            const hdr = bencode({ msg_type: 1, piece, total_size: this.infoBytes.length });
            const out = Buffer.concat([Buffer.from([conn.remoteUtMetadataId]), Buffer.from(hdr), slice]);
            this.sendMessage(conn, 20, out);
          }
        }
      } else if (extId === 2 && this.callbacks.getSettings().pexEnabled) {
        const val = decodeBencode(payload);
        if (val instanceof Map) {
          const added = val.get('added');
          const added6 = val.get('added6');
          const discovered: DiscoveredPeer[] = [];
          if (added instanceof Uint8Array) {
            discovered.push(...parseCompactPeers(added).map((p) => ({ ...p, source: 'pex' })));
          }
          if (added6 instanceof Uint8Array) {
            discovered.push(...parseCompactPeers6(added6).map((p) => ({ ...p, source: 'pex' })));
          }
          if (discovered.length > 0) {
            this.addPeers(discovered);
            this.callbacks.onPeersDiscovered(discovered);
          }
        }
      }
    } catch {
      // Ignore malformed extended frame
    }
  }

  private requestMetadataPieces(conn: ActivePeerConn): void {
    if (!conn.remoteUtMetadataId || this.expectedMetadataSize <= 0 || this.infoBytes) return;
    const totalPieces = Math.ceil(this.expectedMetadataSize / METADATA_PIECE_SIZE);
    const now = Date.now();
    for (let i = 0; i < totalPieces; i++) {
      if (this.metadataPieces.has(i)) continue;
      const reqAt = this.requestedMetadataAt.get(i);
      if (reqAt !== undefined && now - reqAt < METADATA_REQ_TIMEOUT_MS) continue;
      this.requestedMetadataAt.set(i, now);
      const req = bencode({ msg_type: 0, piece: i });
      const out = Buffer.concat([Buffer.from([conn.remoteUtMetadataId]), Buffer.from(req)]);
      this.sendMessage(conn, 20, out);
    }
  }

  private tryFinalizeMetadata(): void {
    if (this.infoBytes || this.expectedMetadataSize <= 0) return;
    const totalPieces = Math.ceil(this.expectedMetadataSize / METADATA_PIECE_SIZE);
    if (this.metadataPieces.size < totalPieces) return;

    const chunks: Buffer[] = [];
    for (let i = 0; i < totalPieces; i++) {
      const piece = this.metadataPieces.get(i);
      if (!piece) return;
      chunks.push(piece);
    }
    const rawInfo = Buffer.concat(chunks);
    const digest = crypto.createHash('sha1').update(rawInfo).digest('hex').toLowerCase();
    if (digest !== this.infoHashHex) {
      this.metadataPieces.clear();
      this.requestedMetadataAt.clear();
      return;
    }

    const parsed = parseInfoDict(new Uint8Array(rawInfo));
    this.infoBytes = rawInfo;
    this.totalBytes = parsed.totalBytes;
    this.pieceLength = parsed.pieceLength;
    this.pieceCount = parsed.pieceCount;
    this.piecesRaw = Buffer.from(parsed.piecesRaw);

    const files = parsed.files.map((f, idx) => ({
      fileIndex: idx,
      path: f.path,
      sizeBytes: f.sizeBytes,
    }));

    const torrentFiles: TorrentFileItem[] = files.map((f) => ({
      id: f.fileIndex,
      torrentId: this.torrentId,
      fileIndex: f.fileIndex,
      path: f.path,
      sizeBytes: f.sizeBytes,
      downloadedBytes: 0,
      priority: 'normal',
    }));
    this.initPieceStructures(torrentFiles);

    const bitfieldHex = this.buildDisplayBitfieldHex();
    this.callbacks.onMetadataResolved({
      name: parsed.name,
      totalBytes: parsed.totalBytes,
      pieceLength: parsed.pieceLength,
      pieceCount: parsed.pieceCount,
      piecesHex: bitfieldHex,
      files,
      infoBytes: Buffer.from(rawInfo),
      piecesRaw: Buffer.from(this.piecesRaw),
    });

    for (const peer of this.activePeers.values()) {
      this.evaluateInterest(peer);
      this.pumpRequests(peer);
    }
  }

  private setPeerBit(conn: ActivePeerConn, pieceIdx: number): void {
    const byteIdx = Math.floor(pieceIdx / 8);
    if (byteIdx >= conn.bitfield.length) {
      const grown = new Uint8Array(byteIdx + 1);
      grown.set(conn.bitfield);
      conn.bitfield = grown;
    }
    conn.bitfield[byteIdx] |= 1 << (7 - (pieceIdx % 8));
  }

  private peerHasPiece(conn: ActivePeerConn, pieceIdx: number): boolean {
    const byteIdx = Math.floor(pieceIdx / 8);
    if (byteIdx >= conn.bitfield.length) return false;
    return (conn.bitfield[byteIdx] & (1 << (7 - (pieceIdx % 8)))) !== 0;
  }

  private weHavePiece(pieceIdx: number): boolean {
    const byteIdx = Math.floor(pieceIdx / 8);
    if (byteIdx >= this.havePieces.length) return false;
    return (this.havePieces[byteIdx] & (1 << (7 - (pieceIdx % 8)))) !== 0;
  }

  private markHavePiece(pieceIdx: number): void {
    const byteIdx = Math.floor(pieceIdx / 8);
    if (byteIdx < this.havePieces.length) {
      this.havePieces[byteIdx] |= 1 << (7 - (pieceIdx % 8));
    }
  }

  private evaluateInterest(conn: ActivePeerConn): void {
    if (this.pieceCount === 0) return;
    let wantAny = false;
    for (let i = 0; i < this.pieceCount; i++) {
      if (!this.weHavePiece(i) && this.piecePriorities[i] > 0 && this.peerHasPiece(conn, i)) {
        wantAny = true;
        break;
      }
    }
    if (wantAny && !conn.amInterested) {
      conn.amInterested = true;
      this.sendMessage(conn, 2); // interested
    } else if (!wantAny && conn.amInterested) {
      conn.amInterested = false;
      this.sendMessage(conn, 3); // not interested
    }
  }

  private pickNextBlockForPeer(conn: ActivePeerConn): { pieceIdx: number; begin: number; len: number } | null {
    if (this.pieceCount === 0 || this.pieceLength <= 0) return null;
    const now = Date.now();

    // 1. Finish already-started piece buffers that this peer has (prefer blocks not already requested globally)
    let fallbackBlock: { pieceIdx: number; begin: number; len: number } | null = null;
    for (const [pieceIdx, state] of this.pieceBuffers.entries()) {
      if (!this.peerHasPiece(conn, pieceIdx) || this.weHavePiece(pieceIdx)) continue;
      if (this.piecePriorities[pieceIdx] === 0) continue;
      const pieceBytes =
        pieceIdx === this.pieceCount - 1 ? this.totalBytes - pieceIdx * this.pieceLength : this.pieceLength;
      for (let b = 0; b < state.totalBlocks; b++) {
        if (state.receivedBlocks.has(b)) continue;
        const begin = b * BLOCK_SIZE;
        const key = `${pieceIdx}:${begin}`;
        if (conn.inFlight.has(key)) continue;
        const len = Math.min(BLOCK_SIZE, pieceBytes - begin);
        if (len <= 0) continue;
        const globalReqAt = this.globalBlockRequested.get(key);
        if (globalReqAt === undefined || now - globalReqAt > 3500) {
          return { pieceIdx, begin, len };
        }
        if (!fallbackBlock) {
          fallbackBlock = { pieceIdx, begin, len };
        }
      }
    }

    // 2. Pick a new piece respecting priority (3=high, 2=normal, 1=low) & sequential/rarest-first
    for (let targetRank = 3; targetRank >= 1; targetRank--) {
      let chosenPiece = -1;
      let bestAvailability = Infinity;

      for (let i = 0; i < this.pieceCount; i++) {
        if (this.piecePriorities[i] !== targetRank) continue;
        if (this.weHavePiece(i) || this.pieceBuffers.has(i)) continue;
        if (!this.peerHasPiece(conn, i)) continue;

        if (this.sequential) {
          chosenPiece = i;
          break;
        }

        const avail = this.pieceAvailability[i];
        if (avail < bestAvailability) {
          bestAvailability = avail;
          chosenPiece = i;
          if (avail <= 1) break;
        }
      }

      if (chosenPiece !== -1) {
        const pieceBytes =
          chosenPiece === this.pieceCount - 1 ? this.totalBytes - chosenPiece * this.pieceLength : this.pieceLength;
        const totalBlocks = Math.ceil(pieceBytes / BLOCK_SIZE);
        this.pieceBuffers.set(chosenPiece, {
          buf: Buffer.alloc(pieceBytes),
          receivedBlocks: new Set(),
          totalBlocks,
          lastActivity: now,
        });
        const len = Math.min(BLOCK_SIZE, pieceBytes);
        return { pieceIdx: chosenPiece, begin: 0, len };
      }
    }

    return fallbackBlock;
  }

  private pumpRequests(conn: ActivePeerConn): void {
    if (this.stopped || conn.chokedByRemote || !conn.amInterested || this.pieceCount === 0 || conn.throttledPaused) return;
    if (this.downLimitKbps > 0 && this.downBytesThisSecond >= this.downLimitKbps * 1024) return;
    const maxPipeline = this.callbacks.getSettings().lowResourceMode ? 12 : 24;
    const now = Date.now();
    while (conn.inFlight.size < maxPipeline) {
      const next = this.pickNextBlockForPeer(conn);
      if (!next) break;
      const key = `${next.pieceIdx}:${next.begin}`;
      conn.inFlight.set(key, now);
      this.globalBlockRequested.set(key, now);
      const req = Buffer.allocUnsafe(12);
      req.writeUInt32BE(next.pieceIdx, 0);
      req.writeUInt32BE(next.begin, 4);
      req.writeUInt32BE(next.len, 8);
      this.sendMessage(conn, 6, req);
    }
  }

  private async completeVerifiedPiece(pieceIdx: number, buf: Buffer): Promise<void> {
    if (this.stopped || this.weHavePiece(pieceIdx)) return;

    const expectedHash = this.piecesRaw.subarray(pieceIdx * 20, pieceIdx * 20 + 20);
    const actualHash = crypto.createHash('sha1').update(buf).digest();
    if (expectedHash.length === 20 && !actualHash.equals(expectedHash)) {
      this.pieceBuffers.delete(pieceIdx);
      return;
    }

    this.pieceBuffers.delete(pieceIdx);
    this.markHavePiece(pieceIdx);
    await this.writePieceToDisk(pieceIdx, buf);

    this.downloadedBytes = Math.min(this.totalBytes, this.downloadedBytes + buf.length);
    if (this.callbacks.onSaveHavePieces) {
      try {
        this.callbacks.onSaveHavePieces(this.getHavePiecesBuffer());
      } catch {
        // ignore bitfield persist failure
      }
    }

    // Broadcast HAVE to connected peers
    const havePayload = Buffer.allocUnsafe(4);
    havePayload.writeUInt32BE(pieceIdx, 0);
    for (const peer of this.activePeers.values()) {
      if (peer.handshakeDone) {
        this.sendMessage(peer, 4, havePayload);
        this.evaluateInterest(peer);
      }
    }

    // Check full completion
    let allNeededDone = true;
    for (let i = 0; i < this.pieceCount; i++) {
      if (this.piecePriorities[i] > 0 && !this.weHavePiece(i)) {
        allNeededDone = false;
        break;
      }
    }
    if (allNeededDone && !this.completedAt) {
      await this.materializeZeroByteFiles();
      this.completedAt = Date.now();
      this.callbacks.onCompletedHistory();
    }
  }

  private async handleIncomingBlock(pieceIdx: number, begin: number, data: Buffer): Promise<void> {
    if (this.stopped || this.weHavePiece(pieceIdx)) return;
    const state = this.pieceBuffers.get(pieceIdx);
    if (!state) return;

    const blockIndex = Math.floor(begin / BLOCK_SIZE);
    if (begin + data.length > state.buf.length) return;
    data.copy(state.buf, begin);
    state.receivedBlocks.add(blockIndex);
    state.lastActivity = Date.now();

    if (state.receivedBlocks.size < state.totalBlocks) return;

    await this.completeVerifiedPiece(pieceIdx, state.buf);
  }

  private pickNextWebSeedPiece(): number {
    for (let rank = 3; rank >= 1; rank--) {
      for (let i = 0; i < this.pieceCount; i++) {
        if (this.piecePriorities[i] !== rank) continue;
        if (this.weHavePiece(i)) continue;
        if (this.pieceBuffers.has(i) || this.webSeedPiecesInFlight.has(i)) continue;
        return i;
      }
    }
    return -1;
  }

  private async pumpWebSeeds(): Promise<void> {
    if (this.stopped || this.completedAt || this.webSeeds.length === 0) return;
    if (this.pieceCount <= 0 || this.pieceLength <= 0 || this.piecesRaw.length < this.pieceCount * 20) return;
    if (this.downLimitKbps > 0 && this.downBytesThisSecond >= this.downLimitKbps * 1024) return;

    const now = Date.now();
    let activeWsCount = 0;
    for (const w of this.webSeeds) {
      if (w.activePiece !== null) activeWsCount++;
    }
    for (const ws of this.webSeeds) {
      if (ws.activePiece !== null || now < ws.backoffUntil) continue;
      if (activeWsCount >= 2) break;

      const pieceIdx = this.pickNextWebSeedPiece();
      if (pieceIdx === -1) break;

      ws.activePiece = pieceIdx;
      activeWsCount++;
      this.webSeedPiecesInFlight.add(pieceIdx);
      void this.runWebSeedPiece(ws, pieceIdx).finally(() => {
        ws.activePiece = null;
        this.webSeedPiecesInFlight.delete(pieceIdx);
      });
    }
  }

  private async runWebSeedPiece(ws: WebSeedWorker, pieceIdx: number): Promise<void> {
    const pieceBytes =
      pieceIdx === this.pieceCount - 1 ? Math.max(0, this.totalBytes - pieceIdx * this.pieceLength) : this.pieceLength;
    if (pieceBytes <= 0) return;

    const pieceGlobalStart = pieceIdx * this.pieceLength;
    const pieceGlobalEnd = pieceGlobalStart + pieceBytes;
    const outBuf = Buffer.alloc(pieceBytes);

    try {
      if (this.fileSpans.length <= 1) {
        const span = this.fileSpans[0];
        let targetUrl = ws.url;
        if (targetUrl.endsWith('/')) {
          const fname = span?.relPath || this.torrentName;
          targetUrl = `${targetUrl}${fname.split('/').map((s) => encodeURIComponent(s)).join('/')}`;
        }
        const buf = await this.fetchHttpRange(targetUrl, pieceGlobalStart, pieceGlobalEnd - 1, ws);
        if (buf.length !== pieceBytes) throw new Error('Incomplete webseed piece');
        buf.copy(outBuf, 0);
      } else {
        const baseUrl = ws.url.endsWith('/') ? ws.url : `${ws.url}/`;
        const rootFolder = encodeURIComponent(this.torrentName);
        for (const span of this.fileSpans) {
          if (span.offsetEnd <= pieceGlobalStart || span.offsetStart >= pieceGlobalEnd) continue;
          const overlapStart = Math.max(pieceGlobalStart, span.offsetStart);
          const overlapEnd = Math.min(pieceGlobalEnd, span.offsetEnd);
          const reqStart = overlapStart - span.offsetStart;
          const reqEnd = overlapEnd - span.offsetStart - 1;
          const relEncoded = span.relPath
            .split('/')
            .map((p) => encodeURIComponent(p))
            .join('/');
          const targetUrl = `${baseUrl}${rootFolder}/${relEncoded}`;
          const chunk = await this.fetchHttpRange(targetUrl, reqStart, reqEnd, ws);
          if (chunk.length !== overlapEnd - overlapStart) throw new Error('Incomplete multi-file webseed span');
          chunk.copy(outBuf, overlapStart - pieceGlobalStart);
        }
      }

      const expectedHash = this.piecesRaw.subarray(pieceIdx * 20, pieceIdx * 20 + 20);
      const actualHash = crypto.createHash('sha1').update(outBuf).digest();
      if (!actualHash.equals(expectedHash)) {
        throw new Error('Webseed SHA-1 mismatch');
      }

      ws.errorCount = 0;
      ws.backoffUntil = 0;
      await this.completeVerifiedPiece(pieceIdx, outBuf);
    } catch {
      ws.errorCount += 1;
      ws.backoffUntil = Date.now() + Math.min(120000, 5000 * Math.pow(2, Math.min(4, ws.errorCount - 1)));
    }
  }

  private async fetchHttpRange(
    urlStr: string,
    startByte: number,
    endByte: number,
    ws: WebSeedWorker,
    redirectDepth = 0,
  ): Promise<Buffer> {
    const checked = await validateExternalHttpUrl(urlStr);
    const targetStr = checked.toString();
    const proxy = this.callbacks.getSettings().proxy;
    if (isProxyActiveFor(proxy, 'torrents', checked.hostname)) {
      const resp = await fetchUrlBuffer(targetStr, {
        scope: 'torrents',
        proxy,
        timeoutMs: 10000,
        maxBytes: Math.max(1024 * 1024, endByte - startByte + 4096),
        headers: {
          Range: `bytes=${startByte}-${endByte}`,
          'User-Agent': 'RJSP-Download-Manager/1.23.0',
        },
      });
      if (resp.statusCode !== 206 && resp.statusCode !== 200) {
        throw new Error(`WebSeed HTTP ${resp.statusCode}`);
      }
      return resp.buffer;
    }
    return new Promise<Buffer>((resolve, reject) => {
      const client = targetStr.startsWith('https://') ? https : http;
      const req = client.get(
        targetStr,
        {
          headers: {
            Range: `bytes=${startByte}-${endByte}`,
            'User-Agent': 'RJSP-Download-Manager/1.23.0',
          },
          timeout: 10000,
        },
        (res) => {
          const status = res.statusCode ?? 0;
          if (status >= 300 && status < 400 && res.headers.location && redirectDepth < 3) {
            res.resume();
            const nextUrl = new URL(res.headers.location, targetStr).toString();
            void this.fetchHttpRange(nextUrl, startByte, endByte, ws, redirectDepth + 1).then(resolve, reject);
            return;
          }
          if (status !== 206 && status !== 200) {
            res.resume();
            reject(new Error(`WebSeed HTTP ${status}`));
            return;
          }
          const expectedLen = endByte - startByte + 1;
          const chunks: Buffer[] = [];
          let total = 0;
          res.on('data', (chunk: Buffer) => {
            if (this.stopped) {
              req.destroy(new Error('Stopped'));
              return;
            }
            total += chunk.length;
            if (status === 206 && total > expectedLen + 4096) {
              req.destroy(new Error('Unexpected range length'));
              return;
            }
            ws.downBytesTick += chunk.length;
            this.downBytesThisSecond += chunk.length;
            chunks.push(chunk);
          });
          res.on('end', () => {
            const full = Buffer.concat(chunks);
            if (status === 200) {
              resolve(full.subarray(startByte, endByte + 1));
            } else {
              resolve(full);
            }
          });
          res.on('error', reject);
        },
      );
      req.on('timeout', () => req.destroy(new Error('WebSeed timeout')));
      req.on('error', reject);
    });
  }

  private async materializeZeroByteFiles(): Promise<void> {
    for (const span of this.fileSpans) {
      if (span.priority === 'skip' || span.offsetEnd > span.offsetStart) continue;
      const dir = path.dirname(span.diskPath);
      if (!this.ensuredDirs.has(dir)) {
        fs.mkdirSync(dir, { recursive: true });
        this.ensuredDirs.add(dir);
      }
      if (!fs.existsSync(span.diskPath)) {
        await fs.promises.writeFile(span.diskPath, Buffer.alloc(0));
      }
    }
  }

  private async writePieceToDisk(pieceIdx: number, buf: Buffer): Promise<void> {
    const pieceGlobalStart = pieceIdx * this.pieceLength;
    const pieceGlobalEnd = pieceGlobalStart + buf.length;

    for (const span of this.fileSpans) {
      if (span.offsetEnd <= pieceGlobalStart || span.offsetStart >= pieceGlobalEnd) continue;
      if (span.priority === 'skip') continue;
      const overlapStart = Math.max(pieceGlobalStart, span.offsetStart);
      const overlapEnd = Math.min(pieceGlobalEnd, span.offsetEnd);
      const writeLen = overlapEnd - overlapStart;
      if (writeLen <= 0) continue;

      const fileOffset = overlapStart - span.offsetStart;
      const bufOffset = overlapStart - pieceGlobalStart;

      const dir = path.dirname(span.diskPath);
      if (!this.ensuredDirs.has(dir)) {
        await fs.promises.mkdir(dir, { recursive: true });
        this.ensuredDirs.add(dir);
      }
      const fd = await this.acquireFileHandle(span.diskPath, 'r+');
      await fd.write(buf, bufOffset, writeLen, fileOffset);
    }
  }

  private async serveBlockRequest(conn: ActivePeerConn, pieceIdx: number, begin: number, length: number): Promise<void> {
    if (this.stopped || length <= 0 || length > 32768 || !this.weHavePiece(pieceIdx)) return;
    const globalUpKbps = this.callbacks.getSettings().globalUploadLimitKbps;
    const effectiveUpKbps =
      globalUpKbps > 0 && this.upLimitKbps > 0
        ? Math.min(globalUpKbps, this.upLimitKbps)
        : Math.max(globalUpKbps, this.upLimitKbps);
    if (effectiveUpKbps > 0 && this.upBytesThisSecond + length > effectiveUpKbps * 1024) {
      return;
    }

    const pieceGlobalStart = pieceIdx * this.pieceLength + begin;
    const pieceGlobalEnd = pieceGlobalStart + length;
    const outBuf = Buffer.alloc(length);

    for (const span of this.fileSpans) {
      if (span.offsetEnd <= pieceGlobalStart || span.offsetStart >= pieceGlobalEnd) continue;
      const overlapStart = Math.max(pieceGlobalStart, span.offsetStart);
      const overlapEnd = Math.min(pieceGlobalEnd, span.offsetEnd);
      const readLen = overlapEnd - overlapStart;
      if (readLen <= 0) continue;

      const fileOffset = overlapStart - span.offsetStart;
      const bufOffset = overlapStart - pieceGlobalStart;
      try {
        const fd = await this.acquireFileHandle(span.diskPath, 'r');
        await fd.read(outBuf, bufOffset, readLen, fileOffset);
      } catch {
        return;
      }
    }

    const header = Buffer.allocUnsafe(8);
    header.writeUInt32BE(pieceIdx, 0);
    header.writeUInt32BE(begin, 4);
    this.sendMessage(conn, 7, Buffer.concat([header, outBuf]));
    conn.upBytesTick += length;
    this.upBytesThisSecond += length;
    this.uploadedBytes += length;
  }

  private buildDisplayBitfieldHex(): string {
    if (this.pieceCount <= 0) return '';
    const slots = Math.min(256, this.pieceCount);
    const bytes = new Uint8Array(Math.ceil(slots / 8));
    for (let s = 0; s < slots; s++) {
      const mappedPiece = Math.floor((s / slots) * this.pieceCount);
      if (this.weHavePiece(mappedPiece)) {
        bytes[Math.floor(s / 8)] |= 1 << (7 - (s % 8));
      }
    }
    return Buffer.from(bytes).toString('hex');
  }

  private computeFileDownloadedBytes(): Map<number, number> {
    const map = new Map<number, number>();
    for (const span of this.fileSpans) {
      if (span.offsetEnd <= span.offsetStart || this.pieceLength <= 0) {
        map.set(span.fileIndex, 0);
        continue;
      }
      const firstPiece = Math.floor(span.offsetStart / this.pieceLength);
      const lastPiece = Math.floor((span.offsetEnd - 1) / this.pieceLength);
      let bytes = 0;
      for (let p = firstPiece; p <= lastPiece; p++) {
        if (!this.weHavePiece(p)) continue;
        const pStart = p * this.pieceLength;
        const pEnd = Math.min(this.totalBytes, pStart + this.pieceLength);
        bytes += Math.max(0, Math.min(pEnd, span.offsetEnd) - Math.max(pStart, span.offsetStart));
      }
      map.set(span.fileIndex, bytes);
    }
    return map;
  }

  private onTick(): void {
    if (this.stopped) return;
    const now = Date.now();
    this.downBytesThisSecond = 0;
    this.upBytesThisSecond = 0;

    // Resume any peer sockets paused by per-torrent download limit
    for (const peer of this.activePeers.values()) {
      if (peer.throttledPaused) {
        peer.throttledPaused = false;
        if (!peer.socket.destroyed) {
          peer.socket.resume();
          this.pumpRequests(peer);
        }
      }
    }

    // Expire stalled in-flight requests and metadata requests
    for (const [key, reqAt] of this.globalBlockRequested.entries()) {
      if (now - reqAt > IN_FLIGHT_TIMEOUT_MS) {
        this.globalBlockRequested.delete(key);
      }
    }
    if (!this.infoBytes && this.expectedMetadataSize > 0) {
      for (const peer of this.activePeers.values()) {
        if (peer.handshakeDone && peer.remoteUtMetadataId) {
          this.requestMetadataPieces(peer);
        }
      }
    }
    for (const [pIdx, state] of this.pieceBuffers.entries()) {
      if (now - state.lastActivity > STALE_PIECE_BUFFER_MS && state.receivedBlocks.size === 0) {
        this.pieceBuffers.delete(pIdx);
      }
    }

    this.dialPeers();
    void this.pumpWebSeeds();

    let downBps = 0;
    let upBps = 0;
    let seedPeers = 0;
    let totalPieceHits = 0;

    for (const peer of this.activePeers.values()) {
      const nextDown =
        peer.downSpeedBps === 0 ? peer.downBytesTick : peer.downSpeedBps * 0.6 + peer.downBytesTick * 0.4;
      const nextUp =
        peer.upSpeedBps === 0 ? peer.upBytesTick : peer.upSpeedBps * 0.6 + peer.upBytesTick * 0.4;
      peer.downSpeedBps = peer.downBytesTick === 0 && nextDown < 1 ? 0 : nextDown;
      peer.upSpeedBps = peer.upBytesTick === 0 && nextUp < 1 ? 0 : nextUp;
      downBps += peer.downSpeedBps;
      upBps += peer.upSpeedBps;
      peer.downBytesTick = 0;
      peer.upBytesTick = 0;

      // Clear stalled block requests on this peer and pump fresh requests
      if (peer.inFlight.size > 0) {
        let expiredAny = false;
        for (const [reqKey, reqAt] of peer.inFlight.entries()) {
          if (now - reqAt > IN_FLIGHT_TIMEOUT_MS) {
            peer.inFlight.delete(reqKey);
            this.globalBlockRequested.delete(reqKey);
            expiredAny = true;
          }
        }
        if (expiredAny) {
          this.pumpRequests(peer);
        }
      }

      if (peer.handshakeDone && now - peer.lastTxAt > KEEPALIVE_INTERVAL_MS) {
        this.safeWrite(peer, Buffer.alloc(4)); // BT keepalive
      }

      if (this.pieceCount > 0 && peer.handshakeDone) {
        totalPieceHits += peer.haveCount;
        if (peer.haveCount >= this.pieceCount) seedPeers++;
      }
    }

    for (const ws of this.webSeeds) {
      const nextWsDown =
        ws.downSpeedBps === 0 ? ws.downBytesTick : ws.downSpeedBps * 0.6 + ws.downBytesTick * 0.4;
      ws.downSpeedBps = ws.downBytesTick === 0 && nextWsDown < 1 ? 0 : nextWsDown;
      downBps += ws.downSpeedBps;
      ws.downBytesTick = 0;
    }

    this.currentDownBps = downBps;
    this.currentUpBps = upBps;

    this.speedHistory.push({
      timestamp: now,
      downloadBps: Math.round(downBps),
      uploadBps: Math.round(upBps),
    });
    if (this.speedHistory.length > 60) this.speedHistory.shift();

    const availability =
      this.pieceCount > 0 ? Math.round((totalPieceHits / this.pieceCount) * 100) / 100 : 0;
    const remaining = Math.max(0, this.totalBytes - this.downloadedBytes);
    const eta = this.completedAt ? 0 : computeEtaSeconds(remaining, downBps);

    let nextStatus: 'metadata' | 'downloading' | 'seeding' | 'completed' =
      this.pieceCount === 0 ? 'metadata' : this.completedAt ? 'seeding' : 'downloading';

    // Enforce seeding policy
    if (this.completedAt) {
      const ratio = this.downloadedBytes > 0 ? this.uploadedBytes / this.downloadedBytes : 0;
      const seededMins = (now - this.completedAt) / 60000;
      if (
        (this.ratioLimit > 0 && ratio >= this.ratioLimit) ||
        (this.seedTimeLimitMinutes > 0 && seededMins >= this.seedTimeLimitMinutes)
      ) {
        nextStatus = 'completed';
      }
    }

    let activeWebSeeds = 0;
    for (const w of this.webSeeds) {
      if (w.activePiece !== null) activeWebSeeds++;
    }

    this.callbacks.onProgress({
      downloadedBytes: this.downloadedBytes,
      uploadedBytes: this.uploadedBytes,
      downSpeedBps: Math.round(downBps),
      upSpeedBps: Math.round(upBps),
      etaSeconds: eta,
      seeds: seedPeers,
      peers: this.activePeers.size + activeWebSeeds,
      availability,
      piecesHex: this.buildDisplayBitfieldHex(),
      status: nextStatus,
      completedAt: this.completedAt,
      fileDownloadedBytes: this.computeFileDownloadedBytes(),
    });

    if (nextStatus === 'completed') {
      this.stop();
    }
  }
}

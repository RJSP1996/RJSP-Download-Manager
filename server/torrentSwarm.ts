import crypto from 'node:crypto';
import dgram from 'node:dgram';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { bencode, decodeBencode, decodeBencodeWithOffset, parseCompactPeers, parseCompactPeers6, parseInfoDict } from '../src/shared/bencode';
import type { FilePriority, SpeedSample, TorrentFileItem, TorrentPeer } from '../src/shared/types';
import { computeEtaSeconds, sanitizeFilename } from '../src/shared/utils';

const BLOCK_SIZE = 16384;
const METADATA_PIECE_SIZE = 16384;
const BT_PROTOCOL = 'BitTorrent protocol';

export interface DiscoveredPeer {
  address: string;
  port: number;
}

export interface UdpTrackerResponse {
  seeds: number;
  leechers: number;
  interval: number;
  peers: DiscoveredPeer[];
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
  const host = parsed.hostname;
  const trackerPort = Number(parsed.port || '80');
  if (!host || !trackerPort) throw new Error('Invalid UDP tracker URL');

  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket('udp4');
    let settled = false;
    let stage: 'connect' | 'announce' = 'connect';
    const txId = crypto.randomInt(0, 0x7fffffff);

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try {
          socket.close();
        } catch {
          // ignore
        }
        reject(new Error('UDP tracker timed out'));
      }
    }, 5000);

    const finish = (err: Error | null, result?: UdpTrackerResponse) => {
      if (settled) return;
      settled = true;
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

        socket.send(req, trackerPort, host);
        return;
      }

      if (stage === 'announce' && action === 1 && msg.length >= 20) {
        const interval = msg.readUInt32BE(8);
        const leechers = msg.readUInt32BE(12);
        const seeds = msg.readUInt32BE(16);
        const peers = parseCompactPeers(msg.subarray(20));
        finish(null, { seeds, leechers, interval, peers });
      }
    });

    // BEP-15 Connect Request
    const connectReq = Buffer.alloc(16);
    connectReq.writeBigUInt64BE(0x41727101980n, 0);
    connectReq.writeUInt32BE(0, 8);
    connectReq.writeUInt32BE(txId, 12);
    socket.send(connectReq, trackerPort, host);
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

interface ActivePeerConn {
  key: string;
  address: string;
  port: number;
  socket: net.Socket;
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
  inFlight: Set<string>; // `${pieceIndex}:${blockOffset}`
  downBytesTick: number;
  upBytesTick: number;
  downSpeedBps: number;
  upSpeedBps: number;
  rxBuffer: Buffer;
  outgoing: boolean;
}

interface FileSpan {
  fileIndex: number;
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
  };
  onMetadataResolved: (meta: {
    name: string;
    totalBytes: number;
    pieceLength: number;
    pieceCount: number;
    piecesHex: string;
    files: Array<{ fileIndex: number; path: string; sizeBytes: number }>;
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
}

export class TorrentSwarmSession {
  readonly torrentId: string;
  readonly infoHashHex: string;
  readonly infoHashBuf: Buffer;
  readonly peerId: Buffer;
  private savePath: string;
  private totalBytes: number;
  private pieceLength: number;
  private pieceCount: number;
  private piecesRaw: Buffer = Buffer.alloc(0);
  private infoBytes: Buffer | null = null;
  private sequential: boolean;
  private ratioLimit: number;
  private seedTimeLimitMinutes: number;
  private completedAt: number | null;
  private downloadedBytes = 0;
  private uploadedBytes = 0;

  private fileSpans: FileSpan[] = [];
  private havePieces: Uint8Array = new Uint8Array(0);
  private pieceBuffers = new Map<number, { buf: Buffer; receivedBlocks: Set<number>; totalBlocks: number; lastActivity: number }>();

  // Magnet metadata assembly
  private metadataPieces = new Map<number, Buffer>();
  private expectedMetadataSize = 0;
  private requestedMetadataPieces = new Set<number>();

  private knownPeers = new Map<string, DiscoveredPeer>();
  private triedAt = new Map<string, number>();
  private activePeers = new Map<string, ActivePeerConn>();
  private speedHistory: SpeedSample[] = [];
  private tickTimer: NodeJS.Timeout | null = null;
  private stopped = false;
  private callbacks: SwarmSessionCallbacks;

  constructor(opts: {
    torrentId: string;
    infoHash: string;
    peerId: Buffer;
    savePath: string;
    totalBytes: number;
    pieceLength: number;
    pieceCount: number;
    piecesRaw?: Buffer;
    infoBytes?: Buffer | null;
    files: TorrentFileItem[];
    sequential: boolean;
    ratioLimit: number;
    seedTimeLimitMinutes: number;
    completedAt: number | null;
    downloadedBytes: number;
    uploadedBytes: number;
    alreadyComplete?: boolean;
    callbacks: SwarmSessionCallbacks;
  }) {
    this.torrentId = opts.torrentId;
    this.infoHashHex = opts.infoHash.toLowerCase();
    this.infoHashBuf = Buffer.from(this.infoHashHex, 'hex');
    this.peerId = opts.peerId;
    this.savePath = opts.savePath;
    this.totalBytes = opts.totalBytes;
    this.pieceLength = opts.pieceLength;
    this.pieceCount = opts.pieceCount;
    if (opts.piecesRaw) this.piecesRaw = opts.piecesRaw;
    this.infoBytes = opts.infoBytes ?? null;
    this.sequential = opts.sequential;
    this.ratioLimit = opts.ratioLimit;
    this.seedTimeLimitMinutes = opts.seedTimeLimitMinutes;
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
      }
    }
  }

  private initPieceStructures(files: TorrentFileItem[]): void {
    this.havePieces = new Uint8Array(Math.ceil(this.pieceCount / 8));
    this.fileSpans = [];
    let offset = 0;
    for (const f of files) {
      const safeRelParts = f.path
        .split(/[\\/]+/)
        .filter(Boolean)
        .map((part) => sanitizeFilename(part));
      const diskPath = path.join(this.savePath, ...safeRelParts);
      this.fileSpans.push({
        fileIndex: f.fileIndex,
        diskPath,
        offsetStart: offset,
        offsetEnd: offset + f.sizeBytes,
        priority: f.priority,
      });
      offset += f.sizeBytes;
    }
  }

  start(): void {
    if (this.tickTimer) return;
    this.stopped = false;
    this.tickTimer = setInterval(() => this.onTick(), 1000);
  }

  stop(): void {
    this.stopped = true;
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
    for (const peer of this.activePeers.values()) {
      peer.socket.destroy();
    }
    this.activePeers.clear();
  }

  setSequential(seq: boolean): void {
    this.sequential = seq;
  }

  setSeedingLimits(ratio: number, mins: number): void {
    this.ratioLimit = ratio;
    this.seedTimeLimitMinutes = mins;
  }

  setFilePriority(fileIndex: number, priority: FilePriority): void {
    const span = this.fileSpans.find((f) => f.fileIndex === fileIndex);
    if (span) span.priority = priority;
  }

  addPeers(peers: DiscoveredPeer[]): void {
    for (const p of peers) {
      if (!p.address || !p.port || p.port <= 0 || p.port > 65535) continue;
      const key = `${p.address}:${p.port}`;
      if (!this.knownPeers.has(key)) {
        this.knownPeers.set(key, p);
      }
    }
    this.dialPeers();
  }

  attachIncomingSocket(socket: net.Socket, initialBuffer: Buffer, remotePeerId: Buffer, remoteExt: boolean): void {
    if (this.stopped) {
      socket.destroy();
      return;
    }
    const addr = socket.remoteAddress || 'unknown';
    const port = socket.remotePort || 0;
    const key = `${addr}:${port}`;
    if (this.activePeers.has(key)) {
      socket.destroy();
      return;
    }

    const conn = this.createPeerConn(socket, addr, port, false);
    conn.handshakeDone = true;
    conn.peerId = remotePeerId;
    conn.client = decodePeerClientName(remotePeerId);
    conn.remoteExtSupported = remoteExt;
    conn.rxBuffer = initialBuffer;

    this.activePeers.set(key, conn);
    this.sendHandshake(conn);
    if (this.pieceCount > 0) this.sendBitfield(conn);
    if (remoteExt) this.sendExtendedHandshake(conn);
    this.processPeerBuffer(conn);
  }

  getPeerList(): TorrentPeer[] {
    const list: TorrentPeer[] = [];
    for (const p of this.activePeers.values()) {
      let haveCount = 0;
      if (this.pieceCount > 0) {
        for (let i = 0; i < this.pieceCount; i++) {
          if (this.peerHasPiece(p, i)) haveCount++;
        }
      }
      const progress = this.pieceCount > 0 ? Math.round((haveCount / this.pieceCount) * 1000) / 10 : 0;
      const flags = [
        p.chokedByRemote ? 'c' : 'U',
        p.amInterested ? 'I' : '',
        p.remoteInterested ? 'i' : '',
        p.outgoing ? 'Out' : 'In',
      ].filter(Boolean).join(' ');

      list.push({
        address: p.address,
        port: p.port,
        client: p.client,
        progress,
        downSpeedBps: Math.round(p.downSpeedBps),
        upSpeedBps: Math.round(p.upSpeedBps),
        flags,
      });
    }
    return list;
  }

  getSpeedHistory(): SpeedSample[] {
    return this.speedHistory;
  }

  private dialPeers(): void {
    if (this.stopped) return;
    const settings = this.callbacks.getSettings();
    const maxConn = settings.lowResourceMode
      ? Math.min(16, settings.maxGlobalConnections)
      : Math.min(40, settings.maxGlobalConnections);

    if (this.activePeers.size >= maxConn) return;

    const now = Date.now();
    for (const [key, peer] of this.knownPeers.entries()) {
      if (this.activePeers.size >= maxConn) break;
      if (this.activePeers.has(key)) continue;
      const lastTry = this.triedAt.get(key) ?? 0;
      if (now - lastTry < 30000) continue;

      this.triedAt.set(key, now);
      this.connectToPeer(peer);
    }
  }

  private connectToPeer(peer: DiscoveredPeer): void {
    const key = `${peer.address}:${peer.port}`;
    const socket = net.connect({ host: peer.address, port: peer.port });
    socket.setTimeout(15000);
    const conn = this.createPeerConn(socket, peer.address, peer.port, true);
    this.activePeers.set(key, conn);

    socket.once('connect', () => {
      if (this.stopped) {
        socket.destroy();
        return;
      }
      this.sendHandshake(conn);
    });
  }

  private createPeerConn(socket: net.Socket, address: string, port: number, outgoing: boolean): ActivePeerConn {
    const key = `${address}:${port}`;
    const conn: ActivePeerConn = {
      key,
      address,
      port,
      socket,
      handshakeDone: false,
      remoteExtSupported: false,
      remoteUtMetadataId: null,
      remoteUtPexId: null,
      metadataSize: 0,
      peerId: null,
      client: 'Connecting…',
      chokedByRemote: true,
      amChokingRemote: true,
      amInterested: false,
      remoteInterested: false,
      bitfield: new Uint8Array(Math.max(1, Math.ceil(Math.max(1, this.pieceCount) / 8))),
      inFlight: new Set(),
      downBytesTick: 0,
      upBytesTick: 0,
      downSpeedBps: 0,
      upSpeedBps: 0,
      rxBuffer: Buffer.alloc(0),
      outgoing,
    };

    socket.on('data', (chunk: Buffer) => {
      if (this.stopped) return;
      conn.rxBuffer = Buffer.concat([conn.rxBuffer, chunk]);
      this.processPeerBuffer(conn);
    });

    socket.on('timeout', () => socket.destroy());
    socket.on('error', () => {
      this.activePeers.delete(key);
    });
    socket.on('close', () => {
      this.activePeers.delete(key);
    });

    return conn;
  }

  private sendHandshake(conn: ActivePeerConn): void {
    const buf = Buffer.alloc(68);
    buf.writeUInt8(19, 0);
    buf.write(BT_PROTOCOL, 1, 'ascii');
    buf[25] = 0x10; // BEP-10 extension protocol support
    this.infoHashBuf.copy(buf, 28);
    this.peerId.copy(buf, 48);
    this.safeWrite(conn, buf);
  }

  private safeWrite(conn: ActivePeerConn, buf: Buffer): void {
    if (!conn.socket.destroyed && conn.socket.writable) {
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
      v: 'RJSP Download Manager 1.7.0',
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
  }

  private handlePeerMessage(conn: ActivePeerConn, msgId: number, payload: Buffer): void {
    switch (msgId) {
      case 0: // choke
        conn.chokedByRemote = true;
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
          this.setPeerBit(conn, pieceIdx);
          this.evaluateInterest(conn);
          this.pumpRequests(conn);
        }
        break;
      case 5: // bitfield
        conn.bitfield = Uint8Array.from(payload);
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
          conn.downBytesTick += data.length;
          conn.inFlight.delete(`${idx}:${begin}`);
          void this.handleIncomingBlock(idx, begin, data).then(() => {
            this.pumpRequests(conn);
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
          conn.client = new TextDecoder().decode(clientName).slice(0, 48);
        }
        return;
      }

      if (extId === 1 && conn.remoteUtMetadataId !== null) {
        // ut_metadata message
        const { value, nextOffset } = decodeBencodeWithOffset(payload);
        if (!(value instanceof Map)) return;
        const msgType = value.get('msg_type');
        const piece = value.get('piece');
        if (typeof msgType !== 'number' || typeof piece !== 'number') return;

        if (msgType === 1 && !this.infoBytes) {
          // Metadata piece data
          const data = payload.subarray(nextOffset);
          this.metadataPieces.set(piece, Buffer.from(data));
          this.tryFinalizeMetadata();
          if (!this.infoBytes) this.requestMetadataPieces(conn);
        } else if (msgType === 0 && this.infoBytes) {
          // Peer requesting metadata piece from us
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
          if (added instanceof Uint8Array) discovered.push(...parseCompactPeers(added));
          if (added6 instanceof Uint8Array) discovered.push(...parseCompactPeers6(added6));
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
    for (let i = 0; i < totalPieces; i++) {
      if (this.metadataPieces.has(i) || this.requestedMetadataPieces.has(i)) continue;
      this.requestedMetadataPieces.add(i);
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
      this.requestedMetadataPieces.clear();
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

  private getPiecePriority(pieceIdx: number): 'skip' | 'low' | 'normal' | 'high' {
    if (this.fileSpans.length === 0 || this.pieceLength <= 0) return 'normal';
    const pStart = pieceIdx * this.pieceLength;
    const pEnd = Math.min(this.totalBytes, pStart + this.pieceLength);
    let best: 'skip' | 'low' | 'normal' | 'high' = 'skip';
    const rank = { skip: 0, low: 1, normal: 2, high: 3 };
    for (const f of this.fileSpans) {
      if (f.offsetEnd <= pStart || f.offsetStart >= pEnd) continue;
      if (rank[f.priority] > rank[best]) best = f.priority;
    }
    return best;
  }

  private evaluateInterest(conn: ActivePeerConn): void {
    if (this.pieceCount === 0) return;
    let wantAny = false;
    for (let i = 0; i < this.pieceCount; i++) {
      if (!this.weHavePiece(i) && this.getPiecePriority(i) !== 'skip' && this.peerHasPiece(conn, i)) {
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

    // 1. Finish already-started piece buffers that this peer has
    for (const [pieceIdx, state] of this.pieceBuffers.entries()) {
      if (!this.peerHasPiece(conn, pieceIdx) || this.weHavePiece(pieceIdx)) continue;
      const pieceBytes = pieceIdx === this.pieceCount - 1
        ? this.totalBytes - pieceIdx * this.pieceLength
        : this.pieceLength;
      for (let b = 0; b < state.totalBlocks; b++) {
        if (state.receivedBlocks.has(b)) continue;
        const begin = b * BLOCK_SIZE;
        const key = `${pieceIdx}:${begin}`;
        if (conn.inFlight.has(key)) continue;
        const len = Math.min(BLOCK_SIZE, pieceBytes - begin);
        if (len > 0) return { pieceIdx, begin, len };
      }
    }

    // 2. Pick a new piece respecting priority & sequential/rarest-first
    const tiers: Array<'high' | 'normal' | 'low'> = ['high', 'normal', 'low'];
    for (const tier of tiers) {
      let chosenPiece = -1;
      let bestAvailability = Infinity;

      for (let i = 0; i < this.pieceCount; i++) {
        if (this.weHavePiece(i) || this.pieceBuffers.has(i)) continue;
        if (this.getPiecePriority(i) !== tier) continue;
        if (!this.peerHasPiece(conn, i)) continue;

        if (this.sequential) {
          chosenPiece = i;
          break;
        }

        let avail = 0;
        for (const p of this.activePeers.values()) {
          if (this.peerHasPiece(p, i)) avail++;
        }
        if (avail < bestAvailability) {
          bestAvailability = avail;
          chosenPiece = i;
          if (avail <= 1) break;
        }
      }

      if (chosenPiece !== -1) {
        const pieceBytes = chosenPiece === this.pieceCount - 1
          ? this.totalBytes - chosenPiece * this.pieceLength
          : this.pieceLength;
        const totalBlocks = Math.ceil(pieceBytes / BLOCK_SIZE);
        this.pieceBuffers.set(chosenPiece, {
          buf: Buffer.alloc(pieceBytes),
          receivedBlocks: new Set(),
          totalBlocks,
          lastActivity: Date.now(),
        });
        const len = Math.min(BLOCK_SIZE, pieceBytes);
        return { pieceIdx: chosenPiece, begin: 0, len };
      }
    }

    return null;
  }

  private pumpRequests(conn: ActivePeerConn): void {
    if (this.stopped || conn.chokedByRemote || !conn.amInterested || this.pieceCount === 0) return;
    while (conn.inFlight.size < 8) {
      const next = this.pickNextBlockForPeer(conn);
      if (!next) break;
      const key = `${next.pieceIdx}:${next.begin}`;
      conn.inFlight.add(key);
      const req = Buffer.allocUnsafe(12);
      req.writeUInt32BE(next.pieceIdx, 0);
      req.writeUInt32BE(next.begin, 4);
      req.writeUInt32BE(next.len, 8);
      this.sendMessage(conn, 6, req);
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

    // Verify SHA-1 hash of completed piece
    const expectedHash = this.piecesRaw.subarray(pieceIdx * 20, pieceIdx * 20 + 20);
    const actualHash = crypto.createHash('sha1').update(state.buf).digest();
    if (expectedHash.length === 20 && !actualHash.equals(expectedHash)) {
      this.pieceBuffers.delete(pieceIdx);
      return;
    }

    this.pieceBuffers.delete(pieceIdx);
    this.markHavePiece(pieceIdx);
    await this.writePieceToDisk(pieceIdx, state.buf);

    this.downloadedBytes = Math.min(this.totalBytes, this.downloadedBytes + state.buf.length);

    // Broadcast HAVE to connected peers
    const havePayload = Buffer.allocUnsafe(4);
    havePayload.writeUInt32BE(pieceIdx, 0);
    for (const peer of this.activePeers.values()) {
      this.sendMessage(peer, 4, havePayload);
      this.evaluateInterest(peer);
    }

    // Check full completion
    let allNeededDone = true;
    for (let i = 0; i < this.pieceCount; i++) {
      if (this.getPiecePriority(i) !== 'skip' && !this.weHavePiece(i)) {
        allNeededDone = false;
        break;
      }
    }
    if (allNeededDone && !this.completedAt) {
      this.completedAt = Date.now();
      this.callbacks.onCompletedHistory();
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

      fs.mkdirSync(path.dirname(span.diskPath), { recursive: true });
      const exists = fs.existsSync(span.diskPath);
      const fd = await fs.promises.open(span.diskPath, exists ? 'r+' : 'w+');
      try {
        await fd.write(buf, bufOffset, writeLen, fileOffset);
      } finally {
        await fd.close();
      }
    }
  }

  private async serveBlockRequest(conn: ActivePeerConn, pieceIdx: number, begin: number, length: number): Promise<void> {
    if (this.stopped || length <= 0 || length > 32768 || !this.weHavePiece(pieceIdx)) return;
    const upLimitKbps = this.callbacks.getSettings().globalUploadLimitKbps;
    if (upLimitKbps > 0 && conn.upSpeedBps > upLimitKbps * 1024) {
      return; // Simple upload cap guard
    }

    const pieceGlobalStart = pieceIdx * this.pieceLength + begin;
    const pieceGlobalEnd = pieceGlobalStart + length;
    const outBuf = Buffer.alloc(length);

    for (const span of this.fileSpans) {
      if (span.offsetEnd <= pieceGlobalStart || span.offsetStart >= pieceGlobalEnd) continue;
      if (!fs.existsSync(span.diskPath)) return;
      const overlapStart = Math.max(pieceGlobalStart, span.offsetStart);
      const overlapEnd = Math.min(pieceGlobalEnd, span.offsetEnd);
      const readLen = overlapEnd - overlapStart;
      if (readLen <= 0) continue;

      const fileOffset = overlapStart - span.offsetStart;
      const bufOffset = overlapStart - pieceGlobalStart;
      const fd = await fs.promises.open(span.diskPath, 'r');
      try {
        await fd.read(outBuf, bufOffset, readLen, fileOffset);
      } finally {
        await fd.close();
      }
    }

    const header = Buffer.allocUnsafe(8);
    header.writeUInt32BE(pieceIdx, 0);
    header.writeUInt32BE(begin, 4);
    this.sendMessage(conn, 7, Buffer.concat([header, outBuf]));
    conn.upBytesTick += length;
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
      if (span.offsetEnd <= span.offsetStart) {
        map.set(span.fileIndex, 0);
        continue;
      }
      if (this.pieceLength <= 0) {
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
    this.dialPeers();

    let downBps = 0;
    let upBps = 0;
    let seedPeers = 0;
    let totalPieceHits = 0;

    for (const peer of this.activePeers.values()) {
      peer.downSpeedBps = peer.downSpeedBps === 0 ? peer.downBytesTick : peer.downSpeedBps * 0.6 + peer.downBytesTick * 0.4;
      peer.upSpeedBps = peer.upSpeedBps === 0 ? peer.upBytesTick : peer.upSpeedBps * 0.6 + peer.upBytesTick * 0.4;
      downBps += peer.downSpeedBps;
      upBps += peer.upSpeedBps;
      peer.downBytesTick = 0;
      peer.upBytesTick = 0;

      if (this.pieceCount > 0) {
        let count = 0;
        for (let i = 0; i < this.pieceCount; i++) {
          if (this.peerHasPiece(peer, i)) count++;
        }
        totalPieceHits += count;
        if (count >= this.pieceCount) seedPeers++;
      }
    }

    this.speedHistory.push({
      timestamp: Date.now(),
      downloadBps: Math.round(downBps),
      uploadBps: Math.round(upBps),
    });
    if (this.speedHistory.length > 60) this.speedHistory.shift();

    const availability = this.pieceCount > 0
      ? Math.round((totalPieceHits / this.pieceCount) * 100) / 100
      : 0;
    const remaining = Math.max(0, this.totalBytes - this.downloadedBytes);
    const eta = this.completedAt ? 0 : computeEtaSeconds(remaining, downBps);

    let nextStatus: 'metadata' | 'downloading' | 'seeding' | 'completed' =
      this.pieceCount === 0 ? 'metadata' : this.completedAt ? 'seeding' : 'downloading';

    // Enforce seeding policy
    if (this.completedAt) {
      const ratio = this.downloadedBytes > 0 ? this.uploadedBytes / this.downloadedBytes : 0;
      const seededMins = (Date.now() - this.completedAt) / 60000;
      if (
        (this.ratioLimit > 0 && ratio >= this.ratioLimit) ||
        (this.seedTimeLimitMinutes > 0 && seededMins >= this.seedTimeLimitMinutes)
      ) {
        nextStatus = 'completed';
      }
    }

    this.callbacks.onProgress({
      downloadedBytes: this.downloadedBytes,
      uploadedBytes: this.uploadedBytes,
      downSpeedBps: Math.round(downBps),
      upSpeedBps: Math.round(upBps),
      etaSeconds: eta,
      seeds: seedPeers,
      peers: this.activePeers.size,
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

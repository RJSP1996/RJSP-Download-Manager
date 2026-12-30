import crypto from 'node:crypto';
import dgram from 'node:dgram';
import dns from 'node:dns';
import {
  bencode,
  compareXorDistance,
  decodeBencode,
  parseCompactNodes,
  parseCompactPeers,
} from '../src/shared/bencode';
import type { DiscoveredPeer } from './torrentSwarm';

const DHT_BOOTSTRAP_ROUTERS: Array<{ host: string; port: number }> = [
  { host: 'router.bittorrent.com', port: 6881 },
  { host: 'dht.transmissionbt.com', port: 6881 },
  { host: 'router.utorrent.com', port: 6881 },
  { host: 'dht.libtorrent.org', port: 25401 },
  { host: 'dht.aelitis.com', port: 6881 },
];

const LPD_MULTICAST_ADDR = '239.192.152.143';
const LPD_MULTICAST_PORT = 6771;

const MAX_ROUTING_NODES = 400;
const LOOKUP_ALPHA = 8;
const LOOKUP_MAX_QUERIES = 96;
const LOOKUP_MAX_DEPTH = 7;
const QUERY_TIMEOUT_MS = 3500;

interface DhtNodeEndpoint {
  address: string;
  port: number;
  idHex?: string;
  idBuf?: Buffer;
  lastSeen: number;
}

interface LookupCandidate {
  address: string;
  port: number;
  idBuf?: Buffer;
  depth: number;
}

interface LookupSession {
  targetHashHex: string;
  targetHashBuf: Buffer;
  mode: 'find_node' | 'get_peers';
  onPeers?: (peers: DiscoveredPeer[]) => void;
  candidates: LookupCandidate[];
  seenNodes: Set<string>;
  queriesSent: number;
  inFlight: number;
  peersFound: number;
  stopped: boolean;
}

interface PendingQuery {
  session: LookupSession;
  timer: NodeJS.Timeout;
  depth: number;
}

/**
 * Pure Node.js BEP-5 Kademlia DHT client over UDP.
 * Supports startup routing-table bootstrapping (`find_node`), XOR-sorted iterative
 * `get_peers` lookups across up to 7 Kademlia hops, and incoming `ping` replies.
 */
export class DhtDiscoveryClient {
  private socket: dgram.Socket | null = null;
  private boundReady: Promise<boolean>;
  private nodeId: Buffer = crypto.randomBytes(20);
  private txCounter = 1;
  private routingNodes = new Map<string, DhtNodeEndpoint>();
  private pending = new Map<string, PendingQuery>();
  private activeSessions = new Set<LookupSession>();
  private bootstrapResolved = false;
  private bootstrapInFlight: Promise<void> | null = null;
  private refreshTimer: NodeJS.Timeout | null = null;
  private onNodesChanged?: () => void;
  private lastNotifyAt = 0;

  constructor(opts?: { autoBootstrap?: boolean; onNodesChanged?: () => void }) {
    this.onNodesChanged = opts?.onNodesChanged;
    this.boundReady = this.initSocket();
    if (opts?.autoBootstrap !== false) {
      void this.boundReady.then((ok) => {
        if (ok) {
          void this.bootstrap();
        }
      });
      this.refreshTimer = setInterval(() => {
        if (this.routingNodes.size < 24) {
          void this.bootstrap();
        }
      }, 60_000);
      this.refreshTimer.unref?.();
    }
  }

  setOnNodesChanged(cb: () => void): void {
    this.onNodesChanged = cb;
  }

  private initSocket(): Promise<boolean> {
    return new Promise((resolve) => {
      try {
        const sock = dgram.createSocket('udp4');
        let settled = false;
        const done = (ok: boolean) => {
          if (!settled) {
            settled = true;
            resolve(ok);
          }
        };
        sock.on('error', () => {
          done(false);
        });
        sock.on('message', (msg, rinfo) => {
          this.handleMessage(msg, rinfo);
        });
        sock.once('listening', () => {
          done(true);
        });
        sock.bind(0, '0.0.0.0');
        sock.unref?.();
        this.socket = sock;
      } catch {
        this.socket = null;
        resolve(false);
      }
    });
  }

  getKnownNodeCount(): number {
    return this.routingNodes.size;
  }

  private addRoutingNode(address: string, port: number, idHex?: string): void {
    if (!address || port <= 0 || port > 65535) return;
    const key = `${address}:${port}`;
    const existing = this.routingNodes.get(key);
    let resolvedIdHex = idHex || existing?.idHex;
    let idBuf = existing?.idBuf;
    if (idHex && /^[a-f0-9]{40}$/i.test(idHex)) {
      resolvedIdHex = idHex.toLowerCase();
      idBuf = Buffer.from(resolvedIdHex, 'hex');
    }

    this.routingNodes.set(key, {
      address,
      port,
      idHex: resolvedIdHex,
      idBuf,
      lastSeen: Date.now(),
    });

    if (this.routingNodes.size > MAX_ROUTING_NODES) {
      // Evict oldest entry without an ID first, otherwise oldest entry overall
      let evictKey: string | undefined;
      for (const [k, v] of this.routingNodes.entries()) {
        if (!v.idBuf) {
          evictKey = k;
          break;
        }
        if (!evictKey) evictKey = k;
      }
      if (evictKey) this.routingNodes.delete(evictKey);
    }

    if (this.onNodesChanged) {
      const now = Date.now();
      if (now - this.lastNotifyAt > 1500) {
        this.lastNotifyAt = now;
        this.onNodesChanged();
      }
    }
  }

  private async ensureBootstrapNodes(): Promise<void> {
    if (this.bootstrapResolved && this.routingNodes.size >= 4) return;
    if (this.bootstrapInFlight) {
      await this.bootstrapInFlight;
      return;
    }
    this.bootstrapInFlight = Promise.all(
      DHT_BOOTSTRAP_ROUTERS.map(
        (router) =>
          new Promise<void>((resolve) => {
            dns.lookup(router.host, { family: 4, all: true }, (err, records) => {
              if (!err && Array.isArray(records)) {
                for (const rec of records) {
                  if (rec.address) {
                    this.addRoutingNode(rec.address, router.port);
                  }
                }
              }
              resolve();
            });
          }),
      ),
    )
      .then(() => {
        if (this.routingNodes.size > 0) {
          this.bootstrapResolved = true;
        }
      })
      .finally(() => {
        this.bootstrapInFlight = null;
      });
    await this.bootstrapInFlight;
  }

  private nextTxId(): Buffer {
    const id = this.txCounter++ & 0xffff;
    const b = Buffer.allocUnsafe(2);
    b.writeUInt16BE(id, 0);
    return b;
  }

  private sortCandidatesForTarget(session: LookupSession): void {
    const target = session.targetHashBuf;
    session.candidates.sort((a, b) => {
      if (a.idBuf && b.idBuf) {
        return compareXorDistance(target, a.idBuf, b.idBuf);
      }
      if (a.idBuf) return -1;
      if (b.idBuf) return 1;
      return a.depth - b.depth;
    });
    if (session.candidates.length > 160) {
      session.candidates.length = 160;
    }
  }

  private enqueueCandidates(session: LookupSession, list: LookupCandidate[]): void {
    let added = false;
    for (const item of list) {
      const key = `${item.address}:${item.port}`;
      if (session.seenNodes.has(key)) continue;
      if (item.depth > LOOKUP_MAX_DEPTH) continue;
      session.candidates.push(item);
      added = true;
    }
    if (added) {
      this.sortCandidatesForTarget(session);
    }
  }

  private pumpLookup(session: LookupSession): void {
    if (!this.socket || session.stopped) return;
    if (session.mode === 'get_peers' && session.peersFound >= 50) return;

    while (
      session.inFlight < LOOKUP_ALPHA &&
      session.queriesSent < LOOKUP_MAX_QUERIES &&
      session.candidates.length > 0
    ) {
      const next = session.candidates.shift()!;
      const nodeKey = `${next.address}:${next.port}`;
      if (session.seenNodes.has(nodeKey)) continue;
      if (next.depth > LOOKUP_MAX_DEPTH) continue;
      session.seenNodes.add(nodeKey);
      this.sendQuery(session, next);
    }

    if (session.inFlight === 0 && (session.candidates.length === 0 || session.queriesSent >= LOOKUP_MAX_QUERIES)) {
      session.stopped = true;
      this.activeSessions.delete(session);
    }
  }

  private sendQuery(session: LookupSession, targetNode: LookupCandidate): void {
    if (!this.socket) return;
    const tx = this.nextTxId();
    const txHex = tx.toString('hex');

    const payload =
      session.mode === 'find_node'
        ? bencode({
            t: new Uint8Array(tx),
            y: 'q',
            q: 'find_node',
            a: {
              id: new Uint8Array(this.nodeId),
              target: new Uint8Array(session.targetHashBuf),
            },
          })
        : bencode({
            t: new Uint8Array(tx),
            y: 'q',
            q: 'get_peers',
            a: {
              id: new Uint8Array(this.nodeId),
              info_hash: new Uint8Array(session.targetHashBuf),
            },
          });

    session.queriesSent++;
    session.inFlight++;

    const timer = setTimeout(() => {
      if (!this.pending.delete(txHex)) return;
      session.inFlight = Math.max(0, session.inFlight - 1);
      this.pumpLookup(session);
    }, QUERY_TIMEOUT_MS);
    timer.unref?.();

    this.pending.set(txHex, {
      session,
      timer,
      depth: targetNode.depth,
    });

    try {
      this.socket.send(Buffer.from(payload), targetNode.port, targetNode.address);
    } catch {
      clearTimeout(timer);
      this.pending.delete(txHex);
      session.inFlight = Math.max(0, session.inFlight - 1);
    }
  }

  /**
   * Populates routing table nodes on startup using BEP-5 `find_node` queries.
   */
  async bootstrap(): Promise<void> {
    const ready = await this.boundReady;
    if (!ready || !this.socket) return;
    await this.ensureBootstrapNodes();
    if (this.routingNodes.size === 0) return;

    const session: LookupSession = {
      targetHashHex: this.nodeId.toString('hex'),
      targetHashBuf: Buffer.from(this.nodeId),
      mode: 'find_node',
      candidates: Array.from(this.routingNodes.values()).map((n) => ({
        address: n.address,
        port: n.port,
        idBuf: n.idBuf,
        depth: 0,
      })),
      seenNodes: new Set<string>(),
      queriesSent: 0,
      inFlight: 0,
      peersFound: 0,
      stopped: false,
    };

    this.activeSessions.add(session);
    this.sortCandidatesForTarget(session);
    this.pumpLookup(session);
  }

  /**
   * Executes an iterative XOR-sorted BEP-5 `get_peers` search for `infoHashHex`.
   */
  async findPeers(infoHashHex: string, onPeers: (peers: DiscoveredPeer[]) => void): Promise<void> {
    const ready = await this.boundReady;
    if (!ready || !this.socket) return;
    const cleanHex = infoHashHex.trim().toLowerCase();
    if (!/^[a-f0-9]{40}$/.test(cleanHex)) return;
    const infoHashBuf = Buffer.from(cleanHex, 'hex');

    await this.ensureBootstrapNodes();
    if (this.routingNodes.size === 0) return;

    const session: LookupSession = {
      targetHashHex: cleanHex,
      targetHashBuf: infoHashBuf,
      mode: 'get_peers',
      onPeers,
      candidates: Array.from(this.routingNodes.values()).map((n) => ({
        address: n.address,
        port: n.port,
        idBuf: n.idBuf,
        depth: 0,
      })),
      seenNodes: new Set<string>(),
      queriesSent: 0,
      inFlight: 0,
      peersFound: 0,
      stopped: false,
    };

    this.activeSessions.add(session);
    this.sortCandidatesForTarget(session);
    // Keep top 48 closest known nodes + routers as initial seed candidates
    if (session.candidates.length > 48) {
      session.candidates = session.candidates.slice(0, 48);
    }
    this.pumpLookup(session);
  }

  private handleMessage(msg: Buffer, rinfo: dgram.RemoteInfo): void {
    try {
      const val = decodeBencode(new Uint8Array(msg));
      if (!(val instanceof Map)) return;
      const yBytes = val.get('y');
      const tBytes = val.get('t');
      if (!(yBytes instanceof Uint8Array) || !(tBytes instanceof Uint8Array)) return;
      const y = new TextDecoder().decode(yBytes);

      if (y === 'q') {
        const qBytes = val.get('q');
        const q = qBytes instanceof Uint8Array ? new TextDecoder().decode(qBytes) : '';
        if (q === 'ping') {
          const resp = bencode({
            t: tBytes,
            y: 'r',
            r: { id: new Uint8Array(this.nodeId) },
          });
          this.socket?.send(Buffer.from(resp), rinfo.port, rinfo.address);
        } else if (q === 'get_peers') {
          const closestNodes = this.packClosestNodesBytes(20);
          const token = crypto.createHash('sha1').update(`${rinfo.address}:${this.nodeId.toString('hex')}`).digest().subarray(0, 4);
          const resp = bencode({
            t: tBytes,
            y: 'r',
            r: {
              id: new Uint8Array(this.nodeId),
              token: new Uint8Array(token),
              nodes: new Uint8Array(closestNodes),
            },
          });
          this.socket?.send(Buffer.from(resp), rinfo.port, rinfo.address);
        }
        return;
      }

      if (y === 'r') {
        const txHex = Buffer.from(tBytes).toString('hex');
        const query = this.pending.get(txHex);
        if (!query) return;
        clearTimeout(query.timer);
        this.pending.delete(txHex);

        const session = query.session;
        session.inFlight = Math.max(0, session.inFlight - 1);

        const rMap = val.get('r');
        if (!(rMap instanceof Map)) {
          this.pumpLookup(session);
          return;
        }

        const idVal = rMap.get('id');
        const responderIdHex =
          idVal instanceof Uint8Array && idVal.length === 20
            ? Buffer.from(idVal).toString('hex')
            : undefined;
        this.addRoutingNode(rinfo.address, rinfo.port, responderIdHex);

        const valuesVal = rMap.get('values');
        const foundPeers: DiscoveredPeer[] = [];
        if (Array.isArray(valuesVal)) {
          for (const entry of valuesVal) {
            if (entry instanceof Uint8Array) {
              foundPeers.push(...parseCompactPeers(entry));
            }
          }
        } else if (valuesVal instanceof Uint8Array) {
          foundPeers.push(...parseCompactPeers(valuesVal));
        }

        if (foundPeers.length > 0 && session.onPeers) {
          session.peersFound += foundPeers.length;
          session.onPeers(foundPeers);
        }

        const nodesVal = rMap.get('nodes');
        if (nodesVal instanceof Uint8Array && query.depth < LOOKUP_MAX_DEPTH) {
          const parsedNodes = parseCompactNodes(nodesVal);
          const nextCandidates: LookupCandidate[] = [];
          for (const node of parsedNodes) {
            this.addRoutingNode(node.address, node.port, node.idHex);
            nextCandidates.push({
              address: node.address,
              port: node.port,
              idBuf: Buffer.from(node.idHex, 'hex'),
              depth: query.depth + 1,
            });
          }
          this.enqueueCandidates(session, nextCandidates);
        }

        this.pumpLookup(session);
      }
    } catch {
      // Ignore malformed UDP DHT frames
    }
  }

  private packClosestNodesBytes(limit = 8): Buffer {
    const out: Buffer[] = [];
    for (const n of this.routingNodes.values()) {
      if (!n.idBuf || n.idBuf.length !== 20) continue;
      const parts = n.address.split('.').map(Number);
      if (parts.length !== 4 || parts.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) continue;
      const rec = Buffer.allocUnsafe(26);
      n.idBuf.copy(rec, 0);
      rec[20] = parts[0];
      rec[21] = parts[1];
      rec[22] = parts[2];
      rec[23] = parts[3];
      rec.writeUInt16BE(n.port, 24);
      out.push(rec);
      if (out.length >= limit) break;
    }
    return Buffer.concat(out);
  }

  stop(): void {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
    for (const s of this.activeSessions) s.stopped = true;
    this.activeSessions.clear();
    for (const q of this.pending.values()) clearTimeout(q.timer);
    this.pending.clear();
    try {
      this.socket?.close();
    } catch {
      // ignore
    }
    this.socket = null;
  }
}

/**
 * Pure Node.js BEP-14 Local Peer Discovery (multicast LAN announcement & listener).
 */
export class LpdDiscoveryClient {
  private socket: dgram.Socket | null = null;
  private cookie = crypto.randomBytes(8).toString('hex');
  private listeners = new Map<string, (peers: DiscoveredPeer[]) => void>();
  private started = false;

  ensureStarted(): void {
    if (this.started) return;
    this.started = true;
    try {
      const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      sock.on('error', () => {
        // Multicast might be unavailable on restricted adapters
      });
      sock.on('message', (msg, rinfo) => {
        this.handleSearchPacket(msg.toString('utf8'), rinfo.address);
      });
      sock.bind(LPD_MULTICAST_PORT, () => {
        try {
          sock.addMembership(LPD_MULTICAST_ADDR);
          sock.setMulticastTTL(1);
          sock.setMulticastLoopback(false);
        } catch {
          // Ignore membership failures on loopback-only envs
        }
      });
      sock.unref?.();
      this.socket = sock;
    } catch {
      this.socket = null;
    }
  }

  registerInfoHash(infoHashHex: string, onPeers: (peers: DiscoveredPeer[]) => void): void {
    this.listeners.set(infoHashHex.toLowerCase(), onPeers);
  }

  unregisterInfoHash(infoHashHex: string): void {
    this.listeners.delete(infoHashHex.toLowerCase());
  }

  announce(infoHashHex: string, tcpPort: number): void {
    this.ensureStarted();
    if (!this.socket || tcpPort <= 0) return;
    const payload = [
      'BT-SEARCH * HTTP/1.1',
      `Host: ${LPD_MULTICAST_ADDR}:${LPD_MULTICAST_PORT}`,
      `Port: ${tcpPort}`,
      `Infohash: ${infoHashHex.toLowerCase()}`,
      `cookie: ${this.cookie}`,
      '',
      '',
    ].join('\r\n');
    try {
      this.socket.send(Buffer.from(payload, 'utf8'), LPD_MULTICAST_PORT, LPD_MULTICAST_ADDR);
    } catch {
      // Ignore send failure
    }
  }

  private handleSearchPacket(text: string, senderIp: string): void {
    if (!text.startsWith('BT-SEARCH')) return;
    let port = 0;
    let infoHash = '';
    let cookie = '';
    for (const line of text.split(/\r?\n/)) {
      const colon = line.indexOf(':');
      if (colon <= 0) continue;
      const key = line.slice(0, colon).trim().toLowerCase();
      const val = line.slice(colon + 1).trim();
      if (key === 'port') port = Number(val) || 0;
      else if (key === 'infohash') infoHash = val.toLowerCase();
      else if (key === 'cookie') cookie = val;
    }
    if (!infoHash || port <= 0 || port > 65535 || cookie === this.cookie) return;
    const cb = this.listeners.get(infoHash);
    if (cb) {
      cb([{ address: senderIp, port }]);
    }
  }

  stop(): void {
    this.listeners.clear();
    this.started = false;
    try {
      this.socket?.close();
    } catch {
      // ignore
    }
    this.socket = null;
  }
}

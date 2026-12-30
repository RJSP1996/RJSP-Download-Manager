import crypto from 'node:crypto';
import dgram from 'node:dgram';
import dns from 'node:dns';
import { bencode, decodeBencode, parseCompactNodes, parseCompactPeers } from '../src/shared/bencode';
import type { DiscoveredPeer } from './torrentSwarm';

const DHT_BOOTSTRAP_ROUTERS: Array<{ host: string; port: number }> = [
  { host: 'router.bittorrent.com', port: 6881 },
  { host: 'dht.transmissionbt.com', port: 6881 },
  { host: 'router.utorrent.com', port: 6881 },
  { host: 'dht.libtorrent.org', port: 25401 },
];

const LPD_MULTICAST_ADDR = '239.192.152.143';
const LPD_MULTICAST_PORT = 6771;

interface DhtNodeEndpoint {
  address: string;
  port: number;
  idHex?: string;
  lastSeen: number;
}

interface PendingQuery {
  targetHashHex: string;
  onPeers: (peers: DiscoveredPeer[]) => void;
  timer: NodeJS.Timeout;
  depth: number;
  seenNodes: Set<string>;
}

/**
 * Pure Node.js BEP-5 Kademlia DHT client over UDP.
 * Supports KRPC `get_peers` and `find_node` iterative lookups plus incoming `ping` replies.
 */
export class DhtDiscoveryClient {
  private socket: dgram.Socket | null = null;
  private nodeId: Buffer = crypto.randomBytes(20);
  private txCounter = 1;
  private routingNodes = new Map<string, DhtNodeEndpoint>();
  private pending = new Map<string, PendingQuery>();
  private bootstrapResolved = false;
  private bootstrapInFlight: Promise<void> | null = null;

  constructor() {
    this.initSocket();
  }

  private initSocket(): void {
    try {
      const sock = dgram.createSocket('udp4');
      sock.on('error', () => {
        // Ignore transient UDP socket errors in sandboxed/offline environments
      });
      sock.on('message', (msg, rinfo) => {
        this.handleMessage(msg, rinfo);
      });
      sock.bind(0, '0.0.0.0');
      this.socket = sock;
    } catch {
      this.socket = null;
    }
  }

  getKnownNodeCount(): number {
    return this.routingNodes.size;
  }

  private addRoutingNode(address: string, port: number, idHex?: string): void {
    if (!address || port <= 0 || port > 65535) return;
    const key = `${address}:${port}`;
    this.routingNodes.set(key, { address, port, idHex, lastSeen: Date.now() });
    if (this.routingNodes.size > 240) {
      const oldestKey = this.routingNodes.keys().next().value;
      if (oldestKey) this.routingNodes.delete(oldestKey);
    }
  }

  private async ensureBootstrapNodes(): Promise<void> {
    if (this.bootstrapResolved && this.routingNodes.size > 0) return;
    if (this.bootstrapInFlight) {
      await this.bootstrapInFlight;
      return;
    }
    this.bootstrapInFlight = Promise.all(
      DHT_BOOTSTRAP_ROUTERS.map(
        (router) =>
          new Promise<void>((resolve) => {
            dns.lookup(router.host, { family: 4 }, (err, address) => {
              if (!err && address) {
                this.addRoutingNode(address, router.port);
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

  private sendGetPeers(
    endpoint: { address: string; port: number },
    infoHashBuf: Buffer,
    targetHashHex: string,
    onPeers: (peers: DiscoveredPeer[]) => void,
    depth: number,
    seenNodes: Set<string>,
  ): void {
    if (!this.socket) return;
    const nodeKey = `${endpoint.address}:${endpoint.port}`;
    if (seenNodes.has(nodeKey) || seenNodes.size > 48) return;
    seenNodes.add(nodeKey);

    const tx = this.nextTxId();
    const txHex = tx.toString('hex');
    const msg = bencode({
      t: new Uint8Array(tx),
      y: 'q',
      q: 'get_peers',
      a: {
        id: new Uint8Array(this.nodeId),
        info_hash: new Uint8Array(infoHashBuf),
      },
    });

    const timer = setTimeout(() => {
      this.pending.delete(txHex);
    }, 3500);

    this.pending.set(txHex, {
      targetHashHex,
      onPeers,
      timer,
      depth,
      seenNodes,
    });

    try {
      this.socket.send(Buffer.from(msg), endpoint.port, endpoint.address);
    } catch {
      clearTimeout(timer);
      this.pending.delete(txHex);
    }
  }

  async findPeers(infoHashHex: string, onPeers: (peers: DiscoveredPeer[]) => void): Promise<void> {
    if (!this.socket) return;
    const cleanHex = infoHashHex.trim().toLowerCase();
    if (!/^[a-f0-9]{40}$/.test(cleanHex)) return;
    const infoHashBuf = Buffer.from(cleanHex, 'hex');

    await this.ensureBootstrapNodes();
    const endpoints = Array.from(this.routingNodes.values()).slice(-16);
    if (endpoints.length === 0) return;

    const seenNodes = new Set<string>();
    for (const ep of endpoints) {
      this.sendGetPeers(ep, infoHashBuf, cleanHex, onPeers, 0, seenNodes);
    }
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
        }
        return;
      }

      if (y === 'r') {
        const txHex = Buffer.from(tBytes).toString('hex');
        const query = this.pending.get(txHex);
        if (!query) return;
        clearTimeout(query.timer);
        this.pending.delete(txHex);

        this.addRoutingNode(rinfo.address, rinfo.port);

        const rMap = val.get('r');
        if (!(rMap instanceof Map)) return;

        const valuesVal = rMap.get('values');
        const foundPeers: DiscoveredPeer[] = [];
        if (Array.isArray(valuesVal)) {
          for (const entry of valuesVal) {
            if (entry instanceof Uint8Array) {
              foundPeers.push(...parseCompactPeers(entry));
            }
          }
        }
        if (foundPeers.length > 0) {
          query.onPeers(foundPeers);
        }

        const nodesVal = rMap.get('nodes');
        if (nodesVal instanceof Uint8Array && query.depth < 2) {
          const parsedNodes = parseCompactNodes(nodesVal);
          const infoHashBuf = Buffer.from(query.targetHashHex, 'hex');
          for (const node of parsedNodes.slice(0, 8)) {
            this.addRoutingNode(node.address, node.port, node.idHex);
            this.sendGetPeers(
              { address: node.address, port: node.port },
              infoHashBuf,
              query.targetHashHex,
              query.onPeers,
              query.depth + 1,
              query.seenNodes,
            );
          }
        }
      }
    } catch {
      // Ignore malformed UDP DHT frames
    }
  }

  stop(): void {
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

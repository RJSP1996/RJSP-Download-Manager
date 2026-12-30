/**
 * Minimal, zero-dependency BEncode decoder & .torrent metadata parser.
 * Computes exact raw `info` dictionary byte range so the caller can hash it with SHA-1
 * using Node's crypto module (or Web Crypto) without re-encoding discrepancies.
 */

export interface DecodedTorrentFile {
  path: string;
  sizeBytes: number;
}

export interface ParsedTorrentBuffer {
  name: string;
  announce: string | null;
  trackers: string[];
  webSeeds: string[];
  pieceLength: number;
  pieceCount: number;
  totalBytes: number;
  files: DecodedTorrentFile[];
  infoStart: number;
  infoEnd: number;
  comment: string | null;
  createdBy: string | null;
  isPrivate: boolean;
}

type BencodeValue =
  | number
  | Uint8Array
  | BencodeValue[]
  | Map<string, BencodeValue>;

interface ParseState {
  buf: Uint8Array;
  pos: number;
  infoStart: number;
  infoEnd: number;
}

const textDecoder = new TextDecoder('utf-8', { fatal: false });

function decodeAscii(bytes: Uint8Array, start: number, end: number): string {
  return textDecoder.decode(bytes.subarray(start, end));
}

function parseValue(state: ParseState, trackInfoKey: boolean): BencodeValue {
  if (state.pos >= state.buf.length) {
    throw new Error('Unexpected end of bencode data');
  }
  const ch = state.buf[state.pos];

  // Integer: i<num>e
  if (ch === 0x69) {
    state.pos++;
    const end = state.buf.indexOf(0x65, state.pos);
    if (end === -1) throw new Error('Unterminated bencode integer');
    const numStr = decodeAscii(state.buf, state.pos, end);
    if (!/^-?\d+$/.test(numStr)) throw new Error(`Invalid bencode integer: ${numStr}`);
    state.pos = end + 1;
    return Number(numStr);
  }

  // List: l<items>e
  if (ch === 0x6c) {
    state.pos++;
    const list: BencodeValue[] = [];
    while (state.pos < state.buf.length && state.buf[state.pos] !== 0x65) {
      list.push(parseValue(state, false));
    }
    if (state.pos >= state.buf.length) throw new Error('Unterminated bencode list');
    state.pos++;
    return list;
  }

  // Dictionary: d<key><val>...e
  if (ch === 0x64) {
    state.pos++;
    const map = new Map<string, BencodeValue>();
    while (state.pos < state.buf.length && state.buf[state.pos] !== 0x65) {
      const keyBytes = parseByteString(state);
      const key = textDecoder.decode(keyBytes);
      if (trackInfoKey && key === 'info') {
        const start = state.pos;
        const val = parseValue(state, false);
        state.infoStart = start;
        state.infoEnd = state.pos;
        map.set(key, val);
      } else {
        map.set(key, parseValue(state, false));
      }
    }
    if (state.pos >= state.buf.length) throw new Error('Unterminated bencode dictionary');
    state.pos++;
    return map;
  }

  // Byte string: <len>:<bytes>
  if (ch >= 0x30 && ch <= 0x39) {
    return parseByteString(state);
  }

  throw new Error(`Invalid bencode token at byte ${state.pos}`);
}

function parseByteString(state: ParseState): Uint8Array {
  const colon = state.buf.indexOf(0x3a, state.pos);
  if (colon === -1) throw new Error('Malformed bencode byte string');
  const lenStr = decodeAscii(state.buf, state.pos, colon);
  if (!/^\d+$/.test(lenStr)) throw new Error(`Invalid bencode string length: ${lenStr}`);
  const len = Number(lenStr);
  const start = colon + 1;
  const end = start + len;
  if (end > state.buf.length) throw new Error('Bencode byte string overflows buffer');
  state.pos = end;
  return state.buf.subarray(start, end);
}

function asString(val: BencodeValue | undefined): string | null {
  if (val instanceof Uint8Array) return textDecoder.decode(val);
  return null;
}

function asNumber(val: BencodeValue | undefined): number | null {
  return typeof val === 'number' && Number.isFinite(val) ? val : null;
}

export function parseTorrentBuffer(data: Uint8Array): ParsedTorrentBuffer {
  if (!(data instanceof Uint8Array) || data.length === 0) {
    throw new Error('Empty torrent file');
  }
  const state: ParseState = { buf: data, pos: 0, infoStart: -1, infoEnd: -1 };
  const root = parseValue(state, true);
  if (!(root instanceof Map)) {
    throw new Error('Torrent root must be a bencode dictionary');
  }

  const info = root.get('info');
  if (!(info instanceof Map) || state.infoStart === -1 || state.infoEnd === -1) {
    throw new Error('Torrent file missing valid info dictionary');
  }

  const name = asString(info.get('name.utf-8')) ?? asString(info.get('name')) ?? 'Unnamed Torrent';
  const pieceLength = asNumber(info.get('piece length')) ?? 0;
  const piecesRaw = info.get('pieces');
  const pieceCount = piecesRaw instanceof Uint8Array ? Math.floor(piecesRaw.length / 20) : 0;

  const announce = asString(root.get('announce'));
  const trackerSet = new Set<string>();
  if (announce) trackerSet.add(announce.trim());

  const announceList = root.get('announce-list');
  if (Array.isArray(announceList)) {
    for (const tier of announceList) {
      if (Array.isArray(tier)) {
        for (const item of tier) {
          const url = asString(item)?.trim();
          if (url) trackerSet.add(url);
        }
      }
    }
  }

  const files: DecodedTorrentFile[] = [];
  let totalBytes = 0;

  const multiFiles = info.get('files');
  if (Array.isArray(multiFiles)) {
    for (const entry of multiFiles) {
      if (!(entry instanceof Map)) continue;
      const sizeBytes = asNumber(entry.get('length')) ?? 0;
      const pathParts = entry.get('path.utf-8') ?? entry.get('path');
      const parts: string[] = [];
      if (Array.isArray(pathParts)) {
        for (const part of pathParts) {
          const s = asString(part);
          if (s) parts.push(s);
        }
      }
      const filePath = parts.length > 0 ? parts.join('/') : `file_${files.length + 1}`;
      files.push({ path: filePath, sizeBytes });
      totalBytes += sizeBytes;
    }
  } else {
    const sizeBytes = asNumber(info.get('length')) ?? 0;
    files.push({ path: name, sizeBytes });
    totalBytes = sizeBytes;
  }

  const webSeedSet = new Set<string>();
  const urlList = root.get('url-list');
  if (Array.isArray(urlList)) {
    for (const item of urlList) {
      const u = asString(item)?.trim();
      if (u && /^https?:\/\//i.test(u)) webSeedSet.add(u);
    }
  } else {
    const singleSeed = asString(urlList)?.trim();
    if (singleSeed && /^https?:\/\//i.test(singleSeed)) webSeedSet.add(singleSeed);
  }

  return {
    name,
    announce,
    trackers: Array.from(trackerSet),
    webSeeds: Array.from(webSeedSet),
    pieceLength,
    pieceCount,
    totalBytes,
    files,
    infoStart: state.infoStart,
    infoEnd: state.infoEnd,
    comment: asString(root.get('comment')),
    createdBy: asString(root.get('created by')),
    isPrivate: asNumber(info.get('private')) === 1,
  };
}

/**
 * Parse a raw bencoded `info` dictionary buffer (received via BEP-9 ut_metadata).
 */
export function parseInfoDict(infoBytes: Uint8Array): {
  name: string;
  pieceLength: number;
  pieceCount: number;
  totalBytes: number;
  files: DecodedTorrentFile[];
  piecesRaw: Uint8Array;
} {
  const state: ParseState = { buf: infoBytes, pos: 0, infoStart: -1, infoEnd: -1 };
  const info = parseValue(state, false);
  if (!(info instanceof Map)) {
    throw new Error('Metadata info payload is not a valid bencode dictionary');
  }

  const name = asString(info.get('name.utf-8')) ?? asString(info.get('name')) ?? 'Unnamed Torrent';
  const pieceLength = asNumber(info.get('piece length')) ?? 0;
  const piecesVal = info.get('pieces');
  const piecesRaw = piecesVal instanceof Uint8Array ? piecesVal : new Uint8Array(0);
  const pieceCount = Math.floor(piecesRaw.length / 20);

  const files: DecodedTorrentFile[] = [];
  let totalBytes = 0;

  const multiFiles = info.get('files');
  if (Array.isArray(multiFiles)) {
    for (const entry of multiFiles) {
      if (!(entry instanceof Map)) continue;
      const sizeBytes = asNumber(entry.get('length')) ?? 0;
      const pathParts = entry.get('path.utf-8') ?? entry.get('path');
      const parts: string[] = [];
      if (Array.isArray(pathParts)) {
        for (const part of pathParts) {
          const s = asString(part);
          if (s) parts.push(s);
        }
      }
      const filePath = parts.length > 0 ? parts.join('/') : `file_${files.length + 1}`;
      files.push({ path: filePath, sizeBytes });
      totalBytes += sizeBytes;
    }
  } else {
    const sizeBytes = asNumber(info.get('length')) ?? 0;
    files.push({ path: name, sizeBytes });
    totalBytes = sizeBytes;
  }

  return { name, pieceLength, pieceCount, totalBytes, files, piecesRaw };
}

/**
 * Decode any bencode buffer and return both the parsed value and byte offset consumed.
 */
export function decodeBencodeWithOffset(data: Uint8Array, startPos = 0): { value: BencodeValue; nextOffset: number } {
  const state: ParseState = { buf: data, pos: startPos, infoStart: -1, infoEnd: -1 };
  const value = parseValue(state, false);
  return { value, nextOffset: state.pos };
}

export function decodeBencode(data: Uint8Array): BencodeValue {
  return decodeBencodeWithOffset(data, 0).value;
}

/**
 * Parse 6-byte compact IPv4 peers (4-byte IP + 2-byte big-endian port).
 */
export function parseCompactPeers(bytes: Uint8Array): Array<{ address: string; port: number }> {
  const peers: Array<{ address: string; port: number }> = [];
  for (let i = 0; i + 6 <= bytes.length; i += 6) {
    const ip = `${bytes[i]}.${bytes[i + 1]}.${bytes[i + 2]}.${bytes[i + 3]}`;
    const port = (bytes[i + 4] << 8) | bytes[i + 5];
    if (port > 0 && bytes[i] !== 0) {
      peers.push({ address: ip, port });
    }
  }
  return peers;
}

/**
 * Parse 26-byte compact DHT IPv4 nodes (20-byte node ID + 4-byte IP + 2-byte big-endian port).
 */
export function parseCompactNodes(bytes: Uint8Array): Array<{ idHex: string; address: string; port: number }> {
  const nodes: Array<{ idHex: string; address: string; port: number }> = [];
  for (let i = 0; i + 26 <= bytes.length; i += 26) {
    let idHex = '';
    for (let j = 0; j < 20; j++) {
      idHex += bytes[i + j].toString(16).padStart(2, '0');
    }
    const ip = `${bytes[i + 20]}.${bytes[i + 21]}.${bytes[i + 22]}.${bytes[i + 23]}`;
    const port = (bytes[i + 24] << 8) | bytes[i + 25];
    if (port > 0 && bytes[i + 20] !== 0) {
      nodes.push({ idHex, address: ip, port });
    }
  }
  return nodes;
}

/**
 * Parse 18-byte compact IPv6 peers (16-byte IPv6 + 2-byte big-endian port).
 */
export function parseCompactPeers6(bytes: Uint8Array): Array<{ address: string; port: number }> {
  const peers: Array<{ address: string; port: number }> = [];
  for (let i = 0; i + 18 <= bytes.length; i += 18) {
    const groups: string[] = [];
    for (let g = 0; g < 16; g += 2) {
      groups.push(((bytes[i + g] << 8) | bytes[i + g + 1]).toString(16));
    }
    const port = (bytes[i + 16] << 8) | bytes[i + 17];
    if (port > 0) {
      peers.push({ address: groups.join(':'), port });
    }
  }
  return peers;
}

/**
 * Computes big-endian bitwise XOR distance between two equal-length 160-bit node/infoHash buffers.
 */
export function xorDistance(a: Uint8Array, b: Uint8Array): Uint8Array {
  const len = Math.min(a.length, b.length);
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = a[i] ^ b[i];
  }
  return out;
}

/**
 * Compares two 160-bit IDs by XOR distance to a target hash (< 0 means `a` is closer to `target` than `b`).
 */
export function compareXorDistance(target: Uint8Array, a: Uint8Array, b: Uint8Array): number {
  const len = Math.min(target.length, a.length, b.length);
  for (let i = 0; i < len; i++) {
    const da = target[i] ^ a[i];
    const db = target[i] ^ b[i];
    if (da !== db) return da - db;
  }
  return a.length - b.length;
}

/**
 * Simple BEncode encoder helper (used by unit tests, BEP-10 messages, and torrent utilities).
 */
export function bencode(value: unknown): Uint8Array {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];

  function write(v: unknown): void {
    if (typeof v === 'number' && Number.isInteger(v)) {
      chunks.push(enc.encode(`i${v}e`));
    } else if (typeof v === 'string') {
      const b = enc.encode(v);
      chunks.push(enc.encode(`${b.length}:`), b);
    } else if (v instanceof Uint8Array) {
      chunks.push(enc.encode(`${v.length}:`), v);
    } else if (Array.isArray(v)) {
      chunks.push(enc.encode('l'));
      for (const item of v) write(item);
      chunks.push(enc.encode('e'));
    } else if (v instanceof Map) {
      chunks.push(enc.encode('d'));
      const keys = Array.from(v.keys()).sort();
      for (const k of keys) {
        write(String(k));
        write(v.get(k));
      }
      chunks.push(enc.encode('e'));
    } else if (v && typeof v === 'object') {
      chunks.push(enc.encode('d'));
      const keys = Object.keys(v as Record<string, unknown>).sort();
      for (const k of keys) {
        write(k);
        write((v as Record<string, unknown>)[k]);
      }
      chunks.push(enc.encode('e'));
    }
  }

  write(value);
  const total = chunks.reduce((sum, c) => sum + c.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

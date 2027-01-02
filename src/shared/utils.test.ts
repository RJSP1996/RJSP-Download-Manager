import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  applyBatchRenamePattern,
  buildSitePresetHeaders,
  categorizeFile,
  computeAdaptiveRootFontSize,
  computeConstrainedWindowBounds,
  computeEtaSeconds,
  computeOverallProgress,
  computePieceBuckets,
  computeRetryBackoffMs,
  computeTorrentHealth,
  detectLinkType,
  ensureMediaExtension,
  extractDownloadLinksFromText,
  extractFilenameFromUrl,
  extractYouTubePlaylistId,
  extractYouTubeVideoId,
  findMatchingSitePreset,
  formatBytes,
  formatDateKey,
  formatEta,
  formatRatio,
  formatSpeed,
  getPreviewKind,
  getProtocolLabel,
  isRetryableDownloadError,
  isYouTubeChannelUrl,
  isYouTubeCollectionUrl,
  isYouTubePlaylistUrl,
  isYouTubeUrl,
  matchAutoRule,
  matchesRssFilters,
  matchSitePresetDomain,
  parseChecksumSidecar,
  parseCustomHeadersText,
  parseMagnetUri,
  parseMirrorUrlsText,
  parsePlaylistRange,
  parseRssXml,
  sanitizeFilename,
  selectFallbackTrackers,
  shouldBypassProxy,
  smoothSpeedBps,
  validateDownloadUrl,
} from './utils';
import type { AutoRule } from './types';
import {
  bencode,
  compareXorDistance,
  parseCompactNodes,
  parseCompactPeers,
  parseCompactPeers6,
  parseInfoDict,
  parseTorrentBuffer,
  xorDistance,
} from './bencode';
import { extractArchiveFile, isSupportedArchive } from '../../server/archiveExtractor';
import { assertAllowedStorageDir, getAllowedStorageRoots } from '../../server/security';
import {
  buildChunkedStreamUrl,
  getClientStreamHeaders,
  getFfmpegSearchCandidates,
  isDownloadableFormat,
  parseFfmpegDurationSeconds,
  parseFfmpegProgressBlock,
  sortMuxedForAudio,
} from '../../server/youtubeClient';
import type { SitePreset } from './types';
import {
  openSafeSqliteDatabase,
  sanitizeDbEta,
  sanitizeDbNonNegInt,
} from '../../server/sqliteSafe';
import { DatabaseSync } from 'node:sqlite';
import { MAX_ETA_SECONDS } from './utils';

test('detectLinkType identifies supported protocols accurately', () => {
  assert.equal(detectLinkType('https://example.com/archive.zip'), 'https');
  assert.equal(detectLinkType('http://example.com/file.bin'), 'http');
  assert.equal(detectLinkType('ftp://files.example.org/pub/data.tar.gz'), 'ftp');
  assert.equal(detectLinkType('ftps://secure.example.org/pub/data.tar.gz'), 'ftps');
  assert.equal(getProtocolLabel('ftps'), 'FTPS');
  assert.equal(detectLinkType('https://example.com/linux.iso.torrent'), 'torrent');
  assert.equal(
    detectLinkType('magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=Ubuntu'),
    'magnet',
  );
  assert.equal(detectLinkType('vektor-test://speedtest-16mb.bin'), 'internal-test');
  assert.equal(detectLinkType('javascript:alert(1)'), 'unknown');
  assert.equal(detectLinkType('file:///etc/passwd'), 'unknown');
});

test('validateDownloadUrl rejects invalid schemes and accepts valid ones', () => {
  assert.equal(validateDownloadUrl('https://cdn.example.com/app.exe').valid, true);
  assert.equal(validateDownloadUrl('ftps://secure.example.com/pack.zip').valid, true);
  assert.equal(validateDownloadUrl('javascript:void(0)').valid, false);
  assert.equal(validateDownloadUrl('').valid, false);
  assert.equal(validateDownloadUrl('magnet:?xt=urn:btih:invalid').valid, false);
  assert.equal(
    validateDownloadUrl('magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567').valid,
    true,
  );
});

test('parseMagnetUri extracts infoHash, name, trackers, and exact length', () => {
  const magnet = parseMagnetUri(
    'magnet:?xt=urn:btih:ABCDEF0123456789ABCDEF0123456789ABCDEF01&dn=Debian+ISO&tr=udp%3A%2F%2Ftracker.opentrackr.org%3A1337%2Fannounce&tr=https%3A%2F%2Ftracker.example.org%2Fannounce&xl=4294967296',
  );
  assert.ok(magnet);
  assert.equal(magnet.infoHash, 'abcdef0123456789abcdef0123456789abcdef01');
  assert.equal(magnet.name, 'Debian ISO');
  assert.equal(magnet.trackers.length, 2);
  assert.equal(magnet.exactLength, 4294967296);

  // Quoted magnet link from browser shell
  const quoted = parseMagnetUri(
    '"magnet:?xt=urn:btih:1122334455667788990011223344556677889900&dn=Quoted+Torrent"',
  );
  assert.ok(quoted);
  assert.equal(quoted.infoHash, '1122334455667788990011223344556677889900');
  assert.equal(quoted.name, 'Quoted Torrent');

  // Browser magnet:// protocol with trailing slash
  const browserScheme = parseMagnetUri(
    'magnet://?xt=urn:btih:aabbccddeeff00112233445566778899aabbccdd&dn=Browser+Variant/',
  );
  assert.ok(browserScheme);
  assert.equal(browserScheme.infoHash, 'aabbccddeeff00112233445566778899aabbccdd');
  assert.equal(browserScheme.name, 'Browser Variant');
});

test('sanitizeFilename prevents path traversal and illegal Windows chars', () => {
  assert.equal(sanitizeFilename('../../etc/passwd'), 'passwd');
  assert.equal(sanitizeFilename('C:\\Windows\\System32\\cmd.exe'), 'cmd.exe');
  assert.equal(sanitizeFilename('my<file>:name?.zip'), 'my_file_name_.zip');
  assert.equal(sanitizeFilename('CON.txt'), '_CON.txt');
  assert.equal(sanitizeFilename('   '), 'download.bin');
});

test('extractFilenameFromUrl parses encoded filenames safely', () => {
  assert.equal(
    extractFilenameFromUrl('https://example.com/releases/Vektor%20Setup%201.0.exe?token=abc'),
    'Vektor Setup 1.0.exe',
  );
  assert.equal(extractFilenameFromUrl('vektor-test://sample-32mb.bin'), 'sample-32mb.bin');
});

test('categorizeFile maps extensions to expected categories', () => {
  assert.equal(categorizeFile('ubuntu.iso'), 'Compressed');
  assert.equal(categorizeFile('installer.exe'), 'Programs');
  assert.equal(categorizeFile('movie.mkv'), 'Videos');
  assert.equal(categorizeFile('track.flac'), 'Audio');
  assert.equal(categorizeFile('report.pdf'), 'Documents');
  assert.equal(categorizeFile('photo.webp'), 'Images');
  assert.equal(categorizeFile('linux.torrent'), 'Torrents');
  assert.equal(categorizeFile('README'), 'Other');
});

test('formatting helpers return crisp tabular-friendly strings', () => {
  assert.equal(formatBytes(0), '0 B');
  assert.equal(formatBytes(1024), '1.0 KB');
  assert.equal(formatBytes(5 * 1024 * 1024), '5.0 MB');
  assert.equal(formatSpeed(2.5 * 1024 * 1024), '2.50 MB/s');
  assert.equal(formatEta(null), '—');
  assert.equal(formatEta(45), '45s');
  assert.equal(formatEta(125), '2m 5s');
  assert.equal(formatEta(3720), '1h 2m');
  assert.equal(formatRatio(512, 1024), '0.50');
  assert.equal(formatRatio(0, 0), '0.00');
  assert.equal(computeOverallProgress(25, 100), 25);
  assert.equal(computeEtaSeconds(1000, 250), 4);
});

test('parseTorrentBuffer decodes single-file and multi-file bencode torrents', () => {
  const dummyPieces = new Uint8Array(40); // 2 SHA-1 hashes
  const single = bencode({
    announce: 'udp://tracker.opentrackr.org:1337/announce',
    'announce-list': [['https://tracker.example.org/announce']],
    comment: 'Unit test torrent',
    info: {
      name: 'ubuntu-24.04.iso',
      length: 536870912,
      'piece length': 262144,
      pieces: dummyPieces,
    },
  });
  const parsedSingle = parseTorrentBuffer(single);
  assert.equal(parsedSingle.name, 'ubuntu-24.04.iso');
  assert.equal(parsedSingle.totalBytes, 536870912);
  assert.equal(parsedSingle.pieceCount, 2);
  assert.equal(parsedSingle.trackers.length, 2);
  assert.equal(parsedSingle.files.length, 1);
  assert.ok(parsedSingle.infoEnd > parsedSingle.infoStart);

  const multi = bencode({
    announce: 'https://tracker.example.com/announce',
    info: {
      name: 'ReleasePack',
      'piece length': 131072,
      pieces: new Uint8Array(20),
      files: [
        { length: 1024, path: ['docs', 'readme.txt'] },
        { length: 4096, path: ['bin', 'app.exe'] },
      ],
    },
  });
  const parsedMulti = parseTorrentBuffer(multi);
  assert.equal(parsedMulti.name, 'ReleasePack');
  assert.equal(parsedMulti.totalBytes, 5120);
  assert.equal(parsedMulti.files.length, 2);
  assert.equal(parsedMulti.files[0].path, 'docs/readme.txt');
  assert.equal(parsedMulti.files[1].path, 'bin/app.exe');
});

test('extractDownloadLinksFromText extracts plain URLs, magnets, and relative HTML hrefs', () => {
  const html = `
    <a href="/files/setup.exe">Setup</a>
    <a href="https://cdn.example.org/pack.zip">Pack</a>
    <a href="ftp://mirror.example.org/archive.tar.gz">FTP</a>
    <a href="ftps://secure.example.org/release.bin">FTPS</a>
    <a href="javascript:void(0)">Ignore</a>
    <p>Also grab magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=Test</p>
  `;
  const links = extractDownloadLinksFromText(html, 'https://example.org/downloads/index.html');
  assert.equal(links.length, 5);
  assert.equal(links[0].url, 'https://example.org/files/setup.exe');
  assert.equal(links[1].url, 'https://cdn.example.org/pack.zip');
  assert.equal(links[2].url, 'ftp://mirror.example.org/archive.tar.gz');
  assert.equal(links[3].url, 'ftps://secure.example.org/release.bin');
  assert.equal(links[3].protocol, 'ftps');
  assert.equal(links[4].protocol, 'magnet');
});

test('parseCustomHeadersText and parseMirrorUrlsText sanitize and parse inputs', () => {
  const headers = parseCustomHeadersText('Cookie: session=abc\nReferer: https://example.com/\nInvalidHeader');
  assert.equal(headers.Cookie, 'session=abc');
  assert.equal(headers.Referer, 'https://example.com/');
  assert.equal(Object.keys(headers).length, 2);

  const mirrors = parseMirrorUrlsText('https://m1.example.com/a.zip\nftp://m2.example.com/a.zip, ftps://m3.example.com/a.zip, bad://foo');
  assert.deepEqual(mirrors, [
    'https://m1.example.com/a.zip',
    'ftp://m2.example.com/a.zip',
    'ftps://m3.example.com/a.zip',
  ]);
});

test('parseCompactPeers and parseInfoDict parse BEncode peer & metadata buffers', () => {
  const rawPeers = new Uint8Array([192, 0, 2, 10, 0x1a, 0xe1, 198, 51, 100, 4, 0x05, 0x39]);
  const peers = parseCompactPeers(rawPeers);
  assert.deepEqual(peers, [
    { address: '192.0.2.10', port: 6881 },
    { address: '198.51.100.4', port: 1337 },
  ]);

  const infoBytes = bencode({
    name: 'ubuntu-mini.iso',
    length: 1048576,
    'piece length': 262144,
    pieces: new Uint8Array(80),
  });
  const parsedInfo = parseInfoDict(infoBytes);
  assert.equal(parsedInfo.name, 'ubuntu-mini.iso');
  assert.equal(parsedInfo.totalBytes, 1048576);
  assert.equal(parsedInfo.pieceCount, 4);
  assert.equal(parsedInfo.files.length, 1);
});

test('matchSitePresetDomain and buildSitePresetHeaders match domains and encode Basic Auth', () => {
  assert.equal(matchSitePresetDomain('*.example.org', 'cdn.example.org'), true);
  assert.equal(matchSitePresetDomain('*.example.org', 'example.org'), true);
  assert.equal(matchSitePresetDomain('dl.example.org', 'other.example.org'), false);

  const presets: SitePreset[] = [
    {
      id: 'p1',
      domainPattern: '*.releases.org',
      label: 'Releases Auth',
      username: 'alice',
      password: 'secret',
      cookie: 'sid=xyz123',
      headers: { Referer: 'https://releases.org/' },
      enabled: true,
      createdAt: 1,
      updatedAt: 1,
    },
  ];
  const matched = findMatchingSitePreset('https://dl.releases.org/pack.iso', presets);
  assert.ok(matched);
  const hdrs = buildSitePresetHeaders(matched);
  assert.equal(hdrs.Cookie, 'sid=xyz123');
  assert.equal(hdrs.Referer, 'https://releases.org/');
  assert.equal(hdrs.Authorization, `Basic ${Buffer.from('alice:secret').toString('base64')}`);
});

test('parseCompactNodes parses BEP-5 26-byte compact DHT nodes', () => {
  const buf = new Uint8Array(26);
  for (let i = 0; i < 20; i++) buf[i] = i + 1;
  buf[20] = 67;
  buf[21] = 215;
  buf[22] = 246;
  buf[23] = 10;
  buf[24] = 0x1a;
  buf[25] = 0xe1; // 6881
  const nodes = parseCompactNodes(buf);
  assert.equal(nodes.length, 1);
  assert.equal(nodes[0].address, '67.215.246.10');
  assert.equal(nodes[0].port, 6881);
  assert.equal(nodes[0].idHex.length, 40);
});

test('getPreviewKind classifies image, video, audio, text, and unsupported files', () => {
  assert.equal(getPreviewKind('screenshot.png'), 'image');
  assert.equal(getPreviewKind('clip.mp4'), 'video');
  assert.equal(getPreviewKind('song.flac'), 'audio');
  assert.equal(getPreviewKind('release-notes.md'), 'text');
  assert.equal(getPreviewKind('archive.zip'), 'none');
  assert.equal(getPreviewKind('payload.bin', 'application/json'), 'text');
});

test('computePieceBuckets maps small and large torrents proportionally', () => {
  // 8 pieces, bitmask 11110000 => 0xf0 => first 4 pieces have, last 4 missing
  const exact = computePieceBuckets('f0', 8, 240);
  assert.equal(exact.verifiedCount, 4);
  assert.equal(exact.buckets.length, 8);
  assert.equal(exact.buckets[0].ratio, 1);
  assert.equal(exact.buckets[4].ratio, 0);

  // 1000 pieces bucketed down to 100 buckets, all present (250 hex chars of 'f')
  const fullHex = 'ff'.repeat(125);
  const large = computePieceBuckets(fullHex, 1000, 100);
  assert.equal(large.verifiedCount, 1000);
  assert.equal(large.buckets.length, 100);
  assert.equal(large.buckets[0].startPiece, 0);
  assert.equal(large.buckets[99].endPiece, 999);
});

test('BEP-19 web seeds and parseCompactPeers6 IPv6 peer parsing work accurately', () => {
  const magnet = parseMagnetUri(
    'magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=WebSeedPack&ws=https%3A%2F%2Fmirror1.example.org%2F&ws=http%3A%2F%2Fmirror2.example.org%2Ffile.bin',
  );
  assert.ok(magnet);
  assert.deepEqual(magnet.webSeeds, [
    'https://mirror1.example.org/',
    'http://mirror2.example.org/file.bin',
  ]);

  const torrentBytes = bencode({
    announce: 'udp://tracker.opentrackr.org:1337/announce',
    'url-list': ['https://cdn.example.org/releases/'],
    info: {
      name: 'pack.iso',
      length: 1024,
      'piece length': 512,
      pieces: new Uint8Array(40),
    },
  });
  const parsed = parseTorrentBuffer(torrentBytes);
  assert.deepEqual(parsed.webSeeds, ['https://cdn.example.org/releases/']);

  const peer6 = new Uint8Array(18);
  peer6[0] = 0x20;
  peer6[1] = 0x01;
  peer6[15] = 0x01;
  peer6[16] = 0x1a;
  peer6[17] = 0xe1; // 6881
  const v6Peers = parseCompactPeers6(peer6);
  assert.equal(v6Peers.length, 1);
  assert.equal(v6Peers[0].port, 6881);
  assert.ok(v6Peers[0].address.includes(':'));
});

function buildMinimalZip(entries: Array<{ name: string; content: string; deflate?: boolean }>): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const rawData = Buffer.from(entry.content, 'utf8');
    const method = entry.deflate ? 8 : 0;
    const payload = entry.deflate ? zlib.deflateRawSync(rawData) : rawData;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(0x800, 6);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt32LE(payload.length, 18);
    lfh.writeUInt32LE(rawData.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);
    localParts.push(lfh, nameBuf, payload);

    const cdh = Buffer.alloc(46);
    cdh.writeUInt32LE(0x02014b50, 0);
    cdh.writeUInt16LE(20, 4);
    cdh.writeUInt16LE(20, 6);
    cdh.writeUInt16LE(0x800, 8);
    cdh.writeUInt16LE(method, 10);
    cdh.writeUInt32LE(payload.length, 20);
    cdh.writeUInt32LE(rawData.length, 24);
    cdh.writeUInt16LE(nameBuf.length, 28);
    cdh.writeUInt32LE(offset, 42);
    cdParts.push(cdh, nameBuf);

    offset += 30 + nameBuf.length + payload.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function buildMinimalTar(entries: Array<{ name: string; content: string }>): Buffer {
  const blocks: Buffer[] = [];
  for (const entry of entries) {
    const contentBuf = Buffer.from(entry.content, 'utf8');
    const hdr = Buffer.alloc(512, 0);
    Buffer.from(entry.name, 'utf8').copy(hdr, 0, 0, 100);
    Buffer.from('0000644\0', 'ascii').copy(hdr, 100);
    Buffer.from(`${contentBuf.length.toString(8).padStart(11, '0')}\0`, 'ascii').copy(hdr, 124);
    hdr[156] = '0'.charCodeAt(0);
    blocks.push(hdr);
    const padLen = Math.ceil(contentBuf.length / 512) * 512;
    const dataBlock = Buffer.alloc(padLen, 0);
    contentBuf.copy(dataBlock, 0);
    blocks.push(dataBlock);
  }
  blocks.push(Buffer.alloc(1024, 0));
  return Buffer.concat(blocks);
}

test('extractArchiveFile safely unpacks ZIP (store & deflate) and TAR.GZ archives', async () => {
  assert.equal(isSupportedArchive('release.zip'), true);
  assert.equal(isSupportedArchive('source.tar.gz'), true);
  assert.equal(isSupportedArchive('image.iso'), false);

  const tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'rjsp-archive-test-'));
  try {
    const zipPath = path.join(tmpDir, 'bundle.zip');
    await fs.promises.writeFile(
      zipPath,
      buildMinimalZip([
        { name: 'hello.txt', content: 'Hello Store', deflate: false },
        { name: '../sub/compressed.txt', content: 'Hello Deflate Stream!', deflate: true },
      ]),
    );
    const zipRes = await extractArchiveFile(zipPath);
    assert.equal(zipRes.extractedFiles, 2);
    assert.equal(await fs.promises.readFile(path.join(zipRes.targetDir, 'hello.txt'), 'utf8'), 'Hello Store');
    assert.equal(
      await fs.promises.readFile(path.join(zipRes.targetDir, 'sub', 'compressed.txt'), 'utf8'),
      'Hello Deflate Stream!',
    );

    const tgzPath = path.join(tmpDir, 'archive.tar.gz');
    const tarBuf = buildMinimalTar([{ name: 'docs/readme.md', content: '# Archive Test\n' }]);
    await fs.promises.writeFile(tgzPath, zlib.gzipSync(tarBuf));
    const tgzRes = await extractArchiveFile(tgzPath);
    assert.equal(tgzRes.extractedFiles, 1);
    assert.equal(
      await fs.promises.readFile(path.join(tgzRes.targetDir, 'docs', 'readme.md'), 'utf8'),
      '# Archive Test\n',
    );
  } finally {
    await fs.promises.rm(tmpDir, { recursive: true, force: true });
  }
});

test('YouTube URL detection, video ID extraction, validation, and format extension helpers', () => {
  assert.equal(extractYouTubeVideoId('https://www.youtube.com/watch?v=jNQXAC9IVRw'), 'jNQXAC9IVRw');
  assert.equal(extractYouTubeVideoId('https://youtu.be/dQw4w9WgXcQ?t=42'), 'dQw4w9WgXcQ');
  assert.equal(extractYouTubeVideoId('https://youtube.com/shorts/abcdefghijk?feature=share'), 'abcdefghijk');
  assert.equal(extractYouTubeVideoId('https://music.youtube.com/watch?v=12345678901&list=RD'), '12345678901');
  assert.equal(extractYouTubeVideoId('https://www.youtube.com/live/Zy_01234567?si=abc'), 'Zy_01234567');
  assert.equal(extractYouTubeVideoId('https://www.youtube.com/embed/abcDEF_1234'), 'abcDEF_1234');

  // Rejects lookalike/spoofed hostnames and invalid video IDs
  assert.equal(extractYouTubeVideoId('https://youtube.com.evil.com/watch?v=jNQXAC9IVRw'), null);
  assert.equal(extractYouTubeVideoId('https://www.youtube.com/watch?v=short'), null);
  assert.equal(isYouTubeUrl('https://youtu.be/jNQXAC9IVRw'), true);
  assert.equal(isYouTubeUrl('https://example.com/video.mp4'), false);

  assert.equal(detectLinkType('https://www.youtube.com/watch?v=jNQXAC9IVRw'), 'youtube');
  assert.equal(detectLinkType('https://youtu.be/jNQXAC9IVRw'), 'youtube');
  assert.equal(getProtocolLabel('youtube'), 'YouTube');
  assert.equal(validateDownloadUrl('https://www.youtube.com/watch?v=jNQXAC9IVRw').protocol, 'youtube');
  assert.equal(validateDownloadUrl('https://www.youtube.com/watch?v=jNQXAC9IVRw').valid, true);
  assert.equal(extractFilenameFromUrl('https://youtu.be/jNQXAC9IVRw'), 'youtube-jNQXAC9IVRw.mp4');

  assert.equal(ensureMediaExtension('Me at the zoo.mp4', 'mp3'), 'Me at the zoo.mp3');
  assert.equal(ensureMediaExtension('My Track.mp3', 'mp4'), 'My Track.mp4');
  assert.equal(ensureMediaExtension('Clip Title', 'mp3'), 'Clip Title.mp3');
  assert.equal(categorizeFile('Clip Title.mp3'), 'Audio');
  assert.equal(categorizeFile('Clip Title.mp4'), 'Videos');
});

test('storage path confinement allows configured roots and rejects traversal outside them', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rjsp-sec-test-'));
  try {
    const allowedSub = path.join(tmpRoot, 'Downloads', 'Videos');
    const roots = getAllowedStorageRoots([tmpRoot]);
    assert.ok(roots.includes(path.resolve(tmpRoot)));

    const resolved = assertAllowedStorageDir(allowedSub, [tmpRoot]);
    assert.equal(resolved, path.resolve(allowedSub));

    // Reject path traversal escaping configured root and home directory
    assert.throws(() => assertAllowedStorageDir('/etc', [tmpRoot]));
    assert.throws(() => assertAllowedStorageDir(path.join(tmpRoot, '..', '..', '..', 'etc'), [tmpRoot]));
    assert.throws(() => assertAllowedStorageDir('', [tmpRoot]));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('YouTube stream helpers match client User-Agent, add chunked range/cpn params, and skip OTF/DRM formats', () => {
  const vrUrl = 'https://rr1---sn-test.googlevideo.com/videoplayback?expire=9999999999&c=ANDROID_VR&clen=50000000';
  const vrHeaders = getClientStreamHeaders(vrUrl, 'ANDROID_VR');
  assert.match(vrHeaders['User-Agent'], /youtube\.vr\.oculus/i);
  assert.equal(vrHeaders.Origin, undefined);

  const webUrl = 'https://rr1---sn-test.googlevideo.com/videoplayback?expire=9999999999&c=WEB';
  const webHeaders = getClientStreamHeaders(webUrl, 'WEB', 'SID=abc');
  assert.match(webHeaders['User-Agent'], /Chrome/i);
  assert.equal(webHeaders.Origin, 'https://www.youtube.com');
  assert.equal(webHeaders.Cookie, 'SID=abc');

  const forcedWeb = getClientStreamHeaders(vrUrl, 'ANDROID_VR', null, true);
  assert.match(forcedWeb['User-Agent'], /Chrome/i);
  assert.equal(forcedWeb.Referer, 'https://www.youtube.com/');

  const chunked = new URL(buildChunkedStreamUrl(vrUrl, 0, 10485759, 'TestCpn123456789', true));
  assert.equal(chunked.searchParams.get('cpn'), 'TestCpn123456789');
  assert.equal(chunked.searchParams.get('range'), '0-10485759');

  const noRange = new URL(buildChunkedStreamUrl(chunked.toString(), 0, null, 'OtherCpn', false));
  assert.equal(noRange.searchParams.get('range'), null);
  assert.equal(noRange.searchParams.get('cpn'), 'TestCpn123456789');

  assert.equal(isDownloadableFormat({ url: vrUrl, is_type_otf: false, drm_families: [] } as never), true);
  assert.equal(isDownloadableFormat({ url: vrUrl, is_type_otf: true, drm_families: [] } as never), false);
  assert.equal(isDownloadableFormat({ url: vrUrl, is_type_otf: false, drm_families: ['WIDEVINE'] } as never), false);
  assert.equal(isDownloadableFormat({ is_type_otf: false, drm_families: [] } as never), false);
});

test('FFmpeg search prioritizes explicit env override and bundled resources folder', () => {
  const prevPath = process.env.FFMPEG_PATH;
  const prevRes = process.env.RJSP_RESOURCES_PATH;
  try {
    process.env.FFMPEG_PATH = '/custom/bin/ffmpeg-custom';
    process.env.RJSP_RESOURCES_PATH = '/mock/resources';
    const candidates = getFfmpegSearchCandidates();
    assert.equal(candidates[0], '/custom/bin/ffmpeg-custom');
    const exeName = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
    assert.ok(candidates.includes(path.join('/mock/resources', 'ffmpeg', exeName)));
  } finally {
    if (prevPath === undefined) delete process.env.FFMPEG_PATH;
    else process.env.FFMPEG_PATH = prevPath;
    if (prevRes === undefined) delete process.env.RJSP_RESOURCES_PATH;
    else process.env.RJSP_RESOURCES_PATH = prevRes;
  }
});

test('FFmpeg progress parsers and smallest-muxed MP3 fallback selection work accurately', () => {
  assert.equal(parseFfmpegDurationSeconds('  Duration: 01:02:03.50, start: 0.000000'), 3723.5);
  assert.equal(parseFfmpegDurationSeconds('no duration here'), 0);

  const prog = parseFfmpegProgressBlock({ out_time_us: '125500000', speed: '18.4x', progress: 'continue' });
  assert.ok(prog);
  assert.equal(prog.currentSec, 125.5);
  assert.equal(prog.speedMultiplier, 18.4);

  const fallbackProg = parseFfmpegProgressBlock({ out_time: '00:05:10.00', speed: '9.2x' });
  assert.ok(fallbackProg);
  assert.equal(fallbackProg.currentSec, 310);

  const sorted = sortMuxedForAudio([
    { has_video: true, has_audio: true, url: 'https://a.googlevideo.com/720', height: 720, content_length: 800_000_000, bitrate: 1500_000 } as never,
    { has_video: true, has_audio: true, url: 'https://a.googlevideo.com/360', height: 360, content_length: 120_000_000, bitrate: 400_000 } as never,
    { has_video: false, has_audio: true, url: 'https://a.googlevideo.com/aud', height: 0, content_length: 80_000_000, bitrate: 128_000 } as never,
  ]);
  assert.equal(sorted.length, 2);
  assert.equal(sorted[0].height, 360);
});

test('YouTube playlist/channel URL helpers, wav/webm extensions, and per-domain SitePreset limits', () => {
  assert.equal(
    extractYouTubePlaylistId('https://www.youtube.com/playlist?list=PL1234567890abcdef'),
    'PL1234567890abcdef',
  );
  assert.equal(isYouTubePlaylistUrl('https://www.youtube.com/playlist?list=PL1234567890abcdef'), true);
  assert.equal(isYouTubeCollectionUrl('https://www.youtube.com/playlist?list=PL1234567890abcdef'), true);
  // Radio mixes on watch URLs should stay treated as single videos rather than collections
  assert.equal(
    isYouTubeCollectionUrl('https://www.youtube.com/watch?v=0pztRxZpcYY&list=RD0pztRxZpcYY&start_radio=1'),
    false,
  );
  assert.equal(isYouTubeChannelUrl('https://www.youtube.com/@mkbhd'), true);
  assert.equal(isYouTubeCollectionUrl('https://www.youtube.com/@mkbhd/videos'), true);
  assert.equal(isYouTubeChannelUrl('https://www.youtube.com/channel/UCBJycsmduvYEL83R_U4JriQ'), true);
  assert.equal(isYouTubeChannelUrl('https://example.com/@fake'), false);

  assert.equal(ensureMediaExtension('song.mp4', 'wav'), 'song.wav');
  assert.equal(ensureMediaExtension('clip.mp3', 'webm'), 'clip.webm');

  const presets: SitePreset[] = [
    {
      id: 'dom_1',
      domainPattern: '*.cdn-example.org',
      label: 'Throttled CDN',
      username: '',
      password: '',
      cookie: '',
      headers: {},
      maxConnections: 3,
      speedLimitKbps: 1024,
      enabled: true,
      createdAt: 1,
      updatedAt: 1,
    },
  ];
  const matched = findMatchingSitePreset('https://edge1.cdn-example.org/bundle.zip', presets);
  assert.ok(matched);
  assert.equal(matched.maxConnections, 3);
  assert.equal(matched.speedLimitKbps, 1024);
});

test('browser-extension intercept-rules.js accurately intercepts downloads and skips web navigation', async () => {
  const { readFileSync } = await import('node:fs');
  const vm = await import('node:vm');
  const code = readFileSync('browser-extension/intercept-rules.js', 'utf8');
  const sandbox: { globalThis?: Record<string, unknown>; RJSPInterceptRules?: Record<string, (...args: unknown[]) => unknown> } = {};
  sandbox.globalThis = sandbox as Record<string, unknown>;
  vm.runInNewContext(code, sandbox);
  const Rules = sandbox.RJSPInterceptRules as {
    isDirectDownloadLinkClick: (input: { href: string; hasDownloadAttr?: boolean; downloadFilename?: string }) => boolean;
    shouldSkipIntercept: (url: string, filename?: string, mime?: string) => boolean;
    isTorrentFileUrl: (url: string, filename?: string) => boolean;
    extractBasename: (p: string) => string;
    buildBrowserHeaders: (input: { referrer?: string; userAgent?: string; cookie?: string }) => Record<string, string>;
    normalizeInterceptUrl: (raw: string) => string;
  };
  assert.ok(Rules);

  // Should intercept magnet, direct archives/installers/torrents, and <a download> links
  assert.equal(Rules.isDirectDownloadLinkClick({ href: 'magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567' }), true);
  assert.equal(Rules.isDirectDownloadLinkClick({ href: 'https://cdn.example.com/setup-x64.exe' }), true);
  assert.equal(Rules.isDirectDownloadLinkClick({ href: 'https://cdn.example.com/release.zip?token=abc' }), true);
  assert.equal(Rules.isDirectDownloadLinkClick({ href: 'https://cdn.example.com/linux.iso.torrent' }), true);
  assert.equal(Rules.isDirectDownloadLinkClick({ href: 'https://example.com/attachments/item.42175/', hasDownloadAttr: true }), true);

  // Should NOT hijack normal pages, inline PDFs without download attr, blob/data, localhost, or Build Kit zip
  assert.equal(Rules.isDirectDownloadLinkClick({ href: 'https://example.com/docs/getting-started' }), false);
  assert.equal(Rules.isDirectDownloadLinkClick({ href: 'https://example.com/report.pdf' }), false);
  assert.equal(Rules.isDirectDownloadLinkClick({ href: 'blob:https://example.com/1234', hasDownloadAttr: true }), false);
  assert.equal(Rules.isDirectDownloadLinkClick({ href: 'http://127.0.0.1:37419/api/buildkit/download', hasDownloadAttr: true }), false);
  assert.equal(Rules.shouldSkipIntercept('https://example.com/rjsp-download-manager-v1.14.0-windows-buildkit.zip'), true);
  assert.equal(Rules.shouldSkipIntercept('https://example.com/rjsp-download-manager-v1.13.0-windows-buildkit.zip'), true);
  assert.equal(Rules.shouldSkipIntercept('https://www.teamos.xyz/attachments/macos-iso-torrent.42175/', '', 'application/x-bittorrent'), false);

  assert.equal(Rules.isTorrentFileUrl('https://cdn.example.com/file.torrent?sig=1'), true);
  assert.equal(Rules.isTorrentFileUrl('https://www.teamos.xyz/attachments/macos-iso-torrent.42175/', 'macos.torrent'), true);
  assert.equal(Rules.extractBasename('C:\\Users\\Alice\\Downloads\\archive.zip'), 'archive.zip');
  assert.equal(Rules.normalizeInterceptUrl('magnet://?xt=urn:btih:abc'), 'magnet:?xt=urn:btih:abc');

  const headers = Rules.buildBrowserHeaders({
    referrer: 'https://www.teamos.xyz/threads/macos.42175/\r\nX-Injected: bad',
    userAgent: 'Mozilla/5.0 Chrome/131.0',
    cookie: 'xf_session=abc123\nEvil: 1',
  });
  assert.equal(headers.Referer, 'https://www.teamos.xyz/threads/macos.42175/X-Injected: bad');
  assert.equal(headers['User-Agent'], 'Mozilla/5.0 Chrome/131.0');
  assert.equal(headers.Cookie, 'xf_session=abc123Evil: 1');
  assert.equal(headers.Cookie.includes('\n'), false);
  assert.equal(headers.Referer.includes('\r'), false);
});

test('matchAutoRule matches rules across domains, extensions, keywords, and regexes', () => {
  const rules: AutoRule[] = [
    {
      id: 'rule-yt',
      name: 'YouTube to Audio',
      enabled: true,
      matchType: 'domain',
      pattern: 'youtube.com, youtu.be',
      targetCategory: 'Audio',
      destinationDir: null,
      connections: 0,
      speedLimitKbps: 0,
      priority: 8,
      autoExtract: false,
      autoConvertFormat: 'mp3',
      startPaused: false,
      matchCount: 0,
      sortOrder: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    },
    {
      id: 'rule-iso',
      name: 'ISOs',
      enabled: true,
      matchType: 'extension',
      pattern: 'iso, img',
      targetCategory: 'Compressed',
      destinationDir: null,
      connections: 16,
      speedLimitKbps: 5000,
      priority: 5,
      autoExtract: false,
      autoConvertFormat: null,
      startPaused: false,
      matchCount: 0,
      sortOrder: 1,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    },
    {
      id: 'rule-nightly',
      name: 'Nightly builds',
      enabled: true,
      matchType: 'keyword',
      pattern: 'nightly, dev-build',
      targetCategory: 'Programs',
      destinationDir: null,
      connections: 0,
      speedLimitKbps: 0,
      priority: 3,
      autoExtract: false,
      autoConvertFormat: null,
      startPaused: false,
      matchCount: 0,
      sortOrder: 2,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    },
    {
      id: 'rule-regex',
      name: 'Release tags',
      enabled: true,
      matchType: 'regex',
      pattern: 'v\\d+\\.\\d+\\.\\d+',
      targetCategory: 'Programs',
      destinationDir: null,
      connections: 0,
      speedLimitKbps: 0,
      priority: 5,
      autoExtract: true,
      autoConvertFormat: null,
      startPaused: false,
      matchCount: 0,
      sortOrder: 3,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    },
    {
      id: 'rule-disabled',
      name: 'Disabled rule',
      enabled: false,
      matchType: 'domain',
      pattern: 'github.com',
      targetCategory: 'Programs',
      destinationDir: null,
      connections: 0,
      speedLimitKbps: 0,
      priority: 9,
      autoExtract: false,
      autoConvertFormat: null,
      startPaused: false,
      matchCount: 0,
      sortOrder: 4,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    },
  ];

  // Domain match
  const ytMatch = matchAutoRule('https://www.youtube.com/watch?v=dQw4w9WgXcQ', '', rules);
  assert.equal(ytMatch?.id, 'rule-yt');
  assert.equal(ytMatch?.autoConvertFormat, 'mp3');

  // Extension match
  const isoMatch = matchAutoRule('https://releases.ubuntu.com/noble-desktop.iso', 'noble-desktop.iso', rules);
  assert.equal(isoMatch?.id, 'rule-iso');
  assert.equal(isoMatch?.speedLimitKbps, 5000);

  // Keyword match
  const kwMatch = matchAutoRule('https://cdn.example.org/downloads/app-nightly-x64.zip', '', rules);
  assert.equal(kwMatch?.id, 'rule-nightly');

  // Regex match
  const rxMatch = matchAutoRule('https://example.com/app-v1.14.0.tar.gz', 'app-v1.14.0.tar.gz', rules);
  assert.equal(rxMatch?.id, 'rule-regex');
  assert.equal(rxMatch?.autoExtract, true);

  // Disabled rule shouldn't match
  const disabledMatch = matchAutoRule('https://github.com/torvalds/linux/archive/master.zip', '', rules);
  assert.equal(disabledMatch, null);
});

test('shouldBypassProxy evaluates localhost and bypass host lists correctly', () => {
  // Localhost is always bypassed
  assert.equal(shouldBypassProxy('localhost'), true);
  assert.equal(shouldBypassProxy('127.0.0.1'), true);
  assert.equal(shouldBypassProxy('::1'), true);

  // No bypass list -> route through proxy
  assert.equal(shouldBypassProxy('cdn.example.com', ''), false);

  // Wildcard bypass all
  assert.equal(shouldBypassProxy('cdn.example.com', '*'), true);

  // Subdomain wildcards
  const bypass = '*.corp.internal, .intranet.local, direct.gateway.net';
  assert.equal(shouldBypassProxy('api.corp.internal', bypass), true);
  assert.equal(shouldBypassProxy('corp.internal', bypass), true);
  assert.equal(shouldBypassProxy('service.intranet.local', bypass), true);
  assert.equal(shouldBypassProxy('direct.gateway.net', bypass), true);
  assert.equal(shouldBypassProxy('external.corp.com', bypass), false);
});

test('parseRssXml parses RSS 2.0 enclosures, Atom links, and embedded magnets', () => {
  const sampleXml = `<?xml version="1.0" encoding="UTF-8"?>
  <rss version="2.0">
    <channel>
      <title>Linux Distros &amp; Torrents</title>
      <item>
        <title>Ubuntu &lt;24.04&gt; Desktop ISO</title>
        <enclosure url="https://releases.ubuntu.com/24.04/ubuntu-24.04-desktop-amd64.iso" length="6115856384" type="application/x-iso9660-image"/>
        <pubDate>Thu, 25 Apr 2024 12:00:00 GMT</pubDate>
        <guid>ubuntu-24.04-desktop</guid>
      </item>
      <item>
        <title>Arch Linux Magnet Release</title>
        <description>Direct magnet link: magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&amp;dn=archlinux</description>
        <pubDate>Mon, 01 Jan 2024 00:00:00 GMT</pubDate>
        <guid>arch-2024-01-01</guid>
      </item>
    </channel>
  </rss>`;

  const result = parseRssXml(sampleXml);
  assert.equal(result.feedTitle, 'Linux Distros & Torrents');
  assert.equal(result.items.length, 2);

  // Item 1: Enclosure with length
  assert.equal(result.items[0].title, 'Ubuntu <24.04> Desktop ISO');
  assert.equal(result.items[0].url, 'https://releases.ubuntu.com/24.04/ubuntu-24.04-desktop-amd64.iso');
  assert.equal(result.items[0].sizeBytes, 6115856384);
  assert.equal(typeof result.items[0].publishedAt, 'number');

  // Item 2: Magnet in description
  assert.equal(result.items[1].title, 'Arch Linux Magnet Release');
  assert.ok(result.items[1].url.startsWith('magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567'));
});

test('matchesRssFilters filters by keywords and regex patterns', () => {
  const itemTitle = 'Linux.Kernel.v6.10.x86_64.tar.xz';
  const itemUrl = 'https://kernel.org/pub/linux/kernel/v6.x/linux-6.10.tar.xz';

  // Substring include
  assert.equal(matchesRssFilters(itemTitle, itemUrl, 'kernel, x86_64', ''), true);
  assert.equal(matchesRssFilters(itemTitle, itemUrl, 'arm64, aarch64', ''), false);

  // Substring exclude
  assert.equal(matchesRssFilters(itemTitle, itemUrl, '', 'rc, alpha, beta'), true);
  assert.equal(matchesRssFilters('Linux.Kernel.v6.10-rc1.tar.xz', itemUrl, '', 'rc, alpha'), false);

  // Regex include
  assert.equal(matchesRssFilters(itemTitle, itemUrl, '/v6\\.\\d+/', ''), true);
  assert.equal(matchesRssFilters(itemTitle, itemUrl, '/v7\\.\\d+/', ''), false);
});

test('formatDateKey outputs YYYY-MM-DD timestamp strings', () => {
  const d = new Date(2026, 11, 29, 12, 0, 0); // Dec 29, 2026
  assert.equal(formatDateKey(d.getTime()), '2026-12-29');
});

test('smoothSpeedBps applies exponential moving average without jumps', () => {
  assert.equal(smoothSpeedBps(0, 1000, 0.25), 1000);
  assert.equal(smoothSpeedBps(1000, 2000, 0.25), 1250);
  assert.equal(smoothSpeedBps(1000, 0, 0.25), 750);
  assert.equal(smoothSpeedBps(-10, -50, 0.3), 0);
});

test('computeTorrentHealth classifies healthy, fair, weak, stalled, error, and seeding states', () => {
  const base = {
    status: 'downloading' as const,
    seeds: 0,
    peers: 0,
    availability: 0,
    trackers: [] as Array<{
      url: string;
      tier: number;
      status: 'working' | 'updating' | 'idle' | 'error';
      seeds: number;
      leechers: number;
      peers: number;
      lastAnnounce: number | null;
      message: string;
    }>,
    downloadedBytes: 0,
    totalBytes: 1000,
    downSpeedBps: 0,
    upSpeedBps: 0,
    errorMessage: null as string | null,
  };

  assert.equal(computeTorrentHealth({ ...base, status: 'error', errorMessage: 'Disk full' }).label, 'error');
  assert.equal(
    computeTorrentHealth({
      ...base,
      trackers: [{ url: 'udp://a', tier: 0, status: 'error', seeds: 0, leechers: 0, peers: 0, lastAnnounce: null, message: 'timeout' }],
    }).label,
    'stalled',
  );
  assert.equal(
    computeTorrentHealth({
      ...base,
      seeds: 12,
      peers: 20,
      availability: 3.5,
      downSpeedBps: 500000,
      trackers: [{ url: 'udp://ok', tier: 0, status: 'working', seeds: 12, leechers: 8, peers: 20, lastAnnounce: Date.now(), message: 'ok' }],
    }).label,
    'healthy',
  );
  assert.equal(
    computeTorrentHealth({
      ...base,
      seeds: 3,
      peers: 4,
      availability: 1.0,
    }).label,
    'fair',
  );
  assert.equal(
    computeTorrentHealth({
      ...base,
      seeds: 1,
      peers: 1,
      availability: 0.4,
    }).label,
    'weak',
  );
  const seeding = computeTorrentHealth({
    ...base,
    status: 'seeding',
    downloadedBytes: 1000,
    trackers: [{ url: 'udp://ok', tier: 0, status: 'working', seeds: 1, leechers: 0, peers: 0, lastAnnounce: Date.now(), message: 'ok' }],
  });
  assert.equal(seeding.label, 'healthy');
  assert.ok(seeding.score >= 75);
});

test('applyBatchRenamePattern formats templates, replaces text, transforms case, and preserves extension', () => {
  assert.equal(
    applyBatchRenamePattern('lecture_raw.mp4', 0, {
      template: '{index}_{name}',
      find: '_raw',
      replace: '',
      prefix: 'CS101-',
      suffix: '-final',
      caseMode: 'lower',
      startIndex: 1,
    }),
    'cs101-01_lecture-final.mp4',
  );

  assert.equal(
    applyBatchRenamePattern('bad:file*name?.zip', 2, {
      template: '{category}-{n}-{name}',
      category: 'Compressed',
      caseMode: 'keep',
      startIndex: 1,
    }),
    'Compressed-3-bad_file_name_.zip',
  );

  assert.equal(
    applyBatchRenamePattern('notes.txt', 0, { caseMode: 'upper' }),
    'NOTES.txt',
  );
});

test('parsePlaylistRange parses spans, reversed ranges, singles, and clamps out-of-bounds values', () => {
  const res = parsePlaylistRange('1-3, 5, 10-8, 0, 99', 10);
  assert.deepEqual([...res].sort((a, b) => a - b), [0, 1, 2, 4, 7, 8, 9]);
  assert.equal(parsePlaylistRange('1-5', 0).size, 0);
  assert.equal(parsePlaylistRange('abc', 10).size, 0);
});

test('parseChecksumSidecar parses GNU, BSD, multi-file, and bare SHA-256 / MD5 digests', () => {
  const sha = 'a'.repeat(64);
  const sha2 = 'b'.repeat(64);
  const md5 = 'c'.repeat(32);

  assert.deepEqual(
    parseChecksumSidecar(`# comment\n${sha}  other.zip\n${sha2} *target.iso\n`, 'target.iso'),
    { algorithm: 'sha256', hash: sha2 },
  );
  assert.deepEqual(
    parseChecksumSidecar(`SHA256 (release.tar.gz) = ${sha.toUpperCase()}`, 'release.tar.gz'),
    { algorithm: 'sha256', hash: sha },
  );
  assert.deepEqual(
    parseChecksumSidecar(`MD5 (bundle.zip) = ${md5}`, 'bundle.zip'),
    { algorithm: 'md5', hash: md5 },
  );
  assert.deepEqual(
    parseChecksumSidecar(md5),
    { algorithm: 'md5', hash: md5 },
  );
  assert.equal(parseChecksumSidecar('not a checksum'), null);
});

test('isRetryableDownloadError and computeRetryBackoffMs handle transient vs permanent errors', () => {
  assert.equal(isRetryableDownloadError('HTTP 404 Not Found'), false);
  assert.equal(isRetryableDownloadError('403 Forbidden'), false);
  assert.equal(isRetryableDownloadError('SHA-256 mismatch'), false);
  assert.equal(isRetryableDownloadError('ECONNRESET socket hang up'), true);
  assert.equal(isRetryableDownloadError('HTTP 503 Service Unavailable'), true);

  assert.equal(computeRetryBackoffMs(1, 0), 2000);
  assert.equal(computeRetryBackoffMs(2, 0), 4000);
  assert.equal(computeRetryBackoffMs(3, 0), 8000);
  assert.equal(computeRetryBackoffMs(10, 0), 60000);
  assert.equal(computeRetryBackoffMs(1, 0.25), 2500);
});

test('computeAdaptiveRootFontSize scales smoothly down on lower resolutions and respects presets', () => {
  const low1024 = computeAdaptiveRootFontSize({ viewportWidth: 1024, viewportHeight: 600, preference: 'auto' });
  const hd720 = computeAdaptiveRootFontSize({ viewportWidth: 1280, viewportHeight: 720, preference: 'auto' });
  const laptop1366 = computeAdaptiveRootFontSize({ viewportWidth: 1366, viewportHeight: 768, preference: 'auto' });
  const fullHd = computeAdaptiveRootFontSize({ viewportWidth: 1920, viewportHeight: 1080, preference: 'auto' });
  const mobile = computeAdaptiveRootFontSize({ viewportWidth: 390, viewportHeight: 844, preference: 'auto' });

  assert.ok(low1024 >= 12.75 && low1024 <= 13.5, `Expected ~13px for 1024x600, got ${low1024}`);
  assert.ok(hd720 > low1024 && hd720 <= 14.75, `Expected ~14px-14.5px for 1280x720, got ${hd720}`);
  assert.ok(laptop1366 >= hd720 && laptop1366 < fullHd, `Expected 1366x768 (${laptop1366}) < Full HD (${fullHd})`);
  assert.equal(fullHd, 16);
  assert.equal(mobile, 14);

  const laptopDpi125 = computeAdaptiveRootFontSize({
    viewportWidth: 1280,
    viewportHeight: 720,
    devicePixelRatio: 1.25,
    preference: 'auto',
  });
  const monitor4k = computeAdaptiveRootFontSize({ viewportWidth: 3840, viewportHeight: 2160, preference: 'auto' });

  assert.ok(laptopDpi125 <= hd720 && laptopDpi125 >= 13.5, `Expected crisp DPI scaling at 125%, got ${laptopDpi125}`);
  assert.ok(monitor4k > fullHd && monitor4k <= 16.5, `Expected subtle 4K boost <= 16.5px, got ${monitor4k}`);

  // Explicit presets override auto scaling
  assert.equal(computeAdaptiveRootFontSize({ viewportWidth: 1920, viewportHeight: 1080, preference: 'compact' }), 13);
  assert.equal(computeAdaptiveRootFontSize({ viewportWidth: 1024, viewportHeight: 600, preference: 'balanced' }), 14.25);
  assert.equal(computeAdaptiveRootFontSize({ viewportWidth: 1024, viewportHeight: 600, preference: 'standard' }), 16);
  assert.equal(computeAdaptiveRootFontSize({ viewportWidth: 1920, viewportHeight: 1080, preference: 'large' }), 17.5);
});

test('computeConstrainedWindowBounds prevents taskbar overflow and clamps off-screen windows', () => {
  // 1280x720 screen (workArea 1280x680) with saved oversized 1280x800 bounds from 1080p
  const hdWorkArea = { x: 0, y: 0, width: 1280, height: 680 };
  const clamped = computeConstrainedWindowBounds({ x: 100, y: 90, width: 1280, height: 800, maximized: false }, hdWorkArea);
  assert.ok(clamped.width <= 1280);
  assert.ok(clamped.height <= 680);
  assert.ok(clamped.x >= 0 && clamped.x + clamped.width <= 1280);
  assert.ok(clamped.y >= 0 && clamped.y + clamped.height <= 680);
  assert.ok(clamped.minHeight <= 520);

  // Off-screen negative coordinates or secondary monitor offset
  const secondMonitor = { x: 1920, y: 0, width: 1366, height: 728 };
  const defaults = computeConstrainedWindowBounds(null, secondMonitor);
  assert.ok(defaults.width < 1366 && defaults.width >= defaults.minWidth);
  assert.ok(defaults.height < 728 && defaults.height >= defaults.minHeight);
  assert.ok(defaults.x >= 1920 && defaults.x + defaults.width <= 1920 + 1366);
  assert.ok(defaults.y >= 0 && defaults.y + defaults.height <= 728);
});

test('parseTorrentBuffer detects BEP-27 private flag and selectFallbackTrackers respects it', () => {
  const publicTorrent = bencode({
    announce: 'http://dead-tracker.example.org/announce',
    info: {
      name: 'public.iso',
      length: 1024,
      'piece length': 512,
      pieces: new Uint8Array(40),
    },
  });
  const privateTorrent = bencode({
    announce: 'http://private-tracker.example.org/announce',
    info: {
      name: 'private.iso',
      length: 1024,
      'piece length': 512,
      pieces: new Uint8Array(40),
      private: 1,
    },
  });

  assert.equal(parseTorrentBuffer(publicTorrent).isPrivate, false);
  assert.equal(parseTorrentBuffer(privateTorrent).isPrivate, true);

  const candidates = [
    'udp://tracker.opentrackr.org:1337/announce',
    'udp://open.stealth.si:80/announce',
    'https://tracker.tamersunion.org:443/announce',
  ];
  const merged = selectFallbackTrackers(
    ['UDP://tracker.opentrackr.org:1337/announce', 'http://old.example.com/announce'],
    candidates,
    false,
  );
  assert.deepEqual(merged, [
    'udp://open.stealth.si:80/announce',
    'https://tracker.tamersunion.org:443/announce',
  ]);
  assert.deepEqual(selectFallbackTrackers([], candidates, true), []);
});

test('compareXorDistance and xorDistance sort Kademlia nodes closest-first', () => {
  const target = new Uint8Array(20).fill(0x80);
  const close = new Uint8Array(20).fill(0x80);
  close[19] = 0x81; // distance = 1 in LSB
  const mid = new Uint8Array(20).fill(0x80);
  mid[10] = 0x82; // distance in middle byte
  const far = new Uint8Array(20).fill(0x00); // MSB differs -> 0x80 distance

  const dist = xorDistance(target, close);
  assert.equal(dist[0], 0);
  assert.equal(dist[19], 1);

  const sorted = [far, mid, close].sort((a, b) => compareXorDistance(target, a, b));
  assert.equal(sorted[0], close);
  assert.equal(sorted[1], mid);
  assert.equal(sorted[2], far);
});

test('computeEtaSeconds and smoothSpeedBps prevent >MAX_SAFE_INTEGER ETA values', () => {
  // Decaying speed below 1 B/s must snap to 0 instead of lingering at 1e-7 B/s
  let speed = 1000;
  for (let i = 0; i < 60; i++) {
    speed = smoothSpeedBps(speed, 0, 0.25);
  }
  assert.equal(speed, 0);

  // Tiny sub-1 B/s speed or huge remaining/speed ratio returns null rather than overflowing SQLite ints
  assert.equal(computeEtaSeconds(5_000_000_000, 0.0000003425), null);
  assert.equal(computeEtaSeconds(5_000_000_000_000, 1), null);
  assert.equal(computeEtaSeconds(1000, 10), 100);
  assert.ok(MAX_ETA_SECONDS <= 315_360_000);

  // Oversized xl parameter in magnet URI should be ignored cleanly
  const badMagnet = parseMagnetUri(
    'magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&xl=99999999999999999999',
  );
  assert.ok(badMagnet);
  assert.equal(badMagnet.exactLength, null);
});

test('openSafeSqliteDatabase reads oversized >MAX_SAFE_INTEGER SQLite rows without ERR_OUT_OF_RANGE', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rjsp-sqlite-safe-'));
  const dbFile = path.join(tmpDir, 'test.db');
  try {
    // Seed a database with the exact huge integer value from the reported crash
    const rawDb = new DatabaseSync(dbFile);
    rawDb.exec('CREATE TABLE torrents (id TEXT PRIMARY KEY, eta_seconds INTEGER, total_bytes INTEGER, created_at INTEGER)');
    rawDb.prepare('INSERT INTO torrents VALUES (?, ?, ?, ?)').run('tor_1', 14597858859343020n, 4294967296n, 1798613611287n);
    rawDb.close();

    // Default DatabaseSync without readBigInts would throw RangeError ERR_OUT_OF_RANGE here
    const safeDb = openSafeSqliteDatabase(dbFile);
    const rows = safeDb.prepare('SELECT * FROM torrents ORDER BY created_at DESC').all() as Array<Record<string, unknown>>;
    assert.equal(rows.length, 1);
    assert.equal(typeof rows[0].eta_seconds, 'number');
    assert.equal(rows[0].eta_seconds, Number.MAX_SAFE_INTEGER);
    assert.equal(sanitizeDbEta(rows[0].eta_seconds), null);
    assert.equal(sanitizeDbNonNegInt(rows[0].total_bytes), 4294967296);

    // Repair SQL sets out-of-range eta_seconds to NULL
    safeDb.exec(`UPDATE torrents SET eta_seconds = NULL WHERE eta_seconds IS NOT NULL AND (eta_seconds < 0 OR eta_seconds > ${MAX_ETA_SECONDS})`);
    const repaired = safeDb.prepare('SELECT * FROM torrents WHERE id = ?').get('tor_1') as Record<string, unknown>;
    assert.equal(repaired.eta_seconds, null);
    safeDb.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('browser-extension content.js fallback click never loops or re-intercepts when app is closed', async () => {
  const vm = await import('node:vm');
  const rulesCode = fs.readFileSync('browser-extension/intercept-rules.js', 'utf8');
  const contentCode = fs.readFileSync('browser-extension/content.js', 'utf8');

  const clickListeners: Array<(ev: Record<string, unknown>) => void> = [];
  const messages: Array<Record<string, unknown>> = [];
  let syntheticClicks = 0;

  const makeElement = (tag: string, attrs: Record<string, string> = {}) => {
    const attrMap = new Map(Object.entries(attrs));
    const el: Record<string, unknown> = {
      tagName: tag.toUpperCase(),
      style: { cssText: '', display: '' },
      children: [] as Array<Record<string, unknown>>,
      parentElement: null,
      get href() {
        return attrMap.get('href') || '';
      },
      set href(v: string) {
        attrMap.set('href', v);
      },
      getAttribute: (k: string) => attrMap.get(k) ?? null,
      setAttribute: (k: string, v: string) => {
        attrMap.set(k, v);
      },
      hasAttribute: (k: string) => attrMap.has(k),
      appendChild: (child: Record<string, unknown>) => {
        (el.children as Array<Record<string, unknown>>).push(child);
        return child;
      },
      append: (...nodes: Array<Record<string, unknown>>) => {
        (el.children as Array<Record<string, unknown>>).push(...nodes);
      },
      contains: () => true,
      remove: () => {},
      click: () => {
        syntheticClicks += 1;
        // Re-dispatch synchronously through capture-phase click listeners just like a real browser
        for (const fn of clickListeners) {
          fn({
            button: 0,
            ctrlKey: false,
            metaKey: false,
            shiftKey: false,
            altKey: false,
            defaultPrevented: false,
            target: el,
            preventDefault() {
              this.defaultPrevented = true;
            },
            stopPropagation() {},
          });
        }
      },
    };
    return el;
  };

  const body = makeElement('body');
  const sandbox: Record<string, unknown> = {
    URL,
    Date,
    Map,
    Set,
    WeakSet,
    Array,
    Boolean,
    String,
    Object,
    window: { location: { href: 'https://downloads.example.com/page' } },
    document: {
      body,
      documentElement: body,
      createElement: (tag: string) => makeElement(tag),
      createElementNS: (_ns: string, tag: string) => makeElement(tag),
      addEventListener: (type: string, fn: (ev: Record<string, unknown>) => void) => {
        if (type === 'click') clickListeners.push(fn);
      },
    },
    requestAnimationFrame: () => {},
    setTimeout: () => 0,
    clearTimeout: () => {},
    chrome: {
      storage: {
        local: {
          get: (_defaults: unknown, cb: (items: Record<string, unknown>) => void) => {
            cb({ autoIntercept: true, excludedHosts: ['excluded.example.org'] });
          },
        },
        onChanged: { addListener: () => {} },
      },
      runtime: {
        lastError: null,
        onMessage: { addListener: () => {} },
        sendMessage: (msg: Record<string, unknown>, cb?: (res: Record<string, unknown>) => void) => {
          messages.push(msg);
          if (msg.action === 'INTERCEPT_DOWNLOAD') {
            cb?.({ ok: false, reachable: false, error: 'RJSP desktop app is not running.' });
          } else if (msg.action === 'BYPASS_URL') {
            cb?.({ ok: true });
          }
        },
      },
    },
  };
  sandbox.globalThis = sandbox;

  vm.runInNewContext(rulesCode, sandbox);
  vm.runInNewContext(contentCode, sandbox);

  const Rules = sandbox.RJSPInterceptRules as {
    isHostExcluded: (url: string, hosts: string[]) => boolean;
  };
  assert.equal(Rules.isHostExcluded('https://sub.excluded.example.org/file.exe', ['excluded.example.org']), true);
  assert.equal(Rules.isHostExcluded('https://other.example.com/file.exe', ['excluded.example.org']), false);

  const userAnchor = makeElement('a', { href: 'https://downloads.example.com/V380.2.0.9.exe' });
  const dispatchUserClick = (target: Record<string, unknown>) => {
    const ev = {
      button: 0,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      altKey: false,
      defaultPrevented: false,
      target,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {},
    };
    for (const fn of clickListeners) fn(ev);
    return ev;
  };

  const firstEvent = dispatchUserClick(userAnchor);
  assert.equal(firstEvent.defaultPrevented, true);
  assert.equal(syntheticClicks, 1);
  assert.equal(messages.filter((m) => m.action === 'INTERCEPT_DOWNLOAD').length, 1);
  assert.equal(messages.filter((m) => m.action === 'BYPASS_URL').length, 1);

  // Clicking the same URL again during the bypass window must pass straight through to the browser
  const secondEvent = dispatchUserClick(userAnchor);
  assert.equal(secondEvent.defaultPrevented, false);
  assert.equal(messages.filter((m) => m.action === 'INTERCEPT_DOWNLOAD').length, 1);

  // Excluded host link must never be intercepted
  const excludedAnchor = makeElement('a', { href: 'https://sub.excluded.example.org/app.exe' });
  const excludedEvent = dispatchUserClick(excludedAnchor);
  assert.equal(excludedEvent.defaultPrevented, false);
  assert.equal(messages.filter((m) => m.action === 'INTERCEPT_DOWNLOAD').length, 1);
});

test('browser-extension background.js does not pause excluded hosts on download start', async () => {
  const vm = await import('node:vm');
  const rulesCode = fs.readFileSync('browser-extension/intercept-rules.js', 'utf8');
  const bgCode = fs.readFileSync('browser-extension/background.js', 'utf8');

  let onCreatedHandler: ((item: Record<string, unknown>) => void) | null = null;
  let onFilenameHandler: ((item: Record<string, unknown>, suggest: () => void) => boolean) | null = null;
  let pauseCalls = 0;
  let suggestCalls = 0;

  const sandbox: Record<string, unknown> = {
    URL,
    Date,
    Map,
    Set,
    Array,
    Boolean,
    String,
    Object,
    setTimeout: () => 0,
    clearTimeout: () => {},
    AbortController,
    fetch: async () => ({ ok: false, status: 500, json: async () => ({}) }),
    chrome: {
      storage: {
        local: {
          get: (_defaults: unknown, cb: (items: Record<string, unknown>) => void) => {
            cb({ autoIntercept: true, interceptCookies: true, excludedHosts: ['trusted.example.org'] });
          },
        },
        onChanged: { addListener: () => {} },
      },
      runtime: {
        lastError: null,
        onInstalled: { addListener: () => {} },
        onStartup: { addListener: () => {} },
        onMessage: { addListener: () => {} },
      },
      contextMenus: { removeAll: () => {}, create: () => {}, onClicked: { addListener: () => {} } },
      downloads: {
        pause: () => {
          pauseCalls += 1;
        },
        resume: () => {},
        cancel: () => {},
        erase: () => {},
        onCreated: {
          addListener: (fn: (item: Record<string, unknown>) => void) => {
            onCreatedHandler = fn;
          },
        },
        onDeterminingFilename: {
          addListener: (fn: (item: Record<string, unknown>, suggest: () => void) => boolean) => {
            onFilenameHandler = fn;
          },
        },
      },
    },
  };
  sandbox.globalThis = sandbox;

  vm.runInNewContext(rulesCode, sandbox);
  vm.runInNewContext(bgCode, sandbox);

  assert.ok(onCreatedHandler && onFilenameHandler);
  const excludedItem = {
    id: 42,
    url: 'https://files.trusted.example.org/release.zip',
    referrer: 'https://trusted.example.org/downloads',
    filename: 'release.zip',
    mime: 'application/zip',
  };
  (onCreatedHandler as (item: Record<string, unknown>) => void)(excludedItem);
  assert.equal(pauseCalls, 0);

  const handledAsync = (onFilenameHandler as (item: Record<string, unknown>, suggest: () => void) => boolean)(
    excludedItem,
    () => {
      suggestCalls += 1;
    },
  );
  assert.equal(handledAsync, false);
  assert.equal(suggestCalls, 1);
  assert.equal(pauseCalls, 0);
});







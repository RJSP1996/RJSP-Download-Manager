import test from 'node:test';
import assert from 'node:assert/strict';
import {
  categorizeFile,
  computeEtaSeconds,
  computeOverallProgress,
  detectLinkType,
  extractFilenameFromUrl,
  formatBytes,
  formatEta,
  formatRatio,
  formatSpeed,
  parseMagnetUri,
  sanitizeFilename,
  validateDownloadUrl,
} from './utils';
import { bencode, parseTorrentBuffer } from './bencode';

test('detectLinkType identifies supported protocols accurately', () => {
  assert.equal(detectLinkType('https://example.com/archive.zip'), 'https');
  assert.equal(detectLinkType('http://example.com/file.bin'), 'http');
  assert.equal(detectLinkType('ftp://files.example.org/pub/data.tar.gz'), 'ftp');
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

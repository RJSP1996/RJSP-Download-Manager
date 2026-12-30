import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { assertInsideDirectory, resolveSafeChildPath } from './security';
import { sanitizeFilename } from '../src/shared/utils';

const MAX_EXTRACTED_TOTAL_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB safety cap
const MAX_ARCHIVE_FILES = 10_000;

export interface ExtractResult {
  targetDir: string;
  extractedFiles: number;
  extractedBytes: number;
}

export function isSupportedArchive(filename: string): boolean {
  const lower = filename.trim().toLowerCase();
  return (
    lower.endsWith('.zip') ||
    lower.endsWith('.tar') ||
    lower.endsWith('.tar.gz') ||
    lower.endsWith('.tgz')
  );
}

function deriveExtractFolderName(filename: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.tar.gz')) return filename.slice(0, -7) || 'extracted';
  if (lower.endsWith('.tgz')) return filename.slice(0, -4) || 'extracted';
  if (lower.endsWith('.tar')) return filename.slice(0, -4) || 'extracted';
  if (lower.endsWith('.zip')) return filename.slice(0, -4) || 'extracted';
  return `${filename}_extracted`;
}

function cleanEntryRelPath(rawName: string): string | null {
  const normalized = rawName.replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (!normalized || normalized.includes('\0')) return null;
  const parts = normalized
    .split('/')
    .filter((p) => p && p !== '.' && p !== '..')
    .map((p) => sanitizeFilename(p))
    .filter(Boolean);
  if (parts.length === 0) return null;
  return parts.join(path.sep);
}

function resolveSafeArchiveEntry(targetDir: string, safeRel: string): string {
  return assertInsideDirectory(targetDir, path.resolve(targetDir, safeRel));
}

function extractZipBuffer(buf: Buffer, targetDir: string): { extractedFiles: number; extractedBytes: number } {
  // Locate End of Central Directory (0x06054b50) from tail
  const minOffset = Math.max(0, buf.length - 65557);
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('Invalid ZIP file: End of Central Directory record not found.');
  }

  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  let cursor = cdOffset;
  let extractedFiles = 0;
  let extractedBytes = 0;

  for (let i = 0; i < totalEntries && cursor + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(cursor) !== 0x02014b50) break;

    const method = buf.readUInt16LE(cursor + 10);
    const flags = buf.readUInt16LE(cursor + 8);
    const compressedSize = buf.readUInt32LE(cursor + 20);
    const uncompressedSize = buf.readUInt32LE(cursor + 24);
    const nameLen = buf.readUInt16LE(cursor + 28);
    const extraLen = buf.readUInt16LE(cursor + 30);
    const commentLen = buf.readUInt16LE(cursor + 32);
    const localHeaderOffset = buf.readUInt32LE(cursor + 42);

    const nameRaw = buf.subarray(cursor + 46, cursor + 46 + nameLen).toString((flags & 0x800) !== 0 ? 'utf8' : 'latin1');
    cursor += 46 + nameLen + extraLen + commentLen;

    if (nameRaw.endsWith('/')) {
      const safeDir = cleanEntryRelPath(nameRaw);
      if (safeDir) {
        fs.mkdirSync(resolveSafeArchiveEntry(targetDir, safeDir), { recursive: true });
      }
      continue;
    }

    if (localHeaderOffset + 30 > buf.length || buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error(`Corrupt ZIP local header for "${nameRaw}".`);
    }

    const localNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buf.length) {
      throw new Error(`Truncated ZIP payload for "${nameRaw}".`);
    }

    const safeRel = cleanEntryRelPath(nameRaw);
    if (!safeRel) continue;

    if (extractedFiles >= MAX_ARCHIVE_FILES || extractedBytes + uncompressedSize > MAX_EXTRACTED_TOTAL_BYTES) {
      throw new Error('Archive exceeds extraction safety bounds.');
    }

    const compressedSlice = buf.subarray(dataStart, dataEnd);
    let output: Buffer;
    if (method === 0) {
      output = compressedSlice;
    } else if (method === 8) {
      output = zlib.inflateRawSync(compressedSlice);
    } else {
      throw new Error(`Unsupported ZIP compression method (${method}) for "${nameRaw}".`);
    }

    const destFile = resolveSafeArchiveEntry(targetDir, safeRel);
    fs.mkdirSync(path.dirname(destFile), { recursive: true });
    fs.writeFileSync(destFile, output);
    extractedFiles++;
    extractedBytes += output.length;
  }

  return { extractedFiles, extractedBytes };
}

function parseTarOctal(buf: Buffer): number {
  const str = buf.toString('ascii').replace(/\0.*$/, '').trim();
  if (!str) return 0;
  return parseInt(str, 8) || 0;
}

function extractTarBuffer(tarBuf: Buffer, targetDir: string): { extractedFiles: number; extractedBytes: number } {
  let offset = 0;
  let extractedFiles = 0;
  let extractedBytes = 0;
  let longNameOverride: string | null = null;

  while (offset + 512 <= tarBuf.length) {
    const header = tarBuf.subarray(offset, offset + 512);
    offset += 512;

    // Two consecutive zero blocks mark end-of-archive
    if (header.every((b) => b === 0)) {
      break;
    }

    const rawName = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    const typeFlag = header[156] === 0 ? '0' : String.fromCharCode(header[156]);
    const size = parseTarOctal(header.subarray(124, 136));
    const paddedSize = Math.ceil(size / 512) * 512;

    if (offset + paddedSize > tarBuf.length) {
      throw new Error('Truncated TAR archive entry.');
    }

    const dataSlice = tarBuf.subarray(offset, offset + size);
    offset += paddedSize;

    // GNU LongLink name ('L')
    if (typeFlag === 'L') {
      longNameOverride = dataSlice.toString('utf8').replace(/\0.*$/, '');
      continue;
    }

    const fullEntryName = longNameOverride ?? (prefix ? `${prefix}/${rawName}` : rawName);
    longNameOverride = null;

    if (typeFlag === 'x' || typeFlag === 'g') {
      // PAX extended header metadata, skip cleanly
      continue;
    }

    const safeRel = cleanEntryRelPath(fullEntryName);
    if (!safeRel) continue;

    if (typeFlag === '5') {
      fs.mkdirSync(resolveSafeArchiveEntry(targetDir, safeRel), { recursive: true });
      continue;
    }

    if (typeFlag === '0' || typeFlag === '\0') {
      if (extractedFiles >= MAX_ARCHIVE_FILES || extractedBytes + size > MAX_EXTRACTED_TOTAL_BYTES) {
        throw new Error('Archive exceeds extraction safety bounds.');
      }
      const destFile = resolveSafeArchiveEntry(targetDir, safeRel);
      fs.mkdirSync(path.dirname(destFile), { recursive: true });
      fs.writeFileSync(destFile, dataSlice);
      extractedFiles++;
      extractedBytes += dataSlice.length;
    }
  }

  return { extractedFiles, extractedBytes };
}

export async function extractArchiveFile(archivePath: string): Promise<ExtractResult> {
  const resolvedArchive = path.resolve(archivePath);
  const filename = path.basename(resolvedArchive);
  if (!isSupportedArchive(filename)) {
    throw new Error('Only .zip, .tar, .tar.gz, and .tgz archives are supported.');
  }
  const stat = await fs.promises.stat(resolvedArchive);
  if (stat.size > MAX_EXTRACTED_TOTAL_BYTES) {
    throw new Error('Archive exceeds 2 GiB safety extraction limit.');
  }

  const parentDir = path.dirname(resolvedArchive);
  const folderName = deriveExtractFolderName(filename);
  const targetDir = resolveSafeChildPath(parentDir, folderName);
  await fs.promises.mkdir(targetDir, { recursive: true });

  const rawBuf = await fs.promises.readFile(resolvedArchive);
  const lower = filename.toLowerCase();

  let result: { extractedFiles: number; extractedBytes: number };
  if (lower.endsWith('.zip')) {
    result = extractZipBuffer(rawBuf, targetDir);
  } else if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) {
    const tarBuf = zlib.gunzipSync(rawBuf);
    result = extractTarBuffer(tarBuf, targetDir);
  } else {
    result = extractTarBuffer(rawBuf, targetDir);
  }

  return {
    targetDir,
    extractedFiles: result.extractedFiles,
    extractedBytes: result.extractedBytes,
  };
}

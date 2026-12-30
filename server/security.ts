import dns from 'node:dns/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { sanitizeFilename } from '../src/shared/utils';

/**
 * Checks whether an IPv4 or IPv6 address belongs to loopback, private,
 * link-local, multicast, or cloud metadata address ranges.
 */
export function isPrivateOrReservedIp(ip: string): boolean {
  const normalized = ip.trim().toLowerCase();

  // IPv4-mapped IPv6 address (e.g. ::ffff:127.0.0.1)
  if (normalized.startsWith('::ffff:')) {
    return isPrivateOrReservedIp(normalized.slice(7));
  }

  const version = net.isIP(normalized);
  if (version === 4) {
    const parts = normalized.split('.').map(Number);
    if (parts.length !== 4 || parts.some((p) => Number.isNaN(p) || p < 0 || p > 255)) {
      return true;
    }
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a === 127) return true; // loopback 127.0.0.0/8
    if (a === 169 && b === 254) return true; // link-local & metadata 169.254.0.0/16
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a >= 224) return true; // multicast & reserved
    return false;
  }

  if (version === 6) {
    if (normalized === '::' || normalized === '::1') return true;
    if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // ULA fc00::/7
    if (normalized.startsWith('fe8') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb')) {
      return true; // link-local fe80::/10
    }
    if (normalized.startsWith('ff')) return true; // multicast
    return false;
  }

  return true;
}

/**
 * Validates an external HTTP/HTTPS URL and verifies DNS resolution does not
 * target loopback, private, or link-local metadata endpoints.
 */
export async function validateExternalHttpUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Malformed URL.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported protocol "${parsed.protocol}". Only http: and https: are allowed.`);
  }

  const host = parsed.hostname.toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    throw new Error('Blocked download target: local hostnames are not permitted.');
  }

  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error('Blocked download target: private or loopback IP addresses are not permitted.');
    }
    return parsed;
  }

  // Resolve hostname and validate every returned address
  const records = await dns.lookup(host, { all: true, verbatim: true });
  if (!records || records.length === 0) {
    throw new Error(`Could not resolve hostname "${host}".`);
  }
  for (const record of records) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new Error('Blocked download target: hostname resolves to a private or reserved address.');
    }
  }

  return parsed;
}

/**
 * Validates an external FTP URL and verifies DNS resolution does not
 * target loopback, private, or link-local metadata endpoints.
 */
export async function validateExternalFtpUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Malformed FTP URL.');
  }

  if (parsed.protocol !== 'ftp:' && parsed.protocol !== 'ftps:') {
    throw new Error(`Unsupported protocol "${parsed.protocol}". Expected ftp: or ftps:.`);
  }

  const host = parsed.hostname.toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    throw new Error('Blocked FTP target: local hostnames are not permitted.');
  }

  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error('Blocked FTP target: private or loopback IP addresses are not permitted.');
    }
    return parsed;
  }

  const records = await dns.lookup(host, { all: true, verbatim: true });
  if (!records || records.length === 0) {
    throw new Error(`Could not resolve FTP hostname "${host}".`);
  }
  for (const record of records) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new Error('Blocked FTP target: hostname resolves to a private or reserved address.');
    }
  }

  return parsed;
}

/**
 * Strictly confines a relative filename or path inside baseDir, blocking path traversal.
 */
export function resolveSafeChildPath(baseDir: string, rawFilename: string): string {
  const safeBase = path.resolve(baseDir);
  const safeName = sanitizeFilename(rawFilename);
  const resolved = path.resolve(safeBase, safeName);
  if (!resolved.startsWith(safeBase + path.sep)) {
    throw new Error('Blocked path traversal attempt.');
  }
  return resolved;
}

/**
 * Validates that a target path (e.g. from open/delete actions) stays strictly inside allowedRoot.
 */
export function assertInsideDirectory(allowedRoot: string, targetPath: string): string {
  const safeRoot = path.resolve(allowedRoot);
  const resolved = path.resolve(targetPath);
  if (resolved !== safeRoot && !resolved.startsWith(safeRoot + path.sep)) {
    throw new Error('Access denied: path is outside the allowed download directory.');
  }
  return resolved;
}

/**
 * Returns deduplicated, resolved base directories permitted for user download storage & browsing.
 */
export function getAllowedStorageRoots(extraRoots: Array<string | null | undefined> = []): string[] {
  const candidates = [
    os.homedir(),
    ...extraRoots.filter((r): r is string => Boolean(r && r.trim())),
  ];
  const unique = new Set<string>();
  for (const candidate of candidates) {
    try {
      unique.add(path.resolve(candidate.trim()));
    } catch {
      // Ignore malformed root path
    }
  }
  return Array.from(unique);
}

function isUnsafeWindowsSystemDir(resolved: string): boolean {
  const norm = resolved.replace(/\//g, '\\').toLowerCase();
  return /^[a-z]:\\(windows|program files|program files \(x86\)|programdata|\$recycle\.bin|system volume information)($|\\)/i.test(
    norm,
  );
}

/**
 * Confines a user-selected directory inside allowed storage roots using path.resolve + path.sep checks.
 */
export function assertAllowedStorageDir(
  targetDir: string,
  extraRoots: Array<string | null | undefined> = [],
): string {
  const trimmed = targetDir.trim();
  if (!trimmed) {
    throw new Error('Destination folder path is required.');
  }
  const resolved = path.resolve(trimmed);
  const roots = getAllowedStorageRoots(extraRoots);
  for (const root of roots) {
    try {
      return assertInsideDirectory(root, resolved);
    } catch {
      // Check next root
    }
  }
  const isElectronDesktop = process.env.VEKTOR_ELECTRON === '1' || process.env.RJSP_ELECTRON === '1';
  if (
    isElectronDesktop &&
    process.platform === 'win32' &&
    /^[a-zA-Z]:\\/.test(resolved) &&
    !isUnsafeWindowsSystemDir(resolved)
  ) {
    return resolved;
  }
  throw new Error('Selected folder is outside permitted user storage directories.');
}


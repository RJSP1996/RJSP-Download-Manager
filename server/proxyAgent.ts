import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import type { ProxySettings } from '../src/shared/types';
import { shouldBypassProxy } from '../src/shared/utils';

export function isProxyActiveFor(
  proxy: ProxySettings | undefined,
  scope: 'direct' | 'torrents' | 'rss',
  targetHostname?: string,
): boolean {
  if (!proxy || !proxy.enabled || !proxy.host.trim() || !proxy.port) return false;
  if (scope === 'direct' && !proxy.applyToDirect) return false;
  if (scope === 'torrents' && !proxy.applyToTorrents) return false;
  if (scope === 'rss' && !proxy.applyToRss) return false;
  if (targetHostname && shouldBypassProxy(targetHostname, proxy.bypassHosts)) return false;
  return true;
}

function readBytes(socket: net.Socket, count: number, timeoutMs: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const chunks: Buffer[] = [];
    let total = 0;

    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Proxy handshake timed out.'));
    }, timeoutMs);

    const onData = (chunk: Buffer) => {
      chunks.push(chunk);
      total += chunk.length;
      if (total >= count) {
        const merged = Buffer.concat(chunks);
        const head = merged.subarray(0, count);
        const tail = merged.subarray(count);
        if (tail.length > 0) socket.unshift(tail);
        cleanup();
        resolve(head);
      }
    };

    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };

    const onClose = () => {
      cleanup();
      reject(new Error('Proxy closed connection during handshake.'));
    };

    const cleanup = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.removeListener('data', onData);
      socket.removeListener('error', onError);
      socket.removeListener('close', onClose);
    };

    socket.on('data', onData);
    socket.once('error', onError);
    socket.once('close', onClose);
  });
}

/**
 * Establishes a raw TCP tunnel to targetHost:targetPort via an HTTP/HTTPS CONNECT proxy or SOCKS5 proxy.
 */
export async function openProxyTunnel(
  proxy: ProxySettings,
  targetHost: string,
  targetPort: number,
  timeoutMs = 10000,
): Promise<net.Socket> {
  const proxyHost = proxy.host.trim();
  const proxyPort = Math.max(1, Math.min(65535, Math.floor(proxy.port)));

  const socket = await new Promise<net.Socket>((resolve, reject) => {
    const conn =
      proxy.type === 'https'
        ? tls.connect({ host: proxyHost, port: proxyPort, servername: proxyHost })
        : net.connect({ host: proxyHost, port: proxyPort });
    const timer = setTimeout(() => {
      conn.destroy(new Error(`Timed out connecting to proxy ${proxyHost}:${proxyPort}`));
    }, timeoutMs);
    conn.once(proxy.type === 'https' ? 'secureConnect' : 'connect', () => {
      clearTimeout(timer);
      resolve(conn);
    });
    conn.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });

  try {
    if (proxy.type === 'socks5') {
      const hasAuth = Boolean(proxy.username);
      socket.write(Buffer.from(hasAuth ? [0x05, 0x02, 0x00, 0x02] : [0x05, 0x01, 0x00]));
      const greeting = await readBytes(socket, 2, timeoutMs);
      if (greeting[0] !== 0x05) {
        throw new Error('Invalid SOCKS5 proxy greeting.');
      }
      if (greeting[1] === 0x02) {
        const userBuf = Buffer.from(proxy.username || '', 'utf8');
        const passBuf = Buffer.from(proxy.password || '', 'utf8');
        if (userBuf.length > 255 || passBuf.length > 255) {
          throw new Error('SOCKS5 credentials exceed 255 bytes.');
        }
        const authReq = Buffer.concat([
          Buffer.from([0x01, userBuf.length]),
          userBuf,
          Buffer.from([passBuf.length]),
          passBuf,
        ]);
        socket.write(authReq);
        const authResp = await readBytes(socket, 2, timeoutMs);
        if (authResp[1] !== 0x00) {
          throw new Error('SOCKS5 proxy authentication failed.');
        }
      } else if (greeting[1] !== 0x00) {
        throw new Error('SOCKS5 proxy rejected authentication methods.');
      }

      const hostBuf = Buffer.from(targetHost, 'utf8');
      const portBuf = Buffer.alloc(2);
      portBuf.writeUInt16BE(targetPort, 0);
      const isIpv4 = net.isIPv4(targetHost);
      let connectReq: Buffer;
      if (isIpv4) {
        const octets = targetHost.split('.').map((n) => Number(n));
        connectReq = Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x01, ...octets]), portBuf]);
      } else {
        connectReq = Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x03, hostBuf.length]), hostBuf, portBuf]);
      }
      socket.write(connectReq);

      const head = await readBytes(socket, 4, timeoutMs);
      if (head[0] !== 0x05 || head[1] !== 0x00) {
        throw new Error(`SOCKS5 CONNECT rejected with code 0x${head[1].toString(16)}.`);
      }
      const atyp = head[3];
      if (atyp === 0x01) {
        await readBytes(socket, 6, timeoutMs);
      } else if (atyp === 0x04) {
        await readBytes(socket, 18, timeoutMs);
      } else if (atyp === 0x03) {
        const len = (await readBytes(socket, 1, timeoutMs))[0];
        await readBytes(socket, len + 2, timeoutMs);
      }
      return socket;
    }

    // HTTP / HTTPS CONNECT tunnel
    const headers: string[] = [
      `CONNECT ${targetHost}:${targetPort} HTTP/1.1`,
      `Host: ${targetHost}:${targetPort}`,
    ];
    if (proxy.username) {
      const auth = Buffer.from(`${proxy.username}:${proxy.password || ''}`).toString('base64');
      headers.push(`Proxy-Authorization: Basic ${auth}`);
    }
    socket.write(`${headers.join('\r\n')}\r\n\r\n`);

    const respBuf = await new Promise<Buffer>((resolve, reject) => {
      let acc = Buffer.alloc(0);
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error('HTTP proxy CONNECT timed out.'));
      }, timeoutMs);
      const onData = (chunk: Buffer) => {
        acc = Buffer.concat([acc, chunk]);
        const endIdx = acc.indexOf('\r\n\r\n');
        if (endIdx !== -1) {
          const tail = acc.subarray(endIdx + 4);
          if (tail.length > 0) socket.unshift(tail);
          cleanup();
          resolve(acc.subarray(0, endIdx));
        } else if (acc.length > 16384) {
          cleanup();
          reject(new Error('HTTP proxy response headers too large.'));
        }
      };
      const onError = (err: Error) => {
        cleanup();
        reject(err);
      };
      const cleanup = () => {
        clearTimeout(timer);
        socket.removeListener('data', onData);
        socket.removeListener('error', onError);
      };
      socket.on('data', onData);
      socket.once('error', onError);
    });

    const statusLine = respBuf.toString('ascii').split('\r\n')[0] || '';
    if (!/\s2\d\d\b/.test(statusLine)) {
      throw new Error(`HTTP proxy CONNECT failed: ${statusLine || 'unknown error'}`);
    }
    return socket;
  } catch (err) {
    socket.destroy();
    throw err;
  }
}

/**
 * Fetches an HTTP/HTTPS URL into a Buffer, optionally tunneling through the configured proxy.
 */
export async function fetchUrlBuffer(
  rawUrl: string,
  options?: {
    headers?: Record<string, string>;
    timeoutMs?: number;
    maxBytes?: number;
    proxy?: ProxySettings;
    scope?: 'direct' | 'torrents' | 'rss';
    redirectsLeft?: number;
  },
): Promise<{ buffer: Buffer; statusCode: number; headers: http.IncomingHttpHeaders; finalUrl: string }> {
  const timeoutMs = options?.timeoutMs ?? 12000;
  const maxBytes = options?.maxBytes ?? 5 * 1024 * 1024;
  const redirectsLeft = options?.redirectsLeft ?? 5;
  const parsed = new URL(rawUrl);
  const isHttps = parsed.protocol === 'https:';
  const port = parsed.port ? Number(parsed.port) : isHttps ? 443 : 80;
  const useProxy = isProxyActiveFor(options?.proxy, options?.scope ?? 'direct', parsed.hostname);

  const reqHeaders: Record<string, string> = {
    'User-Agent': 'RJSP-Download-Manager/1.23.0',
    ...(options?.headers ?? {}),
  };

  let createConnection: (() => net.Socket) | undefined;
  let preconnectedSocket: net.Socket | null = null;
  if (useProxy && options?.proxy) {
    const rawTunnel = await openProxyTunnel(options.proxy, parsed.hostname, port, timeoutMs);
    preconnectedSocket = isHttps
      ? tls.connect({ socket: rawTunnel, servername: parsed.hostname })
      : rawTunnel;
    createConnection = () => preconnectedSocket!;
  }

  return new Promise((resolve, reject) => {
    const client = isHttps ? https : http;
    const req = client.request(
      {
        hostname: parsed.hostname,
        port,
        path: `${parsed.pathname}${parsed.search}`,
        method: 'GET',
        headers: reqHeaders,
        timeout: timeoutMs,
        ...(createConnection ? { createConnection, agent: false } : {}),
      },
      (res) => {
        const statusCode = res.statusCode ?? 0;
        if (statusCode >= 300 && statusCode < 400 && res.headers.location && redirectsLeft > 0) {
          res.resume();
          const nextUrl = new URL(res.headers.location, parsed).toString();
          void fetchUrlBuffer(nextUrl, { ...options, redirectsLeft: redirectsLeft - 1 }).then(resolve, reject);
          return;
        }
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > maxBytes) {
            res.destroy(new Error(`Response exceeded ${Math.round(maxBytes / (1024 * 1024))} MB limit.`));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          resolve({
            buffer: Buffer.concat(chunks),
            statusCode,
            headers: res.headers,
            finalUrl: parsed.toString(),
          });
        });
        res.on('error', reject);
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error('Request timed out.'));
    });
    req.on('error', reject);
    req.end();
  });
}

/**
 * Tests reachability and round-trip latency through a proxy configuration.
 */
export async function testProxyConnection(
  proxy: ProxySettings,
): Promise<{ ok: boolean; latencyMs: number; message: string }> {
  if (!proxy.host.trim() || !proxy.port) {
    return { ok: false, latencyMs: 0, message: 'Enter a valid proxy host and port.' };
  }
  const start = Date.now();
  try {
    const socket = await openProxyTunnel(proxy, 'example.com', 443, 8000);
    socket.destroy();
    const latencyMs = Date.now() - start;
    return {
      ok: true,
      latencyMs,
      message: `${proxy.type.toUpperCase()} tunnel connected to ${proxy.host}:${proxy.port} (${latencyMs} ms).`,
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      message: err instanceof Error ? err.message : 'Proxy connection failed.',
    };
  }
}

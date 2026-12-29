import net from 'node:net';
import path from 'node:path';
import type { WriteStream } from 'node:fs';
import { sanitizeFilename } from '../src/shared/utils';

export interface FtpProbeInfo {
  filename: string;
  totalBytes: number;
  supportsResume: boolean;
  mimeType: string;
}

interface FtpResponse {
  code: number;
  message: string;
}

class FtpControlConnection {
  private socket: net.Socket;
  private buffer = '';
  private closed = false;
  private waiting: {
    resolve: (res: FtpResponse) => void;
    reject: (err: Error) => void;
    multiCode: string | null;
    lines: string[];
  } | null = null;

  constructor(host: string, port: number, timeoutMs = 15000) {
    this.socket = net.connect({ host, port });
    this.socket.setTimeout(timeoutMs);
    this.socket.setEncoding('latin1');

    this.socket.on('data', (chunk: string) => {
      this.buffer += chunk;
      this.processBuffer();
    });

    this.socket.on('timeout', () => {
      const err = new Error('FTP control connection timed out.');
      this.rejectPending(err);
      this.socket.destroy();
    });

    this.socket.on('error', (err) => {
      this.rejectPending(err);
    });

    this.socket.on('close', () => {
      this.closed = true;
      this.rejectPending(new Error('FTP control connection closed unexpectedly.'));
    });
  }

  private rejectPending(err: Error): void {
    if (this.waiting) {
      const w = this.waiting;
      this.waiting = null;
      w.reject(err);
    }
  }

  private processBuffer(): void {
    if (!this.waiting) return;
    while (true) {
      const nl = this.buffer.indexOf('\n');
      if (nl === -1) break;
      const line = this.buffer.slice(0, nl).replace(/\r$/, '');
      this.buffer = this.buffer.slice(nl + 1);
      if (!line) continue;

      this.waiting.lines.push(line);
      if (this.waiting.multiCode === null) {
        const m = line.match(/^(\d{3})([ -])(.*)$/);
        if (!m) continue;
        if (m[2] === '-') {
          this.waiting.multiCode = m[1];
        } else {
          const res: FtpResponse = {
            code: Number(m[1]),
            message: this.waiting.lines.join('\n'),
          };
          const w = this.waiting;
          this.waiting = null;
          w.resolve(res);
          return;
        }
      } else if (line.startsWith(`${this.waiting.multiCode} `)) {
        const res: FtpResponse = {
          code: Number(this.waiting.multiCode),
          message: this.waiting.lines.join('\n'),
        };
        const w = this.waiting;
        this.waiting = null;
        w.resolve(res);
        return;
      }
    }
  }

  readResponse(): Promise<FtpResponse> {
    if (this.closed) {
      return Promise.reject(new Error('FTP control connection already closed.'));
    }
    return new Promise<FtpResponse>((resolve, reject) => {
      this.waiting = { resolve, reject, multiCode: null, lines: [] };
      this.processBuffer();
    });
  }

  async command(cmd: string): Promise<FtpResponse> {
    const clean = cmd.replace(/[\r\n]/g, '');
    const promise = this.readResponse();
    this.socket.write(`${clean}\r\n`, 'latin1');
    return promise;
  }

  async login(user: string, pass: string): Promise<void> {
    const greeting = await this.readResponse();
    if (greeting.code >= 400) {
      throw new Error(`FTP server rejected connection (${greeting.code}): ${greeting.message}`);
    }
    const userRes = await this.command(`USER ${user}`);
    if (userRes.code === 230) return;
    if (userRes.code !== 331 && userRes.code !== 332) {
      throw new Error(`FTP USER failed (${userRes.code}): ${userRes.message}`);
    }
    const passRes = await this.command(`PASS ${pass}`);
    if (passRes.code >= 400) {
      throw new Error(`FTP authentication failed (${passRes.code}): ${passRes.message}`);
    }
  }

  async enterPassivePort(): Promise<number> {
    try {
      const epsv = await this.command('EPSV');
      if (epsv.code === 229) {
        const match = epsv.message.match(/\((.)\1\1(\d+)\1\)/);
        if (match?.[2]) {
          return Number(match[2]);
        }
      }
    } catch {
      // Fall back to PASV
    }

    const pasv = await this.command('PASV');
    if (pasv.code !== 227) {
      throw new Error(`FTP server failed to enter passive mode (${pasv.code}): ${pasv.message}`);
    }
    const match = pasv.message.match(/(\d+),(\d+),(\d+),(\d+),(\d+),(\d+)/);
    if (!match) {
      throw new Error(`Could not parse PASV response: ${pasv.message}`);
    }
    return Number(match[5]) * 256 + Number(match[6]);
  }

  close(): void {
    try {
      this.socket.end('QUIT\r\n');
    } catch {
      // ignore
    }
    setTimeout(() => {
      if (!this.socket.destroyed) this.socket.destroy();
    }, 300);
  }
}

function getFtpCredentials(url: URL): { host: string; port: number; user: string; pass: string; remotePath: string } {
  const host = url.hostname;
  const port = Number(url.port || '21');
  const user = url.username ? decodeURIComponent(url.username) : 'anonymous';
  const pass = url.password ? decodeURIComponent(url.password) : 'anonymous@rjsp.local';
  const remotePath = decodeURIComponent(url.pathname || '/');
  return { host, port, user, pass, remotePath };
}

export async function probeFtp(url: URL): Promise<FtpProbeInfo> {
  const { host, port, user, pass, remotePath } = getFtpCredentials(url);
  const ctrl = new FtpControlConnection(host, port, 12000);
  try {
    await ctrl.login(user, pass);
    await ctrl.command('TYPE I');

    let totalBytes = 0;
    const sizeRes = await ctrl.command(`SIZE ${remotePath}`);
    if (sizeRes.code === 213) {
      const parsedSize = Number(sizeRes.message.replace(/^213\s+/, '').trim());
      if (Number.isFinite(parsedSize) && parsedSize > 0) {
        totalBytes = parsedSize;
      }
    }

    let supportsResume = false;
    if (totalBytes > 0) {
      try {
        const restRes = await ctrl.command('REST 0');
        supportsResume = restRes.code === 350;
      } catch {
        supportsResume = false;
      }
    }

    const baseName = path.posix.basename(remotePath) || 'download.bin';
    return {
      filename: sanitizeFilename(baseName),
      totalBytes,
      supportsResume,
      mimeType: 'application/octet-stream',
    };
  } finally {
    ctrl.close();
  }
}

export async function downloadFtpRange(opts: {
  url: URL;
  startOffset: number;
  endByte: number; // -1 for full stream
  outStream: WriteStream;
  signal: AbortSignal;
  onData: (bytes: number) => void;
  getRateLimitBps: () => number;
}): Promise<void> {
  const { host, port, user, pass, remotePath } = getFtpCredentials(opts.url);
  const ctrl = new FtpControlConnection(host, port, 20000);
  let dataSocket: net.Socket | null = null;
  let aborted = false;

  const abortHandler = () => {
    aborted = true;
    dataSocket?.destroy();
    ctrl.close();
  };
  opts.signal.addEventListener('abort', abortHandler, { once: true });

  try {
    await ctrl.login(user, pass);
    const typeRes = await ctrl.command('TYPE I');
    if (typeRes.code >= 400) {
      throw new Error(`FTP TYPE I failed (${typeRes.code}): ${typeRes.message}`);
    }

    const dataPort = await ctrl.enterPassivePort();

    if (opts.startOffset > 0) {
      const restRes = await ctrl.command(`REST ${opts.startOffset}`);
      if (restRes.code !== 350) {
        throw new Error(`FTP server does not support REST resume (${restRes.code}).`);
      }
    }

    dataSocket = net.connect({ host, port: dataPort });
    dataSocket.setTimeout(25000);

    await new Promise<void>((resolve, reject) => {
      dataSocket!.once('connect', () => resolve());
      dataSocket!.once('error', reject);
    });

    const retrPromise = ctrl.command(`RETR ${remotePath}`);
    const retrStart = await retrPromise;
    if (retrStart.code !== 150 && retrStart.code !== 125) {
      throw new Error(`FTP RETR failed (${retrStart.code}): ${retrStart.message}`);
    }

    const targetBytes = opts.endByte >= opts.startOffset ? opts.endByte - opts.startOffset + 1 : Infinity;
    let written = 0;

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        if (err) reject(err);
        else resolve();
      };

      let throttleTimer: NodeJS.Timeout | null = null;

      dataSocket!.on('data', (chunk: Buffer) => {
        if (aborted) return;
        const remaining = targetBytes - written;
        const slice = remaining < chunk.length ? chunk.subarray(0, remaining) : chunk;
        if (slice.length > 0) {
          written += slice.length;
          opts.onData(slice.length);
          const canContinue = opts.outStream.write(slice);
          if (!canContinue) {
            dataSocket!.pause();
            opts.outStream.once('drain', () => {
              if (!aborted && !throttleTimer) dataSocket?.resume();
            });
          }

          const limitBps = opts.getRateLimitBps();
          if (limitBps > 0 && !throttleTimer) {
            const delayMs = Math.min(250, Math.round((slice.length / limitBps) * 1000));
            if (delayMs >= 8) {
              dataSocket!.pause();
              throttleTimer = setTimeout(() => {
                throttleTimer = null;
                if (!aborted) dataSocket?.resume();
              }, delayMs);
            }
          }
        }

        if (written >= targetBytes) {
          if (throttleTimer) {
            clearTimeout(throttleTimer);
            throttleTimer = null;
          }
          dataSocket!.destroy();
          opts.outStream.end(() => finish());
        }
      });

      dataSocket!.on('end', () => {
        if (throttleTimer) clearTimeout(throttleTimer);
        opts.outStream.end(() => finish());
      });

      dataSocket!.on('close', () => {
        if (throttleTimer) clearTimeout(throttleTimer);
        if (!settled) {
          if (aborted || written >= targetBytes) {
            opts.outStream.end(() => finish());
          } else {
            opts.outStream.end(() => finish());
          }
        }
      });

      dataSocket!.on('timeout', () => {
        finish(new Error('FTP data stream timed out.'));
      });

      dataSocket!.on('error', (err) => {
        if (aborted || written >= targetBytes) {
          opts.outStream.end(() => finish());
        } else {
          finish(err);
        }
      });

      opts.outStream.on('error', (err) => finish(err));
    });
  } finally {
    opts.signal.removeEventListener('abort', abortHandler);
    dataSocket?.destroy();
    ctrl.close();
  }
}

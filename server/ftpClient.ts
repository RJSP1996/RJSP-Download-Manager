import net from 'node:net';
import tls from 'node:tls';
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
  private socket: net.Socket | tls.TLSSocket;
  private host: string;
  private isImplicitTls: boolean;
  private isExplicitTls: boolean;
  private tlsSession: Buffer | undefined;
  private buffer = '';
  private closed = false;
  private waiting: {
    resolve: (res: FtpResponse) => void;
    reject: (err: Error) => void;
    multiCode: string | null;
    lines: string[];
  } | null = null;

  constructor(host: string, port: number, mode: 'plain' | 'explicit-tls' | 'implicit-tls', timeoutMs = 15000) {
    this.host = host;
    this.isImplicitTls = mode === 'implicit-tls';
    this.isExplicitTls = mode === 'explicit-tls';

    if (this.isImplicitTls) {
      const servername = net.isIP(host) ? undefined : host;
      const tlsSock = tls.connect({ host, port, servername });
      tlsSock.once('session', (session) => {
        this.tlsSession = session;
      });
      this.socket = tlsSock;
    } else {
      this.socket = net.connect({ host, port });
    }

    this.bindSocket(this.socket, timeoutMs);
  }

  private bindSocket(sock: net.Socket | tls.TLSSocket, timeoutMs: number): void {
    sock.setTimeout(timeoutMs);
    sock.setEncoding('latin1');

    sock.on('data', (chunk: string) => {
      if (sock !== this.socket) return;
      this.buffer += chunk;
      this.processBuffer();
    });

    sock.on('timeout', () => {
      if (sock !== this.socket) return;
      const err = new Error('FTP control connection timed out.');
      this.rejectPending(err);
      sock.destroy();
    });

    sock.on('error', (err) => {
      if (sock !== this.socket) return;
      this.rejectPending(err);
    });

    sock.on('close', () => {
      if (sock !== this.socket) return;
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

  private async upgradeControlToTls(): Promise<void> {
    const raw = this.socket;
    raw.removeAllListeners('data');
    raw.removeAllListeners('timeout');
    raw.removeAllListeners('error');
    raw.removeAllListeners('close');

    const servername = net.isIP(this.host) ? undefined : this.host;
    const upgraded = await new Promise<tls.TLSSocket>((resolve, reject) => {
      const tlsSock = tls.connect(
        {
          socket: raw,
          servername,
        },
        () => resolve(tlsSock),
      );
      tlsSock.once('error', reject);
    });

    upgraded.on('session', (session) => {
      this.tlsSession = session;
    });
    const session = upgraded.getSession();
    if (session) this.tlsSession = session;

    this.buffer = '';
    this.socket = upgraded;
    this.bindSocket(upgraded, 20000);
  }

  async login(user: string, pass: string): Promise<void> {
    const greeting = await this.readResponse();
    if (greeting.code >= 400) {
      throw new Error(`FTP server rejected connection (${greeting.code}): ${greeting.message}`);
    }

    if (this.isExplicitTls) {
      let authRes = await this.command('AUTH TLS');
      if (authRes.code >= 400) {
        authRes = await this.command('AUTH SSL');
      }
      if (authRes.code !== 234) {
        throw new Error(`FTPS AUTH TLS rejected (${authRes.code}): ${authRes.message}`);
      }
      await this.upgradeControlToTls();
    }

    const userRes = await this.command(`USER ${user}`);
    if (userRes.code !== 230) {
      if (userRes.code !== 331 && userRes.code !== 332) {
        throw new Error(`FTP USER failed (${userRes.code}): ${userRes.message}`);
      }
      const passRes = await this.command(`PASS ${pass}`);
      if (passRes.code >= 400) {
        throw new Error(`FTP authentication failed (${passRes.code}): ${passRes.message}`);
      }
    }

    if (this.isExplicitTls || this.isImplicitTls) {
      const pbszRes = await this.command('PBSZ 0');
      if (pbszRes.code >= 500) {
        throw new Error(`FTPS PBSZ 0 failed (${pbszRes.code}): ${pbszRes.message}`);
      }
      const protRes = await this.command('PROT P');
      if (protRes.code >= 400) {
        throw new Error(`FTPS PROT P failed (${protRes.code}): ${protRes.message}`);
      }
    }
  }

  async enterPassiveEndpoint(): Promise<{ host: string; port: number }> {
    try {
      const epsv = await this.command('EPSV');
      if (epsv.code === 229) {
        const match = epsv.message.match(/\((.)\1\1(\d+)\1\)/);
        const port = match?.[2] ? Number(match[2]) : 0;
        if (port > 0 && port <= 65535) {
          return { host: this.host, port };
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
    const port = Number(match[5]) * 256 + Number(match[6]);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      throw new Error(`FTP server returned invalid PASV port (${port}).`);
    }
    return { host: this.host, port };
  }

  openDataSocket(dataHost: string, dataPort: number): Promise<net.Socket | tls.TLSSocket> {
    return new Promise((resolve, reject) => {
      const useTls = this.isExplicitTls || this.isImplicitTls;
      if (!useTls) {
        const sock = net.connect({ host: dataHost, port: dataPort });
        sock.setTimeout(25000);
        const onErr = (err: Error) => {
          sock.destroy();
          reject(err);
        };
        sock.once('error', onErr);
        sock.once('timeout', () => onErr(new Error('FTP data connection timed out while connecting.')));
        sock.once('connect', () => {
          sock.removeListener('error', onErr);
          resolve(sock);
        });
        return;
      }

      const raw = net.connect({ host: dataHost, port: dataPort });
      raw.setTimeout(25000);
      raw.once('error', (err) => {
        raw.destroy();
        reject(err);
      });
      raw.once('timeout', () => {
        raw.destroy();
        reject(new Error('FTPS data connection timed out while connecting.'));
      });
      raw.once('connect', () => {
        const servername = net.isIP(dataHost) ? undefined : dataHost;
        const session = this.socket instanceof tls.TLSSocket ? (this.socket.getSession() ?? this.tlsSession) : this.tlsSession;
        const tlsSock = tls.connect(
          {
            socket: raw,
            servername,
            session,
          },
          () => resolve(tlsSock),
        );
        tlsSock.setTimeout(25000);
        tlsSock.once('error', (err) => {
          tlsSock.destroy();
          reject(err);
        });
      });
    });
  }

  close(): void {
    try {
      if (!this.closed && !this.socket.destroyed) {
        this.socket.end('QUIT\r\n');
      }
    } catch {
      // ignore
    }
    setTimeout(() => {
      if (!this.socket.destroyed) this.socket.destroy();
    }, 300);
  }
}

function getFtpConnectionSpec(url: URL): {
  host: string;
  port: number;
  mode: 'plain' | 'explicit-tls' | 'implicit-tls';
  user: string;
  pass: string;
  remotePath: string;
} {
  const isFtps = url.protocol === 'ftps:';
  const port = url.port ? Number(url.port) : isFtps ? 21 : 21;
  const mode: 'plain' | 'explicit-tls' | 'implicit-tls' = !isFtps
    ? 'plain'
    : port === 990
    ? 'implicit-tls'
    : 'explicit-tls';
  const host = url.hostname;
  const user = url.username ? decodeURIComponent(url.username) : 'anonymous';
  const pass = url.password ? decodeURIComponent(url.password) : 'anonymous@rjsp.local';
  const remotePath = decodeURIComponent(url.pathname || '/');
  return { host, port, mode, user, pass, remotePath };
}

export async function probeFtp(url: URL): Promise<FtpProbeInfo> {
  const { host, port, mode, user, pass, remotePath } = getFtpConnectionSpec(url);
  const ctrl = new FtpControlConnection(host, port, mode, 12000);
  try {
    await ctrl.login(user, pass);
    const typeRes = await ctrl.command('TYPE I');
    if (typeRes.code >= 400) {
      throw new Error(`FTP TYPE I failed (${typeRes.code}): ${typeRes.message}`);
    }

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
  const { host, port, mode, user, pass, remotePath } = getFtpConnectionSpec(opts.url);
  const ctrl = new FtpControlConnection(host, port, mode, 20000);
  let dataSocket: net.Socket | tls.TLSSocket | null = null;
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

    const { host: dataHost, port: dataPort } = await ctrl.enterPassiveEndpoint();

    if (opts.startOffset > 0) {
      const restRes = await ctrl.command(`REST ${opts.startOffset}`);
      if (restRes.code !== 350) {
        throw new Error(`FTP server does not support REST resume (${restRes.code}).`);
      }
    }

    dataSocket = await ctrl.openDataSocket(dataHost, dataPort);

    const retrStart = await ctrl.command(`RETR ${remotePath}`);
    if (retrStart.code !== 150 && retrStart.code !== 125) {
      throw new Error(`FTP RETR failed (${retrStart.code}): ${retrStart.message}`);
    }

    const targetBytes = opts.endByte >= opts.startOffset ? opts.endByte - opts.startOffset + 1 : Infinity;
    let written = 0;

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let throttleTimer: NodeJS.Timeout | null = null;
      let outWaitingDrain = false;

      const clearTimers = () => {
        if (throttleTimer) {
          clearTimeout(throttleTimer);
          throttleTimer = null;
        }
      };

      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimers();
        if (err) {
          opts.outStream.destroy();
          reject(err);
        } else {
          resolve();
        }
      };

      const maybeResumeSocket = () => {
        if (!aborted && !settled && !outWaitingDrain && !throttleTimer) {
          dataSocket?.resume();
        }
      };

      dataSocket!.on('data', (chunk: Buffer) => {
        if (aborted || settled) return;
        const remaining = targetBytes - written;
        const slice = remaining < chunk.length ? chunk.subarray(0, remaining) : chunk;
        if (slice.length > 0) {
          written += slice.length;
          opts.onData(slice.length);
          const canContinue = opts.outStream.write(slice);
          if (!canContinue && !outWaitingDrain) {
            outWaitingDrain = true;
            dataSocket!.pause();
            opts.outStream.once('drain', () => {
              outWaitingDrain = false;
              maybeResumeSocket();
            });
          }

          const limitBps = opts.getRateLimitBps();
          if (limitBps > 0 && !throttleTimer) {
            const delayMs = Math.min(250, Math.round((slice.length / limitBps) * 1000));
            if (delayMs >= 8) {
              dataSocket!.pause();
              throttleTimer = setTimeout(() => {
                throttleTimer = null;
                maybeResumeSocket();
              }, delayMs);
            }
          }
        }

        if (written >= targetBytes) {
          clearTimers();
          dataSocket!.destroy();
          opts.outStream.end(() => finish());
        }
      });

      dataSocket!.on('end', () => {
        clearTimers();
        if (settled) return;
        if (aborted || !Number.isFinite(targetBytes) || written >= targetBytes) {
          opts.outStream.end(() => finish());
        } else {
          finish(new Error(`FTP stream ended prematurely (${written}/${targetBytes} bytes received).`));
        }
      });

      dataSocket!.on('close', () => {
        clearTimers();
        if (settled) return;
        if (aborted || !Number.isFinite(targetBytes) || written >= targetBytes) {
          opts.outStream.end(() => finish());
        } else {
          finish(new Error(`FTP data connection closed prematurely (${written}/${targetBytes} bytes received).`));
        }
      });

      dataSocket!.on('timeout', () => {
        if (aborted || written >= targetBytes) {
          opts.outStream.end(() => finish());
        } else {
          finish(new Error('FTP data stream timed out.'));
        }
      });

      dataSocket!.on('error', (err) => {
        if (aborted || (Number.isFinite(targetBytes) && written >= targetBytes)) {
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

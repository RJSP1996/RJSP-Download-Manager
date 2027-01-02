#!/usr/bin/env node
/**
 * RJSP Download Manager — Chrome / Edge / Brave / Firefox Native Messaging Host
 * Reads length-prefixed JSON messages from stdin and forwards intercepted browser
 * downloads (with filename, Referer, Cookie, User-Agent, MIME type, and convertFormat)
 * to the local desktop server on 127.0.0.1:37419.
 */
const http = require('node:http');

const MAX_FRAME_BYTES = 10 * 1024 * 1024;
const ALLOWED_CONVERT_FORMATS = new Set(['mp3', 'm4a', 'wav', 'flac', 'mp4', 'webm']);

function readMessage(callback) {
  let lengthBuf = Buffer.alloc(0);
  process.stdin.on('readable', () => {
    let chunk;
    while ((chunk = process.stdin.read()) !== null) {
      lengthBuf = Buffer.concat([lengthBuf, chunk]);
      while (lengthBuf.length >= 4) {
        const msgLen = lengthBuf.readUInt32LE(0);
        if (msgLen > MAX_FRAME_BYTES) {
          sendMessage({ ok: false, error: 'Message frame exceeds maximum allowed size.' });
          lengthBuf = Buffer.alloc(0);
          return;
        }
        if (lengthBuf.length < 4 + msgLen) break;
        const raw = lengthBuf.subarray(4, 4 + msgLen).toString('utf8');
        lengthBuf = lengthBuf.subarray(4 + msgLen);
        try {
          callback(JSON.parse(raw));
        } catch {
          sendMessage({ ok: false, error: 'Malformed JSON payload' });
        }
      }
    }
  });
}

function sendMessage(obj) {
  try {
    const json = Buffer.from(JSON.stringify(obj), 'utf8');
    const len = Buffer.alloc(4);
    len.writeUInt32LE(json.length, 0);
    process.stdout.write(Buffer.concat([len, json]));
  } catch {
    // Ignore closed stdout pipe when browser exits
  }
}

function sanitizeHeader(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\r\n\x00-\x1f\x7f]/g, '').trim();
}

readMessage((msg) => {
  let replied = false;
  const replyOnce = (obj) => {
    if (replied) return;
    replied = true;
    sendMessage(obj);
  };

  if (msg && msg.ping === true) {
    const pingReq = http.get(
      { hostname: '127.0.0.1', port: 37419, path: '/api/health', timeout: 2500 },
      (res) => {
        res.resume();
        res.on('error', () => replyOnce({ ok: false, reachable: false, error: 'RJSP desktop app connection failed' }));
        replyOnce({ ok: res.statusCode >= 200 && res.statusCode < 300, reachable: true, ping: true });
      },
    );
    pingReq.on('timeout', () => {
      pingReq.destroy(new Error('timeout'));
    });
    pingReq.on('error', () => replyOnce({ ok: false, reachable: false, error: 'RJSP desktop app is not running' }));
    return;
  }

  const rawUrl = typeof msg?.url === 'string' ? msg.url : '';
  let url = rawUrl.trim();
  if ((url.startsWith('"') && url.endsWith('"')) || (url.startsWith("'") && url.endsWith("'"))) {
    url = url.slice(1, -1).trim();
  }
  if (/^magnet:\/\/\??/i.test(url)) {
    url = url.replace(/^magnet:\/\/\??/i, 'magnet:?');
  }

  const isMagnet = /^magnet:\?/i.test(url) || url.includes('xt=urn:btih:');
  if (!isMagnet && !/^(https?|ftps?):\/\//i.test(url)) {
    replyOnce({ ok: false, reachable: false, error: 'Unsupported URL scheme' });
    return;
  }

  const rawConvert = typeof msg?.convertFormat === 'string' ? msg.convertFormat.trim().toLowerCase() : '';
  const convertFormat = ALLOWED_CONVERT_FORMATS.has(rawConvert) ? rawConvert : undefined;

  const payloadObj = {
    url,
    filename: typeof msg?.filename === 'string' && msg.filename.trim() ? msg.filename.trim() : undefined,
    referrer: sanitizeHeader(msg?.referrer) || undefined,
    cookie: sanitizeHeader(msg?.cookie) || undefined,
    userAgent: sanitizeHeader(msg?.userAgent) || undefined,
    mimeType: sanitizeHeader(msg?.mimeType) || undefined,
    convertFormat,
  };
  const payload = JSON.stringify(payloadObj);

  const req = http.request(
    {
      hostname: '127.0.0.1',
      port: 37419,
      path: '/api/downloads/intercept',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
      },
      timeout: 8000,
    },
    (res) => {
      let body = '';
      res.on('data', (chunk) => {
        if (body.length < 4096) body += chunk.toString('utf8');
      });
      res.on('error', () => {
        replyOnce({ ok: false, reachable: false, error: 'Connection interrupted while contacting RJSP.' });
      });
      res.on('end', () => {
        let parsed = null;
        try {
          parsed = JSON.parse(body);
        } catch {
          parsed = null;
        }
        const ok = res.statusCode >= 200 && res.statusCode < 300;
        replyOnce({
          ok,
          reachable: true,
          status: res.statusCode,
          engine: parsed && parsed.engine ? parsed.engine : isMagnet ? 'torrent' : 'direct',
          prompted: Boolean(parsed && parsed.prompted),
          error: !ok ? (parsed && parsed.error ? parsed.error : `HTTP ${res.statusCode}`) : undefined,
        });
      });
    },
  );
  req.on('timeout', () => {
    req.destroy(new Error('Request timed out'));
  });
  req.on('error', () => replyOnce({ ok: false, reachable: false, error: 'RJSP desktop app is not running' }));
  req.write(payload);
  req.end();
});

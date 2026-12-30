#!/usr/bin/env node
/**
 * RJSP Download Manager — Chrome / Edge / Brave / Firefox Native Messaging Host
 * Reads length-prefixed JSON messages from stdin and forwards valid HTTP/HTTPS/FTP/magnet
 * URLs (with optional filename & Referer header) to the local desktop server on port 37419.
 */
const http = require('node:http');

function readMessage(callback) {
  let lengthBuf = Buffer.alloc(0);
  process.stdin.on('readable', () => {
    let chunk;
    while ((chunk = process.stdin.read()) !== null) {
      lengthBuf = Buffer.concat([lengthBuf, chunk]);
      while (lengthBuf.length >= 4) {
        const msgLen = lengthBuf.readUInt32LE(0);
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
  const json = Buffer.from(JSON.stringify(obj), 'utf8');
  const len = Buffer.alloc(4);
  len.writeUInt32LE(json.length, 0);
  process.stdout.write(Buffer.concat([len, json]));
}

readMessage((msg) => {
  if (msg && msg.ping === true) {
    const pingReq = http.get(
      { hostname: '127.0.0.1', port: 37419, path: '/api/health', timeout: 2500 },
      (res) => {
        res.resume();
        sendMessage({ ok: res.statusCode >= 200 && res.statusCode < 300, ping: true });
      },
    );
    pingReq.on('error', () => sendMessage({ ok: false, error: 'RJSP desktop app is not running' }));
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
  if (!isMagnet && !/^(https?:\/\/|ftp:\/\/)/i.test(url)) {
    sendMessage({ ok: false, error: 'Unsupported URL scheme' });
    return;
  }

  const endpoint = isMagnet ? '/api/torrents/magnet' : '/api/downloads';
  const bodyObj = isMagnet
    ? { magnetUri: url }
    : {
        url,
        filename: typeof msg?.filename === 'string' && msg.filename.trim() ? msg.filename.trim() : undefined,
        customHeaders: typeof msg?.referrer === 'string' && /^https?:\/\//i.test(msg.referrer)
          ? { Referer: msg.referrer.trim() }
          : undefined,
      };
  const payload = JSON.stringify(bodyObj);

  const req = http.request(
    {
      hostname: '127.0.0.1',
      port: 37419,
      path: endpoint,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
      },
      timeout: 5000,
    },
    (res) => {
      res.resume();
      sendMessage({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode });
    },
  );
  req.on('error', () => sendMessage({ ok: false, error: 'RJSP desktop app is not running' }));
  req.write(payload);
  req.end();
});

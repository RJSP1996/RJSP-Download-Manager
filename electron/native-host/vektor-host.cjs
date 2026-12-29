#!/usr/bin/env node
/**
 * Vektor Download Manager — Chrome / Edge / Firefox Native Messaging Host
 * Reads length-prefixed JSON messages from stdin and forwards valid HTTP/HTTPS/magnet
 * URLs to the local Vektor desktop server on port 37419.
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
  const url = typeof msg?.url === 'string' ? msg.url.trim() : '';
  if (!/^(https?:\/\/|magnet:\?)/i.test(url)) {
    sendMessage({ ok: false, error: 'Unsupported URL scheme' });
    return;
  }

  const endpoint = url.toLowerCase().startsWith('magnet:?') ? '/api/torrents/magnet' : '/api/downloads';
  const payload = JSON.stringify(endpoint.includes('torrents') ? { magnetUri: url } : { url });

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
  req.on('error', () => sendMessage({ ok: false, error: 'Vektor desktop app is not running' }));
  req.write(payload);
  req.end();
});

import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import vm from 'node:vm';
import ffmpegStatic from 'ffmpeg-static';
import { Innertube, Platform, type Types } from 'youtubei.js';
import type { YouTubeFormat } from '../src/shared/types';
import { ensureMediaExtension, extractYouTubeVideoId, sanitizeFilename } from '../src/shared/utils';
import { validateExternalHttpUrl } from './security';

type VideoInfo = Awaited<ReturnType<Innertube['getBasicInfo']>>;
type Format = Awaited<ReturnType<Innertube['getStreamingData']>>;

const execFileAsync = promisify(execFile);

export interface YouTubeProbeInfo {
  videoId: string;
  title: string;
  author: string;
  durationSeconds: number;
  thumbnailUrl: string | null;
  availableQualities: string[];
  estimatedBytes: number;
  filename: string;
  mimeType: string;
  playable: boolean;
  playabilityError?: string;
}

export interface YouTubeDownloadOptions {
  url: string;
  format: YouTubeFormat;
  quality?: string | null;
  cookie?: string | null;
  tmpDir: string;
  outputPartPath: string;
  signal: AbortSignal;
  getRateLimitBps: () => number;
  onMetadata?: (meta: { title: string; author: string; durationSeconds: number; estimatedBytes: number; filename: string }) => void;
  onProgress: (info: { downloadedBytes: number; totalBytes: number; speedBps: number; etaSeconds: number | null }) => void;
}

let evalConfigured = false;
let cachedYtDlpPath: string | null | undefined = undefined;

function configureYoutubeJsEval(): void {
  if (evalConfigured) return;
  evalConfigured = true;
  Platform.shim.eval = async (data: Types.BuildScriptResult, _env: Record<string, Types.VMPrimative>) => {
    const wrapped = `(function() {\n${data.output}\n})()`;
    const sandbox = Object.create(null) as Record<string, unknown>;
    return vm.runInNewContext(wrapped, sandbox, { timeout: 5000 });
  };
}

export function resolveFfmpegBinary(): string {
  const envPath = process.env.FFMPEG_PATH?.trim();
  if (envPath && fs.existsSync(envPath)) {
    return envPath;
  }
  if (typeof ffmpegStatic === 'string' && ffmpegStatic.length > 0) {
    const candidate = ffmpegStatic.replace('app.asar', 'app.asar.unpacked');
    if (fs.existsSync(candidate)) {
      return candidate;
    }
    if (fs.existsSync(ffmpegStatic)) {
      return ffmpegStatic;
    }
  }
  return process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
}

async function resolveYtDlpBinary(): Promise<string | null> {
  if (cachedYtDlpPath !== undefined) return cachedYtDlpPath;
  const cmd = process.platform === 'win32' ? 'where' : 'which';
  const binaryName = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
  try {
    const { stdout } = await execFileAsync(cmd, [binaryName], { timeout: 3000 });
    const first = stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    cachedYtDlpPath = first || null;
  } catch {
    cachedYtDlpPath = null;
  }
  return cachedYtDlpPath;
}

async function fetchOembedMeta(videoId: string): Promise<{
  title: string;
  author: string;
  thumbnailUrl: string | null;
} | null> {
  const canonical = `https://www.youtube.com/watch?v=${videoId}`;
  const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(canonical)}&format=json`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);
  try {
    const res = await fetch(oembedUrl, {
      signal: controller.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) RJSPDownloadManager/1.10' },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      title?: string;
      author_name?: string;
      thumbnail_url?: string;
    };
    if (!data?.title) return null;
    return {
      title: data.title.trim(),
      author: (data.author_name ?? '').trim(),
      thumbnailUrl: data.thumbnail_url ?? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

type InnertubeClientName = 'ANDROID_VR' | 'IOS' | 'ANDROID' | 'TV' | 'MWEB' | 'WEB';

const CLIENT_ORDER: InnertubeClientName[] = ['ANDROID_VR', 'IOS', 'ANDROID', 'TV', 'MWEB', 'WEB'];

async function createInnertubeClient(cookie?: string | null): Promise<Innertube> {
  configureYoutubeJsEval();
  return Innertube.create({
    retrieve_player: true,
    generate_session_locally: true,
    ...(cookie?.trim() ? { cookie: cookie.trim() } : {}),
  });
}

async function resolvePlayableInfo(
  yt: Innertube,
  videoId: string,
): Promise<{ info: VideoInfo | null; lastReason: string | null }> {
  let fallbackInfo: VideoInfo | null = null;
  let lastReason: string | null = null;

  for (const client of CLIENT_ORDER) {
    try {
      const info = await yt.getBasicInfo(videoId, { client });
      if (!fallbackInfo && (info.basic_info?.title || info.playability_status)) {
        fallbackInfo = info;
      }
      const status = info.playability_status?.status;
      const reason = info.playability_status?.reason;
      const hasFormats =
        (info.streaming_data?.formats?.length ?? 0) > 0 ||
        (info.streaming_data?.adaptive_formats?.length ?? 0) > 0;
      if (hasFormats && (!status || status === 'OK')) {
        return { info, lastReason: null };
      }
      if (reason) lastReason = `${status || 'ERROR'}: ${reason}`;
      else if (status && status !== 'OK') lastReason = status;
    } catch (err) {
      lastReason = err instanceof Error ? err.message : String(err);
    }
  }

  return { info: fallbackInfo, lastReason };
}

function parseTargetHeight(quality: string | null | undefined): number {
  if (!quality) return 9999;
  const match = quality.match(/(\d{3,4})p/i);
  if (match) return Number(match[1]);
  return 9999;
}

function parseAudioBitrateKbps(quality: string | null | undefined): number {
  if (!quality) return 320;
  const match = quality.match(/(\d{2,3})\s*kbps/i);
  if (match) {
    const num = Number(match[1]);
    if (num >= 64 && num <= 320) return num;
  }
  return 320;
}

function collectAvailableQualities(info: VideoInfo | null, format: YouTubeFormat): string[] {
  if (format === 'mp3') {
    return ['320kbps', '192kbps', '128kbps'];
  }
  const heights = new Set<number>();
  const all = [
    ...(info?.streaming_data?.formats ?? []),
    ...(info?.streaming_data?.adaptive_formats ?? []),
  ];
  for (const f of all) {
    if (f.has_video && typeof f.height === 'number' && f.height >= 144) {
      heights.add(f.height);
    }
  }
  if (heights.size === 0) {
    return ['best', '1080p', '720p', '480p', '360p'];
  }
  const sorted = Array.from(heights)
    .sort((a, b) => b - a)
    .map((h) => `${h}p`);
  return ['best', ...sorted];
}

function pickBestAudioFormat(formats: Format[]): Format | null {
  const audioOnly = formats.filter((f) => f.has_audio && !f.has_video && (f.url || f.signature_cipher || f.cipher));
  if (audioOnly.length === 0) return null;
  // Prefer mp4a/AAC first for fastest remux/transcode, then highest bitrate
  audioOnly.sort((a, b) => {
    const aMp4 = a.mime_type.includes('audio/mp4') ? 1 : 0;
    const bMp4 = b.mime_type.includes('audio/mp4') ? 1 : 0;
    if (aMp4 !== bMp4) return bMp4 - aMp4;
    return (b.bitrate || 0) - (a.bitrate || 0);
  });
  return audioOnly[0] ?? null;
}

function pickBestVideoFormat(formats: Format[], maxHeight: number): Format | null {
  const videoOnly = formats.filter((f) => f.has_video && !f.has_audio && (f.url || f.signature_cipher || f.cipher));
  if (videoOnly.length === 0) return null;

  const withinCap = videoOnly.filter((f) => (f.height ?? 0) <= maxHeight);
  const pool = withinCap.length > 0 ? withinCap : videoOnly;

  // Prefer highest resolution within cap, prioritizing H.264 (avc1) mp4 so FFmpeg can stream-copy cleanly
  pool.sort((a, b) => {
    const hDiff = (b.height ?? 0) - (a.height ?? 0);
    if (hDiff !== 0) return hDiff;
    const aAvc = a.mime_type.includes('avc1') || a.mime_type.includes('video/mp4') ? 1 : 0;
    const bAvc = b.mime_type.includes('avc1') || b.mime_type.includes('video/mp4') ? 1 : 0;
    if (aAvc !== bAvc) return bAvc - aAvc;
    return (b.bitrate || 0) - (a.bitrate || 0);
  });

  return pool[0] ?? null;
}

function pickBestMuxedFormat(formats: Format[], maxHeight: number): Format | null {
  const muxed = formats.filter((f) => f.has_video && f.has_audio && (f.url || f.signature_cipher || f.cipher));
  if (muxed.length === 0) return null;
  const withinCap = muxed.filter((f) => (f.height ?? 0) <= maxHeight);
  const pool = withinCap.length > 0 ? withinCap : muxed;
  pool.sort((a, b) => {
    const hDiff = (b.height ?? 0) - (a.height ?? 0);
    if (hDiff !== 0) return hDiff;
    const aMp4 = a.mime_type.includes('video/mp4') ? 1 : 0;
    const bMp4 = b.mime_type.includes('video/mp4') ? 1 : 0;
    if (aMp4 !== bMp4) return bMp4 - aMp4;
    return (b.bitrate || 0) - (a.bitrate || 0);
  });
  return pool[0] ?? null;
}

function estimateStreamBytes(format: Format | null, durationSeconds: number): number {
  if (!format) return 0;
  if (typeof format.content_length === 'number' && format.content_length > 0) {
    return format.content_length;
  }
  if (format.bitrate > 0 && durationSeconds > 0) {
    return Math.round((format.bitrate / 8) * durationSeconds);
  }
  return 0;
}

export async function probeYouTubeVideo(
  rawUrl: string,
  format: YouTubeFormat = 'mp4',
  cookie?: string | null,
): Promise<YouTubeProbeInfo> {
  const videoId = extractYouTubeVideoId(rawUrl);
  if (!videoId) {
    throw new Error('Invalid YouTube video URL.');
  }

  const [oembed, ytResult] = await Promise.all([
    fetchOembedMeta(videoId),
    (async () => {
      try {
        const yt = await createInnertubeClient(cookie);
        return await resolvePlayableInfo(yt, videoId);
      } catch (err) {
        return { info: null, lastReason: err instanceof Error ? err.message : String(err) };
      }
    })(),
  ]);

  const info = ytResult.info;
  const title = (info?.basic_info?.title || oembed?.title || `YouTube Video ${videoId}`).trim();
  const author = (info?.basic_info?.author || oembed?.author || 'YouTube').trim();
  const durationSeconds = Number(info?.basic_info?.duration ?? 0) || 0;
  const thumbnailUrl =
    info?.basic_info?.thumbnail?.[0]?.url ||
    oembed?.thumbnailUrl ||
    `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;

  const allAdaptive = info?.streaming_data?.adaptive_formats ?? [];
  const allMuxed = info?.streaming_data?.formats ?? [];
  const playable = allAdaptive.length > 0 || allMuxed.length > 0;

  let estimatedBytes = 0;
  if (playable) {
    if (format === 'mp3') {
      estimatedBytes = durationSeconds > 0 ? Math.round((320_000 / 8) * durationSeconds) : estimateStreamBytes(pickBestAudioFormat(allAdaptive), durationSeconds);
    } else {
      const vid = pickBestVideoFormat(allAdaptive, 9999);
      const aud = pickBestAudioFormat(allAdaptive);
      if (vid && aud) {
        estimatedBytes = estimateStreamBytes(vid, durationSeconds) + estimateStreamBytes(aud, durationSeconds);
      } else {
        estimatedBytes = estimateStreamBytes(pickBestMuxedFormat(allMuxed, 9999), durationSeconds);
      }
    }
  }

  const filename = ensureMediaExtension(sanitizeFilename(title, `youtube-${videoId}.${format}`), format);

  return {
    videoId,
    title,
    author,
    durationSeconds,
    thumbnailUrl,
    availableQualities: collectAvailableQualities(info, format),
    estimatedBytes,
    filename,
    mimeType: format === 'mp3' ? 'audio/mpeg' : 'video/mp4',
    playable,
    playabilityError: !playable ? (ytResult.lastReason ?? undefined) : undefined,
  };
}

async function downloadStreamToFile(params: {
  streamUrl: string;
  destPath: string;
  signal: AbortSignal;
  cookie?: string | null;
  getRateLimitBps: () => number;
  onChunk: (bytes: number, contentLength: number) => void;
}): Promise<number> {
  const checkedUrl = await validateExternalHttpUrl(params.streamUrl);
  const headers: Record<string, string> = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    Accept: '*/*',
    'Accept-Encoding': 'identity',
  };
  if (params.cookie?.trim()) {
    headers.Cookie = params.cookie.trim();
  }

  const res = await fetch(checkedUrl.toString(), {
    signal: params.signal,
    headers,
  });

  if (!res.ok || !res.body) {
    throw new Error(`YouTube media CDN returned HTTP ${res.status}.`);
  }

  const contentLength = Number(res.headers.get('content-length') || '0') || 0;
  const out = fs.createWriteStream(params.destPath);
  const reader = res.body.getReader();
  let written = 0;

  try {
    while (true) {
      if (params.signal.aborted) {
        throw new Error('Download aborted.');
      }
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        const started = Date.now();
        const buf = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
        if (!out.write(buf)) {
          await new Promise<void>((resolve, reject) => {
            out.once('drain', resolve);
            out.once('error', reject);
          });
        }
        written += buf.length;
        params.onChunk(buf.length, contentLength);

        const capBps = params.getRateLimitBps();
        if (capBps > 0) {
          const targetMs = (buf.length / capBps) * 1000;
          const elapsed = Date.now() - started;
          if (targetMs > elapsed + 4) {
            await new Promise((r) => setTimeout(r, Math.min(250, targetMs - elapsed)));
          }
        }
      }
    }
    await new Promise<void>((resolve, reject) => {
      out.end(() => resolve());
      out.on('error', reject);
    });
    return written;
  } catch (err) {
    out.destroy();
    await reader.cancel().catch(() => {});
    throw err;
  }
}

async function runFfmpegCommand(args: string[], signal: AbortSignal): Promise<void> {
  const ffmpegBin = resolveFfmpegBinary();
  await new Promise<void>((resolve, reject) => {
    let child: ChildProcess | null = null;
    try {
      child = spawn(ffmpegBin, args, {
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      reject(new Error(`Failed to launch FFmpeg (${ffmpegBin}): ${err instanceof Error ? err.message : String(err)}`));
      return;
    }

    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-4000);
    });

    const onAbort = () => {
      if (child && !child.killed) {
        child.kill('SIGKILL');
      }
    };
    signal.addEventListener('abort', onAbort, { once: true });

    child.on('error', (err) => {
      signal.removeEventListener('abort', onAbort);
      reject(new Error(`FFmpeg error: ${err.message}`));
    });

    child.on('close', (code) => {
      signal.removeEventListener('abort', onAbort);
      if (signal.aborted) {
        reject(new Error('YouTube processing aborted.'));
        return;
      }
      if (code === 0) {
        resolve();
      } else {
        const tail = stderr.trim().split(/\r?\n/).slice(-3).join(' | ');
        reject(new Error(`FFmpeg exited with code ${code}${tail ? `: ${tail}` : ''}`));
      }
    });
  });
}

async function runYtDlpFallback(options: YouTubeDownloadOptions, videoId: string): Promise<void> {
  const ytDlpBin = await resolveYtDlpBinary();
  if (!ytDlpBin) {
    throw new Error('yt-dlp is not installed.');
  }
  const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;
  const ffmpegBin = resolveFfmpegBinary();
  const baseTemplate = path.join(options.tmpDir, 'ytdlp_media.%(ext)s');
  const bitrateKbps = parseAudioBitrateKbps(options.quality);
  const maxHeight = parseTargetHeight(options.quality);

  const args: string[] = [
    '--no-playlist',
    '--newline',
    '--ffmpeg-location',
    ffmpegBin,
    '-o',
    baseTemplate,
  ];

  if (options.format === 'mp3') {
    args.push('-x', '--audio-format', 'mp3', '--audio-quality', `${bitrateKbps}K`, '--embed-metadata');
  } else {
    const formatExpr =
      maxHeight < 9999
        ? `bestvideo[ext=mp4][height<=${maxHeight}]+bestaudio[ext=m4a]/bestvideo[height<=${maxHeight}]+bestaudio/best[height<=${maxHeight}]/best`
        : 'bestvideo[ext=mp4]+bestaudio[ext=m4a]/bestvideo+bestaudio/best';
    args.push('-f', formatExpr, '--merge-output-format', 'mp4');
  }

  args.push(canonicalUrl);

  await new Promise<void>((resolve, reject) => {
    const child = spawn(ytDlpBin, args, {
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stderr = '';
    let lastReport = Date.now();
    let totalBytes = 0;

    const parseLine = (line: string) => {
      const m = line.match(/\[download\]\s+(\d+(?:\.\d+)?)%\s+of\s+~?\s*([\d.]+)(KiB|MiB|GiB|B)/i);
      if (m) {
        const pct = Number(m[1]);
        const num = Number(m[2]);
        const unit = m[3].toLowerCase();
        const mult = unit === 'gib' ? 1024 ** 3 : unit === 'mib' ? 1024 ** 2 : unit === 'kib' ? 1024 : 1;
        totalBytes = Math.round(num * mult);
        const downloadedBytes = Math.round((pct / 100) * totalBytes);
        const speedMatch = line.match(/at\s+([\d.]+)(KiB|MiB|GiB|B)\/s/i);
        let speedBps = 0;
        if (speedMatch) {
          const sNum = Number(speedMatch[1]);
          const sUnit = speedMatch[2].toLowerCase();
          const sMult = sUnit === 'gib' ? 1024 ** 3 : sUnit === 'mib' ? 1024 ** 2 : sUnit === 'kib' ? 1024 : 1;
          speedBps = Math.round(sNum * sMult);
        }
        const now = Date.now();
        if (now - lastReport >= 300) {
          lastReport = now;
          const remaining = Math.max(0, totalBytes - downloadedBytes);
          options.onProgress({
            downloadedBytes,
            totalBytes,
            speedBps,
            etaSeconds: speedBps > 0 ? Math.ceil(remaining / speedBps) : null,
          });
        }
      }
    };

    child.stdout?.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString('utf8').split(/\r?\n/)) parseLine(line);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-3000);
    });

    const onAbort = () => {
      if (!child.killed) child.kill('SIGKILL');
    };
    options.signal.addEventListener('abort', onAbort, { once: true });

    child.on('error', (err) => {
      options.signal.removeEventListener('abort', onAbort);
      reject(err);
    });
    child.on('close', (code) => {
      options.signal.removeEventListener('abort', onAbort);
      if (options.signal.aborted) {
        reject(new Error('YouTube download aborted.'));
        return;
      }
      if (code !== 0) {
        reject(new Error(`yt-dlp exited with code ${code}: ${stderr.trim().slice(-240)}`));
        return;
      }
      const produced = fs.readdirSync(options.tmpDir).find((f) => f.startsWith('ytdlp_media.') && f.endsWith(`.${options.format}`));
      if (!produced) {
        reject(new Error(`Expected .${options.format} output was not created.`));
        return;
      }
      fs.renameSync(path.join(options.tmpDir, produced), options.outputPartPath);
      resolve();
    });
  });
}

export async function downloadYouTubeMedia(options: YouTubeDownloadOptions): Promise<{
  filename: string;
  title: string;
  author: string;
  mimeType: string;
  totalBytes: number;
}> {
  const videoId = extractYouTubeVideoId(options.url);
  if (!videoId) {
    throw new Error('Invalid YouTube video URL.');
  }

  fs.mkdirSync(options.tmpDir, { recursive: true });

  const oembed = await fetchOembedMeta(videoId);
  const yt = await createInnertubeClient(options.cookie);
  const { info, lastReason } = await resolvePlayableInfo(yt, videoId);

  const title = (info?.basic_info?.title || oembed?.title || `YouTube Video ${videoId}`).trim();
  const author = (info?.basic_info?.author || oembed?.author || 'YouTube').trim();
  const durationSeconds = Number(info?.basic_info?.duration ?? 0) || 0;
  const filename = ensureMediaExtension(sanitizeFilename(title, `youtube-${videoId}.${options.format}`), options.format);
  const mimeType = options.format === 'mp3' ? 'audio/mpeg' : 'video/mp4';

  const adaptive = info?.streaming_data?.adaptive_formats ?? [];
  const muxed = info?.streaming_data?.formats ?? [];

  if (adaptive.length === 0 && muxed.length === 0) {
    const ytDlpBin = await resolveYtDlpBinary();
    if (ytDlpBin) {
      options.onMetadata?.({ title, author, durationSeconds, estimatedBytes: 0, filename });
      await runYtDlpFallback(options, videoId);
      const stat = fs.statSync(options.outputPartPath);
      return { filename, title, author, mimeType, totalBytes: stat.size };
    }

    const detail = lastReason || 'YouTube did not return playable media streams.';
    const cloudHint = /LOGIN_REQUIRED|bot|Sign in/i.test(detail)
      ? ' Run inside the Windows Desktop app or save a youtube.com Cookie preset in Settings → Downloads.'
      : '';
    throw new Error(`${detail}.${cloudHint}`);
  }

  const maxHeight = parseTargetHeight(options.quality);
  const audioBitrateKbps = parseAudioBitrateKbps(options.quality);

  let downloadedTotal = 0;
  let lastReportTs = Date.now();
  let bytesWindow = 0;
  let smoothedBps = 0;

  const trackProgress = (delta: number, expectedTotal: number) => {
    downloadedTotal += delta;
    bytesWindow += delta;
    const now = Date.now();
    if (now - lastReportTs >= 320) {
      const dt = Math.max(0.1, (now - lastReportTs) / 1000);
      const inst = bytesWindow / dt;
      smoothedBps = smoothedBps === 0 ? inst : smoothedBps * 0.65 + inst * 0.35;
      bytesWindow = 0;
      lastReportTs = now;
      const total = Math.max(expectedTotal, downloadedTotal);
      const remaining = Math.max(0, total - downloadedTotal);
      options.onProgress({
        downloadedBytes: downloadedTotal,
        totalBytes: total,
        speedBps: Math.round(smoothedBps),
        etaSeconds: smoothedBps > 0 ? Math.ceil(remaining / smoothedBps) : null,
      });
    }
  };

  if (options.format === 'mp3') {
    const audioFmt = pickBestAudioFormat(adaptive) ?? pickBestMuxedFormat(muxed, 720);
    if (!audioFmt) {
      throw new Error('No playable audio stream found for this YouTube video.');
    }
    const streamUrl = await audioFmt.decipher(yt.session.player);
    if (!streamUrl) {
      throw new Error('Failed to decipher YouTube audio stream URL.');
    }

    const audioEst = estimateStreamBytes(audioFmt, durationSeconds);
    options.onMetadata?.({ title, author, durationSeconds, estimatedBytes: audioEst, filename });

    const rawAudioPath = path.join(options.tmpDir, 'yt_audio.src');
    let knownTotal = audioEst;
    try {
      const got = await downloadStreamToFile({
        streamUrl,
        destPath: rawAudioPath,
        signal: options.signal,
        cookie: options.cookie,
        getRateLimitBps: options.getRateLimitBps,
        onChunk: (len, contentLen) => {
          if (contentLen > 0) knownTotal = contentLen;
          trackProgress(len, knownTotal);
        },
      });

      options.onProgress({
        downloadedBytes: got,
        totalBytes: got,
        speedBps: 0,
        etaSeconds: 1,
      });

      await runFfmpegCommand(
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          rawAudioPath,
          '-vn',
          '-acodec',
          'libmp3lame',
          '-b:a',
          `${audioBitrateKbps}k`,
          '-ar',
          '44100',
          '-id3v2_version',
          '3',
          '-metadata',
          `title=${title}`,
          '-metadata',
          `artist=${author}`,
          '-f',
          'mp3',
          options.outputPartPath,
        ],
        options.signal,
      );
    } finally {
      fs.rmSync(rawAudioPath, { force: true });
    }

    const finalStat = fs.statSync(options.outputPartPath);
    return { filename, title, author, mimeType, totalBytes: finalStat.size };
  }

  // MP4 video download (prefer high-res adaptive video + audio, fallback to muxed)
  const videoFmt = pickBestVideoFormat(adaptive, maxHeight);
  const audioFmt = pickBestAudioFormat(adaptive);
  const muxedFmt = pickBestMuxedFormat(muxed, maxHeight);

  if (videoFmt && audioFmt && (!muxedFmt || (videoFmt.height ?? 0) >= (muxedFmt.height ?? 0))) {
    const [videoUrl, audioUrl] = await Promise.all([
      videoFmt.decipher(yt.session.player),
      audioFmt.decipher(yt.session.player),
    ]);
    if (!videoUrl || !audioUrl) {
      throw new Error('Failed to decipher adaptive YouTube media streams.');
    }

    const vidEst = estimateStreamBytes(videoFmt, durationSeconds);
    const audEst = estimateStreamBytes(audioFmt, durationSeconds);
    let knownTotal = vidEst + audEst;
    options.onMetadata?.({ title, author, durationSeconds, estimatedBytes: knownTotal, filename });

    const rawVideoPath = path.join(options.tmpDir, 'yt_video.src');
    const rawAudioPath = path.join(options.tmpDir, 'yt_audio.src');

    let vidContentLen = vidEst;
    let audContentLen = audEst;
    try {
      await Promise.all([
        downloadStreamToFile({
          streamUrl: videoUrl,
          destPath: rawVideoPath,
          signal: options.signal,
          cookie: options.cookie,
          getRateLimitBps: options.getRateLimitBps,
          onChunk: (len, cLen) => {
            if (cLen > 0) vidContentLen = cLen;
            knownTotal = vidContentLen + audContentLen;
            trackProgress(len, knownTotal);
          },
        }),
        downloadStreamToFile({
          streamUrl: audioUrl,
          destPath: rawAudioPath,
          signal: options.signal,
          cookie: options.cookie,
          getRateLimitBps: options.getRateLimitBps,
          onChunk: (len, cLen) => {
            if (cLen > 0) audContentLen = cLen;
            knownTotal = vidContentLen + audContentLen;
            trackProgress(len, knownTotal);
          },
        }),
      ]);

      const isH264Mp4 = videoFmt.mime_type.includes('video/mp4') || videoFmt.mime_type.includes('avc1');
      const isAacMp4 = audioFmt.mime_type.includes('audio/mp4') || audioFmt.mime_type.includes('mp4a');

      const ffmpegArgs = [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        rawVideoPath,
        '-i',
        rawAudioPath,
        '-map',
        '0:v:0',
        '-map',
        '1:a:0',
        '-c:v',
        isH264Mp4 ? 'copy' : 'libx264',
        ...(isH264Mp4 ? [] : ['-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p']),
        '-c:a',
        isAacMp4 ? 'copy' : 'aac',
        ...(isAacMp4 ? [] : ['-b:a', '192k']),
        '-movflags',
        '+faststart',
        '-metadata',
        `title=${title}`,
        '-metadata',
        `artist=${author}`,
        '-f',
        'mp4',
        options.outputPartPath,
      ];

      await runFfmpegCommand(ffmpegArgs, options.signal);
    } finally {
      fs.rmSync(rawVideoPath, { force: true });
      fs.rmSync(rawAudioPath, { force: true });
    }

    const finalStat = fs.statSync(options.outputPartPath);
    return { filename, title, author, mimeType, totalBytes: finalStat.size };
  }

  if (!muxedFmt) {
    throw new Error('No playable MP4 video stream found for this YouTube video.');
  }

  const muxedUrl = await muxedFmt.decipher(yt.session.player);
  if (!muxedUrl) {
    throw new Error('Failed to decipher YouTube muxed MP4 stream URL.');
  }
  let knownTotal = estimateStreamBytes(muxedFmt, durationSeconds);
  options.onMetadata?.({ title, author, durationSeconds, estimatedBytes: knownTotal, filename });

  const rawMuxedPath = path.join(options.tmpDir, 'yt_muxed.src');
  try {
    await downloadStreamToFile({
      streamUrl: muxedUrl,
      destPath: rawMuxedPath,
      signal: options.signal,
      cookie: options.cookie,
      getRateLimitBps: options.getRateLimitBps,
      onChunk: (len, cLen) => {
        if (cLen > 0) knownTotal = cLen;
        trackProgress(len, knownTotal);
      },
    });
    const isMp4 = muxedFmt.mime_type.includes('video/mp4');
    await runFfmpegCommand(
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        rawMuxedPath,
        ...(isMp4 ? ['-c', 'copy'] : ['-c:v', 'libx264', '-preset', 'veryfast', '-c:a', 'aac']),
        '-movflags',
        '+faststart',
        '-metadata',
        `title=${title}`,
        '-metadata',
        `artist=${author}`,
        '-f',
        'mp4',
        options.outputPartPath,
      ],
      options.signal,
    );
  } finally {
    fs.rmSync(rawMuxedPath, { force: true });
  }

  const finalStat = fs.statSync(options.outputPartPath);
  return { filename, title, author, mimeType, totalBytes: finalStat.size };
}

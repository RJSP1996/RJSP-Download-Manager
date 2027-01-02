import { execFile, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import vm from 'node:vm';
import ffmpegStatic from 'ffmpeg-static';
import { Constants, Innertube, Platform, type Types } from 'youtubei.js';
import type { MediaConvertFormat, VideoPreset, YouTubeFormat, YouTubePlaylistInfo, YouTubePlaylistItem } from '../src/shared/types';
import {
  computeEtaSeconds,
  ensureMediaExtension,
  extractYouTubePlaylistId,
  extractYouTubeVideoId,
  isYouTubeChannelUrl,
  sanitizeFilename,
} from '../src/shared/utils';
import { validateExternalHttpUrl } from './security';

type VideoInfo = Awaited<ReturnType<Innertube['getBasicInfo']>>;
type Format = Awaited<ReturnType<Innertube['getStreamingData']>>;

const execFileAsync = promisify(execFile);

const CHUNK_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB — matches YouTube's googlevideo chunk requirement
const MAX_REDIRECTS = 5;
const MAX_CHUNK_RETRIES = 3;

const DESKTOP_CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MOBILE_SAFARI_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1';

export type InnertubeClientName =
  | 'ANDROID_VR'
  | 'VISIONOS'
  | 'TV'
  | 'IOS'
  | 'ANDROID'
  | 'WEB_EMBEDDED'
  | 'MWEB'
  | 'WEB';

const CLIENT_ORDER: InnertubeClientName[] = [
  'ANDROID_VR',
  'VISIONOS',
  'TV',
  'IOS',
  'ANDROID',
  'WEB_EMBEDDED',
  'MWEB',
  'WEB',
];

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
  subtitles?: boolean;
  subtitleLang?: string | null;
  subtitleFormat?: 'srt' | 'vtt' | null;
  subtitleDestDir?: string | null;
  subtitleStem?: string | null;
  tmpDir: string;
  outputPartPath: string;
  signal: AbortSignal;
  getRateLimitBps: () => number;
  onMetadata?: (meta: { title: string; author: string; durationSeconds: number; estimatedBytes: number; filename: string }) => void;
  onProgress: (info: {
    downloadedBytes: number;
    totalBytes: number;
    speedBps: number;
    etaSeconds: number | null;
    status?: 'downloading' | 'verifying';
    stageLabel?: string | null;
  }) => void;
}

interface HttpStatusError extends Error {
  status?: number;
}

let evalConfigured = false;
let cachedYtDlpPath: string | null | undefined = undefined;

function configureYoutubeJsEval(): void {
  if (evalConfigured) return;
  evalConfigured = true;
  Platform.shim.eval = async (data: Types.BuildScriptResult, _env: Record<string, Types.VMPrimative>) => {
    const wrapped = `(function() {\n${data.output}\n})()`;
    const sandbox = Object.create(null) as Record<string, unknown>;
    // Provide pure Web API helpers that YouTube's player script may reference without exposing Node APIs
    sandbox.URL = URL;
    sandbox.URLSearchParams = URLSearchParams;
    sandbox.TextEncoder = TextEncoder;
    sandbox.TextDecoder = TextDecoder;
    sandbox.atob = atob;
    sandbox.btoa = btoa;
    sandbox.decodeURIComponent = decodeURIComponent;
    sandbox.encodeURIComponent = encodeURIComponent;
    return vm.runInNewContext(wrapped, sandbox, { timeout: 5000 });
  };
}

function makeHttpError(status: number, message?: string): HttpStatusError {
  const err = new Error(message ?? `YouTube media CDN returned HTTP ${status}.`) as HttpStatusError;
  err.status = status;
  return err;
}

function generateCpn(): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_';
  const bytes = crypto.randomBytes(16);
  let out = '';
  for (let i = 0; i < 16; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

function isRetryableClientError(err: unknown): boolean {
  if (!(err instanceof Error)) return true;
  const status = (err as HttpStatusError).status;
  if (status === 401 || status === 403 || status === 404 || status === 410) return true;
  return /HTTP (401|403|404|410)|decipher|sabr|no playable|player script|invalid signature|nsig|status code/i.test(
    err.message,
  );
}

/**
 * Returns HTTP headers matched to the YouTube Innertube client that signed the googlevideo URL.
 * Sending a mismatched Chrome UA on an ANDROID_VR / IOS / ANDROID signed URL causes HTTP 403.
 */
export function getClientStreamHeaders(
  streamUrl: string,
  clientHint?: InnertubeClientName,
  cookie?: string | null,
  forceWebHeaders = false,
): Record<string, string> {
  if (forceWebHeaders) {
    const h: Record<string, string> = {
      'User-Agent': DESKTOP_CHROME_UA,
      Accept: '*/*',
      'Accept-Encoding': 'identity',
      'Accept-Language': 'en-US,en;q=0.9',
      Origin: 'https://www.youtube.com',
      Referer: 'https://www.youtube.com/',
    };
    if (cookie?.trim()) h.Cookie = cookie.trim();
    return h;
  }

  let cParam = '';
  try {
    cParam = (new URL(streamUrl).searchParams.get('c') || '').toUpperCase();
  } catch {
    // Ignore parse error and fall back to clientHint
  }

  let userAgent = DESKTOP_CHROME_UA;
  let origin: string | null = null;
  let referer: string | null = null;

  const key = cParam || clientHint || '';
  if (key === 'ANDROID_VR') {
    userAgent = Constants.CLIENTS.ANDROID_VR.USER_AGENT || DESKTOP_CHROME_UA;
  } else if (key === 'IOS' || key === 'iOS') {
    userAgent = Constants.CLIENTS.IOS.USER_AGENT || MOBILE_SAFARI_UA;
  } else if (key === 'ANDROID') {
    userAgent = Constants.CLIENTS.ANDROID.USER_AGENT || DESKTOP_CHROME_UA;
  } else if (key === 'VISIONOS') {
    userAgent = Constants.CLIENTS.VISIONOS.USER_AGENT || DESKTOP_CHROME_UA;
  } else if (key === 'TVHTML5' || key === 'TV') {
    userAgent = Constants.CLIENTS.TV.USER_AGENT || DESKTOP_CHROME_UA;
    origin = 'https://www.youtube.com';
    referer = 'https://www.youtube.com/tv';
  } else if (key === 'MWEB') {
    userAgent = MOBILE_SAFARI_UA;
    origin = 'https://m.youtube.com';
    referer = 'https://m.youtube.com/';
  } else if (key === 'WEB_EMBEDDED_PLAYER' || key === 'WEB_EMBEDDED' || key === 'WEB') {
    userAgent = DESKTOP_CHROME_UA;
    origin = 'https://www.youtube.com';
    referer = 'https://www.youtube.com/';
  }

  const headers: Record<string, string> = {
    'User-Agent': userAgent,
    Accept: '*/*',
    'Accept-Encoding': 'identity',
  };
  if (origin) headers.Origin = origin;
  if (referer) headers.Referer = referer;
  if (cookie?.trim() && (key === 'WEB' || key === 'MWEB' || key === 'TVHTML5' || key === 'TV' || key === 'WEB_EMBEDDED_PLAYER')) {
    headers.Cookie = cookie.trim();
  }
  return headers;
}

/**
 * Builds a googlevideo chunk URL using YouTube's `range` query parameter and `cpn` playback nonce.
 */
export function buildChunkedStreamUrl(
  baseUrl: string,
  startByte: number,
  endByte: number | null,
  cpn: string,
  includeRangeParam: boolean,
): string {
  const parsed = new URL(baseUrl);
  if (cpn && !parsed.searchParams.has('cpn')) {
    parsed.searchParams.set('cpn', cpn);
  }
  if (includeRangeParam) {
    parsed.searchParams.set('range', endByte !== null ? `${startByte}-${endByte}` : `${startByte}-`);
  } else {
    parsed.searchParams.delete('range');
  }
  return parsed.toString();
}

export function isDownloadableFormat(format: Format): boolean {
  if (!format) return false;
  if (format.is_type_otf) return false;
  if (Array.isArray(format.drm_families) && format.drm_families.length > 0) return false;
  if (!format.url && !format.signature_cipher && !format.cipher) return false;
  return true;
}

function isSabrOnlyUrl(url: string): boolean {
  try {
    return new URL(url).searchParams.get('sabr') === '1';
  } catch {
    return false;
  }
}

let cachedFfmpegPath: string | null | undefined = undefined;

export function getFfmpegSearchCandidates(): string[] {
  const exeName = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  const candidates: string[] = [];
  const add = (p: string | undefined | null) => {
    const trimmed = p?.trim();
    if (trimmed && !candidates.includes(trimmed)) candidates.push(trimmed);
  };

  add(process.env.FFMPEG_PATH);
  add(process.env.FFMPEG_BIN);

  const resPaths = [
    process.env.RJSP_RESOURCES_PATH,
    (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath,
    path.join(path.dirname(process.execPath), 'resources'),
  ];
  for (const res of resPaths) {
    if (!res) continue;
    add(path.join(res, 'ffmpeg', exeName));
    add(path.join(res, 'bin', exeName));
    add(path.join(res, 'app', 'node_modules', 'ffmpeg-static', exeName));
    add(path.join(res, 'app.asar.unpacked', 'node_modules', 'ffmpeg-static', exeName));
  }

  add(path.join(path.dirname(process.execPath), exeName));
  add(path.join(process.cwd(), 'resources', 'ffmpeg', exeName));
  add(path.join(process.cwd(), 'tools', exeName));
  add(path.join(process.cwd(), 'node_modules', 'ffmpeg-static', exeName));

  if (typeof ffmpegStatic === 'string' && ffmpegStatic.length > 0) {
    add(ffmpegStatic.replace('app.asar', 'app.asar.unpacked'));
    add(ffmpegStatic);
  }

  if (process.platform === 'win32') {
    if (process.env.LOCALAPPDATA) {
      add(path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'ffmpeg.exe'));
      add(path.join(process.env.LOCALAPPDATA, 'Programs', 'ffmpeg', 'bin', 'ffmpeg.exe'));
    }
    if (process.env.ProgramFiles) {
      add(path.join(process.env.ProgramFiles, 'ffmpeg', 'bin', 'ffmpeg.exe'));
    }
    if (process.env.ChocolateyInstall) {
      add(path.join(process.env.ChocolateyInstall, 'bin', 'ffmpeg.exe'));
    }
    if (process.env.USERPROFILE) {
      add(path.join(process.env.USERPROFILE, 'scoop', 'shims', 'ffmpeg.exe'));
    }
    add('C:\\ffmpeg\\bin\\ffmpeg.exe');
  }

  return candidates;
}

export function resolveFfmpegBinary(): string {
  for (const candidate of getFfmpegSearchCandidates()) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // Skip unreadable path
    }
  }
  if (cachedFfmpegPath && fs.existsSync(cachedFfmpegPath)) {
    return cachedFfmpegPath;
  }
  return process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
}

async function findExistingFfmpegBinary(): Promise<string | null> {
  for (const candidate of getFfmpegSearchCandidates()) {
    try {
      if (fs.existsSync(candidate)) {
        cachedFfmpegPath = candidate;
        return candidate;
      }
    } catch {
      // Skip unreadable path
    }
  }
  if (cachedFfmpegPath !== undefined) {
    if (cachedFfmpegPath && fs.existsSync(cachedFfmpegPath)) return cachedFfmpegPath;
  }
  const cmd = process.platform === 'win32' ? 'where' : 'which';
  const binaryName = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
  try {
    const { stdout } = await execFileAsync(cmd, [binaryName], { timeout: 3000 });
    const first = stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    cachedFfmpegPath = first && fs.existsSync(first) ? first : null;
  } catch {
    cachedFfmpegPath = null;
  }
  return cachedFfmpegPath;
}

async function resolveYtDlpBinary(): Promise<string | null> {
  if (cachedYtDlpPath !== undefined) return cachedYtDlpPath;
  const binaryName = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';

  // Check well-known bundled/user install locations first
  const candidates: string[] = [];
  if (process.env.YTDLP_PATH?.trim()) candidates.push(process.env.YTDLP_PATH.trim());
  candidates.push(path.join(process.cwd(), 'tools', binaryName));
  candidates.push(path.join(path.dirname(process.execPath), binaryName));
  candidates.push(path.join(path.dirname(process.execPath), 'resources', binaryName));
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    candidates.push(path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'yt-dlp.exe'));
    candidates.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'yt-dlp', 'yt-dlp.exe'));
  }
  for (const c of candidates) {
    if (c && fs.existsSync(c)) {
      cachedYtDlpPath = c;
      return c;
    }
  }

  const cmd = process.platform === 'win32' ? 'where' : 'which';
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
      headers: { 'User-Agent': DESKTOP_CHROME_UA },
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
): Promise<{ info: VideoInfo | null; client: InnertubeClientName | null; lastReason: string | null }> {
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
        (info.streaming_data?.formats ?? []).some(isDownloadableFormat) ||
        (info.streaming_data?.adaptive_formats ?? []).some(isDownloadableFormat);
      if (hasFormats && (!status || status === 'OK')) {
        return { info, client, lastReason: null };
      }
      if (reason) lastReason = `${status || 'ERROR'}: ${reason}`;
      else if (status && status !== 'OK') lastReason = status;
    } catch (err) {
      lastReason = err instanceof Error ? err.message : String(err);
    }
  }

  return { info: fallbackInfo, client: null, lastReason };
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
    if (isDownloadableFormat(f) && f.has_video && typeof f.height === 'number' && f.height >= 144) {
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

function sortAudioCandidates(formats: Format[]): Format[] {
  const audioOnly = formats.filter((f) => f.has_audio && !f.has_video && isDownloadableFormat(f));
  audioOnly.sort((a, b) => {
    const aMp4 = a.mime_type.includes('audio/mp4') ? 1 : 0;
    const bMp4 = b.mime_type.includes('audio/mp4') ? 1 : 0;
    if (aMp4 !== bMp4) return bMp4 - aMp4;
    // Prefer original/non-dubbed tracks when available
    const aOrig = a.is_original !== false ? 1 : 0;
    const bOrig = b.is_original !== false ? 1 : 0;
    if (aOrig !== bOrig) return bOrig - aOrig;
    return (b.bitrate || 0) - (a.bitrate || 0);
  });
  return audioOnly;
}

function sortVideoCandidates(formats: Format[], maxHeight: number): Format[] {
  const videoOnly = formats.filter((f) => f.has_video && !f.has_audio && isDownloadableFormat(f));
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

  return pool;
}

function sortMuxedCandidates(formats: Format[], maxHeight: number): Format[] {
  const muxed = formats.filter((f) => f.has_video && f.has_audio && isDownloadableFormat(f));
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
  return pool;
}

/**
 * Picks the smallest muxed video+audio format when falling back for MP3 audio extraction,
 * avoiding downloading hundreds of MB of unused 720p+ video frames.
 */
export function sortMuxedForAudio(formats: Format[]): Format[] {
  const muxed = formats.filter((f) => f.has_video && f.has_audio && isDownloadableFormat(f));
  muxed.sort((a, b) => {
    const aBytes = typeof a.content_length === 'number' && a.content_length > 0 ? a.content_length : 0;
    const bBytes = typeof b.content_length === 'number' && b.content_length > 0 ? b.content_length : 0;
    if (aBytes > 0 && bBytes > 0 && aBytes !== bBytes) return aBytes - bBytes;
    const hDiff = (a.height ?? 9999) - (b.height ?? 9999);
    if (hDiff !== 0) return hDiff;
    return (a.bitrate || 0) - (b.bitrate || 0);
  });
  return muxed;
}

function pickBestAudioFormat(formats: Format[]): Format | null {
  return sortAudioCandidates(formats)[0] ?? null;
}

function pickBestVideoFormat(formats: Format[], maxHeight: number): Format | null {
  return sortVideoCandidates(formats, maxHeight)[0] ?? null;
}

function pickBestMuxedFormat(formats: Format[], maxHeight: number): Format | null {
  return sortMuxedCandidates(formats, maxHeight)[0] ?? null;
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
        return { info: null, client: null, lastReason: err instanceof Error ? err.message : String(err) };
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

  const allAdaptive = (info?.streaming_data?.adaptive_formats ?? []).filter(isDownloadableFormat);
  const allMuxed = (info?.streaming_data?.formats ?? []).filter(isDownloadableFormat);
  const playable = allAdaptive.length > 0 || allMuxed.length > 0;

  let estimatedBytes = 0;
  if (playable) {
    if (format === 'mp3') {
      estimatedBytes =
        durationSeconds > 0
          ? Math.round((320_000 / 8) * durationSeconds)
          : estimateStreamBytes(pickBestAudioFormat(allAdaptive), durationSeconds);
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

async function fetchWithValidatedRedirects(
  initialUrl: string,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<Response> {
  let currentUrl = initialUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const checked = await validateExternalHttpUrl(currentUrl);
    const res = await fetch(checked.toString(), {
      method: 'GET',
      headers,
      signal,
      redirect: 'manual',
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) return res;
      currentUrl = new URL(loc, checked.toString()).toString();
      continue;
    }
    return res;
  }
  throw new Error('Too many redirects from YouTube media CDN.');
}

interface StreamStrategy {
  name: string;
  useRangeQuery: boolean;
  useRangeHeader: boolean;
  forceWebHeaders: boolean;
}

const STREAM_STRATEGIES: StreamStrategy[] = [
  { name: 'client-range-param', useRangeQuery: true, useRangeHeader: false, forceWebHeaders: false },
  { name: 'client-range-header', useRangeQuery: false, useRangeHeader: true, forceWebHeaders: false },
  { name: 'web-range-param', useRangeQuery: true, useRangeHeader: false, forceWebHeaders: true },
  { name: 'client-full', useRangeQuery: false, useRangeHeader: false, forceWebHeaders: false },
];

async function downloadStreamToFile(params: {
  streamUrl: string;
  destPath: string;
  contentLengthHint: number;
  client: InnertubeClientName;
  cpn: string;
  signal: AbortSignal;
  cookie?: string | null;
  resumeOffset?: number;
  getRateLimitBps: () => number;
  onChunk: (bytes: number, contentLength: number) => void;
}): Promise<number> {
  if (isSabrOnlyUrl(params.streamUrl)) {
    throw makeHttpError(403, 'YouTube returned a SABR-only stream URL for this client.');
  }

  let knownTotal = Math.max(0, params.contentLengthHint || 0);
  const startOffset = Math.max(0, Math.floor(params.resumeOffset ?? 0));
  if (startOffset > 0 && knownTotal > 0 && startOffset >= knownTotal) {
    return startOffset;
  }

  let lastError: Error | null = null;
  let activeStrategy: StreamStrategy | null = null;

  // When resuming from a byte offset, prefer strategies that support byte ranges
  const baseStrategies =
    knownTotal > CHUNK_SIZE_BYTES || knownTotal === 0
      ? STREAM_STRATEGIES
      : [
          STREAM_STRATEGIES[0],
          STREAM_STRATEGIES[3],
          STREAM_STRATEGIES[1],
          STREAM_STRATEGIES[2],
        ];
  const strategies =
    startOffset > 0
      ? baseStrategies.filter((s) => s.useRangeQuery || s.useRangeHeader)
      : baseStrategies;

  const writeStream = fs.createWriteStream(params.destPath, { flags: startOffset > 0 ? 'a' : 'w' });
  let written = startOffset;

  const streamBodyToFile = async (res: Response, expectedTotal: number): Promise<number> => {
    if (!res.body) throw new Error('Empty response body from YouTube media CDN.');
    const reader = res.body.getReader();
    let chunkWritten = 0;
    try {
      while (true) {
        if (params.signal.aborted) throw new Error('Download aborted.');
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          const started = Date.now();
          const buf = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
          if (!writeStream.write(buf)) {
            await new Promise<void>((resolve, reject) => {
              writeStream.once('drain', resolve);
              writeStream.once('error', reject);
            });
          }
          chunkWritten += buf.length;
          written += buf.length;
          params.onChunk(buf.length, expectedTotal);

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
      return chunkWritten;
    } catch (err) {
      await reader.cancel().catch(() => {});
      throw err;
    }
  };

  try {
    // Step 1: Probe & stream first chunk (starting from startOffset when resuming)
    let firstRes: Response | null = null;
    for (const strategy of strategies) {
      if (params.signal.aborted) throw new Error('Download aborted.');
      const firstEnd =
        knownTotal > 0 ? Math.min(startOffset + CHUNK_SIZE_BYTES - 1, knownTotal - 1) : startOffset + CHUNK_SIZE_BYTES - 1;
      const reqUrl = buildChunkedStreamUrl(
        params.streamUrl,
        startOffset,
        strategy.useRangeQuery ? firstEnd : null,
        params.cpn,
        strategy.useRangeQuery,
      );
      const headers = getClientStreamHeaders(
        params.streamUrl,
        params.client,
        params.cookie,
        strategy.forceWebHeaders,
      );
      if (strategy.useRangeHeader) {
        headers.Range = `bytes=${startOffset}-${firstEnd}`;
      }

      try {
        const res = await fetchWithValidatedRedirects(reqUrl, headers, params.signal);
        if (res.status === 416 && startOffset > 0) {
          await res.body?.cancel().catch(() => {});
          await new Promise<void>((resolve, reject) => {
            writeStream.end(() => resolve());
            writeStream.on('error', reject);
          });
          return startOffset;
        }
        if (res.ok) {
          firstRes = res;
          activeStrategy = strategy;
          break;
        }
        await res.body?.cancel().catch(() => {});
        lastError = makeHttpError(res.status);
        if (res.status !== 403 && res.status !== 400 && res.status !== 416) {
          throw lastError;
        }
      } catch (err) {
        if (params.signal.aborted) throw err;
        lastError = err instanceof Error ? err : new Error(String(err));
        const status = (lastError as HttpStatusError).status;
        if (status && status !== 403 && status !== 400 && status !== 416) {
          throw lastError;
        }
      }
    }

    if (!firstRes || !activeStrategy) {
      throw lastError ?? makeHttpError(403);
    }

    // Parse exact total length from Content-Range or full Content-Length
    const contentRange = firstRes.headers.get('content-range');
    if (contentRange) {
      const m = contentRange.match(/\/(\d+)$/);
      if (m) knownTotal = Math.max(knownTotal, Number(m[1]));
    } else if (!activeStrategy.useRangeQuery && !activeStrategy.useRangeHeader) {
      const cl = Number(firstRes.headers.get('content-length') || '0') || 0;
      if (cl > 0) knownTotal = cl;
    }

    const firstChunkBytes = await streamBodyToFile(firstRes, knownTotal);

    // Step 2: If strategy is chunked, fetch remaining 10 MB chunks until EOF
    if (activeStrategy.useRangeQuery || activeStrategy.useRangeHeader) {
      let nextStart = startOffset + firstChunkBytes;
      let hitEof =
        (knownTotal > 0 && nextStart >= knownTotal) ||
        (knownTotal === 0 && firstChunkBytes < CHUNK_SIZE_BYTES);

      while (!hitEof) {
        if (params.signal.aborted) throw new Error('Download aborted.');
        const chunkEnd =
          knownTotal > 0
            ? Math.min(nextStart + CHUNK_SIZE_BYTES - 1, knownTotal - 1)
            : nextStart + CHUNK_SIZE_BYTES - 1;
        const expectedLen = chunkEnd - nextStart + 1;

        let gotBytes = 0;
        let chunkSucceeded = false;
        let chunkErr: Error | null = null;

        for (let attempt = 0; attempt < MAX_CHUNK_RETRIES; attempt++) {
          if (params.signal.aborted) throw new Error('Download aborted.');
          // On a mid-stream retry, alternate between query param & Range header in case CDN throttled one form
          const useQuery = attempt % 2 === 0 ? activeStrategy.useRangeQuery : !activeStrategy.useRangeQuery;
          const useHeader = !useQuery;
          const reqUrl = buildChunkedStreamUrl(
            params.streamUrl,
            nextStart,
            useQuery ? chunkEnd : null,
            params.cpn,
            useQuery,
          );
          const headers = getClientStreamHeaders(
            params.streamUrl,
            params.client,
            params.cookie,
            activeStrategy.forceWebHeaders,
          );
          if (useHeader) {
            headers.Range = `bytes=${nextStart}-${chunkEnd}`;
          }

          try {
            const res = await fetchWithValidatedRedirects(reqUrl, headers, params.signal);
            if (res.status === 416) {
              await res.body?.cancel().catch(() => {});
              hitEof = true;
              chunkSucceeded = true;
              break;
            }
            if (!res.ok) {
              await res.body?.cancel().catch(() => {});
              chunkErr = makeHttpError(res.status);
              if (res.status === 403 || res.status === 429 || res.status >= 500) {
                await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
                continue;
              }
              throw chunkErr;
            }
            gotBytes = await streamBodyToFile(res, knownTotal);
            chunkSucceeded = true;
            break;
          } catch (err) {
            if (params.signal.aborted) throw err;
            chunkErr = err instanceof Error ? err : new Error(String(err));
            if (attempt < MAX_CHUNK_RETRIES - 1) {
              await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
            }
          }
        }

        if (!chunkSucceeded) {
          throw chunkErr ?? new Error('YouTube media chunk download failed.');
        }
        if (hitEof) break;

        nextStart += gotBytes;
        if (gotBytes === 0 || (knownTotal === 0 && gotBytes < expectedLen) || (knownTotal > 0 && nextStart >= knownTotal)) {
          hitEof = true;
        }
      }
    }

    await new Promise<void>((resolve, reject) => {
      writeStream.end(() => resolve());
      writeStream.on('error', reject);
    });
    return written;
  } catch (err) {
    writeStream.destroy();
    throw err;
  }
}

export function parseFfmpegDurationSeconds(text: string): number {
  const match = text.match(/Duration:\s*(\d{1,3}):(\d{2}):(\d{2}(?:\.\d+)?)/i);
  if (!match) return 0;
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

export function parseFfmpegProgressBlock(
  kv: Record<string, string>,
): { currentSec: number; speedMultiplier: number } | null {
  let currentSec = -1;
  if (kv.out_time_us && /^\d+$/.test(kv.out_time_us)) {
    currentSec = Number(kv.out_time_us) / 1_000_000;
  } else if (kv.out_time_ms && /^\d+$/.test(kv.out_time_ms)) {
    currentSec = Number(kv.out_time_ms) / 1_000_000;
  } else if (kv.out_time) {
    const m = kv.out_time.match(/(\d+):(\d{2}):(\d{2}(?:\.\d+)?)/);
    if (m) currentSec = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  }
  if (currentSec < 0 || !Number.isFinite(currentSec)) return null;

  let speedMultiplier = 0;
  if (kv.speed) {
    const sm = kv.speed.match(/([\d.]+)x/i);
    if (sm) speedMultiplier = Number(sm[1]) || 0;
  }
  return { currentSec, speedMultiplier };
}

interface FfmpegProgressOptions {
  expectedDurationSec?: number;
  onProgress?: (info: {
    currentSec: number;
    totalSec: number;
    percent: number | null;
    speedMultiplier: number;
    etaSeconds: number | null;
  }) => void;
}

async function runFfmpegCommand(
  args: string[],
  signal: AbortSignal,
  progressOpts?: FfmpegProgressOptions,
): Promise<void> {
  const ffmpegBin = resolveFfmpegBinary();
  const fullArgs = progressOpts?.onProgress
    ? ['-nostats', '-progress', 'pipe:1', ...args]
    : args;

  await new Promise<void>((resolve, reject) => {
    let child: ChildProcess | null = null;
    try {
      child = spawn(ffmpegBin, fullArgs, {
        shell: false,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      reject(new Error(`Failed to launch FFmpeg (${ffmpegBin}): ${err instanceof Error ? err.message : String(err)}`));
      return;
    }

    let stderr = '';
    let detectedDuration = Math.max(0, progressOpts?.expectedDurationSec ?? 0);
    let stdoutBuf = '';
    let kvBlock: Record<string, string> = {};
    let lastEmit = 0;

    // Always drain stdout so Windows pipe buffers never fill up and stall ffmpeg.exe
    child.stdout?.on('data', (chunk: Buffer) => {
      if (!progressOpts?.onProgress) return;
      stdoutBuf += chunk.toString('utf8');
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() ?? '';
      for (const raw of lines) {
        const eq = raw.indexOf('=');
        if (eq <= 0) continue;
        const key = raw.slice(0, eq).trim();
        const val = raw.slice(eq + 1).trim();
        kvBlock[key] = val;
        if (key === 'progress') {
          const parsed = parseFfmpegProgressBlock(kvBlock);
          kvBlock = {};
          const now = Date.now();
          if (parsed && (now - lastEmit >= 350 || val === 'end')) {
            lastEmit = now;
            const totalSec = detectedDuration > 0 ? detectedDuration : 0;
            const percent =
              val === 'end'
                ? 100
                : totalSec > 0
                ? Math.min(99, Math.max(0, (parsed.currentSec / totalSec) * 100))
                : null;
            const etaSeconds =
              val === 'end'
                ? 0
                : totalSec > 0 && parsed.speedMultiplier > 0.05
                ? Math.max(1, Math.ceil(Math.max(0, totalSec - parsed.currentSec) / parsed.speedMultiplier))
                : null;
            progressOpts.onProgress({
              currentSec: parsed.currentSec,
              totalSec,
              percent,
              speedMultiplier: parsed.speedMultiplier,
              etaSeconds,
            });
          }
        }
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      stderr = (stderr + text).slice(-4000);
      if (detectedDuration <= 0) {
        const d = parseFfmpegDurationSeconds(stderr);
        if (d > 0) detectedDuration = d;
      }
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
  if (options.cookie?.trim()) {
    args.push('--add-header', `Cookie: ${options.cookie.trim()}`);
  }

  if (options.format === 'mp3') {
    args.push('-x', '--audio-format', 'mp3', '--audio-quality', `${bitrateKbps}K`, '--embed-metadata');
  } else {
    const formatExpr =
      maxHeight < 9999
        ? `bestvideo[ext=mp4][height<=${maxHeight}]+bestaudio[ext=m4a]/bestvideo[height<=${maxHeight}]+bestaudio/best[height<=${maxHeight}]/best`
        : 'bestvideo[ext=mp4]+bestaudio[ext=m4a]/bestvideo+bestaudio/best';
    args.push('-f', formatExpr, '--merge-output-format', 'mp4');
  }

  if (options.subtitles) {
    const cleanLang = (options.subtitleLang || 'en').replace(/[^a-zA-Z0-9,_-]/g, '') || 'en';
    const cleanFmt = options.subtitleFormat === 'vtt' ? 'vtt' : 'srt';
    args.push('--write-subs', '--write-auto-subs', '--sub-langs', cleanLang, '--convert-subs', cleanFmt);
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
            etaSeconds: computeEtaSeconds(remaining, speedBps),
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
      if (options.subtitles && options.subtitleDestDir) {
        const cleanFmt = options.subtitleFormat === 'vtt' ? 'vtt' : 'srt';
        const subFiles = fs
          .readdirSync(options.tmpDir)
          .filter((f) => f.startsWith('ytdlp_media.') && (f.endsWith(`.${cleanFmt}`) || f.endsWith('.srt') || f.endsWith('.vtt')));
        const stem = (options.subtitleStem || 'video').replace(/[<>:"/\\|?*]+/g, '_');
        for (const sf of subFiles) {
          const suffix = sf.slice('ytdlp_media'.length); // e.g. ".en.srt"
          try {
            fs.mkdirSync(options.subtitleDestDir, { recursive: true });
            fs.copyFileSync(path.join(options.tmpDir, sf), path.join(options.subtitleDestDir, `${stem}${suffix}`));
          } catch {
            // ignore subtitle copy error
          }
        }
      }
      resolve();
    });
  });
}

interface YouTubeResumeMeta {
  client: InnertubeClientName;
  format: YouTubeFormat;
  quality: string;
  videoItag?: number;
  audioItag?: number;
  muxedItag?: number;
  videoTotal?: number;
  audioTotal?: number;
  muxedTotal?: number;
}

function getResumeMetaPath(tmpDir: string): string {
  return path.join(tmpDir, 'yt_resume.json');
}

function loadResumeMeta(tmpDir: string): YouTubeResumeMeta | null {
  try {
    const p = getResumeMetaPath(tmpDir);
    if (!fs.existsSync(p)) return null;
    const raw = JSON.parse(fs.readFileSync(p, 'utf8')) as YouTubeResumeMeta;
    if (!raw || typeof raw.format !== 'string') return null;
    return raw;
  } catch {
    return null;
  }
}

function saveResumeMeta(tmpDir: string, meta: YouTubeResumeMeta): void {
  try {
    fs.writeFileSync(getResumeMetaPath(tmpDir), JSON.stringify(meta, null, 2), 'utf8');
  } catch {
    // Non-fatal if sidecar write fails
  }
}

function clearResumeMeta(tmpDir: string): void {
  fs.rmSync(getResumeMetaPath(tmpDir), { force: true });
}

function getFileSizeSafe(filePath: string): number {
  try {
    return fs.existsSync(filePath) ? fs.statSync(filePath).size : 0;
  } catch {
    return 0;
  }
}

function createProgressTracker(options: YouTubeDownloadOptions) {
  let downloadedTotal = 0;
  let lastReportTs = Date.now();
  let bytesWindow = 0;
  let smoothedBps = 0;

  return {
    reset() {
      downloadedTotal = 0;
      bytesWindow = 0;
      smoothedBps = 0;
      lastReportTs = Date.now();
    },
    seed(existingBytes: number) {
      downloadedTotal = Math.max(0, Math.floor(existingBytes));
      bytesWindow = 0;
      smoothedBps = 0;
      lastReportTs = Date.now();
    },
    track(delta: number, expectedTotal: number) {
      downloadedTotal += delta;
      bytesWindow += delta;
      const now = Date.now();
      if (now - lastReportTs >= 320) {
        const dt = Math.max(0.1, (now - lastReportTs) / 1000);
        const inst = bytesWindow / dt;
        const nextSmoothed = smoothedBps === 0 ? inst : smoothedBps * 0.65 + inst * 0.35;
        smoothedBps = inst === 0 && nextSmoothed < 1 ? 0 : nextSmoothed;
        bytesWindow = 0;
        lastReportTs = now;
        const total = Math.max(expectedTotal, downloadedTotal);
        const remaining = Math.max(0, total - downloadedTotal);
        options.onProgress({
          downloadedBytes: downloadedTotal,
          totalBytes: total,
          speedBps: Math.round(smoothedBps),
          etaSeconds: computeEtaSeconds(remaining, smoothedBps),
        });
      }
    },
  };
}

async function attemptClientDownload(params: {
  yt: Innertube;
  info: VideoInfo;
  client: InnertubeClientName;
  title: string;
  author: string;
  durationSeconds: number;
  filename: string;
  mimeType: string;
  options: YouTubeDownloadOptions;
  maxHeight: number;
  audioBitrateKbps: number;
}): Promise<{ filename: string; title: string; author: string; mimeType: string; totalBytes: number }> {
  const { yt, info, client, title, author, durationSeconds, filename, mimeType, options, maxHeight, audioBitrateKbps } = params;
  const adaptive = (info.streaming_data?.adaptive_formats ?? []).filter(isDownloadableFormat);
  const muxed = (info.streaming_data?.formats ?? []).filter(isDownloadableFormat);
  const cpn = (info as unknown as { cpn?: string }).cpn || generateCpn();
  const tracker = createProgressTracker(options);
  const ffmpegPath = await findExistingFfmpegBinary();
  const targetQualityKey = options.quality?.trim() || (options.format === 'mp3' ? '320kbps' : 'best');
  const savedResume = loadResumeMeta(options.tmpDir);
  const matchingResume =
    savedResume && savedResume.format === options.format && savedResume.quality === targetQualityKey
      ? savedResume
      : null;

  let lastAttemptErr: Error | null = null;

  if (options.format === 'mp3') {
    if (!ffmpegPath) {
      throw new Error(
        'FFmpeg was not found to convert audio to MP3. Please reinstall using the latest RJSP Download Manager v1.23.0 installer.',
      );
    }
    let audioCandidates = [
      ...sortAudioCandidates(adaptive).slice(0, 2),
      ...sortMuxedForAudio(muxed).slice(0, 1),
    ];
    if (matchingResume?.audioItag) {
      const resumedAudio = [...adaptive, ...muxed].find((f) => f.itag === matchingResume.audioItag);
      if (resumedAudio) {
        audioCandidates = [resumedAudio, ...audioCandidates.filter((f) => f.itag !== resumedAudio.itag)];
      }
    }
    if (audioCandidates.length === 0) {
      throw new Error(`No playable audio stream found via ${client}.`);
    }

    for (const audioFmt of audioCandidates) {
      if (options.signal.aborted) throw new Error('Download aborted.');
      tracker.reset();
      const rawAudioPath = path.join(options.tmpDir, 'yt_audio.src');
      const canResume = matchingResume?.audioItag === audioFmt.itag;
      const existingBytes = canResume ? getFileSizeSafe(rawAudioPath) : 0;
      if (!canResume && existingBytes > 0) {
        fs.rmSync(rawAudioPath, { force: true });
      }
      if (existingBytes > 0) tracker.seed(existingBytes);

      try {
        const streamUrl = await audioFmt.decipher(yt.session.player);
        if (!streamUrl || isSabrOnlyUrl(streamUrl)) {
          throw makeHttpError(403, `Stream decipher produced no direct audio URL (${client}).`);
        }

        const audioEst = Math.max(
          estimateStreamBytes(audioFmt, durationSeconds),
          canResume ? matchingResume?.audioTotal ?? 0 : 0,
        );
        saveResumeMeta(options.tmpDir, {
          client,
          format: 'mp3',
          quality: targetQualityKey,
          audioItag: audioFmt.itag,
          audioTotal: audioEst,
        });
        options.onMetadata?.({ title, author, durationSeconds, estimatedBytes: audioEst, filename });

        let knownTotal = audioEst;
        const got = await downloadStreamToFile({
          streamUrl,
          destPath: rawAudioPath,
          contentLengthHint: audioEst,
          client,
          cpn,
          signal: options.signal,
          cookie: options.cookie,
          resumeOffset: existingBytes,
          getRateLimitBps: options.getRateLimitBps,
          onChunk: (len, contentLen) => {
            if (contentLen > 0) knownTotal = contentLen;
            tracker.track(len, knownTotal);
          },
        });

        options.onProgress({
          downloadedBytes: got,
          totalBytes: got,
          speedBps: 0,
          etaSeconds: null,
          status: 'verifying',
          stageLabel: 'Starting MP3 conversion…',
        });

        await runFfmpegCommand(
          [
            '-y',
            '-hide_banner',
            '-loglevel',
            durationSeconds > 0 ? 'warning' : 'info',
            '-i',
            rawAudioPath,
            '-vn',
            '-acodec',
            'libmp3lame',
            '-b:a',
            `${audioBitrateKbps}k`,
            '-compression_level',
            '7',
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
          {
            expectedDurationSec: durationSeconds,
            onProgress: ({ percent, speedMultiplier, etaSeconds, currentSec }) => {
              const spdText = speedMultiplier > 0 ? ` (${speedMultiplier.toFixed(1)}x)` : '';
              const label =
                percent !== null
                  ? `Converting to MP3 · ${Math.round(percent)}%${spdText}`
                  : `Converting to MP3 · ${Math.floor(currentSec / 60)}m ${Math.floor(currentSec % 60)}s${spdText}`;
              options.onProgress({
                downloadedBytes: got,
                totalBytes: got,
                speedBps: 0,
                etaSeconds,
                status: 'verifying',
                stageLabel: label,
              });
            },
          },
        );

        fs.rmSync(rawAudioPath, { force: true });
        clearResumeMeta(options.tmpDir);
        const finalStat = fs.statSync(options.outputPartPath);
        return { filename, title, author, mimeType, totalBytes: finalStat.size };
      } catch (err) {
        fs.rmSync(options.outputPartPath, { force: true });
        if (options.signal.aborted) {
          // Preserve rawAudioPath + yt_resume.json for true byte-range resume
          throw err;
        }
        fs.rmSync(rawAudioPath, { force: true });
        clearResumeMeta(options.tmpDir);
        lastAttemptErr = err instanceof Error ? err : new Error(String(err));
        if (!isRetryableClientError(lastAttemptErr)) throw lastAttemptErr;
      }
    }

    throw lastAttemptErr ?? new Error(`Failed to download audio stream via ${client}.`);
  }

  // MP4 download: try adaptive video+audio pairs first, then muxed MP4 fallback
  const videoCandidates = sortVideoCandidates(adaptive, maxHeight).slice(0, 2);
  const audioCandidates = sortAudioCandidates(adaptive).slice(0, 2);
  const muxedCandidates = sortMuxedCandidates(muxed, maxHeight).slice(0, 2);

  type Mp4Plan =
    | { kind: 'adaptive'; videoFmt: Format; audioFmt: Format }
    | { kind: 'muxed'; muxedFmt: Format };

  const plans: Mp4Plan[] = [];
  if (matchingResume?.videoItag && matchingResume?.audioItag && ffmpegPath) {
    const rv = adaptive.find((f) => f.itag === matchingResume.videoItag);
    const ra = adaptive.find((f) => f.itag === matchingResume.audioItag);
    if (rv && ra) {
      plans.push({ kind: 'adaptive', videoFmt: rv, audioFmt: ra });
    }
  } else if (matchingResume?.muxedItag) {
    const rm = muxed.find((f) => f.itag === matchingResume.muxedItag);
    if (rm) {
      plans.push({ kind: 'muxed', muxedFmt: rm });
    }
  }

  if (ffmpegPath && videoCandidates.length > 0 && audioCandidates.length > 0) {
    const bestMuxedHeight = muxedCandidates[0]?.height ?? 0;
    const bestAdaptiveHeight = videoCandidates[0]?.height ?? 0;
    if (bestAdaptiveHeight >= bestMuxedHeight) {
      plans.push({ kind: 'adaptive', videoFmt: videoCandidates[0], audioFmt: audioCandidates[0] });
      if (videoCandidates[1]) {
        plans.push({ kind: 'adaptive', videoFmt: videoCandidates[1], audioFmt: audioCandidates[0] });
      }
      if (audioCandidates[1]) {
        plans.push({ kind: 'adaptive', videoFmt: videoCandidates[0], audioFmt: audioCandidates[1] });
      }
    }
  }
  for (const m of muxedCandidates) {
    plans.push({ kind: 'muxed', muxedFmt: m });
  }
  if (plans.length === 0) {
    if (!ffmpegPath && videoCandidates.length > 0) {
      throw new Error(
        'FFmpeg was not found to merge adaptive video and audio streams. Please reinstall using the latest RJSP Download Manager v1.23.0 installer.',
      );
    }
    throw new Error(`No playable MP4 video stream found via ${client}.`);
  }

  for (const plan of plans) {
    if (options.signal.aborted) throw new Error('Download aborted.');
    tracker.reset();

    if (plan.kind === 'adaptive') {
      const { videoFmt, audioFmt } = plan;
      const rawVideoPath = path.join(options.tmpDir, 'yt_video.src');
      const rawAudioPath = path.join(options.tmpDir, 'yt_audio.src');
      const canResumePair =
        matchingResume?.videoItag === videoFmt.itag && matchingResume?.audioItag === audioFmt.itag;
      const vidResumeBytes = canResumePair ? getFileSizeSafe(rawVideoPath) : 0;
      const audResumeBytes = canResumePair ? getFileSizeSafe(rawAudioPath) : 0;
      if (!canResumePair) {
        fs.rmSync(rawVideoPath, { force: true });
        fs.rmSync(rawAudioPath, { force: true });
      }
      if (vidResumeBytes + audResumeBytes > 0) {
        tracker.seed(vidResumeBytes + audResumeBytes);
      }
      const attemptController = new AbortController();
      const onParentAbort = () => attemptController.abort();
      if (options.signal.aborted) {
        attemptController.abort();
      } else {
        options.signal.addEventListener('abort', onParentAbort, { once: true });
      }
      try {
        const [videoUrl, audioUrl] = await Promise.all([
          videoFmt.decipher(yt.session.player),
          audioFmt.decipher(yt.session.player),
        ]);
        if (!videoUrl || !audioUrl || isSabrOnlyUrl(videoUrl) || isSabrOnlyUrl(audioUrl)) {
          throw makeHttpError(403, `Adaptive stream decipher produced no direct URL (${client}).`);
        }

        const vidEst = Math.max(
          estimateStreamBytes(videoFmt, durationSeconds),
          canResumePair ? matchingResume?.videoTotal ?? 0 : 0,
        );
        const audEst = Math.max(
          estimateStreamBytes(audioFmt, durationSeconds),
          canResumePair ? matchingResume?.audioTotal ?? 0 : 0,
        );
        let vidContentLen = vidEst;
        let audContentLen = audEst;
        let knownTotal = vidEst + audEst;
        saveResumeMeta(options.tmpDir, {
          client,
          format: 'mp4',
          quality: targetQualityKey,
          videoItag: videoFmt.itag,
          audioItag: audioFmt.itag,
          videoTotal: vidEst,
          audioTotal: audEst,
        });
        options.onMetadata?.({ title, author, durationSeconds, estimatedBytes: knownTotal, filename });

        const pairResults = await Promise.allSettled([
          downloadStreamToFile({
            streamUrl: videoUrl,
            destPath: rawVideoPath,
            contentLengthHint: vidEst,
            client,
            cpn,
            signal: attemptController.signal,
            cookie: options.cookie,
            resumeOffset: vidResumeBytes,
            getRateLimitBps: options.getRateLimitBps,
            onChunk: (len, cLen) => {
              if (attemptController.signal.aborted) return;
              if (cLen > 0) vidContentLen = cLen;
              knownTotal = vidContentLen + audContentLen;
              tracker.track(len, knownTotal);
            },
          }),
          downloadStreamToFile({
            streamUrl: audioUrl,
            destPath: rawAudioPath,
            contentLengthHint: audEst,
            client,
            cpn,
            signal: attemptController.signal,
            cookie: options.cookie,
            resumeOffset: audResumeBytes,
            getRateLimitBps: options.getRateLimitBps,
            onChunk: (len, cLen) => {
              if (attemptController.signal.aborted) return;
              if (cLen > 0) audContentLen = cLen;
              knownTotal = vidContentLen + audContentLen;
              tracker.track(len, knownTotal);
            },
          }),
        ]);
        // Wait for both streams to close cleanly if either failed before throwing/removing files
        const rejected = pairResults.find((r): r is PromiseRejectedResult => r.status === 'rejected');
        if (rejected) {
          attemptController.abort();
          throw rejected.reason;
        }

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

        options.onProgress({
          downloadedBytes: knownTotal,
          totalBytes: knownTotal,
          speedBps: 0,
          etaSeconds: null,
          status: 'verifying',
          stageLabel: isH264Mp4 && isAacMp4 ? 'Muxing MP4…' : 'Encoding MP4…',
        });

        await runFfmpegCommand(ffmpegArgs, options.signal, {
          expectedDurationSec: durationSeconds,
          onProgress: ({ percent, speedMultiplier, etaSeconds }) => {
            const spdText = speedMultiplier > 0 ? ` (${speedMultiplier.toFixed(1)}x)` : '';
            const verb = isH264Mp4 && isAacMp4 ? 'Muxing MP4' : 'Encoding MP4';
            options.onProgress({
              downloadedBytes: knownTotal,
              totalBytes: knownTotal,
              speedBps: 0,
              etaSeconds,
              status: 'verifying',
              stageLabel: percent !== null ? `${verb} · ${Math.round(percent)}%${spdText}` : `${verb}…${spdText}`,
            });
          },
        });
        fs.rmSync(rawVideoPath, { force: true });
        fs.rmSync(rawAudioPath, { force: true });
        clearResumeMeta(options.tmpDir);
        const finalStat = fs.statSync(options.outputPartPath);
        return { filename, title, author, mimeType, totalBytes: finalStat.size };
      } catch (err) {
        attemptController.abort();
        if (options.signal.aborted) {
          // Keep partial .src files + yt_resume.json for resume
          throw err;
        }
        fs.rmSync(rawVideoPath, { force: true });
        fs.rmSync(rawAudioPath, { force: true });
        clearResumeMeta(options.tmpDir);
        lastAttemptErr = err instanceof Error ? err : new Error(String(err));
        if (!isRetryableClientError(lastAttemptErr)) throw lastAttemptErr;
      } finally {
        options.signal.removeEventListener('abort', onParentAbort);
        attemptController.abort();
      }
    } else {
      const { muxedFmt } = plan;
      const rawMuxedPath = path.join(options.tmpDir, 'yt_muxed.src');
      const canResumeMuxed = matchingResume?.muxedItag === muxedFmt.itag;
      const muxedResumeBytes = canResumeMuxed ? getFileSizeSafe(rawMuxedPath) : 0;
      if (!canResumeMuxed && muxedResumeBytes > 0) {
        fs.rmSync(rawMuxedPath, { force: true });
      }
      if (muxedResumeBytes > 0) tracker.seed(muxedResumeBytes);

      try {
        const muxedUrl = await muxedFmt.decipher(yt.session.player);
        if (!muxedUrl || isSabrOnlyUrl(muxedUrl)) {
          throw makeHttpError(403, `Muxed stream decipher produced no direct URL (${client}).`);
        }

        const est = Math.max(
          estimateStreamBytes(muxedFmt, durationSeconds),
          canResumeMuxed ? matchingResume?.muxedTotal ?? 0 : 0,
        );
        let knownTotal = est;
        saveResumeMeta(options.tmpDir, {
          client,
          format: 'mp4',
          quality: targetQualityKey,
          muxedItag: muxedFmt.itag,
          muxedTotal: est,
        });
        options.onMetadata?.({ title, author, durationSeconds, estimatedBytes: knownTotal, filename });

        await downloadStreamToFile({
          streamUrl: muxedUrl,
          destPath: rawMuxedPath,
          contentLengthHint: est,
          client,
          cpn,
          signal: options.signal,
          cookie: options.cookie,
          resumeOffset: muxedResumeBytes,
          getRateLimitBps: options.getRateLimitBps,
          onChunk: (len, cLen) => {
            if (cLen > 0) knownTotal = cLen;
            tracker.track(len, knownTotal);
          },
        });

        const isMp4 = muxedFmt.mime_type.includes('video/mp4');
        if (isMp4 && !ffmpegPath) {
          fs.renameSync(rawMuxedPath, options.outputPartPath);
        } else {
          try {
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
          } catch (ffmpegErr) {
            if (isMp4 && ffmpegErr instanceof Error && /ENOENT/i.test(ffmpegErr.message) && fs.existsSync(rawMuxedPath)) {
              fs.renameSync(rawMuxedPath, options.outputPartPath);
            } else {
              throw ffmpegErr;
            }
          }
        }
        fs.rmSync(rawMuxedPath, { force: true });
        clearResumeMeta(options.tmpDir);
        const finalStat = fs.statSync(options.outputPartPath);
        return { filename, title, author, mimeType, totalBytes: finalStat.size };
      } catch (err) {
        if (options.signal.aborted) {
          // Keep rawMuxedPath + yt_resume.json for resume
          throw err;
        }
        fs.rmSync(rawMuxedPath, { force: true });
        clearResumeMeta(options.tmpDir);
        lastAttemptErr = err instanceof Error ? err : new Error(String(err));
        if (!isRetryableClientError(lastAttemptErr)) throw lastAttemptErr;
      }
    }
  }

  throw lastAttemptErr ?? new Error(`Failed to download MP4 stream via ${client}.`);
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
  const maxHeight = parseTargetHeight(options.quality);
  const audioBitrateKbps = parseAudioBitrateKbps(options.quality);
  const mimeType = options.format === 'mp3' ? 'audio/mpeg' : 'video/mp4';

  let title = (oembed?.title || `YouTube Video ${videoId}`).trim();
  let author = (oembed?.author || 'YouTube').trim();
  let durationSeconds = 0;
  let filename = ensureMediaExtension(sanitizeFilename(title, `youtube-${videoId}.${options.format}`), options.format);
  let lastReason: string | null = null;
  let triedAnyFormats = false;

  // Iterate through Innertube clients so HTTP 403 / SABR / decipher issues fall back seamlessly
  for (const client of CLIENT_ORDER) {
    if (options.signal.aborted) throw new Error('Download aborted.');
    let info: VideoInfo;
    try {
      info = await yt.getBasicInfo(videoId, { client });
    } catch (err) {
      lastReason = `${client}: ${err instanceof Error ? err.message : String(err)}`;
      continue;
    }

    if (info.basic_info?.title) {
      title = info.basic_info.title.trim();
      filename = ensureMediaExtension(sanitizeFilename(title, `youtube-${videoId}.${options.format}`), options.format);
    }
    if (info.basic_info?.author) author = info.basic_info.author.trim();
    if (info.basic_info?.duration) durationSeconds = Number(info.basic_info.duration) || durationSeconds;

    const status = info.playability_status?.status;
    const reason = info.playability_status?.reason;
    const hasFormats =
      (info.streaming_data?.formats ?? []).some(isDownloadableFormat) ||
      (info.streaming_data?.adaptive_formats ?? []).some(isDownloadableFormat);

    if (!hasFormats || (status && status !== 'OK')) {
      lastReason = reason ? `${status || client}: ${reason}` : `${client}: ${status || 'no playable streams'}`;
      continue;
    }

    triedAnyFormats = true;
    try {
      return await attemptClientDownload({
        yt,
        info,
        client,
        title,
        author,
        durationSeconds,
        filename,
        mimeType,
        options,
        maxHeight,
        audioBitrateKbps,
      });
    } catch (err) {
      if (options.signal.aborted) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      lastReason = `${client}: ${msg}`;
      if (!isRetryableClientError(err)) {
        throw err;
      }
      // Continue to next Innertube client
    }
  }

  // Fallback to yt-dlp if available on the host system (works even when YouTube blocks all Innertube clients with 403)
  const ytDlpBin = await resolveYtDlpBinary();
  if (ytDlpBin) {
    options.onMetadata?.({ title, author, durationSeconds, estimatedBytes: 0, filename });
    await runYtDlpFallback(options, videoId);
    const stat = fs.statSync(options.outputPartPath);
    return { filename, title, author, mimeType, totalBytes: stat.size };
  }

  const detail =
    lastReason ||
    (triedAnyFormats
      ? 'YouTube media CDN returned HTTP 403 across all player clients.'
      : 'YouTube did not return playable media streams.');
  const hint = /LOGIN_REQUIRED|bot|Sign in|403/i.test(detail)
    ? ' Try saving a youtube.com Cookie preset in Settings → Downloads or installing yt-dlp alongside the Windows app.'
    : '';
  throw new Error(`${detail}${hint}`);
}

function parseDurationTextToSeconds(text: unknown): number {
  if (typeof text === 'number' && Number.isFinite(text)) return Math.max(0, Math.floor(text));
  if (typeof text !== 'string') return 0;
  const parts = text.trim().split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 1) return parts[0];
  return 0;
}

function extractNodePlaylistItem(node: unknown, fallbackAuthor = 'YouTube'): YouTubePlaylistItem | null {
  if (!node || typeof node !== 'object') return null;
  const rec = node as Record<string, unknown>;

  const rawId =
    (typeof rec.video_id === 'string' && rec.video_id) ||
    (typeof rec.id === 'string' && rec.id) ||
    (typeof rec.content_id === 'string' && rec.content_id) ||
    '';
  if (!/^[A-Za-z0-9_-]{11}$/.test(rawId)) return null;

  const titleObj = rec.title as { toString?: () => string; text?: string } | string | undefined;
  const title =
    (typeof titleObj === 'string'
      ? titleObj
      : typeof titleObj?.text === 'string'
      ? titleObj.text
      : typeof titleObj?.toString === 'function'
      ? titleObj.toString()
      : ''
    ).trim() || `YouTube Video ${rawId}`;

  const authorObj = rec.author as { name?: string; toString?: () => string } | string | undefined;
  const author =
    (typeof authorObj === 'string'
      ? authorObj
      : typeof authorObj?.name === 'string'
      ? authorObj.name
      : typeof authorObj?.toString === 'function' && authorObj.toString() !== '[object Object]'
      ? authorObj.toString()
      : ''
    ).trim() || fallbackAuthor;

  const durObj = rec.duration as { seconds?: number; text?: string } | number | string | undefined;
  let durationSeconds = 0;
  if (typeof durObj === 'object' && durObj !== null) {
    if (typeof durObj.seconds === 'number' && Number.isFinite(durObj.seconds)) {
      durationSeconds = Math.max(0, Math.floor(durObj.seconds));
    } else if (typeof durObj.text === 'string') {
      durationSeconds = parseDurationTextToSeconds(durObj.text);
    }
  } else {
    durationSeconds = parseDurationTextToSeconds(durObj);
  }

  let thumbnailUrl: string | null = `https://i.ytimg.com/vi/${rawId}/mqdefault.jpg`;
  const thumbs = (rec.thumbnails ?? rec.thumbnail) as Array<{ url?: string }> | undefined;
  if (Array.isArray(thumbs) && thumbs.length > 0 && typeof thumbs[0]?.url === 'string') {
    thumbnailUrl = thumbs[0].url;
  }

  return {
    videoId: rawId,
    title,
    author,
    durationSeconds,
    thumbnailUrl,
    url: `https://www.youtube.com/watch?v=${rawId}`,
  };
}

export async function probeYouTubePlaylist(
  rawUrl: string,
  cookie?: string | null,
): Promise<YouTubePlaylistInfo> {
  const trimmed = rawUrl.trim();
  const listId = extractYouTubePlaylistId(trimmed);
  const isChannel = isYouTubeChannelUrl(trimmed);
  if (!listId && !isChannel) {
    throw new Error('Enter a valid YouTube playlist or channel URL.');
  }

  configureYoutubeJsEval();
  const yt = await Innertube.create({
    retrieve_player: false,
    generate_session_locally: true,
    ...(cookie?.trim() ? { cookie: cookie.trim() } : {}),
  });

  if (listId && !trimmed.includes('/@') && !trimmed.includes('/channel/')) {
    const playlist = await yt.getPlaylist(listId);
    const title = playlist.info?.title?.trim() || `YouTube Playlist ${listId}`;
    const author = playlist.info?.author?.name?.trim() || 'YouTube';
    const seen = new Set<string>();
    const items: YouTubePlaylistItem[] = [];

    const collect = (list: unknown[]) => {
      for (const node of list) {
        const parsed = extractNodePlaylistItem(node, author);
        if (parsed && !seen.has(parsed.videoId)) {
          seen.add(parsed.videoId);
          items.push(parsed);
          if (items.length >= 200) return;
        }
      }
    };

    collect(Array.from(playlist.items ?? []));
    let current = playlist;
    let pages = 0;
    while (current.has_continuation && items.length < 200 && pages < 5) {
      pages++;
      try {
        current = await current.getContinuation();
        collect(Array.from(current.items ?? []));
      } catch {
        break;
      }
    }

    if (items.length === 0) {
      throw new Error('No playable videos were found in this YouTube playlist.');
    }

    return {
      kind: 'playlist',
      id: listId,
      title,
      author,
      itemCount: items.length,
      items,
    };
  }

  // Channel URL resolution
  const resolved = await yt.resolveURL(trimmed);
  const browseId =
    (resolved.payload as { browseId?: string } | undefined)?.browseId ||
    trimmed.match(/\/channel\/(UC[A-Za-z0-9_-]{20,})/i)?.[1] ||
    '';
  if (!browseId) {
    throw new Error('Could not resolve YouTube channel ID from this URL.');
  }

  const channel = await yt.getChannel(browseId);
  const channelTitle = channel.metadata?.title?.trim() || 'YouTube Channel';
  const videosTab = channel.has_videos ? await channel.getVideos() : channel;

  const seen = new Set<string>();
  const items: YouTubePlaylistItem[] = [];
  const collectVideos = (nodes: unknown[]) => {
    for (const node of nodes) {
      const parsed = extractNodePlaylistItem(node, channelTitle);
      if (parsed && !seen.has(parsed.videoId)) {
        seen.add(parsed.videoId);
        items.push(parsed);
        if (items.length >= 150) return;
      }
    }
  };

  collectVideos(Array.from(videosTab.videos ?? []));
  let contFeed: { has_continuation: boolean; getContinuation: () => Promise<{ videos?: unknown[]; has_continuation: boolean; getContinuation: () => Promise<unknown> }> } =
    videosTab as unknown as typeof contFeed;
  let pages = 0;
  while (contFeed.has_continuation && items.length < 150 && pages < 4) {
    pages++;
    try {
      const next = await contFeed.getContinuation();
      collectVideos(Array.from(next.videos ?? []));
      contFeed = next as unknown as typeof contFeed;
    } catch {
      break;
    }
  }

  if (items.length === 0) {
    throw new Error('No videos were found on this YouTube channel.');
  }

  return {
    kind: 'channel',
    id: browseId,
    title: channelTitle,
    author: channelTitle,
    itemCount: items.length,
    items,
  };
}

export async function convertMediaFile(opts: {
  inputPath: string;
  outputPath: string;
  format: MediaConvertFormat;
  mp3BitrateKbps?: number;
  videoPreset?: VideoPreset;
  signal: AbortSignal;
  onProgress?: (info: {
    percent: number | null;
    speedMultiplier: number;
    etaSeconds: number | null;
    stageLabel: string;
  }) => void;
}): Promise<{ outputBytes: number }> {
  const ffmpegPath = await findExistingFfmpegBinary();
  if (!ffmpegPath) {
    throw new Error(
      'FFmpeg is required for format conversion. Please reinstall using the latest RJSP Download Manager v1.23.0 installer.',
    );
  }
  const bitrate = Math.min(320, Math.max(96, Math.round(opts.mp3BitrateKbps ?? 192)));
  const fmtUpper = opts.format.toUpperCase();
  const baseArgs = ['-y', '-hide_banner', '-loglevel', 'info', '-i', opts.inputPath];

  const scaleArgs: string[] = [];
  if ((opts.format === 'mp4' || opts.format === 'webm') && opts.videoPreset && opts.videoPreset !== 'original') {
    const heightMap: Record<Exclude<VideoPreset, 'original'>, number> = {
      '1080p': 1080,
      '720p': 720,
      '480p': 480,
    };
    const h = heightMap[opts.videoPreset];
    if (h) scaleArgs.push('-vf', `scale=-2:'min(${h},ih)'`);
  }

  let codecArgs: string[];
  if (opts.format === 'mp3') {
    codecArgs = ['-vn', '-acodec', 'libmp3lame', '-b:a', `${bitrate}k`, '-compression_level', '7', '-ar', '44100', '-f', 'mp3'];
  } else if (opts.format === 'wav') {
    codecArgs = ['-vn', '-acodec', 'pcm_s16le', '-ar', '44100', '-f', 'wav'];
  } else if (opts.format === 'webm') {
    codecArgs = [...scaleArgs, '-c:v', 'libvpx', '-crf', '28', '-b:v', '1M', '-deadline', 'realtime', '-cpu-used', '4', '-c:a', 'libvorbis', '-q:a', '4', '-f', 'webm'];
  } else {
    // mp4
    codecArgs = [...scaleArgs, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '22', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-f', 'mp4'];
  }

  try {
    opts.onProgress?.({
      percent: 0,
      speedMultiplier: 0,
      etaSeconds: null,
      stageLabel: `Converting to ${fmtUpper}…`,
    });
    await runFfmpegCommand([...baseArgs, ...codecArgs, opts.outputPath], opts.signal, {
      onProgress: ({ percent, speedMultiplier, etaSeconds, currentSec }) => {
        const spdText = speedMultiplier > 0 ? ` (${speedMultiplier.toFixed(1)}x)` : '';
        const stageLabel =
          percent !== null
            ? `Converting to ${fmtUpper} · ${Math.round(percent)}%${spdText}`
            : `Converting to ${fmtUpper} · ${Math.floor(currentSec / 60)}m ${Math.floor(currentSec % 60)}s${spdText}`;
        opts.onProgress?.({ percent, speedMultiplier, etaSeconds, stageLabel });
      },
    });
    const stat = fs.statSync(opts.outputPath);
    return { outputBytes: stat.size };
  } catch (err) {
    fs.rmSync(opts.outputPath, { force: true });
    throw err;
  }
}

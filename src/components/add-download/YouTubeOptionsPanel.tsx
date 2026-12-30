import { Music, Subtitles, Video } from 'lucide-react';
import type { ProbeResult, YouTubeFormat } from '../../shared/types';

interface YouTubeOptionsPanelProps {
  youtubeFormat: YouTubeFormat;
  youtubeQuality: string;
  ytSubtitles: boolean;
  ytSubtitleLang: string;
  ytSubtitleFormat: 'srt' | 'vtt';
  probe: ProbeResult | null;
  onSelectFormat: (fmt: YouTubeFormat) => void;
  onChangeQuality: (quality: string) => void;
  onChangeSubtitles: (enabled: boolean) => void;
  onChangeSubtitleLang: (lang: string) => void;
  onChangeSubtitleFormat: (fmt: 'srt' | 'vtt') => void;
}

export function YouTubeOptionsPanel({
  youtubeFormat,
  youtubeQuality,
  ytSubtitles,
  ytSubtitleLang,
  ytSubtitleFormat,
  probe,
  onSelectFormat,
  onChangeQuality,
  onChangeSubtitles,
  onChangeSubtitleLang,
  onChangeSubtitleFormat,
}: YouTubeOptionsPanelProps) {
  return (
    <div className="rounded-lg bg-[var(--bg-secondary)] border border-[var(--accent)]/40 p-3 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold text-[var(--text-main)]">
          YouTube Output Format
        </span>
        <span className="text-[10px] font-mono-tabular text-[var(--accent)]">
          Saves to {youtubeFormat === 'mp3' ? 'Audio' : 'Videos'} folder
        </span>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={() => onSelectFormat('mp4')}
            className={`vk-btn h-8 px-2.5 rounded-md border font-medium flex items-center justify-center gap-1.5 ${
              youtubeFormat === 'mp4'
                ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-contrast)]'
                : 'border-[var(--border)] bg-[var(--bg-input)] text-[var(--text-secondary)] hover:text-[var(--text-main)]'
            }`}
          >
            <Video className="w-3.5 h-3.5" />
            <span>MP4 Video</span>
          </button>
          <button
            type="button"
            onClick={() => onSelectFormat('mp3')}
            className={`vk-btn h-8 px-2.5 rounded-md border font-medium flex items-center justify-center gap-1.5 ${
              youtubeFormat === 'mp3'
                ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-contrast)]'
                : 'border-[var(--border)] bg-[var(--bg-input)] text-[var(--text-secondary)] hover:text-[var(--text-main)]'
            }`}
          >
            <Music className="w-3.5 h-3.5" />
            <span>MP3 Audio</span>
          </button>
        </div>
        <select
          aria-label="YouTube quality"
          value={youtubeQuality}
          onChange={(e) => onChangeQuality(e.target.value)}
          className="h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
        >
          {youtubeFormat === 'mp3' ? (
            <>
              <option value="320kbps">320 kbps MP3 (Best Audio)</option>
              <option value="192kbps">192 kbps MP3 (Balanced)</option>
              <option value="128kbps">128 kbps MP3 (Compact)</option>
            </>
          ) : (
            (probe?.youtubeInfo?.availableQualities?.length
              ? probe.youtubeInfo.availableQualities
              : ['best', '1080p', '720p', '480p', '360p']
            ).map((q) => (
              <option key={q} value={q}>
                {q === 'best' ? 'Best Available MP4' : `${q} MP4`}
              </option>
            ))
          )}
        </select>
      </div>
      {youtubeFormat === 'mp4' && (
        <div className="pt-2 border-t border-[var(--border-subtle)] flex flex-wrap items-center gap-2 text-[11px]">
          <label className="inline-flex items-center gap-1.5 text-[var(--text-secondary)] cursor-pointer mr-auto">
            <input
              type="checkbox"
              checked={ytSubtitles}
              onChange={(e) => onChangeSubtitles(e.target.checked)}
              className="accent-[var(--accent)]"
            />
            <Subtitles className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>Download subtitles / captions</span>
          </label>
          {ytSubtitles && (
            <>
              <select
                aria-label="Subtitle language"
                value={ytSubtitleLang}
                onChange={(e) => onChangeSubtitleLang(e.target.value)}
                className="h-7 px-2 rounded bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
              >
                <option value="en">English (en)</option>
                <option value="auto">Auto (en.*)</option>
                <option value="es">Spanish (es)</option>
                <option value="fr">French (fr)</option>
                <option value="de">German (de)</option>
                <option value="ja">Japanese (ja)</option>
                <option value="ko">Korean (ko)</option>
                <option value="pt">Portuguese (pt)</option>
                <option value="zh">Chinese (zh)</option>
                <option value="hi">Hindi (hi)</option>
                <option value="tl">Filipino (tl)</option>
              </select>
              <select
                aria-label="Subtitle format"
                value={ytSubtitleFormat}
                onChange={(e) => onChangeSubtitleFormat(e.target.value as 'srt' | 'vtt')}
                className="h-7 px-2 rounded bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)] uppercase"
              >
                <option value="srt">SRT</option>
                <option value="vtt">VTT</option>
              </select>
            </>
          )}
        </div>
      )}
    </div>
  );
}

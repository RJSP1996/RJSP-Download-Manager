import { FolderOpen, Music, Search, Subtitles, Video } from 'lucide-react';
import type { YouTubeFormat, YouTubePlaylistInfo, YouTubePlaylistItem } from '../../shared/types';
import { formatEta, parsePlaylistRange } from '../../shared/utils';

interface PlaylistTabProps {
  playlistUrl: string;
  probingPlaylist: boolean;
  playlistInfo: YouTubePlaylistInfo | null;
  selectedPlaylistIds: Set<string>;
  playlistFormat: YouTubeFormat;
  playlistQuality: string;
  playlistFilter: string;
  playlistRange: string;
  filteredPlaylistItems: Array<{ item: YouTubePlaylistItem; index: number }>;
  selectedPlaylistDuration: number;
  ytSubtitles: boolean;
  ytSubtitleLang: string;
  ytSubtitleFormat: 'srt' | 'vtt';
  destinationDir: string;
  onChangePlaylistUrl: (val: string) => void;
  onProbePlaylist: () => void;
  onChangeFormat: (fmt: YouTubeFormat) => void;
  onChangeQuality: (quality: string) => void;
  onChangeSubtitles: (enabled: boolean) => void;
  onChangeSubtitleLang: (lang: string) => void;
  onChangeSubtitleFormat: (fmt: 'srt' | 'vtt') => void;
  onChangeFilter: (val: string) => void;
  onChangeRange: (val: string) => void;
  onUpdateSelection: (updater: (prev: Set<string>) => Set<string>) => void;
  onChangeDestinationDir: (dir: string) => void;
  onOpenFolderPicker: () => void;
}

export function PlaylistTab({
  playlistUrl,
  probingPlaylist,
  playlistInfo,
  selectedPlaylistIds,
  playlistFormat,
  playlistQuality,
  playlistFilter,
  playlistRange,
  filteredPlaylistItems,
  selectedPlaylistDuration,
  ytSubtitles,
  ytSubtitleLang,
  ytSubtitleFormat,
  destinationDir,
  onChangePlaylistUrl,
  onProbePlaylist,
  onChangeFormat,
  onChangeQuality,
  onChangeSubtitles,
  onChangeSubtitleLang,
  onChangeSubtitleFormat,
  onChangeFilter,
  onChangeRange,
  onUpdateSelection,
  onChangeDestinationDir,
  onOpenFolderPicker,
}: PlaylistTabProps) {
  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <label htmlFor="playlist-url-input" className="text-[11px] font-medium text-[var(--text-secondary)]">
          YouTube Playlist or Channel URL
        </label>
        <div className="flex gap-2">
          <input
            id="playlist-url-input"
            type="text"
            value={playlistUrl}
            onChange={(e) => onChangePlaylistUrl(e.target.value)}
            placeholder="https://www.youtube.com/playlist?list=... or https://www.youtube.com/@channel"
            className="flex-1 min-w-0 h-9 px-3 rounded-lg bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)] focus:outline-none focus:border-[var(--accent)]"
          />
          <button
            type="button"
            onClick={onProbePlaylist}
            disabled={probingPlaylist || !playlistUrl.trim()}
            className="vk-btn h-9 px-3 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)] flex items-center gap-1 disabled:opacity-50 shrink-0"
          >
            <Search className="w-3.5 h-3.5" />
            <span>{probingPlaylist ? 'Loading…' : 'Load'}</span>
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-lg bg-[var(--bg-secondary)] border border-[var(--border-subtle)] p-2.5">
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={() => onChangeFormat('mp4')}
            className={`vk-btn h-8 px-2.5 rounded-md border font-medium flex items-center justify-center gap-1.5 ${
              playlistFormat === 'mp4'
                ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-contrast)]'
                : 'border-[var(--border)] bg-[var(--bg-input)] text-[var(--text-secondary)] hover:text-[var(--text-main)]'
            }`}
          >
            <Video className="w-3.5 h-3.5" /> MP4
          </button>
          <button
            type="button"
            onClick={() => onChangeFormat('mp3')}
            className={`vk-btn h-8 px-2.5 rounded-md border font-medium flex items-center justify-center gap-1.5 ${
              playlistFormat === 'mp3'
                ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-contrast)]'
                : 'border-[var(--border)] bg-[var(--bg-input)] text-[var(--text-secondary)] hover:text-[var(--text-main)]'
            }`}
          >
            <Music className="w-3.5 h-3.5" /> MP3
          </button>
        </div>
        <select
          aria-label="Playlist quality"
          value={playlistQuality}
          onChange={(e) => onChangeQuality(e.target.value)}
          className="h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)]"
        >
          {playlistFormat === 'mp3' ? (
            <>
              <option value="320kbps">320 kbps MP3 (Best Audio)</option>
              <option value="192kbps">192 kbps MP3 (Balanced)</option>
              <option value="128kbps">128 kbps MP3 (Compact)</option>
            </>
          ) : (
            <>
              <option value="best">Best Available MP4</option>
              <option value="1080p">1080p MP4</option>
              <option value="720p">720p MP4</option>
              <option value="480p">480p MP4</option>
              <option value="360p">360p MP4</option>
            </>
          )}
        </select>
        {playlistFormat === 'mp4' && (
          <div className="sm:col-span-2 pt-2 border-t border-[var(--border-subtle)] flex flex-wrap items-center gap-2 text-[11px]">
            <label className="inline-flex items-center gap-1.5 text-[var(--text-secondary)] cursor-pointer mr-auto">
              <input
                type="checkbox"
                checked={ytSubtitles}
                onChange={(e) => onChangeSubtitles(e.target.checked)}
                className="accent-[var(--accent)]"
              />
              <Subtitles className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>Include subtitles / captions</span>
            </label>
            {ytSubtitles && (
              <>
                <select
                  aria-label="Playlist subtitle language"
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
                  aria-label="Playlist subtitle format"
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

      {playlistInfo && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="min-w-0">
              <span className="font-semibold text-[var(--text-main)]">{playlistInfo.title}</span>
              <span className="text-[var(--text-muted)] ml-2 font-mono-tabular">
                {playlistInfo.author} · {selectedPlaylistIds.size}/{playlistInfo.itemCount} selected
                {selectedPlaylistDuration > 0 ? ` · ${formatEta(selectedPlaylistDuration)}` : ''}
              </span>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <div className="relative flex-1 min-w-[140px]">
              <Search className="w-3 h-3 text-[var(--text-muted)] absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={playlistFilter}
                onChange={(e) => onChangeFilter(e.target.value)}
                placeholder="Filter by title or author…"
                aria-label="Filter playlist items"
                className="w-full h-7 pl-6 pr-2 rounded bg-[var(--bg-input)] border border-[var(--border)] text-[var(--text-main)] placeholder:text-[var(--text-muted)]"
              />
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <input
                type="text"
                value={playlistRange}
                onChange={(e) => onChangeRange(e.target.value)}
                placeholder="Range: 1-5, 8"
                aria-label="Playlist item range"
                className="w-28 h-7 px-2 rounded bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)] placeholder:text-[var(--text-muted)]"
              />
              <button
                type="button"
                onClick={() => {
                  const indices = parsePlaylistRange(playlistRange, playlistInfo.items.length);
                  const ids = new Set<string>();
                  for (const idx of indices) {
                    const vid = playlistInfo.items[idx];
                    if (vid) ids.add(vid.videoId);
                  }
                  onUpdateSelection(() => ids);
                }}
                className="vk-btn h-7 px-2 rounded bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)]"
              >
                Apply
              </button>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <span className="text-[var(--text-muted)] font-mono-tabular">
              Showing {filteredPlaylistItems.length} of {playlistInfo.items.length}
            </span>
            <div className="flex items-center gap-2.5 shrink-0">
              <button
                type="button"
                onClick={() =>
                  onUpdateSelection((prev) => {
                    const next = new Set(prev);
                    for (const { item } of filteredPlaylistItems) next.add(item.videoId);
                    return next;
                  })
                }
                className="text-[var(--accent)] hover:underline"
              >
                Select visible
              </button>
              <button
                type="button"
                onClick={() => onUpdateSelection(() => new Set(playlistInfo.items.map((it) => it.videoId)))}
                className="text-[var(--accent)] hover:underline"
              >
                Select all
              </button>
              <button
                type="button"
                onClick={() =>
                  onUpdateSelection((prev) => {
                    const next = new Set<string>();
                    for (const it of playlistInfo.items) {
                      if (!prev.has(it.videoId)) next.add(it.videoId);
                    }
                    return next;
                  })
                }
                className="text-[var(--text-secondary)] hover:underline"
              >
                Invert
              </button>
              <button
                type="button"
                onClick={() => onUpdateSelection(() => new Set())}
                className="text-[var(--text-muted)] hover:underline"
              >
                Clear
              </button>
            </div>
          </div>
          <div className="max-h-52 overflow-y-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-secondary)] divide-y divide-[var(--border-subtle)]">
            {filteredPlaylistItems.length === 0 ? (
              <div className="px-3 py-4 text-center text-[11px] text-[var(--text-muted)]">
                No videos match "{playlistFilter}".
              </div>
            ) : (
              filteredPlaylistItems.map(({ item: vid, index }) => {
                const checked = selectedPlaylistIds.has(vid.videoId);
                return (
                  <label
                    key={vid.videoId}
                    className="flex items-center gap-2.5 px-2.5 py-1.5 cursor-pointer hover:bg-[var(--bg-hover)]/40"
                  >
                    <span className="w-5 text-right font-mono-tabular text-[10px] text-[var(--text-muted)] shrink-0">
                      {index + 1}
                    </span>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        onUpdateSelection((prev) => {
                          const next = new Set(prev);
                          if (next.has(vid.videoId)) next.delete(vid.videoId);
                          else next.add(vid.videoId);
                          return next;
                        })
                      }
                      className="accent-[var(--accent)] shrink-0"
                    />
                    {vid.thumbnailUrl && /^https:\/\//i.test(vid.thumbnailUrl) && (
                      <img
                        src={vid.thumbnailUrl}
                        alt=""
                        className="w-12 h-7 object-cover rounded shrink-0 border border-[var(--border-subtle)]"
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="font-medium text-[var(--text-main)] truncate">{vid.title}</div>
                      <div className="text-[10px] font-mono-tabular text-[var(--text-muted)] truncate">
                        {vid.author}
                        {vid.durationSeconds > 0 ? ` · ${formatEta(vid.durationSeconds)}` : ''}
                      </div>
                    </div>
                  </label>
                );
              })
            )}
          </div>
        </div>
      )}

      <div className="space-y-1.5 pt-1 border-t border-[var(--border-subtle)]">
        <label htmlFor="playlist-save-dir" className="text-[11px] font-medium text-[var(--text-secondary)]">
          Save To Folder
        </label>
        <div className="flex gap-2">
          <input
            id="playlist-save-dir"
            type="text"
            value={destinationDir}
            onChange={(e) => onChangeDestinationDir(e.target.value)}
            className="flex-1 min-w-0 h-8 px-2.5 rounded-md bg-[var(--bg-input)] border border-[var(--border)] font-mono-tabular text-[var(--text-main)] focus:outline-none focus:border-[var(--accent)]"
          />
          <button
            type="button"
            onClick={onOpenFolderPicker}
            className="vk-btn h-8 px-3 rounded-md bg-[var(--bg-secondary)] border border-[var(--border)] hover:bg-[var(--bg-hover)] text-[var(--text-main)] flex items-center gap-1.5 shrink-0"
          >
            <FolderOpen className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>Browse…</span>
          </button>
        </div>
      </div>
    </div>
  );
}

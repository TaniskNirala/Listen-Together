import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  Check,
  Languages,
  Loader2,
  MessageSquareQuote,
  Music2,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import {
  findActiveLyricLineIndex,
  getLyricsLanguageLabel,
  LYRICS_LANGUAGE_OPTIONS,
  LYRICS_LANGUAGE_STORAGE_KEY,
  parseLyricsLanguage,
} from '../shared/lyrics';
import { formatDuration } from '../shared/sync';
import type {
  ChatLyricTag,
  LyricsLanguageCode,
  LyricsPayload,
  LyricVerse,
  Track,
} from '../shared/types';

interface LyricsStageProps {
  track: Track;
  displayPosSec: number;
  canSeek?: boolean;
  onSeekToTimestamp?: (sec: number) => void;
  onTagVerse: (tag: ChatLyricTag) => void;
}

interface ActiveLyricsQuery {
  title: string;
  artist: string;
  durationSec: number;
  youtubeId?: string;
}

function readStoredLyricsLanguage(): LyricsLanguageCode {
  try {
    return parseLyricsLanguage(window.localStorage.getItem(LYRICS_LANGUAGE_STORAGE_KEY));
  } catch {
    return 'auto';
  }
}

export function LyricsStage({
  track,
  displayPosSec,
  canSeek = false,
  onSeekToTimestamp,
  onTagVerse,
}: LyricsStageProps) {
  const [lyrics, setLyrics] = useState<LyricsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [autoScroll, setAutoScroll] = useState(true);
  const [language, setLanguage] = useState<LyricsLanguageCode>(() => readStoredLyricsLanguage());
  const [showOriginal, setShowOriginal] = useState(true);
  const [justTaggedVerseId, setJustTaggedVerseId] = useState<string | null>(null);
  const [showManualSearch, setShowManualSearch] = useState(false);
  const [manualTitle, setManualTitle] = useState(track.title);
  const [manualArtist, setManualArtist] = useState(track.artist);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [activeQuery, setActiveQuery] = useState<ActiveLyricsQuery>({
    title: track.title,
    artist: track.artist,
    durationSec: track.durationSec,
    youtubeId: track.youtubeId,
  });

  const verseRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const lastScrolledVerseRef = useRef<string | null>(null);
  const taggedTimerRef = useRef<number | null>(null);

  // Sync activeQuery when the playing track changes
  useEffect(() => {
    setShowManualSearch(false);
    setManualTitle(track.title);
    setManualArtist(track.artist);
    setJustTaggedVerseId(null);
    lastScrolledVerseRef.current = null;
    setActiveQuery((prev) =>
      prev.title === track.title &&
      prev.artist === track.artist &&
      prev.durationSec === track.durationSec &&
      prev.youtubeId === track.youtubeId
        ? prev
        : {
            title: track.title,
            artist: track.artist,
            durationSec: track.durationSec,
            youtubeId: track.youtubeId,
          }
    );
  }, [track.youtubeId, track.title, track.artist, track.durationSec]);

  // Fetch lyrics whenever activeQuery, selected language, or manual retry changes
  useEffect(() => {
    let cancelled = false;
    lastScrolledVerseRef.current = null;

    const run = async () => {
      setLoading(true);
      setError(null);
      try {
        const qs = new URLSearchParams({
          title: activeQuery.title,
          artist: activeQuery.artist,
          durationSec: String(Math.round(activeQuery.durationSec || 0)),
          lang: language,
        });
        if (activeQuery.youtubeId) {
          qs.set('youtubeId', activeQuery.youtubeId);
        }
        const data = await apiFetch<{ lyrics: LyricsPayload }>(`/api/music/lyrics?${qs.toString()}`);
        if (!cancelled) {
          setLyrics(data.lyrics);
        }
      } catch {
        if (!cancelled) {
          setError('Could not load lyrics right now.');
          setLyrics(null);
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [activeQuery, language, reloadNonce]);

  useEffect(() => {
    return () => {
      if (taggedTimerRef.current) window.clearTimeout(taggedTimerRef.current);
    };
  }, []);

  const handleLanguageChange = (nextRaw: string) => {
    const next = parseLyricsLanguage(nextRaw);
    setLanguage(next);
    try {
      window.localStorage.setItem(LYRICS_LANGUAGE_STORAGE_KEY, next);
    } catch {
      // Ignore storage failures in restricted contexts
    }
  };

  // Flatten all lines in verse order so we know which line & verse is currently singing
  const { flatLines, lineIndexToVerseId } = useMemo(() => {
    if (!lyrics?.verses?.length) {
      return { flatLines: [], lineIndexToVerseId: new Map<number, string>() };
    }
    const flat: Array<{ timeSec: number | null; text: string }> = [];
    const map = new Map<number, string>();
    for (const verse of lyrics.verses) {
      for (const line of verse.lines) {
        map.set(flat.length, verse.id);
        flat.push(line);
      }
    }
    return { flatLines: flat, lineIndexToVerseId: map };
  }, [lyrics]);

  const activeFlatLineIndex = useMemo(() => {
    if (!lyrics?.synced || flatLines.length === 0) return -1;
    return findActiveLyricLineIndex(flatLines, displayPosSec);
  }, [lyrics?.synced, flatLines, displayPosSec]);

  const activeVerseId =
    activeFlatLineIndex >= 0 ? lineIndexToVerseId.get(activeFlatLineIndex) ?? null : null;

  useEffect(() => {
    if (!autoScroll || !activeVerseId || lastScrolledVerseRef.current === activeVerseId) return;
    const node = verseRefs.current.get(activeVerseId);
    const container = scrollContainerRef.current;
    if (!node || !container) return;
    lastScrolledVerseRef.current = activeVerseId;
    const targetTop = Math.max(
      0,
      node.offsetTop - container.clientHeight / 2 + node.clientHeight / 2
    );
    container.scrollTo({ top: targetTop, behavior: 'smooth' });
  }, [autoScroll, activeVerseId]);

  const handleTagVerseClick = (verse: LyricVerse) => {
    const activeLang = lyrics?.language || language;
    const verseLabel =
      lyrics?.translated && activeLang !== 'original' && activeLang !== 'auto'
        ? `${verse.label} · ${getLyricsLanguageLabel(activeLang)}`
        : verse.label;

    onTagVerse({
      verseText: verse.text,
      trackTitle: track.title,
      trackArtist: track.artist,
      youtubeId: track.youtubeId,
      timestampSec: verse.startSec !== null ? Math.floor(verse.startSec) : null,
      verseLabel,
    });
    setJustTaggedVerseId(verse.id);
    if (taggedTimerRef.current) window.clearTimeout(taggedTimerRef.current);
    taggedTimerRef.current = window.setTimeout(() => setJustTaggedVerseId(null), 1600);
  };

  const handleManualSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    const t = manualTitle.trim();
    if (!t) return;
    setShowManualSearch(false);
    setActiveQuery({
      title: t,
      artist: manualArtist.trim(),
      durationSec: track.durationSec,
    });
  };

  let runningLineIdx = 0;

  return (
    <div
      data-testid="lyrics-stage"
      className="absolute inset-0 z-10 flex flex-col overflow-hidden bg-[#0D111A]"
    >
      {/* Subtle Blurred Artwork Ambience */}
      {track.thumbnailUrl && (
        <img
          src={track.thumbnailUrl}
          alt=""
          aria-hidden="true"
          referrerPolicy="no-referrer"
          className="pointer-events-none absolute inset-0 h-full w-full scale-125 object-cover opacity-15 blur-3xl"
        />
      )}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-gradient-to-b from-[#0B0E14]/92 via-[#0D121D]/88 to-[#0B0E14]/95"
      />

      {/* Compact Lyrics Stage Header */}
      <div className="relative z-10 flex items-center justify-between gap-2 border-b border-white/10 px-3 py-2.5 sm:px-5">
        <div className="flex min-w-0 items-center gap-2 text-xs">
          <span className="truncate font-medium text-slate-200">
            {lyrics?.found ? lyrics.trackName : track.title}
          </span>
          {lyrics?.found && lyrics.synced && (
            <span className="hidden shrink-0 items-center gap-1 text-[11px] font-medium text-orange-400 sm:inline-flex">
              <Sparkles className="h-3 w-3" aria-hidden="true" />
              Synced
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {/* Lyrics Language Selector */}
          <div className="relative flex h-7 items-center rounded-lg border border-white/10 bg-white/5 px-1.5 text-[11px] text-slate-200 transition-colors hover:border-white/20 hover:bg-white/10">
            <Languages className="mr-1 h-3.5 w-3.5 shrink-0 text-orange-400" aria-hidden="true" />
            <select
              data-testid="lyrics-lang-select"
              aria-label="Lyrics language"
              value={language}
              onChange={(e) => handleLanguageChange(e.target.value)}
              className="h-full max-w-[104px] cursor-pointer bg-transparent pr-1 text-[11px] font-medium text-slate-100 focus:outline-none sm:max-w-[128px]"
            >
              {LYRICS_LANGUAGE_OPTIONS.map((opt) => (
                <option
                  key={opt.code}
                  value={opt.code}
                  className="bg-[#131822] text-slate-100"
                >
                  {opt.code === 'auto'
                    ? 'Auto (Eng / Hindi / Hinglish)'
                    : opt.code === 'original' || opt.label === opt.nativeLabel
                    ? opt.label
                    : `${opt.label} (${opt.nativeLabel})`}
                </option>
              ))}
            </select>
          </div>

          {/* Toggle original lyric line underneath translated lyrics */}
          {lyrics?.found && lyrics.translated && (
            <button
              type="button"
              data-testid="lyrics-show-original-toggle"
              onClick={() => setShowOriginal((prev) => !prev)}
              aria-pressed={showOriginal}
              title={showOriginal ? 'Hide original lyrics line' : 'Show original lyrics line'}
              className={`inline-flex h-7 items-center rounded-lg px-2 text-[11px] font-medium transition-colors ${
                showOriginal
                  ? 'bg-white/15 text-slate-100'
                  : 'bg-white/5 text-slate-400 hover:bg-white/10 hover:text-slate-200'
              }`}
            >
              Original
            </button>
          )}

          {lyrics?.found && lyrics.synced && (
            <button
              type="button"
              onClick={() => setAutoScroll((prev) => !prev)}
              aria-pressed={autoScroll}
              className={`hidden h-7 items-center rounded-lg px-2 text-[11px] font-medium transition-colors sm:inline-flex ${
                autoScroll
                  ? 'bg-orange-500/20 text-orange-300'
                  : 'bg-white/5 text-slate-400 hover:bg-white/10 hover:text-slate-200'
              }`}
            >
              Auto-scroll
            </button>
          )}
          <button
            type="button"
            data-testid="lyrics-manual-search-toggle"
            onClick={() => setShowManualSearch((prev) => !prev)}
            aria-label={showManualSearch ? 'Close lyrics search' : 'Search different lyrics'}
            title="Search different title or artist"
            className={`inline-flex h-7 w-7 items-center justify-center rounded-lg transition-colors ${
              showManualSearch
                ? 'bg-white/15 text-white'
                : 'bg-white/5 text-slate-400 hover:bg-white/10 hover:text-slate-200'
            }`}
          >
            {showManualSearch ? (
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Search className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {/* Optional Manual Search Refinement Drawer */}
      {showManualSearch && (
        <form
          onSubmit={handleManualSearchSubmit}
          className="relative z-10 flex flex-wrap items-center gap-2 border-b border-white/10 bg-[#0B0E14]/90 px-4 py-2.5 sm:px-5"
        >
          <input
            type="text"
            value={manualTitle}
            onChange={(e) => setManualTitle(e.target.value)}
            placeholder="Song title"
            aria-label="Lyrics search song title"
            className="h-8 min-w-[120px] flex-1 rounded-lg border border-white/15 bg-[#131822] px-2.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-orange-500 focus:outline-none"
          />
          <input
            type="text"
            value={manualArtist}
            onChange={(e) => setManualArtist(e.target.value)}
            placeholder="Artist (optional)"
            aria-label="Lyrics search artist"
            className="h-8 min-w-[110px] flex-1 rounded-lg border border-white/15 bg-[#131822] px-2.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-orange-500 focus:outline-none"
          />
          <button
            type="submit"
            className="inline-flex h-8 shrink-0 items-center rounded-lg bg-orange-600 px-3 text-xs font-semibold text-white transition-colors hover:bg-orange-500"
          >
            Search
          </button>
        </form>
      )}

      {/* Scrollable Lyrics Content */}
      <div
        ref={scrollContainerRef}
        className="relative z-10 flex-1 overflow-y-auto px-4 py-3 sm:px-5"
      >
        {loading ? (
          <div className="flex h-full flex-col items-center justify-center gap-2.5 text-slate-400">
            <Loader2 className="h-5 w-5 animate-spin text-orange-400" aria-hidden="true" />
            <p className="text-xs">
              {language === 'original' || language === 'auto'
                ? 'Loading lyrics...'
                : `Translating lyrics to ${getLyricsLanguageLabel(language)}...`}
            </p>
          </div>
        ) : error ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
            <p className="text-sm font-medium text-slate-200">{error}</p>
            <button
              type="button"
              onClick={() => setReloadNonce((n) => n + 1)}
              className="mt-1 inline-flex h-8 items-center rounded-lg border border-white/15 bg-white/5 px-3 text-xs font-medium text-slate-200 transition-colors hover:bg-white/10"
            >
              Try again
            </button>
          </div>
        ) : !lyrics?.found ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-4 text-center">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/5 text-slate-400">
              <Music2 className="h-5 w-5" aria-hidden="true" />
            </div>
            <p className="font-display text-sm font-semibold text-slate-100">
              Lyrics not found for this video
            </p>
            <p className="max-w-xs text-xs text-slate-400">
              Try searching with a cleaner song title and artist name.
            </p>
            {!showManualSearch && (
              <button
                type="button"
                onClick={() => setShowManualSearch(true)}
                className="mt-1 inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3 text-xs font-medium text-slate-200 transition-colors hover:bg-white/10"
              >
                <Search className="h-3.5 w-3.5" aria-hidden="true" />
                Search lyrics
              </button>
            )}
          </div>
        ) : lyrics.instrumental ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
            <Music2 className="h-6 w-6 text-slate-400" aria-hidden="true" />
            <p className="font-display text-sm font-semibold text-slate-100">Instrumental track</p>
            <p className="text-xs text-slate-400">This song does not have vocal lyrics.</p>
          </div>
        ) : (
          <div className="space-y-2.5 pb-2">
            {lyrics.fallbackReason === 'hinglish_default' && (
              <div
                data-testid="lyrics-fallback-banner"
                className="flex items-center justify-between gap-2 rounded-lg border border-orange-500/25 bg-orange-500/10 px-3 py-1.5 text-[11px] text-orange-200"
              >
                <span>English &amp; Hindi not available — showing Hinglish by default.</span>
                <button
                  type="button"
                  onClick={() => handleLanguageChange('original')}
                  className="shrink-0 font-semibold text-orange-300 underline-offset-2 hover:underline"
                >
                  Original
                </button>
              </div>
            )}
            {lyrics.fallbackReason === 'hinglish_fallback' && (
              <div
                data-testid="lyrics-fallback-banner"
                className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-200"
              >
                <span>
                  {getLyricsLanguageLabel(language)} translation temporarily unavailable — showing
                  Hinglish.
                </span>
                <button
                  type="button"
                  onClick={() => setReloadNonce((n) => n + 1)}
                  className="shrink-0 font-semibold text-amber-300 underline-offset-2 hover:underline"
                >
                  Retry
                </button>
              </div>
            )}
            {lyrics.fallbackReason === 'translation_unavailable' && (
              <div
                data-testid="lyrics-fallback-banner"
                className="flex items-center justify-between gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-200"
              >
                <span>
                  Could not translate to {getLyricsLanguageLabel(language)} right now.
                </span>
                <button
                  type="button"
                  onClick={() => setReloadNonce((n) => n + 1)}
                  className="shrink-0 font-semibold text-amber-300 underline-offset-2 hover:underline"
                >
                  Retry
                </button>
              </div>
            )}
            {lyrics.verses.map((verse, vIdx) => {
              const isVerseActive = activeVerseId === verse.id;
              const isJustTagged = justTaggedVerseId === verse.id;
              const verseStartIndex = runningLineIdx;
              runningLineIdx += verse.lines.length;

              return (
                <div
                  key={verse.id}
                  ref={(node) => {
                    if (node) verseRefs.current.set(verse.id, node);
                    else verseRefs.current.delete(verse.id);
                  }}
                  data-testid={`lyric-verse-${vIdx}`}
                  className={`group rounded-xl border px-3.5 py-2.5 transition-colors ${
                    isVerseActive
                      ? 'border-orange-500/40 bg-orange-500/10'
                      : 'border-white/[0.06] bg-white/[0.03] hover:border-white/15 hover:bg-white/[0.06]'
                  }`}
                >
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-[11px]">
                      <span
                        className={`font-semibold ${
                          isVerseActive ? 'text-orange-400' : 'text-slate-400'
                        }`}
                      >
                        {verse.label}
                      </span>
                      {verse.startSec !== null &&
                        (canSeek && onSeekToTimestamp ? (
                          <button
                            type="button"
                            onClick={() => onSeekToTimestamp(Math.floor(verse.startSec!))}
                            title={`Jump song to ${formatDuration(verse.startSec)}`}
                            className="font-mono text-[11px] text-slate-400 tabular-nums transition-colors hover:text-orange-400"
                          >
                            {formatDuration(verse.startSec)}
                          </button>
                        ) : (
                          <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                            {formatDuration(verse.startSec)}
                          </span>
                        ))}
                    </div>

                    <button
                      type="button"
                      data-testid={`tag-verse-btn-${vIdx}`}
                      onClick={() => handleTagVerseClick(verse)}
                      aria-label={`Tag ${verse.label} in chat`}
                      className={`inline-flex h-7 items-center gap-1.5 rounded-lg px-2.5 text-[11px] font-semibold transition-colors ${
                        isJustTagged
                          ? 'bg-emerald-500/20 text-emerald-300'
                          : 'bg-white/[0.07] text-slate-200 hover:bg-orange-500/25 hover:text-orange-200'
                      }`}
                    >
                      {isJustTagged ? (
                        <>
                          <Check className="h-3 w-3" aria-hidden="true" />
                          Tagged
                        </>
                      ) : (
                        <>
                          <MessageSquareQuote className="h-3 w-3" aria-hidden="true" />
                          Tag in chat
                        </>
                      )}
                    </button>
                  </div>

                  <div className="space-y-1.5">
                    {verse.lines.map((line, lIdx) => {
                      const flatIdx = verseStartIndex + lIdx;
                      const isLineActive = lyrics.synced && flatIdx === activeFlatLineIndex;
                      const isLinePast =
                        lyrics.synced && activeFlatLineIndex >= 0 && flatIdx < activeFlatLineIndex;
                      const hasOriginalSubline =
                        showOriginal &&
                        Boolean(line.originalText) &&
                        line.originalText !== line.text;

                      return (
                        <div key={`${verse.id}-${lIdx}`}>
                          <p
                            className={`text-sm leading-relaxed transition-colors ${
                              isLineActive
                                ? 'font-semibold text-white'
                                : isLinePast
                                ? 'text-slate-400'
                                : 'text-slate-200'
                            }`}
                          >
                            {line.text}
                          </p>
                          {hasOriginalSubline && (
                            <p
                              data-testid={`lyric-original-line-${vIdx}-${lIdx}`}
                              className="text-[11px] leading-snug text-slate-400/75"
                            >
                              {line.originalText}
                            </p>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

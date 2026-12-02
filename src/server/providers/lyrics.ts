import {
  buildLyricsSearchCandidates,
  groupLinesIntoVerses,
  parsePlainLyrics,
  parseSyncedLrc,
} from '../../shared/lyrics';
import type { LyricsPayload } from '../../shared/types';
import { logger } from '../logger';
import { getCachedLookup, setCachedLookup } from './cache';

const LRCLIB_ORIGIN = 'https://lrclib.net';
const LYRICS_FETCH_TIMEOUT_MS = 6000;
const LYRICS_FOUND_TTL_SEC = 60 * 60 * 24 * 7; // 7 days
const LYRICS_MISS_TTL_SEC = 60 * 15; // 15 minutes

interface LrcLibRecord {
  id?: number;
  trackName?: string;
  artistName?: string;
  duration?: number;
  instrumental?: boolean;
  plainLyrics?: string | null;
  syncedLyrics?: string | null;
}

async function fetchLrcLibJson<T>(pathname: string, params: URLSearchParams): Promise<T | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LYRICS_FETCH_TIMEOUT_MS);
  try {
    const url = `${LRCLIB_ORIGIN}${pathname}?${params.toString()}`;
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'PulseRoom/1.0 (https://pulseroom.app)',
      },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function buildPayloadFromRecord(
  record: LrcLibRecord,
  fallbackTitle: string,
  fallbackArtist: string
): LyricsPayload | null {
  if (record.instrumental && !record.syncedLyrics && !record.plainLyrics) {
    return {
      found: true,
      synced: false,
      instrumental: true,
      trackName: (record.trackName || fallbackTitle).slice(0, 160),
      artistName: (record.artistName || fallbackArtist).slice(0, 120),
      source: 'lrclib',
      verses: [],
      lines: [],
    };
  }

  const syncedLines = record.syncedLyrics ? parseSyncedLrc(record.syncedLyrics) : [];
  if (syncedLines.length > 0) {
    return {
      found: true,
      synced: true,
      instrumental: false,
      trackName: (record.trackName || fallbackTitle).slice(0, 160),
      artistName: (record.artistName || fallbackArtist).slice(0, 120),
      source: 'lrclib',
      verses: groupLinesIntoVerses(syncedLines, true),
      lines: syncedLines,
    };
  }

  const plainLines = record.plainLyrics ? parsePlainLyrics(record.plainLyrics) : [];
  const plainVerses = groupLinesIntoVerses(plainLines, false);
  if (plainVerses.length > 0) {
    return {
      found: true,
      synced: false,
      instrumental: false,
      trackName: (record.trackName || fallbackTitle).slice(0, 160),
      artistName: (record.artistName || fallbackArtist).slice(0, 120),
      source: 'lrclib',
      verses: plainVerses,
      lines: plainLines.filter((l) => Boolean(l.text)),
    };
  }

  return null;
}

function pickBestLrcLibRecord(
  records: LrcLibRecord[],
  targetDurationSec: number
): LrcLibRecord | null {
  const usable = records.filter(
    (r) => Boolean(r && (r.syncedLyrics || r.plainLyrics || r.instrumental))
  );
  if (usable.length === 0) return null;

  usable.sort((a, b) => {
    const scoreOf = (rec: LrcLibRecord) => {
      let s = 0;
      if (rec.syncedLyrics) s += 30;
      else if (rec.plainLyrics) s += 15;
      if (targetDurationSec > 0 && typeof rec.duration === 'number' && rec.duration > 0) {
        const diff = Math.abs(rec.duration - targetDurationSec);
        if (diff <= 5) s += 20;
        else if (diff <= 15) s += 12;
        else if (diff > 60) s -= 15;
      }
      return s;
    };
    return scoreOf(b) - scoreOf(a);
  });

  return usable[0];
}

/**
 * Resolves synced or plain lyrics for a track using LRCLIB's free public API,
 * caching lookups in Postgres/PGlite to keep playback snappy and avoid redundant calls.
 */
export async function lookupTrackLyrics(params: {
  title: string;
  artist?: string;
  durationSec?: number;
  youtubeId?: string;
}): Promise<LyricsPayload> {
  const title = params.title.trim().slice(0, 200);
  const artist = (params.artist || '').trim().slice(0, 140);
  const durationSec =
    typeof params.durationSec === 'number' && Number.isFinite(params.durationSec)
      ? Math.max(0, Math.min(86_400, Math.round(params.durationSec)))
      : 0;

  const cacheKey = `lyrics:v1:${(params.youtubeId || '').toLowerCase()}:${title.toLowerCase()}:${artist.toLowerCase()}`;
  const cached = await getCachedLookup<LyricsPayload>(cacheKey);
  if (cached) return cached;

  const candidates = buildLyricsSearchCandidates(title, artist);
  let resolved: LyricsPayload | null = null;

  for (const cand of candidates) {
    // 1. Try exact match via /api/get when both trackName & artistName exist
    if (cand.trackName && cand.artistName) {
      const getParams = new URLSearchParams({
        track_name: cand.trackName,
        artist_name: cand.artistName,
      });
      if (durationSec > 0) {
        getParams.set('duration', String(durationSec));
      }
      const exact = await fetchLrcLibJson<LrcLibRecord>('/api/get', getParams);
      if (exact) {
        resolved = buildPayloadFromRecord(exact, cand.trackName, cand.artistName);
        if (resolved) break;
      }
    }

    // 2. Fallback to /api/search with structured params or combined query
    const searchParams = new URLSearchParams();
    if (cand.artistName) {
      searchParams.set('track_name', cand.trackName);
      searchParams.set('artist_name', cand.artistName);
    } else {
      searchParams.set('q', cand.trackName);
    }
    const list = await fetchLrcLibJson<LrcLibRecord[]>('/api/search', searchParams);
    if (Array.isArray(list) && list.length > 0) {
      const best = pickBestLrcLibRecord(list, durationSec);
      if (best) {
        resolved = buildPayloadFromRecord(best, cand.trackName, cand.artistName || artist);
        if (resolved) break;
      }
    }
  }

  const finalPayload: LyricsPayload = resolved || {
    found: false,
    synced: false,
    instrumental: false,
    trackName: title,
    artistName: artist,
    source: 'none',
    verses: [],
    lines: [],
  };

  try {
    await setCachedLookup(
      cacheKey,
      'lrclib',
      finalPayload,
      finalPayload.found ? LYRICS_FOUND_TTL_SEC : LYRICS_MISS_TTL_SEC
    );
  } catch (err) {
    logger.warn('lyrics_cache_write_failed', {
      message: err instanceof Error ? err.message : String(err),
    });
  }

  return finalPayload;
}

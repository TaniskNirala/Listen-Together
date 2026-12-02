import {
  applyTranslatedLinesToPayload,
  buildLyricsSearchCandidates,
  buildTranslationBatches,
  detectLyricsScriptLanguage,
  groupLinesIntoVerses,
  parseLyricsLanguage,
  parsePlainLyrics,
  parseSyncedLrc,
} from '../../shared/lyrics';
import type { LyricsLanguageCode, LyricsPayload } from '../../shared/types';
import { logger } from '../logger';
import { getCachedLookup, setCachedLookup } from './cache';

const LRCLIB_ORIGIN = 'https://lrclib.net';
const MYMEMORY_ORIGIN = 'https://api.mymemory.translated.net';
const LYRICS_FETCH_TIMEOUT_MS = 6000;
const TRANSLATE_FETCH_TIMEOUT_MS = 6000;
const LYRICS_FOUND_TTL_SEC = 60 * 60 * 24 * 7; // 7 days
const LYRICS_MISS_TTL_SEC = 60 * 15; // 15 minutes
const TRANSLATE_CONCURRENCY = 3;

interface LrcLibRecord {
  id?: number;
  trackName?: string;
  artistName?: string;
  duration?: number;
  instrumental?: boolean;
  plainLyrics?: string | null;
  syncedLyrics?: string | null;
}

interface MyMemoryResponse {
  responseStatus?: number;
  responseData?: {
    translatedText?: string;
    detectedLanguage?: string;
  };
}

function toMyMemoryLangCode(code: Exclude<LyricsLanguageCode, 'original'>): string {
  if (code === 'zh') return 'zh-CN';
  return code;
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

async function fetchMyMemoryTranslation(
  text: string,
  sourceLang: string,
  targetLang: Exclude<LyricsLanguageCode, 'original'>
): Promise<{ translatedText: string; detectedLanguage: string | null } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TRANSLATE_FETCH_TIMEOUT_MS);
  try {
    const params = new URLSearchParams({
      q: text,
      langpair: `${sourceLang}|${toMyMemoryLangCode(targetLang)}`,
    });
    const url = `${MYMEMORY_ORIGIN}/get?${params.toString()}`;
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'PulseRoom/1.0 (https://pulseroom.app)',
      },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as MyMemoryResponse;
    if (data.responseStatus !== 200) return null;
    const translated = data.responseData?.translatedText;
    if (typeof translated !== 'string' || !translated.trim()) return null;
    if (/MYMEMORY WARNING/i.test(translated)) return null;
    const detected =
      typeof data.responseData?.detectedLanguage === 'string' &&
      data.responseData.detectedLanguage.trim()
        ? data.responseData.detectedLanguage.trim().toLowerCase()
        : null;
    return { translatedText: translated, detectedLanguage: detected };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function translateLyricsPayload(
  base: LyricsPayload,
  targetLang: Exclude<LyricsLanguageCode, 'original'>,
  baseCacheSuffix: string
): Promise<LyricsPayload> {
  if (!base.found || base.instrumental || base.lines.length === 0) {
    return { ...base, language: targetLang, translated: false };
  }

  const trCacheKey = `lyrics:v2:tr:${baseCacheSuffix}:${targetLang}`;
  const cachedTr = await getCachedLookup<LyricsPayload>(trCacheKey);
  if (cachedTr) return cachedTr;

  const scriptLang = detectLyricsScriptLanguage(base.lines);
  if (scriptLang && scriptLang === targetLang) {
    return {
      ...base,
      language: targetLang,
      detectedLanguage: scriptLang,
      translated: false,
    };
  }

  const sourceLang = scriptLang || 'autodetect';
  const batches = buildTranslationBatches(base.lines, 420, 120);
  if (batches.length === 0) {
    return { ...base, language: targetLang, translated: false };
  }

  const translations = new Map<string, string>();
  let detectedLanguage: string | null = scriptLang;
  let nextBatchIndex = 0;
  let singleLineFallbackBudget = 10;

  const worker = async () => {
    while (nextBatchIndex < batches.length) {
      const idx = nextBatchIndex;
      nextBatchIndex += 1;
      const batch = batches[idx];
      if (!batch || batch.length === 0) continue;

      const joined = batch.join('\n');
      const res = await fetchMyMemoryTranslation(joined, sourceLang, targetLang);
      if (!res) continue;

      if (!detectedLanguage && res.detectedLanguage) {
        detectedLanguage = res.detectedLanguage;
      }

      const splitLines = res.translatedText
        .replace(/\r\n?/g, '\n')
        .split('\n')
        .map((line) => line.trim());

      if (splitLines.length === batch.length) {
        for (let i = 0; i < batch.length; i++) {
          if (splitLines[i]) {
            translations.set(batch[i], splitLines[i]);
          }
        }
      } else if (batch.length === 1 && res.translatedText.trim()) {
        translations.set(batch[0], res.translatedText.trim());
      } else if (singleLineFallbackBudget > 0) {
        // Line count shifted inside a multi-line batch: translate lines individually within budget
        // so synced timestamps never drift out of alignment.
        for (const originalLine of batch) {
          if (singleLineFallbackBudget <= 0) break;
          singleLineFallbackBudget -= 1;
          const singleRes = await fetchMyMemoryTranslation(originalLine, sourceLang, targetLang);
          if (singleRes?.translatedText.trim()) {
            translations.set(originalLine, singleRes.translatedText.trim());
          }
        }
      }
    }
  };

  const workers = Array.from(
    { length: Math.min(TRANSLATE_CONCURRENCY, batches.length) },
    () => worker()
  );
  await Promise.all(workers);

  const translatedPayload = applyTranslatedLinesToPayload(
    base,
    translations,
    targetLang,
    detectedLanguage
  );

  if (translatedPayload.translated || (detectedLanguage && detectedLanguage.startsWith(targetLang))) {
    try {
      await setCachedLookup(trCacheKey, 'mymemory', translatedPayload, LYRICS_FOUND_TTL_SEC);
    } catch (err) {
      logger.warn('lyrics_translation_cache_write_failed', {
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return translatedPayload;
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
      language: 'original',
      translated: false,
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
      language: 'original',
      translated: false,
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
      language: 'original',
      translated: false,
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
 * optionally translates them into the requested target language via MyMemory,
 * and caches both original & translated payloads in Postgres/PGlite.
 */
export async function lookupTrackLyrics(params: {
  title: string;
  artist?: string;
  durationSec?: number;
  youtubeId?: string;
  lang?: LyricsLanguageCode;
}): Promise<LyricsPayload> {
  const title = params.title.trim().slice(0, 200);
  const artist = (params.artist || '').trim().slice(0, 140);
  const durationSec =
    typeof params.durationSec === 'number' && Number.isFinite(params.durationSec)
      ? Math.max(0, Math.min(86_400, Math.round(params.durationSec)))
      : 0;
  const targetLang = parseLyricsLanguage(params.lang);

  const baseCacheSuffix = `${(params.youtubeId || '').toLowerCase()}:${title.toLowerCase()}:${artist.toLowerCase()}`;
  const cacheKey = `lyrics:v1:${baseCacheSuffix}`;

  let basePayload = await getCachedLookup<LyricsPayload>(cacheKey);

  if (!basePayload) {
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

    basePayload = resolved || {
      found: false,
      synced: false,
      instrumental: false,
      trackName: title,
      artistName: artist,
      source: 'none',
      verses: [],
      lines: [],
      language: 'original',
      translated: false,
    };

    try {
      await setCachedLookup(
        cacheKey,
        'lrclib',
        basePayload,
        basePayload.found ? LYRICS_FOUND_TTL_SEC : LYRICS_MISS_TTL_SEC
      );
    } catch (err) {
      logger.warn('lyrics_cache_write_failed', {
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (targetLang !== 'original' && basePayload.found && !basePayload.instrumental) {
    return translateLyricsPayload(basePayload, targetLang, baseCacheSuffix);
  }

  return {
    ...basePayload,
    language: 'original',
    translated: false,
  };
}

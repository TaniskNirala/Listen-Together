import {
  applyTranslatedLinesToPayload,
  buildLyricsSearchCandidates,
  buildTranslationBatches,
  containsDevanagari,
  detectLyricsLanguageHint,
  detectLyricsScriptLanguage,
  groupLinesIntoVerses,
  parseLyricsLanguage,
  parsePlainLyrics,
  parseSyncedLrc,
  transliterateDevanagariToHinglish,
} from '../../shared/lyrics';
import type { LyricsFallbackReason, LyricsLanguageCode, LyricsPayload } from '../../shared/types';
import { logger } from '../logger';
import { getCachedLookup, setCachedLookup } from './cache';

const LRCLIB_ORIGIN = 'https://lrclib.net';
const MOZHI_ORIGIN = 'https://mozhi.aryak.me';
const MYMEMORY_ORIGIN = 'https://api.mymemory.translated.net';
const GOOGLE_GTX_ORIGIN = 'https://translate.googleapis.com';
const LYRICS_FETCH_TIMEOUT_MS = 6000;
const TRANSLATE_FETCH_TIMEOUT_MS = 5500;
const GOOGLE_FETCH_TIMEOUT_MS = 3500;
const LYRICS_FOUND_TTL_SEC = 60 * 60 * 24 * 7; // 7 days
const LYRICS_MISS_TTL_SEC = 60 * 15; // 15 minutes
const TRANSLATE_CONCURRENCY = 3;

type DirectTranslateTarget = Exclude<LyricsLanguageCode, 'auto' | 'original' | 'hinglish'>;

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
  responseStatus?: number | string;
  quotaFinished?: boolean;
  responseData?: {
    translatedText?: string;
    detectedLanguage?: string;
  };
}

interface MozhiResponse {
  'translated-text'?: string;
  detected?: string;
  source_language?: string;
}

function toExternalLangCode(code: DirectTranslateTarget, provider: 'mymemory' | 'mozhi' | 'google'): string {
  if (code === 'zh') {
    if (provider === 'mozhi') return 'zh-Hans';
    return 'zh-CN';
  }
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

async function fetchMozhiTranslation(
  text: string,
  sourceLang: string | null,
  targetLang: DirectTranslateTarget
): Promise<{ translatedText: string; detectedLanguage: string | null } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TRANSLATE_FETCH_TIMEOUT_MS);
  try {
    const params = new URLSearchParams({
      engine: 'duckduckgo',
      from: sourceLang || 'auto',
      to: toExternalLangCode(targetLang, 'mozhi'),
      text,
    });
    const url = `${MOZHI_ORIGIN}/api/translate?${params.toString()}`;
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'PulseRoom/1.0 (https://pulseroom.app)',
      },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as MozhiResponse;
    const translated = data['translated-text'];
    if (typeof translated !== 'string' || !translated.trim()) return null;
    const detected =
      typeof data.detected === 'string' && data.detected.trim()
        ? data.detected.trim().toLowerCase()
        : typeof data.source_language === 'string' &&
          data.source_language.trim() &&
          data.source_language !== 'auto'
        ? data.source_language.trim().toLowerCase()
        : null;
    return { translatedText: translated, detectedLanguage: detected };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchMyMemoryTranslation(
  text: string,
  sourceLang: string | null,
  targetLang: DirectTranslateTarget
): Promise<{ translatedText: string; detectedLanguage: string | null } | null> {
  if (Buffer.byteLength(text, 'utf8') > 470) {
    return null;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TRANSLATE_FETCH_TIMEOUT_MS);
  try {
    const params = new URLSearchParams({
      q: text,
      langpair: `${sourceLang || 'autodetect'}|${toExternalLangCode(targetLang, 'mymemory')}`,
    });
    const contactEmail = process.env.MYMEMORY_EMAIL?.trim();
    if (contactEmail) {
      params.set('de', contactEmail);
    }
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
    if (Number(data.responseStatus) !== 200 || data.quotaFinished) return null;
    const translated = data.responseData?.translatedText;
    if (typeof translated !== 'string' || !translated.trim()) return null;
    if (/MYMEMORY WARNING|QUERY LENGTH LIMIT/i.test(translated)) return null;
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

async function fetchGoogleGtxTranslation(
  text: string,
  sourceLang: string | null,
  targetLang: DirectTranslateTarget
): Promise<{ translatedText: string; detectedLanguage: string | null } | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GOOGLE_FETCH_TIMEOUT_MS);
  try {
    const params = new URLSearchParams({
      client: 'gtx',
      sl: sourceLang || 'auto',
      tl: toExternalLangCode(targetLang, 'google'),
      dt: 't',
      q: text,
    });
    const url = `${GOOGLE_GTX_ORIGIN}/translate_a/single?${params.toString()}`;
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Mozilla/5.0 (compatible; PulseRoom/1.0)',
      },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as unknown;
    if (!Array.isArray(data) || !Array.isArray(data[0])) return null;
    const chunks: string[] = [];
    for (const seg of data[0]) {
      if (Array.isArray(seg) && typeof seg[0] === 'string') {
        chunks.push(seg[0]);
      }
    }
    const translated = chunks.join('');
    if (!translated.trim()) return null;
    const detected =
      typeof data[2] === 'string' && data[2].trim() ? data[2].trim().toLowerCase() : null;
    return { translatedText: translated, detectedLanguage: detected };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function translateTextChunkWithCascade(
  text: string,
  sourceLang: string | null,
  targetLang: DirectTranslateTarget,
  expectedLines: number
): Promise<{ lines: string[]; detectedLanguage: string | null } | null> {
  const splitClean = (raw: string) =>
    raw
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.trim());

  const providers = [
    () => fetchMozhiTranslation(text, sourceLang, targetLang),
    () => fetchMyMemoryTranslation(text, sourceLang, targetLang),
    () => fetchGoogleGtxTranslation(text, sourceLang, targetLang),
  ];

  let fallbackSingle: { lines: string[]; detectedLanguage: string | null } | null = null;

  for (const callProvider of providers) {
    const res = await callProvider();
    if (!res) continue;
    const lines = splitClean(res.translatedText);
    if (lines.length === expectedLines) {
      return { lines, detectedLanguage: res.detectedLanguage };
    }
    if (expectedLines === 1 && res.translatedText.trim()) {
      return { lines: [res.translatedText.trim()], detectedLanguage: res.detectedLanguage };
    }
    if (!fallbackSingle && lines.length > 0) {
      fallbackSingle = { lines, detectedLanguage: res.detectedLanguage };
    }
  }

  return expectedLines === 1 ? fallbackSingle : null;
}

async function translateUniqueLinesToTarget(
  base: LyricsPayload,
  sourceLang: string | null,
  targetLang: DirectTranslateTarget
): Promise<{ translations: Map<string, string>; detectedLanguage: string | null }> {
  // Size batches by UTF-8 bytes (420 bytes) so both Mozhi and MyMemory accept every batch cleanly
  const batches = buildTranslationBatches(base.lines, 420, 120);
  const translations = new Map<string, string>();
  let detectedLanguage: string | null = sourceLang;

  if (batches.length === 0) {
    return { translations, detectedLanguage };
  }

  let nextBatchIndex = 0;
  let singleLineFallbackBudget = 24;

  const worker = async () => {
    while (nextBatchIndex < batches.length) {
      const idx = nextBatchIndex;
      nextBatchIndex += 1;
      const batch = batches[idx];
      if (!batch || batch.length === 0) continue;

      const joined = batch.join('\n');
      const res = await translateTextChunkWithCascade(joined, sourceLang, targetLang, batch.length);

      if (res && res.lines.length === batch.length) {
        if (!detectedLanguage && res.detectedLanguage) {
          detectedLanguage = res.detectedLanguage;
        }
        for (let i = 0; i < batch.length; i++) {
          if (res.lines[i]) {
            translations.set(batch[i], res.lines[i]);
          }
        }
      } else if (singleLineFallbackBudget > 0) {
        // Line count shifted inside a multi-line batch: translate lines individually within budget
        // so synced timestamps never drift out of alignment.
        for (const originalLine of batch) {
          if (singleLineFallbackBudget <= 0) break;
          singleLineFallbackBudget -= 1;
          const singleRes = await translateTextChunkWithCascade(
            originalLine,
            sourceLang,
            targetLang,
            1
          );
          if (singleRes?.lines[0]) {
            if (!detectedLanguage && singleRes.detectedLanguage) {
              detectedLanguage = singleRes.detectedLanguage;
            }
            translations.set(originalLine, singleRes.lines[0]);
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

  return { translations, detectedLanguage };
}

function buildHinglishFromDevanagariPayload(
  base: LyricsPayload,
  requestedLanguage: LyricsLanguageCode,
  detectedLanguage: string | null,
  fallbackReason: LyricsFallbackReason | null
): LyricsPayload {
  const translations = new Map<string, string>();
  for (const line of base.lines) {
    const orig = (line.text || '').trim();
    if (!orig || translations.has(orig)) continue;
    if (containsDevanagari(orig)) {
      translations.set(orig, transliterateDevanagariToHinglish(orig));
    }
  }
  const payload = applyTranslatedLinesToPayload(
    base,
    translations,
    'hinglish',
    detectedLanguage || 'hi'
  );
  return {
    ...payload,
    requestedLanguage,
    fallbackReason,
  };
}

async function translateLyricsToHinglish(
  base: LyricsPayload,
  baseCacheSuffix: string,
  requestedLanguage: LyricsLanguageCode,
  fallbackReason: LyricsFallbackReason | null
): Promise<LyricsPayload> {
  const trCacheKey = `lyrics:v3:tr:${baseCacheSuffix}:hinglish`;
  const cachedTr = await getCachedLookup<LyricsPayload>(trCacheKey);
  if (cachedTr) {
    return {
      ...cachedTr,
      requestedLanguage,
      fallbackReason,
    };
  }

  const langHint = detectLyricsLanguageHint(base.lines);
  const hasDevanagari = base.lines.some((l) => containsDevanagari(l.text));

  // Case 1: Original lyrics are Devanagari Hindi -> instant, 100% reliable phonetic Hinglish!
  if (hasDevanagari) {
    const payload = buildHinglishFromDevanagariPayload(
      base,
      requestedLanguage,
      langHint || 'hi',
      fallbackReason
    );
    try {
      await setCachedLookup(trCacheKey, 'hinglish-local', payload, LYRICS_FOUND_TTL_SEC);
    } catch (err) {
      logger.warn('lyrics_translation_cache_write_failed', {
        message: err instanceof Error ? err.message : String(err),
      });
    }
    return payload;
  }

  // Case 2: Original lyrics are already Romanized Hinglish
  if (langHint === 'hinglish') {
    return {
      ...base,
      language: 'hinglish',
      requestedLanguage,
      detectedLanguage: 'hinglish',
      translated: false,
      fallbackReason,
    };
  }

  // Case 3: Another language (English, Korean, Japanese, Spanish, Punjabi, etc.) -> translate to Hindi then Romanize to Hinglish
  const scriptLang = detectLyricsScriptLanguage(base.lines);
  const { translations: hiTranslations, detectedLanguage } = await translateUniqueLinesToTarget(
    base,
    scriptLang,
    'hi'
  );

  const hinglishMap = new Map<string, string>();
  for (const [orig, hiLine] of hiTranslations.entries()) {
    const roman = containsDevanagari(hiLine) ? transliterateDevanagariToHinglish(hiLine) : hiLine;
    if (roman.trim()) {
      hinglishMap.set(orig, roman.trim());
    }
  }

  const translatedPayload = applyTranslatedLinesToPayload(
    base,
    hinglishMap,
    'hinglish',
    detectedLanguage || langHint
  );

  if (translatedPayload.translated) {
    try {
      await setCachedLookup(trCacheKey, 'hinglish-cascade', translatedPayload, LYRICS_FOUND_TTL_SEC);
    } catch (err) {
      logger.warn('lyrics_translation_cache_write_failed', {
        message: err instanceof Error ? err.message : String(err),
      });
    }
    return {
      ...translatedPayload,
      requestedLanguage,
      fallbackReason,
    };
  }

  return {
    ...translatedPayload,
    requestedLanguage,
    fallbackReason: 'translation_unavailable',
  };
}

async function translateLyricsPayload(
  base: LyricsPayload,
  requestedLang: Exclude<LyricsLanguageCode, 'original'>,
  baseCacheSuffix: string
): Promise<LyricsPayload> {
  if (!base.found || base.instrumental || base.lines.length === 0) {
    return {
      ...base,
      language: requestedLang,
      requestedLanguage: requestedLang,
      translated: false,
      fallbackReason: null,
    };
  }

  const langHint = detectLyricsLanguageHint(base.lines);
  const scriptLang = detectLyricsScriptLanguage(base.lines);

  // Smart Auto default: use English or Hindi when already natively available;
  // otherwise default automatically to Hinglish!
  if (requestedLang === 'auto') {
    if (langHint === 'en' || langHint === 'hi') {
      return {
        ...base,
        language: langHint,
        requestedLanguage: 'auto',
        detectedLanguage: langHint,
        translated: false,
        fallbackReason: null,
      };
    }
    if (langHint === 'hinglish') {
      return {
        ...base,
        language: 'hinglish',
        requestedLanguage: 'auto',
        detectedLanguage: 'hinglish',
        translated: false,
        fallbackReason: null,
      };
    }
    return translateLyricsToHinglish(base, baseCacheSuffix, 'auto', 'hinglish_default');
  }

  if (requestedLang === 'hinglish') {
    return translateLyricsToHinglish(base, baseCacheSuffix, 'hinglish', null);
  }

  const targetLang: DirectTranslateTarget = requestedLang;
  const trCacheKey = `lyrics:v3:tr:${baseCacheSuffix}:${targetLang}`;
  const cachedTr = await getCachedLookup<LyricsPayload>(trCacheKey);
  if (cachedTr) {
    return {
      ...cachedTr,
      requestedLanguage: requestedLang,
    };
  }

  // Skip redundant self-translation when script/hint already matches target
  if (scriptLang && scriptLang === targetLang) {
    return {
      ...base,
      language: targetLang,
      requestedLanguage: requestedLang,
      detectedLanguage: scriptLang,
      translated: false,
      fallbackReason: null,
    };
  }
  if (targetLang === 'en' && langHint === 'en') {
    return {
      ...base,
      language: 'en',
      requestedLanguage: requestedLang,
      detectedLanguage: 'en',
      translated: false,
      fallbackReason: null,
    };
  }

  const { translations, detectedLanguage } = await translateUniqueLinesToTarget(
    base,
    scriptLang,
    targetLang
  );

  const translatedPayload = applyTranslatedLinesToPayload(
    base,
    translations,
    targetLang,
    detectedLanguage || langHint
  );

  if (translatedPayload.translated) {
    try {
      await setCachedLookup(trCacheKey, 'cascade', translatedPayload, LYRICS_FOUND_TTL_SEC);
    } catch (err) {
      logger.warn('lyrics_translation_cache_write_failed', {
        message: err instanceof Error ? err.message : String(err),
      });
    }
    return {
      ...translatedPayload,
      requestedLanguage: requestedLang,
      fallbackReason: null,
    };
  }

  if (detectedLanguage && detectedLanguage.startsWith(targetLang)) {
    return {
      ...translatedPayload,
      requestedLanguage: requestedLang,
      fallbackReason: null,
    };
  }

  // If English or Hindi translation was unavailable and the track has Devanagari lyrics,
  // automatically fall back to readable Hinglish instead of showing untranslated failure.
  if (
    (targetLang === 'en' || targetLang === 'hi') &&
    base.lines.some((l) => containsDevanagari(l.text))
  ) {
    return buildHinglishFromDevanagariPayload(
      base,
      requestedLang,
      detectedLanguage || 'hi',
      'hinglish_fallback'
    );
  }

  return {
    ...translatedPayload,
    requestedLanguage: requestedLang,
    fallbackReason: 'translation_unavailable',
  };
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

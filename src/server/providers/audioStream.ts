import {
  buildAudioFallbackSearchQuery,
  isAllowedAudioStreamUrl,
  MIN_FALLBACK_MATCH_SCORE,
  pickBestYouTubeAudioFormat,
  scoreAudioFallbackCandidate,
  type SelectableAudioFormat,
} from '../../shared/backgroundPlayback';
import { logger } from '../logger';
import { INVIDIOUS_INSTANCES, PIPED_INSTANCES } from './youtube';

export interface ResolvedAudioStream {
  url: string;
  mimeType: string;
  contentLength: number | null;
  userAgent: string;
  expiresAtMs: number;
  source: 'youtube' | 'studio_fallback';
}

export interface AudioResolveHint {
  title?: string;
  artist?: string;
  durationSec?: number;
}

interface InnerTubeClientSpec {
  name: string;
  userAgent: string;
  client: Record<string, string | number>;
  thirdParty?: { embedUrl: string };
}

const INNERTUBE_CLIENTS: readonly InnerTubeClientSpec[] = [
  {
    name: 'ANDROID_VR',
    userAgent:
      'com.google.android.apps.youtube.vr.oculus/1.60.19 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
    client: {
      clientName: 'ANDROID_VR',
      clientVersion: '1.60.19',
      androidSdkVersion: 32,
      hl: 'en',
      gl: 'US',
    },
  },
  {
    name: 'ANDROID',
    userAgent: 'com.google.android.youtube/20.10.38 (Linux; U; Android 15) gzip',
    client: {
      clientName: 'ANDROID',
      clientVersion: '20.10.38',
      androidSdkVersion: 35,
      hl: 'en',
      gl: 'US',
    },
  },
  {
    name: 'TVHTML5_SIMPLY_EMBEDDED_PLAYER',
    userAgent:
      'Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 TV Safari/537.36',
    client: {
      clientName: 'TVHTML5_SIMPLY_EMBEDDED_PLAYER',
      clientVersion: '2.0',
      hl: 'en',
      gl: 'US',
    },
    thirdParty: { embedUrl: 'https://www.youtube.com/' },
  },
  {
    name: 'IOS',
    userAgent: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)',
    client: {
      clientName: 'IOS',
      clientVersion: '20.10.4',
      deviceMake: 'Apple',
      deviceModel: 'iPhone16,2',
      osName: 'iPhone',
      osVersion: '18.3.2.22D82',
      hl: 'en',
      gl: 'US',
    },
  },
];

const STREAM_CACHE_TTL_MS = 15 * 60 * 1000;
const FALLBACK_CACHE_TTL_MS = 60 * 60 * 1000;
const STREAM_CACHE_MAX_ENTRIES = 200;
const RESOLVE_TIMEOUT_MS = 3400;
const PROBE_TIMEOUT_MS = 1800;
const WEB_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

const streamCache = new Map<string, ResolvedAudioStream>();
const inFlightResolutions = new Map<string, Promise<ResolvedAudioStream | null>>();

function normalizeAudioMimeType(rawMimeType: string): string {
  const base = rawMimeType.split(';')[0]?.trim().toLowerCase() || '';
  if (base === 'audio/mp4' || base === 'audio/webm' || base === 'audio/mpeg' || base === 'audio/ogg') {
    return base;
  }
  return 'audio/mp4';
}

/**
 * Verifies with a tiny 2-byte Range GET that an upstream allowlisted audio URL actually serves
 * playable bytes instead of returning HTTP 403/404 or an HTML error wall.
 */
async function verifyAudioStreamPlayable(url: string, userAgent: string): Promise<boolean> {
  if (!isAllowedAudioStreamUrl(url)) return false;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        'User-Agent': userAgent,
        Range: 'bytes=0-1',
      },
      redirect: 'follow',
      signal: controller.signal,
    });
    const finalUrl = res.url || url;
    if (!isAllowedAudioStreamUrl(finalUrl)) {
      await res.body?.cancel().catch(() => {});
      return false;
    }
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    const ok =
      (res.ok || res.status === 206) &&
      !ct.startsWith('text/') &&
      !ct.includes('json');
    await res.body?.cancel().catch(() => {});
    return ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

async function resolveWithInnerTubeClient(
  youtubeId: string,
  spec: InnerTubeClientSpec
): Promise<ResolvedAudioStream | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), RESOLVE_TIMEOUT_MS);
  try {
    const contextPayload: Record<string, unknown> = { client: spec.client };
    if (spec.thirdParty) {
      contextPayload.thirdParty = spec.thirdParty;
    }

    const response = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': spec.userAgent,
      },
      body: JSON.stringify({
        videoId: youtubeId,
        context: contextPayload,
        contentCheckOk: true,
        racyCheckOk: true,
      }),
      signal: controller.signal,
    });

    if (!response.ok) return null;
    const data = (await response.json()) as {
      playabilityStatus?: { status?: string };
      streamingData?: {
        expiresInSeconds?: string;
        adaptiveFormats?: SelectableAudioFormat[];
      };
    };

    if (data.playabilityStatus?.status !== 'OK') return null;

    const formats = data.streamingData?.adaptiveFormats;
    if (!Array.isArray(formats) || formats.length === 0) return null;

    const best = pickBestYouTubeAudioFormat(formats);
    if (!best?.url || !best.mimeType) return null;

    const playable = await verifyAudioStreamPlayable(best.url, spec.userAgent);
    if (!playable) return null;

    const parsedLength = best.contentLength ? Number(best.contentLength) : NaN;
    const upstreamExpirySec = Number(data.streamingData?.expiresInSeconds || 0);
    const ttlMs =
      Number.isFinite(upstreamExpirySec) && upstreamExpirySec > 120
        ? Math.min(STREAM_CACHE_TTL_MS, (upstreamExpirySec - 60) * 1000)
        : STREAM_CACHE_TTL_MS;

    return {
      url: best.url,
      mimeType: normalizeAudioMimeType(best.mimeType),
      contentLength: Number.isSafeInteger(parsedLength) && parsedLength > 0 ? parsedLength : null,
      userAgent: spec.userAgent,
      expiresAtMs: Date.now() + ttlMs,
      source: 'youtube',
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function resolveWithPipedInstance(
  baseUrl: string,
  youtubeId: string
): Promise<ResolvedAudioStream | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), RESOLVE_TIMEOUT_MS);
  try {
    const res = await fetch(`${baseUrl}/streams/${encodeURIComponent(youtubeId)}`, {
      headers: { Accept: 'application/json', 'User-Agent': WEB_USER_AGENT },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      audioStreams?: Array<{
        url?: string;
        mimeType?: string;
        bitrate?: number;
        contentLength?: number;
        audioTrackId?: string;
        audioTrackName?: string;
        audioTrackType?: string;
      }>;
    };
    if (!Array.isArray(data.audioStreams) || data.audioStreams.length === 0) return null;

    const formats: SelectableAudioFormat[] = data.audioStreams.map((s) => ({
      url: s.url ? new URL(s.url, baseUrl).toString() : undefined,
      mimeType: s.mimeType,
      bitrate: s.bitrate,
      contentLength:
        typeof s.contentLength === 'number' && s.contentLength > 0
          ? String(s.contentLength)
          : undefined,
      audioTrack: s.audioTrackName
        ? {
            id: s.audioTrackId,
            displayName: s.audioTrackName,
            audioIsDefault:
              s.audioTrackType?.toLowerCase() === 'original' ||
              s.audioTrackName.toLowerCase().includes('original'),
          }
        : undefined,
    }));

    const best = pickBestYouTubeAudioFormat(formats);
    if (!best?.url || !best.mimeType) return null;

    const playable = await verifyAudioStreamPlayable(best.url, WEB_USER_AGENT);
    if (!playable) return null;

    const parsedLength = best.contentLength ? Number(best.contentLength) : NaN;
    return {
      url: best.url,
      mimeType: normalizeAudioMimeType(best.mimeType),
      contentLength: Number.isSafeInteger(parsedLength) && parsedLength > 0 ? parsedLength : null,
      userAgent: WEB_USER_AGENT,
      expiresAtMs: Date.now() + STREAM_CACHE_TTL_MS,
      source: 'youtube',
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function resolveWithInvidiousInstance(
  baseUrl: string,
  youtubeId: string
): Promise<ResolvedAudioStream | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), RESOLVE_TIMEOUT_MS);
  try {
    const res = await fetch(`${baseUrl}/api/v1/videos/${encodeURIComponent(youtubeId)}`, {
      headers: { Accept: 'application/json', 'User-Agent': WEB_USER_AGENT },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      adaptiveFormats?: Array<{
        url?: string;
        type?: string;
        bitrate?: string | number;
        clen?: string | number;
        audioTrack?: { id?: string; displayName?: string; audioIsDefault?: boolean };
      }>;
    };
    if (!Array.isArray(data.adaptiveFormats) || data.adaptiveFormats.length === 0) return null;

    const formats: SelectableAudioFormat[] = data.adaptiveFormats.map((f) => ({
      url: f.url ? new URL(f.url, baseUrl).toString() : undefined,
      mimeType: f.type,
      bitrate: typeof f.bitrate === 'string' ? Number(f.bitrate) : f.bitrate,
      contentLength: f.clen !== undefined ? String(f.clen) : undefined,
      audioTrack: f.audioTrack,
    }));

    const best = pickBestYouTubeAudioFormat(formats);
    if (!best?.url || !best.mimeType) return null;

    const playable = await verifyAudioStreamPlayable(best.url, WEB_USER_AGENT);
    if (!playable) return null;

    const parsedLength = best.contentLength ? Number(best.contentLength) : NaN;
    return {
      url: best.url,
      mimeType: normalizeAudioMimeType(best.mimeType),
      contentLength: Number.isSafeInteger(parsedLength) && parsedLength > 0 ? parsedLength : null,
      userAgent: WEB_USER_AGENT,
      expiresAtMs: Date.now() + STREAM_CACHE_TTL_MS,
      source: 'youtube',
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function resolveFirstSuccess(
  tasks: Array<Promise<ResolvedAudioStream | null>>
): Promise<ResolvedAudioStream | null> {
  if (tasks.length === 0) return null;
  return new Promise<ResolvedAudioStream | null>((resolve) => {
    let settled = false;
    let remaining = tasks.length;
    for (const task of tasks) {
      void task
        .then((res) => {
          if (settled) return;
          if (res) {
            settled = true;
            resolve(res);
            return;
          }
          remaining -= 1;
          if (remaining <= 0) {
            settled = true;
            resolve(null);
          }
        })
        .catch(() => {
          if (settled) return;
          remaining -= 1;
          if (remaining <= 0) {
            settled = true;
            resolve(null);
          }
        });
    }
  });
}

interface SaavnSearchResult {
  title?: string;
  subtitle?: string;
  more_info?: {
    duration?: string;
    encrypted_media_url?: string;
    artistMap?: {
      primary_artists?: Array<{ name?: string }>;
    };
  };
}

/**
 * Fallback studio AAC resolver when direct YouTube & Piped/Invidious extraction are blocked.
 * Uses strict title/artist/duration matching and hard-rejects karaoke/instrumental/cover/remix knockoffs.
 */
async function resolveStudioFallbackAudio(
  hint?: AudioResolveHint
): Promise<ResolvedAudioStream | null> {
  if (!hint?.title?.trim()) return null;
  const query = buildAudioFallbackSearchQuery(hint.title, hint.artist);
  if (query.length < 2) return null;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), RESOLVE_TIMEOUT_MS);
  try {
    const searchUrl = `https://www.jiosaavn.com/api.php?__call=search.getResults&_format=json&_marker=0&api_version=4&ctx=web6dot0&n=8&p=1&q=${encodeURIComponent(
      query
    )}`;
    const searchRes = await fetch(searchUrl, {
      headers: { 'User-Agent': WEB_USER_AGENT },
      signal: controller.signal,
    });
    if (!searchRes.ok) return null;

    const searchJson = (await searchRes.json()) as { results?: SaavnSearchResult[] };
    const results = Array.isArray(searchJson.results) ? searchJson.results : [];
    if (results.length === 0) return null;

    let bestItem: SaavnSearchResult | null = null;
    let bestScore = -1;
    for (const item of results) {
      if (!item.more_info?.encrypted_media_url) continue;
      const primaryArtists = (item.more_info.artistMap?.primary_artists || [])
        .map((a) => a.name || '')
        .filter(Boolean)
        .join(' ');
      const score = scoreAudioFallbackCandidate(
        {
          title: item.title || '',
          subtitle: `${item.subtitle || ''} ${primaryArtists}`.trim(),
          durationSec: Number(item.more_info.duration || 0),
        },
        {
          title: hint.title,
          artist: hint.artist,
          durationSec: hint.durationSec,
        }
      );
      if (score > bestScore) {
        bestScore = score;
        bestItem = item;
      }
    }

    if (!bestItem?.more_info?.encrypted_media_url || bestScore < MIN_FALLBACK_MATCH_SCORE) {
      return null;
    }

    const tokenUrl = `https://www.jiosaavn.com/api.php?__call=song.generateAuthToken&url=${encodeURIComponent(
      bestItem.more_info.encrypted_media_url
    )}&bitrate=160&api_version=4&_format=json&ctx=web6dot0&_marker=0`;
    const tokenRes = await fetch(tokenUrl, {
      headers: { 'User-Agent': WEB_USER_AGENT },
      signal: controller.signal,
    });
    if (!tokenRes.ok) return null;

    const tokenJson = (await tokenRes.json()) as { status?: string; auth_url?: string };
    if (tokenJson.status !== 'success' || !tokenJson.auth_url) return null;

    const parsedAuth = new URL(tokenJson.auth_url);
    const aacPath = parsedAuth.pathname.replace(/_96\.mp4$/i, '_160.mp4');
    if (!/^\/[a-zA-Z0-9/_-]+\.mp4$/i.test(aacPath)) return null;

    const aacUrl = `https://aac.saavncdn.com${aacPath}`;
    if (!isAllowedAudioStreamUrl(aacUrl)) return null;

    return {
      url: aacUrl,
      mimeType: 'audio/mp4',
      contentLength: null,
      userAgent: WEB_USER_AGENT,
      expiresAtMs: Date.now() + FALLBACK_CACHE_TTL_MS,
      source: 'studio_fallback',
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

function setCachedStream(youtubeId: string, stream: ResolvedAudioStream): void {
  if (streamCache.size >= STREAM_CACHE_MAX_ENTRIES) {
    const oldestKey = streamCache.keys().next().value;
    if (oldestKey) streamCache.delete(oldestKey);
  }
  streamCache.set(youtubeId, stream);
}

export function invalidateCachedAudioStream(youtubeId: string): void {
  streamCache.delete(youtubeId);
}

export async function resolveYouTubeAudioStream(
  youtubeId: string,
  options?: { forceRefresh?: boolean; hint?: AudioResolveHint }
): Promise<ResolvedAudioStream | null> {
  if (!/^[a-zA-Z0-9_-]{11}$/.test(youtubeId)) return null;

  if (!options?.forceRefresh) {
    const cached = streamCache.get(youtubeId);
    if (cached && cached.expiresAtMs > Date.now()) {
      return cached;
    }
  } else {
    streamCache.delete(youtubeId);
  }

  const existingPromise = inFlightResolutions.get(youtubeId);
  if (existingPromise && !options?.forceRefresh) {
    return existingPromise;
  }

  const task = (async () => {
    // Tier 1: Direct InnerTube clients (verified playable, default stereo track)
    const innerTubeResolved = await resolveFirstSuccess(
      INNERTUBE_CLIENTS.map((spec) => resolveWithInnerTubeClient(youtubeId, spec))
    );
    if (innerTubeResolved) {
      setCachedStream(youtubeId, innerTubeResolved);
      return innerTubeResolved;
    }

    // Tier 2: Exact YouTube video streams via public Piped & Invidious mirrors
    // (guarantees the exact video's audio when datacenter IPs hit LOGIN_REQUIRED)
    const mirrorResolved = await resolveFirstSuccess([
      ...PIPED_INSTANCES.map((host) => resolveWithPipedInstance(host, youtubeId)),
      ...INVIDIOUS_INSTANCES.map((host) => resolveWithInvidiousInstance(host, youtubeId)),
    ]);
    if (mirrorResolved) {
      setCachedStream(youtubeId, mirrorResolved);
      return mirrorResolved;
    }

    // Tier 3: Strict studio AAC fallback (only on exact title + artist + duration agreement)
    const fallback = await resolveStudioFallbackAudio(options?.hint);
    if (fallback) {
      setCachedStream(youtubeId, fallback);
      return fallback;
    }

    logger.warn('audio_stream_resolve_unavailable', { youtubeId });
    return null;
  })();

  inFlightResolutions.set(youtubeId, task);
  try {
    return await task;
  } finally {
    if (inFlightResolutions.get(youtubeId) === task) {
      inFlightResolutions.delete(youtubeId);
    }
  }
}

/**
 * Warms the resolved audio stream cache in the background for the next queued song
 * so track transitions start immediately without resolution delay.
 */
export function prewarmAudioStream(youtubeId: string, hint?: AudioResolveHint): void {
  if (!/^[a-zA-Z0-9_-]{11}$/.test(youtubeId)) return;
  const cached = streamCache.get(youtubeId);
  if (cached && cached.expiresAtMs > Date.now() + 60_000) return;
  if (inFlightResolutions.has(youtubeId)) return;
  void resolveYouTubeAudioStream(youtubeId, { hint }).catch(() => {
    // Best-effort background warm-up
  });
}

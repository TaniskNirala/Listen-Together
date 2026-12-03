import { isAllowedAudioStreamUrl } from '../../shared/backgroundPlayback';
import { logger } from '../logger';

export interface ResolvedAudioStream {
  url: string;
  mimeType: string;
  contentLength: number | null;
  userAgent: string;
  expiresAtMs: number;
}

interface InnerTubeClientSpec {
  name: string;
  userAgent: string;
  client: Record<string, string | number>;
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
];

const STREAM_CACHE_TTL_MS = 15 * 60 * 1000;
const STREAM_CACHE_MAX_ENTRIES = 200;
const RESOLVE_TIMEOUT_MS = 6500;

const streamCache = new Map<string, ResolvedAudioStream>();
const inFlightResolutions = new Map<string, Promise<ResolvedAudioStream | null>>();

interface AdaptiveFormat {
  url?: string;
  mimeType?: string;
  bitrate?: number;
  audioQuality?: string;
  contentLength?: string;
  audioTrack?: { audioIsDefault?: boolean };
}

function normalizeAudioMimeType(rawMimeType: string): string {
  const base = rawMimeType.split(';')[0]?.trim().toLowerCase() || '';
  if (base === 'audio/mp4' || base === 'audio/webm' || base === 'audio/mpeg' || base === 'audio/ogg') {
    return base;
  }
  return 'audio/mp4';
}

/**
 * Picks the best universally playable audio-only format.
 * Prefers AAC in MP4 (`audio/mp4`, e.g. itag 140 ~128kbps) because iOS Safari,
 * Android Chrome, and all desktop browsers play it natively with seamless Range seeking.
 */
function pickBestAudioFormat(formats: AdaptiveFormat[]): AdaptiveFormat | null {
  const validAudio = formats.filter((f) => {
    if (!f.url || !f.mimeType) return false;
    const lowerMime = f.mimeType.toLowerCase();
    if (!lowerMime.startsWith('audio/')) return false;
    return isAllowedAudioStreamUrl(f.url);
  });

  if (validAudio.length === 0) return null;

  const scoreFormat = (f: AdaptiveFormat): number => {
    const mime = (f.mimeType || '').toLowerCase();
    let score = 0;
    // Strongly prefer MP4/AAC for 100% iOS Safari + Android Chrome compatibility
    if (mime.startsWith('audio/mp4')) score += 10_000;
    else if (mime.startsWith('audio/webm')) score += 4_000;
    else score += 1_000;

    // Prefer default audio track if multiple dubbed tracks exist
    if (f.audioTrack?.audioIsDefault) score += 2_000;

    // Prefer crisp ~128kbps-160kbps quality without excessive mobile bandwidth
    const bitrateKbps = Math.round((f.bitrate || 0) / 1000);
    if (bitrateKbps >= 96 && bitrateKbps <= 192) {
      score += 1_500 + bitrateKbps;
    } else {
      score += Math.min(bitrateKbps, 500);
    }

    return score;
  };

  validAudio.sort((a, b) => scoreFormat(b) - scoreFormat(a));
  return validAudio[0] ?? null;
}

async function resolveWithClient(
  youtubeId: string,
  spec: InnerTubeClientSpec
): Promise<ResolvedAudioStream | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), RESOLVE_TIMEOUT_MS);
  try {
    const response = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': spec.userAgent,
      },
      body: JSON.stringify({
        videoId: youtubeId,
        context: { client: spec.client },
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
        adaptiveFormats?: AdaptiveFormat[];
      };
    };

    if (data.playabilityStatus?.status !== 'OK') return null;

    const formats = data.streamingData?.adaptiveFormats;
    if (!Array.isArray(formats) || formats.length === 0) return null;

    const best = pickBestAudioFormat(formats);
    if (!best?.url || !best.mimeType) return null;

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
  options?: { forceRefresh?: boolean }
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
    for (const spec of INNERTUBE_CLIENTS) {
      const resolved = await resolveWithClient(youtubeId, spec);
      if (resolved) {
        setCachedStream(youtubeId, resolved);
        return resolved;
      }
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

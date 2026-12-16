import type { PlayerViewMode } from './playerViewMode';
import type { Track } from './types';

export type PlaybackEngine = 'audio' | 'youtube' | 'direct';

export interface PlaybackEngineSelectionInput {
  hasTrack: boolean;
  viewMode: PlayerViewMode;
  isDocumentHidden: boolean;
  nativeStreamFailed: boolean;
  isDirectMedia?: boolean;
}

/**
 * Selects the optimal playback engine for synchronized listening:
 * - Direct video/audio URLs (MP4/WebM/MP3) always use the native first-party HTML5 <video>
 *   engine ('direct') so video plays synchronized in the stage and continues seamlessly in background.
 * - Native first-party HTML5 <audio> is used in Audio and Lyrics modes AND whenever
 *   the browser tab is hidden/backgrounded (even from Video mode) so mobile Chrome
 *   and iOS Safari keep playing smoothly with the screen off or in another app.
 * - Falls back seamlessly to the official YouTube IFrame player if the native audio
 *   stream fails for a track, or when the user is actively watching Video in the foreground.
 */
export function choosePlaybackEngine(input: PlaybackEngineSelectionInput): PlaybackEngine {
  if (!input.hasTrack) {
    return input.viewMode === 'video' ? 'youtube' : 'audio';
  }
  if (input.isDirectMedia) {
    return 'direct';
  }
  if (input.nativeStreamFailed) {
    return 'youtube';
  }
  if (input.isDocumentHidden) {
    return 'audio';
  }
  return input.viewMode === 'video' ? 'youtube' : 'audio';
}

export interface MediaSessionMetadataInput {
  title: string;
  artist: string;
  album: string;
  artwork: Array<{ src: string; sizes?: string; type?: string }>;
}

export function buildMediaSessionMetadataInput(
  track: Pick<Track, 'title' | 'artist' | 'thumbnailUrl'>,
  roomName?: string | null
): MediaSessionMetadataInput {
  const artwork: Array<{ src: string; sizes?: string; type?: string }> = [];
  if (track.thumbnailUrl && /^https?:\/\//i.test(track.thumbnailUrl)) {
    artwork.push({ src: track.thumbnailUrl, sizes: '480x360', type: 'image/jpeg' });
  }
  artwork.push(
    { src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' },
    { src: '/pwa-512x512.png', sizes: '512x512', type: 'image/png' }
  );

  return {
    title: track.title.trim() || 'PulseRoom',
    artist: track.artist.trim() || 'Live Room',
    album: roomName?.trim() ? `PulseRoom · ${roomName.trim()}` : 'PulseRoom',
    artwork,
  };
}

export interface SafePositionState {
  duration: number;
  position: number;
  playbackRate: number;
}

/**
 * Clamps Media Session position state so browsers never throw TypeError
 * (Chrome throws if duration <= 0, non-finite, or position > duration).
 */
export function computeMediaSessionPositionState(input: {
  durationSec: number;
  positionSec: number;
  playbackRate?: number;
}): SafePositionState | null {
  const duration = Number(input.durationSec);
  if (!Number.isFinite(duration) || duration <= 0) {
    return null;
  }
  const rawPos = Number(input.positionSec);
  const position = Number.isFinite(rawPos) ? Math.min(duration, Math.max(0, rawPos)) : 0;
  const rawRate = Number(input.playbackRate ?? 1);
  const playbackRate =
    Number.isFinite(rawRate) && rawRate > 0 && rawRate <= 4 ? rawRate : 1;
  return { duration, position, playbackRate };
}

export const MAX_BACKGROUND_RESUME_ATTEMPTS = 4;

/**
 * Returns the backoff delay (ms) for retrying an unintended pause in YouTube fallback
 * mode when the room is still playing and audio is unlocked, or null if retries are exhausted.
 */
export function getBackgroundResumeRetryDelayMs(input: {
  isPlaying: boolean;
  audioUnlocked: boolean;
  attemptsSoFar: number;
}): number | null {
  if (!input.isPlaying || !input.audioUnlocked) return null;
  if (input.attemptsSoFar < 0 || input.attemptsSoFar >= MAX_BACKGROUND_RESUME_ATTEMPTS) {
    return null;
  }
  const delays = [150, 450, 1000, 2000];
  return delays[input.attemptsSoFar] ?? null;
}

const TRUSTED_DIRECT_STREAM_HOSTS = new Set([
  'aac.saavncdn.com',
  'inv.nadeko.net',
  'yewtu.be',
  'invidious.nerdvpn.de',
  'api.piped.private.coffee',
  'pipedapi.kavin.rocks',
  'pipedapi.adminforge.de',
]);

/**
 * Validates that an upstream audio stream URL resolves strictly to an HTTPS
 * allowlisted media delivery host (*.googlevideo.com, Saavn AAC CDN, or trusted Piped/Invidious mirrors).
 */
export function isAllowedAudioStreamUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (host.endsWith('.googlevideo.com') && host.length > '.googlevideo.com'.length) {
      return true;
    }
    if (TRUSTED_DIRECT_STREAM_HOSTS.has(host)) {
      return true;
    }
    if (
      host.startsWith('pipedproxy') &&
      (host.endsWith('.kavin.rocks') ||
        host.endsWith('.private.coffee') ||
        host.endsWith('.adminforge.de'))
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export interface SelectableAudioFormat {
  url?: string;
  mimeType?: string;
  bitrate?: number;
  contentLength?: string;
  audioTrack?: {
    id?: string;
    displayName?: string;
    audioIsDefault?: boolean;
  };
}

/**
 * Selects the best browser-playable stereo audio track from YouTube adaptive formats.
 * Avoids multi-channel surround codecs (ec-3/ac-3) that mute vocals in <audio> and avoids
 * non-default dubbed/descriptive audio tracks whenever a default or original track is present.
 */
export function pickBestYouTubeAudioFormat<T extends SelectableAudioFormat>(formats: T[]): T | null {
  const validAudio = formats.filter((f) => {
    if (!f.url || !f.mimeType) return false;
    const lowerUrl = f.url.toLowerCase();
    if (lowerUrl.includes('.m3u8') || lowerUrl.includes('/manifest/hls_')) return false;
    const lowerMime = f.mimeType.toLowerCase();
    if (!lowerMime.startsWith('audio/')) return false;
    if (/codecs="[^"]*(ec-3|ac-3|dtsc)/i.test(lowerMime)) return false;
    return isAllowedAudioStreamUrl(f.url);
  });

  if (validAudio.length === 0) return null;

  const hasExplicitDefault = validAudio.some((f) => f.audioTrack?.audioIsDefault === true);
  const trackFiltered = hasExplicitDefault
    ? validAudio.filter((f) => f.audioTrack?.audioIsDefault !== false)
    : validAudio.filter((f) => {
        const display = (f.audioTrack?.displayName || '').toLowerCase();
        return !display.includes('descriptive');
      });

  const pool = trackFiltered.length > 0 ? trackFiltered : validAudio;

  const scoreFormat = (f: SelectableAudioFormat): number => {
    const mime = (f.mimeType || '').toLowerCase();
    let score = 0;
    if (mime.startsWith('audio/mp4')) {
      score += mime.includes('mp4a.40.5') ? 8_500 : 10_000;
    } else if (mime.startsWith('audio/webm')) {
      score += mime.includes('opus') ? 6_000 : 4_500;
    } else {
      score += 1_500;
    }

    if (f.audioTrack?.audioIsDefault === true) score += 20_000;
    else if (!f.audioTrack || (f.audioTrack.displayName || '').toLowerCase().includes('original')) {
      score += 5_000;
    }

    const bitrateKbps = Math.round((f.bitrate || 0) / 1000);
    if (bitrateKbps >= 96 && bitrateKbps <= 256) {
      score += 1_500 + bitrateKbps;
    } else {
      score += Math.min(bitrateKbps, 500);
    }

    return score;
  };

  const sorted = [...pool].sort((a, b) => scoreFormat(b) - scoreFormat(a));
  return sorted[0] ?? null;
}

/**
 * Sanitizes incoming HTTP Range headers to strict single-range byte format.
 */
export function sanitizeByteRangeHeader(rangeHeader: string | undefined): string | null {
  if (!rangeHeader) return null;
  const trimmed = rangeHeader.trim();
  if (!/^bytes=\d+-\d*$/.test(trimmed)) return null;
  const [, bounds] = trimmed.split('=');
  const [startStr, endStr] = bounds.split('-');
  const start = Number(startStr);
  if (!Number.isSafeInteger(start) || start < 0) return null;
  if (endStr) {
    const end = Number(endStr);
    if (!Number.isSafeInteger(end) || end < start) return null;
  }
  return trimmed;
}

const DISALLOWED_FALLBACK_VARIANTS = [
  'karaoke',
  'instrumental',
  'cover',
  'tribute',
  'techno',
  'nightcore',
  'remix',
  'lofi',
  'lo-fi',
  'lo fi',
  'slowed',
  'sped up',
  'sped-up',
  'speed up',
  'reverb',
  '8d',
  'ringtone',
  'ambient',
  'lullaby',
  '8-bit',
  'originally performed',
  'originally perfomed',
  'made famous',
  'melody version',
  'piano version',
  'bgm',
  'theme',
  'flute',
  'piano',
  'guitar',
  'violin',
  'sax',
  'saxophone',
  'cello',
  'sitar',
  'harmonium',
  'trumpet',
  'beats',
  'type beat',
  'acoustic',
  'unplugged',
  'orchestra',
  'orchestral',
  'symphony',
  'mashup',
  'medley',
  'reprise',
  'dialogue',
  'monologue',
  'bass boosted',
  'whistle',
  'music only',
  'vocals only',
  'acapella',
  'a cappella',
  'minus one',
  'soundtrack',
  'background score',
  'chillhop',
  'dj mix',
] as const;

const UNSUBSTITUTABLE_TARGET_MARKERS = [
  'mashup',
  'medley',
  'slowed',
  'reverb',
  'lofi',
  'lo-fi',
  'lo fi',
  'nightcore',
  '8d',
  'remix',
  'unplugged',
  'acoustic',
  'karaoke',
  'instrumental',
  'cover',
  'bgm',
  'live performance',
  'full concert',
  'podcast',
  'interview',
  'dialogue',
  'full movie',
  'trailer',
  'teaser',
  'tutorial',
] as const;

const CHANNEL_NOISE_REGEX =
  /\b(vevo|topic|official|music|records|recordz|studios|studio|channel|7clouds.*|t-series|sony music.*|zee music.*|yrf|tips.*|saregama.*|speed records.*|white hill.*|desi music.*|hindi|punjabi|english|tamil|telugu|bollywood|lyrics|lyrical|hits|songs|song)\b/gi;

function decodeBasicEntities(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&#039;|&apos;/g, "'");
}

function tokenizeWords(value: string): Set<string> {
  return new Set(
    decodeBasicEntities(value)
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 1)
  );
}

function cleanChannelArtist(artist?: string): string {
  return decodeBasicEntities(artist || '')
    .replace(CHANNEL_NOISE_REGEX, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Cleans YouTube video titles/channel names into a concise studio-track search query.
 */
export function buildAudioFallbackSearchQuery(title: string, artist?: string): string {
  const cleanedTitle = decodeBasicEntities(title)
    .replace(
      /\[[^\]]*\]|\([^)]*(official|video|audio|lyrics|lyric|hd|4k|full song|full video|music video|visualizer|mv|status|shorts)[^)]*\)/gi,
      ' '
    )
    .replace(/\|.*$/g, ' ')
    .replace(
      /\b(official|music video|full video|full song|lyric video|lyrical|lyrics|audio|hd|4k|7clouds|t-series|sony music|zee music|vevo|song)\b/gi,
      ' '
    )
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const cleanedArtist = cleanChannelArtist(artist);

  if (cleanedArtist) {
    const firstArtistWord = cleanedArtist.toLowerCase().split(' ')[0];
    if (firstArtistWord && !cleanedTitle.toLowerCase().includes(firstArtistWord)) {
      return `${cleanedTitle} ${cleanedArtist}`.trim().slice(0, 120);
    }
  }
  return cleanedTitle.slice(0, 120);
}

export interface AudioFallbackCandidate {
  title: string;
  subtitle?: string;
  durationSec: number;
}

export const MIN_FALLBACK_MATCH_SCORE = 80;

/**
 * Scores a fallback studio audio candidate against the target YouTube track.
 * Hard-rejects karaoke/instrumental/cover/remix knockoffs, refuses to substitute studio
 * tracks when the YouTube video is explicitly a mashup/slowed/live/remix video, requires
 * real artist alignment when the track artist is known, and keeps duration tightly aligned.
 */
export function scoreAudioFallbackCandidate(
  candidate: AudioFallbackCandidate,
  target: { title: string; artist?: string; durationSec?: number }
): number {
  const candTitleRaw = decodeBasicEntities(candidate.title || '');
  const candSubtitleRaw = decodeBasicEntities(candidate.subtitle || '');
  const combinedCandLower = `${candTitleRaw} ${candSubtitleRaw}`.toLowerCase();
  const targetOrigLower = decodeBasicEntities(target.title || '').toLowerCase();

  for (const marker of UNSUBSTITUTABLE_TARGET_MARKERS) {
    if (new RegExp(`\\b${marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(targetOrigLower)) {
      return -1;
    }
  }

  for (const variant of DISALLOWED_FALLBACK_VARIANTS) {
    if (combinedCandLower.includes(variant) && !targetOrigLower.includes(variant)) {
      return -1;
    }
  }

  const candTitleNormalized = candTitleRaw
    .replace(/\((?:from|feat\.?|ft\.?)[^)]*\)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const targetTitleClean = buildAudioFallbackSearchQuery(target.title, '');
  const targetTokens = tokenizeWords(targetTitleClean);
  const candTokens = tokenizeWords(candTitleNormalized);
  if (targetTokens.size === 0 || candTokens.size === 0) return -1;

  const cleanedArtist = cleanChannelArtist(target.artist);
  const artistTokens = tokenizeWords(cleanedArtist);
  const candCombinedTokens = tokenizeWords(`${candTitleRaw} ${candSubtitleRaw}`);

  // When a non-label artist is known, require at least one artist token match
  let artistMatches = 0;
  for (const w of artistTokens) {
    if (candCombinedTokens.has(w)) artistMatches += 1;
  }
  if (artistTokens.size > 0 && artistMatches === 0) {
    return -1;
  }

  // Exclude known artist tokens from targetTitleTokens ONLY when they already matched in the candidate
  const effectiveTargetTokens = new Set<string>();
  for (const w of targetTokens) {
    if (artistTokens.has(w) && candCombinedTokens.has(w) && !candTokens.has(w)) {
      continue;
    }
    effectiveTargetTokens.add(w);
  }
  if (effectiveTargetTokens.size === 0) return -1;

  let overlap = 0;
  for (const w of effectiveTargetTokens) {
    if (candTokens.has(w)) overlap += 1;
  }
  if (overlap === 0) return -1;

  const recall = overlap / effectiveTargetTokens.size;
  const precision = overlap / candTokens.size;
  if (recall < 0.6 || precision < 0.6) return -1;

  let score = recall * 45 + precision * 35;

  // Subtitle/artist alignment bonus
  const subTokens = tokenizeWords(candSubtitleRaw);
  let subtitleArtistMatches = 0;
  for (const w of artistTokens) {
    if (subTokens.has(w)) subtitleArtistMatches += 1;
  }
  score += Math.min(25, subtitleArtistMatches * 10);

  // Strict duration closeness keeps lyrics/video/audio listeners in sync and prevents alt versions
  const targetDur = Number(target.durationSec || 0);
  const candDur = Number(candidate.durationSec || 0);
  if (targetDur > 0 && candDur > 0) {
    const diff = Math.abs(targetDur - candDur);
    if (diff <= 4) score += 30;
    else if (diff <= 10) score += 18;
    else if (diff <= 15) score += 5;
    else return -1;
  }

  return Math.round(score);
}


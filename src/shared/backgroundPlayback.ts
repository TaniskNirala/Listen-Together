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

/**
 * Validates that an upstream audio stream URL resolves strictly to an HTTPS
 * allowlisted media delivery host (*.googlevideo.com or aac.saavncdn.com).
 */
export function isAllowedAudioStreamUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    if (host.endsWith('.googlevideo.com') && host.length > '.googlevideo.com'.length) {
      return true;
    }
    if (host === 'aac.saavncdn.com') {
      return true;
    }
    return false;
  } catch {
    return false;
  }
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
  'slowed',
  'sped up',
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
] as const;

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

  const cleanedArtist = decodeBasicEntities(artist || '')
    .replace(
      /\b(vevo|topic|official|music|records|7clouds.*|t-series|sony music.*|zee music.*|yrf|tips.*|saregama.*)\b/gi,
      ' '
    )
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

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

export const MIN_FALLBACK_MATCH_SCORE = 65;

/**
 * Scores a fallback studio audio candidate against the target YouTube track.
 * Hard-rejects karaoke/instrumental/cover/remix knockoffs unless requested in the title,
 * and ensures duration stays closely aligned for synchronized room playback.
 */
export function scoreAudioFallbackCandidate(
  candidate: AudioFallbackCandidate,
  target: { title: string; artist?: string; durationSec?: number }
): number {
  const candTitle = decodeBasicEntities(candidate.title || '');
  const candSubtitle = decodeBasicEntities(candidate.subtitle || '');
  const combinedCand = `${candTitle} ${candSubtitle}`.toLowerCase();
  const targetOrigLower = decodeBasicEntities(target.title || '').toLowerCase();

  for (const variant of DISALLOWED_FALLBACK_VARIANTS) {
    if (combinedCand.includes(variant) && !targetOrigLower.includes(variant)) {
      return -1;
    }
  }

  const targetTitleClean = buildAudioFallbackSearchQuery(target.title, '');
  const targetTokens = tokenizeWords(targetTitleClean);
  const candTokens = tokenizeWords(candTitle);
  if (targetTokens.size === 0 || candTokens.size === 0) return -1;

  let overlap = 0;
  for (const w of targetTokens) {
    if (candTokens.has(w)) overlap += 1;
  }
  if (overlap === 0) return -1;

  const recall = overlap / targetTokens.size;
  const precision = overlap / candTokens.size;
  // Require meaningful title alignment (handles YouTube titles that also embed artist names)
  if (precision < 0.5 && recall < 0.5) return -1;

  let score = recall * 45 + precision * 35;

  // Artist / subtitle overlap bonus
  const artistTokens = tokenizeWords(`${target.artist || ''} ${target.title || ''}`);
  const subTokens = tokenizeWords(candSubtitle);
  let artistMatches = 0;
  for (const w of artistTokens) {
    if (subTokens.has(w)) artistMatches += 1;
  }
  score += Math.min(20, artistMatches * 7);

  // Duration closeness is vital so Audio/Lyrics/Video listeners stay in sync
  const targetDur = Number(target.durationSec || 0);
  const candDur = Number(candidate.durationSec || 0);
  if (targetDur > 0 && candDur > 0) {
    const diff = Math.abs(targetDur - candDur);
    if (diff <= 5) score += 35;
    else if (diff <= 15) score += 25;
    else if (diff <= 30) score += 10;
    else return -1;
  }

  return Math.round(score);
}

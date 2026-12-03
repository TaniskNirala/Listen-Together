import type { PlayerViewMode } from './playerViewMode';
import type { Track } from './types';

export type PlaybackEngine = 'audio' | 'youtube';

export interface PlaybackEngineSelectionInput {
  hasTrack: boolean;
  viewMode: PlayerViewMode;
  isDocumentHidden: boolean;
  nativeStreamFailed: boolean;
}

/**
 * Selects the optimal playback engine for synchronized listening:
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
 * YouTube media delivery host (*.googlevideo.com) before proxying.
 */
export function isAllowedAudioStreamUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return host.endsWith('.googlevideo.com') && host.length > '.googlevideo.com'.length;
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

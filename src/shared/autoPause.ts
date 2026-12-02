import type { AutoPauseReason } from './types';

export const ROOM_EMPTY_DISCONNECT_GRACE_MS = 4_000;
export const NO_AUDIO_JOINED_GRACE_MS = 3_000;

export interface AutoPauseDecision {
  shouldAutoPause: boolean;
  reason: AutoPauseReason | null;
  delayMs: number;
}

/**
 * Determines whether a room should auto-pause playback when no listeners are connected
 * or no connected listener has joined the music audio ("Tap to join the music").
 */
export function evaluateAutoPauseDecision(params: {
  hasCurrentTrack: boolean;
  isPlaying: boolean;
  onlineListenerCount: number;
  audioJoinedCount: number;
  immediateIfEmpty?: boolean;
}): AutoPauseDecision {
  if (!params.hasCurrentTrack || !params.isPlaying) {
    return { shouldAutoPause: false, reason: null, delayMs: 0 };
  }

  if (params.onlineListenerCount <= 0) {
    return {
      shouldAutoPause: true,
      reason: 'room_empty',
      delayMs: params.immediateIfEmpty ? 0 : ROOM_EMPTY_DISCONNECT_GRACE_MS,
    };
  }

  if (params.audioJoinedCount <= 0) {
    return {
      shouldAutoPause: true,
      reason: 'no_audio_listeners',
      delayMs: NO_AUDIO_JOINED_GRACE_MS,
    };
  }

  return { shouldAutoPause: false, reason: null, delayMs: 0 };
}

/**
 * Returns true when a newly started track should begin auto-paused at 0:00
 * because nobody in the room has joined the music audio yet.
 */
export function shouldStartTrackAutoPaused(audioJoinedCount: number): boolean {
  return audioJoinedCount <= 0;
}

/**
 * Returns true when the first listener joining the music audio should automatically
 * resume playback that was previously auto-paused (never overrides a manual pause).
 */
export function shouldAutoResumeOnAudioJoin(params: {
  hasCurrentTrack: boolean;
  isPlaying: boolean;
  autoPausedReason: AutoPauseReason | null | undefined;
  prevAudioJoinedCount: number;
  nextAudioJoinedCount: number;
}): boolean {
  return (
    params.hasCurrentTrack &&
    !params.isPlaying &&
    Boolean(params.autoPausedReason) &&
    params.prevAudioJoinedCount <= 0 &&
    params.nextAudioJoinedCount > 0
  );
}

/**
 * Human-readable status text shown when playback is paused automatically.
 */
export function getAutoPauseStatusLabel(reason: AutoPauseReason | null | undefined): string | null {
  if (reason === 'no_audio_listeners') {
    return 'Auto-paused · no one has joined the music';
  }
  if (reason === 'room_empty') {
    return 'Auto-paused while room was empty';
  }
  return null;
}

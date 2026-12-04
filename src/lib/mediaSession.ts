import {
  buildMediaSessionMetadataInput,
  computeMediaSessionPositionState,
} from '../shared/backgroundPlayback';
import type { Track } from '../shared/types';

export interface MediaSessionActionCallbacks {
  canControl: boolean;
  getCurrentPositionSec: () => number;
  getDurationSec: () => number;
  onPlay: () => void;
  onPause: () => void;
  onSkip: () => void;
  onSeek: (positionSec: number) => void;
  onLocalResume?: () => void;
  onLocalPause?: () => void;
}

function getMediaSession(): MediaSession | null {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) {
    return null;
  }
  return navigator.mediaSession ?? null;
}

function safeSetActionHandler(
  ms: MediaSession,
  action: MediaSessionAction,
  handler: MediaSessionActionHandler | null
): void {
  try {
    ms.setActionHandler(action, handler);
  } catch {
    // Some browsers do not support every MediaSessionAction
  }
}

export function syncMediaSessionMetadata(
  track: Pick<Track, 'title' | 'artist' | 'thumbnailUrl'> | null,
  roomName?: string | null
): void {
  const ms = getMediaSession();
  if (!ms) return;

  if (!track) {
    try {
      ms.metadata = null;
      ms.playbackState = 'none';
    } catch {
      // ignore
    }
    return;
  }

  if (typeof MediaMetadata === 'undefined') return;
  const input = buildMediaSessionMetadataInput(track, roomName);
  try {
    ms.metadata = new MediaMetadata({
      title: input.title,
      artist: input.artist,
      album: input.album,
      artwork: input.artwork,
    });
  } catch {
    // ignore unsupported artwork/metadata errors
  }
}

export function syncMediaSessionPlaybackState(
  state: 'none' | 'paused' | 'playing'
): void {
  const ms = getMediaSession();
  if (!ms) return;
  try {
    ms.playbackState = state;
  } catch {
    // ignore
  }
}

export function syncMediaSessionPositionState(input: {
  durationSec: number;
  positionSec: number;
  playbackRate?: number;
}): void {
  const ms = getMediaSession();
  if (!ms || typeof ms.setPositionState !== 'function') return;

  const safe = computeMediaSessionPositionState(input);
  if (!safe) return;

  try {
    ms.setPositionState(safe);
  } catch {
    // ignore browser position clamping errors
  }
}

export function bindMediaSessionHandlers(
  getCallbacks: () => MediaSessionActionCallbacks
): () => void {
  const ms = getMediaSession();
  if (!ms) return () => {};

  safeSetActionHandler(ms, 'play', () => {
    const cb = getCallbacks();
    if (cb.canControl) {
      cb.onPlay();
    } else {
      cb.onLocalResume?.();
    }
  });

  safeSetActionHandler(ms, 'pause', () => {
    const cb = getCallbacks();
    if (cb.canControl) {
      cb.onPause();
    } else {
      cb.onLocalPause?.();
    }
  });

  safeSetActionHandler(ms, 'stop', () => {
    const cb = getCallbacks();
    if (cb.canControl) {
      cb.onPause();
    } else {
      cb.onLocalPause?.();
    }
  });

  safeSetActionHandler(ms, 'nexttrack', () => {
    const cb = getCallbacks();
    if (cb.canControl) {
      cb.onSkip();
    }
  });

  safeSetActionHandler(ms, 'seekto', (details) => {
    const cb = getCallbacks();
    if (!cb.canControl) return;
    if (typeof details.seekTime === 'number' && Number.isFinite(details.seekTime)) {
      const dur = cb.getDurationSec();
      const target = dur > 0 ? Math.min(dur, Math.max(0, details.seekTime)) : Math.max(0, details.seekTime);
      cb.onSeek(target);
    }
  });

  safeSetActionHandler(ms, 'seekbackward', (details) => {
    const cb = getCallbacks();
    if (!cb.canControl) return;
    const offset = details.seekOffset || 10;
    const target = Math.max(0, cb.getCurrentPositionSec() - offset);
    cb.onSeek(target);
  });

  safeSetActionHandler(ms, 'seekforward', (details) => {
    const cb = getCallbacks();
    if (!cb.canControl) return;
    const offset = details.seekOffset || 10;
    const dur = cb.getDurationSec();
    const raw = cb.getCurrentPositionSec() + offset;
    const target = dur > 0 ? Math.min(dur, raw) : raw;
    cb.onSeek(target);
  });

  return () => {
    const actions: MediaSessionAction[] = [
      'play',
      'pause',
      'stop',
      'nexttrack',
      'seekto',
      'seekbackward',
      'seekforward',
    ];
    for (const action of actions) {
      safeSetActionHandler(ms, action, null);
    }
    try {
      ms.metadata = null;
      ms.playbackState = 'none';
    } catch {
      // ignore
    }
  };
}

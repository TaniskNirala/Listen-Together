import {
  isDirectMediaId,
  isLocalFileMediaId,
  isSafeDirectMediaUrl,
  isUploadedMediaId,
  isValidTrackMediaId,
} from './directMedia';
import type { TrackSource } from './types';

/**
 * Pure bounds-checked queue reordering helper.
 * Returns a new array with the item at `fromIndex` moved to `toIndex`,
 * or null if indices are out of bounds or identical.
 */
export function reorderArrayItem<T>(items: readonly T[], fromIndex: number, toIndex: number): T[] | null {
  const len = items.length;
  if (
    !Number.isInteger(fromIndex) ||
    !Number.isInteger(toIndex) ||
    fromIndex < 0 ||
    fromIndex >= len ||
    toIndex < 0 ||
    toIndex >= len ||
    fromIndex === toIndex
  ) {
    return null;
  }
  const next = [...items];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

/**
 * Converts a 1-based user-facing queue position (e.g. #1..#N) into a clamped 0-based index.
 */
export function parseOneBasedQueuePosition(position: number, queueLength: number): number | null {
  if (!Number.isInteger(position) || queueLength <= 0) return null;
  if (position < 1 || position > queueLength) return null;
  return position - 1;
}

/**
 * Pure helper to remove a single history entry by id.
 */
export function removeHistoryById<T extends { id: number }>(
  history: readonly T[],
  historyId: number
): { nextHistory: T[]; removed: boolean } {
  const nextHistory = history.filter((item) => item.id !== historyId);
  return {
    nextHistory,
    removed: nextHistory.length !== history.length,
  };
}

/**
 * Pure helper to look up a history entry by numeric ID.
 */
export function findHistoryItemById<T extends { id: number }>(
  history: readonly T[],
  historyId: number
): T | null {
  if (!Number.isInteger(historyId) || historyId <= 0) return null;
  return history.find((item) => item.id === historyId) ?? null;
}

export interface ReplayableTrackInput {
  youtubeId: string;
  title: string;
  artist: string;
  durationSec: number;
  thumbnailUrl: string;
  source: TrackSource;
  sourceUrl: string;
  mediaKind?: 'video' | 'audio';
  matchedVia?: 'youtube';
}

/**
 * Builds clean, re-queueable track metadata from a historical track record,
 * stripping autoplay attribution and validating core fields.
 */
export function buildReplayTrackMetadata(
  track: Partial<ReplayableTrackInput> | null | undefined
): ReplayableTrackInput | null {
  if (!track || typeof track.youtubeId !== 'string' || !isValidTrackMediaId(track.youtubeId)) {
    return null;
  }

  const youtubeId = track.youtubeId;
  const isDirect =
    track.source === 'direct' ||
    isDirectMediaId(youtubeId) ||
    isUploadedMediaId(youtubeId) ||
    isLocalFileMediaId(youtubeId);
  if (isDirect && !isSafeDirectMediaUrl(track.sourceUrl)) {
    return null;
  }

  const title =
    typeof track.title === 'string' && track.title.trim()
      ? track.title.trim().slice(0, 200)
      : 'Untitled Track';
  const artist =
    typeof track.artist === 'string' && track.artist.trim()
      ? track.artist.trim().slice(0, 120)
      : isDirect
      ? 'Direct Media'
      : 'YouTube';
  const durationSec =
    typeof track.durationSec === 'number' && Number.isFinite(track.durationSec)
      ? Math.max(0, Math.min(86_400, Math.round(track.durationSec)))
      : 0;
  const source: TrackSource = isDirect
    ? 'direct'
    : track.source === 'spotify'
    ? 'spotify'
    : 'youtube';
  const safeFallbackUrl = `https://www.youtube.com/watch?v=${youtubeId}`;
  const sourceUrl = isDirect
    ? track.sourceUrl!.trim().slice(0, 2048)
    : typeof track.sourceUrl === 'string' && /^https:\/\//i.test(track.sourceUrl.trim())
    ? track.sourceUrl.trim().slice(0, 500)
    : safeFallbackUrl;

  return {
    youtubeId,
    title,
    artist,
    durationSec,
    thumbnailUrl:
      typeof track.thumbnailUrl === 'string' && track.thumbnailUrl.trim()
        ? track.thumbnailUrl.trim()
        : isDirect
        ? ''
        : `https://i.ytimg.com/vi/${youtubeId}/hqdefault.jpg`,
    source,
    sourceUrl,
    mediaKind: isDirect ? track.mediaKind ?? 'video' : undefined,
    matchedVia: source === 'spotify' ? 'youtube' : track.matchedVia,
  };
}

/**
 * Inserts manually queued tracks immediately before the first trailing Autoplay
 * suggestion so user-requested songs always play before Autoplay picks.
 */
export function insertManualTracksBeforeAutoplay<T extends { autoplay?: boolean }>(
  queue: readonly T[],
  incoming: readonly T[]
): T[] {
  if (incoming.length === 0) return [...queue];
  const firstAutoplayIdx = queue.findIndex((item) => Boolean(item.autoplay));
  if (firstAutoplayIdx === -1) {
    return [...queue, ...incoming];
  }
  return [
    ...queue.slice(0, firstAutoplayIdx),
    ...incoming,
    ...queue.slice(firstAutoplayIdx),
  ];
}

/**
 * Removes upcoming Autoplay suggestions from a queue while keeping all manual tracks intact.
 */
export function stripAutoplayQueueTracks<T extends { autoplay?: boolean }>(
  queue: readonly T[]
): { nextQueue: T[]; removedCount: number } {
  const nextQueue = queue.filter((item) => !item.autoplay);
  return {
    nextQueue,
    removedCount: queue.length - nextQueue.length,
  };
}

export function countAutoplayQueueTracks<T extends { autoplay?: boolean }>(
  queue: readonly T[]
): number {
  let count = 0;
  for (const item of queue) {
    if (item.autoplay) count += 1;
  }
  return count;
}



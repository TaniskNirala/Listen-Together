import type { TrackLikeRecord } from './types';

export interface TrackLikeSummary {
  count: number;
  likedByMe: boolean;
  likerUsernames: string[];
  label: string;
}

/**
 * Computes per-track like state for the current user and formats a readable summary
 * (e.g. "Liked by you", "Liked by you and bob", "Liked by you, alice +2").
 */
export function summarizeTrackLikes(
  likes: TrackLikeRecord[],
  youtubeId: string,
  currentUserId: number | null
): TrackLikeSummary {
  if (!youtubeId || likes.length === 0) {
    return { count: 0, likedByMe: false, likerUsernames: [], label: '' };
  }

  let likedByMe = false;
  const others: string[] = [];
  const seenUsers = new Set<number>();

  for (const like of likes) {
    if (like.youtubeId !== youtubeId) continue;
    if (seenUsers.has(like.userId)) continue;
    seenUsers.add(like.userId);
    if (currentUserId !== null && like.userId === currentUserId) {
      likedByMe = true;
    } else {
      others.push(like.username);
    }
  }

  const count = seenUsers.size;
  if (count === 0) {
    return { count: 0, likedByMe: false, likerUsernames: [], label: '' };
  }

  const orderedNames = likedByMe ? ['you', ...others] : others;
  let label = '';
  if (orderedNames.length === 1) {
    label = `Liked by ${orderedNames[0]}`;
  } else if (orderedNames.length === 2) {
    label = `Liked by ${orderedNames[0]} & ${orderedNames[1]}`;
  } else {
    label = `Liked by ${orderedNames[0]}, ${orderedNames[1]} +${orderedNames.length - 2}`;
  }

  return {
    count,
    likedByMe,
    likerUsernames: orderedNames,
    label,
  };
}

/**
 * Pure helper to toggle a single user's like on a track without mutating the source array.
 */
export function toggleTrackLikeInList(
  likes: TrackLikeRecord[],
  record: TrackLikeRecord
): { nextLikes: TrackLikeRecord[]; liked: boolean } {
  const exists = likes.some(
    (l) => l.youtubeId === record.youtubeId && l.userId === record.userId
  );
  if (exists) {
    return {
      nextLikes: likes.filter(
        (l) => !(l.youtubeId === record.youtubeId && l.userId === record.userId)
      ),
      liked: false,
    };
  }
  return {
    nextLikes: [record, ...likes],
    liked: true,
  };
}

/**
 * Counts total likes and distinct members who have liked songs in a room.
 */
export function summarizeRoomLikeStats(likes: TrackLikeRecord[]): {
  totalLikes: number;
  uniqueLikers: number;
  uniqueTracks: number;
} {
  const users = new Set<number>();
  const tracks = new Set<string>();
  for (const l of likes) {
    users.add(l.userId);
    tracks.add(l.youtubeId);
  }
  return {
    totalLikes: likes.length,
    uniqueLikers: users.size,
    uniqueTracks: tracks.size,
  };
}

/**
 * Builds a clean, safe room invite URL from origin and normalized room code.
 */
export function buildRoomInviteUrl(origin: string, roomCode: string): string {
  const cleanOrigin = origin.replace(/\/+$/, '');
  const cleanCode = roomCode.trim().toUpperCase();
  return `${cleanOrigin}/room/${encodeURIComponent(cleanCode)}`;
}

/**
 * Validates whether a user is eligible to be invited into a room.
 */
export function canInviteUserToRoom(params: {
  inviterUserId: number;
  targetUserId: number;
  targetDisabled: boolean;
  targetKicked: boolean;
  targetAlreadyOnlineInRoom: boolean;
  allowReinviteKicked?: boolean;
}): { ok: true } | { ok: false; reason: string } {
  if (params.inviterUserId === params.targetUserId) {
    return { ok: false, reason: 'You are already in this room.' };
  }
  if (params.targetDisabled) {
    return { ok: false, reason: 'That account is currently disabled.' };
  }
  if (params.targetKicked && !params.allowReinviteKicked) {
    return { ok: false, reason: 'That user was removed from this room by the host.' };
  }
  if (params.targetAlreadyOnlineInRoom) {
    return { ok: false, reason: 'That user is already in this room.' };
  }
  return { ok: true };
}

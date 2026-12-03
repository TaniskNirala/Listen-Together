import type { NicknameEntry, NicknameUpdateEvent } from './types';

export const MAX_NICKNAME_LENGTH = 32;

const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F-\u009F\u200B-\u200D\uFEFF]/g;

export interface NicknameValidationResult {
  valid: boolean;
  cleaned: string;
  error?: string;
}

/**
 * Sanitizes and validates a custom per-pair nickname.
 * Empty string is valid and represents clearing/resetting back to the real username.
 */
export function validateNickname(raw: string): NicknameValidationResult {
  if (typeof raw !== 'string') {
    return { valid: false, cleaned: '', error: 'Nickname must be text.' };
  }

  const cleaned = raw.replace(CONTROL_CHARS_RE, '').replace(/\s+/g, ' ').trim();
  if (cleaned.length === 0) {
    return { valid: true, cleaned: '' };
  }

  if (cleaned.length > MAX_NICKNAME_LENGTH) {
    return {
      valid: false,
      cleaned,
      error: `Nickname must be ${MAX_NICKNAME_LENGTH} characters or fewer.`,
    };
  }

  return { valid: true, cleaned };
}

/**
 * Authorization check for per-pair nicknames:
 * Only the viewer (who sees the name) or the target user (whose name is shown)
 * may view or edit the nickname between them, and never for oneself.
 */
export function canEditNicknamePair(
  actorUserId: number,
  viewerId: number,
  targetId: number
): boolean {
  if (!Number.isInteger(actorUserId) || actorUserId <= 0) return false;
  if (!Number.isInteger(viewerId) || viewerId <= 0) return false;
  if (!Number.isInteger(targetId) || targetId <= 0) return false;
  if (viewerId === targetId) return false;
  return actorUserId === viewerId || actorUserId === targetId;
}

export interface ResolvedDisplayName {
  displayName: string;
  originalUsername: string;
  isCustom: boolean;
}

/**
 * Resolves how `targetUserId` should be displayed to the current viewer.
 */
export function resolveDisplayName(
  seenByMe: Record<number, NicknameEntry>,
  targetUserId: number | null | undefined,
  fallbackUsername: string
): ResolvedDisplayName {
  const safeFallback = fallbackUsername || 'Member';
  if (typeof targetUserId !== 'number' || targetUserId <= 0) {
    return {
      displayName: safeFallback,
      originalUsername: safeFallback,
      isCustom: false,
    };
  }

  const entry = seenByMe[targetUserId];
  const nick = entry?.nickname?.trim();
  if (!nick || nick === safeFallback) {
    return {
      displayName: safeFallback,
      originalUsername: safeFallback,
      isCustom: false,
    };
  }

  return {
    displayName: nick,
    originalUsername: safeFallback,
    isCustom: true,
  };
}

export interface NicknameMapsState {
  seenByMe: Record<number, NicknameEntry>;
  howOthersSeeMe: Record<number, NicknameEntry>;
}

/**
 * Applies a real-time or API nickname mutation cleanly to the current user's two maps:
 * - `seenByMe`: keyed by `targetId` (how I see other users)
 * - `howOthersSeeMe`: keyed by `viewerId` (how other users see me)
 */
export function applyNicknameUpdate(
  state: NicknameMapsState,
  currentUserId: number,
  event: NicknameUpdateEvent
): NicknameMapsState {
  let nextSeenByMe = state.seenByMe;
  let nextHowOthersSeeMe = state.howOthersSeeMe;

  if (event.viewerId === currentUserId) {
    nextSeenByMe = { ...state.seenByMe };
    if (event.entry) {
      nextSeenByMe[event.targetId] = event.entry;
    } else {
      delete nextSeenByMe[event.targetId];
    }
  }

  if (event.targetId === currentUserId) {
    nextHowOthersSeeMe = { ...state.howOthersSeeMe };
    if (event.entry) {
      nextHowOthersSeeMe[event.viewerId] = event.entry;
    } else {
      delete nextHowOthersSeeMe[event.viewerId];
    }
  }

  return {
    seenByMe: nextSeenByMe,
    howOthersSeeMe: nextHowOthersSeeMe,
  };
}

import type { ChatMessage, GlobalRole, RoomRole } from './types';
import { buildReplySnippet } from './validation';

export const MAX_CHAT_BODY_LENGTH = 500;
export const DELETED_REPLY_PLACEHOLDER = 'Message deleted';
export const DEFAULT_CHAT_PAGE_SIZE = 100;
export const MAX_CHAT_PAGE_SIZE = 100;

export function clampChatPageLimit(rawLimit: unknown): number {
  const n = typeof rawLimit === 'number' ? rawLimit : Number.parseInt(String(rawLimit ?? ''), 10);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_CHAT_PAGE_SIZE;
  return Math.min(MAX_CHAT_PAGE_SIZE, Math.max(1, Math.floor(n)));
}

/**
 * Appends a live chat message without capping history length, deduplicating by message id.
 */
export function appendLiveChatMessage(
  existing: ChatMessage[],
  incoming: ChatMessage
): ChatMessage[] {
  if (existing.some((m) => m.id === incoming.id)) {
    return existing;
  }
  return [...existing, incoming];
}

/**
 * Prepends an older page of messages (in chronological ascending order) ahead of existing messages,
 * deduplicating any overlapping ids while preserving chronological order.
 */
export function mergeOlderChatMessages(
  existing: ChatMessage[],
  older: ChatMessage[]
): ChatMessage[] {
  if (older.length === 0) return existing;
  const seen = new Set(existing.map((m) => m.id));
  const uniqueOlder: ChatMessage[] = [];
  for (const msg of older) {
    if (!seen.has(msg.id)) {
      seen.add(msg.id);
      uniqueOlder.push(msg);
    }
  }
  if (uniqueOlder.length === 0) return existing;
  return [...uniqueOlder, ...existing];
}

export interface ChatPermissionActor {
  userId: number;
  globalRole: GlobalRole;
  roomRole: RoomRole;
}

/**
 * Only the original sender may edit the text of their own message.
 */
export function canEditChatMessage(
  msg: Pick<ChatMessage, 'userId'>,
  actor: Pick<ChatPermissionActor, 'userId'>
): boolean {
  return msg.userId !== null && msg.userId === actor.userId;
}

/**
 * The original sender, the room host, or a global admin may delete a chat message.
 */
export function canDeleteChatMessage(
  msg: Pick<ChatMessage, 'userId'>,
  actor: ChatPermissionActor
): boolean {
  if (msg.userId !== null && msg.userId === actor.userId) return true;
  if (actor.roomRole === 'host') return true;
  if (actor.globalRole === 'admin') return true;
  return false;
}

export function validateEditedChatBody(
  rawBody: string,
  hasLyricTag: boolean
): { ok: true; body: string } | { ok: false; error: string } {
  const cleaned = rawBody.trim();
  if (cleaned.length > MAX_CHAT_BODY_LENGTH) {
    return {
      ok: false,
      error: `Message must be at most ${MAX_CHAT_BODY_LENGTH} characters.`,
    };
  }
  if (cleaned.length === 0 && !hasLyricTag) {
    return {
      ok: false,
      error: 'Message cannot be empty.',
    };
  }
  return { ok: true, body: cleaned };
}

export function computeMessageReplySnippet(
  msg: Pick<ChatMessage, 'body' | 'lyricTag'>
): string {
  const source = msg.body || (msg.lyricTag ? `♪ ${msg.lyricTag.verseText}` : '');
  return buildReplySnippet(source);
}

/**
 * Immutably applies an edited chat message and refreshes any reply snippets pointing to it.
 */
export function applyChatMessageEdit(
  messages: ChatMessage[],
  updated: ChatMessage
): ChatMessage[] {
  const nextSnippet = computeMessageReplySnippet(updated);
  return messages.map((msg) => {
    if (msg.id === updated.id) {
      return updated;
    }
    if (msg.replyTo && msg.replyTo.id === updated.id) {
      return {
        ...msg,
        replyTo: {
          ...msg.replyTo,
          body: nextSnippet,
        },
      };
    }
    return msg;
  });
}

/**
 * Immutably removes a deleted chat message and marks reply references pointing to it.
 */
export function applyChatMessageDelete(
  messages: ChatMessage[],
  deletedMessageId: string
): ChatMessage[] {
  const result: ChatMessage[] = [];
  for (const msg of messages) {
    if (msg.id === deletedMessageId) continue;
    if (msg.replyTo && msg.replyTo.id === deletedMessageId) {
      result.push({
        ...msg,
        replyTo: {
          ...msg.replyTo,
          body: DELETED_REPLY_PLACEHOLDER,
        },
      });
    } else {
      result.push(msg);
    }
  }
  return result;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

/**
 * Returns a YYYY-MM-DD key in the caller's local calendar timezone, or null for invalid timestamps.
 */
export function getChatLocalDateKey(isoOrDate: string | number | Date): string | null {
  const date = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(date.getTime())) return null;
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/**
 * Returns true when a message should display a date header before it (first message or crosses a local calendar day).
 */
export function shouldShowChatDateDivider(
  previousCreatedAt: string | null | undefined,
  currentCreatedAt: string
): boolean {
  const currentKey = getChatLocalDateKey(currentCreatedAt);
  if (!currentKey) return false;
  if (!previousCreatedAt) return true;
  const previousKey = getChatLocalDateKey(previousCreatedAt);
  return previousKey !== currentKey;
}

/**
 * Formats a concise human-friendly calendar day header ('Today', 'Yesterday', 'Mon, Dec 14', or 'Mon, Dec 14, 2025').
 */
export function formatChatDateDividerLabel(
  isoOrDate: string | number | Date,
  nowMs: number = Date.now(),
  locale?: string
): string {
  const date = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  const dateKey = getChatLocalDateKey(date);
  if (!dateKey) return '';

  const now = new Date(nowMs);
  const todayKey = getChatLocalDateKey(now);
  if (dateKey === todayKey) return 'Today';

  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (dateKey === getChatLocalDateKey(yesterday)) return 'Yesterday';

  const sameYear = date.getFullYear() === now.getFullYear();
  return new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  }).format(date);
}

/**
 * Formats full date + time for message timestamp tooltips so older messages retain exact date context.
 */
export function formatChatFullDateTime(
  isoOrDate: string | number | Date,
  locale?: string
): string {
  const date = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(locale, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}


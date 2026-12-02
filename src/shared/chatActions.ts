import type { ChatMessage, GlobalRole, RoomRole } from './types';
import { buildReplySnippet } from './validation';

export const MAX_CHAT_BODY_LENGTH = 500;
export const DELETED_REPLY_PLACEHOLDER = 'Message deleted';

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

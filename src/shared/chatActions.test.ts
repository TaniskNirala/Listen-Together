import test from 'node:test';
import assert from 'node:assert/strict';
import type { ChatMessage } from './types';
import {
  appendLiveChatMessage,
  applyChatMessageDelete,
  applyChatMessageEdit,
  canDeleteChatMessage,
  canEditChatMessage,
  clampChatPageLimit,
  DEFAULT_CHAT_PAGE_SIZE,
  DELETED_REPLY_PLACEHOLDER,
  formatChatDateDividerLabel,
  formatChatFullDateTime,
  getChatLocalDateKey,
  MAX_CHAT_PAGE_SIZE,
  mergeOlderChatMessages,
  shouldShowChatDateDivider,
  validateEditedChatBody,
} from './chatActions';

function makeMsg(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'msg-1',
    roomId: 1,
    userId: 10,
    username: 'alice',
    body: 'hello world',
    createdAt: '2026-12-02T12:00:00.000Z',
    editedAt: null,
    replyTo: null,
    lyricTag: null,
    ...overrides,
  };
}

test('canEditChatMessage only permits the original message author', () => {
  const msg = makeMsg({ userId: 10 });
  assert.equal(canEditChatMessage(msg, { userId: 10 }), true);
  assert.equal(canEditChatMessage(msg, { userId: 20 }), false);
  assert.equal(canEditChatMessage(makeMsg({ userId: null }), { userId: 10 }), false);
});

test('canDeleteChatMessage allows author, room host, and global admin only', () => {
  const msg = makeMsg({ userId: 10 });
  assert.equal(
    canDeleteChatMessage(msg, { userId: 10, globalRole: 'user', roomRole: 'listener' }),
    true
  );
  assert.equal(
    canDeleteChatMessage(msg, { userId: 20, globalRole: 'user', roomRole: 'host' }),
    true
  );
  assert.equal(
    canDeleteChatMessage(msg, { userId: 30, globalRole: 'admin', roomRole: 'listener' }),
    true
  );
  assert.equal(
    canDeleteChatMessage(msg, { userId: 20, globalRole: 'user', roomRole: 'dj' }),
    false
  );
  assert.equal(
    canDeleteChatMessage(msg, { userId: 20, globalRole: 'user', roomRole: 'listener' }),
    false
  );
});

test('validateEditedChatBody enforces bounds and allows empty comment when lyricTag exists', () => {
  assert.deepEqual(validateEditedChatBody('  updated line  ', false), {
    ok: true,
    body: 'updated line',
  });
  assert.equal(validateEditedChatBody('   ', false).ok, false);
  assert.deepEqual(validateEditedChatBody('   ', true), {
    ok: true,
    body: '',
  });
  assert.equal(validateEditedChatBody('a'.repeat(501), false).ok, false);
});

test('applyChatMessageEdit updates the target message and refreshes referencing reply snippets', () => {
  const m1 = makeMsg({ id: 'm1', body: 'original text' });
  const m2 = makeMsg({
    id: 'm2',
    userId: 20,
    username: 'bob',
    body: 'agreed!',
    replyTo: { id: 'm1', username: 'alice', body: 'original text' },
  });

  const edited: ChatMessage = {
    ...m1,
    body: 'edited text!',
    editedAt: '2026-12-02T12:01:00.000Z',
  };

  const next = applyChatMessageEdit([m1, m2], edited);
  assert.equal(next.length, 2);
  assert.equal(next[0].body, 'edited text!');
  assert.equal(next[0].editedAt, '2026-12-02T12:01:00.000Z');
  assert.equal(next[1].replyTo?.body, 'edited text!');
});

test('applyChatMessageDelete removes the message and marks referencing reply snippets as deleted', () => {
  const m1 = makeMsg({ id: 'm1', body: 'to be removed' });
  const m2 = makeMsg({
    id: 'm2',
    userId: 20,
    username: 'bob',
    body: 'replying here',
    replyTo: { id: 'm1', username: 'alice', body: 'to be removed' },
  });

  const next = applyChatMessageDelete([m1, m2], 'm1');
  assert.equal(next.length, 1);
  assert.equal(next[0].id, 'm2');
  assert.equal(next[0].replyTo?.body, DELETED_REPLY_PLACEHOLDER);
});

test('clampChatPageLimit enforces safe page bounds with sensible fallback', () => {
  assert.equal(clampChatPageLimit(undefined), DEFAULT_CHAT_PAGE_SIZE);
  assert.equal(clampChatPageLimit(''), DEFAULT_CHAT_PAGE_SIZE);
  assert.equal(clampChatPageLimit(-5), DEFAULT_CHAT_PAGE_SIZE);
  assert.equal(clampChatPageLimit(25), 25);
  assert.equal(clampChatPageLimit('50'), 50);
  assert.equal(clampChatPageLimit(9999), MAX_CHAT_PAGE_SIZE);
});

test('appendLiveChatMessage retains unlimited messages past 100 and deduplicates by id', () => {
  let list: ChatMessage[] = [];
  for (let i = 1; i <= 150; i++) {
    list = appendLiveChatMessage(list, makeMsg({ id: `m-${i}`, body: `Message ${i}` }));
  }
  assert.equal(list.length, 150);
  assert.equal(list[0].id, 'm-1');
  assert.equal(list[149].id, 'm-150');

  const deduped = appendLiveChatMessage(list, makeMsg({ id: 'm-150', body: 'Message 150' }));
  assert.equal(deduped.length, 150);
});

test('mergeOlderChatMessages prepends older pages chronologically without duplicates', () => {
  const existing = [
    makeMsg({ id: 'm-3', body: 'third' }),
    makeMsg({ id: 'm-4', body: 'fourth' }),
  ];
  const olderPage = [
    makeMsg({ id: 'm-1', body: 'first' }),
    makeMsg({ id: 'm-2', body: 'second' }),
    makeMsg({ id: 'm-3', body: 'third-dup' }),
  ];

  const merged = mergeOlderChatMessages(existing, olderPage);
  assert.deepEqual(
    merged.map((m) => m.id),
    ['m-1', 'm-2', 'm-3', 'm-4']
  );
  assert.equal(merged[2].body, 'third');
});

test('chat date divider helpers distinguish Today, Yesterday, same-year dates, and prior-year dates', () => {
  const now = new Date(2026, 11, 16, 18, 30, 0); // Dec 16, 2026 local
  const todayMsg = new Date(2026, 11, 16, 9, 15, 0);
  const yesterdayMsg = new Date(2026, 11, 15, 23, 45, 0);
  const olderSameYearMsg = new Date(2026, 10, 8, 14, 0, 0);
  const priorYearMsg = new Date(2025, 11, 31, 20, 0, 0);

  assert.equal(getChatLocalDateKey(todayMsg), '2026-12-16');
  assert.equal(getChatLocalDateKey('not-a-date'), null);

  assert.equal(formatChatDateDividerLabel(todayMsg, now.getTime(), 'en-US'), 'Today');
  assert.equal(formatChatDateDividerLabel(yesterdayMsg, now.getTime(), 'en-US'), 'Yesterday');

  const olderLabel = formatChatDateDividerLabel(olderSameYearMsg, now.getTime(), 'en-US');
  assert.ok(olderLabel.includes('Nov') && olderLabel.includes('8'), `Unexpected same-year label: ${olderLabel}`);
  assert.equal(olderLabel.includes('2026'), false);

  const priorYearLabel = formatChatDateDividerLabel(priorYearMsg, now.getTime(), 'en-US');
  assert.ok(
    priorYearLabel.includes('Dec') && priorYearLabel.includes('31') && priorYearLabel.includes('2025'),
    `Unexpected prior-year label: ${priorYearLabel}`
  );

  assert.equal(shouldShowChatDateDivider(null, todayMsg.toISOString()), true);
  assert.equal(shouldShowChatDateDivider(todayMsg.toISOString(), new Date(2026, 11, 16, 22, 0, 0).toISOString()), false);
  assert.equal(shouldShowChatDateDivider(yesterdayMsg.toISOString(), todayMsg.toISOString()), true);
  assert.equal(shouldShowChatDateDivider(todayMsg.toISOString(), 'invalid-date'), false);

  const fullStamp = formatChatFullDateTime(olderSameYearMsg, 'en-US');
  assert.ok(fullStamp.includes('Nov') && fullStamp.includes('2026'), `Unexpected full timestamp: ${fullStamp}`);
});



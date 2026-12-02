import test from 'node:test';
import assert from 'node:assert/strict';
import type { ChatMessage } from './types';
import {
  applyChatMessageDelete,
  applyChatMessageEdit,
  canDeleteChatMessage,
  canEditChatMessage,
  DELETED_REPLY_PLACEHOLDER,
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

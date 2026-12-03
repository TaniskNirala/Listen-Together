import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyNicknameUpdate,
  canEditNicknamePair,
  MAX_NICKNAME_LENGTH,
  resolveDisplayName,
  validateNickname,
} from './nicknames';
import type { NicknameEntry } from './types';

test('validateNickname trims, strips control chars, allows empty clear, and enforces max length', () => {
  const valid = validateNickname('  DJ   Ace\u200B  ');
  assert.equal(valid.valid, true);
  assert.equal(valid.cleaned, 'DJ Ace');

  const cleared = validateNickname('   ');
  assert.equal(cleared.valid, true);
  assert.equal(cleared.cleaned, '');

  const tooLong = validateNickname('a'.repeat(MAX_NICKNAME_LENGTH + 1));
  assert.equal(tooLong.valid, false);
  assert.ok(tooLong.error);
});

test('canEditNicknamePair allows both viewer and target user, rejects self and third parties', () => {
  // Alice (1) is viewer, Bob (2) is target
  assert.equal(canEditNicknamePair(1, 1, 2), true); // viewer edits
  assert.equal(canEditNicknamePair(2, 1, 2), true); // target edits how viewer sees them
  assert.equal(canEditNicknamePair(3, 1, 2), false); // unrelated 3rd user rejected
  assert.equal(canEditNicknamePair(1, 1, 1), false); // cannot set nickname for self
  assert.equal(canEditNicknamePair(0, 1, 2), false); // invalid actor
});

test('resolveDisplayName returns custom nickname when set and falls back cleanly', () => {
  const entry: NicknameEntry = {
    viewerId: 1,
    targetId: 2,
    viewerUsername: 'alice',
    targetUsername: 'bob',
    nickname: 'Captain Bob',
    updatedByUserId: 2,
    updatedByUsername: 'bob',
    updatedAt: '2026-12-02T00:00:00.000Z',
  };

  const resolvedCustom = resolveDisplayName({ 2: entry }, 2, 'bob');
  assert.deepEqual(resolvedCustom, {
    displayName: 'Captain Bob',
    originalUsername: 'bob',
    isCustom: true,
  });

  const resolvedDefault = resolveDisplayName({ 2: entry }, 3, 'charlie');
  assert.deepEqual(resolvedDefault, {
    displayName: 'charlie',
    originalUsername: 'charlie',
    isCustom: false,
  });

  const resolvedSameAsUsername = resolveDisplayName(
    { 2: { ...entry, nickname: 'bob' } },
    2,
    'bob'
  );
  assert.equal(resolvedSameAsUsername.isCustom, false);
  assert.equal(resolvedSameAsUsername.displayName, 'bob');
});

test('applyNicknameUpdate updates seenByMe for viewer and howOthersSeeMe for target, including clears', () => {
  const entry: NicknameEntry = {
    viewerId: 1,
    targetId: 2,
    viewerUsername: 'alice',
    targetUsername: 'bob',
    nickname: 'Night Owl',
    updatedByUserId: 2,
    updatedByUsername: 'bob',
    updatedAt: '2026-12-02T00:00:00.000Z',
  };

  // Viewer (1) receives update
  const viewerAfterSet = applyNicknameUpdate(
    { seenByMe: {}, howOthersSeeMe: {} },
    1,
    { viewerId: 1, targetId: 2, entry, actorUserId: 2, actorUsername: 'bob' }
  );
  assert.equal(viewerAfterSet.seenByMe[2]?.nickname, 'Night Owl');
  assert.equal(Object.keys(viewerAfterSet.howOthersSeeMe).length, 0);

  // Target (2) receives same update
  const targetAfterSet = applyNicknameUpdate(
    { seenByMe: {}, howOthersSeeMe: {} },
    2,
    { viewerId: 1, targetId: 2, entry, actorUserId: 2, actorUsername: 'bob' }
  );
  assert.equal(targetAfterSet.howOthersSeeMe[1]?.nickname, 'Night Owl');
  assert.equal(Object.keys(targetAfterSet.seenByMe).length, 0);

  // Clearing removes the record cleanly
  const viewerAfterClear = applyNicknameUpdate(viewerAfterSet, 1, {
    viewerId: 1,
    targetId: 2,
    entry: null,
    actorUserId: 1,
    actorUsername: 'alice',
  });
  assert.equal(viewerAfterClear.seenByMe[2], undefined);
});

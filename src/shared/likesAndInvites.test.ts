import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildRoomInviteUrl,
  canInviteUserToRoom,
  summarizeRoomLikeStats,
  summarizeTrackLikes,
  toggleTrackLikeInList,
} from './likesAndInvites';
import type { TrackLikeRecord } from './types';

function makeLike(overrides: Partial<TrackLikeRecord> & { userId: number; username: string; youtubeId: string }): TrackLikeRecord {
  return {
    title: 'Sunset Drive',
    artist: 'The Midnight',
    createdAt: '2026-11-29T10:00:00.000Z',
    ...overrides,
  };
}

test('summarizeTrackLikes reports independent per-user state and human-readable labels', () => {
  const likes: TrackLikeRecord[] = [
    makeLike({ userId: 1, username: 'alice', youtubeId: 'vidA' }),
    makeLike({ userId: 2, username: 'bob', youtubeId: 'vidA' }),
    makeLike({ userId: 3, username: 'charlie', youtubeId: 'vidA' }),
    makeLike({ userId: 2, username: 'bob', youtubeId: 'vidB' }),
  ];

  const asAlice = summarizeTrackLikes(likes, 'vidA', 1);
  assert.equal(asAlice.count, 3);
  assert.equal(asAlice.likedByMe, true);
  assert.equal(asAlice.label, 'Liked by you, bob +1');

  const asDave = summarizeTrackLikes(likes, 'vidA', 4);
  assert.equal(asDave.count, 3);
  assert.equal(asDave.likedByMe, false);
  assert.equal(asDave.label, 'Liked by alice, bob +1');

  const vidBForAlice = summarizeTrackLikes(likes, 'vidB', 1);
  assert.equal(vidBForAlice.count, 1);
  assert.equal(vidBForAlice.likedByMe, false);
  assert.equal(vidBForAlice.label, 'Liked by bob');
});

test('toggleTrackLikeInList adds and removes only the acting member like without mutating input', () => {
  const initial: TrackLikeRecord[] = [
    makeLike({ userId: 1, username: 'alice', youtubeId: 'vidA' }),
  ];

  const added = toggleTrackLikeInList(
    initial,
    makeLike({ userId: 2, username: 'bob', youtubeId: 'vidA' })
  );
  assert.equal(added.liked, true);
  assert.equal(added.nextLikes.length, 2);
  assert.equal(initial.length, 1);

  const removed = toggleTrackLikeInList(
    added.nextLikes,
    makeLike({ userId: 1, username: 'alice', youtubeId: 'vidA' })
  );
  assert.equal(removed.liked, false);
  assert.equal(removed.nextLikes.length, 1);
  assert.equal(removed.nextLikes[0].userId, 2);

  const stats = summarizeRoomLikeStats(added.nextLikes);
  assert.deepEqual(stats, { totalLikes: 2, uniqueLikers: 2, uniqueTracks: 1 });
});

test('canInviteUserToRoom and buildRoomInviteUrl enforce invite eligibility and safe URL formatting', () => {
  assert.equal(buildRoomInviteUrl('https://pulseroom.app/', 'ab12cd'), 'https://pulseroom.app/room/AB12CD');

  assert.equal(
    canInviteUserToRoom({
      inviterUserId: 1,
      targetUserId: 1,
      targetDisabled: false,
      targetKicked: false,
      targetAlreadyOnlineInRoom: false,
    }).ok,
    false
  );

  assert.equal(
    canInviteUserToRoom({
      inviterUserId: 1,
      targetUserId: 2,
      targetDisabled: false,
      targetKicked: true,
      targetAlreadyOnlineInRoom: false,
    }).ok,
    false
  );

  assert.equal(
    canInviteUserToRoom({
      inviterUserId: 1,
      targetUserId: 2,
      targetDisabled: false,
      targetKicked: true,
      targetAlreadyOnlineInRoom: false,
      allowReinviteKicked: true,
    }).ok,
    true
  );

  assert.equal(
    canInviteUserToRoom({
      inviterUserId: 1,
      targetUserId: 2,
      targetDisabled: false,
      targetKicked: false,
      targetAlreadyOnlineInRoom: true,
    }).ok,
    false
  );

  assert.equal(
    canInviteUserToRoom({
      inviterUserId: 1,
      targetUserId: 2,
      targetDisabled: false,
      targetKicked: false,
      targetAlreadyOnlineInRoom: false,
    }).ok,
    true
  );
});


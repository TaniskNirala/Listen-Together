import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canControlPlayback,
  canAddTracks,
  canAddTracksToRoom,
  canManageRoom,
  canToggleRoomAllTimeHistory,
  canChangeMemberRole,
  canKickMember,
} from './permissions';

test('playback & queue permissions respect room controlMode and roles', () => {
  assert.equal(
    canControlPlayback({ globalRole: 'user', roomRole: 'listener', controlMode: 'everyone' }),
    true
  );
  assert.equal(
    canControlPlayback({ globalRole: 'user', roomRole: 'listener', controlMode: 'dj_only' }),
    false
  );
  assert.equal(
    canAddTracks({ globalRole: 'user', roomRole: 'listener', controlMode: 'dj_only' }),
    false
  );
  assert.equal(
    canControlPlayback({ globalRole: 'user', roomRole: 'dj', controlMode: 'dj_only' }),
    true
  );
  assert.equal(
    canControlPlayback({ globalRole: 'user', roomRole: 'host', controlMode: 'dj_only' }),
    true
  );
});

test('host and global admin can manage rooms, listeners and DJs cannot', () => {
  assert.equal(
    canManageRoom({ globalRole: 'user', roomRole: 'host', controlMode: 'dj_only' }),
    true
  );
  assert.equal(
    canManageRoom({ globalRole: 'admin', roomRole: 'listener', controlMode: 'dj_only' }),
    true
  );
  assert.equal(
    canManageRoom({ globalRole: 'user', roomRole: 'dj', controlMode: 'everyone' }),
    false
  );
});

test('role change and kick protections prevent self-action and targeting host', () => {
  assert.equal(
    canChangeMemberRole({
      actorRoomRole: 'host',
      actorGlobalRole: 'user',
      actorUserId: 1,
      targetUserId: 2,
      targetCurrentRole: 'listener',
      nextRole: 'dj',
    }).allowed,
    true
  );

  assert.equal(
    canChangeMemberRole({
      actorRoomRole: 'dj',
      actorGlobalRole: 'user',
      actorUserId: 2,
      targetUserId: 3,
      targetCurrentRole: 'listener',
      nextRole: 'dj',
    }).allowed,
    false
  );

  assert.equal(
    canChangeMemberRole({
      actorRoomRole: 'host',
      actorGlobalRole: 'user',
      actorUserId: 1,
      targetUserId: 1,
      targetCurrentRole: 'host',
      nextRole: 'dj',
    }).allowed,
    false
  );

  assert.equal(
    canKickMember({
      actorRoomRole: 'admin' as never,
      actorGlobalRole: 'admin',
      actorUserId: 9,
      targetUserId: 1,
      targetCurrentRole: 'host',
    }).allowed,
    false
  );

  assert.equal(
    canKickMember({
      actorRoomRole: 'host',
      actorGlobalRole: 'user',
      actorUserId: 1,
      targetUserId: 3,
      targetCurrentRole: 'dj',
    }).allowed,
    true
  );
});

test('canAddTracksToRoom allows authorized cross-room queueing while blocking password/dj-only/kicked abuse', () => {
  // Open non-password room: non-member can queue remotely, but cannot force playNow
  const openRemote = canAddTracksToRoom({
    actorUserId: 2,
    actorGlobalRole: 'user',
    roomHostUserId: 1,
    roomHasPassword: false,
    roomControlMode: 'everyone',
    memberRole: null,
    memberKicked: false,
    isCurrentMember: false,
  });
  assert.equal(openRemote.allowed, true);
  assert.equal(openRemote.canPlayNow, false);

  // Password room: non-member outsider is blocked
  const lockedOutsider = canAddTracksToRoom({
    actorUserId: 2,
    actorGlobalRole: 'user',
    roomHostUserId: 1,
    roomHasPassword: true,
    roomControlMode: 'everyone',
    memberRole: null,
    memberKicked: false,
    isCurrentMember: false,
  });
  assert.equal(lockedOutsider.allowed, false);

  // Password room: previously joined member can queue remotely
  const lockedMember = canAddTracksToRoom({
    actorUserId: 2,
    actorGlobalRole: 'user',
    roomHostUserId: 1,
    roomHasPassword: true,
    roomControlMode: 'everyone',
    memberRole: 'listener',
    memberKicked: false,
    isCurrentMember: false,
  });
  assert.equal(lockedMember.allowed, true);

  // DJ-only room: listener cannot queue remotely, DJ can
  assert.equal(
    canAddTracksToRoom({
      actorUserId: 2,
      actorGlobalRole: 'user',
      roomHostUserId: 1,
      roomHasPassword: false,
      roomControlMode: 'dj_only',
      memberRole: 'listener',
      memberKicked: false,
      isCurrentMember: false,
    }).allowed,
    false
  );
  const djRemote = canAddTracksToRoom({
    actorUserId: 2,
    actorGlobalRole: 'user',
    roomHostUserId: 1,
    roomHasPassword: false,
    roomControlMode: 'dj_only',
    memberRole: 'dj',
    memberKicked: false,
    isCurrentMember: false,
  });
  assert.equal(djRemote.allowed, true);
  assert.equal(djRemote.canPlayNow, true);

  // Kicked user is always blocked
  assert.equal(
    canAddTracksToRoom({
      actorUserId: 2,
      actorGlobalRole: 'user',
      roomHostUserId: 1,
      roomHasPassword: false,
      roomControlMode: 'everyone',
      memberRole: 'listener',
      memberKicked: true,
      isCurrentMember: false,
    }).allowed,
    false
  );
});

test('canToggleRoomAllTimeHistory allows strictly global admins only', () => {
  assert.equal(canToggleRoomAllTimeHistory('admin'), true);
  assert.equal(canToggleRoomAllTimeHistory('user'), false);
});


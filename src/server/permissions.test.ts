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
  canSeeRoom,
  canJoinInviteOnlyRoom,
  canInviteToRoom,
  canRenameRoom,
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

test('host and global admin can manage, invite, and rename rooms; listeners and DJs cannot', () => {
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

  assert.equal(canInviteToRoom({ actorUserId: 1, actorGlobalRole: 'user', roomHostUserId: 1 }), true);
  assert.equal(canInviteToRoom({ actorUserId: 9, actorGlobalRole: 'admin', roomHostUserId: 1 }), true);
  assert.equal(canInviteToRoom({ actorUserId: 2, actorGlobalRole: 'user', roomHostUserId: 1 }), false);

  assert.equal(canRenameRoom({ actorUserId: 1, actorGlobalRole: 'user', roomHostUserId: 1 }), true);
  assert.equal(canRenameRoom({ actorUserId: 9, actorGlobalRole: 'admin', roomHostUserId: 1 }), true);
  assert.equal(canRenameRoom({ actorUserId: 2, actorGlobalRole: 'user', roomHostUserId: 1 }), false);
});

test('canSeeRoom restricts visibility to admin, creator, invited, approved, or joined non-kicked members', () => {
  // Admin sees all rooms
  assert.equal(
    canSeeRoom({
      actorUserId: 99,
      actorGlobalRole: 'admin',
      roomHostUserId: 1,
      isMember: false,
      memberKicked: false,
      hasInvite: false,
    }),
    true
  );
  // Creator sees own room
  assert.equal(
    canSeeRoom({
      actorUserId: 1,
      actorGlobalRole: 'user',
      roomHostUserId: 1,
      isMember: false,
      memberKicked: false,
      hasInvite: false,
    }),
    true
  );
  // Unrelated user cannot see room
  assert.equal(
    canSeeRoom({
      actorUserId: 2,
      actorGlobalRole: 'user',
      roomHostUserId: 1,
      isMember: false,
      memberKicked: false,
      hasInvite: false,
    }),
    false
  );
  // Invited user sees room
  assert.equal(
    canSeeRoom({
      actorUserId: 2,
      actorGlobalRole: 'user',
      roomHostUserId: 1,
      isMember: false,
      memberKicked: false,
      hasInvite: true,
    }),
    true
  );
  // Joined member sees room
  assert.equal(
    canSeeRoom({
      actorUserId: 2,
      actorGlobalRole: 'user',
      roomHostUserId: 1,
      isMember: true,
      memberKicked: false,
      hasInvite: false,
    }),
    true
  );
  // Kicked user without fresh invite does NOT see room
  assert.equal(
    canSeeRoom({
      actorUserId: 2,
      actorGlobalRole: 'user',
      roomHostUserId: 1,
      isMember: true,
      memberKicked: true,
      hasInvite: false,
    }),
    false
  );
  // Kicked user re-invited by creator sees room again
  assert.equal(
    canSeeRoom({
      actorUserId: 2,
      actorGlobalRole: 'user',
      roomHostUserId: 1,
      isMember: true,
      memberKicked: true,
      hasInvite: true,
    }),
    true
  );
});

test('canJoinInviteOnlyRoom permits admin, creator, non-kicked members, invites, and approved passes', () => {
  assert.equal(
    canJoinInviteOnlyRoom({
      actorUserId: 2,
      actorGlobalRole: 'user',
      roomHostUserId: 1,
      isMember: false,
      memberKicked: false,
      hasPendingInvite: false,
      hasAcceptedInvite: false,
      hasApprovedPass: false,
    }).allowed,
    false
  );

  assert.equal(
    canJoinInviteOnlyRoom({
      actorUserId: 2,
      actorGlobalRole: 'user',
      roomHostUserId: 1,
      isMember: false,
      memberKicked: false,
      hasPendingInvite: true,
      hasAcceptedInvite: false,
      hasApprovedPass: false,
    }).allowed,
    true
  );

  assert.equal(
    canJoinInviteOnlyRoom({
      actorUserId: 2,
      actorGlobalRole: 'user',
      roomHostUserId: 1,
      isMember: true,
      memberKicked: true,
      hasPendingInvite: false,
      hasAcceptedInvite: true,
      hasApprovedPass: false,
    }).allowed,
    false
  );

  assert.equal(
    canJoinInviteOnlyRoom({
      actorUserId: 2,
      actorGlobalRole: 'user',
      roomHostUserId: 1,
      isMember: true,
      memberKicked: true,
      hasPendingInvite: true,
      hasAcceptedInvite: false,
      hasApprovedPass: false,
    }).allowed,
    true
  );

  assert.equal(
    canJoinInviteOnlyRoom({
      actorUserId: 9,
      actorGlobalRole: 'admin',
      roomHostUserId: 1,
      isMember: false,
      memberKicked: false,
      hasPendingInvite: false,
      hasAcceptedInvite: false,
      hasApprovedPass: false,
    }).allowed,
    true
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

test('canAddTracksToRoom enforces invite-only room membership, controlMode, and kick blocks', () => {
  // Non-member outsider without invite is blocked even in everyone mode
  const outsider = canAddTracksToRoom({
    actorUserId: 2,
    actorGlobalRole: 'user',
    roomHostUserId: 1,
    roomControlMode: 'everyone',
    memberRole: null,
    memberKicked: false,
    isCurrentMember: false,
    hasValidInvite: false,
  });
  assert.equal(outsider.allowed, false);

  // Invited user can queue remotely, without forcing playNow
  const invitedRemote = canAddTracksToRoom({
    actorUserId: 2,
    actorGlobalRole: 'user',
    roomHostUserId: 1,
    roomControlMode: 'everyone',
    memberRole: null,
    memberKicked: false,
    isCurrentMember: false,
    hasValidInvite: true,
  });
  assert.equal(invitedRemote.allowed, true);
  assert.equal(invitedRemote.canPlayNow, false);

  // Previously joined member can queue remotely in everyone mode
  const memberRemote = canAddTracksToRoom({
    actorUserId: 2,
    actorGlobalRole: 'user',
    roomHostUserId: 1,
    roomControlMode: 'everyone',
    memberRole: 'listener',
    memberKicked: false,
    isCurrentMember: false,
  });
  assert.equal(memberRemote.allowed, true);
  assert.equal(memberRemote.canPlayNow, false);

  // DJ-only room: listener cannot queue remotely, DJ can
  assert.equal(
    canAddTracksToRoom({
      actorUserId: 2,
      actorGlobalRole: 'user',
      roomHostUserId: 1,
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
      roomControlMode: 'everyone',
      memberRole: 'listener',
      memberKicked: true,
      isCurrentMember: false,
      hasValidInvite: true,
    }).allowed,
    false
  );
});

test('canToggleRoomAllTimeHistory allows strictly global admins only', () => {
  assert.equal(canToggleRoomAllTimeHistory('admin'), true);
  assert.equal(canToggleRoomAllTimeHistory('user'), false);
});



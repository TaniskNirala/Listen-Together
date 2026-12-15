import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canApproveJoinRequest,
  canRequestJoinMemberRoom,
  formatMemberActivityLine,
  parseAvailability,
  sanitizeCustomStatusText,
  sanitizeUserStatusPreference,
  sortOnlineMembers,
} from './userStatus';
import type { OnlineMemberPresence } from './types';

test('sanitizes Discord-style availability and custom status text safely', () => {
  assert.equal(parseAvailability('dnd'), 'dnd');
  assert.equal(parseAvailability('invisible'), 'invisible');
  assert.equal(parseAvailability('unknown'), 'online');

  assert.equal(sanitizeCustomStatusText('  Vibing\t\n to   lo-fi  '), 'Vibing to lo-fi');
  assert.equal(sanitizeCustomStatusText('a'.repeat(120)).length, 60);

  const pref = sanitizeUserStatusPreference({
    availability: 'idle',
    customText: '  Studying  ',
    showRoomActivity: false,
  });
  assert.deepEqual(pref, {
    availability: 'idle',
    customText: 'Studying',
    showRoomActivity: false,
  });
});

test('sorts online members with active room listeners first, then availability and username', () => {
  const members: OnlineMemberPresence[] = [
    {
      userId: 1,
      username: 'zoe',
      role: 'user',
      availability: 'online',
      customText: '',
      room: null,
    },
    {
      userId: 2,
      username: 'bob',
      role: 'user',
      availability: 'idle',
      customText: '',
      room: {
        code: 'ROOM01',
        name: 'Chill Den',
        hasPassword: false,
        listenerCount: 2,
        currentTrackTitle: 'Ocean Waves',
        currentTrackArtist: 'Drift',
        isPlaying: true,
      },
    },
    {
      userId: 3,
      username: 'alice',
      role: 'admin',
      availability: 'online',
      customText: 'DJing',
      room: {
        code: 'ROOM02',
        name: 'Vinyl Club',
        hasPassword: true,
        listenerCount: 1,
        currentTrackTitle: null,
        currentTrackArtist: null,
        isPlaying: false,
      },
    },
  ];

  const sorted = sortOnlineMembers(members, 1);
  assert.deepEqual(
    sorted.map((m) => m.username),
    ['bob', 'alice', 'zoe']
  );

  const activity = formatMemberActivityLine(sorted[0]);
  assert.equal(activity.primary, 'In Chill Den');
  assert.equal(activity.secondary, 'Listening to Ocean Waves · Drift');
  assert.equal(formatMemberActivityLine(sorted[2]).primary, 'In Lobby');
});

test('enforces request-to-join eligibility and strict creator/admin approval rules', () => {
  const alice: OnlineMemberPresence = {
    userId: 10,
    username: 'alice',
    role: 'user',
    availability: 'online',
    customText: '',
    room: {
      code: 'SECRET',
      name: 'Locked Lounge',
      hasPassword: false,
      listenerCount: 1,
      currentTrackTitle: null,
      currentTrackArtist: null,
      isPlaying: false,
    },
  };

  assert.equal(
    canRequestJoinMemberRoom({ viewerUserId: 10, member: alice, viewerCurrentRoomCode: null })
      .allowed,
    false
  );
  assert.equal(
    canRequestJoinMemberRoom({ viewerUserId: 11, member: alice, viewerCurrentRoomCode: 'SECRET' })
      .allowed,
    false
  );
  assert.equal(
    canRequestJoinMemberRoom({ viewerUserId: 11, member: alice, viewerCurrentRoomCode: null })
      .allowed,
    true
  );

  // Regular listener and DJ cannot approve — only room creator (host) or admin
  assert.equal(
    canApproveJoinRequest({
      responderGlobalRole: 'user',
      responderRoomRole: 'listener',
      responderOnlineInRoom: true,
      responderKicked: false,
    }),
    false
  );
  assert.equal(
    canApproveJoinRequest({
      responderGlobalRole: 'user',
      responderRoomRole: 'dj',
      responderOnlineInRoom: true,
      responderKicked: false,
    }),
    false
  );
  assert.equal(
    canApproveJoinRequest({
      responderGlobalRole: 'user',
      responderRoomRole: 'host',
      responderOnlineInRoom: true,
      responderKicked: false,
    }),
    true
  );
  assert.equal(
    canApproveJoinRequest({
      responderGlobalRole: 'admin',
      responderRoomRole: null,
      responderOnlineInRoom: false,
      responderKicked: false,
    }),
    true
  );
  // Offline host cannot approve via socket unless admin
  assert.equal(
    canApproveJoinRequest({
      responderGlobalRole: 'user',
      responderRoomRole: 'host',
      responderOnlineInRoom: false,
      responderKicked: false,
    }),
    false
  );
  // Kicked user can never approve
  assert.equal(
    canApproveJoinRequest({
      responderGlobalRole: 'user',
      responderRoomRole: 'host',
      responderOnlineInRoom: true,
      responderKicked: true,
    }),
    false
  );
});



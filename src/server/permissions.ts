import type { ControlMode, GlobalRole, RoomRole } from '../shared/types';

export interface PermissionContext {
  globalRole: GlobalRole;
  roomRole: RoomRole;
  controlMode: ControlMode;
}

/**
 * Can this user play, pause, seek, skip, change repeat/shuffle, or reorder/remove tracks?
 */
export function canControlPlayback(ctx: PermissionContext): boolean {
  if (ctx.roomRole === 'host' || ctx.roomRole === 'dj') {
    return true;
  }
  return ctx.controlMode === 'everyone';
}

/**
 * Can this user add tracks or import playlists to the queue?
 */
export function canAddTracks(ctx: PermissionContext): boolean {
  if (ctx.roomRole === 'host' || ctx.roomRole === 'dj') {
    return true;
  }
  return ctx.controlMode === 'everyone';
}

export interface RoomQueueAccessParams {
  actorUserId: number;
  actorGlobalRole: GlobalRole;
  roomHostUserId: number;
  roomHasPassword: boolean;
  roomControlMode: ControlMode;
  memberRole: RoomRole | null;
  memberKicked: boolean;
  isCurrentMember: boolean;
}

/**
 * Evaluates whether an authenticated user can queue tracks into a room (either their
 * current room or another room remotely) while strictly enforcing kick, password-privacy,
 * and host/DJ control-mode rules.
 */
export function canAddTracksToRoom(params: RoomQueueAccessParams): {
  allowed: boolean;
  canPlayNow: boolean;
  reason?: string;
} {
  if (params.memberKicked) {
    return {
      allowed: false,
      canPlayNow: false,
      reason: 'You cannot add tracks to this room.',
    };
  }

  const effectiveRole: RoomRole =
    params.actorUserId === params.roomHostUserId
      ? 'host'
      : params.memberRole || 'listener';

  const hasPasswordAccess =
    !params.roomHasPassword ||
    effectiveRole === 'host' ||
    params.actorGlobalRole === 'admin' ||
    params.memberRole !== null;

  if (!hasPasswordAccess) {
    return {
      allowed: false,
      canPlayNow: false,
      reason: 'This room is password-protected. Join it first to add songs to its queue.',
    };
  }

  const allowed = canAddTracks({
    globalRole: params.actorGlobalRole,
    roomRole: effectiveRole,
    controlMode: params.roomControlMode,
  });

  if (!allowed) {
    return {
      allowed: false,
      canPlayNow: false,
      reason: 'Only DJs and the host can add tracks in this room.',
    };
  }

  const canPlayNow =
    params.isCurrentMember ||
    effectiveRole === 'host' ||
    effectiveRole === 'dj';

  return { allowed: true, canPlayNow };
}

/**
 * Can this user promote/demote roles, kick members, or change room control mode?
 */
export function canManageRoom(ctx: PermissionContext): boolean {
  return ctx.roomRole === 'host' || ctx.globalRole === 'admin';
}

/**
 * Only administrators can toggle per-room all-time history archiving (room hosts cannot).
 */
export function canToggleRoomAllTimeHistory(globalRole: GlobalRole): boolean {
  return globalRole === 'admin';
}

/**
 * Validates whether actor can change target's role in a room.
 */
export function canChangeMemberRole(params: {
  actorRoomRole: RoomRole;
  actorGlobalRole: GlobalRole;
  actorUserId: number;
  targetUserId: number;
  targetCurrentRole: RoomRole;
  nextRole: RoomRole;
}): { allowed: boolean; reason?: string } {
  const {
    actorRoomRole,
    actorGlobalRole,
    actorUserId,
    targetUserId,
    targetCurrentRole,
    nextRole,
  } = params;

  if (actorRoomRole !== 'host' && actorGlobalRole !== 'admin') {
    return { allowed: false, reason: 'Only the room host can manage roles.' };
  }
  if (actorUserId === targetUserId) {
    return { allowed: false, reason: 'You cannot change your own role.' };
  }
  if (targetCurrentRole === 'host') {
    return { allowed: false, reason: 'Cannot change the room host role.' };
  }
  if (nextRole !== 'dj' && nextRole !== 'listener') {
    return { allowed: false, reason: 'Target role must be DJ or listener.' };
  }
  return { allowed: true };
}

/**
 * Validates whether actor can kick target from a room.
 */
export function canKickMember(params: {
  actorRoomRole: RoomRole;
  actorGlobalRole: GlobalRole;
  actorUserId: number;
  targetUserId: number;
  targetCurrentRole: RoomRole;
}): { allowed: boolean; reason?: string } {
  const { actorRoomRole, actorGlobalRole, actorUserId, targetUserId, targetCurrentRole } = params;
  if (actorRoomRole !== 'host' && actorGlobalRole !== 'admin') {
    return { allowed: false, reason: 'Only the room host can kick members.' };
  }
  if (actorUserId === targetUserId) {
    return { allowed: false, reason: 'You cannot kick yourself.' };
  }
  if (targetCurrentRole === 'host') {
    return { allowed: false, reason: 'Cannot kick the room host.' };
  }
  return { allowed: true };
}

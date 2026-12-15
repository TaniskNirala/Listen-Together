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

export interface RoomVisibilityParams {
  actorUserId: number;
  actorGlobalRole: GlobalRole;
  roomHostUserId: number;
  isMember: boolean;
  memberKicked: boolean;
  hasInvite: boolean;
  hasApprovedPass?: boolean;
}

/**
 * Admins see all rooms. Everyone else sees only rooms they created, joined, or were invited to
 * (unless kicked).
 */
export function canSeeRoom(params: RoomVisibilityParams): boolean {
  if (params.actorGlobalRole === 'admin') return true;
  if (params.actorUserId === params.roomHostUserId) return true;
  if (params.memberKicked && !params.hasInvite && !params.hasApprovedPass) return false;
  return params.isMember || params.hasInvite || Boolean(params.hasApprovedPass);
}

/**
 * Evaluates whether a user may enter an invite-only room.
 */
export function canJoinInviteOnlyRoom(params: {
  actorUserId: number;
  actorGlobalRole: GlobalRole;
  roomHostUserId: number;
  isMember: boolean;
  memberKicked: boolean;
  hasPendingInvite: boolean;
  hasAcceptedInvite: boolean;
  hasApprovedPass: boolean;
}): { allowed: boolean; reason?: string } {
  if (params.actorGlobalRole === 'admin') {
    return { allowed: true };
  }
  if (params.actorUserId === params.roomHostUserId) {
    return { allowed: true };
  }
  if (params.memberKicked && !params.hasPendingInvite) {
    return { allowed: false, reason: 'You have been removed from this room by the host.' };
  }
  if (
    (params.isMember && !params.memberKicked) ||
    params.hasPendingInvite ||
    (params.hasAcceptedInvite && !params.memberKicked) ||
    params.hasApprovedPass
  ) {
    return { allowed: true };
  }
  return {
    allowed: false,
    reason: 'This room is invite-only. Ask the room creator for an invite.',
  };
}

export interface RoomQueueAccessParams {
  actorUserId: number;
  actorGlobalRole: GlobalRole;
  roomHostUserId: number;
  roomHasPassword?: boolean;
  roomControlMode: ControlMode;
  memberRole: RoomRole | null;
  memberKicked: boolean;
  isCurrentMember: boolean;
  hasValidInvite?: boolean;
}

/**
 * Evaluates whether an authenticated user can queue tracks into a room (either their
 * current room or another room remotely) while strictly enforcing kick, invite-only access,
 * and host/DJ control-mode rules.
 */
export function canAddTracksToRoom(params: RoomQueueAccessParams): {
  allowed: boolean;
  canPlayNow: boolean;
  reason?: string;
} {
  if (params.memberKicked && params.actorGlobalRole !== 'admin' && params.actorUserId !== params.roomHostUserId) {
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

  const hasRoomAccess =
    params.actorGlobalRole === 'admin' ||
    effectiveRole === 'host' ||
    (params.memberRole !== null && !params.memberKicked) ||
    Boolean(params.hasValidInvite);

  if (!hasRoomAccess) {
    return {
      allowed: false,
      canPlayNow: false,
      reason: 'This room is invite-only. Ask the room creator to invite you first.',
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
    effectiveRole === 'dj' ||
    params.actorGlobalRole === 'admin';

  return { allowed: true, canPlayNow };
}

/**
 * Can this user promote/demote roles, kick members, or change room control mode?
 */
export function canManageRoom(ctx: PermissionContext): boolean {
  return ctx.roomRole === 'host' || ctx.globalRole === 'admin';
}

/**
 * Only the room creator (host) or an admin can invite users to an invite-only room.
 */
export function canInviteToRoom(params: {
  actorUserId: number;
  actorGlobalRole: GlobalRole;
  roomHostUserId: number;
}): boolean {
  return params.actorGlobalRole === 'admin' || params.actorUserId === params.roomHostUserId;
}

/**
 * Only the room creator (host) or an admin can rename a room.
 */
export function canRenameRoom(params: {
  actorUserId: number;
  actorGlobalRole: GlobalRole;
  roomHostUserId: number;
}): boolean {
  return params.actorGlobalRole === 'admin' || params.actorUserId === params.roomHostUserId;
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

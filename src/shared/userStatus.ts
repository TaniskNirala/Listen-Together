import type {
  GlobalRole,
  OnlineMemberPresence,
  RoomRole,
  UserAvailability,
  UserStatusPreference,
} from './types';

export const USER_STATUS_STORAGE_KEY = 'pulseroom-user-status';

export const DEFAULT_USER_STATUS: UserStatusPreference = {
  availability: 'online',
  customText: '',
  showRoomActivity: true,
};

const VALID_AVAILABILITIES = new Set<UserAvailability>(['online', 'idle', 'dnd', 'invisible']);

export function parseAvailability(raw: unknown): UserAvailability {
  if (typeof raw === 'string' && VALID_AVAILABILITIES.has(raw as UserAvailability)) {
    return raw as UserAvailability;
  }
  return 'online';
}

export function sanitizeCustomStatusText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
}

export function sanitizeUserStatusPreference(raw: unknown): UserStatusPreference {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_USER_STATUS };
  }
  const obj = raw as Partial<UserStatusPreference>;
  return {
    availability: parseAvailability(obj.availability),
    customText: sanitizeCustomStatusText(obj.customText),
    showRoomActivity: obj.showRoomActivity !== false,
  };
}

export function getAvailabilityMeta(availability: UserAvailability): {
  label: string;
  description: string;
  dotClass: string;
  textClass: string;
} {
  switch (availability) {
    case 'online':
      return {
        label: 'Online',
        description: 'Visible to everyone',
        dotClass: 'bg-emerald-500',
        textClass: 'text-emerald-600 dark:text-emerald-400',
      };
    case 'idle':
      return {
        label: 'Idle',
        description: 'Away from keyboard',
        dotClass: 'bg-amber-400',
        textClass: 'text-amber-600 dark:text-amber-400',
      };
    case 'dnd':
      return {
        label: 'Do Not Disturb',
        description: 'Mute incoming alerts',
        dotClass: 'bg-rose-500',
        textClass: 'text-rose-600 dark:text-rose-400',
      };
    case 'invisible':
      return {
        label: 'Invisible',
        description: 'Appear offline & hide room',
        dotClass: 'bg-slate-400 dark:bg-slate-500',
        textClass: 'text-slate-500 dark:text-slate-400',
      };
  }
}

export function formatMemberActivityLine(member: OnlineMemberPresence): {
  primary: string;
  secondary: string | null;
} {
  if (member.room) {
    const primary = `In ${member.room.name}`;
    if (member.room.currentTrackTitle) {
      const verb = member.room.isPlaying ? 'Listening to' : 'Paused';
      const secondary = member.room.currentTrackArtist
        ? `${verb} ${member.room.currentTrackTitle} · ${member.room.currentTrackArtist}`
        : `${verb} ${member.room.currentTrackTitle}`;
      return { primary, secondary };
    }
    return {
      primary,
      secondary: `${member.room.listenerCount} ${member.room.listenerCount === 1 ? 'listener' : 'listeners'}`,
    };
  }

  return {
    primary: 'In Lobby',
    secondary: null,
  };
}

const AVAILABILITY_RANK: Record<Exclude<UserAvailability, 'invisible'>, number> = {
  online: 0,
  idle: 1,
  dnd: 2,
};

export function sortOnlineMembers(
  members: OnlineMemberPresence[],
  currentUserId: number
): OnlineMemberPresence[] {
  return [...members].sort((a, b) => {
    const aInRoom = a.room ? 1 : 0;
    const bInRoom = b.room ? 1 : 0;
    if (aInRoom !== bInRoom) return bInRoom - aInRoom;

    const aPlaying = a.room?.isPlaying ? 1 : 0;
    const bPlaying = b.room?.isPlaying ? 1 : 0;
    if (aPlaying !== bPlaying) return bPlaying - aPlaying;

    const aRank = AVAILABILITY_RANK[a.availability] ?? 3;
    const bRank = AVAILABILITY_RANK[b.availability] ?? 3;
    if (aRank !== bRank) return aRank - bRank;

    if (a.userId === currentUserId) return -1;
    if (b.userId === currentUserId) return 1;

    return a.username.localeCompare(b.username);
  });
}

export function canRequestJoinMemberRoom(params: {
  viewerUserId: number;
  member: OnlineMemberPresence;
  viewerCurrentRoomCode: string | null;
}): { allowed: boolean; reason?: string } {
  if (params.member.userId === params.viewerUserId) {
    return { allowed: false, reason: 'This is your own status.' };
  }
  if (!params.member.room) {
    return { allowed: false, reason: 'Member is not in a room.' };
  }
  if (
    params.viewerCurrentRoomCode &&
    params.viewerCurrentRoomCode.toUpperCase() === params.member.room.code.toUpperCase()
  ) {
    return { allowed: false, reason: 'You are already in this room.' };
  }
  return { allowed: true };
}

export function canApproveJoinRequest(params: {
  responderGlobalRole: GlobalRole;
  responderRoomRole: RoomRole | null;
  responderOnlineInRoom: boolean;
  responderKicked: boolean;
  roomHasPassword: boolean;
}): boolean {
  if (params.responderKicked) return false;
  if (params.responderGlobalRole === 'admin') return true;
  if (!params.responderOnlineInRoom || !params.responderRoomRole) return false;

  if (params.responderRoomRole === 'host' || params.responderRoomRole === 'dj') {
    return true;
  }

  // In password-protected rooms, only Host, DJs, or Admin may admit new listeners
  return !params.roomHasPassword;
}


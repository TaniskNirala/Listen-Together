import crypto from 'node:crypto';
import { db } from './db';
import { config } from './config';
import { logger } from './logger';
import { canAddTracksToRoom, canInviteToRoom, canJoinInviteOnlyRoom, canRenameRoom, canSeeRoom } from './permissions';
import { prewarmAudioStream } from './providers/audioStream';
import { warmExternalMediaUrl } from './externalMediaCache';
import { isDirectMediaId } from '../shared/directMedia';
import {
  computeExpectedPositionSec,
  computeNextTrackTransition,
  sanitizePlaybackRate,
} from '../shared/sync';
import { aggregateUserPresence } from '../shared/presence';
import {
  applyDislikeToAutoplayConfig,
  areSameSong,
  cloneDefaultAutoplayConfig,
  extractSongIdentity,
  normalizeArtistKey,
  sanitizeAutoplayConfig,
} from '../shared/autoplay';
import {
  buildReplayTrackMetadata,
  findHistoryItemById,
  insertManualTracksBeforeAutoplay,
  removeHistoryById,
  reorderArrayItem,
  stripAutoplayQueueTracks,
} from '../shared/queueOrder';
import { canInviteUserToRoom, toggleTrackLikeInList } from '../shared/likesAndInvites';
import {
  canApproveJoinRequest,
  DEFAULT_USER_STATUS,
  sanitizeUserStatusPreference,
} from '../shared/userStatus';
import { sanitizeChatLyricTag } from '../shared/lyrics';
import {
  applyChatMessageDelete,
  applyChatMessageEdit,
  canDeleteChatMessage,
  canEditChatMessage,
  clampChatPageLimit,
  computeMessageReplySnippet,
  DELETED_REPLY_PLACEHOLDER,
  validateEditedChatBody,
} from '../shared/chatActions';
import { buildReplySnippet } from '../shared/validation';
import { shouldStartTrackAutoPaused } from '../shared/autoPause';
import { isSongMilestone } from '../shared/milestones';
import { sanitizeThumbnailUrl } from './providers/youtubeSearchParsers';
import type {
  AdminRoomRecord,
  AuthUser,
  AutoPauseReason,
  AutoplayConfig,
  ChatLyricTag,
  ChatMessage,
  ChatReplyReference,
  ControlMode,
  GlobalRole,
  HistoryItem,
  InvitableUser,
  OnlineMemberPresence,
  RepeatMode,
  RoomAccessStatus,
  RoomFullState,
  RoomInvite,
  RoomJoinRequest,
  RoomListener,
  RoomOfflineMember,
  RoomPlaybackState,
  RoomRole,
  RoomSummary,
  Track,
  TrackLikeRecord,
  UserStatusPreference,
} from '../shared/types';
import type { ResolvedTrackMetadata } from './providers/types';

interface RoomRow {
  id: number;
  code: string;
  name: string;
  password_hash: string | null;
  host_user_id: number;
  control_mode: ControlMode;
  repeat_mode: RepeatMode;
  shuffle_enabled: boolean;
  current_track_json: Track | string | null;
  is_playing: boolean;
  position_at_timestamp: number;
  server_timestamp: string | number;
  state_version: number;
  autoplay_json?: AutoplayConfig | string | null;
  store_all_time_history?: boolean;
  total_songs_played?: number;
  created_at: string;
}

interface MemberRow {
  room_id: number;
  user_id: number;
  username: string;
  role: RoomRole;
  kicked: boolean;
}

interface QueueRow {
  id: string;
  position: number;
  track_json: Track | string;
  added_by_user_id: number | null;
  added_by_username: string;
  created_at: string;
}

interface HistoryRow {
  id: number;
  track_json: Track | string;
  added_by_username: string;
  played_at: string;
}

interface ChatRow {
  id: string;
  room_id: number;
  user_id: number | null;
  username: string;
  body: string;
  reply_to_id: string | null;
  reply_to_username: string | null;
  reply_to_body: string | null;
  lyric_tag_json?: ChatLyricTag | string | null;
  created_at: string;
  edited_at?: string | null;
}

interface TrackLikeRow {
  youtube_id: string;
  title: string;
  artist: string;
  duration_sec?: number;
  user_id: number;
  username: string;
  created_at: string;
}

export interface RoomRuntime {
  id: number;
  code: string;
  name: string;
  hasPassword: boolean;
  passwordHash: string | null;
  hostUserId: number;
  controlMode: ControlMode;
  storeAllTimeHistory: boolean;
  totalSongsPlayed: number;
  playback: RoomPlaybackState;
  autoplay: AutoplayConfig;
  autoplayRotationIndex: number;
  autoplayInFlight: boolean;
  members: Map<number, { userId: number; username: string; role: RoomRole; kicked: boolean }>;
  invitedUserIds: Set<number>;
  onlineSockets: Map<number, Set<string>>;
  chat: ChatMessage[];
  chatTotalCount: number;
  history: HistoryItem[];
  likes: TrackLikeRecord[];
  recentEventIds: Set<string>;
  recordedTrackInstanceIds: Set<string>;
}

interface GlobalSocketPresence {
  socketId: string;
  userId: number;
  username: string;
  role: GlobalRole;
  roomCode: string | null;
  roomName: string | null;
  tabActive: boolean;
  inChat: boolean;
  audioJoined: boolean;
}

const JOIN_REQUEST_TTL_MS = 10 * 60 * 1000;
const JOIN_PASS_TTL_MS = 10 * 60 * 1000;
const JOIN_DECLINE_COOLDOWN_MS = 10 * 1000;

function parseJsonField<T>(value: T | string | null): T | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') {
    try {
      return JSON.parse(value) as T;
    } catch {
      return null;
    }
  }
  return value;
}

function generateRoomCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(6);
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += alphabet[bytes[i] % alphabet.length];
  }
  return out;
}

class RoomManager {
  private roomsByCode = new Map<string, RoomRuntime>();
  private socketPresence = new Map<string, GlobalSocketPresence>();
  private userStatusPrefs = new Map<number, UserStatusPreference>();
  private pendingJoinRequests = new Map<string, RoomJoinRequest>();
  private approvedJoinPasses = new Map<string, number>();
  private joinRequestCooldowns = new Map<string, number>();
  private trackActivatedHooks: Array<(room: RoomRuntime, track: Track) => void> = [];

  onTrackActivated(hook: (room: RoomRuntime, track: Track) => void): void {
    this.trackActivatedHooks.push(hook);
  }

  private notifyTrackActivated(room: RoomRuntime, track: Track | null): void {
    if (!track) return;
    for (const hook of this.trackActivatedHooks) {
      try {
        hook(room, track);
      } catch (err) {
        logger.warn('track_activated_hook_error', {
          roomCode: room.code,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  /**
   * Preload persisted rooms into memory on server startup so restarts/sleep lose nothing.
   */
  async loadAllFromDb(): Promise<void> {
    const res = await db.query<{ code: string }>('SELECT code FROM rooms');
    for (const row of res.rows) {
      await this.getOrLoadRoom(row.code);
    }
    logger.info('rooms_loaded_from_db', { count: this.roomsByCode.size });
  }

  registerSocket(socketId: string, user: AuthUser): void {
    this.socketPresence.set(socketId, {
      socketId,
      userId: user.id,
      username: user.username,
      role: user.role,
      roomCode: null,
      roomName: null,
      tabActive: true,
      inChat: false,
      audioJoined: false,
    });
  }

  getUserStatusPreference(userId: number): UserStatusPreference {
    const existing = this.userStatusPrefs.get(userId);
    if (!existing) return { ...DEFAULT_USER_STATUS };
    return { ...existing };
  }

  setUserStatusPreference(
    userId: number,
    patch: Partial<UserStatusPreference>
  ): UserStatusPreference {
    const prev = this.getUserStatusPreference(userId);
    const next = sanitizeUserStatusPreference({
      ...prev,
      ...patch,
    });
    this.userStatusPrefs.set(userId, next);
    return { ...next };
  }

  getOnlineMembersDirectoryForViewer(viewer?: AuthUser | null): OnlineMemberPresence[] {
    this.pruneExpiredJoinState();
    const now = Date.now();
    const byUser = new Map<
      number,
      {
        userId: number;
        username: string;
        role: GlobalRole;
        roomCode: string | null;
      }
    >();

    for (const p of this.socketPresence.values()) {
      const existing = byUser.get(p.userId);
      if (!existing) {
        byUser.set(p.userId, {
          userId: p.userId,
          username: p.username,
          role: p.role,
          roomCode: p.roomCode,
        });
      } else if (!existing.roomCode && p.roomCode) {
        existing.roomCode = p.roomCode;
      }
    }

    const members: OnlineMemberPresence[] = [];
    for (const entry of byUser.values()) {
      const pref = this.getUserStatusPreference(entry.userId);
      if (pref.availability === 'invisible') {
        continue;
      }

      let roomActivity: OnlineMemberPresence['room'] = null;
      if (pref.showRoomActivity && entry.roomCode && viewer) {
        const room = this.roomsByCode.get(entry.roomCode);
        if (room && room.onlineSockets.has(entry.userId)) {
          const viewerMember = room.members.get(viewer.id);
          const hasApprovedPass = (this.approvedJoinPasses.get(`${room.id}:${viewer.id}`) ?? 0) > now;
          const visibleToViewer = canSeeRoom({
            actorUserId: viewer.id,
            actorGlobalRole: viewer.role,
            roomHostUserId: room.hostUserId,
            isMember: Boolean(viewerMember && !viewerMember.kicked),
            memberKicked: Boolean(viewerMember?.kicked),
            hasInvite: room.invitedUserIds.has(viewer.id),
            hasApprovedPass,
          });
          if (visibleToViewer) {
            const track = room.playback.currentTrack;
            roomActivity = {
              code: room.code,
              name: room.name,
              hasPassword: false,
              listenerCount: room.onlineSockets.size,
              currentTrackTitle: track?.title ?? null,
              currentTrackArtist: track?.artist ?? null,
              isPlaying: Boolean(track && room.playback.isPlaying),
            };
          }
        }
      }

      members.push({
        userId: entry.userId,
        username: entry.username,
        role: entry.role,
        availability: pref.availability,
        customText: pref.customText,
        room: roomActivity,
      });
    }

    return members;
  }

  getOnlineMembersDirectory(): OnlineMemberPresence[] {
    return this.getOnlineMembersDirectoryForViewer(null);
  }

  private pruneExpiredJoinState(): void {
    const now = Date.now();
    for (const [id, req] of this.pendingJoinRequests.entries()) {
      const createdMs = Date.parse(req.createdAt);
      if (!Number.isFinite(createdMs) || now - createdMs > JOIN_REQUEST_TTL_MS) {
        this.pendingJoinRequests.delete(id);
      }
    }
    for (const [key, expiresAt] of this.approvedJoinPasses.entries()) {
      if (expiresAt <= now) {
        this.approvedJoinPasses.delete(key);
      }
    }
    for (const [key, until] of this.joinRequestCooldowns.entries()) {
      if (until <= now) {
        this.joinRequestCooldowns.delete(key);
      }
    }
  }

  getEligibleApproverUserIds(room: RoomRuntime): number[] {
    const approvers: number[] = [];
    for (const [userId, sockets] of room.onlineSockets.entries()) {
      if (sockets.size === 0) continue;
      const member = room.members.get(userId);
      if (!member || member.kicked) continue;
      let globalRole: GlobalRole = 'user';
      for (const sid of sockets) {
        const p = this.socketPresence.get(sid);
        if (p) {
          globalRole = p.role;
          break;
        }
      }
      if (
        canApproveJoinRequest({
          responderGlobalRole: globalRole,
          responderRoomRole: member.role,
          responderOnlineInRoom: true,
          responderKicked: member.kicked,
          roomHasPassword: room.hasPassword,
        })
      ) {
        approvers.push(userId);
      }
    }
    return approvers;
  }

  async createJoinRequest(params: {
    roomCode: string;
    requester: AuthUser;
    targetUserId?: number | null;
  }): Promise<{
    request: RoomJoinRequest;
    created: boolean;
    approverUserIds: number[];
  }> {
    this.pruneExpiredJoinState();
    const room = await this.getOrLoadRoom(params.roomCode);
    if (!room) {
      throw new Error('That room is no longer available.');
    }

    const existingMember = room.members.get(params.requester.id);
    if (existingMember?.kicked && params.requester.role !== 'admin') {
      throw new Error('You cannot request to join this room.');
    }

    if (room.onlineSockets.has(params.requester.id)) {
      throw new Error('You are already in this room.');
    }

    if (room.onlineSockets.size >= config.maxUsersPerRoom) {
      throw new Error(`Room is full (${config.maxUsersPerRoom} listeners max).`);
    }

    const approverUserIds = this.getEligibleApproverUserIds(room);
    if (approverUserIds.length === 0) {
      throw new Error(
        'The room creator is not currently online in that room to approve your request.'
      );
    }

    for (const existing of this.pendingJoinRequests.values()) {
      if (existing.roomCode === room.code && existing.requesterUserId === params.requester.id) {
        return { request: existing, created: false, approverUserIds };
      }
    }

    const cooldownKey = `${room.code}:${params.requester.id}`;
    const cooldownUntil = this.joinRequestCooldowns.get(cooldownKey);
    if (cooldownUntil && cooldownUntil > Date.now()) {
      throw new Error('Please wait a few seconds before sending another join request.');
    }

    const request: RoomJoinRequest = {
      id: crypto.randomUUID(),
      roomId: room.id,
      roomCode: room.code,
      roomName: room.name,
      hasPassword: false,
      requesterUserId: params.requester.id,
      requesterUsername: params.requester.username,
      targetUserId:
        typeof params.targetUserId === 'number' && params.targetUserId > 0
          ? params.targetUserId
          : null,
      createdAt: new Date().toISOString(),
    };

    this.pendingJoinRequests.set(request.id, request);
    return { request, created: true, approverUserIds };
  }

  listPendingJoinRequestsForRoom(room: RoomRuntime, viewer: AuthUser): RoomJoinRequest[] {
    this.pruneExpiredJoinState();
    const member = room.members.get(viewer.id);
    const allowed = canApproveJoinRequest({
      responderGlobalRole: viewer.role,
      responderRoomRole: member?.role ?? null,
      responderOnlineInRoom: room.onlineSockets.has(viewer.id),
      responderKicked: Boolean(member?.kicked),
      roomHasPassword: room.hasPassword,
    });
    if (!allowed) return [];

    const list: RoomJoinRequest[] = [];
    for (const req of this.pendingJoinRequests.values()) {
      if (req.roomCode === room.code) {
        list.push(req);
      }
    }
    list.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return list;
  }

  listOutgoingJoinRequestRoomCodes(requesterUserId: number): string[] {
    this.pruneExpiredJoinState();
    const codes: string[] = [];
    for (const req of this.pendingJoinRequests.values()) {
      if (req.requesterUserId === requesterUserId) {
        codes.push(req.roomCode);
      }
    }
    return codes;
  }

  async respondToJoinRequest(params: {
    requestId: string;
    responder: AuthUser;
    action: 'approve' | 'decline';
  }): Promise<{
    request: RoomJoinRequest;
    action: 'approve' | 'decline';
    approverUserIds: number[];
  } | null> {
    this.pruneExpiredJoinState();
    const req = this.pendingJoinRequests.get(params.requestId);
    if (!req) return null;

    const room = await this.getOrLoadRoom(req.roomCode);
    if (!room) {
      this.pendingJoinRequests.delete(params.requestId);
      return null;
    }

    const responderMember = room.members.get(params.responder.id);
    const allowed = canApproveJoinRequest({
      responderGlobalRole: params.responder.role,
      responderRoomRole: responderMember?.role ?? null,
      responderOnlineInRoom: room.onlineSockets.has(params.responder.id),
      responderKicked: Boolean(responderMember?.kicked),
      roomHasPassword: room.hasPassword,
    });
    if (!allowed) {
      throw new Error('Only the room creator or an administrator can approve join requests.');
    }

    this.pendingJoinRequests.delete(params.requestId);

    if (params.action === 'approve') {
      this.approvedJoinPasses.set(`${room.id}:${req.requesterUserId}`, Date.now() + JOIN_PASS_TTL_MS);
    } else {
      this.joinRequestCooldowns.set(
        `${room.code}:${req.requesterUserId}`,
        Date.now() + JOIN_DECLINE_COOLDOWN_MS
      );
    }

    return {
      request: req,
      action: params.action,
      approverUserIds: this.getEligibleApproverUserIds(room),
    };
  }

  getRoomAudioJoinedCount(room: RoomRuntime): number {
    let count = 0;
    for (const sockets of room.onlineSockets.values()) {
      for (const sid of sockets) {
        if (this.socketPresence.get(sid)?.audioJoined) {
          count += 1;
          break;
        }
      }
    }
    return count;
  }

  setSocketAudioJoined(socketId: string, audioJoined: boolean): void {
    const presence = this.socketPresence.get(socketId);
    if (!presence) return;
    presence.audioJoined = Boolean(audioJoined);
  }

  updateSocketPresence(
    socketId: string,
    params: { tabActive: boolean; inChat: boolean; audioJoined?: boolean }
  ): {
    changed: boolean;
    audioJoinedChanged: boolean;
    roomCode: string | null;
    prevAudioJoinedCount: number;
    nextAudioJoinedCount: number;
  } {
    const presence = this.socketPresence.get(socketId);
    if (!presence) {
      return {
        changed: false,
        audioJoinedChanged: false,
        roomCode: null,
        prevAudioJoinedCount: 0,
        nextAudioJoinedCount: 0,
      };
    }

    const room = presence.roomCode ? this.roomsByCode.get(presence.roomCode) : undefined;
    const prevAudioJoinedCount = room ? this.getRoomAudioJoinedCount(room) : 0;

    const nextTabActive = Boolean(params.tabActive);
    const nextInChat = nextTabActive && Boolean(params.inChat);
    const nextAudioJoined =
      typeof params.audioJoined === 'boolean' ? params.audioJoined : presence.audioJoined;

    const audioJoinedChanged = presence.audioJoined !== nextAudioJoined;
    const changed =
      presence.tabActive !== nextTabActive ||
      presence.inChat !== nextInChat ||
      audioJoinedChanged;

    if (!changed) {
      return {
        changed: false,
        audioJoinedChanged: false,
        roomCode: presence.roomCode,
        prevAudioJoinedCount,
        nextAudioJoinedCount: prevAudioJoinedCount,
      };
    }

    presence.tabActive = nextTabActive;
    presence.inChat = nextInChat;
    presence.audioJoined = nextAudioJoined;
    const nextAudioJoinedCount = room ? this.getRoomAudioJoinedCount(room) : 0;

    return {
      changed: true,
      audioJoinedChanged,
      roomCode: presence.roomCode,
      prevAudioJoinedCount,
      nextAudioJoinedCount,
    };
  }

  unregisterSocket(socketId: string): { leftRoomCode: string | null; userId: number | null } {
    const presence = this.socketPresence.get(socketId);
    this.socketPresence.delete(socketId);
    if (!presence) return { leftRoomCode: null, userId: null };

    if (presence.roomCode) {
      const room = this.roomsByCode.get(presence.roomCode);
      if (room) {
        const set = room.onlineSockets.get(presence.userId);
        if (set) {
          set.delete(socketId);
          if (set.size === 0) {
            room.onlineSockets.delete(presence.userId);
          }
        }
      }
      return { leftRoomCode: presence.roomCode, userId: presence.userId };
    }

    return { leftRoomCode: null, userId: presence.userId };
  }

  getUserOnlinePresence(userId: number): {
    online: boolean;
    currentRoomCode: string | null;
    currentRoomName: string | null;
  } {
    let online = false;
    let currentRoomCode: string | null = null;
    let currentRoomName: string | null = null;

    for (const p of this.socketPresence.values()) {
      if (p.userId === userId) {
        online = true;
        if (p.roomCode) {
          currentRoomCode = p.roomCode;
          currentRoomName = p.roomName;
          break;
        }
      }
    }

    return { online, currentRoomCode, currentRoomName };
  }

  getSocketIdsForUser(userId: number): string[] {
    const ids: string[] = [];
    for (const p of this.socketPresence.values()) {
      if (p.userId === userId) ids.push(p.socketId);
    }
    return ids;
  }

  listLoadedRooms(): RoomRuntime[] {
    return Array.from(this.roomsByCode.values());
  }

  async listRooms(actor?: AuthUser): Promise<RoomSummary[]> {
    this.pruneExpiredJoinState();
    const res = await db.query<{
      id: number;
      code: string;
      name: string;
      password_hash: string | null;
      host_user_id: number;
      host_username: string;
      control_mode: ControlMode;
      store_all_time_history: boolean;
      current_track_json: Track | string | null;
      is_playing: boolean;
      created_at: string;
    }>(
      `SELECT r.id, r.code, r.name, r.password_hash, r.host_user_id, u.username AS host_username,
              r.control_mode, r.store_all_time_history, r.current_track_json, r.is_playing, r.created_at
       FROM rooms r
       JOIN users u ON u.id = r.host_user_id
       ORDER BY r.updated_at DESC`
    );

    const membershipByRoomId = new Map<number, { role: RoomRole; kicked: boolean }>();
    const inviteByRoomId = new Map<number, 'pending' | 'accepted'>();
    if (actor) {
      const [memRes, invRes] = await Promise.all([
        db.query<{ room_id: number; role: RoomRole; kicked: boolean }>(
          `SELECT room_id, role, kicked FROM room_members WHERE user_id = $1`,
          [actor.id]
        ),
        db.query<{ room_id: number; status: 'pending' | 'accepted' }>(
          `SELECT room_id, status FROM room_invites WHERE invitee_user_id = $1 AND status IN ('pending', 'accepted')`,
          [actor.id]
        ),
      ]);
      for (const m of memRes.rows) {
        membershipByRoomId.set(m.room_id, { role: m.role, kicked: Boolean(m.kicked) });
      }
      for (const inv of invRes.rows) {
        inviteByRoomId.set(inv.room_id, inv.status);
      }
    }

    const now = Date.now();
    const visibleRooms: RoomSummary[] = [];

    for (const row of res.rows) {
      const live = this.roomsByCode.get(row.code);
      const liveMember = actor ? live?.members.get(actor.id) : undefined;
      const dbMember = actor ? membershipByRoomId.get(row.id) : undefined;
      const memberRole = liveMember?.role ?? dbMember?.role ?? null;
      const memberKicked = Boolean(liveMember?.kicked ?? dbMember?.kicked ?? false);
      const isMember = Boolean((liveMember && !liveMember.kicked) || (dbMember && !dbMember.kicked));
      const hasInvite = actor
        ? Boolean(inviteByRoomId.has(row.id) || live?.invitedUserIds.has(actor.id))
        : false;
      const hasApprovedPass = actor
        ? (this.approvedJoinPasses.get(`${row.id}:${actor.id}`) ?? 0) > now
        : false;

      if (actor) {
        const visible = canSeeRoom({
          actorUserId: actor.id,
          actorGlobalRole: actor.role,
          roomHostUserId: row.host_user_id,
          isMember,
          memberKicked,
          hasInvite,
          hasApprovedPass,
        });
        if (!visible) continue;
      }

      const currentTrack = live
        ? live.playback.currentTrack
        : parseJsonField<Track>(row.current_track_json);
      const controlMode = live ? live.controlMode : row.control_mode;
      const storeAllTimeHistory = live
        ? live.storeAllTimeHistory
        : Boolean(row.store_all_time_history);

      let canAddToQueue = false;
      let accessStatus: RoomAccessStatus | undefined;
      let myRole: RoomRole | null = null;
      let canRename = false;
      let canInvite = false;
      let canDelete = false;

      if (actor) {
        const isCurrentMember = Boolean(
          live && liveMember && !liveMember.kicked && live.onlineSockets.size > 0
        );
        canAddToQueue = canAddTracksToRoom({
          actorUserId: actor.id,
          actorGlobalRole: actor.role,
          roomHostUserId: row.host_user_id,
          roomHasPassword: false,
          roomControlMode: controlMode,
          memberRole,
          memberKicked,
          isCurrentMember,
          hasValidInvite: hasInvite || hasApprovedPass,
        }).allowed;

        if (row.host_user_id === actor.id) {
          accessStatus = 'created';
          myRole = 'host';
        } else if (isMember) {
          accessStatus = 'joined';
          myRole = memberRole ?? 'listener';
        } else if (hasInvite || hasApprovedPass) {
          accessStatus = 'invited';
          myRole = null;
        } else {
          accessStatus = 'admin';
          myRole = null;
        }

        canRename = canRenameRoom({
          actorUserId: actor.id,
          actorGlobalRole: actor.role,
          roomHostUserId: row.host_user_id,
        });
        canInvite = canInviteToRoom({
          actorUserId: actor.id,
          actorGlobalRole: actor.role,
          roomHostUserId: row.host_user_id,
        });
        canDelete = actor.role === 'admin' || row.host_user_id === actor.id;
      }

      visibleRooms.push({
        id: row.id,
        code: row.code,
        name: live ? live.name : row.name,
        hasPassword: false,
        hostUserId: row.host_user_id,
        hostUsername: row.host_username,
        controlMode,
        onlineCount: live ? live.onlineSockets.size : 0,
        currentTrackTitle: currentTrack ? currentTrack.title : null,
        isPlaying: live ? live.playback.isPlaying : row.is_playing,
        createdAt: row.created_at,
        myRole,
        accessStatus,
        canRename,
        canInvite,
        canDelete,
        canAddToQueue,
        storeAllTimeHistory,
      });
    }

    return visibleRooms;
  }

  async listRoomsForAdmin(): Promise<AdminRoomRecord[]> {
    const res = await db.query<{
      id: number;
      code: string;
      name: string;
      password_hash: string | null;
      host_username: string;
      store_all_time_history: boolean;
      total_songs_played: number;
      archived_count: string | number;
      created_at: string;
    }>(
      `SELECT
         r.id,
         r.code,
         r.name,
         r.password_hash,
         u.username AS host_username,
         r.store_all_time_history,
         r.total_songs_played,
         COUNT(h.id) AS archived_count,
         r.created_at
       FROM rooms r
       JOIN users u ON u.id = r.host_user_id
       LEFT JOIN room_all_time_history h ON h.room_id = r.id
       GROUP BY r.id, u.username
       ORDER BY r.updated_at DESC`
    );

    return res.rows.map((row) => {
      const live = this.roomsByCode.get(row.code);
      return {
        id: row.id,
        code: row.code,
        name: live ? live.name : row.name,
        hasPassword: false,
        hostUsername: row.host_username,
        onlineCount: live ? live.onlineSockets.size : 0,
        storeAllTimeHistory: live ? live.storeAllTimeHistory : Boolean(row.store_all_time_history),
        totalSongsPlayed: live ? live.totalSongsPlayed : Number(row.total_songs_played) || 0,
        archivedHistoryCount: Number(row.archived_count) || 0,
        createdAt: row.created_at,
      };
    });
  }

  async setStoreAllTimeHistory(code: string, enabled: boolean): Promise<RoomRuntime | null> {
    const room = await this.getOrLoadRoom(code);
    if (!room) return null;

    await db.query(
      `UPDATE rooms
       SET store_all_time_history = $2,
           updated_at = NOW()
       WHERE id = $1`,
      [room.id, enabled]
    );
    room.storeAllTimeHistory = enabled;

    // If enabling while a track is currently playing, archive that active track right away if not archived yet
    if (enabled && room.playback.currentTrack) {
      const current = room.playback.currentTrack;
      const playNum = Math.max(1, room.totalSongsPlayed);
      try {
        await db.query(
          `INSERT INTO room_all_time_history (
             room_id, play_number, track_instance_id, youtube_id, title, artist,
             duration_sec, thumbnail_url, source, source_url, added_by_user_id, added_by_username
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
           ON CONFLICT (room_id, track_instance_id) DO NOTHING`,
          [
            room.id,
            playNum,
            current.id,
            current.youtubeId,
            (current.title || 'Untitled Track').slice(0, 200),
            (current.artist || 'Unknown Artist').slice(0, 120),
            Math.max(0, Math.round(current.durationSec || 0)),
            sanitizeThumbnailUrl(current.thumbnailUrl, current.youtubeId),
            current.source === 'spotify' ? 'spotify' : current.source === 'direct' ? 'direct' : 'youtube',
            (current.sourceUrl || '').slice(0, 500),
            current.addedByUserId,
            (current.addedByUsername || '').slice(0, 64),
          ]
        );
      } catch (err) {
        logger.warn('room_archive_current_on_toggle_error', {
          roomCode: room.code,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return room;
  }

  async createRoom(params: {
    name: string;
    password?: string;
    controlMode: ControlMode;
    host: AuthUser;
  }): Promise<RoomRuntime> {
    const countRes = await db.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM rooms');
    const totalRooms = Number.parseInt(countRes.rows[0]?.count ?? '0', 10);
    if (totalRooms >= config.maxRooms) {
      throw new Error(`Room limit reached (${config.maxRooms} rooms max).`);
    }

    let code = generateRoomCode();
    for (let i = 0; i < 5; i++) {
      const exists = await db.query('SELECT 1 FROM rooms WHERE code = $1', [code]);
      if (exists.rows.length === 0) break;
      code = generateRoomCode();
    }

    const passwordHash: string | null = null;

    const now = Date.now();
    const roomRes = await db.query<RoomRow>(
      `INSERT INTO rooms (code, name, password_hash, host_user_id, control_mode, server_timestamp)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING *`,
      [code, params.name.trim(), passwordHash, params.host.id, params.controlMode, now]
    );
    const row = roomRes.rows[0];

    await db.query(
      `INSERT INTO room_members (room_id, user_id, role, kicked)
       VALUES ($1, $2, 'host', FALSE)
       ON CONFLICT (room_id, user_id) DO UPDATE SET role = 'host', kicked = FALSE`,
      [row.id, params.host.id]
    );

    const runtime: RoomRuntime = {
      id: row.id,
      code: row.code,
      name: row.name,
      hasPassword: false,
      passwordHash: null,
      hostUserId: row.host_user_id,
      controlMode: row.control_mode,
      storeAllTimeHistory: Boolean(row.store_all_time_history),
      totalSongsPlayed: Number(row.total_songs_played) || 0,
      playback: {
        currentTrack: null,
        isPlaying: false,
        positionAtTimestamp: 0,
        serverTimestamp: now,
        queue: [],
        repeatMode: 'off',
        shuffleEnabled: false,
        version: 1,
      },
      autoplay: cloneDefaultAutoplayConfig(),
      autoplayRotationIndex: 0,
      autoplayInFlight: false,
      members: new Map([
        [
          params.host.id,
          { userId: params.host.id, username: params.host.username, role: 'host', kicked: false },
        ],
      ]),
      invitedUserIds: new Set(),
      onlineSockets: new Map(),
      chat: [],
      chatTotalCount: 0,
      history: [],
      likes: [],
      recentEventIds: new Set(),
      recordedTrackInstanceIds: new Set(),
    };

    this.roomsByCode.set(runtime.code, runtime);
    return runtime;
  }

  async renameRoom(room: RoomRuntime, nextName: string): Promise<string> {
    const cleanName = nextName.trim();
    await db.query(
      `UPDATE rooms
       SET name = $2, updated_at = NOW()
       WHERE id = $1`,
      [room.id, cleanName]
    );
    room.name = cleanName;
    for (const p of this.socketPresence.values()) {
      if (p.roomCode === room.code) {
        p.roomName = cleanName;
      }
    }
    for (const req of this.pendingJoinRequests.values()) {
      if (req.roomCode === room.code) {
        req.roomName = cleanName;
      }
    }
    return cleanName;
  }

  hasValidInvite(room: RoomRuntime, userId: number): boolean {
    if (room.invitedUserIds.has(userId)) return true;
    const expiry = this.approvedJoinPasses.get(`${room.id}:${userId}`) ?? 0;
    return expiry > Date.now();
  }

  async deleteRoom(code: string): Promise<boolean> {
    const normalized = code.trim().toUpperCase();
    const existingRoom = this.roomsByCode.get(normalized);
    const res = await db.query('DELETE FROM rooms WHERE code = $1 RETURNING id', [normalized]);
    this.roomsByCode.delete(normalized);
    for (const [id, req] of this.pendingJoinRequests.entries()) {
      if (req.roomCode === normalized) {
        this.pendingJoinRequests.delete(id);
      }
    }
    if (existingRoom) {
      const prefix = `${existingRoom.id}:`;
      for (const key of this.approvedJoinPasses.keys()) {
        if (key.startsWith(prefix)) {
          this.approvedJoinPasses.delete(key);
        }
      }
    }
    for (const p of this.socketPresence.values()) {
      if (p.roomCode === normalized) {
        p.roomCode = null;
        p.roomName = null;
      }
    }
    return res.rows.length > 0;
  }

  async getOrLoadRoom(code: string): Promise<RoomRuntime | null> {
    const normalized = code.trim().toUpperCase();
    const cached = this.roomsByCode.get(normalized);
    if (cached) return cached;

    const roomRes = await db.query<RoomRow>('SELECT * FROM rooms WHERE code = $1', [normalized]);
    if (roomRes.rows.length === 0) return null;
    const row = roomRes.rows[0];

    const [membersRes, queueRes, historyRes, chatRes, chatCountRes, likesRes, invitesRes] = await Promise.all([
      db.query<MemberRow>(
        `SELECT rm.room_id, rm.user_id, u.username, rm.role, rm.kicked
         FROM room_members rm
         JOIN users u ON u.id = rm.user_id
         WHERE rm.room_id = $1`,
        [row.id]
      ),
      db.query<QueueRow>(
        `SELECT id, position, track_json, added_by_user_id, added_by_username, created_at
         FROM queue_items
         WHERE room_id = $1
         ORDER BY position ASC`,
        [row.id]
      ),
      db.query<HistoryRow>(
        `SELECT id, track_json, added_by_username, played_at
         FROM play_history
         WHERE room_id = $1
         ORDER BY played_at DESC
         LIMIT $2`,
        [row.id, config.maxHistoryItems]
      ),
      db.query<ChatRow>(
        `SELECT id, room_id, user_id, username, body,
                reply_to_id, reply_to_username, reply_to_body, lyric_tag_json, created_at, edited_at
         FROM chat_messages
         WHERE room_id = $1
         ORDER BY created_at DESC, id DESC
         LIMIT $2`,
        [row.id, config.chatPageSize]
      ),
      db.query<{ total: number }>(
        `SELECT COUNT(*)::int AS total
         FROM chat_messages
         WHERE room_id = $1`,
        [row.id]
      ),
      db.query<TrackLikeRow>(
        `SELECT tl.youtube_id, tl.title, tl.artist, tl.duration_sec, tl.user_id, u.username, tl.created_at
         FROM track_likes tl
         JOIN users u ON u.id = tl.user_id
         WHERE tl.room_id = $1
         ORDER BY tl.created_at DESC
         LIMIT 200`,
        [row.id]
      ),
      db.query<{ invitee_user_id: number }>(
        `SELECT invitee_user_id
         FROM room_invites
         WHERE room_id = $1 AND status IN ('pending', 'accepted')`,
        [row.id]
      ),
    ]);

    const invitedUserIds = new Set<number>(invitesRes.rows.map((r) => r.invitee_user_id));

    const members = new Map<number, { userId: number; username: string; role: RoomRole; kicked: boolean }>();
    for (const m of membersRes.rows) {
      members.set(m.user_id, {
        userId: m.user_id,
        username: m.username,
        role: m.role,
        kicked: m.kicked,
      });
    }

    const queue: Track[] = queueRes.rows
      .map((q) => parseJsonField<Track>(q.track_json))
      .filter((t): t is Track => Boolean(t));

    const history: HistoryItem[] = historyRes.rows
      .map((h) => {
        const track = parseJsonField<Track>(h.track_json);
        if (!track) return null;
        return {
          id: h.id,
          track,
          addedByUsername: h.added_by_username,
          playedAt: h.played_at,
        };
      })
      .filter((h): h is HistoryItem => Boolean(h));

    const chat: ChatMessage[] = chatRes.rows
      .map((c) => ({
        id: c.id,
        roomId: c.room_id,
        userId: c.user_id,
        username: c.username,
        body: c.body,
        createdAt: c.created_at,
        editedAt: c.edited_at ?? null,
        replyTo:
          c.reply_to_id && c.reply_to_username && c.reply_to_body
            ? {
                id: c.reply_to_id,
                username: c.reply_to_username,
                body: c.reply_to_body,
              }
            : null,
        lyricTag: sanitizeChatLyricTag(parseJsonField<ChatLyricTag>(c.lyric_tag_json ?? null)),
      }))
      .reverse();

    const likes: TrackLikeRecord[] = likesRes.rows.map((l) => ({
      youtubeId: l.youtube_id,
      title: l.title,
      artist: l.artist,
      durationSec: Number(l.duration_sec) || 0,
      userId: l.user_id,
      username: l.username,
      createdAt: l.created_at,
    }));

    const loadedTrack = parseJsonField<Track>(row.current_track_json);
    const wasPlayingWhileEmpty = Boolean(row.is_playing && loadedTrack);
    const frozenPos = wasPlayingWhileEmpty
      ? computeExpectedPositionSec({
          isPlaying: true,
          positionAtTimestamp: Number(row.position_at_timestamp) || 0,
          serverTimestamp: Number(row.server_timestamp) || Date.now(),
          estimatedServerNowMs: Date.now(),
          durationSec: loadedTrack?.durationSec || 0,
        })
      : Number(row.position_at_timestamp) || 0;

    const runtime: RoomRuntime = {
      id: row.id,
      code: row.code,
      name: row.name,
      hasPassword: false,
      passwordHash: null,
      hostUserId: row.host_user_id,
      controlMode: row.control_mode,
      storeAllTimeHistory: Boolean(row.store_all_time_history),
      totalSongsPlayed: Number(row.total_songs_played) || 0,
      playback: {
        currentTrack: loadedTrack,
        isPlaying: false,
        positionAtTimestamp: frozenPos,
        serverTimestamp: Date.now(),
        queue,
        repeatMode: row.repeat_mode,
        shuffleEnabled: row.shuffle_enabled,
        version: row.state_version || 1,
        autoPausedReason: wasPlayingWhileEmpty ? 'room_empty' : null,
      },
      autoplay: sanitizeAutoplayConfig(parseJsonField<Partial<AutoplayConfig>>(row.autoplay_json ?? null)),
      autoplayRotationIndex: 0,
      autoplayInFlight: false,
      members,
      invitedUserIds,
      onlineSockets: new Map(),
      chat,
      chatTotalCount: Math.max(chat.length, Number(chatCountRes.rows[0]?.total) || 0),
      history,
      likes,
      recentEventIds: new Set(),
      recordedTrackInstanceIds: loadedTrack ? new Set([loadedTrack.id]) : new Set(),
    };

    if (wasPlayingWhileEmpty) {
      await this.persistPlaybackState(runtime);
    }

    this.roomsByCode.set(runtime.code, runtime);
    return runtime;
  }

  async joinRoom(params: {
    code: string;
    user: AuthUser;
    socketId: string;
    password?: string;
    inviteId?: number;
    tabActive?: boolean;
    inChat?: boolean;
  }): Promise<{ room: RoomRuntime; role: RoomRole }> {
    const room = await this.getOrLoadRoom(params.code);
    if (!room) {
      throw new Error('Room not found. Check the room code and try again.');
    }

    const existingMember = room.members.get(params.user.id);

    const inviteRes = await db.query<{ id: number; status: 'pending' | 'accepted' }>(
      `SELECT id, status
       FROM room_invites
       WHERE room_id = $1
         AND invitee_user_id = $2
         AND status IN ('pending', 'accepted')
       ORDER BY created_at DESC
       LIMIT 1`,
      [room.id, params.user.id]
    );
    const inviteStatus = inviteRes.rows[0]?.status ?? null;
    const hasPendingInvite = inviteStatus === 'pending';
    const hasAcceptedInvite = inviteStatus === 'accepted';

    this.pruneExpiredJoinState();
    const passKey = `${room.id}:${params.user.id}`;
    const passExpiry = this.approvedJoinPasses.get(passKey);
    const hasApprovedJoinPass = Boolean(passExpiry && passExpiry > Date.now());

    const accessCheck = canJoinInviteOnlyRoom({
      actorUserId: params.user.id,
      actorGlobalRole: params.user.role,
      roomHostUserId: room.hostUserId,
      isMember: Boolean(existingMember && !existingMember.kicked),
      memberKicked: Boolean(existingMember?.kicked),
      hasPendingInvite,
      hasAcceptedInvite,
      hasApprovedPass: hasApprovedJoinPass,
    });
    if (!accessCheck.allowed) {
      const err = new Error(
        accessCheck.reason || 'This room is invite-only. Ask the room creator for an invite.'
      ) as Error & { code?: string };
      err.code = 'INVITE_REQUIRED';
      throw err;
    }

    if (hasApprovedJoinPass) {
      this.approvedJoinPasses.delete(passKey);
    }
    for (const [reqId, req] of this.pendingJoinRequests.entries()) {
      if (req.roomCode === room.code && req.requesterUserId === params.user.id) {
        this.pendingJoinRequests.delete(reqId);
      }
    }

    // Mark any pending invite for this user + room as accepted upon joining
    if (hasPendingInvite) {
      await db.query(
        `UPDATE room_invites
         SET status = 'accepted'
         WHERE room_id = $1 AND invitee_user_id = $2 AND status = 'pending'`,
        [room.id, params.user.id]
      );
      room.invitedUserIds.add(params.user.id);
    }

    const isAlreadyOnline = room.onlineSockets.has(params.user.id);
    if (!isAlreadyOnline && room.onlineSockets.size >= config.maxUsersPerRoom) {
      throw new Error(`Room is full (${config.maxUsersPerRoom} listeners max).`);
    }

    let role: RoomRole = existingMember?.role || 'listener';
    if (params.user.id === room.hostUserId) {
      role = 'host';
    }

    if (!existingMember || existingMember.kicked) {
      await db.query(
        `INSERT INTO room_members (room_id, user_id, role, kicked)
         VALUES ($1, $2, $3, FALSE)
         ON CONFLICT (room_id, user_id) DO UPDATE SET role = EXCLUDED.role, kicked = FALSE`,
        [room.id, params.user.id, role]
      );
      room.members.set(params.user.id, {
        userId: params.user.id,
        username: params.user.username,
        role,
        kicked: false,
      });
    }

    // Leave any previously tracked room for this socket
    const prev = this.socketPresence.get(params.socketId);
    if (prev?.roomCode && prev.roomCode !== room.code) {
      const prevRoom = this.roomsByCode.get(prev.roomCode);
      if (prevRoom) {
        const s = prevRoom.onlineSockets.get(params.user.id);
        s?.delete(params.socketId);
        if (s && s.size === 0) prevRoom.onlineSockets.delete(params.user.id);
      }
    }

    let sockets = room.onlineSockets.get(params.user.id);
    if (!sockets) {
      sockets = new Set();
      room.onlineSockets.set(params.user.id, sockets);
    }
    sockets.add(params.socketId);

    const tabActive = params.tabActive ?? prev?.tabActive ?? true;
    const inChat = tabActive && (params.inChat ?? prev?.inChat ?? false);

    this.socketPresence.set(params.socketId, {
      socketId: params.socketId,
      userId: params.user.id,
      username: params.user.username,
      role: params.user.role,
      roomCode: room.code,
      roomName: room.name,
      tabActive,
      inChat,
      audioJoined: prev?.roomCode === room.code ? Boolean(prev.audioJoined) : false,
    });

    return { room, role };
  }

  getListeners(room: RoomRuntime): RoomListener[] {
    const list: RoomListener[] = [];
    for (const [userId, sockets] of room.onlineSockets.entries()) {
      if (sockets.size === 0) continue;
      const member = room.members.get(userId);
      if (!member || member.kicked) continue;

      const socketSnapshots = Array.from(sockets).map((sid) => {
        const p = this.socketPresence.get(sid);
        return {
          tabActive: p ? p.tabActive : true,
          inChat: p ? p.inChat : false,
          audioJoined: p ? p.audioJoined : false,
        };
      });
      const aggregated = aggregateUserPresence(socketSnapshots);
      const statusPref = this.getUserStatusPreference(member.userId);

      list.push({
        userId: member.userId,
        username: member.username,
        role: member.role,
        online: true,
        tabActive: aggregated.tabActive,
        inChat: aggregated.inChat,
        audioJoined: Boolean(aggregated.audioJoined),
        availability: statusPref.availability === 'invisible' ? 'online' : statusPref.availability,
        customText: statusPref.customText,
      });
    }

    const order: Record<RoomRole, number> = { host: 0, dj: 1, listener: 2 };
    list.sort((a, b) => order[a.role] - order[b.role] || a.username.localeCompare(b.username));
    return list;
  }

  getOfflineMembers(room: RoomRuntime): RoomOfflineMember[] {
    const list: RoomOfflineMember[] = [];
    for (const member of room.members.values()) {
      if (member.kicked) continue;
      if ((room.onlineSockets.get(member.userId)?.size ?? 0) > 0) continue;
      list.push({
        userId: member.userId,
        username: member.username,
        role: member.role,
        online: false,
      });
    }
    const order: Record<RoomRole, number> = { host: 0, dj: 1, listener: 2 };
    list.sort((a, b) => order[a.role] - order[b.role] || a.username.localeCompare(b.username));
    return list;
  }

  buildFullState(room: RoomRuntime, myRole: RoomRole): RoomFullState {
    return {
      id: room.id,
      code: room.code,
      name: room.name,
      hasPassword: false,
      hostUserId: room.hostUserId,
      controlMode: room.controlMode,
      storeAllTimeHistory: room.storeAllTimeHistory,
      myRole,
      playback: { ...room.playback, queue: [...room.playback.queue] },
      autoplay: {
        ...room.autoplay,
        blockedArtists: [...room.autoplay.blockedArtists],
        dislikedTracks: [...room.autoplay.dislikedTracks],
      },
      listeners: this.getListeners(room),
      offlineMembers: this.getOfflineMembers(room),
      chat: [...room.chat],
      chatHasMore: room.chatTotalCount > room.chat.length,
      chatTotalCount: room.chatTotalCount,
      history: [...room.history],
      likes: [...room.likes],
    };
  }

  /**
   * Idempotency guard for client-originated mutation events.
   */
  markEventProcessed(room: RoomRuntime, clientEventId?: string): boolean {
    if (!clientEventId) return true;
    if (room.recentEventIds.has(clientEventId)) return false;
    room.recentEventIds.add(clientEventId);
    if (room.recentEventIds.size > 250) {
      const oldest = room.recentEventIds.values().next().value;
      if (oldest) room.recentEventIds.delete(oldest);
    }
    return true;
  }

  async persistPlaybackState(room: RoomRuntime): Promise<void> {
    room.playback.version += 1;
    await db.query(
      `UPDATE rooms
       SET control_mode = $2,
           repeat_mode = $3,
           shuffle_enabled = $4,
           current_track_json = $5::jsonb,
           is_playing = $6,
           position_at_timestamp = $7,
           server_timestamp = $8,
           state_version = $9,
           updated_at = NOW()
       WHERE id = $1`,
      [
        room.id,
        room.controlMode,
        room.playback.repeatMode,
        room.playback.shuffleEnabled,
        room.playback.currentTrack ? JSON.stringify(room.playback.currentTrack) : null,
        room.playback.isPlaying,
        room.playback.positionAtTimestamp,
        room.playback.serverTimestamp,
        room.playback.version,
      ]
    );

    if (room.playback.currentTrack && room.playback.currentTrack.source !== 'direct') {
      prewarmAudioStream(room.playback.currentTrack.youtubeId, {
        title: room.playback.currentTrack.title,
        artist: room.playback.currentTrack.artist,
        durationSec: room.playback.currentTrack.durationSec,
      });
    }
    const nextUp = room.playback.queue[0];
    if (nextUp && nextUp.source !== 'direct') {
      prewarmAudioStream(nextUp.youtubeId, {
        title: nextUp.title,
        artist: nextUp.artist,
        durationSec: nextUp.durationSec,
      });
    }
  }

  async persistQueue(room: RoomRuntime): Promise<void> {
    await db.query('DELETE FROM queue_items WHERE room_id = $1', [room.id]);
    for (let i = 0; i < room.playback.queue.length; i++) {
      const t = room.playback.queue[i];
      await db.query(
        `INSERT INTO queue_items (id, room_id, position, track_json, added_by_user_id, added_by_username)
         VALUES ($1, $2, $3, $4::jsonb, $5, $6)`,
        [t.id, room.id, i, JSON.stringify(t), t.addedByUserId, t.addedByUsername]
      );
    }
    const nextUp = room.playback.queue[0];
    if (nextUp && nextUp.source !== 'direct') {
      prewarmAudioStream(nextUp.youtubeId, {
        title: nextUp.title,
        artist: nextUp.artist,
        durationSec: nextUp.durationSec,
      });
    }
  }

  private async recordHistory(room: RoomRuntime, track: Track): Promise<void> {
    const res = await db.query<{ id: number; played_at: string }>(
      `INSERT INTO play_history (room_id, track_json, added_by_username)
       VALUES ($1, $2::jsonb, $3)
       RETURNING id, played_at`,
      [room.id, JSON.stringify(track), track.addedByUsername]
    );
    const row = res.rows[0];
    room.history.unshift({
      id: row.id,
      track,
      addedByUsername: track.addedByUsername,
      playedAt: row.played_at,
    });
    if (room.history.length > config.maxHistoryItems) {
      room.history.length = config.maxHistoryItems;
    }
  }

  /**
   * Records each distinct song play for a room:
   * - Atomically increments rooms.total_songs_played
   * - Appends to room_all_time_history if the admin enabled store_all_time_history for this room
   * - Permanently saves room song milestones (1st, 10th, 25th, 50th, 100th, ...) in song_milestones
   */
  private async recordRoomTrackPlay(room: RoomRuntime, track: Track | null): Promise<void> {
    if (!track || !track.id || !track.youtubeId) return;
    if (room.recordedTrackInstanceIds.has(track.id)) return;

    room.recordedTrackInstanceIds.add(track.id);
    if (room.recordedTrackInstanceIds.size > 250) {
      const oldest = room.recordedTrackInstanceIds.values().next().value;
      if (oldest) room.recordedTrackInstanceIds.delete(oldest);
    }

    try {
      const countRes = await db.query<{ total_songs_played: number }>(
        `UPDATE rooms
         SET total_songs_played = total_songs_played + 1,
             updated_at = NOW()
         WHERE id = $1
         RETURNING total_songs_played`,
        [room.id]
      );
      const playNumber = Number(countRes.rows[0]?.total_songs_played) || room.totalSongsPlayed + 1;
      room.totalSongsPlayed = playNumber;

      const safeTitle = (track.title || 'Untitled Track').slice(0, 200);
      const safeArtist = (track.artist || 'Unknown Artist').slice(0, 120);
      const safeDuration = Math.max(0, Math.round(track.durationSec || 0));
      const safeThumb = sanitizeThumbnailUrl(track.thumbnailUrl, track.youtubeId);
      const safeSource =
        track.source === 'spotify' ? 'spotify' : track.source === 'direct' ? 'direct' : 'youtube';
      const safeSourceUrl = (track.sourceUrl || '').slice(0, 500);
      const safeAddedBy = (track.addedByUsername || '').slice(0, 64);

      if (room.storeAllTimeHistory) {
        await db.query(
          `INSERT INTO room_all_time_history (
             room_id, play_number, track_instance_id, youtube_id, title, artist,
             duration_sec, thumbnail_url, source, source_url, added_by_user_id, added_by_username
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
           ON CONFLICT (room_id, track_instance_id) DO NOTHING`,
          [
            room.id,
            playNumber,
            track.id,
            track.youtubeId,
            safeTitle,
            safeArtist,
            safeDuration,
            safeThumb,
            safeSource,
            safeSourceUrl,
            track.addedByUserId,
            safeAddedBy,
          ]
        );
      }

      if (isSongMilestone(playNumber)) {
        await db.query(
          `INSERT INTO song_milestones (
             scope_type, user_id, room_id, milestone_number,
             track_instance_id, youtube_id, title, artist, duration_sec, thumbnail_url, added_by_username
           )
           VALUES ('room', NULL, $1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT DO NOTHING`,
          [
            room.id,
            playNumber,
            track.id,
            track.youtubeId,
            safeTitle,
            safeArtist,
            safeDuration,
            safeThumb,
            safeAddedBy,
          ]
        );
        logger.info('room_song_milestone_reached', {
          roomCode: room.code,
          milestoneNumber: playNumber,
          title: safeTitle,
        });
      }
    } catch (err) {
      logger.error('record_room_track_play_error', {
        roomCode: room.code,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  async enqueueTracks(
    room: RoomRuntime,
    metadataList: ResolvedTrackMetadata[],
    addedBy: AuthUser,
    options?: { playNow?: boolean }
  ): Promise<Track[]> {
    const nowIso = new Date().toISOString();
    const created: Track[] = metadataList.map((m) => ({
      id: crypto.randomUUID(),
      youtubeId: m.youtubeId,
      title: m.title,
      artist: m.artist,
      durationSec: m.durationSec,
      thumbnailUrl: m.thumbnailUrl,
      source: m.source,
      sourceUrl: m.sourceUrl,
      mediaKind: m.mediaKind,
      fileSizeBytes: m.fileSizeBytes,
      originalFilename: m.originalFilename,
      matchedVia: m.matchedVia,
      addedByUserId: addedBy.id,
      addedByUsername: addedBy.username,
      addedAt: nowIso,
    }));

    if (created.length === 0) return [];

    // Immediately warm external direct video links (e.g. febspot.com) into our 8-connection
    // shared server disk cache so playback at 1.5x+ starts ahead of the playhead for all friends.
    for (const track of created) {
      if (isDirectMediaId(track.youtubeId) && track.sourceUrl) {
        warmExternalMediaUrl(track.sourceUrl);
      }
    }

    // Start immediately if nothing is playing OR caller explicitly requested playNow
    let startedNow = false;
    if (!room.playback.currentTrack || options?.playNow) {
      const previous = room.playback.currentTrack;
      if (previous && options?.playNow) {
        await this.recordHistory(room, previous);
      }
      const [first, ...rest] = created;
      const startAutoPaused = shouldStartTrackAutoPaused(this.getRoomAudioJoinedCount(room));
      room.playback.currentTrack = first;
      room.playback.isPlaying = !startAutoPaused;
      room.playback.autoPausedReason = startAutoPaused ? 'no_audio_listeners' : null;
      room.playback.positionAtTimestamp = 0;
      room.playback.serverTimestamp = Date.now();
      if (rest.length > 0) {
        room.playback.queue = insertManualTracksBeforeAutoplay(room.playback.queue, rest);
      }
      startedNow = true;
    } else {
      room.playback.queue = insertManualTracksBeforeAutoplay(room.playback.queue, created);
    }

    await this.persistQueue(room);
    await this.persistPlaybackState(room);
    if (startedNow && room.playback.currentTrack) {
      await this.recordRoomTrackPlay(room, room.playback.currentTrack);
      this.notifyTrackActivated(room, room.playback.currentTrack);
      logger.info(options?.playNow ? 'room_play_track_now' : 'room_autostart_first_track', {
        roomCode: room.code,
        trackId: room.playback.currentTrack?.id,
        autoPaused: !room.playback.isPlaying,
      });
    }
    return created;
  }

  async play(room: RoomRuntime): Promise<void> {
    const now = Date.now();
    if (!room.playback.currentTrack && room.playback.queue.length > 0) {
      const [next, ...rest] = room.playback.queue;
      room.playback.currentTrack = next;
      room.playback.queue = rest;
      room.playback.positionAtTimestamp = 0;
      room.playback.isPlaying = true;
      room.playback.autoPausedReason = null;
      room.playback.serverTimestamp = now;
      await this.persistQueue(room);
      await this.persistPlaybackState(room);
      await this.recordRoomTrackPlay(room, next);
      this.notifyTrackActivated(room, next);
      return;
    }

    if (!room.playback.currentTrack || room.playback.isPlaying) return;

    room.playback.isPlaying = true;
    room.playback.autoPausedReason = null;
    room.playback.serverTimestamp = now;
    await this.persistPlaybackState(room);
    this.notifyTrackActivated(room, room.playback.currentTrack);
  }

  async pause(
    room: RoomRuntime,
    options?: { autoPausedReason?: AutoPauseReason | null }
  ): Promise<void> {
    if (!room.playback.currentTrack || !room.playback.isPlaying) return;
    const now = Date.now();
    const pos = computeExpectedPositionSec({
      isPlaying: true,
      positionAtTimestamp: room.playback.positionAtTimestamp,
      serverTimestamp: room.playback.serverTimestamp,
      estimatedServerNowMs: now,
      durationSec: room.playback.currentTrack.durationSec,
      playbackRate: room.playback.playbackRate,
    });
    room.playback.positionAtTimestamp = pos;
    room.playback.isPlaying = false;
    room.playback.autoPausedReason = options?.autoPausedReason ?? null;
    room.playback.serverTimestamp = now;
    await this.persistPlaybackState(room);
  }

  async setPlaybackRate(room: RoomRuntime, rawRate: number): Promise<number> {
    const nextRate = sanitizePlaybackRate(rawRate);
    const now = Date.now();
    if (room.playback.currentTrack && room.playback.isPlaying) {
      room.playback.positionAtTimestamp = computeExpectedPositionSec({
        isPlaying: true,
        positionAtTimestamp: room.playback.positionAtTimestamp,
        serverTimestamp: room.playback.serverTimestamp,
        estimatedServerNowMs: now,
        durationSec: room.playback.currentTrack.durationSec,
        playbackRate: room.playback.playbackRate,
      });
      room.playback.serverTimestamp = now;
    }
    room.playback.playbackRate = nextRate;
    await this.persistPlaybackState(room);
    return nextRate;
  }

  async seek(room: RoomRuntime, positionSec: number): Promise<void> {
    if (!room.playback.currentTrack) return;
    const clamped = Math.max(
      0,
      room.playback.currentTrack.durationSec > 0
        ? Math.min(positionSec, room.playback.currentTrack.durationSec)
        : positionSec
    );
    room.playback.positionAtTimestamp = clamped;
    room.playback.serverTimestamp = Date.now();
    await this.persistPlaybackState(room);
  }

  async advanceTrack(
    room: RoomRuntime,
    options: { forcedSkip: boolean; expectedTrackId?: string; skipRecordHistory?: boolean }
  ): Promise<boolean> {
    // Idempotency: if a client reports track end or embed error for an old track, ignore it
    if (
      options.expectedTrackId &&
      room.playback.currentTrack?.id !== options.expectedTrackId
    ) {
      return false;
    }

    const previous = room.playback.currentTrack;
    const transition = computeNextTrackTransition({
      currentTrack: previous,
      queue: room.playback.queue,
      repeatMode: room.playback.repeatMode,
      shuffleEnabled: room.playback.shuffleEnabled,
      forcedSkip: options.forcedSkip,
    });

    if (transition.shouldRecordHistory && previous && !options.skipRecordHistory) {
      await this.recordHistory(room, previous);
    }

    // Give repeat-one replays a fresh instance ID so each full replay counts cleanly in stats & milestones
    const nextTrack =
      transition.nextTrack && previous && transition.nextTrack.id === previous.id
        ? { ...transition.nextTrack, id: crypto.randomUUID(), addedAt: new Date().toISOString() }
        : transition.nextTrack;

    room.playback.currentTrack = nextTrack;
    room.playback.queue = transition.nextQueue;
    room.playback.positionAtTimestamp = 0;
    room.playback.serverTimestamp = Date.now();
    if (nextTrack) {
      const startAutoPaused = shouldStartTrackAutoPaused(this.getRoomAudioJoinedCount(room));
      room.playback.isPlaying = !startAutoPaused;
      room.playback.autoPausedReason = startAutoPaused ? 'no_audio_listeners' : null;
    } else {
      room.playback.isPlaying = false;
      room.playback.autoPausedReason = null;
    }

    await this.persistQueue(room);
    await this.persistPlaybackState(room);
    if (nextTrack) {
      await this.recordRoomTrackPlay(room, nextTrack);
      this.notifyTrackActivated(room, nextTrack);
    }
    return true;
  }

  async persistAutoplayConfig(room: RoomRuntime): Promise<void> {
    await db.query(
      `UPDATE rooms
       SET autoplay_json = $2::jsonb,
           updated_at = NOW()
       WHERE id = $1`,
      [room.id, JSON.stringify(room.autoplay)]
    );
  }

  async updateAutoplayConfig(
    room: RoomRuntime,
    patch: Partial<AutoplayConfig>
  ): Promise<AutoplayConfig> {
    room.autoplay = sanitizeAutoplayConfig(patch, room.autoplay);
    await this.persistAutoplayConfig(room);
    return room.autoplay;
  }

  async startAutoplayTrack(
    room: RoomRuntime,
    metadata: ResolvedTrackMetadata,
    reason: string
  ): Promise<Track> {
    const track: Track = {
      id: crypto.randomUUID(),
      youtubeId: metadata.youtubeId,
      title: metadata.title,
      artist: metadata.artist,
      durationSec: metadata.durationSec,
      thumbnailUrl: metadata.thumbnailUrl,
      source: metadata.source,
      sourceUrl: metadata.sourceUrl,
      matchedVia: metadata.matchedVia,
      addedByUserId: null,
      addedByUsername: 'Autoplay',
      addedAt: new Date().toISOString(),
      autoplay: true,
      autoplayReason: reason,
    };

    const startAutoPaused = shouldStartTrackAutoPaused(this.getRoomAudioJoinedCount(room));
    room.playback.currentTrack = track;
    room.playback.isPlaying = !startAutoPaused;
    room.playback.autoPausedReason = startAutoPaused ? 'no_audio_listeners' : null;
    room.playback.positionAtTimestamp = 0;
    room.playback.serverTimestamp = Date.now();
    await this.persistPlaybackState(room);
    await this.recordRoomTrackPlay(room, track);
    this.notifyTrackActivated(room, track);
    return track;
  }

  async appendAutoplayTracksToQueue(
    room: RoomRuntime,
    picks: Array<{ metadata: ResolvedTrackMetadata; reason: string }>
  ): Promise<Track[]> {
    if (picks.length === 0) return [];
    const existingIds = new Set<string>();
    if (room.playback.currentTrack) existingIds.add(room.playback.currentTrack.youtubeId);
    for (const t of room.playback.queue) existingIds.add(t.youtubeId);

    const nowIso = new Date().toISOString();
    const appended: Track[] = [];
    for (const pick of picks) {
      if (!pick.metadata.youtubeId || existingIds.has(pick.metadata.youtubeId)) continue;
      const track: Track = {
        id: crypto.randomUUID(),
        youtubeId: pick.metadata.youtubeId,
        title: pick.metadata.title,
        artist: pick.metadata.artist,
        durationSec: pick.metadata.durationSec,
        thumbnailUrl: pick.metadata.thumbnailUrl,
        source: pick.metadata.source,
        sourceUrl: pick.metadata.sourceUrl,
        matchedVia: pick.metadata.matchedVia,
        addedByUserId: null,
        addedByUsername: 'Autoplay',
        addedAt: nowIso,
        autoplay: true,
        autoplayReason: pick.reason,
      };
      existingIds.add(track.youtubeId);
      room.playback.queue.push(track);
      appended.push(track);
    }

    if (appended.length > 0) {
      await this.persistQueue(room);
      await this.persistPlaybackState(room);
    }
    return appended;
  }

  async clearAutoplayQueueTracks(room: RoomRuntime): Promise<number> {
    const { nextQueue, removedCount } = stripAutoplayQueueTracks(room.playback.queue);
    if (removedCount === 0) return 0;
    room.playback.queue = nextQueue;
    await this.persistQueue(room);
    await this.persistPlaybackState(room);
    return removedCount;
  }

  async dislikeCurrentTrack(
    room: RoomRuntime,
    options?: { expectedTrackId?: string; blockArtist?: boolean }
  ): Promise<{
    skippedTrack: Track | null;
    autoBlockedArtist: boolean;
  }> {
    const current = room.playback.currentTrack;
    if (!current) {
      return { skippedTrack: null, autoBlockedArtist: false };
    }
    if (options?.expectedTrackId && current.id !== options.expectedTrackId) {
      return { skippedTrack: null, autoBlockedArtist: false };
    }

    const { nextConfig, autoBlockedArtist } = applyDislikeToAutoplayConfig(
      room.autoplay,
      current,
      { blockArtist: options?.blockArtist }
    );
    room.autoplay = nextConfig;
    await this.persistAutoplayConfig(room);

    // Strip any queued Autoplay tracks matching the disliked song or blocked artist
    const dislikedArtistKey = normalizeArtistKey(current.artist);
    const dislikedIdentity = extractSongIdentity(current);
    room.playback.queue = room.playback.queue.filter((t) => {
      if (!t.autoplay) return true;
      if (t.youtubeId === current.youtubeId || areSameSong(extractSongIdentity(t), dislikedIdentity)) {
        return false;
      }
      if (autoBlockedArtist && dislikedArtistKey) {
        const queuedArtistKey = normalizeArtistKey(t.artist);
        if (queuedArtistKey === dislikedArtistKey) return false;
      }
      return true;
    });

    // Skip immediately without recording the disliked song as positive history
    await this.advanceTrack(room, {
      forcedSkip: true,
      expectedTrackId: current.id,
      skipRecordHistory: true,
    });

    return { skippedTrack: current, autoBlockedArtist };
  }

  async playQueueItemNow(room: RoomRuntime, trackId: string): Promise<boolean> {
    const idx = room.playback.queue.findIndex((t) => t.id === trackId);
    if (idx === -1) return false;

    const previous = room.playback.currentTrack;
    if (previous) {
      await this.recordHistory(room, previous);
    }

    const [selected] = room.playback.queue.splice(idx, 1);
    const startAutoPaused = shouldStartTrackAutoPaused(this.getRoomAudioJoinedCount(room));
    room.playback.currentTrack = selected;
    room.playback.positionAtTimestamp = 0;
    room.playback.serverTimestamp = Date.now();
    room.playback.isPlaying = !startAutoPaused;
    room.playback.autoPausedReason = startAutoPaused ? 'no_audio_listeners' : null;

    await this.persistQueue(room);
    await this.persistPlaybackState(room);
    await this.recordRoomTrackPlay(room, selected);
    this.notifyTrackActivated(room, selected);
    return true;
  }

  async removeQueueItem(room: RoomRuntime, trackId: string): Promise<Track | null> {
    const idx = room.playback.queue.findIndex((t) => t.id === trackId);
    if (idx === -1) return null;
    const [removed] = room.playback.queue.splice(idx, 1);
    await this.persistQueue(room);
    await this.persistPlaybackState(room);
    return removed ?? null;
  }

  async reorderQueue(room: RoomRuntime, fromIndex: number, toIndex: number): Promise<boolean> {
    const nextQueue = reorderArrayItem(room.playback.queue, fromIndex, toIndex);
    if (!nextQueue) return false;
    room.playback.queue = nextQueue;
    await this.persistQueue(room);
    await this.persistPlaybackState(room);
    return true;
  }

  async removeHistoryItem(room: RoomRuntime, historyId: number): Promise<boolean> {
    const res = await db.query(
      'DELETE FROM play_history WHERE room_id = $1 AND id = $2 RETURNING id',
      [room.id, historyId]
    );
    const { nextHistory, removed } = removeHistoryById(room.history, historyId);
    if (removed) {
      room.history = nextHistory;
    }
    return removed || res.rows.length > 0;
  }

  async clearHistory(room: RoomRuntime): Promise<number> {
    const prevCount = room.history.length;
    await db.query('DELETE FROM play_history WHERE room_id = $1', [room.id]);
    room.history = [];
    return prevCount;
  }

  async replayHistoryItem(
    room: RoomRuntime,
    historyId: number,
    actor: AuthUser,
    options: { playNow: boolean }
  ): Promise<{ track: Track; startedImmediately: boolean } | null> {
    let sourceTrack: Track | null = findHistoryItemById(room.history, historyId)?.track ?? null;

    if (!sourceTrack) {
      const res = await db.query<{ track_json: Track | string }>(
        'SELECT track_json FROM play_history WHERE room_id = $1 AND id = $2',
        [room.id, historyId]
      );
      if (res.rows[0]) {
        sourceTrack = parseJsonField<Track>(res.rows[0].track_json);
      }
    }

    const metadata = buildReplayTrackMetadata(sourceTrack);
    if (!metadata) return null;

    const hadCurrent = Boolean(room.playback.currentTrack);
    const sanitizedMetadata: ResolvedTrackMetadata = {
      ...metadata,
      thumbnailUrl: sanitizeThumbnailUrl(metadata.thumbnailUrl, metadata.youtubeId),
    };

    const [created] = await this.enqueueTracks(room, [sanitizedMetadata], actor, {
      playNow: options.playNow,
    });
    if (!created) return null;

    return {
      track: created,
      startedImmediately: options.playNow || !hadCurrent,
    };
  }

  async setRepeatMode(room: RoomRuntime, repeatMode: RepeatMode): Promise<void> {
    room.playback.repeatMode = repeatMode;
    await this.persistPlaybackState(room);
  }

  async setShuffle(room: RoomRuntime, shuffleEnabled: boolean): Promise<void> {
    room.playback.shuffleEnabled = shuffleEnabled;
    await this.persistPlaybackState(room);
  }

  async setControlMode(room: RoomRuntime, controlMode: ControlMode): Promise<void> {
    room.controlMode = controlMode;
    await this.persistPlaybackState(room);
  }

  async updateMemberRole(room: RoomRuntime, targetUserId: number, role: RoomRole): Promise<void> {
    await db.query(
      'UPDATE room_members SET role = $3 WHERE room_id = $1 AND user_id = $2',
      [room.id, targetUserId, role]
    );
    const member = room.members.get(targetUserId);
    if (member) {
      member.role = role;
    }
  }

  async kickMember(room: RoomRuntime, targetUserId: number): Promise<string[]> {
    await db.query(
      "UPDATE room_members SET kicked = TRUE, role = 'listener' WHERE room_id = $1 AND user_id = $2",
      [room.id, targetUserId]
    );
    await db.query(
      'DELETE FROM room_invites WHERE room_id = $1 AND invitee_user_id = $2',
      [room.id, targetUserId]
    );
    room.invitedUserIds.delete(targetUserId);
    this.approvedJoinPasses.delete(`${room.id}:${targetUserId}`);
    for (const [reqId, req] of this.pendingJoinRequests.entries()) {
      if (req.roomCode === room.code && req.requesterUserId === targetUserId) {
        this.pendingJoinRequests.delete(reqId);
      }
    }

    const member = room.members.get(targetUserId);
    if (member) {
      member.kicked = true;
      member.role = 'listener';
    }
    const sockets = Array.from(room.onlineSockets.get(targetUserId) || []);
    room.onlineSockets.delete(targetUserId);
    for (const sid of sockets) {
      const p = this.socketPresence.get(sid);
      if (p && p.roomCode === room.code) {
        p.roomCode = null;
        p.roomName = null;
      }
    }
    return sockets;
  }

  async addChatMessage(
    room: RoomRuntime,
    user: AuthUser,
    body: string,
    clientMessageId?: string,
    replyToId?: string,
    rawLyricTag?: ChatLyricTag | null
  ): Promise<ChatMessage | null> {
    const id = clientMessageId || crypto.randomUUID();
    if (room.chat.some((m) => m.id === id)) {
      return null; // Idempotent guard
    }

    const lyricTag = sanitizeChatLyricTag(rawLyricTag);

    let replyTo: ChatReplyReference | null = null;
    if (replyToId) {
      const inMem = room.chat.find((m) => m.id === replyToId);
      if (inMem) {
        const snippetSource = inMem.body || (inMem.lyricTag ? `♪ ${inMem.lyricTag.verseText}` : '');
        replyTo = {
          id: inMem.id,
          username: inMem.username,
          body: buildReplySnippet(snippetSource),
        };
      } else {
        const refRes = await db.query<{
          id: string;
          username: string;
          body: string;
          lyric_tag_json: ChatLyricTag | string | null;
        }>(
          `SELECT id, username, body, lyric_tag_json
           FROM chat_messages
           WHERE room_id = $1 AND id = $2
           LIMIT 1`,
          [room.id, replyToId]
        );
        const refRow = refRes.rows[0];
        if (refRow) {
          const refTag = sanitizeChatLyricTag(parseJsonField<ChatLyricTag>(refRow.lyric_tag_json));
          const snippetSource = refRow.body || (refTag ? `♪ ${refTag.verseText}` : '');
          replyTo = {
            id: refRow.id,
            username: refRow.username,
            body: buildReplySnippet(snippetSource),
          };
        }
      }
    }

    const res = await db.query<{ created_at: string }>(
      `INSERT INTO chat_messages (
         id, room_id, user_id, username, body,
         reply_to_id, reply_to_username, reply_to_body, lyric_tag_json
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (id) DO NOTHING
       RETURNING created_at`,
      [
        id,
        room.id,
        user.id,
        user.username,
        body,
        replyTo?.id ?? null,
        replyTo?.username ?? null,
        replyTo?.body ?? null,
        lyricTag ? JSON.stringify(lyricTag) : null,
      ]
    );
    if (res.rows.length === 0) return null;

    const msg: ChatMessage = {
      id,
      roomId: room.id,
      userId: user.id,
      username: user.username,
      body,
      createdAt: res.rows[0].created_at,
      editedAt: null,
      replyTo,
      lyricTag,
    };

    room.chat.push(msg);
    room.chatTotalCount += 1;
    // Keep only the newest page in the room's hot memory window for fast Socket.IO join payloads;
    // all older messages remain permanently stored in PostgreSQL and load on scroll via pagination.
    if (room.chat.length > config.chatPageSize) {
      room.chat.splice(0, room.chat.length - config.chatPageSize);
    }

    return msg;
  }

  async getChatHistoryPage(
    room: RoomRuntime,
    options: { beforeCreatedAt?: string; beforeId?: string; limit?: number }
  ): Promise<{ messages: ChatMessage[]; hasMore: boolean; totalCount: number }> {
    const limit = clampChatPageLimit(options.limit);
    const queryLimit = limit + 1;

    let rows: ChatRow[];
    if (options.beforeCreatedAt && options.beforeId) {
      const res = await db.query<ChatRow>(
        `SELECT id, room_id, user_id, username, body,
                reply_to_id, reply_to_username, reply_to_body, lyric_tag_json, created_at, edited_at
         FROM chat_messages
         WHERE room_id = $1
           AND (
             created_at < $2::timestamptz
             OR (created_at = $2::timestamptz AND id < $3)
           )
         ORDER BY created_at DESC, id DESC
         LIMIT $4`,
        [room.id, options.beforeCreatedAt, options.beforeId, queryLimit]
      );
      rows = res.rows;
    } else if (options.beforeCreatedAt) {
      const res = await db.query<ChatRow>(
        `SELECT id, room_id, user_id, username, body,
                reply_to_id, reply_to_username, reply_to_body, lyric_tag_json, created_at, edited_at
         FROM chat_messages
         WHERE room_id = $1
           AND created_at < $2::timestamptz
         ORDER BY created_at DESC, id DESC
         LIMIT $3`,
        [room.id, options.beforeCreatedAt, queryLimit]
      );
      rows = res.rows;
    } else {
      const res = await db.query<ChatRow>(
        `SELECT id, room_id, user_id, username, body,
                reply_to_id, reply_to_username, reply_to_body, lyric_tag_json, created_at, edited_at
         FROM chat_messages
         WHERE room_id = $1
         ORDER BY created_at DESC, id DESC
         LIMIT $2`,
        [room.id, queryLimit]
      );
      rows = res.rows;
    }

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const messages: ChatMessage[] = pageRows
      .map((c) => ({
        id: c.id,
        roomId: c.room_id,
        userId: c.user_id,
        username: c.username,
        body: c.body,
        createdAt: c.created_at,
        editedAt: c.edited_at ?? null,
        replyTo:
          c.reply_to_id && c.reply_to_username && c.reply_to_body
            ? {
                id: c.reply_to_id,
                username: c.reply_to_username,
                body: c.reply_to_body,
              }
            : null,
        lyricTag: sanitizeChatLyricTag(parseJsonField<ChatLyricTag>(c.lyric_tag_json ?? null)),
      }))
      .reverse();

    return {
      messages,
      hasMore,
      totalCount: room.chatTotalCount,
    };
  }

  async editChatMessage(
    room: RoomRuntime,
    actor: AuthUser,
    messageId: string,
    rawBody: string
  ): Promise<ChatMessage> {
    let target = room.chat.find((m) => m.id === messageId) ?? null;
    if (!target) {
      const lookup = await db.query<ChatRow>(
        `SELECT id, room_id, user_id, username, body,
                reply_to_id, reply_to_username, reply_to_body, lyric_tag_json, created_at, edited_at
         FROM chat_messages
         WHERE id = $1 AND room_id = $2
         LIMIT 1`,
        [messageId, room.id]
      );
      const row = lookup.rows[0];
      if (row) {
        target = {
          id: row.id,
          roomId: row.room_id,
          userId: row.user_id,
          username: row.username,
          body: row.body,
          createdAt: row.created_at,
          editedAt: row.edited_at ?? null,
          replyTo:
            row.reply_to_id && row.reply_to_username && row.reply_to_body
              ? {
                  id: row.reply_to_id,
                  username: row.reply_to_username,
                  body: row.reply_to_body,
                }
              : null,
          lyricTag: sanitizeChatLyricTag(parseJsonField<ChatLyricTag>(row.lyric_tag_json ?? null)),
        };
      }
    }

    if (!target) {
      throw new Error('Message not found.');
    }

    if (!canEditChatMessage(target, { userId: actor.id })) {
      throw new Error('You can only edit your own messages.');
    }

    const validated = validateEditedChatBody(rawBody, Boolean(target.lyricTag));
    if (!validated.ok) {
      throw new Error(validated.error);
    }

    if (validated.body === target.body) {
      return target;
    }

    const updateRes = await db.query<{ edited_at: string }>(
      `UPDATE chat_messages
       SET body = $1, edited_at = NOW()
       WHERE id = $2 AND room_id = $3
       RETURNING edited_at`,
      [validated.body, messageId, room.id]
    );
    if (updateRes.rows.length === 0) {
      throw new Error('Message not found.');
    }

    const updated: ChatMessage = {
      ...target,
      body: validated.body,
      editedAt: updateRes.rows[0].edited_at,
    };

    const nextSnippet = computeMessageReplySnippet(updated);
    await db.query(
      `UPDATE chat_messages
       SET reply_to_body = $1
       WHERE room_id = $2 AND reply_to_id = $3`,
      [nextSnippet, room.id, messageId]
    );

    room.chat = applyChatMessageEdit(room.chat, updated);
    return updated;
  }

  async deleteChatMessage(
    room: RoomRuntime,
    actor: AuthUser,
    actorRole: RoomRole,
    messageId: string
  ): Promise<string> {
    let targetUserId: number | null | undefined;
    const inMem = room.chat.find((m) => m.id === messageId);
    if (inMem) {
      targetUserId = inMem.userId;
    } else {
      const lookup = await db.query<{ user_id: number | null }>(
        `SELECT user_id
         FROM chat_messages
         WHERE id = $1 AND room_id = $2
         LIMIT 1`,
        [messageId, room.id]
      );
      if (lookup.rows.length > 0) {
        targetUserId = lookup.rows[0].user_id;
      }
    }

    if (targetUserId === undefined) {
      throw new Error('Message not found.');
    }

    if (
      !canDeleteChatMessage(
        { userId: targetUserId },
        { userId: actor.id, globalRole: actor.role, roomRole: actorRole }
      )
    ) {
      throw new Error('You do not have permission to delete this message.');
    }

    await db.query(
      `DELETE FROM chat_messages
       WHERE id = $1 AND room_id = $2`,
      [messageId, room.id]
    );

    await db.query(
      `UPDATE chat_messages
       SET reply_to_body = $1
       WHERE room_id = $2 AND reply_to_id = $3`,
      [DELETED_REPLY_PLACEHOLDER, room.id, messageId]
    );

    room.chat = applyChatMessageDelete(room.chat, messageId);
    room.chatTotalCount = Math.max(0, room.chatTotalCount - 1);
    return messageId;
  }

  /**
   * Update track duration if YouTube IFrame discovers the exact duration for an oEmbed fallback track.
   */
  async updateCurrentTrackDurationIfUnknown(
    room: RoomRuntime,
    trackId: string,
    durationSec: number
  ): Promise<boolean> {
    if (
      !room.playback.currentTrack ||
      room.playback.currentTrack.id !== trackId ||
      room.playback.currentTrack.durationSec > 0 ||
      !Number.isFinite(durationSec) ||
      durationSec <= 0
    ) {
      return false;
    }
    room.playback.currentTrack = {
      ...room.playback.currentTrack,
      durationSec: Math.round(durationSec),
    };
    await this.persistPlaybackState(room);
    return true;
  }

  /**
   * Toggles an individual member's like on a track inside this room.
   */
  async toggleTrackLike(
    room: RoomRuntime,
    user: AuthUser,
    input: { youtubeId: string; title: string; artist: string; durationSec?: number }
  ): Promise<{ liked: boolean; likes: TrackLikeRecord[] }> {
    const existingRes = await db.query<{ id: number }>(
      `SELECT id FROM track_likes
       WHERE room_id = $1 AND user_id = $2 AND youtube_id = $3`,
      [room.id, user.id, input.youtubeId]
    );

    const nowIso = new Date().toISOString();
    if (existingRes.rows.length > 0) {
      await db.query(
        `DELETE FROM track_likes
         WHERE room_id = $1 AND user_id = $2 AND youtube_id = $3`,
        [room.id, user.id, input.youtubeId]
      );
    } else {
      await db.query(
        `INSERT INTO track_likes (room_id, user_id, youtube_id, title, artist, duration_sec)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (room_id, user_id, youtube_id) DO NOTHING`,
        [
          room.id,
          user.id,
          input.youtubeId,
          input.title.slice(0, 200),
          input.artist.slice(0, 120),
          Math.max(0, Math.round(input.durationSec || 0)),
        ]
      );
    }

    const { nextLikes, liked } = toggleTrackLikeInList(room.likes, {
      youtubeId: input.youtubeId,
      title: input.title.slice(0, 200),
      artist: input.artist.slice(0, 120),
      durationSec: Math.max(0, Math.round(input.durationSec || 0)),
      userId: user.id,
      username: user.username,
      createdAt: nowIso,
    });
    room.likes = nextLikes.slice(0, 200);
    return { liked, likes: [...room.likes] };
  }

  /**
   * Aggregates likes from this room AND recent personal likes of all currently online room members
   * so Autoplay understands every listener's taste even in a brand-new room.
   */
  async getOnlineMemberLikesForAutoplay(room: RoomRuntime): Promise<TrackLikeRecord[]> {
    const onlineUserIds = Array.from(room.onlineSockets.keys());
    const combined: TrackLikeRecord[] = [...room.likes];
    const seen = new Set(combined.map((l) => `${l.userId}:${l.youtubeId}`));

    if (onlineUserIds.length > 0) {
      const res = await db.query<TrackLikeRow>(
        `SELECT tl.youtube_id, tl.title, tl.artist, tl.duration_sec, tl.user_id, u.username, tl.created_at
         FROM track_likes tl
         JOIN users u ON u.id = tl.user_id
         WHERE tl.user_id = ANY($1::int[])
           AND tl.room_id <> $2
         ORDER BY tl.created_at DESC
         LIMIT 150`,
        [onlineUserIds, room.id]
      );
      for (const row of res.rows) {
        const key = `${row.user_id}:${row.youtube_id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        combined.push({
          youtubeId: row.youtube_id,
          title: row.title,
          artist: row.artist,
          durationSec: Number(row.duration_sec) || 0,
          userId: row.user_id,
          username: row.username,
          createdAt: row.created_at,
        });
      }
    }

    return combined;
  }

  /**
   * Lists active accounts eligible to invite into a room (exposes only safe public fields).
   */
  async listInvitableUsers(
    room: RoomRuntime,
    requesterUserId: number,
    query = ''
  ): Promise<InvitableUser[]> {
    const cleanedQuery = query.trim().slice(0, 40);
    const pattern = cleanedQuery ? `%${cleanedQuery}%` : '%';

    const [usersRes, pendingRes] = await Promise.all([
      db.query<{ id: number; username: string }>(
        `SELECT id, username
         FROM users
         WHERE disabled = FALSE
           AND id <> $1
           AND username ILIKE $2
         ORDER BY username ASC
         LIMIT 30`,
        [requesterUserId, pattern]
      ),
      db.query<{ invitee_user_id: number }>(
        `SELECT invitee_user_id
         FROM room_invites
         WHERE room_id = $1 AND status = 'pending'`,
        [room.id]
      ),
    ]);

    const invitedSet = new Set(pendingRes.rows.map((r) => r.invitee_user_id));

    const results: InvitableUser[] = [];
    for (const u of usersRes.rows) {
      const presence = this.getUserOnlinePresence(u.id);
      const alreadyInRoom = room.onlineSockets.has(u.id);
      results.push({
        id: u.id,
        username: u.username,
        online: presence.online,
        alreadyInRoom,
        alreadyInvited: !alreadyInRoom && invitedSet.has(u.id),
      });
    }

    // Sort online users first, then not-yet-in-room, then alphabetical
    results.sort((a, b) => {
      if (a.alreadyInRoom !== b.alreadyInRoom) return a.alreadyInRoom ? 1 : -1;
      if (a.online !== b.online) return a.online ? -1 : 1;
      return a.username.localeCompare(b.username);
    });

    return results;
  }

  async createRoomInvite(
    room: RoomRuntime,
    inviter: AuthUser,
    targetUserId: number
  ): Promise<{ invite: RoomInvite; targetUsername: string }> {
    const targetRes = await db.query<{ id: number; username: string; disabled: boolean }>(
      'SELECT id, username, disabled FROM users WHERE id = $1',
      [targetUserId]
    );
    const target = targetRes.rows[0];
    if (!target) {
      throw new Error('User not found.');
    }

    const member = room.members.get(target.id);
    const check = canInviteUserToRoom({
      inviterUserId: inviter.id,
      targetUserId: target.id,
      targetDisabled: target.disabled,
      targetKicked: Boolean(member?.kicked),
      targetAlreadyOnlineInRoom: room.onlineSockets.has(target.id),
      allowReinviteKicked: true,
    });
    if (!check.ok) {
      throw new Error(check.reason);
    }

    const res = await db.query<{ id: number; created_at: string }>(
      `INSERT INTO room_invites (room_id, inviter_user_id, invitee_user_id, status, created_at)
       VALUES ($1, $2, $3, 'pending', NOW())
       ON CONFLICT (room_id, invitee_user_id)
       DO UPDATE SET inviter_user_id = EXCLUDED.inviter_user_id,
                     status = 'pending',
                     created_at = NOW()
       RETURNING id, created_at`,
      [room.id, inviter.id, target.id]
    );

    room.invitedUserIds.add(target.id);

    const row = res.rows[0];
    return {
      targetUsername: target.username,
      invite: {
        id: row.id,
        roomId: room.id,
        roomCode: room.code,
        roomName: room.name,
        hasPassword: false,
        inviterUserId: inviter.id,
        inviterUsername: inviter.username,
        createdAt: row.created_at,
      },
    };
  }

  async revokeRoomInvite(room: RoomRuntime, targetUserId: number): Promise<boolean> {
    const res = await db.query(
      `DELETE FROM room_invites
       WHERE room_id = $1 AND invitee_user_id = $2 AND status = 'pending'
       RETURNING id`,
      [room.id, targetUserId]
    );
    room.invitedUserIds.delete(targetUserId);
    return res.rows.length > 0;
  }

  async listPendingInvitesForUser(userId: number): Promise<RoomInvite[]> {
    const res = await db.query<{
      id: number;
      room_id: number;
      room_code: string;
      room_name: string;
      password_hash: string | null;
      inviter_user_id: number;
      inviter_username: string;
      created_at: string;
    }>(
      `SELECT ri.id, ri.room_id, r.code AS room_code, r.name AS room_name,
              r.password_hash, ri.inviter_user_id, u.username AS inviter_username, ri.created_at
       FROM room_invites ri
       JOIN rooms r ON r.id = ri.room_id
       JOIN users u ON u.id = ri.inviter_user_id
       WHERE ri.invitee_user_id = $1
         AND ri.status = 'pending'
       ORDER BY ri.created_at DESC
       LIMIT 20`,
      [userId]
    );

    return res.rows.map((r) => ({
      id: r.id,
      roomId: r.room_id,
      roomCode: r.room_code,
      roomName: r.room_name,
      hasPassword: false,
      inviterUserId: r.inviter_user_id,
      inviterUsername: r.inviter_username,
      createdAt: r.created_at,
    }));
  }

  async respondToInvite(
    inviteId: number,
    userId: number,
    action: 'accept' | 'decline'
  ): Promise<{ roomCode: string; roomName: string } | null> {
    const nextStatus = action === 'accept' ? 'accepted' : 'declined';
    const res = await db.query<{ room_id: number; room_code: string; room_name: string }>(
      `UPDATE room_invites ri
       SET status = $3
       FROM rooms r
       WHERE ri.id = $1
         AND ri.invitee_user_id = $2
         AND ri.status = 'pending'
         AND r.id = ri.room_id
       RETURNING r.id AS room_id, r.code AS room_code, r.name AS room_name`,
      [inviteId, userId, nextStatus]
    );
    const row = res.rows[0];
    if (!row) return null;

    const live = this.roomsByCode.get(row.room_code);
    if (action === 'accept') {
      await db.query(
        'UPDATE room_members SET kicked = FALSE WHERE room_id = $1 AND user_id = $2',
        [row.room_id, userId]
      );
      if (live) {
        live.invitedUserIds.add(userId);
        const mem = live.members.get(userId);
        if (mem) mem.kicked = false;
      }
    } else {
      live?.invitedUserIds.delete(userId);
    }

    return { roomCode: row.room_code, roomName: row.room_name };
  }

  /**
   * Updates cached member, chat, queue, and like usernames across all loaded rooms when a user renames.
   */
  updateUsernameInMemory(
    userId: number,
    newUsername: string
  ): Array<{
    room: RoomRuntime;
    playbackChanged: boolean;
    chatChanged: boolean;
    likesChanged: boolean;
  }> {
    const affected: Array<{
      room: RoomRuntime;
      playbackChanged: boolean;
      chatChanged: boolean;
      likesChanged: boolean;
    }> = [];

    for (const p of this.socketPresence.values()) {
      if (p.userId === userId) {
        p.username = newUsername;
      }
    }
    for (const req of this.pendingJoinRequests.values()) {
      if (req.requesterUserId === userId) {
        req.requesterUsername = newUsername;
      }
    }

    for (const room of this.roomsByCode.values()) {
      let memberChanged = false;
      let playbackChanged = false;
      let chatChanged = false;
      let likesChanged = false;

      const member = room.members.get(userId);
      if (member && member.username !== newUsername) {
        member.username = newUsername;
        memberChanged = true;
      }

      if (room.playback.currentTrack && room.playback.currentTrack.addedByUserId === userId) {
        room.playback.currentTrack = {
          ...room.playback.currentTrack,
          addedByUsername: newUsername,
        };
        playbackChanged = true;
      }

      for (let i = 0; i < room.playback.queue.length; i++) {
        if (room.playback.queue[i].addedByUserId === userId) {
          room.playback.queue[i] = {
            ...room.playback.queue[i],
            addedByUsername: newUsername,
          };
          playbackChanged = true;
        }
      }

      for (let i = 0; i < room.chat.length; i++) {
        if (room.chat[i].userId === userId) {
          room.chat[i] = { ...room.chat[i], username: newUsername };
          chatChanged = true;
        }
      }

      for (let i = 0; i < room.likes.length; i++) {
        if (room.likes[i].userId === userId && room.likes[i].username !== newUsername) {
          room.likes[i] = { ...room.likes[i], username: newUsername };
          likesChanged = true;
        }
      }

      if (memberChanged || playbackChanged || chatChanged || likesChanged) {
        affected.push({ room, playbackChanged, chatChanged, likesChanged });
      }
    }

    return affected;
  }

  getActiveMediaIds(): Set<string> {
    const ids = new Set<string>();
    for (const room of this.roomsByCode.values()) {
      if (room.playback.currentTrack?.youtubeId) {
        ids.add(room.playback.currentTrack.youtubeId);
      }
      for (const track of room.playback.queue) {
        if (track.youtubeId) ids.add(track.youtubeId);
      }
    }
    return ids;
  }
}

export const roomManager = new RoomManager();

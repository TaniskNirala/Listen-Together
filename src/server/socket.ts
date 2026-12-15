import crypto from 'node:crypto';
import type { Server as HttpServer } from 'node:http';
import type { RequestHandler } from 'express';
import { Server as SocketIOServer, type Socket } from 'socket.io';
import { z } from 'zod';
import { findUserById, toAuthUser } from './auth';
import { logger } from './logger';
import {
  canAddTracks,
  canChangeMemberRole,
  canControlPlayback,
  canKickMember,
  canManageRoom,
  canRenameRoom,
} from './permissions';
import { roomManager, type RoomRuntime } from './roomManager';
import { pickAutoplayTracksForRoom } from './autoplayService';
import { countAutoplayQueueTracks } from '../shared/queueOrder';
import { normalizeReactionEmoji, validateRoomName } from '../shared/validation';
import {
  evaluateAutoPauseDecision,
  shouldAutoResumeOnAudioJoin,
} from '../shared/autoPause';
import type {
  AuthUser,
  AutoPauseReason,
  NicknameUpdateEvent,
  PlaylistImportProgress,
  ReactionEvent,
  RoomInvite,
} from '../shared/types';

let ioInstance: SocketIOServer | null = null;
const roomAutoPauseTimers = new Map<string, ReturnType<typeof setTimeout>>();

interface SocketData {
  user: AuthUser;
  roomCode: string | null;
  lastReactionAt: number;
  lastChatAt: number;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyEventMap = Record<string, (...args: any[]) => void>;
type AuthedSocket = Socket<AnyEventMap, AnyEventMap, AnyEventMap, SocketData>;

const joinSchema = z.object({
  code: z.string().trim().min(3).max(16),
  password: z.string().max(64).optional(),
  inviteId: z.number().int().positive().optional(),
  tabActive: z.boolean().optional(),
  inChat: z.boolean().optional(),
});

const trackLikeToggleSchema = z.object({
  youtubeId: z
    .string()
    .regex(/^(?:[a-zA-Z0-9_-]{11}|dm_[a-f0-9]{12})$/, 'Invalid track ID.'),
  title: z.string().trim().min(1).max(200),
  artist: z.string().trim().min(1).max(120).default('YouTube'),
  durationSec: z.number().int().min(0).max(86_400).optional(),
});

const presenceSchema = z.object({
  tabActive: z.boolean(),
  inChat: z.boolean(),
  audioJoined: z.boolean().optional(),
});

const userStatusSchema = z.object({
  availability: z.enum(['online', 'idle', 'dnd', 'invisible']).optional(),
  customText: z.string().max(80).optional(),
  showRoomActivity: z.boolean().optional(),
});

const joinRequestSchema = z.object({
  roomCode: z.string().trim().min(3).max(16),
  targetUserId: z.number().int().positive().optional(),
});

const joinRequestRespondSchema = z.object({
  requestId: z.string().trim().min(1).max(80),
  action: z.enum(['approve', 'decline']),
});

const seekSchema = z.object({
  positionSec: z.number().min(0).max(86_400),
  clientEventId: z.string().max(80).optional(),
});

const playbackRateSchema = z.object({
  playbackRate: z.number().min(0.25).max(5),
  clientEventId: z.string().max(80).optional(),
});

const trackIdSchema = z.object({
  trackId: z.string().min(1).max(80),
  clientEventId: z.string().max(80).optional(),
});

const reorderSchema = z.object({
  fromIndex: z.number().int().min(0),
  toIndex: z.number().int().min(0),
  clientEventId: z.string().max(80).optional(),
});

const historyRemoveSchema = z.object({
  historyId: z.number().int().positive(),
});

const historyReplaySchema = z.object({
  historyId: z.number().int().positive(),
  playNow: z.boolean().default(false),
  clientEventId: z.string().max(80).optional(),
});

const repeatSchema = z.object({
  repeatMode: z.enum(['off', 'one', 'all']),
  clientEventId: z.string().max(80).optional(),
});

const shuffleSchema = z.object({
  shuffleEnabled: z.boolean(),
  clientEventId: z.string().max(80).optional(),
});

const controlModeSchema = z.object({
  controlMode: z.enum(['everyone', 'dj_only']),
});

const roleChangeSchema = z.object({
  targetUserId: z.number().int().positive(),
  role: z.enum(['dj', 'listener']),
});

const kickSchema = z.object({
  targetUserId: z.number().int().positive(),
});

const renameRoomSchema = z.object({
  name: z.string().trim().min(1).max(80),
});

const lyricTagSchema = z.object({
  verseText: z.string().trim().min(1).max(360),
  trackTitle: z.string().trim().min(1).max(160),
  trackArtist: z.string().trim().max(120).optional().default('Unknown artist'),
  youtubeId: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9_-]{11}$/)
    .nullable()
    .optional(),
  timestampSec: z.number().min(0).max(86_400).nullable().optional(),
  verseLabel: z.string().trim().max(40).nullable().optional(),
});

const chatSchema = z
  .object({
    body: z.string().trim().max(500).default(''),
    clientMessageId: z.string().max(80).optional(),
    replyToId: z.string().trim().min(1).max(80).optional(),
    lyricTag: lyricTagSchema.nullable().optional(),
  })
  .refine((data) => data.body.length > 0 || Boolean(data.lyricTag), {
    message: 'Enter a message or tag a lyric verse.',
  });

const chatEditSchema = z.object({
  messageId: z.string().trim().min(1).max(80),
  body: z.string().trim().max(500),
});

const chatDeleteSchema = z.object({
  messageId: z.string().trim().min(1).max(80),
});

const reactionSchema = z.object({
  emoji: z.string().min(1).max(32),
});

const durationReportSchema = z.object({
  trackId: z.string().min(1).max(80),
  durationSec: z.number().positive().max(86_400),
});

const autoplayDislikeItemSchema = z.object({
  youtubeId: z.string().min(1).max(32),
  title: z.string().max(140),
  artist: z.string().max(100),
  dislikedAt: z.string().max(64),
});

const autoplayUpdateSchema = z.object({
  enabled: z.boolean().optional(),
  mode: z.enum(['similar', 'discovery', 'familiar', 'liked']).optional(),
  moodHint: z.string().max(80).optional(),
  allowRepeats: z.boolean().optional(),
  minDurationSec: z.number().int().min(0).max(300).optional(),
  maxDurationSec: z.number().int().min(120).max(7200).optional(),
  blockedArtists: z.array(z.string().max(80)).max(50).optional(),
  dislikedTracks: z.array(autoplayDislikeItemSchema).max(100).optional(),
});

const autoplayDislikeActionSchema = z.object({
  trackId: z.string().min(1).max(80).optional(),
  blockArtist: z.boolean().optional(),
});

function getRoomChannel(code: string): string {
  return `room:${code}`;
}

const lastRoomActivitySummary = new Map<string, string>();

export function broadcastOnlineDirectory(): void {
  if (!ioInstance) return;
  for (const s of ioInstance.sockets.sockets.values()) {
    const viewer = (s.data as SocketData | undefined)?.user;
    if (!viewer) continue;
    s.emit('presence:directory', {
      members: roomManager.getOnlineMembersDirectoryForViewer(viewer),
    });
  }
}

export function broadcastRoomsUpdated(targetUserIds?: number[]): void {
  if (!ioInstance) return;
  if (!targetUserIds) {
    ioInstance.emit('rooms:updated', { at: Date.now() });
    return;
  }
  const seen = new Set<string>();
  for (const userId of targetUserIds) {
    for (const sid of roomManager.getSocketIdsForUser(userId)) {
      if (seen.has(sid)) continue;
      seen.add(sid);
      ioInstance.to(sid).emit('rooms:updated', { at: Date.now() });
    }
  }
}

export function broadcastRoomRenamed(room: RoomRuntime): void {
  if (!ioInstance) return;
  ioInstance.to(getRoomChannel(room.code)).emit('room:renamed', {
    roomCode: room.code,
    name: room.name,
  });
  broadcastRoomsUpdated();
}

export function broadcastRoomPlayback(room: RoomRuntime): void {
  if (!ioInstance) return;
  ioInstance.to(getRoomChannel(room.code)).emit('room:playback', {
    playback: { ...room.playback, queue: [...room.playback.queue] },
    history: [...room.history],
  });

  const summaryKey = `${room.playback.currentTrack?.id ?? ''}:${room.playback.isPlaying ? 1 : 0}`;
  if (lastRoomActivitySummary.get(room.code) !== summaryKey) {
    lastRoomActivitySummary.set(room.code, summaryKey);
    broadcastOnlineDirectory();
  }
}

function cancelRoomAutoPauseTimer(roomCode: string): void {
  const existing = roomAutoPauseTimers.get(roomCode);
  if (existing) {
    clearTimeout(existing);
    roomAutoPauseTimers.delete(roomCode);
  }
}

async function executeRoomAutoPause(room: RoomRuntime, reason: AutoPauseReason): Promise<void> {
  cancelRoomAutoPauseTimer(room.code);
  const decision = evaluateAutoPauseDecision({
    hasCurrentTrack: Boolean(room.playback.currentTrack),
    isPlaying: room.playback.isPlaying,
    onlineListenerCount: room.onlineSockets.size,
    audioJoinedCount: roomManager.getRoomAudioJoinedCount(room),
    immediateIfEmpty: true,
  });
  if (!decision.shouldAutoPause) return;

  const finalReason = decision.reason ?? reason;
  await roomManager.pause(room, { autoPausedReason: finalReason });
  broadcastRoomPlayback(room);
  logger.info('room_auto_paused', {
    roomCode: room.code,
    reason: finalReason,
    onlineListeners: room.onlineSockets.size,
    audioJoinedListeners: roomManager.getRoomAudioJoinedCount(room),
  });
  if (room.onlineSockets.size > 0 && finalReason === 'no_audio_listeners') {
    broadcastRoomToast(
      room.code,
      'Auto-paused — no one has joined the music yet.',
      'info'
    );
  }
}

function scheduleRoomAutoPauseCheck(
  room: RoomRuntime,
  options?: { immediateIfEmpty?: boolean }
): void {
  const decision = evaluateAutoPauseDecision({
    hasCurrentTrack: Boolean(room.playback.currentTrack),
    isPlaying: room.playback.isPlaying,
    onlineListenerCount: room.onlineSockets.size,
    audioJoinedCount: roomManager.getRoomAudioJoinedCount(room),
    immediateIfEmpty: options?.immediateIfEmpty,
  });

  if (!decision.shouldAutoPause || !decision.reason) {
    cancelRoomAutoPauseTimer(room.code);
    return;
  }

  if (decision.delayMs <= 0) {
    void executeRoomAutoPause(room, decision.reason);
    return;
  }

  cancelRoomAutoPauseTimer(room.code);
  const reason = decision.reason;
  const timer = setTimeout(() => {
    roomAutoPauseTimers.delete(room.code);
    void executeRoomAutoPause(room, reason);
  }, decision.delayMs);
  roomAutoPauseTimers.set(room.code, timer);
}

export function broadcastRoomListeners(room: RoomRuntime): void {
  if (!ioInstance) return;
  ioInstance.to(getRoomChannel(room.code)).emit('room:listeners', {
    listeners: roomManager.getListeners(room),
    offlineMembers: roomManager.getOfflineMembers(room),
    controlMode: room.controlMode,
  });
}

export function broadcastRoomToast(
  roomCode: string,
  message: string,
  tone: 'info' | 'warning' | 'error' = 'info'
): void {
  if (!ioInstance) return;
  ioInstance.to(getRoomChannel(roomCode)).emit('room:toast', { message, tone });
}

export function broadcastRoomAutoplay(room: RoomRuntime): void {
  if (!ioInstance) return;
  ioInstance.to(getRoomChannel(room.code)).emit('room:autoplay', {
    autoplay: {
      ...room.autoplay,
      blockedArtists: [...room.autoplay.blockedArtists],
      dislikedTracks: [...room.autoplay.dislikedTracks],
    },
  });
}

function broadcastAutoplayStatus(roomCode: string, loading: boolean): void {
  if (!ioInstance) return;
  ioInstance.to(getRoomChannel(roomCode)).emit('room:autoplay_status', { loading });
}

export function broadcastRoomLikes(room: RoomRuntime): void {
  if (!ioInstance) return;
  ioInstance.to(getRoomChannel(room.code)).emit('room:likes', {
    likes: [...room.likes],
  });
}

export function broadcastRoomAllTimeHistory(room: RoomRuntime): void {
  if (!ioInstance) return;
  ioInstance.to(getRoomChannel(room.code)).emit('room:all_time_history_updated', {
    roomCode: room.code,
    storeAllTimeHistory: room.storeAllTimeHistory,
  });
}

export function emitRoomInviteToUser(inviteeUserId: number, invite: RoomInvite): void {
  if (!ioInstance) return;
  const socketIds = roomManager.getSocketIdsForUser(inviteeUserId);
  for (const sid of socketIds) {
    ioInstance.to(sid).emit('room:invite_received', { invite });
  }
}

export function emitRoomInviteRevokedToUser(inviteeUserId: number, roomCode: string): void {
  if (!ioInstance) return;
  const socketIds = roomManager.getSocketIdsForUser(inviteeUserId);
  for (const sid of socketIds) {
    ioInstance.to(sid).emit('room:invite_revoked', { roomCode });
  }
}

const AUTOPLAY_QUEUE_LOOKAHEAD = 3;

interface AutoplayFillOptions {
  excludedYoutubeIds?: string[];
  excludedTracks?: Array<{ youtubeId?: string; title: string; artist: string }>;
  avoidArtists?: string[];
}

async function maybeFillWithAutoplay(
  room: RoomRuntime,
  options?: AutoplayFillOptions
): Promise<boolean> {
  if (
    !room.autoplay.enabled ||
    room.playback.currentTrack ||
    room.playback.queue.length > 0 ||
    room.autoplayInFlight
  ) {
    return false;
  }

  room.autoplayInFlight = true;
  broadcastAutoplayStatus(room.code, true);
  try {
    const picks = await pickAutoplayTracksForRoom(room, AUTOPLAY_QUEUE_LOOKAHEAD + 1, {
      extraExcludedYoutubeIds: options?.excludedYoutubeIds,
      extraExcludedTracks: options?.excludedTracks,
      avoidArtists: options?.avoidArtists,
    });
    // Human queue additions always take precedence if one arrived while searching
    if (!room.autoplay.enabled) {
      return false;
    }
    if (room.playback.currentTrack || room.playback.queue.length > 0) {
      // Room became active while searching; still top up lookahead slots if needed
      const remainingSlots = Math.max(
        0,
        AUTOPLAY_QUEUE_LOOKAHEAD - countAutoplayQueueTracks(room.playback.queue)
      );
      if (remainingSlots > 0 && picks.length > 0) {
        await roomManager.appendAutoplayTracksToQueue(room, picks.slice(0, remainingSlots));
        broadcastRoomPlayback(room);
      }
      return false;
    }
    if (picks.length === 0) {
      broadcastRoomToast(
        room.code,
        'Autoplay could not find a matching track right now. Try adjusting your mood hint or filters.',
        'warning'
      );
      return false;
    }

    const [first, ...upcoming] = picks;
    await roomManager.startAutoplayTrack(room, first.metadata, first.reason);
    if (upcoming.length > 0) {
      await roomManager.appendAutoplayTracksToQueue(room, upcoming.slice(0, AUTOPLAY_QUEUE_LOOKAHEAD));
    }
    broadcastRoomPlayback(room);
    return true;
  } catch (err) {
    logger.warn('autoplay_fill_error', {
      roomCode: room.code,
      message: err instanceof Error ? err.message : String(err),
    });
    return false;
  } finally {
    room.autoplayInFlight = false;
    broadcastAutoplayStatus(room.code, false);
  }
}

/**
 * Ensures the room's Up Next queue displays up to AUTOPLAY_QUEUE_LOOKAHEAD upcoming
 * Autoplay songs whenever Autoplay is enabled.
 */
export async function ensureAutoplayQueueFilled(
  room: RoomRuntime,
  options?: AutoplayFillOptions
): Promise<boolean> {
  if (!room.autoplay.enabled || room.autoplayInFlight) {
    return false;
  }

  // If the room is completely idle, start playing and populate upcoming queue in one pass
  if (!room.playback.currentTrack && room.playback.queue.length === 0) {
    return maybeFillWithAutoplay(room, options);
  }

  const existingAutoplayCount = countAutoplayQueueTracks(room.playback.queue);
  const needed = AUTOPLAY_QUEUE_LOOKAHEAD - existingAutoplayCount;
  if (needed <= 0) {
    return false;
  }

  room.autoplayInFlight = true;
  broadcastAutoplayStatus(room.code, true);
  try {
    const picks = await pickAutoplayTracksForRoom(room, needed, {
      extraExcludedYoutubeIds: options?.excludedYoutubeIds,
      extraExcludedTracks: options?.excludedTracks,
      avoidArtists: options?.avoidArtists,
    });
    if (!room.autoplay.enabled || picks.length === 0) {
      return false;
    }
    const stillNeeded = Math.max(
      0,
      AUTOPLAY_QUEUE_LOOKAHEAD - countAutoplayQueueTracks(room.playback.queue)
    );
    if (stillNeeded <= 0) return false;
    const appended = await roomManager.appendAutoplayTracksToQueue(room, picks.slice(0, stillNeeded));
    if (appended.length > 0) {
      broadcastRoomPlayback(room);
      return true;
    }
    return false;
  } catch (err) {
    logger.warn('autoplay_queue_fill_error', {
      roomCode: room.code,
      message: err instanceof Error ? err.message : String(err),
    });
    return false;
  } finally {
    room.autoplayInFlight = false;
    broadcastAutoplayStatus(room.code, false);
  }
}

export function emitImportProgressToUser(userId: number, progress: PlaylistImportProgress): void {
  if (!ioInstance) return;
  const socketIds = roomManager.getSocketIdsForUser(userId);
  for (const sid of socketIds) {
    ioInstance.to(sid).emit('playlist:import_progress', progress);
  }
}

/**
 * Sends a real-time per-pair nickname update strictly to the two users involved
 * (the viewer who sees the name and the target user whose name is displayed).
 */
export function emitNicknameUpdate(event: NicknameUpdateEvent): void {
  if (!ioInstance) return;
  const recipientIds = new Set<number>([event.viewerId, event.targetId]);
  for (const userId of recipientIds) {
    const socketIds = roomManager.getSocketIdsForUser(userId);
    for (const sid of socketIds) {
      ioInstance.to(sid).emit('nicknames:updated', event);
    }
  }
}

export function disconnectUserSockets(userId: number, reason: string): void {
  if (!ioInstance) return;
  const socketIds = roomManager.getSocketIdsForUser(userId);
  for (const sid of socketIds) {
    const s = ioInstance.sockets.sockets.get(sid);
    if (s) {
      s.emit('auth:revoked', { reason });
      s.disconnect(true);
    }
  }
}

export function syncUserRenameAcrossSockets(userId: number, updatedUser: AuthUser): void {
  const affectedRooms = roomManager.updateUsernameInMemory(userId, updatedUser.username);
  if (!ioInstance) return;

  const socketIds = roomManager.getSocketIdsForUser(userId);
  for (const sid of socketIds) {
    const s = ioInstance.sockets.sockets.get(sid);
    if (s) {
      (s.data as SocketData).user = updatedUser;
      s.emit('auth:user_updated', { user: updatedUser });
    }
  }

  for (const { room, playbackChanged, chatChanged, likesChanged } of affectedRooms) {
    broadcastRoomListeners(room);
    if (playbackChanged) {
      broadcastRoomPlayback(room);
    }
    if (likesChanged) {
      broadcastRoomLikes(room);
    }
    if (chatChanged) {
      ioInstance.to(getRoomChannel(room.code)).emit('chat:user_renamed', {
        userId,
        username: updatedUser.username,
      });
    }
  }
  broadcastOnlineDirectory();
}

async function getAuthorizedRoomContext(socket: AuthedSocket): Promise<{
  room: RoomRuntime;
  roomRole: 'host' | 'dj' | 'listener';
} | null> {
  const code = socket.data.roomCode;
  if (!code) return null;
  const room = await roomManager.getOrLoadRoom(code);
  if (!room) return null;
  const member = room.members.get(socket.data.user.id);
  if (!member || member.kicked) return null;
  return { room, roomRole: member.role };
}

export function attachSocketServer(
  httpServer: HttpServer,
  sessionMiddleware: RequestHandler
): SocketIOServer {
  const io = new SocketIOServer(httpServer, {
    cors: {
      origin: true,
      credentials: true,
    },
    pingInterval: 25_000,
    pingTimeout: 60_000,
    transports: ['websocket', 'polling'],
  });

  ioInstance = io;

  // Reuse Express Postgres-backed session middleware for Socket.IO handshakes
  io.use((socket, next) => {
    const req = socket.request as Parameters<RequestHandler>[0];
    const res = {} as Parameters<RequestHandler>[1];
    sessionMiddleware(req, res, (err?: unknown) => {
      if (err) {
        next(new Error('Session middleware error'));
        return;
      }
      const userId = (req as { session?: { userId?: number } }).session?.userId;
      if (!userId) {
        next(new Error('UNAUTHORIZED'));
        return;
      }
      findUserById(userId)
        .then((userRow) => {
          if (!userRow || userRow.disabled) {
            next(new Error('UNAUTHORIZED'));
            return;
          }
          socket.data.user = toAuthUser(userRow);
          socket.data.roomCode = null;
          socket.data.lastReactionAt = 0;
          socket.data.lastChatAt = 0;
          next();
        })
        .catch(() => next(new Error('AUTH_ERROR')));
    });
  });

  io.on('connection', (rawSocket) => {
    const socket = rawSocket as unknown as AuthedSocket;
    const user = socket.data.user;
    roomManager.registerSocket(socket.id, user);
    socket.emit('presence:directory', {
      members: roomManager.getOnlineMembersDirectoryForViewer(user),
    });
    socket.emit('presence:my_status', {
      status: roomManager.getUserStatusPreference(user.id),
    });
    socket.emit('room:outgoing_join_requests', {
      roomCodes: roomManager.listOutgoingJoinRequestRoomCodes(user.id),
    });
    broadcastOnlineDirectory();

    // NTP-style clock sync ping/pong
    socket.on('sync:ping', (payload: unknown, ack?: (resp: unknown) => void) => {
      const clientSendTime =
        payload && typeof payload === 'object' && 'clientSendTime' in payload
          ? Number((payload as { clientSendTime: unknown }).clientSendTime)
          : Date.now();
      const response = {
        clientSendTime: Number.isFinite(clientSendTime) ? clientSendTime : Date.now(),
        serverTime: Date.now(),
      };
      if (typeof ack === 'function') {
        ack(response);
      } else {
        socket.emit('sync:pong', response);
      }
    });

    socket.on('presence:get_directory', (ack?: (resp: unknown) => void) => {
      if (typeof ack === 'function') {
        ack({
          ok: true,
          members: roomManager.getOnlineMembersDirectoryForViewer(socket.data.user),
          outgoingRoomCodes: roomManager.listOutgoingJoinRequestRoomCodes(socket.data.user.id),
          myStatus: roomManager.getUserStatusPreference(socket.data.user.id),
        });
      }
    });

    socket.on('presence:set_status', async (rawPayload: unknown, ack?: (resp: unknown) => void) => {
      try {
        const parsed = userStatusSchema.safeParse(rawPayload);
        if (!parsed.success) {
          ack?.({ ok: false, error: 'Invalid status settings.' });
          return;
        }

        const updated = roomManager.setUserStatusPreference(socket.data.user.id, parsed.data);
        const userSocketIds = roomManager.getSocketIdsForUser(socket.data.user.id);
        for (const sid of userSocketIds) {
          io.to(sid).emit('presence:my_status', { status: updated });
        }

        if (socket.data.roomCode) {
          const room = await roomManager.getOrLoadRoom(socket.data.roomCode);
          if (room) broadcastRoomListeners(room);
        }

        broadcastOnlineDirectory();
        ack?.({ ok: true, status: updated });
      } catch (err) {
        ack?.({
          ok: false,
          error: err instanceof Error ? err.message : 'Could not update status.',
        });
      }
    });

    socket.on('room:request_join', async (rawPayload: unknown, ack?: (resp: unknown) => void) => {
      try {
        const parsed = joinRequestSchema.safeParse(rawPayload);
        if (!parsed.success) {
          ack?.({ ok: false, error: 'Invalid room code.' });
          return;
        }

        const result = await roomManager.createJoinRequest({
          roomCode: parsed.data.roomCode,
          requester: socket.data.user,
          targetUserId: parsed.data.targetUserId,
        });

        // Notify all eligible approvers online inside that room
        for (const approverId of result.approverUserIds) {
          const approverSids = roomManager.getSocketIdsForUser(approverId);
          for (const sid of approverSids) {
            io.to(sid).emit('room:join_request_received', { request: result.request });
          }
        }

        // Keep requester's other tabs in sync on pending outgoing requests
        const requesterSids = roomManager.getSocketIdsForUser(socket.data.user.id);
        const outgoingRoomCodes = roomManager.listOutgoingJoinRequestRoomCodes(socket.data.user.id);
        for (const sid of requesterSids) {
          io.to(sid).emit('room:outgoing_join_requests', { roomCodes: outgoingRoomCodes });
        }

        ack?.({ ok: true, request: result.request, alreadyPending: !result.created });
      } catch (err) {
        ack?.({
          ok: false,
          error: err instanceof Error ? err.message : 'Could not send join request.',
        });
      }
    });

    socket.on(
      'room:join_request_respond',
      async (rawPayload: unknown, ack?: (resp: unknown) => void) => {
        try {
          const parsed = joinRequestRespondSchema.safeParse(rawPayload);
          if (!parsed.success) {
            ack?.({ ok: false, error: 'Invalid join request response.' });
            return;
          }

          const result = await roomManager.respondToJoinRequest({
            requestId: parsed.data.requestId,
            responder: socket.data.user,
            action: parsed.data.action,
          });

          if (!result) {
            ack?.({ ok: false, error: 'Join request was already handled or expired.' });
            return;
          }

          // Clear the pending request across all approver tabs in that room
          io.to(getRoomChannel(result.request.roomCode)).emit('room:join_request_resolved', {
            requestId: result.request.id,
            roomCode: result.request.roomCode,
            action: result.action,
            responderUsername: socket.data.user.username,
          });

          // Deliver live decision to the requester's tabs
          const requesterSids = roomManager.getSocketIdsForUser(result.request.requesterUserId);
          const outgoingRoomCodes = roomManager.listOutgoingJoinRequestRoomCodes(
            result.request.requesterUserId
          );
          for (const sid of requesterSids) {
            io.to(sid).emit('room:outgoing_join_requests', { roomCodes: outgoingRoomCodes });
            io.to(sid).emit('room:join_request_result', {
              requestId: result.request.id,
              roomCode: result.request.roomCode,
              roomName: result.request.roomName,
              action: result.action,
              responderUsername: socket.data.user.username,
            });
          }

          if (result.action === 'approve') {
            broadcastRoomsUpdated([result.request.requesterUserId]);
          }

          ack?.({ ok: true, action: result.action, request: result.request });
        } catch (err) {
          ack?.({
            ok: false,
            error: err instanceof Error ? err.message : 'Could not respond to join request.',
          });
        }
      }
    );

    socket.on('room:join', async (rawPayload: unknown, ack?: (resp: unknown) => void) => {
      try {
        const parsed = joinSchema.safeParse(rawPayload);
        if (!parsed.success) {
          ack?.({ ok: false, error: 'Invalid room code.' });
          return;
        }

        const prevCode = socket.data.roomCode;
        const { room, role } = await roomManager.joinRoom({
          code: parsed.data.code,
          user: socket.data.user,
          socketId: socket.id,
          password: parsed.data.password,
          inviteId: parsed.data.inviteId,
          tabActive: parsed.data.tabActive,
          inChat: parsed.data.inChat,
        });

        if (prevCode && prevCode !== room.code) {
          socket.leave(getRoomChannel(prevCode));
          const prevRoom = await roomManager.getOrLoadRoom(prevCode);
          if (prevRoom) {
            broadcastRoomListeners(prevRoom);
            scheduleRoomAutoPauseCheck(prevRoom, { immediateIfEmpty: true });
          }
        }

        socket.data.roomCode = room.code;
        await socket.join(getRoomChannel(room.code));

        if (roomManager.getRoomAudioJoinedCount(room) > 0) {
          cancelRoomAutoPauseTimer(room.code);
        }

        broadcastRoomListeners(room);
        broadcastOnlineDirectory();

        // Sync any pending join requests for this room if the joining user can approve them
        const pendingRequests = roomManager.listPendingJoinRequestsForRoom(room, socket.data.user);
        socket.emit('room:join_requests_sync', {
          roomCode: room.code,
          requests: pendingRequests,
        });

        // Clear outgoing request state for this room if the user just joined it
        socket.emit('room:outgoing_join_requests', {
          roomCodes: roomManager.listOutgoingJoinRequestRoomCodes(socket.data.user.id),
        });

        const fullState = roomManager.buildFullState(room, role);
        ack?.({ ok: true, state: fullState });

        if (room.autoplay.enabled && room.playback.currentTrack) {
          void ensureAutoplayQueueFilled(room);
        }
      } catch (err) {
        const e = err as Error & { code?: string };
        ack?.({
          ok: false,
          code: e.code,
          error: e.message || 'Could not join room.',
        });
      }
    });

    socket.on('room:leave', async () => {
      const prevCode = socket.data.roomCode;
      if (!prevCode) return;
      socket.leave(getRoomChannel(prevCode));
      socket.data.roomCode = null;
      roomManager.unregisterSocket(socket.id);
      roomManager.registerSocket(socket.id, socket.data.user);
      const prevRoom = await roomManager.getOrLoadRoom(prevCode);
      if (prevRoom) {
        broadcastRoomListeners(prevRoom);
        scheduleRoomAutoPauseCheck(prevRoom, { immediateIfEmpty: true });
      }
      socket.emit('room:join_requests_sync', { roomCode: null, requests: [] });
      broadcastOnlineDirectory();
    });

    socket.on('presence:update', async (rawPayload: unknown) => {
      try {
        const parsed = presenceSchema.safeParse(rawPayload);
        if (!parsed.success) return;

        const update = roomManager.updateSocketPresence(socket.id, parsed.data);
        if (update.changed && update.roomCode) {
          const room = await roomManager.getOrLoadRoom(update.roomCode);
          if (room) {
            broadcastRoomListeners(room);

            if (update.audioJoinedChanged) {
              if (
                shouldAutoResumeOnAudioJoin({
                  hasCurrentTrack: Boolean(room.playback.currentTrack),
                  isPlaying: room.playback.isPlaying,
                  autoPausedReason: room.playback.autoPausedReason,
                  prevAudioJoinedCount: update.prevAudioJoinedCount,
                  nextAudioJoinedCount: update.nextAudioJoinedCount,
                })
              ) {
                cancelRoomAutoPauseTimer(room.code);
                await roomManager.play(room);
                broadcastRoomPlayback(room);
                broadcastRoomToast(
                  room.code,
                  `Music resumed — ${socket.data.user.username} joined the audio.`,
                  'info'
                );
              } else if (update.nextAudioJoinedCount > 0) {
                cancelRoomAutoPauseTimer(room.code);
              } else {
                scheduleRoomAutoPauseCheck(room, { immediateIfEmpty: false });
              }
            }
          }
        }
      } catch {
        // Non-fatal presence update
      }
    });

    socket.on('playback:play', async (payload: unknown, ack?: (resp: unknown) => void) => {
      try {
        const ctx = await getAuthorizedRoomContext(socket);
        if (!ctx) return ack?.({ ok: false, error: 'Not in a room.' });
        if (
          !canControlPlayback({
            globalRole: user.role,
            roomRole: ctx.roomRole,
            controlMode: ctx.room.controlMode,
          })
        ) {
          return ack?.({ ok: false, error: 'Only DJs and the host can control playback.' });
        }

        const eventId =
          payload && typeof payload === 'object' && 'clientEventId' in payload
            ? String((payload as { clientEventId?: string }).clientEventId || '')
            : undefined;
        if (!roomManager.markEventProcessed(ctx.room, eventId)) {
          return ack?.({ ok: true });
        }

        // Explicitly pressing Play joins the music audio for this listener
        roomManager.setSocketAudioJoined(socket.id, true);
        cancelRoomAutoPauseTimer(ctx.room.code);
        await roomManager.play(ctx.room);
        broadcastRoomListeners(ctx.room);
        broadcastRoomPlayback(ctx.room);
        ack?.({ ok: true });
      } catch (err) {
        ack?.({ ok: false, error: err instanceof Error ? err.message : 'Playback action failed.' });
      }
    });

    socket.on('playback:pause', async (payload: unknown, ack?: (resp: unknown) => void) => {
      try {
        const ctx = await getAuthorizedRoomContext(socket);
        if (!ctx) return ack?.({ ok: false, error: 'Not in a room.' });
        if (
          !canControlPlayback({
            globalRole: user.role,
            roomRole: ctx.roomRole,
            controlMode: ctx.room.controlMode,
          })
        ) {
          return ack?.({ ok: false, error: 'Only DJs and the host can control playback.' });
        }

        const eventId =
          payload && typeof payload === 'object' && 'clientEventId' in payload
            ? String((payload as { clientEventId?: string }).clientEventId || '')
            : undefined;
        if (!roomManager.markEventProcessed(ctx.room, eventId)) {
          return ack?.({ ok: true });
        }

        cancelRoomAutoPauseTimer(ctx.room.code);
        await roomManager.pause(ctx.room);
        broadcastRoomPlayback(ctx.room);
        ack?.({ ok: true });
      } catch (err) {
        ack?.({ ok: false, error: err instanceof Error ? err.message : 'Pause failed.' });
      }
    });

    socket.on('playback:seek', async (rawPayload: unknown, ack?: (resp: unknown) => void) => {
      try {
        const ctx = await getAuthorizedRoomContext(socket);
        if (!ctx) return ack?.({ ok: false, error: 'Not in a room.' });
        if (
          !canControlPlayback({
            globalRole: user.role,
            roomRole: ctx.roomRole,
            controlMode: ctx.room.controlMode,
          })
        ) {
          return ack?.({ ok: false, error: 'Only DJs and the host can seek.' });
        }

        const parsed = seekSchema.safeParse(rawPayload);
        if (!parsed.success) return ack?.({ ok: false, error: 'Invalid seek position.' });
        if (!roomManager.markEventProcessed(ctx.room, parsed.data.clientEventId)) {
          return ack?.({ ok: true });
        }

        await roomManager.seek(ctx.room, parsed.data.positionSec);
        broadcastRoomPlayback(ctx.room);
        ack?.({ ok: true });
      } catch (err) {
        ack?.({ ok: false, error: err instanceof Error ? err.message : 'Seek failed.' });
      }
    });

    socket.on('playback:rate', async (rawPayload: unknown, ack?: (resp: unknown) => void) => {
      try {
        const ctx = await getAuthorizedRoomContext(socket);
        if (!ctx) return ack?.({ ok: false, error: 'Not in a room.' });
        if (
          !canControlPlayback({
            globalRole: user.role,
            roomRole: ctx.roomRole,
            controlMode: ctx.room.controlMode,
          })
        ) {
          return ack?.({ ok: false, error: 'Only DJs and the host can change playback speed.' });
        }

        const parsed = playbackRateSchema.safeParse(rawPayload);
        if (!parsed.success) {
          return ack?.({ ok: false, error: 'Speed must be between 0.25x and 5x.' });
        }
        if (!roomManager.markEventProcessed(ctx.room, parsed.data.clientEventId)) {
          return ack?.({ ok: true });
        }

        const rate = await roomManager.setPlaybackRate(ctx.room, parsed.data.playbackRate);
        broadcastRoomPlayback(ctx.room);
        ack?.({ ok: true, playbackRate: rate });
      } catch (err) {
        ack?.({ ok: false, error: err instanceof Error ? err.message : 'Speed change failed.' });
      }
    });

    socket.on('playback:skip', async (payload: unknown, ack?: (resp: unknown) => void) => {
      try {
        const ctx = await getAuthorizedRoomContext(socket);
        if (!ctx) return ack?.({ ok: false, error: 'Not in a room.' });
        if (
          !canControlPlayback({
            globalRole: user.role,
            roomRole: ctx.roomRole,
            controlMode: ctx.room.controlMode,
          })
        ) {
          return ack?.({ ok: false, error: 'Only DJs and the host can skip tracks.' });
        }

        const eventId =
          payload && typeof payload === 'object' && 'clientEventId' in payload
            ? String((payload as { clientEventId?: string }).clientEventId || '')
            : undefined;
        if (!roomManager.markEventProcessed(ctx.room, eventId)) {
          return ack?.({ ok: true });
        }

        await roomManager.advanceTrack(ctx.room, { forcedSkip: true });
        broadcastRoomPlayback(ctx.room);
        ack?.({ ok: true });
        if (ctx.room.autoplay.enabled) {
          void ensureAutoplayQueueFilled(ctx.room);
        }
      } catch (err) {
        ack?.({ ok: false, error: err instanceof Error ? err.message : 'Skip failed.' });
      }
    });

    socket.on('playback:track_ended', async (rawPayload: unknown) => {
      try {
        const ctx = await getAuthorizedRoomContext(socket);
        if (!ctx) return;
        const parsed = trackIdSchema.safeParse(rawPayload);
        if (!parsed.success) return;

        const advanced = await roomManager.advanceTrack(ctx.room, {
          forcedSkip: false,
          expectedTrackId: parsed.data.trackId,
        });
        if (advanced) {
          broadcastRoomPlayback(ctx.room);
          if (ctx.room.autoplay.enabled) {
            void ensureAutoplayQueueFilled(ctx.room);
          }
        }
      } catch (err) {
        logger.warn('track_ended_error', {
          message: err instanceof Error ? err.message : String(err),
        });
      }
    });

    socket.on('playback:embed_error', async (rawPayload: unknown) => {
      try {
        const ctx = await getAuthorizedRoomContext(socket);
        if (!ctx) return;
        const parsed = trackIdSchema.safeParse(rawPayload);
        if (!parsed.success) return;

        const failedTrack = ctx.room.playback.currentTrack;
        const failedTitle = failedTrack?.title || 'This video';
        const advanced = await roomManager.advanceTrack(ctx.room, {
          forcedSkip: true,
          expectedTrackId: parsed.data.trackId,
        });
        if (advanced) {
          broadcastRoomPlayback(ctx.room);
          broadcastRoomToast(
            ctx.room.code,
            `"${failedTitle}" does not allow embedding — skipped to next track.`,
            'warning'
          );
          if (ctx.room.autoplay.enabled) {
            void ensureAutoplayQueueFilled(ctx.room, {
              excludedYoutubeIds: failedTrack ? [failedTrack.youtubeId] : [],
              excludedTracks: failedTrack
                ? [
                    {
                      youtubeId: failedTrack.youtubeId,
                      title: failedTrack.title,
                      artist: failedTrack.artist,
                    },
                  ]
                : [],
            });
          }
        }
      } catch (err) {
        logger.warn('embed_error_skip_failed', {
          message: err instanceof Error ? err.message : String(err),
        });
      }
    });

    socket.on('playback:report_duration', async (rawPayload: unknown) => {
      try {
        const ctx = await getAuthorizedRoomContext(socket);
        if (!ctx) return;
        const parsed = durationReportSchema.safeParse(rawPayload);
        if (!parsed.success) return;

        const updated = await roomManager.updateCurrentTrackDurationIfUnknown(
          ctx.room,
          parsed.data.trackId,
          parsed.data.durationSec
        );
        if (updated) {
          broadcastRoomPlayback(ctx.room);
        }
      } catch {
        // Non-fatal duration sync
      }
    });

    socket.on('queue:play_now', async (rawPayload: unknown, ack?: (resp: unknown) => void) => {
      try {
        const ctx = await getAuthorizedRoomContext(socket);
        if (!ctx) return ack?.({ ok: false, error: 'Not in a room.' });
        if (
          !canControlPlayback({
            globalRole: user.role,
            roomRole: ctx.roomRole,
            controlMode: ctx.room.controlMode,
          })
        ) {
          return ack?.({ ok: false, error: 'Only DJs and the host can change the track.' });
        }

        const parsed = trackIdSchema.safeParse(rawPayload);
        if (!parsed.success) return ack?.({ ok: false, error: 'Invalid track ID.' });
        if (!roomManager.markEventProcessed(ctx.room, parsed.data.clientEventId)) {
          return ack?.({ ok: true });
        }

        const ok = await roomManager.playQueueItemNow(ctx.room, parsed.data.trackId);
        if (ok) {
          broadcastRoomPlayback(ctx.room);
          if (ctx.room.autoplay.enabled) {
            void ensureAutoplayQueueFilled(ctx.room);
          }
        }
        ack?.({ ok });
      } catch (err) {
        ack?.({ ok: false, error: err instanceof Error ? err.message : 'Failed to play track.' });
      }
    });

    socket.on('queue:remove', async (rawPayload: unknown, ack?: (resp: unknown) => void) => {
      try {
        const ctx = await getAuthorizedRoomContext(socket);
        if (!ctx) return ack?.({ ok: false, error: 'Not in a room.' });
        if (
          !canControlPlayback({
            globalRole: user.role,
            roomRole: ctx.roomRole,
            controlMode: ctx.room.controlMode,
          })
        ) {
          return ack?.({ ok: false, error: 'Only DJs and the host can remove tracks.' });
        }

        const parsed = trackIdSchema.safeParse(rawPayload);
        if (!parsed.success) return ack?.({ ok: false, error: 'Invalid track ID.' });

        const removedTrack = await roomManager.removeQueueItem(ctx.room, parsed.data.trackId);
        broadcastRoomPlayback(ctx.room);
        ack?.({ ok: true });
        if (removedTrack?.autoplay && ctx.room.autoplay.enabled) {
          void ensureAutoplayQueueFilled(ctx.room, {
            excludedYoutubeIds: [removedTrack.youtubeId],
            excludedTracks: [
              {
                youtubeId: removedTrack.youtubeId,
                title: removedTrack.title,
                artist: removedTrack.artist,
              },
            ],
            avoidArtists: [removedTrack.artist],
          });
        }
      } catch (err) {
        ack?.({ ok: false, error: err instanceof Error ? err.message : 'Remove failed.' });
      }
    });

    socket.on('queue:reorder', async (rawPayload: unknown, ack?: (resp: unknown) => void) => {
      try {
        const ctx = await getAuthorizedRoomContext(socket);
        if (!ctx) return ack?.({ ok: false, error: 'Not in a room.' });
        if (
          !canControlPlayback({
            globalRole: user.role,
            roomRole: ctx.roomRole,
            controlMode: ctx.room.controlMode,
          })
        ) {
          return ack?.({ ok: false, error: 'Only DJs and the host can reorder the queue.' });
        }

        const parsed = reorderSchema.safeParse(rawPayload);
        if (!parsed.success) return ack?.({ ok: false, error: 'Invalid reorder indices.' });

        const ok = await roomManager.reorderQueue(
          ctx.room,
          parsed.data.fromIndex,
          parsed.data.toIndex
        );
        if (ok) broadcastRoomPlayback(ctx.room);
        ack?.({ ok });
      } catch (err) {
        ack?.({ ok: false, error: err instanceof Error ? err.message : 'Reorder failed.' });
      }
    });

    socket.on('history:remove', async (rawPayload: unknown, ack?: (resp: unknown) => void) => {
      try {
        const ctx = await getAuthorizedRoomContext(socket);
        if (!ctx) return ack?.({ ok: false, error: 'Not in a room.' });
        if (
          !canControlPlayback({
            globalRole: user.role,
            roomRole: ctx.roomRole,
            controlMode: ctx.room.controlMode,
          })
        ) {
          return ack?.({ ok: false, error: 'Only DJs and the host can edit room history.' });
        }

        const parsed = historyRemoveSchema.safeParse(rawPayload);
        if (!parsed.success) return ack?.({ ok: false, error: 'Invalid history item.' });

        const removed = await roomManager.removeHistoryItem(ctx.room, parsed.data.historyId);
        if (removed) {
          broadcastRoomPlayback(ctx.room);
        }
        ack?.({ ok: removed });
      } catch (err) {
        ack?.({
          ok: false,
          error: err instanceof Error ? err.message : 'Could not delete from history.',
        });
      }
    });

    socket.on('history:replay', async (rawPayload: unknown, ack?: (resp: unknown) => void) => {
      try {
        const ctx = await getAuthorizedRoomContext(socket);
        if (!ctx) return ack?.({ ok: false, error: 'Not in a room.' });

        const parsed = historyReplaySchema.safeParse(rawPayload);
        if (!parsed.success) return ack?.({ ok: false, error: 'Invalid history item.' });

        const permCtx = {
          globalRole: user.role,
          roomRole: ctx.roomRole,
          controlMode: ctx.room.controlMode,
        };
        if (parsed.data.playNow) {
          if (!canControlPlayback(permCtx)) {
            return ack?.({ ok: false, error: 'Only DJs and the host can switch playback.' });
          }
        } else if (!canAddTracks(permCtx)) {
          return ack?.({ ok: false, error: 'Only DJs and the host can add tracks to the queue.' });
        }

        if (!roomManager.markEventProcessed(ctx.room, parsed.data.clientEventId)) {
          return ack?.({ ok: true });
        }

        const result = await roomManager.replayHistoryItem(
          ctx.room,
          parsed.data.historyId,
          socket.data.user,
          { playNow: parsed.data.playNow }
        );
        if (!result) {
          return ack?.({ ok: false, error: 'That history track is no longer available.' });
        }

        broadcastRoomPlayback(ctx.room);
        ack?.({
          ok: true,
          trackTitle: result.track.title,
          startedImmediately: result.startedImmediately,
        });
      } catch (err) {
        ack?.({
          ok: false,
          error: err instanceof Error ? err.message : 'Could not replay track from history.',
        });
      }
    });

    socket.on('history:clear', async (_rawPayload: unknown, ack?: (resp: unknown) => void) => {
      try {
        const ctx = await getAuthorizedRoomContext(socket);
        if (!ctx) return ack?.({ ok: false, error: 'Not in a room.' });
        if (
          !canControlPlayback({
            globalRole: user.role,
            roomRole: ctx.roomRole,
            controlMode: ctx.room.controlMode,
          })
        ) {
          return ack?.({ ok: false, error: 'Only DJs and the host can clear room history.' });
        }

        await roomManager.clearHistory(ctx.room);
        broadcastRoomPlayback(ctx.room);
        broadcastRoomToast(ctx.room.code, 'Cleared room play history.', 'info');
        ack?.({ ok: true });
      } catch (err) {
        ack?.({
          ok: false,
          error: err instanceof Error ? err.message : 'Could not clear history.',
        });
      }
    });

    // Individual member song like toggle — available to ALL active room members (host, DJ, or listener)
    socket.on('track:toggle_like', async (rawPayload: unknown, ack?: (resp: unknown) => void) => {
      try {
        const ctx = await getAuthorizedRoomContext(socket);
        if (!ctx) return ack?.({ ok: false, error: 'Not in a room.' });

        const parsed = trackLikeToggleSchema.safeParse(rawPayload);
        if (!parsed.success) {
          return ack?.({ ok: false, error: 'Invalid track details.' });
        }

        const result = await roomManager.toggleTrackLike(
          ctx.room,
          socket.data.user,
          parsed.data
        );
        broadcastRoomLikes(ctx.room);
        if (result.liked && ctx.room.autoplay.enabled && ctx.room.autoplay.mode === 'liked') {
          void ensureAutoplayQueueFilled(ctx.room);
        }
        ack?.({ ok: true, liked: result.liked });
      } catch (err) {
        ack?.({
          ok: false,
          error: err instanceof Error ? err.message : 'Could not update song like.',
        });
      }
    });

    socket.on('queue:repeat', async (rawPayload: unknown, ack?: (resp: unknown) => void) => {
      try {
        const ctx = await getAuthorizedRoomContext(socket);
        if (!ctx) return ack?.({ ok: false, error: 'Not in a room.' });
        if (
          !canControlPlayback({
            globalRole: user.role,
            roomRole: ctx.roomRole,
            controlMode: ctx.room.controlMode,
          })
        ) {
          return ack?.({ ok: false, error: 'Only DJs and the host can change repeat mode.' });
        }

        const parsed = repeatSchema.safeParse(rawPayload);
        if (!parsed.success) return ack?.({ ok: false, error: 'Invalid repeat mode.' });

        await roomManager.setRepeatMode(ctx.room, parsed.data.repeatMode);
        broadcastRoomPlayback(ctx.room);
        ack?.({ ok: true });
      } catch (err) {
        ack?.({ ok: false, error: err instanceof Error ? err.message : 'Repeat toggle failed.' });
      }
    });

    socket.on('queue:shuffle', async (rawPayload: unknown, ack?: (resp: unknown) => void) => {
      try {
        const ctx = await getAuthorizedRoomContext(socket);
        if (!ctx) return ack?.({ ok: false, error: 'Not in a room.' });
        if (
          !canControlPlayback({
            globalRole: user.role,
            roomRole: ctx.roomRole,
            controlMode: ctx.room.controlMode,
          })
        ) {
          return ack?.({ ok: false, error: 'Only DJs and the host can toggle shuffle.' });
        }

        const parsed = shuffleSchema.safeParse(rawPayload);
        if (!parsed.success) return ack?.({ ok: false, error: 'Invalid shuffle toggle.' });

        await roomManager.setShuffle(ctx.room, parsed.data.shuffleEnabled);
        broadcastRoomPlayback(ctx.room);
        ack?.({ ok: true });
      } catch (err) {
        ack?.({ ok: false, error: err instanceof Error ? err.message : 'Shuffle toggle failed.' });
      }
    });

    socket.on('autoplay:update', async (rawPayload: unknown, ack?: (resp: unknown) => void) => {
      try {
        const ctx = await getAuthorizedRoomContext(socket);
        if (!ctx) return ack?.({ ok: false, error: 'Not in a room.' });
        if (
          !canControlPlayback({
            globalRole: user.role,
            roomRole: ctx.roomRole,
            controlMode: ctx.room.controlMode,
          })
        ) {
          return ack?.({ ok: false, error: 'Only DJs and the host can customize Autoplay.' });
        }

        const parsed = autoplayUpdateSchema.safeParse(rawPayload);
        if (!parsed.success) {
          return ack?.({ ok: false, error: 'Invalid Autoplay settings.' });
        }

        const prevConfig = { ...ctx.room.autoplay };
        const nextConfig = await roomManager.updateAutoplayConfig(ctx.room, parsed.data);
        broadcastRoomAutoplay(ctx.room);

        if (!nextConfig.enabled) {
          const removed = await roomManager.clearAutoplayQueueTracks(ctx.room);
          if (removed > 0) {
            broadcastRoomPlayback(ctx.room);
          }
          ack?.({ ok: true, autoplay: nextConfig });
          return;
        }

        const selectionCriteriaChanged =
          prevConfig.mode !== nextConfig.mode ||
          prevConfig.moodHint !== nextConfig.moodHint ||
          prevConfig.allowRepeats !== nextConfig.allowRepeats ||
          prevConfig.minDurationSec !== nextConfig.minDurationSec ||
          prevConfig.maxDurationSec !== nextConfig.maxDurationSec ||
          prevConfig.blockedArtists.join('|') !== nextConfig.blockedArtists.join('|') ||
          prevConfig.dislikedTracks.length !== nextConfig.dislikedTracks.length;

        if (selectionCriteriaChanged) {
          const removed = await roomManager.clearAutoplayQueueTracks(ctx.room);
          if (removed > 0) {
            broadcastRoomPlayback(ctx.room);
          }
        }

        ack?.({ ok: true, autoplay: nextConfig });

        // Immediately start playing (if idle) and populate upcoming Autoplay queue songs
        void ensureAutoplayQueueFilled(ctx.room);
      } catch (err) {
        ack?.({
          ok: false,
          error: err instanceof Error ? err.message : 'Failed to update Autoplay.',
        });
      }
    });

    socket.on('autoplay:dislike', async (rawPayload: unknown, ack?: (resp: unknown) => void) => {
      try {
        const ctx = await getAuthorizedRoomContext(socket);
        if (!ctx) return ack?.({ ok: false, error: 'Not in a room.' });
        if (
          !canControlPlayback({
            globalRole: user.role,
            roomRole: ctx.roomRole,
            controlMode: ctx.room.controlMode,
          })
        ) {
          return ack?.({ ok: false, error: 'Only DJs and the host can steer Autoplay.' });
        }

        const parsed = autoplayDislikeActionSchema.safeParse(rawPayload ?? {});
        if (!parsed.success) {
          return ack?.({ ok: false, error: 'Invalid dislike request.' });
        }

        const { skippedTrack, autoBlockedArtist } = await roomManager.dislikeCurrentTrack(
          ctx.room,
          {
            expectedTrackId: parsed.data.trackId,
            blockArtist: parsed.data.blockArtist,
          }
        );

        if (!skippedTrack) {
          return ack?.({ ok: false, error: 'No matching track is currently playing.' });
        }

        broadcastRoomAutoplay(ctx.room);
        broadcastRoomPlayback(ctx.room);

        const cleanArtist = skippedTrack.artist.replace(/\s*-\s*topic\b/gi, '').trim();
        broadcastRoomToast(
          ctx.room.code,
          autoBlockedArtist
            ? `Skipped & blocked ${cleanArtist} from Autoplay.`
            : `Marked not interested — Autoplay will steer away from ${cleanArtist}.`,
          'info'
        );

        ack?.({ ok: true, autoBlockedArtist });

        if (ctx.room.autoplay.enabled) {
          void ensureAutoplayQueueFilled(ctx.room, {
            excludedYoutubeIds: [skippedTrack.youtubeId],
            excludedTracks: [
              {
                youtubeId: skippedTrack.youtubeId,
                title: skippedTrack.title,
                artist: skippedTrack.artist,
              },
            ],
            avoidArtists: [skippedTrack.artist],
          });
        }
      } catch (err) {
        ack?.({
          ok: false,
          error: err instanceof Error ? err.message : 'Could not update Autoplay feedback.',
        });
      }
    });

    socket.on('room:control_mode', async (rawPayload: unknown, ack?: (resp: unknown) => void) => {
      try {
        const ctx = await getAuthorizedRoomContext(socket);
        if (!ctx) return ack?.({ ok: false, error: 'Not in a room.' });
        if (
          !canManageRoom({
            globalRole: user.role,
            roomRole: ctx.roomRole,
            controlMode: ctx.room.controlMode,
          })
        ) {
          return ack?.({ ok: false, error: 'Only the room host can change playback permissions.' });
        }

        const parsed = controlModeSchema.safeParse(rawPayload);
        if (!parsed.success) return ack?.({ ok: false, error: 'Invalid control mode.' });

        await roomManager.setControlMode(ctx.room, parsed.data.controlMode);
        broadcastRoomListeners(ctx.room);
        broadcastRoomToast(
          ctx.room.code,
          parsed.data.controlMode === 'dj_only'
            ? 'Playback controls restricted to Host & DJs.'
            : 'Everyone in the room can now control playback.',
          'info'
        );
        ack?.({ ok: true });
      } catch (err) {
        ack?.({ ok: false, error: err instanceof Error ? err.message : 'Failed to update setting.' });
      }
    });

    socket.on('member:role', async (rawPayload: unknown, ack?: (resp: unknown) => void) => {
      try {
        const ctx = await getAuthorizedRoomContext(socket);
        if (!ctx) return ack?.({ ok: false, error: 'Not in a room.' });

        const parsed = roleChangeSchema.safeParse(rawPayload);
        if (!parsed.success) return ack?.({ ok: false, error: 'Invalid role request.' });

        const target = ctx.room.members.get(parsed.data.targetUserId);
        if (!target) return ack?.({ ok: false, error: 'Member not found.' });

        const check = canChangeMemberRole({
          actorRoomRole: ctx.roomRole,
          actorGlobalRole: user.role,
          actorUserId: user.id,
          targetUserId: target.userId,
          targetCurrentRole: target.role,
          nextRole: parsed.data.role,
        });
        if (!check.allowed) {
          return ack?.({ ok: false, error: check.reason });
        }

        await roomManager.updateMemberRole(ctx.room, target.userId, parsed.data.role);
        broadcastRoomListeners(ctx.room);
        // Notify target sockets of their updated role
        const targetSockets = ctx.room.onlineSockets.get(target.userId);
        if (targetSockets) {
          for (const sid of targetSockets) {
            io.to(sid).emit('room:my_role', { role: parsed.data.role });
          }
        }
        broadcastRoomToast(
          ctx.room.code,
          `${target.username} is now ${parsed.data.role === 'dj' ? 'a DJ' : 'a listener'}.`,
          'info'
        );
        ack?.({ ok: true });
      } catch (err) {
        ack?.({ ok: false, error: err instanceof Error ? err.message : 'Failed to change role.' });
      }
    });

    socket.on('room:rename', async (rawPayload: unknown, ack?: (resp: unknown) => void) => {
      try {
        const ctx = await getAuthorizedRoomContext(socket);
        if (!ctx) return ack?.({ ok: false, error: 'Not in a room.' });

        if (
          !canRenameRoom({
            actorUserId: user.id,
            actorGlobalRole: user.role,
            roomHostUserId: ctx.room.hostUserId,
          })
        ) {
          return ack?.({ ok: false, error: 'Only the room creator or an administrator can rename this room.' });
        }

        const parsed = renameRoomSchema.safeParse(rawPayload);
        if (!parsed.success) {
          return ack?.({ ok: false, error: 'Enter a room name (2–60 characters).' });
        }

        const check = validateRoomName(parsed.data.name);
        if (!check.ok) {
          return ack?.({ ok: false, error: check.error });
        }

        const updatedName = await roomManager.renameRoom(ctx.room, check.name);
        broadcastRoomRenamed(ctx.room);
        broadcastOnlineDirectory();
        broadcastRoomToast(ctx.room.code, `Room renamed to "${updatedName}".`, 'info');
        ack?.({ ok: true, name: updatedName });
      } catch (err) {
        ack?.({ ok: false, error: err instanceof Error ? err.message : 'Failed to rename room.' });
      }
    });

    socket.on('member:kick', async (rawPayload: unknown, ack?: (resp: unknown) => void) => {
      try {
        const ctx = await getAuthorizedRoomContext(socket);
        if (!ctx) return ack?.({ ok: false, error: 'Not in a room.' });

        const parsed = kickSchema.safeParse(rawPayload);
        if (!parsed.success) return ack?.({ ok: false, error: 'Invalid kick request.' });

        const target = ctx.room.members.get(parsed.data.targetUserId);
        if (!target) return ack?.({ ok: false, error: 'Member not found.' });

        const check = canKickMember({
          actorRoomRole: ctx.roomRole,
          actorGlobalRole: user.role,
          actorUserId: user.id,
          targetUserId: target.userId,
          targetCurrentRole: target.role,
        });
        if (!check.allowed) {
          return ack?.({ ok: false, error: check.reason });
        }

        const kickedSocketIds = await roomManager.kickMember(ctx.room, target.userId);
        const notifiedSocketIds = new Set<string>();
        for (const sid of kickedSocketIds) {
          notifiedSocketIds.add(sid);
          const targetSocket = io.sockets.sockets.get(sid);
          if (targetSocket) {
            targetSocket.leave(getRoomChannel(ctx.room.code));
            (targetSocket.data as SocketData).roomCode = null;
            targetSocket.emit('room:kicked', {
              roomCode: ctx.room.code,
              roomName: ctx.room.name,
              reason: 'You were removed from the room by the host.',
            });
          }
        }
        // Also notify any other active tabs of the kicked user (e.g. sitting in Lobby)
        for (const sid of roomManager.getSocketIdsForUser(target.userId)) {
          if (notifiedSocketIds.has(sid)) continue;
          io.to(sid).emit('room:kicked', {
            roomCode: ctx.room.code,
            roomName: ctx.room.name,
            reason: 'You were removed from the room by the host.',
          });
        }
        broadcastRoomListeners(ctx.room);
        scheduleRoomAutoPauseCheck(ctx.room, { immediateIfEmpty: true });
        broadcastOnlineDirectory();
        broadcastRoomsUpdated([target.userId]);
        broadcastRoomToast(ctx.room.code, `${target.username} was removed from the room.`, 'warning');
        ack?.({ ok: true });
      } catch (err) {
        ack?.({ ok: false, error: err instanceof Error ? err.message : 'Failed to kick member.' });
      }
    });

    socket.on('chat:send', async (rawPayload: unknown, ack?: (resp: unknown) => void) => {
      try {
        const ctx = await getAuthorizedRoomContext(socket);
        if (!ctx) return ack?.({ ok: false, error: 'Not in a room.' });

        const now = Date.now();
        if (now - socket.data.lastChatAt < 400) {
          return ack?.({ ok: false, error: 'You are sending messages too quickly.' });
        }

        const parsed = chatSchema.safeParse(rawPayload);
        if (!parsed.success) {
          return ack?.({ ok: false, error: 'Message must be 1–500 characters or include a tagged verse.' });
        }

        socket.data.lastChatAt = now;
        const msg = await roomManager.addChatMessage(
          ctx.room,
          socket.data.user,
          parsed.data.body,
          parsed.data.clientMessageId,
          parsed.data.replyToId,
          parsed.data.lyricTag ?? null
        );
        if (msg) {
          io.to(getRoomChannel(ctx.room.code)).emit('chat:message', msg);
        }
        ack?.({ ok: true });
      } catch (err) {
        ack?.({ ok: false, error: err instanceof Error ? err.message : 'Failed to send message.' });
      }
    });

    socket.on('chat:edit', async (rawPayload: unknown, ack?: (resp: unknown) => void) => {
      try {
        const ctx = await getAuthorizedRoomContext(socket);
        if (!ctx) return ack?.({ ok: false, error: 'Not in a room.' });

        const parsed = chatEditSchema.safeParse(rawPayload);
        if (!parsed.success) {
          return ack?.({ ok: false, error: 'Invalid edit request.' });
        }

        const updated = await roomManager.editChatMessage(
          ctx.room,
          socket.data.user,
          parsed.data.messageId,
          parsed.data.body
        );
        io.to(getRoomChannel(ctx.room.code)).emit('chat:message_edited', { message: updated });
        ack?.({ ok: true, message: updated });
      } catch (err) {
        ack?.({
          ok: false,
          error: err instanceof Error ? err.message : 'Failed to edit message.',
        });
      }
    });

    socket.on('chat:delete', async (rawPayload: unknown, ack?: (resp: unknown) => void) => {
      try {
        const ctx = await getAuthorizedRoomContext(socket);
        if (!ctx) return ack?.({ ok: false, error: 'Not in a room.' });

        const parsed = chatDeleteSchema.safeParse(rawPayload);
        if (!parsed.success) {
          return ack?.({ ok: false, error: 'Invalid delete request.' });
        }

        const deletedId = await roomManager.deleteChatMessage(
          ctx.room,
          socket.data.user,
          ctx.roomRole,
          parsed.data.messageId
        );
        io.to(getRoomChannel(ctx.room.code)).emit('chat:message_deleted', {
          messageId: deletedId,
        });
        ack?.({ ok: true, messageId: deletedId });
      } catch (err) {
        ack?.({
          ok: false,
          error: err instanceof Error ? err.message : 'Failed to delete message.',
        });
      }
    });

    socket.on('reaction:send', async (rawPayload: unknown, ack?: (resp: unknown) => void) => {
      try {
        const ctx = await getAuthorizedRoomContext(socket);
        if (!ctx) {
          ack?.({ ok: false, error: 'Not connected to a room.' });
          return;
        }

        const now = Date.now();
        if (now - socket.data.lastReactionAt < 180) {
          ack?.({ ok: true, throttled: true });
          return;
        }

        const parsed = reactionSchema.safeParse(rawPayload);
        if (!parsed.success) {
          ack?.({ ok: false, error: 'Invalid reaction.' });
          return;
        }

        const emoji = normalizeReactionEmoji(parsed.data.emoji);
        if (!emoji) {
          ack?.({ ok: false, error: 'Unsupported reaction emoji.' });
          return;
        }

        socket.data.lastReactionAt = now;
        const event: ReactionEvent = {
          id: crypto.randomUUID(),
          emoji,
          username: socket.data.user.username,
          timestamp: now,
        };
        io.to(getRoomChannel(ctx.room.code)).emit('reaction:burst', event);
        ack?.({ ok: true });
      } catch {
        ack?.({ ok: false, error: 'Could not send reaction.' });
      }
    });

    socket.on('disconnect', async () => {
      const { leftRoomCode } = roomManager.unregisterSocket(socket.id);
      if (leftRoomCode) {
        const room = await roomManager.getOrLoadRoom(leftRoomCode);
        if (room) {
          broadcastRoomListeners(room);
          scheduleRoomAutoPauseCheck(room, { immediateIfEmpty: false });
        }
      }
      broadcastOnlineDirectory();
    });
  });

  return io;
}

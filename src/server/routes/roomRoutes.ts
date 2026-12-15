import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, type AuthedRequest } from '../auth';
import { config } from '../config';
import { logger } from '../logger';
import { canAddTracksToRoom, canInviteToRoom, canManageRoom, canRenameRoom } from '../permissions';
import { validateRoomName } from '../../shared/validation';
import { resolveBatchTrackLines, resolveMusicInput } from '../providers';
import { sanitizeThumbnailUrl } from '../providers/youtubeSearchParsers';
import type { ResolvedTrackMetadata } from '../providers/types';
import { roomManager } from '../roomManager';
import {
  broadcastOnlineDirectory,
  broadcastRoomPlayback,
  broadcastRoomRenamed,
  broadcastRoomsUpdated,
  broadcastRoomToast,
  emitImportProgressToUser,
  emitRoomInviteRevokedToUser,
  emitRoomInviteToUser,
  ensureAutoplayQueueFilled,
} from '../socket';

const router = Router();
router.use(requireAuth);

const createRoomSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Room name must be at least 2 characters.')
    .max(60, 'Room name must be 60 characters or fewer.'),
  password: z.string().max(64).optional(),
  controlMode: z.enum(['everyone', 'dj_only']).default('everyone'),
});

const resolvedYouTubeTrackSchema = z.object({
  youtubeId: z.string().regex(/^[a-zA-Z0-9_-]{11}$/, 'Invalid YouTube video ID.'),
  title: z.string().trim().min(1).max(200),
  artist: z.string().trim().min(1).max(120).default('YouTube'),
  durationSec: z.number().int().min(0).max(86_400).default(0),
  thumbnailUrl: z.string().max(500).optional(),
});

const addTracksSchema = z
  .object({
    input: z.string().trim().min(1, 'Paste a link or enter a song name.').max(2048).optional(),
    resolvedTrack: resolvedYouTubeTrackSchema.optional(),
    playNow: z.boolean().optional(),
    importId: z.string().max(80).optional(),
  })
  .refine((data) => Boolean(data.input || data.resolvedTrack), {
    message: 'Paste a link or select a song.',
  });

const batchTracksSchema = z.object({
  lines: z.string().trim().min(2, 'Paste at least one song name.').max(20_000),
  importId: z.string().max(80).optional(),
});

router.get('/', async (req: AuthedRequest, res) => {
  try {
    const rooms = await roomManager.listRooms(req.user);
    res.json({ rooms });
  } catch (err) {
    logger.error('list_rooms_error', {
      message: err instanceof Error ? err.message : String(err),
    });
    res.status(500).json({ error: 'Failed to list rooms.' });
  }
});

router.post('/', async (req: AuthedRequest, res) => {
  try {
    const parsed = createRoomSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid room settings.' });
      return;
    }

    const room = await roomManager.createRoom({
      name: parsed.data.name,
      controlMode: parsed.data.controlMode,
      host: req.user!,
    });

    logger.info('room_created', {
      roomCode: room.code,
      host: req.user!.username,
    });

    broadcastRoomsUpdated();

    res.status(201).json({
      room: {
        id: room.id,
        code: room.code,
        name: room.name,
        hasPassword: false,
        controlMode: room.controlMode,
      },
    });
  } catch (err) {
    logger.error('create_room_error', {
      message: err instanceof Error ? err.message : String(err),
    });
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Failed to create room.',
    });
  }
});

router.patch('/:code', async (req: AuthedRequest, res) => {
  try {
    const room = await roomManager.getOrLoadRoom(req.params.code);
    if (!room) {
      res.status(404).json({ error: 'Room not found.' });
      return;
    }

    if (
      !canRenameRoom({
        actorUserId: req.user!.id,
        actorGlobalRole: req.user!.role,
        roomHostUserId: room.hostUserId,
      })
    ) {
      res.status(403).json({ error: 'Only the room creator or an administrator can rename this room.' });
      return;
    }

    const rawName = typeof req.body?.name === 'string' ? req.body.name : '';
    const validation = validateRoomName(rawName);
    if (!validation.ok) {
      res.status(400).json({ error: validation.error });
      return;
    }

    const updatedName = await roomManager.renameRoom(room, validation.name);
    broadcastRoomRenamed(room);
    broadcastOnlineDirectory();
    broadcastRoomToast(room.code, `Room renamed to "${updatedName}".`, 'info');

    res.json({
      ok: true,
      room: {
        code: room.code,
        name: updatedName,
      },
    });
  } catch (err) {
    logger.error('rename_room_error', {
      roomCode: req.params.code,
      message: err instanceof Error ? err.message : String(err),
    });
    res.status(500).json({ error: 'Failed to rename room.' });
  }
});

router.delete('/:code', async (req: AuthedRequest, res) => {
  try {
    const room = await roomManager.getOrLoadRoom(req.params.code);
    if (!room) {
      res.status(404).json({ error: 'Room not found.' });
      return;
    }

    const member = room.members.get(req.user!.id);
    const roomRole = req.user!.id === room.hostUserId ? 'host' : member?.role || 'listener';
    if (!canManageRoom({ globalRole: req.user!.role, roomRole, controlMode: room.controlMode })) {
      res.status(403).json({ error: 'Only the host or an administrator can delete this room.' });
      return;
    }

    await roomManager.deleteRoom(room.code);
    broadcastRoomToast(room.code, 'Room was closed by the host.', 'info');
    broadcastOnlineDirectory();
    broadcastRoomsUpdated();
    res.json({ ok: true });
  } catch (err) {
    logger.error('delete_room_error', {
      message: err instanceof Error ? err.message : String(err),
    });
    res.status(500).json({ error: 'Failed to delete room.' });
  }
});

router.post('/:code/tracks', async (req: AuthedRequest, res) => {
  try {
    const room = await roomManager.getOrLoadRoom(req.params.code);
    if (!room) {
      res.status(404).json({ error: 'Room not found.' });
      return;
    }

    const member = room.members.get(req.user!.id);
    const isCurrentMember = Boolean(
      member && !member.kicked && (room.onlineSockets.get(req.user!.id)?.size ?? 0) > 0
    );
    const queuePerm = canAddTracksToRoom({
      actorUserId: req.user!.id,
      actorGlobalRole: req.user!.role,
      roomHostUserId: room.hostUserId,
      roomHasPassword: false,
      roomControlMode: room.controlMode,
      memberRole: member?.role ?? null,
      memberKicked: Boolean(member?.kicked),
      isCurrentMember,
      hasValidInvite: roomManager.hasValidInvite(room, req.user!.id),
    });

    if (!queuePerm.allowed) {
      res.status(403).json({
        error: queuePerm.reason || 'You do not have permission to add tracks to this room.',
      });
      return;
    }

    const parsed = addTracksSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid track input.' });
      return;
    }

    const playNow = Boolean(parsed.data.playNow);
    if (playNow && !queuePerm.canPlayNow) {
      res.status(403).json({
        error: 'Join the room (or be a DJ/host) to switch live playback immediately.',
      });
      return;
    }

    const importId = parsed.data.importId || crypto.randomUUID();
    let tracksToAdd: ResolvedTrackMetadata[] = [];
    let playlistTitle: string | undefined;
    let truncated = false;
    let failedCount = 0;

    if (parsed.data.resolvedTrack) {
      const rt = parsed.data.resolvedTrack;
      tracksToAdd = [
        {
          youtubeId: rt.youtubeId,
          title: rt.title,
          artist: rt.artist,
          durationSec: rt.durationSec,
          thumbnailUrl: sanitizeThumbnailUrl(rt.thumbnailUrl, rt.youtubeId),
          source: 'youtube',
          sourceUrl: `https://www.youtube.com/watch?v=${rt.youtubeId}`,
        },
      ];
    } else {
      const result = await resolveMusicInput(parsed.data.input!, {
        maxItems: config.maxPlaylistImport,
        onProgress: (p) => {
          emitImportProgressToUser(req.user!.id, {
            importId,
            roomCode: room.code,
            ...p,
          });
        },
      });

      if (result.tracks.length === 0) {
        emitImportProgressToUser(req.user!.id, {
          importId,
          roomCode: room.code,
          stage: 'error',
          processed: 0,
          total: 0,
          added: 0,
          failed: result.failedCount || 0,
          message: result.warning || 'No tracks found.',
        });
        res.status(422).json({
          error: result.warning || 'Could not resolve any tracks from that link.',
          fallbackPasteSupported: Boolean(result.fallbackPasteSupported),
        });
        return;
      }

      tracksToAdd = result.tracks;
      playlistTitle = result.playlistTitle;
      truncated = Boolean(result.truncated);
      failedCount = result.failedCount || 0;
    }

    const added = await roomManager.enqueueTracks(room, tracksToAdd, req.user!, { playNow });
    broadcastRoomPlayback(room);
    if (room.autoplay.enabled) {
      void ensureAutoplayQueueFilled(room);
    }

    emitImportProgressToUser(req.user!.id, {
      importId,
      roomCode: room.code,
      stage: 'done',
      processed: tracksToAdd.length,
      total: tracksToAdd.length,
      added: added.length,
      failed: failedCount,
      message: playNow
        ? `Now playing "${added[0]?.title || 'track'}".`
        : `Added ${added.length} track${added.length === 1 ? '' : 's'} to queue.`,
    });

    if (added.length > 1) {
      broadcastRoomToast(
        room.code,
        `${req.user!.username} imported ${added.length} tracks${
          playlistTitle ? ` from "${playlistTitle}"` : ''
        }.`,
        'info'
      );
    } else if (!isCurrentMember && added.length === 1) {
      broadcastRoomToast(
        room.code,
        `${req.user!.username} added "${added[0].title}" to the queue.`,
        'info'
      );
    }

    res.status(201).json({
      roomCode: room.code,
      roomName: room.name,
      addedCount: added.length,
      tracks: added,
      playedNow: playNow,
      playlistTitle,
      truncated,
      failedCount,
      maxPlaylistImport: config.maxPlaylistImport,
    });
  } catch (err) {
    logger.error('add_tracks_error', {
      roomCode: req.params.code,
      message: err instanceof Error ? err.message : String(err),
    });
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Failed to add track.',
    });
  }
});

router.post('/:code/batch-tracks', async (req: AuthedRequest, res) => {
  try {
    const room = await roomManager.getOrLoadRoom(req.params.code);
    if (!room) {
      res.status(404).json({ error: 'Room not found.' });
      return;
    }

    const member = room.members.get(req.user!.id);
    const isCurrentMember = Boolean(
      member && !member.kicked && (room.onlineSockets.get(req.user!.id)?.size ?? 0) > 0
    );
    const queuePerm = canAddTracksToRoom({
      actorUserId: req.user!.id,
      actorGlobalRole: req.user!.role,
      roomHostUserId: room.hostUserId,
      roomHasPassword: false,
      roomControlMode: room.controlMode,
      memberRole: member?.role ?? null,
      memberKicked: Boolean(member?.kicked),
      isCurrentMember,
      hasValidInvite: roomManager.hasValidInvite(room, req.user!.id),
    });
    if (!queuePerm.allowed) {
      res.status(403).json({
        error: queuePerm.reason || 'You do not have permission to add tracks to this room.',
      });
      return;
    }

    const parsed = batchTracksSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid track list.' });
      return;
    }

    const importId = parsed.data.importId || crypto.randomUUID();
    const result = await resolveBatchTrackLines(parsed.data.lines, {
      maxItems: config.maxPlaylistImport,
      onProgress: (p) => {
        emitImportProgressToUser(req.user!.id, {
          importId,
          roomCode: room.code,
          ...p,
        });
      },
    });

    if (result.tracks.length === 0) {
      res.status(422).json({ error: 'Could not match any of those songs on YouTube.' });
      return;
    }

    const added = await roomManager.enqueueTracks(room, result.tracks, req.user!);
    broadcastRoomPlayback(room);
    if (room.autoplay.enabled) {
      void ensureAutoplayQueueFilled(room);
    }

    emitImportProgressToUser(req.user!.id, {
      importId,
      roomCode: room.code,
      stage: 'done',
      processed: result.tracks.length + (result.failedCount || 0),
      total: result.tracks.length + (result.failedCount || 0),
      added: added.length,
      failed: result.failedCount || 0,
      message: `Matched and added ${added.length} tracks.`,
    });

    if (!isCurrentMember && added.length > 0) {
      broadcastRoomToast(
        room.code,
        `${req.user!.username} added ${added.length} track${added.length === 1 ? '' : 's'} to the queue.`,
        'info'
      );
    }

    res.status(201).json({
      roomCode: room.code,
      roomName: room.name,
      addedCount: added.length,
      failedCount: result.failedCount || 0,
      tracks: added,
    });
  } catch (err) {
    logger.error('batch_tracks_error', {
      roomCode: req.params.code,
      message: err instanceof Error ? err.message : String(err),
    });
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Failed to match track list.',
    });
  }
});

const createInviteSchema = z.object({
  targetUserId: z.number().int().positive(),
});

router.get('/:code/invitable-users', async (req: AuthedRequest, res) => {
  try {
    const room = await roomManager.getOrLoadRoom(req.params.code);
    if (!room) {
      res.status(404).json({ error: 'Room not found.' });
      return;
    }

    if (
      !canInviteToRoom({
        actorUserId: req.user!.id,
        actorGlobalRole: req.user!.role,
        roomHostUserId: room.hostUserId,
      })
    ) {
      res.status(403).json({ error: 'Only the room creator or an administrator can invite users to this room.' });
      return;
    }

    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const users = await roomManager.listInvitableUsers(room, req.user!.id, q);
    res.json({ users });
  } catch (err) {
    logger.error('invitable_users_error', {
      roomCode: req.params.code,
      message: err instanceof Error ? err.message : String(err),
    });
    res.status(500).json({ error: 'Failed to search users.' });
  }
});

router.post('/:code/invites', async (req: AuthedRequest, res) => {
  try {
    const room = await roomManager.getOrLoadRoom(req.params.code);
    if (!room) {
      res.status(404).json({ error: 'Room not found.' });
      return;
    }

    if (
      !canInviteToRoom({
        actorUserId: req.user!.id,
        actorGlobalRole: req.user!.role,
        roomHostUserId: room.hostUserId,
      })
    ) {
      res.status(403).json({ error: 'Only the room creator or an administrator can invite users to this room.' });
      return;
    }

    const parsed = createInviteSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Choose a valid user to invite.' });
      return;
    }

    const { invite, targetUsername } = await roomManager.createRoomInvite(
      room,
      req.user!,
      parsed.data.targetUserId
    );
    emitRoomInviteToUser(parsed.data.targetUserId, invite);
    broadcastRoomsUpdated([parsed.data.targetUserId]);

    logger.info('room_invite_sent', {
      roomCode: room.code,
      inviter: req.user!.username,
      invitee: targetUsername,
    });

    res.status(201).json({ ok: true, invite, targetUsername });
  } catch (err) {
    logger.warn('create_invite_error', {
      roomCode: req.params.code,
      message: err instanceof Error ? err.message : String(err),
    });
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Could not send invitation.',
    });
  }
});

router.delete('/:code/invites/:userId', async (req: AuthedRequest, res) => {
  try {
    const room = await roomManager.getOrLoadRoom(req.params.code);
    if (!room) {
      res.status(404).json({ error: 'Room not found.' });
      return;
    }

    if (
      !canInviteToRoom({
        actorUserId: req.user!.id,
        actorGlobalRole: req.user!.role,
        roomHostUserId: room.hostUserId,
      })
    ) {
      res.status(403).json({ error: 'Only the room creator or an administrator can revoke invitations.' });
      return;
    }

    const targetUserId = Number.parseInt(req.params.userId, 10);
    if (!Number.isFinite(targetUserId) || targetUserId <= 0) {
      res.status(400).json({ error: 'Invalid user ID.' });
      return;
    }

    const revoked = await roomManager.revokeRoomInvite(room, targetUserId);
    if (revoked) {
      emitRoomInviteRevokedToUser(targetUserId, room.code);
      broadcastRoomsUpdated([targetUserId]);
    }
    res.json({ ok: true, revoked });
  } catch (err) {
    logger.warn('revoke_invite_error', {
      roomCode: req.params.code,
      message: err instanceof Error ? err.message : String(err),
    });
    res.status(500).json({ error: 'Could not revoke invitation.' });
  }
});

const chatHistoryQuerySchema = z.object({
  beforeCreatedAt: z
    .string()
    .trim()
    .max(64)
    .refine((val) => Number.isFinite(Date.parse(val)), 'Invalid timestamp cursor.')
    .optional(),
  beforeId: z.string().trim().min(1).max(80).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

router.get('/:code/chat', async (req: AuthedRequest, res) => {
  try {
    const room = await roomManager.getOrLoadRoom(req.params.code);
    if (!room) {
      res.status(404).json({ error: 'Room not found.' });
      return;
    }

    const member = room.members.get(req.user!.id);
    const isAllowed =
      req.user!.role === 'admin' ||
      req.user!.id === room.hostUserId ||
      Boolean(member && !member.kicked);
    if (!isAllowed) {
      res.status(403).json({ error: 'Join the room to view chat history.' });
      return;
    }

    const parsed = chatHistoryQuerySchema.safeParse({
      beforeCreatedAt:
        typeof req.query.beforeCreatedAt === 'string' && req.query.beforeCreatedAt.trim()
          ? req.query.beforeCreatedAt
          : undefined,
      beforeId:
        typeof req.query.beforeId === 'string' && req.query.beforeId.trim()
          ? req.query.beforeId
          : undefined,
      limit: req.query.limit !== undefined ? req.query.limit : undefined,
    });
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid chat query.' });
      return;
    }

    const page = await roomManager.getChatHistoryPage(room, parsed.data);
    res.json(page);
  } catch (err) {
    logger.error('get_chat_history_error', {
      roomCode: req.params.code,
      message: err instanceof Error ? err.message : String(err),
    });
    res.status(500).json({ error: 'Failed to load earlier chat messages.' });
  }
});

export default router;

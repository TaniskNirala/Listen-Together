import crypto from 'node:crypto';
import fs from 'node:fs';
import { Router, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { requireAuth, type AuthedRequest } from '../auth';
import { config } from '../config';
import { logger } from '../logger';
import { canAddTracksToRoom } from '../permissions';
import type { ResolvedTrackMetadata } from '../providers/types';
import { roomManager } from '../roomManager';
import {
  broadcastRoomPlayback,
  broadcastRoomToast,
  ensureAutoplayQueueFilled,
} from '../socket';
import {
  getExternalMediaCacheStatus,
  streamExternalMediaThroughCache,
  warmExternalMediaUrl,
} from '../externalMediaCache';
import {
  convertToBrowserPlayableMp4,
  needsBrowserTranscode,
  probeLocalFileWithFfprobe,
} from '../mediaRemux';
import { streamH264CompatibilityVideo } from '../h264CompatStream';
import { telegramChannelService } from '../telegramChannelService';
import { TelegramTransferCancelledError } from '../../shared/telegramTransfer';
import { isAllowedExternalProxyUrl } from '../../shared/externalMediaProxy';
import { isUploadedMediaId, LOCAL_FILE_MEDIA_ID_PREFIX } from '../../shared/directMedia';
import {
  parseHttpByteRange,
  resolveUploadedMediaDescriptor,
  sanitizeDownloadFilename,
  validateMediaMagicBytes,
} from '../../shared/uploadedMedia';
import {
  createUploadedMediaRecord,
  deleteUploadedMedia,
  enforceUploadStorageQuota,
  generateUploadedMediaId,
  getUploadedMediaById,
  listRoomUploadedMedia,
  resolveConfinedMediaPath,
} from '../uploadedMediaStore';

const router = Router();
router.use(requireAuth);

const uploadRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 25,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many uploads right now. Please wait a few minutes and try again.' },
});

const streamRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many media stream requests. Please try again shortly.' },
});

const localSyncSchema = z.object({
  filename: z.string().trim().min(1).max(200),
  title: z.string().trim().max(160).optional(),
  sizeBytes: z.coerce.number().int().min(1).max(50 * 1024 * 1024 * 1024),
  durationSec: z.coerce.number().min(0).max(86_400).optional().default(0),
  playNow: z.boolean().optional().default(false),
});

function buildUploadedTrackMetadata(record: {
  id: string;
  title: string;
  mediaKind: 'video' | 'audio';
  durationSec: number;
  sizeBytes: number;
  originalFilename: string;
  sourceUrl: string;
}): ResolvedTrackMetadata {
  return {
    youtubeId: record.id,
    title: record.title,
    artist: 'Room upload',
    durationSec: record.durationSec,
    thumbnailUrl: '',
    source: 'direct',
    sourceUrl: record.sourceUrl,
    mediaKind: record.mediaKind,
    fileSizeBytes: record.sizeBytes,
    originalFilename: record.originalFilename,
  };
}

/**
 * Lists videos/audio previously uploaded to a room so listeners can re-queue them without re-uploading.
 */
router.get('/rooms/:code', async (req: AuthedRequest, res) => {
  try {
    const room = await roomManager.getOrLoadRoom(req.params.code);
    if (!room) {
      res.status(404).json({ error: 'Room not found.' });
      return;
    }

    const member = room.members.get(req.user!.id);
    const isHostOrAdmin = req.user!.role === 'admin' || req.user!.id === room.hostUserId;
    if (
      !isHostOrAdmin &&
      (!member || member.kicked) &&
      !roomManager.hasValidInvite(room, req.user!.id)
    ) {
      res.status(403).json({ error: 'This room is invite-only.' });
      return;
    }

    const uploads = await listRoomUploadedMedia(room.code);
    res.json({
      uploads,
      maxUploadBytes: config.maxUploadBytes,
    });
  } catch (err) {
    logger.error('list_uploaded_media_error', {
      roomCode: req.params.code,
      message: err instanceof Error ? err.message : String(err),
    });
    res.status(500).json({ error: 'Could not load uploaded files for this room.' });
  }
});

/**
 * Streams a downloaded video or audio file directly to disk without buffering in RAM,
 * validates magic bytes & size limits, and enqueues it into the room for buffer-free synced playback.
 */
router.post('/rooms/:code/upload', uploadRateLimiter, async (req: AuthedRequest, res) => {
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

  const rawPlayNow = typeof req.query.playNow === 'string' ? req.query.playNow : '';
  const playNow = rawPlayNow === '1' || rawPlayNow === 'true';
  if (playNow && !queuePerm.canPlayNow) {
    res.status(403).json({
      error: 'Join the room (or be a DJ/host) to switch live playback immediately.',
    });
    return;
  }

  const rawFilename = typeof req.query.filename === 'string' ? req.query.filename : '';
  const rawTitle = typeof req.query.title === 'string' ? req.query.title : '';
  const rawDuration = typeof req.query.durationSec === 'string' ? Number(req.query.durationSec) : 0;
  const durationSec =
    Number.isFinite(rawDuration) && rawDuration >= 0 && rawDuration <= 86_400
      ? Math.round(rawDuration)
      : 0;

  const descriptor = resolveUploadedMediaDescriptor(rawFilename, rawTitle);
  if (!descriptor) {
    res.status(400).json({
      error:
        'Unsupported file type. Upload an MP4, WebM, MOV, M4V, OGV, MP3, M4A, WAV, OGG, FLAC, or AAC file.',
    });
    return;
  }

  const declaredLength = Number(req.headers['content-length']);
  if (Number.isFinite(declaredLength) && declaredLength > config.maxUploadBytes) {
    const maxMb = Math.round(config.maxUploadBytes / (1024 * 1024));
    res.status(413).json({ error: `File is too large. Maximum upload size is ${maxMb} MB.` });
    return;
  }

  const mediaId = generateUploadedMediaId();
  const tempPath = resolveConfinedMediaPath(mediaId, descriptor.extension, '.part');
  const finalPath = resolveConfinedMediaPath(mediaId, descriptor.extension);
  if (!tempPath || !finalPath) {
    res.status(500).json({ error: 'Unable to allocate storage for this upload.' });
    return;
  }

  const writeStream = fs.createWriteStream(tempPath, { flags: 'wx' });
  const headerChunks: Buffer[] = [];
  let headerBytesCollected = 0;
  let magicValidated = false;
  let totalBytes = 0;
  let abortedOrFailed = false;

  const failAndCleanup = (status: number, message: string) => {
    if (abortedOrFailed) return;
    abortedOrFailed = true;
    req.pause();
    writeStream.destroy();
    void fs.promises.unlink(tempPath).catch(() => {});
    if (!res.headersSent) {
      res.status(status).json({ error: message });
    }
  };

  req.on('aborted', () => {
    abortedOrFailed = true;
    writeStream.destroy();
    void fs.promises.unlink(tempPath).catch(() => {});
  });

  writeStream.on('error', (err) => {
    logger.error('uploaded_media_write_error', { mediaId, message: err.message });
    failAndCleanup(500, 'Could not save uploaded file on the server.');
  });

  req.on('data', (chunk: Buffer) => {
    if (abortedOrFailed) return;

    totalBytes += chunk.length;
    if (totalBytes > config.maxUploadBytes) {
      const maxMb = Math.round(config.maxUploadBytes / (1024 * 1024));
      failAndCleanup(413, `File is too large. Maximum upload size is ${maxMb} MB.`);
      return;
    }

    if (!magicValidated && headerBytesCollected < 32) {
      const needed = 32 - headerBytesCollected;
      const slice = chunk.length > needed ? chunk.subarray(0, needed) : chunk;
      headerChunks.push(Buffer.from(slice));
      headerBytesCollected += slice.length;
      if (headerBytesCollected >= 12) {
        const headerBuf = Buffer.concat(headerChunks);
        if (!validateMediaMagicBytes(headerBuf, descriptor.extension)) {
          failAndCleanup(
            415,
            'This file does not appear to be a valid video or audio media file.'
          );
          return;
        }
        magicValidated = true;
      }
    }

    if (!writeStream.write(chunk)) {
      req.pause();
      writeStream.once('drain', () => {
        if (!abortedOrFailed) req.resume();
      });
    }
  });

  req.on('error', (err) => {
    logger.warn('uploaded_media_req_error', { mediaId, message: err.message });
    failAndCleanup(400, 'Upload connection was interrupted.');
  });

  req.on('end', () => {
    if (abortedOrFailed) return;
    if (totalBytes === 0) {
      failAndCleanup(400, 'Uploaded file is empty.');
      return;
    }
    if (!magicValidated) {
      const headerBuf = Buffer.concat(headerChunks);
      if (!validateMediaMagicBytes(headerBuf, descriptor.extension)) {
        failAndCleanup(415, 'This file does not appear to be a valid video or audio media file.');
        return;
      }
      magicValidated = true;
    }
    writeStream.end();
  });

  writeStream.on('finish', async () => {
    if (abortedOrFailed) return;
    let storedFinalPath = finalPath;
    let storedExt = descriptor.extension;
    let storedMime = descriptor.mimeType;
    let storedSize = totalBytes;
    let storedDuration = durationSec;

    try {
      await fs.promises.rename(tempPath, finalPath);

      // Automatically remux/transcode MKV (e.g. x265 HEVC / DDP 5.1) into browser-playable faststart MP4
      if (descriptor.extension === 'mkv') {
        const probe = await probeLocalFileWithFfprobe(finalPath);
        const decision = needsBrowserTranscode(probe, descriptor.extension);
        const mp4Path = resolveConfinedMediaPath(mediaId, 'mp4');
        if (decision.needsRemux && mp4Path) {
          await convertToBrowserPlayableMp4(finalPath, mp4Path, {
            probe,
            needsVideoTranscode: decision.needsVideoTranscode,
            needsAudioTranscode: decision.needsAudioTranscode,
            videoTag: decision.videoTag,
          });
          await fs.promises.unlink(finalPath).catch(() => {});
          const mp4Stat = await fs.promises.stat(mp4Path);
          storedFinalPath = mp4Path;
          storedExt = 'mp4';
          storedMime = 'video/mp4';
          storedSize = mp4Stat.size;
          storedDuration = probe?.durationSec || durationSec;
        }
      }

      const record = await createUploadedMediaRecord({
        id: mediaId,
        roomCode: room.code,
        originalFilename:
          storedExt === 'mp4' && descriptor.extension === 'mkv'
            ? `${descriptor.suggestedTitle}.mp4`
            : descriptor.sanitizedFilename,
        title: descriptor.suggestedTitle,
        extension: storedExt,
        mimeType: storedMime,
        mediaKind: descriptor.mediaKind,
        sizeBytes: storedSize,
        durationSec: storedDuration,
        uploadedByUserId: req.user!.id,
        uploadedByUsername: req.user!.username,
      });

      const protectedIds = roomManager.getActiveMediaIds();
      protectedIds.add(record.id);
      void enforceUploadStorageQuota(protectedIds);

      const trackMeta = buildUploadedTrackMetadata(record);
      const added = await roomManager.enqueueTracks(room, [trackMeta], req.user!, { playNow });
      broadcastRoomPlayback(room);
      if (room.autoplay.enabled) {
        void ensureAutoplayQueueFilled(room);
      }

      broadcastRoomToast(
        room.code,
        `${req.user!.username} uploaded "${record.title}" for buffer-free playback.`,
        'info'
      );

      logger.info('uploaded_media_saved', {
        mediaId: record.id,
        roomCode: room.code,
        sizeBytes: totalBytes,
        extension: record.extension,
        by: req.user!.username,
      });

      res.status(201).json({
        media: record,
        track: added[0] ?? null,
        roomCode: room.code,
        roomName: room.name,
        playedNow: playNow,
      });
    } catch (err) {
      await fs.promises.unlink(tempPath).catch(() => {});
      await fs.promises.unlink(finalPath).catch(() => {});
      if (storedFinalPath !== finalPath) {
        await fs.promises.unlink(storedFinalPath).catch(() => {});
      }
      logger.error('uploaded_media_finalize_error', {
        mediaId,
        message: err instanceof Error ? err.message : String(err),
      });
      if (!res.headersSent) {
        res.status(500).json({ error: 'Could not finalize uploaded media.' });
      }
    }
  });
});

/**
 * Same-origin 8-connection accelerated streaming relay + shared disk cache for external direct links
 * (e.g. febspot.com .mp4). Bypasses single-connection ISP/CDN throttling and unlocks browser Pre-buffer.
 */
router.get('/external/status', streamRateLimiter, (req: AuthedRequest, res) => {
  const url = typeof req.query.url === 'string' ? req.query.url.trim() : '';
  if (!url || !isAllowedExternalProxyUrl(url)) {
    res.status(400).json({ error: 'Invalid external media URL.' });
    return;
  }
  res.json(getExternalMediaCacheStatus(url));
});

router.post('/external/warm', streamRateLimiter, (req: AuthedRequest, res) => {
  const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
  if (!url || !isAllowedExternalProxyUrl(url)) {
    res.status(400).json({ error: 'Invalid external media URL.' });
    return;
  }
  warmExternalMediaUrl(url);
  res.status(202).json(getExternalMediaCacheStatus(url));
});

router.head('/external/stream', streamRateLimiter, (req: AuthedRequest, res) => {
  const url = typeof req.query.url === 'string' ? req.query.url.trim() : '';
  const asDownload = req.query.download === '1' || req.query.download === 'true';
  void streamExternalMediaThroughCache(url, req, res, { headOnly: true, asDownload });
});

router.get('/external/stream', streamRateLimiter, (req: AuthedRequest, res) => {
  const url = typeof req.query.url === 'string' ? req.query.url.trim() : '';
  const asDownload = req.query.download === '1' || req.query.download === 'true';
  void streamExternalMediaThroughCache(url, req, res, { headOnly: false, asDownload });
});

/**
 * Telegram Channel movie bridge (MTProto up to 2 GB). Lists forwarded channel videos
 * and imports any selected video into buffer-free room storage (auto-converting MKV/HEVC/DDP 5.1).
 */
router.get('/telegram/status', async (req: AuthedRequest, res) => {
  try {
    const refresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const status = await telegramChannelService.getStatus(refresh);
    res.json(status);
  } catch (err) {
    logger.error('telegram_status_error', {
      message: err instanceof Error ? err.message : String(err),
    });
    res.status(500).json({ error: 'Could not check Telegram channel status.' });
  }
});

router.post('/rooms/:code/telegram/:itemId/import', uploadRateLimiter, async (req: AuthedRequest, res) => {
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

    const playNow = Boolean(req.body?.playNow);
    if (playNow && !queuePerm.canPlayNow) {
      res.status(403).json({
        error: 'Join the room (or be a DJ/host) to switch live playback immediately.',
      });
      return;
    }

    const itemId = String(req.params.itemId || '').trim();
    if (!/^tg_[a-zA-Z0-9_-]{1,32}_\d{1,12}$/.test(itemId)) {
      res.status(400).json({ error: 'Invalid Telegram video ID.' });
      return;
    }

    const result = await telegramChannelService.startImportToRoom({
      telegramItemId: itemId,
      roomCode: room.code,
      uploadedByUserId: req.user!.id,
      uploadedByUsername: req.user!.username,
    });

    if (result.alreadyCompleted) {
      const record = result.alreadyCompleted;
      const added = await roomManager.enqueueTracks(
        room,
        [buildUploadedTrackMetadata(record)],
        req.user!,
        { playNow }
      );
      broadcastRoomPlayback(room);
      if (room.autoplay.enabled) {
        void ensureAutoplayQueueFilled(room);
      }

      broadcastRoomToast(
        room.code,
        `${req.user!.username} loaded "${record.title}" from Telegram for 0% buffer playback.`,
        'info'
      );

      res.status(201).json({
        started: false,
        media: record,
        track: added[0] ?? null,
        roomCode: room.code,
        roomName: room.name,
        playedNow: playNow,
      });
      return;
    }

    if (!result.alreadyRunning) {
      const actor = req.user!;
      const initialRoomCode = room.code;
      void result.promise
        .then(async (record) => {
          const currentRoom = (await roomManager.getOrLoadRoom(initialRoomCode)) || room;
          await roomManager.enqueueTracks(
            currentRoom,
            [buildUploadedTrackMetadata(record)],
            actor,
            { playNow }
          );
          broadcastRoomPlayback(currentRoom);
          if (currentRoom.autoplay.enabled) {
            void ensureAutoplayQueueFilled(currentRoom);
          }
          broadcastRoomToast(
            currentRoom.code,
            `${actor.username} loaded "${record.title}" from Telegram for 0% buffer playback.`,
            'info'
          );
        })
        .catch((err) => {
          if (err instanceof TelegramTransferCancelledError) {
            return;
          }
          const msg = err instanceof Error ? err.message : 'Could not import Telegram video.';
          logger.error('telegram_import_error', {
            roomCode: initialRoomCode,
            itemId,
            message: msg,
          });
          broadcastRoomToast(initialRoomCode, `Telegram load failed: ${msg}`, 'error');
        });
    }

    res.status(202).json({
      ok: true,
      started: true,
      alreadyRunning: result.alreadyRunning,
      item: result.item,
      roomCode: room.code,
      roomName: room.name,
      playedNow: playNow,
    });
  } catch (err) {
    if (err instanceof TelegramTransferCancelledError) {
      res.status(200).json({ ok: false, cancelled: true });
      return;
    }
    logger.error('telegram_import_error', {
      roomCode: req.params.code,
      itemId: req.params.itemId,
      message: err instanceof Error ? err.message : String(err),
    });
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Could not import Telegram video.',
    });
  }
});

async function ensureTelegramTransferControlAllowed(
  req: AuthedRequest,
  itemId: string
): Promise<{ allowed: true } | { allowed: false; status: number; error: string }> {
  const meta = telegramChannelService.getActiveTransferMeta(itemId);
  if (!meta) {
    return { allowed: false, status: 404, error: 'Telegram item not found.' };
  }
  if (req.user?.role === 'admin' || meta.startedByUserId === req.user?.id) {
    return { allowed: true };
  }
  if (meta.targetRoomCode) {
    const room = await roomManager.getOrLoadRoom(meta.targetRoomCode);
    if (room) {
      const member = room.members.get(req.user!.id);
      const isCurrentMember = Boolean(
        member && !member.kicked && (room.onlineSockets.get(req.user!.id)?.size ?? 0) > 0
      );
      const perm = canAddTracksToRoom({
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
      if (perm.allowed) {
        return { allowed: true };
      }
    }
  }
  return {
    allowed: false,
    status: 403,
    error: 'You do not have permission to control this Telegram download.',
  };
}

router.post('/telegram/:itemId/pause', async (req: AuthedRequest, res) => {
  const itemId = String(req.params.itemId || '').trim();
  if (!/^tg_[a-zA-Z0-9_-]{1,32}_\d{1,12}$/.test(itemId)) {
    res.status(400).json({ error: 'Invalid Telegram video ID.' });
    return;
  }
  const access = await ensureTelegramTransferControlAllowed(req, itemId);
  if (!access.allowed) {
    res.status(access.status).json({ error: access.error });
    return;
  }
  const result = telegramChannelService.pauseImport(itemId);
  if (!result.ok) {
    res.status(409).json({ error: result.error || 'Could not pause Telegram download.' });
    return;
  }
  res.json({ ok: true, item: result.item });
});

router.post('/telegram/:itemId/resume', async (req: AuthedRequest, res) => {
  const itemId = String(req.params.itemId || '').trim();
  if (!/^tg_[a-zA-Z0-9_-]{1,32}_\d{1,12}$/.test(itemId)) {
    res.status(400).json({ error: 'Invalid Telegram video ID.' });
    return;
  }
  const access = await ensureTelegramTransferControlAllowed(req, itemId);
  if (!access.allowed) {
    res.status(access.status).json({ error: access.error });
    return;
  }
  const result = telegramChannelService.resumeImport(itemId);
  if (!result.ok) {
    res.status(409).json({ error: result.error || 'Could not resume Telegram download.' });
    return;
  }
  res.json({ ok: true, item: result.item });
});

router.post('/telegram/:itemId/cancel', async (req: AuthedRequest, res) => {
  const itemId = String(req.params.itemId || '').trim();
  if (!/^tg_[a-zA-Z0-9_-]{1,32}_\d{1,12}$/.test(itemId)) {
    res.status(400).json({ error: 'Invalid Telegram video ID.' });
    return;
  }
  const access = await ensureTelegramTransferControlAllowed(req, itemId);
  if (!access.allowed) {
    res.status(access.status).json({ error: access.error });
    return;
  }
  const result = telegramChannelService.cancelImport(itemId);
  if (!result.ok) {
    res.status(409).json({ error: result.error || 'Could not cancel Telegram download.' });
    return;
  }
  res.json({ ok: true, item: result.item });
});

/**
 * Registers a zero-upload Local Movie Sync track where each friend loads their own
 * downloaded copy of the movie for 100% buffer-free synchronized playback of any file size.
 */
router.post('/rooms/:code/local-sync', async (req: AuthedRequest, res) => {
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

    const parsed = localSyncSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid local movie details.' });
      return;
    }

    const playNow = Boolean(parsed.data.playNow);
    if (playNow && !queuePerm.canPlayNow) {
      res.status(403).json({
        error: 'Join the room (or be a DJ/host) to switch live playback immediately.',
      });
      return;
    }

    const descriptor = resolveUploadedMediaDescriptor(parsed.data.filename, parsed.data.title);
    if (!descriptor) {
      res.status(400).json({
        error:
          'Unsupported file type. Select an MP4, WebM, MOV, M4V, OGV, MP3, M4A, WAV, OGG, FLAC, or AAC file.',
      });
      return;
    }

    const mediaId = `${LOCAL_FILE_MEDIA_ID_PREFIX}${crypto.randomBytes(6).toString('hex')}`;
    const trackMeta: ResolvedTrackMetadata = {
      youtubeId: mediaId,
      title: descriptor.suggestedTitle,
      artist: 'Local movie sync',
      durationSec: Math.round(parsed.data.durationSec),
      thumbnailUrl: '',
      source: 'direct',
      sourceUrl: `local-file://${mediaId}`,
      mediaKind: descriptor.mediaKind,
      fileSizeBytes: parsed.data.sizeBytes,
      originalFilename: descriptor.sanitizedFilename,
    };

    const added = await roomManager.enqueueTracks(room, [trackMeta], req.user!, { playNow });
    broadcastRoomPlayback(room);
    if (room.autoplay.enabled) {
      void ensureAutoplayQueueFilled(room);
    }

    broadcastRoomToast(
      room.code,
      `${req.user!.username} started Local Movie Sync for "${descriptor.suggestedTitle}" — pick your downloaded copy to watch buffer-free.`,
      'info'
    );

    res.status(201).json({
      mediaId,
      track: added[0] ?? null,
      roomCode: room.code,
      roomName: room.name,
      playedNow: playNow,
    });
  } catch (err) {
    logger.error('local_sync_track_error', {
      roomCode: req.params.code,
      message: err instanceof Error ? err.message : String(err),
    });
    res.status(500).json({ error: 'Could not start local movie sync.' });
  }
});

/**
 * Re-queues or plays an already uploaded file in a room without uploading it again.
 */
router.post('/rooms/:code/:mediaId/enqueue', async (req: AuthedRequest, res) => {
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

    const playNow = Boolean((req.body as { playNow?: unknown } | undefined)?.playNow);
    if (playNow && !queuePerm.canPlayNow) {
      res.status(403).json({
        error: 'Join the room (or be a DJ/host) to switch live playback immediately.',
      });
      return;
    }

    const mediaId = req.params.mediaId;
    if (!isUploadedMediaId(mediaId)) {
      res.status(400).json({ error: 'Invalid media ID.' });
      return;
    }

    const record = await getUploadedMediaById(mediaId);
    if (!record || record.roomCode !== room.code) {
      res.status(404).json({ error: 'Uploaded file not found in this room.' });
      return;
    }

    const filePath = resolveConfinedMediaPath(record.id, record.extension);
    if (!filePath || !fs.existsSync(filePath)) {
      await deleteUploadedMedia(record.id);
      res.status(410).json({ error: 'This uploaded file is no longer on the server. Please re-upload it.' });
      return;
    }

    const added = await roomManager.enqueueTracks(
      room,
      [buildUploadedTrackMetadata(record)],
      req.user!,
      { playNow }
    );
    broadcastRoomPlayback(room);
    if (room.autoplay.enabled) {
      void ensureAutoplayQueueFilled(room);
    }

    res.status(201).json({
      roomCode: room.code,
      roomName: room.name,
      track: added[0] ?? null,
      playedNow: playNow,
    });
  } catch (err) {
    logger.error('enqueue_uploaded_media_error', {
      roomCode: req.params.code,
      mediaId: req.params.mediaId,
      message: err instanceof Error ? err.message : String(err),
    });
    res.status(500).json({ error: 'Could not queue uploaded video.' });
  }
});

/**
 * Deletes an uploaded media file from disk and database (allowed for uploader, room host/DJ, or admin).
 */
router.delete('/:mediaId', async (req: AuthedRequest, res) => {
  try {
    const mediaId = req.params.mediaId;
    if (!isUploadedMediaId(mediaId)) {
      res.status(400).json({ error: 'Invalid media ID.' });
      return;
    }

    const record = await getUploadedMediaById(mediaId);
    if (!record) {
      res.status(404).json({ error: 'Uploaded file not found.' });
      return;
    }

    const room = await roomManager.getOrLoadRoom(record.roomCode);
    const member = room?.members.get(req.user!.id);
    const canDelete =
      req.user!.role === 'admin' ||
      record.uploadedByUserId === req.user!.id ||
      (room && req.user!.id === room.hostUserId) ||
      member?.role === 'host' ||
      member?.role === 'dj';

    if (!canDelete) {
      res.status(403).json({ error: 'Only the uploader, host, DJ, or admin can delete this upload.' });
      return;
    }

    await deleteUploadedMedia(mediaId);
    res.json({ ok: true });
  } catch (err) {
    logger.error('delete_uploaded_media_error', {
      mediaId: req.params.mediaId,
      message: err instanceof Error ? err.message : String(err),
    });
    res.status(500).json({ error: 'Could not delete uploaded file.' });
  }
});

async function handleStreamMedia(req: AuthedRequest, res: Response, headOnly: boolean): Promise<void> {
  const mediaId = req.params.mediaId;
  if (!isUploadedMediaId(mediaId)) {
    res.status(400).json({ error: 'Invalid media ID.' });
    return;
  }

  const record = await getUploadedMediaById(mediaId);
  if (!record) {
    res.status(404).json({ error: 'Uploaded video not found.' });
    return;
  }

  const room = await roomManager.getOrLoadRoom(record.roomCode);
  if (room) {
    const member = room.members.get(req.user!.id);
    const isHostOrAdmin = req.user!.role === 'admin' || req.user!.id === room.hostUserId;
    if (
      !isHostOrAdmin &&
      (!member || member.kicked) &&
      !roomManager.hasValidInvite(room, req.user!.id)
    ) {
      res.status(403).json({ error: 'This room is invite-only.' });
      return;
    }
  }

  const filePath = resolveConfinedMediaPath(record.id, record.extension);
  if (!filePath) {
    res.status(400).json({ error: 'Invalid media storage path.' });
    return;
  }

  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(filePath);
  } catch {
    res.status(404).json({ error: 'Uploaded media file is no longer available on the server.' });
    return;
  }

  const totalSize = stat.size;
  const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : undefined;
  const parsedRange = parseHttpByteRange(rangeHeader, totalSize);
  const asDownload = req.query.download === '1' || req.query.download === 'true';
  const safeDownloadName = sanitizeDownloadFilename(record.originalFilename, record.extension);

  res.setHeader('Content-Type', record.mimeType);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.setHeader(
    'Content-Disposition',
    asDownload ? `attachment; filename="${safeDownloadName}"` : 'inline'
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (parsedRange.kind === 'invalid') {
    res.status(416);
    res.setHeader('Content-Range', `bytes */${totalSize}`);
    res.end();
    return;
  }

  if (parsedRange.kind === 'valid') {
    res.status(206);
    res.setHeader('Content-Range', `bytes ${parsedRange.start}-${parsedRange.end}/${totalSize}`);
    res.setHeader('Content-Length', String(parsedRange.chunkSize));
    if (headOnly) {
      res.end();
      return;
    }
    res.flushHeaders();
    const stream = fs.createReadStream(filePath, {
      start: parsedRange.start,
      end: parsedRange.end,
      highWaterMark: 512 * 1024,
    });
    const cleanup = () => {
      if (!res.writableEnded) stream.destroy();
    };
    res.on('close', cleanup);
    stream.on('error', () => {
      if (!res.headersSent) res.status(500).end();
      else res.end();
    });
    stream.on('close', () => res.off('close', cleanup));
    stream.pipe(res);
    return;
  }

  res.status(200);
  res.setHeader('Content-Length', String(totalSize));
  if (headOnly) {
    res.end();
    return;
  }
  res.flushHeaders();
  const stream = fs.createReadStream(filePath, {
    highWaterMark: 512 * 1024,
  });
  const cleanup = () => {
    if (!res.writableEnded) stream.destroy();
  };
  res.on('close', cleanup);
  stream.on('error', () => {
    if (!res.headersSent) res.status(500).end();
    else res.end();
  });
  stream.on('close', () => res.off('close', cleanup));
  stream.pipe(res);
}

async function handleStreamH264Compat(
  req: AuthedRequest,
  res: Response,
  headOnly: boolean
): Promise<void> {
  const mediaId = req.params.mediaId;
  if (!isUploadedMediaId(mediaId)) {
    res.status(400).json({ error: 'Invalid media ID.' });
    return;
  }

  const record = await getUploadedMediaById(mediaId);
  if (!record) {
    res.status(404).json({ error: 'Uploaded video not found.' });
    return;
  }

  const room = await roomManager.getOrLoadRoom(record.roomCode);
  if (room) {
    const member = room.members.get(req.user!.id);
    const isHostOrAdmin = req.user!.role === 'admin' || req.user!.id === room.hostUserId;
    if (
      !isHostOrAdmin &&
      (!member || member.kicked) &&
      !roomManager.hasValidInvite(room, req.user!.id)
    ) {
      res.status(403).json({ error: 'This room is invite-only.' });
      return;
    }
  }

  const filePath = resolveConfinedMediaPath(record.id, record.extension);
  if (!filePath || !fs.existsSync(filePath)) {
    res.status(404).json({ error: 'Video file is no longer cached on the server.' });
    return;
  }

  const rawStart = typeof req.query.start === 'string' ? Number(req.query.start) : 0;
  await streamH264CompatibilityVideo({
    mediaId: record.id,
    sourcePath: filePath,
    sourceExtension: record.extension,
    rawStartSec: Number.isFinite(rawStart) && rawStart > 0 ? rawStart : 0,
    req,
    res,
    headOnly,
    downloadName: record.title || record.originalFilename,
  });
}

router.head('/:mediaId/h264', streamRateLimiter, (req: AuthedRequest, res) => {
  void handleStreamH264Compat(req, res, true);
});

router.get('/:mediaId/h264', streamRateLimiter, (req: AuthedRequest, res) => {
  void handleStreamH264Compat(req, res, false);
});

router.head('/:mediaId', streamRateLimiter, (req: AuthedRequest, res) => {
  void handleStreamMedia(req, res, true);
});

router.get('/:mediaId', streamRateLimiter, (req: AuthedRequest, res) => {
  void handleStreamMedia(req, res, false);
});

export default router;

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config';
import { db } from './db';
import { logger } from './logger';
import {
  isUploadedMediaId,
  UPLOADED_MEDIA_ID_PREFIX,
  type DirectMediaKind,
} from '../shared/directMedia';
import {
  UPLOADED_MEDIA_FORMATS,
  type UploadedMediaRecord,
} from '../shared/uploadedMedia';

interface UploadedMediaRow {
  id: string;
  room_code: string;
  original_filename: string;
  title: string;
  extension: string;
  mime_type: string;
  media_kind: string;
  size_bytes: string | number;
  duration_sec: number;
  uploaded_by_user_id: number | null;
  uploaded_by_username: string;
  created_at: string | Date;
}

function rowToRecord(row: UploadedMediaRow): UploadedMediaRecord {
  const createdAt =
    row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at);
  return {
    id: row.id,
    roomCode: row.room_code,
    originalFilename: row.original_filename,
    title: row.title,
    extension: row.extension,
    mimeType: row.mime_type,
    mediaKind: row.media_kind === 'audio' ? 'audio' : 'video',
    sizeBytes: Number(row.size_bytes) || 0,
    durationSec: Number(row.duration_sec) || 0,
    uploadedByUserId: row.uploaded_by_user_id,
    uploadedByUsername: row.uploaded_by_username,
    sourceUrl: `/api/media/${row.id}`,
    createdAt,
  };
}

/**
 * Resolves the root directory where uploaded video/audio files are stored.
 * Honors UPLOAD_DIR, isolates cleanly under PGLITE_DATA_DIR when set, or defaults to .data/uploads.
 */
export function getUploadRootDir(): string {
  const dir = config.uploadDir
    ? path.resolve(config.uploadDir)
    : process.env.PGLITE_DATA_DIR
      ? path.resolve(process.env.PGLITE_DATA_DIR, 'uploads')
      : path.resolve(process.cwd(), '.data', 'uploads');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function generateUploadedMediaId(): string {
  return `${UPLOADED_MEDIA_ID_PREFIX}${crypto.randomBytes(6).toString('hex')}`;
}

/**
 * Strictly confines any uploaded media file path inside the upload root directory.
 */
export function resolveConfinedMediaPath(
  mediaId: string,
  extension: string,
  tempSuffix = ''
): string | null {
  if (!isUploadedMediaId(mediaId)) return null;
  const ext = extension.toLowerCase();
  if (!UPLOADED_MEDIA_FORMATS[ext]) return null;
  if (tempSuffix && !/^\.[a-z0-9._-]{1,24}$/i.test(tempSuffix)) return null;

  const rootDir = getUploadRootDir();
  const filename = `${mediaId}.${ext}${tempSuffix}`;
  const resolved = path.resolve(rootDir, filename);
  if (!resolved.startsWith(rootDir + path.sep)) {
    return null;
  }
  return resolved;
}

export async function createUploadedMediaRecord(input: {
  id: string;
  roomCode: string;
  originalFilename: string;
  title: string;
  extension: string;
  mimeType: string;
  mediaKind: DirectMediaKind;
  sizeBytes: number;
  durationSec: number;
  uploadedByUserId: number;
  uploadedByUsername: string;
}): Promise<UploadedMediaRecord> {
  const res = await db.query<UploadedMediaRow>(
    `INSERT INTO uploaded_media (
       id, room_code, original_filename, title, extension, mime_type,
       media_kind, size_bytes, duration_sec, uploaded_by_user_id, uploaded_by_username
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
     RETURNING *`,
    [
      input.id,
      input.roomCode.toUpperCase(),
      input.originalFilename,
      input.title,
      input.extension,
      input.mimeType,
      input.mediaKind,
      input.sizeBytes,
      Math.max(0, Math.round(input.durationSec)),
      input.uploadedByUserId,
      input.uploadedByUsername,
    ]
  );
  return rowToRecord(res.rows[0]);
}

export async function getUploadedMediaById(mediaId: string): Promise<UploadedMediaRecord | null> {
  if (!isUploadedMediaId(mediaId)) return null;
  const res = await db.query<UploadedMediaRow>(
    'SELECT * FROM uploaded_media WHERE id = $1',
    [mediaId]
  );
  const row = res.rows[0];
  return row ? rowToRecord(row) : null;
}

export async function listRoomUploadedMedia(roomCode: string): Promise<UploadedMediaRecord[]> {
  const res = await db.query<UploadedMediaRow>(
    `SELECT * FROM uploaded_media
     WHERE room_code = $1
     ORDER BY created_at DESC
     LIMIT 40`,
    [roomCode.toUpperCase()]
  );

  const live: UploadedMediaRecord[] = [];
  const orphanedIds: string[] = [];

  for (const row of res.rows) {
    const rec = rowToRecord(row);
    const filePath = resolveConfinedMediaPath(rec.id, rec.extension);
    if (filePath && fs.existsSync(filePath)) {
      live.push(rec);
    } else {
      orphanedIds.push(rec.id);
    }
  }

  if (orphanedIds.length > 0) {
    for (const orphanId of orphanedIds) {
      await db.query('DELETE FROM uploaded_media WHERE id = $1', [orphanId]).catch(() => {});
    }
  }

  return live;
}

export async function deleteUploadedMedia(mediaId: string): Promise<boolean> {
  const existing = await getUploadedMediaById(mediaId);
  if (!existing) return false;

  const filePath = resolveConfinedMediaPath(existing.id, existing.extension);
  if (filePath) {
    await fs.promises.unlink(filePath).catch(() => {});
  }
  const compatStaticPath = resolveConfinedMediaPath(existing.id, 'mp4', '.h264');
  if (compatStaticPath) {
    await fs.promises.unlink(compatStaticPath).catch(() => {});
  }
  await db.query('DELETE FROM uploaded_media WHERE id = $1', [mediaId]);
  return true;
}

/**
 * Evicts the oldest uploaded files not actively playing or queued whenever
 * total disk usage exceeds the configured storage cap.
 */
export async function enforceUploadStorageQuota(protectedIds: Set<string>): Promise<void> {
  try {
    const res = await db.query<UploadedMediaRow>(
      'SELECT * FROM uploaded_media ORDER BY created_at ASC'
    );
    let totalBytes = 0;
    for (const row of res.rows) {
      totalBytes += Number(row.size_bytes) || 0;
    }

    if (totalBytes <= config.maxUploadStorageBytes) return;

    for (const row of res.rows) {
      if (totalBytes <= config.maxUploadStorageBytes) break;
      if (protectedIds.has(row.id)) continue;

      const filePath = resolveConfinedMediaPath(row.id, row.extension);
      if (filePath) {
        await fs.promises.unlink(filePath).catch(() => {});
      }
      const compatStaticPath = resolveConfinedMediaPath(row.id, 'mp4', '.h264');
      if (compatStaticPath) {
        await fs.promises.unlink(compatStaticPath).catch(() => {});
      }
      await db.query('DELETE FROM uploaded_media WHERE id = $1', [row.id]);
      totalBytes -= Number(row.size_bytes) || 0;
      logger.info('uploaded_media_evicted_quota', { mediaId: row.id, sizeBytes: row.size_bytes });
    }
  } catch (err) {
    logger.warn('uploaded_media_quota_check_error', {
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

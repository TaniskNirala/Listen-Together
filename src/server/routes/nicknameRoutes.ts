import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { db } from '../db';
import { requireAuth, type AuthedRequest } from '../auth';
import { logger } from '../logger';
import { emitNicknameUpdate } from '../socket';
import { canEditNicknamePair, validateNickname } from '../../shared/nicknames';
import type { NicknameEntry, NicknamePeer, NicknamesListResponse } from '../../shared/types';

const router = Router();
router.use(requireAuth);

const nicknameWriteLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many nickname updates. Please wait a moment and try again.' },
});

const upsertNicknameSchema = z.object({
  viewerId: z.number().int().positive(),
  targetId: z.number().int().positive(),
  nickname: z.string().max(64),
});

interface NicknameJoinedRow {
  viewer_id: number;
  target_id: number;
  viewer_username: string;
  target_username: string;
  nickname: string;
  updated_by: number | null;
  updated_by_username: string | null;
  updated_at: string | Date;
}

function mapNicknameRow(row: NicknameJoinedRow): NicknameEntry {
  return {
    viewerId: row.viewer_id,
    targetId: row.target_id,
    viewerUsername: row.viewer_username,
    targetUsername: row.target_username,
    nickname: row.nickname,
    updatedByUserId: row.updated_by,
    updatedByUsername: row.updated_by_username,
    updatedAt:
      row.updated_at instanceof Date ? row.updated_at.toISOString() : String(row.updated_at),
  };
}

/**
 * Lists all custom nicknames involving the signed-in user (both names they see for others
 * and names others see for them), plus the active member directory for pair selection.
 */
router.get('/', async (req, res) => {
  try {
    const authedReq = req as AuthedRequest;
    const actor = authedReq.user;
    if (!actor) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    const meId = actor.id;

    const [nickRes, peersRes] = await Promise.all([
      db.query<NicknameJoinedRow>(
        `SELECT
           n.viewer_id,
           n.target_id,
           v.username AS viewer_username,
           t.username AS target_username,
           n.nickname,
           n.updated_by,
           u.username AS updated_by_username,
           n.updated_at
         FROM user_nicknames n
         INNER JOIN users v ON v.id = n.viewer_id AND v.disabled = FALSE
         INNER JOIN users t ON t.id = n.target_id AND t.disabled = FALSE
         LEFT JOIN users u ON u.id = n.updated_by
         WHERE n.viewer_id = $1 OR n.target_id = $1
         ORDER BY n.updated_at DESC`,
        [meId]
      ),
      db.query<{ id: number; username: string }>(
        `SELECT id, username
         FROM users
         WHERE disabled = FALSE AND id <> $1
         ORDER BY LOWER(username) ASC`,
        [meId]
      ),
    ]);

    const seenByMe: NicknameEntry[] = [];
    const howOthersSeeMe: NicknameEntry[] = [];

    for (const row of nickRes.rows) {
      const entry = mapNicknameRow(row);
      if (entry.viewerId === meId) {
        seenByMe.push(entry);
      }
      if (entry.targetId === meId) {
        howOthersSeeMe.push(entry);
      }
    }

    const peers: NicknamePeer[] = peersRes.rows.map((p) => ({
      id: p.id,
      username: p.username,
    }));

    const payload: NicknamesListResponse = {
      seenByMe,
      howOthersSeeMe,
      peers,
    };
    res.json(payload);
  } catch (err) {
    logger.error('nicknames_list_error', {
      message: err instanceof Error ? err.message : String(err),
    });
    res.status(500).json({ error: 'Unable to load nicknames right now.' });
  }
});

/**
 * Creates, updates, or clears (empty string) a per-pair nickname.
 * Authorized strictly for either `viewerId` (who sees the name) or `targetId` (whose name is shown).
 */
router.put('/', nicknameWriteLimiter, async (req, res) => {
  try {
    const authedReq = req as AuthedRequest;
    const actor = authedReq.user;
    if (!actor) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }

    const parsed = upsertNicknameSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid nickname request.' });
      return;
    }

    const { viewerId, targetId, nickname: rawNickname } = parsed.data;
    if (viewerId === targetId) {
      res.status(400).json({ error: 'You cannot set a per-user nickname for yourself.' });
      return;
    }

    if (!canEditNicknamePair(actor.id, viewerId, targetId)) {
      res.status(403).json({
        error: 'Only the viewer or the target member can edit this nickname.',
      });
      return;
    }

    const validation = validateNickname(rawNickname);
    if (!validation.valid) {
      res.status(400).json({ error: validation.error || 'Invalid nickname.' });
      return;
    }

    const otherUserId = actor.id === viewerId ? targetId : viewerId;
    const otherRes = await db.query<{ id: number; username: string }>(
      `SELECT id, username FROM users WHERE id = $1 AND disabled = FALSE`,
      [otherUserId]
    );
    const otherUser = otherRes.rows[0];
    if (!otherUser) {
      res.status(404).json({ error: 'Member not found.' });
      return;
    }

    const viewerUsername = actor.id === viewerId ? actor.username : otherUser.username;
    const targetUsername = actor.id === targetId ? actor.username : otherUser.username;

    // Clearing nickname (empty string or identical to real username) removes the override row
    if (!validation.cleaned || validation.cleaned === targetUsername) {
      await db.query(
        `DELETE FROM user_nicknames WHERE viewer_id = $1 AND target_id = $2`,
        [viewerId, targetId]
      );

      const updateEvent = {
        viewerId,
        targetId,
        entry: null,
        actorUserId: actor.id,
        actorUsername: actor.username,
      };
      emitNicknameUpdate(updateEvent);
      res.json(updateEvent);
      return;
    }

    const upsertRes = await db.query<{ updated_at: string | Date }>(
      `INSERT INTO user_nicknames (viewer_id, target_id, nickname, updated_by, updated_at)
       VALUES ($1, $2, $3, $4, NOW())
       ON CONFLICT (viewer_id, target_id)
       DO UPDATE SET
         nickname = EXCLUDED.nickname,
         updated_by = EXCLUDED.updated_by,
         updated_at = NOW()
       RETURNING updated_at`,
      [viewerId, targetId, validation.cleaned, actor.id]
    );

    const updatedAtRaw = upsertRes.rows[0]?.updated_at ?? new Date();
    const entry: NicknameEntry = {
      viewerId,
      targetId,
      viewerUsername,
      targetUsername,
      nickname: validation.cleaned,
      updatedByUserId: actor.id,
      updatedByUsername: actor.username,
      updatedAt:
        updatedAtRaw instanceof Date ? updatedAtRaw.toISOString() : String(updatedAtRaw),
    };

    const updateEvent = {
      viewerId,
      targetId,
      entry,
      actorUserId: actor.id,
      actorUsername: actor.username,
    };
    emitNicknameUpdate(updateEvent);
    res.json(updateEvent);
  } catch (err) {
    logger.error('nicknames_upsert_error', {
      message: err instanceof Error ? err.message : String(err),
    });
    res.status(500).json({ error: 'Unable to save nickname right now.' });
  }
});

export default router;

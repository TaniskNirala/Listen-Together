import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, type AuthedRequest } from '../auth';
import { logger } from '../logger';
import { listeningStatsService, StatsAccessError } from '../statsService';

const router = Router();
router.use(requireAuth);

const roomCodeSchema = z
  .string()
  .trim()
  .regex(/^[a-zA-Z0-9_-]{3,16}$/, 'Invalid room code format.');

const statsQuerySchema = z.object({
  range: z.enum(['daily', 'weekly', 'monthly', 'all']).default('daily'),
  roomCode: roomCodeSchema.optional(),
});

const milestonesQuerySchema = z.object({
  roomCode: roomCodeSchema.optional(),
});

const roomHistoryQuerySchema = z.object({
  roomCode: roomCodeSchema,
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
  q: z.string().trim().max(120).optional().default(''),
});

router.get('/', async (req: AuthedRequest, res) => {
  try {
    const rawRange = typeof req.query.range === 'string' ? req.query.range : undefined;
    const rawRoomCode =
      typeof req.query.roomCode === 'string' && req.query.roomCode.trim()
        ? req.query.roomCode.trim()
        : undefined;

    const parsed = statsQuerySchema.safeParse({
      range: rawRange,
      roomCode: rawRoomCode,
    });

    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid stats parameters.' });
      return;
    }

    const stats = await listeningStatsService.getUserStats(
      req.user!.id,
      req.user!.role,
      parsed.data.range,
      parsed.data.roomCode
    );
    res.json(stats);
  } catch (err) {
    if (err instanceof StatsAccessError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    logger.error('get_listening_stats_error', {
      userId: req.user!.id,
      message: err instanceof Error ? err.message : String(err),
    });
    res.status(500).json({ error: 'Failed to load listening stats.' });
  }
});

router.get('/milestones', async (req: AuthedRequest, res) => {
  try {
    const rawRoomCode =
      typeof req.query.roomCode === 'string' && req.query.roomCode.trim()
        ? req.query.roomCode.trim()
        : undefined;

    const parsed = milestonesQuerySchema.safeParse({ roomCode: rawRoomCode });
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid room code.' });
      return;
    }

    const payload = await listeningStatsService.getMilestones(
      req.user!.id,
      req.user!.role,
      parsed.data.roomCode
    );
    res.json(payload);
  } catch (err) {
    if (err instanceof StatsAccessError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    logger.error('get_milestones_error', {
      userId: req.user!.id,
      message: err instanceof Error ? err.message : String(err),
    });
    res.status(500).json({ error: 'Failed to load song milestones.' });
  }
});

router.get('/room-history', async (req: AuthedRequest, res) => {
  try {
    const parsed = roomHistoryQuerySchema.safeParse({
      roomCode: typeof req.query.roomCode === 'string' ? req.query.roomCode.trim() : '',
      page: req.query.page,
      limit: req.query.limit,
      q: typeof req.query.q === 'string' ? req.query.q : '',
    });

    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid room history parameters.' });
      return;
    }

    const payload = await listeningStatsService.getRoomAllTimeHistory(
      req.user!.id,
      req.user!.role,
      {
        roomCode: parsed.data.roomCode,
        page: parsed.data.page,
        limit: parsed.data.limit,
        query: parsed.data.q,
      }
    );
    res.json(payload);
  } catch (err) {
    if (err instanceof StatsAccessError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    logger.error('get_room_all_time_history_error', {
      userId: req.user!.id,
      message: err instanceof Error ? err.message : String(err),
    });
    res.status(500).json({ error: 'Failed to load room all-time history.' });
  }
});

export default router;

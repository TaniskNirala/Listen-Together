import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, type AuthedRequest } from '../auth';
import { logger } from '../logger';
import { listeningStatsService, StatsAccessError } from '../statsService';

const router = Router();
router.use(requireAuth);

const statsQuerySchema = z.object({
  range: z.enum(['daily', 'weekly', 'monthly', 'all']).default('daily'),
  roomCode: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9_-]{3,16}$/, 'Invalid room code format.')
    .optional(),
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

export default router;

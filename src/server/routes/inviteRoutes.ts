import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, type AuthedRequest } from '../auth';
import { logger } from '../logger';
import { roomManager } from '../roomManager';
import { broadcastRoomsUpdated } from '../socket';

const router = Router();
router.use(requireAuth);

const respondSchema = z.object({
  action: z.enum(['accept', 'decline']),
});

router.get('/', async (req: AuthedRequest, res) => {
  try {
    const invites = await roomManager.listPendingInvitesForUser(req.user!.id);
    res.json({ invites });
  } catch (err) {
    logger.error('list_invites_error', {
      userId: req.user!.id,
      message: err instanceof Error ? err.message : String(err),
    });
    res.status(500).json({ error: 'Failed to load invitations.' });
  }
});

router.post('/:id/respond', async (req: AuthedRequest, res) => {
  try {
    const inviteId = Number(req.params.id);
    if (!Number.isInteger(inviteId) || inviteId <= 0) {
      res.status(400).json({ error: 'Invalid invitation ID.' });
      return;
    }

    const parsed = respondSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid invite response.' });
      return;
    }

    const result = await roomManager.respondToInvite(inviteId, req.user!.id, parsed.data.action);
    if (!result) {
      res.status(404).json({ error: 'Invitation not found or already handled.' });
      return;
    }

    broadcastRoomsUpdated([req.user!.id]);
    res.json({ ok: true, action: parsed.data.action, ...result });
  } catch (err) {
    logger.error('respond_invite_error', {
      userId: req.user!.id,
      message: err instanceof Error ? err.message : String(err),
    });
    res.status(500).json({ error: 'Failed to update invitation.' });
  }
});

export default router;

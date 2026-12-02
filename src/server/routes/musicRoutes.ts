import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../auth';
import { searchYouTube } from '../providers';
import { lookupTrackLyrics } from '../providers/lyrics';
import { LYRICS_LANGUAGE_CODES } from '../../shared/lyrics';
import { logger } from '../logger';

const router = Router();
router.use(requireAuth);

const searchSchema = z.object({
  q: z.string().trim().min(1).max(160),
  limit: z.coerce.number().int().min(1).max(12).default(6),
});

const lyricsSchema = z.object({
  title: z.string().trim().min(1).max(200),
  artist: z.string().trim().max(140).optional().default(''),
  durationSec: z.coerce.number().min(0).max(86_400).optional().default(0),
  youtubeId: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9_-]{11}$/)
    .optional(),
  lang: z.enum(LYRICS_LANGUAGE_CODES).optional().default('original'),
});

router.get('/search', async (req, res) => {
  try {
    const parsed = searchSchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Enter a search query.' });
      return;
    }
    const results = await searchYouTube(parsed.data.q, parsed.data.limit);
    res.json({ results });
  } catch (err) {
    logger.error('music_search_error', {
      message: err instanceof Error ? err.message : String(err),
    });
    res.status(500).json({ error: 'YouTube search is temporarily unavailable.' });
  }
});

router.get('/lyrics', async (req, res) => {
  try {
    const parsed = lyricsSchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ error: 'Provide a valid song title to look up lyrics.' });
      return;
    }
    const lyrics = await lookupTrackLyrics({
      title: parsed.data.title,
      artist: parsed.data.artist,
      durationSec: parsed.data.durationSec,
      youtubeId: parsed.data.youtubeId,
      lang: parsed.data.lang,
    });
    res.json({ lyrics });
  } catch (err) {
    logger.error('music_lyrics_error', {
      message: err instanceof Error ? err.message : String(err),
    });
    res.status(500).json({ error: 'Lyrics lookup is temporarily unavailable.' });
  }
});

export default router;

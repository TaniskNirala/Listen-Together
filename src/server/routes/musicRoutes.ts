import { Readable } from 'node:stream';
import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { requireAuth } from '../auth';
import { searchYouTube } from '../providers';
import {
  invalidateCachedAudioStream,
  resolveYouTubeAudioStream,
} from '../providers/audioStream';
import { lookupTrackLyrics } from '../providers/lyrics';
import {
  isAllowedAudioStreamUrl,
  sanitizeByteRangeHeader,
} from '../../shared/backgroundPlayback';
import { LYRICS_LANGUAGE_CODES } from '../../shared/lyrics';
import { logger } from '../logger';

const router = Router();
router.use(requireAuth);

const streamRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 160,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many audio stream requests. Please try again shortly.' },
});

const youtubeIdParamSchema = z.string().regex(/^[a-zA-Z0-9_-]{11}$/);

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
  lang: z.enum(LYRICS_LANGUAGE_CODES).optional().default('auto'),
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

const streamHintSchema = z.object({
  title: z.string().trim().max(200).optional(),
  artist: z.string().trim().max(140).optional(),
  durationSec: z.coerce.number().min(0).max(86_400).optional(),
});

async function fetchAllowlistedMediaStream(
  initialUrl: string,
  headers: Record<string, string>,
  signal: AbortSignal
): Promise<globalThis.Response | null> {
  let currentUrl = initialUrl;
  for (let hop = 0; hop < 3; hop += 1) {
    if (!isAllowedAudioStreamUrl(currentUrl)) return null;
    const response = await fetch(currentUrl, {
      headers,
      redirect: 'manual',
      signal,
    });
    if (
      response.status === 301 ||
      response.status === 302 ||
      response.status === 303 ||
      response.status === 307 ||
      response.status === 308
    ) {
      const location = response.headers.get('location');
      if (!location) return null;
      const nextUrl = new URL(location, currentUrl).toString();
      if (!isAllowedAudioStreamUrl(nextUrl)) return null;
      currentUrl = nextUrl;
      continue;
    }
    return response;
  }
  return null;
}

router.get('/stream/:youtubeId', streamRateLimiter, async (req, res) => {
  const parsedId = youtubeIdParamSchema.safeParse(req.params.youtubeId);
  if (!parsedId.success) {
    res.status(400).json({ error: 'Invalid track ID.' });
    return;
  }

  const youtubeId = parsedId.data;
  const parsedHint = streamHintSchema.safeParse(req.query);
  const hint = parsedHint.success ? parsedHint.data : undefined;
  const safeRange = sanitizeByteRangeHeader(
    typeof req.headers.range === 'string' ? req.headers.range : undefined
  );

  const abortController = new AbortController();
  const handleClose = () => abortController.abort();
  req.on('close', handleClose);

  try {
    let resolved = await resolveYouTubeAudioStream(youtubeId, { hint });
    if (!resolved || !isAllowedAudioStreamUrl(resolved.url)) {
      res.status(404).json({ error: 'Direct audio stream unavailable for this track.' });
      return;
    }

    const fetchUpstream = async (target: NonNullable<typeof resolved>) => {
      const headers: Record<string, string> = {
        'User-Agent': target.userAgent,
      };
      if (safeRange) {
        headers.Range = safeRange;
      }
      return fetchAllowlistedMediaStream(target.url, headers, abortController.signal);
    };

    let upstream = await fetchUpstream(resolved);

    // Retry once with a freshly resolved URL if a cached signed URL expired
    if (!upstream || upstream.status === 403 || upstream.status === 410 || upstream.status === 404) {
      invalidateCachedAudioStream(youtubeId);
      resolved = await resolveYouTubeAudioStream(youtubeId, { forceRefresh: true, hint });
      if (!resolved || !isAllowedAudioStreamUrl(resolved.url)) {
        res.status(404).json({ error: 'Direct audio stream unavailable for this track.' });
        return;
      }
      upstream = await fetchUpstream(resolved);
    }

    if (!upstream || (!upstream.ok && upstream.status !== 206)) {
      res.status(502).json({ error: 'Audio stream is temporarily unavailable.' });
      return;
    }

    const rawUpstreamType = (upstream.headers.get('content-type') || '')
      .split(';')[0]
      .trim()
      .toLowerCase();
    const upstreamType =
      !rawUpstreamType ||
      rawUpstreamType === 'application/octet-stream' ||
      rawUpstreamType === 'binary/octet-stream'
        ? resolved.mimeType
        : rawUpstreamType;
    if (!upstreamType.startsWith('audio/')) {
      res.status(502).json({ error: 'Unexpected media stream format.' });
      return;
    }

    const statusCode = upstream.status === 206 ? 206 : 200;
    res.status(statusCode);
    res.setHeader('Content-Type', upstreamType);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    const contentLength = upstream.headers.get('content-length');
    if (contentLength && /^\d+$/.test(contentLength)) {
      res.setHeader('Content-Length', contentLength);
    }
    const contentRange = upstream.headers.get('content-range');
    if (contentRange && /^bytes \d+-\d+\/(\d+|\*)$/.test(contentRange)) {
      res.setHeader('Content-Range', contentRange);
    }

    if (!upstream.body) {
      res.end();
      return;
    }

    res.flushHeaders();

    const nodeStream = Readable.fromWeb(
      upstream.body as unknown as import('node:stream/web').ReadableStream,
      { highWaterMark: 256 * 1024 }
    );
    nodeStream.on('error', () => {
      if (!res.headersSent) {
        res.status(502).end();
      } else {
        res.end();
      }
    });
    nodeStream.pipe(res);
  } catch (err) {
    if (abortController.signal.aborted) {
      return;
    }
    logger.warn('music_audio_stream_error', {
      youtubeId,
      message: err instanceof Error ? err.message : String(err),
    });
    if (!res.headersSent) {
      res.status(502).json({ error: 'Audio stream is temporarily unavailable.' });
    }
  } finally {
    req.off('close', handleClose);
  }
});

export default router;

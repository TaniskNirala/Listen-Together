import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type { Request, Response } from 'express';
import { logger } from './logger';
import { resolveConfinedMediaPath } from './uploadedMediaStore';
import { parseHttpByteRange, sanitizeDownloadFilename } from '../shared/uploadedMedia';
import { quantizeCompatStartSec } from '../shared/h264Compat';

interface SharedCompatSession {
  key: string;
  mediaId: string;
  startSec: number;
  tempPath: string;
  staticPath: string;
  child: ChildProcess;
  events: EventEmitter;
  finished: boolean;
  failed: boolean;
  errorMessage?: string;
  activeClients: number;
  idleTimer: NodeJS.Timeout | null;
  startedAt: number;
}

const activeSessions = new Map<string, SharedCompatSession>();
const MAX_CONCURRENT_COMPAT_JOBS = 2;
const IDLE_KILL_MS = 25_000;
const READ_CHUNK_BYTES = 256 * 1024;

function cleanupSession(session: SharedCompatSession, deleteTempFile: boolean): void {
  if (session.idleTimer) {
    clearTimeout(session.idleTimer);
    session.idleTimer = null;
  }
  activeSessions.delete(session.key);
  if (!session.finished && !session.child.killed) {
    try {
      session.child.kill('SIGTERM');
    } catch {
      // ignore
    }
  }
  if (deleteTempFile) {
    void fs.promises.unlink(session.tempPath).catch(() => {});
  }
}

function evictOldestIfAtCapacity(exceptKey: string): void {
  if (activeSessions.size < MAX_CONCURRENT_COMPAT_JOBS) return;
  const candidates = Array.from(activeSessions.values())
    .filter((s) => s.key !== exceptKey)
    .sort((a, b) => {
      // Prefer evicting sessions with 0 active clients first, then oldest startedAt
      if (a.activeClients !== b.activeClients) return a.activeClients - b.activeClients;
      return a.startedAt - b.startedAt;
    });
  const victim = candidates[0];
  if (victim) {
    logger.info('h264_compat_evicting_session', { key: victim.key, activeClients: victim.activeClients });
    cleanupSession(victim, true);
  }
}

function getOrStartCompatSession(params: {
  mediaId: string;
  sourcePath: string;
  sourceExtension: string;
  startSec: number;
  staticPath: string;
}): SharedCompatSession {
  const key = `${params.mediaId}:${params.startSec}`;
  const existing = activeSessions.get(key);
  if (existing && !existing.failed) {
    if (existing.idleTimer) {
      clearTimeout(existing.idleTimer);
      existing.idleTimer = null;
    }
    return existing;
  }

  evictOldestIfAtCapacity(key);

  const suffix = `.c${params.startSec}_${(Date.now() % 1_000_000).toString(36)}.fmp4`;
  const tempPath = resolveConfinedMediaPath(params.mediaId, 'mp4', suffix);
  if (!tempPath) {
    throw new Error('Could not allocate temporary compatibility stream path.');
  }

  // Ensure file exists before clients try to open it
  fs.writeFileSync(tempPath, Buffer.alloc(0));

  const args: string[] = ['-y', '-hide_banner', '-loglevel', 'error', '-skip_loop_filter', 'noref'];
  if (params.startSec > 0) {
    args.push('-ss', String(params.startSec));
  }
  args.push(
    '-i',
    params.sourcePath,
    '-map',
    '0:v:0?',
    '-map',
    '0:a:0?',
    '-vf',
    'scale=-2:min(480\\,ih):flags=fast_bilinear,format=yuv420p',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-tune',
    'fastdecode',
    '-threads',
    '0',
    '-crf',
    '27',
    '-maxrate',
    '1200k',
    '-bufsize',
    '2400k',
    '-g',
    '36',
    '-keyint_min',
    '36'
  );

  // Uploaded/Telegram MP4 files already have browser-ready stereo AAC audio; copying avoids wasted CPU
  if (params.sourceExtension.toLowerCase() === 'mp4') {
    args.push('-c:a', 'copy');
  } else {
    args.push(
      '-c:a',
      'aac',
      '-aac_coder',
      'fast',
      '-aac_is',
      '0',
      '-aac_pns',
      '0',
      '-aac_tns',
      '0',
      '-aac_ms',
      '0',
      '-ac',
      '2',
      '-b:a',
      '128k'
    );
  }

  args.push(
    '-max_muxing_queue_size',
    '2048',
    '-movflags',
    'frag_keyframe+empty_moov+default_base_moof',
    '-f',
    'mp4',
    tempPath
  );

  const child = spawn('ffmpeg', args, {
    stdio: ['ignore', 'ignore', 'pipe'],
    shell: false,
  });

  const events = new EventEmitter();
  events.setMaxListeners(50);

  const session: SharedCompatSession = {
    key,
    mediaId: params.mediaId,
    startSec: params.startSec,
    tempPath,
    staticPath: params.staticPath,
    child,
    events,
    finished: false,
    failed: false,
    activeClients: 0,
    idleTimer: null,
    startedAt: Date.now(),
  };

  let stderrTail = '';
  child.stderr?.on('data', (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-600);
  });

  // Periodically notify tailing readers as ffmpeg appends fragments to tempPath
  const notifyInterval = setInterval(() => {
    if (session.finished || session.failed) {
      clearInterval(notifyInterval);
      return;
    }
    session.events.emit('progress');
  }, 75);

  child.on('error', (err) => {
    clearInterval(notifyInterval);
    session.failed = true;
    session.finished = true;
    session.errorMessage = err.message;
    session.events.emit('done');
    logger.error('h264_compat_spawn_error', { key, message: err.message });
    cleanupSession(session, true);
  });

  child.on('close', (code) => {
    clearInterval(notifyInterval);
    session.finished = true;
    if (code !== 0 && !child.killed) {
      session.failed = true;
      session.errorMessage = stderrTail.trim() || `ffmpeg exited with code ${code}`;
      logger.warn('h264_compat_failed', { key, code, stderr: session.errorMessage });
      session.events.emit('done');
      if (session.activeClients <= 0) {
        cleanupSession(session, true);
      }
      return;
    }

    if (code === 0 && session.startSec === 0) {
      // Promote completed full-movie start=0 stream to a +faststart static MP4 for instant 0% CPU seeking
      const stagingPath = `${session.staticPath}.tmp`;
      const remux = spawn(
        'ffmpeg',
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          session.tempPath,
          '-c',
          'copy',
          '-movflags',
          '+faststart',
          '-f',
          'mp4',
          stagingPath,
        ],
        { stdio: ['ignore', 'ignore', 'ignore'], shell: false }
      );
      remux.on('close', (remuxCode) => {
        const finalize = async () => {
          if (remuxCode === 0 && fs.existsSync(stagingPath)) {
            await fs.promises.rename(stagingPath, session.staticPath);
          } else {
            await fs.promises.unlink(stagingPath).catch(() => {});
            await fs.promises.copyFile(session.tempPath, session.staticPath);
          }
          logger.info('h264_compat_static_cached', {
            mediaId: session.mediaId,
            file: path.basename(session.staticPath),
          });
        };
        void finalize()
          .catch(() => {})
          .finally(() => {
            session.events.emit('done');
            if (session.activeClients <= 0) {
              cleanupSession(session, true);
            }
          });
      });
      remux.on('error', () => {
        void fs.promises
          .copyFile(session.tempPath, session.staticPath)
          .catch(() => {})
          .finally(() => {
            session.events.emit('done');
            if (session.activeClients <= 0) {
              cleanupSession(session, true);
            }
          });
      });
      return;
    }

    session.events.emit('done');

    // Clean up temp file once all active clients finish reading it
    if (session.activeClients <= 0) {
      cleanupSession(session, true);
    }
  });

  activeSessions.set(key, session);
  logger.info('h264_compat_started', {
    mediaId: params.mediaId,
    startSec: params.startSec,
  });

  return session;
}

function streamStaticFileRange(
  filePath: string,
  req: Request,
  res: Response,
  headOnly: boolean,
  downloadFilename?: string
): void {
  const stat = fs.statSync(filePath);
  const totalSize = stat.size;
  const parsedRange = parseHttpByteRange(req.headers.range, totalSize);

  res.setHeader('Content-Type', 'video/mp4');
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Compat-Static', '1');
  res.setHeader('X-Compat-Start-Sec', '0');
  if (downloadFilename) {
    res.setHeader('Content-Disposition', `attachment; filename="${downloadFilename}"`);
  }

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
  const stream = fs.createReadStream(filePath, { highWaterMark: 512 * 1024 });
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

/**
 * Streams an 8-bit H.264 (yuv420p) + AAC browser-universal version of an uploaded/Telegram movie.
 * Uses a static cached file when complete, or shares ONE live fragmented-MP4 ffmpeg session across
 * all room listeners watching from the same 4-second start bucket.
 */
export async function streamH264CompatibilityVideo(params: {
  mediaId: string;
  sourcePath: string;
  sourceExtension: string;
  rawStartSec: number;
  req: Request;
  res: Response;
  headOnly?: boolean;
  downloadName?: string;
}): Promise<void> {
  const { mediaId, sourcePath, sourceExtension, req, res } = params;
  const staticPath = resolveConfinedMediaPath(mediaId, 'mp4', '.h264');
  if (!staticPath) {
    res.status(400).json({ error: 'Invalid media ID.' });
    return;
  }

  const wantsDownload = req.query.download === '1';
  const safeDownloadFilename = wantsDownload
    ? sanitizeDownloadFilename(`${params.downloadName || mediaId}-h264.mp4`, 'mp4')
    : undefined;

  // Fast path: static completed H.264 copy already exists on disk (0% CPU, full HTTP 206 seeking!)
  if (fs.existsSync(staticPath)) {
    const st = await fs.promises.stat(staticPath).catch(() => null);
    if (st && st.size > 1024) {
      streamStaticFileRange(staticPath, req, res, Boolean(params.headOnly), safeDownloadFilename);
      return;
    }
  }

  const startSec = wantsDownload ? 0 : quantizeCompatStartSec(params.rawStartSec);
  res.setHeader('Content-Type', 'video/mp4');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Compat-Static', '0');
  res.setHeader('X-Compat-Start-Sec', String(startSec));
  if (safeDownloadFilename) {
    res.setHeader('Content-Disposition', `attachment; filename="${safeDownloadFilename}"`);
  }

  if (params.headOnly) {
    res.status(200).end();
    return;
  }

  let session: SharedCompatSession;
  try {
    session = getOrStartCompatSession({
      mediaId,
      sourcePath,
      sourceExtension,
      startSec,
      staticPath,
    });
  } catch (err) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Could not start H.264 compatibility stream.',
    });
    return;
  }

  session.activeClients += 1;
  if (session.idleTimer) {
    clearTimeout(session.idleTimer);
    session.idleTimer = null;
  }

  let clientClosed = false;
  res.on('close', () => {
    if (!res.writableEnded) {
      clientClosed = true;
      session.events.emit('progress');
    }
  });

  res.status(200);
  res.flushHeaders();

  let fd: fs.promises.FileHandle | null = null;
  let offset = 0;
  const buf = Buffer.allocUnsafe(READ_CHUNK_BYTES);

  try {
    fd = await fs.promises.open(session.tempPath, 'r');

    while (!clientClosed && !res.writableEnded) {
      const stat = await fd.stat().catch(() => null);
      const available = stat ? stat.size - offset : 0;

      if (available > 0) {
        const toRead = Math.min(available, READ_CHUNK_BYTES);
        const { bytesRead } = await fd.read(buf, 0, toRead, offset);
        if (bytesRead > 0) {
          offset += bytesRead;
          const chunk = Buffer.from(buf.subarray(0, bytesRead));
          if (!res.write(chunk)) {
            await new Promise<void>((resolve) => {
              const onReady = () => {
                res.off('drain', onReady);
                res.off('close', onReady);
                resolve();
              };
              res.once('drain', onReady);
              res.once('close', onReady);
            });
          }
          continue;
        }
      }

      if (session.finished || session.failed) {
        break;
      }

      await new Promise<void>((resolve) => {
        const wake = () => {
          clearTimeout(timer);
          session.events.off('progress', wake);
          session.events.off('done', wake);
          resolve();
        };
        const timer = setTimeout(wake, 250);
        session.events.once('progress', wake);
        session.events.once('done', wake);
      });
    }
  } catch (err) {
    if (!clientClosed) {
      logger.warn('h264_compat_stream_read_error', {
        key: session.key,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  } finally {
    await fd?.close().catch(() => {});
    if (!res.writableEnded) {
      res.end();
    }
    session.activeClients = Math.max(0, session.activeClients - 1);
    if (session.activeClients === 0) {
      if (session.finished) {
        cleanupSession(session, true);
      } else {
        session.idleTimer = setTimeout(() => {
          if (session.activeClients <= 0) {
            cleanupSession(session, true);
          }
        }, IDLE_KILL_MS);
        session.idleTimer.unref();
      }
    }
  }
}

import crypto from 'node:crypto';
import type { LookupOptions } from 'node:dns';
import dns from 'node:dns/promises';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import path from 'node:path';
import type { Response } from 'express';
import { config } from './config';
import { logger } from './logger';
import {
  computeAdaptiveConcurrencyStepDown,
  computeContiguousBytesFromStart,
  EXTERNAL_CACHE_CHUNK_BYTES,
  isAllowedExternalProxyUrl,
  isPrivateOrReservedIp,
  pickNextChunkIndex,
  type ExternalCacheStatusPayload,
} from '../shared/externalMediaProxy';
import {
  parseHttpByteRange,
  sanitizeDownloadFilename,
} from '../shared/uploadedMedia';

const MAX_EXTERNAL_FILE_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB safety cap per cached external video
const MAX_REDIRECT_HOPS = 5;
const REQUEST_TIMEOUT_MS = 20_000;
const CHUNK_WAIT_TIMEOUT_MS = 45_000;
const CHUNK_MAX_RETRIES = 4;
const IDLE_WORKER_PAUSE_MS = 45 * 60 * 1000; // pause background fill if untouched for 45 min
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';

interface ResolvedTarget {
  finalUrl: string;
  parsed: URL;
  pinnedIp: string;
  pinnedFamily: 4 | 6;
}

interface ProbeResult {
  target: ResolvedTarget;
  totalBytes: number;
  mimeType: string;
  acceptsRanges: boolean;
}

interface CacheEntry {
  key: string;
  originalUrl: string;
  filePath: string;
  state: 'warming' | 'caching' | 'ready' | 'error';
  errorMessage?: string;
  target: ResolvedTarget | null;
  totalBytes: number;
  mimeType: string;
  acceptsRanges: boolean;
  totalChunks: number;
  completed: Set<number>;
  inFlight: Set<number>;
  priorityStarts: number[];
  fdPromise: Promise<fs.promises.FileHandle> | null;
  initPromise: Promise<void> | null;
  workersRunning: boolean;
  activeWorkers: number;
  maxEffectiveConcurrency: number;
  lastRateLimitStepDownAt: number;
  agents: Array<http.Agent | https.Agent>;
  events: EventEmitter;
  lastTouchedAt: number;
  speedSamples: Array<{ ts: number; bytes: number }>;
  aborted: boolean;
}

const cacheEntries = new Map<string, CacheEntry>();

function resolveExternalCacheDir(): string {
  const base = config.uploadDir
    ? path.resolve(config.uploadDir, '..', 'external-cache')
    : process.env.PGLITE_DATA_DIR
      ? path.resolve(process.env.PGLITE_DATA_DIR, 'external-cache')
      : path.resolve(process.cwd(), '.data', 'external-cache');
  fs.mkdirSync(base, { recursive: true });
  return base;
}

function resolveConfinedCachePath(hashKey: string): string | null {
  if (!/^[a-f0-9]{64}$/.test(hashKey)) return null;
  const dir = resolveExternalCacheDir();
  const full = path.resolve(dir, `${hashKey}.bin`);
  if (!full.startsWith(dir + path.sep)) return null;
  return full;
}

function urlCacheKey(rawUrl: string): string {
  return crypto.createHash('sha256').update(rawUrl.trim()).digest('hex');
}

function isMediaContentType(rawContentType: string | undefined, urlPath: string): boolean {
  const ct = (rawContentType || '').split(';')[0].trim().toLowerCase();
  if (ct.startsWith('video/') || ct.startsWith('audio/')) return true;
  if (ct === 'application/octet-stream' || ct === 'binary/octet-stream' || ct === '') {
    return /\.(mp4|m4v|webm|mov|ogv|mkv|mp3|m4a|ogg|oga|wav|flac|aac|opus)(?:$|\?)/i.test(urlPath);
  }
  return false;
}

function guessMimeFromUrl(urlPath: string): string {
  const lower = urlPath.toLowerCase();
  if (lower.endsWith('.webm')) return 'video/webm';
  if (lower.endsWith('.mkv')) return 'video/x-matroska';
  if (lower.endsWith('.mov')) return 'video/quicktime';
  if (lower.endsWith('.ogv')) return 'video/ogg';
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.m4a')) return 'audio/mp4';
  if (lower.endsWith('.wav')) return 'audio/wav';
  if (lower.endsWith('.ogg') || lower.endsWith('.oga')) return 'audio/ogg';
  return 'video/mp4';
}

function extractFilenameFromUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const seg = parsed.pathname.split('/').filter(Boolean).pop() || 'video.mp4';
    return decodeURIComponent(seg);
  } catch {
    return 'video.mp4';
  }
}

/**
 * Resolves DNS for a user-supplied URL and verifies EVERY returned IP address is public.
 * Returns a pinned IP address so subsequent sockets cannot be redirected via DNS rebinding.
 */
async function resolveAndVerifyPublicHost(rawUrl: string): Promise<ResolvedTarget> {
  if (!isAllowedExternalProxyUrl(rawUrl)) {
    throw new Error('Blocked URL: only public http(s) media links are allowed.');
  }
  const parsed = new URL(rawUrl.trim());
  const host = parsed.hostname.replace(/^\[|\]$/g, '');

  // If raw IP literal, already checked by isAllowedExternalProxyUrl
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error('Blocked private or internal IP address.');
    }
    return { finalUrl: parsed.toString(), parsed, pinnedIp: host, pinnedFamily: 4 };
  }
  if (host.includes(':')) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error('Blocked private or internal IPv6 address.');
    }
    return { finalUrl: parsed.toString(), parsed, pinnedIp: host, pinnedFamily: 6 };
  }

  const records = await dns.lookup(host, { all: true, verbatim: true });
  if (!records || records.length === 0) {
    throw new Error('Could not resolve media hostname.');
  }

  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw new Error('Blocked media host resolving to a private or internal address.');
    }
  }

  // Prefer IPv4 when available for widest CDN reliability
  const preferred = records.find((r) => r.family === 4) || records[0];
  return {
    finalUrl: parsed.toString(),
    parsed,
    pinnedIp: preferred.address,
    pinnedFamily: preferred.family === 6 ? 6 : 4,
  };
}

function createPinnedLookup(pinnedIp: string, pinnedFamily: 4 | 6) {
  return (
    _hostname: string,
    options: LookupOptions | ((err: NodeJS.ErrnoException | null, address: string, family: number) => void),
    callback?: (err: NodeJS.ErrnoException | null, address: string, family: number) => void
  ) => {
    const cb = typeof options === 'function' ? options : callback;
    if (!cb) return;
    if (typeof options === 'object' && options && (options as { all?: boolean }).all) {
      (cb as unknown as (err: null, addresses: Array<{ address: string; family: number }>) => void)(
        null,
        [{ address: pinnedIp, family: pinnedFamily }]
      );
      return;
    }
    cb(null, pinnedIp, pinnedFamily);
  };
}

function createPinnedAgent(target: ResolvedTarget): http.Agent | https.Agent {
  const opts = {
    keepAlive: true,
    keepAliveMsecs: 15_000,
    maxSockets: 1,
    lookup: createPinnedLookup(target.pinnedIp, target.pinnedFamily) as unknown as http.AgentOptions['lookup'],
  };
  return target.parsed.protocol === 'https:' ? new https.Agent(opts) : new http.Agent(opts);
}

/**
 * Probes an external media URL (following up to MAX_REDIRECT_HOPS verified public redirects)
 * using a 1-byte Range request so we get exact Content-Range total size, Range support, and MIME type.
 */
async function probeExternalMediaUrl(rawUrl: string): Promise<ProbeResult> {
  let currentUrl = rawUrl.trim();

  for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
    const target = await resolveAndVerifyPublicHost(currentUrl);
    const client = target.parsed.protocol === 'https:' ? https : http;
    const probeAgent = createPinnedAgent(target);

    try {
      const response = await new Promise<{
        status: number;
        headers: http.IncomingHttpHeaders;
      }>((resolve, reject) => {
        const req = client.get(
          target.finalUrl,
          {
            agent: probeAgent,
            timeout: REQUEST_TIMEOUT_MS,
            headers: {
              Range: 'bytes=0-1',
              'User-Agent': BROWSER_UA,
              Accept: '*/*',
            },
          },
          (res) => {
            res.resume(); // drain minimal 2-byte body cleanly
            resolve({ status: res.statusCode || 0, headers: res.headers });
          }
        );
        req.on('timeout', () => {
          req.destroy(new Error('Upstream media host timed out.'));
        });
        req.on('error', reject);
      });

      // Handle redirects manually with full SSRF validation on every hop
      if (
        response.status >= 300 &&
        response.status < 400 &&
        typeof response.headers.location === 'string' &&
        response.headers.location
      ) {
        currentUrl = new URL(response.headers.location, target.finalUrl).toString();
        continue;
      }

      if (response.status !== 200 && response.status !== 206) {
        throw new Error(`Upstream media host returned HTTP ${response.status}.`);
      }

      const contentTypeHeader =
        typeof response.headers['content-type'] === 'string' ? response.headers['content-type'] : '';
      if (!isMediaContentType(contentTypeHeader, target.parsed.pathname)) {
        throw new Error('Link did not return a playable video or audio stream.');
      }

      let totalBytes = 0;
      let acceptsRanges = false;

      if (response.status === 206 && typeof response.headers['content-range'] === 'string') {
        const crMatch = /bytes\s+\d+-\d+\/(\d+)/i.exec(response.headers['content-range']);
        if (crMatch) {
          totalBytes = Number.parseInt(crMatch[1], 10);
          acceptsRanges = true;
        }
      }

      if (!totalBytes && typeof response.headers['content-length'] === 'string') {
        totalBytes = Number.parseInt(response.headers['content-length'], 10);
        acceptsRanges = String(response.headers['accept-ranges'] || '').toLowerCase() === 'bytes';
      }

      if (!Number.isSafeInteger(totalBytes) || totalBytes <= 0) {
        throw new Error('Could not determine remote video size.');
      }
      if (totalBytes > MAX_EXTERNAL_FILE_BYTES) {
        throw new Error('Remote video exceeds the 2 GB server cache limit.');
      }

      const mimeType =
        contentTypeHeader && !contentTypeHeader.includes('octet-stream')
          ? contentTypeHeader.split(';')[0].trim().toLowerCase()
          : guessMimeFromUrl(target.parsed.pathname);

      return {
        target,
        totalBytes,
        mimeType,
        acceptsRanges,
      };
    } finally {
      probeAgent.destroy();
    }
  }

  throw new Error('Too many redirects while loading media link.');
}

async function fetchByteRangeBuffer(
  target: ResolvedTarget,
  agent: http.Agent | https.Agent,
  start: number,
  end: number
): Promise<Buffer> {
  const client = target.parsed.protocol === 'https:' ? https : http;
  const expectedLen = end - start + 1;

  return new Promise<Buffer>((resolve, reject) => {
    const req = client.get(
      target.finalUrl,
      {
        agent,
        timeout: REQUEST_TIMEOUT_MS,
        headers: {
          Range: `bytes=${start}-${end}`,
          'User-Agent': BROWSER_UA,
          Accept: '*/*',
          Connection: 'keep-alive',
        },
      },
      (res) => {
        const status = res.statusCode || 0;
        if (status !== 206 && status !== 200) {
          res.resume();
          reject(new Error(`Upstream chunk failed with HTTP ${status}`));
          return;
        }
        const chunks: Buffer[] = [];
        let received = 0;
        res.on('data', (chunk: Buffer) => {
          received += chunk.length;
          if (received > expectedLen + 65_536) {
            req.destroy(new Error('Upstream returned more bytes than requested range.'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          const buf = Buffer.concat(chunks, received);
          if (status === 200 && buf.length > expectedLen) {
            resolve(buf.subarray(start, end + 1));
            return;
          }
          if (buf.length !== expectedLen) {
            reject(new Error(`Incomplete chunk: expected ${expectedLen}, got ${buf.length}`));
            return;
          }
          resolve(buf);
        });
        res.on('error', reject);
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('Chunk fetch timed out.'));
    });
    req.on('error', reject);
  });
}

function recordSpeedSample(entry: CacheEntry, bytes: number): void {
  const now = Date.now();
  entry.speedSamples.push({ ts: now, bytes });
  const cutoff = now - 8_000;
  while (entry.speedSamples.length > 0 && entry.speedSamples[0].ts < cutoff) {
    entry.speedSamples.shift();
  }
}

function computeSpeedBytesPerSec(entry: CacheEntry): number {
  const now = Date.now();
  const cutoff = now - 8_000;
  let bytes = 0;
  let earliest = now;
  for (const s of entry.speedSamples) {
    if (s.ts >= cutoff) {
      bytes += s.bytes;
      if (s.ts < earliest) earliest = s.ts;
    }
  }
  const windowSec = Math.max(1, (now - earliest) / 1000);
  return Math.round(bytes / windowSec);
}

async function enforceExternalCacheDiskQuota(keepKey?: string): Promise<void> {
  try {
    const dir = resolveExternalCacheDir();
    const files = await fs.promises.readdir(dir);
    const stats = await Promise.all(
      files
        .filter((f) => /^[a-f0-9]{64}\.bin$/.test(f))
        .map(async (name) => {
          const full = path.resolve(dir, name);
          const st = await fs.promises.stat(full).catch(() => null);
          const key = name.slice(0, 64);
          return st ? { name, full, key, size: st.size, mtimeMs: st.mtimeMs } : null;
        })
    );
    const valid = stats.filter((s): s is NonNullable<typeof s> => Boolean(s));
    let total = valid.reduce((sum, s) => sum + s.size, 0);
    if (total <= config.maxExternalCacheBytes) return;

    valid.sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const item of valid) {
      if (total <= config.maxExternalCacheBytes) break;
      if (item.key === keepKey) continue;
      const existing = cacheEntries.get(item.key);
      if (existing) {
        await destroyCacheEntry(existing);
      } else {
        await fs.promises.unlink(item.full).catch(() => {});
      }
      total -= item.size;
    }
  } catch (err) {
    logger.warn('external_cache_quota_cleanup_error', {
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

async function destroyCacheEntry(entry: CacheEntry): Promise<void> {
  entry.aborted = true;
  entry.agents.forEach((a) => a.destroy());
  entry.agents = [];
  if (entry.fdPromise) {
    const fd = await entry.fdPromise.catch(() => null);
    await fd?.close().catch(() => {});
    entry.fdPromise = null;
  }
  cacheEntries.delete(entry.key);
  await fs.promises.unlink(entry.filePath).catch(() => {});
}

function addPriorityStart(entry: CacheEntry, chunkIdx: number): void {
  const clamped = Math.max(0, Math.min(entry.totalChunks - 1, chunkIdx));
  // Move most recent requested range to front; keep at most 4 active playhead windows
  entry.priorityStarts = [clamped, ...entry.priorityStarts.filter((c) => c !== clamped)].slice(0, 4);
}

function ensureWorkersRunning(entry: CacheEntry): void {
  if (entry.aborted || entry.workersRunning || !entry.target || !entry.acceptsRanges) return;
  if (entry.completed.size >= entry.totalChunks) {
    entry.state = 'ready';
    return;
  }

  entry.workersRunning = true;
  entry.state = 'caching';
  const concurrency = Math.min(
    entry.maxEffectiveConcurrency,
    Math.max(1, entry.totalChunks - entry.completed.size)
  );

  // Create dedicated 1-socket keep-alive agent per worker so we bypass per-connection throttling
  if (entry.agents.length < concurrency) {
    while (entry.agents.length < concurrency) {
      entry.agents.push(createPinnedAgent(entry.target));
    }
  }

  const runWorker = async (workerIdx: number) => {
    entry.activeWorkers += 1;
    try {
      while (!entry.aborted) {
        if (workerIdx >= entry.maxEffectiveConcurrency) {
          break;
        }
        if (Date.now() - entry.lastTouchedAt > IDLE_WORKER_PAUSE_MS) {
          break;
        }
        const nextChunk = pickNextChunkIndex({
          totalChunks: entry.totalChunks,
          completed: entry.completed,
          inFlight: entry.inFlight,
          priorityStarts: entry.priorityStarts,
        });
        if (nextChunk === null) {
          break;
        }

        entry.inFlight.add(nextChunk);
        const start = nextChunk * EXTERNAL_CACHE_CHUNK_BYTES;
        const end = Math.min(entry.totalBytes - 1, start + EXTERNAL_CACHE_CHUNK_BYTES - 1);

        let success = false;
        let lastErr: unknown = null;
        for (let attempt = 0; attempt < CHUNK_MAX_RETRIES && !entry.aborted; attempt++) {
          try {
            const agent = entry.agents[workerIdx] || createPinnedAgent(entry.target!);
            entry.agents[workerIdx] = agent;
            const buf = await fetchByteRangeBuffer(entry.target!, agent, start, end);
            if (entry.aborted || !entry.fdPromise) break;
            const fd = await entry.fdPromise;
            await fd.write(buf, 0, buf.length, start);
            entry.completed.add(nextChunk);
            recordSpeedSample(entry, buf.length);
            success = true;
            break;
          } catch (err) {
            lastErr = err;
            const errMsg = err instanceof Error ? err.message : String(err);
            // If upstream host enforces a lower per-IP connection cap (HTTP 429 / 503),
            // gracefully step down active lane count instead of failing the video stream.
            if (/HTTP (?:429|503)\b/.test(errMsg)) {
              const nowMs = Date.now();
              if (nowMs - entry.lastRateLimitStepDownAt > 2_000) {
                const nextLimit = computeAdaptiveConcurrencyStepDown(entry.maxEffectiveConcurrency);
                if (nextLimit < entry.maxEffectiveConcurrency) {
                  entry.maxEffectiveConcurrency = nextLimit;
                  entry.lastRateLimitStepDownAt = nowMs;
                  logger.info('external_media_cache_adaptive_stepdown', {
                    url: entry.originalUrl,
                    newConcurrency: nextLimit,
                  });
                }
              }
            }
            // Recreate this worker's socket on error to clear stalled TCP connections
            try {
              entry.agents[workerIdx]?.destroy();
              entry.agents[workerIdx] = createPinnedAgent(entry.target!);
            } catch {
              // ignore
            }
            if (attempt < CHUNK_MAX_RETRIES - 1) {
              const baseDelay = /HTTP (?:429|503)\b/.test(errMsg) ? 650 : 350;
              await new Promise((r) => setTimeout(r, baseDelay * (attempt + 1)));
            }
          }
        }

        entry.inFlight.delete(nextChunk);
        entry.events.emit(`chunk:${nextChunk}`, success ? null : lastErr || new Error('Chunk failed'));

        if (!success && !entry.aborted) {
          // Back off slightly on transient upstream failure before picking another chunk
          await new Promise((r) => setTimeout(r, 500));
        }
      }
    } finally {
      entry.activeWorkers -= 1;
      if (entry.activeWorkers === 0) {
        entry.workersRunning = false;
        if (!entry.aborted && entry.completed.size >= entry.totalChunks) {
          entry.state = 'ready';
          entry.agents.forEach((a) => a.destroy());
          entry.agents = [];
          logger.info('external_media_cache_complete', {
            url: entry.originalUrl,
            totalMB: Number((entry.totalBytes / 1048576).toFixed(1)),
          });
        }
      }
    }
  };

  for (let w = 0; w < concurrency; w++) {
    void runWorker(w);
  }
}

async function getOrCreateCacheEntry(rawUrl: string): Promise<CacheEntry> {
  const normalizedUrl = rawUrl.trim();
  const key = urlCacheKey(normalizedUrl);
  const existing = cacheEntries.get(key);
  if (existing && existing.state !== 'error') {
    existing.lastTouchedAt = Date.now();
    if (existing.initPromise) {
      await existing.initPromise;
    }
    ensureWorkersRunning(existing);
    return existing;
  }

  const filePath = resolveConfinedCachePath(key);
  if (!filePath) {
    throw new Error('Invalid external cache key.');
  }

  const entry: CacheEntry = {
    key,
    originalUrl: normalizedUrl,
    filePath,
    state: 'warming',
    target: null,
    totalBytes: 0,
    mimeType: 'video/mp4',
    acceptsRanges: false,
    totalChunks: 0,
    completed: new Set<number>(),
    inFlight: new Set<number>(),
    priorityStarts: [0],
    fdPromise: null,
    initPromise: null,
    workersRunning: false,
    activeWorkers: 0,
    maxEffectiveConcurrency: config.externalCacheConcurrency,
    lastRateLimitStepDownAt: 0,
    agents: [],
    events: new EventEmitter(),
    lastTouchedAt: Date.now(),
    speedSamples: [],
    aborted: false,
  };
  entry.events.setMaxListeners(200);
  cacheEntries.set(key, entry);

  entry.initPromise = (async () => {
    try {
      await enforceExternalCacheDiskQuota(key);
      const probed = await probeExternalMediaUrl(normalizedUrl);
      entry.target = probed.target;
      entry.totalBytes = probed.totalBytes;
      entry.mimeType = probed.mimeType;
      entry.acceptsRanges = probed.acceptsRanges;
      entry.totalChunks = Math.ceil(probed.totalBytes / EXTERNAL_CACHE_CHUNK_BYTES);

      // Open (or recreate) sparse backing file on disk
      entry.fdPromise = fs.promises.open(filePath, 'w+');
      const fd = await entry.fdPromise;
      await fd.truncate(probed.totalBytes);

      if (probed.acceptsRanges) {
        ensureWorkersRunning(entry);
      } else {
        // Fallback for rare hosts that do not support byte ranges: single streaming download
        entry.state = 'caching';
        void downloadWholeNonRangeFile(entry);
      }
    } catch (err) {
      entry.state = 'error';
      entry.errorMessage = err instanceof Error ? err.message : 'Could not cache external video.';
      logger.warn('external_media_probe_failed', {
        url: normalizedUrl,
        message: entry.errorMessage,
      });
      throw err;
    }
  })();

  await entry.initPromise;
  return entry;
}

async function downloadWholeNonRangeFile(entry: CacheEntry): Promise<void> {
  if (!entry.target || !entry.fdPromise) return;
  const agent = createPinnedAgent(entry.target);
  entry.agents.push(agent);
  const client = entry.target.parsed.protocol === 'https:' ? https : http;

  try {
    const fd = await entry.fdPromise;
    await new Promise<void>((resolve, reject) => {
      const req = client.get(
        entry.target!.finalUrl,
        { agent, headers: { 'User-Agent': BROWSER_UA } },
        (res) => {
          let offset = 0;
          let pendingChunkBuf = Buffer.alloc(0);
          res.on('data', async (chunk: Buffer) => {
            if (entry.aborted) {
              req.destroy();
              return;
            }
            res.pause();
            try {
              await fd.write(chunk, 0, chunk.length, offset);
              const prevEndChunk = Math.floor((offset - 1) / EXTERNAL_CACHE_CHUNK_BYTES);
              offset += chunk.length;
              recordSpeedSample(entry, chunk.length);
              const newFullChunk = Math.floor(offset / EXTERNAL_CACHE_CHUNK_BYTES) - 1;
              for (let c = Math.max(0, prevEndChunk); c <= newFullChunk; c++) {
                if (!entry.completed.has(c)) {
                  entry.completed.add(c);
                  entry.events.emit(`chunk:${c}`, null);
                }
              }
              res.resume();
            } catch (writeErr) {
              reject(writeErr);
            }
          });
          res.on('end', () => {
            for (let c = 0; c < entry.totalChunks; c++) {
              if (!entry.completed.has(c)) {
                entry.completed.add(c);
                entry.events.emit(`chunk:${c}`, null);
              }
            }
            pendingChunkBuf = Buffer.alloc(0);
            void pendingChunkBuf;
            entry.state = 'ready';
            resolve();
          });
          res.on('error', reject);
        }
      );
      req.on('error', reject);
    });
  } catch (err) {
    entry.state = 'error';
    entry.errorMessage = err instanceof Error ? err.message : 'Download interrupted.';
  } finally {
    agent.destroy();
  }
}

async function waitForChunk(entry: CacheEntry, chunkIdx: number, signal?: AbortSignal): Promise<void> {
  if (entry.completed.has(chunkIdx)) return;
  if (entry.aborted || entry.state === 'error') {
    throw new Error(entry.errorMessage || 'External cache unavailable.');
  }

  addPriorityStart(entry, chunkIdx);
  ensureWorkersRunning(entry);

  return new Promise<void>((resolve, reject) => {
    if (entry.completed.has(chunkIdx)) {
      resolve();
      return;
    }

    const eventName = `chunk:${chunkIdx}`;
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Timed out waiting for upstream media chunk.'));
    }, CHUNK_WAIT_TIMEOUT_MS);

    const onChunk = (err: unknown) => {
      cleanup();
      if (err) {
        reject(err instanceof Error ? err : new Error(String(err)));
      } else {
        resolve();
      }
    };

    const onAbort = () => {
      cleanup();
      reject(new Error('Client disconnected.'));
    };

    const cleanup = () => {
      clearTimeout(timer);
      entry.events.off(eventName, onChunk);
      signal?.removeEventListener('abort', onAbort);
    };

    entry.events.once(eventName, onChunk);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Starts warming an external direct media URL into the server's shared 8-connection disk cache
 * in the background so playback starts faster and buffers far ahead for all friends.
 */
export function warmExternalMediaUrl(rawUrl: string): void {
  if (!isAllowedExternalProxyUrl(rawUrl)) return;
  void getOrCreateCacheEntry(rawUrl).catch((err) => {
    logger.warn('external_media_warm_failed', {
      url: rawUrl,
      message: err instanceof Error ? err.message : String(err),
    });
  });
}

/**
 * Returns live caching status for an external media URL (for the Zero-Buffer Bar UI).
 */
export function getExternalMediaCacheStatus(rawUrl: string): ExternalCacheStatusPayload {
  const normalizedUrl = rawUrl.trim();
  const key = urlCacheKey(normalizedUrl);
  const entry = cacheEntries.get(key);
  if (!entry) {
    return {
      url: normalizedUrl,
      state: 'warming',
      totalBytes: 0,
      cachedBytes: 0,
      percent: 0,
      speedBytesPerSec: 0,
      workers: 0,
      contiguousFromStartBytes: 0,
    };
  }

  entry.lastTouchedAt = Date.now();
  const cachedBytes =
    entry.state === 'ready'
      ? entry.totalBytes
      : Math.min(entry.totalBytes, entry.completed.size * EXTERNAL_CACHE_CHUNK_BYTES);
  const percent =
    entry.totalBytes > 0 ? Math.min(100, Math.round((cachedBytes / entry.totalBytes) * 100)) : 0;

  return {
    url: normalizedUrl,
    state: entry.state,
    totalBytes: entry.totalBytes,
    cachedBytes,
    percent,
    speedBytesPerSec: entry.state === 'ready' ? 0 : computeSpeedBytesPerSec(entry),
    workers: entry.activeWorkers,
    contiguousFromStartBytes: computeContiguousBytesFromStart(
      entry.completed,
      entry.totalChunks,
      EXTERNAL_CACHE_CHUNK_BYTES,
      entry.totalBytes
    ),
    error: entry.errorMessage,
  };
}

/**
 * Streams an external media URL through the shared 8-connection server cache with full
 * HTTP 206 Partial Content byte-range support and same-origin headers.
 */
export async function streamExternalMediaThroughCache(
  rawUrl: string,
  req: { headers: http.IncomingHttpHeaders; on: (ev: 'close', cb: () => void) => void },
  res: Response,
  options: { headOnly?: boolean; asDownload?: boolean } = {}
): Promise<void> {
  if (!isAllowedExternalProxyUrl(rawUrl)) {
    res.status(400).json({ error: 'Only public direct video/audio links can be proxied.' });
    return;
  }

  let entry: CacheEntry;
  try {
    entry = await getOrCreateCacheEntry(rawUrl);
  } catch (err) {
    res.status(502).json({
      error: err instanceof Error ? err.message : 'Could not load remote video stream.',
    });
    return;
  }

  const totalSize = entry.totalBytes;
  const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : undefined;
  const parsedRange = parseHttpByteRange(rangeHeader, totalSize);
  const filename = sanitizeDownloadFilename(extractFilenameFromUrl(entry.originalUrl), 'mp4');

  res.setHeader('Content-Type', entry.mimeType);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader(
    'Content-Disposition',
    options.asDownload ? `attachment; filename="${filename}"` : 'inline'
  );

  if (parsedRange.kind === 'invalid') {
    res.status(416);
    res.setHeader('Content-Range', `bytes */${totalSize}`);
    res.end();
    return;
  }

  const startByte = parsedRange.kind === 'valid' ? parsedRange.start : 0;
  const endByte = parsedRange.kind === 'valid' ? parsedRange.end : totalSize - 1;
  const contentLength = endByte - startByte + 1;

  if (parsedRange.kind === 'valid') {
    res.status(206);
    res.setHeader('Content-Range', `bytes ${startByte}-${endByte}/${totalSize}`);
  } else {
    res.status(200);
  }
  res.setHeader('Content-Length', String(contentLength));

  if (options.headOnly) {
    res.end();
    return;
  }

  const firstChunk = Math.floor(startByte / EXTERNAL_CACHE_CHUNK_BYTES);
  const lastChunk = Math.floor(endByte / EXTERNAL_CACHE_CHUNK_BYTES);

  // Immediately prioritize this listener's playback offset and read-ahead window
  addPriorityStart(entry, firstChunk);
  ensureWorkersRunning(entry);

  const clientAbort = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) {
      clientAbort.abort();
    }
  });

  res.flushHeaders();

  const fd = entry.fdPromise ? await entry.fdPromise.catch(() => null) : null;
  if (!fd) {
    res.end();
    return;
  }

  const readBuf = Buffer.allocUnsafe(EXTERNAL_CACHE_CHUNK_BYTES);

  try {
    for (let chunkIdx = firstChunk; chunkIdx <= lastChunk; chunkIdx++) {
      if (clientAbort.signal.aborted || res.writableEnded) break;
      entry.lastTouchedAt = Date.now();

      if (!entry.completed.has(chunkIdx)) {
        await waitForChunk(entry, chunkIdx, clientAbort.signal);
      }
      if (clientAbort.signal.aborted || res.writableEnded) break;

      const chunkStart = chunkIdx * EXTERNAL_CACHE_CHUNK_BYTES;
      const chunkEnd = Math.min(totalSize - 1, chunkStart + EXTERNAL_CACHE_CHUNK_BYTES - 1);
      const sliceStart = Math.max(startByte, chunkStart);
      const sliceEnd = Math.min(endByte, chunkEnd);
      const sliceLen = sliceEnd - sliceStart + 1;

      const { bytesRead } = await fd.read(readBuf, 0, sliceLen, sliceStart);
      if (bytesRead <= 0) break;

      const payload = Buffer.from(readBuf.subarray(0, bytesRead));
      if (!res.write(payload)) {
        await new Promise<void>((resolve) => {
          const onDone = () => {
            res.off('drain', onDone);
            clientAbort.signal.removeEventListener('abort', onDone);
            resolve();
          };
          res.once('drain', onDone);
          clientAbort.signal.addEventListener('abort', onDone, { once: true });
        });
      }
    }
  } catch (err) {
    if (!clientAbort.signal.aborted) {
      logger.warn('external_media_stream_interrupted', {
        url: entry.originalUrl,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  } finally {
    if (!res.writableEnded) {
      res.end();
    }
  }
}

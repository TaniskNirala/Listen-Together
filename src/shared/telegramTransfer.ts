/**
 * Pure planning & telemetry helpers for multi-session, multi-connection parallel Telegram MTProto downloads.
 * Keeps chunk alignment (1 MB / 512 KB MTProto rules), multi-auth-key worker scaling, LIMIT_INVALID fallback,
 * and rolling throughput math deterministic and unit-testable.
 */

export const TELEGRAM_MTPROTO_CHUNK_BYTES = 1024 * 1024; // 1 MB max supported by modern MTProto upload.getFile
export const TELEGRAM_MTPROTO_FALLBACK_CHUNK_BYTES = 512 * 1024; // 512 KB universal fallback if DC returns LIMIT_INVALID
export const TELEGRAM_DEFAULT_WORKER_SESSIONS = 4; // 4 independent MTProto auth_keys bypass ~2 MB/s per-auth-key DC throttling
export const TELEGRAM_SOCKETS_PER_SESSION = 2; // 2 TCP sockets per auth_key (8 sockets across 4 independent auth_keys)
export const TELEGRAM_MAX_PARALLEL_SENDERS = 10;
export const TELEGRAM_PIPELINE_PER_SENDER = 3; // 4 sessions x 2 sockets x 3 pipelined 1 MB chunks = 24 concurrent lanes

export interface TelegramChunkPlan {
  chunkSize: number;
  totalChunks: number;
  sessionCount: number;
  socketsPerSession: number;
  senderCount: number;
  workersPerSender: number;
  totalWorkers: number;
}

/**
 * Computes optimal MTProto multi-session auth-key, socket, and pipelined worker counts for a given file size.
 * Small files use a single session to avoid connection overhead; movies (>=24 MB) open multiple independent
 * bot auth-key sessions so Telegram's per-auth-key rate cap doesn't bottleneck throughput at ~2 MB/s.
 */
export function computeTelegramChunkPlan(
  fileSizeBytes: number,
  options: {
    maxSessions?: number;
    socketsPerSession?: number;
    maxSenders?: number;
    pipelinePerSender?: number;
    chunkSize?: number;
  } = {}
): TelegramChunkPlan {
  const chunkSize = options.chunkSize ?? TELEGRAM_MTPROTO_CHUNK_BYTES;
  const maxSessions = Math.max(
    1,
    Math.min(8, options.maxSessions ?? TELEGRAM_DEFAULT_WORKER_SESSIONS)
  );
  const socketsPerSession = Math.max(
    1,
    Math.min(4, options.socketsPerSession ?? TELEGRAM_SOCKETS_PER_SESSION)
  );
  const maxSenders = Math.max(
    1,
    Math.min(16, options.maxSenders ?? TELEGRAM_MAX_PARALLEL_SENDERS)
  );
  const pipelinePerSender = Math.max(
    1,
    Math.min(6, options.pipelinePerSender ?? TELEGRAM_PIPELINE_PER_SENDER)
  );

  if (!Number.isFinite(fileSizeBytes) || fileSizeBytes <= 0) {
    return {
      chunkSize,
      totalChunks: 0,
      sessionCount: 1,
      socketsPerSession: 1,
      senderCount: 1,
      workersPerSender: 1,
      totalWorkers: 1,
    };
  }

  const totalChunks = Math.ceil(fileSizeBytes / chunkSize);

  let sessionCount = 1;
  let desiredSockets = 1;
  if (fileSizeBytes >= 24 * 1024 * 1024) {
    sessionCount = maxSessions;
    desiredSockets = Math.min(maxSenders, sessionCount * socketsPerSession);
  } else if (fileSizeBytes >= 10 * 1024 * 1024) {
    sessionCount = Math.min(maxSessions, 3);
    desiredSockets = Math.min(maxSenders, sessionCount * socketsPerSession);
  } else if (fileSizeBytes >= 4 * 1024 * 1024) {
    sessionCount = Math.min(maxSessions, 2);
    desiredSockets = Math.min(maxSenders, 4);
  } else if (totalChunks >= 3) {
    sessionCount = 1;
    desiredSockets = Math.min(maxSenders, 2);
  }

  const workersPerSender = totalChunks <= 2 ? 1 : pipelinePerSender;
  const totalWorkers = Math.min(totalChunks, desiredSockets * workersPerSender);
  const senderCount = Math.min(desiredSockets, totalWorkers);
  const finalSessionCount = Math.min(sessionCount, senderCount);
  const finalSocketsPerSession = Math.max(1, Math.ceil(senderCount / finalSessionCount));

  return {
    chunkSize,
    totalChunks,
    sessionCount: finalSessionCount,
    socketsPerSession: finalSocketsPerSession,
    senderCount,
    workersPerSender,
    totalWorkers,
  };
}

/**
 * Detects Telegram MTProto LIMIT_INVALID / OFFSET_INVALID errors when probing 1 MB chunks,
 * signaling an immediate lossless step-down to 512 KB chunks.
 */
export function isTelegramChunkLimitError(err: unknown): boolean {
  if (!err) return false;
  const msg = err instanceof Error ? err.message : String(err);
  return /LIMIT_INVALID|OFFSET_INVALID/i.test(msg);
}

/**
 * Normalizes a Telegram bot token in case env vars include wrapping quotes,
 * a `TELEGRAM_BOT_TOKEN=` prefix, or a `https://api.telegram.org/bot` URL prefix.
 */
export function normalizeTelegramBotToken(raw: string | undefined): string {
  let value = (raw || '').trim();
  if (!value) return '';

  value = value.replace(/^TELEGRAM_(?:EXTRA_)?BOT_TOKENS?\s*=\s*/i, '').trim();

  if (
    (value.startsWith("'") && value.endsWith("'")) ||
    (value.startsWith('"') && value.endsWith('"'))
  ) {
    value = value.slice(1, -1).trim();
  }

  value = value.replace(/^https?:\/\/api\.telegram\.org\/bot/i, '').trim();
  value = value.replace(/^bot(?=\d{5,}:)/i, '').trim();

  return value;
}

/**
 * Parses comma-separated optional extra bot tokens (deduplicated, preserving primary token first).
 */
export function buildTelegramBotTokenList(primaryToken: string, extraTokensCsv = ''): string[] {
  const seen = new Set<string>();
  const tokens: string[] = [];
  const add = (raw: string) => {
    const cleaned = normalizeTelegramBotToken(raw);
    if (!cleaned || seen.has(cleaned)) return;
    seen.add(cleaned);
    tokens.push(cleaned);
  };
  add(primaryToken);
  for (const part of extraTokensCsv.split(/[\s,;]+/)) {
    add(part);
  }
  return tokens;
}

/**
 * Detects Telegram MTProto auth.ImportBotAuthorization rejection due to an invalid/revoked bot token.
 */
export function isTelegramAccessTokenInvalidError(err: unknown): boolean {
  if (!err) return false;
  const msg = formatServerError(err, '');
  return /ACCESS_TOKEN_INVALID|TOKEN_INVALID/i.test(msg);
}

/**
 * Produces an actionable connection error message for UI/logs while preserving root cause codes.
 */
export function formatTelegramConnectError(err: unknown): string {
  const raw = formatServerError(err, 'Could not connect to Telegram MTProto.');
  if (/ACCESS_TOKEN_INVALID|TOKEN_INVALID/i.test(raw)) {
    return 'Telegram rejected TELEGRAM_BOT_TOKEN (ACCESS_TOKEN_INVALID). The bot token was likely revoked, deleted, or pasted with extra characters. Open @BotFather on Telegram to copy or regenerate a fresh token, update TELEGRAM_BOT_TOKEN in your environment (without quotes), and restart.';
  }
  if (/API_ID_INVALID|API_ID_PUBLISHED_FLOOD/i.test(raw)) {
    return `Telegram rejected TELEGRAM_API_ID / TELEGRAM_API_HASH (${raw}). Verify your credentials at my.telegram.org and restart.`;
  }
  return raw;
}

export interface SpeedSample {
  ts: number;
  bytes: number;
}

/**
 * Computes instantaneous throughput (bytes/sec) over a sliding time window (default 4s)
 * so the progress bar reflects live turbo speed instead of lagging behind startup ramp-up.
 */
export function computeRollingDownloadSpeed(
  samples: readonly SpeedSample[],
  nowMs: number,
  windowMs = 4_000
): number {
  const cutoff = nowMs - windowMs;
  let totalBytes = 0;
  let earliest = nowMs;

  for (const s of samples) {
    if (s.ts >= cutoff && s.bytes > 0) {
      totalBytes += s.bytes;
      if (s.ts < earliest) {
        earliest = s.ts;
      }
    }
  }

  if (totalBytes <= 0) return 0;
  const elapsedSec = Math.max(0.5, (nowMs - earliest) / 1000);
  return Math.round(totalBytes / elapsedSec);
}

/**
 * Extracts Telegram MTProto FLOOD_WAIT retry delay in seconds from error objects/messages.
 */
export function parseTelegramFloodWaitSec(err: unknown): number | null {
  if (!err) return null;
  if (typeof err === 'object' && 'seconds' in err) {
    const sec = Number((err as { seconds?: unknown }).seconds);
    if (Number.isFinite(sec) && sec > 0 && sec <= 120) {
      return Math.ceil(sec);
    }
  }
  const msg = err instanceof Error ? err.message : String(err);
  const match = /FLOOD_WAIT_(\d+)/i.exec(msg) || /wait of (\d+) seconds/i.exec(msg);
  if (match) {
    const sec = Number.parseInt(match[1], 10);
    if (Number.isFinite(sec) && sec > 0 && sec <= 120) {
      return sec;
    }
  }
  return null;
}

/**
 * Formats live byte throughput into human-readable download speed (B/s, KB/s, MB/s).
 */
export function formatTelegramTransferSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) {
    return '0 KB/s';
  }
  if (bytesPerSec < 1024) {
    return `${Math.round(bytesPerSec)} B/s`;
  }
  if (bytesPerSec < 1024 * 1024) {
    return `${Math.round(bytesPerSec / 1024)} KB/s`;
  }
  return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
}

export class TelegramTransferCancelledError extends Error {
  constructor(message = 'Telegram download cancelled.') {
    super(message);
    this.name = 'TelegramTransferCancelledError';
  }
}

export interface TelegramTransferGate {
  readonly isPaused: boolean;
  readonly isCancelled: boolean;
  readonly signal: AbortSignal;
  pause: () => boolean;
  resume: () => boolean;
  cancel: (reason?: string) => boolean;
  throwIfCancelled: () => void;
  waitIfPaused: () => Promise<void>;
  sleepInterruptible: (ms: number) => Promise<void>;
}

/**
 * Coordinates pause, resume, and immediate cancellation across parallel MTProto workers
 * and ffmpeg remuxing without discarding already-downloaded chunks.
 */
export function createTelegramTransferGate(): TelegramTransferGate {
  let paused = false;
  let cancelled = false;
  let cancelReason = 'Telegram download cancelled.';
  const abortController = new AbortController();
  const waiters = new Set<() => void>();

  const wakeAll = () => {
    for (const resolve of waiters) {
      resolve();
    }
    waiters.clear();
  };

  const throwIfCancelled = () => {
    if (cancelled) {
      throw new TelegramTransferCancelledError(cancelReason);
    }
  };

  return {
    get isPaused() {
      return paused;
    },
    get isCancelled() {
      return cancelled;
    },
    get signal() {
      return abortController.signal;
    },
    pause() {
      if (cancelled || paused) return false;
      paused = true;
      return true;
    },
    resume() {
      if (cancelled || !paused) return false;
      paused = false;
      wakeAll();
      return true;
    },
    cancel(reason) {
      if (cancelled) return false;
      cancelled = true;
      paused = false;
      if (reason) cancelReason = reason;
      abortController.abort(new TelegramTransferCancelledError(cancelReason));
      wakeAll();
      return true;
    },
    throwIfCancelled,
    async waitIfPaused() {
      throwIfCancelled();
      while (paused && !cancelled) {
        await new Promise<void>((resolve) => {
          waiters.add(resolve);
        });
      }
      throwIfCancelled();
    },
    async sleepInterruptible(ms: number) {
      throwIfCancelled();
      if (ms <= 0) return;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          waiters.delete(onWake);
          resolve();
        }, ms);
        const onWake = () => {
          clearTimeout(timer);
          waiters.delete(onWake);
          resolve();
        };
        waiters.add(onWake);
      });
      throwIfCancelled();
    },
  };
}

/**
 * Races an async network/IO promise against transfer cancellation (`gate.signal`)
 * and an optional hard timeout so hung MTProto sockets never trap downloads or Cancel clicks.
 */
export function raceWithGateAndTimeout<T>(
  promise: Promise<T>,
  options: {
    gate: TelegramTransferGate;
    timeoutMs?: number;
    label?: string;
  }
): Promise<T> {
  const { gate, timeoutMs = 0, label = 'Telegram operation' } = options;
  if (gate.isCancelled) {
    return Promise.reject(new TelegramTransferCancelledError());
  }

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      gate.signal.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new TelegramTransferCancelledError());
    };

    gate.signal.addEventListener('abort', onAbort, { once: true });

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error(`${label} timed out after ${Math.max(1, Math.round(timeoutMs / 1000))}s.`));
      }, timeoutMs);
    }

    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (gate.isCancelled) {
          reject(new TelegramTransferCancelledError());
        } else {
          resolve(value);
        }
      },
      (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (gate.isCancelled) {
          reject(new TelegramTransferCancelledError());
        } else {
          reject(err);
        }
      }
    );
  });
}

export interface TelegramDcOptionLike {
  id: number;
  ipAddress: string;
  port: number;
  ipv6?: boolean;
  mediaOnly?: boolean;
  tcpoOnly?: boolean;
  cdn?: boolean;
  thisPortOnly?: boolean;
}

export interface TelegramDcEndpoint {
  id: number;
  ipAddress: string;
  port: number;
  mediaOnly: boolean;
  tcpoOnly: boolean;
}

/**
 * Selects and orders Telegram DC endpoints from `help.Config.dcOptions`.
 * GramJS's default `getDC()` ignores flags (tcpoOnly, cdn, mediaOnly) and hardcodes port 443,
 * which can route file transfers to broken/CDN endpoints or block port-80 TCP connections.
 */
export function selectTelegramDcCandidates(
  dcOptions: readonly TelegramDcOptionLike[],
  dcId: number,
  options: {
    useIpv6?: boolean;
    preferObfuscated?: boolean;
  } = {}
): TelegramDcEndpoint[] {
  const useIpv6 = Boolean(options.useIpv6);
  const preferObfuscated = Boolean(options.preferObfuscated);

  const matching = dcOptions.filter(
    (opt) =>
      opt.id === dcId &&
      Boolean(opt.ipv6) === useIpv6 &&
      !opt.cdn &&
      typeof opt.ipAddress === 'string' &&
      opt.ipAddress.length > 0
  );

  // If not using obfuscated transport, exclude tcpoOnly entries unless no standard entries exist.
  const hasStandard = matching.some((opt) => !opt.tcpoOnly);
  const filtered =
    !preferObfuscated && hasStandard ? matching.filter((opt) => !opt.tcpoOnly) : matching;

  // Prefer regular DCs first (support both auth & download), then mediaOnly (-1) DCs as fallback
  const ordered = [
    ...filtered.filter((opt) => !opt.mediaOnly),
    ...filtered.filter((opt) => Boolean(opt.mediaOnly)),
  ];

  const endpoints: TelegramDcEndpoint[] = [];
  const seen = new Set<string>();
  const pushEndpoint = (opt: TelegramDcOptionLike, port: number) => {
    if (!Number.isFinite(port) || port <= 0) return;
    const key = `${opt.ipAddress}:${port}`;
    if (seen.has(key)) return;
    seen.add(key);
    endpoints.push({
      id: opt.id,
      ipAddress: opt.ipAddress,
      port,
      mediaOnly: Boolean(opt.mediaOnly),
      tcpoOnly: Boolean(opt.tcpoOnly),
    });
  };

  for (const opt of ordered) {
    const primaryPort = Number(opt.port) || 443;
    pushEndpoint(opt, primaryPort);
    if (!opt.thisPortOnly) {
      if (primaryPort !== 80) pushEndpoint(opt, 80);
      if (primaryPort !== 443) pushEndpoint(opt, 443);
    }
  }

  return endpoints;
}

export interface RuntimeDownloadCaps {
  maxSessions: number;
  socketsPerSession: number;
  maxSenders: number;
  pipelinePerSender: number;
  preferredChunkSize: number;
}

/**
 * Bounds MTProto concurrency safely for low-RAM hosts (e.g. 512 MB / 0.1 vCPU containers)
 * while still allowing multi-bot scaling when distinct extra bot tokens are configured.
 */
export function computeSafeRuntimeDownloadLimits(options: {
  botTokenCount: number;
  allowExtraSessions?: boolean;
  configuredWorkerSessions?: number;
  configuredParallelSenders?: number;
  configuredPipelineDepth?: number;
  chunkSizeBytes?: number;
}): RuntimeDownloadCaps {
  const botTokens = Math.max(1, Math.floor(options.botTokenCount || 1));
  const hasExtraBotTokens = botTokens > 1 && options.allowExtraSessions !== false;

  const preferredChunkSize =
    options.chunkSizeBytes && options.chunkSizeBytes > 0
      ? options.chunkSizeBytes
      : TELEGRAM_MTPROTO_FALLBACK_CHUNK_BYTES;

  if (!hasExtraBotTokens) {
    const maxSenders = Math.max(1, Math.min(2, options.configuredParallelSenders ?? 2));
    const pipelinePerSender = Math.max(1, Math.min(2, options.configuredPipelineDepth ?? 2));
    return {
      maxSessions: 1,
      socketsPerSession: maxSenders,
      maxSenders,
      pipelinePerSender,
      preferredChunkSize,
    };
  }

  const maxSessions = Math.max(
    1,
    Math.min(botTokens, 4, options.configuredWorkerSessions ?? botTokens)
  );
  const maxSenders = Math.max(
    maxSessions,
    Math.min(8, maxSessions * 2, options.configuredParallelSenders ?? maxSessions * 2)
  );
  const socketsPerSession = Math.max(1, Math.min(2, Math.floor(maxSenders / maxSessions) || 1));
  const pipelinePerSender = Math.max(1, Math.min(2, options.configuredPipelineDepth ?? 2));

  return {
    maxSessions,
    socketsPerSession,
    maxSenders,
    pipelinePerSender,
    preferredChunkSize,
  };
}

/**
 * Extracts error messages and codes from Error, AggregateError, and nested cause chains
 * so Node Dual-Stack / pg connection errors never appear blank (message: "").
 */
export function collectErrorDetails(
  err: unknown,
  depth = 0,
  seen = new Set<unknown>()
): { messages: string[]; codes: string[] } {
  const messages: string[] = [];
  const codes: string[] = [];
  if (!err || depth > 4 || seen.has(err)) {
    return { messages, codes };
  }
  seen.add(err);

  if (typeof err === 'string') {
    const trimmed = err.trim();
    if (trimmed) messages.push(trimmed);
    return { messages, codes };
  }

  if (typeof err === 'object') {
    const obj = err as {
      message?: unknown;
      code?: unknown;
      name?: unknown;
      errors?: unknown;
      cause?: unknown;
    };
    if (typeof obj.code === 'string' && obj.code.trim()) {
      codes.push(obj.code.trim());
    }
    if (typeof obj.message === 'string' && obj.message.trim()) {
      messages.push(obj.message.trim());
    }
    if (Array.isArray(obj.errors)) {
      for (const nested of obj.errors) {
        const sub = collectErrorDetails(nested, depth + 1, seen);
        messages.push(...sub.messages);
        codes.push(...sub.codes);
      }
    }
    if (obj.cause !== undefined) {
      const sub = collectErrorDetails(obj.cause, depth + 1, seen);
      messages.push(...sub.messages);
      codes.push(...sub.codes);
    }
    if (messages.length === 0 && typeof obj.name === 'string' && obj.name.trim()) {
      messages.push(codes.length > 0 ? `${obj.name.trim()} (${codes[0]})` : obj.name.trim());
    }
  } else {
    const str = String(err).trim();
    if (str) messages.push(str);
  }

  return {
    messages: Array.from(new Set(messages)),
    codes: Array.from(new Set(codes)),
  };
}

export function formatServerError(err: unknown, fallback = 'Unknown server error'): string {
  const { messages, codes } = collectErrorDetails(err);
  if (messages.length > 0) {
    return messages.join('; ');
  }
  if (codes.length > 0) {
    return codes.join(', ');
  }
  return fallback;
}

/**
 * Formats primary + fallback MTProto failure reasons without burying the primary root cause
 * behind a generic stall message when both fail.
 */
export function formatTelegramTransferFailure(
  primaryErr: unknown,
  fallbackErr?: unknown
): string {
  const primaryMsg = primaryErr ? formatServerError(primaryErr, '') : '';
  const fallbackMsg = fallbackErr ? formatServerError(fallbackErr, '') : '';

  if (!primaryMsg && !fallbackMsg) {
    return 'Telegram download failed.';
  }
  if (!primaryMsg) {
    return fallbackMsg;
  }
  if (!fallbackMsg || fallbackMsg === primaryMsg) {
    return primaryMsg;
  }

  const isGenericStall = /Telegram download stalled \(no bytes received/i.test(fallbackMsg);
  if (isGenericStall) {
    return `${primaryMsg} Fallback stream also stalled before receiving bytes.`;
  }
  return `${primaryMsg} (Fallback: ${fallbackMsg})`;
}

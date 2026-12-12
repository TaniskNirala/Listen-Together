/**
 * Pure planning & telemetry helpers for multi-connection parallel Telegram MTProto downloads.
 * Keeps chunk alignment (4 KB / 512 KB MTProto rules), worker scaling, and rolling throughput
 * math deterministic and unit-testable.
 */

export const TELEGRAM_MTPROTO_CHUNK_BYTES = 512 * 1024; // 512 KB max universally supported by Telegram upload.getFile
export const TELEGRAM_MAX_PARALLEL_SENDERS = 10;
export const TELEGRAM_PIPELINE_PER_SENDER = 3; // 10 senders x 3 pipelined requests = 30 concurrent 512 KB chunks (15 MB in flight)

export interface TelegramChunkPlan {
  chunkSize: number;
  totalChunks: number;
  senderCount: number;
  workersPerSender: number;
  totalWorkers: number;
}

/**
 * Computes optimal MTProto parallel sender and pipelined worker counts for a given file size.
 * Small files use fewer connections to avoid connection-setup overhead; large movies (>=24 MB)
 * open the full 10-connection / 30-worker turbo pipeline.
 */
export function computeTelegramChunkPlan(
  fileSizeBytes: number,
  options: { maxSenders?: number; pipelinePerSender?: number; chunkSize?: number } = {}
): TelegramChunkPlan {
  const chunkSize = options.chunkSize ?? TELEGRAM_MTPROTO_CHUNK_BYTES;
  const maxSenders = Math.max(1, Math.min(16, options.maxSenders ?? TELEGRAM_MAX_PARALLEL_SENDERS));
  const pipelinePerSender = Math.max(
    1,
    Math.min(6, options.pipelinePerSender ?? TELEGRAM_PIPELINE_PER_SENDER)
  );

  if (!Number.isFinite(fileSizeBytes) || fileSizeBytes <= 0) {
    return {
      chunkSize,
      totalChunks: 0,
      senderCount: 1,
      workersPerSender: 1,
      totalWorkers: 1,
    };
  }

  const totalChunks = Math.ceil(fileSizeBytes / chunkSize);

  let senderCount = 1;
  if (totalChunks >= 48) {
    senderCount = maxSenders; // >= 24 MB: full multi-DC-socket turbo pool (default 10 senders)
  } else if (totalChunks >= 20) {
    senderCount = Math.min(maxSenders, 6);
  } else if (totalChunks >= 8) {
    senderCount = Math.min(maxSenders, 4);
  } else if (totalChunks >= 3) {
    senderCount = Math.min(maxSenders, 2);
  }

  const workersPerSender = totalChunks <= 2 ? 1 : pipelinePerSender;
  const totalWorkers = Math.min(totalChunks, senderCount * workersPerSender);

  return {
    chunkSize,
    totalChunks,
    senderCount: Math.min(senderCount, totalWorkers),
    workersPerSender,
    totalWorkers,
  };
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

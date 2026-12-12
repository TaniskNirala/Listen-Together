import { isSafeDirectMediaUrl } from './directMedia';

export const EXTERNAL_PROXY_STREAM_PATH = '/api/media/external/stream';
export const EXTERNAL_PROXY_STATUS_PATH = '/api/media/external/status';
export const EXTERNAL_PROXY_WARM_PATH = '/api/media/external/warm';

/** Default 512 KB chunk size tuned to maximize parallel throughput on throttled hosts. */
export const EXTERNAL_CACHE_CHUNK_BYTES = 512 * 1024;

/** Default number of parallel HTTP/1.1 keep-alive workers fetching chunks into shared cache. */
export const EXTERNAL_CACHE_DEFAULT_CONCURRENCY = 16;

/** Upper bound for optional EXTERNAL_CACHE_CONCURRENCY override. */
export const EXTERNAL_CACHE_MAX_CONCURRENCY = 24;

/** Minimum lanes retained even if an upstream host returns HTTP 429/503 rate limits. */
export const EXTERNAL_CACHE_MIN_CONCURRENCY = 4;

/** Number of chunks ahead of an active playhead request prioritized above background fill. */
export const EXTERNAL_CACHE_READAHEAD_CHUNKS = 40; // 20 MB ahead (~35-50s of 720p video)

/**
 * Checks whether an IPv4 or IPv6 address belongs to loopback, private LAN,
 * CGNAT, link-local / cloud metadata, multicast, or unspecified address space.
 * Used to block SSRF before opening any outbound server socket.
 */
export function isPrivateOrReservedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase();
  if (!ip) return true;

  // Handle IPv4-mapped IPv6 addresses like ::ffff:127.0.0.1 or ::ffff:169.254.169.254
  const v4Mapped = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(ip);
  if (v4Mapped) {
    return isPrivateOrReservedIp(v4Mapped[1]);
  }

  // Handle IPv4-mapped hex IPv6 like ::ffff:7f00:0001
  const v4HexMapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(ip);
  if (v4HexMapped) {
    const hi = Number.parseInt(v4HexMapped[1], 16);
    const lo = Number.parseInt(v4HexMapped[2], 16);
    const dotted = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    return isPrivateOrReservedIp(dotted);
  }

  // IPv4 dotted quad
  const v4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (v4Match) {
    const octets = v4Match.slice(1).map((n) => Number.parseInt(n, 10));
    if (octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) {
      return true;
    }
    const [a, b] = octets;
    if (a === 0) return true; // 0.0.0.0/8 unspecified
    if (a === 10) return true; // 10.0.0.0/8 private
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 private
    if (a === 192 && b === 0 && octets[2] === 0) return true; // 192.0.0.0/24 IETF
    if (a === 192 && b === 0 && octets[2] === 2) return true; // TEST-NET-1
    if (a === 192 && b === 168) return true; // 192.168.0.0/16 private
    if (a === 198 && (b === 18 || b === 19)) return true; // benchmark
    if (a >= 224) return true; // multicast & reserved (224.0.0.0+)
    return false;
  }

  // IPv6
  if (ip.includes(':')) {
    const clean = ip.split('%')[0]; // strip zone id if present
    if (clean === '::' || clean === '::1') return true;
    // Strip leading zeros of first hextet
    const firstHextet = clean.split(':')[0] || '0';
    const firstVal = Number.parseInt(firstHextet, 16);
    if (!Number.isFinite(firstVal)) return true;
    // fc00::/7 unique local address (fc00..fdff)
    if ((firstVal & 0xfe00) === 0xfc00) return true;
    // fe80::/10 link-local (fe80..febf)
    if ((firstVal & 0xffc0) === 0xfe80) return true;
    // fec0::/10 site-local deprecated
    if ((firstVal & 0xffc0) === 0xfec0) return true;
    // ff00::/8 multicast
    if ((firstVal & 0xff00) === 0xff00) return true;
    // 2001:db8::/32 documentation
    if (clean.startsWith('2001:db8:')) return true;
    return false;
  }

  // Unrecognized format -> fail closed
  return true;
}

/**
 * Validates external URL syntax & host before DNS resolution.
 */
export function isAllowedExternalProxyUrl(rawUrl: string | null | undefined): boolean {
  if (!rawUrl || !isSafeDirectMediaUrl(rawUrl)) return false;
  const trimmed = rawUrl.trim();
  if (!/^https?:\/\//i.test(trimmed)) return false;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;

  const port = parsed.port ? Number.parseInt(parsed.port, 10) : null;
  if (port !== null && port !== 80 && port !== 443) {
    return false;
  }

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    return false;
  }

  // If the hostname itself is a raw IP literal, verify it is public immediately
  const bareHost = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(bareHost) || bareHost.includes(':')) {
    return !isPrivateOrReservedIp(bareHost);
  }

  if (!host.includes('.')) return false;
  return true;
}

export function buildExternalProxyStreamUrl(
  remoteUrl: string,
  options?: { download?: boolean }
): string {
  const params = new URLSearchParams({ url: remoteUrl });
  if (options?.download) {
    params.set('download', '1');
  }
  return `${EXTERNAL_PROXY_STREAM_PATH}?${params.toString()}`;
}

export function buildExternalProxyStatusUrl(remoteUrl: string): string {
  const params = new URLSearchParams({ url: remoteUrl });
  return `${EXTERNAL_PROXY_STATUS_PATH}?${params.toString()}`;
}

export interface ChunkScheduleInput {
  totalChunks: number;
  completed: ReadonlySet<number>;
  inFlight: ReadonlySet<number>;
  priorityStarts: readonly number[];
  readaheadChunks?: number;
}

/**
 * Picks the next best chunk index to download so:
 * 1. Startup metadata chunks (chunk 0, 1 and last 2 chunks for MP4 moov atom) load first.
 * 2. Active playback / seek positions + their forward read-ahead window load immediately next.
 * 3. Remaining chunks fill sequentially in the background until 100% cached.
 */
export function pickNextChunkIndex(input: ChunkScheduleInput): number | null {
  const { totalChunks, completed, inFlight, priorityStarts } = input;
  const readahead = input.readaheadChunks ?? EXTERNAL_CACHE_READAHEAD_CHUNKS;

  if (totalChunks <= 0) return null;

  const isNeeded = (idx: number): boolean =>
    idx >= 0 && idx < totalChunks && !completed.has(idx) && !inFlight.has(idx);

  // 1. Metadata bootstrap: first 2 chunks and last 2 chunks (covers faststart & tail moov MP4s)
  const bootstrapIndices = [0, 1, totalChunks - 1, totalChunks - 2];
  for (const idx of bootstrapIndices) {
    if (isNeeded(idx)) return idx;
  }

  // 2. Active playhead / seek priority windows (closest chunks first)
  for (const startIdx of priorityStarts) {
    const clampedStart = Math.max(0, Math.min(totalChunks - 1, startIdx));
    const endIdx = Math.min(totalChunks - 1, clampedStart + readahead);
    for (let idx = clampedStart; idx <= endIdx; idx++) {
      if (isNeeded(idx)) return idx;
    }
  }

  // 3. Background full-file fill starting from chunk 0
  for (let idx = 0; idx < totalChunks; idx++) {
    if (isNeeded(idx)) return idx;
  }

  return null;
}

export interface ExternalCacheStatusPayload {
  url: string;
  state: 'warming' | 'caching' | 'ready' | 'error';
  totalBytes: number;
  cachedBytes: number;
  percent: number;
  speedBytesPerSec: number;
  workers: number;
  contiguousFromStartBytes: number;
  error?: string;
}

/**
 * Counts how many contiguous bytes starting from byte 0 are already present in cache.
 */
export function computeContiguousBytesFromStart(
  completed: ReadonlySet<number>,
  totalChunks: number,
  chunkBytes: number,
  totalBytes: number
): number {
  let contiguousChunks = 0;
  while (contiguousChunks < totalChunks && completed.has(contiguousChunks)) {
    contiguousChunks++;
  }
  return Math.min(totalBytes, contiguousChunks * chunkBytes);
}

/**
 * Gracefully scales down parallel HTTP lanes when an upstream host returns HTTP 429/503
 * per-IP connection throttling, keeping at least EXTERNAL_CACHE_MIN_CONCURRENCY active.
 */
export function computeAdaptiveConcurrencyStepDown(currentLimit: number): number {
  if (!Number.isFinite(currentLimit)) return EXTERNAL_CACHE_MIN_CONCURRENCY;
  const reduced = Math.floor(currentLimit * 0.75);
  return Math.max(EXTERNAL_CACHE_MIN_CONCURRENCY, Math.min(currentLimit - 1, reduced));
}

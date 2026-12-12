import type { Track } from './types';

export type DirectMediaKind = 'video' | 'audio';

export const DIRECT_MEDIA_ID_PREFIX = 'dm_';
export const DIRECT_MEDIA_ID_REGEX = /^dm_[a-f0-9]{12}$/;
export const UPLOADED_MEDIA_ID_PREFIX = 'up_';
export const UPLOADED_MEDIA_ID_REGEX = /^up_[a-f0-9]{12}$/;
export const UPLOADED_MEDIA_URL_REGEX = /^\/api\/media\/up_[a-f0-9]{12}$/;
export const UPLOADED_MEDIA_H264_COMPAT_URL_REGEX =
  /^\/api\/media\/up_[a-f0-9]{12}\/h264(?:\?start=\d{1,5})?$/;
export const LOCAL_FILE_MEDIA_ID_PREFIX = 'lf_';
export const LOCAL_FILE_MEDIA_ID_REGEX = /^lf_[a-f0-9]{12}$/;
export const LOCAL_FILE_MEDIA_URL_REGEX = /^local-file:\/\/lf_[a-f0-9]{12}$/;
export const YOUTUBE_ID_STRICT_REGEX = /^[a-zA-Z0-9_-]{11}$/;

const DIRECT_VIDEO_EXTENSIONS = new Set(['mp4', 'm4v', 'mkv', 'webm', 'mov', 'ogv']);
const DIRECT_AUDIO_EXTENSIONS = new Set(['mp3', 'm4a', 'ogg', 'oga', 'wav', 'flac', 'aac', 'opus']);

export interface ParsedDirectMediaUrl {
  mediaId: string;
  canonicalUrl: string;
  title: string;
  artist: string;
  extension: string;
  mediaKind: DirectMediaKind;
}

export function isDirectMediaId(id: string | null | undefined): boolean {
  return Boolean(id && DIRECT_MEDIA_ID_REGEX.test(id));
}

export function isUploadedMediaId(id: string | null | undefined): boolean {
  return Boolean(id && UPLOADED_MEDIA_ID_REGEX.test(id));
}

export function isUploadedMediaUrl(raw: string | null | undefined): boolean {
  return Boolean(raw && UPLOADED_MEDIA_URL_REGEX.test(raw.trim()));
}

export function isUploadedMediaCompatUrl(raw: string | null | undefined): boolean {
  return Boolean(raw && UPLOADED_MEDIA_H264_COMPAT_URL_REGEX.test(raw.trim()));
}

export function isLocalFileMediaId(id: string | null | undefined): boolean {
  return Boolean(id && LOCAL_FILE_MEDIA_ID_REGEX.test(id));
}

export function isLocalFileMediaUrl(raw: string | null | undefined): boolean {
  return Boolean(raw && LOCAL_FILE_MEDIA_URL_REGEX.test(raw.trim()));
}

export function isValidTrackMediaId(id: string | null | undefined): boolean {
  return Boolean(
    id &&
      (YOUTUBE_ID_STRICT_REGEX.test(id) ||
        DIRECT_MEDIA_ID_REGEX.test(id) ||
        UPLOADED_MEDIA_ID_REGEX.test(id) ||
        LOCAL_FILE_MEDIA_ID_REGEX.test(id))
  );
}

export function isDirectMediaTrack(
  track: Pick<Track, 'source' | 'youtubeId' | 'sourceUrl'> | null | undefined
): boolean {
  if (!track) return false;
  return (
    track.source === 'direct' ||
    isDirectMediaId(track.youtubeId) ||
    isUploadedMediaId(track.youtubeId) ||
    isLocalFileMediaId(track.youtubeId)
  );
}

/**
 * Checks whether a hostname refers to a loopback, private LAN, link-local,
 * cloud metadata, or local-only address that must never be accepted.
 */
function isBlockedOrPrivateHost(rawHost: string): boolean {
  const host = rawHost.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;

  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal' ||
    host === '0.0.0.0' ||
    host === '::' ||
    host === '::1'
  ) {
    return true;
  }

  // Reject single-label hostnames (no dot) and IPv6 literals targeting private/link-local/loopback space
  if (host.includes(':')) {
    const normalized = host.toLowerCase();
    if (
      normalized === '::1' ||
      normalized === '::' ||
      normalized.startsWith('fe80:') ||
      normalized.startsWith('fc') ||
      normalized.startsWith('fd') ||
      normalized.startsWith('::ffff:')
    ) {
      return true;
    }
    return false;
  }

  // Numeric IPv4 check (including dotted decimal)
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    const octets = ipv4Match.slice(1).map((n) => Number(n));
    if (octets.some((o) => o < 0 || o > 255)) return true;
    const [a, b] = octets;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }

  // Reject integer/hex/octal encoded IPv4 tricks (e.g. 2130706433 or 0x7f000001)
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(host)) {
    return true;
  }

  // Public web hostnames must have at least one dot
  if (!host.includes('.')) {
    return true;
  }

  return false;
}

/**
 * Validates that a direct media URL is a same-origin uploaded media route (`/api/media/up_<12hex>`),
 * a local-file sync marker (`local-file://lf_<12hex>`), or a safe public http/https URL.
 */
export function isSafeDirectMediaUrl(raw: string | null | undefined): boolean {
  if (!raw) return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  if (isUploadedMediaUrl(trimmed)) return true;
  if (isUploadedMediaCompatUrl(trimmed)) return true;
  if (isLocalFileMediaUrl(trimmed)) return true;
  if (trimmed.startsWith('/api/media/external/stream?')) {
    try {
      const parsedProxy = new URL(trimmed, 'https://pulseroom.local');
      if (parsedProxy.pathname !== '/api/media/external/stream') return false;
      const innerUrl = parsedProxy.searchParams.get('url');
      if (!innerUrl || innerUrl.startsWith('/api/')) return false;
      return isSafeDirectMediaUrl(innerUrl);
    } catch {
      return false;
    }
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    if (parsed.username || parsed.password) return false;
    if (isBlockedOrPrivateHost(parsed.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Deterministic 48-bit hex hash (12 hex chars) producing a stable `dm_<hex>` ID
 * usable across both Node.js and browsers without crypto runtime differences.
 */
export function buildDirectMediaId(canonicalUrl: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < canonicalUrl.length; i += 1) {
    const c = canonicalUrl.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ ((c + i) & 0xff), 0x85ebca6b) >>> 0;
  }
  const part1 = h1.toString(16).padStart(8, '0');
  const part2 = (h2 >>> 16).toString(16).padStart(4, '0');
  return `${DIRECT_MEDIA_ID_PREFIX}${part1}${part2}`;
}

function extractExtensionFromPath(pathname: string): string | null {
  const segments = pathname.split('/').filter(Boolean);
  const lastSegment = segments[segments.length - 1] || '';
  const match = /\.([a-z0-9]{2,5})$/i.exec(lastSegment);
  if (!match) return null;
  return match[1].toLowerCase();
}

function buildHumanTitleFromPath(pathname: string, fallbackHost: string): string {
  const segments = pathname.split('/').filter(Boolean);
  const rawFilename = segments[segments.length - 1] || '';
  let decoded = rawFilename;
  try {
    decoded = decodeURIComponent(rawFilename);
  } catch {
    // keep raw filename on malformed percent encoding
  }
  const withoutExt = decoded.replace(/\.[a-z0-9]{2,5}$/i, '');
  const cleaned = withoutExt
    .replace(/[_+.]+/g, ' ')
    .replace(/\s*-\s*/g, ' - ')
    .replace(/\s+/g, ' ')
    .trim();

  if (cleaned.length >= 2) {
    return cleaned.slice(0, 160);
  }
  return `Video from ${fallbackHost}`.slice(0, 160);
}

/**
 * Parses a direct video/audio file URL (e.g., https://st86.febspot.com/.../3643890_720p.mp4)
 * into sanitized track metadata. Returns null if the URL is unsafe or not a direct media file.
 */
export function parseDirectMediaUrl(raw: string): ParsedDirectMediaUrl | null {
  if (!isSafeDirectMediaUrl(raw)) return null;
  const parsed = new URL(raw.trim());

  const ext = extractExtensionFromPath(parsed.pathname);
  if (!ext) return null;

  let mediaKind: DirectMediaKind | null = null;
  if (DIRECT_VIDEO_EXTENSIONS.has(ext)) {
    mediaKind = 'video';
  } else if (DIRECT_AUDIO_EXTENSIONS.has(ext)) {
    mediaKind = 'audio';
  }
  if (!mediaKind) return null;

  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  const canonicalUrl = parsed.toString();
  const title = buildHumanTitleFromPath(parsed.pathname, host);

  return {
    mediaId: buildDirectMediaId(canonicalUrl),
    canonicalUrl,
    title,
    artist: host.slice(0, 120),
    extension: ext,
    mediaKind,
  };
}

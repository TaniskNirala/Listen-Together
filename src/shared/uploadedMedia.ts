import type { DirectMediaKind } from './directMedia';

export interface UploadedMediaFormat {
  extension: string;
  mimeType: string;
  mediaKind: DirectMediaKind;
}

export const UPLOADED_MEDIA_FORMATS: Record<string, UploadedMediaFormat> = {
  mp4: { extension: 'mp4', mimeType: 'video/mp4', mediaKind: 'video' },
  m4v: { extension: 'm4v', mimeType: 'video/mp4', mediaKind: 'video' },
  mkv: { extension: 'mkv', mimeType: 'video/x-matroska', mediaKind: 'video' },
  webm: { extension: 'webm', mimeType: 'video/webm', mediaKind: 'video' },
  mov: { extension: 'mov', mimeType: 'video/quicktime', mediaKind: 'video' },
  ogv: { extension: 'ogv', mimeType: 'video/ogg', mediaKind: 'video' },
  mp3: { extension: 'mp3', mimeType: 'audio/mpeg', mediaKind: 'audio' },
  m4a: { extension: 'm4a', mimeType: 'audio/mp4', mediaKind: 'audio' },
  ogg: { extension: 'ogg', mimeType: 'audio/ogg', mediaKind: 'audio' },
  oga: { extension: 'oga', mimeType: 'audio/ogg', mediaKind: 'audio' },
  wav: { extension: 'wav', mimeType: 'audio/wav', mediaKind: 'audio' },
  flac: { extension: 'flac', mimeType: 'audio/flac', mediaKind: 'audio' },
  aac: { extension: 'aac', mimeType: 'audio/aac', mediaKind: 'audio' },
  opus: { extension: 'opus', mimeType: 'audio/ogg', mediaKind: 'audio' },
};

export const UPLOAD_ACCEPT_ATTR =
  '.mp4,.m4v,.mkv,.webm,.mov,.ogv,.mp3,.m4a,.ogg,.oga,.wav,.flac,.aac,.opus,video/mp4,video/x-matroska,video/webm,video/quicktime,video/ogg,audio/*';

export interface UploadedMediaDescriptor extends UploadedMediaFormat {
  sanitizedFilename: string;
  suggestedTitle: string;
}

export interface UploadedMediaRecord {
  id: string;
  roomCode: string;
  originalFilename: string;
  title: string;
  extension: string;
  mimeType: string;
  mediaKind: DirectMediaKind;
  sizeBytes: number;
  durationSec: number;
  uploadedByUserId: number | null;
  uploadedByUsername: string;
  sourceUrl: string;
  createdAt: string;
}

export type ParsedByteRange =
  | { kind: 'none' }
  | { kind: 'invalid' }
  | { kind: 'valid'; start: number; end: number; chunkSize: number };

/**
 * Strips path separators and control characters from an untrusted filename.
 */
export function sanitizeUploadFilename(rawFilename: string): string {
  const base = rawFilename.split(/[/\\]/).pop() ?? '';
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, '')
    .trim();
  return cleaned.slice(0, 180);
}

/**
 * Derives a clean, readable title from an uploaded filename or custom override.
 */
export function buildUploadedMediaTitle(rawFilename: string, customTitle?: string | null): string {
  const custom = (customTitle || '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (custom.length >= 1) {
    return custom.slice(0, 160);
  }

  const safeName = sanitizeUploadFilename(rawFilename);
  const withoutExt = safeName.replace(/\.[a-z0-9]{2,5}$/i, '');
  const cleaned = withoutExt
    .replace(/[_+.]+/g, ' ')
    .replace(/\s*-\s*/g, ' - ')
    .replace(/\s+/g, ' ')
    .trim();
  if (cleaned.length >= 1) {
    return cleaned.slice(0, 160);
  }
  return 'Uploaded video';
}

/**
 * Validates an uploaded filename against the supported video/audio extension allowlist.
 */
export function resolveUploadedMediaDescriptor(
  rawFilename: string,
  customTitle?: string | null
): UploadedMediaDescriptor | null {
  const sanitizedFilename = sanitizeUploadFilename(rawFilename);
  if (!sanitizedFilename) return null;

  const extMatch = /\.([a-z0-9]{2,5})$/i.exec(sanitizedFilename);
  if (!extMatch) return null;

  const ext = extMatch[1].toLowerCase();
  const format = UPLOADED_MEDIA_FORMATS[ext];
  if (!format) return null;

  return {
    ...format,
    sanitizedFilename,
    suggestedTitle: buildUploadedMediaTitle(sanitizedFilename, customTitle),
  };
}

function asciiAt(bytes: Uint8Array, offset: number, expected: string): boolean {
  if (offset < 0 || bytes.length < offset + expected.length) return false;
  for (let i = 0; i < expected.length; i += 1) {
    if (bytes[offset + i] !== expected.charCodeAt(i)) return false;
  }
  return true;
}

function looksLikeTextMarkupOrExecutable(bytes: Uint8Array): boolean {
  if (bytes.length === 0) return true;

  // Reject ELF binaries (\x7fELF) and Windows PE executables (MZ)
  if (
    (bytes.length >= 4 &&
      bytes[0] === 0x7f &&
      bytes[1] === 0x45 &&
      bytes[2] === 0x4c &&
      bytes[3] === 0x46) ||
    (bytes.length >= 2 && bytes[0] === 0x4d && bytes[1] === 0x5a)
  ) {
    return true;
  }

  // Reject shebang scripts (#!)
  if (bytes.length >= 2 && bytes[0] === 0x23 && bytes[1] === 0x21) {
    return true;
  }

  // Reject HTML / SVG / XML / script payloads after optional UTF-8 BOM or whitespace
  let i = 0;
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    i = 3;
  }
  while (i < bytes.length && (bytes[i] === 0x20 || bytes[i] === 0x09 || bytes[i] === 0x0a || bytes[i] === 0x0d)) {
    i += 1;
  }
  if (i < bytes.length && bytes[i] === 0x3c) {
    return true;
  }

  return false;
}

/**
 * Inspects the leading container bytes of an uploaded media file to ensure it matches
 * a valid audio/video container signature for the declared extension and is not disguised HTML/script/binary.
 */
export function validateMediaMagicBytes(headerBytes: Uint8Array, extension: string): boolean {
  const ext = extension.toLowerCase();
  if (!UPLOADED_MEDIA_FORMATS[ext]) return false;
  if (headerBytes.length < 4) return false;
  if (looksLikeTextMarkupOrExecutable(headerBytes)) return false;

  if (ext === 'mp4' || ext === 'm4v' || ext === 'mov' || ext === 'm4a') {
    if (headerBytes.length < 8) return false;
    return (
      asciiAt(headerBytes, 4, 'ftyp') ||
      asciiAt(headerBytes, 4, 'moov') ||
      asciiAt(headerBytes, 4, 'mdat') ||
      asciiAt(headerBytes, 4, 'wide') ||
      asciiAt(headerBytes, 4, 'free') ||
      asciiAt(headerBytes, 4, 'skip') ||
      asciiAt(headerBytes, 4, 'pnot')
    );
  }

  if (ext === 'webm' || ext === 'mkv') {
    return (
      headerBytes[0] === 0x1a &&
      headerBytes[1] === 0x45 &&
      headerBytes[2] === 0xdf &&
      headerBytes[3] === 0xa3
    );
  }

  if (ext === 'ogg' || ext === 'ogv' || ext === 'oga' || ext === 'opus') {
    return asciiAt(headerBytes, 0, 'OggS');
  }

  if (ext === 'wav') {
    return headerBytes.length >= 12 && asciiAt(headerBytes, 0, 'RIFF') && asciiAt(headerBytes, 8, 'WAVE');
  }

  if (ext === 'flac') {
    return asciiAt(headerBytes, 0, 'fLaC');
  }

  if (ext === 'mp3') {
    if (asciiAt(headerBytes, 0, 'ID3')) return true;
    return headerBytes[0] === 0xff && (headerBytes[1] & 0xe0) === 0xe0;
  }

  if (ext === 'aac') {
    if (asciiAt(headerBytes, 0, 'ID3')) return true;
    if (headerBytes.length >= 8 && asciiAt(headerBytes, 4, 'ftyp')) return true;
    return headerBytes[0] === 0xff && (headerBytes[1] & 0xf0) === 0xf0;
  }

  return false;
}

/**
 * Strictly parses a single RFC 7233 HTTP byte range header against a known file size.
 */
export function parseHttpByteRange(
  rawHeader: string | undefined,
  totalSize: number
): ParsedByteRange {
  if (!rawHeader || !rawHeader.trim()) {
    return { kind: 'none' };
  }
  if (!Number.isSafeInteger(totalSize) || totalSize <= 0) {
    return { kind: 'invalid' };
  }

  const trimmed = rawHeader.trim();
  const match = /^bytes=(\d*)-(\d*)$/.exec(trimmed);
  if (!match) {
    return { kind: 'invalid' };
  }

  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) {
    return { kind: 'invalid' };
  }

  let start: number;
  let end: number;

  if (!rawStart && rawEnd) {
    // Suffix byte range: bytes=-500 (last 500 bytes)
    const suffixLength = Number.parseInt(rawEnd, 10);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
      return { kind: 'invalid' };
    }
    start = Math.max(0, totalSize - suffixLength);
    end = totalSize - 1;
  } else {
    start = Number.parseInt(rawStart, 10);
    end = rawEnd ? Number.parseInt(rawEnd, 10) : totalSize - 1;
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      start >= totalSize
    ) {
      return { kind: 'invalid' };
    }
    if (end >= totalSize) {
      end = totalSize - 1;
    }
    if (end < start) {
      return { kind: 'invalid' };
    }
  }

  return {
    kind: 'valid',
    start,
    end,
    chunkSize: end - start + 1,
  };
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(mb >= 100 ? 0 : 1)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

/**
 * Produces an ASCII-safe filename suitable for HTTP Content-Disposition headers
 * without risking CR/LF, quote, or path traversal injection.
 */
export function sanitizeDownloadFilename(rawFilename: string, fallbackExt = 'mp4'): string {
  const safeExt = /^[a-z0-9]{2,5}$/i.test(fallbackExt) ? fallbackExt.toLowerCase() : 'mp4';
  const stripped = sanitizeUploadFilename(rawFilename)
    .replace(/[^a-zA-Z0-9._ -]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  if (!stripped || stripped === '.' || stripped === '..') {
    return `video.${safeExt}`;
  }
  if (!/\.[a-z0-9]{2,5}$/i.test(stripped)) {
    return `${stripped}.${safeExt}`;
  }
  return stripped;
}

export interface LocalFileMatchAssessment {
  status: 'exact' | 'similar' | 'mismatch';
  note: string | null;
}

/**
 * Compares a friend's locally selected movie file against the room track metadata
 * so friends know if they selected the exact matching file or a different cut/encode.
 */
export function describeLocalFileMatch(
  picked: { name: string; sizeBytes: number; durationSec?: number },
  expected: { originalFilename?: string; fileSizeBytes?: number; durationSec?: number }
): LocalFileMatchAssessment {
  const expDur = expected.durationSec ?? 0;
  const pickDur = picked.durationSec ?? 0;

  if (expDur > 0 && pickDur > 0) {
    const durDiff = Math.abs(expDur - pickDur);
    if (durDiff > 5) {
      return {
        status: 'mismatch',
        note: `Duration differs by ${Math.round(durDiff)}s from the host's file — playback may drift if this is a different cut.`,
      };
    }
  }

  const expSize = expected.fileSizeBytes ?? 0;
  if (expSize > 0 && picked.sizeBytes === expSize) {
    return {
      status: 'exact',
      note: 'Exact file match — locked in buffer-free sync.',
    };
  }

  if (expDur > 0 && pickDur > 0 && Math.abs(expDur - pickDur) <= 2) {
    return {
      status: 'similar',
      note: 'Same runtime detected (different encode/quality) — synced buffer-free.',
    };
  }

  return {
    status: 'similar',
    note: 'Local file loaded — synced buffer-free.',
  };
}

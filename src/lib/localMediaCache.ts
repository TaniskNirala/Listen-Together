const MAX_LOCAL_MEDIA_ENTRIES = 12;
const MAX_PREBUFFER_BYTES = 1200 * 1024 * 1024; // 1.2 GB safety cap for browser memory

export interface LocalMediaCacheEntry {
  url: string;
  kind: 'file' | 'prebuffered';
  filename?: string;
  sizeBytes?: number;
}

const localEntries = new Map<string, LocalMediaCacheEntry>();
const listeners = new Set<() => void>();

function notifyCacheListeners(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // ignore subscriber error
    }
  }
}

export function subscribeLocalMediaCache(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Registers a local File or pre-buffered Blob as an instant in-memory ObjectURL
 * for the given media ID so playback runs at 0ms latency with zero network buffering.
 */
export function registerLocalUploadedMedia(
  mediaId: string,
  fileOrBlob: Blob,
  meta?: { kind?: 'file' | 'prebuffered'; filename?: string; sizeBytes?: number }
): string | null {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return null;
  }
  const existing = localEntries.get(mediaId);
  if (existing) {
    URL.revokeObjectURL(existing.url);
    localEntries.delete(mediaId);
  }

  while (localEntries.size >= MAX_LOCAL_MEDIA_ENTRIES) {
    const oldestKey = localEntries.keys().next().value;
    if (!oldestKey) break;
    const oldest = localEntries.get(oldestKey);
    if (oldest) URL.revokeObjectURL(oldest.url);
    localEntries.delete(oldestKey);
  }

  const blobUrl = URL.createObjectURL(fileOrBlob);
  const inferredName = 'name' in fileOrBlob && typeof (fileOrBlob as File).name === 'string'
    ? (fileOrBlob as File).name
    : undefined;

  localEntries.set(mediaId, {
    url: blobUrl,
    kind: meta?.kind ?? 'file',
    filename: meta?.filename ?? inferredName,
    sizeBytes: meta?.sizeBytes ?? fileOrBlob.size,
  });
  notifyCacheListeners();
  return blobUrl;
}

export function getLocalUploadedMediaEntry(
  mediaId: string | null | undefined
): LocalMediaCacheEntry | null {
  if (!mediaId) return null;
  return localEntries.get(mediaId) ?? null;
}

export function getLocalUploadedMediaUrl(mediaId: string | null | undefined): string | null {
  return getLocalUploadedMediaEntry(mediaId)?.url ?? null;
}

export function clearLocalUploadedMedia(mediaId: string): void {
  const existing = localEntries.get(mediaId);
  if (existing) {
    URL.revokeObjectURL(existing.url);
    localEntries.delete(mediaId);
    notifyCacheListeners();
  }
}

/**
 * Downloads a server-uploaded or CORS-enabled direct video completely into an in-memory Blob
 * with live progress callbacks, then registers it in the local cache for zero-buffering playback.
 */
export async function prebufferMediaUrlToLocalCache(
  mediaId: string,
  sourceUrl: string,
  options?: {
    signal?: AbortSignal;
    onProgress?: (loadedBytes: number, totalBytes: number) => void;
  }
): Promise<string> {
  const isSameOrigin = sourceUrl.startsWith('/');
  const res = await fetch(sourceUrl, {
    credentials: isSameOrigin ? 'include' : 'omit',
    signal: options?.signal,
  });

  if (!res.ok) {
    throw new Error(`Could not pre-buffer video (HTTP ${res.status}).`);
  }

  const contentType = (res.headers.get('content-type') || 'application/octet-stream')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (
    !contentType.startsWith('video/') &&
    !contentType.startsWith('audio/') &&
    contentType !== 'application/octet-stream'
  ) {
    throw new Error('This host did not return a pre-bufferable media stream.');
  }

  const contentLength = Number(res.headers.get('content-length') || 0);
  if (contentLength > MAX_PREBUFFER_BYTES) {
    throw new Error('Movie is too large for browser RAM pre-buffering — use Download + Load local copy instead.');
  }

  if (!res.body) {
    const blob = await res.blob();
    if (blob.size > MAX_PREBUFFER_BYTES) {
      throw new Error('Movie is too large for browser RAM pre-buffering — use Download + Load local copy instead.');
    }
    const url = registerLocalUploadedMedia(mediaId, blob, {
      kind: 'prebuffered',
      sizeBytes: blob.size,
    });
    if (!url) throw new Error('Browser does not support local blob caching.');
    return url;
  }

  const reader = res.body.getReader();
  const chunks: BlobPart[] = [];
  let loaded = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      loaded += value.byteLength;
      if (loaded > MAX_PREBUFFER_BYTES) {
        await reader.cancel().catch(() => {});
        throw new Error('Movie exceeded browser RAM pre-buffer limit — use Download + Load local copy instead.');
      }
      chunks.push(value);
      options?.onProgress?.(loaded, contentLength > 0 ? contentLength : loaded);
    }
  }

  const blob = new Blob(chunks, { type: contentType });
  const url = registerLocalUploadedMedia(mediaId, blob, {
    kind: 'prebuffered',
    sizeBytes: blob.size,
  });
  if (!url) {
    throw new Error('Browser does not support local blob caching.');
  }
  return url;
}

/**
 * Reads the real duration of a local video or audio File in seconds before uploading or syncing.
 */
export function probeLocalMediaDurationSec(file: File): Promise<number> {
  return new Promise((resolve) => {
    if (typeof document === 'undefined' || typeof URL === 'undefined') {
      resolve(0);
      return;
    }

    const tempUrl = URL.createObjectURL(file);
    const el = document.createElement(file.type.startsWith('audio/') ? 'audio' : 'video');
    el.preload = 'metadata';
    el.muted = true;

    let finished = false;
    const finish = (sec: number) => {
      if (finished) return;
      finished = true;
      window.clearTimeout(timer);
      el.removeAttribute('src');
      el.load();
      URL.revokeObjectURL(tempUrl);
      resolve(Number.isFinite(sec) && sec > 0 ? Math.round(sec) : 0);
    };

    const timer = window.setTimeout(() => finish(0), 4000);
    el.onloadedmetadata = () => finish(el.duration);
    el.onerror = () => finish(0);
    el.src = tempUrl;
  });
}

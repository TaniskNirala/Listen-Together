/**
 * Pure helpers for automatic H.264 compatibility fallback when a browser decodes audio
 * from a 10-bit HEVC/x265 MP4 but outputs a blank black video frame (videoWidth === 0).
 */

export const COMPAT_START_BUCKET_SEC = 4;

/**
 * Returns true when an HTMLVideoElement has loaded metadata/audio for a video track
 * yet reports 0x0 video dimensions (the exact signature of unsupported HEVC/x265 video).
 */
export function shouldAutoSwitchToH264Compat(params: {
  isVideoTrack: boolean;
  isUploadedMedia: boolean;
  alreadyUsingCompat: boolean;
  readyState: number;
  durationSec: number;
  videoWidth: number;
  videoHeight: number;
}): boolean {
  if (!params.isVideoTrack || !params.isUploadedMedia || params.alreadyUsingCompat) {
    return false;
  }
  if (params.readyState < 1) return false;
  if (!Number.isFinite(params.durationSec) || params.durationSec <= 0) return false;
  return params.videoWidth === 0 || params.videoHeight === 0;
}

/**
 * Quantizes a live H.264 stream start timestamp into shared 4-second buckets so all friends
 * in a synchronized room share ONE single ffmpeg transcode process instead of duplicating CPU.
 */
export function quantizeCompatStartSec(rawStartSec: number): number {
  if (!Number.isFinite(rawStartSec) || rawStartSec <= 2) {
    return 0;
  }
  const clamped = Math.min(86_400, Math.max(0, rawStartSec));
  return Math.floor(clamped / COMPAT_START_BUCKET_SEC) * COMPAT_START_BUCKET_SEC;
}

/**
 * Builds the same-origin H.264 compatibility stream URL for an uploaded/Telegram media ID.
 */
export function buildUploadedH264CompatUrl(mediaId: string, startSec: number): string {
  const bucket = quantizeCompatStartSec(startSec);
  const safeId = encodeURIComponent(mediaId);
  return bucket > 0 ? `/api/media/${safeId}/h264?start=${bucket}` : `/api/media/${safeId}/h264`;
}

/**
 * Converts the raw HTMLMediaElement currentTime (which starts at 0 for a ?start=N fMP4 stream)
 * back into absolute track seconds for synchronized room timelines.
 */
export function computeEffectiveMediaTime(rawCurrentTime: number, compatOffsetSec: number): number {
  const safeRaw = Number.isFinite(rawCurrentTime) && rawCurrentTime > 0 ? rawCurrentTime : 0;
  const safeOffset = Number.isFinite(compatOffsetSec) && compatOffsetSec > 0 ? compatOffsetSec : 0;
  return safeOffset + safeRaw;
}

/**
 * Decides whether a seek target requires reloading a live offset-based H.264 fMP4 stream
 * (e.g. seeking backwards before compatOffsetSec or jumping far ahead of already buffered data).
 */
export function shouldReloadCompatStreamForSeek(params: {
  targetSec: number;
  compatOffsetSec: number;
  bufferedEndRawSec: number;
  currentTimeRawSec: number;
  isStaticFullFile: boolean;
}): boolean {
  if (params.isStaticFullFile) return false;
  const localTarget = params.targetSec - params.compatOffsetSec;
  if (localTarget < -1) return true;
  if (localTarget > Math.max(params.bufferedEndRawSec, params.currentTimeRawSec) + 8) {
    return true;
  }
  return false;
}

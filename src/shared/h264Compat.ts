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

export type LiveCompatSeekDecision =
  | { kind: 'local-seek'; localTargetSec: number }
  | { kind: 'reload-stream'; reloadStartSec: number }
  | { kind: 'wait-buffer' };

/**
 * Decides how to handle a seek or drift correction on an H.264 compatibility stream without
 * ever seeking past the buffered frontier of a live fragmented MP4 (which stalls Chrome in
 * an endless "Re-syncing buffer" loop) or restarting ffmpeg for small drift.
 */
export function decideLiveCompatSeekStrategy(params: {
  targetSec: number;
  compatOffsetSec: number;
  bufferedEndRawSec: number;
  currentTimeRawSec: number;
  isStaticFullFile: boolean;
}): LiveCompatSeekDecision {
  const safeTarget = Number.isFinite(params.targetSec) && params.targetSec > 0 ? params.targetSec : 0;
  if (params.isStaticFullFile) {
    return { kind: 'local-seek', localTargetSec: safeTarget };
  }

  const localTarget = safeTarget - params.compatOffsetSec;
  const safeBufferedEnd =
    Number.isFinite(params.bufferedEndRawSec) && params.bufferedEndRawSec > 0
      ? params.bufferedEndRawSec
      : 0;
  const safeCurrent =
    Number.isFinite(params.currentTimeRawSec) && params.currentTimeRawSec > 0
      ? params.currentTimeRawSec
      : 0;
  const frontier = Math.max(safeBufferedEnd, safeCurrent);

  // User seeked backwards before where this live stream started -> reload from the new bucket
  if (localTarget < -1.5) {
    return { kind: 'reload-stream', reloadStartSec: safeTarget };
  }

  // Target is already safely buffered in memory -> instant local seek with zero stall
  if (localTarget <= Math.max(0, safeBufferedEnd - 0.75)) {
    return { kind: 'local-seek', localTargetSec: Math.max(0, localTarget) };
  }

  // Genuine large forward jump (20s+ ahead of live transcoded frontier) -> reload at new timestamp
  if (localTarget - frontier >= 20) {
    return { kind: 'reload-stream', reloadStartSec: safeTarget };
  }

  // Target is only slightly ahead of buffered frontier (e.g. 2-19s): NEVER seek into unbuffered
  // live bytes and NEVER kill the running ffmpeg process; let playback continue smoothly.
  return { kind: 'wait-buffer' };
}

/**
 * Backwards-compatible boolean wrapper checking whether a seek requires reloading a live fMP4 stream.
 */
export function shouldReloadCompatStreamForSeek(params: {
  targetSec: number;
  compatOffsetSec: number;
  bufferedEndRawSec: number;
  currentTimeRawSec: number;
  isStaticFullFile: boolean;
}): boolean {
  return decideLiveCompatSeekStrategy(params).kind === 'reload-stream';
}

import { evaluateDriftCorrection, sanitizePlaybackRate } from './sync';

export interface TimeRangeSegment {
  start: number;
  end: number;
}

/** Minimum time between automatic drift hard-seeks so a seek never interrupts its own buffering. */
export const AUTO_HARD_SEEK_COOLDOWN_MS = 12_000;

/**
 * Maximum drift (at 1x) that we resolve smoothly via gentle playbackRate catch-up
 * instead of flushing the media buffer with a hard seek.
 */
export const SOFT_CATCHUP_MAX_DRIFT_SEC = 5.0;

/** Minimum readyState before allowing an automatic hard seek during playback. */
export const MIN_READY_STATE_FOR_AUTO_SEEK = 3; // HTMLMediaElement.HAVE_FUTURE_DATA

/**
 * Minimum forward buffer (seconds) required before firing an automatic drift hard-seek.
 * Avoids canceling TCP slow-start downloads on throttled CDNs while the buffer is still thin.
 */
export const MIN_BUFFERED_AHEAD_FOR_AUTO_SEEK_SEC = 2.0;

/** Drift magnitude (seconds at 1x) large enough to force a resync even with a thin buffer. */
export const EXTREME_DRIFT_OVERRIDE_SEC = 20.0;

/** Delay before showing the buffering spinner so brief micro-stalls don't flicker UI. */
export const BUFFERING_INDICATOR_DELAY_MS = 450;

/**
 * Returns how many seconds of media are buffered ahead of `currentTimeSec`.
 */
export function getBufferedAheadSec(
  ranges: readonly TimeRangeSegment[],
  currentTimeSec: number
): number {
  if (!Number.isFinite(currentTimeSec) || currentTimeSec < 0 || ranges.length === 0) {
    return 0;
  }
  for (const seg of ranges) {
    if (!Number.isFinite(seg.start) || !Number.isFinite(seg.end)) continue;
    // Allow a tiny 0.15s tolerance on the lower bound for decoder keyframe rounding
    if (currentTimeSec >= seg.start - 0.15 && currentTimeSec <= seg.end) {
      return Math.max(0, seg.end - currentTimeSec);
    }
  }
  return 0;
}

/**
 * Returns how many seconds of forward buffer to accumulate after a network stall
 * before resuming playback, scaled gently with playback rate (1.5x..5x) so high-speed
 * watching does not micro-stutter every 0.3 seconds.
 */
export function computeRebufferResumeThresholdSec(basePlaybackRate = 1): number {
  const rate = sanitizePlaybackRate(basePlaybackRate);
  if (rate <= 1.05) return 3.0;
  return Math.min(8.0, Math.round(rate * 3.0 * 10) / 10);
}

export interface SmoothSyncParams {
  actualPositionSec: number;
  expectedPositionSec: number;
  isPlaying: boolean;
  basePlaybackRate?: number;
  readyState: number;
  isSeeking: boolean;
  bufferedAheadSec: number;
  nowMs: number;
  lastAutoSeekAtMs: number;
}

export interface SmoothSyncDecision {
  action: 'none' | 'gentle' | 'seek';
  playbackRate: number;
  targetPositionSec: number;
  driftSec: number;
  suppressedSeekReason?: 'buffering' | 'seeking' | 'cooldown' | 'soft_catchup';
}

/**
 * Buffer-aware wrapper around `evaluateDriftCorrection` that prevents seek-buffer thrashing:
 * 1. Never hard-seeks while the media element is actively seeking or buffering (`readyState < 3`).
 * 2. Protects throttled CDNs during initial TCP ramp-up by suppressing auto hard-seeks while
 *    forward buffer is thin (`< 2.0s`) unless drift is extreme (`> 20s * max(1, baseRate)`).
 * 3. Enforces a cooldown (`12s`) between automatic hard seeks so each seek has time to
 *    download and decode before another seek can abort its HTTP range request.
 * 4. For moderate drift (up to `5s * max(1, baseRate)`), uses gentle speed catch-up instead of
 *    flushing the browser's read-ahead buffer with a hard `currentTime` jump.
 */
export function decideSmoothSyncAction(params: SmoothSyncParams): SmoothSyncDecision {
  const baseRate = sanitizePlaybackRate(params.basePlaybackRate ?? 1);
  const raw = evaluateDriftCorrection(
    params.actualPositionSec,
    params.expectedPositionSec,
    params.isPlaying,
    baseRate
  );

  // When paused, allow accurate positioning unless already seeking
  if (!params.isPlaying) {
    if (raw.action === 'seek' && params.isSeeking) {
      return {
        action: 'none',
        playbackRate: baseRate,
        targetPositionSec: raw.targetPositionSec,
        driftSec: raw.driftSec,
        suppressedSeekReason: 'seeking',
      };
    }
    return raw;
  }

  // Never disrupt an in-flight seek
  if (params.isSeeking) {
    return {
      action: 'none',
      playbackRate: baseRate,
      targetPositionSec: raw.targetPositionSec,
      driftSec: raw.driftSec,
      suppressedSeekReason: 'seeking',
    };
  }

  // Never seek or push playback faster while the element is starved/buffering
  if (params.readyState < MIN_READY_STATE_FOR_AUTO_SEEK) {
    return {
      action: 'none',
      playbackRate: baseRate,
      targetPositionSec: raw.targetPositionSec,
      driftSec: raw.driftSec,
      suppressedSeekReason: 'buffering',
    };
  }

  if (raw.action === 'none') {
    return raw;
  }

  if (raw.action === 'gentle') {
    if (raw.driftSec > 0 && params.bufferedAheadSec < 1.5) {
      return {
        action: 'none',
        playbackRate: baseRate,
        targetPositionSec: raw.targetPositionSec,
        driftSec: raw.driftSec,
        suppressedSeekReason: 'buffering',
      };
    }
    return raw;
  }

  // Raw decision requested a hard 'seek'
  const absDrift = Math.abs(raw.driftSec);
  const scale = Math.max(1, baseRate);
  const softCatchupLimit = SOFT_CATCHUP_MAX_DRIFT_SEC * scale;
  const extremeDriftLimit = EXTREME_DRIFT_OVERRIDE_SEC * scale;
  const inCooldown =
    params.lastAutoSeekAtMs > 0 && params.nowMs - params.lastAutoSeekAtMs < AUTO_HARD_SEEK_COOLDOWN_MS;

  // If the forward buffer is still thin (<2s), don't abort the active download with a hard seek
  // unless drift has grown extreme (>20s * scale) and cooldown has elapsed.
  if (
    params.bufferedAheadSec < MIN_BUFFERED_AHEAD_FOR_AUTO_SEEK_SEC &&
    (absDrift < extremeDriftLimit || inCooldown)
  ) {
    return {
      action: 'none',
      playbackRate: baseRate,
      targetPositionSec: raw.targetPositionSec,
      driftSec: raw.driftSec,
      suppressedSeekReason: inCooldown ? 'cooldown' : 'buffering',
    };
  }

  // Prefer smooth rate catch-up for moderate drift or during seek cooldown
  if (absDrift <= softCatchupLimit || inCooldown) {
    if (raw.driftSec > 0 && params.bufferedAheadSec < MIN_BUFFERED_AHEAD_FOR_AUTO_SEEK_SEC) {
      return {
        action: 'none',
        playbackRate: baseRate,
        targetPositionSec: raw.targetPositionSec,
        driftSec: raw.driftSec,
        suppressedSeekReason: inCooldown ? 'cooldown' : 'buffering',
      };
    }
    const catchupMultiplier = raw.driftSec > 0 ? 1.08 : 0.92;
    const nudgedRate = Math.min(
      5.25,
      Math.max(0.25, Math.round(baseRate * catchupMultiplier * 100) / 100)
    );
    return {
      action: 'gentle',
      playbackRate: nudgedRate,
      targetPositionSec: raw.targetPositionSec,
      driftSec: raw.driftSec,
      suppressedSeekReason: inCooldown ? 'cooldown' : 'soft_catchup',
    };
  }

  // Genuine large drift with healthy forward buffer and cooldown elapsed -> perform clean hard seek
  return raw;
}

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTO_HARD_SEEK_COOLDOWN_MS,
  decideSmoothSyncAction,
  getBufferedAheadSec,
} from './bufferHealth';

test('getBufferedAheadSec measures forward buffered duration accurately across ranges', () => {
  const ranges = [
    { start: 0, end: 12.5 },
    { start: 30, end: 52 },
  ];
  assert.equal(getBufferedAheadSec(ranges, 10), 2.5);
  assert.equal(getBufferedAheadSec(ranges, 40), 12);
  assert.equal(getBufferedAheadSec(ranges, 20), 0);
  assert.equal(getBufferedAheadSec([], 5), 0);
});

test('decideSmoothSyncAction suppresses hard seeks while buffering or seeking', () => {
  const whileBuffering = decideSmoothSyncAction({
    actualPositionSec: 10,
    expectedPositionSec: 25,
    isPlaying: true,
    basePlaybackRate: 1,
    readyState: 2, // HAVE_CURRENT_DATA (buffering)
    isSeeking: false,
    bufferedAheadSec: 0.2,
    nowMs: 20_000,
    lastAutoSeekAtMs: 0,
  });
  assert.equal(whileBuffering.action, 'none');
  assert.equal(whileBuffering.suppressedSeekReason, 'buffering');
  assert.equal(whileBuffering.playbackRate, 1);

  const whileSeeking = decideSmoothSyncAction({
    actualPositionSec: 10,
    expectedPositionSec: 25,
    isPlaying: true,
    basePlaybackRate: 1,
    readyState: 4,
    isSeeking: true,
    bufferedAheadSec: 10,
    nowMs: 20_000,
    lastAutoSeekAtMs: 0,
  });
  assert.equal(whileSeeking.action, 'none');
  assert.equal(whileSeeking.suppressedSeekReason, 'seeking');
});

test('decideSmoothSyncAction prefers gentle catch-up for moderate drift and enforces seek cooldown', () => {
  // 3.2s drift at 1x -> soft catch-up instead of buffer-flushing hard seek
  const moderate = decideSmoothSyncAction({
    actualPositionSec: 50,
    expectedPositionSec: 53.2,
    isPlaying: true,
    basePlaybackRate: 1,
    readyState: 4,
    isSeeking: false,
    bufferedAheadSec: 8,
    nowMs: 20_000,
    lastAutoSeekAtMs: 0,
  });
  assert.equal(moderate.action, 'gentle');
  assert.equal(moderate.playbackRate, 1.08);
  assert.equal(moderate.suppressedSeekReason, 'soft_catchup');

  // 10s drift inside cooldown -> suppresses hard seek so previous seek can finish buffering
  const duringCooldown = decideSmoothSyncAction({
    actualPositionSec: 50,
    expectedPositionSec: 60,
    isPlaying: true,
    basePlaybackRate: 1,
    readyState: 4,
    isSeeking: false,
    bufferedAheadSec: 8,
    nowMs: 10_000 + AUTO_HARD_SEEK_COOLDOWN_MS - 1000,
    lastAutoSeekAtMs: 10_000,
  });
  assert.equal(duringCooldown.action, 'gentle');
  assert.equal(duringCooldown.suppressedSeekReason, 'cooldown');

  // 10s drift after cooldown with healthy readyState -> allows clean hard seek
  const afterCooldown = decideSmoothSyncAction({
    actualPositionSec: 50,
    expectedPositionSec: 60,
    isPlaying: true,
    basePlaybackRate: 1,
    readyState: 4,
    isSeeking: false,
    bufferedAheadSec: 8,
    nowMs: 10_000 + AUTO_HARD_SEEK_COOLDOWN_MS + 500,
    lastAutoSeekAtMs: 10_000,
  });
  assert.equal(afterCooldown.action, 'seek');
  assert.equal(afterCooldown.targetPositionSec, 60);
});

test('decideSmoothSyncAction does not speed up or hard-seek when forward buffer is critically thin', () => {
  const thinBufferGentle = decideSmoothSyncAction({
    actualPositionSec: 50,
    expectedPositionSec: 51.0,
    isPlaying: true,
    basePlaybackRate: 1,
    readyState: 3,
    isSeeking: false,
    bufferedAheadSec: 0.4,
    nowMs: 20_000,
    lastAutoSeekAtMs: 0,
  });
  assert.equal(thinBufferGentle.action, 'none');
  assert.equal(thinBufferGentle.playbackRate, 1);
  assert.equal(thinBufferGentle.suppressedSeekReason, 'buffering');

  // 10s drift while CDN only has 0.4s buffered -> must NOT abort TCP ramp-up with a hard seek
  const thinBufferSeek = decideSmoothSyncAction({
    actualPositionSec: 0,
    expectedPositionSec: 10.5,
    isPlaying: true,
    basePlaybackRate: 1,
    readyState: 3,
    isSeeking: false,
    bufferedAheadSec: 0.4,
    nowMs: 30_000,
    lastAutoSeekAtMs: 0,
  });
  assert.equal(thinBufferSeek.action, 'none');
  assert.equal(thinBufferSeek.suppressedSeekReason, 'buffering');
});

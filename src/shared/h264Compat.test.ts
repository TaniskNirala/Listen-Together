import assert from 'node:assert/strict';
import test from 'node:test';
import { isSafeDirectMediaUrl } from './directMedia';
import {
  buildUploadedH264CompatUrl,
  computeEffectiveMediaTime,
  quantizeCompatStartSec,
  shouldAutoSwitchToH264Compat,
  shouldReloadCompatStreamForSeek,
} from './h264Compat';

test('shouldAutoSwitchToH264Compat detects audio-only black-screen HEVC playback accurately', () => {
  // Exact scenario from user screenshot: 35:10 video loaded, audio playing, 0x0 video frame
  assert.equal(
    shouldAutoSwitchToH264Compat({
      isVideoTrack: true,
      isUploadedMedia: true,
      alreadyUsingCompat: false,
      readyState: 2,
      durationSec: 2110,
      videoWidth: 0,
      videoHeight: 0,
    }),
    true
  );

  // Healthy video with real dimensions must NOT trigger fallback
  assert.equal(
    shouldAutoSwitchToH264Compat({
      isVideoTrack: true,
      isUploadedMedia: true,
      alreadyUsingCompat: false,
      readyState: 4,
      durationSec: 2110,
      videoWidth: 1280,
      videoHeight: 720,
    }),
    false
  );

  // Audio-only uploads or already-compat streams must not re-trigger
  assert.equal(
    shouldAutoSwitchToH264Compat({
      isVideoTrack: false,
      isUploadedMedia: true,
      alreadyUsingCompat: false,
      readyState: 4,
      durationSec: 240,
      videoWidth: 0,
      videoHeight: 0,
    }),
    false
  );
  assert.equal(
    shouldAutoSwitchToH264Compat({
      isVideoTrack: true,
      isUploadedMedia: true,
      alreadyUsingCompat: true,
      readyState: 2,
      durationSec: 2110,
      videoWidth: 0,
      videoHeight: 0,
    }),
    false
  );
});

test('quantizeCompatStartSec and buildUploadedH264CompatUrl share 4-second buckets across synced friends', () => {
  assert.equal(quantizeCompatStartSec(0), 0);
  assert.equal(quantizeCompatStartSec(1.8), 0);
  assert.equal(quantizeCompatStartSec(268.2), 268);
  assert.equal(quantizeCompatStartSec(270.9), 268);
  const startZeroUrl = buildUploadedH264CompatUrl('up_abc123456789', 1.2);
  const offsetUrl = buildUploadedH264CompatUrl('up_abc123456789', 269.5);
  assert.equal(startZeroUrl, '/api/media/up_abc123456789/h264');
  assert.equal(offsetUrl, '/api/media/up_abc123456789/h264?start=268');
  assert.equal(isSafeDirectMediaUrl(startZeroUrl), true);
  assert.equal(isSafeDirectMediaUrl(offsetUrl), true);
  assert.equal(isSafeDirectMediaUrl('/api/media/up_abc123456789/h264?start=bad'), false);
  assert.equal(isSafeDirectMediaUrl('/api/media/../etc/passwd/h264'), false);
});

test('computeEffectiveMediaTime and shouldReloadCompatStreamForSeek handle offset streams accurately', () => {
  assert.equal(computeEffectiveMediaTime(12.5, 268), 280.5);
  assert.equal(
    shouldReloadCompatStreamForSeek({
      targetSec: 120,
      compatOffsetSec: 268,
      bufferedEndRawSec: 30,
      currentTimeRawSec: 10,
      isStaticFullFile: false,
    }),
    true,
    'seeking before compatOffsetSec must reload stream'
  );
  assert.equal(
    shouldReloadCompatStreamForSeek({
      targetSec: 280,
      compatOffsetSec: 268,
      bufferedEndRawSec: 30,
      currentTimeRawSec: 10,
      isStaticFullFile: false,
    }),
    false,
    'seeking inside already buffered window should seek locally without reload'
  );
  assert.equal(
    shouldReloadCompatStreamForSeek({
      targetSec: 900,
      compatOffsetSec: 268,
      bufferedEndRawSec: 30,
      currentTimeRawSec: 10,
      isStaticFullFile: false,
    }),
    true,
    'jumping far ahead of transcoded frontier must reload stream at new timestamp'
  );
});

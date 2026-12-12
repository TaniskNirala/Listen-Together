import assert from 'node:assert/strict';
import test from 'node:test';
import { decideBrowserRemuxPlan } from './mediaRemuxPlan';

test('decideBrowserRemuxPlan fast-remuxes 10-bit HEVC + DDP 5.1 MKV with -c:v copy -tag:v hvc1 and audio AAC', () => {
  const plan = decideBrowserRemuxPlan(
    {
      durationSec: 2110,
      videoCodec: 'hevc',
      pixelFormat: 'yuv420p10le',
      audioCodec: 'eac3',
      width: 1280,
      height: 720,
      container: 'matroska,webm',
    },
    'mkv'
  );

  assert.equal(plan.needsRemux, true);
  assert.equal(plan.needsVideoTranscode, false, 'HEVC 10-bit must stream-copy (not slow CPU transcode)');
  assert.equal(plan.needsAudioTranscode, true, 'DDP 5.1 / E-AC-3 audio must convert to stereo AAC');
  assert.equal(plan.videoTag, 'hvc1', 'HEVC in MP4 must be tagged hvc1 for Chrome/Edge/Safari');
});

test('decideBrowserRemuxPlan skips ffmpeg completely for already browser-ready H.264 + AAC MP4', () => {
  const plan = decideBrowserRemuxPlan(
    {
      durationSec: 1800,
      videoCodec: 'h264',
      pixelFormat: 'yuv420p',
      audioCodec: 'aac',
      width: 1920,
      height: 1080,
      container: 'mov,mp4,m4a,3gp,3g2,mj2',
    },
    'mp4'
  );

  assert.equal(plan.needsRemux, false);
  assert.equal(plan.needsVideoTranscode, false);
  assert.equal(plan.needsAudioTranscode, false);
  assert.equal(plan.videoTag, null);
});

test('decideBrowserRemuxPlan transcodes only genuinely unsupported video codecs (e.g. mpeg2 or H.264 10-bit Hi10P)', () => {
  const hi10p = decideBrowserRemuxPlan(
    {
      durationSec: 1400,
      videoCodec: 'h264',
      pixelFormat: 'yuv420p10le',
      audioCodec: 'aac',
      width: 1280,
      height: 720,
      container: 'matroska,webm',
    },
    'mkv'
  );
  assert.equal(hi10p.needsRemux, true);
  assert.equal(hi10p.needsVideoTranscode, true);
  assert.equal(hi10p.needsAudioTranscode, false);
  assert.equal(hi10p.videoTag, null);

  const mpeg2 = decideBrowserRemuxPlan(
    {
      durationSec: 600,
      videoCodec: 'mpeg2video',
      pixelFormat: 'yuv420p',
      audioCodec: 'ac3',
      width: 720,
      height: 480,
      container: 'matroska',
    },
    'mkv'
  );
  assert.equal(mpeg2.needsRemux, true);
  assert.equal(mpeg2.needsVideoTranscode, true);
  assert.equal(mpeg2.needsAudioTranscode, true);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMediaSessionMetadataInput,
  choosePlaybackEngine,
  computeMediaSessionPositionState,
  getBackgroundResumeRetryDelayMs,
  isAllowedAudioStreamUrl,
  sanitizeByteRangeHeader,
} from './backgroundPlayback';

test('choosePlaybackEngine prefers native audio in audio and lyrics modes', () => {
  assert.equal(
    choosePlaybackEngine({
      hasTrack: true,
      viewMode: 'audio',
      isDocumentHidden: false,
      nativeStreamFailed: false,
    }),
    'audio'
  );
  assert.equal(
    choosePlaybackEngine({
      hasTrack: true,
      viewMode: 'lyrics',
      isDocumentHidden: false,
      nativeStreamFailed: false,
    }),
    'audio'
  );
});

test('choosePlaybackEngine uses YouTube in foreground video mode and hands off to audio in background', () => {
  assert.equal(
    choosePlaybackEngine({
      hasTrack: true,
      viewMode: 'video',
      isDocumentHidden: false,
      nativeStreamFailed: false,
    }),
    'youtube'
  );
  assert.equal(
    choosePlaybackEngine({
      hasTrack: true,
      viewMode: 'video',
      isDocumentHidden: true,
      nativeStreamFailed: false,
    }),
    'audio'
  );
});

test('choosePlaybackEngine falls back to YouTube if native stream failed', () => {
  assert.equal(
    choosePlaybackEngine({
      hasTrack: true,
      viewMode: 'audio',
      isDocumentHidden: true,
      nativeStreamFailed: true,
    }),
    'youtube'
  );
});

test('buildMediaSessionMetadataInput includes track thumbnail and PWA fallback icons', () => {
  const meta = buildMediaSessionMetadataInput(
    {
      title: 'Ishq Wala Love',
      artist: 'Vishal-Shekhar',
      thumbnailUrl: 'https://i.ytimg.com/vi/abc12345678/hqdefault.jpg',
    },
    'Late Night Vibes'
  );
  assert.equal(meta.title, 'Ishq Wala Love');
  assert.equal(meta.artist, 'Vishal-Shekhar');
  assert.equal(meta.album, 'PulseRoom · Late Night Vibes');
  assert.equal(meta.artwork.length, 3);
  assert.equal(meta.artwork[0].src, 'https://i.ytimg.com/vi/abc12345678/hqdefault.jpg');
});

test('computeMediaSessionPositionState clamps position within duration and rejects zero duration', () => {
  assert.equal(computeMediaSessionPositionState({ durationSec: 0, positionSec: 10 }), null);
  assert.equal(computeMediaSessionPositionState({ durationSec: -5, positionSec: 1 }), null);
  assert.deepEqual(
    computeMediaSessionPositionState({ durationSec: 200, positionSec: 250, playbackRate: 1.02 }),
    { duration: 200, position: 200, playbackRate: 1.02 }
  );
  assert.deepEqual(
    computeMediaSessionPositionState({ durationSec: 200, positionSec: -3, playbackRate: 0 }),
    { duration: 200, position: 0, playbackRate: 1 }
  );
});

test('getBackgroundResumeRetryDelayMs backs off and stops after max attempts', () => {
  assert.equal(
    getBackgroundResumeRetryDelayMs({ isPlaying: false, audioUnlocked: true, attemptsSoFar: 0 }),
    null
  );
  assert.equal(
    getBackgroundResumeRetryDelayMs({ isPlaying: true, audioUnlocked: false, attemptsSoFar: 0 }),
    null
  );
  assert.equal(
    getBackgroundResumeRetryDelayMs({ isPlaying: true, audioUnlocked: true, attemptsSoFar: 0 }),
    150
  );
  assert.equal(
    getBackgroundResumeRetryDelayMs({ isPlaying: true, audioUnlocked: true, attemptsSoFar: 3 }),
    2000
  );
  assert.equal(
    getBackgroundResumeRetryDelayMs({ isPlaying: true, audioUnlocked: true, attemptsSoFar: 4 }),
    null
  );
});

test('isAllowedAudioStreamUrl permits only HTTPS *.googlevideo.com hosts', () => {
  assert.equal(
    isAllowedAudioStreamUrl('https://rr3---sn-ab5l6nzy.googlevideo.com/videoplayback?itag=140'),
    true
  );
  assert.equal(isAllowedAudioStreamUrl('http://rr3.googlevideo.com/videoplayback'), false);
  assert.equal(isAllowedAudioStreamUrl('https://googlevideo.com/videoplayback'), false);
  assert.equal(isAllowedAudioStreamUrl('https://127.0.0.1/videoplayback'), false);
  assert.equal(isAllowedAudioStreamUrl('https://169.254.169.254/latest/meta-data'), false);
  assert.equal(isAllowedAudioStreamUrl('https://evil.com/googlevideo.com'), false);
  assert.equal(isAllowedAudioStreamUrl('not-a-url'), false);
});

test('sanitizeByteRangeHeader allows valid single byte ranges and rejects malformed ranges', () => {
  assert.equal(sanitizeByteRangeHeader('bytes=0-'), 'bytes=0-');
  assert.equal(sanitizeByteRangeHeader('bytes=1024-65535'), 'bytes=1024-65535');
  assert.equal(sanitizeByteRangeHeader('bytes=500-100'), null);
  assert.equal(sanitizeByteRangeHeader('bytes=0-10, 20-30'), null);
  assert.equal(sanitizeByteRangeHeader('items=0-5'), null);
  assert.equal(sanitizeByteRangeHeader(undefined), null);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAudioFallbackSearchQuery,
  buildMediaSessionMetadataInput,
  choosePlaybackEngine,
  computeMediaSessionPositionState,
  getBackgroundResumeRetryDelayMs,
  isAllowedAudioStreamUrl,
  MIN_FALLBACK_MATCH_SCORE,
  pickBestYouTubeAudioFormat,
  sanitizeByteRangeHeader,
  scoreAudioFallbackCandidate,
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

test('isAllowedAudioStreamUrl permits only HTTPS allowlisted media hosts', () => {
  assert.equal(
    isAllowedAudioStreamUrl('https://rr3---sn-ab5l6nzy.googlevideo.com/videoplayback?itag=140'),
    true
  );
  assert.equal(
    isAllowedAudioStreamUrl('https://aac.saavncdn.com/017/b351bcdd5a862660b13f2c6fca2f5f0b_160.mp4'),
    true
  );
  assert.equal(isAllowedAudioStreamUrl('http://aac.saavncdn.com/017/file.mp4'), false);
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

test('buildAudioFallbackSearchQuery strips YouTube noise cleanly', () => {
  assert.equal(
    buildAudioFallbackSearchQuery('Ishq Wala Love - Vishal-Shekhar (Lyrics) | 7clouds Hindi', '7clouds Hindi'),
    'Ishq Wala Love Vishal Shekhar'
  );
  assert.equal(
    buildAudioFallbackSearchQuery('Shape of You (Official Music Video)', 'Ed Sheeran'),
    'Shape of You Ed Sheeran'
  );
});

test('scoreAudioFallbackCandidate accepts exact studio matches and hard-rejects karaoke/remixes', () => {
  const studioScore = scoreAudioFallbackCandidate(
    { title: 'Ishq Wala Love', subtitle: 'Vishal-Shekhar, Salim Merchant', durationSec: 258 },
    { title: 'Ishq Wala Love - Vishal-Shekhar (Lyrics) | 7clouds Hindi', artist: '7clouds Hindi', durationSec: 258 }
  );
  assert.ok(studioScore >= MIN_FALLBACK_MATCH_SCORE, `expected >= ${MIN_FALLBACK_MATCH_SCORE}, got ${studioScore}`);

  const karaokeScore = scoreAudioFallbackCandidate(
    {
      title: 'Blinding Lights (By The Weeknd) (Melody Karaoke Version)',
      subtitle: 'ZZang KARAOKE',
      durationSec: 201,
    },
    { title: 'The Weeknd - Blinding Lights (Official Audio)', artist: 'The Weeknd', durationSec: 200 }
  );
  assert.equal(karaokeScore, -1);

  const technoScore = scoreAudioFallbackCandidate(
    { title: 'Blinding Lights (Techno)', subtitle: 'Error404', durationSec: 154 },
    { title: 'The Weeknd - Blinding Lights (Official Audio)', artist: 'The Weeknd', durationSec: 200 }
  );
  assert.equal(technoScore, -1);

  const wrongDurScore = scoreAudioFallbackCandidate(
    { title: 'Shape Of You', subtitle: 'Ed Sheeran', durationSec: 120 },
    { title: 'Ed Sheeran - Shape of You (Official Music Video)', artist: 'Ed Sheeran', durationSec: 263 }
  );
  assert.equal(wrongDurScore, -1);

  const wrongArtistScore = scoreAudioFallbackCandidate(
    { title: 'Alone', subtitle: 'Marshmello', durationSec: 162 },
    { title: 'Alone', artist: 'Alan Walker', durationSec: 161 }
  );
  assert.equal(wrongArtistScore, -1);

  const fluteInstrumentalScore = scoreAudioFallbackCandidate(
    { title: 'Kesariya (Flute Version)', subtitle: 'Instrumental BGM', durationSec: 268 },
    { title: 'Kesariya - Brahmāstra', artist: 'Arijit Singh', durationSec: 268 }
  );
  assert.equal(fluteInstrumentalScore, -1);

  const mashupTargetScore = scoreAudioFallbackCandidate(
    { title: 'Tum Hi Ho', subtitle: 'Arijit Singh', durationSec: 262 },
    { title: 'Tum Hi Ho (Slowed + Reverb) Lo-fi', artist: 'Chill Vibes', durationSec: 265 }
  );
  assert.equal(mashupTargetScore, -1);

  const validArtistStripScore = scoreAudioFallbackCandidate(
    { title: 'Shape of You', subtitle: 'Ed Sheeran - Divide', durationSec: 234 },
    { title: 'Ed Sheeran - Shape of You (Official Music Video)', artist: 'Ed Sheeran', durationSec: 235 }
  );
  assert.ok(
    validArtistStripScore >= MIN_FALLBACK_MATCH_SCORE,
    `expected >= ${MIN_FALLBACK_MATCH_SCORE}, got ${validArtistStripScore}`
  );
});

test('pickBestYouTubeAudioFormat skips surround/dubbed/HLS streams and prefers default stereo AAC', () => {
  const picked = pickBestYouTubeAudioFormat([
    {
      url: 'https://rr1---sn-abc.googlevideo.com/videoplayback?itag=328',
      mimeType: 'audio/mp4; codecs="ec-3"',
      bitrate: 384000,
      audioTrack: { displayName: 'English original', audioIsDefault: true },
    },
    {
      url: 'https://rr1---sn-abc.googlevideo.com/videoplayback?itag=140&lang=es',
      mimeType: 'audio/mp4; codecs="mp4a.40.2"',
      bitrate: 128000,
      audioTrack: { displayName: 'Spanish (AI dubbed)', audioIsDefault: false },
    },
    {
      url: 'https://rr1---sn-abc.googlevideo.com/videoplayback?itag=140&lang=en',
      mimeType: 'audio/mp4; codecs="mp4a.40.2"',
      bitrate: 128000,
      audioTrack: { displayName: 'English original', audioIsDefault: true },
    },
    {
      url: 'https://rr1---sn-abc.googlevideo.com/manifest/hls_variant/playlist.m3u8',
      mimeType: 'audio/mp4; codecs="mp4a.40.2"',
      bitrate: 160000,
    },
  ]);
  assert.ok(picked);
  assert.equal(picked.url, 'https://rr1---sn-abc.googlevideo.com/videoplayback?itag=140&lang=en');
});


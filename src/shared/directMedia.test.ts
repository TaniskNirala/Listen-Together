import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDirectMediaId,
  isDirectMediaId,
  isSafeDirectMediaUrl,
  isValidTrackMediaId,
  parseDirectMediaUrl,
} from './directMedia';

test('parseDirectMediaUrl parses febspot mp4 and similar direct video links cleanly', () => {
  const url = 'https://st86.febspot.com/videos/3643000/3643890/3643890_720p.mp4';
  const parsed = parseDirectMediaUrl(url);
  assert.ok(parsed);
  assert.equal(parsed.canonicalUrl, url);
  assert.equal(parsed.mediaKind, 'video');
  assert.equal(parsed.extension, 'mp4');
  assert.equal(parsed.title, '3643890 720p');
  assert.equal(parsed.artist, 'st86.febspot.com');
  assert.ok(isDirectMediaId(parsed.mediaId));
  assert.ok(isValidTrackMediaId(parsed.mediaId));
  assert.equal(parsed.mediaId, buildDirectMediaId(url));
});

test('parseDirectMediaUrl supports query params, webm, mov, and direct audio links', () => {
  const signedVideo = parseDirectMediaUrl(
    'https://cdn.example.com/media/My_Movie_Clip-1080p.webm?token=abc123&expires=999999'
  );
  assert.ok(signedVideo);
  assert.equal(signedVideo.mediaKind, 'video');
  assert.equal(signedVideo.title, 'My Movie Clip - 1080p');
  assert.equal(signedVideo.artist, 'cdn.example.com');

  const directAudio = parseDirectMediaUrl('https://files.example.org/tracks/lofi_rain.mp3');
  assert.ok(directAudio);
  assert.equal(directAudio.mediaKind, 'audio');
  assert.equal(directAudio.title, 'lofi rain');
});

test('isSafeDirectMediaUrl blocks unsafe schemes, credentials, loopback, private LAN, and metadata IPs', () => {
  const blocked = [
    'javascript:alert(1)//.mp4',
    'data:video/mp4;base64,AAAA',
    'file:///etc/passwd.mp4',
    'http://localhost:3000/video.mp4',
    'http://127.0.0.1/video.mp4',
    'http://169.254.169.254/latest/meta-data.mp4',
    'http://10.0.0.5/private.mp4',
    'http://172.16.10.2/private.mp4',
    'http://192.168.1.50/private.mp4',
    'http://[::1]/loopback.mp4',
    'http://user:pass@cdn.example.com/video.mp4',
    'http://intranet/video.mp4',
    'http://service.internal/video.mp4',
    'https://example.com/watch?v=12345', // non-media page
  ];

  for (const url of blocked) {
    assert.equal(parseDirectMediaUrl(url), null, `Expected blocked/null for: ${url}`);
  }

  assert.equal(isSafeDirectMediaUrl('javascript:alert(1)'), false);
  assert.equal(isSafeDirectMediaUrl('https://169.254.169.254/x'), false);
  assert.equal(isValidTrackMediaId('dQw4w9WgXcQ'), true);
  assert.equal(isValidTrackMediaId('bad-id'), false);
});

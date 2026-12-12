import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildUploadedMediaTitle,
  describeLocalFileMatch,
  formatFileSize,
  parseHttpByteRange,
  resolveUploadedMediaDescriptor,
  sanitizeDownloadFilename,
  validateMediaMagicBytes,
} from './uploadedMedia';
import {
  isDirectMediaTrack,
  isLocalFileMediaId,
  isLocalFileMediaUrl,
  isSafeDirectMediaUrl,
  isUploadedMediaId,
  isUploadedMediaUrl,
  isValidTrackMediaId,
} from './directMedia';

test('resolveUploadedMediaDescriptor validates extensions, strips paths, and derives readable titles', () => {
  const mp4 = resolveUploadedMediaDescriptor('C:\\Users\\demo\\3643890_720p.mp4');
  assert.ok(mp4);
  assert.equal(mp4.extension, 'mp4');
  assert.equal(mp4.mimeType, 'video/mp4');
  assert.equal(mp4.mediaKind, 'video');
  assert.equal(mp4.suggestedTitle, '3643890 720p');

  const custom = resolveUploadedMediaDescriptor('movie.webm', 'Movie Night Ep 1');
  assert.ok(custom);
  assert.equal(custom.suggestedTitle, 'Movie Night Ep 1');

  const mp3 = resolveUploadedMediaDescriptor('song.mp3');
  assert.ok(mp3);
  assert.equal(mp3.mediaKind, 'audio');
  assert.equal(mp3.mimeType, 'audio/mpeg');

  assert.equal(resolveUploadedMediaDescriptor('payload.html'), null);
  assert.equal(resolveUploadedMediaDescriptor('evil.svg'), null);
  assert.equal(resolveUploadedMediaDescriptor('run.exe'), null);
  assert.equal(resolveUploadedMediaDescriptor('noext'), null);
  assert.equal(buildUploadedMediaTitle('../../bad.mp4', '  Clean Title  '), 'Clean Title');
});

test('validateMediaMagicBytes accepts genuine containers and blocks HTML, SVG, scripts, and binaries', () => {
  // MP4 with ftyp box
  const mp4Bytes = Uint8Array.from([
    0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d,
  ]);
  assert.equal(validateMediaMagicBytes(mp4Bytes, 'mp4'), true);
  assert.equal(validateMediaMagicBytes(mp4Bytes, 'm4a'), true);

  // WebM EBML header
  const webmBytes = Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81]);
  assert.equal(validateMediaMagicBytes(webmBytes, 'webm'), true);
  assert.equal(validateMediaMagicBytes(webmBytes, 'mp4'), false);

  // WAV RIFF....WAVE
  const wavBytes = new TextEncoder().encode('RIFF\x24\x00\x00\x00WAVEfmt ');
  assert.equal(validateMediaMagicBytes(wavBytes, 'wav'), true);

  // OggS
  const oggBytes = new TextEncoder().encode('OggS\x00\x02\x00\x00');
  assert.equal(validateMediaMagicBytes(oggBytes, 'ogg'), true);
  assert.equal(validateMediaMagicBytes(oggBytes, 'ogv'), true);

  // MP3 ID3 and MPEG frame sync
  assert.equal(validateMediaMagicBytes(new TextEncoder().encode('ID3\x03\x00\x00\x00'), 'mp3'), true);
  assert.equal(validateMediaMagicBytes(Uint8Array.from([0xff, 0xfb, 0x90, 0x64]), 'mp3'), true);

  // Disguised HTML/SVG/scripts/binaries must be rejected
  const htmlBytes = new TextEncoder().encode('<!DOCTYPE html><script>alert(1)</script>');
  const svgBytes = new TextEncoder().encode('  <svg onload=alert(1)>');
  const elfBytes = Uint8Array.from([0x7f, 0x45, 0x4c, 0x46, 0x66, 0x74, 0x79, 0x70]);
  const peBytes = Uint8Array.from([0x4d, 0x5a, 0x90, 0x00, 0x66, 0x74, 0x79, 0x70]);

  assert.equal(validateMediaMagicBytes(htmlBytes, 'mp4'), false);
  assert.equal(validateMediaMagicBytes(svgBytes, 'webm'), false);
  assert.equal(validateMediaMagicBytes(elfBytes, 'mp4'), false);
  assert.equal(validateMediaMagicBytes(peBytes, 'mp4'), false);
  assert.equal(validateMediaMagicBytes(new Uint8Array(0), 'mp4'), false);
});

test('parseHttpByteRange handles open, closed, suffix, clamped, and invalid ranges', () => {
  assert.deepEqual(parseHttpByteRange(undefined, 1000), { kind: 'none' });
  assert.deepEqual(parseHttpByteRange('bytes=0-99', 1000), {
    kind: 'valid',
    start: 0,
    end: 99,
    chunkSize: 100,
  });
  assert.deepEqual(parseHttpByteRange('bytes=500-', 1000), {
    kind: 'valid',
    start: 500,
    end: 999,
    chunkSize: 500,
  });
  assert.deepEqual(parseHttpByteRange('bytes=-200', 1000), {
    kind: 'valid',
    start: 800,
    end: 999,
    chunkSize: 200,
  });
  // Clamps end beyond EOF to totalSize - 1 per RFC 7233
  assert.deepEqual(parseHttpByteRange('bytes=900-5000', 1000), {
    kind: 'valid',
    start: 900,
    end: 999,
    chunkSize: 100,
  });

  // Invalid / out-of-bounds / multi-range
  assert.deepEqual(parseHttpByteRange('bytes=1000-1100', 1000), { kind: 'invalid' });
  assert.deepEqual(parseHttpByteRange('bytes=500-400', 1000), { kind: 'invalid' });
  assert.deepEqual(parseHttpByteRange('bytes=0-10, 20-30', 1000), { kind: 'invalid' });
  assert.deepEqual(parseHttpByteRange('bytes=-0', 1000), { kind: 'invalid' });
  assert.deepEqual(parseHttpByteRange('items=0-10', 1000), { kind: 'invalid' });
});

test('uploaded and local-file sync IDs & URLs pass strict validation and reject traversal/injection', () => {
  assert.equal(isUploadedMediaId('up_0123456789ab'), true);
  assert.equal(isUploadedMediaId('up_../etc/pass'), false);
  assert.equal(isUploadedMediaUrl('/api/media/up_0123456789ab'), true);
  assert.equal(isUploadedMediaUrl('/api/media/up_0123456789ab?x=1'), false);
  assert.equal(isUploadedMediaUrl('/api/media/../../etc/passwd'), false);
  assert.equal(isSafeDirectMediaUrl('/api/media/up_0123456789ab'), true);
  assert.equal(isSafeDirectMediaUrl('/api/media/up_bad'), false);
  assert.equal(isValidTrackMediaId('up_0123456789ab'), true);

  assert.equal(isLocalFileMediaId('lf_abcdef012345'), true);
  assert.equal(isLocalFileMediaId('lf_bad'), false);
  assert.equal(isLocalFileMediaUrl('local-file://lf_abcdef012345'), true);
  assert.equal(isLocalFileMediaUrl('local-file://lf_abcdef012345/evil'), false);
  assert.equal(isSafeDirectMediaUrl('local-file://lf_abcdef012345'), true);
  assert.equal(isValidTrackMediaId('lf_abcdef012345'), true);
  assert.equal(
    isDirectMediaTrack({
      source: 'direct',
      youtubeId: 'lf_abcdef012345',
      sourceUrl: 'local-file://lf_abcdef012345',
    }),
    true
  );
  assert.equal(formatFileSize(1536), '1.5 KB');
  assert.equal(formatFileSize(25 * 1024 * 1024), '25.0 MB');
});

test('sanitizeDownloadFilename strips header injection and describeLocalFileMatch checks duration & size', () => {
  assert.equal(
    sanitizeDownloadFilename('..\\..\\evil"\r\nX-Test: 1/movie 720p.mp4', 'mp4'),
    'movie 720p.mp4'
  );
  assert.equal(sanitizeDownloadFilename('   ', 'webm'), 'video.webm');

  assert.equal(
    describeLocalFileMatch(
      { name: 'movie.mp4', sizeBytes: 500_000, durationSec: 120 },
      { originalFilename: 'movie.mp4', fileSizeBytes: 500_000, durationSec: 120 }
    ).status,
    'exact'
  );
  assert.equal(
    describeLocalFileMatch(
      { name: 'movie_480p.mp4', sizeBytes: 250_000, durationSec: 120 },
      { originalFilename: 'movie_720p.mp4', fileSizeBytes: 500_000, durationSec: 120 }
    ).status,
    'similar'
  );
  assert.equal(
    describeLocalFileMatch(
      { name: 'episode2.mp4', sizeBytes: 500_000, durationSec: 240 },
      { originalFilename: 'episode1.mp4', fileSizeBytes: 500_000, durationSec: 120 }
    ).status,
    'mismatch'
  );
});

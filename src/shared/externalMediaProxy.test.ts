import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildExternalProxyStatusUrl,
  buildExternalProxyStreamUrl,
  computeAdaptiveConcurrencyStepDown,
  computeContiguousBytesFromStart,
  EXTERNAL_CACHE_DEFAULT_CONCURRENCY,
  EXTERNAL_CACHE_MIN_CONCURRENCY,
  isAllowedExternalProxyUrl,
  isPrivateOrReservedIp,
  pickNextChunkIndex,
} from './externalMediaProxy';

test('isPrivateOrReservedIp blocks loopback, private LAN, CGNAT, metadata, and IPv6 local addresses', () => {
  const blocked = [
    '127.0.0.1',
    '127.255.255.254',
    '10.0.0.1',
    '10.255.10.5',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '::1',
    '::',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    '::ffff:127.0.0.1',
    '::ffff:169.254.169.254',
    '::ffff:7f00:0001',
    'not-an-ip',
  ];
  for (const ip of blocked) {
    assert.equal(isPrivateOrReservedIp(ip), true, `Expected ${ip} to be blocked`);
  }

  const allowed = ['8.8.8.8', '1.1.1.1', '185.199.108.153', '172.32.0.1', '2606:4700:4700::1111'];
  for (const ip of allowed) {
    assert.equal(isPrivateOrReservedIp(ip), false, `Expected ${ip} to be allowed`);
  }
});

test('isAllowedExternalProxyUrl permits public media links and blocks internal or credentialed URLs', () => {
  assert.equal(
    isAllowedExternalProxyUrl(
      'https://st86.febspot.com/videos/3643000/3643890/3643890_720p.mp4'
    ),
    true
  );
  assert.equal(isAllowedExternalProxyUrl('http://127.0.0.1/video.mp4'), false);
  assert.equal(isAllowedExternalProxyUrl('http://localhost/video.mp4'), false);
  assert.equal(isAllowedExternalProxyUrl('http://169.254.169.254/latest/meta-data/video.mp4'), false);
  assert.equal(isAllowedExternalProxyUrl('https://user:pass@cdn.example.com/movie.mp4'), false);
  assert.equal(isAllowedExternalProxyUrl('https://cdn.example.com:8080/movie.mp4'), false);
  assert.equal(isAllowedExternalProxyUrl('/api/media/up_abcdef012345'), false);
  assert.equal(isAllowedExternalProxyUrl('javascript:alert(1)'), false);
});

test('pickNextChunkIndex prioritizes startup metadata, then active playhead window, then sequential fill', () => {
  const completed = new Set<number>();
  const inFlight = new Set<number>();

  // Step 1: metadata bootstrap (0, 1, last, last-1)
  assert.equal(pickNextChunkIndex({ totalChunks: 100, completed, inFlight, priorityStarts: [40] }), 0);
  completed.add(0);
  assert.equal(pickNextChunkIndex({ totalChunks: 100, completed, inFlight, priorityStarts: [40] }), 1);
  completed.add(1);
  assert.equal(pickNextChunkIndex({ totalChunks: 100, completed, inFlight, priorityStarts: [40] }), 99);
  completed.add(99);
  assert.equal(pickNextChunkIndex({ totalChunks: 100, completed, inFlight, priorityStarts: [40] }), 98);
  completed.add(98);

  // Step 2: active seek/playhead window at chunk 40
  assert.equal(
    pickNextChunkIndex({
      totalChunks: 100,
      completed,
      inFlight,
      priorityStarts: [40],
      readaheadChunks: 4,
    }),
    40
  );
  inFlight.add(40);
  assert.equal(
    pickNextChunkIndex({
      totalChunks: 100,
      completed,
      inFlight,
      priorityStarts: [40],
      readaheadChunks: 4,
    }),
    41
  );

  // Fill entire playhead window 40..44 -> falls back to sequential background fill starting at chunk 2
  for (let i = 40; i <= 44; i++) completed.add(i);
  assert.equal(
    pickNextChunkIndex({
      totalChunks: 100,
      completed,
      inFlight: new Set(),
      priorityStarts: [40],
      readaheadChunks: 4,
    }),
    2
  );
});

test('buildExternalProxyStreamUrl, status URL, and contiguous bytes calculation work accurately', () => {
  const remote = 'https://st86.febspot.com/videos/3643000/3643890/3643890_720p.mp4';
  assert.equal(
    buildExternalProxyStreamUrl(remote),
    `/api/media/external/stream?url=${encodeURIComponent(remote)}`
  );
  assert.equal(
    buildExternalProxyStreamUrl(remote, { download: true }),
    `/api/media/external/stream?url=${encodeURIComponent(remote)}&download=1`
  );
  assert.equal(
    buildExternalProxyStatusUrl(remote),
    `/api/media/external/status?url=${encodeURIComponent(remote)}`
  );

  const completed = new Set([0, 1, 2, 5, 6]);
  assert.equal(computeContiguousBytesFromStart(completed, 10, 512 * 1024, 5_000_000), 3 * 512 * 1024);
});

test('external link fetcher defaults to 16 parallel lanes and steps down safely on 429/503 throttling', () => {
  assert.equal(EXTERNAL_CACHE_DEFAULT_CONCURRENCY, 16);
  assert.equal(computeAdaptiveConcurrencyStepDown(16), 12);
  assert.equal(computeAdaptiveConcurrencyStepDown(12), 9);
  assert.equal(computeAdaptiveConcurrencyStepDown(9), 6);
  assert.equal(computeAdaptiveConcurrencyStepDown(6), 4);
  assert.equal(computeAdaptiveConcurrencyStepDown(4), EXTERNAL_CACHE_MIN_CONCURRENCY);
});

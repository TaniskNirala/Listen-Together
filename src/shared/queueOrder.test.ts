import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildReplayTrackMetadata,
  countAutoplayQueueTracks,
  findHistoryItemById,
  insertManualTracksBeforeAutoplay,
  parseOneBasedQueuePosition,
  removeHistoryById,
  reorderArrayItem,
  stripAutoplayQueueTracks,
} from './queueOrder';

test('reorderArrayItem moves tracks forward and backward cleanly and rejects invalid indices', () => {
  const tracks = ['a', 'b', 'c', 'd'];

  // Move #4 (index 3) to #1 (index 0)
  assert.deepEqual(reorderArrayItem(tracks, 3, 0), ['d', 'a', 'b', 'c']);
  // Move #1 (index 0) to #3 (index 2)
  assert.deepEqual(reorderArrayItem(tracks, 0, 2), ['b', 'c', 'a', 'd']);
  // Original array untouched
  assert.deepEqual(tracks, ['a', 'b', 'c', 'd']);

  // No-op or out-of-bounds
  assert.equal(reorderArrayItem(tracks, 1, 1), null);
  assert.equal(reorderArrayItem(tracks, -1, 2), null);
  assert.equal(reorderArrayItem(tracks, 0, 4), null);
});

test('parseOneBasedQueuePosition maps 1..N to 0..N-1 and rejects out-of-range inputs', () => {
  assert.equal(parseOneBasedQueuePosition(1, 5), 0);
  assert.equal(parseOneBasedQueuePosition(5, 5), 4);
  assert.equal(parseOneBasedQueuePosition(0, 5), null);
  assert.equal(parseOneBasedQueuePosition(6, 5), null);
  assert.equal(parseOneBasedQueuePosition(1, 0), null);
});

test('removeHistoryById deletes matching entry without mutating original array', () => {
  const history = [{ id: 10 }, { id: 20 }, { id: 30 }];
  const res = removeHistoryById(history, 20);
  assert.equal(res.removed, true);
  assert.deepEqual(res.nextHistory, [{ id: 10 }, { id: 30 }]);
  assert.equal(history.length, 3);

  const missing = removeHistoryById(history, 999);
  assert.equal(missing.removed, false);
  assert.equal(missing.nextHistory.length, 3);
});

test('findHistoryItemById and buildReplayTrackMetadata validate and sanitize history replay data', () => {
  const history = [
    { id: 4, track: { youtubeId: 'dQw4w9WgXcQ', title: 'Midnight Groove' } },
    { id: 9, track: { youtubeId: 'jfKfPfyJRdk', title: 'Velvet Horizon' } },
  ];

  assert.equal(findHistoryItemById(history, 9)?.track.title, 'Velvet Horizon');
  assert.equal(findHistoryItemById(history, 0), null);
  assert.equal(findHistoryItemById(history, -2), null);
  assert.equal(findHistoryItemById(history, 99), null);

  const rebuilt = buildReplayTrackMetadata({
    youtubeId: 'dQw4w9WgXcQ',
    title: '  Midnight Groove  ',
    artist: 'Neon Pulse',
    durationSec: 215.4,
    thumbnailUrl: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
    source: 'youtube',
    sourceUrl: 'javascript:alert(1)',
  });
  assert.ok(rebuilt);
  assert.equal(rebuilt.title, 'Midnight Groove');
  assert.equal(rebuilt.durationSec, 215);
  assert.equal(rebuilt.sourceUrl, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');

  // Rejects invalid YouTube IDs
  assert.equal(buildReplayTrackMetadata({ youtubeId: 'bad-id', title: 'Nope' }), null);
  assert.equal(buildReplayTrackMetadata(null), null);
});

test('insertManualTracksBeforeAutoplay places user tracks ahead of Autoplay picks and stripAutoplayQueueTracks clears only Autoplay items', () => {
  const queue = [
    { id: 'm1', autoplay: false },
    { id: 'a1', autoplay: true },
    { id: 'a2', autoplay: true },
  ];
  const inserted = insertManualTracksBeforeAutoplay(queue, [
    { id: 'm2', autoplay: false },
    { id: 'm3', autoplay: false },
  ]);
  assert.deepEqual(
    inserted.map((t) => t.id),
    ['m1', 'm2', 'm3', 'a1', 'a2']
  );
  assert.equal(countAutoplayQueueTracks(inserted), 2);

  const stripped = stripAutoplayQueueTracks(inserted);
  assert.equal(stripped.removedCount, 2);
  assert.deepEqual(
    stripped.nextQueue.map((t) => t.id),
    ['m1', 'm2', 'm3']
  );
});



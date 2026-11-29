import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseOneBasedQueuePosition,
  removeHistoryById,
  reorderArrayItem,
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

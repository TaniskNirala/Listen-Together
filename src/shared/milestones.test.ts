import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeMilestoneProgress,
  escapeLikePattern,
  formatOrdinal,
  getNextSongMilestone,
  getPreviousSongMilestone,
  isSongMilestone,
} from './milestones';

test('isSongMilestone identifies 1st, 10th, 25th, 50th, 100th, 250th, 500th, 1000th, 10000th', () => {
  const expectedTrue = [1, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 100000];
  for (const n of expectedTrue) {
    assert.equal(isSongMilestone(n), true, `Expected ${n} to be a milestone`);
  }

  const expectedFalse = [-10, 0, 2, 5, 9, 11, 20, 24, 26, 49, 51, 99, 101, 200, 999, 1001, 1.5];
  for (const n of expectedFalse) {
    assert.equal(isSongMilestone(n), false, `Expected ${n} NOT to be a milestone`);
  }
});

test('getNextSongMilestone and getPreviousSongMilestone step accurately across decades', () => {
  assert.equal(getNextSongMilestone(0), 1);
  assert.equal(getNextSongMilestone(1), 10);
  assert.equal(getNextSongMilestone(9), 10);
  assert.equal(getNextSongMilestone(10), 25);
  assert.equal(getNextSongMilestone(25), 50);
  assert.equal(getNextSongMilestone(50), 100);
  assert.equal(getNextSongMilestone(100), 250);
  assert.equal(getNextSongMilestone(999), 1000);
  assert.equal(getNextSongMilestone(1000), 2500);

  assert.equal(getPreviousSongMilestone(0), 0);
  assert.equal(getPreviousSongMilestone(1), 1);
  assert.equal(getPreviousSongMilestone(9), 1);
  assert.equal(getPreviousSongMilestone(10), 10);
  assert.equal(getPreviousSongMilestone(99), 50);
  assert.equal(getPreviousSongMilestone(100), 100);
  assert.equal(getPreviousSongMilestone(1500), 1000);
});

test('computeMilestoneProgress computes remaining count and percentage cleanly', () => {
  const fresh = computeMilestoneProgress(0);
  assert.equal(fresh.nextMilestone, 1);
  assert.equal(fresh.remaining, 1);
  assert.equal(fresh.progressPct, 0);

  const mid = computeMilestoneProgress(55);
  assert.equal(mid.previousMilestone, 50);
  assert.equal(mid.nextMilestone, 100);
  assert.equal(mid.remaining, 45);
  assert.equal(mid.progressPct, 10);

  const exact = computeMilestoneProgress(10);
  assert.equal(exact.previousMilestone, 10);
  assert.equal(exact.nextMilestone, 25);
  assert.equal(exact.remaining, 15);
  assert.equal(exact.progressPct, 0);
});

test('formatOrdinal formats English ordinals including teens correctly', () => {
  assert.equal(formatOrdinal(1), '1st');
  assert.equal(formatOrdinal(2), '2nd');
  assert.equal(formatOrdinal(3), '3rd');
  assert.equal(formatOrdinal(4), '4th');
  assert.equal(formatOrdinal(10), '10th');
  assert.equal(formatOrdinal(11), '11th');
  assert.equal(formatOrdinal(12), '12th');
  assert.equal(formatOrdinal(13), '13th');
  assert.equal(formatOrdinal(21), '21st');
  assert.equal(formatOrdinal(25), '25th');
  assert.equal(formatOrdinal(100), '100th');
  assert.equal(formatOrdinal(1000), '1,000th');
});

test('escapeLikePattern escapes SQL wildcard characters literally', () => {
  assert.equal(escapeLikePattern('100% pure_rock\\roll'), '100\\% pure\\_rock\\\\roll');
});

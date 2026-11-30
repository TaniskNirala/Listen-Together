import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildListeningPairs,
  computeListeningStreak,
  computeTogetherPercentage,
  fillDailyTimeline,
  fillMonthlyTimeline,
  formatListeningDuration,
  getTimeframeWindow,
} from './listeningStats';

test('formatListeningDuration formats seconds, minutes, and hours cleanly', () => {
  assert.equal(formatListeningDuration(0), '0m');
  assert.equal(formatListeningDuration(-12), '0m');
  assert.equal(formatListeningDuration(45), '45s');
  assert.equal(formatListeningDuration(60), '1m');
  assert.equal(formatListeningDuration(185), '3m');
  assert.equal(formatListeningDuration(3600), '1h');
  assert.equal(formatListeningDuration(5040), '1h 24m');
});

test('computeTogetherPercentage handles zero, partial, and clamped values', () => {
  assert.equal(computeTogetherPercentage(0, 0), 0);
  assert.equal(computeTogetherPercentage(100, 0), 0);
  assert.equal(computeTogetherPercentage(100, 65), 65);
  assert.equal(computeTogetherPercentage(100, 140), 100);
});

test('buildListeningPairs generates unique canonical user pairs with a < b', () => {
  assert.deepEqual(buildListeningPairs([]), []);
  assert.deepEqual(buildListeningPairs([4]), []);
  assert.deepEqual(buildListeningPairs([7, 2, 7]), [[2, 7]]);
  assert.deepEqual(buildListeningPairs([5, 1, 3]), [
    [1, 3],
    [1, 5],
    [3, 5],
  ]);
});

test('computeListeningStreak calculates active, yesterday-anchored, broken, and longest streaks', () => {
  assert.deepEqual(computeListeningStreak([], '2026-11-29'), {
    currentStreakDays: 0,
    longestStreakDays: 0,
  });

  // Active 3-day streak ending today, plus earlier 4-day streak
  assert.deepEqual(
    computeListeningStreak(
      ['2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13', '2026-11-27', '2026-11-28', '2026-11-29'],
      '2026-11-29'
    ),
    { currentStreakDays: 3, longestStreakDays: 4 }
  );

  // Streak ending yesterday is still active until today finishes
  assert.deepEqual(
    computeListeningStreak(['2026-11-27', '2026-11-28'], '2026-11-29'),
    { currentStreakDays: 2, longestStreakDays: 2 }
  );

  // Last listened 2 days ago breaks current streak
  assert.deepEqual(
    computeListeningStreak(['2026-11-26', '2026-11-27'], '2026-11-29'),
    { currentStreakDays: 0, longestStreakDays: 2 }
  );
});

test('getTimeframeWindow and timeline fillers produce continuous buckets with solo/together split', () => {
  const fixedNow = new Date(Date.UTC(2026, 10, 29, 15, 0, 0)); // 2026-11-29
  const dailyWin = getTimeframeWindow('daily', fixedNow);
  assert.equal(dailyWin.kpiStartDate, '2026-11-29');
  assert.equal(dailyWin.chartStartDate, '2026-11-23');
  assert.equal(dailyWin.chartDays, 7);

  const weeklyWin = getTimeframeWindow('weekly', fixedNow);
  assert.equal(weeklyWin.kpiStartDate, '2026-11-23');

  const monthlyWin = getTimeframeWindow('monthly', fixedNow);
  assert.equal(monthlyWin.kpiStartDate, '2026-10-31');
  assert.equal(monthlyWin.chartDays, 30);

  const allWin = getTimeframeWindow('all', fixedNow);
  assert.equal(allWin.kpiStartDate, null);

  const dailyPoints = fillDailyTimeline(
    [
      { dayDate: '2026-11-29', listenedSec: 300, togetherSec: 200, tracksPlayed: 2 },
      { dayDate: '2026-11-27', listenedSec: 120, togetherSec: 0, tracksPlayed: 1 },
    ],
    '2026-11-29',
    7,
    true
  );

  assert.equal(dailyPoints.length, 7);
  const todayPoint = dailyPoints[dailyPoints.length - 1];
  assert.equal(todayPoint.label, 'Today');
  assert.equal(todayPoint.isCurrent, true);
  assert.equal(todayPoint.listenedSec, 300);
  assert.equal(todayPoint.togetherSec, 200);
  assert.equal(todayPoint.soloSec, 100);

  const monthlyPoints = fillMonthlyTimeline(
    [
      { dayDate: '2026-11-29', listenedSec: 600, togetherSec: 450, tracksPlayed: 4 },
      { dayDate: '2026-11-05', listenedSec: 300, togetherSec: 150, tracksPlayed: 2 },
    ],
    '2026-11-29',
    12
  );
  assert.equal(monthlyPoints.length, 12);
  const novPoint = monthlyPoints[monthlyPoints.length - 1];
  assert.equal(novPoint.key, '2026-11');
  assert.equal(novPoint.listenedSec, 900);
  assert.equal(novPoint.togetherSec, 600);
  assert.equal(novPoint.soloSec, 300);
  assert.equal(novPoint.isCurrent, true);
});

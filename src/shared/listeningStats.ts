import type { ListeningStatsTimelinePoint, StatsTimeframe } from './types';

export function toUtcDateString(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function addUtcDays(date: Date, deltaDays: number): Date {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + deltaDays)
  );
}

/**
 * Normalizes a SQL DATE or ISO timestamp string into YYYY-MM-DD (UTC).
 */
export function normalizeDateKey(raw: string | Date): string {
  if (raw instanceof Date) return toUtcDateString(raw);
  const str = String(raw).trim();
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(str);
  if (match) return match[1];
  const parsed = new Date(str);
  return Number.isNaN(parsed.getTime()) ? '' : toUtcDateString(parsed);
}

/**
 * Formats seconds into compact, human-readable listening durations
 * (e.g. "0m", "42s", "18m", "2h 15m", "14h").
 */
export function formatListeningDuration(totalSec: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(totalSec) ? totalSec : 0));
  if (safe === 0) return '0m';
  if (safe < 60) return `${safe}s`;

  const totalMinutes = Math.floor(safe / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;

  if (hours === 0) return `${minutes}m`;
  if (minutes === 0) return `${hours}h`;
  return `${hours}h ${minutes}m`;
}

/**
 * Computes percentage of listening time spent with at least one other member (0..100).
 */
export function computeTogetherPercentage(listenedSec: number, togetherSec: number): number {
  if (!Number.isFinite(listenedSec) || listenedSec <= 0) return 0;
  const safeTogether = Math.max(0, Number.isFinite(togetherSec) ? togetherSec : 0);
  const pct = Math.round((safeTogether / listenedSec) * 100);
  return Math.max(0, Math.min(100, pct));
}

/**
 * Returns deduplicated, canonically ordered pairs [userA, userB] with userA < userB.
 */
export function buildListeningPairs(onlineUserIds: number[]): Array<[number, number]> {
  const unique = Array.from(
    new Set(onlineUserIds.filter((id) => Number.isInteger(id) && id > 0))
  ).sort((a, b) => a - b);

  const pairs: Array<[number, number]> = [];
  for (let i = 0; i < unique.length; i++) {
    for (let j = i + 1; j < unique.length; j++) {
      pairs.push([unique[i], unique[j]]);
    }
  }
  return pairs;
}

/**
 * Computes current active streak (anchored at today or yesterday) and longest all-time streak
 * from a list of YYYY-MM-DD date strings where the user had listening activity.
 */
export function computeListeningStreak(
  activeDayDates: string[],
  todayIsoDate: string
): { currentStreakDays: number; longestStreakDays: number } {
  const normalized = Array.from(
    new Set(activeDayDates.map((d) => normalizeDateKey(d)).filter(Boolean))
  ).sort();

  if (normalized.length === 0) {
    return { currentStreakDays: 0, longestStreakDays: 0 };
  }

  const toDayEpoch = (iso: string): number => {
    const [y, m, d] = iso.split('-').map(Number);
    return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
  };

  const epochs = normalized.map(toDayEpoch);
  let longest = 1;
  let run = 1;
  for (let i = 1; i < epochs.length; i++) {
    if (epochs[i] === epochs[i - 1] + 1) {
      run += 1;
      if (run > longest) longest = run;
    } else {
      run = 1;
    }
  }

  const todayEpoch = toDayEpoch(normalizeDateKey(todayIsoDate));
  const lastActiveEpoch = epochs[epochs.length - 1];
  if (todayEpoch - lastActiveEpoch > 1) {
    return { currentStreakDays: 0, longestStreakDays: longest };
  }

  // Walk backwards from the latest active day to measure the current unbroken streak
  let current = 1;
  for (let i = epochs.length - 2; i >= 0; i--) {
    if (epochs[i] === epochs[i + 1] - 1) {
      current += 1;
    } else {
      break;
    }
  }

  return { currentStreakDays: current, longestStreakDays: longest };
}

export interface TimeframeWindow {
  timeframe: StatsTimeframe;
  /** Inclusive YYYY-MM-DD start date for summary KPIs (null for all-time). */
  kpiStartDate: string | null;
  /** Inclusive YYYY-MM-DD start date for activity timeline chart. */
  chartStartDate: string | null;
  /** Number of day buckets for daily charts (7 or 30), or null for monthly all-time buckets. */
  chartDays: number | null;
  /** Inclusive today YYYY-MM-DD (UTC). */
  todayDate: string;
}

export function getTimeframeWindow(
  timeframe: StatsTimeframe,
  now: Date = new Date()
): TimeframeWindow {
  const todayDate = toUtcDateString(now);

  if (timeframe === 'daily') {
    return {
      timeframe,
      kpiStartDate: todayDate,
      chartStartDate: toUtcDateString(addUtcDays(now, -6)),
      chartDays: 7,
      todayDate,
    };
  }

  if (timeframe === 'weekly') {
    const start = toUtcDateString(addUtcDays(now, -6));
    return {
      timeframe,
      kpiStartDate: start,
      chartStartDate: start,
      chartDays: 7,
      todayDate,
    };
  }

  if (timeframe === 'monthly') {
    const start = toUtcDateString(addUtcDays(now, -29));
    return {
      timeframe,
      kpiStartDate: start,
      chartStartDate: start,
      chartDays: 30,
      todayDate,
    };
  }

  return {
    timeframe: 'all',
    kpiStartDate: null,
    chartStartDate: null,
    chartDays: null,
    todayDate,
  };
}

const SHORT_WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

export interface RawDailyBucket {
  dayDate: string;
  listenedSec: number;
  togetherSec: number;
  tracksPlayed: number;
}

/**
 * Builds a continuous day-by-day activity timeline ending on `todayDate` (UTC).
 */
export function fillDailyTimeline(
  rows: RawDailyBucket[],
  todayDate: string,
  daysCount: number,
  highlightToday: boolean
): ListeningStatsTimelinePoint[] {
  const byDate = new Map<string, RawDailyBucket>();
  for (const row of rows) {
    const key = normalizeDateKey(row.dayDate);
    if (!key) continue;
    const prev = byDate.get(key);
    if (prev) {
      prev.listenedSec += row.listenedSec;
      prev.togetherSec += row.togetherSec;
      prev.tracksPlayed += row.tracksPlayed;
    } else {
      byDate.set(key, {
        dayDate: key,
        listenedSec: Math.max(0, row.listenedSec),
        togetherSec: Math.max(0, row.togetherSec),
        tracksPlayed: Math.max(0, row.tracksPlayed),
      });
    }
  }

  const [y, m, d] = todayDate.split('-').map(Number);
  const todayObj = new Date(Date.UTC(y, m - 1, d));
  const points: ListeningStatsTimelinePoint[] = [];

  for (let offset = daysCount - 1; offset >= 0; offset--) {
    const dt = addUtcDays(todayObj, -offset);
    const key = toUtcDateString(dt);
    const entry = byDate.get(key);
    const listenedSec = entry?.listenedSec ?? 0;
    const togetherSec = Math.min(listenedSec, entry?.togetherSec ?? 0);
    const soloSec = Math.max(0, listenedSec - togetherSec);
    const isToday = key === todayDate;

    const label =
      daysCount <= 7
        ? isToday
          ? 'Today'
          : SHORT_WEEKDAYS[dt.getUTCDay()]
        : `${SHORT_MONTHS[dt.getUTCMonth()]} ${dt.getUTCDate()}`;

    points.push({
      key,
      label,
      fullLabel: `${SHORT_MONTHS[dt.getUTCMonth()]} ${dt.getUTCDate()}, ${dt.getUTCFullYear()}`,
      listenedSec,
      togetherSec,
      soloSec,
      tracksPlayed: entry?.tracksPlayed ?? 0,
      isCurrent: highlightToday ? isToday : false,
    });
  }

  return points;
}

/**
 * Aggregates daily rows into a continuous 12-month timeline ending on the current UTC month
 * for the All-Time view.
 */
export function fillMonthlyTimeline(
  rows: RawDailyBucket[],
  todayDate: string,
  monthsCount = 12
): ListeningStatsTimelinePoint[] {
  const byMonth = new Map<string, { listenedSec: number; togetherSec: number; tracksPlayed: number }>();

  for (const row of rows) {
    const key = normalizeDateKey(row.dayDate);
    if (!key) continue;
    const monthKey = key.slice(0, 7); // YYYY-MM
    const prev = byMonth.get(monthKey);
    if (prev) {
      prev.listenedSec += Math.max(0, row.listenedSec);
      prev.togetherSec += Math.max(0, row.togetherSec);
      prev.tracksPlayed += Math.max(0, row.tracksPlayed);
    } else {
      byMonth.set(monthKey, {
        listenedSec: Math.max(0, row.listenedSec),
        togetherSec: Math.max(0, row.togetherSec),
        tracksPlayed: Math.max(0, row.tracksPlayed),
      });
    }
  }

  const [y, m] = todayDate.split('-').map(Number);
  const currentMonthKey = `${y}-${String(m).padStart(2, '0')}`;
  const points: ListeningStatsTimelinePoint[] = [];

  for (let offset = monthsCount - 1; offset >= 0; offset--) {
    const dt = new Date(Date.UTC(y, m - 1 - offset, 1));
    const yr = dt.getUTCFullYear();
    const mo = dt.getUTCMonth();
    const monthKey = `${yr}-${String(mo + 1).padStart(2, '0')}`;
    const entry = byMonth.get(monthKey);
    const listenedSec = entry?.listenedSec ?? 0;
    const togetherSec = Math.min(listenedSec, entry?.togetherSec ?? 0);
    const soloSec = Math.max(0, listenedSec - togetherSec);

    points.push({
      key: monthKey,
      label: SHORT_MONTHS[mo],
      fullLabel: `${SHORT_MONTHS[mo]} ${yr}`,
      listenedSec,
      togetherSec,
      soloSec,
      tracksPlayed: entry?.tracksPlayed ?? 0,
      isCurrent: monthKey === currentMonthKey,
    });
  }

  return points;
}
